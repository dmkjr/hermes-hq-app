import type {
  ConnectorCatalogRow,
  ConnectorRow,
  McpCatalogEntry,
  McpServerRuntimeRow,
} from '../../vendor/hermes/gateway-contract.generated'
import type { Toolkit } from '../../electron/composioApi'
import type { InstalledConnector } from '../../electron/connectorDirectory'
import type { Connector } from '../shared/connectorSearch'
import names from '../shared/composioDirectory.json'
import picked from '../shared/pickedConnectors.json'
import { uiText } from '../shared/localization'
import { searchText } from '../shared/searchText'

// An app can have independent connections through more than one provider.
export type AppSource = 'nous' | 'hermes' | 'composio'
export type AppState = 'connected' | 'attention' | 'pending' | 'off' | 'available'
export type AppEntry = {
  /** Sign-in, status and management are scoped to the provider. */
  id: string
  /** Shared only for matching names, categories and example prompts. */
  appId: string
  source: AppSource
  /** The name the chosen method uses for this app. */
  slug: string
  name: string
  description: string
  category: string
  state: AppState
  issue?: string
  /** The signed-in account, when the service reports one. */
  account?: string
  /** Connecting needs the one-time Composio key first. */
  setup?: boolean
  /** Connects straight to this address through the Bot's own Hermes. */
  url?: string
  /** Who runs a direct connector, as its web address. */
  host?: string
  /** HQ tried a picked app. Nobody at HQ has reviewed a community one. */
  by?: 'picked' | 'community'
  /** Where its logo comes from: a connector on the list, or an app Composio has a picture of. */
  logo?: { url: string } | { slug: string }
}
const index: Record<string, string> = names
export const appId = (slug: string) =>
  slug
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/mcp$/, '')
// "notion" and "notion_mcp" are one app. The plain listing gives it its name.
const directory = new Map(
  Object.keys(index).sort((a, b) => Number(/mcp$/.test(b)) - Number(/mcp$/.test(a))).map((slug) => [appId(slug), slug]),
)

const featured = new Map([
  ['gmail', 'Search mail and draft replies'],
  ['googlecalendar', 'Plan meetings and check availability'],
  ['googledrive', 'Find files and shared folders'],
  ['notion', 'Search pages and organize notes'],
  ['github', 'Review issues and pull requests'],
  ['slack', 'Find messages and follow channels'],
  ['linear', 'Track issues and projects'],
  ['dropbox', 'Browse and share files'],
  ['todoist', 'Add and check off tasks'],
  ['stripe', 'Look up payments and customers'],
  ['airtable', 'Read and update your bases'],
  ['outlook', 'Search mail and plan your week'],
  ['googledocs', 'Read, write and edit documents'],
  ['figma', 'Look through designs and comments'],
  ['asana', 'Follow projects and tasks'],
  ['hubspot', 'Look up contacts and deals'],
])
const featuredOrder = new Map([...featured.keys()].map((id, index) => [id, index]))

const examples = new Map<string, string[]>([
  ['gmail', ['Summarize my unread email from today', 'Draft a reply to the latest message from my accountant']],
  ['googlecalendar', ['What’s on my calendar tomorrow?', 'Find a free hour for a meeting this week']],
  ['googledrive', ['Find the latest version of our budget sheet', 'Summarize the files shared with me this week']],
  ['notion', ['Find my notes about the product launch', 'Make a page with my tasks for this week']],
  ['github', ['What pull requests are waiting for my review?', 'Summarize the newest issues in my repositories']],
  ['slack', ['Catch me up on what I missed today', 'Find the messages where someone asked me a question']],
  ['linear', ['What issues are assigned to me?', 'Summarize what changed in this cycle']],
  ['dropbox', ['Find the file I edited most recently', 'List the folders I share with other people']],
  ['todoist', ['What do I need to do today?', 'Add “book a dentist appointment” to my tasks']],
  ['stripe', ['How did this week’s payments compare with last week?', 'Show me any failed payments from today']],
  ['airtable', ['List my bases and what each one is for', 'Find the records that changed this week']],
  ['outlook', ['Summarize my unread email from today', 'What’s on my calendar tomorrow?']],
])
export const tryPrompts = (app: AppEntry) =>
  examples.get(app.appId) ?? [uiText('What can you help me do with %@?').replace('%@', () => app.name)]

