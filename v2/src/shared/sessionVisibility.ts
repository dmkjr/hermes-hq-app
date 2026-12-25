import type { Thread } from './types'

// Native SessionListPipeline.key scopes manual ordering and project pins by Bot.
export const sessionOrderKey = (profile: string, id: string) => profile + '\u001f' + id
export type SessionOrigin = {
  id?: string | null
  session_id?: string | null
  resolved_id?: string | null
  source?: string | null
}
const background = new Set(['tool', 'subagent', 'kanban', 'automation', 'scheduled', 'job', 'system', 'internal'])
const scheduled = new Set(['cron', 'cron_inbox', 'cron_output', 'openclaw_cron_run'])
export function runKind(row: SessionOrigin) {
  const source = row.source?.trim().toLowerCase()
  if ((source && scheduled.has(source)) || [row.id, row.session_id, row.resolved_id].some((id) => id?.startsWith('cron_')))
    return 'scheduled'
  if (source === 'oneshot') return 'oneOff'
  if (source && background.has(source)) return 'background'
}
export const ordinaryChat = (row: SessionOrigin) => !runKind(row)

// The native sidebar requires one message. Keep incomplete summaries and
// conversations with local work even before their first persisted message.
export function emptyGuiSession(
  row: SessionOrigin & {message_count?: number; title?: string | null; preview?: string | null},
  hasWork: boolean,
) {
  return !hasWork && row.source === 'gui' && row.message_count === 0 && !row.title?.trim() && !row.preview?.trim()
}

// Prefer the profile's known session and its continuation over a display
// title. Imported conversations can share the reserved main chat title.
export function primaryChat(
  row: SessionOrigin & {title?: string | null; root_title?: string | null},
  ...known: (string | null | undefined)[]
) {
  if (known.some(Boolean))
    return known.some(id => !!id && [row.resolved_id, row.session_id, row.id].includes(id))
  return ordinaryChat(row) && (row.title === 'Bot Chat' || row.root_title === 'Bot Chat')
}

type ThreadOrigin = Pick<Thread, 'sid' | 'requested' | 'storedId' | 'source'>
export function chatOrigin(chat: ThreadOrigin): SessionOrigin {
  return { id: chat.sid, session_id: chat.storedId, resolved_id: chat.requested, source: chat.source }
}
export function hasUnreadSideChat(
  profile: string,
  threads: Record<string, ThreadOrigin & Pick<Thread, 'profile' | 'archived' | 'unread'>>,
) {
  return Object.values(threads).some(
    (t) => t.profile === profile && t.requested && !t.archived && t.unread && ordinaryChat(chatOrigin(t)),
  )
}

// A live continuation sometimes reports "gui" even for a scheduled parent.
export function mergeSession<T extends SessionOrigin>(previous: T | undefined, live: T): T {
  if (!previous) return live
  const merged = { ...previous, ...live }
  // A live chat often leaves out where it started.
  if (!live.source && previous.source) merged.source = previous.source
  const kind = runKind(previous)
  if (kind === 'scheduled' && runKind(merged) !== 'scheduled') merged.source = 'cron'
  else if (kind && !runKind(merged)) merged.source = previous.source
  return merged
}

// Within one Bot, a compressed conversation can be listed under its old ID
// in the live picker and its continuation in saved history (or vice versa).
export function mergeHistory<T extends SessionOrigin>(rows: T[]) {
  const positions = new Map<string, number>()
  const result: T[] = []
  for (const row of rows) {
    const ids = [row.resolved_id, row.session_id, row.id]
    const existing = ids.find(id => id && positions.has(id))
    const index = existing ? positions.get(existing)! : result.length
    const previous = result[index]
    const merged = mergeSession(previous, row)
    if (previous?.resolved_id && !merged.resolved_id) merged.resolved_id = previous.resolved_id
    result[index] = merged
    for (const id of ids) if (id) positions.set(id, index)
  }
  return result
}

export function outsideChat(row: SessionOrigin) {
  return (
    !!row.source &&
    !runKind(row) &&
    !['gui', 'desktop', 'cli', 'tui', 'local', 'openclaw'].includes(row.source.trim().toLowerCase())
  )
}
export function visibleSource(row: SessionOrigin, display?: { outside?: boolean; runs?: boolean }) {
  return runKind(row) ? !!display?.runs : !outsideChat(row) || display?.outside !== false
}
