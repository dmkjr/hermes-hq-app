import { createHash, randomUUID } from 'node:crypto'
import type { ClawField, ClawGroup, ClawRow, ClawAction } from '../../src/shared/clawTools'
import { cleanField, safe, type Data, type Values } from './fields'
import { wordsText, type ClawWord } from '../../src/shared/clawWords'

export type Grant = 'read' | 'write' | 'admin' | 'approvals' | 'questions' | 'talk' | 'pairing'
export type ClawWire = {
  epoch: string
  /** Stable per-connection cache scope (shared across pages on the same socket). */
  scope?: object
  scopes?: string[]
  /** What the gateway said about itself when this Mac connected. */
  connection?: { protocol?: number; server?: string; method?: string; role?: string; tick?: number }
  controlUi?: string
  // Newest first, with secrets removed.
  recentEvents?: () => {id:number; name:string; at:number; payload:unknown}[]
  // Every method the gateway advertised.
  methods?: () => string[]
  session?: string
  sideChats?: import('../clawSide').ClawSideChats
  sessionBusy?: (key: string) => boolean
  changedAgent?: () => void
  busyAgent?: (id: string) => boolean
  // The gateway's session groups were added, renamed, moved or removed.
  changedGroups?: () => void
  changedSession?: (key: string, action: 'metadata' | 'history' | 'delete' | 'new', from?: string) => void
  changedSessions?: (keys: string[], action: 'metadata' | 'history' | 'delete' | 'new') => void
  progress?: (message: string) => void
  listen?: (receive: (name: string, payload: Data) => void) => () => void
  invalidate?: (page: string) => void
  supports: (method: string) => boolean
  allows: (grant: Grant, method: string) => boolean
  request: (method: string, params: Data, timeout?: number) => Promise<Data>
  // The same call without turning a list or a single value into an object.
  exact?: (method: string, params: Data, timeout?: number) => Promise<unknown>
  valid: () => boolean
}
export type Screen = { title: string; draw: (page: Page) => Promise<void> | void }
// `restarted`: the gateway came back on a new connection, where the page is drawn again.
export type Completed = { notice: string; next?: Screen | 'back'; replace?: boolean; restarted?: boolean }
export type CodeWindow = { closed: Promise<void>; dismiss: () => void }
export type AskSession = { id: string; label: string; started: number }
export type Surface = {
  view: import('../../src/shared/clawLive').LiveView
  handle: (event: import('../../src/shared/clawLive').LiveAction, shell?: string) => Promise<void> | void
}
export type HostOps = {
  /** HQ runs these Bots itself, so its own words apply and only choices that work there show. */
  hq?: boolean
  terminalFiles?: () => Promise<{ name: string; data: Buffer }[]>
  fingerprint?: () => string | undefined
  /** What a proxy in front of the gateway asks for. */
  headers?: () => Record<string, string>
  activity?: (page: string, kind?: Surface['view']['kind']) => void
  live?: (packet: import('../../src/shared/clawLive').LivePacket) => void
  workspace?: {
    read: () => Record<string, Values> | undefined
    save: (a: Record<string, Values>) => void
    assertUnlocked?: () => void
  }
  ask?: {
    read: () => AskSession[] | undefined
    save: (a: AskSession[]) => void
    assertUnlocked?: () => void
  }
  chat?: (profile: string, sid: string) => void
  // A new chat with this agent, and this model when one is given. Nothing is sent.
  newChat?: (profile: string, model?: { provider: string; id: string }) => void
  widget?: (view: import('./widget').WidgetView) => Promise<void>
  // The same widget inside HQ's own page, in a sandboxed frame.
  frame?: (view: import('./widget').WidgetView, id: string) => Promise<string>
  unframe?: (id: string) => void
  confirmWidget?: (widget: string, title: string, detail: string) => Promise<void>
  download?: (url: string, signal: AbortSignal) => Promise<Buffer>
  media?: (path: string, signal: AbortSignal) => Promise<Buffer>
  save?: (filename: string, data: Buffer, valid: () => boolean) => Promise<boolean>
  picture?: (title: string, data: Buffer) => Promise<void>
  qr?: (title: string, source: string) => Promise<CodeWindow>
  nostr?: (accountId: string, fields: Data | undefined, signal: AbortSignal) => Promise<Data>
  approve: (scope?: 'reveal' | 'pairing') => Promise<void>
  confirmExternal?: (url: string, host: string) => Promise<boolean>
  copy?: (value: string) => Promise<void>
  open: (url: string) => Promise<void>
  // A page the person is looking at, in their own browser. Plain HTTP is allowed there.
  browse?: (url: string) => Promise<void>
  reveal?: (title: string, detail: string, qr?: string, command?: string) => Promise<void>
  avatar?: () => Promise<string | undefined>
  deviceId?: () => string
  gateway?: () => string
  view?: (url: string, title: string, portal?: boolean) => Promise<void>
  html?: (source: string, title: string) => Promise<void>
  clear?: () => void
}
type Finish = (v: Values) => Promise<Completed | string>
export type Edit = {
  kind: 'edit'
  method: string
  grant: Grant
  reason: string
  danger?: boolean
  stoppable?: boolean
  sensitive?: boolean | ((v: Values) => boolean)
  approval?: 'reveal' | 'pairing'
  summarize?: (v: Values) => [string, string][]
  complete: Finish
  validate?: (v: Values) => void
}
type Visit = { kind: 'visit'; next: (v: Values) => Screen }
/** Draws the same page again after `before`. */
type Here = { kind: 'here'; before: () => void }
export type Control = { view: ClawAction; op: Edit | Visit | Here }
export type Choice = ClawAction | undefined | false
export const screen = (title: string, draw: Screen['draw']): Screen => ({ title, draw })
export const row = (title: string, detail?: string, ...actions: Choice[]): ClawRow => ({
  title: safe(title, 500) || 'Details',
  detail: safe(detail, 8000),
  actions: actions.filter((a): a is ClawAction => !!a),
})
// A row whose detail mixes HQ’s own words with values from the gateway.
export const cleanWords = (words: (ClawWord | undefined | false)[]) =>
  words
    .filter((word): word is ClawWord => !!word && !!word.length)
    .map((word): ClawWord =>
      typeof word === 'string' ? safe(word) : [word[0], ...word.slice(1).map((value) => safe(value))],
    )
