import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HQChat } from '../electron/hqHost/chat'
import { firstTitle, HQHost, safeFileName } from '../electron/hqHost/host'
import { hostWire, localPrincipal } from '../electron/hqHost/wire'
import { HostError, type AddedMessage, type ApprovalAsk, type Driver, type DriverEnd, type Fields, type HostDeps, type RunInput } from '../electron/hqHost/types'
import { OpenClawChat } from '../electron/openClawChat'
import type { Files } from '../electron/files'
import type { HQModel } from '../src/shared/hqHost'
import { promptReview } from '../src/shared/questions'
import type { DesktopEvent, Outgoing, Question } from '../src/shared/types'

const main = 'agent:otto:main'
const done: DriverEnd = { reason: 'done' }
type Script = (input: RunInput) => DriverEnd | void | Promise<DriverEnd | void>

async function until(check: () => unknown, what = 'the expected state') {
  for (let i = 0; i < 400; i++) {
    if (check()) return
    await new Promise((next) => setTimeout(next, 5))
  }
  assert.fail('Timed out waiting for ' + what)
}
const stopped = (input: RunInput) =>
  new Promise<DriverEnd>((end) => input.signal.addEventListener('abort', () => end({ reason: 'stopped' }), { once: true }))
/** A reply that waits to be let go. */
function gate() {
  let open = () => {}
  const wait = new Promise<void>((next) => (open = next))
  return { wait, open }
}

function driver(id: 'openai' | 'codex', script: { run: Script; steer?: (message: AddedMessage, input: RunInput) => boolean }, models: HQModel[]) {
  const inputs: RunInput[] = []
  const fake: Driver = {
    id,
    status: async () => ({ id, name: id, kind: 'key', state: 'ready' }),
    models: async () => models,
    run(input) {
      inputs.push(input)
      return {
        done: (async () => (await script.run(input)) ?? done)(),
        ...(script.steer ? { steer: async (message: AddedMessage) => script.steer!(message, input) } : {}),
      }
    },
    close: async () => {},
  }
  return { fake, inputs }
}

function setup(t: TestContext, options: { root?: string; bot?: boolean; context?: number } = {}) {
  const root = options.root ?? realpathSync(mkdtempSync(join(tmpdir(), 'hq-host-')))
  if (!options.root) t.after(() => rmSync(root, { recursive: true, force: true }))
  const state = { readOnly: false, now: undefined as number | undefined }
  const script: { run: Script; steer?: (message: AddedMessage, input: RunInput) => boolean } = { run: () => done }
  const models: HQModel[] = [
    { id: 'sample', name: 'Sample', efforts: ['none', 'high'], context: options.context ?? 100_000, isDefault: true },
    { id: 'small', name: 'Small', context: 8000 },
  ]
  const key = driver('openai', script, models)
  const app = driver('codex', script, [{ id: 'sample', name: 'Sample' }])
  const deps: HostDeps = {
    dir: join(root, 'data'),
    folders: join(root, 'Bots'),
    version: '2.1.0',
    drivers: {
      get: (id) => (id === 'openai' ? key.fake : id === 'codex' ? app.fake : undefined),
      list: async () => [],
      models: async () => [
        { provider: await key.fake.status(), models: await key.fake.models() },
        { provider: { ...(await app.fake.status()), state: 'signedOut' }, models: await app.fake.models() },
      ],
      close: async () => {},
    },
    tools: () => [],
    now: () => state.now ?? Date.now(),
    readOnly: () => state.readOnly,
  }
  const host = new HQHost(deps)
  t.after(() => host.close())
  if (options.bot !== false && !host.bots.list().length)
    host.bots.create({ name: 'Otto', model: { provider: 'openai', model: 'sample' }, instructions: 'Be brief.' })
  const ask = (method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<Record<string, any>>
  const rows = async (sid = main) => (await ask('chat.history', { sessionKey: sid, agentId: sid.split(':')[1], limit: 90 })).messages as Record<string, any>[]
  return { root, state, script, inputs: key.inputs, appInputs: app.inputs, host, deps, ask, rows }
}

function client(host: HQHost, Kind: typeof OpenClawChat = OpenClawChat, files?: Files) {
  const events: DesktopEvent[] = []
  const chat = new Kind(hostWire(host), (event) => events.push(event), files)
  const chats = () => events.flatMap((event) => (event.kind === 'chat' ? [event] : []))
  const types = (run: string) => chats().filter((event) => event.run === run && event.type !== 'message.delta').map((event) => event.type)
  const asked = () => events.flatMap((event) => (event.kind === 'request' ? [event.request as Question] : []))
  const text = (run: string) => {
    let words = ''
    for (const event of chats()) {
      if (event.run !== run) continue
      if (event.type === 'tool.start') words += '|'
      if (event.type !== 'message.delta') continue
      const at = words.lastIndexOf('|') + 1
      words = event.payload.replace ? words.slice(0, at) + event.payload.text : words + event.payload.text
    }
    return words
  }
  const finished = (run: string) => chats().find((event) => event.run === run && ['message.complete', 'error'].includes(event.type))
  return { chat, events, chats, types, asked, text, finished }
}
const outgoing = (id: string, text: string, more: Partial<Outgoing> = {}): Outgoing => ({ profile: 'otto', sid: main, id, text, files: [], ...more })
/** Takes a message at once, as a driver does that has nothing else to finish. */
const takes = ({ id }: AddedMessage, { emit }: RunInput) => (emit({ type: 'steered', ids: [id] }), true)
const reply = (text: string): Script => ({ emit }) => {
  emit({ type: 'text', delta: text })
}
const code = (expected: string) => (error: unknown) => error instanceof HostError && error.code === expected

test('the real client reads the roster, streams a reply with a step and reopens the same chat', async (t) => {
  const { host, script, inputs } = setup(t)
  host.start()
  const { chat, types, text, finished } = client(host)
  const [bot] = await chat.roster({})
  assert.deepEqual([bot.id, bot.name, bot.session, bot.model, bot.provider], ['otto', 'Otto', main, 'sample', 'openai'])
  const opened = await chat.open({ profile: 'otto' })
  assert.equal(opened.rows.length, 0)
  assert.equal(opened.readonly, undefined)

  const late = gate()
  const written = gate()
  script.run = async ({ emit }) => {
    emit({ type: 'text', delta: 'Let me ' })
    emit({ type: 'text', delta: 'look.' })
    emit({ type: 'native', content: [1] })
    emit({ type: 'toolStart', id: 'c1', name: 'read_file', input: { path: 'a.txt' } })
    emit({ type: 'toolProgress', id: 'c1', text: 'Reading' })
    emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'blue', ms: 12 })
    emit({ type: 'text', delta: 'It is ' })
    await late.wait
    emit({ type: 'text', delta: 'blue.' })
    // Words that come just before the end travel with the finished reply. These arrive on their own.
    await written.wait
    emit({ type: 'usage', usage: { input: 100, output: 20, context: 90 } })
  }
  const sent = await chat.send(outgoing('message-1', 'What colour is it?'))
  assert.equal(sent.status, 'started')
  await until(() => text('message-1').endsWith('It is '), 'streamed text')
  // A window that opens now sees the reply so far exactly once.
  const second = client(host)
  await second.chat.roster({})
  const midway = await second.chat.open({ profile: 'otto' })
  assert.equal(midway.running, true)
  assert.deepEqual(midway.rows.map((row) => row.role), ['user'])
  assert.equal(second.text('message-1'), 'Let me look.\n\nIt is ')

  late.open()
  await until(() => text('message-1').endsWith('blue.'), 'the rest of the text')
  written.open()
  await until(() => finished('message-1'))
  assert.deepEqual(types('message-1'), ['message.start', 'tool.start', 'tool.progress', 'tool.complete', 'message.complete'])
  assert.equal(text('message-1'), 'Let me look.|It is blue.')
  assert.equal(finished('message-1')!.payload.text, 'It is blue.')
  assert.deepEqual(finished('message-1')!.payload.usage, { input: 100, output: 20, total: 90 })
  assert.equal(second.finished('message-1')!.payload.text, 'Let me look.\n\nIt is blue.')

  const again = await chat.open({ profile: 'otto' })
  assert.deepEqual(again.rows.map((row) => [row.role, row.text]), [
    ['user', 'What colour is it?'], ['assistant', 'Let me look.'], ['tool', again.rows[2].text], ['assistant', 'It is blue.'],
  ])
  assert.equal(again.rows[2].result, 'blue')
  assert.equal(again.running, false)
  assert.equal(again.contextLength, 100_000)
  assert.equal(new Set(again.rows.map((row) => row.id)).size, 4)
  assert.equal((await chat.roster({}))[0].preview, 'It is blue.')
  assert.ok(inputs[0].instructions.includes('Be brief.'))

  // The next turn hears all of it, and a client that leaves stops nothing.
  const hold = gate()
  script.run = async ({ emit }) => {
    await hold.wait
    emit({ type: 'text', delta: 'Still here.' })
  }
  await chat.send(outgoing('message-2', 'And now?'))
  await until(() => inputs.length === 2)
  assert.deepEqual(inputs[1].history.map((row) => row.role), ['user', 'assistant', 'tool', 'assistant'])
  assert.deepEqual(inputs[1].history[1].native, { provider: 'openai', model: 'sample', content: [1] })
  chat.close()
  second.chat.close()
  assert.equal(host.busy(), 1)
  hold.open()
  await until(() => !host.busy())
  const third = client(host)
  await third.chat.roster({})
  assert.equal((await third.chat.open({ profile: 'otto' })).rows.at(-1)?.text, 'Still here.')
})

