import type { Chat, Message, Thread } from './types'

// Acceptance is not evidence that a display page has reached the admission.
// After this deadline the UI calls the retained text a recovery copy, never
// silently removes it and never offers an automatic resend.
export const sentHistoryLimit = 5 * 60_000
export const sentHistoryWarning = 'Sent · History not confirmed. Copy this message before leaving.'
export function sentHistory(chat: Pick<Thread, 'sid' | 'storedId' | 'generation' | 'groupSource'>, owner: string, now = Date.now()): NonNullable<Message['sent']> {
  return { owner, sid: chat.sid!, storedId: chat.storedId || chat.sid, groupSource: chat.groupSource,
    generation: chat.generation, until: now + sentHistoryLimit }
}

// A compact page elides outputs. Keep only previously displayed, unambiguous
// command/read results. Never revive cards, capabilities or redacted content.
const ordinarySteps = new Set(['terminal', 'execute_code', 'read_file', 'tool_search', 'tool_call'])
function restoreSteps(previous: Message[], rows: Message[]) {
  if (!rows.some(row => row.role === 'tool' && !row.result)) return rows
  function unique(items: Message[]) {
    const calls = new Map<string, Message | undefined>()
    for (const item of items)
      if (item.role === 'tool' && item.callId)
        calls.set(item.callId, calls.has(item.callId) ? undefined : item)
    return calls
  }
  const prior = unique(previous), current = unique(rows)
  return rows.map(row => {
    if (row.role !== 'tool' || !row.callId || current.get(row.callId) !== row ||
        !ordinarySteps.has(row.name ?? '') || row.protectedTurn || row.partialOutput ||
        row.outcomeUnknown || row.result || row.stopped || row.pending || row.outputToken) return row
    const old = prior.get(row.callId)
    if (!old || old.name !== row.name || !old.args || old.args !== row.args ||
        old.pending || old.stopped || old.outcomeUnknown || old.outcomeUnavailable ||
        old.protectedTurn || old.partialOutput || !old.result ||
        (!row.outcomeUnavailable && !!old.toolFailed !== !!row.toolFailed) ||
        (row.run && old.run !== row.run) || (row.id.startsWith('row:') && old.id.startsWith('row:') && row.id !== old.id))
      return row
    return { ...row, result: old.result, exit: row.exit ?? old.exit, durationSeconds: old.durationSeconds,
      toolFailed: old.toolFailed, outcomeUnavailable: undefined }
  })
}

/** Retain only local accepted user rows still present in this exact thread.
 * There is intentionally no second send cache: rewind, edit, queue cancellation
 * and removal revoke retention by removing the row itself. Server order wins.
 * Match identity only; two identical short requests are separate admissions. */
export function mergeSentHistory(previous: Thread, page: Chat, owner: string, rows = page.rows): Message[] {
  const same = previous.sid === page.sid && (previous.cachedAt || previous.generation === page.generation) &&
    (!previous.storedId || !page.storedId || previous.storedId === page.storedId) &&
    (!previous.groupSource || !page.groupSource || previous.groupSource === page.groupSource)
  if (same && previous.sid && previous.storedId && previous.storedId === page.storedId &&
      previous.epoch && previous.epoch === page.epoch && !previous.cachedAt && !page.reset && !page.reuseHistory)
    rows = restoreSteps(previous.rows, rows)
  const valid = (row: Message) => same && row.sent?.owner === owner && row.sent.sid === page.sid &&
    row.sent.generation === page.generation &&
    (!row.sent.storedId || !page.storedId || row.sent.storedId === page.storedId) &&
    (!row.sent.groupSource || !page.groupSource || row.sent.groupSource === page.groupSource)
  const candidates = previous.rows.filter(row => row.role === 'user' && row.sent && !row.delivery && valid(row))
  // Prefix/reuse windows can themselves contain local rows. They are not an
  // authoritative echo and must not certify their own persistence.
  const stored = page.rows.filter(row => row.role === 'user' && !row.sent)
  const matches = new Map<string, string>()
  for (const local of candidates) {
    const found = stored.find(row => row.id === local.id || (!!local.run && row.run === local.run))
    if (found) matches.set(local.id, found.id)
  }
  let result = rows.some(row => row.sent)
    ? rows.filter(row => !row.sent || (valid(row) && !matches.has(row.id))) : rows
  const present = (id: string) => result.findIndex(row => row.id === (matches.get(id) ?? id))
  for (const local of candidates) {
    if (matches.has(local.id) || present(local.id) >= 0) continue
    const at = previous.rows.indexOf(local)
    // Prefer the admission's reply/tool over clocks (gateway and Mac clocks
    // need not agree), then the next/previous surviving transcript anchor.
    let index = local.run ? result.findIndex(row => row.role !== 'user' && row.run === local.run) : -1
    if (index < 0) {
      const next = previous.rows.slice(at + 1).find(row => present(row.id) >= 0)
      if (next) index = present(next.id)
      else {
        const prior = previous.rows.slice(0, at).findLast(row => present(row.id) >= 0)
        index = prior ? present(prior.id) + 1 : result.length
      }
    }
    result = [...result.slice(0, index), local, ...result.slice(index)]
  }
  return result
}
