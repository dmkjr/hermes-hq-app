import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HQChat } from '../electron/hqHost/chat'
import { HQHost } from '../electron/hqHost/host'
import { hostWire, localPrincipal } from '../electron/hqHost/wire'
import { HostError, type AddedMessage, type Driver, type DriverEnd, type Fields, type HostDeps, type Principal, type RunInput } from '../electron/hqHost/types'
import { emptyThread, eventIn } from '../src/shared/messages'
import type { DesktopEvent, Outgoing, Thread } from '../src/shared/types'

// Edit, answer again, go back and copy a chat. Nothing may be cut twice, answered twice or remembered by an app.

const main = 'agent:otto:main'
const side = 'agent:otto:hq-side'
const uuid = (n: number) => 'agent:otto:hq-00000000-0000-4000-8000-' + String(n).padStart(12, '0')
type Reply = Record<string, any>
type Script = { run(input: RunInput): Promise<DriverEnd | void>; steer?(message: AddedMessage, input: RunInput): boolean | Promise<boolean> }

function gate() {
  let resolve = () => {}
  const promise = new Promise<void>((next) => (resolve = next))
  return { promise, resolve: () => resolve() }
}
async function until(check: () => unknown, what = 'the expected state', ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (check()) return
    await new Promise((next) => setTimeout(next, 2))
  }
  assert.fail('Timed out waiting for ' + what)
}
const aborted = ({ signal }: RunInput) => new Promise<void>((done) => (signal.aborted ? done() : signal.addEventListener('abort', () => done(), { once: true })))
const code = (expected: string, words?: string) => (error: unknown) =>
  error instanceof HostError && error.code === expected && (!words || error.message === words)
const newer = 'This chat has newer messages. Look at them first, then try again.'
const notHere = 'This message is no longer in this chat.'
const changed = 'The conversation changed. Reopen it before continuing.'
const file = (name: string, text = name) => ({ type: 'file', mimeType: 'text/plain', fileName: name, content: Buffer.from(text).toString('base64') })

function setup(t: TestContext, script: Script = { run: async ({ emit, message }) => emit({ type: 'text', delta: 'Re: ' + message.text }) }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-rewind-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const inputs: RunInput[] = []
  const released: string[] = []
  const fake: Driver = {
    id: 'openai',
    status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', context: 100_000 }],
    run(input) {
      inputs.push(input)
      return {
        done: (async (): Promise<DriverEnd> => (await script.run(input)) ?? { reason: input.signal.aborted ? 'stopped' : 'done' })(),
        ...(script.steer ? { steer: async (message: AddedMessage) => script.steer!(message, input) } : {}),
      }
    },
    release: (sid) => void released.push(sid),
    close: async () => {},
  }
  const make = (dir = 'data') => {
    const deps: HostDeps = {
      dir: join(root, dir), folders: join(root, 'Bots'), version: '2.1.0', tools: () => [],
      drivers: { get: () => fake, list: async () => [], models: async () => [{ provider: await fake.status(), models: await fake.models() }], close: async () => {} },
    }
    const host = new HQHost(deps)
    t.after(() => host.close())
    if (!host.bots.list().length) host.bots.create({ name: 'Otto', model: { provider: 'openai', model: 'sample' }, instructions: '' })
    host.start()
    return host
  }
  const host = make()
  const events: [string, Reply][] = []
  host.listen((event, payload) => events.push([event, payload]))
  const ask = (method: string, params: Fields = {}, who: Principal = localPrincipal) => host.request(method, params, who) as Promise<Reply>
  const idle = () => until(() => !host.busy(), 'the end of every reply')
  const write = (id: string, sid = main, more: Fields = {}) => ask('chat.send', { sessionKey: sid, agentId: 'otto', message: id, idempotencyKey: id, ...more })
  /** Sends each and waits for its reply. */
  const talk = async (ids: string[], sid = main) => {
    for (const id of ids) {
      await write(id, sid)
      await idle()
    }
  }
  const version = (sid = main) => host.store.getChat(sid)!.sessionId
  const rewind = (more: Fields, sid = main, who?: Principal) =>
    ask('chat.rewind', { sessionKey: sid, agentId: 'otto', expectedSessionId: version(sid), ...more }, who)
  const said = (sid = main, of = host) => of.store.messages(sid).filter((row) => row.role !== 'tool').map((row) => row.text)
  const row = (run: string, role = 'user', sid = main) => host.store.messages(sid).find((one) => one.run === run && one.role === role)!
  return { root, host, make, script, inputs, released, events, ask, idle, write, talk, version, rewind, said, row }
}
const phone = (): Principal => ({ device: 'phone-1', scopes: new Set(), phone: { id: 'phone-1', name: 'Wren’s iPhone', full: false } })
async function client(host: HQHost, sid = main) {
  const events: DesktopEvent[] = []
  const chat = new HQChat(hostWire(host), (event) => events.push(event))
  await chat.roster({})
  const opened = await chat.open({ profile: 'otto', sid })
  const seen = () => events.flatMap((event) => (event.kind === 'chat' ? [event] : []))
  return { chat, seen, opened }
}

test('edit takes a message and all after it away and sends the new words', async (t) => {
  const s = setup(t)
  await s.talk(['one', 'two', 'three'])
  const before = s.version()
  const seq = s.host.store.getChat(main)!.lastSeq
  s.events.length = 0
  const answer = await s.rewind({ action: 'edit', targetId: s.row('two').id, message: 'Two, better', idempotencyKey: 'new', lastSentId: 'three' })
  assert.equal(answer.runId, 'new')
  assert.equal(answer.status, 'started')
  assert.notEqual(answer.sessionId, before)
  assert.equal(answer.sessionId, s.version())
  assert.equal(answer.entry.key, main)
  await s.idle()
  assert.deepEqual(s.said(), ['one', 'Re: one', 'Two, better', 'Re: Two, better'])
  // The model starts from what is left.
  assert.deepEqual(s.inputs.at(-1)!.history.map((row) => row.text), ['one', 'Re: one'])
  assert.ok(s.row('new').seq > seq, 'a number is never used again')
  const about = s.events.map(([name, p]) => (name === 'agent' ? 'agent ' + p.stream : name === 'sessions.changed' ? name + ' ' + p.action : name + ' ' + p.state))
  assert.deepEqual(about.slice(0, 4), ['sessions.changed reset', 'agent user', 'sessions.changed send', 'chat delta'])
  assert.deepEqual(s.events[0][1], {
    ...s.events[0][1], action: 'reset', reason: 'startedOver', change: 'rewind', sessionKey: main, agentId: 'otto', sessionId: s.version(), previousSessionId: before, notRead: [],
  })
  assert.equal(s.events[1][1].sessionId, s.version())
  // A phone that asks for the old ones again hears that they were read.
  await assert.rejects(s.write('two'), (error) => error instanceof HostError && error.code === 'CHAT_GONE' && error.details?.read === true)
})

