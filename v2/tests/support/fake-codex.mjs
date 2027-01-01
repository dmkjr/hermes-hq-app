#!/usr/bin/env node
// Stands in for `codex app-server`: the same lines, taken from version 0.180 with made-up content, and no model.
// The words of a message choose what happens. FAKE_CODEX_LOG gets every line HQ sends. FAKE_CODEX_MODE changes the start.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'

const { FAKE_CODEX_LOG: log, FAKE_CODEX_MODE: mode = '', FAKE_CODEX_HOME: home } = process.env
const note = (value) => log && appendFileSync(log, JSON.stringify(value) + '\n')
note({ start: process.argv.slice(2), pid: process.pid, key: process.env.FAKE_KEY })
if (mode === 'old') {
  process.stderr.write("error: unrecognized subcommand 'app-server'\n")
  process.exit(2)
}
if (mode === 'broken') {
  process.stderr.write('panic: token=abcdefghijklmnop\n')
  process.exit(1)
}

const write = (value) => process.stdout.write(JSON.stringify(value) + '\n')
const tell = (method, params) => write({ method, params, emittedAtMs: 1 })
const loaded = new Map()
const waiting = new Map()
let asks = 0
let turns = 0
let ready = false
const ask = (method, params) => new Promise((done) => {
  const id = asks++
  waiting.set(id, done)
  write({ method, id, params })
})
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const file = (thread) => join(home, thread)

