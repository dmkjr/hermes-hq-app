import { createHash } from 'node:crypto'
import { join, relative, sep } from 'node:path'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { type BackupReader, type BackupWriter, check, HostBackupError } from './backupArchive'
import { botId, type HostLocations, safePart } from './backupFiles'

// Only data travels. No sqlite_schema, triggers, free pages, provider resumes,
// skill permissions, other settings, phone registry or key material.
const portable = {
  bots: 'ord id name instructions instructions_at access folder provider model effort revision avatar emoji description memory memory_at',
  chats:
    'sid bot session_id kind label derived model effort archived pinned unread_at extra preview last_seq count created updated resets summary summary_upto named_by',
  messages: 'sid seq id run role at text data',
  runs: 'ord run sid state text files model job row ack created started ended code error partial phone heard',
  gone: 'run sid read reason at',
  settings: 'name value',
  projects: 'id name created updated',
  documents: 'name revision value updated',
  tile_files: 'id bot path created origin',
  tasks: 'id rev bot chat request value created updated',
  task_files: 'id task name type size path created',
  hq_limits: 'bot daily monthly',
  hq_prices: 'model input output cached',
  hq_spend: 'id at bot model input output cached nanos source guarded',
  hq_jobs:
    'id bot config enabled revision created updated anchor next failures last_at last_ms last_status last_error off_reason off_at off_count',
  hq_job_runs: 'run job bot name started ended status summary error session model',
}
type Table = keyof typeof portable
const tables = Object.keys(portable) as Table[]
const optional = new Set<Table>(['hq_jobs', 'hq_job_runs', 'projects', 'documents', 'tile_files', 'tasks', 'task_files', 'hq_prices', 'hq_limits', 'hq_spend'])
const board = (name: unknown) => name === 'pins' || name === 'tileRequests' || name === 'tasks'
type Row = Record<string, unknown>
type Header = { createdAt: number; storeVersion: number; ids: string[]; externalFolders: number }
const maxBots = 10_000
const maxRows = 10_000_000

/** Trusted, compiled-in app metadata only. Review additions for paths and grants first. */
export type HostBackupSchema = {
  maxVersion?: number
  /** Extra portable columns of the above tables introduced after store v4. */
  columns?: Partial<Record<Table, readonly string[]>>
  /** Other explicitly portable settings besides 'about'. */
  settings?: readonly string[]
}

function version(value: unknown, schema: HostBackupSchema) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 4, 'SCHEMA')
  check(value <= (schema.maxVersion ?? 6), 'NEWER_DATA')
  return value
}

function object(value: unknown): Row {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as Row
}
function text(value: unknown) {
  check(typeof value === 'string')
  return value
}
function json(value: unknown): unknown {
  try {
    return JSON.parse(text(value))
  } catch {
    throw new HostBackupError('INVALID')
  }
}

export function integrity(db: DatabaseSync) {
  check(
    db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check === 'ok' &&
      !db.prepare('PRAGMA foreign_key_check').get(),
    'SCHEMA',
  )
}

export function sourceHeader(db: DatabaseSync, folders: string, schema: HostBackupSchema, single?: { id: string; order: number }) {
  const storeVersion = version(db.prepare('PRAGMA user_version').get()?.user_version, schema)
  const ids: string[] = []
  const managed = new Set<string>()
  for (const row of db.prepare('SELECT id, folder, ord FROM bots ORDER BY ord').iterate()) {
    if (single && (row.id !== single.id || row.ord !== single.order)) continue
    const id = botId(row.id)
    check(ids.length < maxBots, 'LIMIT')
    ids.push(id)
    // A custom folder may be a whole project, or shared with another Bot.
    // Never resolve or walk a path supplied by the database.
    if (row.folder === join(folders, id)) managed.add(id)
  }
  if (single) check(ids.length === 1, 'CHANGED')
  const header: Header = {
    createdAt: Date.now(),
    storeVersion,
    ids,
    externalFolders: ids.length - managed.size,
  }
  return { header, managed }
}

export async function readHeader(reader: BackupReader, schema: HostBackupSchema): Promise<Header> {
  const { storeVersion, ids, createdAt, externalFolders } = object(await reader.json())
  check(Array.isArray(ids) && ids.length <= maxBots && new Set(ids).size === ids.length)
  check(typeof createdAt === 'number' && Number.isSafeInteger(createdAt) && createdAt > 0)
  check(
    typeof externalFolders === 'number' &&
      Number.isSafeInteger(externalFolders) &&
      externalFolders >= 0 &&
      externalFolders <= ids.length,
  )
  return { storeVersion: version(storeVersion, schema), createdAt, ids: ids.map(botId), externalFolders }
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)

