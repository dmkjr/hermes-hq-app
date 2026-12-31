import assert from 'node:assert/strict'
import test from 'node:test'
import { HQChat, hqWords } from '../electron/hqHost/chat'
import { OpenClawChat } from '../electron/openClawChat'
import { promptReview } from '../src/shared/questions'
import type { DesktopEvent, Question } from '../src/shared/types'

type Fields = Record<string, unknown>
type Hooks = Parameters<ConstructorParameters<typeof OpenClawChat>[0]>[0]
const profile = 'otto'
const sid = 'agent:otto:main'
const methods = [
  'agents.list', 'sessions.list', 'chat.history', 'chat.send', 'models.list', 'exec.approval.list', 'approval.resolve',
]

function fixture(Client: typeof HQChat | typeof OpenClawChat = HQChat, scopes?: string[]) {
  const events: DesktopEvent[] = []
  const calls: { method: string; params: Fields }[] = []
  let hooks!: Hooks
  const mock: Record<string, (p: Fields) => unknown> = {
    'agents.list': () => ({ defaultId: profile, mainKey: 'main', agents: [{ id: profile, name: 'Otto' }] }),
    'sessions.list': () => ({ sessions: [{ key: sid, agentId: profile, updatedAt: 1710000000000 }] }),
    'chat.history': () => ({
      sessionKey: sid, sessionId: 's1', messages: [],
      sessionInfo: { agentId: profile, modelProvider: 'anthropic', model: 'writer' },
    }),
    'models.list': () => ({ models: [
      { id: 'writer', provider: 'anthropic', name: 'Writer' },
      { id: 'desk', provider: 'custom-0a1b2c3d', name: 'Desk' },
    ] }),
    'exec.approval.list': () => ({ items: [] }),
    'approval.resolve': (p) => ({ ok: true, applied: true, id: p.id }),
  }
  const make = (h: Hooks) => {
    hooks = h
    return {
      ready: true,
      close() {},
      connect: async () => ({ features: { methods }, policy: { maxPayload: 64000 }, auth: { scopes } }),
      async request(method: string, params: Fields = {}) {
        calls.push({ method, params })
        if (!mock[method]) throw Error('Unexpected call ' + method)
        return mock[method](params)
      },
    }
  }
  const emit = (event: DesktopEvent) => void events.push(event)
  const chat = Client === HQChat
    ? new HQChat(make, emit, undefined, (id) => (id === 'custom-0a1b2c3d' ? 'Studio' : undefined))
    : new OpenClawChat(make, emit)
  return {
    chat, events, calls, mock,
    async open() {
      await chat.roster({})
      await chat.open({ profile })
    },
    event: (name: string, payload: Fields) => hooks.onEvent(name, payload),
    asked: () => events.filter((e) => e.kind === 'request').map((e) => (e as { request: Question }).request),
    resolved: () => calls.filter((c) => c.method === 'approval.resolve').map((c) => c.params),
    of: (type: string) => events.filter((e): e is Extract<DesktopEvent, { kind: 'chat' }> => e.kind === 'chat' && e.type === type),
  }
}
const ask = (fields: Fields = {}): Fields => ({
  id: 'ask-1', revision: 'rev-1', kind: 'exec', sessionKey: sid, sessionId: 's1', agentId: profile, runId: 'run-1',
  request: {
    command: 'npm test', cwd: '/Users/me/HQ/Bots/otto', title: 'Run a command', description: 'Checks the project',
    sessionKey: sid, sessionId: 's1', runId: 'run-1',
  },
  allowedDecisions: ['allow-once', 'allow-session', 'deny'], createdAtMs: Date.now(), expiresAtMs: Date.now() + 60000,
  ...fields,
})
const reply = (q: Question, value: string, more: Fields = {}) =>
  ({ profile, sid, id: q.id, type: 'approval', rpc: true, value, generation: q.generation, frame: q.frame, review: promptReview(q), ...more }) as never

