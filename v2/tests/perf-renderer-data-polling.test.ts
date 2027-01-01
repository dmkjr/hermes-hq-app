import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { type TestContext } from 'node:test'
import type { DesktopEvent, HostInfo } from '../src/shared/types'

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
const callLog: { name: string; params: any; at: number }[] = []
const rpcLog: { profile: string; method: string; params: any; at: number }[] = []
let callHandler: (name: string, params: any) => Promise<any> = async () => ({})
let rpcHandler: (profile: string, method: string, params: any) => Promise<any> = async () => ({})

const docTarget = Object.assign(new EventTarget(), {
  hidden: false,
  visibilityState: 'visible' as 'visible' | 'hidden',
  hasFocus: () => !docTarget.hidden,
  activeElement: null as any,
  documentElement: { toggleAttribute() {}, removeAttribute() {} },
})

const winTarget = Object.assign(new EventTarget(), {
  hq: {
    utility: false,
    listen: (fn: (ev: DesktopEvent) => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    call: (name: string, params: any) => {
      callLog.push({ name, params, at: Date.now() })
      return callHandler(name, params)
    },
    rpc: (profile: string, method: string, params: any) => {
      rpcLog.push({ profile, method, params, at: Date.now() })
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

Object.defineProperty(globalThis, 'window', { configurable: true, value: winTarget })
Object.defineProperty(globalThis, 'document', { configurable: true, value: docTarget })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: fakeStorage })
Object.defineProperty(globalThis, 'requestAnimationFrame', {
  configurable: true,
  value: (cb: FrameRequestCallback) => {
    cb(0)
    return 1
  },
})
Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: () => {} })

function setHidden(hidden: boolean) {
  docTarget.hidden = hidden
  docTarget.visibilityState = hidden ? 'hidden' : 'visible'
  docTarget.dispatchEvent(new Event('visibilitychange'))
}

function emit(ev: DesktopEvent) {
  for (const fn of [...listeners]) fn(ev)
}

function resetLog() {
  callLog.length = 0
  rpcLog.length = 0
  docTarget.hidden = false
  docTarget.visibilityState = 'visible'
}

// React hook runtime tracking useSyncExternalStore subscribe references and state changes
const syncStoreCalls: { subscribe: Function; getSnapshot: Function }[] = []
function createHookHost() {
  return {
    slots: [] as any[],
    cursor: 0,
    effects: [] as { fn: () => void | (() => void); deps?: unknown[]; cleanup?: () => void }[],
    onStateChange: undefined as (() => void) | undefined,
    reset() {
      this.cursor = 0
      this.effects = []
    },
    cleanupAll() {
      for (const s of this.slots) if (s?.cleanup) s.cleanup()
      this.slots = []
      this.cursor = 0
      this.effects = []
      this.onStateChange = undefined
    },
    flush() {
      const pending = this.effects
      this.effects = []
      for (const e of pending) {
        e.cleanup?.()
        const next = e.fn()
        e.cleanup = typeof next === 'function' ? next : undefined
      }
    },
    useState(init: any) {
      const i = this.cursor++
      if (!(i in this.slots)) this.slots[i] = typeof init === 'function' ? init() : init
      const setState = (val: any) => {
        const prev = this.slots[i]
        const next = typeof val === 'function' ? val(prev) : val
        if (!Object.is(prev, next)) {
          this.slots[i] = next
          this.onStateChange?.()
        }
      }
      return [this.slots[i], setState]
    },
    useRef(init: any) {
      const i = this.cursor++
      if (!(i in this.slots)) this.slots[i] = { current: init }
      return this.slots[i]
    },
    useMemo(fn: () => any, deps?: unknown[]) {
      const i = this.cursor++
      const prev = this.slots[i]
      if (!prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) {
        this.slots[i] = { value: fn(), deps }
      }
      return this.slots[i].value
    },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const i = this.cursor++
      const prev = this.slots[i]
      if (!prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) {
        const entry = { fn, deps, cleanup: prev?.cleanup }
        this.slots[i] = entry
        this.effects.push(entry)
      }
    },
    useSyncExternalStore(subscribe: Function, getSnapshot: Function) {
      syncStoreCalls.push({ subscribe, getSnapshot })
      return getSnapshot()
    },
  }
}

let hookHost = createHookHost()
;(globalThis as any).__hookHost = hookHost

