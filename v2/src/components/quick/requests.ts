import type {
  CanonicalSessionListRow,
  SessionActiveItem,
} from '../../../vendor/hermes/gateway-contract.generated'
import type { GatewaySection } from '../../shared/gateways'
import { storedId } from '../../shared/identity'
import { ordinaryChat } from '../../shared/sessionVisibility'
import type { Question, Thread } from '../../shared/types'

/** A chat the gateway says is stopped on a question, before it is opened here. */
export type WaitingChat = { profile: string; sid: string; title: string }
export type OpenRequest = { id: string; chatKey: string; thread: Thread; question: Question }
export type OtherRequest = {
  gateway: string
  name: string
  bot: string
  profile: string
  sid: string
  openClaw: boolean
  hq?: boolean
}

/** Requests whose words are already in this window: approvals first, oldest chat first. */
export function openRequests(
  threads: Record<string, Thread>,
  profiles: string[],
  bot?: string,
): OpenRequest[] {
  const all = Object.entries(threads).flatMap(([chatKey, thread]) =>
    thread.archived || !profiles.includes(thread.profile) || (bot && bot !== thread.profile)
      ? []
      : thread.prompts.map((question) => ({
          id: JSON.stringify([thread.profile, thread.sid, question.type, question.id]),
          chatKey,
          thread,
          question,
        })),
  )
  const approval = (r: OpenRequest) => r.question.type === 'approval'
  return [...all.filter(approval), ...all.filter((r) => !approval(r))]
}

/** `session.active_list` keeps `waiting` for a chat blocked on an approval or
 * a question. A row is used only when the Bot's own live list has that chat,
 * so a gateway that ignores the Bot can never put it under the wrong name. */
export function waitingChats(
  profile: string,
  active: SessionActiveItem[] | undefined,
  live: CanonicalSessionListRow[] | undefined,
): WaitingChat[] | undefined {
  if (!Array.isArray(active) || !live) return
  const rows = new Map(live.map((row) => [storedId(row), row]))
  const found = new Map<string, WaitingChat>()
  for (const item of active) {
    if (item?.status !== 'waiting') continue
    const row = rows.get(item.session_key) ?? rows.get(item.id)
    if (!row || !ordinaryChat(row)) continue
    const sid = storedId(row)
    if (sid) found.set(sid, { profile, sid, title: row.title || item.title || '' })
  }
  return [...found.values()]
}

// Events keep this chat's requests current, so its own list wins over an older read.
const followed = (t: Thread) => !!t.epoch && !t.cachedAt && !t.promptDisconnected && !t.loading

/** Leaves out chats whose request is already on the card, or whose open copy
 * has moved on since the gateway was read. */
export function unopenedRequests(
  reads: { profile: string; waiting?: WaitingChat[] }[],
  threads: Thread[],
  bot?: string,
): WaitingChat[] {
  const open = new Set(
    threads
      .filter((t) => t.archived || t.prompts.length || followed(t))
      .map((t) => JSON.stringify([t.profile, t.sid])),
  )
  return reads
    .filter((r) => !bot || r.profile === bot)
    .flatMap((r) => r.waiting ?? [])
    .filter((w) => !open.has(JSON.stringify([w.profile, w.sid])))
}

/** Other gateways' Bots that are waiting. Their windows keep the request itself. */
export function otherRequests(sections: GatewaySection[] | undefined, names: { id: string; name: string }[]) {
  return (sections ?? []).flatMap((s): OtherRequest[] => {
    const gateway = names.find((g) => g.id === s.id)
    if (!gateway || s.state !== 'online') return []
    return s.bots.flatMap((b) =>
      b.attention
        ? [
            {
              gateway: s.id,
              name: gateway.name,
              bot: b.name,
              profile: b.profile,
              sid: b.attention,
              openClaw: s.engine === 'openclaw' && s.harness !== 'hq',
              ...(s.harness === 'hq' && { hq: true }),
            },
          ]
        : [],
    )
  })
}