const issues: Record<string, string> = {
  expired: 'Sign-in expired',
  revoked: 'Access was removed',
  inactive: 'Account inactive',
  failed: 'Connection failed',
}
function nousEntry(row: ConnectorCatalogRow, account: ConnectorRow | undefined, label = ''): AppEntry {
  const status = account?.connection_status ?? ''
  const issue = account && account.enabled !== false ? issues[status] : undefined
  return {
    ...identity('nous', appId(row.slug)),
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    issue,
    account: label,
    state:
      account?.enabled === false
        ? 'off'
        : issue
          ? 'attention'
          : status === 'pending'
            ? 'pending'
            : account?.connected
              ? 'connected'
              : 'available',
  }
}
const title = (slug: string) =>
  slug
    .split(/[-_\s]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
export const appName = (slug: string) => {
  const known = directory.get(appId(slug))
  return known ? index[known] : title(slug)
}
const pickedIds = new Map(picked.apps.map((app, index) => [appId(app.slug), index]))
const pickedEntry = (app: (typeof picked.apps)[number]): AppEntry => ({
  ...identity('hermes', appId(app.slug)),
  slug: app.slug,
  name: app.name,
  description: app.description,
  category: '',
  url: app.url,
  host: new URL(app.url).hostname,
  by: 'picked',
  state: 'available',
})
export const communityEntry = (row: Connector): AppEntry => ({
  id: 'community-' + row.url,
  appId: 'community',
  source: 'hermes',
  slug: row.url,
  name: row.name,
  description: row.description,
  category: '',
  url: row.url,
  host: new URL(row.url).hostname,
  by: 'community',
  logo: { url: row.url },
  state: 'available',
})
/** The entry a server gets once the Bot has it. */
export const serverEntryId = (server: string) => identity('hermes', appId(server)).id
function hermesEntry(row: McpCatalogEntry, server: McpServerRuntimeRow | undefined, from?: InstalledConnector): AppEntry | undefined {
  const installed = row.installed || !!server
  // Servers that run a command or ask for keys are set up in the Bot's settings, not with one click.
  if (!installed && (!/http|sse/i.test(row.transport) || row.requires?.length)) return
  const id = appId(row.connector_slug || row.name)
  const known = directory.get(id)
  const issue = server?.needs_auth ? 'Sign in to finish' : server?.status === 'failed' ? 'Connection failed' : undefined
  return {
    ...identity('hermes', id),
    slug: row.name,
    name: from?.name ?? (known ? index[known] : title(row.name)),
    description: row.description || from?.description || '',
    category: '',
    host: from?.host,
    by: from && (from.picked ? 'picked' : 'community'),
    logo: from && !from.picked ? { url: from.url } : undefined,
    issue,
    state: !installed ? 'available' : server?.disabled ? 'off' : issue ? 'attention' : 'connected',
  }
}
function composioEntry(slug: string, linked: Toolkit | undefined, ready: boolean): AppEntry {
  const id = appId(slug)
  const issue = linked && linked.status !== 'ACTIVE' ? issues[linked.status.toLowerCase()] : undefined
  return {
    ...identity('composio', id),
    slug,
    name: linked?.name || index[slug] || slug,
    account: linked?.alias,
    description: linked?.description || '',
    category: '',
    issue,
    setup: !ready,
    state: !linked ? 'available' : issue ? 'attention' : 'connected',
  }
}
export type AppData = {
  catalog?: ConnectorCatalogRow[]
  accounts?: ConnectorRow[]
  /** False when this gateway has no Nous sign-in. Undefined while that is still loading. */
  nousReady?: boolean
  labels?: Record<string, string>
  presets?: McpCatalogEntry[]
  servers?: McpServerRuntimeRow[]
  /** The Bot's servers that are on HQ's list. Undefined while loading, or when the gateway can't say. */
  installed?: InstalledConnector[]
  /** Apps already signed in through Composio. */
  linked?: Toolkit[]
  composioReady: boolean
}
const states: AppState[] = ['connected', 'attention', 'pending', 'off', 'available']
const sources: AppSource[] = ['nous', 'composio', 'hermes']
export const providerName = { nous: 'Nous', composio: 'Composio', hermes: 'Bot server' }
export const via = { nous: 'Via Nous', composio: 'Via Composio', hermes: 'Via Bot server' }
export const viaOf = (app: AppEntry) =>
  app.by === 'picked' ? 'Picked by HQ' : app.by === 'community' ? 'Community' : via[app.source]
const identity = (source: AppSource, appId: string) => ({ id: source + '-' + appId, appId, source })

export function mergeApps(data: AppData): AppEntry[] {
  const best = new Map<string, AppEntry>()
  const about = new Map<string, Pick<AppEntry, 'description' | 'category'>>()
  const add = (app?: AppEntry) => {
    if (!app?.appId) return
    const known = about.get(app.appId)
    about.set(app.appId, {
      description: known?.description || app.description,
      category: known?.category || app.category,
    })
    const current = best.get(app.id)
    if (!current || states.indexOf(app.state) < states.indexOf(current.state)) best.set(app.id, app)
  }
  const accounts = new Map(data.accounts?.map((row) => [row.connector, row]))
  for (const row of data.catalog ?? []) {
    const app = nousEntry(row, accounts.get(row.slug), data.labels?.[row.slug])
    if (data.nousReady === false && app.state === 'available') about.set(app.appId, app)
    else add(app)
  }
  const servers = new Map(data.servers?.map((row) => [row.name, row]))
  for (const row of data.presets ?? []) add(hermesEntry(row, servers.get(row.name)))
  // Newer Hermes lists no presets, so a Bot's own servers are read directly. Plugins manage theirs, and
  // "composio" is the project itself.
  const listed = new Set(data.presets?.map((row) => row.name))
  for (const row of data.servers ?? [])
    if (!listed.has(row.name) && row.source === 'config' && row.name !== 'composio')
      add(hermesEntry({ name: row.name, description: '', installed: true, enabled: !row.disabled, requires: [], transport: row.transport },
        row, data.installed?.find((app) => app.server === row.name)))
  if (data.installed) {
    const have = new Set(data.installed.map((app) => app.name))
    for (const app of picked.apps) if (!have.has(app.name)) add(pickedEntry(app))
  }
  // A sign-in that was started and never finished is not a connection.
  const linked = new Map(
    data.linked?.filter((row) => row.status === 'ACTIVE' || issues[row.status.toLowerCase()]).map((row) => [row.slug, row]),
  )
  for (const slug of new Set([...linked.keys(), ...directory.values()]))
    add(composioEntry(slug, linked.get(slug), data.composioReady))
  return Array.from(best.values(), (app) => ({
    ...app,
    // Only names HQ already knows are looked up, never what someone called their own server.
    logo: app.logo ?? (app.by !== 'community' && directory.has(app.appId) ? { slug: directory.get(app.appId)! } : undefined),
    description: featured.get(app.appId) || about.get(app.appId)?.description || app.description,
    category: about.get(app.appId)?.category || '',
  }))
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const sortApps = (apps: AppEntry[]) =>
  apps.toSorted((a, b) => byName.compare(a.name, b.name) || a.id.localeCompare(b.id))
const displayOrder: AppState[] = ['attention', 'connected', 'pending', 'off', 'available']

/** What the person already has, with anything that needs them first. */
export const yourApps = (apps: AppEntry[]) =>
  apps
    .filter((app) => app.state !== 'available')
    .sort(
      (a, b) =>
        displayOrder.indexOf(a.state) - displayOrder.indexOf(b.state) ||
        byName.compare(a.name, b.name) ||
        a.id.localeCompare(b.id),
    )

// Nous signs in with one tap, a direct connector needs no extra account, and Composio needs a key.
const easiest: AppSource[] = ['nous', 'hermes', 'composio']
/** One entry per app: every connection the person has, else the easiest way to connect it. */
export function oneEach(apps: AppEntry[]) {
  const best = new Map<string, AppEntry>()
  const mine = new Set(apps.filter((app) => app.state !== 'available').map((app) => app.appId))
  for (const app of apps) {
    if (app.state !== 'available' || mine.has(app.appId)) continue
    const current = best.get(app.appId)
    if (!current || easiest.indexOf(app.source) < easiest.indexOf(current.source)) best.set(app.appId, app)
  }
  return apps.filter((app) => app.state !== 'available' || best.get(app.appId) === app)
}
/** The same app through another provider. */
export const otherWays = (apps: AppEntry[], app: AppEntry) =>
  apps
    .filter((row) => row.appId === app.appId && row.id !== app.id)
    .sort((a, b) => easiest.indexOf(a.source) - easiest.indexOf(b.source))

const rank = (app: AppEntry) => featuredOrder.get(app.appId) ?? featured.size + (pickedIds.get(app.appId) ?? picked.apps.length)
/** Well-known apps to start with. The ones that connect without a key come first. */
export const popularApps = (apps: AppEntry[], count: number) =>
  oneEach(apps)
    .filter((app) => app.state === 'available' && (featured.has(app.appId) || pickedIds.has(app.appId)))
    .sort((a, b) => Number(!!a.setup) - Number(!!b.setup) || rank(a) - rank(b))
    .slice(0, count)

/** Things to ask for, from the person's own apps first. */
export function ideas(apps: AppEntry[], count: number) {
  const ready = yourApps(apps).filter((app) => app.state === 'connected')
  const from = [...ready, ...popularApps(apps, 20).filter((app) => !app.setup)].filter((app) => examples.has(app.appId))
  const seen = new Set<string>()
  return from
    .filter((app) => !seen.has(app.appId) && seen.add(app.appId))
    .slice(0, count)
    .map((app) => ({ app, text: examples.get(app.appId)![0] }))
}

/** Names first, so typing "git" lists GitHub before an app that only mentions it. */
export function searchApps(apps: AppEntry[], query: string) {
  const text = searchText(query.trim())
  if (!text) return apps
  const score = (app: AppEntry) => {
    const name = searchText(app.name)
    const place = name.startsWith(text)
      ? 0
      : name.split(/\s+/).some((word) => word.startsWith(text))
        ? 1
        : name.includes(text) || app.appId.includes(text)
          ? 2
          : searchText(app.description + ' ' + app.category + ' ' + (app.host ?? '') + ' ' + providerName[app.source]).includes(text)
            ? 3
            : 9
    if (place === 9) return
    // Prefer something the person already uses, then the well-known apps.
    const priority = app.state === 'connected' ? 0 : app.state !== 'available' ? 10 : featured.has(app.appId) ? 20 : 30
    return place * 100 + priority + sources.indexOf(app.source)
  }
  return apps
    .flatMap((app) => {
      const value = score(app)
      return value === undefined ? [] : [{ app, value }]
    })
    .sort((a, b) => a.value - b.value || byName.compare(a.app.name, b.app.name))
    .map(({ app }) => app)
}

/** Composio's own sign-in links, as Bots write them in a reply. */
export function signInLinks(text: string) {
  const found = new Map<string, string>()
  const pattern = /(?:\[([^\]\n]*)\]\()?(https:\/\/connect\.composio\.dev\/link\/[\w-]+)/g
  for (const [, label = '', url] of text.matchAll(pattern)) if (!found.get(url)) found.set(url, label)
  const only = found.size === 1 ? text : ''
  return [...found].slice(0, 5).map(([url, label]) => ({ url, slug: appIn(label) ?? appIn(only) }))
}
// Only well-known names count, and only when a single one fits, so a card never names the wrong app.
function appIn(text: string) {
  const words = ' ' + searchText(text).replace(/[^\p{L}\p{N}]+/gu, ' ') + ' '
  const hits = [...featured.keys()].filter((id) => words.includes(' ' + searchText(appName(id)) + ' '))
  return hits.length === 1 ? directory.get(hits[0]) : undefined
}
