import type { CanonicalSessionListRow } from '../../vendor/hermes/gateway-contract.generated'
import { millis } from './identity'
import type { Thread } from './types'

export type OpenChatRow = CanonicalSessionListRow & { project_id?: string | null }
type Listed = { id: string; _lineage_root_id?: string | null; _lineage_ids?: string[] | null }

/** Chats open in this app that a project's page may not list yet, by Bot. The caller decides which project they are in. */
export function openProjectChats(
  threads: Record<string, Thread>,
  options: {
    profiles: Iterable<string>
    /** What the page already lists for this Bot. */
    listed(profile: string): readonly Listed[] | undefined
    /** When the gateway was last asked for this Bot's chats, if it has answered. */
    readAt(profile: string): number | undefined
    /** Working, waiting for an answer, or holding something unsent. */
    active(key: string, thread: Thread): boolean
    marks(profile: string): Record<string, { source?: string | null }>
  },
) {
  const allowed = new Set(options.profiles)
  const known = new Map<string, Set<string>>()
  const found = new Map<string, OpenChatRow[]>()
  const listedIds = (profile: string) => {
    let ids = known.get(profile)
    if (!ids) {
      ids = new Set()
      // A long chat continues under a new id. The open copy can still carry an earlier one.
      for (const row of options.listed(profile) ?? [])
        for (const id of [row.id, row._lineage_root_id, ...(row._lineage_ids ?? [])]) if (id) ids.add(id)
      known.set(profile, ids)
    }
    return ids
  }
  for (const [key, t] of Object.entries(threads)) {
    const { profile, sid } = t
    if (!sid || !allowed.has(profile) || t.branch || t.archived || t.readonly) continue
    if (t.error && !t.rows.some((row) => row.delivery)) continue
    if (listedIds(profile).has(sid)) continue
    const last = millis(t.rows.at(-1)?.time)
    if (!options.active(key, t)) {
      // A reply that ended after the gateway was asked is missing from that answer. An older chat that the gateway
      // leaves out was deleted or moved elsewhere, or is further down the history.
      const at = options.readAt(profile)
      if (!last || (at !== undefined && last < at)) continue
    }
    const row: OpenChatRow = {
      id: sid,
      session_id: sid,
      title: t.title || 'New chat',
      started_at: t.rows[0]?.time ?? null,
      last_active_at: t.rows.at(-1)?.time ?? null,
      cwd: t.cwd ?? null,
      project_id: t.projectId ?? null,
      source: t.source || options.marks(profile)[sid]?.source || 'gui',
      message_count: t.rows.length,
      running: t.running,
    }
    known.get(profile)!.add(sid)
    found.set(profile, [...(found.get(profile) ?? []), row])
  }
  return found
}
