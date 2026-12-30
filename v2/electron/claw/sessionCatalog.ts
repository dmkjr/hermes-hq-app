import { record } from '../../src/shared/identity'
import { label, rows, safe, text, type Data } from './fields'
import { type Page } from './page'
import { agentOf, keyOf, sessionOf, sessionSource } from './sessions'

const limit = 300
const INDEX_TTL_MS = 5000

type SessionIndex = {
  epoch: string
  rows: Map<string, { at: number; row: Data }>
  offsets: Map<string, number>
  off?: () => void
}
const sessionIndexes = new WeakMap<object, SessionIndex>()

function scopeOf(p: Page): object {
  return p.wire.scope ?? p.scope ?? p.wire
}

function indexFor(p: Page): SessionIndex {
  const scope = scopeOf(p)
  let entry = sessionIndexes.get(scope)
  if (!entry || entry.epoch !== p.wire.epoch) {
    entry?.off?.()
    entry = { epoch: p.wire.epoch, rows: new Map(), offsets: new Map() }
    if (p.wire.listen) {
      const currentEntry = entry
      currentEntry.off = p.wire.listen((name, payload) => {
        if (name === 'sessions.changed' || name === 'connection.closed' || name === 'connection.gap') {
          currentEntry.rows.clear()
          if (name === 'connection.closed') {
            currentEntry.offsets.clear()
            currentEntry.off?.()
            currentEntry.off = undefined
          }
        } else if (
          name === 'chat' &&
          (payload.state === 'final' || payload.state === 'aborted' || payload.state === 'error')
        ) {
          const key = text(payload.sessionKey)
          if (key) currentEntry.rows.delete(key)
          else currentEntry.rows.clear()
        }
      })
    }
    sessionIndexes.set(scope, entry)
  }
  return entry
}

export function invalidateSessionIndex(p: Page, key?: string) {
  const entry = sessionIndexes.get(scopeOf(p))
  if (!entry) return
  if (key) entry.rows.delete(key)
  else entry.rows.clear()
}

function recordIndexedRows(p: Page, items: Data[], offset: number) {
  const entry = indexFor(p)
  const now = Date.now()
  for (const row of items) {
    const k = keyOf(row)
    if (!k) continue
    entry.offsets.set(k, offset)
    if (p.wire.listen) entry.rows.set(k, { at: now, row })
  }
  while (entry.rows.size > 2000) entry.rows.delete(entry.rows.keys().next().value!)
  while (entry.offsets.size > 5000) entry.offsets.delete(entry.offsets.keys().next().value!)
}
export const sessionProject = (s: Data) =>
  text(s.repoName) ||
  text(record(s.worktree).repo) ||
  label(s, 'worktreePath', 'cwd', 'workspace').split('/').at(-1) ||
  ''
export const sessionGroup = (s: Data) => label(s, 'category', 'groupId', 'group')
export const stampTime = (raw: unknown) => {
  const num = typeof raw === 'number' ? raw : Date.parse(text(raw))
  return !Number.isFinite(num) ? 0 : num < 1e11 ? num * 1000 : num
}
export const wake = (s: Data) => stampTime(s.snoozedUntil ?? s.wakeAt)
export const archived = (s: Data) => s.archived === true || s.isArchived === true || s.status === 'archived'
export const pinned = (s: Data) => s.pinned === true || s.isPinned === true || !!s.pinnedAt
export const unread = (s: Data) => s.unread === true || Number(s.unreadCount) > 0 || !!s.markedUnreadAt
export const busy = (p: Page, s: Data) =>
  p.wire.sessionBusy?.(keyOf(s)) ||
  s.running === true ||
  s.isRunning === true ||
  s.hasActiveRun === true ||
  s.status === 'running' ||
  s.queued === true ||
  s.isQueued === true