test('again and back, by row, by the id a message was sent with, and by a part of a reply', async (t) => {
  const s = setup(t)
  await s.talk(['one', 'two', 'three'])
  // A reply: what was asked right before it is sent again.
  await s.rewind({ action: 'again', targetId: s.row('two', 'assistant').id + ':calls', idempotencyKey: 'a' })
  await s.idle()
  assert.deepEqual(s.said(), ['one', 'Re: one', 'two', 'Re: two'])
  // A person's message by its sent id.
  await s.rewind({ action: 'again', targetId: 'one', idempotencyKey: 'b' })
  await s.idle()
  assert.deepEqual(s.said(), ['one', 'Re: one'])
  // Without a target: the newest reply.
  await s.talk(['four'])
  await s.rewind({ action: 'again', idempotencyKey: 'c' })
  await s.idle()
  assert.deepEqual(s.said(), ['one', 'Re: one', 'four', 'Re: four'])
  const count = s.inputs.length
  const back = await s.rewind({ action: 'back', targetId: 'c' })
  assert.deepEqual([back.text, back.files, back.runId], ['four', [], undefined])
  assert.deepEqual(s.said(), ['one', 'Re: one'])
  assert.equal(s.host.store.getChat(main)!.count, 2)
  assert.equal(s.host.store.getChat(main)!.preview, 'Re: one')
  await s.rewind({ action: 'back', targetId: 'b' })
  assert.deepEqual([s.said(), s.host.store.getChat(main)!.preview], [[], ''])
  assert.equal(s.inputs.length, count)
  await assert.rejects(s.rewind({ action: 'again', idempotencyKey: 'd' }), code('INVALID_REQUEST', 'This message can’t be sent again.'))
})

test('several messages before one reply are sent again as one, remarks aside, and one taken up mid-reply stands alone', async (t) => {
  const hold = gate()
  const s = setup(t)
  s.script.run = async ({ emit, message }) => {
    if (s.inputs.length === 1) await hold.promise
    emit({ type: 'notice', text: 'A remark.' })
    emit({ type: 'text', delta: 'Re: ' + message.text })
  }
  await s.write('one')
  await until(() => s.inputs.length)
  await s.write('two', main, { attachments: [file('a.txt')] })
  await s.write('three', main, { attachments: [file('b.txt')] })
  hold.resolve()
  await s.idle()
  const { joined, seq } = s.row('three')
  assert.equal(joined, 'two')
  // The reply is one of its messages' names too. The row id says which is meant.
  const reply = s.host.store.messages(main).find((row) => row.role === 'assistant' && row.seq > seq && row.text.startsWith('Re:'))!
  await s.rewind({ action: 'again', targetId: reply.id, idempotencyKey: 'more' })
  await s.idle()
  const row = s.row('more')
  assert.equal(row.text, 'two\n\nthree')
  assert.deepEqual(row.files!.map((one) => [one.name, existsSync(one.path)]), [['a.txt', true], ['b.txt', true]])
  assert.deepEqual(s.said().slice(0, 1), ['one'])
  await assert.rejects(s.rewind({ action: 'again', targetId: s.host.store.messages(main).find((one) => one.id.startsWith('notice-'))!.id, idempotencyKey: 'x' }), code('CONFLICT', notHere))

  // Taken up while the reply was under way: only it and what followed go.
  const mid = gate()
  s.script.steer = ({ id }, { emit }) => (emit({ type: 'steered', ids: [id] }), emit({ type: 'text', delta: 'Pears.' }), mid.resolve(), true)
  s.script.run = async ({ emit }) => {
    emit({ type: 'text', delta: 'Peas.' })
    await mid.promise
  }
  await s.write('four')
  await until(() => s.host.store.messages(main).length && s.inputs.at(-1)!.message.text === 'four')
  await s.write('five')
  await s.idle()
  assert.deepEqual(s.said().slice(-4), ['four', 'Peas.', 'five', 'Pears.'])
  s.script.steer = undefined
  s.script.run = async ({ emit }) => emit({ type: 'text', delta: 'Beans.' })
  await s.rewind({ action: 'again', idempotencyKey: 'six' })
  await s.idle()
  assert.deepEqual(s.said().slice(-4), ['four', 'Peas.', 'five', 'Beans.'])
})

test('what can’t be done is refused and changes nothing', async (t) => {
  const s = setup(t)
  await s.talk(['one', 'two'])
  await s.talk(['there'], side)
  const reply = s.row('two', 'assistant').id
  const state = () => JSON.stringify([s.host.store.getChat(main), s.host.store.messages(main)])
  const before = state()
  const no = (more: Fields, expected: string, words?: string) => assert.rejects(s.rewind({ idempotencyKey: 'k', message: 'x', ...more }), code(expected, words))
  await no({ action: 'edit', targetId: 'two', expectedSessionId: undefined }, 'CONFLICT', changed)
  await no({ action: 'edit', targetId: 'two', expectedSessionId: 'old' }, 'CONFLICT', changed)
  await no({ action: 'edit', targetId: reply }, 'INVALID_REQUEST', 'Choose one of your own messages.')
  await no({ action: 'back', targetId: reply }, 'INVALID_REQUEST', 'Choose one of your own messages.')
  await no({ action: 'edit' }, 'CONFLICT', notHere)
  await no({ action: 'back' }, 'CONFLICT', notHere)
  await no({ action: 'edit', targetId: 'there' }, 'CONFLICT', notHere)
  await no({ action: 'edit', targetId: 'two', message: ' ' }, 'INVALID_REQUEST', 'Write a message or add a file.')
  await no({ action: 'edit', targetId: 'two', message: 'x'.repeat(1024 * 1024 + 1) }, 'INVALID_REQUEST')
  await no({ action: 'edit', targetId: 'two', idempotencyKey: '' }, 'INVALID_REQUEST')
  await no({ action: 'again', idempotencyKey: 'a b' }, 'INVALID_REQUEST')
  await no({ action: 'undo', targetId: 'two' }, 'INVALID_REQUEST')
  await no({ action: 'edit', targetId: 'one', lastSentId: 'one' }, 'CONFLICT', newer)
  await no({ action: 'again', lastSentId: 'unknown' }, 'CONFLICT', newer)
  await no({ action: 'edit', targetId: 'two', idempotencyKey: 'there' }, 'CONFLICT', changed)
  assert.equal(state(), before)
  await s.ask('sessions.patch', { key: side, archived: true })
  await assert.rejects(s.rewind({ action: 'back', targetId: 'there' }, side), code('CONFLICT', 'Restore this chat before sending a message.'))
  await assert.rejects(s.rewind({ action: 'back', targetId: 'there' }, side, phone()), code('CHAT_ARCHIVED'))
  const job = 'agent:otto:cron:daily:r1'
  s.host.store.addChat({ sid: job, bot: 'otto', kind: 'job', label: 'Daily' }, Date.now())
  await assert.rejects(s.rewind({ action: 'again', idempotencyKey: 'j' }, job), code('INVALID_REQUEST', 'This isn’t available for a scheduled run.'))
})

