import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { appEnv, findApp, LineProcess, readShell, readShim, shellReader, stopAllApps, withoutSecrets, type LineExit } from '../electron/hqHost/cli'
import { codexFailure, createCodexDriver, profile, programRoot, type CodexDeps } from '../electron/hqHost/drivers/codex'
import type { ApprovalAnswer, ApprovalAsk, DriverEvent, Fields, HQAccess, HostMessage, HostQuestion, RunInput } from '../electron/hqHost/types'

const fake = fileURLToPath(new URL('./support/fake-codex.mjs', import.meta.url))
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-codex-')))
after(async () => {
  await stopAllApps()
  rmSync(root, { recursive: true, force: true })
})
const posix = { skip: process.platform === 'win32' ? 'Uses process groups' : false }
let folders = 0
const temp = () => {
  const dir = join(root, String(++folders))
  mkdirSync(dir, { recursive: true })
  return dir
}
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
async function until(check: () => unknown, ms = 3000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw Error('Waited too long')
    await new Promise((done) => setTimeout(done, 10))
  }
}

function setup(mode = '', deps: Partial<CodexDeps> = {}) {
  const home = temp()
  const folder = temp()
  const log = join(home, 'log')
  let mode_ = mode
  const driver = createCodexDriver({
    find: async () => ({
      file: process.execPath, args: [fake],
      env: { PATH: process.env.PATH, HOME: home, FAKE_CODEX_LOG: log, FAKE_CODEX_MODE: mode_, FAKE_CODEX_HOME: home },
    }),
    version: '9.9.9',
    platform: 'darwin',
    home,
    ...deps,
  })
  const lines = (): Fields[] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])
  const sent = (method: string) => lines().filter((line) => line.method === method).map((line) => line.params as Fields)
  type Options = Partial<RunInput> & {
    access?: HQAccess
    answer?: ApprovalAnswer | (() => Promise<ApprovalAnswer>)
    answers?: Record<string, string[]>
    on?: (event: DriverEvent) => void
  }
  const go = (text: string, { access = 'ask', answer = 'once', answers, on, ...rest }: Options = {}) => {
    const events: DriverEvent[] = []
    const asks: ApprovalAsk[] = []
    const questions: HostQuestion[] = []
    const control = new AbortController()
    const run = driver.run({
      run: 'run-1', bot: 'otto', sid: 'chat-1', model: 'lamp', instructions: 'You are Otto.', history: [], message: { text, files: [] },
      folder, signal: control.signal,
      tools: [
        { name: 'remember', description: 'Save a note', group: 'hq', inputSchema: { type: 'object' }, run: async (input) => ({ text: 'Saved ' + (input as { note: string }).note }) },
        { name: 'run_command', description: 'HQ’s own', group: 'work', inputSchema: { type: 'object' }, run: async () => ({ text: '' }) },
      ],
      guard: {
        access,
        approve: async (ask) => {
          asks.push(ask)
          return typeof answer === 'function' ? answer() : answer
        },
        question: async (list) => {
          questions.push(...list)
          return answers
        },
      },
      emit: (event) => {
        events.push(event)
        on?.(event)
      },
      ...rest,
    })
    /** What a window would show for the last step. */
    const text_ = () => events.reduce((all, event) =>
      event.type === 'text' ? all + event.delta : event.type === 'textSnapshot' ? event.text : event.type === 'toolStart' ? '' : all, '')
    const token = () => events.flatMap((event) => (event.type === 'resume' ? [event.token] : [])).at(-1)
    return { run, events, asks, questions, control, text: text_, token }
  }
  return { driver, go, lines, sent, home, folder, setMode: (value: string) => (mode_ = value) }
}

// ----------------------------------------------------------------- The program

test('the person’s sign-in settings reach the app, and HQ’s own do not', () => {
  const env = appEnv({
    PATH: '/bin', ANTHROPIC_API_KEY: 'made-up', OPENAI_API_KEY: 'made-up', AWS_PROFILE: 'work', CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CONFIG_DIR: '/x', CODEX_HOME: '/y', HTTPS_PROXY: 'http://127.0.0.1:1', NODE_OPTIONS: '--use-system-ca',
    HQ_BOT_CODEX: 'x', ELECTRON_RUN_AS_NODE: '1', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'x',
    CLAUDE_CODE_SSE_PORT: '1', CODEX_THREAD_ID: 'x', GONE: undefined,
  })
  assert.deepEqual(Object.keys(env).sort(), [
    'ANTHROPIC_API_KEY', 'AWS_PROFILE', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'HTTPS_PROXY', 'NODE_OPTIONS', 'OPENAI_API_KEY', 'PATH',
  ])
  assert.deepEqual(appEnv({ NODE_OPTIONS: '--require /x.js', npm_lifecycle_event: 'dev', npm_config_y: '1', NPM_TOKEN: 'mine' }), { NPM_TOKEN: 'mine' })
})

test('what a shell adds is read after anything it prints, whatever its name', () => {
  const answer = readShell('Welcome\0x\0hq-shell\0/opt/bin/codex\0\0OPENAI_API_KEY=a=b\0MY_GATEWAY_KEY=made-up\0CLAUDECODE=1\0PWD=/x\0SHLVL=2\0_=/usr/bin/env\0')
  assert.deepEqual(answer, { found: { codex: '/opt/bin/codex', claude: undefined }, env: { OPENAI_API_KEY: 'a=b', MY_GATEWAY_KEY: 'made-up' } })
  assert.equal(readShell('nothing'), undefined)
})

