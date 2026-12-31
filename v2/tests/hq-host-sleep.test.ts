import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HQHost } from '../electron/hqHost/host'
import { localPrincipal } from '../electron/hqHost/wire'
import type { ApprovalAnswer, Driver, DriverEnd, Fields, RunInput } from '../electron/hqHost/types'

const main = 'agent:otto:main'
const words = 'This Mac went to sleep before the reply was finished.'
type Reply = Record<string, any>
type Script = (input: RunInput) => Promise<DriverEnd | void>

/** Let promises run. The timers here only move when a test moves them. */
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((next) => setImmediate(next))
}
/** A connection that died without a word: nothing comes, and only an abort ends it. */
const hangs = ({ signal }: RunInput) => new Promise<void>((done) => (signal.aborted ? done() : signal.addEventListener('abort', () => done(), { once: true })))

function setup(t: TestContext, run: Script, near = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-sleep-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const script = { run }
  const inputs: RunInput[] = []
  const fake: Driver = {
    id: 'openai', near,
    status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', context: 100_000 }],
    run(input) {
      inputs.push(input)
      return { done: (async (): Promise<DriverEnd> => (await script.run(input)) ?? { reason: input.signal.aborted ? 'stopped' : 'done' })() }
    },
    close: async () => {},
  }
  // The clock goes on while a computer sleeps. Its timers do not.
  let asleep = 0
  const host = new HQHost({
    dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2.1.0', tools: () => [], now: () => Date.now() + asleep,
    drivers: { get: () => fake, list: async () => [], models: async () => [{ provider: await fake.status(), models: await fake.models() }], close: async () => {} },
  })
  t.after(() => host.close())
  host.bots.create({ name: 'Otto', model: { provider: 'openai', model: 'sample' }, instructions: '' })
  host.start()
  const ends: Reply[] = []
  host.listen((event, payload) => void (event === 'chat' && payload.state !== 'delta' && ends.push(payload)))
  const ask = (method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<Reply>
  const write = (id: string) => ask('chat.send', { sessionKey: main, message: id, idempotencyKey: id })
  const rows = async () => (await ask('chat.history', { sessionKey: main })).messages as Reply[]
  const sleep = (ms: number) => {
    host.suspend()
    asleep += ms
    host.wake()
  }
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms)
    await settle()
  }
  return { host, script, inputs, ends, ask, write, rows, sleep, pass }
}

test('a reply whose connection died ends once, in words, and is not sent again', async (t) => {
  const { host, inputs, ends, write, rows, sleep, pass } = setup(t, async (input) => {
    input.emit({ type: 'text', delta: 'Half a' })
    return hangs(input)
  })
  await write('one')
  await settle()
  host.suspend()
  assert.equal(host.store.getRun('one')?.partial, 'Half a', 'saved before the computer sleeps')
  sleep(60 * 60_000)
  await pass(29_000)
  assert.equal(host.busy(), 1)
  await pass(1500)
  assert.equal(host.busy(), 0)
  assert.deepEqual(ends.map((end) => [end.state, end.errorMessage]), [['error', words]])
  const saved = await rows()
  assert.deepEqual(saved.map((row) => row.content[0]?.text ?? row.errorMessage), ['one', 'Half a', words])
  await pass(10 * 60_000)
  sleep(1000)
  await pass(60_000)
  assert.equal(inputs.length, 1, 'commands may have run, so nobody but the person sends it again')
  assert.equal(ends.length, 1)
})

test('a driver that finds its connection gone says the same, and any other failure keeps its own words', async (t) => {
  let fail = (_end: DriverEnd) => {}
  const { ends, write, sleep, pass } = setup(t, () => new Promise<DriverEnd>((done) => (fail = done)))
  await write('one')
  await settle()
  sleep(60_000)
  fail({ reason: 'failed', error: { code: 'offline', message: 'HQ couldn’t reach OpenAI.' } })
  await settle()
  await write('two')
  await settle()
  sleep(60_000)
  fail({ reason: 'failed', error: { code: 'billing', message: 'Your OpenAI account is out of credit.' } })
  await settle()
  await write('three')
  await settle()
  fail({ reason: 'failed', error: { code: 'offline', message: 'HQ couldn’t reach OpenAI.' } })
  await pass(60_000)
  assert.deepEqual(ends.map((end) => end.errorMessage), [words, 'Your OpenAI account is out of credit.', 'HQ couldn’t reach OpenAI.'])
})

