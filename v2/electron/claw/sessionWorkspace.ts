import {
  at,
  count,
  date,
  label,
  parts,
  pick,
  rows,
  safe,
  sentence,
  text,
  textField,
  toggle,
  type Data,
  type Values,
} from './fields'
import { row, screen, type Page, type Screen } from './page'
import { agentOf, isConversation, keyOf, openChat, sessionOf, sessionTitle } from './sessions'
import {
  archived,
  background,
  busy,
  catalog,
  current,
  groupId,
  groupName,
  pinned,
  sessionGroup,
  sessionGroups,
  sessionProject,
  stampTime,
  unread,
  wake,
} from './sessionCatalog'
import { sessionEdits } from './sessionEdits'
import { bulkAction, sessionSettings } from './sessionSettings'
import { creationDefaults, categoryPicker, freshGroups, groupManager } from './sessionGroups'
import { sessionFiles } from './sessionFiles'
import { companion, sessionHistory, sessionStorage } from './sessionHistory'
import { publish, sessionDiff } from './sessionGit'

const workspaceViewCache = new WeakMap<object, Record<string, Values> | undefined>()

function readWorkspacePrefs(store: NonNullable<Page['host']['workspace']>) {
  if (workspaceViewCache.has(store)) {
    const cached = workspaceViewCache.get(store)
    if (cached !== undefined) store.assertUnlocked?.()
    return structuredClone(cached)
  }
  const value = store.read()
  workspaceViewCache.set(store, structuredClone(value))
  return value
}

function saveWorkspacePrefs(store: NonNullable<Page['host']['workspace']>, next: Record<string, Values>) {
  store.save(next)
  workspaceViewCache.set(store, structuredClone(next))
}

const defaults: Values = {
  status: 'active',
  group: 'custom',
  sort: 'updated',
  team: 'false',
  runs: 'false',
  previews: 'false',
  empty: 'filter',
  query: '',
}
const preview = (d: Data) =>
  label(d, 'preview', 'lastMessagePreview', 'headlineDigest') ||
  text(at(d, 'lastMessage', 'text')) ||
  text(d.lastMessage)
const tokens = (d: Data) =>
  typeof d.totalTokens === 'number'
    ? parts(
        (d.totalTokensFresh === false ? 'About ' : '') +
          d.totalTokens.toLocaleString() +
          (d.contextTokens ? ' of ' + Number(d.contextTokens).toLocaleString() : '') +
          ' tokens',
      )
    : ''
const status = (p: Page, d: Data, underPinned = false) =>
  parts(
    archived(d) ? 'Archived' : '',
    wake(d) > Date.now() ? 'Snoozed until ' + date(wake(d)) : '',
    busy(p, d) ? 'Working' : d.status !== 'archived' ? d.status : '',
    pinned(d) && !underPinned ? 'Pinned' : '',
    unread(d) ? 'Unread' : '',
  )
