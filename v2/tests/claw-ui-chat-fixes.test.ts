import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { unsupported } from '../src/components/activityReads'
import { canOpenAgent } from '../src/shared/availability'
import { gatewayScope } from '../src/sessionReads'
import { renamePreferences } from '../src/shared/profileRename'
import type { HostInfo, Thread } from '../src/shared/types'

// Lightweight browser globals so renderer modules can be exercised directly in Node.
const memoryStorage = new Map<string, string>()
const fakeStorage = {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => void memoryStorage.clear(),
  key: (i: number) => [...memoryStorage.keys()][i] ?? null,
  get length() {
    return memoryStorage.size
  },
}
const mockState = {
  active: 'otto',
  key: 'otto::agent:otto:main',
  modal: undefined as string | undefined,
  status: 'online' as 'online' | 'offline' | 'connecting',
  host: {
    engine: 'openclaw',
    gatewayId: 'tail1234-a',
    platform: 'darwin',
    readOnly: false,
    attachmentLimitMB: 25,
    hardware: '',
    startupHardware: '',
    name: 'Studio',
    clawCatalogs: { tools: ['sessionWorkspace'] },
  } as unknown as HostInfo,
  gatewayTabs: { id: 'tab-1' },
  bots: [{ id: 'otto', name: 'Otto' }, { id: 'herald', name: 'Herald' }] as any[],
  threads: {} as Record<string, Thread>,
  sideRequest: undefined as any,
  prefs: {
    sessionPrefs: { colors: {} as Record<string, number> },
    favorites: {},
    replyLinks: {},
    appearance: {},
    pinned: [],
    rowOrder: [],
    muted: [],
    unread: [],
    muteUntil: {},
    seen: {},
    readMarks: {},
    inboxAlerts: {},
    botChats: {},
    voices: {},
    hiddenArtifacts: [],
    quickBoard: { tiles: [] },
    last: 'otto::',
  } as any,
}
let storeNav = 0
const calls: Record<string, unknown[][]> = {
  setDraft: [],
  update: [],
  toast: [],
  newChat: [],
  modal: [],
  interrupt: [],
  openAgent: [],
  sessions: [],
  sessionAction: [],
  setSideUnread: [],
  clawSide: [],
  browser: [],
  pick: [],
  set: [],
}
const resetCalls = () => {
  for (const k of Object.keys(calls)) calls[k] = []
}
let sessionsImpl: (params: any) => Promise<any> = async () => ({ sessions: [], next_cursor: null })
let sessionActionImpl: (params: any) => Promise<any> = async () => ({})
let clawSideImpl: (params: any) => Promise<any> = async () => ({
  turns: [],
  revision: 'r1',
  canAsk: true,
  canClear: false,
})
let pickImpl: (params: any) => Promise<any[]> = async () => []
let rafQueue = new Map<number, () => void>()
let nextRafId = 1
let deferRaf = false
const deferred = <T,>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

