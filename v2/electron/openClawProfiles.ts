import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { HEAD_KEY, parseHead } from '../src/hq/heads/head'
import type { Bot, BotEdit } from '../src/shared/types'
import { SealedFile, type VaultCipher } from './continuity'
import { editParams } from './profiles'

type SharedAppearance = {
  version: number
  exists: boolean
  size: number
  mtimeMs: number
  data: Record<string, BotEdit> | undefined
}
const sharedAppearances = new WeakMap<VaultCipher, Map<string, SharedAppearance>>()

function fileStamp(path: string) {
  if (!existsSync(path)) return { exists: false, size: 0, mtimeMs: 0 }
  const info = statSync(path)
  return { exists: true, size: info.size, mtimeMs: info.mtimeMs }
}

// Faces, notes and organization stay private. Ignore legacy name and photo
// overrides so they can never obscure a later gateway edit.
export class OpenClawProfiles {
  private file: SealedFile<Record<string, BotEdit>>
  private readonly path: string
  private cached?: { version: number; data: Record<string, BotEdit> | undefined }
  private originals = new Map<string, Bot>()
  constructor(
    private readonly root: string,
    private readonly cipher: VaultCipher,
  ) {
    this.file = new SealedFile(root, cipher, 'bot-appearance')
    this.path = join(root, 'bot-appearance.bin')
  }

  private bucket() {
    let map = sharedAppearances.get(this.cipher)
    if (!map) sharedAppearances.set(this.cipher, (map = new Map()))
    return map
  }

  private readEdits(): Record<string, BotEdit> | undefined {
    if (!this.cipher || !this.path) return this.file.read()
    const shared = this.bucket().get(this.root)
    // Fast path for steady-state reads on the same instance: verify Keychain unlock
    // in memory (0 disk syscalls, 0 decryptString), refreshing if another instance saved.
    if (this.cached) {
      if (this.cached.data !== undefined || shared?.exists) this.file.assertUnlocked()
      if (shared && shared.version !== this.cached.version) {
        this.cached = { version: shared.version, data: structuredClone(shared.data) }
      }
      return this.cached.data
    }
    // First read on a new instance: reuse shared decoded cache if on-disk stamp matches.
    if (shared) {
      const stamp = fileStamp(this.path)
      if (stamp.exists === shared.exists && stamp.size === shared.size && stamp.mtimeMs === shared.mtimeMs) {
        if (stamp.exists) this.file.assertUnlocked()
        this.cached = { version: shared.version, data: structuredClone(shared.data) }
        return this.cached.data
      }
    }
    const data = this.file.read()
    const stamp = fileStamp(this.path)
    const version = (shared?.version ?? 0) + 1
    const copy = structuredClone(data)
    this.bucket().set(this.root, { version, ...stamp, data: copy })
    this.cached = { version, data: structuredClone(data) }
    return this.cached.data
  }

  private writeEdits(next: Record<string, BotEdit>) {
    this.file.save(next)
    if (!this.cipher || !this.path) return
    const stamp = fileStamp(this.path)
    const version = (this.bucket().get(this.root)?.version ?? 0) + 1
    this.bucket().set(this.root, { version, ...stamp, data: structuredClone(next) })
    this.cached = { version, data: structuredClone(next) }
  }

  apply(bots: Bot[]) {
    this.originals = new Map(bots.map((bot) => [bot.id, bot]))
    let edits: Record<string, BotEdit> | undefined
    try {
      edits = this.readEdits()
    } catch {
      // A locked or damaged appearance file must not hide the live roster.
      // edit() still requires a successful read before replacing that file.
    }
    return bots.map((bot) => this.merge(bot, edits?.[bot.id]))
  }

  private merge(bot: Bot, edit?: BotEdit): Bot {
    const { photoData: _photo, name: _name, head, ...metadata } = edit ?? {}
    const saved = parseHead(head)
    return {
      ...bot,
      ...metadata,
      head: saved ?? (metadata.shape ? undefined : bot.head),
      usesDefaultFace: !saved && !metadata.shape && bot.usesDefaultFace,
      // The primary agent starts pinned until its owner decides otherwise.
      ...(bot.primary ? { pinned: edit?.pinned ?? true } : {}),
    }
  }

  async save(profile: string, changes: BotEdit, update: () => Promise<Partial<Bot>>) {
    const bot = this.originals.get(profile)
    if (!bot) throw Error('Refresh Bots and choose an available Bot.')
    const revision = this.readEdits()?.[profile]?.headRevision ?? 0
    editParams({ name: profile, path: '', ui_meta_revisions: { [HEAD_KEY]: revision } }, changes)
    const { name, photoData, ...local } = changes
    if (name !== undefined || photoData !== undefined) {
      const shared = await update()
      const current = this.originals.get(profile)
      if (!current) throw Error('Refresh Bots to see the updated identity.')
      this.originals.set(profile, { ...current, ...shared })
      if (!Object.keys(local).length) return this.merge(this.originals.get(profile)!, this.readEdits()?.[profile])
    }
    return this.edit(profile, local)
  }

  edit(profile: string, changes: BotEdit) {
    const bot = this.originals.get(profile)
    if (!bot) throw Error('Refresh Bots and choose an available Bot.')
    // Reuse HQ's name, portrait and color validation. Never persist arbitrary
    // renderer properties (especially ids, session keys and model selection).
    const edits = this.readEdits() ?? {}
    const next: BotEdit = { ...edits[profile] }
    const revision = next.headRevision ?? 0
    const params = editParams(
      { name: profile, path: '', ui_meta_revisions: { [HEAD_KEY]: revision } },
      changes,
    )
    if (changes.name !== undefined || changes.photoData !== undefined) throw Error('Use the shared identity editor.')
    delete next.name
    delete next.photoData
    if (changes.description !== undefined) next.description = changes.description.trim().slice(0, 1000)
    if (changes.color !== undefined) next.color = changes.color
    if (changes.head !== undefined || changes.shape !== undefined) {
      next.head = parseHead(params.ui_meta?.[HEAD_KEY])
      next.headRevision = revision + 1
      if (next.head || changes.shape === undefined) delete next.shape
      else next.shape = changes.shape
    }
    if (changes.section !== undefined) next.section = changes.section.trim().slice(0, 60) || 'Unassigned'
    if (changes.hidden !== undefined) next.hidden = !!changes.hidden
    if (changes.pinned !== undefined) next.pinned = !!changes.pinned
    this.writeEdits({ ...edits, [profile]: next })
    return this.merge(bot, next)
  }
}
