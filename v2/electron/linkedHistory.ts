import { hermesSessionId, millis, record, storedId, string } from '../src/shared/identity'
import type { LinkedSession } from '../src/shared/linkedBots'
import { mergeSession, ordinaryChat, primaryChat } from '../src/shared/sessionVisibility'
import type { Ops } from '../src/shared/types'
import type { GatewayHttp } from './gatewayHttp'
import type { SidebarChat } from '../src/shared/chatPlacement'

// A single owner-wide metadata page. Partition before reconciling aliases:
// two profiles on the same gateway may have the same session ID.
export type SidebarBatch = { rows: Map<string, SidebarChat[]>; partial: boolean }
export function sidebarRows(sessions: Page['sessions'], profile: string, main?: string): SidebarChat[] {
  const { items } = historyPage({ scope: 'stored', sessions }, profile, main)
  return items.map(({ id, title, updated, running, pinned, unread, attention }) => ({
    sid: id,
    name: title,
    time: updated ?? 0,
    running: !!running,
    pinned: !!pinned,
    unread: !!unread,
    attention: !!attention,
  }))
}

export async function hermesSidebar(
  http: GatewayHttp,
  current: () => boolean,
  main: (profile: string) => string | undefined,
): Promise<SidebarBatch> {
  const data = await http({
    profile: 'default',
    path: '/api/profiles/sessions/sidebar',
    includeDefaultProfile: true,
    query: { recents_profile: 'all', recents_limit: '200', cron_limit: '1', messaging_limit: '1' },
    timeout: 10000,
    current,
  })
  const recent = record(data.recents)
  if (!current() || !Array.isArray(recent.sessions)) throw Error('Could not load linked chats.')
  const groups = new Map<string, Page['sessions']>()
  for (const raw of recent.sessions.slice(0, 200)) {
    const row = record(raw)
    const profile = string(row.profile || row.profile_name)
    if (!profile || !string(row.id)) continue
    const group = groups.get(profile) ?? []
    group.push({
      ...row,
      id: string(row._lineage_root_id || row.id),
      session_id: string(row.id),
      resolved_id: hermesSessionId(string(row.id), string(row._lineage_root_id)),
      title: string(row.title),
      source: visibleLinkedChat(row, profile) ? string(row.source) : 'internal',
      started_at: Number(row.started_at) || null,
      message_count: Number(row.message_count) || 0,
      last_active_at: Number(row.last_active_at ?? row.last_active) || undefined,
      running: row.is_active === true || row.running === true,
    })
    groups.set(profile, group)
  }
  const rows = new Map<string, SidebarChat[]>()
  for (const [profile, group] of groups) rows.set(profile, sidebarRows(group, profile, main(profile)))
  return {
    rows,
    partial:
      !!recent.has_more || Number(recent.total) > recent.sessions.length || recent.sessions.length >= 200,
  }
}

type Page = Ops['sessions'][1]
type Row = Pick<
  Page['sessions'][number],
  | 'id'
  | 'session_id'
  | 'resolved_id'
  | 'title'
  | 'source'
  | 'started_at'
  | 'last_active_at'
  | 'pinned'
  | 'running'
> & { cursor?: string; unread?: boolean; attention?: boolean }
export type Listed = LinkedSession & {
  cursor?: string
  created?: boolean
  unread?: boolean
  attention?: boolean
}
export type LinkedHistory = {
  rows: Row[]
  items: Listed[]
  visited: Set<string>
  next?: string
}

// Check the raw source record before either adapter discards visibility and
// ownership fields. A list entry alone never grants permission to open a chat.
export function visibleLinkedChat(data: Record<string, unknown>, profile: string) {
  return (
    !data.hidden &&
    !data.isHidden &&
    !data.is_hidden &&
    !data.internal &&
    !data.isInternal &&
    !data.is_internal &&
    !data.isSubagent &&
    !data.isCron &&
    !data.isScheduled &&
    !data.archived &&
    !data.isArchived &&
    data.status !== 'archived' &&
    data.status !== 'hidden' &&
    data.visibility !== 'hidden' &&
    data.visibility !== 'internal' &&
    data.display_kind !== 'hidden' &&
    data.display_kind !== 'internal' &&
    [data.profile, data.profile_name, data.agentId, data.agent_id].every(
      (owner) => !owner || owner === profile,
    ) &&
    [data.kind, data.source, data.createdVia, data.classification].every((tag) => {
      const source = string(tag).trim().toLowerCase()
      return !['bot_room', 'hidden', 'background', 'task'].includes(source) && ordinaryChat({ source })
    })
  )
}

type MergeState = {
  positions: Map<string, number>
  merged: Row[]
  listed: (Listed | undefined)[]
  owned: boolean
}
const mergeStates = new WeakMap<LinkedHistory, MergeState>()