test('history pages back to the first message without gaps or repeats', async (t) => {
  const { host } = setup(t)
  const { chat } = client(host)
  for (let i = 0; i < 200; i++)
    host.store.addMessage(main, { id: 'row-' + i, role: i % 2 ? 'assistant' : 'user', at: i + 1, run: 'r' + i, text: 'line ' + i })
  await chat.roster({})
  const page = await chat.open({ profile: 'otto' })
  let all = page.rows
  for (let next = page.next; next; ) {
    const more = await chat.history({ profile: 'otto', sid: main, cursor: next })
    all = [...more.rows, ...all]
    next = more.next
  }
  assert.deepEqual(all.map((row) => row.text), Array.from({ length: 200 }, (_, i) => 'line ' + i))
})

test('stop ends one reply once, keeps its words and lets the queue go on', async (t) => {
  const { host, script, rows, ask } = setup(t)
  host.start()
  const { chat, chats, finished, text } = client(host)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  script.run = async (input) => {
    if (input.message.text === 'Second') return reply('Next one.')(input)
    input.emit({ type: 'text', delta: 'Half a' })
    return stopped(input)
  }
  const { generation } = await chat.send(outgoing('message-1', 'First'))
  await until(() => text('message-1') === 'Half a')
  assert.equal((await chat.send(outgoing('message-2', 'Second', { queued: true }))).status, 'scheduled')
  const listed = await ask('chat.history', { sessionKey: main, inputRunIds: ['message-1', 'message-2', 'nothing'] })
  assert.deepEqual(listed.inputReceipts.map((r: Fields) => [r.runId, r.state, r.queued]), [['message-1', 'consumed', false], ['message-2', 'pending', true]])
  const stop = await chat.rpc('otto', 'session.interrupt', { session_id: main, execution_generation: generation })
  assert.deepEqual(stop, { status: 'interrupted', interrupted: true })
  await until(() => finished('message-2'))
  assert.equal(finished('message-1')!.payload.status, 'interrupted')
  assert.equal(finished('message-1')!.payload.text, 'Half a')
  assert.equal(chats().filter((e) => e.run === 'message-1' && e.type === 'message.complete').length, 1)
  assert.deepEqual((await rows()).map((row) => row.content[0].text), ['First', 'Half a', 'Second', 'Next one.'])
  assert.deepEqual(await ask('chat.abort', { sessionKey: main }), { ok: true, aborted: false, runId: null })
})

test('steering joins the reply after the step in hand, or waits when it can’t', async (t) => {
  const { host, script, rows } = setup(t)
  host.start()
  const { chat, finished, types } = client(host, HQChat)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const mid = gate()
  const taken: string[] = []
  script.steer = (message) => (message.text === 'Too late' ? false : !!taken.push(message.id))
  script.run = async (input) => {
    if (input.message.text !== 'Go') return reply('Later.')(input)
    input.emit({ type: 'toolStart', id: 'c1', name: 'run', input: {} })
    await mid.wait
    input.emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'ok' })
    input.emit({ type: 'steered', ids: taken })
    input.emit({ type: 'text', delta: 'Both done.' })
  }
  await chat.send(outgoing('message-1', 'Go'))
  await until(() => types('message-1').includes('tool.start'))
  assert.equal((await chat.send(outgoing('message-2', 'Also this', { queued: true }))).status, 'scheduled')
  assert.equal((await chat.send(outgoing('message-3', 'Too late', { queued: true }))).status, 'scheduled')
  assert.deepEqual(taken, ['message-2'])
  mid.open()
  await until(() => finished('message-3'))
  assert.deepEqual((await rows()).map((row) => [row.role, row.content[0].text ?? row.content[0].type]), [
    ['user', 'Go'], ['assistant', 'toolCall'], ['toolResult', 'ok'], ['user', 'Also this'], ['assistant', 'Both done.'],
    ['user', 'Too late'], ['assistant', 'Later.'],
  ])
})

test('a message added to a reply is answered below it, in a bubble of its own', async (t) => {
  const { host, script, rows } = setup(t)
  host.start()
  const { chat, chats, finished } = client(host, HQChat)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const mid = gate()
  script.steer = () => true
  script.run = async ({ emit }) => {
    emit({ type: 'text', delta: 'Plant the peas first.' })
    await mid.wait
    emit({ type: 'steered', ids: ['message-2'] })
    emit({ type: 'text', delta: 'The beans can wait.' })
  }
  await chat.send(outgoing('message-1', 'What goes first?'))
  await until(() => chats().some((e) => e.type === 'message.delta'))
  await chat.send(outgoing('message-2', 'And the beans?', { queued: true }))
  mid.open()
  await until(() => finished('message-1'))
  assert.deepEqual((await rows()).map((row) => row.content[0].text), ['What goes first?', 'Plant the peas first.', 'And the beans?', 'The beans can wait.'])
  const last = chats().findLast((e) => e.type === 'message.delta')!
  assert.deepEqual([last.payload.text, last.payload.segment], ['The beans can wait.', 1])
})