test('a reply under way is stopped, waiting messages go, and their senders hear of it', async (t) => {
  const s = setup(t)
  await s.talk(['one'])
  s.script.run = async (input) => {
    if (input.message.text !== 'two') return void input.emit({ type: 'text', delta: 'Re: ' + input.message.text })
    input.emit({ type: 'text', delta: 'Half' })
    await aborted(input)
  }
  await s.write('two')
  await until(() => s.host.store.messages(main).length && s.inputs.length === 2)
  assert.equal((await s.write('three')).status, 'queued')
  await assert.rejects(s.rewind({ action: 'back', targetId: 'three' }), code('CONFLICT', notHere))
  assert.equal(s.host.store.getRun('two')!.state, 'running', 'a refused request stops nothing')
  const old = s.version()
  s.events.length = 0
  await s.rewind({ action: 'edit', targetId: 'two', message: 'Two!', idempotencyKey: 'new', lastSentId: 'two' })
  await s.idle()
  assert.deepEqual(s.said(), ['one', 'Re: one', 'Two!', 'Re: Two!'])
  const at = (find: (name: string, p: Reply) => boolean) => s.events.findIndex(([name, p]) => find(name, p))
  const reset = at((name, p) => name === 'sessions.changed' && p.action === 'reset')
  assert.deepEqual(s.events[reset][1].notRead, ['three'])
  const ends = ['two', 'three'].map((run) => at((name, p) => name === 'chat' && p.runId === run && p.state === 'aborted' && p.sessionId === old))
  assert.ok(ends.every((i) => i >= 0 && i < reset), 'the old reply and the message that waited end first')
  // Its phone may offer it once more.
  assert.equal((await s.write('three')).status, 'started')
})

test('a request that waits for a yes closes without one, and “Allow in this chat” no longer counts', async (t) => {
  const s = setup(t)
  const answers: unknown[] = []
  s.script.run = async ({ guard, emit }) => {
    emit({ type: 'text', delta: 'May I?' })
    answers.push(await guard.approve({ kind: 'command', title: 'Run', detail: '', command: 'ls', cwd: '/Users/me/site', remember: 'command:ls' }))
  }
  const pending = async () => ((await s.ask('exec.approval.list')).approvals as Reply[])[0]
  const wait = async () => {
    for (let i = 0; i < 500 && !(await pending()); i++) await new Promise((next) => setTimeout(next, 2))
    return pending()
  }
  await s.write('one')
  const first = await wait()
  await s.ask('approval.resolve', { id: first.id, revision: first.revision, decision: 'allow-session' })
  await s.idle()
  await s.talk(['two'])
  assert.equal(answers.length, 2, 'allowed for the whole chat')
  await s.rewind({ action: 'again', idempotencyKey: 'three' })
  const asked = await wait()
  assert.ok(asked, 'it asks again')
  s.events.length = 0
  await s.rewind({ action: 'back', targetId: 'three' })
  const names = s.events.map(([name, p]) => (name === 'sessions.changed' ? name + ' ' + p.action : name))
  assert.ok(names.indexOf('exec.approval.resolved') >= 0 && names.indexOf('exec.approval.resolved') < names.indexOf('sessions.changed reset'))
  assert.equal(await pending(), undefined)
  await assert.rejects(s.ask('approval.resolve', { id: asked.id, revision: asked.revision, decision: 'allow-once' }), HostError)
  assert.deepEqual(s.said(), ['one', 'May I?'])
})

test('a message sent again or taken back never counts as lost, read or not', async (t) => {
  const s = setup(t)
  await s.talk(['one'])
  // It never says a word, so the Bot never read it.
  s.script.run = async (input) => (await aborted(input), { reason: 'failed', error: { code: 'offline', message: 'Off.', clean: true } })
  await s.write('two')
  await until(() => s.inputs.length === 2)
  s.events.length = 0
  await s.rewind({ action: 'back', targetId: 'two' })
  assert.deepEqual(s.events.find(([, p]) => p.action === 'reset')![1].notRead, [])
  assert.deepEqual(s.said(), ['one', 'Re: one'])
  await assert.rejects(s.write('two'), (error) => error instanceof HostError && error.details?.read === true)
})

test('the same request twice, at once or later, is done once, and two different ones do not both cut', async (t) => {
  const s = setup(t)
  await s.talk(['one', 'two', 'three'])
  const expectedSessionId = s.version()
  const request = { action: 'edit', targetId: 'two', message: 'Two!', idempotencyKey: 'new', expectedSessionId }
  const [a, b, c] = await Promise.allSettled([s.rewind(request), s.rewind(request), s.rewind({ ...request, targetId: 'one', idempotencyKey: 'other' })])
  assert.ok(a.status === 'fulfilled' && b.status === 'fulfilled' && a.value.sessionId === b.value.sessionId)
  assert.ok(c.status === 'rejected' && code('CONFLICT', changed)(c.reason))
  await s.idle()
  await s.talk(['four'])
  const again = await s.rewind(request)
  assert.deepEqual([again.runId, again.sessionId], ['new', s.version()])
  assert.deepEqual(s.said(), ['one', 'Re: one', 'Two!', 'Re: Two!', 'four', 'Re: four'])
  assert.equal(s.inputs.filter((input) => input.message.text === 'Two!').length, 1)
  // Its own message was cut meanwhile. Doing it again would bring it back.
  await s.rewind({ action: 'back', targetId: 'new' })
  await assert.rejects(s.rewind({ ...request, targetId: 'one', expectedSessionId: s.version() }), code('CHAT_GONE'))
})

