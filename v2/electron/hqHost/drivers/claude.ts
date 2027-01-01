import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { LineProcess, type FoundApp, type LineExit, type Spawn } from '../cli'
import { decide, locate, realRules, Refusal, visible, within, type Action, type Decision, type Rules } from '../policy'
import { handoffText } from '../prompt'
import {
  type AddedMessage,
  HostError,
  type ApprovalAnswer,
  type Driver,
  type DriverEnd,
  type DriverFailure,
  type DriverRun,
  type Fields,
  type HostMessage,
  type HostQuestion,
  type QuestionAnswer,
  type HostTool,
  type HostUsage,
  type HQModel,
  type HQProvider,
  type RunInput,
} from '../types'
import { allowed, blocked, nobodyReplied, wroteReply } from '../answers'
import { pageURL } from '../web'

// Claude Code, the person's own copy. One process per chat speaks lines of JSON, answers one message at a time and is let
// go when the chat goes quiet. HQ decides every action it wants to take, whatever its own settings allow.

export type ClaudeDeps = {
  /** The program, with the environment it starts in. Undefined when it is not installed. `again` asks the shell anew. */
  find(again?: boolean): Promise<FoundApp | undefined>
  /** HQ's own version. */
  version: string
  now: () => number
  spawn?: Spawn
  platform?: NodeJS.Platform
  home?: string
  /** HQ's own data, which no Bot may open. */
  dataDir?: string
  /** No word at all for this long, with nothing running and nothing asked, means the reply is lost. */
  silentMs?: number
  /** How long a quiet chat keeps its process. */
  idleMs?: number
  /** How long a start, a stop and each signal may take. */
  startMs?: number
  stopMs?: number
  graceMs?: number
}

const name = 'Claude Code'
const say = {
  missing: 'Claude Code isn’t installed on this Mac. Install it, then try again.',
  start: 'Claude Code couldn’t start. Open it in Terminal to see why.',
  update: 'This copy of Claude Code is too old for HQ. Update it, then try again.',
  signIn: 'Claude Code is signed out or its sign-in no longer works. Open it in Terminal and sign in there.',
  folder: 'This Bot’s folder is missing. Choose it again in the Bot’s settings.',
  closed: 'Claude Code closed before it finished. Try again.',
  slow: 'Claude Code didn’t answer. Try again.',
  empty: 'Claude Code finished without an answer. Try again.',
  offline: 'Claude Code couldn’t reach its service. Check your connection.',
  busy: 'Claude is having trouble right now. Try again in a few minutes.',
  tooMany: 'Claude is limiting requests right now. Try again in a few minutes.',
  billing: 'The account Claude Code uses is out of credit or has a billing problem.',
  model: 'Claude Code doesn’t offer this model to you. Choose another one.',
  long: 'This chat is too long for the model. Start a new chat or choose a model with more room.',
  unusable: 'Claude couldn’t use this message. Try again or start a new chat.',
  refused: 'Claude declined to answer this message.',
  unknown: 'Claude Code ran into a problem. Try again.',
}

// -------------------------------------------------------------- Reading JSON

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const fields = (value: unknown): Fields => (isFields(value) ? value : {})
const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.filter(isFields) : [])
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
function parse(line: string): Fields | undefined {
  try {
    const value: unknown = JSON.parse(line)
    return isFields(value) ? value : undefined
  } catch {
    return
  }
}

// ------------------------------------------------------------------ Starting

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hq = 'mcp__hq__'
const callback = 'hq-before-tool'
const longAsk = 60 * 60_000

/** Only tools HQ knows how to judge. A new one in a later version stays off until HQ does. */
const tools = [
  'Read', 'Edit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'Bash', 'WebFetch', 'WebSearch', 'AskUserQuestion', 'Agent',
  'TodoWrite', 'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList', 'TaskStop',
]
const harmless = new Set(['TodoWrite', 'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList', 'TaskStop', 'ToolSearch'])
const efforts = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

/** Flags without which HQ could not hold Claude Code to a Bot's access. */
const needed = [
  '--safe-mode', '--strict-mcp-config', '--setting-sources', '--settings', '--permission-mode', '--include-partial-messages',
  '--tools', '--no-session-persistence', '--session-id', '--disable-slash-commands', '--no-chrome',
]

// These win over the person's own settings, for this process only. Sign-in, gateway and model settings are left alone.
const overrides = JSON.stringify({
  disableAllHooks: true,
  disableSkillShellExecution: true,
  disableAutoMode: 'disable',
  autoMemoryEnabled: false,
  permissions: {
    defaultMode: 'default',
    disableBypassPermissionsMode: 'disable',
    disableAutoMode: 'disable',
    // Stronger than any rule that allows. HQ is asked even where an administrator has turned every hook off.
    ask: ['Bash', 'PowerShell', 'Read', 'Edit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch'],
  },
  sandbox: { autoAllowBashIfSandboxed: false },
  env: {
    // A command left behind would go on after the person pressed Stop.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    // `@~/file` in a message would be read without a question.
    CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    ENABLE_TOOL_SEARCH: 'false',
  },
})

function launchArgs(platform: NodeJS.Platform, more: string[], textOnly = false) {
  return [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
    '--permission-mode', 'default',
    // The person's sign-in settings live here. A folder a Bot can write to must never add its own.
    '--setting-sources', 'user',
    // Hooks and plugins could answer HQ's question before the person does. Sign-in and settings still work.
    '--safe-mode',
    '--settings', overrides,
    '--strict-mcp-config',
    '--mcp-config', '{"mcpServers":{"hq":{"type":"sdk","name":"hq"}}}',
    '--disable-slash-commands',
    '--no-chrome',
    '--tools', textOnly ? '' : [...tools, ...(platform === 'win32' ? ['PowerShell'] : [])].join(','),
    ...more,
  ]
}

type Plan = { bot: string; model: string; effort: string; access: string; folder: string; instructions: string; tools: string }
const planOf = (input: RunInput, folder: string) =>
  JSON.stringify({
    bot: input.bot,
    model: input.model,
    effort: input.effort ?? '',
    access: input.guard.access,
    folder,
    instructions: input.instructions,
    tools: JSON.stringify(input.tools.filter((tool) => tool.group === 'hq').map((t) => [t.name, t.description, t.inputSchema])),
  } satisfies Plan)

/** `<session>:<run>`. The run says which rows the session has already seen. */
function readToken(token: string | undefined) {
  if (!token) return
  const at = token.indexOf(':')
  const session = at < 0 ? token : token.slice(0, at)
  return uuid.test(session) ? { session, run: at < 0 ? '' : token.slice(at + 1) } : undefined
}
/** Rows another model wrote since this session last answered. */
function unseen(history: HostMessage[], run: string) {
  const last = run ? history.findLastIndex((row) => row.run === run || row.joined === run) : -1
  return last < 0 ? [] : history.slice(last + 1)
}

class Problem extends Error {
  constructor(readonly failure: DriverFailure) {
    super(failure.message)
  }
}
const problem = (code: DriverFailure['code'], message: string) => new Problem({ code, message })

