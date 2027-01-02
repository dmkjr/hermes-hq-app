import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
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

// Browser globals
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
    listen: (fn: (ev: DesktopEvent) => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    call: (name: string, params: any) => callHandler(name, params),
    rpc: (profile: string, method: string, params: any) => rpcHandler(profile, method, params),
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
Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (s: string) => s } })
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

// Deterministic React hook host (supports re-render callback on setState when enabled)
function createHookHost() {
  return {
    slots: [] as any[],
    cursor: 0,
    effects: [] as { fn: () => void | (() => void); deps?: unknown[]; cleanup?: () => void }[],
    onStateChange: undefined as (() => void) | undefined,
    strictDoubleInvoke: false,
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
      this.strictDoubleInvoke = false
    },
    flush() {
      const pending = this.effects
      this.effects = []
      for (const e of pending) {
        if (typeof (e as any).slot === 'number') this.slots[(e as any).slot] = e
      }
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
        let value = fn()
        if (this.strictDoubleInvoke) value = fn()
        this.slots[i] = { value, deps }
      }
      return this.slots[i].value
    },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const i = this.cursor++
      const prev = this.slots[i]
      if (!prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) {
        const entry: any = { slot: i, fn, deps, cleanup: prev?.cleanup }
        this.effects.push(entry)
      }
    },
  }
}

const hookHost = createHookHost()
;(globalThis as any).__hookHost = hookHost

const mockStoreSubs = new Set<(s: any, old: any) => void>()
const prefCalls: any[] = []
const mockState: any = {
  active: 'atlas',
  key: 'atlas::',
  status: 'online',
  noChat: false,
  recording: false,
  host: { gatewayId: 'gw-dir', engine: 'hermes', platform: 'darwin', readOnly: false } as unknown as HostInfo,
  gatewayTabs: { id: 'tab-1', enabled: false, gateways: [] },
  bots: [
    { id: 'atlas', name: 'Atlas', session: 'atlas-main' },
    { id: 'otto', name: 'Otto', session: 'otto-main' },
    { id: 'ivy', name: 'Ivy', session: 'ivy-main' },
  ],
  threads: {} as Record<string, Thread>,
  sideUnread: new Map<string, Set<string>>(),
  taskChats: new Map<string, any[]>(),
  chatCards: { cards: [], running: new Set<string>(), bySession: new Map() },
  prefs: {
    language: 'en-US',
    timezone: 'UTC',
    sessionFaces: false,
    flatSessions: false,
    projectsInRecent: true,
    hideSessionProjects: false,
    projectMembership: {} as Record<string, string>,
    projectRoots: {} as Record<string, string>,
    projectDone: undefined as Record<string, boolean> | undefined,
    unread: [],
    seen: {},
    inboxAlerts: {},
    botChats: {},
    chatsUnder: 'off',
    appearance: {},
    sessionSources: {},
    sessionPrefs: {
      colors: {},
      favoriteProjects: [],
      archivedProjects: [],
      projectOrder: [],
      projectBots: {},
      projectAutoDone: {},
      projectBranchRows: {},
      projectPinsLocal: {},
      projectPins: {},
      projectSorts: {},
      projectNotify: {},
      projectKeep: {},
      botChatShortcuts: [],
    },
  },
}

