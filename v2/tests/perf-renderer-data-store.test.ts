import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { DesktopEvent, HostInfo, Thread } from '../src/shared/types'

const BASE_NOW = Date.parse('2026-12-30T12:00:00Z')

const deferred = <T = void,>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

// Install lightweight browser globals once for the real store/module tests.
const storageMap = new Map<string, string>()
const fakeStorage = {
  getItem: (k: string) => storageMap.get(k) ?? null,
  setItem: (k: string, v: string) => void storageMap.set(k, String(v)),
  removeItem: (k: string) => void storageMap.delete(k),
  clear: () => storageMap.clear(),
  key: (i: number) => [...storageMap.keys()][i] ?? null,
  get length() {
    return storageMap.size
  },
}

const listeners = new Set<(ev: DesktopEvent) => void>()
const callLog: { name: string; params: any }[] = []
const rpcLog: { profile: string; method: string; params: any }[] = []
let callHandler: (name: string, params: any) => Promise<any> = async () => ({})
let rpcHandler: (profile: string, method: string, params: any) => Promise<any> = async () => ({})

const docTarget = Object.assign(new EventTarget(), {
  hidden: false,
  visibilityState: 'visible' as 'visible' | 'hidden',
  hasFocus: () => !docTarget.hidden,
  activeElement: null as any,
  documentElement: {
    toggleAttribute() {},
    removeAttribute() {},
  },
  querySelectorAll: () => [],
  querySelector: () => null,
})

const winTarget = Object.assign(new EventTarget(), {
  hq: {
    listen: (fn: (ev: DesktopEvent) => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    call: (name: string, params: any) => {
      callLog.push({ name, params })
      return callHandler(name, params)
    },
    rpc: (profile: string, method: string, params: any) => {
      rpcLog.push({ profile, method, params })
      return rpcHandler(profile, method, params)
    },
    viewerVisible: () => () => {},
  },
  setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
  clearTimeout: (id: any) => globalThis.clearTimeout(id),
  setInterval: (...args: Parameters<typeof setInterval>) => globalThis.setInterval(...args),
  clearInterval: (id: any) => globalThis.clearInterval(id),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
})

const rafQueue = new Map<number, FrameRequestCallback>()
let rafId = 1

Object.defineProperty(globalThis, 'window', { configurable: true, value: winTarget })
Object.defineProperty(globalThis, 'document', { configurable: true, value: docTarget })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: fakeStorage })
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } })
Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: winTarget.matchMedia })
Object.defineProperty(globalThis, 'requestAnimationFrame', {
  configurable: true,
  value: (cb: FrameRequestCallback) => {
    const id = rafId++
    rafQueue.set(id, cb)
    return id
  },
})
Object.defineProperty(globalThis, 'cancelAnimationFrame', {
  configurable: true,
  value: (id: number) => {
    rafQueue.delete(id)
  },
})

function flushRaf() {
  const cbs = [...rafQueue.values()]
  rafQueue.clear()
  for (const cb of cbs) cb(0)
  return cbs.length
}

function setHidden(hidden: boolean) {
  docTarget.hidden = hidden
  docTarget.visibilityState = hidden ? 'hidden' : 'visible'
  docTarget.dispatchEvent(new Event('visibilitychange'))
}

function emit(ev: DesktopEvent) {
  for (const fn of [...listeners]) fn(ev)
}

function resetHarness() {
  storageMap.clear()
  callLog.length = 0
  rpcLog.length = 0
  rafQueue.clear()
  docTarget.hidden = false
  docTarget.visibilityState = 'visible'
  callHandler = async () => ({})
  rpcHandler = async () => ({})
}

import type { SessionRow } from '../src/sessionActions'
const sessionReads = await import('../src/sessionReads')
const sessionPage = await import('../src/sessionPage')
const sessionActions = await import('../src/sessionActions')
const sessionDirectory = await import('../src/components/sessionDirectory')
const messages = await import('../src/shared/messages')
const threadViews = await import('../src/threadViews')
const store = await import('../src/store')
const deliveries = await import('../src/deliveries')
const readSync = await import('../src/readSync')
const tileWork = await import('../src/tileWork')
await import('../src/tileMakers')
const tileData = await import('../src/components/tileData')