test('a message the reply broke off before is answered next', async (t) => {
  const { host, script, ask, inputs, rows } = setup(t)
  host.start()
  script.steer = () => true
  script.run = async (input) => {
    if (inputs.length > 1) return reply('The beans can wait.')(input)
    input.emit({ type: 'text', delta: 'Half a' })
    return stopped(input)
  }
  await ask('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'go' })
  await until(() => inputs.length)
  assert.equal((await ask('chat.send', { sessionKey: main, message: 'And the beans?', idempotencyKey: 'also' })).status, 'queued')
  await ask('chat.abort', { sessionKey: main })
  await until(() => inputs.length > 1 && !host.busy())
  assert.equal(inputs[1].message.text, 'And the beans?')
  assert.deepEqual((await rows()).map((row) => row.content[0].text), ['Go', 'Half a', 'And the beans?', 'The beans can wait.'])
})

test('the same message twice runs once, across sends at the same moment and later ones', async (t) => {
  const { host, script, ask, inputs } = setup(t)
  host.start()
  script.run = reply('Once.')
  const params = { sessionKey: main, agentId: 'otto', message: 'Hi', idempotencyKey: 'same-key' }
  const both = await Promise.all([ask('chat.send', params), ask('chat.send', params)])
  assert.deepEqual(both.map((r) => r.runId), ['same-key', 'same-key'])
  await until(() => !host.busy())
  assert.deepEqual(await ask('chat.send', params), { runId: 'same-key', status: 'ok' })
  assert.equal(inputs.length, 1)
  await assert.rejects(ask('chat.send', { ...params, sessionKey: 'agent:otto:hq-other-one' }), code('CONFLICT'))
})

test('side chats: made, named, renamed, archived, moved to another model, searched and deleted', async (t) => {
  const { host, script, inputs, ask } = setup(t)
  host.start()
  const { chat, finished } = client(host)
  await chat.roster({})
  script.run = reply('Seeds and a trowel.')
  const id = 'side-chat-1'
  const sent = await chat.send(outgoing(id, 'Plan the spring garden\nwith me', { sid: undefined as never, fresh: true, model: { model: 'sample', provider: 'openai', reasoning: 'high' } as never }))
  assert.equal(sent.sid, 'agent:otto:hq-side-chat-1')
  await until(() => finished(id))
  assert.equal(inputs[0].effort, 'high')
  const sid = sent.sid
  const find = async (scope?: 'archived') => (await chat.sessions({ profile: 'otto', scope })).sessions.find((s) => s.id === sid)
  assert.equal((await find())?.title, 'Plan the spring garden')
  await chat.open({ profile: 'otto', sid })
  await chat.rename({ profile: 'otto', sid, title: 'Garden' })
  assert.equal((await find())?.title, 'Garden')

  const options = await chat.rpc('otto', 'model.options', { session_id: sid }) as { providers: Record<string, any>[] }
  assert.deepEqual(options.providers.map((p) => [p.slug, p.models, p.unavailable_models]), [['openai', ['sample', 'small'], []], ['codex', ['sample'], ['sample']]])
  assert.deepEqual(options.providers[0].capabilities.sample.reasoning_efforts, ['none', 'high'])
  const now = await chat.open({ profile: 'otto', sid })
  assert.deepEqual([now.model, now.reasoning, now.title], ['sample', 'high', 'Garden'])
  await chat.modelChange({ profile: 'otto', sid, action: 'model', model: 'small', provider: 'openai', generation: now.generation, revision: now.revision } as never)
  const moved = await chat.open({ profile: 'otto', sid })
  assert.deepEqual([moved.model, moved.reasoning], ['small', undefined])

  const found = await chat.sessions({ profile: 'otto', query: 'trowel' })
  assert.equal(found.sessions[0].id, sid)
  assert.match(found.sessions[0].preview ?? '', /trowel/)

  await chat.sessionAction({ profile: 'otto', sid, action: 'archive' } as never)
  assert.equal(await find(), undefined)
  assert.ok(await find('archived'))
  await assert.rejects(ask('chat.send', { sessionKey: sid, message: 'Hi', idempotencyKey: 'in-archive' }), code('CONFLICT'))
  await ask('sessions.delete', { key: sid, agentId: 'otto' })
  await assert.rejects(ask('chat.history', { sessionKey: sid }), code('NOT_FOUND'))
  await assert.rejects(ask('sessions.delete', { key: main }), code('INVALID_REQUEST'))
  await assert.rejects(ask('sessions.patch', { key: main, expectedSessionId: 'old', pinned: true }), code('CONFLICT'))
})

test('a question reaches the person and the answer goes back under the app’s own name for it', async (t) => {
  const { host, script } = setup(t)
  host.start()
  const { chat, asked, events, finished } = client(host)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const answers: unknown[] = []
  script.run = async (input) => {
    answers.push(await input.guard.question([{ id: 'Which colour?', question: 'Which colour?', options: [{ label: 'Blue', description: 'Calm' }, { label: 'Red' }, { label: 'Red' }] }]))
    answers.push(await input.guard.question([{ id: 'x', question: 'Anything else?' }]))
  }
  await chat.send(outgoing('message-1', 'Paint'))
  await until(() => asked().length === 1)
  const answer = (q: Question, more: Fields) =>
    chat.answer({ profile: 'otto', sid: main, id: q.id, type: 'clarify', rpc: true, frame: q.frame, review: promptReview(q), generation: q.generation, value: '', ...more } as never)
  const [first] = asked()
  assert.deepEqual(first.questions![0].choices, ['Blue: Calm', 'Red'])
  await answer(first, { answers: { q1: 'Blue: Calm' } })
  await until(() => asked().length === 2)
  await answer(asked()[1], { dismiss: true })
  await until(() => finished('message-1'))
  assert.deepEqual(answers, [{ 'Which colour?': ['Blue'] }, undefined])
  assert.equal(events.filter((e) => e.kind === 'chat' && e.type === 'request.cancel').length > 0, true)
})

const command: ApprovalAsk = { kind: 'command', title: 'Run a command', detail: 'npm test\n\nIn its folder', command: 'npm test', cwd: '/Users/me/site', remember: 'command:/Users/me/site\nnpm test' }

test('what a person answers every time is never remembered, at any access', async (t) => {
  const { host, script, ask, inputs, deps } = setup(t)
  deps.skills = async (bot) => ({ text: '- meals: for ' + bot, places: { root: '/Users/me/HQ/Skills', folders: [] } })
  host.start()
  const { chat, asked, finished } = client(host, HQChat as never)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const save: ApprovalAsk = { kind: 'tool', title: 'Save a new skill', detail: 'Name: meals', command: 'Save a new skill', remember: 'tool:save_skill', always: true }
  const answers: string[] = []
  script.run = async (input) => {
    // Someone allowed this once for the chat, without the mark.
    if (!answers.length) answers.push(await input.guard.approve({ ...save, always: undefined }))
    answers.push(await input.guard.approve(save))
  }
  let cards = 0
  for (const access of ['ask', 'folder', 'full'] as const) {
    host.bots.save('otto', host.bots.get('otto')!.revision, { access })
    await chat.send(outgoing('m-' + access, 'Save it'))
    for (const first of access === 'ask' ? [true, false] : [false]) {
      await until(() => asked().length > cards)
      const card = asked()[cards++]
      assert.deepEqual(card.choices, first ? ['once', 'session', 'deny'] : ['once', 'deny'], access)
      const [{ id, revision }] = (await ask('exec.approval.list')).approvals
      if (!first) await assert.rejects(ask('approval.resolve', { id, revision, decision: 'allow-session' }), code('INVALID_REQUEST'))
      await ask('approval.resolve', { id, revision, decision: first ? 'allow-session' : 'allow-once' })
    }
    await until(() => finished('m-' + access))
  }
  assert.deepEqual(answers, ['session', 'once', 'once', 'once'])
  assert.match(inputs[0].instructions, /# Your skills\n[^]*- meals: for otto/)
  assert.deepEqual(inputs[0].skills, { root: '/Users/me/HQ/Skills', folders: [] })
})

test('an approval is bound to what was read, remembered only for this chat, and never outlives its reply', async (t) => {
  const { host, script, ask, state } = setup(t)
  host.start()
  const { chat, asked, finished, chats } = client(host, HQChat as never)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const answers: string[] = []
  script.run = async (input) => {
    if (input.message.text === 'Leave it open') {
      const answer = input.guard.approve({ ...command, command: 'npm run other', remember: undefined })
      void answer.then((said) => answers.push(said))
      return stopped(input)
    }
    answers.push(await input.guard.approve(command))
    answers.push(await input.guard.approve(command))
  }
  await chat.send(outgoing('message-1', 'Test it'))
  await until(() => asked().length === 1)
  const [card] = asked()
  assert.equal(card.title, 'Run a command')
  assert.ok(card.detail?.includes('npm test') && card.detail.includes('/Users/me/site'))
  assert.deepEqual(card.choices, ['once', 'session', 'deny'])
  assert.deepEqual(card.notes, [['“Allow in this chat” covers this exact command in this folder.']])
  const [{ id, revision }] = (await ask('exec.approval.list')).approvals
  await assert.rejects(ask('approval.resolve', { id, revision: 'other', decision: 'allow-once' }), code('CONFLICT'))
  await assert.rejects(ask('approval.resolve', { id, revision, decision: 'allow-always' }), code('INVALID_REQUEST'))
  state.readOnly = true
  await assert.rejects(ask('approval.resolve', { id, revision, decision: 'allow-once' }), code('READ_ONLY'))
  state.readOnly = false
  const answered = await chat.answer({ profile: 'otto', sid: main, id: card.id, type: 'approval', rpc: true, frame: card.frame, review: promptReview(card), generation: card.generation, value: 'session' } as never)
  assert.equal((answered as { question?: Question }).question?.settled, true)
  await until(() => finished('message-1'))
  assert.deepEqual(answers, ['session', 'session'])
  assert.equal(asked().length, 1)
  await assert.rejects(ask('approval.resolve', { id, revision, decision: 'allow-once' }), code('ALREADY_ANSWERED'))

  await chat.send(outgoing('message-2', 'Leave it open'))
  await until(() => asked().length === 2)
  assert.deepEqual(asked()[1].choices, ['once', 'deny'])
  const [open] = (await ask('exec.approval.list')).approvals
  // Past its time it is not done, whatever is answered, and that is not the person's no.
  state.now = Date.now() + 31 * 60_000
  await assert.rejects(ask('approval.resolve', { id: open.id, revision: open.revision, decision: 'allow-once' }), (error) => code('ALREADY_ANSWERED')(error) && (error as HostError).details?.reason === 'expired')
  await until(() => answers.length === 3)
  assert.equal(answers[2], 'expired')
  state.now = undefined
  await ask('chat.abort', { sessionKey: main })
  await until(() => finished('message-2'))
  assert.ok(chats().some((e) => e.type === 'approval.settled'))

  // Another chat, and a narrower access, ask again.
  await ask('chat.send', { sessionKey: 'agent:otto:hq-elsewhere', message: 'Test it', idempotencyKey: 'message-3' })
  await until(() => host.busy())
  for (let i = 0; i < 2; i++) {
    let pending: Record<string, any> | undefined
    for (let n = 0; n < 200 && !pending; n++) {
      ;[pending] = (await ask('exec.approval.list')).approvals
      if (!pending) await new Promise((next) => setTimeout(next, 5))
    }
    await ask('approval.resolve', { id: pending!.id, revision: pending!.revision, decision: 'deny' })
  }
  await until(() => !host.busy())
  assert.deepEqual(answers.slice(3), ['deny', 'deny'])
})

test('a restart ends what was open without sending it again, and waiting messages go on', async (t) => {
  const { root, host, script, ask } = setup(t)
  host.start()
  script.run = async (input) => {
    input.emit({ type: 'text', delta: 'I had just' })
    return stopped(input)
  }
  await ask('chat.send', { sessionKey: main, message: 'Long job', idempotencyKey: 'long-job' })
  await ask('chat.send', { sessionKey: main, message: 'Then this', idempotencyKey: 'then-this', queueMode: 'followup' })
  await until(() => host.busy())
  // Quitting is orderly.
  await host.close()
  await assert.rejects(ask('agents.list'), code('UNAVAILABLE'))

  // A crash is not: the row says running and only the last words are there.
  const next = setup(t, { root })
  assert.equal(next.host.store.getRun('long-job')?.state, 'interrupted')
  assert.equal(next.host.store.getRun('then-this')?.state, 'waiting')
  next.host.store.addChat({ sid: 'agent:otto:hq-crash', bot: 'otto', kind: 'side' }, 1)
  next.host.store.addRun({ run: 'crashed', sid: 'agent:otto:hq-crash', state: 'running', text: 'Hello', files: [], model: '', job: '', ack: 'started', created: 1 })
  const row = next.host.store.addMessage('agent:otto:hq-crash', { id: 'u', role: 'user', at: 1, run: 'crashed', text: 'Hello' })
  next.host.store.saveRun('crashed', { row: row.id, partial: 'Good mor' })
  next.script.run = reply('Done now.')
  next.host.start()
  await until(() => next.host.store.getRun('then-this')?.state === 'done')
  assert.deepEqual(next.inputs.map((input) => input.message.text), ['Then this'])
  const said = await next.rows()
  assert.deepEqual(said.map((m) => m.content[0]?.text ?? m.errorMessage), ['Long job', 'I had just', 'HQ closed before this reply finished.', 'Then this', 'Done now.'])
  assert.deepEqual((await next.rows('agent:otto:hq-crash')).map((m) => m.content[0]?.text ?? m.stopReason), ['Hello', 'Good mor', 'error'])
})

test('failures show their own sentence, live and after reopening', async (t) => {
  const { host, script } = setup(t)
  host.start()
  const { chat, finished } = client(host, HQChat as never)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  script.run = () => ({ reason: 'failed', error: { code: 'billing', message: 'Your OpenAI account has no credit left.', clean: true } })
  await chat.send(outgoing('message-1', 'Hi'))
  await until(() => finished('message-1'))
  assert.equal(finished('message-1')!.payload.message, 'Your OpenAI account has no credit left.')
  assert.equal((await chat.open({ profile: 'otto' })).rows.at(-1)?.text, 'Your OpenAI account has no credit left.')
  script.run = () => done
  await chat.send(outgoing('message-2', 'Hi'))
  await until(() => finished('message-2'))
  assert.match(String(finished('message-2')!.payload.text), /without writing a reply/)
  script.run = () => {
    throw Error('secret detail')
  }
  await chat.send(outgoing('message-3', 'Hi'))
  await until(() => finished('message-3'))
  assert.equal(finished('message-3')!.payload.message, 'Something went wrong while answering. Try again.')
})

test('four replies at once, one for each chat, and the fifth waits visibly', async (t) => {
  const { host, script, ask, rows } = setup(t)
  host.start()
  const hold = gate()
  let most = 0
  script.run = async (input) => {
    most = Math.max(most, host.busy())
    await hold.wait
    return reply('Yes.')(input)
  }
  const sids = Array.from({ length: 6 }, (_, i) => 'agent:otto:hq-many-' + i)
  for (const [i, sid] of sids.entries()) await ask('chat.send', { sessionKey: sid, message: 'Hi', idempotencyKey: 'many-' + i })
  await until(() => host.busy() === 4)
  assert.equal((await rows(sids[5]))[0].content[0].text, 'Hi')
  assert.equal((await ask('chat.history', { sessionKey: sids[5] })).sessionInfo.activeRunIds[0], 'many-5')
  assert.equal((await ask('chat.abort', { sessionKey: sids[5], runId: 'many-5' })).aborted, true)
  hold.open()
  await until(() => !host.busy())
  assert.equal(most, 4)
  assert.deepEqual((await rows(sids[4])).map((row) => row.content[0].text), ['Hi', 'Yes.'])
  assert.equal((await rows(sids[5])).length, 1)
})

test('a long chat is summarised once by a quiet question, and a failed summary still lets the reply through', async (t) => {
  const { host, script, ask, inputs } = setup(t, { context: 8000 })
  host.start()
  for (let i = 0; i < 40; i++)
    host.store.addMessage(main, { id: 'old-' + i, role: i % 2 ? 'assistant' : 'user', at: 1, run: 'old', text: 'line ' + i + ' ' + 'word '.repeat(120), ...(i === 39 ? { usage: { input: 1, output: 1, context: 7900 } } : {}) })
  let works = false
  script.run = (input) => (input.run.startsWith('summary-') ? (works ? reply('We chose blue.')(input) : { reason: 'failed', error: { code: 'offline', message: 'x' } }) : reply('Fine.')(input))
  const send = async (id: string) => {
    await ask('chat.send', { sessionKey: main, message: 'Go on', idempotencyKey: id })
    await until(() => host.store.getRun(id)?.state === 'done')
    return inputs.splice(0)
  }
  const rough = await send('turn-1')
  assert.equal(rough.length, 2)
  assert.deepEqual(rough[0].tools, [])
  assert.ok(rough[1].history.length < 40 && rough[1].instructions.includes('line 0'))
  assert.equal(host.store.getChat(main)?.summary, '')
  works = true
  const good = await send('turn-2')
  assert.equal(good.length, 2)
  assert.ok(good[1].instructions.includes('We chose blue.'))
  assert.equal(good[1].history[0].role, 'user')
  assert.equal(host.store.getChat(main)?.summary, 'We chose blue.')
  // Everything is still there to read, and the next turn does not summarise again.
  assert.equal((await ask('chat.history', { sessionKey: main })).totalMessages, 44)
  assert.equal((await send('turn-3')).length, 1)
})

test('a chat is cut to what a local model really holds, once it is loaded', async (t) => {
  const { host, script, ask, inputs, deps } = setup(t)
  host.start()
  for (let i = 0; i < 40; i++) host.store.addMessage(main, { id: 'old-' + i, role: i % 2 ? 'assistant' : 'user', at: 1, run: 'old', text: 'line ' + i + ' ' + 'word '.repeat(120) })
  const local = deps.drivers.get('openai')!
  local.prepare = async (model) => ({ id: model, name: 'Sample', context: 8000 })
  script.run = (input) => (input.run.startsWith('summary-') ? reply('We chose blue.')(input) : reply('Fine.')(input))
  await ask('chat.send', { sessionKey: main, message: 'Go on', idempotencyKey: 'turn-1' })
  await until(() => host.store.getRun('turn-1')?.state === 'done')
  assert.equal(inputs.length, 2)
  assert.ok(inputs[1].history.length < 40)
})

test('when the model says the chat is too long, it is shortened and tried once more, never in a loop', async (t) => {
  const { host, script, ask, inputs } = setup(t)
  host.start()
  for (let i = 0; i < 10; i++) host.store.addMessage(main, { id: 'old-' + i, role: i % 2 ? 'assistant' : 'user', at: 1, run: 'old', text: 'line ' + i + ' word '.repeat(200) })
  script.run = (input) => (input.run.startsWith('summary-') ? reply('Short.')(input) : { reason: 'failed', error: { code: 'context', message: 'This chat is too long.', clean: true } })
  await ask('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'too-long' })
  await until(() => host.store.getRun('too-long')?.state === 'failed')
  assert.equal(inputs.length, 3)
})

test('an app’s session is resumed per model, hears what it missed and is dropped by a reset', async (t) => {
  const { host, script, ask, appInputs } = setup(t)
  host.start()
  host.bots.save('otto', 1, { model: { provider: 'codex', model: 'sample' } })
  script.run = (input) => {
    if (!input.resume) input.emit({ type: 'resume', token: 'thread-1' })
    return reply('Answer to ' + input.message.text.slice(-5))(input)
  }
  let n = 0
  const send = async (message: string) => {
    const id = 'app-' + ++n
    await ask('chat.send', { sessionKey: main, message, idempotencyKey: id })
    await until(() => host.store.getRun(id)?.state === 'done')
  }
  await send('One')
  await send('Two')
  assert.deepEqual(appInputs.map((input) => [input.resume, input.message.text, input.history.length]), [[undefined, 'One', 0], ['thread-1', 'Two', 2]])
  await ask('sessions.patch', { key: main, model: 'openai/small' })
  await send('Three')
  await ask('sessions.patch', { key: main, model: null })
  await send('Four')
  const back = appInputs.at(-1)!
  assert.equal(back.resume, 'thread-1')
  assert.ok(back.missed!.includes('Three') && !back.missed!.includes('Two'))
  assert.equal(back.message.text, 'Four')
  assert.equal(back.history.length, 6)
  const before = host.store.getChat(main)!.sessionId
  await ask('sessions.reset', { key: main, agentId: 'otto', expectedSessionId: before })
  assert.notEqual(host.store.getChat(main)!.sessionId, before)
  await send('Five')
  assert.equal(appInputs.at(-1)!.resume, undefined)
})

test('attachments land in the Bot’s folder under safe names, show again and refuse a planted link', async (t) => {
  const { host, script, ask, inputs, rows, root } = setup(t)
  host.start()
  script.run = reply('Nice.')
  const png = Buffer.from('fake picture').toString('base64')
  const file = (fileName: string, content = png, mimeType = 'image/png') => ({ type: 'image', origin: 'file', fileName, mimeType, sizeBytes: 1, content })
  await ask('chat.send', { sessionKey: main, message: '', idempotencyKey: 'files-1', attachments: [file('../../.ssh/a.png'), file('A.PNG'), file('notes.txt', png, 'text/plain')] })
  await until(() => !host.busy() && inputs.length)
  const saved = inputs[0].message.files
  assert.deepEqual(saved.map((f) => [f.name, f.image]), [['a.png', true], ['A-2.PNG', true], ['notes.txt', false]])
  for (const f of saved) assert.ok(f.path.startsWith(join(root, 'Bots', 'otto', '.hq', 'attachments')))
  assert.equal(readFileSync(saved[0].path, 'utf8'), 'fake picture')
  const [{ content }] = await rows()
  assert.equal(content[0].data, png)
  assert.equal(content[2].data, undefined)
  await assert.rejects(ask('chat.send', { sessionKey: main, message: '', idempotencyKey: 'files-2', attachments: [file('a.png', 'not base64!')] }), code('INVALID_REQUEST'))

  await ask('sessions.reset', { key: main })
  assert.equal(existsSync(saved[0].path), false)
  const target = join(root, 'elsewhere')
  mkdirSync(target)
  rmSync(join(root, 'Bots', 'otto', '.hq'), { recursive: true })
  symlinkSync(target, join(root, 'Bots', 'otto', '.hq'))
  await assert.rejects(ask('chat.send', { sessionKey: main, message: '', idempotencyKey: 'files-3', attachments: [file('a.png')] }), code('UNAVAILABLE'))
  assert.deepEqual(readdirSync(target), [])
})

test('Bots: ids, stale saves, files on the wire, pictures and deleting', async (t) => {
  const { host, ask, root, script } = setup(t)
  host.start()
  const model = { provider: 'openai', model: 'sample' } as const
  assert.equal(host.bots.create({ name: 'Otto', model }).id, 'otto-2')
  assert.equal(host.bots.create({ name: 'default', model }).id, 'default-bot')
  assert.equal(host.bots.create({ name: '花子', model }).id, 'bot')
  assert.throws(() => host.bots.create({ name: ' ', model }), code('INVALID_REQUEST'))
  assert.throws(() => host.bots.save('otto', 9, { name: 'Late' }), code('CONFLICT'))
  assert.equal(host.bots.save('otto', 1, { access: 'folder' }).revision, 2)

  const soul = (await ask('agents.files.get', { agentId: 'otto', name: 'SOUL.md' })).file
  assert.equal(soul.content, 'Be brief.')
  await assert.rejects(ask('agents.files.set', { agentId: 'otto', name: 'SOUL.md', content: 'x', expectedHash: '0' }), code('CONFLICT'))
  await ask('agents.files.set', { agentId: 'otto', name: 'SOUL.md', content: 'Be kind.', expectedHash: soul.hash })
  await ask('agents.files.set', { agentId: 'otto', name: 'MEMORY.md', content: '- Likes tea', expectedMissing: true })
  assert.equal(host.bots.get('otto')?.instructions, 'Be kind.')
  await assert.rejects(ask('agents.files.get', { agentId: 'otto', name: '../x' }), code('NOT_FOUND'))
  await assert.rejects(ask('agents.update', { agentId: 'otto', avatar: 'data:text/html;base64,eA==' }), code('INVALID_REQUEST'))
  const avatar = 'data:image/png;base64,cGhvdG8='
  assert.deepEqual(await ask('agents.update', { agentId: 'otto', name: 'Otto B', avatar }), { ok: true, agentId: 'otto' })
  const { chat } = client(host)
  const bots = await chat.roster({})
  assert.deepEqual([bots[0].name, bots[0].photo, bots.length], ['Otto B', true, 4])

  // A folder the person chose stays, HQ's own goes, and a running reply is stopped first.
  const chosen = join(root, 'project')
  mkdirSync(chosen)
  writeFileSync(join(chosen, 'mine.txt'), 'keep')
  const wren = host.bots.create({ name: 'Wren', model, folder: chosen })
  script.run = stopped
  await ask('chat.send', { sessionKey: 'agent:wren:main', message: 'Hi', idempotencyKey: 'wren-1' })
  await until(() => host.busy() === 1)
  await host.bots.remove(wren.id, true)
  assert.equal(host.busy(), 0)
  assert.equal(readFileSync(join(chosen, 'mine.txt'), 'utf8'), 'keep')
  assert.throws(() => host.bots.create({ name: 'Juno', model, folder: join(root, 'data') }), code('INVALID_REQUEST'))
  await host.bots.remove('otto-2', true)
  assert.equal(existsSync(join(root, 'Bots', 'otto-2')), false)
  await host.bots.remove('bot')
  assert.equal(existsSync(join(root, 'Bots', 'bot')), true)
  await host.bots.remove('default-bot')
  await assert.rejects(host.bots.remove('otto'), code('LAST_BOT'))
  await assert.rejects(ask('agents.delete', { agentId: 'otto' }), code('LAST_BOT'))
})

test('scopes and read-only are kept by the host itself', async (t) => {
  const { host, state, script, ask, inputs } = setup(t)
  const as = (...scopes: string[]) => (method: string, params: Fields = {}) =>
    host.request(method, params, { scopes: new Set(scopes.map((s) => 'operator.' + s)) })
  const phone = as('read')
  assert.ok(await phone('agents.list'))
  await assert.rejects(phone('chat.send', { sessionKey: main, message: 'x', idempotencyKey: 'k-1' }), code('FORBIDDEN'))
  await assert.rejects(as('write')('agents.delete', { agentId: 'otto' }), code('FORBIDDEN'))
  await assert.rejects(as('write')('approval.resolve', { id: 'x' }), code('FORBIDDEN'))
  await assert.rejects(ask('config.get'), code('UNKNOWN_METHOD'))
  host.addMethods({ 'cron.list': { scope: 'operator.read' as never, run: () => ({ jobs: [] }) }, 'cron.add': { scope: 'admin', run: () => ({}) } })
  assert.ok(((host.hello().features as Fields).methods as string[]).includes('cron.list'))
  assert.deepEqual(await phone('cron.list'), { jobs: [] })
  await assert.rejects(phone('cron.add'), code('FORBIDDEN'))

  host.start()
  script.run = stopped
  await ask('chat.send', { sessionKey: main, message: 'x', idempotencyKey: 'k-2' })
  await ask('chat.send', { sessionKey: main, message: 'y', idempotencyKey: 'k-3' })
  await until(() => inputs.length)
  state.readOnly = true
  for (const method of ['chat.send', 'agents.update', 'sessions.patch', 'cron.add']) await assert.rejects(ask(method, { agentId: 'otto', key: main }), code('READ_ONLY'))
  assert.throws(() => host.bots.save('otto', 1, { name: 'No' }), code('READ_ONLY'))
  assert.equal((await ask('chat.abort', { sessionKey: main })).aborted, true)
  await until(() => !host.busy())
  assert.equal(host.store.getRun('k-3')?.state, 'waiting')
  assert.match((await host.runner.run({ bot: 'otto', job: 'j', run: 'job-0', title: 'T', text: 'x', main: false })).error ?? '', /Read-only/)
  state.readOnly = false
  await ask('agents.list')
  await until(() => host.busy() === 1)
})

test('jobs run in a chat of their own or the main one and report how they ended', async (t) => {
  const { host, script, ask, inputs } = setup(t)
  host.start()
  script.run = reply('Morning, all is well.')
  const side = await host.runner.run({ bot: 'otto', job: 'daily', run: 'job-1', title: 'Morning', text: 'Check in', main: false, model: 'openai/small' })
  assert.deepEqual(side, { ok: true, sid: 'agent:otto:cron:daily:job-1', summary: 'Morning, all is well.' })
  assert.equal(inputs[0].model, 'small')
  const listed = (await ask('sessions.list', { agentId: 'otto' })).sessions as Fields[]
  assert.equal(listed.find((row) => row.key === side.sid)?.kind, 'cron')
  script.run = () => ({ reason: 'failed', error: { code: 'offline', message: 'No connection.' } })
  const failed = await host.runner.run({ bot: 'otto', job: 'daily', run: 'job-2', title: 'Morning', text: 'Check in', main: true })
  assert.deepEqual([failed.ok, failed.sid, failed.error], [false, main, 'No connection.'])
})

test('a client that is told HQ closed goes offline, and names and titles come out safe', async (t) => {
  const { host } = setup(t)
  const { chat, events } = client(host)
  await chat.roster({})
  await host.close()
  assert.ok(events.some((e) => e.kind === 'connection' && e.state === 'offline'))
  await assert.rejects(chat.roster({}))
  assert.deepEqual(['CON.txt', '..', 'a:b?.md', 'x/..\\report.pdf', '.env'].map((name) => safeFileName(name)), ['_CON.txt', 'attachment', 'a-b-.md', 'report.pdf', 'env'])
  assert.equal(firstTitle('```js\nx\n```\n# Fix the **door**'), 'Fix the **door**')
  assert.ok(firstTitle('word '.repeat(40)).length <= 61)
})

test('replies that wait for the person leave room for other chats', async (t) => {
  const { host, script, ask } = setup(t)
  host.start()
  script.run = async (input) => {
    if (input.message.text === 'Ask') await input.guard.question([{ id: 'x', question: 'Which one?' }])
    else if (input.message.text === 'Run') await input.guard.approve(command)
    else return reply('Yes.')(input)
  }
  for (let i = 0; i < 4; i++) await ask('chat.send', { sessionKey: 'agent:otto:hq-wait-' + i, message: i % 2 ? 'Ask' : 'Run', idempotencyKey: 'wait-' + i })
  await until(() => host.busy() === 4)
  await ask('chat.send', { sessionKey: main, message: 'Hi', idempotencyKey: 'hello' })
  await until(() => host.store.getRun('hello')?.state === 'done')
  assert.equal(host.busy(), 4)
})

test('a message that was already waiting starts when a reply begins to wait for the person', async (t) => {
  const { host, script, ask } = setup(t)
  host.start()
  const hold = gate()
  script.run = async (input) => {
    if (input.message.text === 'Hi') return reply('Yes.')(input)
    await hold.wait
    await input.guard.approve(command)
  }
  for (let i = 0; i < 4; i++) await ask('chat.send', { sessionKey: 'agent:otto:hq-wait-' + i, message: 'Run', idempotencyKey: 'wait-' + i })
  await ask('chat.send', { sessionKey: main, message: 'Hi', idempotencyKey: 'hello' })
  assert.equal(host.store.getRun('hello')?.state, 'waiting')
  hold.open()
  // No request comes in here that could start it by chance.
  await until(() => host.store.getRun('hello')?.state === 'done')
})

test('the last answer reaches the next turn whole after a long run of steps', async (t) => {
  const { host, script, ask, inputs } = setup(t, { context: 20_000 })
  host.start()
  const plan = 'FINAL PLAN: ' + 'step '.repeat(300)
  script.run = (input) => {
    if (input.message.text !== 'Study') return
    for (let i = 0; i < 20; i++) {
      input.emit({ type: 'toolStart', id: 'c' + i, name: 'read_file', input: { path: 'a' } })
      input.emit({ type: 'toolEnd', id: 'c' + i, ok: true, output: 'z'.repeat(8000) })
    }
    input.emit({ type: 'text', delta: plan })
  }
  for (const [i, message] of ['Study', 'Do step two'].entries()) {
    await ask('chat.send', { sessionKey: main, message, idempotencyKey: 'plan-' + i })
    await until(() => host.store.getRun('plan-' + i)?.state === 'done')
  }
  assert.equal(inputs.length, 2)
  const { history } = inputs[1]
  assert.deepEqual([history[0].text, history.at(-1)?.text], ['Study', plan])
  assert.ok(JSON.stringify(history).length / 3.5 < 20_000)
  assert.equal(host.store.getChat(main)?.summary, '')
})

test('long instructions in a small model are said once and never cost a summary of a small chat', async (t) => {
  const { host, script, ask, inputs } = setup(t, { context: 4000 })
  host.start()
  host.bots.save('otto', 1, { instructions: 'rule '.repeat(3000) })
  script.run = reply('Fine.')
  for (let i = 0; i < 4; i++) {
    await ask('chat.send', { sessionKey: main, message: 'Hi', idempotencyKey: 'hi-' + i })
    await until(() => host.store.getRun('hi-' + i)?.state === 'done')
  }
  assert.deepEqual(inputs.map((input) => input.history.length), [0, 2, 4, 6])
  assert.equal(host.store.messages(main).filter((row) => row.text.includes('leave little room')).length, 1)
})

test('what another model counted does not make a small chat look full', async (t) => {
  const { host, script, ask, inputs, appInputs } = setup(t, { context: 32_000 })
  host.start()
  host.bots.save('otto', 1, { model: { provider: 'codex', model: 'sample' } })
  script.run = (input) => {
    input.emit({ type: 'text', delta: 'Short.' })
    input.emit({ type: 'usage', usage: { input: 40_000, output: 10, context: 40_010 } })
  }
  await ask('chat.send', { sessionKey: main, message: 'Hi', idempotencyKey: 'one' })
  await until(() => host.store.getRun('one')?.state === 'done')
  await ask('sessions.patch', { key: main, model: 'openai/sample' })
  await ask('chat.send', { sessionKey: main, message: 'And now?', idempotencyKey: 'two' })
  await until(() => host.store.getRun('two')?.state === 'done')
  assert.equal(appInputs.length, 1)
  assert.deepEqual(inputs.map((input) => input.history.length), [2])
})

test('a message the app never got is told to it next time', async (t) => {
  const { host, script, ask, appInputs } = setup(t)
  host.start()
  host.bots.save('otto', 1, { model: { provider: 'codex', model: 'sample' } })
  script.run = (input) => {
    if (input.message.text === 'My project is Juniper') return stopped(input)
    input.emit({ type: 'resume', token: 'thread-1' })
    input.emit({ type: 'text', delta: 'Hello.' })
    if (input.message.text === 'Stop midway') return stopped(input)
  }
  const send = async (message: string, stop = false) => {
    const count = appInputs.length
    await ask('chat.send', { sessionKey: main, message, idempotencyKey: 'app-' + count })
    await until(() => appInputs.length > count)
    if (stop) await ask('chat.abort', { sessionKey: main })
    await until(() => !host.busy())
    return [appInputs.at(-1)!.missed ?? '', appInputs.at(-1)!.message.text]
  }
  await send('Hi')
  await send('My project is Juniper', true)
  const [missed, text] = await send('What is it called?')
  assert.match(missed, /Juniper/)
  assert.equal(text, 'What is it called?')
  await send('Stop midway', true)
  assert.deepEqual(await send('Go on'), ['', 'Go on'])
})

test('a message added to a try that had no room goes into the second one', async (t) => {
  const { host, script, ask, inputs, rows } = setup(t)
  host.start()
  for (let i = 0; i < 6; i++) host.store.addMessage(main, { id: 'old-' + i, role: i % 2 ? 'assistant' : 'user', at: 1, run: 'old', text: 'line ' + i + ' word '.repeat(200) })
  const first = gate()
  script.steer = takes
  script.run = async (input) => {
    if (input.run.startsWith('summary-')) return reply('Short.')(input)
    if (inputs.length > 1) return reply('Both done.')(input)
    await first.wait
    return { reason: 'failed', error: { code: 'context', message: 'Too long.', clean: true } }
  }
  await ask('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'go' })
  await until(() => inputs.length)
  assert.equal((await ask('chat.send', { sessionKey: main, message: 'Also this', idempotencyKey: 'also' })).status, 'queued')
  first.open()
  await until(() => !host.busy())
  assert.equal(inputs.at(-1)!.message.text, 'Go\n\nAlso this')
  assert.deepEqual((await rows()).slice(-3).map((row) => row.content[0].text), ['Go', 'Also this', 'Both done.'])
})

test('a chat deleted in another window does not come back when this one sends', async (t) => {
  const { host, ask } = setup(t)
  host.start()
  const key = 'agent:otto:hq-gone'
  const { sessionId } = await ask('sessions.create', { key, agentId: 'otto' })
  await ask('sessions.delete', { key })
  await assert.rejects(ask('chat.send', { sessionKey: key, sessionId, message: 'Hi', idempotencyKey: 'late-1' }), (error: HostError) => {
    assert.deepEqual([error.code, error.message, error.details],
      ['CHAT_GONE', 'This chat was deleted, so your message was not sent.', { code: 'CHAT_GONE', reason: 'deleted' }])
    return true
  })
  assert.equal(host.store.getChat(key), undefined)
})

test('a disk that is full stops nobody from reading, and the waiting message runs later', async (t) => {
  const { host, script, ask, state } = setup(t)
  host.start()
  const hold = gate()
  script.run = async () => hold.wait
  await ask('chat.send', { sessionKey: main, message: 'One', idempotencyKey: 'one' })
  await ask('chat.send', { sessionKey: main, message: 'Two', idempotencyKey: 'two' })
  await until(() => host.busy())
  const { db } = host.store
  const exec = db.exec.bind(db)
  let full = false
  db.exec = (sql: string) => {
    if (full && sql.startsWith('BEGIN')) throw Error('database or disk is full')
    return exec(sql)
  }
  // Read-only keeps the second message waiting until the disk is full.
  state.readOnly = true
  hold.open()
  await until(() => !host.busy())
  full = true
  state.readOnly = false
  for (const method of ['agents.list', 'sessions.list', 'chat.history']) assert.ok(await ask(method, { sessionKey: main }), method)
  full = false
  await ask('agents.list')
  await until(() => host.store.getRun('two')?.state === 'done')
})

test('a step whose save is rolled back is saved again with its words', async (t) => {
  const { host, script, ask, rows } = setup(t)
  host.start()
  const { db } = host.store
  const exec = db.exec.bind(db)
  let fail = false
  db.exec = (sql: string) => {
    if (fail && sql === 'COMMIT') {
      fail = false
      throw Error('database or disk is full')
    }
    return exec(sql)
  }
  script.run = (input) => {
    input.emit({ type: 'text', delta: 'A useful answer.' })
    fail = true
    input.emit({ type: 'toolStart', id: 'c1', name: 'run', input: {} })
    input.emit({ type: 'toolEnd', id: 'c1', ok: false, output: 'Stopped' })
    return { reason: 'stopped' }
  }
  await ask('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'go' })
  await until(() => host.store.getRun('go')?.state === 'failed')
  assert.deepEqual((await rows()).map((row) => row.content[0]?.text ?? row.content[0]?.type ?? row.stopReason), ['Go', 'A useful answer.', 'toolCall', 'error'])
})

test('a message sent during a reply survives failed saves and the chat never hangs', async (t) => {
  const { host, script, ask } = setup(t)
  host.start()
  const hold = gate()
  const { store } = host
  const save = store.saveRun.bind(store)
  let bad = 2
  store.saveRun = (run, change) => {
    if (change.state === 'running' && run === 'two' && bad) {
      bad--
      throw Error('database or disk is full')
    }
    return save(run, change)
  }
  script.steer = () => false
  script.run = async (input) => {
    if (input.message.text === 'One') await hold.wait
    return reply('Fine.')(input)
  }
  await ask('chat.send', { sessionKey: main, message: 'One', idempotencyKey: 'one' })
  await until(() => host.busy())
  await ask('chat.send', { sessionKey: main, message: 'Two', idempotencyKey: 'two' })
  assert.equal(store.getRun('two')?.state, 'waiting')
  hold.open()
  await until(() => bad === 1)
  await ask('agents.list')
  assert.equal(bad, 0)
  await ask('agents.list')
  await until(() => store.getRun('two')?.state === 'done')
  await until(() => !host.busy())
})

test('automatic approval is limited to tool requests on new replies, and revocation takes effect mid-reply', async (t) => {
  const { host, script, ask, state } = setup(t)
  host.start()
  const { chat, asked, finished } = client(host, HQChat as never)
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const set = (on: boolean) => host.bots.save('otto', host.bots.get('otto')!.revision, { access: 'full', autoApprove: on })
  set(true)
  const answers: unknown[] = []
  script.run = async ({ guard }) => {
    answers.push(await guard.approve(command))
    answers.push(await guard.approve({ ...command, always: true }))
    answers.push(await guard.approve({ ...command, detail: 'x'.repeat(61_000) }))
    state.readOnly = true
    answers.push(await guard.approve(command))
    state.readOnly = false
    answers.push(await guard.question([{ id: 'x', question: 'Which file?' }]))
    set(false)
    set(true)
    answers.push(await guard.approve(command))
  }
  await chat.send(outgoing('auto-1', 'Check the project'))
  await until(() => asked().length === 1)
  assert.deepEqual(answers, ['once', 'once', 'deny', 'stopped'])
  const q = asked()[0]
  assert.equal(q.type, 'clarify')
  await chat.answer({ profile: 'otto', sid: main, id: q.id, type: 'clarify', rpc: true, frame: q.frame, review: promptReview(q), generation: q.generation, value: '', dismiss: true } as never)
  await until(() => asked().length === 2)
  const [{ id, revision }] = (await ask('exec.approval.list')).approvals
  await ask('approval.resolve', { id, revision, decision: 'deny' })
  await until(() => finished('auto-1'))
  assert.equal(answers.at(-1), 'deny')
})
