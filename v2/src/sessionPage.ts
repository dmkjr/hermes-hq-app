import type { Ops } from './shared/types'
import { storedId } from './shared/identity'
import { collect } from './sessionReads'
import type { SessionRow } from './sessionActions'
import { ordinaryChat } from './shared/sessionVisibility'
import { treeChats } from './shared/projectChats'

// session_limit truncates the entire profile before project grouping. Use
// the per-project limit and follow cursors beyond the gateway's page cap.
export async function projectPage(profile: string, id: string, limit: number, signal?: AbortSignal, force = false) {
  const chats = new Map<string, ReturnType<typeof treeChats>[number]>()
  const seen = new Set<string>()
  let cursor: string | undefined
  for (;;) {
    signal?.throwIfAborted()
    const refresh = force && !cursor ? { refresh: true } : {}
    const {project} = await window.hq.rpc(profile, 'projects.project_sessions', {
      project_id: id, limit: Math.min(200, limit - chats.size), ...(cursor ? {cursor} : {}), ...refresh,
    }).catch((error) => {
      // Gateways from before paging refuse an unknown field.
      if (cursor) throw error
      signal?.throwIfAborted()
      return window.hq.rpc(profile, 'projects.project_sessions', {project_id: id, session_limit: limit, ...refresh})
    })
    signal?.throwIfAborted()
    if (!project || project.id !== id) throw Error('Could not load the selected project.')
    for (const row of treeChats(project)) chats.set(row.id, row)
    if (!project.hasMore || chats.size >= limit || !project.nextCursor)
      return {project, chats: [...chats.values()], more: !!project.hasMore}
    cursor = project.nextCursor
    if (seen.has(cursor) || seen.size >= 10) throw Error('The project list changed. Refresh to try again.')
    seen.add(cursor)
  }
}

// A gateway page may consist entirely of scheduled work. Stop on a repeated
// cursor and bound automatic reads even against a continually growing history.
export async function sessionPage(request: Ops['sessions'][0], includeRuns = false, signal?: AbortSignal) {
  const visited = new Set<string>()
  // Keep skipped rows for callers merging live continuations. A live row may
  // say "gui" even when the stored parent on an earlier page is a cron run.
  const skipped: Ops['sessions'][1]['sessions'] = []
  let cursor = request.cursor
  for (;;) {
    signal?.throwIfAborted()
    if (cursor) visited.add(cursor)
    const page = await window.hq.call('sessions', { ...request, cursor })
    signal?.throwIfAborted()
    const next = page.next_cursor
    if (next && visited.has(next)) throw Error('The session list changed. Refresh to try again.')
    if (includeRuns || !next || visited.size >= 10 || page.sessions.some(ordinaryChat))
      return skipped.length ? { ...page, sessions: [...page.sessions, ...skipped] } : page
    skipped.push(...page.sessions)
    cursor = next
  }
}

const MAX_PROJECT_UNREAD_PAGES = 10

// The canonical picker can omit read markers or stop before older unread
// chats. Supplement it from the filtered index without losing live activity,
// folder paths or the original source of a scheduled conversation.
export async function addProjectUnreads(profile: string, rows: Map<string, SessionRow>, signal: AbortSignal) {
  const seen = new Set<string>()
  let cursor: string | undefined
  let pages = 0
  while (pages < MAX_PROJECT_UNREAD_PAGES) {
    signal.throwIfAborted()
    pages++
    const page = await window.hq.call('sessions', { profile, scope: 'unread', cursor }).catch(() => undefined)
    signal.throwIfAborted()
    if (!page) return // Older gateways may have only the picker.
    for (const row of page.sessions) {
      const sid = storedId(row)
      if (!sid || !ordinaryChat(row)) continue
      rows.set(sid, { ...row, ...rows.get(sid), unread: true })
    }
    cursor = page.next_cursor || undefined
    if (!cursor || seen.has(cursor) || pages >= MAX_PROJECT_UNREAD_PAGES) return
    seen.add(cursor)
  }
}

// The project tree and picker can both omit read state. Only decorate
// existing members, never import another project's rows or replace metadata.
export async function projectDetailUnreads<T extends {id:string; unread?:boolean|null}>(
  profile: string, rows: T[], signal: AbortSignal,
): Promise<T[]> {
  if (!rows.some(row => row.unread == null)) return rows
  const marks = new Map<string, SessionRow>()
  await addProjectUnreads(profile, marks, signal)
  return rows.map(row => marks.has(row.id) ? {...row, unread:true} : row)
}

// Older gateways may expose the history picker but no filtered index. A
// first-page fallback can show this Mac's explicit actions. It cannot stand
// in for the rest of a real, partially loaded index or authorize a write.
export async function sessionIndex(request: Ops['sessions'][0], runs = false, signal?: AbortSignal) {
  try {
    const result = await sessionPage(request, runs, signal)
    return { ...result, partial: false }
  } catch (e) {
    signal?.throwIfAborted()
    const { profile, scope, cursor, query } = request
    if (cursor || (scope !== 'archived' && scope !== 'pinned' && scope !== 'unread')) throw e
    const { recentSessions } = await import('./sessionActions')
    signal?.throwIfAborted()
    return { sessions: recentSessions(profile, scope, query ?? ''), next_cursor: undefined, partial: true }
  }
}

// Read every page before writing. The unread index is offset-based, so a
// chat cleared midway would shift the next page past one that was not.
export async function unreadPages(
  read: (cursor?: string) => Promise<{ sessions: SessionRow[]; next_cursor?: string | null }>,
) {
  const rows: SessionRow[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await read(cursor)
    rows.push(...page.sessions)
    cursor = page.next_cursor || undefined
    if (cursor && (seen.has(cursor) || seen.size >= 1000)) throw Error('The unread list changed.')
    if (cursor) seen.add(cursor)
  } while (cursor)
  return rows
}

export function archivedPage(
  profile: string,
  query: string,
  cursor?: string,
  runs?: boolean,
  signal?: AbortSignal,
) {
  return sessionIndex({ profile, scope: 'archived', query: query || undefined, cursor }, runs, signal)
}

// One profile's next picker page can resolve a whole group of shortcuts.
// For sparse IDs the picker only accepts a single query. Bound those reads
// and accept exact matches only, even when another title contains the ID.
export async function shortcutRows(
  profile: string,
  ids: string[],
  listed: Ops['sessions'][1]['sessions'],
  cursor: string | null | undefined,
  signal: AbortSignal,
) {
  const present = new Set(listed.map(storedId))
  const missing = new Set(ids.filter((id) => !present.has(id)).slice(0, 20))
  const rows: typeof listed = []
  const accept = (page: Ops['sessions'][1]) => {
    for (const row of page.sessions) {
      const id = storedId(row)
      if (id && missing.delete(id)) rows.push(row)
    }
  }
  signal.throwIfAborted()
  if (missing.size > 1 && cursor) {
    const page = await window.hq.call('sessions', { profile, cursor }).catch(() => undefined)
    signal.throwIfAborted()
    if (page) accept(page)
  }
  await collect(
    [...missing],
    async (query) => {
      if (missing.has(query)) accept(await window.hq.call('sessions', { profile, query }))
    },
    signal,
  )
  signal.throwIfAborted()
  return rows
}