test('R-1a: DIRECTORY_CONCURRENCY is bounded to <= 3', () => {
  assert.ok(
    sessionReads.DIRECTORY_CONCURRENCY <= 3,
    `expected DIRECTORY_CONCURRENCY <= 3, got ${sessionReads.DIRECTORY_CONCURRENCY}`,
  )
})

test('R-1b: fetchShared preserves singleflight when force:true is called without epoch advancing', async () => {
  sessionReads.invalidateSessionCache()
  const gate = deferred<string>()
  let loads = 0
  const load = () => {
    loads++
    return gate.promise
  }
  const p1 = sessionReads.fetchShared('scope-r1b', 'k1', load, { profile: 'atlas', domain: 'sessions', ttlMs: 0 })
  const p2 = sessionReads.fetchShared('scope-r1b', 'k1', load, {
    profile: 'atlas',
    domain: 'sessions',
    ttlMs: 0,
    force: true,
  })
  gate.resolve('ok')
  assert.deepEqual(await Promise.all([p1, p2]), ['ok', 'ok'])
  assert.equal(loads, 1, `expected singleflight load count 1 without epoch advance, got ${loads}`)

  // When epoch advances (invalidation), force:true must start a fresh load.
  const gate2 = deferred<string>()
  const gate3 = deferred<string>()
  let callNum = 0
  const p3 = sessionReads.fetchShared('scope-r1b', 'k2', () => (++callNum === 1 ? gate2.promise : gate3.promise), {
    profile: 'atlas',
    domain: 'sessions',
    ttlMs: 0,
  })
  sessionReads.invalidateSessionCache({ scope: 'scope-r1b', profile: 'atlas', domain: 'sessions' })
  const p4 = sessionReads.fetchShared('scope-r1b', 'k2', () => (++callNum === 1 ? gate2.promise : gate3.promise), {
    profile: 'atlas',
    domain: 'sessions',
    ttlMs: 0,
    force: true,
  })
  gate2.resolve('stale')
  gate3.resolve('fresh')
  assert.deepEqual(await Promise.all([p3, p4]), ['stale', 'fresh'])
  assert.equal(callNum, 2)
})

test('R-2a: addProjectUnreads caps unread pagination to 10 pages (matching session-visibility contract)', async () => {
  resetHarness()
  let unreadCalls = 0
  callHandler = async (name, params) => {
    if (name === 'sessions' && params.scope === 'unread') {
      unreadCalls++
      return {
        sessions: [{ id: `u-${unreadCalls}`, source: 'gui', title: `Unread ${unreadCalls}` }],
        next_cursor: `cursor-${unreadCalls}`,
      }
    }
    return { sessions: [] }
  }
  const rows = new Map<string, SessionRow>()
  await sessionPage.addProjectUnreads('atlas', rows, new AbortController().signal)
  assert.equal(unreadCalls, 10, `expected addProjectUnreads to stop at 10 pages, got ${unreadCalls}`)
})

test('R-2b: reconcileSideReads caps unread pagination to <= 2 pages', async () => {
  resetHarness()
  let unreadCalls = 0
  callHandler = async (name, params) => {
    if (name === 'sessions' && params.scope === 'unread') {
      unreadCalls++
      return {
        sessions: [{ id: `other-${unreadCalls}`, source: 'gui' }],
        readReceipts: [],
        next_cursor: `rc-${unreadCalls}`,
      }
    }
    return { sessions: [] }
  }
  const host = { gatewayId: 'gw-r2b', engine: 'hermes', platform: 'darwin' } as unknown as HostInfo
  const dots = new Set(['target-sid'])
  store.useHQ.setState({ host, gatewayTabs: undefined, threads: {} })
  store.useHQ.setState({ sideUnread: new Map([['atlas', dots]]) })
  const scope = sessionReads.gatewayScope(host, undefined)
  await sessionActions.reconcileSideReads('atlas', scope, { sessions: [] }, store.get(), new AbortController().signal)
  assert.ok(unreadCalls >= 1, 'expected reconcileSideReads to query unread index')
  assert.ok(unreadCalls <= 2, `expected reconcileSideReads <= 2 pages, got ${unreadCalls}`)
})

