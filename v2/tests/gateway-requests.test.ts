import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import test, { type TestContext } from 'node:test'
import { conversationClient } from '../electron/conversationClient'
import { Files } from '../electron/files'
import { Hermes } from '../electron/gateway'
import { GatewayRequests, answerFor } from '../electron/gatewayRequests'
import { GatewaySourceBroker } from '../electron/gatewaySourceBroker'
import type { LinkedClient } from '../electron/linkedChat'
import {
  requestChanged,
  requestExpired,
  requestReadOnly,
  requestSending,
  requestUnconfirmed,
  type GatewayAnswer,
} from '../src/shared/gatewayRequests'
import { emptyThread } from '../src/shared/messages'
import { explainFirst, presentQuestion, promptReview } from '../src/shared/questions'
import { allowsRead } from '../src/shared/readOnly'
import type { Bot, Chat, DesktopEvent, Ops, Question } from '../src/shared/types'
import { JsonRpcRequestChannel, type JsonRpcTransport } from '../vendor/hermes/json-rpc-channel'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'

const approval = (patch: Partial<Question> = {}, payload: Record<string, unknown> = {}): Question =>
  presentQuestion(
    { id: 'request-1', frame: 'frame-1', type: 'approval', generation: 1, title: 'mv notes archive', rpc: true, ...patch },
    { request_id: 'request-1', command: 'mv notes archive', choices: ['once', 'session', 'always', 'deny'], ...payload },
  )
const question = (patch: Partial<Question> = {}): Question => ({
  id: 'ask-1', type: 'clarify', generation: 1, title: 'Which folder?', choices: ['Notes', 'Archive'], ...patch,
})

/** Two saved gateways with the same Bot name, the same chat id and the same request id. */
function fixture(options: { engine?: 'openclaw'; hq?: boolean } = {}) {
  let now = 100_000
  const sources = ['A', 'B'].map((id) => ({
    id, name: id, generation: '1', permissions: 'write',
    read: async () => ({ state: 'online' as const, bots: [] }), close() {},
  }))
  const broker = new GatewaySourceBroker(() => sources)
  const gate = (prompts: Question[]) => ({
    prompts, bots: [{ id: 'juno', name: 'Juno' } as Bot], online: true, locked: false,
    chat: {} as Partial<Chat>, chats: [{ profile: 'juno', sid: 'same-chat', main: true }],
    answer: undefined as undefined | ((q: Ops['answer'][0]) => Promise<unknown>),
    open: undefined as undefined | (() => Promise<void>),
    roster: undefined as undefined | (() => Promise<void>),
    emit: (_: DesktopEvent) => {}, opened: 0, closed: 0,
  })
  const gates: Record<string, ReturnType<typeof gate>> = { A: gate([approval()]), B: gate([approval()]) }
  const answers: { gateway: string; input: Ops['answer'][0] }[] = []
  const marks: Record<string, { profile: string; sid: string }[]> = {}
  let changed = 0
  let shared = true
  let ownLock = false
  const requests = new GatewayRequests(
    {
      shares: (id) => shared && sources.some((s) => s.id === id),
      locked: (id) => ownLock || gates[id].locked,
      readOnly: () => ownLock,
      gateways: async () =>
        sources.map((s) => ({
          id: s.id, name: 'Studio ' + s.id, openClaw: options.engine === 'openclaw', ...(options.hq && { hq: true }), online: gates[s.id].online,
          waiting: marks[s.id] ?? gates[s.id].chats,
        })),
      changed: () => changed++,
      create: (id, notify) =>
        conversationClient(broker, 'account-' + id, id, (source, check): LinkedClient => {
          const g = gates[source]
          g.emit = notify
          return {
            roster: async () => { await g.roster?.(); return g.bots },
            waiting: options.engine ? undefined : async () => ({ busy: true, chats: g.chats }),
            mainSession: async () => 'same-chat',
            open: async ({ profile, sid }) => {
              g.opened++
              await g.open?.()
              return { ...emptyThread(profile), sid, generation: 1, prompts: [...g.prompts], ...g.chat } as unknown as Chat
            },
            answer: async (input) => {
              check()
              answers.push({ gateway: source, input })
              const result = g.answer ? await g.answer(input) : { question: g.prompts[0] }
              if (!g.answer) g.prompts = g.prompts.filter((p) => p.id !== input.id)
              return result
            },
            send: async () => { throw Error('Nothing is sent from this card.') },
            close: () => { g.closed++ },
          }
        }),
    },
    () => now,
  )
  const list = async () => (await requests.request({ action: 'list' })).list!
  const answer = (a: GatewayAnswer) => requests.request({ action: 'answer', ...a })
  const wait = (ms: number) => { now += ms }
  /** Shown long enough to have been read. */
  const read = async () => {
    const value = await list()
    wait(1000)
    return value
  }
  return { sources, gates, marks, answers, requests, list, read, answer, wait, changes: () => changed, share: (v: boolean) => { shared = v }, lock: (v: boolean) => { ownLock = v } }
}
const settle = () => new Promise((done) => setTimeout(done, 5))

