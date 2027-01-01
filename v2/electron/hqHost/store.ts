import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import type { HQAccess, HQBot, HQModelChoice, HQProviderID } from '../../src/shared/hqHost'
import { HostError, type Fields, type HostFile, type HostMessage } from './types'

/** Goes up with every change to the tables below. A newer file is refused. */
export const storeVersion = 6

export type StoredBot = HQBot & {
  /** The order Bots were made in. The first is the default. */
  order: number
  /** A `data:` picture, or one letter or emoji. */
  avatar: string
  emoji: string
  description: string
  memory: string
  memoryAt: number
  instructionsAt: number
}
export type StoredChat = {
  sid: string
  bot: string
  /** Stays the same until a reset. */
  sessionId: string
  kind: 'main' | 'side' | 'job'
  label: string
  /** The paired phone that gave it its name, or empty. */
  namedBy: string
  derived: string
  /** `<provider>/<model>`, or empty to follow the Bot. */
  model: string
  effort: string
  archived: boolean
  pinned: boolean
  /** The project it is in, or empty. */
  project: string
  /** Opened from another page, such as a task. Left out of the lists of chats. */
  hidden: boolean
  unreadAt: number
  /** Icon, colour, group and snooze. HQ keeps them and gives them back. */
  extra: Fields
  preview: string
  lastSeq: number
  count: number
  created: number
  updated: number
  resets: number
  summary: string
  /** The newest row the summary covers. */
  summaryUpto: number
}
export type RunState =
  /** Saved, not started. It has a row in the chat only once its turn has come. */
  | 'waiting'
  /** Answered in the reply of another message, which it was sent during or together with. */
  | 'steered'
  | 'running'
  | 'done'
  | 'stopped'
  | 'failed'
  | 'interrupted'
  | 'cancelled'
export type StoredRun = {
  run: string
  sid: string
  state: RunState
  text: string
  files: HostFile[]
  /** A job may name its own model for one run. */
  model: string
  job: string
  /** The paired phone it came from, or empty for this computer. */
  phone: string
  /** The message row in the chat, once it is there. */
  row: string
  /** The status the sender was given. */
  ack: string
  created: number
  started: number
  ended: number
  code: string
  error: string
  /** What had been written so far, for a crash. */
  partial: string
  /** The Bot has read it. */
  heard: boolean
}
/** A message whose chat was started over or deleted. */
export type GoneRun = { run: string; read: boolean; reason: 'startedOver' | 'deleted'; /** Only part of the chat went. */ change?: 'rewind' }
export type Resume = { token: string; upto: number }

/** What belongs to no single Bot, such as what the person wrote about themselves. */
const settings = 'CREATE TABLE settings(name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;'
/** Ids of messages from chats that are gone, so that a late question about one gets a true answer. */
const goneRuns = `CREATE TABLE gone(run TEXT PRIMARY KEY, sid TEXT NOT NULL, read INTEGER NOT NULL, reason TEXT NOT NULL,
  at INTEGER NOT NULL) WITHOUT ROWID;`
const projects = `CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);`
const projectIndex = 'CREATE INDEX chats_project ON chats(project);'
/**
 * `documents` are small shared pages, such as the board of Tiles, each with a revision of its own. `tile_files` gives a
 * file on the board an id, so that no path leaves this computer. `app_bots` are the Bots that may use connected apps.
 */