const mockStoreSubs = new Set<(s: any, old: any) => void>()
const mockState: any = {
  active: 'default',
  key: 'default::',
  status: 'online',
  workspace: undefined,
  recording: false,
  host: {
    gatewayId: 'gw-poll',
    engine: 'hermes',
    platform: 'darwin',
    readOnly: false,
    features: ['tasks', 'board', 'jobs'],
    hasKanban: true,
    hasTasks: true,
  } as any as HostInfo,
  gatewayTabs: {
    enabled: true,
    id: 'gw-poll',
    gateways: [
      { id: 'gw-poll', name: 'Studio' },
      { id: 'gw-other', name: 'Lab' },
    ],
  },
  bots: [
    { id: 'default', name: 'Default', session: 'def-main' },
    { id: 'atlas', name: 'Atlas', session: 'atlas-main' },
  ],
  threads: { 'default::': { profile: 'default', sid: 'def-main', rows: [], loading: false } },
  taskChats: new Map(),
  chatCards: { cards: [], running: new Set(), bySession: new Map() },
  prefs: {
    language: 'en-US',
    timezone: 'UTC',
    notifications: true,
    disabledAlerts: [],
    muteUntil: {},
    muted: [],
    showBody: true,
    quickBoard: {},
    railUsage: true,
    appearance: {},
    gatewayOrder: [],
    botChats: {},
    chatsUnder: 'off',
    sessionPrefs: {},
  },
}

;(globalThis as any).__mockStore = {
  state: mockState,
  subs: mockStoreSubs,
  setState(patch: any) {
    const old = { ...mockState }
    Object.assign(mockState, typeof patch === 'function' ? patch(mockState) : patch)
    for (const fn of [...mockStoreSubs]) fn(mockState, old)
  },
}

const virtualModules = new Map<string, string>([
  [
    'virtual:react',
    `
    export const Fragment = Symbol.for('react.fragment')
    export const memo = (fn) => fn
    export const useState = (init) => globalThis.__hookHost.useState(init)
    export const useRef = (init) => globalThis.__hookHost.useRef(init)
    export const useMemo = (fn, deps) => globalThis.__hookHost.useMemo(fn, deps)
    export const useCallback = (fn, deps) => globalThis.__hookHost.useMemo(() => fn, deps)
    export const useEffect = (fn, deps) => globalThis.__hookHost.useEffect(fn, deps)
    export const useLayoutEffect = (fn, deps) => globalThis.__hookHost.useEffect(fn, deps)
    export const useEffectEvent = (fn) => fn
    export const useId = () => 'id'
    export const useSyncExternalStore = (sub, snap) => globalThis.__hookHost.useSyncExternalStore(sub, snap)
    export const useDebugValue = () => {}
    export const createContext = (v) => ({ Provider: () => null, _currentValue: v })
    export const useContext = (c) => c?._currentValue
    export const forwardRef = (fn) => fn
    export const createElement = (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } })
    export default { Fragment, memo, useState, useRef, useMemo, useCallback, useEffect, useLayoutEffect, useId, useSyncExternalStore, useDebugValue, createContext, useContext, forwardRef, createElement }
    `,
  ],
  [
    'virtual:jsx',
    `
    export const Fragment = Symbol.for('react.fragment')
    export const jsx = (type, props, key) => ({ type, props: props ?? {}, key })
    export const jsxs = jsx
    `,
  ],
  ['virtual:react-dom', 'export const createPortal = (c) => c; export const flushSync = (f) => f();'],
  ['virtual:empty', 'export default {};'],
  ['virtual:lucide', 'export default new Proxy({}, { get: () => () => null });'],
  [
    'virtual:store',
    `
    export const useHQ = Object.assign(
      (sel) => (sel ? sel(globalThis.__mockStore.state) : globalThis.__mockStore.state),
      {
        getState: () => globalThis.__mockStore.state,
        subscribe: (fn) => { globalThis.__mockStore.subs.add(fn); return () => globalThis.__mockStore.subs.delete(fn) },
      }
    )
    export const get = () => globalThis.__mockStore.state
    export const set = (patch) => globalThis.__mockStore.setState(patch)
    export const pref = () => {}
    export const toast = () => {}
    export const navigate = () => {}
    export const stableGatewayScope = (host, tab) => JSON.stringify([tab, host?.gatewayId, host?.engine])
    export const openAgent = () => {}
    export const selectBot = async () => {}
    export const startDraft = () => {}
    export const openSessionDraft = () => {}
    export const newChatFor = () => {}
    export const hasUnread = () => false
    export const toggle = (l, x) => l
    `,
  ],
  [
    'virtual:ui',
    `
    import { useCallback, useEffect, useRef, useState } from 'react'
    export const Button = () => null
    export const Feedback = () => null
    export const Row = () => null
    export const Section = () => null
    export const Select = () => null
    export const Menu = () => null
    export const anchor = () => ({ x: 0, y: 0 })
    export const keyboardContext = () => {}
    export const useMedia = () => true
    export const highlightMatch = (t) => t
    export function useResource(load, deps, keep = false) {
      const [tick, bump] = useState(0)
      const [state, setState] = useState({ loading: true, value: undefined, error: undefined })
      const loadRef = useRef(load)
      loadRef.current = load
      useEffect(() => {
        const controller = new AbortController()
        if (!keep) setState({ loading: true, value: undefined, error: undefined })
        Promise.resolve(loadRef.current(controller.signal)).then(
          (value) => { if (!controller.signal.aborted) setState({ loading: false, value, error: undefined }) },
          (err) => { if (!controller.signal.aborted) setState({ loading: false, value: undefined, error: String(err) }) },
        )
        return () => controller.abort()
      }, [...deps, tick])
      const reload = useCallback(() => bump((n) => n + 1), [])
      return { ...state, reload }
    }
    `,
  ],
  [
    'virtual:stubs',
    `
    export const TaskNavigation = () => null
    export const viewTitle = () => 'Today'
    export const TaskRowCopy = () => null
    export const LinkedFace = () => null
    export const openLinkedBot = () => {}
    export const openLinkedProfile = () => {}
    export const navigationIcons = { history: () => null }
    export const BotChatRows = () => null
    export const BotTime = () => null
    export const useChatVisibility = () => ({ visible: true })
    export const gatewayStatus = async () => ({ at: Date.now(), refreshing: false, groups: [] })
    export const usageSource = () => 'providers'
    export const canOpenWork = () => true
    export const isRemote = () => false
    export const isOpenClaw = () => false
    export const isHQ = () => false
    export const useGatewayScope = () => 'scope-poll'
    export const useDirectory = () => ({ bots: [], profiles: [], signature: 's', owner: 'scope-poll' })
    export const useProfileActivity = () => ({ revision: 0, profiles: new Set() })
    export const useProfileResults = () => ({ value: undefined, pending: false, loading: false, reload() {} })
    export const useProjectStatus = () => ({ status: new Map(), ready: true, reload() {} })
    export const fetchProjectsList = async () => ({ projects: [] })
    export const fetchSessionsPage = async () => ({ sessions: [] })
    export const projectBotChoice = () => 'ask'
    export const PROJECTS_TTL_MS = 15000
    export const SESSIONS_TTL_MS = 8000
    `,
  ],
])

