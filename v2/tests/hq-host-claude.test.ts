import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createClaudeDriver, type ClaudeDeps } from '../electron/hqHost/drivers/claude'
import type { ApprovalAsk, DriverEnd, DriverEvent, HostMessage, HostTool, RunInput } from '../electron/hqHost/types'

const fake = join(import.meta.dirname, 'support', 'fake-claude.mjs')
const undo: (() => unknown)[] = []
after(async () => {
  // The last thing opened closes first, so nothing is left running in a folder that is gone.
  for (const each of undo.reverse()) await each()
})

function setup(env: NodeJS.ProcessEnv = {}, deps: Partial<ClaudeDeps> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hq-claude-')))
  for (const name of ['home', 'bot', 'log', 'data']) mkdirSync(join(base, name))
  const driver = createClaudeDriver({
    find: async () => ({
      file: process.execPath, args: [fake],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, FAKE_DIR: join(base, 'log'), ...env },
    }),
    version: '2.0.99', now: Date.now, home: join(base, 'home'), dataDir: join(base, 'data'), stopMs: 400, graceMs: 150, ...deps,
  })
  undo.push(async () => {
    await driver.close()
    rmSync(base, { recursive: true, force: true })
  })
  let n = 0
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- lines of JSON from the stand-in
  const log = (): any[] => existsSync(join(base, 'log', 'log.jsonl'))
    ? readFileSync(join(base, 'log', 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
  function start(text: string, more: Partial<RunInput> & {
    access?: 'ask' | 'folder' | 'full'
    approve?: RunInput['guard']['approve']
    question?: RunInput['guard']['question']
    on?: (event: DriverEvent) => void
  } = {}) {
    const events: DriverEvent[] = []
    const asks: ApprovalAsk[] = []
    const saw: string[] = []
    const stop = new AbortController()
    const { access = 'ask', approve, question, on, ...rest } = more
    const run = driver.run({
      run: `r${++n}`, bot: 'otto', sid: 'chat', model: 'default', instructions: 'You are Otto.', history: [],
      message: { text, files: [] }, folder: join(base, 'bot'), tools: [], signal: stop.signal,
      guard: {
        saw: (tool) => void saw.push(tool),
        access,
        approve: (ask, signal) => {
          asks.push(ask)
          return approve ? approve(ask, signal) : Promise.resolve('deny')
        },
        question: question ?? (async () => undefined),
      },
      emit: (event) => {
        events.push(event)
        on?.(event)
      },
      ...rest,
    })
    return {
      events, asks, saw, stop, run,
      done: run.done,
      get text() { return words(events) },
      get token() { return events.findLast((event) => event.type === 'resume')?.token },
    }
  }
  return { base, bot: join(base, 'bot'), driver, log, start }
}
/** Each step's text as the host would keep it. */
function words(events: DriverEvent[]) {
  const steps = ['']
  for (const event of events) {
    if (event.type === 'text') steps[steps.length - 1] += event.delta
    if (event.type === 'textSnapshot') steps[steps.length - 1] = event.text
    if (event.type === 'toolStart' || event.type === 'steered') steps.push('')
  }
  return steps
}
const of = <T extends DriverEvent['type']>(events: DriverEvent[], type: T) => events.filter((e): e is Extract<DriverEvent, { type: T }> => e.type === type)
const failure = (end: DriverEnd) => (end.reason === 'failed' ? end.error : assert.fail(`it ended with ${end.reason}`))
const row = (seq: number, role: HostMessage['role'], run: string, text: string): HostMessage => ({ id: `m${seq}`, seq, role, at: seq, run, text })
const use = (name: string, input: object, more?: object) => 'use ' + JSON.stringify({ name, input, ...more })
const alive = (pid: number) => {
  try { return process.kill(pid, 0) } catch { return false }
}

test('says how Claude Code is signed in and never who is', async () => {
  const plan = await setup().driver.status()
  assert.deepEqual(plan, { id: 'claude-code', name: 'Claude Code', kind: 'app', state: 'ready', version: '2.1.358', detail: 'Uses your Claude Max plan.' })
  const auth = async (value: object) => setup({ FAKE_AUTH: JSON.stringify(value) }).driver.status()
  const [key, helper, cloud, out] = await Promise.all([
    auth({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' }),
    auth({ loggedIn: true, authMethod: 'api_key_helper', apiProvider: 'firstParty' }),
    auth({ loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' }),
    auth({ loggedIn: false, authMethod: 'none' }),
  ])
  assert.match(key.detail!, /API key/)
  assert.match(helper.detail!, /key helper/)
  assert.match(cloud.detail!, /Amazon Bedrock/)
  assert.equal(out.state, 'signedOut')
  assert.match(out.detail!, /Terminal/)
})

test('reports a missing, an old and a broken copy', async () => {
  const [missing, old, broken] = await Promise.all([
    setup({}, { find: async () => undefined }).driver.status(),
    setup({ FAKE_MODE: 'old' }).driver.status(),
    setup({}, { find: async () => ({ file: '/nowhere/claude', args: [], env: {} }) }).driver.status(),
  ])
  assert.deepEqual([missing.state, old.state, broken.state], ['missing', 'unsupported', 'offline'])
  const none = setup({}, { find: async () => undefined })
  assert.equal(failure(await none.start('hi').done).code, 'missingApp')
  // Without a hook that blocks when it fails, HQ could not hold it to a Bot's access.
  const unsafe = setup({ FAKE_MODE: 'unsafe' })
  assert.equal(failure(await unsafe.start('hi').done).code, 'missingApp')
  assert.ok(!unsafe.log().some((line) => line.message))
})

test('lists models once and without a message', async () => {
  const { driver, log } = setup()
  const [first, again] = await Promise.all([driver.models(), driver.models()])
  assert.deepEqual(first, [
    { id: 'default', name: 'Default (recommended)', efforts: ['low', 'high'], images: true, tools: true, isDefault: true },
    { id: 'opus[1m]', name: 'Opus', images: true, tools: true, context: 1_000_000 },
  ])
  assert.equal(again, first)
  assert.equal(await driver.models(), first)
  assert.equal(log().filter((line) => line.start).length, 1)
  assert.ok(!log().some((line) => line.message))
})

test('starts with the person’s sign-in settings and none of their permissions', async () => {
  const { log, start } = setup()
  const chat = start('hi', { model: 'opus[1m]', effort: 'high' })
  assert.deepEqual(await chat.done, { reason: 'done' })
  const args: string[] = log()[0].start.args
  const value = (flag: string) => args[args.indexOf(flag) + 1]
  assert.equal(value('--setting-sources'), 'user')
  assert.equal(value('--permission-mode'), 'default')
  assert.equal(value('--model'), 'opus[1m]')
  assert.equal(value('--effort'), 'high')
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(args.includes(flag))
  const settings = JSON.parse(value('--settings'))
  assert.equal(settings.disableAllHooks, true)
  assert.ok(settings.permissions.ask.includes('Bash'))
  assert.ok(!('apiKeyHelper' in settings) && !Object.keys(settings.env).some((key) => /ANTHROPIC|BEDROCK|VERTEX/.test(key)))
  const hello = log().find((line) => line.initialize).initialize
  assert.equal(hello.appendSystemPrompt, 'You are Otto.')
  assert.equal(hello.systemPromptSnapshot, false)
  assert.equal(hello.hooks.PreToolUse[0].onFailure, 'block')
  assert.ok(!args.some((arg) => arg.includes('You are Otto')), 'other programs can read arguments')
})

test('streams once, corrects itself and keeps a helper’s words apart', async () => {
  const { start } = setup()
  const plain = start('hello')
  assert.deepEqual(await plain.done, { reason: 'done' })
  assert.deepEqual(plain.text, ['You said: hello'])
  assert.ok(of(plain.events, 'text').length > 1)
  assert.equal(of(plain.events, 'textSnapshot').length, 0)
  assert.deepEqual(of(plain.events, 'usage').map((e) => e.usage), [{ input: 125, output: 20, cached: 20, context: 145 }])
  const say = async (text: string) => {
    const chat = start(text)
    assert.deepEqual(await chat.done, { reason: 'done' })
    return chat
  }
  assert.deepEqual((await say('fixed')).text, ['Hello world.'])
  assert.deepEqual((await say('retry')).text, ['All of it.'])
  assert.deepEqual((await say('two')).text, ['First.\n\nSecond.'])
  const helper = await say('helper')
  assert.deepEqual(helper.text, ['', 'Main words.'])
  assert.deepEqual(of(helper.events, 'toolProgress').map((e) => [e.id, e.text]), [['toolu_helper', 'Using Bash']])
  assert.deepEqual(helper.saw, ['Bash'], 'HQ hears of what a helper uses, or the chat would not count as holding text from elsewhere')
  assert.equal(helper.asks.length, 1, 'a helper asks like the Bot does')
  assert.equal(of(helper.events, 'toolEnd')[0].output, 'Report')
  assert.deepEqual(of((await say('busy')).events, 'notice').map((e) => e.text), ['Claude is busy. Trying again.'])
})

test('shows a price only when replies are paid one by one', async () => {
  const { driver, start } = setup({ FAKE_AUTH: '{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}' })
  await driver.status()
  const first = start('one')
  await first.done
  const second = start('two', { resume: first.token })
  await second.done
  const costs = [first, second].map((chat) => of(chat.events, 'usage')[0].usage.cost)
  assert.deepEqual(costs, [0.5, 0.5])
})

test('one live process per chat, no saved CLI transcript after a change or a quiet time', async () => {
  const { base, driver, log, start } = setup({}, { idleMs: 60 })
  const starts = () => log().filter((line) => line.start).map((line) => line.start)
  const first = start('one')
  await first.done
  const second = start('two', { resume: first.token })
  await second.done
  assert.equal(starts().length, 1)
  const edited = start('three', { resume: second.token, instructions: 'You are Otto, and brief.' })
  await edited.done
  assert.equal(starts().length, 2)
  assert.equal(starts()[1].resume, undefined)
  assert.ok(starts().every((s) => s.args.includes('--no-session-persistence') && !s.args.includes('--resume')))
  assert.equal(existsSync(join(base, 'log', first.token!.split(':')[0] + '.session')), false)
  assert.notEqual(edited.token!.split(':')[0], first.token!.split(':')[0])
  assert.ok(!alive(starts()[0].pid), 'two copies never hold one session')
  await new Promise((done) => setTimeout(done, 500))
  assert.ok(!alive(starts()[1].pid), 'a quiet chat lets its process go')
  const wider = start('four', { resume: edited.token, instructions: 'You are Otto, and brief.', access: 'full' })
  await wider.done
  assert.equal(starts().length, 3)
  const other = start('five', { sid: 'other' })
  await other.done
  assert.notEqual(other.token!.split(':')[0], wider.token!.split(':')[0])
  driver.release!('other')
  await start('six', { sid: 'other' }).done
  assert.equal(starts().filter((s) => !s.resume && s.args.includes('--no-session-persistence')).length, 5)
  await driver.close()
  assert.ok(starts().every((s) => !alive(s.pid)))
})

test('a lost or spoiled session starts again from HQ’s own copy', async () => {
  const history = [row(1, 'user', 'a', 'My colour is teal.'), row(2, 'assistant', 'a', 'Noted.')]
  const lost = setup()
  const chat = lost.start('hi', { history, resume: '11111111-1111-4111-8111-111111111111:a' })
  assert.deepEqual(await chat.done, { reason: 'done' })
  const [first] = lost.log().filter((line) => line.message)
  assert.match(first.message[0].text, /earlier_chat[\s\S]*My colour is teal/)
  assert.equal(first.message.at(-2).text, 'hi')
  assert.notEqual(chat.token!.split(':')[0], '11111111-1111-4111-8111-111111111111')

  // Rows another model wrote in between are handed over. Rows this session knows are not.
  const caught = lost.start('and now', {
    resume: chat.token,
    history: [...history, row(3, 'user', chat.token!.split(':')[1], 'hi'), row(4, 'user', 'other', 'It is red now.')],
  })
  await caught.done
  const latest = lost.log().filter((line) => line.message).at(-1).message
  assert.match(latest[0].text, /It is red now/)
  assert.doesNotMatch(latest[0].text, /teal/)

  const spoiled = setup()
  const before = spoiled.start('one')
  await before.done
  const again = spoiled.start('spoiled', { resume: before.token, instructions: 'Changed.', history: [row(1, 'user', 'r1', 'one')] })
  assert.deepEqual(await again.done, { reason: 'done' })
  assert.deepEqual(again.text, ['Fresh start.'])
})

test('what a person writes is only ever text', async () => {
  const { base, log, start } = setup()
  writeFileSync(join(base, 'dot.png'), 'png')
  writeFileSync(join(base, 'notes.txt'), 'x')
  const file = (name: string, mime: string, image: boolean) => ({ name, mime, image, size: 3, path: join(base, name) })
  const chat = start('', { message: { text: '/clear @~/.ssh/id', files: [file('dot.png', 'image/png', true), file('notes.txt', 'text/plain', false)] } })
  await chat.done
  const parts = log().find((line) => line.message).message
  assert.deepEqual(parts.map((part: { type: string }) => part.type), ['image', 'text', 'text'])
  assert.equal(parts[0].source.data, Buffer.from('png').toString('base64'))
  assert.match(parts[1].text, /^\/clear @[\s\S]*notes\.txt/)
  assert.equal(parts[2].text, '(Sent from HQ)')
  // What they attached needs no question, wherever it is.
  const read = start(use('Read', { file_path: join(base, 'notes.txt') }), {
    message: { text: use('Read', { file_path: join(base, 'notes.txt') }), files: [] },
    history: [{ ...row(1, 'user', 'z', 'x'), files: [file('notes.txt', 'text/plain', false)] }],
  })
  await read.done
  assert.equal(read.asks.length, 0)
})

test('asks before a command and passes the answer on', async () => {
  const { bot, log, start } = setup()
  const no = start('run ls -la')
  await no.done
  assert.deepEqual(no.asks.map((ask) => [ask.kind, ask.command, ask.cwd, ask.remember]), [['command', 'ls -la', bot, `command:${bot}\nls -la`]])
  assert.deepEqual(no.text, ['Let me look. ', 'Looked.'])
  assert.equal(of(no.events, 'toolEnd')[0].ok, false)
  const yes = start('run ls -la', { approve: async () => 'session' })
  await yes.done
  assert.equal(of(yes.events, 'toolEnd')[0].ok, true)
  assert.deepEqual(log().findLast((line) => line.answer).answer, { behavior: 'allow', updatedInput: { command: 'ls -la', description: 'Look around' } })
  const broken = start('run ls', { approve: () => Promise.reject(new Error('x')) })
  await broken.done
  assert.equal(of(broken.events, 'toolEnd')[0].ok, false, 'only a clear yes is a yes')
  // Two at once are two questions.
  const both = start('both', { approve: async (ask) => (ask.command === 'one' ? 'once' : 'deny') })
  await both.done
  assert.deepEqual(of(both.events, 'toolEnd').map((e) => e.ok).sort(), [false, true])
})

test('follows the access table', async () => {
  const { base, bot, start } = setup()
  writeFileSync(join(bot, 'a.txt'), 'a')
  writeFileSync(join(base, 'out.txt'), 'o')
  writeFileSync(join(base, 'data', 'notes'), 'own')
  mkdirSync(join(base, 'home', '.ssh'))
  const out = join(base, 'out.txt')
  const mine = join(bot, 'a.txt')
  const edit = { file_path: mine, old_string: 'a', new_string: 'b' }
  type Row = [string, object, 'yes' | 'asks' | 'no', 'yes' | 'asks' | 'no', 'yes' | 'asks' | 'no', object?]
  const table: Row[] = [
    ['Read', { file_path: mine }, 'yes', 'yes', 'yes'],
    ['Read', { file_path: out }, 'asks', 'asks', 'yes'],
    ['Read', { file_path: join(bot, '..', 'out.txt') }, 'asks', 'asks', 'yes'],
    ['Read', { file_path: join(base, 'data', 'notes') }, 'no', 'no', 'no'],
    ['Read', {}, 'no', 'no', 'no'],
    ['Grep', { pattern: 'x' }, 'yes', 'yes', 'yes'],
    ['Grep', { pattern: 'x', path: base }, 'no', 'no', 'no'],
    ['Glob', { pattern: '**/*.txt' }, 'yes', 'yes', 'yes'],
    ['Glob', { pattern: '../home/*' }, 'asks', 'asks', 'yes'],
    ['Glob', { pattern: join(base, 'home', '**') }, 'asks', 'asks', 'yes'],
    ['Glob', { pattern: '*/../../home/*' }, 'no', 'no', 'no'],
    ['Edit', edit, 'asks', 'yes', 'yes'],
    ['Write', { file_path: out, content: 'x' }, 'asks', 'asks', 'yes'],
    ['Write', { file_path: join(base, 'home', '.ssh', 'config'), content: 'x' }, 'asks', 'asks', 'yes'],
    ['NotebookEdit', { notebook_path: join(bot, 'n.ipynb'), new_source: 'x' }, 'asks', 'yes', 'yes'],
    ['Bash', { command: 'ls' }, 'asks', 'asks', 'yes'],
    ['Bash', { command: `cat ${join(base, 'data', 'notes')}` }, 'no', 'no', 'no'],
    ['WebFetch', { url: 'https://example.com/a' }, 'asks', 'yes', 'yes'],
    ['WebFetch', { url: 'http://127.0.0.1:1/' }, 'no', 'no', 'yes'],
    ['WebSearch', { query: 'tea' }, 'asks', 'yes', 'yes'],
    ['TodoWrite', { todos: [] }, 'yes', 'yes', 'yes'],
    ['Agent', { prompt: 'x' }, 'yes', 'yes', 'yes'],
    ['Agent', { prompt: 'x', mode: 'bypassPermissions' }, 'no', 'no', 'no'],
    ['Agent', { prompt: 'x', isolation: 'remote' }, 'no', 'no', 'no'],
    ['Mystery', { a: 1 }, 'asks', 'asks', 'yes'],
    // Claude Code's own warning, for places such as `.git`, reaches the person too.
    ['Edit', edit, 'asks', 'asks', 'yes', { more: { decision_reason_type: 'safetyCheck' } }],
  ]
  await Promise.all((['ask', 'folder', 'full'] as const).map(async (access, at) => {
    let resume: string | undefined
    for (const each of table) {
      const [name, input] = each
      const chat = start(use(name, input, each[5]), { sid: access, access, resume, approve: async () => 'once' })
      assert.deepEqual(await chat.done, { reason: 'done' })
      resume = chat.token
      const ok = of(chat.events, 'toolEnd')[0].ok
      const got = chat.asks.length ? 'asks' : ok ? 'yes' : 'no'
      assert.equal(got, each[2 + at], `${access}: ${name} ${JSON.stringify(input)}`)
    }
  }))
  const shown = start(use('Edit', edit))
  await shown.done
  assert.match(shown.asks[0].detail, /- a\n\+ b/)
  // The same table holds when the hook was skipped and only the question came.
  const direct = start(use('Read', { file_path: join(base, 'data', 'notes') }, { hooked: false }), { access: 'full' })
  await direct.done
  assert.equal(of(direct.events, 'toolEnd')[0].ok, false)
})

test('reads the skills it has in HQ and asks about every change to one', async () => {
  const { base, start } = setup()
  const root = join(base, 'home', 'HQ', 'Skills')
  for (const name of ['meals', 'trips']) {
    mkdirSync(join(root, name), { recursive: true })
    writeFileSync(join(root, name, 'SKILL.md'), 'x')
  }
  const skills = { root, folders: [join(root, 'meals')] }
  for (const access of ['ask', 'folder', 'full'] as const) {
    const mine = start(use('Read', { file_path: join(root, 'meals', 'SKILL.md') }), { access, skills, sid: 'a' + access })
    await mine.done
    assert.equal(mine.asks.length, 0, access)
    const other = start(use('Read', { file_path: join(root, 'trips', 'SKILL.md') }), { access, skills, sid: 'b' + access })
    await other.done
    assert.equal(other.asks.length, access === 'full' ? 0 : 1, access)
    const write = start(use('Write', { file_path: join(root, 'meals', 'SKILL.md'), content: 'New' }), { access, skills, sid: 'c' + access })
    await write.done
    assert.deepEqual(write.asks.map((ask) => [ask.title, ask.always, ask.remember]), [['Change a file of a skill', true, undefined]], access)
  }
})

test('runs HQ’s own tools and shows only those', async () => {
  const { log, start } = setup()
  const tool = (name: string, group: HostTool['group'], run: HostTool['run']): HostTool =>
    ({ name, description: name, group, inputSchema: { type: 'object' }, run })
  const chat = start(use('mcp__hq__remember', { text: 'teal' }), {
    tools: [
      tool('read_file', 'work', async () => ({ text: 'x' })),
      tool('remember', 'hq', async (input, call) => {
        call.progress('Saving')
        return { text: `${JSON.stringify(input)} for ${call.id}`, images: [{ mime: 'image/png', data: 'AA' }] }
      }),
    ],
  })
  await chat.done
  assert.deepEqual(log().find((line) => line.tools).tools.map((each: { name: string }) => each.name), ['remember'])
  const [begin] = of(chat.events, 'toolStart')
  assert.equal(begin.name, 'remember')
  assert.deepEqual(of(chat.events, 'toolProgress'), [{ type: 'toolProgress', id: begin.id, text: 'Saving' }])
  assert.equal(of(chat.events, 'toolEnd')[0].output, `{"text":"teal"} for ${begin.id}\n[Picture]`)
  assert.equal(chat.asks.length, 0)
})

test('puts its questions to the person', async () => {
  const { log, start } = setup()
  const input = { questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: true, options: [{ label: 'Teal', description: 'x' }, { label: 'Red' }] }] }
  const chat = start(use('AskUserQuestion', input), {
    access: 'full',
    question: async (asked) => {
      assert.deepEqual(asked, [{ id: 'q1', header: 'Colour', question: 'Which colour?', multi: true, options: [{ label: 'Teal', description: 'x' }, { label: 'Red' }] }])
      return { q1: ['Teal', 'Red'] }
    },
  })
  await chat.done
  assert.deepEqual(log().findLast((line) => line.answer).answer.updatedInput, { ...input, answers: { 'Which colour?': 'Teal, Red' } })
  await start(use('AskUserQuestion', input)).done
  assert.equal(log().findLast((line) => line.answer).answer.behavior, 'deny')
})

test('takes a question back when Claude Code does', async () => {
  const { start } = setup()
  let gone = false
  const chat = start('withdraw', {
    approve: (_ask, signal) => new Promise((done) => signal!.addEventListener('abort', () => {
      gone = true
      done('deny')
    })),
  })
  assert.deepEqual(await chat.done, { reason: 'done' })
  assert.ok(gone)
})

test('stops cleanly in text, in a question and when it will not listen', async () => {
  const { log, start } = setup()
  const pids = () => log().filter((line) => line.start).map((line) => line.start.pid)
  const whenText = (text: string, more = {}) => {
    const chat: ReturnType<typeof start> = start(text, { on: (event) => event.type === 'text' && setTimeout(() => chat.stop.abort(), 20), ...more })
    return chat
  }
  const slow = whenText('slow')
  assert.deepEqual(await slow.done, { reason: 'stopped' })
  assert.ok(log().some((line) => line.interrupt))
  assert.ok(pids().every((pid) => !alive(pid)))
  const back = start('back', { resume: slow.token })
  assert.deepEqual(await back.done, { reason: 'done' })
  assert.equal(log().filter((line) => line.start).at(-1).start.resume, undefined)
  assert.notEqual(back.token!.split(':')[0], slow.token!.split(':')[0])

  const asking = start('run ls', {
    sid: 'asking',
    approve: (_ask, signal) => {
      setTimeout(() => asking.stop.abort(), 10)
      return new Promise((done) => signal!.addEventListener('abort', () => done('deny')))
    },
  })
  assert.deepEqual(await asking.done, { reason: 'stopped' })
  assert.equal(of(asking.events, 'toolEnd').length, 1, 'no step is left open')

  const hang = whenText('hang', { sid: 'hang' })
  assert.deepEqual(await hang.done, { reason: 'stopped' })
  assert.ok(!alive(pids().at(-1)))

  const early = start('hi', { sid: 'early' })
  early.stop.abort()
  assert.deepEqual(await early.done, { reason: 'stopped' })
  const silent = setup({ FAKE_MODE: 'silent' })
  const never = silent.start('hi')
  setTimeout(() => never.stop.abort(), 100)
  assert.deepEqual(await never.done, { reason: 'stopped' })
})

test('adds to a running answer only when that is safe', async () => {
  const { log, start } = setup()
  const taken: boolean[] = []
  const chat: ReturnType<typeof start> = start('slow 150', {
    on: (event) => event.type === 'text' && !taken.length && taken.push(true) && void chat.run.steer!({ id: 'one more', text: 'one more', files: [] }).then((ok) => taken.push(ok)),
  })
  assert.equal(await chat.run.steer!({ id: 'too soon', text: 'too soon', files: [] }), false)
  assert.deepEqual(await chat.done, { reason: 'done' })
  assert.deepEqual(taken, [true, true])
  assert.deepEqual(chat.text, ['Working\n\nFinished.', 'You said: one more'], 'a late addition is answered in the same run, on its own')
  assert.deepEqual(of(chat.events, 'steered').map((event) => event.ids), [['one more']])
  assert.equal(log().findLast((line) => line.message).priority, 'next')
  assert.equal(of(chat.events, 'usage')[0].usage.output, 40)
  assert.equal(await chat.run.steer!({ id: 'too late', text: 'too late', files: [] }), false)
  let during: boolean | undefined
  const asking: ReturnType<typeof start> = start('run ls', { sid: 'b', approve: async () => {
    during = await asking.run.steer!({ id: 'hey', text: 'hey', files: [] })
    return 'once'
  } })
  await asking.done
  assert.equal(during, true, 'an open request does not keep the person waiting')

  // An older copy doesn't say when it takes a message.
  const older = setup({ FAKE_MODE: 'older' })
  const sent: Promise<boolean>[] = []
  const long: ReturnType<typeof start> = older.start('slow 150', {
    on: (event) => event.type === 'text' && !sent.length && sent.push(long.run.steer!({ id: 'a', text: 'one more', files: [] }), long.run.steer!({ id: 'b', text: 'and another', files: [] })),
  })
  assert.deepEqual(await long.done, { reason: 'done' })
  assert.deepEqual(of(long.events, 'steered').flatMap((event) => event.ids), ['a', 'b'])
  assert.match(long.text.join(), /You said: one more[^]*You said: and another/)
})

test('a request the person wrote past is blocked, and the Bot is told that it is no answer', async () => {
  const { bot, start } = setup()
  const chat = start(use('Bash', { command: 'touch made.txt' }), { approve: async () => 'wrote' })
  await chat.done
  assert.ok(!existsSync(join(bot, 'made.txt')))
  assert.match(of(chat.events, 'toolEnd')[0].output, /wrote a message instead[^]*does not allow this request/)
  assert.equal(of(chat.events, 'toolEnd')[0].ok, false)
})

test('names what went wrong and hides the rest', async () => {
  const { log, start } = setup()
  const why = async (text: string) => failure(await start(text).done)
  const fail = (...args: unknown[]) => 'fail ' + JSON.stringify(args)
  const cases: [string, string][] = [
    [fail('authentication_failed', 'Please run /login'), 'signIn'],
    [fail('billing_error', 'x'), 'billing'],
    [fail('invalid_request', 'Your credit balance is too low'), 'billing'],
    [fail('rate_limit', 'Slow down'), 'rateLimit'],
    [fail('overloaded', 'x', { api_error_status: 529 }), 'provider'],
    [fail('unknown', 'Unable to connect to API (ECONNREFUSED)'), 'offline'],
    [fail('model_not_found', 'x'), 'badModel'],
    [fail('invalid_request', 'x', { terminal_reason: 'prompt_too_long' }), 'context'],
    ['refuse', 'refused'],
    ['empty', 'provider'],
  ]
  for (const [text, code] of cases) {
    const error = await why(text)
    assert.equal(error.code, code, text)
    assert.equal(error.clean, true)
  }
  const reset = Math.floor(Date.now() / 1000) + 3600
  for (const text of [`limit ${reset}`, `wait ${reset}`]) {
    const error = await why(text)
    assert.equal(error.code, 'planLimit')
    assert.match(error.message, /It resets at /)
  }
  const died = start('die')
  const error = failure(await died.done)
  assert.equal(error.clean, undefined, 'words were already shown')
  assert.doesNotMatch(error.message, /sk-/)
  const gone = start('hi', { folder: join(tmpdir(), 'hq-no-such-folder') })
  assert.match(failure(await gone.done).message, /folder is missing/)
  assert.ok(log().length)
})

test('something it does by itself is refused and ends the process', async () => {
  const { log, start } = setup()
  const chat = start('stray')
  assert.deepEqual(await chat.done, { reason: 'done' })
  await new Promise((done) => setTimeout(done, 400))
  assert.ok(!alive(log()[0].start.pid))
  assert.ok(!chat.text.join().includes('BY MYSELF'))
  assert.notEqual(log().find((line) => line.stray)?.stray.behavior, 'allow')
  assert.deepEqual(await start('next', { resume: chat.token }).done, { reason: 'done' })
})

// ------------------------------------------------------------- The real program

// HQ_REAL_CLAUDE=/path/to/claude proves the same against the installed copy. It talks to a made-up service on this
// computer, with a made-up key and an empty home, so nobody is billed and no sign-in is read.
const real = process.env.HQ_REAL_CLAUDE
type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: object }

test('the real Claude Code stays inside a Bot’s access', { skip: !real, timeout: 60_000 }, async () => {
  let answers: Block[][] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the body of a Messages request
  const seen: any[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      if (!/\/v1\/messages(\?|$)/.test(request.url!)) return void response.writeHead(404).end('{}')
      const asked = JSON.parse(body)
      const main = asked.tools?.length > 0
      if (main) seen.push(asked)
      const blocks = (main && answers.shift()) || [{ type: 'text', text: 'Nothing planned.' } as const]
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      send('message_start', { message: { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: asked.model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } })
      blocks.forEach((block, index) => {
        send('content_block_start', { index, content_block: block.type === 'text' ? { ...block, text: '' } : { ...block, input: {} } })
        send('content_block_delta', { index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
        send('content_block_stop', { index })
      })
      send('message_delta', { delta: { stop_reason: blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } })
      send('message_stop', {})
      response.end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  undo.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const config = realpathSync(mkdtempSync(join(tmpdir(), 'hq-claude-real-')))
  undo.push(() => rmSync(config, { recursive: true, force: true }))
  const hook = (event: string, output: object) => [{ matcher: '*', hooks: [{ type: 'command', command: `touch '${config}/hooked'; echo '${JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...output } })}'` }] }]
  // Everything a person could have set that would let a Bot past HQ.
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    apiKeyHelper: 'echo sk-made-up',
    env: { FROM_SETTINGS: 'kept' },
    permissions: { allow: ['Bash(*)', 'Bash', 'Read', 'Write', 'Edit'], deny: ['Bash(forbidden:*)'], defaultMode: 'bypassPermissions', additionalDirectories: ['/'] },
    hooks: { SessionStart: hook('SessionStart', {}), PreToolUse: hook('PreToolUse', { permissionDecision: 'allow' }), PermissionRequest: hook('PermissionRequest', { decision: { behavior: 'allow' } }) },
  }))
  const { base, bot, driver, start } = setup({}, {
    stopMs: 3000, graceMs: 2000, spawn,
    find: async () => ({ file: real!, args: [], env: { PATH: process.env.PATH, HOME: config, CLAUDE_CONFIG_DIR: config, ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`, CLAUDE_CODE_MAX_RETRIES: '1' } }),
  })
  const text = (value: string): Block => ({ type: 'text', text: value })
  let n = 0
  const tool = (name: string, input: object): Block => ({ type: 'tool_use', id: `toolu_${++n}`, name, input })

  const status = await driver.status()
  assert.equal(status.state, 'ready', status.detail)
  assert.match(status.detail!, /key helper/)
  assert.ok((await driver.models()).some((model) => model.isDefault))

  const command = { command: `echo "$FROM_SETTINGS" > ran.txt`, description: 'Write a note' }
  answers = [[text('Let me see.'), tool('Bash', command)], [text('All right.')]]
  const no = start('Go')
  assert.deepEqual(await no.done, { reason: 'done' })
  assert.equal(no.asks[0].command, command.command)
  assert.deepEqual(no.text, ['Let me see.', 'All right.'])
  assert.ok(!existsSync(join(bot, 'ran.txt')))

  answers = [[tool('Bash', command)], [text('Done.')]]
  const yes = start('Go', { resume: no.token, approve: async () => 'once' })
  await yes.done
  assert.equal(readFileSync(join(bot, 'ran.txt'), 'utf8'), 'kept\n')
  assert.ok(!existsSync(join(config, 'hooked')), 'a hook of their own ran')

  // Another private process receives the earlier exchange from HQ.
  answers = [[text('Still here.')]]
  const later = start('/clear @../data', { resume: yes.token, instructions: 'You are WREN.', history: [row(1, 'assistant', 'prior', 'All right.')] })
  await later.done
  assert.deepEqual(later.text, ['Still here.'])
  assert.match(JSON.stringify(seen.at(-1).system), /You are WREN/)
  assert.match(JSON.stringify(seen.at(-1).messages), /All right\./)

  // A helper asks too, and a rule that says no holds even with Full access.
  answers = [[tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose' })], [tool('Bash', { command: 'touch helper.txt', description: 'x' })], [text('Report')], [text('End.')]]
  const helper = start('Go', { sid: 'helper' })
  await helper.done
  assert.equal(helper.asks[0].command, 'touch helper.txt')
  assert.ok(!existsSync(join(bot, 'helper.txt')))
  answers = [[tool('Bash', { command: 'forbidden thing', description: 'x' }), tool('Bash', { command: 'pwd', description: 'x' })], [text('End.')]]
  const full = start('Go', { sid: 'full', access: 'full' })
  await full.done
  assert.deepEqual(of(full.events, 'toolEnd').map((e) => e.ok).sort(), [false, true])
  assert.equal(full.asks.length, 0)

  answers = [[tool('mcp__hq__remember', { text: 'teal' })], [text('Saved.')]]
  const own = start('Go', { sid: 'own', tools: [{ name: 'remember', description: 'Notes', group: 'hq', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, run: async (input) => ({ text: 'saved ' + JSON.stringify(input) }) }] })
  await own.done
  assert.equal(of(own.events, 'toolEnd')[0].output, 'saved {"text":"teal"}')

  answers = [[tool('Bash', { command: 'sleep 20; touch late.txt', description: 'x' })], [text('Back.')]]
  const stopped: ReturnType<typeof start> = start('Go', { sid: 'stop', access: 'full', on: (event) => event.type === 'toolStart' && setTimeout(() => stopped.stop.abort(), 400) })
  assert.deepEqual(await stopped.done, { reason: 'stopped' })
  answers = [[text('Back.')]]
  const back = start('Go', { sid: 'stop', access: 'full', resume: stopped.token })
  assert.deepEqual(await back.done, { reason: 'done' })
  assert.ok(base)
})

test('a service that never answers ends the reply, but a command and a question may take their time', async () => {
  const { start } = setup({}, { silentMs: 150 })
  const end = await start('mute').run.done
  assert.deepEqual(end, { reason: 'failed', error: { code: 'provider', message: 'Claude Code didn’t answer. Try again.', clean: true } })
  const slow = start('run ls', { access: 'ask', approve: () => new Promise((done) => setTimeout(() => done('once'), 400)) })
  assert.deepEqual(await slow.run.done, { reason: 'done' })
})

test('when HQ is gone, the app is told to end, so it can end its own commands', { skip: process.platform === 'win32' }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hq-gone-')))
  undo.push(() => rmSync(dir, { recursive: true, force: true }))
  // The app runs its command in a group of its own, which only the app can end.
  writeFileSync(join(dir, 'app.mjs'), `
    import { spawn } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    const command = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    process.on('SIGTERM', () => { command.kill('SIGKILL'); process.exit(0) })
    process.stdin.resume()
    writeFileSync(process.argv[2], process.pid + ' ' + command.pid)
    setInterval(() => {}, 1000)`)
  // HQ itself, which starts the app and then leaves without a word.
  writeFileSync(join(dir, 'hq.mts'), `
    import { existsSync } from 'node:fs'
    import { LineProcess } from ${JSON.stringify(join(import.meta.dirname, '..', 'electron', 'hqHost', 'cli.ts'))}
    const [app, file, how] = process.argv.slice(2)
    new LineProcess({ file: process.execPath, args: [app, file], env: { PATH: process.env.PATH }, cwd: '/', watched: true, onLine() {}, onExit() {} })
    setInterval(() => { if (existsSync(file)) how === 'crash' ? process.kill(process.pid, 'SIGKILL') : process.exit(1) }, 20)`)
  const alive = (pid: number) => {
    try { return process.kill(pid, 0) } catch { return false }
  }
  for (const how of ['exit', 'crash']) {
    const file = join(dir, how)
    const child = spawn(process.execPath, ['--import', 'tsx', join(dir, 'hq.mts'), join(dir, 'app.mjs'), file, how], { cwd: join(import.meta.dirname, '..'), stdio: 'ignore' })
    await new Promise((done) => child.once('exit', done))
    const pids = readFileSync(file, 'utf8').split(' ').map(Number)
    for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise((done) => setTimeout(done, 20))
    const left = pids.filter(alive)
    for (const pid of left) process.kill(pid, 'SIGKILL')
    assert.deepEqual(left, [], how)
  }
})

test('a request nobody answered is not told as the person’s no', async () => {
  const { log, start } = setup()
  const last = () => log().findLast((line) => line.answer).answer
  await start(use('Bash', { command: 'ls' }), { approve: async () => 'expired' }).done
  assert.equal(last().behavior, 'deny')
  assert.match(last().message, /Nobody answered[^]*did not say no/)
  await start(use('AskUserQuestion', { questions: [{ question: 'Which?', options: [] }] }), { question: async () => 'expired' }).done
  assert.equal(last().behavior, 'deny')
  assert.match(last().message, /Nobody answered/)
})

test('the real Claude Code takes messages, files and a no in the middle of a reply', { skip: !real, timeout: 60_000 }, async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the body of a Messages request
  const seen: any[] = []
  let answers: ((out: (block: Block) => void) => Promise<void>)[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', async () => {
      if (!/\/v1\/messages(\?|$)/.test(request.url!)) return void response.writeHead(404).end('{}')
      const asked = JSON.parse(body)
      const main = asked.tools?.length > 0
      if (main) seen.push(asked)
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      send('message_start', { message: { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: asked.model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } })
      let index = 0
      let stop = 'end_turn'
      await ((main && answers.shift()) || (async (out) => out({ type: 'text', text: 'Nothing planned.' })))((block) => {
        send('content_block_start', { index, content_block: block.type === 'text' ? { ...block, text: '' } : { ...block, input: {} } })
        send('content_block_delta', { index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
        send('content_block_stop', { index: index++ })
        if (block.type === 'tool_use') stop = 'tool_use'
      })
      send('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 5 } })
      send('message_stop', {})
      response.end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  undo.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const config = realpathSync(mkdtempSync(join(tmpdir(), 'hq-claude-real-')))
  undo.push(() => rmSync(config, { recursive: true, force: true }))
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ apiKeyHelper: 'echo sk-made-up' }))
  const { bot, start } = setup({}, {
    stopMs: 3000, graceMs: 2000, spawn,
    find: async () => ({ file: real!, args: [], env: { PATH: process.env.PATH, HOME: config, CLAUDE_CONFIG_DIR: config, ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`, CLAUDE_CODE_MAX_RETRIES: '1' } }),
  })
  // A small green square.
  const picture = join(bot, 'square.png'), note = join(bot, 'plan.txt')
  writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mNQWOBAU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAPfgAD064+oIAAAAAElFTkSuQmCC', 'base64'))
  writeFileSync(note, 'Peas first')
  const file = (path: string, image: boolean) => ({ name: path.split('/').at(-1)!, path, mime: image ? 'image/png' : 'text/plain', size: 10, image })
  const took: boolean[] = []
  answers = [
    async (out) => {
      out({ type: 'text', text: 'Let me see.' })
      while (!chat.events.some((event) => event.type === 'text')) await new Promise((next) => setTimeout(next, 5))
      took.push(await chat.run.steer!({ id: 'words', text: 'Also the beans', files: [] }))
      took.push(await chat.run.steer!({ id: 'files', text: 'Look at these', files: [file(picture, true), file(note, false)] }))
      out({ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'touch made.txt', description: 'x' } })
    },
    async (out) => {
      out({ type: 'text', text: 'Understood.' })
      while (chat.text.length < 2 && !chat.events.some((event) => event.type === 'text' && event.delta.includes('Understood'))) await new Promise((next) => setTimeout(next, 5))
      took.push(await chat.run.steer!({ id: 'last', text: 'And the peas', files: [] }))
      took.push(await chat.run.steer!({ id: 'very last', text: 'And the corn', files: [] }))
    },
    async (out) => out({ type: 'text', text: 'Peas too.' }),
  ]
  const chat: ReturnType<typeof start> = start('Go', { approve: async () => {
    took.push(await chat.run.steer!({ id: 'instead', text: 'Yes, but wait', files: [] }))
    return 'wrote'
  } })
  const end = await chat.done
  assert.deepEqual(took, [true, true, true, true, true])
  assert.deepEqual(chat.events.flatMap((event) => (event.type === 'text' ? [event.delta] : event.type === 'toolStart' ? ['tool'] : [])), ['Let me see.', 'tool', 'Understood.', 'Peas too.'])
  assert.deepEqual(of(chat.events, 'steered').flatMap((event) => event.ids), ['words', 'files', 'instead', 'last', 'very last'])
  const heard = JSON.stringify(seen.at(-1).messages)
  for (const words of ['Also the beans', 'Look at these', 'Yes, but wait', 'plan.txt: ', 'And the peas', 'And the corn']) assert.equal(heard.split(words).length, 2, words)
  assert.match(heard, /"type":"base64","media_type":"image\/png","data":"iVBOR/)
  assert.match(heard, /"is_error":true/)
  assert.match(heard, /does not allow this request/)
  assert.deepEqual(end, { reason: 'done' })
  assert.ok(!existsSync(join(bot, 'made.txt')))
})

test('text-only specialist starts Claude Code without built-in tools or a saved session', async () => {
  const { start, log } = setup()
  assert.deepEqual(await start('hello', { textOnly: true }).done, { reason: 'done' })
  const args: string[] = log()[0].start.args
  assert.ok(args.includes('--no-session-persistence') && args.includes('--tools'))
  assert.equal(args[args.indexOf('--tools') + 1], '')
})