const shared = `CREATE TABLE documents(name TEXT PRIMARY KEY, revision INTEGER NOT NULL, value TEXT NOT NULL, updated INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE tile_files(id TEXT PRIMARY KEY, bot TEXT NOT NULL, path TEXT NOT NULL, created INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT '',
  UNIQUE(bot, path));
CREATE TABLE tasks(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, bot TEXT NOT NULL DEFAULT '', chat TEXT NOT NULL DEFAULT '',
  request TEXT NOT NULL DEFAULT '', value TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX tasks_chat ON tasks(chat);
CREATE UNIQUE INDEX tasks_request ON tasks(request) WHERE request<>'';
CREATE TABLE task_files(id TEXT PRIMARY KEY, task TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0, path TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL);
CREATE INDEX task_files_task ON task_files(task);
CREATE TABLE app_bots(bot TEXT PRIMARY KEY) WITHOUT ROWID;`
const schema = `
CREATE TABLE bots(
  ord INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  instructions TEXT NOT NULL, instructions_at INTEGER NOT NULL, access TEXT NOT NULL, folder TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, revision INTEGER NOT NULL,
  avatar TEXT NOT NULL DEFAULT '', emoji TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
  memory TEXT NOT NULL DEFAULT '', memory_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE chats(
  sid TEXT PRIMARY KEY, bot TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '', derived TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
  unread_at INTEGER NOT NULL DEFAULT 0, extra TEXT NOT NULL DEFAULT '{}', preview TEXT NOT NULL DEFAULT '',
  last_seq INTEGER NOT NULL DEFAULT 0, count INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
  updated INTEGER NOT NULL, resets INTEGER NOT NULL DEFAULT 0, summary TEXT NOT NULL DEFAULT '',
  summary_upto INTEGER NOT NULL DEFAULT 0, named_by TEXT NOT NULL DEFAULT '',
  project TEXT NOT NULL DEFAULT '', hidden INTEGER NOT NULL DEFAULT 0);
CREATE INDEX chats_bot ON chats(bot, updated DESC);
${projectIndex}
CREATE TABLE messages(
  sid TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL UNIQUE, run TEXT NOT NULL, role TEXT NOT NULL,
  at INTEGER NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(sid, seq)) WITHOUT ROWID;
CREATE INDEX messages_run ON messages(run);
CREATE TABLE runs(
  ord INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL UNIQUE, sid TEXT NOT NULL, state TEXT NOT NULL,
  text TEXT NOT NULL, files TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', job TEXT NOT NULL DEFAULT '',
  row TEXT NOT NULL DEFAULT '', ack TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL,
  started INTEGER NOT NULL DEFAULT 0, ended INTEGER NOT NULL DEFAULT 0, code TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '', partial TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  heard INTEGER NOT NULL DEFAULT 0);
CREATE INDEX runs_open ON runs(state, ord);
CREATE INDEX runs_sid ON runs(sid, ord);
CREATE TABLE resumes(
  sid TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, token TEXT NOT NULL,
  upto INTEGER NOT NULL, PRIMARY KEY(sid, provider, model));
${settings}
${goneRuns}
${projects}
${shared}
`
/** What each version added, by the version that has it. A step runs once, for files older than it, and is never changed. */
const steps: [number, string][] = [
  [2, settings + ' CREATE INDEX IF NOT EXISTS messages_run ON messages(run);'],
  [3, `ALTER TABLE runs ADD COLUMN phone TEXT NOT NULL DEFAULT '';`],
  [4, `ALTER TABLE runs ADD COLUMN heard INTEGER NOT NULL DEFAULT 0; UPDATE runs SET heard=1 WHERE state IN ('done','steered');
    ALTER TABLE chats ADD COLUMN named_by TEXT NOT NULL DEFAULT ''; ${goneRuns}`],
  [5, `${projects} ALTER TABLE chats ADD COLUMN project TEXT NOT NULL DEFAULT ''; ${projectIndex}`],
  [6, `${shared} ALTER TABLE chats ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;`],
]
type Row = Record<string, unknown>
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const number = (value: unknown) => (typeof value === 'number' ? value : 0)
function parsed<T>(value: unknown, otherwise: T): T {
  try {
    return JSON.parse(text(value)) as T
  } catch {
    return otherwise
  }
}
const newer = () =>
  new HostError('NEWER_DATA', 'A newer version of HQ saved these Bots. Update HQ to open them. Nothing was changed.')

/** SQLite keeps `user_version` in its header, so a newer file can be refused before it is opened. */
function headerVersion(path: string) {
  const file = openSync(path, 'r')
  try {
    const head = Buffer.alloc(64)
    const read = readSync(file, head, 0, 64, 0)
    if (!read) return 0
    if (read < 64 || head.toString('latin1', 0, 15) !== 'SQLite format 3')
      throw new HostError('DAMAGED_DATA', 'HQ couldn’t read its saved Bots. The file was left as it is.')
    return head.readUInt32BE(60)
  } finally {
    closeSync(file)
  }
}

/** A copy still holds chats that the person deletes later, so none is kept for ever. */
const keepCopies = 30 * 24 * 60 * 60_000
/** The file as it was, for the day an upgrade turns out wrong. No connection may be open: closing a file drops SQLite's locks. */
function keepCopy(path: string, version: number) {
  const copy = `${path}.v${version}`
  const part = copy + '.part'
  try {
    rmSync(part, { force: true })
    copyFileSync(path, part, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    chmodSync(part, 0o600)
    const now = new Date()
    utimesSync(part, now, now)
    const file = openSync(part, 'r+')
    try {
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    renameSync(part, copy)
  } catch (error) {
    rmSync(part, { force: true })
    throw error
  }
}
function dropOldCopies(path: string) {
  try {
    const dir = dirname(path)
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(basename(path) + '.v') || !/\.v\d+$/.test(name)) continue
      const copy = join(dir, name)
      if (Date.now() - statSync(copy).mtimeMs > keepCopies) rmSync(copy, { force: true })
    }
  } catch {
    // Tried again the next time HQ opens.
  }
}

