import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HQChat } from '../electron/hqHost/chat'
import { HQHost } from '../electron/hqHost/host'
import { hostWire, localPrincipal } from '../electron/hqHost/wire'
import type { Driver, DriverEnd, Fields, RunInput } from '../electron/hqHost/types'
import type { DesktopEvent } from '../src/shared/types'

// What a Bot thinks is for the person to read. It reaches no model, search or list.

const main = 'agent:otto:main'
type Reply = Record<string, any>
function gate() {
  let resolve = () => {}
  const promise = new Promise<void>((next) => (resolve = next))
  return { promise, resolve: () => resolve() }
}
async function until(check: () => unknown, what = 'the expected state') {
  for (const end = Date.now() + 6000; Date.now() < end; ) {
    if (check()) return
    await new Promise((next) => setTimeout(next, 2))
  }
  assert.fail('Timed out waiting for ' + what)
}

function setup(t: TestContext, run: (input: RunInput) => Promise<DriverEnd | void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-thinking-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const inputs: RunInput[] = []
  const script = { run }
  const fake: Driver = {
    id: 'openai',
    status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', context: 100_000 }],
    run(input) {
      inputs.push(input)
      return { done: (async (): Promise<DriverEnd> => (await script.run(input)) ?? { reason: input.signal.aborted ? 'stopped' : 'done' })() }
    },
    close: async () => {},
  }
  const host = new HQHost({
    dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2.1.0', tools: () => [],
    drivers: { get: () => fake, list: async () => [], models: async () => [{ provider: await fake.status(), models: await fake.models() }], close: async () => {} },
  })
  t.after(() => host.close())
  host.bots.create({ name: 'Otto', model: { provider: 'openai', model: 'sample' }, instructions: '' })
  host.start()
  const events: [string, Reply][] = []
  host.listen((event, payload) => events.push([event, payload]))
  const ask = (method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<Reply>
  const write = async (id: string) => {
    await ask('chat.send', { sessionKey: main, message: id, idempotencyKey: id })
    await until(() => !host.busy())
  }
  const live = () => events.flatMap(([name, p]) => {
    if (name === 'agent' && p.stream === 'thinking') return ['~' + p.data.delta]
    if (name === 'agent' && p.stream === 'tool') return [p.data.phase]
    return name === 'chat' && (p.deltaText || p.state !== 'delta') ? [p.deltaText || p.state] : []
  })
  const parts = async () => ((await ask('chat.history', { sessionKey: main, limit: 90 })).messages as Reply[]).filter((row) => row.role === 'assistant')
    .map((row) => row.content.map((block: Reply) => (block.type === 'thinking' ? '~' + block.thinking : block.type === 'text' ? block.text : block.name)))
  return { host, inputs, script, events, ask, write, live, parts }
}

test('thinking comes ahead of the words, steps and end that follow it, and history has it first', async (t) => {
  const s = setup(t, async ({ emit }) => {
    emit({ type: 'thinking', delta: 'The person ' })
    emit({ type: 'thinking', delta: 'asks.' })
    emit({ type: 'text', delta: 'Let me look.' })
    emit({ type: 'toolStart', id: 'c1', name: 'read_file', input: {} })
    emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'blue' })
    // After its calls a new step begins.
    emit({ type: 'thinking', delta: 'So it is blue.' })
    emit({ type: 'native', content: [1] })
    emit({ type: 'toolStart', id: 'c2', name: 'list_files', input: {} })
    emit({ type: 'toolEnd', id: 'c2', ok: true, output: '' })
    // A step of nothing but thinking hands it on.
    emit({ type: 'thinking', delta: 'One more.' })
    emit({ type: 'native', content: [2] })
    emit({ type: 'thinking', delta: 'Done.' })
    emit({ type: 'text', delta: 'Blue.' })
  })
  await s.write('one')
  assert.deepEqual(s.live(), [
    '~The person asks.', 'Let me look.', 'start', 'result', '~So it is blue.', 'start', 'result', '~One more.\n\nDone.', s.live()[8], 'final',
  ])
  assert.match(s.live()[8], /Blue\.$/)
  assert.deepEqual(await s.parts(), [['~The person asks.', 'Let me look.'], ['read_file'], ['~So it is blue.', 'list_files'], ['~One more.\n\nDone.', 'Blue.']])
  assert.ok(s.events.every(([, p]) => p.stream !== 'thinking' || (p.sessionKey === main && p.agentId === 'otto' && p.runId === 'one' && p.sessionId)))
})

