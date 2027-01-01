import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { controlTools, type BrowserPage, type Control, type DesktopControls } from '../electron/hqHost/controls'
import { publicTarget, site, startPage } from '../electron/hqHost/controlNetwork'
import { controlScript } from '../electron/hqHost/controlPage'
import { HQHost } from '../electron/hqHost/host'
import type { ApprovalAnswer, ApprovalAsk, Driver, Fields, Principal, ToolContext, ToolResult } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'

const url = 'https://shop.example.com/'
const open = { action: 'open', url }
const session = 'agent:otto:main'
const shown: Control[] = [
  { ref: 'c01234567-1', kind: 'search', label: 'search' },
  { ref: 'c01234567-2', kind: 'button', label: 'save' },
  { ref: 'c01234567-3', kind: 'file', label: '' },
]
const type = { action: 'type', ref: shown[0].ref, text: 'blue shoes' }
const click = { action: 'click', ref: shown[1].ref }
const upload = { action: 'upload', ref: shown[2].ref }

function bench() {
  const approvals: ApprovalAsk[] = [], profiles: string[] = [], actions: unknown[] = []
  const turn = new AbortController(), epoch = new AbortController()
  const state = {
    answer: 'once' as ApprovalAnswer, locked: false, changed: false, open: undefined as AbortSignal | undefined,
    approve: () => {},
  }
  const page: BrowserPage = {
    site: new URL(url).origin, signal: epoch.signal,
    inspect: async () => shown, preview: async move => shown.find(one => one.ref === move.ref),
    act: async move => {
      if (state.changed) return false
      actions.push(move)
      return true
    },
    scroll: async down => { actions.push(down) },
  }
  const desktop: DesktopControls = {
    readOnly: () => state.locked,
    open: async (profile, _name, _url, signal) => {
      profiles.push(profile)
      state.open = signal
      return { shared: async () => page, takeOver: () => epoch.abort() }
    },
    windows: { apps: ['Preview'], act: async (_name, app, action) => { actions.push([app, action]); return true } },
  }
  const context: ToolContext = {
    bot: 'otto', sid: session, run: 'turn', folder: '', memory: { read: () => '', write: () => {} },
    interactive: { sessionId: 's1', name: 'Otto', signal: turn.signal },
    guard: {
      access: 'full', autoApprove: true, approve: async ask => { approvals.push(ask); state.approve(); return state.answer },
      question: async () => undefined,
    },
  }
  const tools = controlTools(desktop)(context)
  const run = (input: unknown, tool = 'browser_control') => tools.find(t => t.name === tool)!.run(input, { id: 'demo', progress() {}, signal: turn.signal })
  return { context, desktop, approvals, tools, profiles, actions, state, turn, epoch, run }
}

test('only live interactive replies advertise HQ tools to model, Claude and Codex drivers', async () => {
  const b = bench()
  assert.deepEqual(b.tools.map(t => [t.group, t.name]), [['hq', 'browser_control'], ['hq', 'computer_control']])
  assert.deepEqual(controlTools(b.desktop)({ ...b.context, interactive: undefined }), [])
  assert.equal(controlTools({ ...b.desktop, windows: undefined })(b.context).length, 1)
  assert.equal(b.profiles.length, 0)
  b.state.locked = true
  assert.deepEqual(controlTools(b.desktop)(b.context), [])
  assert.ok((await b.run(open)).error)
  assert.equal(b.approvals.length, 0)
})