test('R-2c: fetchSessionsPage(stored) resolves without blocking on slow reconcileSideReads', async () => {
  resetHarness()
  sessionReads.invalidateSessionCache()
  const slowUnread = deferred<{ sessions: any[]; readReceipts: any[]; next_cursor: null }>()
  callHandler = async (name, params) => {
    if (name === 'sessions' && params.scope === 'stored') {
      return { sessions: [{ id: 'fast-chat', session_id: 'fast-chat', title: 'Fast', source: 'gui' }], next_cursor: null }
    }
    if (name === 'sessions' && params.scope === 'unread') {
      return slowUnread.promise
    }
    return { sessions: [] }
  }
  const host = { gatewayId: 'gw-r2c', engine: 'hermes', platform: 'darwin' } as unknown as HostInfo
  store.useHQ.setState({ host, gatewayTabs: undefined, threads: {} })
  store.useHQ.setState({ sideUnread: new Map([['atlas', new Set(['pending-dot'])]]) })
  const scope = sessionReads.gatewayScope(host, undefined)
  const raced = await Promise.race([
    sessionDirectory.fetchSessionsPage(scope, 'atlas', 'stored').then((res) => ({ resolved: true, res })),
    new Promise<{ resolved: false }>((r) => setTimeout(() => r({ resolved: false }), 100)),
  ])
  slowUnread.resolve({ sessions: [], readReceipts: [], next_cursor: null })
  assert.equal(raced.resolved, true, 'expected fetchSessionsPage(stored) to resolve without awaiting slow unread reconcile')
})

test('R-3a: store.ts ignores tasks/jobs/projects refresh and pauses previews while hidden with visible catch-up', async (t: TestContext) => {
  resetHarness()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  const host = { gatewayId: 'gw-r3a', engine: 'hermes', platform: 'darwin', readOnly: false } as unknown as HostInfo
  const atlasBot = { id: 'atlas', name: 'Atlas', session: 'atlas-main', lastActive: 100, preview: 'Hi' } as any
  let previewCalls = 0
  callHandler = async (name) => {
    if (name === 'host') return host
    if (name === 'roster') return [atlasBot]
    if (name === 'preview') {
      previewCalls++
      return { session: 'atlas-main', lastActive: 200, preview: 'Updated' }
    }
    if (name === 'recoveryList') return []
    if (name === 'gatewayTabs') return { enabled: false, id: 'tab-1', gateways: [] }
    if (name === 'localRoster') return undefined
    if (name === 'groups') return []
    return {}
  }

  const stop = store.start()
  t.after(() => stop?.())
  await settle(25)
  store.useHQ.setState({ status: 'online', host, bots: [atlasBot], active: 'atlas', key: 'atlas::' })
  previewCalls = 0

  // 1) tasks, jobs, and projects refresh events must NOT trigger preview refreshes.
  emit({ kind: 'refresh', profile: 'atlas', tasks: true })
  emit({ kind: 'refresh', profile: 'atlas', jobs: true })
  emit({ kind: 'refresh', profile: 'atlas', projects: true })
  t.mock.timers.tick(2500)
  await settle()
  assert.equal(previewCalls, 0, `expected 0 preview calls on tasks/jobs/projects refresh, got ${previewCalls}`)

  // 2) Hidden window: sessions.changed suppresses short bursts (0 calls in 5s), updates Dock count at 30s,
  // and flushes pending dirty profiles immediately on visible!
  setHidden(true)
  emit({ kind: 'refresh', profile: 'atlas' })
  t.mock.timers.tick(5000)
  await settle()
  assert.equal(previewCalls, 0, `expected 0 preview calls during short hidden burst, got ${previewCalls}`)

  // At 30s hidden cadence, Dock-count refresh actually executes once (not aborted by windowHidden guard).
  t.mock.timers.tick(26_000)
  await settle()
  assert.equal(previewCalls, 1, `expected 1 hidden Dock-count preview call at 30s cadence, got ${previewCalls}`)

  // Another change while hidden stays quiet during the 30s window, then flushes immediately on visible!
  emit({ kind: 'refresh', profile: 'atlas' })
  t.mock.timers.tick(5000)
  await settle()
  assert.equal(previewCalls, 1, `expected 0 extra preview calls within next 5s while hidden, got ${previewCalls}`)

  setHidden(false)
  t.mock.timers.tick(1500)
  await settle()
  assert.ok(previewCalls >= 2, `expected hidden dirty profile to flush on visible, got ${previewCalls}`)
})