;(globalThis as any).__mockStore = {
  state: mockState,
  subs: mockStoreSubs,
  prefCalls,
  setState(patch: any) {
    const old = { ...mockState }
    Object.assign(mockState, typeof patch === 'function' ? patch(mockState) : patch)
    for (const fn of [...mockStoreSubs]) fn(mockState, old)
  },
  pref(patch: any) {
    prefCalls.push(patch)
    const old = { ...mockState, prefs: { ...mockState.prefs } }
    mockState.prefs = { ...mockState.prefs, ...patch }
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
    export const useSyncExternalStore = (_sub, snap) => snap()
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
    export const pref = (patch) => globalThis.__mockStore.pref(patch)
    export const stableGatewayScope = (host, tab) => JSON.stringify([tab, host?.gatewayId, host?.engine])
    export const sessionDirectoryScope = (profile) => JSON.stringify([globalThis.__mockStore.state.host?.gatewayId, profile])
    export const hasUnread = () => false
    export const newChatFor = () => {}
    export const openSessionDraft = () => {}
    export const openAgent = () => {}
    export const selectBot = async () => {}
    export const startDraft = () => {}
    export const toast = () => {}
    export const toggle = (list, item) => list.includes(item) ? list.filter(x => x !== item) : [...list, item]
    export const navigate = () => {}
    export const openDelivery = async () => {}
    export const modal = () => {}
    export const bumpNavigation = () => 1
    export const navigationGeneration = () => 1
    export const loadChat = async () => {}
    export const markSeen = () => {}
    export const setDraft = () => {}
    export const setSideUnread = () => {}
    export const openReply = () => {}
    export const send = async () => {}
    export const update = () => {}
    export const read = async () => {}
    export const sendQueued = async () => true
    export const keepUnsent = () => {}
    export const restoreSend = async () => {}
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
    export const Spinner = () => null
    export const Toggle = () => null
    export const Menu = () => null
    export const highlightMatch = (t) => t
    export const anchor = () => ({ x: 0, y: 0 })
    export const keyboardContext = () => {}
    export function useResource(load, deps, keep = false) {
      const [tick, bump] = useState(0)
      const [state, setState] = useState({ loading: true, value: undefined, error: undefined })
      const loadRef = useRef(load)
      loadRef.current = load
      useEffect(() => {
        const controller = new AbortController()
        if (!keep) setState({ loading: true, value: undefined, error: undefined })
        Promise.resolve().then(() => loadRef.current(controller.signal)).then(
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
    'virtual:ui-stubs',
    `
    export const LinkedFace = () => null
    export const BotChatsButton = () => null
    export const BotChatsSection = () => null
    export const useBotChatsMode = () => 'off'
    export const PageActionField = () => null
    export const MarkAllFeedback = () => null
    export const groupSummary = () => ''
    export const ProjectGroupTitle = () => null
    export const projectTarget = (x) => x
    export const useProjectGroupActions = () => ({ show() {}, reorder() {}, startChat() {}, view: null })
    export const useSessionProjects = () => ({ active: false, grouping: false, ready: true, projects: [], current: (r) => r, filters: undefined, groups: () => [], action: () => null, startChat() {}, reload() {}, loading: false, failures: [], keyOf: () => '', view: null })
    export const archiveProject = () => {}
    export const EditProject = () => null
    export const useProjectSearch = () => ({ results: undefined, pending: false, partial: false, reload() {} })
    export const MutedBot = () => null
    export const useUndelivered = () => () => undefined
    export const ProjectReview = () => null
    export const CodingNote = () => null
    export const ProjectBotFilter = () => null
    export const ProjectChats = ({ children }) => children
    export const ProjectStatusBar = () => null
    export const ProjectSwitcher = () => null
    export const isCoding = () => false
    export const sectionLabel = (t) => t
    export const useProjectPageMenu = () => ({ actions: () => [], openRepository() {} })
    export const pullLine = () => ''
    export const folderNote = () => ''
    export const usePullMarks = () => ({})
    export const usePullReads = () => () => {}
    export const usePulls = (sel) => sel({ revision: 0, notRepository: [] })
    export const recheckPulls = () => {}
    export const confirmRequest = () => {}
    export const useCodingHistory = () => ({ open() {}, view: null })
    export const ProjectFolder = () => null
    export const HomeSettings = () => null
    export const ProjectOptions = () => null
    export const GatewayFolderPicker = () => null
    export const PlatformMark = () => null
    export const OtherAppsPage = () => null
    export const OtherAppsRow = () => null
    export const EmptyChats = () => null
    export const useOpenFirst = () => () => {}
    export const ProjectIconButton = () => null
    export const NewProjectLook = () => null
    export const saveNewLook = () => {}
    export const orderedGroups = (m) => [...m.entries()].map(([id, entries]) => ({ id, entries }))
    export const useSessionFilters = (rows) => ({ filtered: rows, control: null, count: 0 })
    export const sessionFolder = () => ''
    export const sessionOrder = () => (a, b) => b.time - a.time
    export const statusOf = () => ''
    export const details = () => []
    export const metrics = () => ''
    export const useChatMenu = () => ({ open() {}, moveTo() {}, view: null })
    export const isLegacyColorUnambiguous = () => false
    export const resolveSessionColorKey = () => ''
    export const ChatColor = () => null
    export const ProjectLook = () => null
    export const clawFrom = () => ''
    export const ClawSections = () => null
    export const useClawLine = () => () => ''
    export const useClawSections = () => ({ sections: undefined, canCreate: false })
    export const useWake = () => 0
    export const forkParents = () => ({})
    export const rememberFork = () => {}
    export const useFreshWaiting = () => {}
    export const useLiveWaiting = Object.assign((sel) => sel({ chats: [] }), { getState: () => ({ chats: [] }), subscribe: () => () => {} })
    export const waitingKeys = () => new Set()
    export const canReorder = () => false
    export const useChatDrag = () => ({})
    export const useFilteredStart = () => {}
    export const SavedCopy = () => null
    export const savedSince = () => undefined
    export const Face = () => null
    export const faceSize = { inline: 18 }
    export const fileSpring = () => undefined
    export const useBotDirectory = () => undefined
    export const useBotTasks = () => undefined
    export const ChatLineMark = () => null
    export const navigationIcons = { workspace: () => null, terminal: () => null }
    export const AgentSearch = () => null
    export const ProjectBots = () => null
    export const Refresh = () => null
    export const useAction = () => ({ busy: false, feedback: null, run: async (fn) => fn(), reset() {} })
    `,
  ],
])

const stubFiles = new Set([
  '/src/components/LinkedBots',
  '/src/components/BotChatsInSessions',
  '/src/components/PageActionField',
  '/src/components/MarkAllFeedback',
  '/src/components/SavedProjects',
  '/src/components/projectSearch',
  '/src/components/BotMute',
  '/src/undelivered',
  '/src/components/ProjectReview',
  '/src/components/ProjectPage',
  '/src/components/PullMark',
  '/src/pullRequests',
  '/src/chatRequest',
  '/src/components/CodingHistory',
  '/src/components/ProjectFolder',
  '/src/components/ProjectOptions',
  '/src/components/GatewayFolderPicker',
  '/src/components/PlatformMark',
  '/src/components/OtherApps',
  '/src/components/EmptyChats',
  '/src/components/openFirst',
  '/src/components/ProjectIconPicker',
  '/src/components/SessionView',
  '/src/components/SessionMenu',
  '/src/components/SessionMarks',
  '/src/components/ClawSessionSections',
  '/src/clawParents',
  '/src/liveWaiting',
  '/src/components/chatDrag',
  '/src/filteredStart',
  '/src/components/SavedCopy',
  '/src/components/Face',
  '/src/fileSpring',
  '/src/components/botDirectory',
  '/src/components/useTaskChats',
  '/src/components/ChatLineMark',
  '/src/components/NavigationIcon',
  '/src/components/agent/Config',
  '/src/components/agent/ProjectBots',
  '/src/components/agent/Workspace',
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') return { url: 'virtual:react', shortCircuit: true }
    if (specifier === 'react/jsx-runtime') return { url: 'virtual:jsx', shortCircuit: true }
    if (specifier.endsWith('.css')) return { url: 'virtual:empty', shortCircuit: true }
    if (
      specifier.endsWith('/store') ||
      specifier === '../store' ||
      specifier === '../../store' ||
      specifier === './store'
    ) {
      return { url: 'virtual:store', shortCircuit: true }
    }
    if (specifier === './ui' || specifier === '../ui') return { url: 'virtual:ui', shortCircuit: true }
    try {
      const resolved = nextResolve(specifier, context)
      for (const suffix of stubFiles) {
        if (resolved.url.endsWith(suffix + '.ts') || resolved.url.endsWith(suffix + '.tsx')) {
          return { url: 'virtual:ui-stubs', shortCircuit: true }
        }
      }
      return resolved
    } catch {
      return { url: 'virtual:ui-stubs', shortCircuit: true }
    }
  },
  load(url, context, nextLoad) {
    if (virtualModules.has(url)) {
      return { format: 'module', source: virtualModules.get(url)!, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const sessionReads = await import('../src/sessionReads')
const sessionDirectory = await import('../src/components/sessionDirectory')
const ChatDirectory = await import('../src/components/ChatDirectory')
const ProjectsMod = await import('../src/components/agent/Projects')
const OtherSessionsMod = await import('../src/components/OtherSessions')
const BotChatsMod = await import('../src/components/BotChats')

function collectText(node: any): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join(' ')
  if (typeof node === 'object') {
    const props = node.props ?? {}
    return [collectText(props.children), typeof props['data-chat'] === 'string' ? props['data-chat'] : '']
      .filter(Boolean)
      .join(' ')
  }
  return ''
}

test('R-1c: useProfileResults with deferActivity:true does NOT abort slow Bot A on Bot B dirty bursts and flushes queued Bot B once after completion', async () => {
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()

  const botA = deferred<string>()
  const botB1 = deferred<string>()
  const botB2 = deferred<string>()
  let aCalls = 0
  let aAborts = 0
  let bCalls = 0
  const req = (profile: string, signal: AbortSignal) => {
    if (profile === 'atlas') {
      aCalls++
      signal.addEventListener('abort', () => aAborts++)
      return botA.promise
    }
    bCalls++
    return bCalls === 1 ? botB1.promise : botB2.promise
  }

  let dirty = { revision: 0, profiles: new Set<string>() as ReadonlySet<string> }
  const render = () => {
    hookHost.reset()
    const res = sessionDirectory.useProfileResults(['atlas', 'otto'], req, ['r1c'], [0], true, {
      id: 'r1c-test',
      domain: 'sessions',
      dirty,
      deferActivity: true,
    } as any)
    hookHost.flush()
    return res
  }

  // Initial pass starts both atlas (slow) and otto.
  let res = render()
  botB1.resolve('otto-v1')
  await settle()

  // While atlas is STILL in-flight, otto gets 3 dirty events -> atlas must NOT be aborted or restarted!
  for (let i = 1; i <= 3; i++) {
    dirty = { revision: i, profiles: new Set(['otto']) }
    res = render()
  }
  assert.equal(aCalls, 1, `expected slow atlas to be called once without restart livelock, got ${aCalls}`)
  assert.equal(aAborts, 0, `expected slow atlas NOT to be aborted while healthy, got ${aAborts}`)

  // Resolve atlas -> queued dirty otto flushes ONCE!
  hookHost.onStateChange = () => {}
  botA.resolve('atlas-v1')
  await settle()
  res = render()
  botB2.resolve('otto-v2')
  await settle()
  res = render()
  assert.equal(aCalls, 1, `expected atlas still called only once, got ${aCalls}`)
  assert.equal(bCalls, 2, `expected coalesced otto dirty flush (2 total calls: initial + 1 deferred), got ${bCalls}`)
  assert.equal(res.value?.results.get('atlas'), 'atlas-v1')
  assert.equal(res.value?.results.get('otto'), 'otto-v2')

  // reload() clears queued dirty profiles so no extra pass triggers after manual reload.
  const aReload = deferred<string>()
  const bReload = deferred<string>()
  let reloadCalls: string[] = []
  const req2 = (profile: string) => {
    reloadCalls.push(profile)
    return profile === 'atlas' ? aReload.promise : bReload.promise
  }
  const render2 = () => {
    hookHost.reset()
    const r = sessionDirectory.useProfileResults(['atlas', 'otto'], req2, ['r1c'], [0], true, {
      id: 'r1c-test',
      domain: 'sessions',
      dirty,
      deferActivity: true,
    } as any)
    hookHost.flush()
    return r
  }
  res.reload()
  res = render2()
  dirty = { revision: 4, profiles: new Set(['otto']) }
  res = render2() // queued while reload in-flight
  res.reload() // explicit reload clears queued dirty!
  reloadCalls = []
  res = render2()
  aReload.resolve('atlas-v2')
  bReload.resolve('otto-v3')
  await settle()
  res = render2()
  assert.deepEqual(reloadCalls.sort(), ['atlas', 'otto'], 'expected reload() to clear queued dirty and not run an extra pass')
})

test('R-1g: useProfileResults unions concurrent dirty profile arriving during deferredRunRef flush', async () => {
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  const aDef = deferred<string>()
  const bDef1 = deferred<string>()
  const cDef1 = deferred<string>()
  const calls: string[] = []
  let pass = 1
  const req = (profile: string) => {
    calls.push(`${pass}:${profile}`)
    if (pass === 1) {
      if (profile === 'atlas') return aDef.promise
      if (profile === 'otto') return bDef1.promise
      return cDef1.promise
    }
    return Promise.resolve(`v2:${profile}`)
  }

  let dirty = { revision: 0, profiles: new Set<string>() as ReadonlySet<string> }
  const render = () => {
    hookHost.reset()
    sessionDirectory.useProfileResults(['atlas', 'otto', 'ivy'], req, ['r1g'], [0], true, {
      id: 'r1g-test',
      domain: 'sessions',
      dirty,
      deferActivity: true,
    })
    hookHost.flush()
  }

  render()
  bDef1.resolve('otto-v1')
  cDef1.resolve('ivy-v1')
  await settle()

  // While atlas is still in-flight, otto gets dirty -> queued into queuedDirtyRef.
  dirty = { revision: 1, profiles: new Set(['otto']) }
  render()

  // atlas finishes -> done=true transfers {'otto'} to deferredRunRef and schedules retry.
  // Before that render commits, ivy emits a new dirty revision!
  pass = 2
  calls.length = 0
  aDef.resolve('atlas-v1')
  await settle()
  dirty = { revision: 2, profiles: new Set(['ivy']) }
  render()
  await settle()

  assert.deepEqual(
    calls.sort(),
    ['2:ivy', '2:otto'],
    `expected both deferred otto and concurrent dirty ivy to run, got ${JSON.stringify(calls)}`,
  )
  hookHost.cleanupAll()
})

test('R-1d: useProfileResults does NOT fall back to full reload when dirty profile is outside profiles', async () => {
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  let calls: string[] = []
  const req = async (profile: string) => {
    calls.push(profile)
    return `ok:${profile}`
  }

  let dirty = { revision: 0, profiles: new Set<string>() as ReadonlySet<string> }
  const render = () => {
    hookHost.reset()
    const res = sessionDirectory.useProfileResults(['atlas', 'otto'], req, ['r1d'], [0], true, {
      id: 'r1d-test',
      domain: 'sessions',
      dirty,
    })
    hookHost.flush()
    return res
  }

  render()
  await settle()
  assert.deepEqual(calls.sort(), ['atlas', 'otto'])
  calls = []

  // Unrelated bot 'ivy' (outside ['atlas', 'otto']) emits dirty activity -> MUST NOT reload atlas/otto!
  dirty = { revision: 1, profiles: new Set(['ivy']) }
  render()
  await settle()
  assert.deepEqual(calls, [], `expected 0 reloads when dirty profile is outside profiles, got ${JSON.stringify(calls)}`)
})

test('R-1e: useProfileResults passes force:true ONLY for actually dirty profiles, never for unfinished outstanding profiles', async () => {
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  const aDef = deferred<string>()
  const bDef = deferred<string>()
  const forces: [string, boolean][] = []
  const req = (profile: string, _signal: AbortSignal, force: boolean) => {
    forces.push([profile, force])
    return profile === 'atlas' ? aDef.promise : bDef.promise
  }

  let dirty = { revision: 0, profiles: new Set<string>() as ReadonlySet<string> }
  const render = () => {
    hookHost.reset()
    sessionDirectory.useProfileResults(['atlas', 'otto'], req, ['r1e'], [0], true, {
      id: 'r1e-test',
      domain: 'sessions',
      dirty,
    })
    hookHost.flush()
  }

  render()
  forces.length = 0
  // Only otto is dirty while atlas is unfinished -> otto gets force:true, atlas MUST get force:false!
  dirty = { revision: 1, profiles: new Set(['otto']) }
  render()
  const atlasEntry = forces.find(([p]) => p === 'atlas')
  const ottoEntry = forces.find(([p]) => p === 'otto')
  assert.deepEqual(ottoEntry, ['otto', true])
  assert.deepEqual(atlasEntry, ['atlas', false], `expected unfinished non-dirty atlas to get force:false, got ${JSON.stringify(atlasEntry)}`)
  aDef.resolve('a')
  bDef.resolve('b')
  await settle()
})

test('R-1f: useProfileActivity excludes event.tasks and pauses while hidden, flushing once on visible', async (t: TestContext) => {
  hookHost.cleanupAll()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: BASE_NOW })

  const render = () => {
    hookHost.reset()
    const state = sessionDirectory.useProfileActivity(['atlas', 'otto'], 'sig-r1f', true)
    hookHost.flush()
    return state
  }

  let state = render()
  assert.equal(state.revision, 0)

  // tasks:true must NOT bump activity revision.
  emit({ kind: 'refresh', profile: 'atlas', tasks: true })
  t.mock.timers.tick(1000)
  state = render()
  assert.equal(state.revision, 0, `expected tasks refresh not to bump useProfileActivity, got rev=${state.revision}`)

  // Hidden: accumulate dirty without bumping revision.
  setHidden(true)
  emit({ kind: 'refresh', profile: 'atlas' })
  emit({ kind: 'refresh', profile: 'otto' })
  t.mock.timers.tick(2000)
  state = render()
  assert.equal(state.revision, 0, `expected 0 activity revisions while hidden, got rev=${state.revision}`)

  // Visible: flush a single coalesced bump containing both atlas & otto.
  setHidden(false)
  t.mock.timers.tick(600)
  state = render()
  assert.equal(state.revision, 1, `expected 1 coalesced flush on visible, got rev=${state.revision}`)
  assert.deepEqual([...state.profiles].sort(), ['atlas', 'otto'])
})

test('R-2d & R-10b: ChatProjects paints progressively from fast projects.project_sessions, bounds multi-holder concurrency <= 3, and guards projectMembership & projectDone against provisional rows', async (t: TestContext) => {
  hookHost.cleanupAll()
  t.after(() => hookHost.cleanupAll())
  sessionReads.invalidateSessionCache()
  prefCalls.length = 0

  const projectPath = '/workspace/demo'
  const projId = 'proj-demo'
  const archiveGate = deferred<any>()
  const unreadGate = deferred<any>()
  const storedGate = deferred<any>()
  const actionCalls: any[] = []
  let activeTree = 0
  let peakTree = 0
  const multiHolders = Array.from({ length: 6 }, (_, i) => ({
    id: i === 0 ? projId : `proj-extra-${i}`,
    name: 'Demo',
    slug: 'demo',
    primary_path: projectPath,
    folders: [{ path: projectPath, is_primary: true }],
    created_at: 1,
  }))

  mockState.bots = [{ id: 'atlas', name: 'Atlas', session: 'atlas-main' }]
  mockState.prefs.projectMembership = {}
  mockState.prefs.projectDone = { [JSON.stringify([projectPath, 'atlas', 'chat-1'])]: true }

  rpcHandler = async (_profile, method, params) => {
    if (method === 'projects.list') return { projects: multiHolders }
    if (method === 'projects.project_sessions') {
      peakTree = Math.max(peakTree, ++activeTree)
      await Promise.resolve()
      try {
        return {
          project: {
            id: params.project_id,
            repos: [
              {
                groups: [
                  {
                    sessions:
                      params.project_id === projId
                        ? [{ id: 'chat-1', title: 'Fast Active Chat', last_active: BASE_NOW, message_count: 2 }]
                        : [],
                  },
                ],
              },
            ],
            hasMore: false,
          },
        }
      } finally {
        activeTree--
      }
    }
    return {}
  }

  callHandler = async (name, params) => {
    if (name === 'sessions' && params.scope === 'archived') return archiveGate.promise
    if (name === 'sessions' && params.scope === 'unread') return unreadGate.promise
    if (name === 'sessions' && params.scope === 'stored') return storedGate.promise
    if (name === 'sessions' && params.scope === 'live') return { sessions: [] }
    if (name === 'sessionAction') {
      actionCalls.push(params)
      return {}
    }
    return {}
  }

  const renderPage = () => {
    hookHost.reset()
    const tree = ChatDirectory.ChatProjects({
      bot: mockState.bots[0],
      project: projectPath,
      setProject: () => {},
      workspace: true,
      visible: true,
    })
    hookHost.flush()
    return tree
  }

  // Pump renders until projects.list + fast project_sessions resolve (while archived, stored & unread stay held!).
  let tree: any
  for (let i = 0; i < 6; i++) {
    tree = renderPage()
    await settle(12)
  }
  tree = renderPage()

  // 1) Active project chat must already be painted from fast treeTask!
  const rendered = collectText(tree)
  assert.ok(
    rendered.includes('Fast Active Chat'),
    `expected active project chat to paint progressively while archived/unread/stored are held; peakTree=${peakTree}, rendered=${rendered.slice(0, 200)}`,
  )

  // 2) CRITICAL INVARIANT: Neither projectMembership persistence nor projectDone auto-archive may fire while provisional!
  const membershipWrites = prefCalls.filter((p) => 'projectMembership' in p)
  assert.equal(
    membershipWrites.length,
    0,
    `expected 0 projectMembership writes while rows are provisional, got ${membershipWrites.length}`,
  )
  assert.equal(
    actionCalls.length,
    0,
    `expected 0 projectDone archive calls while rows are provisional, got ${actionCalls.length}`,
  )

  // 3) Multi-holder treeTask concurrency cap (R-10b): peak <= 3 across 6 holders!
  assert.ok(peakTree <= 3, `expected multi-holder treeTask peak concurrency <= 3 across 6 holders, got ${peakTree}`)

  // 4) Once authoritative stored/archive/unread data resolves, projectMembership persistence & projectDone auto-archive DO run.
  storedGate.resolve({ sessions: [], next_cursor: null })
  archiveGate.resolve({ sessions: [], next_cursor: null })
  unreadGate.resolve({ sessions: [], next_cursor: null })
  for (let i = 0; i < 4; i++) {
    await settle(12)
    tree = renderPage()
  }
  await settle(12)
  const membershipAfterAuth = prefCalls.filter((p) => 'projectMembership' in p)
  assert.ok(membershipAfterAuth.length >= 1, 'expected projectMembership write once authoritative data resolved')
  assert.ok(actionCalls.length >= 1, 'expected projectDone auto-archive once authoritative active+unread+archive data resolved')
})

test('R-2e: Projects SWR localStorage paints immediately, never overlays deleted projects, and clears on gateway removal/sign-out', async (t: TestContext) => {
  hookHost.cleanupAll()
  t.after(() => hookHost.cleanupAll())
  sessionReads.invalidateSessionCache()
  sessionReads.clearProjectsSwr()
  storageMap.clear()

  const projKeep = {
    id: 'proj-keep',
    name: 'Keep Project',
    slug: 'keep',
    primary_path: '/workspace/keep',
    folders: [{ path: '/workspace/keep', is_primary: true }],
    created_at: 1,
  }
  const projDeleted = {
    id: 'proj-deleted',
    name: 'Deleted Project',
    slug: 'deleted',
    primary_path: '/workspace/deleted',
    folders: [{ path: '/workspace/deleted', is_primary: true }],
    created_at: 2,
  }
  mockState.bots = [{ id: 'atlas', name: 'Atlas', session: 'atlas-main' }]
  mockState.prefs.projectDone = undefined

  // Pass 1: authoritative load populates gateway-scoped SWR localStorage with both projects.
  rpcHandler = async (_profile, method) => {
    if (method === 'projects.list') return { projects: [projKeep, projDeleted] }
    return {}
  }
  callHandler = async () => ({ sessions: [], next_cursor: null })
  const renderList = () => {
    hookHost.reset()
    const el = ChatDirectory.ChatProjects({
      bot: mockState.bots[0],
      project: '',
      setProject: () => {},
      workspace: true,
      visible: true,
    })
    hookHost.flush()
    return el
  }
  renderList()
  await settle(12)
  renderList()
  await settle(6)

  const gwScope = sessionReads.gatewayScope(mockState.host, mockState.gatewayTabs.id)
  assert.ok(storageMap.has(sessionReads.PROJECTS_SWR_PREFIX + gwScope), 'expected gateway-scoped Projects SWR to be stored')

  // Pass 2: cold mount (in-memory cache cleared) with projects.list held -> SWR paints both projects immediately!
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  const listGate = deferred<{ projects: any[] }>()
  rpcHandler = async (_profile, method) => {
    if (method === 'projects.list') return listGate.promise
    return {}
  }
  const swrTree = renderList()
  const swrJson = JSON.stringify(swrTree, (_k, v) => (typeof v === 'function' ? 'fn' : v))
  assert.ok(swrJson.includes('Keep Project'), 'expected SWR Keep Project to paint before projects.list resolves')
  assert.ok(swrJson.includes('Deleted Project'), 'expected SWR Deleted Project to paint before projects.list resolves')

  // Pass 3: authoritative projects.list returns ONLY projKeep -> Deleted Project must be GONE (never overlaid!).
  listGate.resolve({ projects: [projKeep] })
  await settle(12)
  const authTree = renderList()
  const authJson = JSON.stringify(authTree, (_k, v) => (typeof v === 'function' ? 'fn' : v))
  assert.ok(authJson.includes('Keep Project'), 'expected authoritative Keep Project to remain')
  assert.ok(!authJson.includes('Deleted Project'), 'expected deleted project never to be overlaid after authoritative projects.list resolves')

  // Pass 4: clearProjectsSwr removes gateway-scoped SWR cleanly (used on sign-out / gateway removal).
  sessionReads.clearProjectsSwr(gwScope)
  assert.equal(storageMap.has(sessionReads.PROJECTS_SWR_PREFIX + gwScope), false)
})

test('R-1/R-2: ChatProjects loads dynamically arriving Bot B in both chats & archivedChats (including Home & StrictMode double-invoke) without aborting Bot A', async (t: TestContext) => {
  hookHost.cleanupAll()
  t.after(() => hookHost.cleanupAll())
  sessionReads.invalidateSessionCache()
  sessionReads.clearProjectsSwr()
  storageMap.clear()

  const projectPath = '/workspace/multi'
  const ottoListGate = deferred<{ projects: any[] }>()
  const atlasStoredGate = deferred<any>()
  const atlasArchGate = deferred<any>()
  let atlasStoredCalls = 0
  let atlasArchCalls = 0
  let ottoStoredCalls = 0
  let ottoArchCalls = 0

  mockState.bots = [
    { id: 'atlas', name: 'Atlas', session: 'atlas-main' },
    { id: 'otto', name: 'Otto', session: 'otto-main' },
  ]
  mockState.prefs.projectDone = undefined

  // Case 1: Multi-bot project with staggered projects.list (atlas resolves first, otto resolves later) + StrictMode double-render.
  rpcHandler = async (profile, method, params) => {
    if (method === 'projects.list') {
      if (profile === 'atlas') {
        return {
          projects: [
            { id: 'p-atlas', name: 'Multi', slug: 'multi', primary_path: projectPath, folders: [{ path: projectPath, is_primary: true }], created_at: 1 },
          ],
        }
      }
      return ottoListGate.promise
    }
    if (method === 'projects.project_sessions') {
      return { project: { id: params.project_id, repos: [], hasMore: false } }
    }
    return {}
  }
  callHandler = async (name, params) => {
    if (name === 'sessions' && params.scope === 'stored') {
      if (params.profile === 'atlas') {
        atlasStoredCalls++
        return atlasStoredGate.promise
      }
      if (params.profile === 'otto') {
        ottoStoredCalls++
        return { sessions: [{ id: 'otto-chat', session_id: 'otto-chat', cwd: projectPath, title: 'Otto Chat', source: 'gui', message_count: 1 }], next_cursor: null }
      }
    }
    if (name === 'sessions' && params.scope === 'archived') {
      if (params.profile === 'atlas') {
        atlasArchCalls++
        return atlasArchGate.promise
      }
      if (params.profile === 'otto') {
        ottoArchCalls++
        return { sessions: [{ id: 'otto-done', session_id: 'otto-done', cwd: projectPath, title: 'Otto Done', source: 'gui', message_count: 1 }], next_cursor: null }
      }
    }
    return { sessions: [], next_cursor: null }
  }

  const renderProject = (key: string) => {
    hookHost.reset()
    ChatDirectory.ChatProjects({
      bot: mockState.bots[0],
      project: key,
      setProject: () => {},
      workspace: true,
      visible: true,
    })
    hookHost.flush()
  }

  const renderProjectStrict = (key: string) => {
    // Simulate React StrictMode double-invocation of useMemo + render before committing effects.
    hookHost.strictDoubleInvoke = true
    try {
      hookHost.reset()
      ChatDirectory.ChatProjects({
        bot: mockState.bots[0],
        project: key,
        setProject: () => {},
        workspace: true,
        visible: true,
      })
      hookHost.flush()
    } finally {
      hookHost.strictDoubleInvoke = false
    }
  }

  // Initial render: atlas projects.list resolves while otto projects.list is still pending.
  renderProject(projectPath)
  await settle(12)
  renderProject(projectPath)
  await settle(12)
  const atlasStoredBefore = atlasStoredCalls
  const atlasArchBefore = atlasArchCalls
  const ottoArchBefore = ottoArchCalls

  // Now otto's projects.list resolves under StrictMode double-render!
  ottoListGate.resolve({
    projects: [
      { id: 'p-otto', name: 'Multi', slug: 'multi', primary_path: projectPath, folders: [{ path: projectPath, is_primary: true }], created_at: 2 },
    ],
  })
  await settle(12)
  renderProjectStrict(projectPath)
  await settle(12)
  // Finish atlas so any deferred otto pass flushes cleanly.
  atlasStoredGate.resolve({ sessions: [], next_cursor: null })
  atlasArchGate.resolve({ sessions: [], next_cursor: null })
  await settle(12)
  renderProjectStrict(projectPath)
  await settle(12)
  renderProject(projectPath)
  await settle(12)

  assert.equal(atlasStoredCalls, atlasStoredBefore, `expected atlas stored not aborted/restarted on otto arrival, got ${atlasStoredCalls} vs ${atlasStoredBefore}`)
  assert.equal(atlasArchCalls, atlasArchBefore, `expected atlas archived not aborted/restarted on otto arrival, got ${atlasArchCalls} vs ${atlasArchBefore}`)
  assert.ok(ottoArchCalls > ottoArchBefore, `expected archivedChats to reload otto when otto holder arrives, got ${ottoArchCalls} vs ${ottoArchBefore}`)
  assert.ok(ottoStoredCalls >= 2, `expected chats to refresh otto with its newly arrived holder, got ${ottoStoredCalls}`)

  // Case 2: Home project where Bot B arrives with 0 projects (saved unchanged, chatProfiles grows ['atlas'] -> ['atlas','otto']).
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  sessionReads.clearProjectsSwr()
  storageMap.clear()
  const ottoHomeGate = deferred<{ projects: any[] }>()
  let homeOttoStored = 0
  let homeOttoArch = 0
  let homeAtlasStored = 0
  const homeAtlasGate = deferred<any>()

  rpcHandler = async (profile, method) => {
    if (method === 'projects.list') {
      if (profile === 'atlas') return { projects: [] }
      return ottoHomeGate.promise
    }
    return {}
  }
  callHandler = async (name, params) => {
    if (name === 'sessions' && params.scope === 'stored') {
      if (params.profile === 'atlas') {
        homeAtlasStored++
        return homeAtlasGate.promise
      }
      if (params.profile === 'otto') {
        homeOttoStored++
        return { sessions: [{ id: 'otto-home-1', session_id: 'otto-home-1', title: 'Otto Home', source: 'gui', message_count: 1 }], next_cursor: null }
      }
    }
    if (name === 'sessions' && params.scope === 'archived') {
      if (params.profile === 'otto') {
        homeOttoArch++
        return { sessions: [{ id: 'otto-home-done', session_id: 'otto-home-done', title: 'Otto Home Done', source: 'gui', message_count: 1 }], next_cursor: null }
      }
    }
    return { sessions: [], next_cursor: null }
  }

  // Render Home ('home')
  renderProject('home')
  await settle(12)
  renderProject('home')
  await settle(12)
  assert.equal(homeAtlasStored, 1)
  assert.equal(homeOttoStored, 0)
  assert.equal(homeOttoArch, 0)

  // Otto resolves with 0 projects -> chatProfiles grows ['atlas'] -> ['atlas','otto'] under StrictMode double-render!
  ottoHomeGate.resolve({ projects: [] })
  await settle(12)
  renderProjectStrict('home')
  await settle(12)
  // Resolve atlas so deferred otto pass runs cleanly.
  homeAtlasGate.resolve({ sessions: [], next_cursor: null })
  await settle(12)
  renderProjectStrict('home')
  await settle(12)
  renderProject('home')
  await settle(12)

  assert.equal(homeAtlasStored, 1, `expected Home atlas not aborted when otto arrives, got ${homeAtlasStored}`)
  assert.ok(homeOttoStored >= 1, `expected Home chats to load newly arrived otto with 0 projects, got ${homeOttoStored}`)
  assert.ok(homeOttoArch >= 1, `expected Home archivedChats to load newly arrived otto with 0 projects, got ${homeOttoArch}`)
})

test('R-3d: retainCacheBridge scopes invalidation by domain and ignores tasks:true', async () => {
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  hookHost.reset()
  const scope = sessionDirectory.useGatewayScope()
  hookHost.flush()

  const seed = () => {
    sessionReads.writeCached(scope, 'sess-key', 'sess-v1', { profile: 'atlas', domain: 'sessions' })
    sessionReads.writeCached(scope, 'proj-key', 'proj-v1', { profile: 'atlas', domain: 'projects' })
    sessionReads.writeCached(scope, 'jobs-key', 'jobs-v1', { profile: 'atlas', domain: 'jobs' })
  }

  // 1) sessions.changed ({ kind: 'refresh', profile: 'atlas' }) wipes ONLY sessions, NOT projects/jobs.
  seed()
  emit({ kind: 'refresh', profile: 'atlas' })
  assert.equal(sessionReads.readCached(scope, 'sess-key', { profile: 'atlas', domain: 'sessions' }), undefined)
  assert.equal(
    sessionReads.readCached(scope, 'proj-key', { profile: 'atlas', domain: 'projects' })?.value,
    'proj-v1',
    'sessions refresh must NOT wipe projects cache',
  )
  assert.equal(
    sessionReads.readCached(scope, 'jobs-key', { profile: 'atlas', domain: 'jobs' })?.value,
    'jobs-v1',
    'sessions refresh must NOT wipe jobs cache',
  )

  // 2) tasks.changed ({ kind: 'refresh', profile: 'atlas', tasks: true }) wipes NONE of sessions/projects/jobs.
  seed()
  emit({ kind: 'refresh', profile: 'atlas', tasks: true })
  assert.equal(
    sessionReads.readCached(scope, 'sess-key', { profile: 'atlas', domain: 'sessions' })?.value,
    'sess-v1',
    'tasks refresh must NOT wipe sessions cache',
  )
  assert.equal(
    sessionReads.readCached(scope, 'proj-key', { profile: 'atlas', domain: 'projects' })?.value,
    'proj-v1',
    'tasks refresh must NOT wipe projects cache',
  )

  // 3) projects.changed ({ kind: 'refresh', profile: 'atlas', projects: true }) wipes ONLY projects, NOT sessions!
  seed()
  emit({ kind: 'refresh', profile: 'atlas', projects: true })
  assert.equal(sessionReads.readCached(scope, 'proj-key', { profile: 'atlas', domain: 'projects' }), undefined)
  assert.equal(
    sessionReads.readCached(scope, 'sess-key', { profile: 'atlas', domain: 'sessions' })?.value,
    'sess-v1',
    'projects refresh must NOT wipe sessions cache',
  )
  hookHost.cleanupAll()
})

test('R-3e: Projects.tsx Inbox ignores non-job refreshes and pauses while hidden', async (t: TestContext) => {
  hookHost.cleanupAll()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })

  let inboxCalls = 0
  rpcHandler = async (_profile, method) => {
    if (method === 'inbox.list') {
      inboxCalls++
      return { unread_count: 0, items: [] }
    }
    return {}
  }

  const renderInbox = () => {
    hookHost.reset()
    ProjectsMod.Inbox({ bot: mockState.bots[0], leave: () => {}, go: () => {}, protect: () => {} } as any)
    hookHost.flush()
  }
  hookHost.onStateChange = () => renderInbox()

  renderInbox()
  await settle()
  assert.equal(inboxCalls, 1)

  // sessions & tasks refresh must NOT reload Inbox.
  emit({ kind: 'refresh', profile: 'atlas' })
  emit({ kind: 'refresh', profile: 'atlas', tasks: true })
  t.mock.timers.tick(2000)
  await settle()
  assert.equal(inboxCalls, 1, `expected Inbox to ignore non-job refresh, got ${inboxCalls} calls`)

  // Hidden window: jobs refresh must NOT reload while hidden, and must reload once on visible!
  setHidden(true)
  emit({ kind: 'refresh', profile: 'atlas', jobs: true })
  t.mock.timers.tick(2000)
  await settle()
  assert.equal(inboxCalls, 1, `expected Inbox not to reload while hidden, got ${inboxCalls} calls`)

  setHidden(false)
  t.mock.timers.tick(300)
  await settle()
  assert.equal(inboxCalls, 2, `expected Inbox to catch up once on visible, got ${inboxCalls} calls`)
  hookHost.cleanupAll()
})

test('R-10c: OtherSessions does NOT re-fetch live/stored sessions when activeKey changes within the same bot', async (t: TestContext) => {
  hookHost.cleanupAll()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: BASE_NOW })
  sessionReads.invalidateSessionCache()
  mockState.bots = [{ id: 'atlas', name: 'Atlas', session: 'atlas-main' }]
  mockState.key = 'atlas::s1'
  let sessionCalls = 0
  callHandler = async (name) => {
    if (name === 'sessions') {
      sessionCalls++
      return { sessions: [{ id: 's1', session_id: 's1', title: 'One', source: 'gui' }], next_cursor: null }
    }
    return {}
  }

  const renderPanel = (sid: string) => {
    mockState.key = `atlas::${sid}`
    hookHost.reset()
    // Render OtherSessions which returns <SingleBot> when choice === 'bot'.
    const el: any = OtherSessionsMod.OtherSessions({
      bot: mockState.bots[0],
      t: { profile: 'atlas', sid, requested: sid, rows: [], queued: [], prompts: [], files: [], draft: '', running: false, generation: 0 } as any,
    })
    const singleBotEl = el.props.children[1]
    singleBotEl.type(singleBotEl.props)
    hookHost.flush()
  }

  renderPanel('s1')
  await settle()
  const initialCalls = sessionCalls
  assert.ok(initialCalls >= 2, `expected initial live + stored fetch, got ${initialCalls}`)

  // Switch activeKey across 5 chats of the same bot (5ms apart) -> 0 extra session fetches!
  for (const sid of ['s2', 's3', 's4', 's5', 's6']) {
    t.mock.timers.tick(5)
    renderPanel(sid)
    await settle()
  }
  assert.equal(
    sessionCalls - initialCalls,
    0,
    `expected 0 extra sessions fetches on 5 same-bot chat switches, got ${sessionCalls - initialCalls}`,
  )
  hookHost.cleanupAll()
})