function toListed(row: Row): Listed {
  const updated = millis(row.last_active_at || row.started_at)
  return {
    id: row.resolved_id || row.session_id || row.id,
    title: row.title || 'Untitled chat',
    cursor: row.cursor,
    ...(updated ? { updated } : {}),
    ...(row.pinned ? { pinned: true } : {}),
    ...(row.running ? { running: true } : {}),
    ...(row.unread ? { unread: true } : {}),
    ...(row.attention ? { attention: true } : {}),
  }
}

function mergeRowInto(state: MergeState, row: Row) {
  const ids = [row.resolved_id, row.session_id, row.id]
  const existing = ids.find((id) => id && state.positions.has(id))
  const index = existing ? state.positions.get(existing)! : state.merged.length
  const previous = state.merged[index]
  const merged = mergeSession(previous, row)
  if (previous?.resolved_id && !merged.resolved_id) merged.resolved_id = previous.resolved_id
  state.merged[index] = merged
  state.listed[index] = ordinaryChat(merged) ? toListed(merged) : undefined
  for (const id of ids) if (id) state.positions.set(id, index)
}

function normalizePageRows(page: Page, profile: string, main: string | undefined, cursor: string | undefined): Row[] {
  const out: Row[] = []
  for (const row of page.sessions) {
    if (
      !row ||
      !storedId(row) ||
      [row.id, row.session_id, row.resolved_id].some(
        (id) =>
          id != null &&
          (typeof id !== 'string' || id.length > 512 || id.trim() !== id || /[\x00-\x1f\x7f]/.test(id)),
      )
    )
      continue
    const visible =
      (row.source == null || typeof row.source === 'string') &&
      visibleLinkedChat(record(row), profile) &&
      ordinaryChat(row) &&
      !primaryChat(row, main)
    out.push({
      id: row.id,
      session_id: row.session_id,
      resolved_id: row.resolved_id,
      title: visible ? string(row.title).trim() || string(row.root_title).trim() : '',
      source: visible ? null : 'internal',
      started_at: row.started_at,
      last_active_at: row.last_active_at,
      pinned: row.pinned === true,
      running: row.running === true,
      unread: record(row).unread === true,
      attention: record(row).needs_input === true,
      cursor,
    })
  }
  return out
}

export type HistoryAccumulator = {
  add(page: Page, cursor?: string): string | undefined
  items(): Listed[]
  readonly next: string | undefined
}

export function createHistoryAccumulator(profile: string, main?: string): HistoryAccumulator {
  const state: MergeState = { positions: new Map(), merged: [], listed: [], owned: false }
  const visited = new Set<string>()
  let nextCursor: string | undefined
  return {
    get next() {
      return nextCursor
    },
    add(page: Page, cursor = nextCursor) {
      if (cursor) visited.add(cursor)
      const next = page.next_cursor || undefined
      if (next && (typeof next !== 'string' || next.length > 4096 || visited.has(next)))
        throw Error('The chat list changed. Refresh to try again.')
      for (const normalized of normalizePageRows(page, profile, main, cursor)) {
        mergeRowInto(state, normalized)
      }
      nextCursor = next
      return next
    },
    items() {
      const result: Listed[] = []
      for (const item of state.listed) if (item) result.push(item)
      return result
    },
  }
}

export function historyPage(
  page: Page,
  profile: string,
  main?: string,
  previous?: LinkedHistory,
  cursor = previous?.next,
): LinkedHistory {
  const visited = new Set(previous?.visited)
  if (cursor) visited.add(cursor)
  const next = page.next_cursor || undefined
  if (next && (typeof next !== 'string' || next.length > 4096 || visited.has(next)))
    throw Error('The chat list changed. Refresh to try again.')

  // Retain lineage across pages incrementally in O(R) per page without rescanning prior rows.
  let state: MergeState
  const prevState = previous ? mergeStates.get(previous) : undefined
  if (prevState) {
    if (!prevState.owned) {
      prevState.owned = true
      state = {
        positions: prevState.positions,
        merged: prevState.merged,
        listed: prevState.listed,
        owned: false,
      }
    } else {
      state = {
        positions: new Map(prevState.positions),
        merged: prevState.merged.slice(),
        listed: prevState.listed.slice(),
        owned: false,
      }
    }
  } else {
    state = { positions: new Map(), merged: [], listed: [], owned: false }
    if (previous) {
      for (const row of previous.rows) mergeRowInto(state, row)
    }
  }

  const incoming = normalizePageRows(page, profile, main, cursor)
  const rows = previous?.rows.slice() ?? []
  for (const normalized of incoming) {
    rows.push(normalized)
    mergeRowInto(state, normalized)
  }
  const items: Listed[] = []
  for (const item of state.listed) if (item) items.push(item)
  const result: LinkedHistory = { rows, items, visited, next }
  mergeStates.set(result, state)
  return result
}