test('R-8a: store.ts cools down rapid focus storms (<= 1 roster sweep across 5 focus events 1s apart)', async (t: TestContext) => {
  resetHarness()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  const host = { gatewayId: 'gw-r8a', engine: 'hermes', platform: 'darwin', readOnly: false } as unknown as HostInfo
  const atlasBot = { id: 'atlas', name: 'Atlas', session: 'atlas-main', lastActive: 100, preview: 'Hi' } as any
  let rosterCalls = 0
  callHandler = async (name) => {
    if (name === 'host') return host
    if (name === 'roster') {
      rosterCalls++
      return [atlasBot]
    }
    if (name === 'preview') return { session: 'atlas-main', lastActive: 200, preview: 'Updated' }
    if (name === 'recoveryList') return []
    if (name === 'gatewayTabs') return { enabled: false, id: 'tab-1', gateways: [] }
    if (name === 'localRoster') return undefined
    if (name === 'groups') return []
    return {}
  }

  const stop = store.start()
  t.after(() => stop?.())
  await settle(25)
  store.useHQ.setState({ status: 'online', host, bots: [atlasBot], active: 'atlas', key: 'atlas::' })
  t.mock.timers.tick(20_000)
  await settle()
  rosterCalls = 0

  for (let i = 0; i < 5; i++) {
    winTarget.dispatchEvent(new Event('focus'))
    t.mock.timers.tick(1000)
    await settle()
  }
  assert.ok(rosterCalls <= 1, `expected <= 1 roster refresh across 5 focus events 1s apart, got ${rosterCalls}`)
})

test('R-3b & R-6: deliveries.ts ignores non-job refresh events and staggers startup', async (t: TestContext) => {
  resetHarness()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  const state = {
    ...store.get(),
    status: 'online' as const,
    bots: [{ id: 'atlas', name: 'Atlas' } as any],
    prefs: {
      ...store.get().prefs,
      notifications: true,
      disabledAlerts: [],
      muteUntil: {},
      muted: [],
      showBody: true,
      inboxAlerts: { atlas: BASE_NOW - 1000 },
    },
  }
  let inboxCalls = 0
  rpcHandler = async (_profile, method) => {
    if (method === 'inbox.list') {
      inboxCalls++
      return { unread_count: 0, items: [] }
    }
    return {}
  }

  const stop = deliveries.watchDeliveries(() => state as any, () => () => {})
  t.after(() => stop())

  // Startup stagger (R-6): should NOT have fired at t = 1500ms (staggered > 2000ms).
  t.mock.timers.tick(1500)
  await settle()
  assert.equal(inboxCalls, 0, `expected watchDeliveries startup staggered past 1500ms, got ${inboxCalls} calls`)

  // Advance past startup stagger -> initial check runs.
  t.mock.timers.tick(3000)
  await settle()
  const afterStartup = inboxCalls
  assert.equal(afterStartup, 1, `expected 1 startup inbox.list call, got ${afterStartup}`)

  // Non-job refresh events (sessions.changed & tasks.changed) must NOT fire inbox.list.
  emit({ kind: 'refresh', profile: 'atlas' })
  emit({ kind: 'refresh', profile: 'atlas', tasks: true })
  emit({ kind: 'refresh', profile: 'atlas', projects: true })
  t.mock.timers.tick(5000)
  await settle()
  assert.equal(inboxCalls, afterStartup, `expected 0 inbox.list calls on non-job refresh, got ${inboxCalls - afterStartup}`)

  // Genuine job refresh MUST still trigger inbox.list.
  emit({ kind: 'refresh', profile: 'atlas', jobs: true })
  t.mock.timers.tick(2000)
  await settle()
  assert.equal(inboxCalls, afterStartup + 1, 'expected jobs refresh to trigger inbox.list')
})