test('R-10d: BotChats useAttention bounds concurrent pendingChoice checks to <= 3 across 12 threads', async (t: TestContext) => {
  hookHost.cleanupAll()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: BASE_NOW })

  const threads: Record<string, Thread> = {}
  let startedBeforeFirstAwait = 0
  const seenThreads = new Set<number>()
  for (let i = 0; i < 12; i++) {
    const rawRows = [
      {
        id: `r-${i}`,
        role: 'tool',
        name: 'ask_to_act',
        args: JSON.stringify({ question: `Approve step ${i}?`, choices: ['Yes', 'No'] }),
        result: JSON.stringify({ ok: true }),
        text: '',
        time: BASE_NOW,
      },
    ]
    const threadObj: any = {
      profile: 'atlas',
      sid: `s-${i}`,
      queued: [],
      prompts: [],
      files: [],
      draft: '',
      running: false,
      generation: 0,
    }
    Object.defineProperty(threadObj, 'rows', {
      enumerable: true,
      get() {
        if (!seenThreads.has(i)) {
          seenThreads.add(i)
          startedBeforeFirstAwait++
        }
        return rawRows
      },
    })
    threads[`atlas::s-${i}`] = threadObj
  }
  mockState.threads = threads

  hookHost.reset()
  BotChatsMod.useAttention(undefined, true)
  hookHost.flush()
  // Trigger the 140ms debounce synchronously without draining microtasks yet.
  t.mock.timers.tick(150)
  const concurrentWave = startedBeforeFirstAwait
  await settle(30)
  assert.equal(seenThreads.size, 12, 'expected all 12 threads to be evaluated')
  assert.ok(
    concurrentWave <= 3,
    `expected useAttention initial concurrent wave <= 3 across 12 threads, got ${concurrentWave}`,
  )
  hookHost.cleanupAll()
})