// Treat each stored path as untrusted on BOTH sides. An attachment path can
// later be read by the host without a prompt. Accept only the exact file for
// this Bot, chat and (for refused messages) run, present in this transfer.
function attachment(value: unknown, row: Row, bot: string, context: Context, restoring: boolean) {
  const file = object(value)
  const name = restoring ? text(file.name).normalize('NFC') : text(file.name)
  const sid = digest(text(row.sid))
  const run = digest(text(row.run))
  const result = { name, mime: text(file.mime), size: file.size, image: file.image, path: '' }
  check(
    typeof result.size === 'number' &&
      Number.isSafeInteger(result.size) &&
      result.size >= 0 &&
      typeof result.image === 'boolean',
  )
  if (!safePart(name)) return result
  const candidates = [
    ['bots', bot, '.hq', 'attachments', sid, name],
    ['unread-files', sid, run, name],
  ]
  for (const parts of candidates) {
    const key = parts.join('/').normalize('NFC')
    if (!context.attachments.has(key)) continue
    const location = restoring ? key.split('/') : parts
    const path =
      location[0] === 'bots' ? join(context.folders, ...location.slice(1)) : join(context.dir, ...location)
    if (file.path === (restoring ? key : path)) result.path = restoring ? path : key
  }
  return result
}

type Context = HostLocations & {
  schema: HostBackupSchema
  header: Header
  attachments: Set<string>
  single?: { id: string; order: number }
}

class Transfer {
  private readonly bots: Set<string>
  private readonly remaining: Set<string>
  private readonly chats = new Map<string, string>()
  private readonly taskBots = new Map<string, string>()
  private rows = 0
  private messages = 0
  private schedules = 0
  private readonly context: Context
  constructor(context: Context) {
    this.context = context
    this.bots = new Set(context.header.ids)
    this.remaining = new Set(this.bots)
  }

  /** Only the selected Bot's own history. Shared boards and other account settings stay behind. */
  private selected(table: Table, row: Row, bot: { id: string; order: number }) {
    switch (table) {
      case 'bots': return row.id === bot.id && row.ord === bot.order
      case 'chats':
        if (row.bot !== bot.id) return false
        if ('project' in row) row.project = ''
        row.extra = '{}'
        return true
      case 'messages':
      case 'runs':
      case 'gone': return this.chats.has(text(row.sid))
      case 'hq_limits': return row.bot === 0 || row.bot === bot.order
      case 'hq_spend': return row.bot === bot.order
      case 'hq_jobs':
      case 'hq_job_runs': return row.bot === bot.id
      default: return false
    }
  }

  // Apply the same rules when importing a validly encrypted but untrusted backup.
  row(table: Table, row: Row, restoring: boolean) {
    check(++this.rows <= maxRows, 'LIMIT')
    const context = this.context
    if (!restoring && context.single && !this.selected(table, row, context.single)) return false
    switch (table) {
      case 'bots': {
        const id = botId(row.id)
        check(this.remaining.delete(id))
        row.access = 'ask'
        row.folder = restoring ? join(context.folders, id) : ''
        break
      }
      case 'chats': {
        const sid = text(row.sid)
        const bot = botId(row.bot)
        check(!this.chats.has(sid) && this.bots.has(bot))
        this.chats.set(sid, bot)
        row.named_by = ''
        break
      }
      case 'messages':
      case 'runs': {
        const bot = this.chats.get(text(row.sid))
        check(bot)
        const files = (list: unknown) => {
          check(Array.isArray(list))
          return list.map((file) => attachment(file, row, bot, context, restoring))
        }
        if (table === 'messages') {
          this.messages++
          const data = object(json(row.data))
          if (data.files !== undefined) data.files = files(data.files)
          row.data = JSON.stringify(data)
        } else {
          row.files = JSON.stringify(files(json(row.files)))
          row.phone = ''
          // Host.start() interrupts a running reply and retains its partial
          // text. It would automatically *send* a waiting message.
          if (row.state === 'waiting') {
            row.state = 'cancelled'
            row.ended = context.header.createdAt
          }
        }
        break
      }
      case 'documents':
        check(board(row.name))
        json(row.value)
        break
      case 'tasks': {
        const task = object(json(row.value))
        if (task.kept) delete object(task.kept).phones
        if (Array.isArray(task.made)) for (const item of task.made) {
          const made = object(item)
          if (made.kind !== 'file') continue
          const id = text(made.id)
          check(/^[a-f0-9]{32}$/.test(id))
          this.taskBots.set(id, text(made.by))
        }
        row.value = JSON.stringify(task)
        break
      }
      case 'tile_files':
      case 'task_files': {
        const tile = table === 'tile_files'
        const id = text(row.id)
        const bot = tile ? text(row.bot) : this.taskBots.get(id)
        if (!tile) check(/^[a-f0-9]{32}$/.test(id))
        if (!tile && row.path === '') break
        if (!bot || !this.bots.has(bot)) return false
        const base = join(context.folders, bot)
        const parts = restoring ? text(row.path).split('/') : relative(base, text(row.path)).split(sep)
        if (!parts.every(safePart)) return false
        const key = parts.join('/').normalize('NFC')
        if (!context.attachments.has('bots/' + bot + '/' + key)) return false
        row.path = restoring ? join(base, ...parts) : key
        break
      }
      case 'settings':
        check(row.name === 'about' || context.schema.settings?.includes(text(row.name)))
        break
      case 'hq_jobs':
        this.schedules++
        check(this.bots.has(botId(row.bot)))
        object(json(row.config))
        row.enabled = 0
        row.next = null
        break
    }
    return true
  }
  summary() {
    check(!this.remaining.size)
    return {
      bots: this.context.header.ids.length,
      chats: this.chats.size,
      messages: this.messages,
      schedules: this.schedules,
    }
  }
}

