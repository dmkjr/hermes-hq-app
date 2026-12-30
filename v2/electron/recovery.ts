import { createHash } from 'node:crypto'
import { SealedFile, type VaultCipher } from './continuity'
import type { FileGrant, Files } from './files'
import type { Outgoing, RecoveryItem, Receipt } from '../src/shared/types'

export type SendEvidence = RecoveryItem & { after?: number; afterAt?: number; submitted?: string }
type Saved = SendEvidence & {
  owner: string
  grants?: (FileGrant | null)[]
  options?: Pick<
    Outgoing,
    | 'fresh'
    | 'draftTitle'
    | 'project'
    | 'command'
    | 'model'
    | 'queued'
    | 'voice'
    | 'seedThread'
    | 'threadNote'
    | 'page'
    | 'replyTo'
  >
}

export const sendDigest = (value: string) =>
  createHash('sha256').update(value.replace(/\r\n?/g, '\n').trim()).digest('hex')

// Only the main process writes or decrypts the journal. Keep the minimal
// review list separate from attachment capabilities and model-only context.
export class Recovery {
  private readonly journal: SealedFile<Saved[]>
  private live = new Set<string>()
  constructor(
    root: string,
    private cipher: VaultCipher,
    private profilePath: (profile: string) => string | undefined,
    private files?: Pick<Files, 'grant' | 'recover'>,
    private onSaved?: (id: string, profile: string) => void,
  ) {
    this.journal = new SealedFile(root, cipher, 'unconfirmed')
  }
  private owner(profile: string) {
    const home = this.profilePath(profile.startsWith('room:') ? 'default' : profile)
    if (!home) return
    return createHash('sha256')
      .update(JSON.stringify([home, profile]))
      .digest('hex')
  }
  private peekEntries(): readonly Saved[] {
    const entries = this.journal.peek() ?? []
    if (!Array.isArray(entries)) throw new Error('Cannot read this recovery file.')
    return entries
  }
  private read(): Saved[] {
    const entries = this.journal.read() ?? []
    if (!Array.isArray(entries)) throw new Error('Cannot read this recovery file.')
    return entries
  }
  fileIds() {
    return this.peekEntries().flatMap((entry) => (entry.grants ?? []).flatMap((grant) => grant?.file.id ?? []))
  }
  private save(entries: Saved[]) {
    if (!entries.length) this.journal.clear()
    else this.journal.save(entries)
  }
  private visible() {
    return this.peekEntries().filter((r) => !this.live.has(r.id) && this.owner(r.profile) === r.owner)
  }
  evidence(profile: string, sid: string): SendEvidence[] {
    return this.visible()
      .filter((r) => r.profile === profile && r.sid === sid)
      .map(({ owner: _owner, grants: _grants, options: _options, ...row }) => row)
  }
  list(): RecoveryItem[] {
    return this.visible().map(
      ({
        owner: _owner,
        grants: _grants,
        options: _options,
        after: _after,
        afterAt: _afterAt,
        submitted: _submitted,
        ...row
      }) => row,
    )
  }
  async draft(profile: string, id: string): Promise<Outgoing> {
    const entry = this.visible().find((r) => r.profile === profile && r.id === id)
    if (!entry || entry.cardSource)
      throw Error('This message is no longer available to resend. Check the conversation.')
    const files = await Promise.all(
      entry.files.map(async (name, i) => {
        const grant = entry.grants?.[i]
        if (this.files && grant) return this.files.recover(grant)
        return {
          name,
          id: 'missing:' + id + ':' + i,
          missing: true,
          bytes: 0,
          mime: 'application/octet-stream',
        }
      }),
    )
    if (
      this.live.has(id) ||
      this.owner(profile) !== entry.owner ||
      !this.visible().some(
        (r) => r.id === id && r.profile === profile && r.time === entry.time && r.sid === entry.sid,
      )
    )
      throw Error('The message changed. Open the original chat again.')
    return {
      ...entry.options,
      profile,
      id,
      text: entry.text,
      sid: entry.sid,
      after: entry.after,
      afterAt: entry.afterAt,
      roomThread: entry.roomThread,
      fresh: !entry.sid && entry.options?.fresh,
      files,
    }
  }
  forget(profile: string) {
    const rows = this.read()
    const keep = rows.filter((row) => row.profile !== profile)
    if (keep.length !== rows.length) this.save(keep)
  }
  dismiss(id: string, profile: string) {
    if (this.live.has(id)) throw new Error('This message is still being sent.')
    const owner = this.owner(profile)
    const rows = this.read()
    const keep = rows.filter((row) => row.id !== id || !owner || row.owner !== owner)
    if (keep.length !== rows.length) this.save(keep)
  }
  async track<T extends Partial<Receipt> & { accepted?: boolean }>(
    payload: Outgoing,
    deliver: (assigned: (sid: string, submitted?: string) => void) => Promise<T>,
    warn: () => void,
  ): Promise<T> {
    const { id, profile, text, sid, files } = payload
    if (this.live.has(id)) throw new Error('This message is already sending.')
    const owner = this.owner(profile)
    const entry: Saved = {
      id,
      profile,
      owner: owner || '',
      text,
      sid,
      roomThread: payload.roomThread,
      cardSource: payload.cardSource,
      time: Date.now(),
      files: files.map((f) => f.name),
      grants: files.map((f) => {
        // Only a capability already issued by Files can enter the journal.
        // Renderer-supplied paths are never trusted or replayed.
        try {
          return this.files?.grant(f.id) ?? null
        } catch {
          return null
        }
      }),
      after: payload.after,
      afterAt: payload.afterAt,
      options: payload.cardSource
        ? undefined
        : {
            fresh: payload.fresh,
            draftTitle: payload.draftTitle,
            project: payload.project,
            model: payload.model,
            command: payload.command,
            queued: payload.queued,
            voice: payload.voice,
            seedThread: payload.seedThread,
            threadNote: payload.threadNote,
            page: payload.page,
            replyTo: payload.replyTo,
          },
    }
    let secured = false
    const change = (remove = false) => {
      // A storage failure must never turn a successful delivery into a retry.
      try {
        if (!owner || !this.cipher.isEncryptionAvailable()) return warn()
        const all = this.read()
        const previous = all.find((row) => row.id === id && row.owner === owner)
        entry.sid ??= previous?.sid
        if (previous && previous.sid === entry.sid && previous.text === entry.text) {
          entry.admission ||= previous.admission
          entry.submitted ??= previous.submitted
          entry.after ??= previous.after
          entry.afterAt ??= previous.afterAt
          entry.time = previous.time
        }
        const old = all.filter((r) => r.id !== id || r.owner !== owner)
        this.save(remove ? old : [...old, entry])
        // Project and working-folder checks can reject creation before a chat
        // exists. Until a session is assigned, keep the original draft too.
        if (!remove && !secured && entry.sid && entry.grants?.every(Boolean)) {
          secured = true
          this.onSaved?.(id, profile)
        }
      } catch {
        warn()
      }
    }
    this.live.add(id)
    try {
      change()
      const result = await deliver((assigned, submitted) => {
        const digest = submitted === undefined ? undefined : sendDigest(submitted)
        if (entry.sid !== assigned || (digest && entry.submitted !== digest)) {
          if (entry.sid !== assigned) entry.admission = undefined
          entry.submitted = digest
          entry.sid = assigned
          change()
        }
      })
      if (result.status === 'unknown' || result.accepted === false) {
        entry.sid = result.sid || entry.sid
        entry.admission = result.run
        change()
      } else change(true)
      return result
    } catch (error) {
      // A definitive refusal releases the decision. A lost transport may have
      // committed and must keep the review copy until reconciliation.
      if (
        payload.cardSource &&
        !/time.*out|connection|closed|network|socket|disconnected|transport/i.test(String(error))
      )
        change(true)
      throw error
    } finally {
      this.live.delete(id)
    }
  }
}
