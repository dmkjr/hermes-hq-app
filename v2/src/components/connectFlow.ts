import { useSyncExternalStore } from 'react'
import type { Ops } from '../shared/types'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { get, toast } from '../store'
import { serverEntryId, type AppEntry } from './appDirectory'

/* One sign-in at a time, kept outside the page. The person can close Connect Apps while
   the browser is open, and HQ still notices when the sign-in finishes. */
export type ConnectFlow = {
  app: AppEntry
  profile: string
  ticket: string
  host: string
  /** Composio only: the project the sign-in belongs to. */
  revision?: string
  /** Hermes only: this sign-in also added the server, so cancelling removes it again. */
  added?: boolean
  /** Hermes only: the server's name, when HQ chose it. */
  server?: string
}
type State = {
  busy?: string
  flow?: ConnectFlow
  error?: { id: string; text: string }
  done?: { id: string; profile: string; count: number }
}
let state: State = {}
let timer: ReturnType<typeof setTimeout> | undefined
let stopListening: (() => void) | undefined
let checking = false
let failures = 0
let expires = 0
let owner = ''
let count = 0
const listeners = new Set<() => void>()
function change(next: State) {
  state = next
  for (const notify of listeners) notify()
}
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => void listeners.delete(notify)
}
export const useConnectFlow = () => useSyncExternalStore(subscribe, () => state)
const scope = () => JSON.stringify([get().host?.gatewayId, get().host?.pluginAccountScope])
const composio = (q: Ops['composio'][0]) => window.hq.call('composio', q)

function stop() {
  clearTimeout(timer)
  stopListening?.()
  stopListening = undefined
}
function finish(app: AppEntry, profile: string, server?: string) {
  stop()
  // A page that is still open shows the connected app itself.
  if (!listeners.size) toast(uiText('%@ connected').replace('%@', () => app.name))
  change({ done: { id: server ? serverEntryId(server) : app.id, profile, count: ++count } })
}
/** True once the account is connected. */
async function check(flow: ConnectFlow) {
  const { app, profile, ticket } = flow
  if (app.source === 'nous')
    return !(await window.hq.call('nous', { action: 'check', passive: true, profile, slug: app.slug, ticket })).flow
  if (app.source === 'hermes') {
    const { login, message } = await window.hq.call('mcpAccounts', { action: 'poll', profile, ticket })
    if (login) return false
    if (!message?.startsWith('Signed in')) throw Error(message || 'Sign-in did not finish.')
    return true
  }
  return !!(await composio({ action: 'check', revision: flow.revision!, ticket })).details
}
async function poll() {
  const { flow } = state
  if (!flow || checking) return
  if (scope() !== owner) {
    stop()
    return change({})
  }
  checking = true
  try {
    const connected = await check(flow)
    if (state.flow !== flow) return
    failures = 0
    if (connected) return finish(flow.app, flow.profile, flow.server)
    if (Date.now() > expires) throw Error('The sign-in took too long. Try again.')
  } catch (error) {
    if (state.flow !== flow) return
    // The gateway can drop a single request while the person is still in the browser.
    if (++failures > 2 || /expired|did not finish|not approved|too long|could not accept/i.test(errorText(error))) {
      stop()
      // A new app that never got its sign-in would sit half set up, so it is taken out again.
      if (flow.added && flow.server) void removeServer(flow.profile, flow.server)
      return change({ error: { id: flow.app.id, text: errorText(error) } })
    }
  } finally {
    checking = false
  }
  clearTimeout(timer)
  timer = setTimeout(() => void poll(), flow.app.source === 'composio' ? 4000 : 3000)
}
async function open(flow: ConnectFlow) {
  const { app, profile, ticket, host } = flow
  if (app.source === 'nous') await window.hq.call('nous', { action: 'open', profile, slug: app.slug, ticket, host })
  else if (app.source === 'hermes') await window.hq.call('mcpAccounts', { action: 'open', profile, ticket, host })
  else await composio({ action: 'open', revision: flow.revision!, ticket, host })
}
type Start = Omit<ConnectFlow, 'app' | 'profile'>
async function start(app: AppEntry, profile: string, alias: string): Promise<Start | { ticket?: undefined; server?: string } | undefined> {
  if (app.source === 'nous') {
    const { flow } = await window.hq.call('nous', {
      action: 'begin', profile, slug: app.slug, reconnect: app.state === 'connected' || app.state === 'attention',
    })
    return flow
  }
  if (app.source === 'composio') {
    const { state: project } = await composio({ action: 'status' })
    if (!project?.linked) throw Error('Set up Composio before connecting this app.')
    const { revision } = project
    const { details } = await composio({ action: 'detail', revision, slug: app.slug })
    if (!details || details.app.noAuth) return
    const { flow } = await composio({ action: 'connect', revision, slug: app.slug, alias, before: details.revision })
    if (!flow) throw Error('Composio did not start the sign-in. Try again.')
    return { ...flow, revision }
  }
  const list = async () => (await window.hq.call('mcpAccounts', { action: 'list', profile })).index
  let servers: Awaited<ReturnType<typeof list>>
  let name = app.slug
  let added = false
  if (app.url) {
    const made = await window.hq.call('connectorDirectory', { action: 'add', profile, url: app.url })
    name = made.server!
    added = true
    if (!made.signIn) return { server: name }
  } else {
    servers = await list()
    added = !servers?.servers.some((row) => row.name === app.slug)
  }
  if (added && !app.url) {
    await window.hq.call('mcpAction', { action: 'add', profile, name: app.slug, preset: app.slug })
  }
  if (added) servers = await list()
  const server = servers?.servers.find((row) => row.name === name)
  if (!servers || !server) throw Error('Hermes could not add this app. Refresh and try again.')
  if (!server.oauth || server.authenticated) return
  try {
    const { login } = await window.hq.call('mcpAccounts', {
      action: 'start', profile, name, revision: servers.revision,
    })
    if (!login) throw Error('Sign-in did not start. Try again.')
    return { ticket: login.ticket, host: login.host, added, server: app.url && name }
  } catch (error) {
    if (added) await removeServer(profile, name)
    throw error
  }
}
const removeServer = (profile: string, name: string) =>
  window.hq.call('mcpAction', { action: 'remove', profile, name, confirm: name }).catch(() => {})