test('a slow shell is asked again, and a new look sees what was added since', posix, async () => {
  const dir = temp()
  // Every shell is started the same way, so this one stands in for fish as well.
  const shell = join(dir, 'fish')
  const setup = (lines: string) => {
    writeFileSync(shell, `#!/bin/sh\n${lines}\neval "$2"\n`)
    chmodSync(shell, 0o755)
  }
  const read = shellReader({ shell, timeoutMs: 1500 })
  setup('exec sleep 20')
  assert.deepEqual(await read(dir), { found: {}, env: {} })
  setup('export VAULT_TOKEN=one')
  assert.equal((await new Promise<Awaited<ReturnType<typeof read>>>((done) => setTimeout(() => done(read(dir, true)), 3100))).env.VAULT_TOKEN, 'one')
  setup('export VAULT_TOKEN=two')
  // Kept until someone asks.
  assert.equal((await read(dir)).env.VAULT_TOKEN, 'one')
})

test('an app is found on the path, and the test settings win', posix, async () => {
  const home = temp()
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\n')
  const deps = { env: { PATH: '/nowhere' }, home, platform: process.platform }
  // A file that cannot run is not the app.
  assert.notEqual((await findApp('codex', deps))?.file, join(bin, 'codex'))
  chmodSync(join(bin, 'codex'), 0o755)
  const found = await findApp('codex', deps)
  assert.equal(found?.file, join(bin, 'codex'))
  assert.deepEqual(found?.args, [])
  assert.equal(found?.env.PATH?.split(':')[0], bin)
  assert.equal(await findApp('codex', { ...deps, env: { HQ_BOT_CODEX: 'none' } }), undefined)
  assert.equal(await findApp('codex', { ...deps, env: { HQ_BOT_CODEX: join(home, 'missing') } }), undefined)
  const scripted = await findApp('claude', { ...deps, env: { ...process.env, HQ_BOT_CLAUDE: fake }, override: '/elsewhere' })
  assert.equal(scripted?.args[0], fake)
  assert.match(scripted!.file, /node/)
})

test('HQ as people install it never stands in for Node, which would open a second HQ', async () => {
  const home = temp()
  const deps = { env: { PATH: '', HQ_BOT_CLAUDE: join(home, 'claude.js') }, home, platform: 'win32' as const }
  writeFileSync(deps.env.HQ_BOT_CLAUDE, '')
  assert.equal((await findApp('claude', deps))?.file, process.execPath)
  assert.equal(await findApp('claude', { ...deps, packaged: true }), undefined)
  writeFileSync(join(home, 'node.exe'), '')
  assert.equal((await findApp('claude', { ...deps, packaged: true }))?.file, join(home, 'node.exe'))
})

test('a Windows npm shim leads to the real program', async () => {
  const dir = temp()
  mkdirSync(join(dir, 'node_modules', 'codex', 'bin'), { recursive: true })
  const target = join(dir, 'node_modules', 'codex', 'bin', 'codex.js')
  writeFileSync(target, '')
  writeFileSync(join(dir, 'node.exe'), '')
  const shim = join(dir, 'codex.cmd')
  writeFileSync(shim, '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe")\r\n"%_prog%"  "%dp0%\\node_modules\\codex\\bin\\codex.js" %*\r\n')
  assert.equal(readShim(shim), target)
  const found = await findApp('codex', { env: { Path: dir }, home: dir, platform: 'win32' })
  assert.deepEqual([found?.file, found?.args], [join(dir, 'node.exe'), [target]])
  assert.deepEqual(Object.keys(found!.env).filter((key) => /^path$/i.test(key)), ['PATH'])
})

const lineProcess = (code: string, extra: Partial<ConstructorParameters<typeof LineProcess>[0]> = {}) => {
  const lines: string[] = []
  const ends: LineExit[] = []
  const app = new LineProcess({
    file: process.execPath, args: ['-e', code], env: { PATH: process.env.PATH }, cwd: root, graceMs: 150,
    onLine: (line) => lines.push(line), onExit: (end) => ends.push(end), ...extra,
  })
  return { app, lines, ends }
}
test('lines arrive whole, however they were cut', async () => {
  const { app, lines, ends } = lineProcess(`
    const b = Buffer.from('{"a":"\u00e9"}\\r\\n\\n{"b":1}\\n{"cut"')
    process.stdout.write(b.subarray(0, 7)); setTimeout(() => process.stdout.write(b.subarray(7)), 30)
    process.stderr.write('Bearer abcdefghijkl and sk-abcdefghijkl')`)
  const end = await app.exited
  assert.deepEqual(lines, ['{"a":"\u00e9"}', '{"b":1}'])
  assert.equal(end.tail, 'Bearer [removed] and [removed]')
  assert.equal(ends.length, 1)
  assert.equal(app.send({}), false)
})
test('a line without an end stops the app, and a missing program is reported once', async () => {
  const long = lineProcess(`process.stdout.write('x'.repeat(5000)); setInterval(() => {}, 1000)`, { maxLine: 1000 })
  assert.equal((await long.app.exited).error, 'tooLong')
  const missing = lineProcess('', { file: join(root, 'missing') })
  assert.equal((await missing.app.exited).error, 'start')
  assert.equal(missing.ends.length, 1)
  const bad = lineProcess('', { cwd: join(root, 'missing') })
  assert.equal((await bad.app.exited).error, 'start')
})
test('an app that ignores a stop is ended with everything it started', posix, async () => {
  const { app, lines } = lineProcess(`
    process.on('SIGTERM', () => {})
    const child = require('child_process').spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});console.log("up");setInterval(()=>{},1000)'])
    child.stdout.on('data', () => console.log(child.pid)); setInterval(() => {}, 1000)`)
  await until(() => lines.length)
  const child = Number(lines[0])
  assert.ok(alive(child))
  await stopAllApps()
  await until(() => !alive(child) && !alive(app.pid!))
})
test('keys are taken out of an app’s own words', () => {
  assert.equal(withoutSecrets('api_key="abcdefgh" fine'), 'api_key="[removed]" fine')
})