test('it is grouped, holds 8,000 characters a step, and is dropped when nothing follows', async (t) => {
  const s = setup(t, async ({ emit }) => {
    for (let i = 0; i < 500; i++) emit({ type: 'thinking', delta: 'x'.repeat(40) })
    emit({ type: 'text', delta: 'Fine.' })
    emit({ type: 'toolStart', id: 'c', name: 'read_file', input: {} })
    emit({ type: 'toolEnd', id: 'c', ok: true, output: '' })
    emit({ type: 'thinking', delta: 'Left over.' })
  })
  await s.write('one')
  const told = s.live().filter((text) => text.startsWith('~x'))
  assert.deepEqual([told.length, told[0].length], [1, 8001])
  assert.deepEqual((await s.parts()).map((part) => part[0].length), [8001, 'read_file'.length])
  assert.ok(!JSON.stringify(s.host.store.messages(main)).includes('Left over'))
})

test('no model, search, list or summary gets it', async (t) => {
  const s = setup(t, async ({ emit }) => {
    emit({ type: 'thinking', delta: 'Zebra ' })
    emit({ type: 'text', delta: 'Fine.' })
  })
  await s.write('one')
  await s.write('two')
  assert.ok(s.inputs[1].history.length === 2 && !JSON.stringify(s.inputs[1].history).includes('Zebra'))
  assert.ok(!s.inputs[1].instructions.includes('Zebra'))
  const found = await s.ask('sessions.search', { query: 'Zebra' })
  assert.ok(!JSON.stringify(found).includes('Fine'))
  assert.ok(!JSON.stringify(await s.ask('sessions.list')).includes('Zebra'))
  assert.equal(s.host.store.getChat(main)!.preview, 'Fine.')
})

test('a window shows it live and from history, and one that opens midway has it once', async (t) => {
  const mid = gate()
  const s = setup(t, async ({ emit }) => {
    emit({ type: 'thinking', delta: 'First ' })
    await mid.promise
    emit({ type: 'thinking', delta: 'then.' })
    emit({ type: 'toolStart', id: 'c1', name: 'read_file', input: {} })
    emit({ type: 'toolEnd', id: 'c1', ok: true, output: '' })
    emit({ type: 'thinking', delta: 'Good.' })
    emit({ type: 'text', delta: 'Fine.' })
  })
  const window = async () => {
    const events: DesktopEvent[] = []
    const chat = new HQChat(hostWire(s.host), (event) => events.push(event))
    await chat.roster({})
    const opened = await chat.open({ profile: 'otto' })
    const seen = () => events.flatMap((event) => (event.kind === 'chat' ? [event] : []))
    const thoughts = () => seen().filter((event) => event.type === 'reasoning.delta').reduce((all, { payload }) => (payload.replace ? '' : all) + payload.text, '')
    return { chat, seen, thoughts, opened }
  }
  const early = await window()
  void s.write('one')
  await until(() => early.thoughts() === 'First ')
  const late = await window()
  assert.equal(late.opened.running, true)
  assert.equal(late.thoughts(), 'First ')
  mid.resolve()
  await until(() => !s.host.busy())
  for (const one of [early, late]) {
    await until(() => one.seen().some((event) => event.type === 'message.complete'))
    assert.equal(one.thoughts(), 'First then.Good.')
    const types = one.seen().map((event) => event.type).filter((type) => ['reasoning.delta', 'tool.start', 'message.delta'].includes(type))
    assert.ok(types.indexOf('tool.start') < types.lastIndexOf('reasoning.delta') && types.lastIndexOf('reasoning.delta') < types.lastIndexOf('message.delta'))
  }
  const { rows } = await early.chat.open({ profile: 'otto' })
  assert.deepEqual(rows.map((row) => [row.role, row.role === 'tool' ? '' : row.text, row.thought]), [
    ['user', 'one', undefined], ['assistant', '', 'First then.'], ['tool', '', undefined], ['assistant', 'Fine.', 'Good.'],
  ])
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length)
  assert.ok(rows[1].id.endsWith(':thought'))
})
