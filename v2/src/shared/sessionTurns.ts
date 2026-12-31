import type { Message, Thread } from './types'

export type TurnAction = 'rewind' | 'edit' | 'regenerate'

// The gateway rewinds from a stored USER message inclusively. Never infer a
// destructive boundary from presentation indices, provisional IDs or tool rows.
// `own` is a chat of one of HQ's own Bots that can do this. It has no row numbers.
export function turnBoundary(thread: Thread, mid: string, action: TurnAction, own?: boolean) {
  if (own) return ownBoundary(thread, mid, action)
  if (!thread.sid || thread.profile.startsWith('room:') || thread.branch) return
  const { rows } = thread
  const index = rows.findIndex((m) => m.id === mid)
  if (index < 0) return
  const selected = rows[index]
  if (selected.pending || !/^row:[1-9]\d*$/.test(mid) || selected.protectedTurn) return
  const retry = action === 'regenerate'
  if (
    retry &&
    (selected.role !== 'assistant' ||
      rows.slice(index + 1).some((m) => m.role === 'assistant' || m.role === 'user'))
  )
    return
  const target = retry ? rows.slice(0, index).findLast((m) => m.role === 'user') : selected
  if (
    !target ||
    target.role !== 'user' ||
    target.pending ||
    target.protectedTurn ||
    !/^row:[1-9]\d*$/.test(target.id)
  )
    return
  if (action !== 'rewind' && (!target.text.trim() || target.files?.length)) return
  const row = Number(target.id.slice(4))
  if (!Number.isSafeInteger(row)) return
  const start = rows.indexOf(target)
  return {
    target,
    row,
    start,
    count: rows.slice(start).filter((m) => m.role === 'assistant' || m.role === 'user').length,
  }
}

const savedOwn = /^entry:claw:m-[0-9a-f]+/
/** Whether HQ can find this message of its own Bot's chat again, now or once the chat is read anew. */
export function ownMessage(m: Message) {
  return (
    ['assistant', 'user'].includes(m.role) &&
    !m.pending &&
    !m.waiting &&
    !m.delivery &&
    !m.decision &&
    !m.protectedTurn &&
    (savedOwn.test(m.id) || !!m.run)
  )
}
/** The saved id of a message, if it has one. A message or reply seen since the chat was opened has none yet. */
export const ownTarget = (m?: Message) => (m && savedOwn.test(m.id) ? m.id : undefined)
/** The same message after the chat was read again. A reply is known by the message it answers. */
export function ownAgain(before: readonly Message[], mid: string, after: readonly Message[]): Message | undefined {
  const at = before.findIndex((m) => m.id === mid)
  const m = before[at]
  if (!m) return
  if (ownTarget(m)) return after.find((row) => row.id === mid)
  const asked = m.role === 'user' ? m : before.slice(0, at).findLast((row) => row.role === 'user')
  const from = asked ? after.findIndex((row) => row.role === 'user' && (row.id === asked.id || (!!row.run && row.run === asked.run))) : -1
  if (from < 0 || m.role === 'user') return after[from]
  const end = after.findIndex((row, i) => i > from && row.role === 'user')
  return after.slice(from + 1, end < 0 ? undefined : end).findLast((row) => row.role === 'assistant' && !!ownTarget(row))
}

function ownBoundary(thread: Thread, mid: string, action: TurnAction) {
  const { rows } = thread
  // A scheduled run is a record of what a job did.
  if (!thread.sid || thread.sid.includes(':cron:') || thread.running || thread.submitting || thread.prompts.length) return
  const index = rows.findIndex((m) => m.id === mid)
  const selected = rows[index]
  if (!selected || !ownMessage(selected)) return
  const retry = action === 'regenerate'
  if (retry
    ? selected.role !== 'assistant' || rows.slice(index + 1).some((m) => m.role === 'assistant' || m.role === 'user')
    : selected.role !== 'user') return
  const target = retry ? rows.slice(0, index).findLast((m) => m.role === 'user') : selected
  if (!target || !ownMessage(target) || (action === 'edit' && target.voiceTitle)) return
  const start = rows.indexOf(target)
  return {
    target,
    row: 0,
    start,
    count: rows.slice(start).filter((m) => m.role === 'user' || (m.role === 'assistant' && !!(m.text || m.files?.length))).length,
  }
}

const newest = new WeakMap<Message[], string | undefined>()
/** The reply a finished chat ends on. Its rows are read once, however many bubbles ask. */
export function newestReply({ rows, running }: Pick<Thread, 'rows'> & { running?: boolean }) {
  if (running) return
  if (!newest.has(rows)) {
    const last = rows.findLast((m) => m.role === 'assistant' || m.role === 'user')
    newest.set(rows, last?.role === 'assistant' && !last.pending && !last.update ? last.id : undefined)
  }
  return newest.get(rows)
}

export function turnBlocker(thread: Thread, own?: TurnAction) {
  if (thread.readonly || thread.archived) return 'This chat is read-only. Restore it or check access first.'
  if (thread.next && !own) return 'Load the full conversation before changing history.'
  if (thread.cachedAt || thread.loading || thread.error || thread.revision === undefined)
    return 'Refresh this chat before changing history.'
  if (thread.running || thread.submitting || thread.compacting || thread.interruptedReply || thread.held || thread.prompts.length || thread.queued.length)
    return 'Wait for the current work and pending requests to finish.'
  if (own && own !== 'rewind') return
  if (thread.draft || thread.links?.length || thread.quoted || thread.files.length || thread.rows.some((row) => row.delivery))
    return 'Review unsent messages and clear the draft before changing chat history.'
}

// Count only complete, saved turns. Never silently move past a protected
// request and remove an older turn in its place.
export function slashTurn(thread: Thread, count: number) {
  if (thread.next || thread.cachedAt || !Number.isSafeInteger(count) || count < 1) return
  const target = thread.rows.filter(row => row.role === 'user').at(-count)
  if (!target || target.partialOutput || target.voiceTitle || /@(file|image):/.test(target.text)) return
  return turnBoundary(thread, target.id, 'edit')
}