test('R-3c: readSync.ts ignores tasks:true and projects:true refresh events', async (t: TestContext) => {
  resetHarness()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  const host = { gatewayId: 'gw-r3c', engine: 'hermes', platform: 'darwin', readOnly: false } as unknown as HostInfo
  const state = {
    ...store.get(),
    status: 'online' as const,
    host,
    bots: [{ id: 'atlas', name: 'Atlas', session: 'atlas-main', lastActive: BASE_NOW - 5000 } as any],
    prefs: {
      ...store.get().prefs,
      synced: ['sessions'],
      readMarks: {},
      unread: [],
      seen: {},
    },
  }
  let readMarkCalls = 0
  callHandler = async (name) => {
    if (name === 'readMark') {
      readMarkCalls++
      return { watermark: BASE_NOW - 5000, activity: BASE_NOW - 5000, moved: false }
    }
    return {}
  }

  const stop = readSync.startReadSync(() => state as any, () => {}, () => () => {})
  t.after(() => stop())

  // Let initial probe run, then advance 20s (past the 15s refresh hint gate, well under 60s poll).
  t.mock.timers.tick(500)
  await settle()
  assert.equal(readMarkCalls, 1)
  t.mock.timers.tick(20_000)
  await settle()
  assert.equal(readMarkCalls, 1)

  // Emit tasks:true and projects:true refresh -> must NOT trigger readMark!
  emit({ kind: 'refresh', profile: 'atlas', tasks: true })
  emit({ kind: 'refresh', profile: 'atlas', projects: true })
  t.mock.timers.tick(2000)
  await settle()
  assert.equal(readMarkCalls, 1, `expected tasks/projects refresh not to trigger readMark, got ${readMarkCalls}`)
})

test('R-5a: messages.ts avoids cloning on no-op reasoning.delta when thinkingSince already set and coalesces reasoning/thinking batches', () => {
  resetHarness()
  let chat: Thread = {
    ...messages.emptyThread('atlas'),
    sid: 'atlas-main',
    running: true,
    thinkingSince: 1000,
    lastActivityAt: 1000,
    seq: 5,
    epoch: 'e1',
    generation: 1,
  }
  const noopReasoning = {
    kind: 'chat' as const,
    profile: 'atlas',
    sid: 'atlas-main',
    type: 'reasoning.delta',
    epoch: 'e1',
    generation: 1,
    payload: {},
  }
  const afterNoop = messages.eventIn(chat, noopReasoning, 1050)
  assert.equal(afterNoop, chat, 'expected no-op reasoning.delta with thinkingSince already set not to clone Thread')

  const batch = Array.from({ length: 50 }, (_, i) => ({
    kind: 'chat' as const,
    profile: 'atlas',
    sid: 'atlas-main',
    type: 'reasoning.delta',
    seq: 6 + i,
    epoch: 'e1',
    generation: 1,
    payload: {},
  }))
  assert.deepEqual(
    messages.streamEvents(chat, batch, 1050),
    batch.reduce((acc, ev) => messages.eventIn(acc, ev, 1050), chat),
  )

  // Mixed-epoch reasoning.delta batch must respect epoch boundary and match eventIn reduction identically.
  const mixedBatch = [
    { kind: 'chat' as const, profile: 'atlas', sid: 'atlas-main', type: 'reasoning.delta', seq: 6, epoch: 'e1', generation: 1, payload: {} },
    { kind: 'chat' as const, profile: 'atlas', sid: 'atlas-main', type: 'reasoning.delta', seq: 1, epoch: 'e2', generation: 2, payload: {} },
    { kind: 'chat' as const, profile: 'atlas', sid: 'atlas-main', type: 'reasoning.delta', seq: 2, epoch: 'e2', generation: 2, payload: {} },
  ]
  assert.deepEqual(
    messages.streamEvents(chat, mixedBatch, 1050),
    mixedBatch.reduce((acc, ev) => messages.eventIn(acc, ev, 1050), chat),
  )
})