export const worded = (title: string, words: (ClawWord | undefined | false)[], ...actions: Choice[]): ClawRow => {
  const clean = cleanWords(words)
  return { ...row(title, wordsText(clean, (key) => key), ...actions), words: clean }
}
export const body = (title: string, content: string, ...actions: Choice[]): ClawRow => ({
  ...row(title, '', ...actions),
  body: safe(content, 160000),
})
/** The same for raw output: closed until someone asks for it. */
export const folded = (...from: Parameters<typeof body>): ClawRow => ({ ...body(...from), fold: true })
export const expired =
  'The gateway, account or selection changed. Refresh this view and review the action again.'
// Stop, Reject and Take over stay in view. These remove something for good.
const destructive = /^(?!Delete without)(Delete|Remove|Revoke|Uninstall|Destroy|Forget|Clear|Log out|Disconnect)\b/
// What HQ never sends, with the reason for someone who typed the method.
export function refusal(method: string, params: Data) {
  if (method === 'gateway.stop.request')
    return 'Stopping the OpenClaw gateway host process is disabled from HQ.'
  if (method.startsWith('gateway.suspend.'))
    return 'Suspending the OpenClaw gateway host process is disabled from HQ.'
  if (method.startsWith('push.web.'))
    return 'Browser Web Push subscriptions are not supported in HQ.'
  if (method === 'environments.destroy' && params.force === true)
    return 'Force-destroying cloud worker environments with attached sessions is disabled from HQ.'
}
// Red on a row means it ends or removes something. Anything else that needs care says so when it is reviewed.
const ends = /^(Delete|Remove|Revoke|Uninstall|Destroy|Forget|Clear|Log out|Sign out|Disconnect|Unlink|Stop|Reject|Reset|Close|Discard|Undo|Quarantine|Merge)\b/
export class Page {
  readonly id = randomUUID()
  live?: Surface
  send(data: import('../../src/shared/clawLive').LiveData, shell?: string) {
    if (!this.signal.aborted && this.live && this.wire.valid() && this.writable())
      this.host.live?.({ page: this.id, data, ...(shell === undefined ? {} : { shell }) })
  }
  bind(surface: Surface) {
    if (this.live || this.signal.aborted || !this.wire.valid() || !this.writable()) throw Error(expired)
    this.live = surface
    this.host.activity?.(this.id, surface.view.kind)
    const off = this.wire.listen?.((name) => {
      if (name === 'connection.closed') {
        this.host.live?.({
          page: this.id,
          data: {
            kind: 'status',
            phase: 'ended',
            message: 'Gateway disconnected. Return to Live workspace to reconnect.',
          },
        })
        this.dispose()
      }
    })
    this.signal.addEventListener(
      'abort',
      () => {
        off?.()
        this.host.activity?.(this.id)
      },
      { once: true },
    )
  }
  private lifetime = new AbortController()
  get signal() {
    return this.lifetime.signal
  }
  dispose() {
    this.lifetime.abort()
  }
  stopRequested = false
  /** Shared cache scope attached by ClawService when wire does not supply one. */
  scope?: object
  /** True when redrawing a still-live page for refresh so log screens can skip unchanged IPC clones. */
  canSkipUnchanged = false
  /** Set by a draw handler when nothing changed since the previous live panel. */
  unchanged = false
  /** This page's gateway over the current connection. */
  renew?: () => Page
  refreshAfter?: number
  readonly events = new Set<string>()
  private eventFilter?: (name: string, payload: Data) => boolean
  watch(...events: string[]) {
    for (const name of events) this.events.add(name)
    this.refreshAfter ??= 15000
  }
  watchWhen(filter: (name: string, payload: Data) => boolean, ...events: string[]) {
    const prev = this.eventFilter
    this.eventFilter = prev ? (name, payload) => prev(name, payload) || filter(name, payload) : filter
    this.watch(...events)
  }
  observe(id: string, filter?: (name: string, payload: Data) => boolean) {
    if (!this.events.size || !this.wire.listen || !this.wire.invalidate || this.signal.aborted) return
    const check = filter ?? this.eventFilter
    const stop = this.wire.listen((name, payload) => {
      if (this.events.has(name) && this.wire.valid() && (!check || check(name, payload)))
        this.wire.invalidate?.(id)
    })
    this.signal.addEventListener('abort', stop, { once: true })
  }
  groups: ClawGroup[] = []
  // What to say when the page has no rows at all.
  empty?: { title: string; detail?: string }
  dashboard?: import('../../src/shared/clawTools').ClawDashboard
  // Read when the page is sent, so nothing that arrived while it was drawn is missed.
  feed?: () => import('../../src/shared/clawTools').ClawFeed
  log?: import('../../src/shared/clawTools').ClawLog
  scene?: import('../../src/shared/clawTools').ClawScene
  // How to open each widget this page may show.
  readonly widgets = new Map<string, () => Promise<import('./widget').WidgetView>>()
  readonly controls = new Map<string, Control>()
  private errors: string[] = []
  constructor(
    readonly profile: string,
    readonly wire: ClawWire,
    readonly host: HostOps,
    readonly writable: () => boolean,
    readonly samples = new Map<string, { label: string; value: number }[]>(),
    // Kept from opening a section until leaving it, across its details and refreshes.
    readonly visit = new Map<string, unknown>(),
  ) {}
  group(title: string, items: (ClawRow | undefined | false)[], ours?: boolean) {
    const rows = items.filter((r): r is ClawRow => !!r)
    if (rows.length) this.groups.push({ title: safe(title), rows, ...(ours ? { ours } : {}) })
  }
  lane(board: string, target: string, title: string, rows: ClawRow[], detail?: string) {
    const scope = createHash('sha256')
      .update(JSON.stringify([this.host.gateway?.(), this.profile, board]))
      .digest('hex')
      .slice(0, 32)
    if (!target || safe(target) !== target) throw Error('Invalid column identifier.')
    this.groups.push({ title: safe(title), rows, lane: { scope, target, detail: safe(detail) } })
  }
  async part(title: string, run: () => Promise<void>) {
    try {
      await run()
    } catch (e) {
      if (this.signal.aborted || !this.wire.valid()) throw Error(expired)
      this.errors.push(safe(title) + ' · ' + (e instanceof Error ? safe(e.message, 240) : 'Unavailable'))
    }
  }
  finish() {
    if (this.errors.length)
      this.group(
        'Needs attention',
        this.errors.map((message) => row(message)),
      )
    if (!this.groups.length && !this.live && !this.log)
      this.empty ??= {
        title: 'Nothing here yet',
        detail: 'Check the connected gateway’s features and device permissions.',
      }
    return this.groups
  }
  can(method: string, grant: Grant = 'read') {
    return (
      this.wire.supports(method) && this.wire.allows(grant, method) && (grant === 'read' || this.writable())
    )
  }
  assert(method: string, grant: Grant) {
    if (this.signal.aborted || !this.wire.valid()) throw Error(expired)
    if (!this.wire.supports(method)) throw Error('The connected gateway does not offer this feature.')
    if (!this.can(method, grant))
      throw Error(
        grant === 'admin'
          ? 'Sign in to this gateway with management access.'
          : 'This device does not have permission for this action.',
      )
  }
  // The answer exactly as the gateway sent it, whatever its shape and even when it reports a failure.
  async exact(method: string, params: Data, grant: Grant, timeout?: number): Promise<unknown> {
    return this.raw(method, params, grant, timeout, this.wire.exact)
  }
  private async raw(method: string, params: Data, grant: Grant, timeout?: number): Promise<Data>
  private async raw(method: string, params: Data, grant: Grant, timeout?: number, send?: ClawWire['exact']): Promise<unknown>
  private async raw(method: string, params: Data, grant: Grant, timeout?: number, send?: ClawWire['exact']) {
    if (refusal(method, params)) throw Error('This operation is unavailable in HQ Bot.')
    this.assert(method, grant)
    const result = await (send ? send(method, params, timeout) : this.wire.request(method, params, timeout))
    if (this.signal.aborted || !this.wire.valid()) throw Error(expired)
    return result
  }
  async call(method: string, params: Data = {}, grant: Grant = 'read', timeout = 20000) {
    const result = await this.raw(method, params, grant, timeout)
    if ((result.ok === false && method !== 'health') || result.applied === false)
      throw Error('OpenClaw did not confirm the request. Refresh to check the current state.')
    return result
  }
  async optional(method: string, params: Data = {}, grant: Grant = 'read') {
    if (!this.can(method, grant)) return
    return this.call(method, params, grant)
  }
  private control(label: string, fields: ClawField[], op: Edit | Visit | Here, hint?: string, tucked = false): ClawAction {
    const id = randomUUID()
    const view = {
      label: safe(label),
      fields: fields.map(cleanField),
      id,
      hint: safe(hint),
      edit: op.kind === 'edit',
      ...(op.kind === 'here' && { here: true }),
      danger: op.kind === 'edit' && op.danger && ends.test(label),
      tucked: tucked || (op.kind === 'edit' && op.danger && destructive.test(label)),
    }
    this.controls.set(id, { view, op })
    return view
  }
  link(label: string, next: Screen | ((v: Values) => Screen), fields: ClawField[] = [], hint?: string) {
    return this.control(
      label,
      fields,
      { kind: 'visit', next: typeof next === 'function' ? next : () => next },
      hint,
    )
  }
  here(label: string, before: () => void, hint?: string) {
    return this.control(label, [], { kind: 'here', before }, hint)
  }
  edit(
    label: string,
    method: string,
    fields: ClawField[],
    reason: string,
    complete: Finish,
    options: {
      grant?: Grant
      danger?: boolean
      stoppable?: boolean
      sensitive?: boolean | ((v: Values) => boolean)
      approval?: 'reveal' | 'pairing'
      summarize?: (v: Values) => [string, string][]
      validate?: (v: Values) => void
      hint?: string
      // Kept in the row's More menu.
      tucked?: boolean
    } = {},
  ) {
    const grant = options.grant ?? 'admin'
    if (!this.can(method, grant)) return
    return this.control(
      label,
      fields,
      {
        kind: 'edit',
        ...options,
        method,
        grant,
        reason: safe(reason),
        complete,
        // Nothing leaves this computer, and chatting with the Bot can do as much. The review is enough.
        sensitive: this.host.hq ? false :
          options.danger ||
          fields.some((f) => f.kind === 'secret' || f.private) ||
          options.sensitive === true
            ? true
            : typeof options.sensitive === 'function'
              ? options.sensitive
              : false,
      },
      options.hint,
      options.tucked,
    )
  }
  // Short form for a single gateway change. All parameters are built by a named native workflow.
  operation(
    label: string,
    method: string,
    fields: ClawField[],
    reason: string,
    params: Data | ((v: Values) => Data),
    options: NonNullable<Parameters<Page['edit']>[5]> & {
      done?: string | ((data: Data) => Completed | string)
      timeout?: number
    } = {},
  ) {
    const build = (v: Values) => (typeof params === 'function' ? params(v) : params)
    return this.edit(
      label,
      method,
      fields,
      reason,
      async (v) => {
        const response = await this.call(method, build(v), options.grant ?? 'admin', options.timeout ?? 35000)
        if (typeof options.done === 'function') return options.done(response)
        return options.done || 'OpenClaw confirmed the request.'
      },
      {
        ...options,
        validate: (v) => {
          options.validate?.(v)
          build(v)
        },
      },
    )
  }
}