test('a reply that still works goes on, and so do a command and a person who is asked', async (t) => {
  let go = () => {}
  const { host, script, ends, ask, write, sleep, pass } = setup(t, async ({ emit }) => {
    emit({ type: 'text', delta: 'One. ' })
    await new Promise<void>((next) => (go = next))
    emit({ type: 'text', delta: 'Two.' })
    await new Promise<void>((next) => (go = next))
  })
  await write('one')
  await settle()
  sleep(60_000)
  await pass(20_000)
  go()
  await settle()
  await pass(5 * 60_000)
  assert.equal(host.busy(), 1, 'it spoke after the sleep, so it may think for a while')
  go()
  await settle()

  script.run = async ({ emit }) => {
    emit({ type: 'toolStart', id: 'c1', name: 'run_command', input: {} })
    await new Promise<void>((next) => (go = next))
    emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'ok' })
  }
  await write('two')
  await settle()
  sleep(60_000)
  await pass(10 * 60_000)
  assert.equal(host.busy(), 1)
  go()
  await settle()

  const answers: ApprovalAnswer[] = []
  script.run = async ({ guard }) => void answers.push(await guard.approve({ kind: 'command', title: 'Run a command', detail: 'npm test', command: 'npm test' }))
  await write('three')
  await settle()
  sleep(60_000)
  await pass(5 * 60_000)
  const [{ id, revision }] = (await ask('exec.approval.list')).approvals
  await ask('approval.resolve', { id, revision, decision: 'allow-once' })
  await settle()
  assert.deepEqual(answers, ['once'])
  assert.deepEqual(ends.map((end) => end.state), ['final', 'final', 'final'])
})

test('words that were waiting here when the computer woke do not count as a live connection', async (t) => {
  let late = () => {}
  const { host, ends, write, sleep, pass } = setup(t, async (input) => {
    late = () => input.emit({ type: 'text', delta: 'From before.' })
    return hangs(input)
  })
  await write('one')
  await settle()
  sleep(60_000)
  late()
  await pass(31_000)
  assert.equal(host.busy(), 0)
  assert.equal(ends[0].errorMessage, words)
})

test('a model nearby may take minutes to load again', async (t) => {
  const { host, write, sleep, pass } = setup(t, hangs, true)
  await write('one')
  await settle()
  sleep(60_000)
  await pass(4 * 60_000)
  assert.equal(host.busy(), 1)
  await pass(61_000)
  assert.equal(host.busy(), 0)
})

test('Stop after waking is a stop, and what waited is answered next', async (t) => {
  const { inputs, script, ends, ask, write, sleep, pass } = setup(t, hangs)
  await write('one')
  await settle()
  await write('two')
  sleep(60_000)
  await ask('chat.abort', { sessionKey: main })
  await settle()
  assert.equal(ends[0].state, 'aborted')
  assert.equal(inputs.length, 2)
  // The next one started after the sleep, so nothing waits for it to speak.
  await pass(10 * 60_000)
  assert.equal(ends.length, 1)
  script.run = async () => {}
  sleep(60_000)
  await pass(31_000)
  assert.equal(ends[1].errorMessage, words)
  assert.deepEqual(inputs.map((input) => input.message.text), ['one', 'two'])
})

test('a request whose time passed during the sleep ends on waking, and is not done', async (t) => {
  const answers: ApprovalAnswer[] = []
  const asked: unknown[] = []
  const { host, script, ask, write, sleep } = setup(t, async ({ guard }) =>
    void answers.push(await guard.approve({ kind: 'command', title: 'Run a command', detail: 'npm test', command: 'npm test' })))
  const closed: Reply[] = []
  host.listen((event, payload) => void (event.endsWith('.resolved') && closed.push(payload)))
  await write('one')
  await settle()
  const [{ id, revision }] = (await ask('exec.approval.list')).approvals
  sleep(20 * 60_000)
  await settle()
  assert.deepEqual(answers, [], 'its time has not passed yet')
  sleep(11 * 60_000)
  await settle()
  assert.deepEqual(answers, ['expired'])
  assert.deepEqual([closed[0].decision, closed[0].reason, closed[0].by], ['deny', 'expired', undefined])
  await assert.rejects(ask('approval.resolve', { id, revision, decision: 'allow-once' }), { code: 'ALREADY_ANSWERED', message: 'This request expired.' })
  assert.equal(host.busy(), 0)

  script.run = async ({ guard }) => void asked.push(await guard.question([{ id: 'a', question: 'Which one?' }]))
  await write('two')
  await settle()
  sleep(31 * 60_000)
  await settle()
  assert.deepEqual(asked, ['expired'])
})