const stubSuffixes = [
  '/src/components/TaskNavigation',
  '/src/components/TaskRowCopy',
  '/src/components/LinkedBots',
  '/src/components/NavigationIcon',
  '/src/components/BotChats',
  '/src/components/BotTime',
  '/src/components/useChatVisibility',
  '/src/gatewayUsage',
  '/src/shared/availability',
  '/src/components/sessionDirectory',
]

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') return { url: 'virtual:react', shortCircuit: true }
    if (specifier === 'react/jsx-runtime') return { url: 'virtual:jsx', shortCircuit: true }
    if (specifier === 'react-dom') return { url: 'virtual:react-dom', shortCircuit: true }
    if (specifier.endsWith('.css')) return { url: 'virtual:empty', shortCircuit: true }
    if (specifier.endsWith('/store') || specifier === '../store' || specifier === './store') {
      return { url: 'virtual:store', shortCircuit: true }
    }
    if (specifier === './ui') return { url: 'virtual:ui', shortCircuit: true }
    try {
      const resolved = nextResolve(specifier, context)
      for (const s of stubSuffixes) {
        if (resolved.url.endsWith(s + '.ts') || resolved.url.endsWith(s + '.tsx')) {
          return { url: 'virtual:stubs', shortCircuit: true }
        }
      }
      return resolved
    } catch {
      return { url: 'virtual:stubs', shortCircuit: true }
    }
  },
  load(url, context, nextLoad) {
    if (virtualModules.has(url)) return { format: 'module', source: virtualModules.get(url)!, shortCircuit: true }
    return nextLoad(url, context)
  },
})

const jobsBadge = await import('../src/jobsBadge')
const liveWaiting = await import('../src/liveWaiting')
const KanbanCards = await import('../src/components/KanbanCards')
const TaskReminders = await import('../src/components/TaskReminders')
const useTaskChatsMod = await import('../src/components/useTaskChats')
const CombinedTasksMod = await import('../src/components/CombinedTasks')
const GatewayRosterMod = await import('../src/components/GatewayRoster')
const useUsageMod = await import('../src/components/useUsage')
const brainAvailMod = await import('../src/components/brainAvailability')
const useTodayMod = await import('../src/components/useToday')
const tilePictures = await import('../src/tilePictures')
const suggestions = await import('../src/suggestions')

