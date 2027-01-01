import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path, { resolve } from 'node:path'
import { onThisComputer } from '../../../src/shared/computer'
import { allowed, nobodyAnswered, nobodyReplied, wroteInstead, wroteReply } from '../answers'
import { LineProcess, type FoundApp, type LineExit, type Spawn } from '../cli'
import { appTools, askLimit, isPrivate, laterNames, nearSkills, realPlace, runsLater, skillNote, visible, within } from '../policy'
import { handoffText } from '../prompt'
import { homePrograms } from '../shell'
import type {
  AddedMessage, ApprovalAnswer, ApprovalAsk, Driver, DriverEnd, DriverFailure, DriverRun, Fields, HostQuestion, HostTool, HostUsage, HQModel, HQProvider, RunInput,
} from '../types'

// Codex, installed by the person, run through its own `codex app-server`. One process serves every chat: requests carry a
// thread id and so does everything it reports. HQ's transcript stays the truth, and a Codex thread is a copy it can lose.

export type CodexDeps = {
  /** Finds the program again each time one starts, so an update or a new install is picked up. `again` asks the shell anew. */
  find(again?: boolean): Promise<FoundApp | undefined>
  /** HQ's own version, which Codex shows in its logs. */
  version: string
  spawn?: Spawn
  now?: () => number
  platform?: NodeJS.Platform
  home?: string
  /** HQ's own data, which no Bot may open. */
  dataDir?: string
  /** For tests. */
  limits?: Partial<typeof defaults>
}

const minute = 60_000
const defaults = {
  /** Codex uses memory while it waits, so it goes after this long without work. Its chats go with it, so not too soon. */
  idleMs: 60 * minute,
  /** No event at all for this long, with nothing running and nothing asked, means the reply is lost. */
  silentMs: 15 * minute,
  requestMs: minute,
  /** How long a stopped turn may take to say so. */
  stopMs: 5000,
  graceMs: 2000,
}

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const fields = (value: unknown): Fields => (isFields(value) ? value : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const string = (value: unknown) => (typeof value === 'string' ? value : '')
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)

const words = {
  missing: 'Install Codex on this Mac, then check again.',
  signedOut: 'Open Terminal, run “codex login” and finish signing in there. Then check again.',
  old: 'This version of Codex is too old for HQ. Update Codex, then check again.',
  start: 'Codex could not start. Open Terminal and run “codex” to see why.',
}
const plain = (text: string) => onThisComputer(text, process.platform)

/** A thread ends with its process, so a new one often gets a copy. This much is still a small part of what a model holds. */
const handoffLimit = 120_000

/** `<thread>:<instructions>:<tools>:<marks>`. `h`: Codex never saved this thread. `1`: it was told of new instructions. */
const tokenText = (thread: string, instructions: string, tools: string, updated: boolean) =>
  [thread, instructions, tools, updated ? 'h1' : 'h'].join(':')
function readToken(token = '') {
  const [id, instructionsKey, tools, marks = ''] = token.split(':')
  // HQ once let Codex save its threads, and those showed up in the ChatGPT app.
  return { id, instructionsKey, tools, updated: marks.endsWith('1'), kept: !!id && !marks.startsWith('h') }
}

/** An answer from Codex that says no. */
class CodexError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message)
  }
}
/** Codex went away, or took too long to answer. */
class Gone extends Error {
  constructor(readonly slow = false) {
    super(slow ? 'Codex did not answer in time.' : 'Codex stopped.')
  }
}

// ------------------------------------------------------------------ Failures

const failure = (code: DriverFailure['code'], message: string): DriverFailure => ({ code, message })

function resetTime(limits: Fields, now: number) {
  const windows = [fields(limits.primary), fields(limits.secondary)]
    .filter((window) => number(window.usedPercent) >= 100 && number(window.resetsAt) * 1000 > now)
    .map((window) => number(window.resetsAt) * 1000)
  if (!windows.length) return ''
  const at = Math.max(...windows)
  const day = at - now > 20 * 60 * minute
  return ' It resets ' + new Intl.DateTimeFormat(undefined, {
    ...(day ? { weekday: 'long' } : {}), hour: 'numeric', minute: '2-digit',
  }).format(at) + '.'
}