test('two gateways with the same Bot, chat and request: each answer reaches only its own gateway', async () => {
  const f = fixture()
  const { requests } = await f.read()
  assert.deepEqual(requests.map((r) => [r.name, r.bot, r.question?.title]), [
    ['Studio A', 'Juno', 'mv notes archive'], ['Studio B', 'Juno', 'mv notes archive'],
  ])
  assert.notEqual(requests[0].ticket, requests[1].ticket)
  assert.equal(f.answers.length, 0, 'listing answers nothing')
  await f.answer({ ticket: requests[1].ticket, value: 'once' })
  assert.deepEqual(f.answers.map((a) => [a.gateway, a.input.profile, a.input.sid, a.input.id, a.input.value]), [
    ['B', 'juno', 'same-chat', 'request-1', 'once'],
  ])
  assert.equal(f.answers[0].input.review, promptReview(approval()))
  assert.equal(f.answers[0].input.frame, 'frame-1')
  await settle()
  const left = await f.list()
  assert.deepEqual(left.requests.map((r) => r.name), ['Studio A'])
  await f.answer({ ticket: left.requests[0].ticket, value: 'deny' })
  assert.deepEqual(f.answers.map((a) => [a.gateway, a.input.value]), [['B', 'once'], ['A', 'deny']])
  f.requests.close()
})

test('the window only gets words and a ticket, and extra fields it sends are ignored', async () => {
  const f = fixture()
  const { requests } = await f.read()
  assert.equal(requests[0].question!.id, requests[0].ticket)
  assert.equal(requests[0].question!.frame, requests[0].ticket)
  await f.answer({
    ticket: requests[0].ticket, value: 'deny', gateway: 'B', profile: 'ivy', sid: 'another', id: 'other', frame: 'x', review: 'y',
  } as never)
  assert.deepEqual(f.answers.map((a) => [a.gateway, a.input.profile, a.input.sid, a.input.id]), [['A', 'juno', 'same-chat', 'request-1']])
  for (const ticket of ['', 'request-1', 'frame-1', undefined, { ticket: requests[1].ticket }])
    await assert.rejects(f.answer({ ticket, value: 'once' } as never), { message: requestChanged })
  assert.equal(f.answers.length, 1)
  f.requests.close()
})

test('a changed request is refused and the new one is never answered in its place', async () => {
  const f = fixture()
  const { requests } = await f.read()
  f.gates.B.prompts = [approval({ title: 'rm -r notes' }, { command: 'rm -r notes' })]
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'once' }), { message: requestChanged })
  // The same words under a new delivery are a new request as well.
  f.gates.A.prompts = [approval({ frame: 'frame-2' })]
  await assert.rejects(f.answer({ ticket: requests[0].ticket, value: 'once' }), { message: requestChanged })
  assert.deepEqual(f.answers, [])
  await settle()
  const next = await f.list()
  assert.ok(next.requests.some((r) => r.question?.title === 'rm -r notes'))
  assert.ok(next.requests.every((r) => !requests.some((old) => old.ticket === r.ticket)))
  f.requests.close()
})

test('a request answered elsewhere, a different chat, an archived chat or a removed Bot is refused', async () => {
  const changes: ((g: ReturnType<typeof fixture>['gates'][string]) => void)[] = [
    (g) => { g.prompts = [] },
    (g) => { g.chat = { sid: 'another-chat' } },
    (g) => { g.chat = { archived: true } },
    (g) => { g.bots = [] },
    (g) => { g.bots = [{ id: 'juno', name: 'Juno', hidden: true } as Bot] },
    (g) => { g.prompts = [approval(), approval()] },
  ]
  for (const change of changes) {
    const f = fixture()
    const { requests } = await f.read()
    change(f.gates.B)
    await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'once' }), { message: requestChanged })
    assert.deepEqual(f.answers, [])
    f.requests.close()
  }
})