test('a message sent at the same moment is either seen or keeps the chat as it is', async (t) => {
  const s = setup(t)
  await s.talk(['one'])
  // A file takes a moment to save, and the request comes in between.
  const [sent, cut] = await Promise.allSettled([
    s.write('two', main, { attachments: [file('big.txt', 'x'.repeat(500_000))] }),
    s.rewind({ action: 'again', lastSentId: 'one', idempotencyKey: 'again' }),
  ])
  await s.idle()
  if (sent.status === 'fulfilled') {
    assert.ok(cut.status === 'rejected' && code('CONFLICT')(cut.reason))
    assert.deepEqual(s.said(), ['one', 'Re: one', 'two', 'Re: two'])
  } else assert.deepEqual(s.said(), ['one', 'Re: one'])
  // Nothing a window can't account for is left on disk.
  const kept = s.host.store.messages(main).flatMap((row) => row.files ?? [])
  const folder = join(s.host.bots.list()[0].folder, '.hq')
  if (!kept.length && existsSync(folder)) assert.deepEqual(readdirSync(folder, { recursive: true }).filter((name) => String(name).endsWith('.txt')), [])
})

test('access that is taken away while a reply stops changes nothing in the chat', async (t) => {
  const s = setup(t)
  await s.talk(['one'])
  s.script.run = async (input) => {
    input.emit({ type: 'text', delta: 'Half' })
    await aborted(input)
    s.host.bots.save('otto', s.host.bots.get('otto')!.revision, { access: 'full' })
  }
  await s.write('two')
  await until(() => s.inputs.length === 2)
  const old = s.version()
  await assert.rejects(s.rewind({ action: 'back', targetId: 'one' }, main, phone()), HostError)
  assert.equal(s.version(), old)
  assert.deepEqual(s.said().slice(0, 3), ['one', 'Re: one', 'two'])
})

test('saved app sessions go, permissions for the chat go, and its settings stay', async (t) => {
  const s = setup(t)
  s.host.bots.save('otto', s.host.bots.get('otto')!.revision, { model: { provider: 'codex', model: 'sample' } })
  await s.talk(['one'], side)
  s.script.run = async ({ emit, resume }) => {
    emit({ type: 'resume', token: resume ?? 'app-1' })
    emit({ type: 'text', delta: 'Fine.' })
  }
  await s.talk(['two', 'three'], side)
  assert.equal(s.inputs.at(-1)!.resume, 'app-1')
  await s.ask('sessions.patch', { key: side, label: 'Peas', pinned: true })
  s.host.store.saveChat(side, { summary: 'They spoke of one.', summaryUpto: s.row('one', 'user', side).seq })
  await s.rewind({ action: 'again', targetId: 'three', idempotencyKey: 'x' }, side)
  await s.idle()
  assert.ok(s.released.includes(side))
  assert.equal(s.inputs.at(-1)!.resume, undefined)
  assert.ok(!JSON.stringify(s.inputs.at(-1)!.history).includes('three'))
  const chat = s.host.store.getChat(side)!
  assert.deepEqual([chat.label, chat.pinned, chat.summary], ['Peas', true, 'They spoke of one.'])
  // Into what the summary tells of.
  await s.rewind({ action: 'edit', targetId: 'one', message: 'Uno', idempotencyKey: 'y' }, side)
  await s.idle()
  const now = s.host.store.getChat(side)!
  assert.deepEqual([now.summary, now.summaryUpto, now.derived], ['', 0, 'Uno'])
})

test('files of messages that are sent again stay, the others go, and a link leads nowhere', async (t) => {
  const s = setup(t)
  await s.write('one', main, { attachments: [file('keep.txt')] })
  await s.idle()
  await s.write('two', main, { attachments: [file('go.txt')] })
  await s.idle()
  const [keep] = s.row('one').files!
  const [go] = s.row('two').files!
  await s.rewind({ action: 'edit', targetId: 'one', message: '', idempotencyKey: 'new' })
  await s.idle()
  assert.deepEqual([existsSync(keep.path), existsSync(go.path)], [true, false])
  assert.deepEqual(s.row('new').files, [keep])
  // A Bot swapped its folder for a link to one of the person's.
  const outside = join(s.root, 'private')
  mkdirSync(outside)
  writeFileSync(join(outside, 'keep.txt'), 'mine')
  renameSync(dirname(keep.path), dirname(keep.path) + '-old')
  symlinkSync(outside, dirname(keep.path))
  await s.rewind({ action: 'back', targetId: 'new' })
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'mine')
})

test('a crash keeps either all of it or nothing', async (t) => {
  const s = setup(t)
  await s.talk(['one', 'two'])
  s.script.run = aborted
  await s.rewind({ action: 'edit', targetId: 'two', message: 'Two!', idempotencyKey: 'new' })
  // As the disk is when HQ is killed right after the cut.
  cpSync(join(s.root, 'data'), join(s.root, 'copy'), { recursive: true })
  const host = s.make('copy')
  assert.deepEqual(s.said(main, host).filter(Boolean).slice(0, 3), ['one', 'Re: one', 'Two!'])
  assert.equal(host.store.getRun('new')!.sid, main)
  const params = { sessionKey: main, action: 'edit', targetId: 'two', message: 'Two!', idempotencyKey: 'new', expectedSessionId: 'old' }
  assert.equal((await host.request('chat.rewind', params, localPrincipal) as Reply).runId, 'new')
  // A save that fails leaves the chat whole.
  const before = s.said()
  const add = s.host.store.addRun
  s.host.store.addRun = () => { throw Error('disk full') }
  await assert.rejects(s.rewind({ action: 'edit', targetId: 'one', message: 'Uno', idempotencyKey: 'late' }))
  s.host.store.addRun = add
  assert.deepEqual(s.said(), before)
  assert.equal((await s.write('after')).status, 'started', 'the chat is open again')
})

test('phones may do both, only with fields they know', async (t) => {
  const s = setup(t)
  await s.talk(['one'])
  await assert.rejects(s.rewind({ action: 'back', targetId: 5 }, main, phone()), HostError)
  const cut = await s.rewind({ action: 'again', lastSentId: 'one', idempotencyKey: 'hqm-1' }, main, phone())
  assert.equal(cut.runId, 'hqm-1')
  assert.equal(s.host.store.getRun('hqm-1')!.phone, 'phone-1')
  await s.idle()
  const copy = await s.ask('sessions.branch', { key: main, newKey: uuid(1), label: 'Mine' }, phone())
  assert.equal(copy.key, uuid(1))
  assert.ok(!JSON.stringify([cut, copy]).includes(s.root))
  s.host.bots.save('otto', s.host.bots.get('otto')!.revision, { access: 'full' })
  await assert.rejects(s.rewind({ action: 'back', targetId: 'hqm-1' }, main, phone()), HostError)
  await assert.rejects(s.ask('sessions.branch', { key: main, newKey: uuid(2) }, phone()), HostError)
})