test('every action is one-off, uploads use a local picker and chat Stop closes the session', async () => {
  const b = bench()
  assert.ok((await b.run(click)).error)
  assert.ok(!(await b.run(open)).error)
  assert.deepEqual(JSON.parse((await b.run({ action: 'inspect' })).text), shown)
  for (const input of [type, click, upload, { action: 'scroll_down' }]) assert.ok(!(await b.run(input)).error)
  assert.deepEqual(b.actions, [type, click, upload, true])
  assert.equal(b.approvals.length, 6)
  assert.ok(b.approvals.every(ask => ask.always && ask.kind === 'control' && !ask.remember))
  assert.ok(b.approvals[2].detail.includes('"blue shoes"'))
  assert.ok(b.approvals[4].note?.includes('Choose the file'))
  assert.equal(b.state.open?.aborted, false)
  b.turn.abort()
  assert.equal(b.state.open?.aborted, true)
  assert.ok((await b.run(click)).error)
})

test('no script, selector, arbitrary app, chooser path, hidden input, stale ref or remembered grant', async () => {
  const b = bench()
  for (const answer of ['session', 'deny', 'expired', 'wrote', 'stopped'] as const) {
    b.state.answer = answer
    assert.ok((await b.run(open)).error)
  }
  assert.equal(b.profiles.length, 0)
  b.state.answer = 'once'
  await b.run(open)
  const count = b.approvals.length
  for (const input of [
    { action: 'eval', script: 'example' }, { action: 'click', selector: 'button' }, { ...type, submit: true },
    { ...upload, path: '/fictional/file.txt' }, { ...upload, ref: type.ref }, { ...type, ref: 'c90876543-8' },
    { ...type, text: '123456' }, { ...type, text: 'password: fictional' }, { ...type, text: 'x\u202eb' },
    { action: 'inspect', expression: 'document.cookie' }, { ...click, ref: upload.ref }, null,
  ]) assert.ok((await b.run(input)).error)
  for (const input of [{ app: 'Terminal', action: 'show' }, { app: 'Preview', action: 'keys' }, { app: 'Preview', action: 'show', x: 3 }])
    assert.ok((await b.run(input, 'computer_control')).error)
  assert.equal(b.approvals.length, count)
  assert.deepEqual(b.actions, [])
  b.state.answer = 'deny'
  assert.ok((await b.run(click)).error)
  assert.ok((await b.run({ action: 'show', app: 'Preview' }, 'computer_control')).error)
  assert.deepEqual(b.actions, [])
  b.state.answer = 'once'
  await b.run({ action: 'left', app: 'Preview' }, 'computer_control')
  assert.deepEqual(b.actions, [['Preview', 'left']])
})

test('navigation, takeover, revocation, a changed target and a stopped turn invalidate pending work', async () => {
  for (const what of ['navigate', 'take_over', 'locked', 'changed', 'stop', 'ended']) {
    const b = bench()
    await b.run(open)
    if (what === 'take_over') await b.run({ action: 'take_over' })
    b.state.approve = () => {
      if (what === 'navigate') b.epoch.abort()
      if (what === 'locked') b.state.locked = true
      if (what === 'changed') b.state.changed = true
      if (what === 'stop') void b.run({ action: 'stop' })
      if (what === 'ended') b.turn.abort()
    }
    assert.ok((await b.run(click)).error, what)
    assert.deepEqual(b.actions, [], what)
  }
})

test('sign-in data stays in one Bot and chat incarnation, including when a chat starts over', async () => {
  const b = bench()
  for (const [bot, sid, sessionId] of [['otto', session, '1'], ['otto', session, '1'], ['otto', session, '2'], ['wren', session, '1'], ['otto', 'other', '1']]) {
    const tools = controlTools(b.desktop)({ ...b.context, bot, sid, interactive: { ...b.context.interactive!, sessionId } })
    await tools[0].run(open, { id: 'c', signal: b.turn.signal, progress() {} })
  }
  assert.equal(new Set(b.profiles).size, 4)
  assert.equal(b.profiles[0], b.profiles[1])
  assert.ok(b.profiles.every(profile => /^[0-9a-f]{64}$/.test(profile)))
})