test('an expired request is refused, before and during its last check', async () => {
  const f = fixture()
  f.gates.A.prompts = [approval({ expiresAt: 105_000 })]
  f.gates.B.prompts = [approval({ expiresAt: 105_000 })]
  const { requests } = await f.read()
  f.gates.B.open = async () => f.wait(10_000)
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'once' }), { message: requestExpired })
  await assert.rejects(f.answer({ ticket: requests[0].ticket, value: 'once' }), { message: requestExpired })
  assert.deepEqual(f.answers, [])
  f.requests.close()
})

test('a removed gateway, a new sign-in, changed permissions or sharing turned off ends every ticket', async () => {
  const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
    (f) => { f.sources.pop() },
    (f) => { f.sources[1].generation = '2' },
    (f) => { f.sources[1].permissions = 'read' },
    (f) => f.share(false),
    (f) => f.requests.invalidate('B'),
    (f) => f.requests.close(),
  ]
  for (const change of changes) {
    const f = fixture()
    const { requests } = await f.read()
    change(f)
    await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'once' }), { message: requestChanged })
    // And also when it happens while the gateway is being asked once more.
    const g = fixture()
    const shown = (await g.read()).requests
    g.gates.B.open = async () => change(g)
    await assert.rejects(g.answer({ ticket: shown[1].ticket, value: 'once' }), { message: requestChanged })
    assert.deepEqual([...f.answers, ...g.answers], [])
    f.requests.close()
    g.requests.close()
  }
})

test('a read-only gateway shows its request and offers no answer', async () => {
  const f = fixture()
  const { requests } = await f.read()
  f.gates.B.locked = true
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'deny' }), { message: requestReadOnly })
  const next = await f.list()
  assert.deepEqual(next.requests.map((r) => [r.name, r.blocked, r.question?.title]), [
    ['Studio A', undefined, 'mv notes archive'], ['Studio B', 'gateway', 'mv notes archive'],
  ])
  // Locked while the answer is on its way to the last check.
  f.gates.A.open = async () => { f.gates.A.locked = true }
  await assert.rejects(f.answer({ ticket: requests[0].ticket, value: 'deny' }), { message: requestReadOnly })
  assert.deepEqual(f.answers, [])
  // The gateway itself can say so too, and so can one chat.
  const g = fixture()
  g.gates.A.bots = [{ id: 'juno', name: 'Juno', gatewayReadOnly: true } as Bot]
  g.gates.B.chat = { readonly: 'This conversation is available to read only.' }
  const own = await g.read()
  assert.deepEqual(own.requests.map((r) => r.blocked), ['gateway', 'chat'])
  for (const r of own.requests) await assert.rejects(g.answer({ ticket: r.ticket, value: 'deny' }), { message: requestReadOnly })
  assert.deepEqual(g.answers, [])
  assert.equal(allowsRead('gatewayRequests', { action: 'list' }), true)
  assert.equal(allowsRead('gatewayRequests', { action: 'answer', ticket: 'x', value: 'deny' }), false)
  f.requests.close()
  g.requests.close()
})

test('a read-only window says that it is the reason, not the gateway of the request', async () => {
  const f = fixture()
  const { requests } = await f.read()
  f.lock(true)
  assert.deepEqual((await f.list()).requests.map((r) => [r.name, r.blocked, !!r.question]), [
    ['Studio A', 'window', true], ['Studio B', 'window', true],
  ])
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'deny' }), { message: requestReadOnly })
  f.lock(false)
  f.gates.A.locked = true
  assert.deepEqual((await f.list()).requests.map((r) => r.blocked), ['gateway', undefined])
  await f.answer({ ticket: requests[1].ticket, value: 'deny' })
  assert.deepEqual(f.answers.map((a) => a.gateway), ['B'])
  f.requests.close()
})