// ----------------------------------------------------------------- Status

test('status and models come from one process', async () => {
  const { driver, lines, sent } = setup()
  const [status, models] = await Promise.all([driver.status(), driver.models()])
  assert.deepEqual(status, { id: 'codex', name: 'Codex', kind: 'app', version: '0.180.0', state: 'ready', detail: 'Signed in with ChatGPT (Plus plan).' })
  assert.deepEqual(models, [
    { id: 'lamp', name: 'Lamp', tools: true, efforts: ['low', 'brand-new'], images: true, isDefault: true },
    { id: 'lamp-mini', name: 'Lamp Mini', tools: true, images: false },
  ])
  assert.equal(lines().filter((line) => line.start).length, 1)
  assert.deepEqual((sent('initialize')[0].capabilities as Fields).experimentalApi, true)
  await driver.close()
})
test('a folder’s own Codex settings are never trusted, and reading is held to the folder on a Mac', async () => {
  const data = temp()
  const mac = setup('', { dataDir: data })
  await mac.go('hello', { access: 'folder' }).run.done
  const [start] = mac.sent('thread/start')
  const config = start.config as Fields
  assert.deepEqual(config.projects, { [mac.folder]: { trust_level: 'untrusted' } })
  // Asked for the folder, Codex would read the settings a project there brings along.
  assert.deepEqual(mac.sent('config/read'), [{}])
  assert.equal(start.permissions, 'hq-bot')
  assert.equal('sandbox' in start, false)
  const files = ((config.permissions as Fields)['hq-bot'] as Fields).filesystem as Fields
  assert.equal(files[data], 'deny')
  assert.equal(files[mac.home], undefined)
  assert.equal((files[':workspace_roots'] as Fields)['.'], 'write')
  assert.equal((files[':workspace_roots'] as Fields)['.codex'], 'read')
  // Going back from Full access starts a new thread in a new process, so the limits are seen to hold.
  const full = mac.go('hello', { access: 'full', sid: 'chat-2' })
  await full.run.done
  const starts = mac.lines().filter((line) => line.start).length
  await mac.go('hello', { access: 'folder', sid: 'chat-2', resume: full.token(), history: [row('Buy a blue lamp')] }).run.done
  assert.equal(mac.lines().filter((line) => line.start).length, starts + 1)
  assert.equal(mac.sent('thread/start').length, 3)
  assert.equal(mac.sent('thread/start').at(-1)?.permissions, 'hq-bot')
  assert.match(JSON.stringify(mac.sent('turn/start').at(-1)?.input), /Buy a blue lamp/)
  await mac.driver.close()

  const old = setup('unheld')
  const end = await old.go('hello').run.done
  assert.ok(end.reason === 'failed' && /too old/.test(end.error.message))
  assert.equal(old.sent('turn/start').length, 0)
  await old.driver.close()

  for (const platform of ['linux', 'win32'] as const) {
    const restricted = setup('', { platform })
    for (const access of ['ask', 'folder'] as const) {
      const blocked = restricted.go('private', { access, answer: 'deny' })
      const end = await blocked.run.done
      assert.ok(end.reason === 'failed' && end.error.code === 'refused')
      assert.equal(blocked.asks.length, 1)
      assert.equal(blocked.asks[0].always, true)
      assert.equal(blocked.asks[0].remember, undefined)
      assert.deepEqual(restricted.lines(), [])
    }
    await restricted.driver.close()
  }

  const linux = setup('', { platform: 'linux' })
  await linux.go('hello').run.done
  assert.equal(linux.sent('thread/start')[0].sandbox, 'workspace-write')
  assert.equal((linux.sent('turn/start')[0].sandboxPolicy as Fields).type, 'workspaceWrite')
  await linux.driver.close()
})
test('what Codex reads of itself never opens a folder that holds other things', () => {
  const at = (file: string) => programRoot(file, '/Users/me')
  assert.equal(at('/Users/me/.codex/packages/standalone/releases/1.0-mac/bin/codex'), '/Users/me/.codex/packages/standalone/releases/1.0-mac')
  assert.equal(at('/Users/me/.codex/bin/codex'), '/Users/me/.codex/bin')
  assert.equal(at('/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'), '/opt/homebrew/lib/node_modules')
  for (const file of ['/Users/me/Downloads/codex', '/Users/me/codex', '/Users/me/bin/codex', '/Users/me/.local/bin/codex']) assert.equal(at(file), file)
  assert.equal(profile({ home: '/Users/me' }).network instanceof Object, true)
})
test('signing in from Terminal is seen by the next check', async () => {
  const { driver, home } = setup('signedOut')
  const out = await driver.status()
  assert.equal(out.state, 'signedOut')
  assert.match(out.detail!, /codex login/)
  writeFileSync(join(home, 'signed-in'), '')
  assert.equal((await driver.status(true)).state, 'ready')
  await driver.close()
})
test('a missing, old or broken app says so and fails a message cleanly', async () => {
  const missing = createCodexDriver({ find: async () => undefined, version: '1' })
  assert.equal((await missing.status()).state, 'missing')
  const old = setup('old')
  assert.equal((await old.driver.status()).state, 'unsupported')
  const broken = setup('broken')
  const status = await broken.driver.status()
  assert.equal(status.state, 'offline')
  assert.doesNotMatch(JSON.stringify(status), /panic|abcdef/)
  const end = await old.go('hello').run.done
  assert.ok(end.reason === 'failed' && end.error.code === 'missingApp' && end.error.clean)
  await Promise.all([missing.close(), old.driver.close(), broken.driver.close()])
})

