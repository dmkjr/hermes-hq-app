import { createHash } from 'node:crypto'
import { SealedFile, type VaultCipher } from './continuity'
import type { FileGrant, Files } from './files'
import { draftKeyOK } from '../src/shared/continuity'
import { maxChatFiles } from '../src/shared/attachmentLimit'
import { validReply } from '../src/shared/replyTo'
import type { OutboxItem, OutboxRequest } from '../src/shared/outbox'
import type { Outgoing } from '../src/shared/types'

type Saved = Omit<OutboxItem, 'files' | 'paused'> & {
  owner: string
  grants: FileGrant[]
  options: Pick<Outgoing, 'roomThread' | 'fresh' | 'draftTitle' | 'model' | 'seedThread' | 'replyTo'>
}
type State = {
  /** The last verified home of each Bot, so a message can wait before the roster loads. */
  owners: Record<string, string>
  items: Saved[]
}
export const outboxFile = 'outbox'
const maxItems = 100
const maxText = 256 * 1024
const gone = 'This queued message was already sent or removed.'
const clip = (value: unknown, limit: number) =>
  typeof value === 'string' && value && value.length <= limit && !/[\u0000-\u001f]/.test(value)
    ? value
    : undefined
const words = (value: unknown) => {
  if (typeof value !== 'string' || value.length > maxText)
    throw Error('This message is too long to queue. Keep the draft and reconnect to send it.')
  return value
}