test('a slow gateway holds nobody back, is named as still being checked, and follows once', async () => {
  const f = fixture()
  let finish = () => {}
  f.gates.B.roster = () => new Promise((done) => { finish = done })
  const first = await f.list()
  assert.deepEqual([first.requests.map((r) => r.name), first.checking, first.unchecked], [['Studio A'], ['Studio B'], []])
  await f.list()
  assert.equal(f.changes(), 0)
  finish()
  await settle()
  assert.equal(f.changes(), 1)
  const next = await f.list()
  assert.deepEqual([next.requests.length, next.checking, next.unchecked], [2, [], []])
  // Slow again later: what is known stays, and an unchanged answer says nothing.
  f.wait(5000)
  assert.equal((await f.list()).requests.length, 2)
  finish()
  await settle()
  assert.equal(f.changes(), 1)
  // One that fails late is named as not checked.
  const g = fixture()
  let fail = (_: Error) => {}
  g.gates.B.roster = () => new Promise((_, no) => { fail = no })
  assert.deepEqual((await g.list()).checking, ['Studio B'])
  fail(Error('No answer'))
  await settle()
  assert.equal(g.changes(), 1)
  assert.deepEqual((await g.list()).unchecked, ['Studio B'])
  f.requests.close()
  g.requests.close()
})

test('a second click, and a second card, never send twice', async () => {
  const f = fixture()
  const { requests } = await f.read()
  let finish = () => {}
  f.gates.B.answer = () => new Promise<void>((done) => { finish = done })
  const first = f.answer({ ticket: requests[1].ticket, value: 'once' })
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'deny' }), { message: requestSending })
  await settle()
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'once' }), { message: requestSending })
  finish()
  await first
  await settle()
  // Hermes still lists it until it confirms. It is shown as sent, without a decision.
  const next = await f.list()
  const again = next.requests.find((r) => r.name === 'Studio B')!
  assert.equal(again.question!.approvalSent, true)
  f.wait(1000)
  await assert.rejects(f.answer({ ticket: again.ticket, value: 'once' }), /already sent/)
  assert.equal(f.answers.length, 1)
  f.requests.close()
})

test('an answer that was not confirmed is never offered or sent again, also after reconnecting', async () => {
  const f = fixture()
  const { requests } = await f.read()
  f.gates.B.answer = async () => { throw Error('Hermes did not confirm the decision. Check the chat before continuing.') }
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'once' }), { message: requestUnconfirmed })
  await settle()
  f.requests.invalidate('B')
  const again = (await f.read()).requests.find((r) => r.name === 'Studio B')!
  assert.equal(again.question!.approvalSent, true)
  await assert.rejects(f.answer({ ticket: again.ticket, value: 'once' }), /already sent/)
  assert.equal(f.answers.length, 1)
  // A lease that ends right after the answer left proves nothing either.
  const g = fixture()
  const shown = (await g.read()).requests
  g.gates.B.answer = async () => { g.sources[1].generation = '2' }
  await assert.rejects(g.answer({ ticket: shown[1].ticket, value: 'once' }), { message: requestUnconfirmed })
  f.requests.close()
  g.requests.close()
})

test('a refusal by Hermes lets the same request be reviewed and answered again', async () => {
  const f = fixture()
  const { requests } = await f.read()
  f.gates.B.answer = async () => { throw Error('Hermes did not accept this answer. Review the request and try again.') }
  await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'once' }), /did not accept/)
  f.gates.B.answer = undefined
  await settle()
  const again = (await f.read()).requests.find((r) => r.name === 'Studio B')!
  assert.notEqual(again.ticket, requests[1].ticket)
  assert.equal(again.question!.approvalSent, undefined)
  await f.answer({ ticket: again.ticket, value: 'once' })
  assert.equal(f.answers.length, 2)
  f.requests.close()
})

test('who was first is said as it is, never as an answer that may have arrived', async () => {
  for (const words of ['Already allowed on Otto’s iPhone.', 'Already declined on your Mac.', 'You replied instead.', 'The reply was stopped, so this was not allowed.']) {
    const f = fixture()
    const { requests } = await f.read()
    f.gates.B.answer = async () => { throw Error(words) }
    await assert.rejects(f.answer({ ticket: requests[1].ticket, value: 'deny' }), { message: words })
    f.requests.close()
  }
})

test('only the offered decisions of each kind are accepted, and nothing right after it appears', async () => {
  const f = fixture()
  const kinds: [Record<string, unknown>, string[]][] = [
    [{ kind: 'command' }, ['once', 'session', 'always', 'deny']],
    [{ kind: 'access', path: '/Users/me/notes', access: 'read' }, ['once', 'always', 'deny']],
    [{ kind: 'network', host: 'example.com' }, ['once', 'always', 'deny']],
    [{ kind: 'schedule_edit', description: 'Run at nine' }, ['once', 'deny']],
    [{ kind: 'something_new' }, ['deny']],
    [{ kind: 'schedule' }, ['deny']],
  ]
  f.gates.A.online = false
  for (const [payload, choices] of kinds) {
    const prompt = approval({ id: 'r-' + payload.kind, frame: 'f-' + payload.kind }, { request_id: 'r-' + payload.kind, ...payload })
    f.gates.B.prompts = [prompt]
    f.wait(5000)
    const { requests: [r] } = await f.list()
    assert.deepEqual(r.question!.choices, choices)
    if (choices.includes('once')) await assert.rejects(f.answer({ ticket: r.ticket, value: 'once' }), /Review the current request first/)
    f.wait(1000)
    for (const value of ['once', 'session', 'always', 'yes', ''].filter((v) => !choices.includes(v)))
      await assert.rejects(f.answer({ ticket: r.ticket, value }), /available decision/)
  }
  assert.deepEqual(f.answers, [])
  f.requests.close()
})