// -------------------------------------------------------------------- Runs

test('a reply streams once, with its thread, usage and settings', async () => {
  const { driver, go, sent, folder } = setup()
  const first = go('hello', { effort: 'low', message: { text: 'hello', files: [{ name: 'a.png', mime: 'image/png', path: '/Users/me/a.png', size: 1, image: true }] } })
  assert.deepEqual(await first.run.done, { reason: 'done' })
  assert.equal(first.text(), 'Hello.\n\nSecond one.')
  assert.deepEqual(first.events.filter((event) => event.type !== 'text'), [
    { type: 'resume', token: first.token() },
    { type: 'thinking', delta: 'Thinking.' },
    { type: 'usage', usage: { input: 100, output: 10, context: 110 } },
  ])
  const [start] = sent('thread/start')
  assert.equal(start.developerInstructions, 'You are Otto.')
  assert.equal(start.approvalPolicy, 'untrusted')
  assert.deepEqual((start.dynamicTools as Fields[]).map((tool) => tool.name), ['remember'])
  const config = start.config as Fields
  assert.deepEqual(config.mcp_servers, { demo: { enabled: false }, 'we.ird': { enabled: false } })
  assert.equal((config.features as Fields).hooks, false)
  const [turn] = sent('turn/start')
  assert.deepEqual(turn.input, [{ type: 'text', text: 'hello', text_elements: [] }, { type: 'localImage', path: '/Users/me/a.png' }])
  assert.equal(turn.effort, 'low')
  assert.equal(turn.permissions, 'hq-bot')
  assert.equal(turn.cwd, folder)
  assert.equal('additionalContext' in turn, false)

  // The same process keeps the thread open.
  const second = go('hello', { resume: first.token(), access: 'full', history: [row('Earlier')] })
  await second.run.done
  assert.equal(sent('thread/start').length + sent('thread/resume').length, 2)
  assert.deepEqual(sent('turn/start')[1].sandboxPolicy, { type: 'dangerFullAccess' })
  assert.equal(sent('turn/start')[1].approvalPolicy, 'never')
  await driver.close()
})
const row = (text: string): HostMessage => ({ id: '1', seq: 1, role: 'user', at: 1, run: 'x', text })

test('the final text wins over its pieces, and an answer that comes only at the end is shown', async () => {
  const { driver, go } = setup()
  const rewrite = go('rewrite')
  await rewrite.run.done
  assert.equal(rewrite.text(), 'Final')
  const whole = go('whole', { sid: 'chat-2' })
  assert.equal((await whole.run.done).reason, 'done')
  assert.equal(whole.text(), 'Only here.')
  const empty = await go('empty', { sid: 'chat-3' }).run.done
  assert.ok(empty.reason === 'failed' && empty.error.clean)
  await driver.close()
})

test('a chat is never saved in Codex, hears new instructions, and gets a copy after a restart', async () => {
  const { driver, go, sent, home } = setup()
  const first = go('hello')
  await first.run.done
  const token = first.token()!
  const [thread] = token.split(':')
  // The ChatGPT app lists what Codex saves.
  assert.equal(sent('thread/start')[0].ephemeral, true)
  assert.equal(existsSync(join(home, thread)), false)

  const last = () => sent('turn/start').at(-1)!
  const history = [row('Buy a blue lamp')]
  const next = go('hello', { resume: token, instructions: 'You are Otto, and brief.', history, missed: 'Someone else said hi' })
  await next.run.done
  assert.match(JSON.stringify(last().additionalContext), /replace every earlier version.*and brief/)
  // The open thread knows the chat, except for what it missed.
  assert.deepEqual((last().input as { text: string }[]).map((part) => part.text), ['Someone else said hi', 'hello'])
  // Back to the first text: Codex must hear that too.
  const back = go('hello', { resume: next.token(), history })
  await back.run.done
  assert.match(JSON.stringify(last().additionalContext), /You are Otto\./)
  assert.equal((last().input as unknown[]).length, 1)
  assert.equal(sent('thread/start').length, 1)
  // Other tools need a thread of their own.
  const changed = go('hello', { resume: back.token(), tools: [], history })
  await changed.run.done
  assert.equal(sent('thread/start').length, 2)
  assert.match(JSON.stringify(last().input), /Buy a blue lamp/)
  await driver.close()

  // A new process, as after HQ was closed.
  const later = setup()
  const again = later.go('hello', { resume: token, history, missed: 'Someone else said hi' })
  assert.equal((await again.run.done).reason, 'done')
  assert.equal(later.sent('thread/resume').length, 0)
  assert.equal(later.sent('thread/archive').length, 0)
  const heard = JSON.stringify(later.sent('turn/start')[0].input)
  assert.match(heard, /Buy a blue lamp/)
  // The copy has it already.
  assert.doesNotMatch(heard, /Someone else/)
  assert.notEqual(again.token()!.split(':')[0], thread)
  await later.driver.close()
})
test('chats that an earlier HQ let Codex save are put away, and go on in HQ', async () => {
  const { driver, go, sent, home } = setup()
  writeFileSync(join(home, 'thread-old'), '')
  const old = go('hello', { resume: 'thread-old:a:b', history: [row('Buy a blue lamp')] })
  await old.run.done
  assert.deepEqual(sent('thread/archive'), [{ threadId: 'thread-old' }])
  assert.match(JSON.stringify(sent('turn/start')[0].input), /Buy a blue lamp/)
  // One that is gone already counts as done. Threads that were never saved are left alone.
  assert.deepEqual(await driver.tidy!(['thread-old:a:b:1', 'thread-lost:a:b', old.token()!]), ['thread-old:a:b:1', 'thread-lost:a:b'])
  assert.equal(sent('thread/archive').length, 3)
  await driver.close()
  // Nothing to put away starts nothing.
  const idle = setup()
  assert.deepEqual(await idle.driver.tidy!([old.token()!]), [])
  assert.deepEqual(idle.lines(), [])
  await idle.driver.close()
})

