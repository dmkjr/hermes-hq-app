import { createHash } from 'node:crypto'
import { constants, lstatSync, type BigIntStats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { safeArtifactPath } from '../../src/shared/artifacts'
import type { HQChatFile } from '../../src/shared/hqHost'
import { record, string } from '../../src/shared/identity'
import { attachmentOf, linkedPath, localLink } from '../../src/shared/messages'
import { phonePictures } from './phoneRules'
import { SmallPictures } from './pictures'
import { lexical, locate, realRules, type Rules } from './policy'
import type { HostStore, StoredChat } from './store'
import type { TaskFiles } from './tasks'
import { HostError, type Fields, type HostFile, type HostMessage, type ShrinkPicture } from './types'

// The files of a chat: what its Bot made or named, and what the person sent. The chat's own rows say which. A phone gets an
// id for each and never names a place on this Mac, and every read asks the rows again.

const MiB = 1024 * 1024
const limits = { file: 20 * MiB, piece: MiB, rows: 200, written: 10 }
const pictures = /^image\/(?:jpeg|png|gif|webp|heic|heif|bmp|tiff)$/
const extraTypes: Record<string, string> = { heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff' }

const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const unlisted = () => new HostError('NOT_FOUND', 'This file is no longer in this chat.')
const gone = () => new HostError('NOT_FOUND', 'This file is no longer there.')
const changed = () => new HostError('CONFLICT', 'This file changed while it was opening. Try again.')
const large = () => invalid('This file is larger than 20 MB. Open it on your Mac.')
const noPicture = () => invalid('This picture can’t be shown here.')

type Kind = HQChatFile['kind']
type Said = { raw: string; kind: Kind; messageId: string; at: number; name?: string; mime?: string; written?: string }
type Found = HQChatFile & { path: string; /** The name a Bot used for it in a call. */ raw?: string; inside: boolean }
type Row = Pick<HostMessage, 'id' | 'role' | 'at' | 'run' | 'text' | 'calls' | 'call' | 'files'>
type Deps = {
  store: Pick<HostStore, 'db' | 'getChat' | 'chats' | 'getBot'>
  home: string
  dataDir: string
  platform: NodeJS.Platform
  shrink?: ShrinkPicture
}
type Caller = { here(): void }

/** The files a finished call wrote. A deletion leaves none. */
function madeBy({ name, input }: { name: string; input: unknown }): string[] {
  const fields = record(input)
  const paths =
    name === 'write_file' || name === 'edit_file' ? [fields.path]
    : name === 'Write' || name === 'Edit' ? [fields.file_path]
    : name === 'NotebookEdit' ? [fields.notebook_path]
    : name === 'edit_files' && Array.isArray(fields.changes) ? fields.changes.map(record).filter(({ kind }) => kind !== 'delete').map(({ path }) => path)
    : []
  return paths.filter((path): path is string => typeof path === 'string' && !!path)
}
/** Links to files in a Bot's text, as `fileLinks` finds them, with the exact words of each. */
/** `[label](place)` in one pass. A Bot can write a great many brackets, and nothing else runs meanwhile. */
export function linksIn(text: string) {
  const found: string[] = []
  const next = (mark: string, start: number, known: number) => {
    if (known >= start) return known
    const at = text.indexOf(mark, start)
    return at < 0 ? text.length : at
  }
  // Where the last link ended, and the next closing bracket and end of line, so that nothing is looked for twice.
  let from = 0
  let close = -1
  let line = -1
  for (let at = text.indexOf(']('); at >= 0; at = text.indexOf('](', at + 2)) {
    let open = at - 1
    while (open >= from && !'[]\n'.includes(text[open])) open--
    if (open < from || text[open] !== '[') continue
    const start = at + 2
    close = next(')', start, close)
    line = next('\n', start, line)
    if (close === text.length) break
    if (close === start || line < close) continue
    found.push(text.slice(start, close))
    from = close + 1
  }
  return found
}
function namedIn(text: string) {
  return linksIn(text).flatMap((written) => {
    if (!localLink(written)) return []
    try {
      return [{ raw: linkedPath(written)!, written }]
    } catch {
      return []
    }
  })
}
const revisionOf = (info: BigIntStats) =>
  createHash('sha256').update([info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')).digest('hex').slice(0, 32)
const lookAt = (path: string) => lstat(path, { bigint: true }).catch(() => undefined)
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export class BotFiles {
  private readonly small: SmallPictures
  constructor(private readonly deps: Deps) {
    this.small = new SmallPictures(deps.shrink)
  }

  readonly methods = {
    'hq.files.list': { scope: 'read' as const, run: (p: Fields, by?: Caller) => this.list(p, !!by) },
    'hq.files.read': { scope: 'read' as const, run: (p: Fields, by?: Caller) => this.read(p, by) },
  }

  /** `path` only for windows on this Mac. */
  async list(p: Fields, phone: boolean): Promise<{ files: HQChatFile[]; more: boolean }> {
    const sid = string(p.sessionKey), bot = string(p.agentId)
    if (!sid === !bot) throw invalid('Choose a chat or a Bot to see its files.')
    if (bot && !this.deps.store.getBot(bot)) throw new HostError('NOT_FOUND', 'This Bot is no longer available. Refresh Bots and try again.')
    const found: Found[] = []
    if (sid) found.push(...this.inChat(this.chat(sid)))
    else
      for (const chat of this.deps.store.chats({ bot })) {
        found.push(...this.inChat(chat))
        // A Bot with years of chats must not hold up the rest of HQ.
        await new Promise((next) => setImmediate(next))
      }
    found.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
    const page = found.slice(0, limits.rows)
    this.addNames(page)
    return {
      files: page.map(({ raw: _raw, inside: _inside, path, ...file }) => ({ ...file, ...(phone ? {} : { path }) })),
      more: found.length > page.length,
    }
  }
  /** For Tasks, which keeps lists of files of its own. */
  readonly forTasks: TaskFiles = {
    /** Only what a Bot keeps in its own folder can be on a task. */
    own: (bot, raw) => {
      const folder = this.deps.store.getBot(bot)?.folder
      const rules = folder && this.rules(folder)
      const found = rules && this.place(raw, 'named', rules)
      if (!rules || !found || found.state === 'missing') throw new HostError('NOT_FOUND', 'This file isn’t in the Bot’s own folder. Put a copy there first.')
      if (found.state === 'tooLarge') throw large()
      return { folder: rules.folder, path: found.path, name: basename(found.path), size: found.size }
    },
    part: async (path, p, by, still) => {
      const { offset, revision } = p
      if ((offset === undefined) !== (revision === undefined) || (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || typeof revision !== 'string')))
        throw invalid('This part of the file can’t be opened. Open the file again.')
      const start = (offset as number | undefined) ?? 0
      const got = await this.bytes(path, start, limits.piece, revision as string | undefined)
      by?.here()
      if (still() !== path) throw changed()
      const next = start + got.data.length
      return { size: got.size, revision: got.revision, offset: start, data: got.data.toString('base64'), next: next < got.size ? next : null }
    },
  }
  /** The real place of a file that this chat has now. */
  find(sid: string, id: string) {
    const file = this.inChat(this.chat(sid)).find((one) => one.id === id)
    if (!file) throw unlisted()
    if (file.state === 'missing') throw gone()
    const folder = this.deps.store.getBot(file.agentId)?.folder
    return { ...file, folder: file.inside && folder ? this.rules(folder)!.folder : dirname(file.path) }
  }
  async read(p: Fields, by?: Caller): Promise<Fields> {
    const sid = string(p.sessionKey), id = string(p.id)
    if (!sid || !id) throw unlisted()
    const { offset, revision } = p
    const small = p.small === true
    if (!small && ((offset === undefined) !== (revision === undefined) ||
        (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || typeof revision !== 'string'))))
      throw invalid('This part of the file can’t be opened. Open the file again.')
    const file = this.find(sid, id)
    if (small && !file.picture) throw noPicture()
    if (file.state === 'tooLarge') throw large()
    const start = small ? 0 : ((offset as number | undefined) ?? 0)
    const got = await this.bytes(file.path, start, small ? limits.file : limits.piece, small ? undefined : (revision as string | undefined))
    by?.here()
    // The chat, its Bot's folder or a link on the way may be different by now.
    if (this.find(sid, id).path !== file.path) throw changed()
    const about = { id, name: file.name, mime: file.mime, size: got.size, revision: got.revision }
    if (!small) {
      const next = start + got.data.length
      return { ...about, offset: start, data: got.data.toString('base64'), next: next < got.size ? next : null }
    }
    const copy = await this.small.bytes(got.revision, got.data, file.mime)
    by?.here()
    if (!copy || copy.data.length * 0.75 > phonePictures) throw noPicture()
    return { ...about, mime: copy.mime, small: true, data: copy.data }
  }

  /** Reads one ordinary file at exactly this place. A link that appears meanwhile, or another file, ends it. */
  async bytes(path: string, start: number, most: number, expected?: string) {
    const before = await lookAt(path)
    if (!before?.isFile()) throw gone()
    if (before.size > limits.file) throw large()
    const revision = revisionOf(before)
    if (expected !== undefined && expected !== revision) throw changed()
    if (start > Number(before.size)) throw changed()
    let handle
    try {
      handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    } catch (error) {
      throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? gone() : changed()
    }
    try {
      const same = async () => {
        const [opened, there, real] = await Promise.all([handle.stat({ bigint: true }), lookAt(path), realpath(path).catch(() => '')])
        return opened.isFile() && revisionOf(opened) === revision && !!there?.isFile() && revisionOf(there) === revision && this.isHere(real, path)
      }
      if (!(await same())) throw changed()
      const data = Buffer.alloc(Math.min(most, Number(before.size) - start))
      for (let at = 0; at < data.length; ) {
        const { bytesRead } = await handle.read(data, at, data.length - at, start + at)
        if (!bytesRead) throw changed()
        at += bytesRead
      }
      if (!(await same())) throw changed()
      return { data, revision, size: Number(before.size) }
    } finally {
      await handle.close()
    }
  }
  /** The disk may spell a name in another way, but every folder on the way must be the real one. */
  private isHere(real: string, path: string) {
    return real === path || (!!real && real.normalize('NFC') === path.normalize('NFC'))
  }

  // ------------------------------------------------------- What a chat has

  private chat(sid: string) {
    const chat = this.deps.store.getChat(sid)
    if (!chat) throw new HostError('NOT_FOUND', 'This chat is no longer available.')
    return chat
  }
  private rules(folder: string): Rules | undefined {
    try {
      return realRules({ home: this.deps.home, dataDir: this.deps.dataDir, folder, platform: this.deps.platform })
    } catch {
      return
    }
  }
  /** Only rows that can hold a file, and without the text of results. */
  private rows(sid: string): Row[] {
    const rows = this.deps.store.db.prepare(
      `SELECT id, role, at, run, data, CASE WHEN role='assistant' THEN text ELSE '' END AS text FROM messages WHERE sid=? AND (role='tool'
       OR (role='user' AND instr(data,'"files"')>0) OR (role='assistant' AND (instr(data,'"calls"')>0 OR instr(text,'](')>0))) ORDER BY seq`,
    ).all(sid) as Record<string, unknown>[]
    return rows.map(({ data, ...row }) => {
      let more: Partial<HostMessage> = {}
      try {
        more = JSON.parse(string(data))
      } catch {
        // A damaged row names nothing.
      }
      return { ...(row as Pick<Row, 'id' | 'role' | 'at' | 'run' | 'text'>), calls: more.calls, call: more.call, files: more.files }
    })
  }
  private said(sid: string): Said[] {
    const found: Said[] = []
    /** Calls without a result yet. A provider may use an id again later. */
    const open = new Map<string, { messageId: string; paths: string[] }>()
    for (const row of this.rows(sid)) {
      if (row.role === 'user')
        for (const file of (row.files ?? []) as HostFile[]) found.push({ raw: file.path, kind: 'sent', messageId: row.id, at: row.at, name: file.name, mime: file.mime })
      if (row.role === 'assistant') {
        // HQ's own remarks are not the Bot's.
        if (!row.id.startsWith('notice-')) for (const one of namedIn(row.text)) found.push({ ...one, kind: 'named', messageId: row.id, at: row.at })
        for (const call of row.calls ?? []) open.set(row.run + '\n' + call.id, { messageId: row.id, paths: madeBy(call) })
      }
      if (row.role === 'tool' && row.call) {
        const key = row.run + '\n' + row.call.id
        const call = open.get(key)
        open.delete(key)
        if (call && !row.call.error) for (const raw of call.paths) found.push({ raw, kind: 'made', messageId: call.messageId, at: row.at })
      }
    }
    return found
  }
  private inChat(chat: StoredChat): Found[] {
    const folder = this.deps.store.getBot(chat.bot)?.folder
    const rules = folder && this.rules(folder)
    if (!rules) return []
    const rank: Record<Kind, number> = { sent: 0, named: 1, made: 2 }
    const files = new Map<string, Found>()
    const places = new Map<string, ReturnType<BotFiles['place']>>()
    for (const one of this.said(chat.sid)) {
      const key = one.kind === 'made' ? 'made ' + one.raw : one.raw
      if (!places.has(key)) places.set(key, this.place(one.raw, one.kind, rules))
      const place = places.get(key)
      if (!place) continue
      const before = files.get(place.path)
      const best = !before || rank[one.kind] > rank[before.kind] ? one.kind : before.kind
      const late = !before || one.at >= before.at
      const written = before?.written ?? []
      if (one.written && !written.includes(one.written) && written.length < limits.written) written.push(one.written)
      const name = one.name ?? before?.name ?? basename(place.path)
      const mime = one.mime ?? before?.mime ?? typeOf(place.path)
      files.set(place.path, {
        id: 'f-' + createHash('sha256').update(chat.sid + '\n' + place.path).digest('hex').slice(0, 32),
        sessionKey: chat.sid, agentId: chat.bot, messageId: late ? one.messageId : before.messageId,
        name, mime, size: place.size, at: late ? one.at : before.at, kind: best, picture: pictures.test(mime), state: place.state,
        written, path: place.path, inside: place.inside, ...(one.kind === 'made' ? { raw: one.raw } : before?.raw ? { raw: before.raw } : {}),
      })
    }
    return [...files.values()]
  }
  /** Where a file really is, or nothing when this chat may not show it. */
  private place(raw: string, kind: Kind, rules: Rules): { path: string; inside: boolean; size: number; state: HQChatFile['state'] } | undefined {
    try {
      const { path, inside, own, private: closed, network } = locate(raw, rules)
      // The preview on this Mac refuses keys such as `.env` too, so listing one would promise what nobody gets.
      if (own || closed || network || !safeArtifactPath(path)) return
      // Outside its folder a file counts only when the Bot wrote it, and only at the very place that call named.
      if (!inside && (kind !== 'made' || !this.isHere(path, lexical(raw, rules)))) return
      let info
      try {
        info = lstatSync(path)
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT' && inside ? { path, inside, size: 0, state: 'missing' } : undefined
      }
      return info.isFile() ? { path, inside, size: info.size, state: info.size > limits.file ? 'tooLarge' : 'ok' } : undefined
    } catch {
      return
    }
  }
  /** Bots often write a file and then only say its name. Those words can open it too. */
  private addNames(page: Found[]) {
    const chats = new Map<string, Found[]>()
    for (const file of page) if (file.raw) chats.set(file.sessionKey, [...(chats.get(file.sessionKey) ?? []), file])
    for (const [sid, files] of chats) {
      const text = (this.deps.store.db.prepare(`SELECT text FROM messages WHERE sid=? AND role='assistant' AND text<>'' AND id NOT LIKE 'notice-%'`)
        .all(sid) as { text: string }[]).map((row) => row.text).join('\n\n')
      for (const file of files) {
        const last = basename(file.path)
        // Two files with one name would open the wrong one.
        const alone = files.filter((other) => basename(other.path) === last).length === 1
        for (const words of new Set([file.raw!, ...(alone ? [last] : [])])) {
          if (!/[./\\]/.test(words) || file.written.includes(words) || file.written.length >= limits.written || !text.includes(words)) continue
          if (new RegExp('(?<![\\p{L}\\p{N}_./\\\\~-])' + escaped(words) + '(?!\\.?[\\p{L}\\p{N}_/\\\\-])', 'u').test(text)) file.written.push(words)
        }
      }
    }
  }
}
const typeOf = (path: string) => extraTypes[path.split('.').pop()!.toLowerCase()] ?? attachmentOf(path).mime