test('a branch has ids and files of its own, and the original is untouched', async (t) => {
  const s = setup(t)
  s.script.run = async ({ emit, message }) => {
    emit({ type: 'thinking', delta: 'Hm.' })
    emit({ type: 'toolStart', id: 'c1', name: 'read_file', input: { path: 'a' } })
    emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'blue' })
    emit({ type: 'notice', text: 'A remark.' })
    emit({ type: 'text', delta: 'Re: ' + message.text })
  }
  await s.write('one', side, { attachments: [file('a.txt')] })
  await s.idle()
  await s.talk(['two', 'three'], side)
  await s.ask('sessions.patch', { key: side, label: 'Peas', pinned: true })
  s.host.store.saveChat(side, { summary: 'Of one.', summaryUpto: s.row('one', 'user', side).seq })
  const before = JSON.stringify([s.host.store.getChat(side), s.host.store.messages(side)])
  s.events.length = 0
  const answer = await s.ask('sessions.branch', { key: side, newKey: uuid(1), targetId: s.row('two', 'assistant', side).id, expectedSessionId: s.version(side) })
  assert.equal(answer.key, uuid(1))
  assert.equal(JSON.stringify([s.host.store.getChat(side), s.host.store.messages(side)]), before)
  assert.deepEqual(s.events.map(([name, p]) => [name, p.action, p.sessionKey]), [['sessions.changed', 'create', uuid(1)]])
  const rows = s.host.store.messages(uuid(1))
  assert.deepEqual(s.said(uuid(1)).filter(Boolean), ['one', 'Re: one', 'two', 'Re: two'])
  assert.deepEqual(rows.map((row) => row.seq), rows.map((_, i) => i + 1))
  const ids = new Set(s.host.store.messages(side).flatMap((row) => [row.id, row.run]))
  assert.ok(rows.every((row) => !ids.has(row.id) && !ids.has(row.run) && row.run.startsWith('hqb-')))
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length)
  assert.equal(new Set(rows.map((row) => row.run)).size, 2)
  assert.equal(rows.find((row) => row.thinking)?.thinking, 'Hm.')
  const [mine] = s.row('one', 'user', side).files!
  const [copied] = rows[0].files!
  assert.notEqual(copied.path, mine.path)
  assert.equal(readFileSync(copied.path, 'utf8'), 'a.txt')
  const chat = s.host.store.getChat(uuid(1))!
  assert.deepEqual([chat.kind, chat.label, chat.pinned, chat.summary, chat.summaryUpto, chat.count, chat.preview], ['side', 'Peas', false, 'Of one.', 1, rows.length, 'Re: two'])
  // Asked again, nothing is copied. The copy goes on by itself, and its files outlive the original's.
  await s.ask('sessions.branch', { key: side, newKey: uuid(1) })
  assert.equal(s.host.store.messages(uuid(1)).length, rows.length)
  await s.ask('sessions.delete', { key: side })
  assert.ok(existsSync(copied.path))
  await s.talk(['more'], uuid(1))
  const known = JSON.stringify(s.inputs.at(-1)!.history)
  assert.ok(known.includes('Re: two') && !known.includes('three'))
  const history = await s.ask('chat.history', { sessionKey: uuid(1), limit: 90 })
  assert.equal(history.messages[0].__openclaw.sent.id, rows[0].run)
})

test('a branch during a reply holds what came before it, and one from a message holds that message', async (t) => {
  const s = setup(t)
  await assert.rejects(s.ask('sessions.branch', { key: main, newKey: uuid(9) }), HostError)
  await s.talk(['one', 'two'])
  await s.ask('sessions.branch', { key: main, newKey: uuid(1), targetId: 'two' })
  assert.deepEqual(s.said(uuid(1)), ['one', 'Re: one', 'two'])
  assert.deepEqual([s.host.store.getChat(uuid(1))!.label, s.host.store.getChat(uuid(1))!.derived], ['', 'one'])
  s.script.run = async (input) => (input.emit({ type: 'toolStart', id: 'c', name: 'read_file', input: {} }), aborted(input))
  await s.write('three')
  await until(() => s.host.store.messages(main).some((row) => row.calls))
  await s.write('four')
  await s.ask('sessions.branch', { key: main, newKey: uuid(2) })
  assert.deepEqual(s.said(uuid(2)), ['one', 'Re: one', 'two', 'Re: two'])
  const wait = code('CONFLICT', 'Wait for this reply to finish, or stop it first.')
  for (const targetId of ['three', 'four', s.row('three', 'assistant').id]) await assert.rejects(s.ask('sessions.branch', { key: main, newKey: uuid(3), targetId }), wait)
  await assert.rejects(s.ask('sessions.branch', { key: main, newKey: uuid(3), targetId: 'none' }), code('CONFLICT', notHere))
  await assert.rejects(s.ask('sessions.branch', { key: main, newKey: uuid(3), expectedSessionId: 'old' }), code('CONFLICT', changed))
  for (const newKey of ['agent:ivy:hq-' + uuid(1).slice(-36), 'agent:otto:hq-side', 'agent:otto:main', ''])
    await assert.rejects(s.ask('sessions.branch', { key: main, newKey }), code('INVALID_REQUEST', 'This chat can’t be copied.'))
  assert.equal(s.host.store.getChat(uuid(3)), undefined)
  assert.equal(s.host.store.getRun('three')!.state, 'running')
})

test('files that can’t be copied stop a branch, and a link is never followed', async (t) => {
  const s = setup(t)
  await s.write('one', main, { attachments: [file('a.txt'), file('b.txt')] })
  await s.idle()
  const [a, b] = s.row('one').files!
  writeFileSync(join(s.root, 'secret'), 'secret')
  rmSync(a.path)
  symlinkSync(join(s.root, 'secret'), a.path)
  rmSync(b.path)
  await s.ask('sessions.branch', { key: main, newKey: uuid(1) })
  const files = s.host.store.messages(uuid(1))[0].files!
  assert.deepEqual(files.map((one) => [one.name, existsSync(one.path)]), [['a.txt', false], ['b.txt', false]])
  // Something else stands where the copy's folder belongs.
  const place = dirname(dirname(a.path))
  const kept = readdirSync(place)
  renameSync(place, place + '-old')
  writeFileSync(place, '')
  await assert.rejects(s.ask('sessions.branch', { key: main, newKey: uuid(2) }), code('UNAVAILABLE', 'HQ couldn’t copy this chat. Check that this Mac has free space.'))
  assert.equal(s.host.store.getChat(uuid(2)), undefined)
  assert.ok(kept.length)
})

