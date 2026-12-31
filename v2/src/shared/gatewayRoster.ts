import { cleanPreviewText } from '../hq/bot-preview'
import { matchesSearch } from './botSearch'
import { botSortTime } from './identity'
import { matchesBotView, type BotActivity, type BotKind, type BotSort } from './botView'
import type { GatewayBot, GatewaySection } from './gateways'
import type { Bot } from './types'

/** One Bot or group chat of another gateway. `tag` says the gateway must be
 * in its name, because no header above it does or a name is shared. */
export type RemoteBot = {
  gateway: string
  gatewayName: string
  engine?: 'openclaw'
  harness?: 'hq'
  bot: GatewayBot
  tag: boolean
  /** A group chat's first members, from the same gateway, for its faces. */
  faces?: GatewayBot[]
  /** Hidden on its gateway. Only a search with Hidden Bots open lists it, marked. */
  hidden?: boolean
}
export type RemoteView = {
  kind: BotKind
  activity: BotActivity
  term: string
  sort: BotSort
  now: number
  /** Hidden Bots is open, so a search looks through them too, as on the iPhone. */
  hidden?: boolean
}
export type RemoteRoster = {
  tiles: RemoteBot[]
  pinned: RemoteBot[]
  groups: Map<string, RemoteBot[]>
  hidden: RemoteBot[]
  results: RemoteBot[]
}

export const remoteKey = ({ gateway, bot }: RemoteBot) => JSON.stringify([gateway, bot.profile])
export const remoteName = ({ bot, gatewayName, tag }: RemoteBot) =>
  bot.name + (tag ? ' · ' + gatewayName : '')

/** What the shared list needs to know about one of this window's Bots. `words` adds its
 * last message, role and group members, which only All Gateways Together may show. */
export function gatewayBotFacts(bot: Bot, manual: string[] | undefined, words = false): Partial<GatewayBot> {
  const at = manual?.indexOf(bot.id) ?? -1
  return {
    ...(bot.lastActive > 0 ? { lastActive: bot.lastActive } : {}),
    ...(bot.createdAt ? { created: bot.createdAt } : {}),
    ...(bot.members ? { room: true } : {}),
    // A gateway's own first Bot starts pinned there. That default is not a choice to pin it here.
    ...(bot.pinned && !bot.primary && bot.id !== 'default' ? { pinned: true } : {}),
    ...(at >= 0 ? { order: at } : {}),
    ...(words ? gatewayBotWords(bot) : {}),
  }
}
function gatewayBotWords(bot: Bot): Partial<GatewayBot> {
  const preview = cleanPreviewText(bot.preview ?? '').slice(0, 300)
  return {
    ...(preview ? { preview } : {}),
    ...(bot.description && !bot.members ? { role: bot.description.slice(0, 160) } : {}),
    ...(bot.members?.length ? { members: bot.members.slice(0, 8) } : {}),
    ...(bot.members && bot.description ? { people: bot.description.slice(0, 600) } : {}),
  }
}

/** What a search can find a Bot by: the same fields as this window's own rows. */
function searchText({ bot, gatewayName }: RemoteBot, known: ReadonlyMap<string, GatewayBot>) {
  return [
    bot.name,
    bot.room ? '' : bot.profile,
    gatewayName,
    bot.role ?? '',
    bot.preview ?? '',
    bot.people ?? '',
    // A member's id can be a hidden seat number, so only names count.
    ...(bot.members ?? []).flatMap((id) => known.get(id)?.name ?? []),
  ]
}

const time = (b: GatewayBot) => botSortTime({ lastActive: b.lastActive ?? 0, createdAt: b.created } as Bot)

/** Newest first. A gateway arranged by hand keeps its order under Sort by › Manual. */
function sorted(rows: RemoteBot[], sort: BotSort) {
  const manual = sort === 'manual' && rows.some((r) => r.bot.order !== undefined)
  return [...rows].sort((a, b) =>
    manual ? (a.bot.order ?? 1e5) - (b.bot.order ?? 1e5) : time(b.bot) - time(a.bot),
  )
}

/** Pins from every gateway go to the top, hidden ones to the bottom, and
 * search, filters and sort cover them all. */
export function remoteRoster(
  sections: GatewaySection[],
  names: { id: string; name: string }[],
  local: { id: string; name: string; hidden?: boolean }[],
  view: RemoteView,
  slots: number,
  linkedPins: Set<string>,
): RemoteRoster {
  const out: RemoteRoster = { tiles: [], pinned: [], groups: new Map(), hidden: [], results: [] }
  const used = new Map<string, number>()
  const count = (list: string[]) =>
    new Set(list.map((n) => n.toLowerCase())).forEach((n) => used.set(n, (used.get(n) ?? 0) + 1))
  const online = names.flatMap(({ id, name }) => {
    const section = sections.find((s) => s.id === id)
    return section?.state === 'online' ? [{ section, name }] : []
  })
  // Count names before filtering, so a search never changes what a Bot is called.
  count(local.map((b) => b.name))
  for (const { section } of online) count([...section.bots, ...(section.hidden ?? [])].map((b) => b.name))
  const filtering = !!view.term || view.activity !== 'all'
  const pins: RemoteBot[] = []
  for (const { section, name } of online) {
    // A group's members are Bots of the same gateway, never a same-named Bot of another.
    const known = new Map([...section.bots, ...(section.hidden ?? [])].map((b) => [b.profile, b]))
    const joined = (bot: GatewayBot) => (bot.members ?? []).flatMap((id) => known.get(id) ?? []).slice(0, 2)
    const make = (bot: GatewayBot, global: boolean): RemoteBot => ({
      gateway: section.id,
      gatewayName: name,
      engine: section.engine,
      ...(section.harness ? { harness: section.harness } : {}),
      bot,
      ...(bot.room && bot.members ? { faces: joined(bot) } : {}),
      tag: global || filtering || (used.get(bot.name.toLowerCase()) ?? 0) > 1,
    })
    const matches = (b: GatewayBot) =>
      matchesBotView(
        { members: b.room ? [] : undefined, lastActive: b.lastActive ?? 0 } as unknown as Bot,
        view.kind,
        view.activity,
        b.working,
        view.now,
      )
    const visible = section.bots.filter(matches)
    if (view.term) {
      const secret = view.hidden ? (section.hidden ?? []).filter(matches) : []
      out.results.push(
        ...[
          ...visible.map((b) => make(b, false)),
          ...secret.map((b) => ({ ...make(b, false), hidden: true })),
        ].filter((row) => matchesSearch(searchText(row, known), view.term)),
      )
      continue
    }
    pins.push(
      ...sorted(
        visible
          .filter((b) => b.pinned && !linkedPins.has(JSON.stringify([section.id, b.profile])))
          .map((b) => make(b, true)),
        view.sort,
      ),
    )
    out.groups.set(
      section.id,
      sorted(
        visible.filter((b) => !b.pinned).map((b) => make(b, false)),
        view.sort,
      ),
    )
    out.hidden.push(...(section.hidden ?? []).filter(matches).map((b) => make(b, true)))
  }
  out.results = [...out.results].sort(
    (a, b) => Number(!!b.bot.pinned) - Number(!!a.bot.pinned) || time(b.bot) - time(a.bot),
  )
  out.tiles = pins.slice(0, Math.max(0, slots))
  out.pinned = pins.slice(Math.max(0, slots))
  return out
}
