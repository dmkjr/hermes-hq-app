import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HQChat } from '../electron/hqHost/chat'
import { HQHost } from '../electron/hqHost/host'
import { hostWire, localPrincipal } from '../electron/hqHost/wire'
import type { AddedMessage, ApprovalAnswer, Driver, DriverEnd, Fields, HostDeps, QuestionAnswer, RunInput } from '../electron/hqHost/types'
import type { DesktopEvent, Outgoing } from '../src/shared/types'

// The owner's rule: a person writes whenever they like and it just works.

const main = 'agent:otto:main'
const png = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mNQWOBAU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAPfgAD064+oIAAAAAElFTkSuQmCC'
type Script = { run(input: RunInput): Promise<DriverEnd | void>; steer?(message: AddedMessage, input: RunInput): boolean | Promise<boolean> }

async function until(check: () => unknown, what = 'the expected state', ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (check()) return
    await new Promise((next) => setTimeout(next, 2))
  }
  assert.fail('Timed out waiting for ' + what)
}
const aborted = ({ signal }: RunInput) => new Promise<void>((done) => (signal.aborted ? done() : signal.addEventListener('abort', () => done(), { once: true })))
function gate() {
  let open = () => {}
  return { wait: new Promise<void>((next) => (open = next)), open: () => open() }
}

