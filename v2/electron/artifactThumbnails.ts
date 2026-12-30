import { createHash } from 'node:crypto'
import { readdir, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { SealedFile, type VaultCipher } from './continuity'
import { AttachmentQueue } from '../src/shared/attachmentQueue'
import {
  pagePreview,
  picturePreview,
  type ArtifactRef,
  type ArtifactThumbnail,
} from '../src/shared/artifacts'
import { attachmentOf } from '../src/shared/messages'
import { missingFile } from './artifactGone'

const KB = 1024
const MB = KB * KB
export const pictureLimit = 24 * MB
export const pageLimit = 512 * KB
// Formats the system cannot shrink here go over as they are, when small.
const rawLimit = 3 * MB
const keepFiles = 400
const maxLruItems = 64
const maxLruBytes = 32 * MB

type LruEntry = { stamp: string; value: ArtifactThumbnail; bytes: number; touched: number }

type Source = { size: number; stamp: string; read: (limit: number) => Promise<Uint8Array> }
type Saved = { stamp: string; value: ArtifactThumbnail }
export type ThumbnailDeps = {
  root: string
  cipher: VaultCipher
  owner: (profile: string) => string | undefined
  /** Checks the reference against the saved index or the chat, then describes the file. */
  open: (ref: ArtifactRef) => Promise<Source | undefined>
  /** A small PNG or JPEG, or nothing when the picture cannot be decoded here. */
  shrink: (data: Buffer, mime: string) => { data: Buffer; mime: string } | undefined
  limit: () => number
}

/** Refuses a tiny file that would unpack into a huge picture. */
export function reasonablePicture(data: Buffer) {
  if (data.length < 24 || data.toString('latin1', 1, 4) !== 'PNG') return true
  return data.readUInt32BE(16) * data.readUInt32BE(20) <= 64_000_000
}

// Pictures and pages in the Files list. The renderer names a file it was given
// by the index or a chat, never a size, type or location to read.
export class ArtifactThumbnails {
  private reads = new AttachmentQueue(4)
  private pending = new Map<string, Promise<ArtifactThumbnail | undefined>>()
  private cache = new Map<string, LruEntry>()
  private cacheBytes = 0
  private saves = 0
  constructor(private deps: ThumbnailDeps) {}

  private getLru(id: string): LruEntry | undefined {
    const hit = this.cache.get(id)
    if (!hit) return undefined
    this.cache.delete(id)
    this.cache.set(id, hit)
    return hit
  }

  private putLru(id: string, stamp: string, value: ArtifactThumbnail) {
    const bytes = Buffer.byteLength(value.data) + 64
    if (bytes > maxLruBytes) return
    const prev = this.cache.get(id)
    if (prev) {
      this.cacheBytes -= prev.bytes
      this.cache.delete(id)
    }
    while (this.cache.size >= maxLruItems || this.cacheBytes + bytes > maxLruBytes) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.cache.get(oldestKey)!
      this.cacheBytes -= oldest.bytes
      this.cache.delete(oldestKey)
    }
    this.cache.set(id, { stamp, value, bytes, touched: Date.now() })
    this.cacheBytes += bytes
  }

  get(ref: ArtifactRef): Promise<ArtifactThumbnail | undefined> {
    const { profile, sid, path } = ref ?? {}
    const owner = typeof profile === 'string' ? this.deps.owner(profile) : undefined
    if (
      !owner ||
      typeof sid !== 'string' ||
      typeof path !== 'string' ||
      !(picturePreview(path) || pagePreview(path))
    )
      return Promise.resolve(undefined)
    const id = createHash('sha256')
      .update(JSON.stringify([owner, profile, sid, path]))
      .digest('hex')
    let work = this.pending.get(id)
    if (!work) {
      work = this.reads
        .run(() => this.load({ profile, sid, path }, id))
        .catch(() => undefined) // The list keeps its icon, and opening the file explains the problem.
        .then((value) => (this.deps.owner(profile) === owner ? value : undefined))
        .finally(() => this.pending.delete(id))
      this.pending.set(id, work)
    }
    return work
  }

  private async load(ref: ArtifactRef, id: string): Promise<ArtifactThumbnail | undefined> {
    const file = new SealedFile<Saved>(this.deps.root, this.deps.cipher, id)
    const mem = this.getLru(id)
    let saved: Saved | undefined = mem ? { stamp: mem.stamp, value: mem.value } : undefined
    if (!saved) {
      try {
        saved = file.peek()
        if (saved && saved.stamp) this.putLru(id, saved.stamp, saved.value)
      } catch {
        // A locked or damaged copy is only a cache miss.
      }
    }
    let source: Source | undefined
    try {
      source = await this.deps.open(ref)
    } catch (error) {
      if (picturePreview(ref.path) && missingFile(error)) return { type: 'missing', data: '' }
      // Away from the gateway, the last picture is still the right one to show.
      if (
        saved &&
        /time.*out|connect|network|socket|fetch|offline|ECONN|EHOST|ENOTFOUND/i.test(String(error))
      )
        return saved.value
      throw error
    }
    if (!source) return
    if (saved && source.stamp && saved.stamp === source.stamp) {
      const now = Date.now()
      const hit = this.cache.get(id)
      if (!hit || now - hit.touched > 60_000) {
        if (hit) hit.touched = now
        void utimes(join(this.deps.root, id + '.bin'), new Date(now), new Date(now)).catch(() => {})
      }
      return saved.value
    }
    const value = await this.draw(ref.path, source)
    if (!value) return
    if (source.stamp) this.putLru(id, source.stamp, value)
    try {
      await file.saveAsync({ stamp: source.stamp, value })
      if (++this.saves % 25 === 1) void this.prune()
    } catch {
      // Without secure storage the picture only lives in memory.
    }
    return value
  }

  private async draw(path: string, { size, read }: Source): Promise<ArtifactThumbnail | undefined> {
    const { mime } = attachmentOf(path)
    const page = pagePreview(path)
    const limit = Math.min(page ? pageLimit : pictureLimit, this.deps.limit())
    if (!size || size > limit) return
    const data = Buffer.from(await read(limit))
    if (!data.length || data.length > limit) return
    if (page) return { type: 'page', data: data.toString('utf8') }
    if (!reasonablePicture(data)) return
    const small = this.deps.shrink(data, mime) ?? (data.length <= rawLimit ? { data, mime } : undefined)
    return small && { type: 'image', data: 'data:' + small.mime + ';base64,' + small.data.toString('base64') }
  }

  private async prune() {
    try {
      const names = (await readdir(this.deps.root)).filter((name) => /^[a-f0-9]{64}\.bin$/.test(name))
      if (names.length <= keepFiles) return
      const rows = await Promise.all(
        names.map(async (name) => ({ name, time: (await stat(join(this.deps.root, name))).mtimeMs })),
      )
      rows.sort((a, b) => b.time - a.time)
      await Promise.all(
        rows.slice(keepFiles).map(({ name }) => rm(join(this.deps.root, name), { force: true })),
      )
    } catch {
      // The next save tries again.
    }
  }
}