Object.assign(globalThis, {
  localStorage: fakeStorage,
  document: { activeElement: null, getElementById: () => null },
  requestAnimationFrame: (fn: () => void) => {
    if (!deferRaf) {
      fn()
      return 0
    }
    const id = nextRafId++
    rafQueue.set(id, fn)
    return id
  },
  cancelAnimationFrame: (id: number) => {
    rafQueue.delete(id)
  },
  window: {
    hq: {
      call: (name: string, params: any) => {
        if (name === 'browser') {
          calls.browser.push([params])
          return Promise.resolve({})
        }
        if (name === 'sessions') {
          calls.sessions.push([params])
          return sessionsImpl(params)
        }
        if (name === 'sessionAction') {
          calls.sessionAction.push([params])
          return sessionActionImpl(params)
        }
        if (name === 'clawSide') {
          calls.clawSide.push([params])
          return clawSideImpl(params)
        }
        if (name === 'pick') {
          calls.pick.push([params])
          return pickImpl(params)
        }
        return Promise.resolve({})
      },
      listen: () => () => {},
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  },
})

function stubStableGatewayScope(host?: HostInfo, tab?: string) {
  return JSON.stringify([
    tab,
    host?.gatewayId,
    host?.engine,
    host?.favoriteAccountDigest,
    host?.account?.provider,
    host?.account?.user,
  ])
}
function stubCanEditDraft(host?: HostInfo, thread?: Pick<Thread, 'readonly'>) {
  return !host?.readOnly && !thread?.readonly
}

// Tiny deterministic hook runtime so tests can render real Composer & useChatMenu callbacks.
const hookHost = {
  slots: [] as any[],
  cursor: 0,
  effects: [] as { fn: () => void | (() => void); deps?: unknown[]; cleanup?: () => void }[],
  reset() {
    this.cursor = 0
    this.effects = []
  },
  cleanupAll() {
    for (const s of this.slots) if (s?.cleanup) s.cleanup()
    this.slots = []
    this.cursor = 0
    this.effects = []
  },
  flush() {
    for (const e of this.effects) {
      e.cleanup?.()
      const next = e.fn()
      e.cleanup = typeof next === 'function' ? next : undefined
    }
    this.effects = []
  },
  useState(init: any) {
    const i = this.cursor++
    if (!(i in this.slots)) this.slots[i] = typeof init === 'function' ? init() : init
    const setState = (val: any) => {
      this.slots[i] = typeof val === 'function' ? val(this.slots[i]) : val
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
}

const virtualModules = new Map<string, string>([
  [
    'virtual:store',
    `
    export const useHQ = (sel) => sel(globalThis.__mockStore.state)
    export const get = () => globalThis.__mockStore.state
    export const setSideUnread = (...args) => globalThis.__mockStore.calls.setSideUnread.push(args)
    export const navigationGeneration = () => globalThis.__mockStore.getNav()
    export const bumpNavigation = () => globalThis.__mockStore.bumpNav()
    export const set = (patch) => {
      const next = typeof patch === 'function' ? patch(globalThis.__mockStore.state) : patch
      globalThis.__mockStore.calls.set.push([next])
      Object.assign(globalThis.__mockStore.state, next)
    }
    export const update = (key, patch) => {
      globalThis.__mockStore.calls.update.push([key, patch])
      const s = globalThis.__mockStore.state
      const t = s.threads[key]
      if (!t || !globalThis.__mockStore.canEditDraft(s.host, t)) return
      s.threads[key] = typeof patch === 'function' ? patch(t) : { ...t, ...patch }
    }
    export const setDraft = (text, key) => {
      globalThis.__mockStore.calls.setDraft.push([text, key])
      const s = globalThis.__mockStore.state
      const t = s.threads[key]
      if (t && globalThis.__mockStore.canEditDraft(s.host, t)) t.draft = text
    }
    export const toast = (msg) => globalThis.__mockStore.calls.toast.push([msg])
    export const newChat = () => globalThis.__mockStore.calls.newChat.push([])
    export const modal = (name) => globalThis.__mockStore.calls.modal.push([name])
    export const interrupt = (key) => globalThis.__mockStore.calls.interrupt.push([key])
    export const openAgent = (page, query, profile) => globalThis.__mockStore.calls.openAgent.push([page, query, profile])
    export const openBotInfo = () => set({ manage: true, sidebarOpen: false, floatInfo: false })
    export const loadChat = async () => {}
    export const read = async () => {}
    export const sendQueued = async () => true
    export const keepUnsent = () => {}
    export const restoreSend = () => {}
    export const pref = (patch) => Object.assign(globalThis.__mockStore.state.prefs, patch)
    export const selectBot = async () => {}
    export const navigate = () => {}
    export const openWebLink = () => {}
    export const startDraft = () => {}
    export const showFile = () => {}
    export const openReply = () => {}
    export const addFiles = async () => {}
    export const chooseFiles = async () => {}
    export const findInChat = () => {}
    export const send = async () => {}
    export const sendTyped = async () => {}
    export const sendMode = () => 'queue'
    export const openSide = () => {}
    export const hasUnread = () => false
    export const markSeen = () => {}
    export const markUnread = () => {}
    export const current = () => globalThis.__mockStore.state.threads[globalThis.__mockStore.state.key]
    export const closeBrowser = () => {}
    export const openOutside = () => {}
    export const stableGatewayScope = (host, tab) => globalThis.__mockStore.stableGatewayScope(host, tab)
    export const canEditDraft = (host, thread) => globalThis.__mockStore.canEditDraft(host, thread)
    export const consumeSideQuestion = (expected) => {
      const s = globalThis.__mockStore.state
      const r = s.sideRequest
      if (!r || !r.question || s.modal !== 'sideChat') return undefined
      if (r.key !== expected.key || r.profile !== expected.profile || r.sid !== expected.sid) return undefined
      const current = globalThis.__mockStore.stableGatewayScope(s.host, s.gatewayTabs?.id)
      if (expected.scope !== undefined && expected.scope !== current) return undefined
      if (r.scope !== undefined && r.scope !== current) return undefined
      const out = { question: r.question, selection: r.selection }
      s.sideRequest = { ...r, question: undefined }
      return out
    }
    export const addLink = (url, key) => {
      const s = globalThis.__mockStore.state
      const t = s.threads[key]
      if (!t || !globalThis.__mockStore.canEditDraft(s.host, t)) return false
      t.links = [...(t.links ?? []), url]
      return true
    }
    `,
  ],
  [
    'virtual:react',
    `
    export const Fragment = Symbol.for('react.fragment')
    export const memo = (fn) => fn
    export const Suspense = Symbol.for('react.suspense')
    export const lazy = (load) => ({ load })
    export const useState = (init) => globalThis.__hookHost.useState(init)
    export const useRef = (init) => globalThis.__hookHost.useRef(init)
    export const useMemo = (fn, deps) => globalThis.__hookHost.useMemo(fn, deps)
    export const useCallback = (fn, deps) => globalThis.__hookHost.useMemo(() => fn, deps)
    export const useEffect = (fn, deps) => globalThis.__hookHost.useEffect(fn, deps)
    export const useLayoutEffect = (fn, deps) => globalThis.__hookHost.useEffect(fn, deps)
    export const useEffectEvent = (fn) => fn
    export const useImperativeHandle = () => {}
    export const useId = () => 'id'
    export const useSyncExternalStore = (_sub, snap) => snap()
    export const useDebugValue = () => {}
    export const createContext = (value) => ({ Provider: () => null, Consumer: () => null, _currentValue: value })
    export const useContext = (ctx) => ctx?._currentValue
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
  ['virtual:shallow', 'export const useShallow = (fn) => fn;'],
  [
    'virtual:react-dom',
    `
    export const flushSync = (fn) => fn()
    export const createPortal = (children) => children
    `,
  ],
  [
    'virtual:stubs',
    `
    export const colors = ["Red","Orange","Yellow","Lime","Green","Mint","Teal","Sky","Blue","Purple","Magenta","Pink"]
    export const ColorDot = () => null
    export const ProjectLook = () => null
    export const saveView = () => {}
    export const Share = function Share() { return null }
    export const botMuteActions = () => []
    export const RenameChat = function RenameChat() { return null }
    export const MoveProject = function MoveProject() { return null }
    export const useSavedProjects = () => ({ all: [], projects: [], find: () => 'home' })
    export const Dialog = function Dialog() { return null }
    export const Section = () => null
    export const Row = () => null
    export const useResource = () => ({})
    export const Feedback = () => null
    export const anchor = (e) => ({ x: 0, y: 0, trigger: e?.currentTarget })
    export const keyboardContext = () => {}
    export const TalkMenu = () => null
    export const copy = async () => {}
    export const Menu = function Menu() { return null }
    export const menuGroups = (...g) => g.flat()
    export const Button = function Button() { return null }
    export const Spinner = () => null
    export const AddLink = function AddLink() { return null }
    export const DraftLink = function DraftLink() { return null }
    export const useDraftSize = () => ({ expanded: false, offer: false, grip: null, toggle: () => {} })
    export const FileChip = function FileChip() { return null }
    export const formatBytes = () => "1 B"
    export const ThreadRoute = () => null
    export const Prompt = () => null
    export const Queue = () => null
    export const LateAnswer = () => null
    export const GroupDecisions = () => null
    export const useMentions = () => ({ visible: false, keyDown: () => false, preview: () => undefined, aria: {}, list: null, dialog: null })
    export const useHermesCommands = () => ({ keyDown: () => false, aria: {}, list: null })
    export const PhoneChip = () => null
    export const openPhone = () => {}
    export const GBrainAsk = () => null
    export const privateBrainChat = () => false
    export const SessionProject = () => null
    export const ProviderMark = () => null
    export const NoteReader = () => null
    export const TablePreview = () => null
    export const WorkbookPreview = () => null
    export const PhotoMarkup = () => null
    export const MediaPlayer = () => null
    export const releasePreview = () => {}
    export const inspectAttachment = async () => ({ type: "text", data: "" })
    export const PinControl = () => null
    export const HideArtifact = () => null
    export const GeneratedPage = () => null
    export const DetachButton = () => null
    export const useUtilityEdits = () => {}
    export const VaultEditor = () => null
    export const OnePassword = () => null
    export const BrowserFind = () => null
    `,
  ],
])

;(globalThis as any).__mockStore = {
  state: mockState,
  calls,
  getNav: () => storeNav,
  bumpNav: () => ++storeNav,
  stableGatewayScope: stubStableGatewayScope,
  canEditDraft: stubCanEditDraft,
}
;(globalThis as any).__hookHost = hookHost

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css') || specifier.includes('?url')) return { url: 'virtual:empty', shortCircuit: true }
    if (specifier === 'react') return { url: 'virtual:react', shortCircuit: true }
    if (specifier === 'react-dom') return { url: 'virtual:react-dom', shortCircuit: true }
    if (specifier === 'react/jsx-runtime' || specifier === 'react/jsx-dev-runtime') {
      return { url: 'virtual:jsx', shortCircuit: true }
    }
    if (specifier === 'zustand/react/shallow') {
      return { url: 'virtual:shallow', shortCircuit: true }
    }
    if ((specifier === '../store' || specifier === './store') && context.parentURL?.includes('/v2/src/')) {
      return { url: 'virtual:store', shortCircuit: true }
    }
    if (
      context.parentURL?.includes('/v2/src/components/') &&
      [
        './SessionMarks', './SessionView', './Details', './ui', './BotMute', './RenameChat', './MoveProject', './SavedProjects',
        './DraftTools', './Message', './Threads', './Prompts', './LateAnswer', './RoomInfo', './ComposerReferences',
        './HermesCommands', './PhoneCall', './PhoneControls', './GBrainChat', './SessionStart',
        './ProviderMark', './NoteReader', './TablePreview', './PhotoMarkup', './MediaPlayer',
        './inspectAttachment', './ArtifactPins', './GeneratedPage', '../utilityWindows',
        './agent/Vault', './agent/OnePassword', './BrowserFind', './LiveVoicePicker',
      ].includes(specifier)
    ) {
      return { url: 'virtual:stubs', shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = virtualModules.get(url)
    if (source !== undefined) return { format: 'module', source, shortCircuit: true }
    return nextLoad(url, context)
  },
})

const { classifyClawCommand, runClawCommand } = await import('../src/components/ClawCommands')
const { SideChat, consumeSideRequestQuestion } = await import('../src/components/SideChat')
const { usePages } = await import('../src/browser')
const { BrowserPane } = await import('../src/components/BrowserPane')
const { fileViewerNotice } = await import('../src/components/FileViewer')
const { Composer } = await import('../src/components/Composer')
const { dirtyRefreshTargets, mergeProfilePage, useProfileResults } = await import('../src/components/sessionDirectory')
const { sessionColorKey, isLegacyColorUnambiguous, resolveSessionColorKey, useChatMenu } = await import(
  '../src/components/SessionMenu'
)
const { changeSession, currentNavigationGeneration, markAllRead, nextNavigationGeneration } = await import(
  '../src/sessionActions'
)
const { useSessionChanges } = await import('../src/sessionChanges')

function collectNodes(node: any, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, out)
    return out
  }
  out.push(node)
  if (node.props?.children !== undefined) collectNodes(node.props.children, out)
  return out
}

const makeThread = (overrides: Partial<Thread> = {}): Thread => ({
  profile: 'otto',
  sid: 'agent:otto:main',
  rows: [],
  draft: 'hello',
  files: [],
  links: [],
  prompts: [],
  queued: [],
  loading: false,
  running: false,
  submitting: false,
  ...overrides,
} as Thread)

test('H-20: unsupported() stops OpenClaw unavailable chat actions and ignores transient errors', () => {
  assert.equal(unsupported(new Error('This action isn’t available for this OpenClaw chat.')), true)
  assert.equal(unsupported(new Error("This action isn't available for this OpenClaw chat.")), true)
  assert.equal(unsupported(new Error('This action is not supported for this OpenClaw chat.')), true)
  assert.equal(unsupported(new Error('Method not found (-32601)')), true)
  assert.equal(unsupported(new Error('Connection timed out')), false)
  assert.equal(unsupported(new Error('OpenClaw is limiting requests.')), false)
})

test('H-21 & M-45: classifyClawCommand & runClawCommand handle whitespace, newlines, casing, extra args, paths, attachments, and sessionWorkspace availability', () => {
  resetCalls()
  mockState.key = 'otto::agent:otto:main'
  mockState.host = {
    engine: 'openclaw',
    gatewayId: 'tail1234-a',
    platform: 'darwin',
    readOnly: false,
    clawCatalogs: { tools: ['sessionWorkspace'] },
  } as unknown as HostInfo
  const owner = gatewayScope(mockState.host, mockState.gatewayTabs.id)
  const expandCalls: string[] = []
  let showCalls = 0
  const baseOpts = {
    enabled: true,
    hasAttachments: false,
    key: mockState.key,
    owner,
    t: { sid: 'agent:otto:main', profile: 'otto', running: false },
    expand: (v: string) => expandCalls.push(v),
    show: () => void showCalls++,
  }

  assert.equal(classifyClawCommand('/Users/me/file.txt'), undefined)
  assert.equal(classifyClawCommand('  /Users/me/notes.txt please review'), undefined)

  const resetNl = classifyClawCommand('/reset\n')
  assert.deepEqual(resetNl, { word: '/reset', arg: '', isLocal: true, hasUnexpectedArg: false })
  assert.equal(runClawCommand(resetNl, baseOpts), true)
  assert.deepEqual(calls.setDraft, [['', mockState.key]])
  assert.deepEqual(calls.openAgent, [['system', 'sessionWorkspace/agent:otto:main', 'otto']])

  resetCalls()
  mockState.host = { ...mockState.host, clawCatalogs: { tools: ['sessions'] } } as unknown as HostInfo
  const ownerNoWs = gatewayScope(mockState.host, mockState.gatewayTabs.id)
  assert.equal(runClawCommand(resetNl, { ...baseOpts, owner: ownerNoWs }), true)
  assert.equal(calls.setDraft.length, 0)
  assert.equal(calls.openAgent.length, 0)
  assert.match(String(calls.toast[0]?.[0]), /Session workspace/)

  resetCalls()
  const newCmd = classifyClawCommand('  /NEW')
  assert.deepEqual(newCmd, { word: '/new', arg: '', isLocal: true, hasUnexpectedArg: false })
  assert.equal(runClawCommand(newCmd, { ...baseOpts, owner: ownerNoWs }), true)
  assert.deepEqual(calls.setDraft, [['', mockState.key]])
  assert.equal(calls.newChat.length, 1)

  resetCalls()
  const clearExtra = classifyClawCommand('/clear unexpected')
  assert.deepEqual(clearExtra, { word: '/clear', arg: 'unexpected', isLocal: true, hasUnexpectedArg: true })
  assert.equal(runClawCommand(clearExtra, { ...baseOpts, owner: ownerNoWs }), true)
  assert.equal(calls.setDraft.length, 0)
  assert.equal(calls.openAgent.length, 0)
  assert.match(String(calls.toast[0]?.[0]), /doesn’t take arguments/)

  resetCalls()
  expandCalls.length = 0
  assert.equal(runClawCommand(newCmd, { ...baseOpts, owner: ownerNoWs, hasAttachments: true }), true)
  assert.deepEqual(expandCalls, [''])
  assert.equal(calls.setDraft.length, 0)
  assert.equal(calls.newChat.length, 0)
  assert.match(String(calls.toast[0]?.[0]), /attachments/)

  resetCalls()
  assert.equal(runClawCommand(newCmd, { ...baseOpts, owner: 'wrong-gateway-scope' }), false)
  assert.equal(calls.newChat.length, 0)

  showCalls = 0
  assert.equal(runClawCommand(classifyClawCommand(' /HELP '), { ...baseOpts, owner: ownerNoWs }), true)
  assert.equal(showCalls, 1)
})

test('H-22 & M-58: real SideChat manual submit clears pending question so permission recovery and remount never replay', async () => {
  hookHost.cleanupAll()
  resetCalls()
  const hostRw = { engine: 'openclaw', gatewayId: 'tail1234-a', platform: 'darwin', readOnly: false } as HostInfo
  const hostRo = { engine: 'openclaw', gatewayId: 'tail1234-a', platform: 'darwin', readOnly: true } as HostInfo
  const hostOther = { engine: 'openclaw', gatewayId: 'tail1234-b', platform: 'darwin', readOnly: false } as HostInfo
  const scopeA = stubStableGatewayScope(hostRw, 'tab-1')
  assert.equal(scopeA, stubStableGatewayScope(hostRo, 'tab-1'))
  assert.notEqual(scopeA, stubStableGatewayScope(hostOther, 'tab-1'))

  const thread = makeThread({ sid: 'agent:otto:main', draft: '', readonly: undefined })
  mockState.modal = 'sideChat'
  mockState.key = 'otto::agent:otto:main'
  mockState.status = 'online'
  mockState.threads = { [mockState.key]: thread }

  // Wrong originating gateway scope is refused without clearing question.
  mockState.host = hostOther
  mockState.sideRequest = { key: mockState.key, profile: 'otto', sid: 'agent:otto:main', scope: scopeA, question: 'Check draft' }
  assert.equal(consumeSideRequestQuestion(stubStableGatewayScope(hostOther, 'tab-1'), true), undefined)
  assert.equal(mockState.sideRequest.question, 'Check draft')

  // Open real SideChat while read-only: history loads without auto-ask.
  clawSideImpl = async () => ({ turns: [], revision: 'r1', canAsk: true, canClear: false })
  mockState.host = hostRo
  hookHost.reset()
  SideChat({ t: thread })
  hookHost.flush()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(calls.clawSide.map((c) => (c[0] as any).action), ['history'])
  assert.equal(mockState.sideRequest.question, 'Check draft')

  // Restore writable and trigger the actual Ask button handler in SideChat.
  mockState.host = hostRw
  hookHost.reset()
  const rendered = SideChat({ t: thread })
  const footerNodes = collectNodes((rendered as any).props.footer)
  const askButton = footerNodes.find((n) => n.type === 'button' && n.props?.children === 'Ask')
  assert.ok(askButton)
  askButton.props.onClick()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(calls.clawSide.map((c) => (c[0] as any).action), ['history', 'ask'])
  assert.equal(mockState.sideRequest.question, undefined)

  // Remount after manual submit (simulating permission flip + remount): must NOT replay ask.
  calls.clawSide = []
  hookHost.cleanupAll()
  hookHost.reset()
  SideChat({ t: thread })
  hookHost.flush()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(calls.clawSide.map((c) => (c[0] as any).action), ['history'])
})

test('M-59: fileViewerNotice distinguishes image attachment eligibility from question eligibility and reports exact blocker', () => {
  // Image with roomFile: canDraft is true (enabled "Add copy to draft"), canAsk is false -> NO warning!
  assert.equal(
    fileViewerNotice({ isImage: true, canDraft: true, canAsk: false, draftChanged: true, roomBlocked: true }),
    undefined,
  )
  // Unchanged draft -> NO warning.
  assert.equal(
    fileViewerNotice({ isImage: false, canDraft: false, canAsk: false, draftChanged: false, readOnly: true }),
    undefined,
  )
  assert.match(
    fileViewerNotice({ isImage: false, canDraft: false, canAsk: false, draftChanged: true, readOnly: true })!,
    /read-only/,
  )
  assert.match(
    fileViewerNotice({ isImage: false, canDraft: false, canAsk: false, draftChanged: true, archived: true })!,
    /archived/,
  )
  assert.match(
    fileViewerNotice({ isImage: false, canDraft: false, canAsk: false, draftChanged: true, busy: true })!,
    /finish/,
  )
  assert.match(
    fileViewerNotice({ isImage: false, canDraft: false, canAsk: false, draftChanged: true, hasLink: true })!,
    /links/,
  )
  assert.match(
    fileViewerNotice({ isImage: false, canDraft: false, canAsk: false, draftChanged: true, roomBlocked: true })!,
    /cannot be added/,
  )
})

test('M-63: changeSession blocks local marks, thread mutations, and undo state on both gateway switch and navigation change', async () => {
  fakeStorage.clear()
  resetCalls()
  useSessionChanges.setState({ pending: [], busy: [], restore: undefined, version: 0, localRevision: 0 })
  mockState.status = 'online'
  mockState.host = { engine: 'openclaw', gatewayId: 'tail1234-a', platform: 'darwin', readOnly: false } as HostInfo
  mockState.key = 'otto::agent:otto:main'
  mockState.bots = [{ id: 'otto', name: 'Otto' }]
  mockState.threads = { 'otto::agent:otto:s1': makeThread({ sid: 'agent:otto:s1', draft: '', unread: true } as any) }
  const row = { id: 'agent:otto:s1', session_id: 'agent:otto:s1', title: 'Draft', unread: true, message_count: 1 } as any
  const scopeA = gatewayScope(mockState.host, mockState.gatewayTabs.id)

  // 1) Gateway switches mid-flight -> NO mark or thread mutation.
  const d1 = deferred<any>()
  sessionActionImpl = () => d1.promise
  const nav1 = nextNavigationGeneration()
  const p1 = changeSession('otto', row, 'read', { scope: scopeA, navigation: nav1 })
  mockState.host = { ...mockState.host, gatewayId: 'tail1234-b' } as HostInfo
  d1.resolve({})
  assert.equal(await p1, false)
  assert.equal(mockState.threads['otto::agent:otto:s1'].unread, true)
  assert.equal(fakeStorage.getItem('hq.session-index.otto'), null)

  // 2) Store view/page navigation bumps generation mid-flight -> NO mark, NO thread mutation!
  mockState.host = { ...mockState.host, gatewayId: 'tail1234-a' } as HostInfo
  const d2 = deferred<any>()
  sessionActionImpl = () => d2.promise
  const nav2 = nextNavigationGeneration()
  const p2 = changeSession('otto', row, 'read', { scope: scopeA, navigation: nav2 })
  storeNav++ // simulates opening Tasks / switching page in store.ts
  d2.resolve({})
  assert.equal(await p2, false)
  assert.equal(currentNavigationGeneration(), nav2 + 1)
  assert.equal(mockState.threads['otto::agent:otto:s1'].unread, true)
  assert.equal(fakeStorage.getItem('hq.session-index.otto'), null)

  // 3) Archive with mid-flight navigation bump -> NO thread removal, NO undo restore toast state!
  const archivedRow = { ...row, unread: false }
  const d3 = deferred<any>()
  sessionActionImpl = () => d3.promise
  const nav3 = nextNavigationGeneration()
  const p3 = changeSession('otto', archivedRow, 'archive', { scope: scopeA, navigation: nav3 })
  storeNav++
  d3.resolve({})
  assert.equal(await p3, false)
  assert.ok(mockState.threads['otto::agent:otto:s1'])
  assert.equal(useSessionChanges.getState().restore, undefined)

  assert.deepEqual(calls.setSideUnread, [])

  // 4) Same gateway and same navigation generation -> mutates mark/thread and returns true.
  const d4 = deferred<any>()
  sessionActionImpl = () => d4.promise
  const nav4 = nextNavigationGeneration()
  const p4 = changeSession('otto', row, 'read', { scope: scopeA, navigation: nav4 })
  d4.resolve({})
  assert.equal(await p4, true)
  assert.deepEqual(calls.setSideUnread, [['otto', row.id]])
  assert.equal(mockState.threads['otto::agent:otto:s1'].unread, false)
})

test('L-36: colors use exact tuple, migrate on rename, and count hidden bots when checking unambiguous legacy fallback', () => {
  const clawA = { engine: 'openclaw', gatewayId: 'tail1234-a', platform: 'darwin' } as HostInfo
  const clawB = { engine: 'openclaw', gatewayId: 'tail1234-b', platform: 'darwin' } as HostInfo
  const hermesLocal = { gatewayId: undefined, platform: 'darwin' } as HostInfo
  const hermesRemote = { gatewayId: 'gw-1', platform: 'darwin' } as HostInfo

  assert.equal(sessionColorKey('otto', 'agent:otto:main', clawA), 'claw:tail1234-a:otto:agent:otto:main')
  assert.equal(sessionColorKey('otto', 'agent:otto:main', clawB), 'claw:tail1234-b:otto:agent:otto:main')
  assert.equal(sessionColorKey('herald', 's1', hermesLocal), 'hermes:local:herald:s1')
  assert.equal(sessionColorKey('herald', 's1', hermesRemote), 'hermes:gw-1:herald:s1')

  // All bots (including hidden profiles) count against legacy fallback ambiguity.
  mockState.host = hermesLocal
  mockState.bots = [{ id: 'herald', name: 'Herald' }, { id: 'wren', name: 'Wren', hidden: true }]
  assert.equal(isLegacyColorUnambiguous(hermesLocal, mockState.bots.length), false)
  assert.equal(isLegacyColorUnambiguous(hermesLocal, 1), true)
  assert.equal(isLegacyColorUnambiguous(clawA, 1), false)

  const legacyColors = { s1: 3 }
  assert.equal(resolveSessionColorKey(legacyColors, 'herald', 's1', hermesLocal, false), 'hermes:local:herald:s1')
  assert.equal(resolveSessionColorKey(legacyColors, 'herald', 's1', hermesLocal, true), 's1')

  const renamed = renamePreferences(
    {
      ...mockState.prefs,
      sessionPrefs: {
        colors: {
          'claw:tail1234-a:otto:agent:otto:main': 4,
          'claw:tail1234-b:otto:agent:otto:main': 7,
        },
      },
    },
    'otto',
    'ivy',
    'tail1234-a',
  )
  assert.deepEqual(renamed.sessionPrefs.colors, {
    'claw:tail1234-a:ivy:agent:otto:main': 4,
    'claw:tail1234-b:otto:agent:otto:main': 7,
  })
})

test('M-63 (markAllRead): pagination and write loop abort on navigation change before sending next read or mutating marks', async () => {
  fakeStorage.clear()
  resetCalls()
  mockState.status = 'online'
  mockState.host = { gatewayId: 'gw-1', platform: 'darwin', readOnly: false } as HostInfo
  mockState.key = 'herald::main'
  mockState.bots = [{ id: 'herald', name: 'Herald', session: 'main' }]
  const row1 = { id: 's1', session_id: 's1', title: 'One', unread: true, message_count: 1 } as any
  const row2 = { id: 's2', session_id: 's2', title: 'Two', unread: true, message_count: 1 } as any
  mockState.threads = {
    'herald::s1': makeThread({ profile: 'herald', sid: 's1', unread: true } as any),
    'herald::s2': makeThread({ profile: 'herald', sid: 's2', unread: true } as any),
  }

  // 1) Navigation changes while fetching paginated unread list -> stops before next page or any write.
  const pageDef = deferred<any>()
  sessionsImpl = () => pageDef.promise
  const pPage = markAllRead('herald', [row1], 'cursor-1')
  storeNav++
  pageDef.resolve({ sessions: [row2], next_cursor: 'cursor-2' })
  await pPage
  assert.equal(calls.sessions.length, 1)
  assert.equal(calls.sessionAction.length, 0)
  assert.equal(mockState.threads['herald::s1'].unread, true)
  assert.equal(fakeStorage.getItem('hq.session-index.herald'), null)

  // 2) Navigation changes while row1 sessionAction is pending -> no mark, no row2 request.
  resetCalls()
  const writeDef = deferred<any>()
  sessionActionImpl = () => writeDef.promise
  const pWrite = markAllRead('herald', [row1, row2])
  storeNav++
  writeDef.resolve({})
  await pWrite
  assert.equal(calls.sessionAction.length, 1)
  assert.equal((calls.sessionAction[0][0] as any).sid, 's1')
  assert.equal(mockState.threads['herald::s1'].unread, true)
  assert.equal(mockState.threads['herald::s2'].unread, true)
  assert.equal(fakeStorage.getItem('hq.session-index.herald'), null)
})

test('M-61: mergeProfilePage preserves retainedIds for untouched profiles and dirtyRefreshTargets reschedules cancelled profiles', () => {
  const old = {
    gwScope: 'gw-a',
    retainKey: 'rk-all',
    owner: { k: 'q1' },
    value: { results: new Map([['otto', ['old-otto']], ['herald', ['old-herald']]]), failures: [] },
    retainedIds: new Set<string>(),
  }
  const nextOwner = { k: 'q2' }
  // Bot A (otto) finishes first; herald is still pending and must remain retained.
  const partial = mergeProfilePage(old, {
    gwScope: 'gw-a',
    retainKey: 'rk-all',
    owner: nextOwner,
    profiles: ['otto', 'herald'],
    targetSet: new Set(['otto', 'herald']),
    value: { results: new Map([['otto', ['new-otto']]]), failures: [] },
    done: false,
  })
  assert.deepEqual(partial.value.results.get('otto'), ['new-otto'])
  assert.deepEqual(partial.value.results.get('herald'), ['old-herald'])
  assert.deepEqual([...partial.retainedIds], ['herald'])

  // Dirty-only refresh resolves ONLY otto with done: true -> herald stays retained (NOT cleared!).
  const dirtyOnlyDone = mergeProfilePage(
    { gwScope: 'gw-a', retainKey: 'rk-all', owner: nextOwner, value: partial.value, retainedIds: partial.retainedIds },
    {
      gwScope: 'gw-a',
      retainKey: 'rk-all',
      owner: nextOwner,
      profiles: ['otto', 'herald'],
      targetSet: new Set(['otto']),
      value: { results: new Map([['otto', ['dirty-otto']]]), failures: [] },
      done: true,
    },
  )
  assert.deepEqual(dirtyOnlyDone.value.results.get('otto'), ['dirty-otto'])
  assert.deepEqual(dirtyOnlyDone.value.results.get('herald'), ['old-herald'])
  assert.deepEqual([...dirtyOnlyDone.retainedIds], ['herald'])

  // Outstanding unrefreshed herald is rescheduled alongside dirty otto.
  assert.deepEqual(
    dirtyRefreshTargets(['otto', 'herald', 'ivy'], new Set(['otto']), new Set(['herald'])),
    ['otto', 'herald'],
  )

  // Bot B (herald) finishes -> retainedIds empties.
  const finished = mergeProfilePage(
    { gwScope: 'gw-a', retainKey: 'rk-all', owner: nextOwner, value: dirtyOnlyDone.value, retainedIds: dirtyOnlyDone.retainedIds },
    {
      gwScope: 'gw-a',
      retainKey: 'rk-all',
      owner: nextOwner,
      profiles: ['otto', 'herald'],
      targetSet: new Set(['herald']),
      value: { results: new Map([['herald', ['new-herald']]]), failures: [] },
      done: true,
    },
  )
  assert.deepEqual(finished.value.results.get('herald'), ['new-herald'])
  assert.equal(finished.retainedIds.size, 0)

  // Different retainKey (filter change) or gateway scope must NOT retain old rows.
  const diffFilter = mergeProfilePage(old, {
    gwScope: 'gw-a',
    retainKey: 'rk-archived',
    owner: nextOwner,
    profiles: ['otto', 'herald'],
    targetSet: new Set(['otto', 'herald']),
    value: { results: new Map([['otto', ['arch-otto']]]), failures: [] },
    done: false,
  })
  assert.equal(diffFilter.value.results.has('herald'), false)
  assert.equal(diffFilter.retainedIds.size, 0)
})

test('M-61 (cancelled rAF): dirty refresh reschedules resolved-but-unpublished profile until published', async () => {
  hookHost.cleanupAll()
  rafQueue.clear()
  deferRaf = true
  try {
    mockState.host = { engine: 'openclaw', gatewayId: 'tail1234-a', platform: 'darwin', readOnly: false } as HostInfo
    const requested: string[] = []
    const otto1 = deferred<string[]>()
    const herald1 = deferred<string[]>()
    const otto2 = deferred<string[]>()
    const herald2 = deferred<string[]>()
    let round = 0
    const req = (profile: string) => {
      requested.push(profile)
      if (round === 0) return profile === 'otto' ? otto1.promise : herald1.promise
      return profile === 'otto' ? otto2.promise : herald2.promise
    }
    const profiles = ['otto', 'herald']
    const scope = ['q-raf']
    const refresh = [0]

    // 1) Initial pass requests both otto and herald.
    hookHost.reset()
    useProfileResults(profiles, req, scope, refresh, true, {
      id: 'allchats-raf',
      domain: 'sessions',
      retainKey: 'rk-all',
    })
    hookHost.flush()
    assert.deepEqual(requested, ['otto', 'herald'])

    // 2) Resolve herald BEFORE rAF runs (so collect() schedules rAF without publishing herald yet).
    herald1.resolve(['herald-v1'])
    await new Promise((r) => setImmediate(r))
    assert.equal(rafQueue.size, 1)

    // 3) Dirty-only refresh for otto cancels the pending rAF before herald published ->
    //    herald must still be in outstandingRef and rescheduled alongside otto!
    round = 1
    requested.length = 0
    hookHost.reset()
    useProfileResults(profiles, req, scope, refresh, true, {
      id: 'allchats-raf',
      domain: 'sessions',
      retainKey: 'rk-all',
      dirty: { revision: 1, profiles: new Set(['otto']) },
    })
    hookHost.flush()
    assert.equal(rafQueue.size, 0)
    assert.deepEqual(requested, ['otto', 'herald'])

    // 4) Resolve and publish both profiles; next dirty-only refresh for otto must NOT pull herald again.
    otto2.resolve(['otto-v2'])
    herald2.resolve(['herald-v2'])
    await new Promise((r) => setImmediate(r))
    for (const fn of [...rafQueue.values()]) fn()
    rafQueue.clear()

    requested.length = 0
    hookHost.reset()
    useProfileResults(profiles, req, scope, refresh, true, {
      id: 'allchats-raf',
      domain: 'sessions',
      retainKey: 'rk-all',
      dirty: { revision: 2, profiles: new Set(['otto']) },
    })
    hookHost.flush()
    assert.deepEqual(requested, ['otto'])
  } finally {
    deferRaf = false
    rafQueue.clear()
  }
})

test('M-66, M-46, M-65, M-68: real BrowserPane, Composer & useChatMenu handlers enforce document share, read-only guards, sessionWorkspace, and dialog invalidation', async () => {
  hookHost.cleanupAll()
  resetCalls()

  // M-65: Exercise real BrowserPane Share menu & confirmation handler calling production browserCommand -> window.hq.call('browser', payload).
  mockState.host = { gatewayId: 'gw-1', platform: 'darwin', readOnly: false } as HostInfo
  const browserScope = 'herald::s1'
  usePages.setState(
    {
      [browserScope]: {
        tabs: [{ id: 'tab-1', url: 'https://example.com/post', title: 'Post', document: 7, back: false, forward: false, loading: false }],
        selected: 'tab-1',
        pins: [],
        owner: { profile: 'herald', sid: 's1' },
        remember: false,
        warn: () => {},
      },
    },
    true,
  )
  hookHost.reset()
  let pane = BrowserPane({ bot: { id: 'herald', name: 'Herald' } as any, scope: browserScope, overlay: false })
  let paneNodes = collectNodes(pane)
  paneNodes.find((n) => n.props?.label === 'Browser options').props.onClick({ currentTarget: {} })
  hookHost.reset()
  pane = BrowserPane({ bot: { id: 'herald', name: 'Herald' } as any, scope: browserScope, overlay: false })
  paneNodes = collectNodes(pane)
  const shareMenu = paneNodes.find((n) => n.type?.name === 'Menu').props.items.find((it: any) => it.label === 'Share page with Herald…')
  assert.equal(shareMenu.disabled, false)
  shareMenu.action()
  hookHost.reset()
  pane = BrowserPane({ bot: { id: 'herald', name: 'Herald' } as any, scope: browserScope, overlay: false })
  paneNodes = collectNodes(pane)
  const shareDialog = paneNodes.find((n) => n.type?.name === 'Dialog' && n.props?.label === 'Share with Herald?')
  const confirmShare = collectNodes(shareDialog.props.footer).find((n) => n.type === 'button' && n.props?.children === 'Share page')
  confirmShare.props.onClick()
  assert.deepEqual(calls.browser, [
    [{ action: 'share', id: 'tab-1', url: 'https://example.com/post', document: 7, enabled: true }],
  ])

  // Missing document generation disables Share menu item and emits no IPC.
  hookHost.cleanupAll()
  resetCalls()
  usePages.setState(
    {
      [browserScope]: {
        tabs: [{ id: 'tab-1', url: 'https://example.com/post', title: 'Post', document: undefined, back: false, forward: false, loading: false }],
        selected: 'tab-1',
        pins: [],
        owner: { profile: 'herald', sid: 's1' },
        remember: false,
        warn: () => {},
      },
    },
    true,
  )
  hookHost.reset()
  pane = BrowserPane({ bot: { id: 'herald', name: 'Herald' } as any, scope: browserScope, overlay: false })
  collectNodes(pane).find((n) => n.props?.label === 'Browser options').props.onClick({ currentTarget: {} })
  hookHost.reset()
  pane = BrowserPane({ bot: { id: 'herald', name: 'Herald' } as any, scope: browserScope, overlay: false })
  const disabledShare = collectNodes(pane).find((n) => n.type?.name === 'Menu').props.items.find((it: any) => it.label === 'Share page with Herald…')
  assert.equal(disabledShare.disabled, true)
  assert.equal(calls.browser.length, 0)

  // M-46: canOpenAgent gates sessionWorkspace.
  assert.equal(
    canOpenAgent({ engine: 'openclaw', gatewayId: 'tail1234-a', clawCatalogs: { tools: ['sessions'] } } as HostInfo, 'system', 'sessionWorkspace/agent:otto:main'),
    false,
  )
  assert.equal(
    canOpenAgent({ engine: 'openclaw', gatewayId: 'tail1234-a', clawCatalogs: { tools: ['sessionWorkspace'] } } as HostInfo, 'system', 'sessionWorkspace/agent:otto:main'),
    true,
  )

  // M-66: Render real Composer in read-only mode and invoke Cancel reply, Remove link, Remove attachment, Escape, and repair pick race.
  hookHost.cleanupAll()
  mockState.host = { engine: 'openclaw', gatewayId: 'tail1234-a', platform: 'darwin', readOnly: true } as HostInfo
  mockState.key = 'otto::agent:otto:main'
  const thread = makeThread({
    draft: 'keep me',
    quoted: { id: 'm1', role: 'assistant', text: 'quoted' } as any,
    links: ['https://example.com/a'],
    files: [{ id: 'f1', name: 'doc.txt', mime: 'text/plain', bytes: 10, missing: true } as any],
  })
  mockState.threads = { [mockState.key]: thread }

  hookHost.reset()
  const tree = Composer({ t: thread, bot: { id: 'otto', name: 'Otto' } as any, chatKey: mockState.key })
  const nodes = collectNodes(tree)
  const cancelBtn = nodes.find((n) => n.props?.label === 'Cancel reply')
  assert.equal(cancelBtn.props.disabled, true)
  cancelBtn.props.onClick()
  assert.ok(mockState.threads[mockState.key].quoted)

  const draftLink = nodes.find((n) => n.type?.name === 'DraftLink')
  draftLink.props.remove()
  assert.deepEqual(mockState.threads[mockState.key].links, ['https://example.com/a'])

  const fileChip = nodes.find((n) => n.type?.name === 'FileChip')
  assert.equal(fileChip.props.remove, undefined)
  assert.equal(fileChip.props.repair, undefined)

  const textarea = nodes.find((n) => n.type === 'textarea')
  textarea.props.onChange({ target: { value: 'overwrite', selectionStart: 9 } })
  assert.equal(mockState.threads[mockState.key].draft, 'keep me')
  let stopped = false
  textarea.props.onKeyDown({
    key: 'Escape',
    nativeEvent: { isComposing: false },
    stopPropagation: () => { stopped = true },
  })
  assert.equal(stopped, false)
  assert.ok(mockState.threads[mockState.key].quoted)

  // Post-await repair check: start writable, flip readOnly while pick() is suspended -> no mutation.
  hookHost.cleanupAll()
  mockState.host = { ...mockState.host, readOnly: false } as HostInfo
  const pickDef = deferred<any[]>()
  pickImpl = () => pickDef.promise
  hookHost.reset()
  const writableTree = Composer({ t: thread, bot: { id: 'otto', name: 'Otto' } as any, chatKey: mockState.key })
  const writableChip = collectNodes(writableTree).find((n) => n.type?.name === 'FileChip')
  const repairPromise = writableChip.props.repair()
  mockState.host = { ...mockState.host, readOnly: true } as HostInfo
  pickDef.resolve([{ id: 'f2', name: 'new.txt', mime: 'text/plain', bytes: 20 }])
  await repairPromise
  assert.equal(mockState.threads[mockState.key].files[0].id, 'f1')

  // M-68: Render real useChatMenu(), open Share on writable Hermes, flip readOnly -> share dialog closes.
  hookHost.cleanupAll()
  mockState.host = { gatewayId: 'gw-1', platform: 'darwin', readOnly: false } as HostInfo
  mockState.status = 'online'
  const bot = { id: 'herald', name: 'Herald' } as any
  const row = { id: 's1', session_id: 's1', title: 'Notes', message_count: 1 } as any
  hookHost.reset()
  let menuApi = useChatMenu()
  hookHost.flush()
  menuApi.open({ preventDefault() {}, stopPropagation() {}, type: 'click', currentTarget: {} } as any, bot, row, { label: 'Open' })
  hookHost.reset()
  menuApi = useChatMenu()
  hookHost.flush()
  const shareItem = (menuApi.view as any).props.items.find((it: any) => it.label === 'Share or export chat…')
  assert.ok(shareItem)
  shareItem.action()
  hookHost.reset()
  menuApi = useChatMenu()
  hookHost.flush()
  assert.equal((menuApi.view as any).type.name, 'Share')

  mockState.host = { ...mockState.host, readOnly: true } as HostInfo
  hookHost.reset()
  menuApi = useChatMenu()
  hookHost.flush()
  // Re-render after useLayoutEffect calls review(undefined), matching React's commit cycle.
  hookHost.reset()
  menuApi = useChatMenu()
  assert.equal(menuApi.view, undefined)
})

test('project activity lets slow reads publish and batches each changed bot once', async () => {
  hookHost.cleanupAll()
  const gate = deferred<string[]>()
  const requested: string[] = []
  const request = (profile: string, signal: AbortSignal) => {
    requested.push(profile)
    return gate.promise.then(rows => { signal.throwIfAborted(); return rows })
  }
  const render = (revision: number, changed: string[]) => {
    hookHost.reset()
    const page = useProfileResults(['otto', 'herald', 'ivy'], request, ['slow-project'], [0], true, {
      id: 'slow-project', domain: 'sessions', deferActivity: true,
      dirty: {revision, profiles: new Set(changed)},
    })
    hookHost.flush()
    return page
  }
  try {
    render(0, [])
    render(1, ['otto'])
    render(2, ['herald'])
    render(3, ['herald'])
    assert.deepEqual(requested, ['otto', 'herald', 'ivy'])
    gate.resolve(['chat'])
    await new Promise(r => setImmediate(r))
    assert.deepEqual(render(3, ['herald']).value?.results.get('otto'), ['chat'])
    render(3, ['herald'])
    assert.deepEqual(requested, ['otto', 'herald', 'ivy', 'otto', 'herald'])
  } finally {
    hookHost.cleanupAll()
  }
})

test('project rows appear before history and cannot follow a project switch or cancelled read', async () => {
  const { useProjectPreview } = await import('../src/components/sessionDirectory')
  hookHost.cleanupAll()
  const render = (key: string) => {
    hookHost.reset()
    const preview = useProjectPreview('directory', key, 'holders')
    hookHost.flush()
    return preview
  }
  try {
    const first = render('one')
    const controller = new AbortController()
    first.publish('otto', [{id:'chat'}], controller.signal)
    assert.equal(render('one').rows?.get('otto')?.[0].id, 'chat')
    controller.abort()
    first.publish('otto', [{id:'late'}], controller.signal)
    assert.equal(render('one').rows?.get('otto')?.[0].id, 'chat')
    assert.equal(render('two').rows, undefined)
    assert.equal(render('one').rows, undefined)
  } finally {
    hookHost.cleanupAll()
  }
})

test('returning to a hidden project refreshes every changed bot and the interrupted read', async () => {
  hookHost.cleanupAll()
  deferRaf = true
  const slow = deferred<string[]>()
  const requested: string[] = []
  const request = async (profile: string, signal: AbortSignal) => {
    requested.push(profile)
    if (profile === 'ivy' && requested.length === 3) {
      await slow.promise
      signal.throwIfAborted()
    }
    return [profile + requested.length]
  }
  const render = (revision: number, changed: string[], enabled = true) => {
    hookHost.reset()
    const page = useProfileResults(['otto', 'herald', 'ivy', 'wren'], request, ['hidden-project'], [0], enabled, {
      id: 'hidden-project', domain: 'sessions', deferActivity: true,
      dirty: { revision, profiles: new Set(changed) },
    })
    hookHost.flush()
    return page
  }
  try {
    render(0, [])
    await new Promise(r => setImmediate(r))
    for (const flush of rafQueue.values()) flush()
    rafQueue.clear()
    const first = render(1, ['otto'])
    assert.deepEqual(first.value?.results.get('otto'), ['otto1'])
    render(2, ['herald'])
    render(2, ['herald'], false)
    render(3, ['herald'], false)
    render(3, ['herald'], false)
    assert.equal(requested.length, 4)
    render(3, ['herald'])
    assert.deepEqual(requested.slice(4), ['otto', 'herald', 'ivy'])
    slow.resolve([])
    await new Promise(r => setImmediate(r))
    const returned = render(3, ['herald'])
    assert.deepEqual(returned.value?.results.get('otto'), ['otto5'])
    assert.deepEqual(returned.value?.results.get('ivy'), ['ivy7'])
    assert.deepEqual(returned.value?.results.get('wren'), ['wren4'])
    assert.equal(returned.pending, false)
  } finally {
    slow.resolve([])
    deferRaf = false
    rafQueue.clear()
    hookHost.cleanupAll()
  }
})