test('only ordinary public HTTPS requests and CONNECT port 443, with the checked IP pinned on every connection', async () => {
  const addresses = (...values: string[]) => async () => values.map(address => ({ address, family: address.includes(':') ? 6 : 4 }))
  assert.equal(startPage(url), url)
  for (const raw of ['file:///tmp/demo', 'https://localhost', 'http://shop.example.com', 'https://shop.example.com:7777',
    'https://0177.0.0.1', 'https://[::1]', 'https://shop.example.com@private.local/', 'https://corp.internal',
    'hq-media://demo/file', 'hq-plugin://test', 'javascript:alert(1)', 'data:text/html,test', 'blob:https://shop.example.com/1']) assert.ok(!site(raw), raw)
  for (const raw of [url + '?code=demo', url + '#access_token=demo', url + 'session/1234']) assert.ok(!startPage(raw))
  assert.equal(site(url + 'orders?token=example'), 'https://shop.example.com')
  const authority = 'shop.example.com:443'
  for (const invalid of ['127.0.0.1:443', 'host:443', 'test.local:443', 'shop.example.com:444', 'user@shop.example.com:443', 'shop.example.com/path:443'])
    assert.equal(await publicTarget(invalid, addresses('8.8.8.8')), undefined)
  for (const address of ['::1', '169.254.169.254', '10.1.1.1', '100.64.1.1', '192.168.1.4', '::ffff:127.0.0.1', 'fe80::1', 'fc00::1'])
    assert.equal(await publicTarget(authority, addresses('8.8.8.8', address)), undefined)
  assert.equal(await publicTarget(authority, addresses('8.8.8.8')), '8.8.8.8')
  assert.equal(await publicTarget(authority, addresses('127.0.0.1')), undefined)
})

test('the isolated page exposes only standard labels, keeps field values private and rejects replaced elements', async () => {
  class Button {
    style = { outline: '' }
    innerText = 'Save'
    isConnected = true
    clicked = 0
    click() { this.clicked++ }
    checkVisibility() { return true }
    closest() { return null }
    matches() { return false }
    querySelector() { return null }
    getAttribute() { return null }
    hasAttribute() { return false }
    getBoundingClientRect() { return { left: 10, top: 10, width: 20, height: 20 } }
    contains() { return true }
  }
  class Input extends Button {
    constructor(public type: string) { super() }
    get value(): string { throw Error('Field values must stay private') }
    set value(input: string) { typed.push(input) }
    dispatchEvent(event: Event) { events.push(event.type) }
    addEventListener(event: string, listener: () => void) { choices.set(event, listener) }
    showPicker() { choices.get(picked)!() }
  }
  const typed: string[] = [], events: string[] = [], choices = new Map<string, () => void>()
  let picked = 'cancel'
  const save = new Button(), privateLabel = new Button()
  privateLabel.innerText = 'Fictional one-time secret 123456'
  const nodes = [save, privateLabel, new Input('password'), new Input('search'), new Input('file')]
  const window: { top?: unknown } = {}
  window.top = window
  const env = {
    window, location: new URL(url + 'callback?token=demo'), innerWidth: 900, innerHeight: 720,
    document: { querySelectorAll: () => nodes, elementFromPoint: () => save },
    HTMLButtonElement: Button, HTMLInputElement: Input, HTMLAnchorElement: class {}, HTMLTextAreaElement: class {},
    URL, Event, __name: (f: unknown) => f, // tsx preserves local function names
  }
  const run = (step: Parameters<typeof controlScript>[0], epoch = 'one') =>
    runInNewContext(controlScript(step, 'https://shop.example.com', epoch), env)
  const list = run({ action: 'inspect', prefix: 'cadecba98' })
  assert.doesNotMatch(JSON.stringify(list), /secret|123456|token|demo|password/)
  assert.equal(list.length, 3)
  const move = { action: 'click', ref: list[0].ref } as const
  assert.equal(run({ action: 'preview', move }).label, 'save')
  assert.equal(run({ action: 'act', move }, 'two'), false)
  save.innerText = 'Delete'
  assert.equal(run({ action: 'act', move }), false)
  save.innerText = 'Save'
  assert.equal(run({ action: 'act', move }), true)
  assert.equal(run({ action: 'act', move }), false)
  assert.equal(save.clicked, 1)
  const again = () => run({ action: 'inspect', prefix: 'cabcdefab' })
  const literal = 'shop \"blue\": alert(1)'
  assert.equal(run({ action: 'act', move: { action: 'type', ref: again()[1].ref, text: literal } }), true)
  assert.deepEqual(typed, [literal])
  assert.deepEqual(events, ['input', 'change'])
  const choose = () => run({ action: 'act', move: { action: 'upload', ref: again()[2].ref } })
  assert.equal(await choose(), 'cancelled')
  picked = 'change'
  assert.equal(await choose(), true)
  const replacing = again()[0].ref
  save.isConnected = false
  nodes[0] = new Button()
  assert.equal(run({ action: 'act', move: { action: 'click', ref: replacing } }), false)
  assert.equal(nodes[0].clicked, 0)
})

