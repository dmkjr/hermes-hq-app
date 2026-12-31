import type { OutboxItem } from './outbox'
import type { Attachment, Message } from './types'

/** Hermes' and OpenClaw's words for a message that can't be stored, and what HQ says about its own Bots. */
const plainWords: Record<string, string> = {
  'This message is too long to queue. Keep the draft and reconnect to send it.': 'This message is too long to send.',
  'This message is already queued.': 'This message was already sent.',
  'This queued message was already sent or removed.': 'This message was already sent or removed.',
  'The queued message changed.': 'This message changed. Try again.',
  'Too many messages are queued. Reconnect or cancel one first.': 'Too many messages were not sent. Try again or dismiss some first.',
  'Could not read the queued messages.': 'HQ couldn’t read the messages it kept for you.',
  'Unknown queue action.': 'HQ couldn’t send this message.',
}
export const plainSending = (text: string) => plainWords[text] ?? text

// A Bot that HQ runs itself takes messages at any time. The window shows each one at once and never says where it
// waits. `waiting` marks the ones its Bot has not taken up yet, so that the reply under way is drawn above them,
// which is where the saved chat will have them.

/** Where the messages start that the Bot has not taken up yet. Only ones that were not sent can stand among them. */
export function waitingFrom(rows: readonly Message[]) {
  let first = rows.length
  for (let at = rows.length - 1; at >= 0 && (rows[at].waiting || (rows[at].role === 'user' && rows[at].delivery === 'failed')); at--)
    if (rows[at].waiting) first = at
  return first
}
/** The Bot took these up. What follows is drawn below them, and above the ones that still wait. */
export function takenUp(rows: Message[], runs: unknown): Message[] {
  if (!Array.isArray(runs)) return rows
  const from = waitingFrom(rows)
  const taken = (row: Message) => !!row.run && !!row.waiting && runs.includes(row.run)
  const tail = rows.slice(from)
  if (!tail.some(taken)) return rows
  const done = (row: Message) => (taken(row) ? { ...row, waiting: undefined, taken: true as const } : row)
  const waits = (row: Message) => !!row.waiting && !taken(row)
  const first = tail.findIndex(waits)
  // Usually the oldest are taken first, and nothing moves.
  return first < 0 || tail.findLastIndex(taken) < first
    ? [...rows.slice(0, from), ...tail.map(done)]
    : [...rows.slice(0, from), ...tail.filter((row) => !waits(row)).map(done), ...tail.filter(waits)]
}
/** A message that this or another window sent has reached HQ. Its bubble is there already, or gets its place now. */
export function sentIn(rows: Message[], message: Message): Message[] {
  const at = rows.findLastIndex((row) => row.role === 'user' && !!row.run && row.run === message.run)
  if (at >= 0) return rows.with(at, { ...rows[at], delivery: undefined, waiting: message.waiting })
  // Ones this window is still sending reach HQ after it.
  let end = message.waiting ? rows.length : waitingFrom(rows)
  while (end > 0 && rows[end - 1].role === 'user' && rows[end - 1].delivery === 'sending') end--
  return rows.toSpliced(end, 0, message)
}
/** The next reply starts with this message. Any written before it went along. */
export function startedWith(rows: Message[], run: string): Message[] {
  const from = waitingFrom(rows)
  const at = rows.findIndex((row, i) => i >= from && row.run === run)
  return at < 0 ? rows : rows.map((row, i) => (i >= from && i <= at ? { ...row, waiting: undefined } : row))
}

/**
 * A freshly read page together with what only this window knows: the reply being written, messages still on their way
 * and ones that were not sent. No message moves, doubles or goes missing.
 */
export function sentRows(old: readonly Message[], page: Message[], keep: (row: Message) => boolean): Message[] {
  const ids = new Set(page.map((row) => row.id))
  const mine = new Map(old.flatMap((row) => (row.role === 'user' ? [[row.run ?? row.id, row] as const] : [])))
  const saved = new Set<string>()
  const rows = page.map((row) => {
    if (row.role !== 'user' || !row.run) return row
    saved.add(row.run)
    // The picture already on screen stays, so that it doesn’t load a second time.
    const files = mine.get(row.run)?.files
    return files?.length && files.length === row.files?.length && !files.some((file) => file.memo || file.missing)
      ? { ...row, files }
      : row
  })
  const waits = waitingFrom(rows)
  const partial = old.filter((row) => row.pending && row.role !== 'user' && !row.id.startsWith('entry:') && !ids.has(row.id))
  const result = [...rows.slice(0, waits), ...partial]
  const last = rows.slice(waits)
  for (const row of old) {
    if (row.role !== 'user' || saved.has(row.run ?? row.id) || ids.has(row.id) || !keep(row)) continue
    if (row.delivery === 'failed') {
      const next = result.findLastIndex((other) => other.time <= row.time) + 1
      result.splice(next, 0, row)
      continue
    }
    const reply = row.run ? result.findIndex((other) => other.role !== 'user' && other.run === row.run) : -1
    if (reply >= 0) result.splice(reply, 0, row)
    else last.push(row)
  }
  return [...result, ...last]
}

/** One bubble stays one bubble when its local copy gives way to the saved one. */
export const sentKey = (row: Message) => (row.role === 'user' && row.run ? 'sent:' + row.run : row.id)

/** Messages kept on this computer until their chat can take them, drawn like any other message. */
export function withKept(
  rows: Message[],
  items: readonly OutboxItem[],
  files: (id: string) => Attachment[] | undefined,
): Message[] {
  const shown = new Set(rows.flatMap((row) => (row.role === 'user' ? [row.id, row.run] : [])))
  const kept = items.filter((item) => !shown.has(item.id))
  if (!kept.length) return rows
  const result = [...rows]
  for (const item of kept) {
    const row: Message = {
      id: item.id,
      run: item.id,
      role: 'user',
      text: item.text,
      time: item.time,
      files:
        files(item.id) ??
        item.files.map((name, i) => ({ id: item.id + ':' + i, name, path: '', mime: 'application/octet-stream', bytes: 0 })),
      delivery: item.paused ? 'failed' : 'sending',
      ...(!item.paused && { waiting: true }),
    }
    // One that was not sent stays where it was written, also when later ones went out.
    if (item.paused) result.splice(result.findLastIndex((other) => other.time <= item.time) + 1, 0, row)
    else result.push(row)
  }
  return result
}