test('the Mac’s own controls: every open window reads the chat again, and the new words arrive once', async (t) => {
  const s = setup(t)
  await s.talk(['one', 'two'])
  const a = await client(s.host)
  const b = await client(s.host)
  const target = a.opened.rows.findLast((row) => row.role === 'user')!
  const stamp = { revision: a.opened.revision!, generation: a.opened.generation! }
  const base = { action: 'revise', profile: 'otto', sid: main, ...stamp } as const
  const result = await a.chat.sessionAction({ ...base, way: 'edit', target: target.id, text: 'Two!', id: 'new', lastSent: target.run })
  assert.deepEqual([result.run, result.status], ['new', 'started'])
  await s.idle()
  for (const window of [a, b]) {
    await until(() => window.seen().some((event) => event.type === 'message.complete' && event.run === 'new'))
    const types = window.seen().map((event) => event.type)
    assert.ok(types.indexOf('session.replay_gap') < types.indexOf('message.sent'))
    assert.equal(types.filter((type) => type === 'message.sent').length, 1)
  }
  // The other window still shows the old rows, so it has to read them first.
  await assert.rejects(b.chat.sessionAction({ ...base, revision: b.opened.revision!, way: 'back', target: target.id }), /conversation changed/)
  const { rows, revision, generation } = await b.chat.open({ profile: 'otto', sid: main })
  assert.deepEqual(rows.map((row) => row.text), ['one', 'Re: one', 'Two!', 'Re: Two!'])
  const back = await b.chat.sessionAction({ ...base, revision: revision!, generation: generation!, way: 'back', target: rows[2].id })
  assert.deepEqual([back.text, back.files, back.run], ['Two!', [], undefined])
  const copy = await b.chat.branch({ kind: 'chat', profile: 'otto', parent: main, id: uuid(5).slice(-36).toUpperCase(), title: '', revision: 1e9, generation: 0 })
  assert.equal(copy.sid, uuid(5))
  assert.deepEqual((await b.chat.open({ profile: 'otto', sid: copy.sid })).rows.map((row) => row.text), ['one', 'Re: one'])
})

test('a reply under way can be edited from a window', async (t) => {
  const s = setup(t)
  s.script.run = async (input) => (input.emit({ type: 'text', delta: 'Half' }), input.message.text === 'one' ? aborted(input) : undefined)
  const a = await client(s.host)
  await a.chat.send({ profile: 'otto', sid: main, id: 'one', text: 'one', files: [], queued: true } as Outgoing)
  await until(() => a.seen().some((event) => event.type === 'message.delta'))
  const { rows, revision, generation } = await a.chat.open({ profile: 'otto', sid: main })
  await a.chat.sessionAction({ action: 'revise', way: 'edit', profile: 'otto', sid: main, target: rows[0].id, text: 'Uno', id: 'new', lastSent: 'one', revision: revision!, generation: generation! })
  await s.idle()
  assert.deepEqual((await a.chat.open({ profile: 'otto', sid: main })).rows.map((row) => row.text), ['Uno', 'Half'])
})

for (const method of ['sessions.delete', 'sessions.reset'])
  for (const loses of ['the phone is removed', 'the Bot gets Full access'])
    test(`${method} takes nothing away when ${loses} while the reply stops`, async (t) => {
      const s = setup(t)
      const g = gate()
      await s.ask('sessions.create', { key: side, agentId: 'otto' })
      await s.talk(['one'], side)
      s.script.run = async (input) => (await aborted(input), await g.promise)
      await s.write('two', side)
      await until(() => s.inputs.length === 2)
      await s.write('from-mac', side)
      const gone = loses.startsWith('the phone')
      const change = s.ask(method, { key: side }, phone())
      change.catch(() => {})
      await until(() => s.inputs[1].signal.aborted)
      if (gone) s.host.forgetPhone('phone-1')
      else {
        const bot = s.host.bots.get('otto')!
        s.host.bots.save('otto', bot.revision, { access: 'full' })
      }
      s.script.run = async ({ emit, message }) => emit({ type: 'text', delta: 'Re: ' + message.text })
      const before = s.version(side)
      g.resolve()
      await assert.rejects(change, code(gone ? 'HQ_PHONE_REMOVED' : 'FULL_ACCESS'))
      assert.equal(s.version(side), before)
      assert.deepEqual(s.said(side).slice(0, 3), ['one', 'Re: one', 'two'])
      assert.ok(!s.events.some(([, p]) => p.action === 'delete' || p.action === 'reset'))
      // What someone else sent there meanwhile is still answered.
      await s.idle()
      assert.equal(s.said(side).at(-1), 'Re: from-mac')
    })

test('a file sent right after a chat was started over stays', async (t) => {
  for (let i = 0; i < 8; i++) {
    const s = setup(t)
    await s.write('old', main, { attachments: [file('a.txt')] })
    await s.idle()
    let sent: Promise<unknown> | undefined
    s.host.listen((_, p) => {
      if ((p as Reply).action === 'reset') sent ??= new Promise((next) => setTimeout(next, 0)).then(() => s.write('new', main, { attachments: [file('b.txt')] }))
    })
    await s.ask('sessions.reset', { key: main })
    await sent
    await s.idle()
    const [kept] = s.row('new').files!
    assert.ok(existsSync(kept.path))
    assert.deepEqual(readdirSync(dirname(kept.path)), ['b.txt'])
  }
})

test('a copy keeps files of one name apart, also when the Bot has another folder since', async (t) => {
  const s = setup(t)
  await s.ask('sessions.create', { key: side, agentId: 'otto' })
  await s.write('one', side, { attachments: [file('plan.txt', 'Old plan')] })
  await s.idle()
  const other = join(s.root, 'other')
  mkdirSync(other)
  s.host.bots.save('otto', s.host.bots.get('otto')!.revision, { folder: other })
  await s.write('two', side, { attachments: [file('plan.txt', 'New plan')] })
  await s.idle()
  await s.ask('sessions.branch', { key: side, newKey: uuid(7) })
  const files = s.host.store.messages(uuid(7)).flatMap((row) => row.files ?? [])
  assert.deepEqual(files.map((one) => one.name), ['plan.txt', 'plan.txt'])
  assert.deepEqual(files.map((one) => readFileSync(one.path, 'utf8')), ['Old plan', 'New plan'])
  assert.equal(new Set(files.map((one) => dirname(one.path))).size, 1)
  // A link where the old folder was leads nowhere.
  const old = dirname(s.row('one', 'user', side).files![0].path)
  renameSync(old, old + '-real')
  symlinkSync(old + '-real', old)
  await s.ask('sessions.branch', { key: side, newKey: uuid(8) })
  const again = s.host.store.messages(uuid(8)).flatMap((row) => row.files ?? [])
  assert.deepEqual(again.map((one) => existsSync(one.path)), [false, true])
})