test('even Full access with automatic approvals requires one fresh decision from the chat or paired phone', async t => {
  const b = bench()
  const root = mkdtempSync(join(tmpdir(), 'hq-controls-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const results: ToolResult[] = [], retired: string[][] = []
  const driver: Driver = {
    id: 'openai', status: async () => ({ id: 'openai', name: 'Demo', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', context: 100000 }], close: async () => {},
    run: input => ({ done: (async () => {
      const tool = input.tools.find(t => t.name === 'browser_control')!
      for (const action of [open, { action: 'inspect' }]) {
        results.push(await tool.run(action, { id: 'c', signal: input.signal, progress() {} }))
      }
      return { reason: 'done' as const }
    })() }),
  }
  const phone = { id: 'fiction', name: 'Test iPad', full: true }
  const mobile: Principal = { device: phone.id, scopes: new Set(), phone }
  const host = new HQHost({
    forgetBrowser: (...parts) => { retired.push(parts) },
    dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2', tools: controlTools(b.desktop), phone: () => phone,
    drivers: { get: () => driver, models: async () => [], list: async () => [], close: async () => {} },
  })
  t.after(() => host.close())
  host.bots.create({ name: 'Otto', model: { provider: 'openai', model: 'sample' }, access: 'full', autoApprove: true })
  host.start()
  const request = (method: string, value: Fields, principal = localPrincipal) => host.request(method, value, principal) as Promise<Record<string, any>>
  const pending = async () => {
    for (let i = 0; i < 100; i++) {
      const [card] = (await request('exec.approval.list', {}, mobile)).approvals
      if (card) return card
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.fail('Expected a pending card')
  }
  await request('chat.send', { sessionKey: session, message: 'Browse', idempotencyKey: 'sent' })
  const first = await pending()
  assert.equal(b.profiles.length, 0)
  assert.deepEqual(first.allowedDecisions, ['allow-once', 'deny'])
  assert.ok(first.request.supervised && first.request.always)
  const decision = { id: first.id, revision: first.revision, decision: 'allow-once' }
  await assert.rejects(request('approval.resolve', { ...decision, decision: 'allow-session' }, mobile))
  await assert.rejects(request('approval.resolve', { ...decision, revision: 'different' }, mobile))
  await request('approval.resolve', decision, mobile)
  const second = await pending()
  assert.notEqual(first.id, second.id)
  await assert.rejects(request('approval.resolve', decision))
  await request('chat.abort', { sessionKey: session })
  assert.ok(b.state.open?.aborted)
  await assert.rejects(request('approval.resolve', { id: second.id, revision: second.revision, decision: 'allow-once' }, mobile))
  assert.equal(results[0].error, undefined)
  await request('sessions.reset', { key: session })
  assert.deepEqual(retired, [['otto', session, first.sessionId]])
})