export const background = (s: Data) => sessionSource(s, keyOf(s))
export const groupName = (d: Data) => label(d, 'name', 'id')
export const groupId = (d: Data) => label(d, 'id', 'name')
export async function sessionGroups(p: Page) {
  const data = await p.optional('sessions.groups.list')
  const raw = data?.groups ?? data?.items
  if (!Array.isArray(raw)) return
  if (raw.length > 1000) throw Error('This gateway has more groups than can be edited at once.')
  const all = raw.map((d) => (typeof d === 'string' ? { name: d } : record(d)))
  if (
    all.some(
      (d) =>
        !groupId(d) ||
        !groupName(d) ||
        safe(groupName(d)) !== groupName(d) ||
        safe(groupId(d)) !== groupId(d),
    ) ||
    new Set(all.map(groupId)).size !== all.length ||
    new Set(all.map(groupName)).size !== all.length
  )
    throw Error('The gateway returned an incomplete or duplicate group.')
  return all.sort(
    (a: Data, b: Data) => Number(a.position ?? a.order ?? 0) - Number(b.position ?? b.order ?? 0),
  )
}
export async function catalog(p: Page, agentId?: string, offset = 0, light = false) {
  const response = await p.call('sessions.list', {
    rowMode: 'compact',
    limit,
    includeGlobal: true,
    archived: 'all',
    ...(light ? {} : { includeDerivedTitles: true, includeLastMessage: true }),
    ...(agentId ? { agentId } : {}),
    ...(offset ? { offset } : {}),
  })
  if (!Array.isArray(response.sessions)) throw Error('The gateway did not return a session list.')
  const items = rows(response.sessions).filter(
    (s) => sessionOf(keyOf(s), agentOf(s)) && (!agentId || agentId === agentOf(s)),
  )
  recordIndexedRows(p, items, offset)
  const next = Number(response.nextOffset) || offset + response.sessions.length
  return { items, next: response.hasMore === true && next > offset ? next : undefined }
}
export function identityOf(s: Data) {
  return JSON.stringify([keyOf(s), agentOf(s), s.sessionId, s.lifecycleRevision, s.createdAt, background(s)])
}
function checkCurrent(p: Page, s: Data, expected?: Data, forWrite = false) {
  if (expected && identityOf(s) !== identityOf(expected)) return
  if (forWrite && (busy(p, s) || s.readOnly === true))
    throw Error('Wait for this session to finish or check your write access.')
  return s
}
export async function current(p: Page, key: string, expected?: Data, forWrite = false) {
  const agentId = /^agent:([^:]+):/.exec(key)?.[1]
  if (!agentId || !sessionOf(key, agentId)) throw Error('Choose an agent session.')
  const index = indexFor(p)
  // For read-only lookups on a push-invalidated connection, serve from the
  // epoch-fenced short-TTL index to avoid repeated multi-page scans.
  if (!forWrite && !expected && p.wire.listen) {
    const cached = index.rows.get(key)
    if (cached && Date.now() - cached.at < INDEX_TTL_MS && agentOf(cached.row) === agentId) {
      return cached.row
    }
  }
  // Prefer targeted single-session lookup when advertised by the gateway.
  if (p.can('sessions.get')) {
    const res = await p.call('sessions.get', { key, sessionKey: key, agentId })
    const hasShape =
      res.session !== undefined ||
      res.entry !== undefined ||
      !!keyOf(res) ||
      res.found !== undefined ||
      res.exists !== undefined
    if (hasShape) {
      const raw = record(res.session ?? res.entry ?? res)
      if (keyOf(raw) === key && sessionOf(key, agentOf(raw)) && agentOf(raw) === agentId) {
        if (p.wire.listen) index.rows.set(key, { at: Date.now(), row: raw })
        const ok = checkCurrent(p, raw, expected, forWrite)
        if (ok) return ok
      }
      throw Error('This session changed or is no longer available. Refresh Session workspace.')
    }
  }
  const light = forWrite
  // If we previously saw this key on a later page in this epoch, check that exact
  // offset first (1 fresh RPC) before falling back to a full linear scan from 0.
  const hintedOffset = index.offsets.get(key)
  if (hintedOffset !== undefined && hintedOffset > 0) {
    const hinted = await catalog(p, agentId, hintedOffset, light)
    const found = hinted.items.filter((row) => keyOf(row) === key)
    if (found.length === 1) {
      const ok = checkCurrent(p, found[0], expected, forWrite)
      if (ok) return ok
      throw Error('This session changed or is no longer available. Refresh Session workspace.')
    }
    if (found.length > 1)
      throw Error('This session changed or is no longer available. Refresh Session workspace.')
  }
  let offset = 0
  do {
    const page = await catalog(p, agentId, offset, light)
    const found = page.items.filter((row) => keyOf(row) === key)
    if (found.length === 1) {
      const ok = checkCurrent(p, found[0], expected, forWrite)
      if (ok) return ok
      break
    }
    if (!page.next || found.length > 1) break
    offset = page.next
  } while (offset < 30000)
  throw Error('This session changed or is no longer available. Refresh Session workspace.')
}
export function checkSessionReply(d: Data, key: string, allowFork = false) {
  const keys = [text(d.key), text(d.sessionKey)].filter(Boolean)
  if (
    new Set(keys).size > 1 ||
    keys.some((k) => k !== key && (!allowFork || !sessionOf(k, key.split(':')[1]))) ||
    (d.agentId !== undefined && d.agentId !== null && d.agentId !== key.split(':')[1])
  )
    throw Error('The gateway returned a different session. Refresh Session workspace.')
}
export function revision(s: Data) {
  const agent = agentOf(s)
  return {
    key: keyOf(s),
    ...(agent ? { agentId: agent } : {}),
    ...(typeof s.sessionId === 'string' && s.sessionId.trim() ? { expectedSessionId: s.sessionId } : {}),
    ...(typeof s.lifecycleRevision === 'string' && s.lifecycleRevision.trim()
      ? { expectedLifecycleRevision: s.lifecycleRevision }
      : {}),
  }
}