test('a message above the change that still waits is answered, together with the new one', async (t) => {
  const s = setup(t)
  const g = gate()
  s.script.run = async ({ emit, message }) => {
    if (message.text.startsWith('busy')) await g.promise
    emit({ type: 'text', delta: 'Re: ' + message.text })
  }
  // Every place is taken, so the next chat has to wait.
  for (let i = 0; i < 4; i++) {
    await s.ask('sessions.create', { key: uuid(20 + i), agentId: 'otto' })
    await s.write('busy' + i, uuid(20 + i))
  }
  await s.ask('sessions.create', { key: side, agentId: 'otto' })
  await s.write('A', side)
  await s.write('B', side)
  await s.ask('chat.abort', { sessionKey: side, agentId: 'otto', runId: 'B' })
  s.events.length = 0
  const answer = await s.rewind({ action: 'edit', targetId: 'B', message: 'B2', idempotencyKey: 'b2', lastSentId: 'B' }, side)
  assert.equal(answer.status, 'queued')
  assert.deepEqual(s.events.find(([, p]) => p.change === 'rewind')![1].notRead, [])
  assert.ok(!s.events.some(([, p]) => p.runId === 'A' && p.state === 'aborted'))
  g.resolve()
  await s.idle()
  assert.deepEqual(s.said(side), ['A', 'B2', 'Re: A\n\nB2'])
})

test('a schedule’s message that waits outlives a change of the chat', async (t) => {
  for (const way of [{ action: 'edit', message: 'One!', idempotencyKey: 'n1' }, { action: 'back' }]) {
    const s = setup(t)
    s.script.run = async (input) => (input.message.text === 'one' ? aborted(input) : input.emit({ type: 'text', delta: 'Re: ' + input.message.text }))
    await s.write('one')
    await until(() => s.inputs.length === 1)
    const job = s.host.runner.run({ bot: 'otto', job: 'j', run: 'job-1', title: 'Water', text: 'Remind me to water', main: true } as never)
    await until(() => s.host.store.getRun('job-1'))
    await s.rewind({ ...way, targetId: 'one', lastSentId: 'one' })
    const end = await job
    assert.deepEqual([end.ok, end.summary], [true, 'Re: Remind me to water'])
    await s.idle()
    assert.deepEqual(s.said(), ['Remind me to water', 'Re: Remind me to water', ...(way.message ? ['One!', 'Re: One!'] : [])])
  }
})

test('a message lost to a change says so, and not that the chat was started over', async (t) => {
  const s = setup(t)
  await s.talk(['one'])
  s.script.run = aborted
  await s.write('two')
  await until(() => s.inputs.length === 2)
  await s.write('lost')
  await s.rewind({ action: 'back', targetId: 'two', lastSentId: 'two' })
  const [receipt] = (await s.ask('chat.history', { sessionKey: main, inputRunIds: ['lost'] })).inputReceipts
  assert.deepEqual([receipt.state, receipt.reason, receipt.change], ['cancelled', 'startedOver', 'rewind'])
  await assert.rejects(s.write('one-more', main, { expectedSessionId: 'other' }), code('CHAT_GONE'))
  // One that was read has another sentence.
  await assert.rejects(s.write('two'), (error) => error instanceof HostError && error.details?.change === 'rewind' && error.message === 'Your Bot read this message before the chat was changed.')
})

test('history in the middle of a reply has its steps so far', async (t) => {
  const s = setup(t)
  const g = [gate(), gate()]
  s.script.steer = () => true
  s.script.run = async ({ emit }) => {
    emit({ type: 'thinking', delta: 'First look.' })
    emit({ type: 'text', delta: 'Let me see.' })
    emit({ type: 'toolStart', id: 'c1', name: 'read_file', input: { path: 'a.txt' } })
    emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'A' })
    emit({ type: 'thinking', delta: 'Then b.' })
    emit({ type: 'toolStart', id: 'c2', name: 'read_file', input: { path: 'b.txt' } })
    await g[0].promise
    emit({ type: 'toolEnd', id: 'c2', ok: false, output: 'Gone' })
    emit({ type: 'text', delta: 'Done.' })
    await g[1].promise
  }
  await s.write('one')
  await until(() => s.events.some(([, p]) => p.data?.toolCallId === 'c2'))
  const read = async () => (await s.ask('chat.history', { sessionKey: main })) as Reply
  const parts = (messages: Reply[]) => messages.map((m) => [m.role, ...(m.role === 'toolResult' ? [m.toolCallId, m.isError] : m.content.map((part: Reply) => part.text ?? part.thinking ?? part.id))])
  const first = await read()
  assert.equal(first.inFlightRun.text, 'Let me see.')
  assert.equal(first.inFlightRun.thinking, 'Then b.')
  assert.deepEqual(parts(first.inFlightRun.steps), [
    ['assistant', 'First look.', 'Let me see.'], ['assistant', 'c1'], ['toolResult', 'c1', false], ['assistant', 'c2'],
  ])
  assert.deepEqual(first.messages.map((m: Reply) => m.role), ['user'])
  g[0].resolve()
  await until(() => s.events.some(([, p]) => p.data?.toolCallId === 'c2' && p.data.phase === 'result'))
  const { inFlightRun } = await read()
  assert.deepEqual(parts(inFlightRun.steps).at(-1), ['toolResult', 'c2', true])
  g[1].resolve()
  await s.idle()
  const after = await read()
  assert.equal(after.inFlightRun, undefined)
  // The same messages, by the same ids, once the reply is in the chat.
  const ids = after.messages.map((m: Reply) => m.__openclaw.id)
  assert.ok(inFlightRun.steps.every((m: Reply) => ids.includes(m.__openclaw.id)))
})

test('a very long reply under way gives its newest steps, whole', async (t) => {
  const s = setup(t)
  const g = gate()
  s.script.run = async ({ emit }) => {
    for (let i = 0; i < 12; i++) {
      emit({ type: 'toolStart', id: 'c' + i, name: 'read_file', input: { path: i + '.txt' } })
      emit({ type: 'toolEnd', id: 'c' + i, ok: true, output: String(i).padEnd(190_000, 'x') })
    }
    await g.promise
  }
  await s.write('one')
  await until(() => s.events.some(([, p]) => p.data?.toolCallId === 'c11' && p.data.phase === 'result'))
  const { steps } = (await s.ask('chat.history', { sessionKey: main })).inFlightRun
  assert.ok(steps.length >= 2 && steps.length < 24)
  assert.equal(steps[0].role, 'assistant')
  assert.equal(steps.at(-1).toolCallId, 'c11')
  assert.ok(JSON.stringify(steps).length < 1.2 * 1024 * 1024)
  g.resolve()
  await s.idle()
})