test('R-6: Startup thundering herd — secondary background pollers stagger startup instead of firing simultaneously at t = 0', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  callHandler = async (name) => {
    if (name === 'jobAttention') return [{ profile: 'default', jobs: [] }]
    if (name === 'waitingChats') return { busy: false, chats: [], working: [] }
    if (name === 'taskChatIndex') return []
    if (name === 'taskReminders') return []
    if (name === 'agentChatCards') return []
    if (name === 'gbrain') return { installed: false }
    if (name === 'gatewayDirectory') return []
    return {}
  }
  rpcHandler = async () => ({ provider: 'anthropic', providers: [] })

  const hosts = Array.from({ length: 8 }, () => createHookHost())
  t.after(() => hosts.forEach((h) => h.cleanupAll()))

  const mountWith = (idx: number, fn: () => void) => {
    hookHost = hosts[idx]
    ;(globalThis as any).__hookHost = hookHost
    hookHost.reset()
    fn()
    hookHost.flush()
  }

  mountWith(0, () => jobsBadge.useJobReads(['default', 'atlas'], true, 'scope-r6'))
  mountWith(1, () => liveWaiting.useWaitingReads(true, 'scope-r6'))
  mountWith(2, () => useTaskChatsMod.useTaskChats())
  mountWith(3, () => TaskReminders.useTaskReminders())
  mountWith(4, () => KanbanCards.useKanbanCards())
  mountWith(5, () => brainAvailMod.useGBrainDiscovery())
  mountWith(6, () => GatewayRosterMod.useOtherGateways())
  mountWith(7, () => {
    const profile = useUsageMod.useUsageProfile('default')
    useUsageMod.useUsage(profile, { quick: true })
  })

  // Passive launch focus at t=100ms MUST NOT bypass startup stagger across TaskReminders/brain/GatewayRoster/useTaskChats!
  t.mock.timers.tick(100)
  winTarget.dispatchEvent(new Event('focus'))
  t.mock.timers.tick(100)
  await settle()

  const earlyCalls = [
    ...callLog.filter((c) => c.name !== 'watchBoard').map((c) => c.name),
    ...rpcLog.map((r) => r.method),
  ]
  assert.equal(
    earlyCalls.length,
    0,
    `expected 0 secondary startup IPC calls within first 200ms even with launch focus event, got ${earlyCalls.length}: ${earlyCalls.join(', ')}`,
  )

  // After advancing 5s, staggered startup reads run cleanly.
  t.mock.timers.tick(5000)
  await settle()
  const totalCalls = new Set([...callLog.map((c) => c.name), ...rpcLog.map((r) => r.method)])
  for (const expected of ['jobAttention', 'waitingChats', 'taskChatIndex', 'taskReminders', 'agentChatCards', 'gbrain', 'gatewayDirectory']) {
    assert.ok(totalCalls.has(expected), `expected ${expected} to run after startup stagger`)
  }
})

test('R-7a & R-7b: liveWaiting deep-compares chats before setState and backs off hidden polling without setting dirty on hide', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  const waitingChat = { profile: 'atlas', sid: 's1', main: false }
  let workingChats: any[] = []
  let pollCalls = 0
  callHandler = async (name) => {
    if (name === 'waitingChats') {
      pollCalls++
      return { busy: true, chats: [waitingChat], working: workingChats }
    }
    return {}
  }

  let chatNotifications = 0
  let prevChats = liveWaiting.useLiveWaiting.getState().chats
  const unsub = liveWaiting.useLiveWaiting.subscribe((s) => {
    if (s.chats !== prevChats) {
      prevChats = s.chats
      chatNotifications++
    }
  })
  t.after(() => unsub())

  hookHost.reset()
  liveWaiting.useWaitingReads(true, 'scope-r7')
  hookHost.flush()

  // Advance past startup stagger + 2-read confirmation + 3 identical busy polls (45s).
  t.mock.timers.tick(2000)
  await settle()
  t.mock.timers.tick(2500)
  await settle()
  const confirmedNotifications = chatNotifications
  assert.equal(liveWaiting.useLiveWaiting.getState().chats.length, 1, 'expected waiting chat confirmed after 2 reads')

  // 3 more identical polls -> MUST emit 0 additional chats notifications!
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(10_500)
    await settle()
  }
  assert.equal(
    chatNotifications - confirmedNotifications,
    0,
    `expected 0 redundant chats setState notifications on identical polls, got ${chatNotifications - confirmedNotifications}`,
  )

  // R-7b: With 1 working chat, transitioning TO hidden must NOT accelerate to 3s or poll at 10s!
  workingChats = [{ profile: 'atlas', sid: 'w1', main: true }]
  t.mock.timers.tick(10_500)
  await settle()
  pollCalls = 0
  setHidden(true)
  t.mock.timers.tick(15_000)
  await settle()
  assert.equal(pollCalls, 0, `expected 0 polls within 15s after hiding (backed off >= 30s, not 3s/10s), got ${pollCalls}`)

  // Unhide -> flushes promptly!
  setHidden(false)
  t.mock.timers.tick(3500)
  await settle()
  assert.ok(pollCalls >= 1, `expected poll to flush after unhiding, got ${pollCalls}`)
})

test('R-8b: KanbanCards uses adaptive polling cadence (<= 2 calls in 60s when idle)', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  let cardCalls = 0
  callHandler = async (name) => {
    if (name === 'agentChatCards') {
      cardCalls++
      return []
    }
    return {}
  }

  hookHost.reset()
  KanbanCards.useKanbanCards()
  hookHost.flush()

  // Advance 60s in 8s steps with 0 cards -> should be <= 2 calls (1 startup + at most 1 idle 60s poll), NOT 8!
  for (let i = 0; i < 8; i++) {
    t.mock.timers.tick(8_000)
    await settle()
  }
  assert.ok(cardCalls <= 2, `expected <= 2 agentChatCards calls in 64s when idle, got ${cardCalls}`)
})