// Messages typed while a chat cannot send wait here, in order. One leaves only
// when the recovery journal has taken it, so a crash can neither drop it nor
// send it twice. Entries read from disk stay paused until the person resumes.
export class Outbox {
  private readonly file: SealedFile<State>
  private readonly active = new Set<string>()
  constructor(
    root: string,
    cipher: VaultCipher,
    private home: (profile: string) => string | undefined,
    private files: Pick<Files, 'draftGrant' | 'recover'>,
    private journaled: () => ReadonlySet<string> = () => new Set(),
  ) {
    this.file = new SealedFile(root, cipher, outboxFile)
  }
  private peekState(): Readonly<State> {
    const saved = this.file.peek()
    if (!saved) return { owners: {}, items: [] }
    if (!Array.isArray(saved.items) || typeof saved.owners !== 'object' || !saved.owners)
      throw Error('Could not read the queued messages.')
    return saved
  }
  private read(): State {
    const saved = this.file.read()
    if (!saved) return { owners: {}, items: [] }
    if (!Array.isArray(saved.items) || typeof saved.owners !== 'object' || !saved.owners)
      throw Error('Could not read the queued messages.')
    return saved
  }
  private owner(state: Readonly<State>, profile: string) {
    const home = this.home(profile)
    if (home)
      return createHash('sha256')
        .update(JSON.stringify([home, profile]))
        .digest('hex')
    return Object.hasOwn(state.owners, profile) ? state.owners[profile] : undefined
  }
  private own(state: Readonly<State>) {
    return state.items.filter((item) => item.owner === this.owner(state, item.profile))
  }
  /** Remember who owns each Bot while the roster is verified. Without it, a cold offline start could not queue. */
  note(profiles: Iterable<string>) {
    const state = this.read()
    const owners = { ...state.owners }
    let ownersChanged = false
    for (const profile of profiles) {
      if (this.home(profile)) {
        const nextOwner = this.owner(state, profile)!
        if (owners[profile] !== nextOwner) {
          owners[profile] = nextOwner
          ownersChanged = true
        }
      }
    }
    // A crash between the journal and the handoff leaves a copy here. The journal decides what happened to it.
    const journal = state.items.length ? this.journaled() : new Set<string>()
    const items = state.items.filter((item) => !journal.has(item.id))
    if (items.length !== state.items.length || ownersChanged)
      this.file.save({ owners, items })
  }
  fileIds() {
    return this.peekState().items.flatMap((item) => item.grants.map((grant) => grant.file.id))
  }
  list(): OutboxItem[] {
    const items = this.own(this.peekState())
    if (!items.length) return []
    const journal = this.journaled()
    return items
      .filter((item) => !journal.has(item.id))
      .map(({ owner: _owner, grants, options: _options, ...item }) => ({
        ...item,
        files: grants.map((grant) => grant.file.name),
        paused: !this.active.has(item.id),
      }))
  }
  perform(q: OutboxRequest): OutboxItem[] {
    if (q.action === 'list') {
      if (Array.isArray(q.profiles)) this.note(q.profiles.filter((p) => typeof p === 'string').slice(0, 500))
      return this.list()
    }
    if (q.action === 'add') this.add(q)
    else if (q.action === 'pause' || q.action === 'resume') {
      for (const item of this.list())
        if (item.profile === q.profile && item.key === q.key && (q.id === undefined || item.id === q.id))
          if (q.action === 'resume') this.active.add(item.id)
          else this.active.delete(item.id)
    } else {
      const state = this.read()
      const mine = new Set(this.own(state))
      if (q.action === 'move') {
        if (!draftKeyOK(q.to, q.profile)) throw Error('Choose a valid chat.')
        const requested = q.to.slice(q.profile.length + 2) || undefined
        this.file.save({
          ...state,
          items: state.items.map((item) =>
            mine.has(item) && item.profile === q.profile && item.key === q.key
              ? {
                  ...item,
                  key: q.to,
                  requested,
                  project: undefined,
                  options: { ...item.options, fresh: undefined, draftTitle: undefined },
                }
              : item,
          ),
        })
      } else {
        const found = state.items.find(
          (item) => mine.has(item) && item.id === q.id && item.profile === q.profile,
        )
        if (q.action === 'edit') {
          if (!found) throw Error(gone)
          const text = words(q.text).trim()
          if (!text && !found.grants.length) throw Error('Enter a message before saving.')
          this.file.save({
            ...state,
            items: state.items.map((item) => (item === found ? { ...item, text } : item)),
          })
        } else if (q.action === 'first') {
          if (!found) throw Error(gone)
          const ahead = state.items.find(
            (item) => mine.has(item) && item.profile === found.profile && item.key === found.key,
          )!
          if (ahead !== found)
            this.file.save({
              ...state,
              items: state.items.flatMap((item) =>
                item === ahead ? [found, item] : item === found ? [] : [item],
              ),
            })
        } else if (q.action === 'remove') {
          if (found) this.drop(state, found)
        } else throw Error('Unknown queue action.')
      }
    }
    return this.list()
  }
  private drop(state: State, found: Saved) {
    this.file.save({ ...state, items: state.items.filter((item) => item !== found) })
    this.active.delete(found.id)
  }
  private add(q: Extract<OutboxRequest, { action: 'add' }>) {
    if (!clip(q.id, 128) || !draftKeyOK(q.key, q.profile) || q.profile.startsWith('room:'))
      throw Error('Choose a valid chat.')
    if (!Array.isArray(q.files) || q.files.length > maxChatFiles) throw Error('Choose fewer attachments.')
    const text = words(q.text).trim()
    if (!text && !q.files.length) throw Error('Enter a message before sending.')
    const state = this.read()
    const owner = this.owner(state, q.profile)
    if (!owner) throw Error('Reconnect before sending. Your draft is saved.')
    if (state.items.some((item) => item.id === q.id)) throw Error('This message is already queued.')
    if (state.items.length >= maxItems)
      throw Error('Too many messages are queued. Reconnect or cancel one first.')
    const project =
      q.project && clip(q.project.id, 512) && typeof q.project.name === 'string' ? q.project : undefined
    this.file.save({
      owners: { ...state.owners, [q.profile]: owner },
      items: [
        ...state.items,
        {
          id: q.id,
          profile: q.profile,
          key: q.key,
          requested: clip(q.requested, 512),
          project: project && {
            id: project.id,
            name: project.name.slice(0, 512),
            key: project.key,
            ...(project.folder === true && { folder: true }),
          },
          owner,
          text,
          time: Date.now(),
          // Only access that Files already issued can be saved. A path from the renderer is never trusted.
          grants: q.files.map((id) => this.files.draftGrant(id)),
          options: {
            roomThread: clip(q.roomThread, 512),
            fresh: q.fresh === true || undefined,
            draftTitle: clip(q.draftTitle, 512),
            model: q.model,
            seedThread: q.seedThread === true || undefined,
            replyTo: validReply(q.replyTo),
          },
        },
      ],
    })
    this.active.add(q.id)
  }
  private find(profile: string, id: string) {
    const state = this.peekState()
    const item = this.own(state).find((row) => row.id === id && row.profile === profile)
    if (!item || this.journaled().has(id)) throw Error(gone)
    return { state, item }
  }
  async draft({ profile, id }: { profile: string; id: string }): Promise<Outgoing> {
    const { item } = this.find(profile, id)
    const files = await Promise.all(item.grants.map((grant) => this.files.recover(grant)))
    if (this.find(profile, id).item.text !== item.text) throw Error('The queued message changed.')
    return { ...item.options, project: item.project, profile, id, text: item.text, files, outbox: true }
  }
  /** Check before the journal opens an entry, so a second send of the same message leaves no trace. */
  expect(q: Pick<Outgoing, 'profile' | 'id' | 'outbox'>) {
    if (q.outbox) this.find(q.profile, q.id)
  }
  /** The journal owns the message from here. A removal that cannot be saved stops the send. */
  handoff(q: Pick<Outgoing, 'profile' | 'id' | 'outbox'>) {
    if (!q.outbox) return
    const state = this.read()
    const found = this.own(state).find((item) => item.id === q.id && item.profile === q.profile)
    if (!found) throw Error(gone)
    this.drop(state, found)
  }
  forget(profile: string) {
    const state = this.read()
    const { [profile]: owner, ...owners } = state.owners
    const items = state.items.filter((item) => item.profile !== profile)
    if (owner || items.length !== state.items.length) this.file.save({ owners, items })
  }
}