/** What a window draws: the page it read and every later event. */
async function drawn(chat: HQChat, seen: () => DesktopEvent[]) {
  const opened = await chat.open({ profile: 'otto', sid: main })
  const base = { ...emptyThread('otto'), ...opened, running: !!opened.running } as Thread
  return () => (seen() as Extract<DesktopEvent, { kind: 'chat' }>[]).reduce((now, event) => eventIn(now, event), base)
}
const shownIn = (thread: Thread) => thread.rows.map((row) => [row.role, row.thought ?? '', row.role === 'tool' ? row.callId + (row.pending ? ' runs' : ' done') : row.text])

test('a window opened in the middle of a reply has its steps, and goes on from there', async (t) => {
  for (const reopened of [false, true]) {
    const s = setup(t)
    const g = [gate(), gate(), gate()]
    s.script.run = async ({ emit }) => {
      emit({ type: 'thinking', delta: 'First look.' })
      emit({ type: 'text', delta: 'Let me see.' })
      emit({ type: 'toolStart', id: 'c1', name: 'read_file', input: { path: 'a.txt' } })
      emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'A' })
      emit({ type: 'thinking', delta: 'Then b.' })
      emit({ type: 'toolStart', id: 'c2', name: 'read_file', input: { path: 'b.txt' } })
      await g[0].promise
      emit({ type: 'toolEnd', id: 'c2', ok: true, output: 'B' })
      emit({ type: 'text', delta: 'Half of it' })
      await g[1].promise
      emit({ type: 'text', delta: ' and the rest.' })
      await g[2].promise
    }
    const early = await client(s.host)
    await s.write('one')
    await until(() => s.events.some(([, p]) => p.data?.toolCallId === 'c2'))
    const window = reopened ? early : await client(s.host)
    const now = await drawn(window.chat, window.seen)
    const start = [
      ['user', '', 'one'], ['assistant', 'First look.', 'Let me see.'], ['tool', '', 'c1 done'], ['assistant', 'Then b.', ''],
    ]
    assert.deepEqual(shownIn(now()), [...start, ['tool', '', 'c2 runs']])
    g[0].resolve()
    await until(() => shownIn(now()).some((row) => row[2] === 'Half of it'))
    const half = [...start, ['tool', '', 'c2 done'], ['assistant', '', 'Half of it']]
    assert.deepEqual(shownIn(now()), half)
    // Once more, now with words after the last step.
    const again = await client(s.host)
    const later = await drawn(again.chat, again.seen)
    assert.deepEqual(shownIn(later()), half)
    g[1].resolve()
    g[2].resolve()
    await s.idle()
    for (const view of [now, later]) {
      await until(() => !view().running)
      assert.deepEqual(shownIn(view()), [...half.slice(0, -1), ['assistant', '', 'Half of it and the rest.']])
    }
  }
})

test('a page read while its Bot goes on misses nothing and doubles nothing', async (t) => {
  const s = setup(t)
  const g = gate()
  s.script.run = async ({ emit }) => {
    emit({ type: 'text', delta: 'Let me see.' })
    emit({ type: 'toolStart', id: 'c1', name: 'read_file', input: { path: 'a.txt' } })
    await g.promise
    emit({ type: 'toolEnd', id: 'c1', ok: true, output: 'A' })
    emit({ type: 'toolStart', id: 'c2', name: 'read_file', input: { path: 'b.txt' } })
    await aborted({ signal: s.inputs[0].signal } as RunInput)
  }
  await s.write('one')
  await until(() => s.events.some(([, p]) => p.data?.toolCallId === 'c1'))
  const events: DesktopEvent[] = []
  // The Bot takes its next step after the page was asked for and before it is read.
  const chat = new HQChat((hooks) => {
    const wire = hostWire(s.host)(hooks)
    const request = wire.request.bind(wire)
    wire.request = async (method, params) => {
      if (method === 'chat.history') {
        g.resolve()
        await until(() => s.events.some(([, p]) => p.data?.toolCallId === 'c2'))
      }
      return request(method, params)
    }
    return wire
  }, (event) => events.push(event))
  await chat.roster({})
  const now = await drawn(chat, () => events.filter((event) => event.kind === 'chat'))
  assert.deepEqual(shownIn(now()), [['user', '', 'one'], ['assistant', '', 'Let me see.'], ['tool', '', 'c1 done'], ['tool', '', 'c2 runs']])
  assert.equal(now().running, true)
  await s.ask('chat.abort', { sessionKey: main })
  await s.idle()
})

test('the window that wrote a message hears when a change elsewhere took it away', async (t) => {
  const s = setup(t)
  await s.talk(['one'])
  const window = await client(s.host)
  s.script.run = async (input) => (input.message.text === 'two' ? aborted(input) : input.emit({ type: 'text', delta: 'Re: ' + input.message.text }))
  const mail = (id: string, text: string) => window.chat.send({ profile: 'otto', sid: main, id, text, files: [], queued: true } as unknown as Outgoing)
  await mail('two', 'two')
  await until(() => s.inputs.length === 2)
  await mail('mine', 'Buy seeds too')
  await s.ask('chat.send', { sessionKey: main, agentId: 'otto', message: 'theirs', idempotencyKey: 'hqm-9', expectedSessionId: s.version() }, phone())
  // One that waits since before this window was opened, as after a restart.
  await s.write('older')
  const other = await client(s.host)
  await s.rewind({ action: 'edit', targetId: 'two', message: 'TWO', idempotencyKey: 'hqm-1', lastSentId: 'two' }, main, phone())
  await s.idle()
  const heard = (from: typeof window) => from.seen().filter((event) => event.type === 'message.unsent').map((event) => event.payload)
  const text = 'This chat was changed, so your message was not sent.'
  assert.deepEqual(heard(window), [{ runs: ['mine'], text }])
  assert.deepEqual(heard(other), [{ runs: ['mine', 'older'], text }])
  const types = window.seen().map((event) => event.type)
  assert.ok(types.indexOf('message.unsent') < types.indexOf('session.replay_gap'))
  // The same message, sent again, is answered like any other.
  const before = window.seen().length
  assert.equal((await mail('mine', 'Buy seeds too')).status, 'started')
  await s.idle()
  await until(() => window.seen().slice(before).some((event) => event.type === 'message.complete' && event.run === 'mine'))
  assert.equal(s.said().at(-1), 'Re: Buy seeds too')
})