test('listed jobs must be chosen, and only from the list', async () => {
  const f = fixture()
  f.gates.A.online = false
  f.gates.B.prompts = [approval({}, {
    kind: 'schedule', description: 'Two jobs', jobs: [{ index: 1, name: 'Morning' }, { index: 2, name: 'Evening' }],
  })]
  const { requests: [r] } = await f.read()
  assert.equal(r.question!.title, 'Schedule these jobs?')
  await assert.rejects(f.answer({ ticket: r.ticket, value: 'once' }), /at least one job/)
  await assert.rejects(f.answer({ ticket: r.ticket, value: 'once', include: [3] }), /listed jobs/)
  await f.answer({ ticket: r.ticket, value: 'once', include: [2] })
  assert.deepEqual(f.answers.map((a) => a.input.include), [[2]])
  f.requests.close()
})

test('questions: choice, own words, dismissing, saved parts and asking for context', () => {
  assert.deepEqual(answerFor(question(), { ticket: '', value: 'Archive' }), { value: 'Archive' })
  assert.throws(() => answerFor(question(), { ticket: '', value: ' ' }))
  assert.throws(() => answerFor(question(), { ticket: '', value: 'x'.repeat(16001) }))
  assert.throws(() => answerFor(question({ multi: true }), { ticket: '', value: 'Notes' }))
  assert.deepEqual(answerFor(question({ multi: true }), { ticket: '', value: '["Notes"]' }), { value: '["Notes"]' })
  assert.deepEqual(answerFor(question({ multi: true }), { ticket: '', value: explainFirst }), { value: explainFirst })
  assert.deepEqual(answerFor(question(), { ticket: '', value: '', dismiss: true }), { value: '', dismiss: true })
  assert.throws(() => answerFor(approval(), { ticket: '', value: '', dismiss: true }))
  assert.throws(() => answerFor(question(), { ticket: '', value: 'Notes', dismiss: true }))
  const two = question({ rpc: true, questions: [
    { qid: 'one', question: 'Where?', choices: ['Notes', 'Archive (Recommended)'], closed: true },
    { qid: 'two', question: 'When?', choices: [], optional: true },
  ] as never })
  assert.deepEqual(answerFor(two, { ticket: '', value: '', answers: { one: 'Archive', two: undefined } }).answers, { one: 'Archive', two: null })
  assert.throws(() => answerFor(two, { ticket: '', value: '', answers: { one: 'Elsewhere' } }))
  assert.throws(() => answerFor(two, { ticket: '', value: '', answers: { one: 'Notes', three: 'x' } }))
  assert.throws(() => answerFor(two, { ticket: '', value: '', answers: {} }))
  assert.throws(() => answerFor(two, { ticket: '', value: '' }))
  assert.deepEqual(answerFor(two, { ticket: '', value: '', lock: { qid: 'one', answer: null } }).lock, { qid: 'one', answer: null })
  assert.throws(() => answerFor(two, { ticket: '', value: '', lock: { qid: 'three', answer: null } }))
  assert.throws(() => answerFor({ ...two, locked: { one: 'Notes' } }, { ticket: '', value: '', lock: { qid: 'one', answer: 'Archive' } }))
  assert.deepEqual(answerFor({ ...two, locked: { one: 'Notes' } }, { ticket: '', value: '', answers: { one: 'Archive', two: 'Now' } }).answers, { one: 'Notes', two: 'Now' })
  assert.deepEqual(answerFor(two, { ticket: '', value: explainFirst, answers: { one: explainFirst, two: null } }).answers, { one: explainFirst, two: null })
})