test('a command shows exactly what will run, and a no is heard', async () => {
  const { driver, go, lines, folder } = setup()
  const yes = go('command', { answer: 'session' })
  assert.equal((await yes.run.done).reason, 'done')
  assert.deepEqual(yes.asks, [{
    kind: 'command', title: 'Run a command', detail: 'make lamp\n\nIn ' + folder, command: 'make lamp', cwd: folder, remember: `command:${folder}\nmake lamp`,
  }])
  const id = yes.events.flatMap((event) => (event.type === 'toolStart' ? [event.id] : []))[0]
  assert.deepEqual(yes.events.filter((event) => event.type.startsWith('tool')), [
    { type: 'toolStart', id, name: 'run_command', input: { command: 'make lamp', cwd: folder } },
    { type: 'toolProgress', id, text: 'on' },
    { type: 'toolProgress', id, text: 'one' },
    { type: 'toolEnd', id, ok: true, output: 'one', ms: 5 },
  ])
  assert.equal(yes.text(), 'Done.')
  const no = go('command again', { sid: 'chat-2', answer: 'deny' })
  await no.run.done
  assert.equal(no.asks[0].title, 'Run a command outside its folder limits')
  assert.equal(no.asks[0].remember, undefined)
  assert.ok(no.events.some((event) => event.type === 'toolEnd' && !event.ok && /not allowed/.test(event.output)))
  // With access to its folder, the Bot can change what a command runs, so its answer is never kept.
  const free = go('command', { sid: 'chat-3', access: 'folder', answer: 'deny' })
  await free.run.done
  assert.equal(free.asks[0].remember, undefined)
  // HQ keeps the answer for the chat. Codex only ever hears yes for this one.
  assert.deepEqual(lines().filter((line) => line.decision).map((line) => line.decision), ['accept', 'decline', 'decline'])
  await driver.close()
})

test('an edit shows its whole change, and one nobody saw is refused', async () => {
  const { driver, go, lines, folder } = setup()
  const one = go('patch')
  await one.run.done
  assert.deepEqual(one.asks, [{ kind: 'files', title: 'Create a file', detail: `Create ${join(folder, 'a.txt')}\n\nlamp`, remember: 'file:' + join(folder, 'a.txt') }])
  const two = go('patch two', { sid: '2' })
  await two.run.done
  assert.equal(two.asks[0].title, 'Change 2 files')
  assert.equal(two.asks[0].remember, undefined)
  const unseen = go('patch unseen', { sid: '3' })
  await unseen.run.done
  assert.deepEqual(unseen.asks, [])
  // With access to its folder, an edit inside it needs no question and one outside does.
  const inside = go('patch', { sid: '4', access: 'folder' })
  await inside.run.done
  assert.deepEqual(inside.asks, [])
  const outside = go('patch out', { sid: '5', access: 'folder', answer: 'deny' })
  await outside.run.done
  assert.equal(outside.asks.length, 1)
  assert.deepEqual(lines().filter((line) => line.decision).map((line) => line.decision), ['accept', 'accept', 'decline', 'accept', 'decline'])
  await driver.close()
})

test('only the skills a Bot has in HQ are read, and none is changed without a question', async () => {
  const { driver, go, sent, folder, home } = setup()
  const skills = { root: join(folder, '..', 'out.txt'), folders: [home] }
  await go('hello', { access: 'folder', skills }).run.done
  const config = sent('thread/start')[0].config as Fields
  assert.deepEqual(sent('skills/list'), [{ cwds: [folder], forceReload: true }])
  // The person's own skills, the ones Codex brings and the project's all stay out.
  assert.deepEqual(config.skills, {
    include_instructions: false, bundled: { enabled: false }, config: [{ name: 'builtin', enabled: false }, { name: 'their-own', enabled: false }],
  })
  assert.equal((((config.permissions as Fields)['hq-bot'] as Fields).filesystem as Fields)[home], 'read')
  const note = 'Every Bot that has this skill follows what it says from now on.'
  for (const access of ['ask', 'folder', 'full'] as const) {
    const change = go('patch out', { sid: access, access, skills, answer: 'deny' })
    await change.run.done
    assert.deepEqual(change.asks.map((ask) => [ask.always, ask.remember, ask.note]), [[true, undefined, note]], access)
  }
  // More access for a whole reply would allow changes nobody sees.
  const wide = go('access ' + join(folder, '..'), { sid: 'wide', skills })
  await wide.run.done
  assert.deepEqual(wide.asks, [])
  for (const place of [
    { type: 'glob_pattern', pattern: join(folder, '..') + '/**' }, { type: 'glob_pattern', pattern: skills.root.slice(0, -2) + '*' },
    { type: 'special', value: { kind: 'root' } }, { type: 'special', value: { kind: 'unknown', path: 'later' } },
  ]) {
    const hidden = go('access ' + JSON.stringify(place), { sid: 'hidden', skills })
    await hidden.run.done
    assert.deepEqual(hidden.asks, [], JSON.stringify(place))
  }
  const temporary = go('access ' + JSON.stringify({ type: 'special', value: { kind: 'tmpdir' } }), { sid: 'temporary', skills })
  await temporary.run.done
  assert.equal(temporary.asks.length, 1)
  const other = go('access /data', { sid: 'other', skills })
  await other.run.done
  assert.equal(other.asks.length, 1)
  await driver.close()
  // An older Codex has no such list.
  const old = setup('noskills')
  assert.equal((await old.go('hello').run.done).reason, 'done')
  await old.driver.close()
})

