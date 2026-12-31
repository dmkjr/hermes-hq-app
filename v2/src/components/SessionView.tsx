import { clawList, hasProjects, isHQ } from '../shared/availability'
import { uiText } from '../shared/localization'
import { sessionOrderKey } from '../shared/sessionVisibility'
import { clawFacts, clawGrouping, clawGroupings, clawGroupingTitles } from '../shared/clawSessionList'
import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ListFilter } from 'lucide-react'
import { millis, record } from '../shared/identity'
import { stringList, type AdvancedPreferences } from '../shared/sync'
import { botGroupOrder } from '../shared/chatOrder'
import type { SessionRow } from '../sessionActions'
import { markAllAction } from '../markAllChats'
import type { Bot } from '../shared/types'
import { get, pref, toggle, useHQ } from '../store'
import { botChatsSetting, useBotChatsMode } from './BotChatsInSessions'
import { anchor, Button, Menu, type Action, type MenuPoint } from './ui'

type Entry = {
  bot?: { id: string }
  row: SessionRow
  time: number
  draft: boolean
  attention?: boolean
  waiting?: boolean
  busy?: boolean
  unread?: boolean
}
const statuses = ['Needs you', 'Working', 'Unread', 'Draft', 'Idle']
const noProjects: string[] = []
export function statusOf(c: Entry) {
  return statuses[
    c.attention || c.waiting
      ? 0
      : c.busy || c.row.running
        ? 1
        : c.unread || c.row.unread
          ? 2
          : c.draft
            ? 3
            : 4
  ]
}
export function sessionFolder(r: SessionRow) {
  return r.workspace || r.cwd || 'Home'
}
const recentRows = (p: AdvancedPreferences, flat = false) =>
  !flat && (!p.groupBy || p.groupBy === 'date' || p.groupBy === 'project')