test('A decision reaches the host with the exact revision the person read, once', async () => {
  const f = fixture()
  await f.open()
  // The Bot asks before it has written anything.
  f.event('exec.approval.requested', ask())
  const [q] = f.asked()
  assert.equal(q.title, 'Run a command')
  assert.equal(q.detail, 'Checks the project\nnpm test\n/Users/me/HQ/Bots/otto')
  assert.deepEqual(q.choices, ['once', 'session', 'deny'])
  const [first, second] = await Promise.allSettled([f.chat.answer(reply(q, 'session')), f.chat.answer(reply(q, 'deny'))])
  assert.equal(first.status, 'fulfilled')
  assert.equal(second.status, 'rejected')
  assert.deepEqual(f.resolved(), [{ id: 'ask-1', revision: 'rev-1', decision: 'allow-session' }])
  f.event('exec.approval.resolved', { id: 'ask-1', sessionKey: sid })
  assert.equal(f.of('approval.settled').length, 1)
  await assert.rejects(f.chat.answer(reply(q, 'once')), /no longer pending/)
})

test('Each choice becomes its own decision, and only offered ones are taken', async () => {
  for (const [value, decision] of [['once', 'allow-once'], ['deny', 'deny']]) {
    const f = fixture()
    await f.open()
    f.event('exec.approval.requested', ask({ allowedDecisions: ['allow-once', 'allow-always', 'deny'] }))
    const [q] = f.asked()
    assert.deepEqual(q.choices, ['once', 'deny'])
    for (const wrong of ['session', 'always', 'allow-once', 'constructor', ''])
      await assert.rejects(f.chat.answer(reply(q, wrong)), /available decision/)
    await f.chat.answer(reply(q, value))
    assert.deepEqual(f.resolved().map((p) => p.decision), [decision])
  }
})

test('Anything that does not match the displayed request is refused before it travels', async () => {
  const f = fixture()
  await f.open()
  f.event('exec.approval.requested', ask())
  const [q] = f.asked()
  for (const more of [{ frame: 'other' }, { generation: q.generation + 1 }, { review: 'other' }, { rpc: false }])
    await assert.rejects(f.chat.answer(reply(q, 'once', more)), /request changed/i)
  await assert.rejects(f.chat.answer(reply(q, 'once', { reason: 'because' })), /reason/)
  await assert.rejects(f.chat.answer(reply(q, 'once', { sid: 'agent:otto:hq-other' })), /changed/)

  // The same words with a new revision are a new request.
  f.event('exec.approval.requested', ask({ revision: 'rev-2' }))
  const again = f.asked()[1]
  assert.notEqual(again.frame, q.frame)
  await assert.rejects(f.chat.answer(reply(q, 'once')), /request changed/i)
  assert.deepEqual(f.resolved(), [])
  await f.chat.answer(reply(again, 'once'))
  assert.equal(f.resolved()[0].revision, 'rev-2')
})

test('A request without a revision, or past its time, cannot be allowed', async (t) => {
  const f = fixture()
  await f.open()
  f.event('exec.approval.requested', ask({ revision: undefined }))
  const [q] = f.asked()
  assert.deepEqual(q.choices, [])
  await assert.rejects(f.chat.answer(reply(q, 'once')), /available decision/)

  f.event('exec.approval.requested', ask())
  const live = f.asked()[1]
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120000 })
  await assert.rejects(f.chat.answer(reply(live, 'once')), /expired/)
  assert.deepEqual(f.resolved(), [])
})

test('A refused decision keeps the card, so the person can try again', async () => {
  const f = fixture()
  await f.open()
  f.event('exec.approval.requested', ask())
  const [q] = f.asked()
  f.mock['approval.resolve'] = () => { throw Error('Connection lost.') }
  await assert.rejects(f.chat.answer(reply(q, 'once')), /Connection lost/)
  f.mock['approval.resolve'] = () => ({ applied: false })
  await assert.rejects(f.chat.answer(reply(q, 'once')), /request changed/i)
  f.mock['approval.resolve'] = () => ({ ok: true })
  await f.chat.answer(reply(q, 'once'))
  assert.equal(f.of('approval.settled').length, 1)
})