test('more access, questions, HQ’s tools and unknown requests are all answered', async () => {
  const { driver, go, lines } = setup()
  const access = go('access')
  await access.run.done
  assert.equal(access.asks[0].detail, 'Use the internet\nRead /data\n\nThe Bot says: To look')
  const question = go('question', { sid: '2', answers: { color: ['Red'] } })
  await question.run.done
  assert.deepEqual(question.questions, [{ id: 'color', header: 'Color', question: 'Which color?', options: [{ label: 'Red', description: 'Warm' }] }])
  const tool = go('tool', { sid: '3' })
  await tool.run.done
  assert.ok(tool.events.some((event) => event.type === 'toolEnd' && event.ok && event.output === 'Saved Likes tea'))
  const strange = go('strange', { sid: '4' })
  assert.equal((await strange.run.done).reason, 'done')
  assert.equal(strange.text(), 'Still here.')
  assert.deepEqual(lines().filter((line) => line.answer).map((line) => line.answer), [
    { permissions: { network: { enabled: true }, fileSystem: { read: ['/data'], write: null } }, scope: 'turn' },
    { answers: { color: { answers: ['Red'] } } },
    { contentItems: [{ type: 'inputText', text: 'Saved Likes tea' }], success: true },
    { error: { code: -32601, message: 'HQ does not support this request.' } },
    { action: 'decline', content: null, _meta: null },
  ])
  await driver.close()
})

test('a message joins the running turn, and is not taken once it is over', async () => {
  const { driver, go } = setup()
  const chat = go('wait')
  assert.equal(await chat.run.steer!({ id: 'and tea', text: 'and tea', files: [] }), true)
  assert.equal((await chat.run.done).reason, 'done')
  assert.match(chat.text(), /Heard: and tea/)
  assert.deepEqual(chat.events.flatMap((event) => (event.type === 'steered' ? event.ids : [])), ['and tea'], 'what follows answers the added message')
  assert.equal(await chat.run.steer!({ id: 'late', text: 'late', files: [] }), false)
  await driver.close()
})

test('a stop names the right turn and ends only this reply’s commands', async () => {
  const { driver, go, sent } = setup()
  const chat = go('wait', { on: (event) => event.type === 'text' && chat.control.abort() })
  assert.deepEqual(await chat.run.done, { reason: 'stopped' })
  assert.equal(sent('turn/interrupt').length, 2)
  assert.deepEqual(sent('thread/backgroundTerminals/terminate').map((one) => one.processId), ['7'])
  assert.ok(chat.events.some((event) => event.type === 'toolEnd' && !event.ok))
  // Stopped before it began: nothing is sent.
  const control = new AbortController()
  control.abort()
  const before = sent('turn/start').length
  assert.deepEqual(await go('hello', { signal: control.signal }).run.done, { reason: 'stopped' })
  assert.equal(sent('turn/start').length, before)
  await driver.close()
})
test('an open question does not hold up a stop', async () => {
  const { driver, go } = setup()
  const chat = go('command', { answer: () => new Promise(() => {}) })
  await until(() => chat.asks.length)
  chat.control.abort()
  assert.deepEqual(await chat.run.done, { reason: 'stopped' })
  await driver.close()
})
test('a turn that ignores a stop ends with its process, and the next message gets a new one', async () => {
  const { driver, go, lines } = setup('', { limits: { stopMs: 100, graceMs: 200 } })
  const chat = go('stuck', { on: (event) => event.type === 'text' && chat.control.abort() })
  assert.deepEqual(await chat.run.done, { reason: 'stopped' })
  assert.equal((await go('hello', { resume: chat.token() }).run.done).reason, 'done')
  assert.equal(lines().filter((line) => line.start).length, 2)
  await driver.close()
})

test('a crash settles every chat, and the next message starts again', async () => {
  const { driver, go, sent } = setup()
  const other = go('wait', { sid: 'chat-2' })
  await until(() => other.text())
  const crash = go('crash')
  const [a, b] = await Promise.all([crash.run.done, other.run.done])
  assert.ok(a.reason === 'failed' && a.error.clean === false)
  assert.ok(b.reason === 'failed')
  const after = go('hello', { resume: crash.token(), history: [row('Buy a blue lamp')] })
  assert.equal((await after.run.done).reason, 'done')
  assert.equal(sent('thread/start').length, 3)
  assert.match(JSON.stringify(sent('turn/start').at(-1)?.input), /Buy a blue lamp/)
  await driver.close()
})
test('silence ends a reply, but not while a command runs', async () => {
  const { driver, go } = setup('', { limits: { silentMs: 120 } })
  const [quiet, busy] = [go('quiet'), go('wait', { sid: 'chat-2' })]
  const end = await quiet.run.done
  assert.ok(end.reason === 'failed' && end.error.code === 'provider' && end.error.clean)
  assert.equal(await busy.run.steer!({ id: 'done', text: 'done', files: [] }), true)
  assert.equal((await busy.run.done).reason, 'done')
  await driver.close()
})
test('an unused process goes, and closing leaves none behind', async () => {
  const { driver, go, lines } = setup('', { limits: { idleMs: 60 } })
  await go('hello').run.done
  const pid = lines()[0].pid as number
  await until(() => !alive(pid))
  assert.equal((await go('hello').run.done).reason, 'done')
  const chat = go('wait')
  await until(() => chat.text())
  await driver.close()
  assert.equal((await chat.run.done).reason === 'done', false)
  assert.equal(alive(lines().filter((line) => line.pid).at(-1)!.pid as number), false)
  const late = await go('hello').run.done
  assert.equal(late.reason, 'failed')
})