function columns(db: DatabaseSync, table: Table, schema: HostBackupSchema) {
  const known = portable[table].split(' ')
  const local = db
    .prepare('SELECT name, "notnull" AS required, dflt_value FROM pragma_table_info(?)')
    .all(table)
  if (!local.length && optional.has(table)) return []
  const names = new Set(local.map((column) => column.name))
  check(
    known.every((name) => names.has(name)),
    'SCHEMA',
  )
  for (const extra of schema.columns?.[table] ?? []) {
    check(/^[a-z][a-z0-9_]*$/.test(extra) && !known.includes(extra), 'SCHEMA')
    if (names.has(extra)) known.push(extra)
  }
  // A newer optional field can safely take the local default. A required
  // column without a default must first be reviewed by the app.
  check(
    local.every(
      (column) => known.includes(text(column.name)) || !column.required || column.dflt_value != null,
    ),
    'SCHEMA',
  )
  return known
}

function scalar(value: unknown): SQLInputValue {
  check(
    value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)),
    'SCHEMA',
  )
  return value
}
const quoted = (name: string) => '"' + name + '"'

export async function writeTables(db: DatabaseSync, writer: BackupWriter, context: Context) {
  const transfer = new Transfer(context)
  for (const table of tables) {
    const names = columns(db, table, context.schema)
    await writer.json([table, names])
    if (!names.length) continue
    const query = db.prepare('SELECT ' + names.map(quoted).join(',') + ' FROM ' + table)
    // Batch short rows, but bound the memory needed for a large transcript.
    let batch: string[] = []
    let bytes = 0
    const flush = async () => {
      await writer.frame(Buffer.from('[' + batch.join(',') + ']'))
      batch = []
      bytes = 0
    }
    for (const row of query.iterate()) {
      if (table === 'settings' && row.name !== 'about' && !context.schema.settings?.includes(text(row.name)))
        continue
      if (table === 'documents' && !board(row.name)) continue
      if (!transfer.row(table, row, false)) continue
      const encoded = JSON.stringify(names.map((name) => scalar(row[name])))
      const size = Buffer.byteLength(encoded)
      if (batch.length && bytes + size > 512 * 1024) await flush()
      batch.push(encoded)
      bytes += size + 1
    }
    if (batch.length) await flush()
    await writer.json([])
  }
  return transfer.summary()
}

export async function readTables(db: DatabaseSync, reader: BackupReader, context: Context) {
  const local = version(db.prepare('PRAGMA user_version').get()?.user_version, context.schema)
  check(context.header.storeVersion <= local, 'NEWER_DATA')
  const transfer = new Transfer(context)
  for (const table of tables) {
    const item = await reader.json()
    check(Array.isArray(item) && item.length === 2 && item[0] === table && Array.isArray(item[1]))
    const names: unknown[] = item[1]
    if (!names.length && optional.has(table)) continue
    const allowed = columns(db, table, context.schema)
    check(
      names.length <= allowed.length &&
        new Set(names).size === names.length &&
        portable[table].split(' ').every((name) => names.includes(name)) &&
        names.every((name) => allowed.includes(text(name))),
      'SCHEMA',
    )
    // All identifiers were checked against the trusted local schema above.
    const fields = names.map(text)
    const insert = db.prepare(
      'INSERT INTO ' +
        table +
        '(' +
        fields.map(quoted).join(',') +
        ') VALUES (' +
        fields.map(() => '?').join(',') +
        ')',
    )
    for (;;) {
      const batch = await reader.json()
      check(Array.isArray(batch))
      if (!batch.length) break
      for (const values of batch) {
        check(Array.isArray(values) && values.length === fields.length)
        const row = Object.fromEntries(fields.map((field, i) => [field, scalar(values[i])]))
        check(transfer.row(table, row, true))
        insert.run(...fields.map((field) => scalar(row[field])))
      }
    }
  }
  return transfer.summary()
}