test('R-5b: store.ts flushDeltas preserves threadMeta identity across 50 reasoning.delta + 50 thinking.delta frames', async (t: TestContext) => {
  resetHarness()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })
  const host = { gatewayId: 'gw-r5', engine: 'hermes', platform: 'darwin' } as unknown as HostInfo
  const atlasBot = { id: 'atlas', name: 'Atlas', session: 'atlas-main', lastActive: 100 } as any
  callHandler = async (name) => {
    if (name === 'host') return host
    if (name === 'roster') return [atlasBot]
    if (name === 'recoveryList') return []
    if (name === 'gatewayTabs') return { enabled: false, id: 'tab-1', gateways: [] }
    return {}
  }
  const stop = store.start()
  t.after(() => stop?.())
  await settle(20)
  const key = 'atlas::'
  store.useHQ.setState((s) => ({
    status: 'online',
    host,
    bots: [atlasBot],
    active: 'atlas',
    key,
    threads: {
      ...s.threads,
      [key]: {
        ...messages.emptyThread('atlas'),
        sid: 'atlas-main',
        running: true,
        thinkingSince: BASE_NOW,
        seq: 1,
        epoch: 'e1',
        generation: 1,
      },
    },
  }))

  const metaBefore = threadViews.threadMeta(store.get())
  let metaBreaks = 0
  for (let i = 0; i < 50; i++) {
    emit({
      kind: 'chat',
      profile: 'atlas',
      sid: 'atlas-main',
      type: 'reasoning.delta',
      seq: 2 + i,
      epoch: 'e1',
      generation: 1,
      payload: {},
    })
    flushRaf()
    if (threadViews.threadMeta(store.get()) !== metaBefore) metaBreaks++
  }
  for (let i = 0; i < 50; i++) {
    emit({
      kind: 'chat',
      profile: 'atlas',
      sid: 'atlas-main',
      type: 'thinking.delta',
      seq: 52 + i,
      epoch: 'e1',
      generation: 1,
      payload: { text: '⏳ Waiting on provider' },
    })
    flushRaf()
    if (threadViews.threadMeta(store.get()) !== metaBefore) metaBreaks++
  }
  assert.equal(metaBreaks, 0, `expected 0 threadMeta identity breaks across 100 reasoning/thinking deltas, got ${metaBreaks}`)
})

test('R-9a: tileMakers.ts pauses its 12s history polling interval while document is hidden and resyncs on visible', async (t: TestContext) => {
  resetHarness()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  const host = { gatewayId: 'gw-r9a', engine: 'hermes', platform: 'darwin', readOnly: false } as unknown as HostInfo
  store.useHQ.setState({ status: 'online', host, threads: {}, bots: [{ id: 'atlas', name: 'Atlas' } as any] })
  let historyCalls = 0
  callHandler = async (name) => {
    if (name === 'history') {
      historyCalls++
      return { rows: [] }
    }
    return {}
  }

  const reqId = 'tile-req-r9a'
  setHidden(true)
  tileWork.trackTile({
    id: reqId,
    profile: 'atlas',
    sid: 'tile-sid-1',
    kind: 'new',
    page: 'main',
    size: 'small',
    at: BASE_NOW,
    maker: { gateway: 'gw-r9a', mode: 'new', title: 'Test Tile' } as any,
  })
  t.after(() => tileWork.dropTile(reqId))

  // Advance 120s in 12s increments while hidden -> 0 history IPC calls!
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(12_000)
    await settle()
  }
  assert.equal(historyCalls, 0, `expected 0 history IPC calls while hidden over 120s, got ${historyCalls}`)

  // Unhide -> immediate resync check!
  setHidden(false)
  await settle()
  assert.ok(historyCalls >= 1, `expected immediate resync on becoming visible, got ${historyCalls}`)
})

test('R-10a: tileData.ts readTile bounds concurrent tilePreview calls to <= 3', async () => {
  resetHarness()
  let active = 0
  let peak = 0
  const gates: ReturnType<typeof deferred<any>>[] = []
  callHandler = async (name) => {
    if (name === 'tilePreview') {
      peak = Math.max(peak, ++active)
      const g = deferred<any>()
      gates.push(g)
      try {
        return await g.promise
      } finally {
        active--
      }
    }
    return {}
  }

  const pins = Array.from({ length: 10 }, (_, i) => ({
    id: `tile-${i}`,
    profile: 'atlas',
    label: `Tile ${i}`,
    path: `/tiles/t${i}.html`,
    version: 1,
  })) as any[]

  const tasks = Promise.all(pins.map((pin) => tileData.readTile(pin, () => true)))
  // Drain gates in waves so queued items proceed.
  for (let round = 0; round < 10; round++) {
    await settle(5)
    while (gates.length) gates.shift()!.resolve({ type: 'text', name: 't.txt', data: 'ok' })
  }
  await tasks
  assert.ok(peak <= 3, `expected readTile peak concurrency <= 3 across 10 tiles, got ${peak}`)
})