function play(thread, turn, text) {
  const at = { threadId: thread, turnId: turn }
  const state = loaded.get(thread)
  const item = (step, value) => tell('item/' + step, { item: value, ...at })
  let totals = state.totals
  const usage = (input, output) => {
    totals = state.totals = { input: totals.input + input, output: totals.output + output }
    const part = (i, o) => ({ totalTokens: i + o, inputTokens: i, cachedInputTokens: 0, outputTokens: o, reasoningOutputTokens: 0 })
    tell('thread/tokenUsage/updated', { ...at, tokenUsage: { total: part(totals.input, totals.output), last: part(input, output), modelContextWindow: 1000 } })
  }
  const say = (id, words, whole = words.join('')) => {
    item('started', { type: 'agentMessage', id, text: '' })
    for (const delta of words) tell('item/agentMessage/delta', { ...at, itemId: id, delta })
    item('completed', { type: 'agentMessage', id, text: whole })
  }
  const end = (status = 'completed', error = null, items = []) => {
    if (state.turn !== turn) return
    state.turn = undefined
    tell('turn/completed', { threadId: thread, turn: { id: turn, items, status, error } })
  }
  const command = { type: 'commandExecution', id: 'cmd-' + turn, command: 'make lamp', cwd: state.cwd, processId: '7', status: 'inProgress', aggregatedOutput: null, exitCode: null }
  const plans = {
    hello: () => {
      tell('item/reasoning/summaryTextDelta', { ...at, itemId: 'r1', summaryIndex: 0, delta: 'Thinking.' })
      say('m1', ['Hel', 'lo.'])
      say('m2', ['Second'], 'Second one.')
      usage(100, 10)
      end()
    },
    rewrite: () => { say('m1', ['Draft'], 'Final'); end() },
    whole: () => end('completed', null, [{ type: 'agentMessage', id: 'only', text: 'Only here.' }]),
    empty: () => end(),
    command: async () => {
      say('m1', ['Looking.'])
      item('started', command)
      const { decision } = await ask('item/commandExecution/requestApproval', {
        kind: 'command', ...at, itemId: command.id, command: command.command, cwd: state.cwd, reason: null,
        availableDecisions: ['accept', 'cancel'], ...(text.includes('again') ? { approvalId: 'sandbox-retry:1', reason: 'command failed; retry without sandbox?' } : {}),
      })
      note({ decision })
      if (decision === 'accept') {
        tell('item/commandExecution/outputDelta', { ...at, itemId: command.id, delta: 'on' })
        tell('item/commandExecution/outputDelta', { ...at, itemId: command.id, delta: 'e' })
      }
      item('completed', decision === 'accept'
        ? { ...command, status: 'completed', aggregatedOutput: 'one', exitCode: 0, durationMs: 5 } : { ...command, status: 'declined' })
      say('m2', ['Done.'])
      end()
    },
    patch: async () => {
      const id = 'patch-' + turn
      const names = text.includes('two') ? ['a.txt', 'b.txt'] : text.includes('out') ? ['../out.txt'] : ['a.txt']
      if (!text.includes('unseen'))
        item('started', { type: 'fileChange', id, status: 'inProgress', changes: names.map((name) => ({ path: join(state.cwd, name), kind: { type: 'add' }, diff: 'lamp\n' })) })
      const { decision } = await ask('item/fileChange/requestApproval', { ...at, itemId: id, reason: null, grantRoot: null })
      note({ decision })
      say('m1', ['Ok.'])
      end()
    },
    access: async () => {
      note({ answer: await ask('item/permissions/requestApproval', { ...at, itemId: 'p', cwd: state.cwd, reason: 'To look', permissions: { network: { enabled: true }, fileSystem: { read: ['/data'], write: text.split(' ')[1]?.startsWith('/') ? [text.split(' ')[1]] : null, ...(text.split(' ')[1]?.startsWith('{') ? { entries: [{ access: 'write', path: JSON.parse(text.split(' ')[1]) }] } : {}) } } }) })
      say('m1', ['Ok.'])
      end()
    },
    question: async () => {
      note({ answer: await ask('item/tool/requestUserInput', { ...at, itemId: 'q', isBlocking: true, autoResolutionMs: null, questions: [
        { id: 'color', header: 'Color', question: 'Which color?', isOther: true, isSecret: false, options: [{ label: 'Red', description: 'Warm' }] },
        { id: 'pin', header: 'Pin', question: 'Your secret?', isOther: false, isSecret: true, options: null },
      ] }) })
      say('m1', ['Ok.'])
      end()
    },
    tool: async () => {
      const call = { type: 'dynamicToolCall', id: 'call-1', namespace: null, tool: 'remember', arguments: { note: 'Likes tea' }, status: 'inProgress', contentItems: null, success: null }
      item('started', call)
      const answer = await ask('item/tool/call', { ...at, callId: 'call-1', namespace: null, tool: 'remember', arguments: call.arguments })
      note({ answer })
      item('completed', { ...call, status: 'completed', ...answer })
      say('m1', ['Saved.'])
      end()
    },
    /** `use {"tool":…,"arguments":…}` calls that tool. */
    use: async () => {
      const wanted = JSON.parse(text.slice(4))
      note({ environment: process.env })
      const call = { type: 'dynamicToolCall', id: 'call-' + turn, namespace: null, ...wanted, status: 'inProgress', contentItems: null, success: null }
      item('started', call)
      const answer = await ask('item/tool/call', { ...at, callId: call.id, namespace: null, ...wanted })
      note({ answer })
      item('completed', { ...call, status: 'completed', ...answer })
      say('m1', ['Used.'])
      end()
    },
    strange: async () => {
      item('started', { type: 'somethingNew', id: 'x' })
      tell('something/new', at)
      process.stdout.write('not json\n')
      note({ answer: await ask('attestation/generate', {}) })
      note({ answer: await ask('mcpServer/elicitation/request', { ...at, serverName: 'x', mode: 'form', message: 'hi' }) })
      say('m1', ['Still here.'])
      end()
    },
    wait: () => {
      item('started', command)
      state.terminals = [{ itemId: command.id, processId: '7' }, { itemId: 'older', processId: '3' }]
      tell('item/agentMessage/delta', { ...at, itemId: 'm1', delta: 'Working' })
    },
    stuck: () => { state.stuck = true; say('m1', ['Working']) },
    quiet: () => {},
    crash: () => { say('m1', ['Half']); process.stdout.write('', () => process.exit(9)) },
    limit: () => {
      tell('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, resetsAt: 7200 }, secondary: null } })
      end('failed', { message: 'secret sk-abcdefghijklmnop', codexErrorInfo: 'usageLimitExceeded' })
    },
    retry: () => {
      tell('error', { ...at, willRetry: true, error: { message: 'x', codexErrorInfo: 'other' } })
      say('m1', ['After a retry.'])
      end()
    },
  }
  void (plans[text.split(' ')[0]] ?? plans.hello)()
}

const methods = {
  'account/read': () => mode === 'signedOut' && !existsSync(join(home, 'signed-in'))
    ? { account: null, requiresOpenaiAuth: true }
    : { account: { type: 'chatgpt', email: 'otto@example.com', planType: 'plus' }, requiresOpenaiAuth: true },
  'model/list': ({ cursor }) => cursor
    ? { data: [{ id: 'lamp-mini', model: 'lamp-mini', displayName: 'Lamp Mini', hidden: false, inputModalities: ['text'], supportedReasoningEfforts: [], isDefault: false }], nextCursor: null }
    : { data: [
        { id: 'lamp', model: 'lamp', displayName: 'Lamp', hidden: false, inputModalities: ['text', 'image'], supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'brand-new' }], isDefault: true },
        { id: 'old', model: 'old', displayName: 'Old', hidden: true },
      ], nextCursor: '1' },
  'config/read': () => ({ config: { mcp_servers: { demo: { command: 'x', env: { KEY: 'private' } }, 'we.ird': {} } } }),
  'skills/list': ({ cwds }) => {
    if (mode === 'noskills') throw Error('Method not found')
    return { data: [{ cwd: cwds[0], skills: [{ name: 'their-own', path: '/x/SKILL.md', scope: 'user', enabled: true }, { name: 'builtin', scope: 'system', enabled: true }, { name: 'their-own', scope: 'repo' }], errors: [] }] }
  },
  'thread/archive': ({ threadId }) => {
    if (!existsSync(file(threadId))) throw Error('no rollout found for thread id ' + threadId)
    return {}
  },
  'thread/start': ({ cwd, permissions, ephemeral }) => {
    const id = 'thread-' + process.pid + '-' + (loaded.size + 1)
    loaded.set(id, { cwd, ephemeral, totals: { input: 0, output: 0 } })
    setTimeout(() => tell('thread/started', { thread: { id } }))
    // An older version ignores a setting it does not know.
    return { thread: { id }, model: 'lamp', ...(permissions && mode !== 'unheld' ? { activePermissionProfile: { id: permissions, extends: null } } : {}) }
  },
  'thread/resume': ({ threadId, cwd, permissions }) => {
    if (!existsSync(file(threadId)) && !loaded.has(threadId)) throw Error('no rollout found for thread id ' + threadId)
    loaded.set(threadId, { cwd, totals: { input: 500, output: 50 } })
    // What the last turn used, said again.
    tell('thread/tokenUsage/updated', { threadId, turnId: 'before', tokenUsage: { total: { inputTokens: 500, outputTokens: 50 }, last: { inputTokens: 500, outputTokens: 50, totalTokens: 550 } } })
    return { thread: { id: threadId }, ...(permissions ? { activePermissionProfile: { id: permissions, extends: null } } : {}) }
  },
  'turn/start': ({ threadId, input }) => {
    const state = loaded.get(threadId)
    if (!state) throw Error('thread not found: ' + threadId)
    // The ChatGPT app lists every thread that is saved.
    if (!state.ephemeral) writeFileSync(file(threadId), '')
    const turn = (state.turn = 'turn-' + ++turns)
    const text = input.at(-1).text ?? ''
    // The start is told before the request is answered.
    tell('turn/started', { threadId, turn: { id: turn, items: [], status: 'inProgress' } })
    setTimeout(() => play(threadId, turn, text), 5)
    return { turn: { id: turn, status: 'inProgress' } }
  },
  'turn/steer': ({ threadId, expectedTurnId, input }) => {
    const state = loaded.get(threadId)
    if (!state?.turn) throw Error('no active turn to steer')
    if (state.turn !== expectedTurnId) throw Error(`expected active turn id \`${expectedTurnId}\` but found \`${state.turn}\``)
    const { turn } = state
    state.turn = undefined
    const go = () => {
      // A turn never ends while a request of its own is open.
      if (waiting.size) return void setTimeout(go, 5)
      tell('item/agentMessage/delta', { threadId, turnId: turn, itemId: 'm9', delta: 'Heard: ' + input[0].text })
      tell('turn/completed', { threadId, turn: { id: turn, items: [], status: 'completed', error: null } })
    }
    setTimeout(go, 5)
    return { turnId: turn }
  },
  'turn/interrupt': ({ threadId, turnId }) => {
    const state = loaded.get(threadId)
    if (state.stuck) return {}
    if (!state.refused) {
      // Codex can name another turn once.
      state.refused = true
      throw Error(`expected active turn id \`${turnId}\` but found \`${state.turn}\``)
    }
    const { turn } = state
    state.turn = undefined
    setTimeout(() => tell('turn/completed', { threadId, turn: { id: turn, items: [], status: 'interrupted', error: null } }), 5)
    return {}
  },
  'thread/backgroundTerminals/list': ({ threadId }) => ({ data: loaded.get(threadId)?.terminals ?? [], nextCursor: null }),
  'thread/backgroundTerminals/terminate': () => ({ terminated: true }),
  'thread/backgroundTerminals/clean': () => ({}),
  'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
}