test('a question with several parts keeps its ticket while parts are saved', async () => {
  const f = fixture()
  f.gates.A.online = false
  const two = question({ rpc: true, frame: 'q', questions: [{ qid: 'one', question: 'Where?' }, { qid: 'two', question: 'When?' }] as never })
  f.gates.B.prompts = [two]
  f.gates.B.answer = async ({ lock }) => {
    two.locked = { ...two.locked, [lock!.qid]: lock!.answer }
    const remaining = ['one', 'two'].filter((q) => !Object.hasOwn(two.locked!, q))
    if (!remaining.length) f.gates.B.prompts = []
    return { question: two, remaining }
  }
  const { requests: [r] } = await f.read()
  assert.deepEqual(await f.answer({ ticket: r.ticket, value: '', lock: { qid: 'one', answer: 'Notes' } }), { remaining: ['two'] })
  await settle()
  const { requests: [next] } = await f.list()
  assert.equal(next.ticket, r.ticket)
  assert.deepEqual(next.question!.locked, { one: 'Notes' })
  assert.deepEqual(await f.answer({ ticket: r.ticket, value: '', lock: { qid: 'two', answer: null } }), {})
  await settle()
  assert.deepEqual((await f.list()).requests, [])
  f.requests.close()
})

test('OpenClaw approvals are shown and settled in OpenClaw', async () => {
  const f = fixture({ engine: 'openclaw' })
  const { requests } = await f.read()
  assert.deepEqual(requests.map((r) => [r.openClaw, r.question!.choices]), [[true, []], [true, []]])
  for (const value of ['once', 'deny']) await assert.rejects(f.answer({ ticket: requests[0].ticket, value }), /available decision/)
  assert.deepEqual(f.answers, [])
  f.requests.close()
})

test('passwords, codes, connections and this Mac are named without their words and take no answer', async () => {
  const f = fixture()
  f.gates.A.online = false
  f.gates.B.prompts = (['secret', 'sudo', 'connection', 'device'] as const).map((type) => ({
    id: type, frame: type, type, generation: 1, title: 'private words', detail: 'more private words', rpc: true,
  }))
  const { requests } = await f.read()
  assert.equal(requests.length, 4)
  assert.ok(!JSON.stringify(requests).includes('private words'))
  assert.ok(requests.every((r) => r.ownChat && !r.question))
  for (const r of requests) await assert.rejects(f.answer({ ticket: r.ticket, value: 'approve' }), { message: requestChanged })
  assert.deepEqual(f.answers, [])
  f.requests.close()
})

test('gateways that are closed, asleep or fail are named as not checked, and are not connected', async () => {
  const f = fixture()
  f.gates.A.online = false
  f.gates.B.open = async () => { throw Error('No answer') }
  const one = await f.list()
  assert.deepEqual([one.read, one.unchecked], [['B'], ['Studio A']])
  assert.equal(f.gates.A.opened, 0)
  assert.deepEqual(one.requests.map((r) => [r.sid, r.question, r.ownChat]), [['same-chat', undefined, undefined]])
  await assert.rejects(f.answer({ ticket: one.requests[0].ticket, value: 'once' }), { message: requestChanged })
  f.gates.B.emit({ kind: 'connection', profile: 'juno', state: 'offline' })
  assert.deepEqual((await f.list()).unchecked, ['Studio A', 'Studio B'])
  f.requests.close()
  assert.equal(f.gates.B.closed, 1)
  assert.equal(f.requests.uses('B'), false)
})

test('a chat only the Bots list marks is opened too, and an old mark without a request shows nothing', async () => {
  const f = fixture()
  const { chats } = f.gates.B
  f.gates.A.online = false
  f.gates.B.chats = []
  f.marks.B = chats
  assert.equal((await f.list()).requests[0].question?.title, 'mv notes archive')
  f.gates.B.prompts = []
  f.wait(5000)
  assert.deepEqual((await f.list()).requests, [])
  f.requests.close()
})

test('a new request there is read again, and a repeated delivery is not', async () => {
  const f = fixture()
  await f.read()
  const before = f.gates.B.opened
  f.wait(5000)
  f.gates.B.emit({ kind: 'request', profile: 'juno', sid: 'same-chat', request: approval() })
  await new Promise((done) => setTimeout(done, 450))
  assert.equal(f.gates.B.opened, before)
  const next = approval({ id: 'request-2', frame: 'frame-9' }, { request_id: 'request-2' })
  f.gates.B.prompts.push(next)
  f.gates.B.emit({ kind: 'request', profile: 'juno', sid: 'same-chat', request: next })
  await new Promise((done) => setTimeout(done, 450))
  assert.equal(f.changes(), 1)
  assert.equal((await f.list()).requests.filter((r) => r.name === 'Studio B').length, 2)
  assert.deepEqual(f.answers, [], 'nothing is answered on its own')
  f.requests.close()
})