/** Starts the sign-in and opens the browser right away. */
export async function connectApp(app: AppEntry, profile: string, alias = '') {
  if (state.busy || state.flow) return
  const gateway = scope()
  change({ busy: app.id })
  try {
    const started = await start(app, profile, alias)
    if (scope() !== gateway) return change({})
    if (!started?.ticket) return finish(app, profile, started?.server)
    const flow: ConnectFlow = { app, profile, ...started }
    owner = gateway
    failures = 0
    expires = Date.now() + 15 * 60000
    change({ flow })
    stop()
    const wake = () => void poll()
    window.addEventListener('focus', wake)
    const off = window.hq.listen((event) => {
      if (event.kind === 'serviceChanged' && event.service === 'connection.update') wake()
    })
    stopListening = () => {
      window.removeEventListener('focus', wake)
      off()
    }
    timer = setTimeout(wake, 3000)
    await open(flow).catch((error) => {
      // The sign-in is still waiting. "Open again" retries a browser that did not open.
      if (state.flow === flow) change({ flow, error: { id: app.id, text: errorText(error) } })
    })
  } catch (error) {
    change({ error: { id: app.id, text: errorText(error) } })
  }
}
export async function openAgain() {
  const { flow } = state
  if (!flow) return
  try {
    await open(flow)
    if (state.flow === flow) change({ flow })
  } catch (error) {
    if (state.flow === flow) change({ flow, error: { id: flow.app.id, text: errorText(error) } })
  }
}
export function cancelConnect() {
  const { flow } = state
  if (!flow) return
  stop()
  change({})
  const { app, profile, ticket } = flow
  const ended: Promise<unknown> =
    app.source === 'nous'
      ? window.hq.call('nous', { action: 'stop', profile, slug: app.slug, ticket })
      : app.source === 'hermes'
        ? window.hq.call('mcpAccounts', { action: 'cancel', profile, ticket })
            .finally(() => flow.added && removeServer(profile, flow.server ?? app.slug))
        : composio({ action: 'cancel', ticket })
  void ended.catch(() => {})
}
export const dismissConnectError = () => change({ ...state, error: undefined })
/** A connected page belongs to the sign-in that just finished, not to the next visit. */
export const connectShown = () => change({ ...state, done: undefined })
