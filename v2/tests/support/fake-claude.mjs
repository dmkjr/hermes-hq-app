// Stands in for the Claude Code program: the same lines of JSON as 2.1.358, and no model. The words of a message pick
// what it does. FAKE_DIR holds what it was started with and which sessions it knows.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const dir = process.env.FAKE_DIR
const mode = process.env.FAKE_MODE ?? ''
const log = (value) => appendFileSync(join(dir, 'log.jsonl'), JSON.stringify(value) + '\n')
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)

if (args[0] === '--version') {
  console.log('2.1.358 (Claude Code)')
} else if (args[0] === '--help') {
  const flags = [
    '--safe-mode', '--strict-mcp-config', '--setting-sources', '--settings', '--permission-mode', '--include-partial-messages',
    '--tools', '--no-session-persistence', '--session-id', '--disable-slash-commands', '--no-chrome',
  ]
  console.log(flags.filter((flag) => mode !== 'old' || flag !== '--safe-mode').join('\n'))
} else if (args[0] === 'auth') {
  const auth = process.env.FAKE_AUTH ?? '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max","email":"otto@example.com"}'
  console.log(auth)
  process.exitCode = JSON.parse(auth).loggedIn ? 0 : 1
} else chat()

function chat() {
  const resume = after('--resume')
  const session = resume ?? after('--session-id') ?? 'none'
  const saved = join(dir, session + '.session')
  log({ start: { args, cwd: process.cwd(), pid: process.pid, resume } })
  if (process.env.FAKE_TELL) log({ environment: process.env })
  const send = (value) => process.stdout.write(JSON.stringify({ session_id: session, ...value }) + '\n')
  if (resume && !existsSync(saved)) {
    send({
      type: 'result', subtype: 'error_during_execution', is_error: true, startup_failure_reason: 'resume_target_not_found',
      errors: ['No conversation found with session ID: ' + resume],
    })
    process.exitCode = 1
    return
  }

  let next = 0
  const waiting = new Map()
  const ask = (request) =>
    new Promise((done) => {
      const request_id = 'fake-' + ++next
      waiting.set(request_id, done)
      send({ type: 'control_request', request_id, request })
    })
  let cost = resume ? 1 : 0
  let steps = 0
  let stop
  const usage = { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 20 }
  const event = (value, parent = null) => send({ type: 'stream_event', event: value, parent_tool_use_id: parent })
  const assistant = (id, part, parent = null) =>
    send({ type: 'assistant', message: { id, model: 'claude-fake', content: [part], usage }, parent_tool_use_id: parent })
  /** Pieces first, then the whole text once more. */
  const speak = (text, final = text) => {
    const id = 'msg_' + ++steps
    event({ type: 'message_start', message: { id } })
    for (const piece of text.match(/.{1,5}/gs) ?? []) event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } })
    if (final !== null) assistant(id, { type: 'text', text: final })
  }
  const use = async (name, input, { parent = null, more = {}, hooked = true } = {}) => {
    const id = 'toolu_' + ++next
    assistant('msg_' + ++steps, { type: 'tool_use', id, name, input }, parent)
    const verdict = hooked
      ? (await ask({
          subtype: 'hook_callback', callback_id: 'hq-before-tool', tool_use_id: id,
          input: {
            hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id, cwd: process.cwd(),
            transcript_path: join(dir, 'projects', session + '.jsonl'),
          },
        }))?.hookSpecificOutput ?? {}
      : { permissionDecision: 'ask' }
    log({ hook: { name, ...verdict } })
    let answer = { behavior: verdict.permissionDecision === 'deny' ? 'deny' : 'allow', message: verdict.permissionDecisionReason }
    if (verdict.permissionDecision === 'ask' || more.decision_reason_type)
      answer = await ask({ subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id, ...more })
    log({ answer })
    const ok = answer?.behavior === 'allow'
    let output = ok ? 'ran ' + JSON.stringify(answer.updatedInput ?? input) : (answer?.message ?? 'no')
    if (ok && name.startsWith('mcp__hq__')) {
      const reply = await ask({
        subtype: 'mcp_message', server_name: 'hq',
        message: { jsonrpc: '2.0', id: 77, method: 'tools/call', params: { name: name.slice(9), arguments: input, _meta: { 'claudecode/toolUseId': id } } },
      })
      output = reply.mcp_response.result.content
    }
    send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: !ok }] }, parent_tool_use_id: parent })
    return id
  }
  const result = (more = {}) =>
    send({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', result: '', usage, total_cost_usd: (cost += 0.5), queued_turn_count: queue.length, ...more })
  const failed = (error, text, more = {}) => {
    send({ type: 'assistant', message: { id: 'x', model: '<synthetic>', content: [{ type: 'text', text }] }, parent_tool_use_id: null, error })
    result({ is_error: true, result: text, terminal_reason: 'api_error', ...more })
  }

  const queue = []
  let busy = false
  async function work() {
    if (busy) return
    busy = true
    while (queue.length) await turn(queue.shift())
    busy = false
  }
  async function turn(message) {
    const parts = message.message.content
    const text = parts.at(-2)?.text ?? ''
    log({ message: parts, priority: message.priority })
    if (process.env.FAKE_MODE !== 'older') send({ type: 'command_lifecycle', command_uuid: message.uuid, state: 'started' })
    if (!args.includes('--no-session-persistence')) writeFileSync(saved, '1')
    const stopped = new Promise((done) => (stop = () => done('stopped')))
    const outcome = await Promise.race([stopped, act(text)])
    stop = undefined
    if (outcome === 'stopped') result({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools' })
  }
  async function act(text) {
    const [word, ...rest] = text.split(' ')
    const more = rest.join(' ')
    switch (word) {
      case 'fixed':
        speak('Helo wor', 'Hello world.')
        return result()
      case 'retry':
        speak('Broken off he', null)
        speak('All of it.')
        return result()
      case 'two':
        speak('First.')
        speak('Second.')
        return result()
      case 'run':
        speak('Let me look. ')
        await use('Bash', { command: more, description: 'Look around' })
        speak('Looked.')
        return result()
      case 'use': {
        const { name, input, more: extra, hooked } = JSON.parse(more)
        await use(name, input, { more: extra, hooked })
        speak('Used.')
        return result()
      }
      case 'mute': {
        // The service takes the message and never answers. Its tries are told, and nothing else.
        const again = setInterval(() => send({ type: 'system', subtype: 'api_retry', attempt: 1, error_status: null }), 20)
        await new Promise(() => {})
        return clearInterval(again)
      }
      case 'both':
        await Promise.all([use('Bash', { command: 'one' }), use('Bash', { command: 'two' })])
        speak('Both.')
        return result()
      case 'helper': {
        const id = 'toolu_helper'
        assistant('msg_h', { type: 'tool_use', id, name: 'Agent', input: { prompt: 'x', description: 'y' } })
        event({ type: 'message_start', message: { id: 'sub' } }, id)
        event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'HELPER WORDS' } }, id)
        assistant('sub', { type: 'text', text: 'HELPER WORDS' }, id)
        await use('Bash', { command: 'pwd' }, { parent: id })
        send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Report' }] }] }, parent_tool_use_id: null })
        speak('Main words.')
        return result()
      }
      case 'withdraw': {
        const id = 'fake-withdrawn'
        const answered = new Promise((done) => waiting.set(id, done))
        send({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't' } })
        setTimeout(() => send({ type: 'control_cancel_request', request_id: id }), 30)
        await answered
        speak('Moved on.')
        return result()
      }
      case 'slow':
        speak('Working')
        await new Promise((done) => setTimeout(done, Number(more) || 60_000))
        speak('Finished.')
        return result()
      case 'hang':
        speak('Working')
        stop = () => undefined
        process.on('SIGTERM', () => undefined)
        process.stdin.on('end', () => setInterval(() => undefined, 1000))
        return new Promise(() => undefined)
      case 'die':
        speak('Half')
        process.stderr.write('token sk-secret-abcdefghijkl\n')
        return process.exit(3)
      case 'limit':
        send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Number(more), rateLimitType: 'five_hour' } })
        return failed('rate_limit', "You've hit your limit")
      case 'wait':
        send({ type: 'system', subtype: 'api_retry', attempt: 1, usage_limit: { resets_at: Number(more) } })
        return new Promise(() => undefined)
      case 'busy':
        for (const attempt of [1, 2, 3]) send({ type: 'system', subtype: 'api_retry', attempt, error_status: 529 })
        speak('There.')
        return result()
      case 'fail':
        return failed(...JSON.parse(more))
      case 'refuse':
        return failed('invalid_request', 'safeguards', { stop_reason: 'refusal' })
      case 'spoiled':
        if (resume) return failed('invalid_request', 'thinking blocks changed')
        speak('Fresh start.')
        return result()
      case 'empty':
        return result()
      case 'stray':
        speak('Done.')
        result()
        setTimeout(() => {
          send({ type: 'assistant', message: { id: 'z', model: 'claude-fake', content: [{ type: 'text', text: 'BY MYSELF' }] }, parent_tool_use_id: null })
          void ask({ subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm' }, tool_use_id: 'z' }).then((answer) => log({ stray: answer }))
        }, 40)
        return
      default:
        speak('You said: ' + text)
        return result()
    }
  }

  createInterface({ input: process.stdin })
    .on('line', async (line) => {
      const message = JSON.parse(line)
      if (message.type === 'control_response') {
        const { request_id, response } = message.response
        waiting.get(request_id)?.(response)
        waiting.delete(request_id)
        return
      }
      if (message.type === 'control_request') {
        const { request_id, request } = message
        const reply = (response) => send({ type: 'control_response', response: { subtype: 'success', request_id, response } })
        if (request.subtype === 'initialize') {
          log({ initialize: request })
          if (mode === 'silent') return
          // The real one asks for HQ's tools before it answers this.
          await ask({ subtype: 'mcp_message', server_name: 'hq', message: { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } } })
          const listed = await ask({ subtype: 'mcp_message', server_name: 'hq', message: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
          log({ tools: listed.mcp_response.result.tools })
          return reply({
            hooks_applied: true,
            ...(mode === 'unsafe' ? {} : { hook_on_failure_supported: true }),
            models: [
              { value: 'default', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'strange'] },
              { value: 'opus[1m]', displayName: 'Opus' },
            ],
          })
        }
        if (request.subtype === 'interrupt') {
          log({ interrupt: true })
          reply({ still_queued: [] })
          stop?.()
        }
        return
      }
      if (message.type === 'user') {
        if (process.env.FAKE_MODE !== 'older') send({ type: 'command_lifecycle', command_uuid: message.uuid, state: 'queued' })
        queue.push(message)
        void work()
      }
    })
    .on('close', () => {
      log({ closed: process.pid })
      if (!busy || stop) process.exit(0)
    })
}
