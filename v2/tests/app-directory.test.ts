import assert from 'node:assert/strict'
import test from 'node:test'
import type { AppData } from '../src/components/appDirectory'
import { ideas, mergeApps, oneEach, otherWays, popularApps, searchApps, signInLinks, yourApps } from '../src/components/appDirectory'
import type { Toolkit } from '../electron/composioApi'

const nous = (slug: string, name: string) => ({ slug, name, description: 'About ' + name, category: 'Work' })
const account = (connector: string, status: 'active' | 'expired' | 'pending' | null, connected = true) => ({
  connector, enabled: true, connected, connection_status: status, status_reason: null, gateway_disabled_tools: [],
})
const toolkit = (slug: string, status: string): Toolkit => ({ slug, name: slug, description: '', noAuth: false, custom: false, status })
const preset = (name: string, extra = {}) => ({
  name, description: 'About ' + name, installed: false, enabled: false, requires: [], transport: 'http', ...extra,
})
const find = (data: Partial<AppData>, id: string) =>
  mergeApps({ composioReady: false, nousReady: true, ...data }).filter((app) => app.appId === id)

test('each provider keeps its own connection and setup status', () => {
  const data = { catalog: [nous('linear', 'Linear')], accounts: [], presets: [preset('linear')] }
  assert.deepEqual(find(data, 'linear').map((app) => app.id), ['nous-linear', 'hermes-linear', 'composio-linear'])
  assert.equal(find({ presets: [preset('linear')] }, 'linear')[0].source, 'hermes')
  assert.deepEqual(find({}, 'linear').map((app) => [app.source, app.setup]), [['composio', true]])
  assert.equal(find({ composioReady: true }, 'linear')[0].setup, false)
})
test('aliases merge within each provider only', () => {
  const rows = find({ catalog: [nous('google-calendar', 'Google Calendar')], presets: [preset('google_calendar_mcp')] }, 'googlecalendar')
  assert.deepEqual(rows.map((app) => app.id), ['nous-googlecalendar', 'hermes-googlecalendar', 'composio-googlecalendar'])
  assert.equal(find({}, 'notion').length, 1)
})
test('an app that already works keeps its connection, and an expired one never hides it', () => {
  const linked = [{ ...toolkit('gmail', 'ACTIVE'), alias: 'Work' }]
  const catalog = [nous('gmail', 'Gmail')]
  const both = find({ catalog, accounts: [account('gmail', 'active')], linked, composioReady: true }, 'gmail')
  assert.equal(both.find((app) => app.source === 'composio')?.account, 'Work')
  assert.deepEqual(searchApps(both, 'gmail').map((app) => app.id), ['nous-gmail', 'composio-gmail'])
  assert.deepEqual(searchApps(both, 'composio').map((app) => app.id), ['composio-gmail'])
  const rows = find({ catalog, accounts: [account('gmail', 'expired')], linked, composioReady: true }, 'gmail')
  assert.deepEqual(rows.map((app) => [app.source, app.state]), [['nous', 'attention'], ['composio', 'connected']])
  assert.equal(searchApps(rows, 'gmail')[0].source, 'composio')
  assert.equal(yourApps(rows)[0].source, 'nous')
  const [expired] = find({ catalog, accounts: [account('gmail', 'expired')] }, 'gmail')
  assert.deepEqual([expired.state, expired.issue], ['attention', 'Sign-in expired'])
  assert.equal(find({ linked: [toolkit('gmail', 'INITIATED')], composioReady: true }, 'gmail')[0].state, 'available')
})
test('without a Nous sign-in the app falls back to a method that can connect', () => {
  const [row] = find({ catalog: [nous('github', 'GitHub')], nousReady: false }, 'github')
  assert.deepEqual([row.source, row.setup], ['composio', true])
})
test('servers that need keys or run commands are not offered as one-click apps', () => {
  assert.equal(find({ presets: [preset('studio_notes_demo', { requires: ['TOKEN'] })] }, 'studionotesdemo').length, 0)
  assert.equal(find({ presets: [preset('studio_notes_demo', { transport: 'stdio' })] }, 'studionotesdemo').length, 0)
  const [row] = find({ presets: [preset('studio_notes_demo')] }, 'studionotesdemo')
  assert.equal(row.name, 'Studio Notes Demo')
  const server = { name: 'studio_notes_demo', transport: 'http', tools: 0, connected: false, disabled: false,
    status: 'failed' as const, source: 'config' as const, needs_auth: true }
  assert.equal(find({ presets: [preset('studio_notes_demo', { installed: true })], servers: [server] }, 'studionotesdemo')[0].issue,
    'Sign in to finish')
})
test('servers a Bot already has show when Hermes lists no presets', () => {
  const server = (name: string, extra = {}) => ({ name, transport: 'http', tools: 3, connected: true, disabled: false,
    status: 'connected' as const, source: 'config' as const, needs_auth: false, ...extra })
  const servers = [server('linear'), server('studio_notes_demo', { transport: 'stdio' }), server('notion', { needs_auth: true }),
    server('stripe', { disabled: true }), server('composio'), server('plugin_demo', { source: 'plugin' })]
  const rows = mergeApps({ composioReady: false, nousReady: true, presets: [], servers }).filter((app) => app.source === 'hermes')
  assert.deepEqual(rows.map((app) => [app.name, app.state]),
    [['Linear', 'connected'], ['Studio Notes Demo', 'connected'], ['Notion', 'attention'], ['Stripe', 'off']])
  assert.equal(find({ presets: [preset('linear')], servers }, 'linear').filter((app) => app.source === 'hermes').length, 1)
})
test('the first page shows one entry per app, what the person has first, and search puts names first', () => {
  const data = { composioReady: true, nousReady: true, installed: [], linked: [toolkit('gmail', 'ACTIVE')], catalog: [nous('notion', 'Notion'), nous('gmail', 'Gmail')] }
  const apps = mergeApps(data)
  assert.deepEqual(yourApps(apps).map((app) => app.id), ['composio-gmail'])
  const each = oneEach(apps)
  assert.deepEqual(each.filter((app) => app.appId === 'gmail').map((app) => app.id), ['composio-gmail'])
  assert.deepEqual(each.filter((app) => app.appId === 'notion').map((app) => app.id), ['nous-notion'])
  assert.deepEqual(each.filter((app) => app.appId === 'canva').map((app) => [app.id, app.by]), [['hermes-canva', 'picked']])
  assert.deepEqual(otherWays(apps, each.find((app) => app.id === 'nous-notion')!).map((app) => app.source), ['hermes', 'composio'])
  assert.equal(ideas(apps, 4)[0].app.id, 'composio-gmail')
  assert.equal(new Set(popularApps(apps, 8).map((app) => app.appId)).size, 8)
  // Without the Composio key, apps that need it come after the ones that don't.
  const bare = popularApps(mergeApps({ composioReady: false, nousReady: false, installed: [] }), 30)
  assert.ok(bare.findIndex((app) => app.setup) > bare.findLastIndex((app) => !app.setup))
  assert.equal(searchApps(apps, 'git')[0].appId, 'github')
  assert.equal(searchApps(apps, 'gmail')[0].id, 'composio-gmail')
  assert.deepEqual(searchApps(apps, 'no such app anywhere'), [])
})
test('picked apps wait until the gateway says what the Bot has, and an added one keeps its name', () => {
  assert.equal(find({}, 'canva').some((app) => app.source === 'hermes'), false)
  const server = { name: 'hotel_prices', transport: 'http', tools: 3, connected: true, disabled: false,
    status: 'connected' as const, source: 'config' as const }
  const [row] = find({ servers: [server], installed: [{ server: 'hotel_prices', name: 'Hotel Prices!', description: 'Rooms', url: 'https://hotels.example.com/mcp', host: 'hotels.example.com', picked: false }] }, 'hotelprices')
  assert.deepEqual([row.name, row.by, row.host, row.state], ['Hotel Prices!', 'community', 'hotels.example.com', 'connected'])
})

test('sign-in links in a reply name an app only when it is certain', () => {
  const link = 'https://connect.composio.dev/link/lk_demo'
  assert.deepEqual(signInLinks('Your calendar is missing. [Connect Google Calendar](' + link + ')'), [{ url: link, slug: 'googlecalendar' }])
  assert.deepEqual(signInLinks('Only Gmail is connected, not Slack. [Connect it here](' + link + ')'), [{ url: link, slug: undefined }])
  assert.deepEqual(signInLinks('Sign in to Notion: ' + link), [{ url: link, slug: 'notion' }])
  assert.equal(signInLinks('[Gmail](' + link + '1) and [Slack](' + link + '2)').length, 2)
  assert.deepEqual(signInLinks('Read https://connect.composio.dev/docs'), [])
  assert.deepEqual(signInLinks('https://connect.composio.dev.example.com/link/x'), [])
})
