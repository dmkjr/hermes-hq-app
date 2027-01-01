import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { string } from '../../src/shared/identity'
import type { GoneRun, HostStore, StoredChat, StoredRun } from './store'
import { HostError, type Fields, type HostFile, type HostMessage } from './types'

// Changes to what was already said: edit a message, ask for another answer, go back, and copy a chat.

/** What the host lends these changes. Each of them is the host's own way of doing it, so the rules stay in one place. */
export type HistoryHost<Shown = unknown> = {
  store: HostStore
  now(): number
  /** Throws when HQ is closing or this computer is read-only. */
  ready(): void
  chat(p: Fields): StoredChat
  held(sid: string): boolean
  /** Keeps new messages out of a chat while `work` runs, and starts what waits after it. */
  lock<T>(sid: string, work: () => Promise<T>): Promise<T>
  /** Ends the reply under way. Returns the messages it was given and never read. */
  stop(sid: string): Promise<string[]>
  /** The first row the reply under way answers. */
  answering(sid: string): number | undefined
  /** “Allow in this chat” counts no longer, and whether the chat holds web pages is read again. */
  forgetAnswers(sid: string, before: StoredChat): void
  /** The apps let go of their own sessions of this chat. */
  release(sid: string, providers: string[]): void
  /** Everyone who waits for this message hears that it ended. */
  calledOff(run: StoredRun, chat: StoredChat): void
  row(chat: StoredChat): Fields
  changed(chat: Pick<StoredChat, 'sid' | 'bot'>, action: string, more?: Fields): void
  /** What every client is shown of these files. */
  shown(files: HostFile[]): Promise<Shown>
  addUserRow(run: StoredRun): void
  /** `waiting` when something before it has to be answered first. */
  say(run: StoredRun, waiting: boolean, shown: Shown): void
  title(message: Pick<HostMessage, 'text' | 'files'>): string
  said(message: Pick<HostMessage, 'text' | 'files'>): string
  /** The chat's own folder for files, made when it is missing. */
  folder(chat: Pick<StoredChat, 'sid' | 'bot'>): Promise<string>
  /** Where files of a chat may be: in the Bot's folder, and out of its reach for messages it may not read. */
  places(chat: Pick<StoredChat, 'sid' | 'bot'>): { attached?: string[]; unread: string }
  archived(by?: By): HostError
  /** For a message the Bot read before its chat was changed or deleted. */
  gone(run: GoneRun): HostError
  /** A name that no other file of `used` has. */
  fileName(name: string, used: ReadonlySet<string>): string
  removeFolder(chat: Pick<StoredChat, 'sid' | 'bot'>): Promise<void>
}
type By = { phone: { id: string }; here(): void; check(bot: string, sid?: string): void }
type Way = 'edit' | 'again' | 'back'

const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const conflict = (message: string) => new HostError('CONFLICT', message)
const changedChat = () => conflict('The conversation changed. Reopen it before continuing.')
const notHere = () => conflict('This message is no longer in this chat.')
const cantRepeat = () => invalid('This message can’t be sent again.')
const longest = 1024 * 1024
const label = (value: unknown) => string(value).trim()
const isNotice = ({ id }: HostMessage) => id.startsWith('notice-')
const paths = (rows: Pick<HostMessage, 'files'>[]) => rows.flatMap((row) => (row.files ?? []).map((file) => file.path))

/** A row by its id, as history has it, or a person's message by the id it was sent with. */
function find(rows: HostMessage[], target: string) {
  const id = target.replace(/:(calls|end)$/, '')
  return rows.find((row) => row.id === id) ?? rows.find((row) => row.role === 'user' && row.run === target)
}

export class HistoryChanges<Shown> {
  /** Under way, by chat and message id, so that a request that comes twice is done once. */
  private readonly flights = new Map<string, Promise<Fields>>()
  constructor(private readonly host: HistoryHost<Shown>) {}

  private once(name: string, work: () => Promise<Fields>) {
    const flight = this.flights.get(name) ?? work().finally(() => this.flights.delete(name))
    this.flights.set(name, flight)
    return flight
  }

  // ------------------------------------------------- Edit, again, back