test('A real OpenClaw request still offers nothing to answer here', async () => {
  const f = fixture(OpenClawChat)
  await f.open()
  f.event('chat', { state: 'delta', sessionKey: sid, runId: 'run-1', deltaText: 'Hi' })
  f.event('exec.approval.requested', ask())
  const [q] = f.asked()
  assert.deepEqual(q.choices, [])
  assert.equal(q.title, 'Allow OpenClaw to run this command?')
  await assert.rejects(f.chat.answer(reply(q, 'once')), /respond in OpenClaw/)
  assert.deepEqual(f.resolved(), [])
})

test('A failed reply says why in the host’s own words, without control characters', async () => {
  const f = fixture()
  await f.open()
  f.event('chat', { state: 'delta', sessionKey: sid, runId: 'run-1', deltaText: 'Hi' })
  f.event('chat', { state: 'error', sessionKey: sid, runId: 'run-1', errorMessage: 'Your plan’s limit is\n\u202ereached.' })
  assert.equal((f.of('error')[0].payload as Fields).message, 'Your plan’s limit is reached.')

  f.event('chat', { state: 'delta', sessionKey: sid, runId: 'run-2', deltaText: 'Hi' })
  f.event('chat', { state: 'error', sessionKey: sid, runId: 'run-2' })
  assert.equal((f.of('error')[1].payload as Fields).message, 'HQ couldn’t finish this reply.')

  f.mock['chat.history'] = () => ({
    sessionKey: sid, sessionId: 's1', sessionInfo: { agentId: profile },
    messages: [{ role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Sign in to Codex first.', timestamp: 1, __openclaw: { id: 'm1' } }],
  })
  const page = await f.chat.history({ profile, sid, cursor: '' })
  assert.equal(page.rows.find((row) => row.role === 'error')?.text, 'Sign in to Codex first.')
})

test('A reopened chat still offers to try its last reply again, but not one the person wrote after', async () => {
  const row = (id: string, fields: Fields) => ({ timestamp: 1, __openclaw: { id }, ...fields })
  const failed = row('m1', { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Garden server couldn’t be reached.' })
  const saved = async (Client: typeof HQChat | typeof OpenClawChat, ...messages: Fields[]) => {
    const f = fixture(Client)
    f.mock['chat.history'] = () => ({ sessionKey: sid, sessionId: 's1', sessionInfo: { agentId: profile }, messages })
    await f.open()
    const page = await f.chat.history({ profile, sid, cursor: '' })
    return page.rows.find((one) => one.role === 'error')!.recovery
  }
  assert.ok(await saved(HQChat, failed))
  assert.equal(await saved(HQChat, failed, row('m2', { role: 'user', content: 'Never mind' })), undefined)
  assert.equal(await saved(OpenClawChat, failed), undefined)
})

test('No sentence names OpenClaw, and models are grouped under plain names', async () => {
  assert.equal(hqWords('OpenClaw couldn’t load the chat list.'), 'HQ couldn’t load the chat list.')
  assert.equal(hqWords('OpenClaw notes.pdf is too large for this OpenClaw gateway.'), 'OpenClaw notes.pdf is too large to send.')
  assert.equal(hqWords('Everything is fine.'), 'Everything is fine.')
  const f = fixture()
  await f.open()
  const options = (await f.chat.rpc(profile, 'model.options', { session_id: sid } as never)) as { providers: { name: string }[] }
  assert.deepEqual(options.providers.map((p) => p.name).sort(), ['Anthropic', 'Studio'])
  f.mock['agents.list'] = () => ({ agents: [] })
  await assert.rejects(f.chat.roster({}), (error: Error) => !/OpenClaw/.test(error.message))
})