test('R-8c: TaskReminders runs 60s local deadline eval with 5m fetch cadence AND responds to WS tasks:true refresh', async (t: TestContext) => {
  resetLog()
  storageMap.clear()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  let fetchCalls = 0
  let notifyCalls = 0
  const dueAt = BASE_NOW + 120_000
  const dueIso = new Date(dueAt).toISOString()
  callHandler = async (name) => {
    if (name === 'taskReminders') {
      fetchCalls++
      return [{ id: 'task-1', title: 'Ship report', status: 'open', due: dueIso, dueTime: true }]
    }
    if (name === 'notify') {
      notifyCalls++
      return {}
    }
    return {}
  }

  hookHost.reset()
  TaskReminders.useTaskReminders()
  hookHost.flush()

  // Let initial fetch run, then hide window and advance 290s (~4m50s).
  t.mock.timers.tick(4000)
  await settle()
  assert.equal(fetchCalls, 1)

  setHidden(true)
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(65_000)
    await settle()
  }
  assert.equal(fetchCalls, 1, `expected only 1 taskReminders IPC fetch over 264s while hidden, got ${fetchCalls}`)
  assert.ok(notifyCalls >= 1, `expected local deadline evaluation to still fire reminder at due time, got ${notifyCalls} notifies`)

  // WS tasks:true event MUST immediately trigger a fresh fetch!
  emit({ kind: 'refresh', profile: 'default', tasks: true })
  await settle()
  assert.equal(fetchCalls, 2, `expected WS tasks:true refresh to trigger immediate taskReminders fetch, got ${fetchCalls}`)

  // Failed remote fallback must NOT stamp lastFetch (no 5m retry blackout on focus)!
  mockState.host = { ...mockState.host, remote: true, url: 'https://remote.example' }
  let failNext = true
  const prevHandler = callHandler
  callHandler = async (name, params) => {
    if (name === 'taskReminders' && failNext) {
      fetchCalls++
      failNext = false
      throw new Error('temporary network drop')
    }
    return prevHandler(name, params)
  }
  setHidden(false)
  t.mock.timers.tick(35_000) // past 30s focus cooldown
  winTarget.dispatchEvent(new Event('focus'))
  await settle()
  assert.equal(fetchCalls, 3, 'expected failing remote fetch attempt')
  // 5s later (well under 30s focus cooldown if lastFetch had been stamped on failure!), focus MUST retry!
  t.mock.timers.tick(5_000)
  winTarget.dispatchEvent(new Event('focus'))
  await settle()
  assert.equal(fetchCalls, 4, `expected focus to retry immediately after failed fallback instead of stamping lastFetch, got ${fetchCalls}`)
})

test('R-8d: useTaskChats skips hidden events (flushing once on visible) and preserves Map ref when unchanged', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  let indexCalls = 0
  const entries: [string, any[]][] = [['default', [{ id: 't1', title: 'Task 1', updated_at: 100 }]]]
  callHandler = async (name) => {
    if (name === 'taskChatIndex') {
      indexCalls++
      return entries
    }
    return {}
  }

  hookHost.reset()
  useTaskChatsMod.useTaskChats()
  hookHost.flush()
  t.mock.timers.tick(3000)
  await settle()
  assert.equal(indexCalls, 1)
  const firstMap = mockState.taskChats

  // Hide and dispatch 5 hq.tasks.changed events -> 0 calls while hidden!
  setHidden(true)
  for (let i = 0; i < 5; i++) winTarget.dispatchEvent(new Event('hq.tasks.changed'))
  t.mock.timers.tick(1000)
  await settle()
  assert.equal(indexCalls, 1, `expected 0 taskChatIndex calls while hidden, got ${indexCalls - 1}`)

  // Unhide -> flushes once, and since entries are identical, taskChats Map reference stays identical!
  setHidden(false)
  t.mock.timers.tick(500)
  await settle()
  assert.equal(indexCalls, 2, `expected 1 catch-up taskChatIndex call on visible, got ${indexCalls}`)
  assert.equal(mockState.taskChats, firstMap, 'expected unchanged taskChatIndex result to preserve taskChats Map reference')
})