const baseDetails = (p: AdvancedPreferences) => Array.isArray(p.rowDetail) ? stringList(p.rowDetail) : ['updated', 'preview']
export function details(p: AdvancedPreferences, flat = false) {
  const base = baseDetails(p)
  if (!recentRows(p, flat) || typeof p.recentPreview !== 'boolean') return base
  const rest = base.filter(k => k !== 'preview')
  return p.recentPreview ? [...rest, 'preview'] : rest
}
function metric(r: SessionRow, key: string) {
  const data = record(r)
  const n = key === 'tokens' ? (data.total_tokens ?? data.tokens) : (data.cost_usd ?? data.cost)
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}
export function metrics(row: SessionRow, p: AdvancedPreferences) {
  const show = details(p)
  const tokens = metric(row, 'tokens'),
    cost = metric(row, 'cost')
  return [
    show.includes('tokens') && tokens != null && tokens.toLocaleString() + ' tokens',
    show.includes('cost') && cost != null && '$' + cost.toFixed(3),
  ]
    .filter(Boolean)
    .join(' · ')
}
export function sessionOrder(p: AdvancedPreferences, profile = '') {
  const key = (c: Entry) => sessionOrderKey(c.bot?.id ?? profile, c.row.id)
  const manual = new Map(stringList(p.chatOrder, 5000).map((id, i) => [id, i]))
  return (a: Entry, b: Entry) => {
    switch (p.sortBy) {
      case 'created':
        return millis(b.row.started_at) - millis(a.row.started_at) || b.time - a.time
      case 'manual':
        return (manual.get(key(a)) ?? Infinity) - (manual.get(key(b)) ?? Infinity) || b.time - a.time
      case 'status':
        return statuses.indexOf(statusOf(a)) - statuses.indexOf(statusOf(b)) || b.time - a.time
      case 'tokens':
      case 'cost':
        return (metric(b.row, p.sortBy) ?? -1) - (metric(a.row, p.sortBy) ?? -1) || b.time - a.time
      default:
        return b.time - a.time
    }
  }
}
export function saveView(change: AdvancedPreferences) {
  pref({ sessionPrefs: { ...get().prefs.sessionPrefs, ...change } })
}
export type SessionProjects<T> = {
  chosen: string[]
  loading: boolean
  keyOf: (entry: T) => string
  filter: Action
  opened: (open: boolean) => void
  reorder?: () => void
}
export function useSessionFilters<T extends Entry>(source: T[], loading = false,
  { projects, bots, ignore = false, botChats = false }: { projects?: SessionProjects<T>; bots?: Bot[]; ignore?: boolean; botChats?: boolean } = {}) {
  const filtersPref = useHQ((s) => s.prefs.sessionFilters)
  const states = useMemo(
    () => stringList(filtersPref?.states).filter((v) => statuses.includes(v)),
    [filtersPref?.states],
  )
  const folders = useMemo(() => stringList(filtersPref?.folders), [filtersPref?.folders])
  const choices = useMemo(
    () => [...new Set([...folders, ...source.map((c) => sessionFolder(c.row))])].sort(),
    [folders, source],
  )
  const chosen = projects?.chosen ?? noProjects
  const filtered = useMemo(() => {
    if (ignore || (!states.length && !folders.length && !chosen.length)) return source
    if (chosen.length && projects!.loading) return []
    const projectSet = chosen.length ? new Set(chosen) : undefined
    const stateSet = states.length ? new Set(states) : undefined
    const folderSet = folders.length ? new Set(folders) : undefined
    return source.filter(
      (c) =>
        (!stateSet || stateSet.has(statusOf(c))) &&
        (!folderSet || folderSet.has(sessionFolder(c.row))) &&
        (!projectSet || projectSet.has(projects!.keyOf(c))),
    )
  }, [source, states, folders, chosen, ignore, projects?.loading, projects?.keyOf])
  const rows = useMemo(() => source.map((c) => c.row), [source])
  // How many chats each status holds, before the status filter narrows them.
  const counts = useMemo(() => {
    const totals = new Map<string, number>()
    if (chosen.length && projects!.loading) return totals
    for (const c of source) {
      if (folders.length && !folders.includes(sessionFolder(c.row))) continue
      if (chosen.length && !chosen.includes(projects!.keyOf(c))) continue
      const status = statusOf(c)
      totals.set(status, (totals.get(status) ?? 0) + 1)
    }
    return totals
  }, [source, folders, chosen, projects?.loading, projects?.keyOf])
  const count = states.length + folders.length + chosen.length
  const hq = useHQ((s) => isHQ(s.host))
  const filters: Action[] = [
    {
      label: uiText("Status filter"),
      divider: true,
      sub: statuses.map((label) => ({
        label: uiText(label) + (counts.get(label) ? ` (${counts.get(label)})` : ''),
        choice: 'checkbox' as const,
        checked: states.includes(label),
        action: () => pref({ sessionFilters: { ...filtersPref, states: toggle(states, label), folders } }),
      })),
    },
    // HQ's own Bots each have one folder, so there is nothing to choose between.
    ...(hq ? [] : [{
      label: uiText("Folder filter"),
      disabled: loading || !choices.length,
      sub: choices.map((label) => ({
        label,
        choice: 'checkbox' as const,
        checked: folders.includes(label),
        action: () => pref({ sessionFilters: { ...filtersPref, states, folders: toggle(folders, label) } }),
      })),
    }]),
    ...(projects ? [projects.filter] : []),
    { label: uiText("Clear filters"), disabled: !count, action: () => pref({ sessionFilters: undefined }) },
  ]
  return {
    filtered,
    count,
    control: <SessionView rows={rows} filters={filters} count={count} projects={!!projects} bots={bots} botChats={botChats} opened={projects?.opened} reorder={projects?.reorder} />,
  }
}
function SessionView({ rows, filters, count, projects, bots, botChats, opened, reorder }: {
  rows: SessionRow[]; filters: Action[]; count: number; projects: boolean; bots?: Bot[]; botChats: boolean; opened?: (open: boolean) => void; reorder?: () => void
}) {
  const p = useHQ((s) => s.prefs.sessionPrefs)
  const faces = useHQ((s) => s.prefs.sessionFaces !== false)
  const sources = useHQ((s) => s.prefs.sessionSources)
  const flat = useHQ((s) => s.prefs.flatSessions)
  const showProjects=useHQ(s=>!s.prefs.hideSessionProjects&&hasProjects(s.host))
  const offersProjects=useHQ(s=>hasProjects(s.host))
  const claw=useHQ(s=>clawList(s.host))
  const includeProjects = useHQ((s) => s.prefs.projectsInRecent !== false)
  const botChatsMode = useBotChatsMode()
  const [menu, show] = useState<{ at: MenuPoint; trigger: HTMLElement }>()
  const options = (field: string, choices: string[][], value: unknown) =>
    choices.map(([id, label]) => ({
      label,
      choice: 'radio' as const, checked: value === id,
      action: () => {
        if (field === 'groupBy') pref({ flatSessions: false })
        saveView({ [field]: id })
      },
    }))
  const available = [
    ['tokens', 'Tokens'],
    ['cost', 'Cost'],
  ].filter(
    ([key]) => rows.some((row) => metric(row, key) != null) || p.sortBy === key || details(p).includes(key),
  )
  const several = useHQ((s) => s.bots.filter((b) => !b.members && !b.hidden).length > 1)
  const own = flat ? 'flat' : clawGrouping(p.openClawGrouping)
  const clawChoices = clawGroupings.filter((id) => id === own ||
    (id === 'repo' ? rows.some((row) => clawFacts(row)?.repo) : id !== 'agent' || several))
  const items: Action[] = [
    {
      label: uiText("Sort by"),
      sub: options(
        'sortBy',
        [
          ['updated', 'Updated'],
          ['created', 'Created'],
          ['status', 'Status'],
          ...available,
          ['manual', 'Manual'],
        ],
        p.sortBy ?? 'updated',
      ),
    },
    {
      label: uiText("Group by"),
      sub: claw ? clawChoices.map((id) => ({
        label: uiText(clawGroupingTitles[id]),
        choice: 'radio' as const,
        checked: own === id,
        action: () => {
          pref({ flatSessions: false })
          saveView({ openClawGrouping: id })
        },
      })) : [
        ...options(
          'groupBy',
          [
            ['date', 'Recent'],
            ['bot', 'Bot'],
            ...(offersProjects ? [['project', projects ? 'Project' : 'Project folder']] : []),
            ['status', 'Status'],
          ],
          flat ? '' : (p.groupBy ?? 'date'),
        ),
        {
          label: uiText("Flat list"),
          choice: 'radio' as const,
          checked: !!flat,
          action: () => pref({ flatSessions: true }),
        },
        ...(reorder ? [{ label: uiText("Reorder projects…"), divider: true, action: reorder }] : []),
        ...(p.groupBy === 'bot' && !flat && stringList(p.botGroupOrder).length
          ? [{ label: uiText("Use default order"), divider: true, action: () => saveView({ botGroupOrder: [] }) }] : []),
      ],
    },
    {
      label: uiText("Row detail"),
      sub: [
        ...[['updated', 'Time'], ['preview', 'Preview'], ...available].map(([key, label]) => ({
          label,
          choice: 'checkbox' as const,
          checked: details(p, flat).includes(key),
          action: () => saveView(key === 'preview' && recentRows(p,flat)
            ? {recentPreview: !details(p, flat).includes('preview')}
            : {rowDetail: toggle(baseDetails(p), key)}),
        })),
        {
          label: uiText("Bot faces"),
          choice: 'checkbox' as const,
          checked: faces,
          action: () => pref({ sessionFaces: !faces }),
        },
      ],
    },
    {
      label: uiText("Include in All chats"),
      divider: true,
      sub: [
        {
          label: uiText("Other apps"),
          choice: 'checkbox' as const,
          checked: sources?.outside !== false,
          action: () => pref({ sessionSources: { ...sources, outside: sources?.outside === false } }),
        },
        {
          label: uiText("Background runs"),
          choice: 'checkbox' as const,
          checked: !!sources?.runs,
          action: () => pref({ sessionSources: { ...sources, runs: !sources?.runs } }),
        },
        {
          label: uiText("Archived chats"),
          choice: 'checkbox' as const,
          checked: !!sources?.archive,
          action: () => pref({ sessionSources: { ...sources, archive: !sources?.archive } }),
        },
      ],
    },
    ...(claw
      ? []
      : [
          ...(!offersProjects ? [] : [{
            label: uiText("Show Projects tab"),
            choice: 'checkbox' as const,
            checked: showProjects,
            action: () => pref({ hideSessionProjects: showProjects }),
          },
          {
            label: uiText("Project chats in Recent"),
            choice: 'checkbox' as const,
            checked: includeProjects,
            action: () => pref({ projectsInRecent: !includeProjects }),
          }]),
          ...(botChats ? [botChatsSetting(botChatsMode)] : []),
        ]),
    ...filters,
    ...(bots ? [markAllAction(bots)] : []),
    {
      label: uiText("Reset list settings"),
      divider: true,
      action: () => {
        saveView({ ...(claw ? { openClawGrouping: 'zones' } : {}), sortBy: 'updated', groupBy: 'date', recentPreview: true, rowDetail: ['updated', 'preview'] })
        pref({
          sessionFaces: true,
          projectsInRecent: true,
          ...(botChats && !claw ? { sessionBotChats: undefined } : {}),
          hideSessionProjects: false,
          flatSessions: false,
          sessionFilters: undefined,
          sessionSources: undefined,
        })
      },
    },
  ]
  return (
    <>
      <Button
        plain
        size={16}
        icon={ListFilter}
        label={count ? 'Sort and group chats, ' + count + ' filters' : uiText("Sort and group chats")}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => {
          opened?.(!menu)
          show(menu ? undefined : { at: anchor(e, false, true), trigger: e.currentTarget })
        }}
      />
      {!!count && <small>{count}</small>}
      {menu && <Menu {...menu} items={items} close={() => { opened?.(false); show(undefined) }} />}
    </>
  )
}