  async rewind(p: Fields, by?: By): Promise<Fields> {
    const { host } = this
    const chat = host.chat(p)
    by?.check(chat.bot, chat.sid)
    const way = p.action as Way
    if (!['edit', 'again', 'back'].includes(way)) throw invalid('Choose what to do with this message.')
    if (way === 'back') return this.cut(chat.sid, way, p, '', by)
    const id = string(p.idempotencyKey)
    if (!/^[\w.:-]{1,200}$/.test(id)) throw invalid('This message can’t be sent. Try again.')
    return this.once('rewind ' + chat.sid + ' ' + id, () => this.cut(chat.sid, way, p, id, by))
  }
  private async cut(sid: string, way: Way, p: Fields, id: string, by?: By): Promise<Fields> {
    const { host } = this
    const { store } = host
    const done = id && this.before(sid, id)
    if (done) return done
    const look = () => {
      host.ready()
      by?.here()
      const chat = store.getChat(sid)
      if (!chat) throw changedChat()
      by?.check(chat.bot, sid)
      if (chat.kind === 'job') throw invalid('This isn’t available for a scheduled run.')
      if (chat.archived)
        throw host.archived(by)
      if (label(p.expectedSessionId) !== chat.sessionId) throw changedChat()
      return { chat, ...this.plan(sid, way, p) }
    }
    // Refused before anything is stopped, whenever that is known.
    look()
    if (host.held(sid)) throw changedChat()
    return host.lock(sid, async () => {
      // One that was just being sent with this id is in the chat now.
      const done = id && this.before(sid, id)
      if (done) return done
      const unread = await host.stop(sid)
      const first = look()
      const shown = await host.shown(first.files)
      // Reading pictures takes a moment, and only what is true now counts.
      const { chat, from, messages, text, files } = look()
      const at = host.now()
      const waiting = store.runsIn(['waiting'], sid)
      const sentAgain = messages.map((row) => row.run)
      const providers = store.resumeProviders(sid)
      const next = id ? { run: id, sid, text, files, model: '', job: '', phone: by?.phone.id ?? '', created: at } : undefined
      const { gone, lost } = store.tx(() => {
        const cut = store.cutChat(sid, from, [...unread, ...waiting.map((run) => run.run)], sentAgain, at)
        const queued = store.runsIn(['waiting'], sid).length > 0
        const first = chat.kind === 'side' ? store.firstSaid(sid) : undefined
        store.saveChat(sid, { preview: this.preview(store.lastSaid(sid)), derived: first ? host.title(first) : '' })
        if (next) {
          // As with any other message, it takes its place in the chat when nothing is ahead of it.
          store.addRun({ ...next, state: 'waiting', ack: queued ? 'queued' : 'started' })
          if (!queued) host.addUserRow(store.getRun(id)!)
        }
        return cut
      })
      host.forgetAnswers(sid, chat)
      host.release(sid, providers)
      const dropped = waiting.filter((run) => !store.getRun(run.run))
      for (const run of dropped) host.calledOff(run, chat)
      const now = store.getChat(sid)!
      host.changed(chat, 'reset', {
        reason: 'startedOver', change: 'rewind', sessionId: now.sessionId, previousSessionId: chat.sessionId, notRead: lost,
      })
      if (next) {
        host.say(store.getRun(id)!, store.getRun(id)!.ack === 'queued', shown)
        host.changed(chat, 'send')
      }
      const reply = {
        ok: true, key: sid, sessionId: now.sessionId,
        ...(next ? { runId: id, status: store.getRun(id)!.ack } : { text, files: files.map((file) => file.name) }),
        entry: host.row(now),
      }
      const kept = new Set(paths([...store.messages(sid), ...store.runsIn(['waiting'], sid), { files: next?.files }]))
      await this.dropFiles(chat, [...paths(gone), ...paths(dropped)].filter((path) => !kept.has(path)))
      return reply
    })
  }
  /** The answer to a request that was already done. */
  private before(sid: string, id: string): Fields | undefined {
    const { host } = this
    const run = host.store.getRun(id)
    if (run) {
      if (run.sid !== sid) throw changedChat()
      const chat = host.store.getChat(sid)!
      return { ok: true, key: sid, sessionId: chat.sessionId, runId: id, status: run.ack, entry: host.row(chat) }
    }
    const gone = host.store.goneRun(id, sid)
    if (gone?.read) throw host.gone(gone)
    return undefined
  }
  /** Where the chat is cut, whose messages are done with, and what is sent in their place. */
  private plan(sid: string, way: Way, p: Fields) {
    const { store } = this.host
    const rows = store.messages(sid)
    const target = this.target(rows, way, label(p.targetId))
    const last = label(p.lastSentId)
    if (last) {
      const seen = rows.find((row) => row.role === 'user' && row.run === last)
      if (!seen || rows.findLast((row) => row.role === 'user')!.seq > seen.seq)
        throw conflict('This chat has newer messages. Look at them first, then try again.')
    }
    const refused = store.refused(sid)
    if (way === 'again') {
      const messages = (target.role === 'user' ? [target] : this.asked(rows, target)).filter((row) => !refused.has(row.run))
      if (!messages.length) throw cantRepeat()
      return {
        from: messages[0].seq, messages,
        text: messages.map((row) => row.text).filter((text) => text.trim()).join('\n\n'),
        files: messages.flatMap((row) => row.files ?? []),
      }
    }
    if (target.role !== 'user') throw invalid('Choose one of your own messages.')
    const files = target.files ?? []
    const text = way === 'edit' ? string(p.message) : target.text
    if (way === 'edit') {
      if (!text.trim() && !files.length) throw invalid('Write a message or add a file.')
      if (text.length > longest) throw invalid('This message is too long. Attach it as a file instead.')
      // The files of such a message were put where no Bot reads them.
      if (files.length && refused.has(target.run)) throw cantRepeat()
    }
    return { from: target.seq, messages: [target], text, files }
  }
  private target(rows: HostMessage[], way: Way, id: string) {
    if (!id) {
      if (way !== 'again') throw notHere()
      // What the person said last without an answer comes before an older reply.
      const newest = rows.findLast((row) => !isNotice(row))
      if (!newest) throw cantRepeat()
      return newest.role === 'user' ? this.group(rows, newest).at(-1)! : newest
    }
    const found = find(rows, id)
    if (!found || isNotice(found)) throw notHere()
    return found
  }
  /** The messages right before a reply that it answers. */
  private asked(rows: HostMessage[], reply: HostMessage) {
    const newest = rows.findLast((row) => row.role === 'user' && row.seq < reply.seq)
    return newest ? this.group(rows, newest) : []
  }
  /** A person's message and those just before it, with nothing of the Bot between them. */
  private group(rows: HostMessage[], last: HostMessage) {
    const group: HostMessage[] = []
    for (let i = rows.indexOf(last); i >= 0; i--) {
      if (isNotice(rows[i])) continue
      if (rows[i].role !== 'user') break
      group.unshift(rows[i])
    }
    return group
  }
  private preview(row?: HostMessage) {
    return row ? this.host.said(row).slice(0, 300) : ''
  }
  /** Only files HQ put there itself. A Bot can write in its folder, so a link there must not lead a deletion elsewhere. */
  private async dropFiles(chat: StoredChat, files: string[]) {
    if (!files.length) return
    const { attached, unread } = this.host.places(chat)
    const real = async () => {
      if (!attached) return
      for (let i = 2; i <= attached.length; i++) if (!(await lstat(join(...attached.slice(0, i)))).isDirectory()) return
      return join(...attached)
    }
    const folder = await real().catch(() => undefined)
    for (const path of files)
      if (dirname(path) === folder || dirname(dirname(path)) === unread) await rm(path, { force: true }).catch(() => {})
  }