test('failures are one plain sentence each', async () => {
  const { driver, go } = setup('', { now: () => 1000 })
  const limit = await go('limit').run.done
  assert.ok(limit.reason === 'failed' && limit.error.code === 'planLimit' && limit.error.clean)
  assert.match(limit.error.message, /resets .+\.$/)
  assert.doesNotMatch(limit.error.message, /sk-/)
  assert.equal((await go('retry', { sid: '2' }).run.done).reason, 'done')
  await driver.close()
  const code = (codexErrorInfo: unknown, message = '') => codexFailure({ codexErrorInfo, message }).code
  assert.equal(code('unauthorized'), 'signIn')
  assert.equal(code({ httpConnectionFailed: { httpStatusCode: null } }), 'offline')
  assert.equal(code({ responseTooManyFailedAttempts: { httpStatusCode: 503 } }), 'provider')
  assert.equal(code({ responseTooManyFailedAttempts: { httpStatusCode: 429 } }), 'rateLimit')
  assert.equal(code('modelNotFound'), 'badModel')
  assert.equal(code('projectSpendLimitExceeded'), 'billing')
  assert.equal(code('contextWindowExceeded'), 'context')
  assert.equal(code('cyberPolicy'), 'refused')
  assert.equal(code('somethingNew'), 'unknown')
  assert.equal(codexFailure({ message: 'Missing environment variable: `MY_GATEWAY_KEY`.' }).message,
    'Your Codex settings need MY_GATEWAY_KEY, which isn’t set in your shell. Set it there, then check Codex again.')
  assert.equal(codexFailure(undefined).code, 'unknown')
})