export function orderedGroups<T extends { time: number }>(groups: Map<string, T[]>, p: AdvancedPreferences) {
  const field = p.groupBy === 'project' ? 'projectOrder' : p.groupBy === 'bot' ? 'botGroupOrder' : undefined
  const order = field ? stringList(p[field]) : []
  const rank = new Map(order.map((id, i) => [id, i]))
  const sorted = p.groupBy === 'bot' ? botGroupOrder([...groups], order)
    : [...groups].sort(([a], [b]) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity))
  const ids = sorted.map(([id]) => id)
  return sorted.map(([id, entries], index) => {
    const move = (offset: number) => {
      if (!field) return
      const next = ids.slice()
      next.splice(index + offset, 0, ...next.splice(index, 1))
      const active = new Set(ids)
      let i = 0
      const restored = order.map((key) => (active.has(key) ? next[i++] : key))
      saveView({ [field]: restored.concat(next.slice(i)) })
    }
    const action =
      field && ids.length > 1 ? (
        <div>
          <Button
            plain
            size={14}
            label={'Move ' + id + ' up'}
            icon={ArrowUp}
            disabled={!index}
            onClick={() => move(-1)}
          />
          <Button
            plain
            size={14}
            label={'Move ' + id + ' down'}
            icon={ArrowDown}
            disabled={index === ids.length - 1}
            onClick={() => move(1)}
          />
        </div>
      ) : undefined
    return { id, entries, action }
  })
}