function setup(t: TestContext, script: Script, root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-sending-'))), context: number | undefined = 1_000_000) {
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const inputs: RunInput[] = []
  const fake: Driver = {
    id: 'openai',
    status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', ...(context && { context }) }, { id: 'other', name: 'Other', context: 1_000_000 }],
    run(input) {
      inputs.push(input)
      return {
        done: (async (): Promise<DriverEnd> => (await script.run(input)) ?? { reason: input.signal.aborted ? 'stopped' : 'done' })(),
        ...(script.steer ? { steer: async (message: AddedMessage) => script.steer!(message, input) } : {}),
      }
    },
    close: async () => {},
  }
  const deps: HostDeps = {
    dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2.1.0', tools: () => [],
    drivers: { get: () => fake, list: async () => [], models: async () => [{ provider: await fake.status(), models: await fake.models() }], close: async () => {} },
  }
  const open = () => {
    const host = new HQHost(deps)
    t.after(() => host.close())
    if (!host.bots.list().length) host.bots.create({ name: 'Otto', model: { provider: 'openai', model: 'sample' }, instructions: '' })
    host.start()
    return host
  }
  return { root, inputs, open }
}
const ask = (host: HQHost, method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<Record<string, any>>
const write = (host: HQHost, id: string, message = id, more: Fields = {}) => ask(host, 'chat.send', { sessionKey: main, message, idempotencyKey: id, ...more })
const rows = async (host: HQHost) => (await ask(host, 'chat.history', { sessionKey: main, limit: 500 })).messages as Record<string, any>[]
const texts = async (host: HQHost) => (await rows(host)).map((row) => row.content[0]?.text ?? row.content[0]?.type)
const outgoing = (id: string, text = id, more: Partial<Outgoing> = {}): Outgoing => ({ profile: 'otto', sid: main, id, text, files: [], queued: true, ...more })
async function client(host: HQHost) {
  const events: DesktopEvent[] = []
  const chat = new HQChat(hostWire(host), (event) => events.push(event))
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const seen = () => events.flatMap((event) => (event.kind === 'chat' ? [event] : []))
  return { chat, events, seen }
}
const attachments = [
  { type: 'image', mimeType: 'image/png', fileName: 'square.png', content: png },
  { type: 'file', mimeType: 'text/plain', fileName: 'plan.txt', content: Buffer.from('Peas first').toString('base64') },
]

test('a working reply takes text, pictures and files, and the window hears when', async (t) => {
  const mid = gate()
  const got: AddedMessage[] = []
  const { open } = setup(t, {
    async run({ emit }) {
      emit({ type: 'text', delta: 'Let me look.' })
      await mid.wait
      emit({ type: 'steered', ids: got.map((one) => one.id) })
      emit({ type: 'text', delta: 'Peas it is.' })
    },
    steer: (message) => !!got.push(message),
  })
  const host = open()
  const { chat, seen } = await client(host)
  assert.equal((await chat.send(outgoing('one'))).status, 'started')
  await until(() => seen().some((event) => event.type === 'message.delta'))
  assert.equal((await chat.send(outgoing('two'))).status, 'scheduled')
  await write(host, 'three', '', { attachments })
  await until(() => got.length === 2)
  assert.deepEqual(got.map((one) => [one.id, one.text, one.files.map((file) => [file.name, file.image])]), [['two', 'two', []], ['three', '', [['square.png', true], ['plan.txt', false]]]])

  // Not taken up yet: last, in order, and marked. What the reply says meanwhile stays above them.
  const { rows: shown } = await chat.open({ profile: 'otto' })
  assert.deepEqual(shown.map((row) => [row.run, row.waiting, row.files?.length]), [['one', undefined, undefined], ['two', true, undefined], ['three', true, 2]])
  assert.ok(!seen().some((event) => event.type === 'message.taken'))
  mid.open()
  await until(() => seen().some((event) => event.type === 'message.complete'))
  const after = seen().map((event) => (event.type === 'message.delta' ? event.payload.text : event.type === 'message.taken' ? event.payload.runs : event.type))
  assert.deepEqual(after.slice(-3), [['two', 'three'], 'Peas it is.', 'message.complete'])
  const saved = await chat.history({ profile: 'otto', sid: main, cursor: '' })
  assert.deepEqual(saved.rows.map((row) => [row.role, row.run, row.waiting]), [['user', 'one', undefined], ['assistant', undefined, undefined], ['user', 'two', undefined], ['user', 'three', undefined], ['assistant', undefined, undefined]])
  assert.deepEqual(saved.rows.filter((row) => row.role === 'user').map((row) => row.id), shown.map((row) => row.id), 'a bubble keeps its id')
})

test('what no reply took is answered together in one reply, each message in a bubble of its own', async (t) => {
  const hold = gate()
  const { inputs, open } = setup(t, { run: async (input) => {
    if (inputs.length === 1) await hold.wait
    input.emit({ type: 'text', delta: 'Fine.' })
  } })
  const host = open()
  const { seen } = await client(host)
  await write(host, 'one')
  await until(() => inputs.length)
  const all = Array.from({ length: 20 }, (_, i) => 'm' + i)
  // Twenty at once, from anywhere, one with a file.
  const sent = await Promise.all(all.map((id, i) => write(host, id, id, i === 7 ? { attachments: [attachments[1]] } : {})))
  assert.ok(sent.every((one) => one.status === 'queued'))
  hold.open()
  await until(() => inputs.length === 2 && !host.busy())
  assert.equal(inputs[1].message.text, all.join('\n\n'))
  assert.deepEqual(inputs[1].message.files.map((file) => file.name), ['plan.txt'])
  assert.deepEqual(await texts(host), ['one', 'Fine.', ...all, 'Fine.'])
  assert.deepEqual(seen().filter((event) => event.type === 'message.taken').map((event) => event.payload.runs), [all])
  // The same send again says that it is done, and adds nothing.
  assert.deepEqual(await write(host, 'm3'), { runId: 'm3', status: 'ok' })
  assert.equal((await rows(host)).length, 23)
})

test('an open question is answered by what the person writes, once', async (t) => {
  const answers: QuestionAnswer[] = []
  const steered: string[] = []
  const { open } = setup(t, {
    async run({ emit, guard }) {
      emit({ type: 'toolStart', id: 'q', name: 'ask_person', input: {} })
      answers.push(await guard.question([{ id: 'color', question: 'Which colour?', options: [{ label: 'Red' }] }, { id: 'size', question: 'How big?' }]))
      emit({ type: 'toolEnd', id: 'q', ok: true, output: 'answered' })
      emit({ type: 'text', delta: 'Teal it is.' })
    },
    steer: ({ id }) => !!steered.push(id),
  })
  const host = open()
  const { chat, events, seen } = await client(host)
  await chat.send(outgoing('one'))
  await until(() => events.some((event) => event.kind === 'request'))
  await chat.send(outgoing('two', 'Teal, and quite small'))
  await until(() => !host.busy())
  assert.deepEqual(answers, [{ color: ['Teal, and quite small'], size: ['(The person answered everything in one message. See the first answer.)'] }])
  assert.deepEqual(steered, [], 'the answer carried it already')
  assert.deepEqual(await texts(host), ['one', 'toolCall', 'answered', 'Teal, and quite small', 'Teal it is.'])
  const cancel = seen().find((event) => event.type === 'request.cancel')
  assert.equal(cancel?.payload.replied, true)
})

test('a request for approval closes without a yes when the person writes, whatever they write', async (t) => {
  const answers: ApprovalAnswer[] = []
  const order: string[] = []
  const { inputs, open } = setup(t, {
    async run({ emit, guard, message }) {
      if (message.text !== 'one') return void emit({ type: 'text', delta: 'Later.' })
      emit({ type: 'toolStart', id: 'c', name: 'run_command', input: {} })
      for (const command of ['rm lamp', 'rm shade']) answers.push(await guard.approve({ kind: 'command', title: 'Run a command', detail: '', command, remember: 'command:/x\n' + command }))
      order.push('told')
      emit({ type: 'toolEnd', id: 'c', ok: false, output: 'no' })
      emit({ type: 'steered', ids: ['yes'] })
      // Once the Bot has read the message it can ask again.
      answers.push(await guard.approve({ kind: 'command', title: 'Run a command', detail: '', command: 'rm lamp' }))
    },
    steer: ({ id }) => !!order.push(id),
  })
  const host = open()
  const { chat, seen } = await client(host)
  await chat.send(outgoing('one'))
  await until(() => seen().some((event) => event.type === 'approval.request' || event.type.startsWith('tool.start')))
  const pending = async () => (await ask(host, 'exec.approval.list')).approvals as Fields[]
  while (!(await pending()).length) await new Promise((next) => setTimeout(next, 2))
  await chat.send(outgoing('yes', 'yes'))
  await until(() => order.includes('told'))
  assert.deepEqual(answers.slice(0, 2), ['wrote', 'wrote'], 'the second request of the same step closes as well')
  assert.deepEqual(order, ['yes', 'told'], 'the message is there before the refusal')
  assert.equal(seen().find((event) => event.type === 'approval.settled')?.payload.replied, true)
  while (!(await pending()).length) await new Promise((next) => setTimeout(next, 2))
  const [again] = await pending()
  await ask(host, 'approval.resolve', { id: again.id, revision: again.revision, decision: 'allow-once' })
  await until(() => !host.busy())
  assert.deepEqual(answers, ['wrote', 'wrote', 'once'])
  assert.equal(inputs.length, 1)
})

test('a message for another model, a stop and a driver that can’t take it all lead to one next answer', async (t) => {
  const steered: string[] = []
  const { inputs, open } = setup(t, {
    async run(input) {
      input.emit({ type: 'text', delta: 'Hm.' })
      if (inputs.length === 1) await aborted(input)
    },
    steer: ({ id }) => !steered.push(id),
  })
  const host = open()
  await write(host, 'one')
  await until(() => inputs.length)
  await write(host, 'two')
  await until(() => steered.length)
  await ask(host, 'sessions.patch', { key: main, model: 'openai/other' })
  await write(host, 'three')
  await ask(host, 'chat.abort', { sessionKey: main })
  await until(() => inputs.length === 2 && !host.busy())
  assert.deepEqual([inputs[1].model, inputs[1].message.text], ['other', 'two\n\nthree'])
  assert.deepEqual(steered.filter((id) => id === 'three'), [])
  assert.deepEqual(await texts(host), ['one', 'Hm.', 'two', 'three', 'Hm.'])
})

test('a crash loses nothing: what was read stays, what was not is answered', async (t) => {
  const taken = gate()
  const { root, inputs, open } = setup(t, {
    async run(input) {
      input.emit({ type: 'text', delta: 'Half' })
      await taken.wait
      input.emit({ type: 'steered', ids: ['two'] })
      input.emit({ type: 'text', delta: ' a' })
      await aborted(input)
    },
    steer: () => true,
  })
  const host = open()
  await write(host, 'one')
  await until(() => inputs.length)
  await write(host, 'two')
  await write(host, 'three')
  taken.open()
  await until(() => host.store.getRun('two')?.state === 'steered')
  // What is on the disk at this very moment.
  const copy = realpathSync(mkdtempSync(join(tmpdir(), 'hq-sending-')))
  cpSync(root, copy, { recursive: true })
  const next = setup(t, { run: async ({ emit }) => emit({ type: 'text', delta: 'Back.' }) }, copy)
  const again = next.open()
  await until(() => next.inputs.length && !again.busy())
  assert.deepEqual(next.inputs.map((input) => input.message.text), ['three'])
  assert.deepEqual((await texts(again)).filter((text) => text !== undefined), ['one', 'Half', 'two', 'three', 'Back.'])
})

test('what is written just before a request or question opens closes it, and is no answer to it', async (t) => {
  const late = gate()
  const got: unknown[] = []
  const { open } = setup(t, {
    async run({ emit, guard, message }) {
      if (message.text !== 'one') return void emit({ type: 'text', delta: 'Later.' })
      await late.wait
      got.push(await guard.approve({ kind: 'command', title: 'Run a command', detail: '', command: 'rm lamp' }))
      got.push(await guard.question([{ id: 'color', question: 'Which colour?' }]))
      emit({ type: 'steered', ids: ['stop'] })
      emit({ type: 'text', delta: 'Nothing was deleted.' })
    },
    steer: () => true,
  })
  const host = open()
  await write(host, 'one')
  await write(host, 'stop', 'Stop, do not delete anything')
  late.open()
  await until(() => !host.busy())
  assert.deepEqual(got, ['wrote', 'wrote'])
  assert.deepEqual(await texts(host), ['one', 'Stop, do not delete anything', 'Nothing was deleted.'])
})

test('messages that fit alone never fail together, whether HQ knows how much the model holds or not', async (t) => {
  const text = (id: string) => id + ' ' + 'x'.repeat(9000)
  for (const context of [8000, 0]) {
    const hold = gate()
    const offered: string[] = []
    const { inputs, open } = setup(t, {
      async run({ message, emit }) {
        if (inputs.length === 1) await hold.wait
        if (message.text.length > 12_000) return { reason: 'failed', error: { code: 'context', message: 'Too long.', clean: true } }
        emit({ type: 'text', delta: 'Read ' + message.text.slice(0, 3) })
      },
      steer: ({ id }) => !offered.push(id),
    }, undefined, context)
    const host = open()
    const { seen } = await client(host)
    await write(host, 'one', text('one'))
    await until(() => inputs.length)
    for (const id of ['two', 'six', 'ten']) await write(host, id, text(id))
    hold.open()
    await until(() => !host.busy(), 'every answer')
    assert.deepEqual((await texts(host)).map((one) => one.slice(0, 8).trim()), ['one xxxx', 'Read one', 'two xxxx', 'Read two', 'six xxxx', 'Read six', 'ten xxxx', 'Read ten'])
    assert.deepEqual((await rows(host)).filter((row) => row.role === 'user').map((row) => row.idempotencyKey), ['one', 'two', 'six', 'ten'])
    assert.ok(!seen().some((event) => event.type === 'error'))
    if (context) assert.deepEqual(offered, [], 'a reply is only offered what still fits')
  }
})

test('every open window shows what another one sent, in its place', async (t) => {
  const mid = gate()
  const { open } = setup(t, {
    async run({ emit, message }) {
      emit({ type: 'text', delta: 'To ' + message.text })
      await mid.wait
    },
  })
  const host = open()
  const [here, there] = [await client(host), await client(host)]
  await here.chat.send(outgoing('one'))
  await until(() => there.seen().some((event) => event.type === 'message.delta'))
  await write(host, 'two', 'two', { attachments })
  const { emptyThread, eventIn } = await import('../src/shared/messages')
  const drawn = () => there.seen().reduce(eventIn, { ...emptyThread('otto', main), sid: main, loading: false })
  assert.deepEqual(drawn().rows.map((row) => [row.role, row.text, row.run, row.waiting, row.files?.map((file) => !!file.url)]), [
    ['user', 'one', 'one', undefined, undefined], ['assistant', 'To one', 'one', undefined, undefined], ['user', 'two', 'two', true, [true, false]],
  ])
  mid.open()
  await until(() => !host.busy())
  await until(() => drawn().rows.length === 4)
  const saved = await there.chat.open({ profile: 'otto' })
  assert.deepEqual(drawn().rows.map((row) => row.text), saved.rows.map((row) => row.text))
  assert.deepEqual(drawn().rows.filter((row) => row.role === 'user').map((row) => row.id), saved.rows.filter((row) => row.role === 'user').map((row) => row.id))
})

// ------------------------------------------------------------------ Everything at once

/** The same numbers every time for the same seed. */
function dice(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296
  }
  return { chance: (p: number) => next() < p, up: (n: number) => Math.floor(next() * n) }
}
const names = (text: string) => [...text.matchAll(/(m\d+)!/g)].map((found) => found[1])