test('R-9c: ChatDirectory useDayKey pauses its 60s interval while hidden and resyncs on visible', (t: TestContext) => {
  hookHost.cleanupAll()
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: BASE_NOW })

  let ticks = 0
  const origSetInterval = globalThis.setInterval
  const spy = t.mock.method(globalThis, 'setInterval', (fn: any, ms: any) =>
    origSetInterval(() => {
      ticks++
      fn()
    }, ms),
  )
  t.after(() => spy.mock.restore())

  setHidden(true)
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC' })
  hookHost.reset()
  ChatDirectory.useDayKey(fmt)
  hookHost.flush()

  t.mock.timers.tick(180_000)
  assert.equal(ticks, 0, `expected 0 useDayKey interval ticks while hidden over 180s, got ${ticks}`)

  setHidden(false)
  t.mock.timers.tick(60_000)
  assert.ok(ticks >= 1, 'expected useDayKey interval to resume after unhiding')
  hookHost.cleanupAll()
})

test('project pages reuse a Bot’s lists for a moment, while Sessions and Refresh always read them again', async (t: TestContext) => {
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  t.mock.timers.enable({ apis: ['Date'], now: BASE_NOW })
  const old = callHandler
  t.after(() => { callHandler = old; sessionReads.invalidateSessionCache() })
  let reads = 0
  callHandler = async (name) => {
    if (name === 'sessions') reads++
    return { sessions: [{ id: 'chat-' + reads, source: 'gui' }], next_cursor: null }
  }
  const project = (force = false) => sessionDirectory.fetchSessionsPage('scope-switch', 'atlas', 'stored',
    { force, reuseMs: sessionDirectory.PROJECT_SWITCH_MS })
  const first = await project()
  assert.equal((await project()).sessions[0].id, first.sessions[0].id)
  assert.equal(reads, 1, 'the next project uses the same list')
  t.mock.timers.tick(1)
  await sessionDirectory.fetchSessionsPage('scope-switch', 'atlas', 'stored')
  assert.equal(reads, 2, 'Sessions reads its list each time it opens')
  await project(true)
  assert.equal(reads, 3, 'Refresh reads again')
  sessionReads.invalidateSessionCache({ scope: 'scope-switch', profile: 'atlas', domain: 'sessions' })
  await project()
  assert.equal(reads, 4, 'a change on the gateway drops the kept list')
  t.mock.timers.tick(sessionDirectory.PROJECT_SWITCH_MS + 1)
  await project()
  assert.equal(reads, 5, 'an old list is read again')
})