if (home) mkdirSync(home, { recursive: true })
if (mode === 'child') {
  // A helper that keeps the output open after its parent is gone.
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: ['ignore', 'inherit', 'inherit'] })
  note({ child: child.pid })
}
if (mode === 'stubborn') process.on('SIGTERM', () => note({ signal: 'SIGTERM' }))
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  note(message)
  if (!message.method) {
    const done = waiting.get(message.id)
    waiting.delete(message.id)
    tell('serverRequest/resolved', { requestId: message.id })
    return done?.(message.result ?? { error: message.error })
  }
  if (message.id === undefined) return
  if (message.method === 'initialize') {
    ready = true
    return write({ id: message.id, result: { userAgent: 'hq/0.180.0 (Test 1.0; x86) unknown (hq; 0)', codexHome: home } })
  }
  if (!ready) return write({ id: message.id, error: { code: -32600, message: 'Not initialized' } })
  try {
    if (!methods[message.method]) throw Error('Invalid request: unknown variant `' + message.method + '`')
    // Notices written by a method come before its answer, as they do in Codex.
    const result = methods[message.method](message.params)
    write({ id: message.id, result })
  } catch (error) {
    write({ id: message.id, error: { code: -32600, message: error.message } })
  }
}).on('close', async () => {
  if (mode === 'stubborn') return setInterval(() => {}, 1000)
  if (mode === 'child') await wait(5)
  process.exit(0)
})