for (const seed of (process.env.HQ_SEEDS ?? '1,2,3,4,5,6,7,8,9,10,11,12').split(',').map(Number))
  test(`whatever happens, no message is lost, doubled, moved or left waiting (seed ${seed})`, async (t) => {
    const roll = dice(seed)
    const pause = (most: number) => new Promise((next) => setTimeout(next, roll.up(most)))
    /** What the model read, by reply. `whole` once that reply ended well. */
    const heard: { ids: string[]; whole: boolean }[] = []
    let yes = 0
    let clicked = 0
    let calm = false
    const held = new Map<RunInput, AddedMessage[]>()
    const { open } = setup(t, {
      async run(input) {
        const mine = { ids: names(input.message.text), whole: false }
        heard.push(mine)
        const unread: AddedMessage[] = []
        held.set(input, unread)
        const read = () => {
          const now = unread.splice(0)
          if (!now.length || input.signal.aborted) return
          mine.ids.push(...now.flatMap((one) => names(one.text)))
          input.emit({ type: 'steered', ids: now.map((one) => one.id) })
        }
        for (let step = roll.up(5); step >= 0 && !input.signal.aborted; step--) {
          if (roll.chance(0.6)) input.emit({ type: 'text', delta: 'Some words. ' })
          await pause(4)
          if (roll.chance(0.3)) read()
          if (roll.chance(0.6)) {
            const id = 'c' + step
            input.emit({ type: 'toolStart', id, name: 'work', input: {} })
            await pause(4)
            if (!calm && roll.chance(0.4)) {
              const answer = await input.guard.approve({ kind: 'command', title: 'Run', detail: '', command: 'step ' + step })
              if (answer === 'once' || answer === 'session') yes++
            } else if (!calm && roll.chance(0.3)) {
              const answer = await input.guard.question([{ id: 'x', question: 'Which?' }])
              if (answer && typeof answer === 'object') mine.ids.push(...names(answer.x[0]))
            }
            input.emit({ type: 'toolEnd', id, ok: true, output: 'ok' })
            // A driver may read here, or only at the next point.
            if (roll.chance(0.7)) read()
          }
          if (!calm && roll.chance(0.06)) return { reason: 'failed', error: { code: 'provider', message: 'It broke.' } }
        }
        if (roll.chance(0.5)) read()
        held.delete(input)
        input.emit({ type: 'text', delta: 'Done.' })
        mine.whole = !input.signal.aborted
      },
      async steer(message, input) {
        if (roll.chance(0.3)) await pause(6)
        const unread = held.get(input)
        if (!unread || roll.chance(0.2)) return false
        unread.push(message)
        return true
      },
    })
    let host = open()
    let full = false
    let cleared = -Infinity
    const fill = () => {
      const { db } = host.store
      const exec = db.exec.bind(db)
      db.exec = (sql: string) => {
        if (full && sql.startsWith('BEGIN')) throw Error('database or disk is full')
        return exec(sql)
      }
    }
    fill()
    let windows = await Promise.all([client(host), client(host)])
    const said: string[] = []
    const send = async (window = windows[roll.up(2)]) => {
      const id = 'm' + said.length
      said.push(id)
      const text = id + '! ' + (roll.chance(0.3) ? 'yes' : 'and another thing')
      const files = roll.chance(0.15)
      for (;;) {
        try {
          // As a window does it: the same id again after a failure.
          await (files && window !== windows[0] ? write(host, id, text, { attachments: [attachments[1]] }) : window.chat.send(outgoing(id, text)))
          if (roll.chance(0.1)) await write(host, id, text)
          return
        } catch (error) {
          assert.ok(full || Date.now() - cleared < 100, String(error))
          await new Promise((next) => setTimeout(next, 3))
        }
      }
    }
    for (let i = 0; i < 45; i++) {
      const what = roll.up(100)
      if (what < 60) {
        // Now and then many at once from one window, faster than any is accepted.
        if (!full && roll.chance(0.1)) await Promise.all(Array.from({ length: 8 }, () => send(windows[0])))
        else await send()
      } else if (what < 68) await ask(host, 'chat.abort', { sessionKey: main })
      else if (what < 74) await ask(host, 'sessions.patch', { key: main, model: roll.chance(0.5) ? 'openai/other' : 'openai/sample' })
      else if (what < 80) {
        full = true
        setTimeout(() => ((full = false), (cleared = Date.now())), 1 + roll.up(8))
      } else if (what < 86) {
        await until(() => !full)
        await host.close()
        host = open()
        fill()
        windows = await Promise.all([client(host), client(host)])
      } else if (what < 94) {
        const [one] = (await ask(host, 'exec.approval.list')).approvals as Fields[]
        if (one) await ask(host, 'approval.resolve', { id: one.id, revision: one.revision, decision: 'allow-once' }).then(() => clicked++, () => {})
      } else await pause(12)
      if (roll.chance(0.5)) await pause(6)
    }
    // Nobody touches anything any more. Requests still open get a no.
    calm = true
    full = false
    const idle = () => !host.busy() && !host.store.runsIn(['waiting', 'running']).length
    for (const end = Date.now() + 8000; !idle(); ) {
      assert.ok(Date.now() < end, 'a message was left waiting')
      for (const one of (await ask(host, 'exec.approval.list')).approvals as Fields[]) await ask(host, 'approval.resolve', { id: one.id, revision: one.revision, decision: 'deny' }).catch(() => {})
      for (const one of (await ask(host, 'question.list')).questions as Fields[]) await ask(host, 'question.resolve', { id: one.id, cancel: true }).catch(() => {})
      await new Promise((next) => setTimeout(next, 5))
    }

    const saved = await rows(host)
    assert.deepEqual(saved.filter((row) => row.role === 'user').map((row) => row.idempotencyKey), said, 'every message once, in order')
    assert.ok(!saved.some((row) => row.__openclaw.sent?.waiting))
    const whole = heard.filter((one) => one.whole).flatMap((one) => one.ids)
    assert.equal(new Set(whole).size, whole.length, 'no message is answered twice')
    assert.deepEqual(whole, [...whole].sort((a, b) => said.indexOf(a) - said.indexOf(b)), 'answered in order')
    const every = new Set(heard.flatMap((one) => one.ids))
    for (const id of said) {
      if (every.has(id)) continue
      // Stopped, or closed, before the model was asked: the chat shows that under the message.
      const run = host.store.getRun(id)!
      const leader = host.store.getRun(host.store.runMessages(main, id)[0]?.joined || id)!
      assert.ok(['stopped', 'interrupted', 'cancelled', 'failed'].includes(leader.state), `${id} was never read: ${run.state}, ${leader.state}`)
    }
    assert.equal(yes, clicked, 'only a press is a yes')
    if (process.env.HQ_SEEDS) t.diagnostic(JSON.stringify({ said: said.length, replies: heard.length, whole: whole.length, yes }))
  })

