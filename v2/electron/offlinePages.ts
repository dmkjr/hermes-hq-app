import { absoluteFolder } from '../src/shared/folderPath'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SealedFile, type VaultCipher } from './continuity'

export type OfflineKind = 'sessions' | 'jobs' | 'projects' | 'board'
type Page = { savedAt: number; profile: string; value: unknown }
type Pages = Record<string, Page>
const pageBytes = 2 * 1024 * 1024
const allBytes = 10 * 1024 * 1024
export const pictureBytes = 256 * 1024 * 1024
const onePicture = 12 * 1024 * 1024
const picture = /^data:(image\/(?:png|jpeg|gif|webp|avif|bmp));base64,([A-Za-z0-9+/]+={0,2})$/

/** What the chat list, Jobs, Projects and Kanban last showed, and the pictures seen in chats, so they open without a
 * connection. The main process saves only its own answers from the gateway. Everything is encrypted, belongs to one
 * signed-in account, and goes when "Keep recent chats offline" is turned off. */
export class OfflinePages {
  private on = false
  private pages?: Pages
  private file: SealedFile<Pages>
  private keyFile: SealedFile<string>
  private folder: string
  private timer?: NodeJS.Timeout
  private generation = 0
  private work: Promise<unknown> = Promise.resolve()
  private cachedSecret?: Buffer
  private pictureTotal?: number
  private pictureSaves = 0
  constructor(
    root: string,
    cipher: VaultCipher,
    private account: () => string,
    private online: () => boolean,
    private patience = 1500,
    private budget = pictureBytes,
  ) {
    this.file = new SealedFile(root, cipher, 'offline-pages')
    this.keyFile = new SealedFile(root, cipher, 'offline-pictures')
    this.folder = join(root, 'offline-pictures')
  }
  use(on: boolean) {
    this.on = on
    if (!on) return this.clear()
  }
  async clear() {
    this.generation++
    clearTimeout(this.timer)
    this.timer = undefined
    this.pages = {}
    this.cachedSecret = undefined
    this.pictureTotal = undefined
    this.pictureSaves = 0
    this.file.clear()
    this.keyFile.clear()
    await this.serial(() => rm(this.folder, { recursive: true, force: true }))
  }
  /** A renamed or deleted Bot must leave nothing behind for a later one with its handle. */
  async forget(profile: string) {
    const pages = this.load()
    for (const [key, page] of Object.entries(pages)) if (page.profile === profile) delete pages[key]
    this.generation++
    this.pictureTotal = undefined
    this.pictureSaves = 0
    this.writeSync()
    await this.serial(() => rm(this.folder, { recursive: true, force: true }))
  }
  private serial<T>(run: () => Promise<T>) {
    const next = this.work.then(run, run)
    this.work = next.catch(() => {})
    return next
  }
  private load(): Pages {
    if (this.pages) return this.pages
    let saved: unknown
    try {
      saved = this.file.read()
    } catch {
      /* A copy this Mac can no longer open is only a cache. */
    }
    this.pages = saved && typeof saved === 'object' && !Array.isArray(saved) ? ({ ...saved } as Pages) : {}
    return this.pages
  }
  private key(kind: OfflineKind, profile: string, id: string) {
    return JSON.stringify([this.account(), kind, profile, id])
  }
  private keep(key: string, profile: string, value: unknown) {
    if (!this.on || !value || typeof value !== 'object') return
    if (JSON.stringify(value).length > pageBytes) return
    this.load()[key] = { savedAt: Date.now(), profile, value: structuredClone(value) }
    // Lists refresh often. One async write covers a burst.
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      void this.writeAsync()
    }, 1500)
    this.timer.unref?.()
  }
  flush() {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.writeSync()
  }
  private prepareWrite(): boolean {
    const rows = Object.entries(this.load())
      .sort(([, a], [, b]) => b.savedAt - a.savedAt)
      .slice(0, 400)
    let left = allBytes
    this.pages = Object.fromEntries(
      rows.filter(([key, page]) => (left -= key.length + JSON.stringify(page).length) > 0),
    )
    return rows.length > 0
  }
  private writeSync() {
    const hasRows = this.prepareWrite()
    try {
      if (hasRows) this.file.save(this.pages!)
      else this.file.clear()
    } catch {
      /* Secure storage is locked. The live page is unaffected. */
    }
  }
  private async writeAsync() {
    const hasRows = this.prepareWrite()
    try {
      if (hasRows) await this.file.saveAsync(this.pages!)
      else this.file.clear()
    } catch {
      /* Secure storage is locked. The live page is unaffected. */
    }
  }
  /** The gateway's answer, saved. While it is away, what it last said, with the time it was saved. */
  async page<T extends object>(
    kind: OfflineKind,
    profile: string,
    id: string,
    read: () => Promise<T> | T,
  ): Promise<T & { savedAt?: number }> {
    if (!this.on) return read()
    const key = this.key(kind, profile, id)
    const generation = this.generation
    const live = (async () => {
      const value = await read()
      // The page is drawn first. Copying it can wait a moment.
      setImmediate(() => {
        if (generation === this.generation && key === this.key(kind, profile, id))
          this.keep(key, profile, value)
      })
      return value
    })()
    const saved = this.on && !this.online() ? this.load()[key] : undefined
    if (!saved) {
      return live.catch((error) => {
        const last = this.on && !this.online() ? this.load()[key] : undefined
        if (last) return this.copy<T>(last)
        throw error
      })
    }
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<T & { savedAt: number }>((resolve) => {
      timer = setTimeout(() => resolve(this.copy<T>(saved)), this.patience)
    })
    try {
      return await Promise.race([live.catch(() => this.copy<T>(saved)), late])
    } finally {
      clearTimeout(timer)
    }
  }
  private copy<T>(page: Page) {
    return { ...(structuredClone(page.value) as T), savedAt: page.savedAt }
  }

  private name(path: string) {
    return createHash('sha256')
      .update(JSON.stringify([this.account(), path]))
      .digest('hex')
  }
  private secret(make: boolean) {
    this.keyFile.assertUnlocked()
    if (this.cachedSecret) return this.cachedSecret
    const saved = this.keyFile.peek()
    if (typeof saved === 'string' && /^[a-f0-9]{64}$/.test(saved)) {
      this.cachedSecret = Buffer.from(saved, 'hex')
      return this.cachedSecret
    }
    if (!make) return
    const secret = randomBytes(32)
    this.keyFile.save(secret.toString('hex'))
    this.cachedSecret = secret
    return secret
  }
  /** Keep a picture that was just shown. Its place is its absolute path on the gateway. */
  async keepPicture(path: string | undefined, url: string | undefined) {
    const match = url && url.length < onePicture * 1.4 ? picture.exec(url) : undefined
    if (!this.on || !path || !absoluteFolder(path) || !match) return
    const file = join(this.folder, this.name(path))
    const generation = this.generation
    await this.serial(async () => {
      if (generation !== this.generation) return
      const secret = this.secret(true)!
      const iv = randomBytes(12)
      const seal = createCipheriv('aes-256-gcm', secret, iv)
      const body = Buffer.concat([
        seal.update(match[1] + '\n'),
        seal.update(Buffer.from(match[2], 'base64')),
        seal.final(),
      ])
      const payload = Buffer.concat([iv, seal.getAuthTag(), body])
      const temp = file + '.' + randomUUID()
      await mkdir(this.folder, { recursive: true, mode: 0o700 })
      try {
        await writeFile(temp, payload, { flag: 'wx', mode: 0o600 })
        if (generation !== this.generation) throw Error()
        await rename(temp, file)
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
      if (this.pictureTotal !== undefined) this.pictureTotal += payload.length
      if (this.pictureTotal === undefined || this.pictureTotal > this.budget || ++this.pictureSaves % 25 === 0) {
        await this.trim()
      }
    }).catch(() => {})
  }
  private async trim() {
    const files = (
      await Promise.all(
        (await readdir(this.folder)).map(async (name) => {
          const path = join(this.folder, name)
          const info = await stat(path).catch(() => undefined)
          return info?.isFile() ? [{ path, size: info.size, used: info.mtimeMs }] : []
        }),
      )
    )
      .flat()
      .sort((a, b) => b.used - a.used)
    let total = 0
    let kept = 0
    for (const { path, size } of files) {
      if ((total += size) > this.budget) await rm(path, { force: true })
      else kept += size
    }
    this.pictureTotal = kept
  }
  /** `id` is the label a saved chat keeps for a file. It opens only a picture that was already shown here. */
  async picture(id: unknown): Promise<string | undefined> {
    if (!this.on || typeof id !== 'string' || id.length > 600 || !id.startsWith('cached:path:/')) return
    const file = join(this.folder, this.name(id.slice('cached:path:'.length)))
    try {
      const secret = this.secret(false)
      if (!secret) return
      const bytes = await readFile(file)
      const open = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12))
      open.setAuthTag(bytes.subarray(12, 28))
      const body = Buffer.concat([open.update(bytes.subarray(28)), open.final()])
      const at = body.indexOf(10)
      const url =
        'data:' + body.subarray(0, at).toString() + ';base64,' + body.subarray(at + 1).toString('base64')
      if (!picture.test(url)) return
      const now = new Date()
      await utimes(file, now, now).catch(() => {})
      return url
    } catch {
      return
    }
  }
}
