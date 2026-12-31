// Words typed to a linked Bot. They stay on this computer, apart from both gateways' own chats and sync queues, until
// they are sent, cleared, or their gateway is removed. A draft whose delivery nobody confirmed keeps that mark.
export type LinkedDraft = { text: string; unconfirmed?: boolean; links?: string[]; unsent?: LinkedUnsent[] }
/** A message to one of HQ's own Bots that did not go out, or that nobody confirmed yet. Files are kept by name only. */
export type LinkedUnsent = { id: string; text: string; time: number; files?: string[]; memo?: boolean }
type Saved = LinkedDraft & { source: string }
const store = 'hq.linkedDrafts.v1'
const maxDrafts = 100

// Used only for words that storage refused, so typing never stops working.
const unsaved = new Map<string, Saved>()

function all(): [string, Saved][] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(store) || '[]')
    return Array.isArray(rows)
      ? rows.filter(
          (row): row is [string, Saved] =>
            Array.isArray(row) && typeof row[0] === 'string' && typeof row[1]?.text === 'string',
        )
      : []
  } catch {
    return []
  }
}
function write(rows: [string, Saved][]) {
  if (rows.length) localStorage.setItem(store, JSON.stringify(rows.slice(-maxDrafts)))
  else localStorage.removeItem(store)
}
export function readLinkedDraft(key: string): LinkedDraft {
  const found = unsaved.get(key) ?? all().find(([saved]) => saved === key)?.[1]
  const links = Array.isArray(found?.links)
    ? found.links.filter((url) => typeof url === 'string').slice(0, 50)
    : []
  const unsent = Array.isArray(found?.unsent)
    ? found.unsent.filter((row) => typeof row?.id === 'string' && typeof row.text === 'string').slice(0, 100)
    : []
  return found
    ? {
        text: found.text,
        ...(found.unconfirmed ? { unconfirmed: true } : {}),
        ...(links.length ? { links } : {}),
        ...(unsent.length ? { unsent } : {}),
      }
    : { text: '' }
}
/** `source` is the gateway the Bot lives on, so removing that gateway takes its drafts along. */
export function saveLinkedDraft(key: string, draft: LinkedDraft, source: string) {
  const rows = all().filter(([saved]) => saved !== key)
  const entry: Saved | undefined =
    draft.text || draft.unconfirmed || draft.links?.length || draft.unsent?.length
      ? {
          text: draft.text,
          ...(draft.unconfirmed ? { unconfirmed: true } : {}),
          ...(draft.links?.length ? { links: draft.links } : {}),
          ...(draft.unsent?.length ? { unsent: draft.unsent } : {}),
          source,
        }
      : undefined
  unsaved.delete(key)
  try {
    write(entry ? [...rows, [key, entry]] : rows)
  } catch {
    if (entry) unsaved.set(key, entry)
  }
}
export const hasLinkedDrafts = () => unsaved.size > 0 || localStorage.getItem(store) !== null
/** Keep only drafts for gateways that are still saved. This computer's own gateway has the empty ID. */
export function keepLinkedDrafts(gateways: readonly string[]) {
  const known = new Set(['', ...gateways])
  for (const [key, draft] of unsaved) if (!known.has(draft.source)) unsaved.delete(key)
  const rows = all()
  const kept = rows.filter(([, draft]) => known.has(draft.source))
  if (kept.length !== rows.length) write(kept)
}