test('a chat opened while the Bot answers a message it took up shows both parts of the reply in their place', async (t) => {
  const mid = gate(), last = gate()
  let id = ''
  const { open } = setup(t, {
    async run({ emit }) {
      emit({ type: 'text', delta: 'Let me look.' })
      await mid.wait
      emit({ type: 'steered', ids: [id] })
      emit({ type: 'text', delta: 'Peas it is.' })
      await last.wait
    },
    steer: (message) => { id = message.id; return true },
  })
  const host = open()
  const first = await client(host)
  await first.chat.send(outgoing('one'))
  await first.chat.send(outgoing('two'))
  await until(() => id)
  mid.open()
  await until(() => first.seen().some((event) => event.payload.text === 'Peas it is.'))
  const said = async ({ chat, seen }: Awaited<ReturnType<typeof client>>) => {
    const { rows: page } = await chat.open({ profile: 'otto' })
    return [...page.map((row) => row.text), seen().findLast((event) => event.type === 'message.delta')?.payload.text]
  }
  const whole = ['one', 'Let me look.', 'two', 'Peas it is.']
  assert.deepEqual(await said(await client(host)), whole, 'another window')
  assert.deepEqual(await said(first), whole, 'the same window again')
  last.open()
  await until(() => first.seen().some((event) => event.type === 'message.complete'))
  assert.deepEqual(await texts(host), whole)
})
