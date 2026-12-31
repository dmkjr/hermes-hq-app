import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { SealedFile, type VaultCipher } from './continuity'
import { draftKeyOK } from '../src/shared/continuity'
import { memoMeta } from './speech'
import { linkedDraftPrefixes, type MemoTake, type MemoTakeRequest, type TakeRef } from '../src/shared/memoTakes'
import type { MemoClip } from '../src/voice'

type Saved = MemoTake & {
  id: string
  owner: string
  /** Opens this recording's own file. The list that holds it is sealed by the Mac's secure storage. */
  secret: string
  details: Omit<MemoClip, 'data' | 'seconds'>
}
export const memoTakesFile = 'memo-takes'
const maxBytes = 25 * 1024 * 1024
const maxTakes = 40
const phrase = (value: unknown, n: number) =>
  typeof value === 'string' && value ? value.slice(0, n) : undefined

function details(clip: MemoClip) {
  if (!(clip.data instanceof ArrayBuffer) || clip.data.byteLength > maxBytes)
    throw Error('This recording could not be saved.')
  return {
    wave: [...memoMeta(clip.data, clip.wave, '').wave],
    liveText: phrase(clip.liveText, 40000),
    onDevice: clip.onDevice === true || undefined,
    relay: clip.relay === true || undefined,
    fallback: clip.fallback === true || undefined,
    interrupted: phrase(clip.interrupted, 512),
  }
}

/** Recordings that were not sent or discarded yet. Each chat keeps one, and it survives quitting. */
export class MemoTakes {
  private readonly file: SealedFile<Saved[]>
  private readonly folder: string
  constructor(
    root: string,
    cipher: VaultCipher,
    private owner: () => string,
  ) {
    this.file = new SealedFile(root, cipher, memoTakesFile)
    this.folder = join(root, memoTakesFile)
  }
  private peekTakes(): readonly Saved[] {
    const saved = this.file.peek() ?? []
    if (!Array.isArray(saved)) throw Error('Could not read the unsent recordings.')
    return saved
  }
  private read(): Saved[] {
    const saved = this.file.read() ?? []
    if (!Array.isArray(saved)) throw Error('Could not read the unsent recordings.')
    return saved
  }
  private save(takes: Saved[]) {
    if (takes.length) this.file.save(takes)
    else this.file.clear()
  }
  private path = (id: string) => join(this.folder, id)
  private check({ key, profile }: TakeRef) {
    if (
      profile === undefined
        ? typeof key !== 'string' || key.length > 2048 || !linkedDraftPrefixes.some((prefix) => key.startsWith(prefix))
        : !draftKeyOK(key, profile)
    )
      throw Error('Choose a valid chat.')
  }
  private find(takes: readonly Saved[], ref: TakeRef) {
    this.check(ref)
    const owner = this.owner()
    return takes.find((take) => take.owner === owner && take.key === ref.key && take.profile === ref.profile)
  }
  private drop(takes: Saved[], gone: Saved[]) {
    if (!gone.length) return
    this.save(takes.filter((take) => !gone.includes(take)))
    for (const { id } of gone) rmSync(this.path(id), { force: true })
  }
  list(sweep = true): MemoTake[] {
    const takes = this.peekTakes()
    // A quit between writing the audio and the list leaves a file that nothing can open.
    if (sweep && existsSync(this.folder)) {
      const known = new Set(takes.map((take) => take.id))
      for (const name of readdirSync(this.folder))
        if (!known.has(name)) rmSync(this.path(name), { force: true })
    }
    const owner = this.owner()
    return takes
      .filter((take) => take.owner === owner)
      .map(({ id: _id, owner: _owner, secret: _secret, details: _details, ...take }) => take)
  }
  perform(q: MemoTakeRequest): MemoTake[] {
    if (q.action === 'list') return this.list(true)
    if (q.action === 'save') this.keep(q)
    else if (q.action === 'remove') {
      const takes = this.read()
      const take = this.find(takes, q)
      if (take) this.drop(takes, [take])
    } else if (q.action === 'move') {
      const takes = this.read()
      const take = this.find(takes, q)
      const taken = this.find(takes, { key: q.to, profile: q.profile })
      if (take && !taken) this.save(takes.map((row) => (row === take ? { ...row, key: q.to } : row)))
    } else throw Error('Unknown recording action.')
    return this.list(false)
  }
  private keep(q: Extract<MemoTakeRequest, { action: 'save' }>) {
    const takes = this.read()
    const before = this.find(takes, q)
    const notes = {
      sid: phrase(q.sid, 512),
      // An empty transcript is a choice: the person removed the words.
      transcript: typeof q.transcript === 'string' ? q.transcript.slice(0, 40000) : undefined,
      rate: Number.isFinite(q.rate) && q.rate! >= 0.5 && q.rate! <= 4 ? q.rate : undefined,
    }
    if (!q.clip) {
      if (!before) throw Error('This recording is no longer saved.')
      this.save(takes.map((take) => (take === before ? { ...take, ...notes } : take)))
      return
    }
    if (!before && takes.length >= maxTakes)
      throw Error('Too many unsent recordings are saved. Send or discard one first.')
    const more = details(q.clip)
    const { seconds } = memoMeta(q.clip.data, q.clip.wave, '')
    this.file.assertUnlocked()
    const id = randomUUID()
    const secret = randomBytes(32)
    this.write(id, secret, Buffer.from(q.clip.data))
    try {
      this.save([
        ...takes.filter((take) => take !== before),
        {
          id,
          owner: this.owner(),
          secret: secret.toString('base64'),
          key: q.key,
          profile: q.profile,
          seconds,
          time: Date.now(),
          details: more,
          ...notes,
        },
      ])
    } catch (error) {
      rmSync(this.path(id), { force: true })
      throw error
    }
    if (before) rmSync(this.path(before.id), { force: true })
  }
  private write(id: string, secret: Buffer, audio: Buffer) {
    const iv = randomBytes(12)
    const seal = createCipheriv('aes-256-gcm', secret, iv)
    const body = Buffer.concat([seal.update(audio), seal.final()])
    const temp = this.path(id) + '.tmp'
    try {
      mkdirSync(this.folder, { recursive: true, mode: 0o700 })
      writeFileSync(temp, Buffer.concat([iv, seal.getAuthTag(), body]), { flag: 'wx', mode: 0o600 })
      renameSync(temp, this.path(id))
    } catch {
      rmSync(temp, { force: true })
      throw Error('This recording could not be saved.')
    }
  }
  /** Null when the recording is gone. A locked or damaged one throws, so it is never mistaken for an empty take. */
  open(ref: TakeRef): MemoClip | null {
    const take = this.find(this.peekTakes(), ref)
    if (!take || !existsSync(this.path(take.id))) return null
    try {
      if (statSync(this.path(take.id)).size > maxBytes + 28) throw Error()
      const sealed = readFileSync(this.path(take.id))
      const open = createDecipheriv('aes-256-gcm', Buffer.from(take.secret, 'base64'), sealed.subarray(0, 12))
      open.setAuthTag(sealed.subarray(12, 28))
      const audio = Buffer.concat([open.update(sealed.subarray(28)), open.final()])
      return { ...take.details, seconds: take.seconds, data: new Uint8Array(audio).buffer }
    } catch {
      throw Error('This recording could not be opened.')
    }
  }
  forget(profile: string) {
    const takes = this.read()
    this.drop(
      takes,
      takes.filter((take) => take.profile === profile),
    )
  }
}