test('a request nobody answered is not told as the person’s no', async () => {
  const { driver, go, lines, sent } = setup()
  const chat = go('command', { answer: 'expired' })
  assert.equal((await chat.run.done).reason, 'done')
  assert.deepEqual(lines().filter((line) => line.decision).map((line) => line.decision), ['decline'])
  const [{ input }] = sent('turn/steer') as { input: { text: string }[] }[]
  assert.match(input[0].text, /^\[From HQ, not from the person\] Nobody answered this request within 30 minutes[\s\S]*make lamp/)
  assert.ok(chat.events.some((event) => event.type === 'toolEnd' && !event.ok && /Nobody answered/.test(event.output)))
  assert.ok(!chat.events.some((event) => event.type === 'steered'), 'it is not a message of the person')
  const past = go('command', { sid: 'chat-2', answer: 'wrote' })
  await past.run.done
  assert.deepEqual(lines().filter((line) => line.decision).map((line) => line.decision), ['decline', 'decline'])
  assert.ok(past.events.some((event) => event.type === 'toolEnd' && !event.ok && /does not allow this request/.test(event.output)))
  const question = go('question', { sid: '2', guard: { access: 'ask', approve: async () => 'deny', question: async () => 'expired' } })
  await question.run.done
  assert.match(JSON.stringify(lines().findLast((line) => line.answer)), /From HQ[^"]*Nobody answered/)
  await driver.close()
})

// Set HQ_REAL_CODEX to a Codex program. It talks to a stand-in for the service here, with a made-up key and home folder.
const real = process.env.HQ_REAL_CODEX
test('the real Codex tells its model about none of its own skills', { skip: !real, timeout: 60_000 }, async () => {
  const base = temp()
  const own = join(base, 'codex'), home = join(base, 'home'), folder = join(base, 'bot')
  for (const [dir, name] of [[join(own, 'skills'), 'one'], [join(home, '.agents', 'skills'), 'two'], [join(folder, '.agents', 'skills'), 'three'], [join(folder, '.codex', 'skills'), 'four']]) {
    mkdirSync(join(dir, name), { recursive: true })
    writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: LISTED-${name}\n---\nLOADED-${name}\n`)
  }
  const seen: string[] = []
  let states = 0
  const service = createServer((request, reply) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', () => {
      if (!request.url!.includes('/responses')) return void reply.writeHead(404).end('{}')
      seen.push(body)
      reply.writeHead(200, { 'content-type': 'text/event-stream' })
      const item = { type: 'message', role: 'assistant', id: 'm1', content: [{ type: 'output_text', text: 'Hi' }] }
      for (const event of [
        { type: 'response.created', response: { id: 'r1' } }, { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'r1', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ]) reply.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      reply.end()
    })
  })
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done))
  const { port } = service.address() as { port: number }
  const settings = `model_provider = "fake"\nmodel = "sample"\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nenv_key = "FAKE_KEY"\n`
  writeFileSync(join(own, 'config.toml'), settings)
  const { driver, go } = setup('', {
    home, platform: process.platform,
    find: async () => ({ file: real!, args: [], env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: own, FAKE_KEY: 'made-up' } }),
  })
  try {
    // A name in a message loads a skill as well, even one that no list mentions.
    assert.deepEqual(await go('Use $one $two $three $four', { access: 'folder', folder, model: 'sample', instructions: 'You are Otto. - meals: Plans meals.' }).run.done, { reason: 'done' })
    assert.ok(seen.length && seen.join().includes('Plans meals.'))
    assert.deepEqual(seen.join().match(/(?:LISTED|LOADED)-\w+|skills_instructions/g), null)
    assert.equal(readFileSync(join(own, 'config.toml'), 'utf8'), settings)
    // Nothing is left for the ChatGPT app to list, which reads the same folder.
    await driver.close()
    const left = readdirSync(own, { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
    assert.deepEqual(left.filter((one) => /rollout|session_index|history/.test(one.name)).map((one) => one.name), [])
    for (const one of left.filter((file) => /^state.*\.sqlite$/.test(file.name))) {
      const db = new DatabaseSync(join(one.parentPath, one.name), { readOnly: true })
      assert.equal(db.prepare('SELECT count(*) AS n FROM threads').get()!.n, 0)
      db.close()
    }
    states = left.filter((file) => /^state.*\.sqlite$/.test(file.name)).length
    assert.ok(states)
  } finally {
    await driver.close()
    service.closeAllConnections()
    service.close()
  }
})
test('the real Codex takes messages, files and a no in the middle of a reply', { skip: !real, timeout: 60_000 }, async () => {
  const base = temp()
  const own = join(base, 'codex'), home = join(base, 'home'), folder = join(base, 'bot')
  for (const dir of [own, home, folder]) mkdirSync(dir, { recursive: true })
  type Item = Record<string, unknown>
  const say = (text: string, id: string): Item => ({ type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text }] })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the body of a Responses request
  const seen: any[] = []
  let answers: ((out: (item: Item) => void) => Promise<void>)[] = []
  const service = createServer((request, reply) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', async () => {
      if (!request.url!.includes('/responses')) return void reply.writeHead(404).end('{}')
      // Codex may ask between the two messages below, and drops that request for a new one when the second arrives.
      if (body.includes('Also the beans') && !body.includes('Look at these')) return void reply.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders()
      seen.push(JSON.parse(body))
      reply.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (event: Item) => reply.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      send({ type: 'response.created', response: { id: 'r' + seen.length } })
      let output_index = -1
      const out = (item: Item) => {
        output_index++
        if (item.type === 'message') {
          send({ type: 'response.output_item.added', output_index, item: { ...item, content: [] } })
          send({ type: 'response.output_text.delta', item_id: item.id, output_index, content_index: 0, delta: (item.content as { text: string }[])[0].text })
        }
        send({ type: 'response.output_item.done', output_index, item })
      }
      await (answers.shift() ?? (async (then) => then(say('Nothing planned.', 'mx'))))(out)
      send({ type: 'response.completed', response: { id: 'r' + seen.length, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })
      reply.end()
    })
  })
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done))
  const { port } = service.address() as { port: number }
  writeFileSync(join(own, 'config.toml'), `model_provider = "fake"\nmodel = "sample"\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nenv_key = "FAKE_KEY"\n`)
  const { driver, go } = setup('', {
    home, platform: process.platform,
    find: async () => ({ file: real!, args: [], env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: own, FAKE_KEY: 'made-up' } }),
  })
  // A small green square.
  const picture = join(folder, 'square.png'), note = join(folder, 'plan.txt')
  writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mNQWOBAU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAPfgAD064+oIAAAAAElFTkSuQmCC', 'base64'))
  writeFileSync(note, 'Peas first')
  const file = (path: string, image: boolean) => ({ name: path.split('/').at(-1)!, path, mime: image ? 'image/png' : 'text/plain', size: 10, image })
  try {
    const took: boolean[] = []
    answers = [
      async (out) => {
        out(say('Let me see.', 'm1'))
        await until(() => chat.text())
        took.push(await chat.run.steer!({ id: 'words', text: 'Also the beans', files: [] }))
        took.push(await chat.run.steer!({ id: 'files', text: 'Look at these', files: [file(picture, true), file(note, false)] }))
      },
      async (out) => out({ type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: JSON.stringify({ cmd: 'touch made.txt' }) }),
      async (out) => out(say('Understood.', 'm2')),
    ]
    const chat: ReturnType<typeof go> = go('Go', { folder, model: 'sample', answer: async () => {
      took.push(await chat.run.steer!({ id: 'instead', text: 'Yes, but wait', files: [] }))
      return 'wrote'
    } })
    assert.deepEqual(await chat.run.done, { reason: 'done' })
    assert.deepEqual(chat.events.flatMap((event) => (event.type === 'steered' ? event.ids : event.type === 'text' ? [event.delta] : event.type === 'toolStart' ? ['tool'] : [])), ['Let me see.', 'words', 'files', 'tool', 'instead', 'Understood.'])
    const heard = JSON.stringify(seen.at(-1).input)
    for (const words of ['Also the beans', 'Look at these', 'Yes, but wait', 'plan.txt']) assert.equal(heard.split(words).length, 2, words)
    assert.match(heard, /"input_image","image_url":"data:image\/png;base64,iVBOR/)
    assert.match(heard, /From HQ, not from the person[^"]*does not allow this request/)
    assert.deepEqual(took, [true, true, true])
    assert.ok(!existsSync(join(folder, 'made.txt')))
  } finally {
    await driver.close()
    service.closeAllConnections()
    service.close()
  }
})

test('text-only specialist has no dynamic tools or web search in its fresh Codex thread', async t => {
  const mac = setup()
  t.after(() => mac.driver.close())
  assert.deepEqual(await mac.go('hello', { textOnly: true, tools: [] }).run.done, { reason: 'done' })
  const start = mac.sent('thread/start')[0]
  assert.deepEqual(start.dynamicTools, [])
  assert.equal(start.ephemeral, true)
  const config = start.config as Fields
  assert.equal(config.web_search, 'disabled')
  assert.equal((config.features as Fields).shell_tool, false)
  assert.equal((config.features as Fields).multi_agent, false)
})