test('R-8e & R-10e: CombinedTasks keeps SWR snapshots, caps concurrency <= 3, and pauses while hidden', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  const sources = Array.from({ length: 10 }, (_, i) => ({ id: `gw-${i}`, token: `tok-${i}`, name: `GW ${i}` }))
  let active = 0
  let peak = 0
  const gates: ReturnType<typeof deferred<any>>[] = []
  callHandler = async (name) => {
    if (name === 'combinedTaskSources') return sources
    if (name === 'combinedTaskRead') {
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

  let latestSnapshotsCount = 0
  let droppedToZeroAfterLoad = false
  let loadedOnce = false
  const render = () => {
    hookHost.reset()
    CombinedTasksMod.CombinedTasks({ source: 'combined', titleSlot: null })
    // Slot 1 is `snapshots` state.
    const snap = hookHost.slots[1] ?? {}
    latestSnapshotsCount = Object.keys(snap).length
    if (loadedOnce && latestSnapshotsCount === 0) droppedToZeroAfterLoad = true
    hookHost.flush()
  }
  hookHost.onStateChange = () => render()

  render()
  for (let round = 0; round < 12; round++) {
    await settle(5)
    while (gates.length) gates.shift()!.resolve({ state: 'online', list: { rev: 1, tasks: [], sections: [] } })
  }
  assert.equal(latestSnapshotsCount, 10)
  assert.ok(peak <= 3, `expected CombinedTasks combinedTaskRead peak concurrency <= 3 across 10 sources, got ${peak}`)
  loadedOnce = true

  // Trigger combinedTasksChanged -> SWR must NOT clear existing snapshots to {} while refreshing!
  emit({ kind: 'combinedTasksChanged' } as DesktopEvent)
  t.mock.timers.tick(400)
  await settle(5)
  assert.equal(droppedToZeroAfterLoad, false, 'expected CombinedTasks to keep previous snapshots painted (SWR) instead of clearing to {}')
  while (gates.length) gates.shift()!.resolve({ state: 'online', list: { rev: 2, tasks: [], sections: [] } })
  await settle(5)
})

test('R-8f: GatewayRoster enforces focus cooldown and pauses hidden interval', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  let dirCalls = 0
  callHandler = async (name) => {
    if (name === 'gatewayDirectory') {
      dirCalls++
      return []
    }
    return {}
  }

  const render = () => {
    hookHost.reset()
    GatewayRosterMod.useOtherGateways()
    hookHost.flush()
  }
  hookHost.onStateChange = () => render()

  render()
  t.mock.timers.tick(2000)
  await settle()
  const initial = dirCalls
  assert.equal(initial, 1)

  // Fire 5 focus events 1s apart -> cooldown prevents 5 back-to-back reloads!
  for (let i = 0; i < 5; i++) {
    winTarget.dispatchEvent(new Event('focus'))
    t.mock.timers.tick(1000)
    await settle()
  }
  assert.equal(dirCalls - initial, 0, `expected 0 extra gatewayDirectory reloads during focus cooldown, got ${dirCalls - initial}`)
})

test('R-8g: useUsage usePending stops re-arming setTimeout loop while hidden', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  // Spy on window.setTimeout calls while hidden!
  let setTimeoutCalls = 0
  const origWinSetTimeout = winTarget.setTimeout
  winTarget.setTimeout = ((...args: any[]) => {
    setTimeoutCalls++
    return origWinSetTimeout(...(args as Parameters<typeof setTimeout>))
  }) as any
  t.after(() => {
    winTarget.setTimeout = origWinSetTimeout
  })

  rpcHandler = async (_profile, method) => {
    if (method === 'model.options') {
      return {
        provider: 'anthropic',
        providers: [{ slug: 'anthropic', is_current: true, authenticated: true, usage_pending: true }],
      }
    }
    return {}
  }

  const entry = useUsageMod.useUsageProfile('default')
  entry.catalog.invalidate()
  const render = () => {
    hookHost.reset()
    useUsageMod.useUsage(entry, { settings: true })
    hookHost.flush()
  }

  render()
  await settle(15)
  // Re-render now that catalog loaded with usage_pending: true!
  render()
  await settle()

  // Hide document and advance 30s -> should NOT keep re-arming setTimeout repeatedly while hidden!
  setHidden(true)
  setTimeoutCalls = 0
  t.mock.timers.tick(30_000)
  await settle()
  assert.equal(setTimeoutCalls, 0, `expected 0 re-armed setTimeout loops in usePending while hidden over 30s, got ${setTimeoutCalls}`)
})

test('R-9b: useToday pauses setInterval while hidden and resyncs on visible', async (t: TestContext) => {
  resetLog()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  let intervalCallbacks = 0
  const origSetInterval = winTarget.setInterval
  winTarget.setInterval = ((fn: any, ms: any) => {
    return origSetInterval(() => {
      intervalCallbacks++
      fn()
    }, ms)
  }) as any
  t.after(() => {
    winTarget.setInterval = origSetInterval
  })

  setHidden(true)
  hookHost.reset()
  useTodayMod.useToday('UTC')
  hookHost.flush()

  // Advance 60s while hidden -> 0 interval ticks!
  t.mock.timers.tick(60_000)
  assert.equal(intervalCallbacks, 0, `expected 0 useToday interval ticks while hidden over 60s, got ${intervalCallbacks}`)

  // Unhide -> resumes cleanly.
  setHidden(false)
  t.mock.timers.tick(5000)
  assert.ok(intervalCallbacks >= 1, 'expected useToday interval to resume after unhiding')
})