test('archived chats are shared between projects, but a failed read is tried again', async (t: TestContext) => {
  sessionReads.invalidateSessionCache()
  const old = callHandler
  t.after(() => { callHandler = old; sessionReads.invalidateSessionCache() })
  let reads = 0
  let offline = true
  callHandler = async (_name, q) => {
    assert.equal(q.scope, 'archived')
    reads++
    if (offline) throw Error('offline')
    return { sessions: [{ id: 'finished', source: 'gui' }], next_cursor: null }
  }
  const read = (force = false) => sessionDirectory.fetchArchivedSessions('scope-archive', 'atlas', 32, { force })
  assert.equal((await read()).failed, true)
  offline = false
  const next = await read()
  assert.equal(next.failed, false)
  assert.deepEqual(next.rows.map((row) => row.id), ['finished'])
  const before = reads
  await read()
  assert.equal(reads, before, 'the next project uses the same list')
  await read(true)
  assert.equal(reads, before + 1, 'Refresh reads again')
})

test('idle project warmup shares a budget and paints saved previews before a cold live read', async t => {
  hookHost.cleanupAll()
  sessionReads.invalidateSessionCache()
  storageMap.clear()
  const { projectWarmer } = await import('../src/components/projectWarmup')
  const warm = projectWarmer()
  let now = Date.now() + 120_000
  t.mock.method(Date, 'now', () => now)
  const previous = { ...mockState }
  t.after(() => {
    hookHost.cleanupAll()
    Object.assign(mockState, previous)
    storageMap.clear()
    setHidden(false)
  })
  setHidden(false)
  mockState.bots = [{ id: 'atlas', name: 'Atlas', session: 'atlas-main' }]
  mockState.threads = {}
  mockState.status = 'online'
  mockState.prefs = { ...mockState.prefs, sessionPrefs: { favoriteProjects: ['/workspace/book'] }, projectMembership: {} }
  const scope = sessionReads.gatewayScope(mockState.host, mockState.gatewayTabs.id)
  const projects = ['other', 'book'].map(id => ({ id, slug: id, name: id, primary_path: '/workspace/' + id, created_at: 1 }))
  sessionDirectory.writeProjectsSwr(scope, 'atlas', { projects })
  const gate = deferred<any>()
  const calls: any[] = []
  rpcHandler = async (profile, method, params) => {
    calls.push([profile, method, params])
    return gate.promise
  }
  mockState.threads = { chat: { running: true } }
  await warm()
  mockState.threads = {}
  setHidden(true)
  await warm()
  assert.equal(calls.length, 0)
  setHidden(false)
  const pending = warm()
  now += 120_000
  await warm()
  assert.deepEqual(calls, [['atlas', 'projects.project_sessions', { project_id: 'book', limit: 32 }]])
  gate.resolve({ project: { id: 'book', hasMore: true, nextCursor: 'more', previewSessions: [
    { id: 'chat', title: 'Warm preview', message_count: 3, last_active: now, messages: ['excluded payload'] },
  ] } })
  await pending
  now += 4 * 60_000
  await warm()
  assert.equal(calls.length, 1, 'slow responses should cool down all background reads')
  assert.ok(![...storageMap.values()].join('').includes('excluded payload'))
  assert.deepEqual(sessionDirectory.projectSnapshots('other'), [])
  sessionReads.invalidateSessionCache()
  const live = deferred<any>()
  rpcHandler = async () => live.promise
  callHandler = async () => ({ sessions: [] })
  hookHost.reset()
  const tree = ChatDirectory.ChatProjects({
    bot: mockState.bots[0], project: '/workspace/book', setProject: () => {}, workspace: true,
  })
  assert.ok(collectText(tree).includes('Warm preview'))
  assert.deepEqual(mockState.prefs.projectMembership, {})
  sessionDirectory.writeProjectsSwr(scope, 'atlas', { projects: [projects[0]] })
  assert.deepEqual(sessionDirectory.projectSnapshots(scope), [])
})