// ---------------------------------------------------------------- One process

type Listener = {
  message(message: Fields): void
  /** Answers a question the app asks. */
  control(request: Fields, signal: AbortSignal): Promise<Fields>
  exit(end: LineExit): void
}

/** The line to one running copy: questions in both directions, matched by id. */
class Channel {
  readonly process: LineProcess
  listener?: Listener
  startup?: { reason: string; text: string }
  private waiting = new Map<string, { done(value: Fields): void; fail(error: Error): void }>()
  private asked = new Map<string, AbortController>()

  constructor(
    app: FoundApp,
    args: string[],
    cwd: string,
    private readonly deps: ClaudeDeps,
    /** The app did something while no message was being answered. */
    private readonly stray: () => void,
  ) {
    this.process = new LineProcess({
      file: app.file,
      args: [...app.args, ...args],
      env: app.env,
      cwd,
      spawn: deps.spawn,
      platform: deps.platform,
      graceMs: deps.graceMs,
      watched: true,
      onLine: (line) => this.line(line),
      onExit: (end) => {
        const closed = end.error === 'start' ? problem('missingApp', say.start) : problem('provider', say.closed)
        for (const each of this.waiting.values()) each.fail(closed)
        this.waiting.clear()
        for (const each of this.asked.values()) each.abort()
        this.listener?.exit(end)
      },
    })
  }

  private line(line: string) {
    const message = parse(line)
    if (!message) return
    if (message.type === 'control_response') {
      const response = fields(message.response)
      const waiting = this.waiting.get(str(response.request_id))
      this.waiting.delete(str(response.request_id))
      if (response.subtype === 'success') waiting?.done(fields(response.response))
      else waiting?.fail(problem('unknown', say.unknown))
      return
    }
    if (message.type === 'control_request') return void this.answer(str(message.request_id), fields(message.request))
    if (message.type === 'control_cancel_request') return this.asked.get(str(message.request_id))?.abort()
    if (message.type === 'result' && str(message.startup_failure_reason))
      this.startup = { reason: str(message.startup_failure_reason), text: errorsOf(message) }
    if (this.listener) return this.listener.message(message)
    if (message.type === 'stream_event' || message.type === 'assistant') this.stray()
  }

  private async answer(id: string, request: Fields) {
    const stop = new AbortController()
    this.asked.set(id, stop)
    let response: Fields
    try {
      if (request.subtype === 'mcp_message' && !('tools/call' === fields(request.message).method))
        response = await this.shake(fields(request.message))
      else if (this.listener) response = await this.listener.control(request, stop.signal)
      else {
        this.stray()
        response = denied(request, 'Nobody is there to answer.')
      }
      this.reply({ subtype: 'success', request_id: id, response })
    } catch {
      this.reply({ subtype: 'error', request_id: id, error: 'HQ could not answer this.' })
    }
    this.asked.delete(id)
  }
  private reply(response: Fields) {
    this.process.send({ type: 'control_response', response })
  }

  tools: HostTool[] = []
  /** The part of the tool connection that needs no running message. */
  private async shake(message: Fields): Promise<Fields> {
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: str(fields(message.params).protocolVersion) || '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'hq', version: this.deps.version },
          }
        : message.method === 'tools/list'
          ? {
              tools: this.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                _meta: { 'anthropic/alwaysLoad': true },
              })),
            }
          : message.method === 'ping' || message.id === undefined
            ? {}
            : undefined
    if (message.method === 'notifications/cancelled') {
      const wanted = fields(message.params).requestId
      this.calls.get(String(wanted))?.abort()
    }
    return {
      mcp_response: {
        jsonrpc: '2.0',
        // A notice has no id, but the app waits for some answer to every line.
        id: message.id ?? 0,
        ...(result ? { result } : { error: { code: -32601, message: 'Not available' } }),
      },
    }
  }
  /** Tool calls in progress, by the id the app gave them. */
  readonly calls = new Map<string, AbortController>()

  request(request: Fields, ms: number): Promise<Fields> {
    const id = randomUUID()
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        fail(problem('provider', say.slow))
      }, ms)
      const settle = <T>(next: (value: T) => void) => (value: T) => {
        clearTimeout(timer)
        next(value)
      }
      this.waiting.set(id, { done: settle(done), fail: settle(fail) })
      if (!this.process.send({ type: 'control_request', request_id: id, request }) && this.waiting.delete(id)) {
        // Its last words arrive with the exit.
        void this.process.exited.then((end) =>
          settle(fail)(end.error === 'start' ? problem('missingApp', say.start) : problem('provider', say.closed)))
      }
    })
  }
}

function denied(request: Fields, message: string): Fields {
  if (request.subtype === 'can_use_tool') return { behavior: 'deny', message }
  if (request.subtype === 'hook_callback') return before('deny', message)
  if (request.subtype === 'mcp_message')
    return {
      mcp_response: {
        jsonrpc: '2.0',
        id: fields(request.message).id ?? 0,
        result: { content: [{ type: 'text', text: message }], isError: true },
      },
    }
  throw new Error('unsupported')
}
const before = (decision: 'allow' | 'ask' | 'deny', reason: string): Fields => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason },
})
const errorsOf = (result: Fields) =>
  (Array.isArray(result.errors) ? result.errors.filter((e) => typeof e === 'string').join(' ') : '') || str(result.result)

// ------------------------------------------------------------ What it may do

type Judged = { decision: Decision; action?: Action }
const lines = (mark: string, text: string) => text.split('\n').map((line) => mark + line).join('\n')