/** One plain sentence for a turn that failed. The app's own text can hold anything, so it is read and never shown. */
export function codexFailure(error: unknown, limits: Fields = {}, now = Date.now()): DriverFailure {
  const { codexErrorInfo: info, message: raw } = fields(error)
  const text = string(raw)
  const name = typeof info === 'string' ? info : (Object.keys(fields(info))[0] ?? '')
  // A provider in the person's own Codex settings can name the variable that holds its key.
  const variable = /missing environment variable:?\s*[`'"“]?([A-Za-z_]\w{0,63})\b/i.exec(text)?.[1]
  if (variable) return failure('signIn', `Your Codex settings need ${variable}, which isn’t set in your shell. Set it there, then check Codex again.`)
  const status = number(fields(fields(info)[name]).httpStatusCode) || Number(/\b(?:status|http)[: ]+(\d{3})\b/i.exec(text)?.[1] ?? 0)
  switch (name) {
    case 'usageLimitExceeded':
      return failure('planLimit', 'Your Codex plan has no use left right now.' + resetTime(limits, now))
    case 'apiKeySpendLimitExceeded':
    case 'projectSpendLimitExceeded':
    case 'organizationSpendLimitExceeded':
    case 'gatewaySpendLimitExceeded':
    case 'sessionBudgetExceeded':
      return failure('billing', 'The account Codex uses has reached its spending limit.')
    case 'rateLimitExceeded':
      return failure('rateLimit', 'Codex is getting too many requests. Wait a minute and send this again.')
    case 'contextWindowExceeded':
      return failure('context', 'This chat is too long for the model. Start a new chat or choose a model with more room.')
    case 'modelNotFound':
      return failure('badModel', 'Codex can’t use this model with your account. Choose another one.')
    case 'unauthorized':
      return failure('signIn', 'Codex is signed out. ' + words.signedOut)
    case 'cyberPolicy':
    case 'bioPolicy':
    case 'misalignmentPolicyViolation':
    case 'inferenceHookDenied':
      return failure('refused', 'Codex declined to answer this message.')
    case 'tooManyDenials':
      return failure('refused', 'Codex stopped because too many of its requests were refused.')
    case 'sandboxError':
      return failure('unknown', plain('Codex could not set up its safe area for commands on this Mac.'))
  }
  if (status === 401 || status === 403 || /not logged in|sign(?:ed)? in again|please log ?in|refresh token/i.test(text))
    return failure('signIn', 'Codex is signed out. ' + words.signedOut)
  if (status === 402 || /insufficient[_ ]quota|billing|out of credits/i.test(text))
    return failure('billing', 'The account Codex uses has no credit left.')
  if (status === 429) return failure('rateLimit', 'Codex is getting too many requests. Wait a minute and send this again.')
  if (status === 404 || /model.{0,80}(?:not (?:found|supported|exist)|does not exist|requires a newer version)/i.test(text))
    return failure('badModel', 'Codex can’t use this model with your account. Choose another one.')
  if (/context (?:window|length)|too long/i.test(text))
    return failure('context', 'This chat is too long for the model. Start a new chat or choose a model with more room.')
  if (status >= 500 || ['serverOverloaded', 'internalServerError', 'policyCapacityUnavailable', 'flexUnavailable'].includes(name))
    return failure('provider', 'The Codex service has a problem right now. Try again in a few minutes.')
  if (['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts'].includes(name))
    return failure('offline', 'Codex can’t reach its service. Check your internet connection and try again.')
  if (status >= 400 || name === 'badRequest') return failure('provider', 'The Codex service did not accept this message.')
  return failure('unknown', 'Codex could not finish this reply.')
}

// ------------------------------------------------------------------- Process

type Reply = { done(result: Fields): void; fail(error: Error): void }
/** One running `codex app-server`. */
class Server {
  readonly runs = new Map<string, Run>()
  /** Threads this process has open, with the settings it opened them with. */
  readonly loaded = new Map<string, string>()
  version = ''
  limits: Fields = {}
  /** What it wrote when it went away. Read for known problems, never shown. */
  tail = ''
  gone = false
  private next = 0
  private waiting = new Map<number, Reply>()
  private readonly asked = new Map<unknown, AbortController>()
  private readonly app: LineProcess

  readonly platform: NodeJS.Platform
  /** What it must be able to read of itself. */
  readonly program: string

  constructor(found: FoundApp, private readonly deps: CodexDeps, private readonly limitsMs: typeof defaults, onGone: () => void) {
    this.platform = deps.platform ?? process.platform
    const real = realOr(found.args[0] ?? found.file)
    // An update moves the link to a new version, and this process starts its own helpers later. A tool manager's link goes
    // by the name it was started with, so that one stays.
    const file = !found.args.length && this.platform !== 'win32' && /^codex/i.test(path.basename(real)) ? real : found.file
    this.program = programRoot(real, realOr(deps.home ?? homedir()), realOr(found.env.CODEX_HOME || path.join(deps.home ?? homedir(), '.codex')))
    this.app = new LineProcess({
      ...found,
      file,
      // These apply to HQ's copy only. The person's own settings file is read, never changed.
      args: [...found.args, 'app-server', '-c', 'notify=[]', '-c', 'approvals_reviewer="user"'],
      cwd: found.env.HOME || found.env.USERPROFILE || homedir(),
      graceMs: limitsMs.graceMs,
      ...(deps.spawn ? { spawn: deps.spawn } : {}),
      onLine: (line) => this.read(line),
      onExit: (end) => {
        this.gone = true
        this.tail = end.tail
        onGone()
        for (const reply of this.waiting.values()) reply.fail(new Gone())
        this.waiting.clear()
        for (const control of this.asked.values()) control.abort()
        this.asked.clear()
        for (const run of [...this.runs.values()]) run.lost(end)
      },
    })
  }

  async open() {
    const hello = await this.request('initialize', {
      clientInfo: { name: 'hq', title: 'HQ', version: this.deps.version },
      // HQ's own tools (`dynamicTools`) need this.
      capabilities: { experimentalApi: true, requestAttestation: false },
    }, 30_000)
    this.version = /\/(\d+\.\d+[\w.-]*)/.exec(string(hello.userAgent))?.[1] ?? ''
    this.app.send({ method: 'initialized' })
  }

  /** `take` runs before the next line is read, so nothing that follows an answer can arrive too early. */
  request(method: string, params: Fields, ms = this.limitsMs.requestMs, take?: (result: Fields) => void): Promise<Fields> {
    return new Promise((done, fail) => {
      const id = ++this.next
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        fail(new Gone(true))
      }, ms)
      this.waiting.set(id, {
        done: (result) => {
          clearTimeout(timer)
          take?.(result)
          done(result)
        },
        fail: (error) => {
          clearTimeout(timer)
          fail(error)
        },
      })
      if (this.gone || !this.app.send({ id, method, params })) {
        const reply = this.waiting.get(id)
        this.waiting.delete(id)
        reply?.fail(new Gone())
      }
    })
  }

  stop() {
    return this.app.stop()
  }

  private read(line: string) {
    let message: Fields
    try {
      message = fields(JSON.parse(line))
    } catch {
      // A stray line of text is not worth a turn.
      return
    }
    const { id, method } = message
    if (typeof method === 'string') {
      if (id === undefined) this.notice(method, fields(message.params))
      else void this.serve(id, method, fields(message.params))
      return
    }
    const reply = typeof id === 'number' ? this.waiting.get(id) : undefined
    if (!reply) return
    this.waiting.delete(id as number)
    if (message.error !== undefined) {
      const error = fields(message.error)
      reply.fail(new CodexError(number(error.code), string(error.message), error.data))
    } else reply.done(fields(message.result))
  }

  private notice(method: string, params: Fields) {
    const thread = string(params.threadId)
    if (method === 'account/rateLimits/updated') this.limits = fields(params.rateLimits)
    else if (method === 'thread/closed') this.loaded.delete(thread)
    else if (method === 'serverRequest/resolved') this.asked.get(params.requestId)?.abort()
    if (thread) this.runs.get(thread)?.event(method, params)
  }

  /** Every request gets an answer. One left open would hold the turn for ever. */
  private async serve(id: unknown, method: string, params: Fields) {
    const control = new AbortController()
    this.asked.set(id, control)
    let answer: Fields | undefined
    try {
      answer = await answerFor(this.runs.get(string(params.threadId ?? params.conversationId)), method, params, control.signal)
    } catch {
      answer = refusals[method]?.()
    }
    this.asked.delete(id)
    this.app.send(
      answer
        ? { id, result: answer }
        : { id, error: { code: -32601, message: 'HQ does not support this request.' } },
    )
  }
}

/** What Codex hears when nobody can say yes. */
const refusals: Record<string, () => Fields> = {
  'item/commandExecution/requestApproval': () => ({ decision: 'decline' }),
  'item/fileChange/requestApproval': () => ({ decision: 'decline' }),
  'item/permissions/requestApproval': () => ({ permissions: {}, scope: 'turn' }),
  'item/tool/requestUserInput': () => ({ answers: {} }),
  'mcpServer/elicitation/request': () => ({ action: 'decline', content: null, _meta: null }),
  'item/tool/call': () => ({ contentItems: [{ type: 'inputText', text: 'This tool is not available now.' }], success: false }),
  // Older versions ask with these.
  execCommandApproval: () => ({ decision: 'denied' }),
  applyPatchApproval: () => ({ decision: 'denied' }),
}
async function answerFor(run: Run | undefined, method: string, params: Fields, signal: AbortSignal): Promise<Fields | undefined> {
  const no = refusals[method]?.()
  if (!no || !run) return no
  return run.waitFor(async () => {
    switch (method) {
      case 'item/commandExecution/requestApproval':
        return { decision: await run.command(params, signal) }
      case 'item/fileChange/requestApproval':
        return { decision: await run.files(params, signal) }
      case 'item/permissions/requestApproval':
        return (await run.permissions(params, signal)) ?? no
      case 'item/tool/requestUserInput':
        return { answers: await run.question(params, signal) }
      case 'item/tool/call':
        return run.tool(params, signal)
    }
    return no
  })
}

// ---------------------------------------------------------------------- Runs

type Item = { type: string; fields: Fields; output: string; open: boolean }
/** What a tool shows of its output while it runs. */
const liveSize = 4000

class Run implements DriverRun {
  readonly done: Promise<DriverEnd>
  thread = ''
  /** The turn Codex is working on. */
  turn = ''
  private settle!: (end: DriverEnd) => void
  private ended = false
  private server?: Server
  private items = new Map<string, Item>()
  /** The messages of the current step, in order. A tool starts a new step. */
  private step: { id: string; text: string }[] = []
  /** All that was written for a message, also in earlier steps. */
  private said = new Map<string, string>()
  private wrote = false
  private worked = false
  private summarised = new Set<string>()
  private before?: Fields
  private pending = 0
  private lastEvent = 0
  private watch?: NodeJS.Timeout
  private token = ''
  private started: Promise<boolean>
  private setStarted!: (ok: boolean) => void
  private finished: Promise<void>
  private setFinished!: () => void
  private result?: DriverEnd

  constructor(
    readonly input: RunInput,
    private readonly now: () => number,
    private readonly limits: typeof defaults,
  ) {
    this.done = new Promise((done) => (this.settle = done))
    this.started = new Promise((done) => (this.setStarted = done))
    this.finished = new Promise((done) => (this.setFinished = done))
  }

  // ------------------------------------------------------------ Start and end

  async start(platform: NodeJS.Platform, prepare: (input: RunInput) => Promise<{ server: Server; config: Fields; key: string }>) {
    const { input } = this
    let asked = false
    try {
      if (input.signal.aborted) return this.end({ reason: 'stopped' })
      // Workspace-write on Windows and Linux limits writes but cannot contain reads.
      // Ask for this reply only, before opening a thread or disclosing any history.
      if (platform !== 'darwin' && input.guard.access !== 'full') {
        const decision = await input.guard.approve({
          kind: 'access', always: true,
          title: 'Allow Codex to read outside this Bot’s folder?',
          detail: 'On this computer, Codex can read files you can access and share their contents with its provider. Allow this for one reply?',
        }, input.signal)
        if (input.signal.aborted || decision === 'stopped') return this.end({ reason: 'stopped' })
        if (!allowed(decision)) return this.end(this.fail({ code: 'refused', message: 'Codex did not receive the message. Choose another model to keep reads inside the Bot’s folder.' }))
      }
      const { server, config, key } = await prepare(input)
      this.server = server
      if (input.signal.aborted) return this.end({ reason: 'stopped' })
      const fresh = await this.openThread(server, config, key)
      if (input.signal.aborted) return this.end({ reason: 'stopped' })
      const stop = () => this.stop()
      input.signal.addEventListener('abort', stop, { once: true })
      try {
        asked = true
        await this.startTurn(server, fresh)
        if (input.signal.aborted) this.stop()
        this.watchSilence()
        await this.finished
        // A stop still has this reply's commands to end.
        await this.stopping
      } finally {
        input.signal.removeEventListener('abort', stop)
      }
      this.end(this.result ?? { reason: 'stopped' })
    } catch (error) {
      // It may still take the message later. Nobody would see that reply, so it must not happen.
      if (asked && error instanceof Gone && error.slow && this.server && this.server.runs.size <= 1) await this.server.stop()
      this.end(this.result ?? this.problem(error))
    }
  }

  private problem(error: unknown): DriverEnd {
    if (this.input.signal.aborted) return { reason: 'stopped' }
    if (error instanceof Unready) return { reason: 'failed', error: { ...error.failure, clean: !this.wrote && !this.worked } }
    if (error instanceof CodexError) {
      // A server that never heard of a method or a setting is an old one.
      const old = /unknown (?:variant|field)|missing field|method not found|requires experimentalApi/i.test(error.message)
      return this.fail(old ? failure('missingApp', words.old) : codexFailure({ message: error.message, codexErrorInfo: fields(error.data).codexErrorInfo }))
    }
    if (error instanceof Gone)
      return this.fail(failure('provider', error.slow ? 'Codex took too long to answer. Try again.' : 'Codex stopped unexpectedly. Try again.'))
    return this.fail(failure('unknown', 'Codex could not finish this reply.'))
  }
  private fail(error: DriverFailure): DriverEnd {
    return { reason: 'failed', error: { ...error, clean: !this.wrote && !this.worked } }
  }

  private end(end: DriverEnd) {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.watch)
    this.setStarted(false)
    for (const [id, item] of this.items) {
      if (!item.open) continue
      item.open = false
      // Codex may answer while a command goes on in the background, such as a server it started.
      const left = end.reason === 'done'
      this.input.emit({ type: 'toolEnd', id, ok: left, output: item.output || (left ? 'Still running.' : 'Stopped before it finished.') })
    }
    if (this.server?.runs.get(this.thread) === this) this.server.runs.delete(this.thread)
    this.settle(end)
  }

  /** The process went away. */
  lost(end: LineExit) {
    this.result ??= this.input.signal.aborted
      ? { reason: 'stopped' }
      : this.fail(failure('provider', end.error === 'tooLong' ? 'Codex sent more than HQ can read at once.' : 'Codex stopped unexpectedly. Try again.'))
    this.setFinished()
  }

  private async openThread(server: Server, config: Fields, key: string): Promise<boolean> {
    const { input } = this
    const tools = input.tools.filter((tool) => tool.group === 'hq')
    const toolsKey = digest(tools.map((tool) => [tool.name, tool.description, tool.inputSchema]))
    const told = digest(input.instructions)
    const access = accessFor(input, server.platform)
    const common = {
      cwd: input.folder,
      model: input.model,
      approvalPolicy: access.approvalPolicy,
      approvalsReviewer: 'user',
      ...access.thread,
      config,
    }
    // An older Codex ignores rules it does not know and would go by the person's own settings.
    const held = (result: Fields) => {
      if (!('permissions' in access.thread) || fields(result.activePermissionProfile).id === profileName) return
      server.loaded.delete(this.thread)
      throw new CodexError(0, 'unknown field permissions')
    }
    const { id, instructionsKey, tools: oldTools, updated, kept } = readToken(input.resume)
    // A thread keeps the tools it was made with. Others need a new one. A thread that is no longer open is gone, since
    // Codex never saved it. HQ still has the chat, so a new one gets a copy.
    if (id && oldTools === toolsKey && server.loaded.has(id)) {
      const attach = () => {
        this.thread = id
        // Once a change was sent, going back to the first text is a change too.
        this.newInstructions = instructionsKey !== told || updated
        this.token = tokenText(id, instructionsKey, toolsKey, this.newInstructions)
        server.runs.set(id, this)
      }
      if (server.loaded.get(id) === key) {
        attach()
        return false
      }
      try {
        held(await server.request('thread/resume', { threadId: id, excludeTurns: true, ...common }, undefined, () => {
          server.loaded.set(id, key)
          attach()
        }))
        return false
      } catch (error) {
        if (!(error instanceof CodexError)) throw error
      }
      if (input.signal.aborted) return true
    }
    held(await server.request('thread/start', {
      ...common,
      // Codex shares its saved chats with the ChatGPT app and its own window. A Bot's chat belongs in HQ only.
      ephemeral: true,
      developerInstructions: input.instructions,
      dynamicTools: tools.map((tool) => ({
        type: 'function', name: tool.name, description: tool.description, inputSchema: tool.inputSchema,
      })),
    }, undefined, (result) => {
      this.thread = string(fields(result.thread).id)
      this.token = tokenText(this.thread, told, toolsKey, false)
      server.loaded.set(this.thread, key)
      server.runs.set(this.thread, this)
    }))
    if (!this.thread) throw new CodexError(0, 'missing field thread')
    if (id && kept) void server.request('thread/archive', { threadId: id }).catch(() => undefined)
    return true
  }
  private newInstructions = false

  private async startTurn(server: Server, fresh: boolean) {
    const { input } = this
    const access = accessFor(input, server.platform)
    const before = fresh ? handoffText(input.history, handoffLimit) : (input.missed ?? '')
    this.lastEvent = this.now()
    await server.request('turn/start', {
      threadId: this.thread,
      input: [
        ...(before ? [{ type: 'text', text: before, text_elements: [] }] : []),
        ...inputOf(input.message),
      ],
      cwd: input.folder,
      model: input.model,
      ...(input.effort ? { effort: input.effort } : {}),
      summary: 'auto',
      approvalPolicy: access.approvalPolicy,
      approvalsReviewer: 'user',
      ...access.turn,
      // Codex keeps the instructions a thread began with, whatever a resume says. This is how it hears of new ones, and it
      // adds them to the chat only when they differ from the last ones.
      ...(this.newInstructions
        ? {
            additionalContext: {
              hq_instructions: {
                kind: 'application',
                value: 'Your instructions, notes or access changed. These replace every earlier version.\n\n' + input.instructions,
              },
            },
          }
        : {}),
    }, undefined, (result) => {
      if (!this.turn) this.begun(string(fields(result.turn).id))
    })
  }

  private begun(turn: string) {
    // Codex can put a turn of its own in place of the one HQ asked for. The newest is the one that ends the reply.
    if (turn && !this.result) this.turn = turn
    if (!this.token) return
    // Codex holds nothing worth coming back to before the first turn.
    this.input.emit({ type: 'resume', token: this.token })
    this.token = ''
    this.setStarted(true)
  }

  private watchSilence() {
    if (this.ended) return
    const quiet = this.now() - this.lastEvent
    // A long command or an open question is not a lost reply.
    const busy = this.pending > 0 || [...this.items.values()].some((item) => item.open)
    if (!busy && quiet >= this.limits.silentMs) {
      this.result ??= this.fail(failure('provider', 'Codex stopped answering. Try again.'))
      this.stop()
      return
    }
    this.watch = setTimeout(() => this.watchSilence(), Math.max(20, Math.min(minute, busy ? minute : this.limits.silentMs - quiet)))
    this.watch.unref?.()
  }

  // -------------------------------------------------------------- Stop and steer

  private stopping?: Promise<void>
  stop() {
    // `start` asks again once the turn has a name.
    if (!this.server || !this.turn) return
    this.stopping ??= this.halt(this.server)
  }
  private async halt(server: Server) {
    const interrupt = (turnId: string) =>
      server.request('turn/interrupt', { threadId: this.thread, turnId }, this.limits.stopMs)
    try {
      await interrupt(this.turn)
    } catch (error) {
      // Codex moved on to another turn and says which.
      const found = error instanceof CodexError ? foundTurn(error.message) : undefined
      if (found) await interrupt(found).catch(() => undefined)
    }
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<boolean>((done) => (timer = setTimeout(() => done(true), this.limits.stopMs)))
    const stuck = await Promise.race([this.finished.then(() => false), late])
    clearTimeout(timer)
    if (stuck) {
      // It ignored the stop. Ending the process is the only way to be sure nothing goes on, unless others need it.
      if (server.runs.size <= 1) await server.stop()
      else server.loaded.delete(this.thread)
    } else await this.endCommands(server)
    this.result ??= { reason: 'stopped' }
    this.setFinished()
  }

  /** Codex leaves commands running after a stop. End this reply's own, and nothing an earlier one left on purpose. */
  private async endCommands(server: Server) {
    const mine = [...this.items].filter(([, item]) => item.type === 'commandExecution')
    if (!mine.length || server.gone) return
    const processes = new Set(mine.map(([, item]) => string(item.fields.processId)).filter(Boolean))
    try {
      const { data } = await server.request('thread/backgroundTerminals/list', { threadId: this.thread, limit: 100 }, this.limits.stopMs)
      await Promise.all(
        list(data).map(fields)
          .filter((one) => this.items.has(string(one.itemId)) || processes.has(string(one.processId)))
          .map((one) => server.request('thread/backgroundTerminals/terminate', { threadId: this.thread, processId: one.processId }, this.limits.stopMs)),
      )
    } catch {
      // An older Codex has no such list. Its commands end with the process.
    }
  }

  /** Messages Codex accepted and has not read yet. */
  private added: string[] = []
  /** It says itself when it reads a message. An older one doesn't. */
  private says = false
  /** The next thing it starts is the first that can answer the message. */
  private heardMore() {
    if (!this.says && this.added.length) this.took(this.added)
  }
  private took(ids: string[]) {
    this.added = this.added.filter((id) => !ids.includes(id))
    this.step = []
    this.input.emit({ type: 'steered', ids })
  }
  async steer(message: AddedMessage): Promise<boolean> {
    if (!(await this.started)) return false
    const send = async (turnId: string) => {
      // A slow answer is not a no: sent again, the model would read the message twice. The end of the reply ends the wait.
      const params = { threadId: this.thread, expectedTurnId: turnId, clientUserMessageId: message.id, input: inputOf(message) }
      await this.server!.request('turn/steer', params, 30 * minute, () => {
        this.added.push(message.id)
      })
      return true
    }
    if (this.ended || this.result || this.stopping || !this.turn) return false
    try {
      return await send(this.turn)
    } catch (error) {
      const found = error instanceof CodexError ? foundTurn(error.message) : undefined
      return found && !this.ended ? send(found).catch(() => false) : false
    }
  }

  // --------------------------------------------------------------------- Events

  event(method: string, params: Fields) {
    if (this.ended) return
    // Opening a thread repeats what its last turn reported.
    if (params.turnId !== undefined && params.turnId !== null && params.turnId !== this.turn) return
    this.lastEvent = this.now()
    const id = string(params.itemId)
    switch (method) {
      case 'turn/started':
        return this.begun(string(fields(params.turn).id))
      case 'item/agentMessage/delta':
        return this.write(id, string(params.delta))
      case 'item/reasoning/summaryPartAdded':
        if (number(params.summaryIndex) > 0) this.input.emit({ type: 'thinking', delta: '\n\n' })
        return
      case 'item/reasoning/summaryTextDelta':
        this.summarised.add(id)
        if (string(params.delta)) this.input.emit({ type: 'thinking', delta: string(params.delta) })
        return
      case 'item/reasoning/textDelta':
        // Open models send their whole reasoning. A summary, when there is one, says the same in fewer words.
        if (!this.summarised.has(id) && string(params.delta)) this.input.emit({ type: 'thinking', delta: string(params.delta) })
        return
      case 'item/commandExecution/outputDelta': {
        const item = this.items.get(id)
        if (!item?.open) return
        item.output = (item.output + string(params.delta)).slice(-liveSize)
        this.input.emit({ type: 'toolProgress', id, text: item.output })
        return
      }
      case 'item/fileChange/patchUpdated': {
        const item = this.items.get(id)
        if (item && Array.isArray(params.changes)) item.fields = { ...item.fields, changes: params.changes }
        return
      }
      case 'item/started':
        return this.itemStarted(fields(params.item))
      case 'item/completed':
        return this.itemDone(fields(params.item))
      case 'thread/tokenUsage/updated':
        return this.usage(fields(params.tokenUsage))
      case 'model/rerouted':
        if (string(params.toModel)) this.input.emit({ type: 'notice', text: `Codex answered this with ${string(params.toModel)}.` })
        return
      case 'error':
        if (params.willRetry !== true) this.lastError = params.error
        return
      case 'turn/completed':
        return this.turnDone(fields(params.turn))
      case 'thread/closed':
      case 'thread/deleted':
        this.result ??= this.fail(failure('unknown', 'Codex closed this chat. Send the message again.'))
        return this.setFinished()
    }
  }
  private lastError: unknown

  private write(id: string, delta: string) {
    if (!delta) return
    this.wrote = true
    if (this.step.at(-1)?.id !== id) this.heardMore()
    let part = this.step.at(-1)
    if (part?.id !== id) {
      // Codex can send several messages in one step.
      if (part) this.input.emit({ type: 'text', delta: '\n\n' })
      this.step.push((part = { id, text: '' }))
    }
    part.text += delta
    this.said.set(id, (this.said.get(id) ?? '') + delta)
    this.input.emit({ type: 'text', delta })
  }
  /** The whole message follows its pieces. It replaces them and is never added to them. */
  private finishText(id: string, text: string) {
    const said = this.said.get(id) ?? ''
    if (!text || text === said) return
    const part = this.step.find((one) => one.id === id)
    if (text.startsWith(said)) return this.write(id, text.slice(said.length))
    this.said.set(id, text)
    if (part) {
      part.text = text
      this.input.emit({ type: 'textSnapshot', text: this.step.map((one) => one.text).join('\n\n') })
    }
  }

  private itemStarted(item: Fields) {
    const id = string(item.id)
    if (item.type === 'userMessage') {
      this.says ||= 'clientId' in item
      if (string(item.clientId)) this.took([string(item.clientId)])
      return
    }
    const tool = toolOf(item)
    if (!id || !tool || this.items.has(id)) return
    this.heardMore()
    this.worked = true
    this.step = []
    this.items.set(id, { type: string(item.type), fields: item, output: '', open: true })
    this.input.emit({ type: 'toolStart', id, name: tool.name, input: tool.input })
  }

  private itemDone(item: Fields) {
    const id = string(item.id)
    const type = string(item.type)
    if (type === 'agentMessage') {
      const questions = list(item.questions).map((one) => string(fields(one).question)).filter((one) => one && !string(item.text).includes(one))
      return this.finishText(id, [string(item.text), ...questions].filter(Boolean).join('\n\n'))
    }
    if (type === 'reasoning') {
      // Some models send a summary only when it is whole.
      const summary = list(item.summary).filter((one) => typeof one === 'string').join('\n\n')
      if (summary && !this.summarised.has(id)) this.input.emit({ type: 'thinking', delta: summary })
      return
    }
    if (type === 'contextCompaction')
      return this.input.emit({ type: 'notice', text: 'Codex shortened the earlier part of this chat to make room.' })
    const tool = toolOf(item)
    if (!id || !tool) return
    // Quick ones are reported only once they are over.
    if (!this.items.has(id)) this.itemStarted(item)
    const saved = this.items.get(id)!
    if (!saved.open) return
    saved.open = false
    saved.fields = item
    const { ok, output } = outcomeOf(item, saved.output, this.unanswered.get(id))
    const ms = number(item.durationMs)
    this.input.emit({ type: 'toolEnd', id, ok, output, ...(ms ? { ms } : {}) })
  }

  private usage(usage: Fields) {
    const total = fields(usage.total)
    const last = fields(usage.last)
    // The total covers the whole thread. What came before this reply was counted then.
    const since = (key: string) => number(total[key]) - number(this.before![key])
    this.before ??= Object.fromEntries(Object.keys(total).map((key) => [key, number(total[key]) - number(last[key])]))
    const value: HostUsage = { input: since('inputTokens'), output: since('outputTokens') }
    if (since('cachedInputTokens') > 0) value.cached = since('cachedInputTokens')
    if (since('reasoningOutputTokens') > 0) value.reasoning = since('reasoningOutputTokens')
    if (!value.input && !value.output) return
    if (number(last.totalTokens)) value.context = number(last.totalTokens)
    this.input.emit({ type: 'usage', usage: value })
  }

  private turnDone(turn: Fields) {
    const id = string(turn.id)
    // A thread can finish an older turn late.
    if (this.turn && id && id !== this.turn) return
    this.begun(id)
    // The answer can come with the turn and nowhere else.
    const messages = list(turn.items).map(fields).filter((item) => item.type === 'agentMessage')
    if (!this.wrote || (this.worked && !this.step.length)) for (const item of messages) if (!this.said.has(string(item.id))) this.itemDone(item)
    const status = string(turn.status)
    const error = turn.error ?? this.lastError
    this.result ??=
      this.input.signal.aborted
        ? { reason: 'stopped' }
        : status === 'completed'
          ? this.wrote
            ? { reason: 'done' }
            : this.fail(failure('provider', 'Codex finished without writing an answer.'))
          : this.fail(status === 'interrupted' && !error
            ? failure('unknown', 'Codex ended this reply early.')
            : codexFailure(error, this.server?.limits, this.now()))
    this.setFinished()
  }

  // -------------------------------------------------------------------- Requests

  /** Marks the reply as busy, so a long wait for a person is not taken for silence. */
  async waitFor<T>(work: () => Promise<T>): Promise<T> {
    this.pending++
    try {
      return await work()
    } finally {
      this.pending--
      this.lastEvent = this.now()
    }
  }
  private signal(signal: AbortSignal) {
    return AbortSignal.any([this.input.signal, signal])
  }
  private get over() {
    return this.ended || !!this.result || this.input.signal.aborted
  }

  /** What nobody said yes or no to, and why. */
  private unanswered = new Map<string, string>()
  /**
   * Codex tells its model that the person rejected whatever HQ declines, and a decision has no room for a reason. So
   * the reason goes into the turn first, and the model reads both together.
   */
  private async tell(text: string) {
    await this.server?.request('turn/steer', {
      threadId: this.thread, expectedTurnId: this.turn,
      input: [{ type: 'text', text: '[From HQ, not from the person] ' + text, text_elements: [] }],
    }, 10_000).catch(() => undefined)
  }
  /** Codex hears a plain yes for this one action. HQ keeps the answers that cover a whole chat, by its own exact rules. */
  private async allowed(ask: ApprovalAsk, item: string, signal: AbortSignal) {
    if (this.over) return 'cancel'
    if (this.input.guard.access === 'full' && !ask.always) return 'accept'
    // Nobody can judge what is not shown whole.
    if (ask.detail.length > askLimit) return 'decline'
    const answer = await this.input.guard.approve(ask, this.signal(signal)).catch((): ApprovalAnswer => 'stopped')
    if (this.over) return 'cancel'
    if ((answer === 'expired' || answer === 'wrote') && !signal.aborted) {
      const why = answer === 'wrote' ? wroteInstead : nobodyAnswered
      this.unanswered.set(item, why)
      await this.tell(why + ' Where this chat says that the user rejected it, that is not what happened.\n\nThe request was: ' + ask.title + '\n' + ask.detail.slice(0, 2000))
      if (this.over) return 'cancel'
    }
    return allowed(answer) ? 'accept' : 'decline'
  }

  async command(params: Fields, signal: AbortSignal): Promise<unknown> {
    const item = fields(this.items.get(string(params.itemId))?.fields)
    const command = string(params.command) || string(item.command)
    const cwd = string(params.cwd) || string(item.cwd) || this.input.folder
    const network = fields(params.networkApprovalContext)
    const extra = permissionLines(fields(params.additionalPermissions))
    const typing = params.kind === 'writeStdin'
    if (!command && !string(network.host)) return 'decline'
    const offered = list(params.availableDecisions)
    if (offered.length && !offered.includes('accept')) return 'decline'
    const site = string(network.host)
    // Codex tried it in the sandbox and wants to run it again without.
    const again = !!string(params.approvalId) && !typing && !site
    const outside = again || this.input.guard.access === 'folder'
    const reason = string(params.reason)
    const detail = [
      site && `Connect to ${visible(site)}${string(network.protocol) ? ` (${visible(string(network.protocol))})` : ''}`,
      command && visible(command),
      command && 'In ' + visible(cwd),
      extra.length && 'It also asks for:\n' + extra.join('\n'),
      again ? 'It did not finish within the limits of the Bot’s folder. This runs it again without them.'
        : reason && 'The Bot says: ' + visible(reason),
    ].filter(Boolean).join('\n\n')
    return this.allowed({
      kind: site ? 'access' : 'command',
      title: site ? 'Let a command use the internet' : typing ? 'Type into a running command'
        : outside ? 'Run a command outside its folder limits' : 'Run a command',
      detail,
      ...(command ? { command: visible(command), cwd: visible(cwd) } : {}),
      // An answer is kept only for the plain command. More rights, a site or typed text are a new question each time. So is
      // a second try when the first answer covered the folder alone, or a command whose files the Bot may change unasked.
      ...(command && !site && !typing && !extra.length && !again && this.input.guard.access === 'ask' ? { remember: 'command:' + cwd + '\n' + command } : {}),
    }, string(params.itemId), signal)
  }

  async files(params: Fields, signal: AbortSignal): Promise<unknown> {
    const { folder } = this.input
    const root = string(params.grantRoot)
    const changes = list(this.items.get(string(params.itemId))?.fields.changes).map(fields).map((change) => {
      const kind = typeof change.kind === 'string' ? { type: change.kind } : fields(change.kind)
      return {
        path: resolve(folder, string(change.path)),
        named: !!string(change.path),
        type: string(kind.type),
        to: string(kind.move_path) && resolve(folder, string(kind.move_path)),
        diff: string(change.diff),
      }
    })
    // Never say yes to a change nobody saw.
    if (!root && (!changes.length || changes.some((change) => !change.named))) return 'decline'
    const real = (path: string) => {
      try {
        return realPlace(path)
      } catch {
        return undefined
      }
    }
    const base = real(folder)
    const rules = { home: homedir(), dataDir: '', folder: base ?? folder, platform: process.platform }
    const kept = this.input.skills && (real(this.input.skills.root) ?? this.input.skills.root)
    const inSkills = (place: string) => !!kept && nearSkills(real(place) ?? place, kept, process.platform)
    const careful = (place: string) => isPrivate(place, rules) || runsLater(place, rules) || inSkills(place)
    const skill = root ? inSkills(resolve(folder, root)) : changes.some((change) => inSkills(change.path) || (change.to && inSkills(change.to)))
    if (this.input.guard.access === 'folder' && !root) {
      const free = (path: string) => {
        const place = real(path)
        return !!base && !!place && within(base, place, process.platform) && !careful(place)
      }
      if (changes.every((change) => free(change.path) && (!change.to || free(change.to)))) return this.over ? 'cancel' : 'accept'
    }
    const names: Record<string, string> = { add: 'Create', delete: 'Delete', update: 'Change' }
    const reason = string(params.reason)
    const only = changes.length === 1 && !root && !changes[0].to ? real(changes[0].path) : undefined
    return this.allowed({
      kind: 'files',
      title: root ? 'Change files in a folder' : changes.length > 1 ? `Change ${changes.length} files`
        : changes[0].type === 'add' ? 'Create a file' : changes[0].type === 'delete' ? 'Delete a file' : 'Change a file',
      detail: [
        root && 'Any file in ' + visible(root),
        ...changes.map((change) =>
          `${names[change.type] ?? 'Change'} ${visible(change.path)}${change.to ? '\nMove it to ' + visible(change.to) : ''}\n\n${visible(change.diff)}`.trimEnd()),
        reason && 'The Bot says: ' + visible(reason),
      ].filter(Boolean).join('\n\n'),
      ...(skill ? { note: skillNote, always: true as const } : {}),
      ...(only && changes[0].type !== 'delete' && !careful(only) ? { remember: 'file:' + only } : {}),
    }, string(params.itemId), signal)
  }

  async permissions(params: Fields, signal: AbortSignal): Promise<Fields | undefined> {
    if (this.input.textOnly) return
    const wanted = Object.fromEntries(Object.entries(fields(params.permissions)).filter(([, value]) => isFields(value)))
    const lines = permissionLines(wanted)
    if (!lines.length) return
    // One yes here would cover every write of this reply. A person decides about each change to a skill.
    const { skills } = this.input
    if (skills && writable(wanted).some((place) => nearSkills(realOr(resolve(this.input.folder, place)), realOr(skills.root), process.platform))) return
    const reason = string(params.reason)
    const answer = await this.allowed({
      kind: 'access',
      title: 'Give more access for this reply',
      detail: [lines.join('\n'), reason && 'The Bot says: ' + visible(reason)].filter(Boolean).join('\n\n'),
    }, string(params.itemId), signal)
    return answer === 'accept' ? { permissions: wanted, scope: 'turn' } : undefined
  }

  async question(params: Fields, signal: AbortSignal): Promise<Fields> {
    // An answer goes into the chat as plain text, so HQ never asks for a secret this way.
    const questions = list(params.questions).map(fields).filter((one) => string(one.id) && string(one.question) && one.isSecret !== true)
      .map((one): HostQuestion => {
        const options = list(one.options).map(fields).filter((option) => string(option.label))
          .map((option) => ({ label: string(option.label), ...(string(option.description) ? { description: string(option.description) } : {}) }))
        return {
          id: string(one.id), question: string(one.question),
          ...(string(one.header) ? { header: string(one.header) } : {}),
          ...(options.length ? { options } : {}),
        }
      })
    if (!questions.length || this.over) return {}
    const answers = await this.input.guard.question(questions, this.signal(signal))
    // Codex has no other word for this than an answer, so it says itself whom it is from.
    if (answers === 'expired' || answers === 'wrote') {
      const why = answers === 'wrote' ? wroteReply : nobodyReplied
      return Object.fromEntries(questions.map(({ id }) => [id, { answers: ['[From HQ, not from the person] ' + why] }]))
    }
    return Object.fromEntries(Object.entries(answers ?? {}).map(([id, value]) => [id, { answers: value }]))
  }

  async tool(params: Fields, signal: AbortSignal): Promise<Fields> {
    const id = string(params.callId)
    const tool: HostTool | undefined = this.input.tools.find((one) => one.group === 'hq' && one.name === params.tool)
    const reply = (text: string, ok: boolean, images: { mime: string; data: string }[] = []) => ({
      contentItems: [
        { type: 'inputText', text: text || (ok ? 'Done.' : 'It failed.') },
        ...images.map((image) => ({ type: 'inputImage', imageUrl: `data:${image.mime};base64,${image.data}` })),
      ],
      success: ok,
    })
    if (this.over) return reply('Stopped.', false)
    if (!tool) return reply('There is no such tool.', false)
    this.worked = true
    const both = this.signal(signal)
    const work = tool.run(params.arguments, {
      id,
      signal: both,
      progress: (text) => {
        if (this.items.get(id)?.open) this.input.emit({ type: 'toolProgress', id, text })
      },
    }).catch(() => ({ text: 'The tool failed and gave no reason.', error: true, images: undefined }))
    // A tool that ignores a stop must not hold it up.
    const stopped = new Promise<undefined>((done) => {
      if (both.aborted) done(undefined)
      else both.addEventListener('abort', () => done(undefined), { once: true })
    })
    const result = await Promise.race([work, stopped])
    return result ? reply(result.text, !result.error, result.images) : reply('Stopped before it finished.', false)
  }
}

/** “expected active turn id `a` but found `b`” */
export const foundTurn = (message: string) => /but found\s+[`'"“]?([\w-]+)/i.exec(message)?.[1]

/** The paths a request for more access wants to write. A pattern counts as the folder it starts in. */
function writable(value: Fields) {
  const { write, entries } = fields(value.fileSystem)
  const place = (wanted: unknown) => {
    if (typeof wanted === 'string') return wanted
    const { path: exact, pattern, value: special } = fields(wanted)
    if (string(exact)) return string(exact)
    if (string(pattern)) return path.dirname(string(pattern).split(/[*?[{]/)[0] + 'x')
    // The Bot's folder and temporary ones hold no skills. Any other name could stand for the whole disk.
    return ['project_roots', 'tmpdir', 'slash_tmp', 'minimal'].includes(string(fields(special).kind)) ? '' : path.parse(homedir()).root
  }
  return [...list(write), ...list(entries).map(fields).filter((entry) => entry.access === 'write').map((entry) => entry.path)]
    .map(place).filter(Boolean)
}
function permissionLines(value: Fields): string[] {
  const { read, write, entries } = fields(value.fileSystem)
  const paths = (word: string, items: unknown) => list(items).map((path) => `${word} ${visible(string(path) || JSON.stringify(path))}`)
  const known = [
    ...(fields(value.network).enabled === true ? ['Use the internet'] : []),
    ...paths('Read', read),
    ...paths('Read and write', write),
    ...list(entries).map(fields).map((entry) => {
      const { path, pattern, value: special } = fields(entry.path)
      const word = entry.access === 'write' ? 'Read and write' : entry.access === 'deny' ? 'Never open' : 'Read'
      return `${word} ${visible(string(path) || string(pattern) || JSON.stringify(special ?? entry.path))}`
    }),
  ]
  // Newer versions may ask for things HQ has no words for. Show them as they are.
  const rest = Object.keys(value).filter((key) => !['network', 'fileSystem'].includes(key) && value[key] !== null)
  return [...known, ...rest.map((key) => visible(`${key}: ${JSON.stringify(value[key])}`))]
}

// ---------------------------------------------------------------- Items as tools

const unwrap = (value: unknown) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value))
function toolOf(item: Fields): { name: string; input: unknown } | undefined {
  switch (item.type) {
    case 'commandExecution':
      return { name: 'run_command', input: { command: item.command, cwd: item.cwd } }
    case 'fileChange':
      return {
        name: 'edit_files',
        input: { changes: list(item.changes).map(fields).map(({ path, kind, diff }) => ({ path, kind: fields(kind).type ?? kind, diff })) },
      }
    case 'mcpToolCall':
      return { name: [string(item.server), string(item.tool)].filter(Boolean).join('.') || 'tool', input: item.arguments ?? {} }
    case 'dynamicToolCall':
      return { name: string(item.tool) || 'tool', input: item.arguments ?? {} }
    case 'webSearch': {
      const action = fields(item.action)
      return string(action.url)
        ? { name: 'fetch_page', input: { url: action.url } }
        : { name: 'web_search', input: { query: string(item.query) || string(action.query) } }
    }
    case 'imageView':
      return { name: 'read_file', input: { path: item.path } }
    case 'imageGeneration':
      return { name: 'make_picture', input: { prompt: string(item.revisedPrompt) } }
    case 'collabAgentToolCall':
      return { name: 'helper', input: { action: item.tool, prompt: string(item.prompt) } }
  }
  return
}
function outcomeOf(item: Fields, live: string, unanswered?: string): { ok: boolean; output: string } {
  const status = string(item.status)
  if (status === 'declined') return { ok: false, output: unanswered ?? 'This was not allowed.' }
  const ok = status !== 'failed'
  switch (item.type) {
    case 'commandExecution': {
      const code = item.exitCode
      const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : live
      const failed = typeof code === 'number' && code !== 0
      return { ok: ok && !failed, output: failed ? `${output.trimEnd()}\n(Ended with code ${code})`.trimStart() : output }
    }
    case 'dynamicToolCall': {
      const text = list(item.contentItems).map((one) => string(fields(one).text)).filter(Boolean).join('\n')
      return { ok: ok && item.success !== false, output: text }
    }
    case 'mcpToolCall': {
      const problem = string(fields(item.error).message)
      const text = list(fields(item.result).content).map((one) => string(fields(one).text)).filter(Boolean).join('\n')
      return { ok: ok && !problem, output: problem || text || unwrap(fields(item.result).structuredContent) }
    }
    case 'imageGeneration':
      return { ok: ok && !isFields(item.failure), output: string(item.savedPath) }
  }
  return { ok, output: ok ? '' : 'It failed.' }
}

// ------------------------------------------------------------------- Settings

/**
 * The nearest Codex has to HQ's levels, checked against 0.180. “Untrusted” makes every edit and every command ask, reading
 * ones too, unless the person's own Codex rules allow it. “On request” works in the folder and asks only to leave it. In
 * both the sandbox holds a command to the folder, without internet, and more is a second question. A read-only sandbox
 * would ask twice for every command that writes.
 *
 * On a Mac HQ's own rules (`profile`) also hold what a command may read. Codex cannot do that on Windows, and it is not
 * checked on Linux, so there a command can read whatever the person can.
 */
export function accessFor({ guard, folder }: Pick<RunInput, 'guard' | 'folder'>, platform: NodeJS.Platform = process.platform) {
  if (guard.access === 'full')
    return { approvalPolicy: 'never', thread: { sandbox: 'danger-full-access' }, turn: { sandboxPolicy: { type: 'dangerFullAccess' } } }
  const approvalPolicy = guard.access === 'folder' ? 'on-request' : 'untrusted'
  if (platform === 'darwin') return { approvalPolicy, thread: { permissions: profileName }, turn: { permissions: profileName } }
  return {
    approvalPolicy,
    thread: { sandbox: 'workspace-write' },
    // Programs need their own temporary folder. /tmp is shared with everything else on the computer.
    turn: { sandboxPolicy: { type: 'workspaceWrite', writableRoots: [folder], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: true } },
  }
}

const profileName = 'hq-bot'
// Where macOS and installers keep programs. The home folder is not among them.
const programFolders = ['/opt', '/usr/local', '/Library/Developer', '/Library/Frameworks', '/Library/Java', '/Applications', '/etc']
/** What a command may touch without a question: its folder, and programs to read. All else is refused, and then Codex asks. */
export function profile({ home, dataDir, program, skills = [] }: { home: string; dataDir?: string; program?: string; skills?: string[] }): Fields {
  const readable = [...programFolders, ...homePrograms.map((name) => path.join(home, name)), ...(program ? [program] : []), ...skills.map(realOr)]
  return {
    filesystem: {
      ':minimal': 'read',
      ...Object.fromEntries(readable.filter((one) => existsSync(one)).map((one) => [one, 'read'])),
      ':workspace_roots': { '.': 'write', ...Object.fromEntries(laterNames.map((name) => [name, 'read'])) },
      ':tmpdir': 'write',
      // Without this line anyone's /tmp could be written.
      ':slash_tmp': 'read',
      // A refusal holds even after a person said yes, so it is kept for the one place that is never open.
      ...(dataDir ? { [realOr(dataDir)]: 'deny' } : {}),
    },
    network: { enabled: false },
  }
}
const realOr = (place: string) => {
  try {
    return realPlace(place)
  } catch {
    return place
  }
}

/** What Codex must be able to read of itself, or its own edits and pictures fail. Never a folder that holds other things. */
export function programRoot(file: string, home: string, sessions = path.join(home, '.codex')): string {
  const packages = file.lastIndexOf('/node_modules/')
  if (packages >= 0) return file.slice(0, packages + '/node_modules'.length)
  const dir = path.dirname(file)
  const named = (one: string) => {
    const rest = path.relative(home, one)
    return /codex/i.test(rest.startsWith('..') ? one : rest) && !within(one, sessions, 'darwin') && !within(one, home, 'darwin')
  }
  return [...(path.basename(dir) === 'bin' ? [path.dirname(dir)] : []), dir].find(named) ?? file
}
const inputOf = (message: RunInput['message']): Fields[] => {
  const others = message.files.filter((file) => !file.image)
  const text = [message.text, others.length ? 'Attached files:\n' + others.map((file) => file.path).join('\n') : ''].filter(Boolean).join('\n\n')
  return [
    ...(text ? [{ type: 'text', text, text_elements: [] }] : []),
    ...message.files.filter((file) => file.image).map((file) => ({ type: 'localImage', path: file.path })),
  ]
}

/** Codex is not there or cannot be used. */
class Unready extends Error {
  constructor(readonly failure: DriverFailure, readonly state: HQProvider['state'], readonly detail: string) {
    super(detail)
  }
}

// --------------------------------------------------------------------- Driver

export function createCodexDriver(deps: CodexDeps): Driver {
  const now = deps.now ?? Date.now
  const limits = { ...defaults, ...deps.limits }
  const platform = deps.platform ?? process.platform
  const home = realOr(deps.home ?? homedir())
  let server: Server | undefined
  let opening: Promise<Server> | undefined
  let closing: Promise<void> = Promise.resolve()
  let closed = false
  let idle: NodeJS.Timeout | undefined
  /** Runs, status checks and anything else that needs the process. */
  let users = 0
  const active = new Set<Run>()
  /** Which thread belongs to which chat, for `release`. */
  const threads = new Map<string, string>()
  let known: { at: number; value: HQProvider } | undefined
  let catalog: { at: number; models: HQModel[] } | undefined
  /** Someone wants a new look, so the next start asks the shell too. */
  let again = false

  const base = { id: 'codex', name: 'Codex', kind: 'app' } as const

  async function connect(): Promise<Server> {
    if (closed) throw new Gone()
    if (server && !server.gone) return server
    return (opening ??= (async () => {
      await closing
      const found = await deps.find(again)
      again = false
      if (!found)
        throw new Unready(failure('missingApp', plain('Codex is not installed on this Mac.')), 'missing', plain(words.missing))
      if (closed) throw new Gone()
      const next: Server = new Server(found, deps, limits, () => {
        if (server === next) server = undefined
      })
      try {
        await next.open()
      } catch (error) {
        await next.stop()
        const old = error instanceof CodexError || /unrecognized subcommand|unexpected argument/i.test(next.tail)
        throw new Unready(
          failure('missingApp', old ? words.old : words.start), old ? 'unsupported' : 'offline', old ? words.old : words.start,
        )
      }
      if (closed) {
        await next.stop()
        throw new Gone()
      }
      return (server = next)
    })().finally(() => {
      opening = undefined
    }))
  }

  function shut(): Promise<void> {
    const old = server
    server = undefined
    if (old) closing = Promise.all([closing, old.stop()]).then(() => undefined)
    return closing
  }

  function rest() {
    clearTimeout(idle)
    if (closed || users > 0 || !server) return
    idle = setTimeout(async () => {
      const current = server
      if (!current || users > 0) return
      // A server the Bot left running on purpose would end with Codex.
      const busy = await Promise.all([...current.loaded.keys()].map((threadId) =>
        current.request('thread/backgroundTerminals/list', { threadId, limit: 1 }, 5000).then(({ data }) => list(data).length > 0, () => false)))
      if (users > 0 || server !== current) return
      if (busy.includes(true)) rest()
      else void shut()
    }, limits.idleMs)
    idle.unref?.()
  }
  async function use<T>(work: (server: Server) => Promise<T>): Promise<T> {
    users++
    clearTimeout(idle)
    try {
      return await work(await connect())
    } finally {
      users--
      rest()
    }
  }

  /** The person's own tool servers, plugins and hooks were set up for their work in Codex, so they stay out of HQ's Bots. */
  async function settings(current: Server, input: RunInput) {
    let servers: string[] = []
    try {
      // Without the folder: what a project there says about Codex is not the person's own setting.
      const { config } = await current.request('config/read', {})
      servers = Object.keys(fields(fields(config).mcp_servers))
    } catch (error) {
      if (!(error instanceof CodexError)) throw error
    }
    let skills: string[] = []
    try {
      // The Bot's folder counts here, since a project can bring skills as well.
      const { data } = await current.request('skills/list', { cwds: [input.folder], forceReload: true })
      skills = [...new Set(list(data).flatMap((one) => list(fields(one).skills)).map((one) => string(fields(one).name)).filter(Boolean))].sort()
    } catch (error) {
      if (!(error instanceof CodexError)) throw error
    }
    const config: Fields = {
      // A Bot has the skills it was given in HQ. Without its name here, one of these still loads when a message names it.
      skills: { include_instructions: false, bundled: { enabled: false }, config: skills.map((name) => ({ name, enabled: false })) },
      mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
      agents: { enabled: false },
      // An unknown name here is ignored, so older and newer versions both take this.
      features: {
        hooks: false, apps: false, plugins: false, goals: false, memories: false, tool_suggest: false, browser_use: false,
        computer_use: false, in_app_browser: false,
        ...(input.textOnly ? { shell_tool: false, unified_exec: false, apply_patch_freeform: false, multi_agent: false } : {}),
        // Without this an unreachable service is tried for ever, and the person sees nothing.
        unbounded_connection_retries: false,
      },
      // HQ has already put the Bot's instructions together.
      project_doc_max_bytes: 0,
      // Codex doesn't ask before it opens a page, so with connected apps it keeps to what is saved already.
      web_search: input.textOnly ? 'disabled' : input.guard.access === 'ask' || (input.guard.access === 'folder' && (input.guard.apps?.() || input.tools.some((tool) => appTools.includes(tool.name)))) ? 'cached' : 'live',
      // A project can bring a `.codex` folder with programs to start. Codex would run them outside every limit and write
      // down that the person trusts the folder. Nobody said so.
      projects: Object.fromEntries([...new Set([input.folder, realOr(input.folder)])].map((folder) => [folder, { trust_level: 'untrusted' }])),
      ...(platform === 'darwin'
        ? { permissions: { [profileName]: profile({ home, dataDir: deps.dataDir, program: current.program, skills: input.skills?.folders }) } }
        : { sandbox_workspace_write: { network_access: false, writable_roots: [] } }),
    }
    // Leaving Full access opens the thread again, so its answer shows that the limits are back.
    return { config, key: digest([config, input.guard.access === 'full']) }
  }
  async function prepare(input: RunInput) {
    let current = await connect()
    const made = await settings(current, input)
    const open = current.loaded.get(input.resume?.split(':')[0] ?? '')
    // An open thread keeps its settings. A new process takes the new ones, when nobody else is using this one.
    if (open !== undefined && open !== made.key && users === 1 && server === current) {
      await shut()
      current = await connect()
    }
    return { server: current, ...made }
  }

  async function readStatus(refresh: boolean): Promise<HQProvider> {
    // Codex reads its sign-in once, when it starts. Only a new one sees what happened in Terminal since.
    if ((refresh || known?.value.state === 'signedOut') && users === 0 && !opening) {
      clearTimeout(idle)
      again = true
      await shut()
    }
    try {
      return await use(async (current) => {
        const { account: value, requiresOpenaiAuth: needed } = await current.request('account/read', { refreshToken: false }, 20_000)
        const account = fields(value)
        const about = { ...base, ...(current.version ? { version: current.version } : {}) }
        if (!isFields(value) && needed !== false) return { ...about, state: 'signedOut', detail: words.signedOut }
        const plan = string(account.planType)
        const detail =
          account.type === 'chatgpt'
            ? `Signed in with ChatGPT${plan && plan !== 'unknown' ? ` (${plan[0].toUpperCase()}${plan.slice(1).replaceAll('_', ' ')} plan)` : ''}.`
            : account.type === 'apiKey' ? 'Signed in with an API key. Use is billed to that key.'
            : account.type === 'amazonBedrock' ? 'Signed in with Amazon Bedrock.'
            : account.type === 'gcp' ? 'Signed in with Google Cloud.'
            : 'Uses the service in your own Codex settings.'
        return { ...about, state: 'ready', detail }
      })
    } catch (error) {
      if (error instanceof Unready) return { ...base, state: error.state, detail: error.detail }
      if (error instanceof CodexError) return { ...base, state: 'unsupported', detail: words.old }
      return { ...base, state: 'offline', detail: 'Codex did not answer. Check again in a moment.' }
    }
  }

  let checking: Promise<HQProvider> | undefined
  return {
    id: 'codex',

    async status(refresh = false) {
      const age = known ? now() - known.at : Infinity
      if (!refresh && known && age < (known.value.state === 'ready' ? 5 * minute : 10_000)) return known.value
      return (checking ??= readStatus(refresh).then((value) => {
        known = { at: now(), value }
        return value
      }).finally(() => {
        checking = undefined
      }))
    },

    async models(refresh = false) {
      if (!refresh && catalog && now() - catalog.at < 10 * minute) return catalog.models
      const models = await use(async (current) => {
        const all: HQModel[] = []
        let cursor: string | undefined
        for (let page = 0; page < 10; page++) {
          const { data, nextCursor } = await current.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }, 30_000)
          for (const one of list(data).map(fields)) {
            const id = string(one.model) || string(one.id)
            if (!id || one.hidden === true || all.some((model) => model.id === id)) continue
            const efforts = list(one.supportedReasoningEfforts)
              .map((effort) => (typeof effort === 'string' ? effort : string(fields(effort).reasoningEffort))).filter(Boolean)
            all.push({
              id, name: string(one.displayName) || id, tools: true,
              ...(efforts.length ? { efforts } : {}),
              // A catalog without this list comes from before pictures were optional.
              images: Array.isArray(one.inputModalities) ? one.inputModalities.includes('image') : true,
              ...(one.isDefault === true ? { isDefault: true } : {}),
            })
          }
          cursor = string(nextCursor)
          if (!cursor) break
        }
        return all
      })
      catalog = { at: now(), models }
      return models
    },

    run(input) {
      const run = new Run(input, now, limits)
      users++
      clearTimeout(idle)
      active.add(run)
      void run.done.then((end) => {
        active.delete(run)
        users--
        if (run.thread) threads.set(input.sid, run.thread)
        // The next check must not say “ready” from memory.
        if (end.reason === 'failed' && end.error.code === 'signIn') known = undefined
        rest()
      })
      void run.start(platform, prepare)
      return run
    },

    async tidy(tokens) {
      const kept = tokens.filter((token) => readToken(token).kept)
      if (!kept.length) return []
      return use(async (current) => {
        const done: string[] = []
        for (const token of kept) {
          try {
            await current.request('thread/archive', { threadId: readToken(token).id })
          } catch (error) {
            if (!(error instanceof CodexError)) return done
            // Too busy, or broken for now: tried again next time. Any other answer means deleted or archived already.
            if (error.code === -32001 || error.code === -32603) continue
          }
          done.push(token)
        }
        return done
      }).catch(() => [])
    },

    release(sid) {
      const threadId = threads.get(sid)
      threads.delete(sid)
      const current = server
      if (!threadId || !current || current.gone || !current.loaded.has(threadId) || current.runs.has(threadId)) return
      current.loaded.delete(threadId)
      void current.request('thread/backgroundTerminals/clean', { threadId }).catch(() => undefined)
        .then(() => current.request('thread/unsubscribe', { threadId })).catch(() => undefined)
    },

    async close() {
      closed = true
      clearTimeout(idle)
      await opening?.catch(() => undefined)
      await shut()
      await Promise.all([...active].map((run) => run.done))
    },
  }
}