test('idle refresh rotates past five favorites and the preview cap without extra reads', async t => {
  sessionReads.invalidateSessionCache()
  storageMap.clear()
  const { projectWarmer } = await import('../src/components/projectWarmup')
  const warm = projectWarmer()
  const previous = { ...mockState }
  let now = Date.now() + 120_000
  t.mock.method(Date, 'now', () => now)
  t.after(() => {
    Object.assign(mockState, previous)
    storageMap.clear()
  })
  const projects = Array.from({ length: 13 }, (_, i) => ({
    id: 'p' + i, name: 'Project ' + i, slug: 'p' + i, created_at: 1, archived: i === 12,
  }))
  mockState.bots = [{ id: 'atlas' }, { id: 'ivy' }]
  mockState.threads = {}
  mockState.status = 'online'
  const favoriteProjects = projects.slice(1, 7).map(p => 'id:atlas/' + p.id)
  mockState.prefs = { ...mockState.prefs, sessionPrefs: { favoriteProjects } }
  const scope = sessionReads.gatewayScope(mockState.host, mockState.gatewayTabs.id)
  sessionDirectory.writeProjectsSwr(scope, 'atlas', { projects })
  const calls: string[] = []
  rpcHandler = async (profile, method, params) => {
    calls.push(profile + '/' + (params.project_id ?? method))
    if (method === 'projects.list') return { projects: [projects[0]] }
    return { project: { id: params.project_id, previewSessions: [] } }
  }
  for (let i = 0; i < 27; i++) {
    await warm()
    await warm()
    assert.equal(calls.length, i + 1)
    now += 60_000
  }
  assert.equal(calls[0], 'atlas/p1')
  assert.equal(calls.filter(c => c === 'ivy/projects.list').length, 1)
  for (const id of [...projects.slice(0, 12).map(p => 'atlas/' + p.id), 'ivy/p0'])
    assert.equal(calls.filter(c => c === id).length, 2, id)
  assert.equal(sessionDirectory.projectSnapshots(scope).length, sessionDirectory.PROJECT_SNAPSHOT_LIMIT)
})
