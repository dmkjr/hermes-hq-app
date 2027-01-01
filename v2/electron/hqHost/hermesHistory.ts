import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { directories, openRegular, statIfPresent } from './backupFiles'
import { maskSecrets } from '../../src/shared/maskSecrets'
import { redactPrivate } from '../../src/shared/notificationPreview'
import { record, string } from '../../src/shared/identity'

/** Reject a whole item instead of copying a password split across multiple lines. */
export function privateText(text: string) {
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\$\{|\b(?:file|javascript|vbscript):|\bdata:[\w.+-]+\/|:\/\/[^/\s]+@|[?&](?:token|key|signature|code)=|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w.-]{6,}/i.test(text)
    || maskSecrets(text) !== text || redactPrivate(text) !== text
}

type Line = { role: 'user' | 'assistant'; at: number; text: string }
export type OldChat = { title: string; lines: Line[] }
const unavailable = 'HQ couldn’t read old chats. Choose a closed, complete Hermes database or continue without chats.'
const partial = 'Some messages were private, too large or unsupported. HQ copies up to 10,000 recent messages and 500 chats.'
const busy = 'Old chats have unsaved changes. Close Hermes and review again, or continue without chats.'

function content(raw: unknown) {
  const text = string(raw).trim()
  if (!text.startsWith('[') && !text.startsWith('{')) return text
  let blocks
  try { blocks = JSON.parse(text) } catch { return text }
  // Never turn native tool calls, files or reasoning into conversation text.
  if (!Array.isArray(blocks)) return ''
  return blocks.flatMap(value => {
    const item = record(value)
    return item.type === 'text' && typeof item.text === 'string' ? [item.text] : []
  }).join('\n').trim()
}
function millis(value: unknown) {
  const n = typeof value === 'number' ? value : Number(value)
  const ms = Number.isFinite(n) ? n < 1e11 ? n * 1000 : n : Date.parse(string(value))
  return ms > 0 && ms <= 8.64e15 ? Math.floor(ms) : 1
}

/** A source is never opened through the host store. immutable prevents journal recovery, locks and sidecar creation. */
export async function oldChats(root: string, warnings: Set<string>): Promise<OldChat[]> {
  try {
    const path = join(root, 'state.db')
    const before = await statIfPresent(path)
    if (!before || before.size > 2n * 1024n ** 3n) throw Error()
    const active = async () => {
      for (const suffix of ['-wal', '-journal']) {
        const stat = await statIfPresent(path + suffix)
        if (stat && (!stat.isFile() || stat.nlink !== 1n || stat.size > 0)) return true
      }
      return false
    }
    if (await active()) {
      warnings.add(busy)
      return []
    }
    const file = await openRegular(path, before)
    try {
      await directories(root)
      const db = new DatabaseSync(pathToFileURL(path).href + '?mode=ro&immutable=1', {
        readOnly: true, allowExtension: false, enableDoubleQuotedStringLiterals: false,
      })
      try {
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY')
        const chats = read(db, warnings)
        const after = await statIfPresent(path)
        if (!after || after.dev !== before.dev || after.ino !== before.ino || after.ctimeNs !== before.ctimeNs || await active()) throw Error()
        return chats
      } finally { db.close() }
    } finally { await file.close() }
  } catch {
    warnings.add(unavailable)
    return []
  }
}

function read(db: DatabaseSync, warnings: Set<string>): OldChat[] {
  // Only ordinary stored columns of real tables. Never execute a view or select a generated expression.
  function columns(table: 'sessions' | 'messages') {
    const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE name=? AND type='table'").get(table)
    if (!/^CREATE\s+TABLE\b/i.test(string(schema?.sql))) return new Set()
    return new Set(db.prepare('SELECT name FROM pragma_table_xinfo(?) WHERE hidden=0').all(table).map(row => row.name))
  }
  const fields = columns('messages')
  if (!['session_id', 'role', 'content'].every(name => fields.has(name))) throw Error()
  const time = fields.has('timestamp') ? 'timestamp' : fields.has('created_at') ? 'created_at' : '0'
  const rows = db.prepare(`SELECT session_id, role, ${time} AS at,
    CASE WHEN typeof(content)='text' AND length(CAST(content AS BLOB)) <= 65536 THEN content END AS body
    FROM messages NOT INDEXED WHERE role IN ('user','assistant') AND length(session_id) BETWEEN 1 AND 256
    ORDER BY rowid DESC LIMIT 10001`)
  const chats = new Map<string, OldChat>()
  let count = 0, size = 0
  for (const row of rows.iterate()) {
    const id = string(row.session_id)
    const text = content(row.body)
    size += string(row.body).length
    if (++count > 10000 || size > 6 * 1024 * 1024 || (!chats.has(id) && chats.size >= 500)) {
      warnings.add(partial)
      break
    }
    if (!id || !text || privateText(text)) {
      warnings.add(partial)
      continue
    }
    const chat = chats.get(id) ?? { title: '', lines: [] as Line[] }
    chat.lines.push({ role: row.role === 'user' ? 'user' : 'assistant', at: millis(row.at), text })
    chats.set(id, chat)
  }
  const titles = columns('sessions')
  if (titles.has('id') && titles.has('title')) {
    for (const { id, title } of db.prepare('SELECT id,title FROM sessions NOT INDEXED WHERE length(id)<=256 AND length(title)<=300 LIMIT 20000').iterate()) {
      const chat = chats.get(string(id))
      if (chat && typeof title === 'string' && !privateText(title)) chat.title = title.replace(/\s+/g, ' ').trim()
    }
  }
  for (const chat of chats.values()) chat.lines.reverse().sort((a, b) => a.at - b.at)
  return [...chats.values()]
}