function actionOf(tool: string, input: Fields, cwd: string, rules: Rules): Action | undefined {
  const p = rules.platform === 'win32' ? path.win32 : path.posix
  // Claude Code starts from where its last command left off. HQ's rules start from the Bot's folder.
  const at = (raw: string) => locate(!raw || /^~/.test(raw) || p.isAbsolute(raw) ? raw || cwd : p.join(cwd, raw), rules)
  const write = (file: string, change: string): Action => {
    if (!file) throw new Refusal('Give the path of the file.')
    const place = at(file)
    // A network path is not touched before the person has seen it.
    return { type: 'write', place, change, exists: !place.network && existsSync(place.path) }
  }
  switch (tool) {
    case 'Read':
      if (!str(input.file_path)) throw new Refusal('Give the path of the file.')
      return { type: 'read', place: at(str(input.file_path)) }
    case 'Write':
      return write(str(input.file_path), str(input.content))
    case 'Edit':
      return write(
        str(input.file_path),
        (input.replace_all ? 'Everywhere in the file:\n' : '') +
          lines('- ', str(input.old_string)) + '\n' + lines('+ ', str(input.new_string)),
      )
    case 'NotebookEdit':
      return write(
        str(input.notebook_path),
        `${str(input.edit_mode) || 'replace'} cell ${str(input.cell_id) || 'at the start'}\n\n${str(input.new_source)}`,
      )
    case 'Glob': {
      // The pattern can lead out of the folder too: `../**` or `/Users/me/**`.
      const pattern = str(input.pattern)
      const wild = pattern.search(/[*?[{(!]/)
      const fixed = wild < 0 ? pattern : pattern.slice(0, wild).replace(/[^\\/]*$/, '')
      if (/(^|[\\/{,])\.\.([\\/},]|$)/.test(pattern.slice(fixed.length))) throw new Refusal('Leave “..” out of the pattern.')
      if (/[{,][\\/~]/.test(pattern)) throw new Refusal('Search one folder at a time.')
      const root = str(input.path)
      return { type: 'list', place: at(!fixed ? root : p.isAbsolute(fixed) || /^~/.test(fixed) ? fixed : p.join(root || cwd, fixed)) }
    }
    case 'Grep':
      return { type: 'search', place: at(str(input.path)) }
    case 'Bash':
    case 'PowerShell':
      return {
        type: 'command',
        command: str(input.command),
        cwd: locate(cwd, rules),
        sandbox: false,
        ...(str(input.description) ? { reason: str(input.description) } : {}),
      }
    case 'WebFetch':
      return { type: 'page', url: pageURL(str(input.url)) }
  }
  return
}

const allow: Decision = { do: 'allow' }
function judge(run: RunInput, rules: Rules, tool: string, input: Fields, cwd: string, own: Set<string>, careful: boolean): Judged {
  if (run.textOnly) return { decision: { do: 'refuse', reason: 'This assignment is text only.' } }
  const access = run.guard.access
  if (tool.startsWith(hq)) return { decision: allow }
  if (harmless.has(tool)) return { decision: allow }
  if (tool === 'Agent' || tool === 'Task')
    // A helper asks for each thing it does, like the Bot. It may not leave for another folder or computer.
    return input.isolation || input.mode
      ? { decision: { do: 'refuse', reason: 'Leave out isolation and mode. Helpers work in this folder with the same permissions.' } }
      : { decision: allow }
  if (tool === 'WebSearch') {
    const apps = run.guard.apps?.()
    return {
      decision: access === 'ask' || (access === 'folder' && apps)
        ? { do: 'ask', ask: { kind: 'tool', title: 'Search the web', detail: visible(str(input.query)), remember: 'tool:WebSearch' + (apps ? '+apps' : '') } }
        : allow,
    }
  }
  try {
    // Only public pages count as pages. With Full access anything may be opened.
    if (tool === 'WebFetch' && access === 'full') return { decision: allow }
    const action = actionOf(tool, input, cwd, rules)
    if (action) {
      if (action.type === 'page') action.apps = run.guard.apps?.()
      // Claude Code's search cannot leave a folder out.
      if (action.type === 'search' && within(action.place.path, rules.dataDir, rules.platform))
        return { decision: { do: 'refuse', reason: 'HQ keeps its own data somewhere in there. Search a smaller folder.' } }
      if (action.type === 'read' && own.has(action.place.path)) return { decision: allow, action }
      const inOwn = action.type === 'read' && [...own].some((dir) => dir.endsWith(path.sep) && action.place.path.startsWith(dir))
      if (inOwn) return { decision: allow, action }
      const decision = decide(careful && access !== 'full' ? 'ask' : access, action, rules)
      // Asked more carefully, but what the command runs can still change unasked.
      if (decision.do === 'ask' && action.type === 'command' && access === 'folder') delete decision.ask.remember
      return { decision, action }
    }
  } catch (error) {
    return { decision: { do: 'refuse', reason: error instanceof Refusal ? error.message : 'HQ could not check this path.' } }
  }
  if (access === 'full') return { decision: allow }
  let detail = ''
  try { detail = JSON.stringify(input, null, 2) ?? '' } catch { /* Shown by name alone. */ }
  return {
    decision: detail.length > 100_000
      ? { do: 'refuse', reason: 'This is too long for a person to check. Do it in smaller parts.' }
      : { do: 'ask', ask: { kind: 'tool', title: `Use ${visible(tool)}`, detail: visible(detail) } },
  }
}

// ----------------------------------------------------------------- Failures

const offlineWords = /ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|connection error|unable to connect|network|fetch failed|timed out/i
const longWords = /prompt is too long|context.{0,20}(limit|window|length)|input is too long/i
const planWords = /(usage|session|weekly|opus|sonnet|5-hour|five-hour|your) limit|limit reached|limit resets|extra usage/i

function resetWords(at: number, now: number) {
  if (!at || at * 1000 <= now) return ''
  const when = new Date(at * 1000)
  const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return ` It resets at ${time}` +
    (at * 1000 - now > 20 * 3600_000 ? ` on ${when.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}.` : '.')
}

function failureFrom(q: { kind: string; status: number; text: string; reason: string; limit?: { resetsAt: number }; now: number }): DriverFailure {
  const { kind, status, text, reason } = q
  const fail = (code: DriverFailure['code'], message: string): DriverFailure => ({ code, message })
  const plan = () => fail('planLimit', 'You’ve reached the limit of the plan Claude Code uses.' + resetWords(q.limit?.resetsAt ?? 0, q.now))
  if (reason === 'prompt_too_long' || longWords.test(text)) return fail('context', say.long)
  if (kind === 'billing_error' || status === 402 || /credit balance/i.test(text)) return fail('billing', say.billing)
  if (q.limit || reason === 'five_hour_line_reached' || reason === 'blocking_limit') return plan()
  if (kind === 'rate_limit' || status === 429) return planWords.test(text) ? plan() : fail('rateLimit', say.tooMany)
  if (
    ['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required', 'cloud_credential_error'].includes(kind) ||
    status === 401 || status === 403 || /please run \/login|invalid api key|not logged in/i.test(text)
  ) return fail('signIn', say.signIn)
  if (kind === 'model_not_found' || status === 404 || /selected model|model.{0,40}(not exist|not found|not available)/i.test(text)) return fail('badModel', say.model)
  if (kind === 'max_output_tokens') return fail('provider', 'The reply reached the model’s length limit. Ask it to go on.')
  if (reason === 'budget_exhausted' || reason === 'max_turns') return fail('provider', 'Claude Code stopped at a limit in its own settings.')
  if (!status && offlineWords.test(text)) return fail('offline', say.offline)
  if (kind === 'overloaded' || kind === 'server_error' || status >= 500) return fail('provider', say.busy)
  if (kind === 'invalid_request' || status === 400) return fail('provider', say.unusable)
  return fail('unknown', say.unknown)
}

function startupProblem(startup: { reason: string }): Problem {
  const { reason } = startup
  if (reason === 'cli_version_too_old') return problem('missingApp', say.update)
  if (/^org_|signin|terms|provider_not_allowed/.test(reason))
    return problem('signIn', 'Claude Code needs your attention before it can start. Open it in Terminal to see why.')
  if (reason === 'cwd_unavailable') return problem('unknown', say.folder)
  return problem('provider', say.start)
}

// ------------------------------------------------------------------- Messages

const pictures = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
// The service refuses a picture over 5 MB once it is written as text.
const pictureLimit = 3_700_000
/** Nor does it take many at once. The rest are named, so the Bot can open them itself. */
const picturesLimit = 14_000_000

// Claude Code reads a leading `/clear` and an `@file` in the last part of a message as orders to itself. This part holds
// nothing, so what a person wrote, or pasted, is only ever text.
const last = { type: 'text', text: '(Sent from HQ)' }

/** `room` is what pictures may still take up in this reply. */
async function content(message: RunInput['message'], room: { left: number }): Promise<Fields[]> {
  const parts: Fields[] = []
  const named: string[] = []
  for (const file of message.files) {
    try {
      const { size } = file.image && pictures.has(file.mime) ? await stat(file.path) : { size: Infinity }
      if (size <= pictureLimit && size <= room.left) {
        room.left -= size
        parts.push({
          type: 'image',
          source: { type: 'base64', media_type: file.mime, data: (await readFile(file.path)).toString('base64') },
        })
        continue
      }
    } catch {
      // Named below, so the Bot can say it is gone.
    }
    named.push(`- ${file.name}: ${file.path}`)
  }
  const text = [message.text, named.length ? 'Attached files:\n' + named.join('\n') : ''].filter((s) => s.trim()).join('\n\n')
  if (text) parts.push({ type: 'text', text })
  return [...parts, last]
}

function resultText(value: unknown): string {
  if (typeof value === 'string') return value
  return list(value).map((part) => (part.type === 'text' ? str(part.text) : part.type === 'image' ? '[Picture]' : '')).filter(Boolean).join('\n')
}

// ------------------------------------------------------------------- One answer

/** Follows one message from the moment it is sent until Claude Code says it is done. */
class Turn implements Listener {
  readonly done: Promise<DriverEnd>
  /** The app is no longer to be trusted with another message. */
  broken = false
  private settle!: (end: DriverEnd) => void
  private ended = false
  private stopping = false
  private emitted = false
  /** Something the person can see has happened. */
  private work = false
  /** Text of this step that is final, and what the open part has streamed. */
  private kept = ''
  private open = ''
  private started = new Map<string, number>()
  private where = new Map<string, string>()
  /** Messages Claude Code was given and has not begun on, and which of the person's each one is. */
  private sent = new Map<string, string>()
  private lifecycle = false
  private asking = 0
  private error = { kind: '', status: 0, text: '' }
  private limit?: { resetsAt: number }
  private usage?: HostUsage
  private context = 0
  private told = false
  private late?: NodeJS.Timeout
  private quiet?: NodeJS.Timeout
  private readonly over = new AbortController()

  constructor(
    private readonly chat: Chat,
    private readonly input: RunInput,
    private readonly rules: Rules,
    /** Files the person attached, which need no question, and folders ending in a separator. */
    private readonly own: Set<string>,
    private readonly deps: ClaudeDeps,
    private readonly room: { left: number },
  ) {
    this.done = new Promise((done) => {
      this.settle = done
    })
  }

  private emit(event: Parameters<RunInput['emit']>[0]) {
    if (!this.ended) this.input.emit(event)
  }
  private end(end: DriverEnd) {
    if (this.ended) return
    const at = this.deps.now()
    for (const [id, start] of this.started) this.emit({ type: 'toolEnd', id, ok: false, output: 'Stopped before it finished.', ms: at - start })
    this.ended = true
    clearTimeout(this.late)
    clearTimeout(this.quiet)
    this.over.abort()
    this.settle(end)
  }
  private fail(failure: DriverFailure) {
    this.end({ reason: 'failed', error: this.work ? failure : { ...failure, clean: true } })
  }

  /** `of` names a message the person sent while this one was being answered. */
  send(parts: Fields[], of = '') {
    const id = randomUUID()
    const ok = this.chat.channel.process.send({
      type: 'user',
      message: { role: 'user', content: parts },
      parent_tool_use_id: null,
      uuid: id,
      ...(of ? { priority: 'next' } : {}),
    })
    if (ok) this.sent.set(id, of)
    this.heard()
    return ok
  }

  /** Starts the wait for its next word again. When the service never answers, Claude Code itself tries for an hour. */
  private heard() {
    clearTimeout(this.quiet)
    if (this.ended) return
    this.quiet = setTimeout(() => {
      // A long command or an open question is not a lost reply.
      if (this.asking || this.started.size) return this.heard()
      this.broken = true
      this.fail({ code: 'provider', message: say.slow })
    }, this.deps.silentMs ?? 15 * 60_000)
    this.quiet.unref()
  }

  /** Safe only while an answer is under way. Before that Claude Code would take it for a message of its own. */
  private get steerable() {
    return !this.ended && !this.stopping && this.emitted && !this.late
  }
  async steer(message: AddedMessage): Promise<boolean> {
    if (!this.steerable) return false
    for (const file of message.files) {
      try { this.own.add(locate(file.path, this.rules).path) } catch { /* It is gone. */ }
    }
    const parts = await content(message, this.room)
    return this.steerable && this.send(parts, message.id)
  }
  /** It took these meanwhile, so its next words answer them. */
  private added: string[] = []
  private heardMore() {
    // An older Claude Code doesn't say when it takes a message. It does so before each new step.
    if (!this.lifecycle && this.emitted) this.took([...this.sent.keys()])
    if (!this.added.length || this.open) return
    const ids = this.added.splice(0)
    this.kept = ''
    this.gap = false
    this.emit({ type: 'steered', ids })
  }
  /** It began on a message that was waiting. The end of that answer looks again for others. */
  private goesOn() {
    clearTimeout(this.late)
    this.late = undefined
  }
  private took(ids: string[]) {
    for (const id of ids) {
      const of = this.sent.get(id)
      this.sent.delete(id)
      if (of) this.added.push(of)
    }
  }

  async stop(ms: number) {
    if (this.ended || this.stopping) return
    this.stopping = true
    this.broken = true
    this.over.abort()
    // Allow running tools to stop before closing the channel.
    void this.chat.channel.request({ subtype: 'interrupt' }, ms).catch(() => undefined)
    const timer = setTimeout(() => this.end({ reason: 'stopped' }), ms)
    await this.done
    clearTimeout(timer)
  }

  exit(end: LineExit) {
    this.broken = true
    if (this.ended) return
    if (this.stopping) return this.end({ reason: 'stopped' })
    if (this.error.kind || this.limit) return this.finish({})
    this.fail({ code: 'provider', message: end.error === 'tooLong' ? 'Claude Code sent more than HQ can hold.' : say.closed })
  }

  // ------------------------------------------------------------- What it says

  message(message: Fields) {
    // Its notes about trying again, and the service's pings, are not an answer.
    if (['stream_event', 'assistant', 'user', 'result'].includes(str(message.type)) && fields(message.event).type !== 'ping') this.heard()
    const child = str(message.parent_tool_use_id)
    switch (message.type) {
      case 'stream_event':
        if (!child) this.stream(fields(message.event))
        return
      case 'assistant':
        // A helper's own words stay with the helper. Its report comes back as the result of the call.
        return child ? this.helper(child, fields(message.message)) : this.assistant(message)
      case 'user':
        if (!child) this.results(fields(message.message))
        return
      case 'command_lifecycle': {
        this.lifecycle = true
        const id = str(message.command_uuid)
        if (!this.sent.has(id) || message.state === 'queued') return
        this.took([id])
        return this.goesOn()
      }
      case 'rate_limit_event': {
        const info = fields(message.rate_limit_info)
        this.limit = info.status === 'rejected' && !info.isUsingOverage ? { resetsAt: num(info.resetsAt) } : undefined
        return
      }
      case 'system':
        return this.system(message)
      case 'result':
        return this.result(message)
    }
  }

  private system(message: Fields) {
    if (message.subtype !== 'api_retry') return
    const waits = isFields(message.usage_limit) ? message.usage_limit : undefined
    if (waits) {
      // Claude Code would sit here for hours. The person should know now.
      this.limit = { resetsAt: num(waits.resets_at) }
      this.broken = true
      this.error = { kind: 'rate_limit', status: 429, text: '' }
      return this.finish({})
    }
    if (this.told || num(message.attempt) < 2) return
    this.told = true
    this.emit({ type: 'notice', text: message.error_status === null ? 'Claude Code can’t reach its service. Trying again.' : 'Claude is busy. Trying again.' })
  }

  private helper(call: string, message: Fields) {
    for (const part of list(message.content))
      if (part.type === 'tool_use') {
        const name = str(part.name).replace(hq, '')
        this.input.guard.saw?.(name)
        this.emit({ type: 'toolProgress', id: call, text: `Using ${name}` })
      }
  }

  /** Only a live process can use this marker. Never reopen a CLI transcript. */
  private mark() {
    if (this.emitted) return
    this.emitted = true
    this.chat.token = `${this.chat.session}:${this.input.run}`
    this.emit({ type: 'resume', token: this.chat.token })
  }

  private stream(event: Fields) {
    if (event.type === 'message_start') {
      this.goesOn()
      this.mark()
      if (this.open) {
        // The last try broke off and is being sent again.
        this.open = ''
        this.emit({ type: 'textSnapshot', text: this.kept })
      }
      this.current = str(fields(event.message).id)
      this.heardMore()
      if (this.kept) this.gap = true
      return
    }
    if (event.type !== 'content_block_delta') return
    const delta = fields(event.delta)
    if (delta.type === 'thinking_delta' && str(delta.thinking)) this.emit({ type: 'thinking', delta: str(delta.thinking) })
    if (delta.type !== 'text_delta' || !str(delta.text)) return
    this.add(str(delta.text))
  }
  private current = ''
  /** A new message after finished text starts a new paragraph. */
  private gap = false
  private add(text: string) {
    const delta = (this.gap ? '\n\n' : '') + text
    this.gap = false
    this.work = true
    this.open += delta
    this.emit({ type: 'text', delta })
  }

  private assistant(message: Fields) {
    const body = fields(message.message)
    const parts = list(body.content)
    if (str(message.error)) {
      // Claude Code's own words about a problem, not an answer.
      this.error = { kind: str(message.error), status: 0, text: parts.map((part) => str(part.text)).join(' ') }
      return
    }
    // Its own notes, such as “No response requested.”
    if (body.model === '<synthetic>') return
    this.error = { kind: '', status: 0, text: '' }
    this.mark()
    this.heardMore()
    const usage = fields(body.usage)
    const context = num(usage.input_tokens) + num(usage.cache_read_input_tokens) + num(usage.cache_creation_input_tokens)
    if (context) this.context = context + num(usage.output_tokens)
    for (const part of parts) {
      if (part.type === 'text' && str(part.text)) {
        const text = str(part.text)
        if (!this.open) {
          if (this.kept && this.current !== str(body.id)) this.gap = true
          this.add(text)
        } else if (this.open !== text && this.open !== '\n\n' + text) {
          this.open = (this.open.startsWith('\n\n') && this.kept ? '\n\n' : '') + text
          this.emit({ type: 'textSnapshot', text: this.kept + this.open })
        }
        this.kept += this.open
        this.open = ''
      } else if (part.type === 'tool_use') {
        const id = str(part.id)
        this.kept = ''
        this.open = ''
        this.gap = false
        if (this.started.has(id)) continue
        this.work = true
        this.started.set(id, this.deps.now())
        this.emit({ type: 'toolStart', id, name: str(part.name).replace(hq, ''), input: part.input ?? {} })
      }
    }
  }

  private results(message: Fields) {
    for (const part of list(message.content)) {
      const id = str(part.tool_use_id)
      const start = this.started.get(id)
      if (part.type !== 'tool_result' || start === undefined) continue
      this.started.delete(id)
      this.emit({ type: 'toolEnd', id, ok: part.is_error !== true, output: resultText(part.content), ms: this.deps.now() - start })
    }
  }

  private result(message: Fields) {
    if (str(message.startup_failure_reason)) return
    this.count(message)
    // A message sent while it worked may still be waiting. It gets its own answer in the same run.
    if (this.behind(message) && !this.stopping && message.is_error !== true) {
      this.late = setTimeout(() => {
        // It never came. Another message must not get mixed up with it.
        this.broken = true
        this.finish(message)
      }, 15_000)
      return
    }
    this.finish(message)
  }
  private behind(message: Fields) {
    return this.lifecycle ? this.sent.size > 0 : num(message.queued_turn_count) > 0
  }

  private count(message: Fields) {
    const usage = fields(message.usage)
    const cached = num(usage.cache_read_input_tokens)
    const thinking = num(fields(usage.output_tokens_details).thinking_tokens)
    const cost = num(message.total_cost_usd)
    const more: HostUsage = {
      input: num(usage.input_tokens) + cached + num(usage.cache_creation_input_tokens),
      output: num(usage.output_tokens),
    }
    const so = this.usage
    this.usage = {
      input: (so?.input ?? 0) + more.input,
      output: (so?.output ?? 0) + more.output,
      ...(cached || so?.cached ? { cached: (so?.cached ?? 0) + cached } : {}),
      ...(thinking || so?.reasoning ? { reasoning: (so?.reasoning ?? 0) + thinking } : {}),
      ...(this.context ? { context: this.context } : {}),
    }
    // The total covers the whole session, also what earlier processes spent. After HQ restarts, the first one only sets
    // the mark. A plan is not charged by the message, so no price is shown for it.
    const { session, priced, costs } = this.chat
    const spent = cost - (costs.get(session) ?? cost)
    if (cost || !costs.has(session)) costs.set(session, cost)
    const total = (so?.cost ?? 0) + Math.max(0, spent)
    if (priced && total > 0) this.usage.cost = total
  }

  private finish(message: Fields) {
    if (this.ended) return
    if (this.usage && this.usage.input + this.usage.output > 0) this.emit({ type: 'usage', usage: this.usage })
    if (this.stopping) return this.end({ reason: 'stopped' })
    if (message.stop_reason === 'refusal') return this.fail({ code: 'refused', message: say.refused })
    const reason = str(message.terminal_reason)
    const failed = message.is_error === true || (str(message.subtype) || 'success') !== 'success' || message.type !== 'result'
    if (failed) {
      if (reason === 'aborted_streaming' || reason === 'aborted_tools') this.broken = true
      return this.fail(failureFrom({
        kind: this.error.kind,
        status: this.error.status || num(message.api_error_status),
        text: this.error.text + ' ' + errorsOf(message),
        reason,
        limit: this.limit,
        now: this.deps.now(),
      }))
    }
    if (!this.work) {
      const text = str(message.result)
      if (!text.trim()) return this.fail({ code: 'provider', message: say.empty })
      this.emit({ type: 'text', delta: text })
    }
    this.end({ reason: 'done' })
  }

  // ------------------------------------------------------------ What it asks

  async control(request: Fields, signal: AbortSignal): Promise<Fields> {
    if (this.ended || this.stopping) return denied(request, 'The person stopped this.')
    if (request.subtype === 'hook_callback') return this.hook(fields(request.input))
    if (request.subtype === 'can_use_tool') return this.permission(request, AbortSignal.any([signal, this.over.signal]))
    if (request.subtype === 'mcp_message') return this.call(fields(request.message), AbortSignal.any([signal, this.over.signal]))
    throw new Error('unsupported')
  }

  /** Runs before every tool, a helper's too, and before any rule in the person's own settings can say yes. */
  private hook(q: Fields): Fields {
    const tool = str(q.tool_name)
    const id = str(q.tool_use_id)
    if (str(q.cwd)) this.where.set(id, str(q.cwd))
    // Long results are kept in a file beside this session, and the Bot is told to read it there.
    const saved = str(q.transcript_path)
    if (saved.endsWith('.jsonl') && saved.includes(this.chat.session)) {
      const beside = path.join(saved.slice(0, -'.jsonl'.length), 'tool-results')
      try { this.own.add(locate(beside, this.rules).path + path.sep) } catch { /* It asks instead. */ }
    }
    if (tool === 'AskUserQuestion') return before('ask', 'This is a question for the person.')
    const { decision } = this.judge(tool, fields(q.tool_input), id)
    return decision.do === 'refuse'
      ? before('deny', decision.reason)
      : before(decision.do, decision.do === 'ask' ? 'The person decides this in HQ.' : 'Allowed for this Bot in HQ.')
  }
  private judge(tool: string, input: Fields, id: string, careful = false) {
    return judge(this.input, this.rules, tool, input, this.where.get(id) || this.rules.folder, this.own, careful)
  }

  private async permission(request: Fields, signal: AbortSignal): Promise<Fields> {
    const tool = str(request.tool_name)
    const input = fields(request.input)
    if (tool === 'AskUserQuestion') return this.question(input, signal)
    const { decision } = this.judge(tool, input, str(request.tool_use_id), request.decision_reason_type === 'safetyCheck')
    if (decision.do === 'refuse') return { behavior: 'deny', message: decision.reason }
    if (decision.do === 'allow') return { behavior: 'allow', updatedInput: input }
    this.asking++
    let answer: ApprovalAnswer = 'stopped'
    try {
      answer = await this.input.guard.approve(decision.ask, signal)
    } catch {
      // Anything but a clear yes is a no.
    } finally {
      this.asking--
    }
    if (signal.aborted) answer = 'stopped'
    return allowed(answer)
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: blocked(answer, 'The person said no to this. Don’t try to reach the same result another way. Go on without it or ask them.') }
  }

  private async question(input: Fields, signal: AbortSignal): Promise<Fields> {
    const asked = list(input.questions).filter((q) => str(q.question))
    const questions = asked.map((q, at): HostQuestion => ({
      id: `q${at + 1}`,
      question: str(q.question),
      ...(str(q.header) ? { header: str(q.header) } : {}),
      options: list(q.options).filter((o) => str(o.label)).map((o) => ({
        label: str(o.label),
        ...(str(o.description) ? { description: str(o.description) } : {}),
      })),
      ...(q.multiSelect === true ? { multi: true } : {}),
    }))
    if (!questions.length) return { behavior: 'deny', message: 'Ask at least one question.' }
    this.asking++
    let answers: QuestionAnswer
    try {
      answers = await this.input.guard.question(questions, signal)
    } catch {
      // The same as skipping it.
    } finally {
      this.asking--
    }
    if (!signal.aborted && (answers === 'expired' || answers === 'wrote'))
      return { behavior: 'deny', message: answers === 'wrote' ? wroteReply : nobodyReplied }
    if (!answers || typeof answers === 'string' || signal.aborted)
      return { behavior: 'deny', message: 'The person skipped this question. Go on with your best judgement and say what you assumed.' }
    const given = questions.flatMap((q) => (answers[q.id]?.length ? [[q.question, answers[q.id].join(', ')]] : []))
    return { behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries(given) } }
  }

  /** One of HQ's own tools. */
  private async call(message: Fields, signal: AbortSignal): Promise<Fields> {
    const params = fields(message.params)
    const tool = this.input.tools.find((each) => each.group === 'hq' && each.name === params.name)
    const reply = (text: string, error: boolean, images: { mime: string; data: string }[] = []) => ({
      mcp_response: {
        jsonrpc: '2.0',
        id: message.id ?? 0,
        result: {
          content: [
            ...(text || !images.length ? [{ type: 'text', text }] : []),
            ...images.map((image) => ({ type: 'image', mimeType: image.mime, data: image.data })),
          ],
          ...(error ? { isError: true } : {}),
        },
      },
    })
    if (!tool) return reply('HQ has no tool with this name.', true)
    const id = str(fields(params._meta)['claudecode/toolUseId']) || `hq-${String(message.id)}`
    const stop = new AbortController()
    this.chat.channel.calls.set(String(message.id), stop)
    try {
      const result = await tool.run(params.arguments ?? {}, {
        id,
        signal: AbortSignal.any([signal, stop.signal]),
        progress: (text) => this.emit({ type: 'toolProgress', id, text }),
      })
      return reply(result.text, result.error === true, result.images)
    } catch {
      return reply('The tool failed and gave no reason.', true)
    } finally {
      this.chat.channel.calls.delete(String(message.id))
    }
  }
}

// ------------------------------------------------------------------- One chat

type Chat = {
  channel: Channel
  plan: string
  session: string
  /** What the host was last told to reopen this chat with. */
  token?: string
  /** Replies here are paid for one by one. */
  priced: boolean
  /** What each session had cost so far, shared by every chat. */
  costs: Map<string, number>
  idle?: NodeJS.Timeout
}

const levels: Record<string, string> = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise' }
const clouds: Record<string, string> = {
  bedrock: 'Amazon Bedrock', vertex: 'Google Vertex AI', foundry: 'Microsoft Foundry', gateway: 'your organisation’s gateway',
}
/** How Claude Code is signed in, in its own words and never with an account name. */
function signInWords(status: Fields) {
  const method = str(status.authMethod)
  const cloud = str(status.apiProvider)
  if (method === 'third_party' || (cloud && cloud !== 'firstParty')) return `Uses ${clouds[cloud] ?? 'a cloud provider'}, which bills each reply.`
  if (method === 'api_key') return 'Uses an API key, which is billed for each reply.'
  if (method === 'api_key_helper') return 'Uses the key helper in your Claude Code settings. Each reply may be billed.'
  if (method === 'oauth_token') return 'Uses an access token set in your shell or settings.'
  if (method === 'claude.ai') {
    const level = levels[str(status.subscriptionType).toLowerCase()]
    return level ? `Uses your Claude ${level} plan.` : 'Uses your Claude account.'
  }
  return 'Signed in through Claude Code.'
}

export function createClaudeDriver(deps: ClaudeDeps): Driver {
  const platform = deps.platform ?? process.platform
  const home = deps.home ?? homedir()
  const startMs = deps.startMs ?? 60_000
  const stopMs = deps.stopMs ?? 3000
  const chats = new Map<string, Chat>()
  const order = new Map<string, Promise<unknown>>()
  const live = new Set<Turn>()
  const costs = new Map<string, number>()
  let closing = false
  let known: { at: number; provider: HQProvider; priced: boolean } | undefined
  let checking: Promise<HQProvider> | undefined
  let priced = false
  let models: { at: number; list: HQModel[] } | undefined
  let listing: Promise<HQModel[]> | undefined

  /** One thing at a time for each chat: two copies must never hold one session. */
  function next<T>(sid: string, job: () => Promise<T>): Promise<T> {
    const result = (order.get(sid) ?? Promise.resolve()).then(job, job)
    const settled = result.then(() => undefined, () => undefined)
    order.set(sid, settled)
    void settled.then(() => {
      if (order.get(sid) === settled) order.delete(sid)
    })
    return result
  }

  async function drop(sid: string, chat = chats.get(sid)) {
    if (!chat) return
    if (chats.get(sid) === chat) chats.delete(sid)
    clearTimeout(chat.idle)
    await chat.channel.process.stop()
    costs.delete(chat.session)
  }

  // ------------------------------------------------------------- Looking at it

  /** Runs one short command of the app and returns what it printed. */
  async function ask(app: FoundApp, args: string[], ms = 15_000): Promise<{ code: number | null; text: string }> {
    const out: string[] = []
    const child = new LineProcess({
      file: app.file, args: [...app.args, ...args], env: app.env, cwd: tmpdir(), spawn: deps.spawn, platform, graceMs: deps.graceMs,
      onLine: (line) => out.push(line),
      onExit: () => undefined,
    })
    const timer = setTimeout(() => void child.stop(), ms)
    const end = await child.exited
    clearTimeout(timer)
    return { code: end.error ? null : end.code, text: out.join('\n') }
  }

  async function check(again: boolean): Promise<HQProvider> {
    const provider = (state: HQProvider['state'], more: Partial<HQProvider> = {}): HQProvider =>
      ({ id: 'claude-code', name, kind: 'app', state, ...more })
    let app: FoundApp | undefined
    try {
      app = await deps.find(again)
    } catch {
      app = undefined
    }
    if (!app) return provider('missing', { detail: 'Install Claude Code on this Mac, then check again.' })
    const [version, help, auth] = await Promise.all([ask(app, ['--version']), ask(app, ['--help']), ask(app, ['auth', 'status'])])
    const number = /\d+\.\d+\.\d+/.exec(version.text)?.[0]
    const shown = number ? { version: number } : {}
    if (version.code === null || help.code === null) return provider('offline', { ...shown, detail: say.start })
    if (needed.some((flag) => !help.text.includes(flag))) return provider('unsupported', { ...shown, detail: 'Update Claude Code, then check again.' })
    const status = parse(auth.text.slice(Math.max(0, auth.text.indexOf('{'))))
    if (!status) return provider('offline', { ...shown, detail: 'Claude Code didn’t say whether it is signed in. Check again.' })
    if (status.loggedIn !== true)
      return provider('signedOut', { ...shown, detail: 'Open Claude Code in Terminal and sign in there, then check again.' })
    priced = str(status.authMethod) !== 'claude.ai' && str(status.authMethod) !== 'oauth_token'
    return provider('ready', { ...shown, detail: signInWords(status) })
  }

  function status(refresh = false): Promise<HQProvider> {
    if (!refresh && known && deps.now() - known.at < 5 * 60_000) return Promise.resolve(known.provider)
    // After an answer that was no, the person has most likely just changed something.
    return (checking ??= check(refresh || (!!known && known.provider.state !== 'ready'))
      .catch((): HQProvider => ({ id: 'claude-code', name, kind: 'app', state: 'offline', detail: say.slow }))
      .then((provider) => {
        known = { at: deps.now(), provider, priced }
        return provider
      })
      .finally(() => {
        checking = undefined
      }))
  }

  function readModels(reply: Fields): HQModel[] {
    const list_ = list(reply.models).filter((m) => str(m.value)).map((m): HQModel => {
      const levels_ = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is string => typeof e === 'string' && efforts.has(e)) : []
      return {
        id: str(m.value),
        name: str(m.displayName) || str(m.value),
        ...(m.supportsEffort !== false && levels_.length ? { efforts: levels_ } : {}),
        images: true,
        tools: true,
        ...(/\[1m\]$/i.test(str(m.value)) ? { context: 1_000_000 } : {}),
        ...(m.value === 'default' ? { isDefault: true } : {}),
      }
    })
    if (list_.length && !list_.some((m) => m.isDefault)) list_[0].isDefault = true
    return list_
  }

  // --------------------------------------------------------------- Opening one

  function connect(app: FoundApp, args: string[], cwd: string, stray: () => void = () => undefined, textOnly = false) {
    return new Channel(app, launchArgs(platform, args, textOnly), cwd, { ...deps, platform }, stray)
  }
  /** Tells the app who the Bot is and that HQ is asked before every action. Nothing is sent to a model. */
  async function greet(channel: Channel, instructions: string): Promise<Fields> {
    const reply = await channel.request({
      subtype: 'initialize',
      sdkMcpServers: ['hq'],
      sdkMcpServerConfigs: { hq: { timeout: longAsk, alwaysLoad: true, disableAutoBackground: true } },
      // Sent here and not as an argument, where other programs could read it. Off, so an edit counts from the next message.
      ...(instructions.trim() ? { appendSystemPrompt: instructions } : {}),
      systemPromptSnapshot: false,
      hooks: { PreToolUse: [{ hookCallbackIds: [callback], onFailure: 'block' }] },
    }, startMs)
    // Without this HQ could not hold it to a Bot's access.
    if (reply.hook_on_failure_supported !== true || reply.hooks_applied !== true) throw problem('missingApp', say.update)
    const found = readModels(reply)
    if (found.length) models = { at: deps.now(), list: found }
    return reply
  }

  async function open(input: RunInput, app: FoundApp, folder: string, plan: string): Promise<Chat> {
    const session = randomUUID()
    const args = ['--no-session-persistence', '--session-id', session]
    if (input.model && input.model !== 'default') args.push('--model', input.model)
    if (input.effort && efforts.has(input.effort)) args.push('--effort', input.effort)
    const channel = connect(app, args, folder, () => {
      // Something it left running woke it up. No person asked for that and nobody is there to answer it.
      if (chats.get(input.sid) === chat) void drop(input.sid, chat)
    }, input.textOnly)
    channel.tools = input.tools.filter((tool) => tool.group === 'hq')
    const chat: Chat = { channel, plan, session, priced: known?.priced ?? priced, costs }
    costs.set(session, 0)
    chats.set(input.sid, chat)
    const stop = () => void drop(input.sid, chat)
    input.signal.addEventListener('abort', stop, { once: true })
    try {
      await greet(channel, input.instructions)
      if (channel.startup) throw startupProblem(channel.startup)
      return chat
    } catch (error) {
      await drop(input.sid, chat)
      if (channel.startup) throw startupProblem(channel.startup)
      throw error
    } finally {
      input.signal.removeEventListener('abort', stop)
    }
  }

  // --------------------------------------------------------------- Answering

  async function attempt(input: RunInput, resume: ReturnType<typeof readToken>, hold: (turn: Turn) => void): Promise<DriverEnd> {
    let rules: Rules
    try {
      rules = realRules({ home, folder: input.folder, platform, dataDir: deps.dataDir ?? path.join(home, 'hq-host'), skills: input.skills })
    } catch {
      throw problem('unknown', say.folder)
    }
    if (input.model.startsWith('-')) throw problem('badModel', say.model)
    const plan = planOf(input, rules.folder)
    let chat = chats.get(input.sid)
    // The process may only go on if it knows exactly what the host knows, and nothing about the Bot has changed.
    if (chat && (!resume || chat.token !== input.resume || chat.plan !== plan || !chat.channel.process.alive)) {
      await drop(input.sid, chat)
      chat = undefined
    }
    if (chat) clearTimeout(chat.idle)
    else {
      const app = await deps.find().catch(() => undefined)
      if (!app) throw problem('missingApp', say.missing)
      if (input.signal.aborted) return { reason: 'stopped' }
      // The only persistent conversation is HQ's. Rebuild from its history after a
      // restart, access or model change, idle timeout, or a legacy disk session.
      resume = undefined
      chat = await open(input, app, rules.folder, plan)
    }
    const own = new Set<string>()
    for (const file of [...input.message.files, ...input.history.flatMap((row) => row.files ?? [])]) {
      try { own.add(locate(file.path, rules).path) } catch { /* It is gone. */ }
    }
    const room = { left: picturesLimit }
    const earlier = resume ? unseen(input.history, resume.run) : input.history
    const before = earlier.length ? handoffText(earlier, 32_000) : ''
    const parts = [...(before ? [{ type: 'text', text: before }] : []), ...(await content(input.message, room))]
    if (input.signal.aborted) {
      await drop(input.sid, chat)
      return { reason: 'stopped' }
    }
    chat.channel.tools = input.tools.filter((tool) => tool.group === 'hq')
    const turn = new Turn(chat, input, rules, own, deps, room)
    const stop = () => void turn.stop(stopMs)
    chat.channel.listener = turn
    live.add(turn)
    input.signal.addEventListener('abort', stop, { once: true })
    hold(turn)
    // The exit has already been reported, so nothing else would end this.
    if (!turn.send(parts)) turn.exit(await chat.channel.process.exited)
    const end = await turn.done
    input.signal.removeEventListener('abort', stop)
    live.delete(turn)
    chat.channel.listener = undefined
    if (turn.broken || closing || !chat.channel.process.alive || end.reason !== 'done') await drop(input.sid, chat)
    else {
      const quiet = chat
      quiet.idle = setTimeout(() => {
        void next(input.sid, async () => {
          if (chats.get(input.sid) === quiet && !quiet.channel.listener) await drop(input.sid, quiet)
        })
      }, deps.idleMs ?? 10 * 60_000)
      quiet.idle.unref()
    }
    return end
  }

  async function answer(input: RunInput, hold: (turn: Turn) => void): Promise<DriverEnd> {
    if (closing || input.signal.aborted) return { reason: 'stopped' }
    const token = readToken(input.resume)
    const turnWasLive = !!token && chats.get(input.sid)?.token === input.resume
    const once = async (resume: typeof token): Promise<DriverEnd> => {
      try {
        return await attempt(input, resume, hold)
      } catch (error) {
        if (input.signal.aborted || closing) return { reason: 'stopped' }
        if (error instanceof Problem) return { reason: 'failed', error: { ...error.failure, clean: true } }
        return { reason: 'failed', error: { code: 'unknown', message: say.unknown, clean: true } }
      }
    }
    let end = await once(token)
    // The live conversation no longer fits. HQ's own copy of the chat starts a new one.
    const spoiled = end.reason === 'failed' && end.error.clean && (end.error.code === 'context' || end.error.message === say.unusable)
    if (token && turnWasLive && spoiled && !input.signal.aborted) end = await once(undefined)
    if (end.reason === 'failed' && end.error.code === 'signIn') known = undefined
    return end.reason === 'failed' ? { reason: 'failed', error: end.error } : { reason: end.reason }
  }

  return {
    id: 'claude-code',
    status,
    models(refresh = false) {
      if (!refresh && models && deps.now() - models.at < 60 * 60_000) return Promise.resolve(models.list)
      return (listing ??= (async () => {
        const app = await deps.find().catch(() => undefined)
        if (!app) throw new HostError('UNAVAILABLE', say.missing)
        const channel = connect(app, ['--no-session-persistence'], tmpdir())
        try {
          const found = readModels(await greet(channel, ''))
          if (!found.length) throw new HostError('UNAVAILABLE', 'Claude Code didn’t list any models. Update it, then try again.')
          return models?.list ?? found
        } catch (error) {
          if (error instanceof HostError) throw error
          const why = channel.startup ? startupProblem(channel.startup) : error
          throw new HostError('UNAVAILABLE', why instanceof Problem ? why.failure.message : say.slow)
        } finally {
          await channel.process.stop()
        }
      })().finally(() => {
        listing = undefined
      }))
    },
    run(input): DriverRun {
      let turn: Turn | undefined
      const done = next(input.sid, () => answer(input, (value) => {
        turn = value
      })).catch((): DriverEnd => ({ reason: 'failed', error: { code: 'unknown', message: say.unknown } }))
      return { done, steer: async (message) => (await turn?.steer(message)) ?? false }
    },
    release(sid) {
      void next(sid, () => drop(sid)).catch(() => undefined)
    },
    async close() {
      closing = true
      await Promise.all([...live].map((turn) => turn.stop(stopMs)))
      await Promise.all([...chats].map(([sid, chat]) => drop(sid, chat)))
      await Promise.all(order.values())
    },
  }
}