type Open = { id: string; method: string; params: Record<string, unknown> }
/** The real chat client and request channel, on a gateway that asks with server requests.
 * As the app's client does, each resume delivers what is open twice: with the reply and after it. */
function served(t: TestContext, open: Open[]) {
  const state = { open, resumes: 0, answers: [] as { id: string; result?: unknown; error?: { code: number } }[], locks: [] as unknown[] }
  const events: DesktopEvent[] = []
  let notify = (_: DesktopEvent) => {}
  const info = { profile_name: 'juno', source: 'gui' }
  const reply = (method: string, params: Record<string, unknown>): unknown => {
    if (method === 'client.capabilities') return { declines_not_shown: true }
    if (method === 'clarify.lock') { state.locks.push(params); return { status: 'ok' } }
    if (method === 'session.resume') {
      state.resumes++
      return {
        session_id: params.session_id, info, messages: [], prompts: [], authority_epoch: 1, execution_generation: 1,
        last_sequence: 0, replay_epoch: 'e', revision: 1, subscription_id: 's', open_requests: structuredClone(state.open),
      }
    }
    return { session_id: params.session_id, available: true, rows: [], messages: [], has_more: false, info }
  }
  const client = new EventEmitter() as EventEmitter & Record<string, unknown>
  const channel = new JsonRpcRequestChannel()
  const send = (frame: Record<string, unknown>) => channel.handleFrame(JSON.stringify({ jsonrpc: '2.0', ...frame }))
  Object.assign(client, {
    start() {}, drain() {}, holdAttach: () => () => {}, settleAttach() {}, kill() { client.removeAllListeners() },
    request: async (method: string, params: Record<string, unknown>) => {
      const result = await channel.request<{ open_requests?: Open[] }>(method, params)
      if (method === 'session.resume')
        for (const r of result.open_requests ?? []) channel.deliverRequest(r.id, r.method, r.params, true)
      return result
    },
  })
  channel.onRequest((request) => { client.emit('request', request) })
  channel.attach({ send: (text: string) => {
    const row = JSON.parse(text)
    if (!row.method) {
      state.answers.push(row)
      state.open = state.open.filter((r) => r.id !== row.id)
    } else queueMicrotask(() => send({ id: row.id, result: reply(row.method, row.params) }))
  } } as JsonRpcTransport)
  send({ method: 'event', params: { type: 'gateway.ready', payload: {} } })
  const hermes = new Hermes(new Files(tmpdir()), (event) => { events.push(event); notify(event) }, () => client as unknown as GatewayClient)
  hermes.onlooker = true
  hermes.profiles.rows.set('juno', {} as never)
  let now = 100_000
  let changed = 0
  const requests = new GatewayRequests({
    shares: () => true, locked: () => false, readOnly: () => false, changed: () => changed++,
    gateways: async () => [{ id: 'A', name: 'Studio', openClaw: false, online: true, waiting: state.open.length ? [{ profile: 'juno', sid: 'chat' }] : [] }],
    create: (_, emit): LinkedClient => {
      notify = emit
      return {
        roster: async () => [{ id: 'juno', name: 'Juno' } as Bot],
        mainSession: async () => 'chat',
        open: (input) => hermes.open(input, true),
        answer: (input) => hermes.answer(input),
        send: async () => { throw Error('Nothing is sent from this card.') },
        close: () => {},
      }
    },
  }, () => now)
  t.after(() => { requests.close(); hermes.close(); channel.detach(Error('done') as never) })
  const list = async () => {
    now += 5000
    const rows = (await requests.request({ action: 'list' })).list!.requests
    now += 1000
    return rows
  }
  return {
    state, events, hermes, list, changes: () => changed,
    ask: (r: Open) => send(r),
    answer: (a: GatewayAnswer) => requests.request({ action: 'answer', ...a }),
  }
}
const served1: Open = { id: 'server-1', method: 'approval', params: {
  session_id: 'chat', request_id: 'approval-1', command: 'mv notes archive', choices: ['once', 'session', 'always', 'deny'], execution_generation: 1,
} }
const served2: Open = { id: 'server-2', method: 'clarify', params: { session_id: 'chat', questions: [
  { qid: 'one', question: 'Where?', choices: ['Notes', 'Archive'] }, { qid: 'two', question: 'When?', choices: [] },
] } }