/** Bots, chats, rows and waiting messages, in one private file. Every write here is one transaction. */
export class HostStore {
  readonly db: DatabaseSync
  readonly path: string
  private statements = new Map<string, StatementSync>()
  private depth = 0
  private closed = false

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    this.path = join(dir, 'host.db')
    if (existsSync(this.path)) {
      if (headerVersion(this.path) > storeVersion) throw newer()
    } else closeSync(openSync(this.path, 'a', 0o600))
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(this.path)
      // The header can lag behind a write-ahead log that an earlier crash left.
      const version = number(db.prepare('PRAGMA user_version').get()?.user_version)
      if (version > storeVersion) throw newer()
      if (version && version < storeVersion) {
        // What an earlier crash left beside the file belongs in the copy too.
        const log = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
        if (log?.busy) throw Error('busy')
        db.close()
        keepCopy(this.path, version)
        db = new DatabaseSync(this.path)
      }
      chmodSync(this.path, 0o600)
      db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON')
      if (!version) db.exec(`BEGIN IMMEDIATE; ${schema} PRAGMA user_version=${storeVersion}; COMMIT`)
      else if (version < storeVersion)
        db.exec(`BEGIN IMMEDIATE; ${steps.flatMap(([added, sql]) => (version < added ? [sql] : [])).join('\n')} PRAGMA user_version=${storeVersion}; COMMIT`)
    } catch (error) {
      try {
        db?.close()
      } catch {
        // It was closed for the copy.
      }
      if (error instanceof HostError) throw error
      throw new HostError('DAMAGED_DATA', 'HQ couldn’t open its saved Bots. The file was left as it is.')
    }
    this.db = db
    dropOldCopies(this.path)
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.statements.clear()
    this.db.close()
  }
  get open() {
    return !this.closed
  }
  /** All or nothing. A call inside another joins it. */
  tx<T>(work: () => T): T {
    if (this.depth) return work()
    this.db.exec('BEGIN IMMEDIATE')
    this.depth++
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // SQLite already rolled back, for example on a full disk.
      }
      throw error
    } finally {
      this.depth--
    }
  }
  private sql(source: string) {
    let statement = this.statements.get(source)
    if (!statement) this.statements.set(source, (statement = this.db.prepare(source)))
    return statement
  }
  private one(source: string, ...values: SQLInputValue[]) {
    return this.sql(source).get(...values) as Row | undefined
  }
  private all(source: string, ...values: SQLInputValue[]) {
    return this.sql(source).all(...values) as Row[]
  }
  private do(source: string, ...values: SQLInputValue[]) {
    return Number(this.sql(source).run(...values).changes)
  }
  private set(table: string, key: string, id: string, columns: Record<string, SQLInputValue>) {
    const names = Object.keys(columns)
    if (!names.length) return 0
    return this.do(
      `UPDATE ${table} SET ${names.map((name) => name + '=?').join(',')} WHERE ${key}=?`,
      ...Object.values(columns),
      id,
    )
  }

  // ------------------------------------------------------------------ Bots
  // A local grant belongs to one incarnation of the Bot and its current revision. An older HQ
  // editing the Bot cannot silently carry a grant forward. Backups omit these private settings.
  private static readonly botRows = `SELECT bots.*, EXISTS(
    SELECT 1 FROM settings WHERE name='autoApprove.' || bots.ord AND value=CAST(bots.revision AS TEXT)
  ) AS automatic FROM bots`
  private bot = (row: Row): StoredBot => ({
    id: text(row.id),
    name: text(row.name),
    instructions: text(row.instructions),
    access: text(row.access) as HQAccess,
    ...(row.access === 'full' && row.automatic === 1 && { autoApprove: true }),
    folder: text(row.folder),
    ...(row.model
      ? {
          model: {
            provider: text(row.provider) as HQProviderID,
            model: text(row.model),
            ...(row.effort ? { effort: text(row.effort) } : {}),
          },
        }
      : {}),
    revision: number(row.revision),
    order: number(row.ord),
    avatar: text(row.avatar),
    emoji: text(row.emoji),
    description: text(row.description),
    memory: text(row.memory),
    memoryAt: number(row.memory_at),
    instructionsAt: number(row.instructions_at),
  })
  bots(): StoredBot[] {
    return this.all(HostStore.botRows + ' ORDER BY ord').map(this.bot)
  }
  getBot(id: string) {
    const row = this.one(HostStore.botRows + ' WHERE id=?', id)
    return row && this.bot(row)
  }
  addBot(bot: Omit<HQBot, 'revision'> & { emoji?: string; description?: string; avatar?: string }, at: number) {
    this.do(
      `INSERT INTO bots(id,name,instructions,instructions_at,access,folder,provider,model,effort,revision,emoji,description,avatar)
       VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?)`,
      bot.id, bot.name, bot.instructions, at, bot.access, bot.folder, bot.model?.provider ?? '',
      bot.model?.model ?? '', bot.model?.effort ?? '', bot.emoji ?? '', bot.description ?? '', bot.avatar ?? '',
    )
    if (bot.autoApprove && bot.access === 'full') this.grantAutoApproval(bot.id)
    return this.getBot(bot.id)!
  }
  private grantAutoApproval(id: string) {
    this.do(`INSERT OR REPLACE INTO settings(name,value) SELECT 'autoApprove.' || ord, CAST(revision AS TEXT) FROM bots WHERE id=? AND access='full'`, id)
  }
  /** Saves over exactly the revision the caller read. False when someone else saved first. */
  saveBot(
    id: string,
    revision: number,
    change: Partial<Pick<StoredBot, 'name' | 'instructions' | 'access' | 'autoApprove' | 'folder' | 'avatar' | 'emoji' | 'description'>> & {
      model?: HQModelChoice
    },
    at: number,
  ) {
    const { model, autoApprove, ...rest } = change
    const columns: Record<string, SQLInputValue> = { revision: revision + 1 }
    for (const [key, value] of Object.entries(rest)) if (value !== undefined) columns[key] = value
    if (rest.instructions !== undefined) columns.instructions_at = at
    if (model) Object.assign(columns, { provider: model.provider, model: model.model, effort: model.effort ?? '' })
    const names = Object.keys(columns)
    return this.tx(() => {
      const before = this.getBot(id)
      if (!before || before.revision !== revision) return false
      this.do(`UPDATE bots SET ${names.map((name) => name + '=?').join(',')} WHERE id=? AND revision=?`,
        ...Object.values(columns), id, revision)
      if ((model && (model.provider !== before.model?.provider || model.model !== before.model.model)) ||
        (rest.access !== undefined && rest.access !== before.access) || (rest.folder !== undefined && rest.folder !== before.folder) ||
        (autoApprove !== undefined && autoApprove !== !!before.autoApprove))
        this.do('DELETE FROM settings WHERE name=?', 'fallbacks.' + before.order)
      if ((autoApprove ?? before.autoApprove) && (rest.access ?? before.access) === 'full') this.grantAutoApproval(id)
      else if (before.autoApprove) this.do('DELETE FROM settings WHERE name=?', 'autoApprove.' + before.order)
      return true
    })
  }
  saveMemory(id: string, memory: string, at: number) {
    this.set('bots', 'id', id, { memory, memory_at: at })
  }
  about() {
    return text(this.one(`SELECT value FROM settings WHERE name='about'`)?.value)
  }
  saveAbout(value: string) {
    this.do(`INSERT OR REPLACE INTO settings(name,value) VALUES('about',?)`, value)
  }
  removeBot(id: string, lost: string[] = []) {
    this.tx(() => {
      for (const chat of this.chats({ bot: id })) this.removeChat(chat.sid, lost)
      this.do(`DELETE FROM settings WHERE name=(SELECT 'fallbacks.' || ord FROM bots WHERE id=?)`, id)
      this.do(`DELETE FROM settings WHERE name=(SELECT 'autoApprove.' || ord FROM bots WHERE id=?)`, id)
      this.do(`DELETE FROM settings WHERE name=(SELECT 'assistance.' || ord FROM bots WHERE id=?)`, id)
      this.do('DELETE FROM bots WHERE id=?', id)
    })
  }

  // ----------------------------------------------------------------- Chats
  private chat = (row: Row): StoredChat => ({
    sid: text(row.sid),
    bot: text(row.bot),
    sessionId: text(row.session_id),
    kind: text(row.kind) as StoredChat['kind'],
    label: text(row.label),
    namedBy: text(row.named_by),
    derived: text(row.derived),
    model: text(row.model),
    effort: text(row.effort),
    archived: !!row.archived,
    pinned: !!row.pinned,
    project: text(row.project),
    hidden: !!row.hidden,
    unreadAt: number(row.unread_at),
    extra: parsed<Fields>(row.extra, {}),
    preview: text(row.preview),
    lastSeq: number(row.last_seq),
    count: number(row.count),
    created: number(row.created),
    updated: number(row.updated),
    resets: number(row.resets),
    summary: text(row.summary),
    summaryUpto: number(row.summary_upto),
  })
  getChat(sid: string) {
    const row = this.one('SELECT * FROM chats WHERE sid=?', sid)
    return row && this.chat(row)
  }
  addChat(chat: Pick<StoredChat, 'sid' | 'bot' | 'kind'> & Partial<Pick<StoredChat, 'label' | 'model' | 'effort' | 'extra' | 'hidden'>>, at: number) {
    this.do(
      `INSERT INTO chats(sid,bot,session_id,kind,label,model,effort,hidden,extra,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      chat.sid, chat.bot, randomUUID(), chat.kind, chat.label ?? '', chat.model ?? '', chat.effort ?? '', chat.hidden ? 1 : 0,
      JSON.stringify(chat.extra ?? {}), at, at,
    )
    return this.getChat(chat.sid)!
  }
  /** Newest first. */
  chats(q: { bot?: string; archived?: boolean; pinned?: boolean; search?: string } = {}): StoredChat[] {
    const where = ['1']
    const values: SQLInputValue[] = []
    if (q.bot !== undefined) where.push('bot=?') && values.push(q.bot)
    if (q.archived !== undefined) where.push('archived=?') && values.push(q.archived ? 1 : 0)
    if (q.pinned !== undefined) where.push('pinned=?') && values.push(q.pinned ? 1 : 0)
    if (q.search) {
      where.push(`(label LIKE ? ESCAPE '\\' OR derived LIKE ? ESCAPE '\\')`)
      values.push(like(q.search), like(q.search))
    }
    return this.all(`SELECT * FROM chats WHERE ${where.join(' AND ')} ORDER BY updated DESC, sid`, ...values).map(this.chat)
  }
  saveChat(
    sid: string,
    change: Partial<Pick<StoredChat, 'label' | 'namedBy' | 'derived' | 'model' | 'effort' | 'archived' | 'pinned' | 'project' | 'unreadAt' | 'extra' | 'preview' | 'updated' | 'summary' | 'summaryUpto'>>,
  ) {
    const { archived, pinned, unreadAt, extra, summaryUpto, namedBy, ...rest } = change
    this.set('chats', 'sid', sid, {
      ...(rest as Record<string, SQLInputValue>),
      ...(namedBy !== undefined ? { named_by: namedBy } : {}),
      ...(archived !== undefined ? { archived: archived ? 1 : 0 } : {}),
      ...(pinned !== undefined ? { pinned: pinned ? 1 : 0 } : {}),
      ...(unreadAt !== undefined ? { unread_at: unreadAt } : {}),
      ...(extra !== undefined ? { extra: JSON.stringify(extra) } : {}),
      ...(summaryUpto !== undefined ? { summary_upto: summaryUpto } : {}),
    })
  }
  hideChat(sid: string, hidden: boolean) {
    this.set('chats', 'sid', sid, { hidden: hidden ? 1 : 0 })
  }
  /** Forgets what was said. The chat keeps its name, and its rows never reuse a number. `lost` were accepted and never read. */
  resetChat(sid: string, at: number, lost: string[] = []) {
    this.tx(() => {
      this.keepIds(sid, 'startedOver', lost, at)
      this.do('DELETE FROM messages WHERE sid=?', sid)
      this.do('DELETE FROM runs WHERE sid=?', sid)
      this.do('DELETE FROM resumes WHERE sid=?', sid)
      this.do(
        `UPDATE chats SET session_id=?, derived='', preview='', count=0, unread_at=0, summary='', summary_upto=0,
         resets=resets+1, updated=? WHERE sid=?`,
        randomUUID(), at, sid,
      )
    })
    return this.getChat(sid)!
  }
  removeChat(sid: string, lost: string[] = [], at = Date.now()) {
    this.tx(() => {
      this.keepIds(sid, 'deleted', lost, at)
      for (const table of ['messages', 'runs', 'resumes', 'chats']) this.do(`DELETE FROM ${table} WHERE sid=?`, sid)
    })
  }

  /**
   * Takes away the rows from `from` on, the messages behind them and those that wait after them. The rest becomes
   * another version of the chat. A message that waits above them stays, and so does a schedule's, which nobody could send
   * again. `lost` were accepted and never read. `read` count as read, because the person has their words back or sends
   * them once more.
   */
  cutChat(sid: string, from: number, lost: string[], read: string[], at: number) {
    return this.tx(() => {
      const gone = this.messages(sid, from - 1)
      const rows = new Set(gone.map((row) => row.id))
      const runs = this.all('SELECT * FROM runs WHERE sid=?', sid).map(this.runOf).filter((run) => {
        if (run.state !== 'waiting' || read.includes(run.run)) return run.state === 'waiting' || rows.has(run.row)
        if (run.job && rows.has(run.row)) this.saveRun(run.run, { row: '' })
        return !run.job && (!run.row || rows.has(run.row))
      })
      const never: string[] = []
      for (const { run, job, heard } of runs) {
        const known = heard || read.includes(run)
        if (!job && !known && lost.includes(run)) never.push(run)
        if (!job && (known || lost.includes(run)))
          this.do(`INSERT OR REPLACE INTO gone(run,sid,read,reason,at) VALUES(?,?,?,'rewind',?)`, run, sid, known ? 1 : 0, at)
        this.do('DELETE FROM runs WHERE run=?', run)
      }
      this.do('DELETE FROM messages WHERE sid=? AND seq>=?', sid, from)
      this.dropResumes(sid)
      this.do(
        `UPDATE chats SET session_id=?, resets=resets+1, updated=?, count=(SELECT COUNT(*) FROM messages WHERE sid=chats.sid),
         summary=CASE WHEN summary_upto>=? THEN '' ELSE summary END, summary_upto=CASE WHEN summary_upto>=? THEN 0 ELSE summary_upto END WHERE sid=?`,
        randomUUID(), at, from, from, sid,
      )
      return { gone, lost: never }
    })
  }
  /** A new, empty side chat with the settings of another one, whatever those are. Its rows are added one by one. */
  copyChat(from: string, to: string, at: number) {
    const row: Row = {
      ...this.one('SELECT * FROM chats WHERE sid=?', from), sid: to, session_id: randomUUID(), kind: 'side', label: '', named_by: '', derived: '',
      archived: 0, pinned: 0, hidden: 0, unread_at: 0, preview: '', last_seq: 0, count: 0, created: at, updated: at, resets: 0, summary: '', summary_upto: 0,
    }
    const names = Object.keys(row)
    this.do(`INSERT INTO chats(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`, ...(Object.values(row) as SQLInputValue[]))
  }

  private keepIds(sid: string, reason: GoneRun['reason'], lost: string[], at: number) {
    this.do(
      `INSERT OR REPLACE INTO gone(run,sid,read,reason,at) SELECT run,sid,heard,?,? FROM runs
       WHERE sid=? AND job='' AND (heard=1 OR run IN (SELECT value FROM json_each(?)))`,
      reason, at, sid, JSON.stringify(lost),
    )
  }
  /** What became of a message that was in this chat before it was started over or deleted. */
  goneRun(run: string, sid: string): GoneRun | undefined {
    const row = this.one('SELECT * FROM gone WHERE run=? AND sid=?', run, sid)
    if (!row) return
    const reason = text(row.reason)
    return { run, read: !!row.read, ...(reason === 'rewind' ? { reason: 'startedOver', change: 'rewind' } : { reason: reason as GoneRun['reason'] }) }
  }

  // ------------------------------------------------------------------ Rows
  private message = (row: Row): HostMessage => ({
    ...parsed<Partial<HostMessage>>(row.data, {}),
    id: text(row.id),
    seq: number(row.seq),
    role: text(row.role) as HostMessage['role'],
    at: number(row.at),
    run: text(row.run),
    text: text(row.text),
  })
  addMessage(sid: string, message: Omit<HostMessage, 'seq'>): HostMessage {
    return this.tx(() => {
      const seq = number(
        this.one('UPDATE chats SET last_seq=last_seq+1, count=count+1 WHERE sid=? RETURNING last_seq AS seq', sid)?.seq,
      )
      if (!seq) throw new HostError('NOT_FOUND', 'This chat is no longer available.')
      const { id, role, at, run, text, ...data } = message
      this.do('INSERT INTO messages(sid,seq,id,run,role,at,text,data) VALUES(?,?,?,?,?,?,?,?)',
        sid, seq, id, run, role, at, text, JSON.stringify(data))
      return { ...message, seq }
    })
  }
  removeMessage(sid: string, id: string) {
    if (this.do('DELETE FROM messages WHERE sid=? AND id=?', sid, id)) this.do('UPDATE chats SET count=count-1 WHERE sid=?', sid)
  }
  saveMessage(message: HostMessage) {
    const { id, seq: _seq, role: _role, at: _at, run: _run, text, ...data } = message
    this.do('UPDATE messages SET text=?, data=? WHERE id=?', text, JSON.stringify(data), id)
  }
  /**
   * `offset` counts back from the newest row. The page itself is oldest first. A reply still being written is left out:
   * its text travels separately, and showing both would repeat it. Only its rows up to `above` are in the page.
   */
  page(sid: string, limit: number, offset: number, writing = '', above = 0) {
    const where = `sid=? AND NOT (run=? AND role<>'user' AND seq>?)`
    return {
      total: number(this.one(`SELECT COUNT(*) AS n FROM messages WHERE ${where}`, sid, writing, above)?.n),
      rows: this.all(`SELECT * FROM messages WHERE ${where} ORDER BY seq DESC LIMIT ? OFFSET ?`, sid, writing, above, limit, offset)
        .reverse()
        .map(this.message),
    }
  }
  messages(sid: string, after = 0, before = Number.MAX_SAFE_INTEGER) {
    return this.all('SELECT * FROM messages WHERE sid=? AND seq>? AND seq<? ORDER BY seq', sid, after, before).map(this.message)
  }
  runMessages(sid: string, run: string) {
    // The plus keeps SQLite on the index of runs. Going by chat, it would read every row of a long one.
    return this.all('SELECT * FROM messages WHERE +sid=? AND run=? ORDER BY seq', sid, run).map(this.message)
  }
  /** Saves a summary of the oldest rows. How full the chat was before it says nothing about how full it is now. */
  saveSummary(sid: string, summary: string, upto: number) {
    this.tx(() => {
      this.saveChat(sid, { summary, summaryUpto: upto })
      for (const row of this.messages(sid, upto))
        if (row.usage?.context !== undefined) {
          const { context: _context, ...usage } = row.usage
          this.saveMessage({ ...row, usage })
        }
    })
  }
  /** Whether a task leads to this chat. */
  onTask(sid: string) {
    return !!this.one('SELECT 1 FROM tasks WHERE chat=? LIMIT 1', sid)
  }
  search(query: string, bot: string | undefined, limit: number) {
    // The newest match of each chat.
    return this.all(
      `SELECT m.sid AS sid, m.text AS text, m.at AS at, MAX(m.at) FROM messages m JOIN chats c ON c.sid=m.sid
       WHERE m.role IN ('user','assistant') AND m.text LIKE ? ESCAPE '\\' ${bot === undefined ? '' : 'AND c.bot=?'}
       AND c.kind<>'job' AND (c.hidden=0 OR NOT EXISTS(SELECT 1 FROM tasks t WHERE t.chat=c.sid)) GROUP BY m.sid ORDER BY m.at DESC LIMIT ?`,
      ...(bot === undefined ? [like(query), limit] : [like(query), bot, limit]),
    ).map((row) => ({ sid: text(row.sid), text: text(row.text), at: number(row.at) }))
  }
  /** What one Bot and its person said that holds every word, newest first, without what follows `now` in its chat. */
  find(words: string[], bot: string, limit: number, now: { sid: string; seq: number }) {
    const all = words.map(spellings)
    return this.all(
      `SELECT m.* FROM messages m JOIN chats c ON c.sid=m.sid WHERE c.bot=? AND ${said} AND NOT (m.sid=? AND m.seq>=?)
       ${all.map((each) => `AND (${each.map(() => `m.text LIKE ? ESCAPE '\\'`).join(' OR ')})`).join(' ')} ORDER BY m.at DESC, m.seq DESC LIMIT ?`,
      bot, now.sid, now.seq, ...all.flat().map(like), limit,
    ).map((row) => ({ sid: text(row.sid), ...this.message(row) }))
  }
  /** One message of this Bot's chats with what was said around it, oldest first. */
  around(id: string, bot: string, before: number, after: number, now: { sid: string; seq: number }) {
    const row = this.one(
      `SELECT m.* FROM messages m JOIN chats c ON c.sid=m.sid WHERE m.id=? AND c.bot=? AND ${said} AND NOT (m.sid=? AND m.seq>=?)`,
      id, bot, now.sid, now.seq,
    )
    if (!row) return
    const sid = text(row.sid), seq = number(row.seq)
    const near = (way: '<' | '>', limit: number) =>
      this.all(
        `SELECT m.* FROM messages m WHERE m.sid=? AND m.seq${way}? AND m.seq<? AND ${said} ORDER BY m.seq ${way === '<' ? 'DESC' : ''} LIMIT ?`,
        sid, seq, sid === now.sid ? now.seq : Number.MAX_SAFE_INTEGER, limit,
      ).map(this.message)
    return { sid, before: near('<', before).reverse(), found: this.message(row), after: near('>', after) }
  }
  /** Whether a chat has a result of one of these tools, or read from a chat that has. */
  used(sid: string, tools: readonly string[], mark: 'web' | 'apps' = 'web') {
    return !!this.one(
      `SELECT 1 FROM messages WHERE sid=? AND (json_extract(data,'$.${mark}')=1
       OR role='tool' AND json_extract(data,'$.call.name') IN (${tools.map(() => '?').join(',')})) LIMIT 1`,
      sid, ...tools,
    )
  }

  // ------------------------------------------------------------------ Runs
  private runOf = (row: Row): StoredRun => ({
    run: text(row.run),
    sid: text(row.sid),
    state: text(row.state) as RunState,
    text: text(row.text),
    files: parsed<HostFile[]>(row.files, []),
    model: text(row.model),
    job: text(row.job),
    phone: text(row.phone),
    row: text(row.row),
    ack: text(row.ack),
    created: number(row.created),
    started: number(row.started),
    ended: number(row.ended),
    code: text(row.code),
    error: text(row.error),
    partial: text(row.partial),
    heard: !!row.heard,
  })
  getRun(run: string) {
    const row = this.one('SELECT * FROM runs WHERE run=?', run)
    return row && this.runOf(row)
  }
  addRun(run: Pick<StoredRun, 'run' | 'sid' | 'state' | 'text' | 'files' | 'model' | 'job' | 'ack' | 'created'> & { phone?: string }) {
    this.do('INSERT INTO runs(run,sid,state,text,files,model,job,phone,ack,created) VALUES(?,?,?,?,?,?,?,?,?,?)',
      run.run, run.sid, run.state, run.text, JSON.stringify(run.files), run.model, run.job, run.phone ?? '', run.ack, run.created)
  }
  saveRun(run: string, change: Partial<Pick<StoredRun, 'state' | 'row' | 'ack' | 'started' | 'ended' | 'code' | 'error' | 'partial' | 'heard'>>) {
    const { heard, ...rest } = change
    this.set('runs', 'run', run, { ...(rest as Record<string, SQLInputValue>), ...(heard === undefined ? {} : { heard: heard ? 1 : 0 }) })
  }
  /** An ended run is kept so that its id is never run twice, but its message is already in the chat. */
  tidyRuns(before: number) {
    this.do(`UPDATE runs SET text='', files='[]', partial='' WHERE ended>0 AND ended<? AND (text<>'' OR files<>'[]')`, before)
    this.do('DELETE FROM gone WHERE at<?', before)
  }
  /** What a removed phone still wanted answered. It keeps waiting until its place in the chat is free, and is then refused. */
  takeBack(phone: string) {
    this.do(`UPDATE runs SET code='phoneRemoved' WHERE phone=? AND state='waiting'`, phone)
  }
  /** Messages in a chat that its Bot was not allowed to read. */
  refused(sid: string) {
    return new Set(this.all(`SELECT run FROM runs WHERE sid=? AND ${closedToBots}`, sid).map((row) => text(row.run)))
  }
  /** The first thing a person said here that the Bot may know of. A chat without a name goes by it. */
  firstSaid(sid: string) {
    const row = this.one(
      `SELECT * FROM messages m WHERE sid=? AND role='user' AND NOT EXISTS (SELECT 1 FROM runs WHERE run=m.run AND ${closedToBots}) ORDER BY seq LIMIT 1`, sid)
    return row && this.message(row)
  }
  /** The newest row with words or files, for a list of chats. */
  lastSaid(sid: string) {
    const row = this.one(`SELECT * FROM messages WHERE sid=? AND role<>'tool' AND (trim(text)<>'' OR json_extract(data,'$.files') IS NOT NULL) ORDER BY seq DESC LIMIT 1`, sid)
    return row && this.message(row)
  }
  runsIn(states: RunState[], sid?: string) {
    return this.all(
      `SELECT * FROM runs WHERE state IN (${states.map(() => '?').join(',')}) ${sid === undefined ? '' : 'AND sid=?'} ORDER BY ord`,
      ...states, ...(sid === undefined ? [] : [sid]),
    ).map(this.runOf)
  }

  // --------------------------------------------------------- App sessions
  resume(sid: string, provider: string, model: string): Resume | undefined {
    const row = this.one('SELECT * FROM resumes WHERE sid=? AND provider=? AND model=?', sid, provider, model)
    return row && { token: text(row.token), upto: number(row.upto) }
  }
  saveResume(sid: string, provider: string, model: string, { token, upto }: Resume) {
    this.do('INSERT OR REPLACE INTO resumes(sid,provider,model,token,upto) VALUES(?,?,?,?,?)',
      sid, provider, model, token, upto)
  }
  /** Every session an app holds for HQ. */
  resumeTokens(provider: string) {
    return this.all('SELECT DISTINCT token FROM resumes WHERE provider=?', provider).map((row) => text(row.token))
  }
  dropResumeToken(provider: string, token: string) {
    this.do('DELETE FROM resumes WHERE provider=? AND token=?', provider, token)
  }
  /** The apps start afresh from HQ's own rows. */
  dropResumes(sid: string) {
    this.do('DELETE FROM resumes WHERE sid=?', sid)
  }
  /** Which apps hold a session for this chat. */
  resumeProviders(sid: string) {
    return this.all('SELECT DISTINCT provider FROM resumes WHERE sid=?', sid).map((row) => text(row.provider))
  }
}
/** A phone sent these to a Bot it may not write to, or was removed before they were read. The person sees them, no Bot does. */
const closedToBots = `state='failed' AND code IN ('fullAccess','phoneRemoved')`
// HQ's own remarks are rows too, but nobody said them. What still waits may yet turn out to be closed to the Bot.
const said = `m.role IN ('user','assistant') AND trim(m.text)<>'' AND m.id NOT LIKE 'notice-%'
  AND NOT EXISTS (SELECT 1 FROM runs WHERE run=m.run AND (state='waiting' OR ${closedToBots}))`
/** SQLite ignores case for plain Latin letters only. */
const spellings = (word: string) =>
  /^[\x00-\x7f]*$/.test(word) ? [word]
    : [...new Set([word, word.toLowerCase(), word.toUpperCase(), word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase()])]
const like = (value: string) => '%' + value.replace(/[\\%_]/g, '\\$&') + '%'