test('R-2/R-3/R-8 hardening: gateway removal clears null-tab SWR keys, hidden awake catches up previews, and focus+visibilitychange avoids double-sweep', async (t: TestContext) => {
  resetHarness()
  storageMap.clear()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  const gwRemovedHost = { gatewayId: 'gw-removed', engine: 'hermes', platform: 'darwin', readOnly: false } as unknown as HostInfo
  const gwKeptHost = { gatewayId: 'gw-kept', engine: 'hermes', platform: 'darwin', readOnly: false, account: { provider: 'hermes', user: 'alice' } } as unknown as HostInfo
  const atlasBot = { id: 'atlas', name: 'Atlas', session: 'atlas-main', lastActive: 100, preview: 'Hi' } as any
  let rosterCalls = 0
  let previewCalls = 0
  callHandler = async (name) => {
    if (name === 'host') return gwKeptHost
    if (name === 'roster') {
      rosterCalls++
      return [atlasBot]
    }
    if (name === 'preview') {
      previewCalls++
      return { session: 'atlas-main', lastActive: 200, preview: 'Updated' }
    }
    if (name === 'recoveryList') return []
    if (name === 'gatewayTabs') return { enabled: true, id: 'tab-kept', gateways: [{ id: 'tab-kept', name: 'Kept' }, { id: 'gw-removed', name: 'Removed' }] }
    if (name === 'localRoster') return undefined
    if (name === 'groups') return []
    return {}
  }

  const stop = store.start()
  t.after(() => stop?.())
  await settle(25)
  store.useHQ.setState({
    status: 'online',
    host: gwKeptHost,
    bots: [atlasBot],
    active: 'atlas',
    key: 'atlas::',
    gatewayTabs: {
      enabled: true,
      available: true,
      revision: 1,
      id: 'tab-kept',
      tabs: [],
      history: [],
      index: 0,
      gateways: [
        { id: 'tab-kept', name: 'Kept' },
        { id: 'gw-removed', name: 'Removed' },
      ],
    },
  })

  // 1) Gateway removal clears BOTH tab-keyed and null-tab ([null, "gw-removed", ...]) SWR keys, leaving gw-kept intact.
  const nullTabRemovedKey = sessionReads.PROJECTS_SWR_PREFIX + sessionReads.gatewayScope(gwRemovedHost, undefined)
  const tabRemovedKey = sessionReads.PROJECTS_SWR_PREFIX + sessionReads.gatewayScope(gwRemovedHost, 'gw-removed')
  const keptKey = sessionReads.PROJECTS_SWR_PREFIX + sessionReads.gatewayScope(gwKeptHost, 'tab-kept')
  storageMap.set(nullTabRemovedKey, '{}')
  storageMap.set(tabRemovedKey, '{}')
  storageMap.set(keptKey, '{}')
  store.useHQ.setState({
    gatewayTabs: { enabled: true, available: true, revision: 2, id: 'tab-kept', tabs: [], history: [], index: 0, gateways: [{ id: 'tab-kept', name: 'Kept' }] },
  })
  assert.equal(storageMap.has(nullTabRemovedKey), false, 'expected null-tab SWR key cleared on gateway removal')
  assert.equal(storageMap.has(tabRemovedKey), false, 'expected tab-keyed SWR key cleared on gateway removal')
  assert.equal(storageMap.has(keptKey), true, 'expected unrelated gateway SWR key preserved')

  // 2) Hidden awake within <5s hidden & <12s cooldown must still catch up refreshPreviews on becoming visible!
  t.mock.timers.tick(15_000)
  await settle()
  winTarget.dispatchEvent(new Event('focus'))
  await settle()
  previewCalls = 0
  setHidden(true)
  emit({ kind: 'awake' })
  t.mock.timers.tick(2000) // < 5s away, < 12s cooldown
  setHidden(false)
  await settle(15)
  assert.ok(previewCalls >= 1, `expected hidden awake to catch up refreshPreviews on visible even within cooldown, got ${previewCalls}`)

  // 3) focus firing 1ms before visibilitychange after >12s hidden must run ONLY 1 roster sweep (no duplicate double-sweep)!
  setHidden(true)
  t.mock.timers.tick(15_000)
  rosterCalls = 0
  // Simulate focus firing right as document becomes visible, followed 1ms later by visibilitychange!
  docTarget.hidden = false
  docTarget.visibilityState = 'visible'
  winTarget.dispatchEvent(new Event('focus'))
  t.mock.timers.tick(1)
  docTarget.dispatchEvent(new Event('visibilitychange'))
  await settle(15)
  assert.equal(rosterCalls, 1, `expected 1 roster sweep when focus fires 1ms before visibilitychange after hidden, got ${rosterCalls}`)
})