test('a server request keeps its ticket on every read and is answered once', async (t) => {
  for (const [open, answer, result] of [
    [served1, { value: 'once' }, { choice: 'once' }],
    [served2, { value: '', answers: { one: 'Archive', two: 'Today' } }, { answers: { one: 'Archive', two: 'Today' } }],
  ] as const) {
    const f = served(t, [open])
    const [first] = await f.list()
    assert.ok(first.question, open.method)
    for (let i = 0; i < 3; i++) assert.deepEqual((await f.list()).map((r) => r.ticket), [first.ticket])
    assert.equal(f.state.answers.length, 0)
    await f.answer({ ticket: first.ticket, ...answer })
    assert.deepEqual(f.state.answers.map((a) => [a.id, a.result]), [[open.id, result]])
    await assert.rejects(f.answer({ ticket: first.ticket, ...answer }))
    await settle()
    assert.deepEqual(await f.list(), [])
    assert.equal(f.state.answers.length, 1)
    }
})

test('a server request with other words, or gone, is refused under its old ticket', async (t) => {
  const f = served(t, [served1])
  const [first] = await f.list()
  f.state.open = [{ ...served1, params: { ...served1.params, command: 'rm -r notes' } }]
  await assert.rejects(f.answer({ ticket: first.ticket, value: 'once' }), { message: requestChanged })
  await settle()
  const [next] = await f.list()
  assert.notEqual(next.ticket, first.ticket)
  f.state.open = []
  await assert.rejects(f.answer({ ticket: next.ticket, value: 'once' }), { message: requestChanged })
  // The same words under another id are another request.
  f.state.open = [served1]
  const [again] = await f.list()
  f.state.open = [{ ...served1, id: 'server-9', params: { ...served1.params, request_id: 'approval-9' } }]
  await assert.rejects(f.answer({ ticket: again.ticket, value: 'once' }), { message: requestChanged })
  assert.equal(f.state.answers.length, 0)
})

test('a part saved while the chat is read again counts as saved', async (t) => {
  const f = served(t, [served2])
  const [first] = await f.list()
  const saving = f.answer({ ticket: first.ticket, value: '', lock: { qid: 'one', answer: 'Notes' } })
  await Promise.all([saving, f.list(), f.hermes.open({ profile: 'juno', sid: 'chat' }, true)])
  assert.deepEqual(await saving, { remaining: ['two'] })
  assert.equal(f.state.locks.length, 1)
  f.state.open = [{ ...served2, params: { ...served2.params, answers: { one: 'Notes' } } }]
  const [next] = await f.list()
  assert.equal(next.ticket, first.ticket)
  assert.deepEqual(next.question!.locked, { one: 'Notes' })
})

test('delivering an open request again starts no further reads', async (t) => {
  const f = served(t, [served1])
  await f.list()
  await new Promise((done) => setTimeout(done, 2500))
  assert.equal(f.changes(), 0)
  assert.equal(f.state.resumes, 1)
})

test('an onlooker steps aside from what it cannot show, and a chat window still says no', async (t) => {
  const f = served(t, [])
  await settle()
  for (const method of ['preview.read', 'preview.act', 'terminal.read', 'window.read', 'tour'])
    f.ask({ id: 'ask-' + method, method, params: { session_id: 'chat' } })
  // Without a list there is no client yet, so nothing was heard.
  assert.equal(f.state.answers.length, 0)
  f.hermes.client('juno')
  for (const method of ['preview.read', 'terminal.read', 'window.read', 'tour'])
    f.ask({ id: method, method, params: { session_id: 'chat' } })
  assert.deepEqual(f.state.answers.map((a) => [a.id, a.error?.code]), ['preview.read', 'terminal.read', 'window.read', 'tour'].map((id) => [id, 4404]))
  f.hermes.onlooker = false
  f.ask({ id: 'window', method: 'window.read', params: { session_id: 'chat' } })
  assert.equal(f.state.answers.at(-1)?.error?.code, -32601)
})

test('a schedule of HQ’s own Bots that waits is on the card, and a gateway’s stays off it', async () => {
  for (const hq of [true, false]) {
    const f = fixture({ hq })
    f.gates.A.chat = { source: 'cron' }
    const { requests } = await f.list()
    assert.equal(requests.some((r) => r.gateway === 'A'), hq)
    f.requests.close()
  }
})