test('R-11a: tilePictures revokes evicted object URLs (<= 60), prunes without getAll(), has pure getSnapshot & stable subscribe, and avoids pinning HTML strings', async (t: TestContext) => {
  resetLog()
  syncStoreCalls.length = 0
  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost
  t.after(() => hookHost.cleanupAll())

  // Mock URL.createObjectURL / revokeObjectURL
  const activeUrls = new Set<string>()
  let urlSeq = 0
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => {
    const u = `blob:tile-${++urlSeq}`
    activeUrls.add(u)
    return u
  }
  URL.revokeObjectURL = (u: string) => {
    activeUrls.delete(u)
  }
  t.after(() => {
    URL.createObjectURL = origCreate
    URL.revokeObjectURL = origRevoke
  })

  // Mock IndexedDB tracking getAll() calls and supporting both index openKeyCursor and faithful tx.oncomplete/onabort.
  const idbRows = new Map<string, { key: string; hash: string; at: number; image: Blob }>()
  let getAllCalls = 0
  let idbOpenCalls = 0
  let abortNextPruneTx = false
  let holdPruneComplete: (() => void) | undefined
  let deferPruneComplete = false
  const makeStoreForTx = (onOpStart: () => void, onOpEnd: () => void) => {
    const fakeReq = <T,>(run: () => T) => {
      onOpStart()
      const req: any = { result: undefined, error: null, onsuccess: null, onerror: null }
      queueMicrotask(() => {
        try {
          req.result = run()
          req.onsuccess?.({ target: req })
        } catch (e) {
          req.error = e
          req.onerror?.({ target: req })
        } finally {
          onOpEnd()
        }
      })
      return req
    }
    const makeCursorReq = (keys: string[]) => {
      onOpStart()
      const req: any = { result: null, error: null, onsuccess: null, onerror: null }
      let idx = 0
      const step = () => {
        queueMicrotask(() => {
          if (idx < keys.length) {
            const k = keys[idx++]
            req.result = {
              primaryKey: k,
              key: idbRows.get(k)?.at ?? 0,
              continue: step,
            }
            req.onsuccess?.({ target: req })
          } else {
            req.result = null
            req.onsuccess?.({ target: req })
            onOpEnd()
          }
        })
      }
      step()
      return req
    }
    const store: any = {
      indexNames: { contains: (name: string) => name === 'by_at' },
      createIndex() {},
      put: (val: any) => fakeReq(() => { idbRows.set(val.key, val); return val.key }),
      get: (k: string) => fakeReq(() => idbRows.get(k)),
      delete: (k: string) => fakeReq(() => { idbRows.delete(k) }),
      getAll: () => {
        getAllCalls++
        return fakeReq(() => [...idbRows.values()])
      },
      index: (name: string) => {
        assert.equal(name, 'by_at')
        return {
          openKeyCursor: (_range: any, dir: string) => {
            const sorted = [...idbRows.values()].sort((a, b) => (dir === 'prev' ? b.at - a.at : a.at - b.at))
            return makeCursorReq(sorted.map((r) => r.key))
          },
        }
      },
    }
    return store
  }
  const upgradeStore = makeStoreForTx(() => {}, () => {})
  const fakeDb: any = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => upgradeStore,
    transaction: (_storeName: string, mode: string) => {
      let pendingOps = 0
      let finished = false
      const tx: any = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
      }
      const checkDone = () => {
        if (pendingOps > 0 || finished) return
        const finish = () => {
          if (pendingOps > 0 || finished) return
          finished = true
          if (mode === 'readwrite' && abortNextPruneTx) {
            abortNextPruneTx = false
            tx.error = new Error('aborted')
            tx.onabort?.({ target: tx })
          } else {
            tx.oncomplete?.({ target: tx })
          }
        }
        if (mode === 'readwrite' && deferPruneComplete) {
          deferPruneComplete = false
          holdPruneComplete = finish
        } else {
          queueMicrotask(finish)
        }
      }
      const txStore = makeStoreForTx(
        () => { pendingOps++ },
        () => {
          pendingOps--
          checkDone()
        },
      )
      tx.objectStore = () => txStore
      return tx
    },
    close() {},
  }
  const origIdb = (globalThis as any).indexedDB
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: () => {
        idbOpenCalls++
        const req: any = { result: fakeDb, transaction: { objectStore: () => upgradeStore }, onupgradeneeded: null, onsuccess: null, onerror: null }
        queueMicrotask(() => {
          req.onupgradeneeded?.({ target: req })
          req.onsuccess?.({ target: req })
        })
        return req
      },
    },
  })
  t.after(() => {
    if (origIdb === undefined) Reflect.deleteProperty(globalThis, 'indexedDB')
    else Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: origIdb })
  })

  // 1) Save 75 distinct pictures -> active unrevoked URLs must stay <= 60 and getAll() must be 0!
  for (let i = 0; i < 75; i++) {
    await tilePictures.savePicture(`tile-pic-${i}`, `<html><body>Tile ${i}</body></html>`, new Blob([`img-${i}`]))
  }
  assert.ok(activeUrls.size <= 60, `expected <= 60 active unrevoked object URLs after 75 saves, got ${activeUrls.size}`)
  assert.equal(getAllCalls, 0, `expected 0 IDB store.getAll() calls during pruning, got ${getAllCalls}`)

  // 1b) Viewing 65 pictureless tiles MUST NOT evict live blob URLs!
  const liveBeforeMisses = activeUrls.size
  assert.ok(liveBeforeMisses >= 50 && liveBeforeMisses <= 60, `expected 50..60 live URLs before misses, got ${liveBeforeMisses}`)
  for (let i = 0; i < 65; i++) {
    hookHost.cleanupAll()
    hookHost.reset()
    tilePictures.useTilePicture(`missing-tile-${i}`, `<html>empty ${i}</html>`)
    hookHost.flush()
  }
  await settle(20)
  assert.equal(
    activeUrls.size,
    liveBeforeMisses,
    `expected viewing 65 pictureless tiles not to evict live blob URLs (${liveBeforeMisses}), got ${activeUrls.size}`,
  )

  // 1c) prunePictures() must wait for tx.oncomplete (and reject without revoking on tx.onabort)!
  // Save 1 more picture while holding prune tx.oncomplete -> savePicture must not resolve before tx.oncomplete!
  let saveDone = false
  let opCount = 0
  const origTx = fakeDb.transaction
  fakeDb.transaction = (s: string, m: string) => {
    opCount++
    if (m === 'readwrite' && opCount === 2) deferPruneComplete = true // 1st is put, 2nd is prune
    return origTx(s, m)
  }
  const pendingSave = tilePictures.savePicture('tile-pic-75', '<html>75</html>', new Blob(['img-75'])).then(() => {
    saveDone = true
  })
  // Wait for async SHA-256 digest + 76-row IDB key cursor traversal to reach tx completion gate.
  for (let i = 0; i < 20 && !holdPruneComplete; i++) {
    await new Promise((r) => setTimeout(r, 2))
  }
  assert.equal(saveDone, false, 'expected savePicture/prunePictures to wait for tx.oncomplete before resolving')
  assert.ok(holdPruneComplete, 'expected prune tx.oncomplete handle')
  holdPruneComplete!()
  await pendingSave
  assert.equal(saveDone, true)

  // Verify aborted prune transaction rejects without revoking evicted URLs!
  opCount = 0
  fakeDb.transaction = (s: string, m: string) => {
    opCount++
    if (m === 'readwrite' && opCount === 2) abortNextPruneTx = true
    return origTx(s, m)
  }
  await assert.rejects(
    () => tilePictures.savePicture('tile-pic-76', '<html>76</html>', new Blob(['img-76'])),
    /aborted/,
    'expected prunePictures to reject when tx.onabort fires',
  )
  fakeDb.transaction = origTx

  // 2) useTilePicture: stable subscribe across renders & pure getSnapshot (0 IDB / digest calls inside getSnapshot)!
  hookHost.cleanupAll()
  idbOpenCalls = 0
  let digestCalls = 0
  const digestSpy = t.mock.method(globalThis.crypto.subtle, 'digest', async () => {
    digestCalls++
    return new Uint8Array(32).buffer
  })
  t.after(() => digestSpy.mock.restore())

  const html = '<html>' + 'x'.repeat(1024) + '</html>'
  hookHost.reset()
  tilePictures.useTilePicture('unseen-tile-id', html)
  const firstCall = syncStoreCalls.at(-1)!
  assert.equal(idbOpenCalls, 0, `expected 0 IDB opens inside getSnapshot, got ${idbOpenCalls}`)
  assert.equal(digestCalls, 0, `expected 0 crypto.subtle.digest calls inside getSnapshot, got ${digestCalls}`)

  // Second render -> subscribe reference must be identical (hoisted, not inline closure)!
  hookHost.reset()
  tilePictures.useTilePicture('unseen-tile-id', html)
  const secondCall = syncStoreCalls.at(-1)!
  assert.equal(firstCall.subscribe, secondCall.subscribe, 'expected useTilePicture subscribe function to be hoisted and stable')
})

test('R-11b: suggestions.ts useSuggestions passes a stable subscribe callback across renders', () => {
  resetLog()
  syncStoreCalls.length = 0
  hookHost = createHookHost()
  ;(globalThis as any).__hookHost = hookHost

  hookHost.reset()
  suggestions.useSuggestions('atlas')
  const sub1 = syncStoreCalls.at(-1)!.subscribe

  hookHost.reset()
  suggestions.useSuggestions('atlas')
  const sub2 = syncStoreCalls.at(-1)!.subscribe

  assert.equal(sub1, sub2, 'expected useSuggestions subscribe callback to be stable across renders')
  hookHost.cleanupAll()
})