  // -------------------------------------------------------------- Branch

  async branch(p: Fields, by?: By): Promise<Fields> {
    const { host } = this
    const chat = host.chat({ key: p.key })
    by?.check(chat.bot, chat.sid)
    const key = string(p.newKey)
    if (!key.startsWith('agent:' + chat.bot + ':hq-') || !/:hq-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key))
      throw invalid('This chat can’t be copied.')
    return this.once('branch ' + key, () => this.copy(chat, key, p, by))
  }
  private async copy(chat: StoredChat, key: string, p: Fields, by?: By): Promise<Fields> {
    const { host } = this
    const { store } = host
    const look = () => {
      host.ready()
      by?.here()
      by?.check(chat.bot, chat.sid)
      const now = store.getChat(chat.sid)
      if (store.getChat(key)) throw changedChat()
      if (!now || now.sessionId !== chat.sessionId || host.held(chat.sid) || host.held(key)) throw changedChat()
      return now
    }
    const there = store.getChat(key)
    if (there) return { ok: true, ...host.row(there) }
    look()
    if (label(p.expectedSessionId) && label(p.expectedSessionId) !== chat.sessionId) throw changedChat()
    const name = label(p.label).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
    if (name.length > 120) throw invalid('Choose another chat title, up to 120 characters.')
    const rows = this.rowsFor(chat.sid, label(p.targetId))
    if (!rows.length) throw invalid('There is nothing to copy yet.')
    const to = { sid: key, bot: chat.bot }
    let made = false
    try {
      const copied = await this.copyFiles(chat, to, rows)
      const now = look()
      // `rows` holds everything the summary covers, or it would tell the copy about what was left out.
      const whole = now.summaryUpto > 0 && now.summaryUpto <= rows.at(-1)!.seq
      const fresh = this.renamed(rows, copied)
      const { snoozedUntil: _snoozed, ...extra } = now.extra
      store.tx(() => {
        store.copyChat(now.sid, key, host.now())
        for (const row of fresh) store.addMessage(key, row)
        const first = store.firstSaid(key)
        store.saveChat(key, {
          label: name || (now.kind === 'main' ? '' : now.label),
          namedBy: name ? (by?.phone.id ?? '') : now.kind === 'main' ? '' : now.namedBy,
          derived: first ? host.title(first) : '',
          preview: this.preview(store.lastSaid(key)),
          extra,
          summary: whole ? now.summary : '',
          summaryUpto: whole ? rows.filter((row) => row.seq <= now.summaryUpto).length : 0,
        })
      })
      made = true
    } finally {
      if (!made && !store.getChat(key)) await host.removeFolder(to)
    }
    host.changed(to, 'create')
    return { ok: true, ...host.row(store.getChat(key)!) }
  }
  private rowsFor(sid: string, target: string) {
    const { store } = this.host
    const wait = () => conflict('Wait for this reply to finish, or stop it first.')
    const all = store.messages(sid)
    const waiting = new Set(store.runsIn(['waiting'], sid).map((run) => run.run))
    // What is being answered, or still waits for that, is not part of the talk yet.
    const open = Math.min(this.host.answering(sid) ?? Infinity, all.find((row) => row.role === 'user' && waiting.has(row.run))?.seq ?? Infinity)
    let end = open
    if (target) {
      const found = find(all, target)
      if (!found && waiting.has(target)) throw wait()
      if (!found || isNotice(found)) throw notHere()
      if (found.seq >= open) throw wait()
      end = found.role === 'user' ? found.seq + 1 : (all.find((row) => row.role === 'user' && row.seq > found.seq)?.seq ?? Infinity)
    }
    const refused = store.refused(sid)
    return all.filter((row) => row.seq < Math.min(end, open) && !isNotice(row) && !refused.has(row.run))
  }
  /** The same rows under ids of their own. Nothing in the copy can be taken for a message of the original. */
  private renamed(rows: HostMessage[], files: Map<string, HostFile>): Omit<HostMessage, 'seq'>[] {
    const runs = new Map<string, string>()
    const name = (run: string) => {
      const next = runs.get(run) ?? 'hqb-' + randomUUID()
      runs.set(run, next)
      return next
    }
    return rows.map(({ seq: _seq, ...row }) => {
      const run = name(row.run)
      return {
        ...row, run,
        id: 'm-' + (row.role === 'user' ? createHash('sha256').update(run).digest('hex').slice(0, 32) : randomUUID()),
        ...(row.joined ? { joined: name(row.joined) } : {}),
        ...(row.files ? { files: row.files.map((file) => files.get(file.path) ?? file) } : {}),
      }
    })
  }
  private async copyFiles(from: StoredChat, to: Pick<StoredChat, 'sid' | 'bot'>, rows: HostMessage[]) {
    const copied = new Map<string, HostFile>()
    const files = rows.flatMap((row) => row.files ?? [])
    if (!files.length) return copied
    try {
      const [, ...parts] = this.host.places(from).attached ?? []
      // Where HQ kept this chat's files, also before the Bot had another folder. A link on the way there is not followed.
      const ours = async (folder: string) => {
        const root = parts.length && folder.endsWith(join(sep, ...parts)) ? folder.slice(0, -join(sep, ...parts).length) : ''
        const [there, top] = await Promise.all([folder, root].map((path) => path && realpath(path).catch(() => '')))
        return !!there && !!top && there === join(top, ...parts)
      }
      const kept = new Map<string, boolean>()
      const used = new Set<string>()
      const folder = await this.host.folder(to)
      for (const file of files) {
        if (copied.has(file.path)) continue
        const source = dirname(file.path)
        if (!kept.has(source)) kept.set(source, await ours(source))
        const name = this.host.fileName(basename(file.path), used)
        used.add(name.toLowerCase())
        const path = join(folder, name)
        copied.set(file.path, { ...file, path })
        const bytes = kept.get(source) ? await contents(file.path) : undefined
        // One that is no longer there keeps its name in the chat, as it does in the original.
        if (bytes) await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
      }
      return copied
    } catch {
      throw new HostError('UNAVAILABLE', 'HQ couldn’t copy this chat. Check that this Mac has free space.')
    }
  }
}

/** The file itself. A link in its place could bring something private into the Bot's folder. */
async function contents(path: string) {
  let file
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return
    throw error
  }
  try {
    const { size } = await file.stat()
    return (await file.stat()).isFile() && size <= 64 * 1024 * 1024 ? await file.readFile() : undefined
  } finally {
    await file.close()
  }
}