async function groups(p: Page) {
  let all: Data[] | undefined
  await p.part('Groups', async () => {
    all = await sessionGroups(p)
  })
  return all
}
function styles(v: Values) {
  return [
    pick(
      'status',
      'Status',
      [
        ['active', 'Active'],
        ['open', 'Open'],
        ['working', 'Working'],
        ['snoozed', 'Snoozed'],
        ['archived', 'Archived'],
        ['all', 'All'],
      ],
      v.status,
    ),
    pick(
      'group',
      'Group by',
      [
        ['custom', 'Custom groups'],
        ['project', 'Project'],
        ['none', 'None'],
      ],
      v.group,
    ),
    pick(
      'sort',
      'Sort by',
      [
        ['updated', 'Recent'],
        ['created', 'Created'],
        ['tokens', 'Token usage'],
        ['name', 'Name'],
      ],
      v.sort,
    ),
    pick(
      'empty',
      'Hide empty groups',
      [
        ['filter', 'When filtering'],
        ['always', 'Always'],
        ['never', 'Never'],
      ],
      v.empty,
    ),
    toggle('team', 'All agents', v.team === 'true'),
    toggle('previews', 'Message previews', v.previews === 'true'),
    toggle('runs', 'Include scheduled and background runs', v.runs === 'true'),
    textField(
      'query',
      'Search sessions',
      v.query,
      true,
      'Search only this view. The search text stays on this Mac.',
    ),
    toggle('remember', 'Save these display settings on this Mac', true, 'Search terms are never saved.'),
  ]
}
function matches(p: Page, v: Values, d: Data) {
  if (v.runs !== 'true' && !isConversation(d)) return false
  if (
    v.status === 'archived'
      ? !archived(d)
      : v.status === 'active'
        ? archived(d) || wake(d) > Date.now()
        : v.status === 'open'
          ? archived(d)
          : v.status === 'snoozed'
            ? wake(d) <= Date.now()
            : v.status === 'working'
              ? archived(d) || !busy(p, d)
              : false
  )
    return false
  const search = v.query.trim().toLowerCase()
  if (!search) return true
  const source = safe(
    [
      keyOf(d),
      sessionTitle(d),
      sessionProject(d),
      sessionGroup(d),
      d.branch,
      d.channel,
      d.workspace,
      d.worktreePath,
      d.model,
      d.status,
      preview(d),
    ].join(' '),
  ).toLowerCase()
  return search.split(/\s+/).every((word) => source.includes(word))
}
function sorted(v: Values, all: Data[]) {
  const time = (d: Data) =>
    stampTime(v.sort === 'created' ? d.createdAt : (d.updatedAt ?? d.lastActiveAt ?? d.createdAt))
  return [...all].sort((a, b) => {
    if (pinned(a) !== pinned(b)) return pinned(a) ? -1 : 1
    if (v.sort === 'tokens')
      return Number(b.totalTokens || 0) - Number(a.totalTokens || 0) || time(b) - time(a)
    if (v.sort === 'name')
      return sessionTitle(a).localeCompare(sessionTitle(b), undefined, { numeric: true }) || time(b) - time(a)
    return time(b) - time(a)
  })
}
function displayName(d: Data) {
  return parts(d.icon, sessionTitle(d))
}
function describe(p: Page, d: Data, v: Values, underPinned = false) {
  return parts(
    '@' + agentOf(d),
    status(p, d, underPinned),
    background(d) !== 'OpenClaw' ? background(d) : '',
    sessionProject(d),
    d.branch,
    d.model,
    tokens(d),
    date(d.updatedAt || d.createdAt),
    v.previews === 'true' ? preview(d).slice(0, 300) : '',
  )
}
function sessionScreen(key: string): Screen {
  return screen('Session workspace', (p) => session(p, key))
}
async function session(p: Page, key: string) {
  const s = await current(p, key)
  const g = await groups(p)
  const copy =
    p.host.copy &&
    p.edit(
      'Copy session key',
      'sessions.list',
      [],
      'Copy ' + key + ' to the clipboard on this Mac.',
      async () => {
        await p.host.copy!(key)
        return 'Session key copied.'
      },
      { grant: 'write' },
    )
  p.group('Session', [
    row(
      displayName(s),
      parts(key, status(p, s), s.model, s.kind, tokens(s), date(s.updatedAt)),
      openChat(p, s),
      copy,
    ),
    !!label(s, 'worktreePath', 'cwd', 'workspace') &&
      row('Folder', parts(label(s, 'worktreePath', 'cwd', 'workspace'), s.branch, s.nodeHost)),
  ])
  p.group('Workspace', [
    p.can('sessions.files.list') &&
      row(
        'Session files',
        'Browse the workspace or files this session used',
        p.link('Session files', sessionFiles(s)),
      ),
    p.can('sessions.diff') &&
      row('Git changes', 'Review commits and patches', p.link('Git changes', sessionDiff(s))),
    p.can('sessions.github.options') &&
      row(
        'GitHub pull request',
        'Review, publish or check a request',
        p.link('GitHub pull request', publish(s)),
      ),
    (p.can('sessions.branches.list') || p.can('chat.history')) &&
      row(
        'Branches and history',
        'Switch, fork or rewind',
        p.link('Branches and history', sessionHistory(s)),
      ),
    (p.can('sessions.companion.state') || p.can('sessions.companion.ask')) &&
      row('Side Chat', 'Ask a question outside the main conversation', p.link('Side Chat', companion(s))),
    p.can('sessions.storage.status') &&
      row(
        'Transcript storage',
        'Gateway usage and maintenance',
        p.link('Transcript storage', screen('Transcript storage', sessionStorage)),
      ),
  ])
  sessionEdits(p, s, g, sessionScreen)
  await sessionSettings(p, s)
}
function create(p: Page, g?: Data[], agentChoices: [string, string][] = []) {
  const category = g?.length ? categoryPicker(g) : undefined
  return p.edit(
    'New session',
    'sessions.create',
    [
      ...(agentChoices.length ? [pick('agentId', 'Agent', agentChoices, p.profile)] : []),
      { ...textField('title', 'Title', '', true), limit: 120 },
      ...(category ? [category.field] : []),
    ],
    'Create a new session on this gateway.',
    async (v) => {
      const agentId = v.agentId || p.profile
      const group = category?.value(v)
      if (group && g) await freshGroups(p, g)
      const response = await p.call(
        'sessions.create',
        { agentId, ...(v.title ? { label: v.title } : {}), ...(group && g ? await creationDefaults(p, g, group) : {}) },
        'write',
      )
      const key = keyOf(response)
      if (!sessionOf(key, agentId))
        throw Error('The gateway did not identify the new session. Refresh before trying again.')
      p.wire.changedSession?.(key, 'new')
      return { notice: 'Session created.', next: sessionScreen(key) }
    },
    { grant: 'write' },
  )
}
function sessionList(v: Values, offset = 0): Screen {
  return screen('Session workspace', (p) => directory(p, v, offset))
}
async function directory(p: Page, v: Values, offset = 0) {
  p.watch('sessions.changed')
  const agent = v.team === 'true' ? undefined : p.profile
  const { items, next } = await catalog(p, agent, offset)
  const list = sorted(
    v,
    items.filter((d) => matches(p, v, d)),
  )
  const g = await groups(p)
  let agents: [string, string][] = []
  let main = p.wire.session?.split(':').slice(2).join(':') || 'main'
  await p.part('Agents', async () => {
    const data = await p.optional('agents.list')
    main = text(data?.mainKey) || main
    agents = rows(data?.agents)
      .filter((d) => text(d.id) && d.kind !== 'system' && safe(d.id) === d.id)
      .map((d) => [text(d.id), parts(at(d, 'identity', 'name') || d.name, '@' + d.id)])
  })
  const local = p.writable() && p.host.workspace
  const fields = styles(v)
  const opt = local ? fields : fields.filter((f) => f.key !== 'remember')
  p.group('Sessions', [
    row(
      count(list.length, 'session'),
      parts(
        agent ? '@' + agent : 'All agents',
        sentence(v.status),
        v.runs === 'true' ? 'Includes background runs' : 'Conversations only',
        v.query ? 'Search “' + v.query + '”' : '',
      ),
      p.link(
        'Display and filters',
        (values) => {
          if (local && values.remember === 'true' && p.writable()) {
            const saved = Object.fromEntries(
              Object.keys(defaults)
                .filter((k) => k !== 'query')
                .map((k) => [k, values[k]]),
            )
            saveWorkspacePrefs(local, { ...readWorkspacePrefs(local), [p.profile]: saved })
          }
          return sessionList(values)
        },
        opt,
      ),
      create(p, g, agents),
      g && p.link('Session groups', screen('Session groups', groupManager)),
      p.can('sessions.storage.status') &&
        p.link('Transcript storage', screen('Transcript storage', sessionStorage)),
    ),
  ])
  const archive = bulkAction(p, list, agent, offset, false, main),
    restore = bulkAction(p, list, agent, offset, true, main)
  if (archive || restore)
    p.group('Selection', [row('Manage multiple sessions', 'Up to 100 at once', archive, restore)])
  const sections = new Map<string, Data[]>()
  const names = new Map(g?.map((d) => [groupId(d), groupName(d)]) || [])
  if (
    v.team !== 'true' &&
    v.group === 'custom' &&
    (v.empty === 'never' || (v.empty === 'filter' && !v.query && v.status === 'active'))
  )
    for (const name of names.values()) sections.set(name, [])
  const parent = (d: Data) => label(d, 'parentSessionKey', 'spawnedBy')
  const byKey = new Map(list.map((d) => [keyOf(d), d]))
  const children = new Map<string, Data[]>()
  for (const d of list) {
    let target = parent(d),
      depth = 0
    while (target && byKey.has(target) && target !== keyOf(d) && depth++ < list.length)
      target = parent(byKey.get(target)!)
    if (byKey.has(parent(d)) && target !== keyOf(d) && depth <= list.length) {
      const key = parent(d)
      const branch = children.get(key) ?? []
      branch.push(d)
      children.set(key, branch)
      continue
    }
    const name =
      v.team === 'true'
        ? '@' + agentOf(d)
        : pinned(d)
          ? 'Pinned'
          : v.group === 'none'
            ? 'Sessions'
            : v.group === 'project'
              ? sessionProject(d) || 'No project'
              : names.get(sessionGroup(d)) || sessionGroup(d) || 'Ungrouped'
    const group = sections.get(name) || []
    group.push(d)
    sections.set(name, group)
  }
  function add(d: Data, name: string, depth = 0): ReturnType<typeof row>[] {
    return [
      row(
        (depth ? '↳ '.repeat(Math.min(depth, 3)) : '') + displayName(d),
        describe(p, d, v, name === 'Pinned'),
        p.link('Session details', sessionScreen(keyOf(d))),
      ),
      ...(children.get(keyOf(d)) || []).flatMap((c) => add(c, name, depth + 1)),
    ]
  }
  for (const [name, items] of [...sections].sort(
    ([a], [b]) => Number(b === 'Pinned') - Number(a === 'Pinned'),
  ))
    p.group(name, items.length ? items.flatMap((d) => add(d, name)) : [row('No sessions')])
  if (!list.length)
    p.group('Results', [row('No matching sessions', 'Change the display filters or try the next page.')])
  if (next)
    p.group('More', [
      row('Next sessions', String(next) + ' checked', p.link('Next sessions', sessionList(v, next))),
    ])
}
export async function sessionWorkspace(p: Page, sessionKey?: string) {
  if (sessionKey !== undefined) {
    if (!sessionOf(sessionKey, p.profile)) throw Error('Choose a session belonging to this agent.')
    return session(p, sessionKey)
  }
  let saved: Values | undefined
  await p.part('Workspace preferences', async () => {
    saved = p.host.workspace ? readWorkspacePrefs(p.host.workspace)?.[p.profile] : undefined
  })
  return directory(p, { ...defaults, ...saved })
}
