import { fallbackChanged } from '../../../src/shared/hqFallbacks'
import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import type { HQModel, HQProvider, HQProviderID } from '../../../src/shared/hqHost'
import type {
  AddedMessage,
  Driver,
  DriverEnd,
  DriverFailure,
  DriverRun,
  Fields,
  HostFile,
  HostMessage,
  HostTool,
  HostUsage,
  RunInput,
  ToolResult,
} from '../types'
import { IdleError, serverEvents, type ServerEvent } from './sse'
import { HostError } from '../types'

// ------------------------------------------------------------ What an adapter sees

/** What HQ knows about a model beyond what a window needs. */
export type ModelInfo = HQModel & {
  /** Most tokens one reply may have. */
  output?: number
  /** Takes `thinking: {type:'adaptive'}`. */
  adaptive?: boolean
  /** Takes reasoning settings. */
  reasoning?: boolean
  /** Listed by a server nearby, but answered by its maker's own service. */
  remote?: boolean
}
/** The part of a model that windows see. */
export const plainModel = ({ output: _o, adaptive: _a, reasoning: _r, remote: _e, ...model }: ModelInfo): HQModel => model
export type Picture = { mime: string; data: string }
export type StepCall = {
  id: string
  name: string
  input: unknown
  /** Set when the arguments were not usable. The call is answered with this and never run. */
  problem?: string
}
export type StepResult = { id: string; name: string; text: string; error?: boolean; images: Picture[] }
export type Turn =
  | { role: 'user'; text: string; images: Picture[] }
  | {
      role: 'assistant'
      text: string
      calls: StepCall[]
      /** The provider's own blocks, only when the same provider and model made them. */
      native?: unknown
      /** Made during this run, so its reasoning still matches what came before it. */
      fresh: boolean
    }
  | { role: 'results'; results: StepResult[] }

/** What a server turned down before. Each one is left out from then on. */
export type Without = { usage?: boolean; summary?: boolean; effort?: boolean }
export type StepRequest = {
  model: ModelInfo
  effort?: string
  instructions: string
  turns: Turn[]
  tools: HostTool[]
  without: Without
}
export type Sink = { text(delta: string): void; thinking(delta: string): void }
export type Step = {
  text: string
  calls: StepCall[]
  native?: unknown
  /** `continue` asks for the rest of the same answer. */
  stop: 'done' | 'tools' | 'length' | 'refused' | 'continue' | 'discard'
  usage?: HostUsage
}
export interface StepReader {
  event(event: ServerEvent): void
  /** For servers that answer with one JSON object although a stream was asked for. */
  whole?(body: unknown): void
  /** The answer is complete, though more bookkeeping may follow. */
  readonly complete: boolean
  /** Nothing more is coming. */
  readonly closed: boolean
  /** Throws a `ProviderProblem` when the stream ended before the answer did. */
  step(): Step
}
export interface ModelAdapter {
  /** Relative to the address, starting with a slash. */
  readonly path: string
  headers(key: string | undefined): Record<string, string>
  body(request: StepRequest): Fields
  /** `ids` holds every call id used so far, so a server that repeats them can be corrected. */
  reader(sink: Sink, ids: ReadonlySet<string>): StepReader
}

/** What went wrong with a request. `detail` is the server's own text: it is matched here and never shown or logged. */
export class ProviderProblem extends Error {
  constructor(
    readonly kind: 'http' | 'stream' | 'network' | 'idle' | 'cut' | 'shape',
    readonly info: {
      status?: number
      type?: string
      code?: string
      param?: string
      detail?: string
      wait?: number
      again?: boolean
    } = {},
  ) {
    super(kind)
    this.name = 'ProviderProblem'
  }
}

export const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
export const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
export const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

/** Pulls the useful parts out of the error shapes servers use. */
export function problemFrom(kind: 'http' | 'stream', body: unknown, status?: number): ProviderProblem {
  const outer = isFields(body) ? body : {}
  const error = isFields(outer.error) ? outer.error : outer
  const details = isFields(error.details) ? error.details : {}
  const numeric = num(error.code)
  return new ProviderProblem(kind, {
    status: status ?? numeric,
    type: str(error.type),
    code: str(details.error_code) ?? str(error.code),
    param: str(error.param),
    detail: str(error.message) ?? str(outer.error) ?? str(outer.message) ?? str(outer.detail),
  })
}

/** Strict: a call runs only with a complete JSON object. */
export function parseCall(id: string, name: string, raw: string): StepCall {
  // Some servers send nothing at all for a tool without inputs.
  if (!raw.trim()) return { id, name, input: {} }
  try {
    const input: unknown = JSON.parse(raw)
    if (isFields(input)) return { id, name, input }
  } catch {
    // Answered below.
  }
  return { id, name, input: {}, problem: 'The input was not a complete JSON object, so nothing ran. Send it again.' }
}

// ------------------------------------------------------------ Plain failures

const contextWords =
  /context.{0,20}(length|window|size|limit)|prompt is too long|too many tokens|maximum context|exceeds? the (model|available)|input is too long/i

export function failureOf(problem: ProviderProblem, name: string, local: boolean): DriverFailure {
  const { status, type = '', code = '', detail = '' } = problem.info
  const known = type + ' ' + code
  const fail = (c: DriverFailure['code'], message: string): DriverFailure => ({ code: c, message })
  if (problem.kind === 'network')
    return fail(
      'offline',
      local ? `${name} isn’t answering. Open it, then try again.` : `HQ couldn’t reach ${name}. Check your connection.`,
    )
  if (problem.kind === 'idle') return fail('provider', `${name} stopped answering.`)
  if (problem.kind === 'cut') return fail('provider', `The reply from ${name} was cut off.`)
  if (problem.kind === 'shape') return fail('provider', `${name} sent an answer HQ couldn’t read.`)
  if (/context_length|request_too_large/.test(known) || status === 413 || contextWords.test(detail))
    return fail('context', 'This chat is too long for the model. Start a new chat or choose a model with more room.')
  // Some accounts out of credit answer 400 or 403 and only say why in words.
  const unpaid = status === 403 && /budget|spend|credit|key limit|limit exceeded/i.test(detail)
  if (/insufficient_quota|billing|credit/.test(known) || status === 402 || unpaid || /credit balance/i.test(detail))
    return fail('billing', `Your ${name} account is out of credit or has a billing problem.`)
  if (/refus|content_(filter|policy)|moderation/.test(known) || (status === 403 && /moderation|flagged/i.test(detail)))
    return fail('refused', `${name} declined to answer this message.`)
  if (status === 401 || /authentication|invalid_api_key/.test(known))
    return fail('signIn', `${name} didn’t accept the saved key. Add it again in Settings.`)
  if (status === 429 || /rate_limit/.test(known))
    return fail('rateLimit', `${name} is limiting requests right now. Try again in a few minutes.`)
  if (status === 404 || /model_not_found|not_found/.test(known))
    return fail('badModel', `${name} doesn’t offer this model to you. Choose another one.`)
  if (status === 403 || /permission/.test(known))
    return fail('signIn', `The saved ${name} key isn’t allowed to do this.`)
  if (status === undefined || status >= 500 || /overloaded|server_error|api_error|timeout/.test(known))
    return fail('provider', `${name} is having trouble right now. Try again in a few minutes.`)
  return fail('provider', `${name} couldn’t use this request. Try another model.`)
}

// A transport failure, an error in a successful stream, or an account/policy refusal never authorizes a handoff.
function rejectedModel(problem: ProviderProblem, failure: DriverFailure) {
  if (problem.kind !== 'http') return false
  const { status, type, code, detail } = problem.info
  if (/quota|billing|budget|credit|spend|payment|plan.limit|permission|authenticat|access.denied|policy|moderat|safety/i.test([type, code, detail].join(' '))) return false
  if (failure.code === 'rateLimit') return status === 429
  if (failure.code === 'badModel') return status === 404 || (status === 400 && code === 'model_not_found')
  return failure.code === 'provider' && (status === 503 || status === 529 ||
    (status === 400 && (code === 'model_unavailable' || type === 'model_unavailable')))
}

function mayRetry(problem: ProviderProblem): boolean {
  if (problem.kind === 'network' || problem.kind === 'cut') return true
  if (problem.kind !== 'http' && problem.kind !== 'stream') return false
  const { status, type = '', code = '', again } = problem.info
  if (again === false || /insufficient_quota|billing|spend/.test(type + code)) return false
  if (status === undefined) return /overloaded|rate_limit|server_error|api_error|timeout/.test(type + ' ' + code)
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status !== 501 && status !== 505)
}

export function retryAfter(headers: Headers, now: number): number | undefined {
  const ms = headers.get('retry-after-ms')
  if (ms && Number.isFinite(Number(ms))) return Math.max(0, Number(ms))
  const value = headers.get('retry-after')
  if (!value) return
  if (Number.isFinite(Number(value))) return Math.max(0, Number(value) * 1000)
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

// ------------------------------------------------------------ Tool inputs

/** Checks an input against the part of JSON Schema that tools use. Returns what is wrong in plain words. */
export function schemaProblem(schema: unknown, value: unknown, at = 'input', depth = 0): string | undefined {
  if (schema === false) return `${at} is not allowed`
  if (!isFields(schema) || depth > 32) return
  const inside = (next: unknown, item: unknown, where: string) => schemaProblem(next, item, where, depth + 1)
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some((type) => isType(type, value))) return `${at} must be ${types.join(' or ')}`
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((one) => same(one, value)))
    return `${at} must be one of ${JSON.stringify(schema.enum)}`
  if ('const' in schema && !same(schema.const, value)) return `${at} must be ${JSON.stringify(schema.const)}`
  if (Array.isArray(schema.allOf))
    for (const one of schema.allOf) {
      const problem = inside(one, value, at)
      if (problem) return problem
    }
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some((one) => !inside(one, value, at)))
    return `${at} does not match any allowed form`
  if (Array.isArray(schema.oneOf) && schema.oneOf.filter((one) => !inside(one, value, at)).length !== 1)
    return `${at} must match exactly one allowed form`
  if (typeof value === 'string') {
    const length = [...value].length
    if (typeof schema.minLength === 'number' && length < schema.minLength) return `${at} is too short`
    if (typeof schema.maxLength === 'number' && length > schema.maxLength) return `${at} is too long`
    if (typeof schema.pattern === 'string' && !matches(schema.pattern, value)) return `${at} has the wrong format`
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return `${at} must be at least ${schema.minimum}`
    if (typeof schema.maximum === 'number' && value > schema.maximum) return `${at} must be at most ${schema.maximum}`
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum)
      return `${at} must be more than ${schema.exclusiveMinimum}`
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum)
      return `${at} must be less than ${schema.exclusiveMaximum}`
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return `${at} has too few items`
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return `${at} has too many items`
    if (schema.items !== undefined)
      for (const [index, item] of value.entries()) {
        const problem = inside(schema.items, item, `${at}[${index}]`)
        if (problem) return problem
      }
  }
  if (isFields(value)) {
    const properties = isFields(schema.properties) ? schema.properties : {}
    if (Array.isArray(schema.required))
      for (const key of schema.required)
        if (typeof key === 'string' && !Object.hasOwn(value, key)) return `${at}.${key} is missing`
    for (const [key, item] of Object.entries(value)) {
      const known = Object.hasOwn(properties, key)
      if (!known && schema.additionalProperties === false) return `${at}.${key} is not an input of this tool`
      const problem = inside(known ? properties[key] : schema.additionalProperties, item, `${at}.${key}`)
      if (problem) return problem
    }
  }
  return
}
const isType = (type: unknown, value: unknown) =>
  type === 'null'
    ? value === null
    : type === 'array'
      ? Array.isArray(value)
      : type === 'object'
        ? isFields(value)
        : type === 'integer'
          ? Number.isInteger(value)
          : typeof value === type
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
function matches(pattern: string, value: string) {
  try {
    return new RegExp(pattern, 'u').test(value)
  } catch {
    return true
  }
}

/** Keeps the start and the end, where commands put what matters. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text
  const head = whole(text.slice(0, Math.floor(max * 0.7)))
  const tail = text.slice(text.length - Math.floor(max * 0.3)).replace(/^[\udc00-\udfff]/, '')
  return `${head}\n\n[${text.length - head.length - tail.length} characters left out]\n\n${tail}`
}
// Half of an emoji is not valid text and some servers refuse it.
const whole = (text: string) => text.replace(/[\ud800-\udbff]$/, '')

// ------------------------------------------------------------ Earlier rows

const pictureTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const maxPicture = 5 * 1024 * 1024
const maxPictures = 14 * 1024 * 1024

async function userTurn(text: string, files: HostFile[], pictures: Set<string>): Promise<Turn> {
  const images: Picture[] = []
  const notes: string[] = []
  for (const file of files) {
    if (pictures.has(file.path)) {
      try {
        images.push({ mime: file.mime, data: (await readFile(file.path)).toString('base64') })
        continue
      } catch {
        // Moved or deleted since. The note below still says it was there.
      }
    }
    notes.push(`[Attached ${file.image ? 'picture' : 'file'}: ${file.name}, saved at ${file.path}]`)
  }
  return { role: 'user', text: [text, ...notes].filter(Boolean).join('\n'), images }
}

/** Newest pictures first, until the request would get too large. */
async function choosePictures(files: HostFile[], sent = 0): Promise<Set<string>> {
  const chosen = new Set<string>()
  let total = sent
  for (const file of [...files].reverse()) {
    if (!file.image || !pictureTypes.has(file.mime) || chosen.has(file.path)) continue
    try {
      const { size } = await stat(file.path)
      if (!size || size > maxPicture || total + size > maxPictures) continue
      total += size
      chosen.add(file.path)
    } catch {
      // Gone.
    }
  }
  return chosen
}

/** Some local servers insist that roles take turns. */
function addTurn(turns: Turn[], turn: Turn) {
  const last = turns.at(-1)
  if (turn.role === 'user' && last?.role === 'user') {
    last.text = [last.text, turn.text].filter(Boolean).join('\n\n')
    last.images.push(...turn.images)
  } else turns.push(turn)
}

const interrupted = 'This did not finish. HQ was stopped or the answer ended first.'

export async function turnsFrom(
  input: Pick<RunInput, 'history' | 'message'>,
  from: { provider: HQProviderID; model: string; images: boolean; tools: boolean },
): Promise<Turn[]> {
  const files = [...input.history.flatMap((row) => (row.role === 'user' ? (row.files ?? []) : [])), ...input.message.files]
  const pictures = from.images ? await choosePictures(files) : new Set<string>()
  const turns: Turn[] = []
  const addUser = (turn: Turn) => addTurn(turns, turn)
  const rows = input.history
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row.role === 'user') addUser(await userTurn(row.text, row.files ?? [], pictures))
    if (row.role !== 'assistant') continue
    const calls = (row.calls ?? []).map((call) => ({ ...call, input: isFields(call.input) ? call.input : {} }))
    const answers = new Map<string, HostMessage>()
    while (rows[i + 1]?.role === 'tool') {
      const answer = rows[++i]
      if (answer.call) answers.set(answer.call.id, answer)
    }
    if (!row.text.trim() && !calls.length) continue
    if (!turns.length) turns.push({ role: 'user', text: '(Earlier messages are not shown.)', images: [] })
    if (calls.length && !from.tools) {
      // A model without tools cannot read tool turns, so they become text.
      const used = calls.map((call) => `[Used ${call.name}: ${shorten(answers.get(call.id)?.text ?? interrupted, 2000)}]`)
      turns.push({ role: 'assistant', text: [row.text, ...used].filter((s) => s.trim()).join('\n'), calls: [], fresh: false })
      continue
    }
    const native =
      row.native?.provider === from.provider && row.native.model === from.model && !row.ended
        ? row.native.content
        : undefined
    turns.push({ role: 'assistant', text: row.text, calls, native, fresh: false })
    if (calls.length)
      turns.push({
        role: 'results',
        results: calls.map((call) => {
          const answer = answers.get(call.id)
          return {
            id: call.id,
            name: call.name,
            text: answer ? answer.text : interrupted,
            error: answer ? answer.call?.error : true,
            images: [],
          }
        }),
      })
  }
  addUser(await userTurn(input.message.text, input.message.files, pictures))
  return turns
}

// ------------------------------------------------------------ The loop

export type ModelDriverOptions = {
  id: HQProviderID
  name: string
  kind: HQProvider['kind']
  adapter: ModelAdapter
  fetch: typeof fetch
  /** Without a trailing slash, such as `https://api.openai.com/v1`. */
  address: string
  key: () => string | undefined
  /** Refuse to run without a key. */
  needsKey?: boolean
  /** On this computer or the person's network, where loading a model or reading a long chat can take many minutes. */
  near?: boolean
  prepare?: Driver['prepare']
  status(refresh?: boolean): Promise<HQProvider>
  models(refresh?: boolean): Promise<ModelInfo[]>
  now?: () => number
  /** Resolves early, without an error, when the signal aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  limits?: Partial<typeof defaults>
}
const defaults = {
  steps: 60,
  retries: 3,
  /** Longest silence while an answer is coming. */
  idleMs: 300_000,
  /** Longest wait for the first word. */
  firstMs: 300_000,
  /** How long to wait for the last bookkeeping after a complete answer. */
  tailMs: 5000,
  /** Longest server-requested wait that is still worth keeping the person waiting. */
  waitMs: 60_000,
  toolChars: 60_000,
}

/** How long a server nearby may take for its first word. */
export const nearMs = 30 * 60_000

export function createModelDriver(options: ModelDriverOptions): Driver {
  const active = new Map<AbortController, Promise<DriverEnd>>()
  const without: Without = {}
  const noEffort = new Set<string>()
  const noTools = new Set<string>()
  const noPictures = new Set<string>()
  // Chats whose saved reasoning a provider refused. They go on without it.
  const noReplay = new Set<string>()
  const shared = { options, without, noEffort, noTools, noPictures, noReplay }

  return {
    id: options.id,
    metersRequests: true,
    ...(options.near ? { near: true } : {}),
    ...(options.prepare ? { prepare: options.prepare } : {}),
    status: (refresh) => options.status(refresh),
    models: async (refresh) =>
      (await options.models(refresh)).map((model) => ({
        ...plainModel(model),
        ...(noTools.has(model.id) ? { tools: false } : {}),
      })),
    run(input) {
      const own = new AbortController()
      const run = new Run(shared, input, AbortSignal.any([own.signal, input.signal]))
      const done = run.start()
      active.set(own, done)
      void done.then(() => active.delete(own))
      const handle: DriverRun = { done, steer: (message) => run.steer(message) }
      return handle
    },
    release: (sid) => void noReplay.delete(sid),
    async close() {
      for (const own of active.keys()) own.abort()
      await Promise.all(active.values())
    },
  }
}

type Shared = {
  options: ModelDriverOptions
  without: Without
  noEffort: Set<string>
  noTools: Set<string>
  noPictures: Set<string>
  noReplay: Set<string>
}

class Run {
  private readonly limits: typeof defaults
  private readonly steering: AddedMessage[] = []
  /** Taken into the conversation, but the model has not answered a request with them yet. */
  private handed: AddedMessage[] = []
  private open = true
  /** Something was shown or run, so sending the message again could repeat it. */
  private touched = false
  private uncertain = false
  private readonly total: HostUsage = { input: 0, output: 0 }
  private readonly ids = new Set<string>()
  private turns: Turn[] = []
  private info!: ModelInfo
  /** Leaves out this run's own reasoning too. */
  private plain = false

  constructor(
    private readonly shared: Shared,
    private readonly input: RunInput,
    private readonly signal: AbortSignal,
  ) {
    this.limits = { ...defaults, ...(shared.options.near ? { firstMs: nearMs } : {}), ...shared.options.limits }
  }

  async steer(message: AddedMessage): Promise<boolean> {
    if (!this.open || this.signal.aborted) return false
    this.steering.push(message)
    return true
  }

  async start(): Promise<DriverEnd> {
    // Lets the caller hold the handle before the first event.
    await Promise.resolve()
    try {
      return await this.loop()
    } catch (error) {
      if (this.signal.aborted) return { reason: 'stopped' }
      if (error instanceof HostError && error.code === 'CONFLICT')
        return { reason: 'failed', error: { code: 'badModel', message: fallbackChanged, clean: !this.touched } }
      if (error instanceof HostError && error.code === 'BUDGET')
        return { reason: 'failed', error: { code: 'billing', message: error.message, clean: !this.touched } }
      const { name, kind } = this.shared.options
      const failure =
        error instanceof ProviderProblem
          ? failureOf(error, name, kind === 'local')
          : { code: 'unknown' as const, message: 'Something went wrong while answering. Try again.' }
      const fallback = !this.uncertain && !this.touched && error instanceof ProviderProblem && rejectedModel(error, failure)
      return { reason: 'failed', error: { ...failure, clean: !this.touched, ...(fallback && { fallback: true }) } }
    } finally {
      this.open = false
    }
  }

  private async loop(): Promise<DriverEnd> {
    const { input, shared, signal } = this
    const { options } = shared
    if (signal.aborted) return { reason: 'stopped' }
    if (options.needsKey && !options.key())
      return {
        reason: 'failed',
        error: { code: 'signIn', message: `Add your ${options.name} key in Settings first.`, clean: true },
      }
    // Limits help but are not needed: a list that cannot be read must not stop the message.
    const known = await until(options.models().catch((): ModelInfo[] => []), signal)
    if (signal.aborted) return { reason: 'stopped' }
    this.info = known?.find((model) => model.id === input.model) ?? { id: input.model, name: input.model }
    await this.build()
    for (const row of input.history) for (const call of row.calls ?? []) this.ids.add(call.id)

    // Written while HQ was still getting ready.
    await this.takeSteering()
    let cut = 0
    let discarded = 0
    for (let step = 0; step < this.limits.steps; step++) {
      const answer = await this.ask()
      if (signal.aborted) return { reason: 'stopped' }
      // Even a discarded answer proves the server accepted the message.
      this.uncertain = true
      this.count(answer.usage)
      if (answer.stop === 'refused')
        return {
          reason: 'failed',
          error: { code: 'refused', message: `${options.name} declined to answer this message.`, clean: !this.touched },
        }
      if (answer.stop === 'discard') {
        // The provider asked for this answer to be thrown away. Its calls never run.
        if (this.touched || ++discarded > 1) throw new ProviderProblem('shape')
        continue
      }
      const calls = answer.stop === 'length' ? answer.calls.map(cutOff) : answer.calls
      const keep = answer.text.trim() || calls.length || answer.stop === 'continue'
      if (keep) {
        if (answer.native !== undefined) input.emit({ type: 'native', content: answer.native })
        this.turns.push({ role: 'assistant', text: answer.text, calls, native: answer.native, fresh: true })
      }
      if (calls.length) {
        const results = await this.runTools(calls)
        if (signal.aborted) return { reason: 'stopped' }
        this.turns.push({ role: 'results', results })
        if (answer.stop === 'length' && ++cut > 1) return this.finish('The reply reached the longest length this model allows.')
        // A new message is a new request, so the count starts over. Otherwise the last step could take one and never answer it.
        if (await this.takeSteering()) step = -1
        continue
      }
      if (answer.stop === 'continue') continue
      // Nothing may come between this look and the end, or a message would be left behind.
      if (this.steering.length) {
        await this.takeSteering()
        step = -1
        continue
      }
      if (answer.stop === 'length') return this.finish('The reply reached the longest length this model allows.')
      if (!answer.text.trim() && !this.touched) return this.finish('The model sent an empty reply.')
      if (this.wroteCall(answer.text))
        return this.finish(
          'This model wrote a tool request as text, so nothing was run. Choose a model that can use tools.',
        )
      return this.finish()
    }
    return this.finish(`Stopped after ${this.limits.steps} steps. Send a message to go on.`)
  }

  private finish(notice?: string): DriverEnd {
    this.open = false
    if (notice) this.input.emit({ type: 'notice', text: notice })
    return { reason: 'done' }
  }

  private get tools(): HostTool[] {
    return this.info.tools === false || this.shared.noTools.has(this.info.id) ? [] : this.input.tools
  }

  private async build() {
    this.turns = await turnsFrom(this.input, {
      provider: this.shared.options.id,
      model: this.input.model,
      images: this.pictures,
      tools: this.tools.length > 0,
    })
  }
  private get pictures() {
    return this.info.images !== false && !this.shared.noPictures.has(this.info.id)
  }

  private async takeSteering() {
    let any = false
    while (this.steering.length) {
      const taken = this.steering.splice(0)
      await this.add(taken)
      this.handed.push(...taken)
      any = true
    }
    return any
  }
  private async add(messages: AddedMessage[]) {
    const files = messages.flatMap((one) => one.files)
    const sent = this.turns.flatMap((turn) => (turn.role === 'user' ? turn.images : [])).reduce((n, image) => n + image.data.length * 0.75, 0)
    const pictures = this.pictures && files.length ? await choosePictures(files, sent) : new Set<string>()
    for (const one of messages) addTurn(this.turns, await userTurn(one.text, one.files, pictures))
  }
  /** The model answers, so it has these messages. Until then a refused or stopped request leaves them waiting. */
  private reached() {
    const ids = this.handed.splice(0).map((one) => one.id)
    if (ids.length) this.input.emit({ type: 'steered', ids })
  }

  private count(usage?: HostUsage) {
    if (!usage) return
    const total = this.total
    total.input += usage.input
    total.output += usage.output
    for (const key of ['cached', 'reasoning', 'cost'] as const)
      if (usage[key] !== undefined) total[key] = (total[key] ?? 0) + usage[key]
    // What the conversation takes up now, not a sum.
    total.context = usage.input + usage.output
    this.input.emit({ type: 'usage', usage: { ...total } })
  }

  /** A model that prints a call instead of making one. Only noticed, never run. */
  private wroteCall(text: string) {
    if (!this.tools.length) return false
    const body = text
      .trim()
      .replace(/^```(?:json)?\s*|\s*```$/g, '')
      .replace(/^<tool_call>\s*|\s*<\/tool_call>$/g, '')
    if (!body.startsWith('{') || body.length > 100_000) return false
    try {
      const value: unknown = JSON.parse(body)
      return isFields(value) && this.tools.some((tool) => tool.name === value.name) && ('arguments' in value || 'parameters' in value)
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------- Asking the model

  private async ask(): Promise<Step> {
    let tries = 0
    for (;;) {
      let shown = false
      const finish = await this.input.beginRequest?.(this.signal)
      try {
        if (this.signal.aborted) {
          finish?.('rejected')
          this.signal.throwIfAborted()
        }
        // A key can be replaced, or consent withdrawn, while waiting for another Bot's spending slot.
        if (this.input.allowRequest && !this.input.allowRequest()) throw new HostError('CONFLICT', fallbackChanged)
        const answer = await this.request(() => {
          shown = true
          this.touched = true
          this.reached()
        })
        finish?.(answer.usage)
        if (!this.signal.aborted) this.reached()
        return answer
      } catch (error) {
        // A refusal before streaming is free. A timeout, server failure or broken stream may still have cost money.
        const status = error instanceof ProviderProblem && error.kind === 'http' ? error.info.status : undefined
        const rejected = (status && status >= 400 && status < 500 && status !== 408) || (error instanceof HostError && error.code === 'CONFLICT')
        finish?.(rejected ? 'rejected' : undefined)
        if (this.signal.aborted || !(error instanceof ProviderProblem) || shown) throw error
        const unavailable = rejectedModel(error, failureOf(error, '', false))
        if (unavailable && this.input.hasFallback && !this.touched && !this.uncertain) throw error
        if (!rejected && !unavailable) this.uncertain = true
        if (await this.adjust(error)) continue
        if (!mayRetry(error) || tries >= this.limits.retries) throw error
        const wait = error.info.wait ?? Math.min(20_000, 1000 * 2 ** tries) * (0.75 + Math.random() / 2)
        if (wait > this.limits.waitMs) throw error
        tries++
        await (this.shared.options.sleep ?? pause)(wait, this.signal)
        if (this.signal.aborted) throw error
      }
    }
  }

  /** Leaves out what the server turned down. Every branch can succeed once, so this always ends. */
  private async adjust(problem: ProviderProblem): Promise<boolean> {
    const { shared, input, info } = this
    const { status, code = '', type = '', param = '', detail = '' } = problem.info
    if (problem.kind !== 'http' && problem.kind !== 'stream') return false
    const failure = failureOf(problem, '', false).code
    if (failure === 'context') return this.shrink()
    if (failure === 'billing' || failure === 'refused') return false
    if (status !== 400 && status !== 422 && status !== 404) return false
    const words = `${param} ${code} ${type} ${detail}`.toLowerCase()
    if (/support.{0,20}tool|tool.{0,30}(support|enabled|parser)/.test(words) && this.tools.length) {
      // A model keeps its name either way, so only say it once.
      shared.noTools.add(info.id)
      input.emit({ type: 'notice', text: 'This model can’t use tools, so it can only chat.' })
      const fresh = this.turns.some((turn) => turn.role === 'assistant' && turn.fresh)
      if (fresh) return false
      await this.build()
      await this.add(this.handed)
      return true
    }
    if (status === 404) return false
    if (words.includes('stream_options') || words.includes('include_usage')) return once(shared.without, 'usage')
    if (words.includes('summary') || words.includes('must be verified')) return once(shared.without, 'summary')
    if (words.includes('effort') && input.effort && !shared.noEffort.has(info.id)) {
      shared.noEffort.add(info.id)
      return true
    }
    if (/image|vision|multimodal/.test(words) && this.turns.some((turn) => turn.role === 'user' && turn.images.length)) {
      shared.noPictures.add(info.id)
      for (const turn of this.turns)
        if (turn.role === 'user' && turn.images.length) {
          turn.images = []
          turn.text = [turn.text, '[A picture was attached, but this model can’t see pictures.]'].filter(Boolean).join('\n')
        }
      input.emit({ type: 'notice', text: 'This model can’t see pictures.' })
      return true
    }
    // Saved reasoning is only good for the exact conversation that made it. Instructions, tools or older rows may have
    // changed since, so go on without it rather than fail.
    const has = (fresh: boolean) =>
      this.turns.some((turn) => turn.role === 'assistant' && turn.native !== undefined && turn.fresh === fresh)
    if (has(false) && !shared.noReplay.has(input.sid)) {
      shared.noReplay.add(input.sid)
      return true
    }
    if (has(true) && !this.plain) return (this.plain = true)
    // Small servers often refuse what they don't know without naming it.
    if (shared.options.kind === 'custom' || shared.options.kind === 'local') return once(shared.without, 'usage')
    return false
  }

  /** Makes room by shortening tool results the model has already read. */
  private shrink(): boolean {
    const all = this.turns.filter((turn) => turn.role === 'results')
    let changed = false
    for (const turn of all.length > 1 ? all.slice(0, -1) : all)
      for (const result of turn.results)
        if (result.text.length > 1000 || result.images.length) {
          result.text = shorten(result.text, 600)
          result.images = []
          changed = true
        }
    // Reasoning that follows a changed result no longer matches it.
    if (changed) this.plain = true
    return changed
  }

  private async request(shown: () => void): Promise<Step> {
    const { options, noEffort, noReplay, without } = this.shared
    const { adapter } = options
    const url = options.address + adapter.path
    // A key is only ever sent to the address it was saved for.
    if (new URL(url).origin !== new URL(options.address).origin) throw new ProviderProblem('shape')
    const effort = this.input.effort
    const drop = this.plain || noReplay.has(this.input.sid)
    const body = adapter.body({
      model: this.info,
      effort: effort && !noEffort.has(this.info.id) && this.info.efforts?.includes(effort) ? effort : undefined,
      instructions: this.input.instructions,
      turns: drop
        ? this.turns.map((turn) =>
            turn.role === 'assistant' && (this.plain || !turn.fresh) ? { ...turn, native: undefined } : turn,
          )
        : this.turns,
      tools: this.tools,
      without,
    })
    const cancel = new AbortController()
    const signal = AbortSignal.any([cancel.signal, this.signal])
    let late = false
    const timer = setTimeout(() => {
      late = true
      cancel.abort()
    }, this.limits.firstMs)
    try {
      let response: Response
      try {
        response = await options.fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...adapter.headers(options.key()) },
          body: JSON.stringify(body),
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          signal,
        })
      } catch {
        throw new ProviderProblem(late ? 'idle' : 'network')
      }
      clearTimeout(timer)
      if (!response.ok) throw await refusal(response, signal, options.now?.() ?? Date.now())
      const reader = adapter.reader(
        {
          text: (delta) => {
            if (!delta || this.signal.aborted) return
            shown()
            this.input.emit({ type: 'text', delta })
          },
          thinking: (delta) => {
            if (!delta || this.signal.aborted) return
            shown()
            this.input.emit({ type: 'thinking', delta })
          },
        },
        this.ids,
      )
      const type = response.headers.get('content-type') ?? ''
      if (/\bjson\b/.test(type) && reader.whole) {
        reader.whole(await readJSON(response, signal))
        return this.accept(reader.step())
      }
      if (!response.body || /text\/html/.test(type)) throw new ProviderProblem('shape')
      let begun = false
      try {
        for await (const event of serverEvents(response.body, {
          signal,
          // Some servers open the stream at once and load the model after that.
          idle: () => (reader.complete ? this.limits.tailMs : begun || !options.near ? this.limits.idleMs : this.limits.firstMs),
        })) {
          begun = true
          reader.event(event)
          if (reader.closed) break
        }
      } catch (error) {
        if (this.signal.aborted || error instanceof ProviderProblem) throw error
        // The answer itself is whole. Only the goodbye is missing.
        if (!reader.complete) throw new ProviderProblem(error instanceof IdleError ? 'idle' : 'network')
      }
      return this.accept(reader.step())
    } finally {
      clearTimeout(timer)
      cancel.abort()
    }
  }

  private accept(step: Step): Step {
    for (const call of step.calls) this.ids.add(call.id)
    return step
  }

  // ---------------------------------------------------------- Running tools

  /** One at a time and in order: a later call may depend on what an earlier one did. */
  private async runTools(calls: StepCall[]): Promise<StepResult[]> {
    const results: StepResult[] = []
    const now = this.shared.options.now ?? Date.now
    // One result may take a quarter of the model's room at most.
    const max = Math.min(this.limits.toolChars, Math.max(4000, this.info.context ?? Infinity))
    for (const call of calls) {
      if (this.signal.aborted) break
      this.touched = true
      const started = now()
      this.input.emit({ type: 'toolStart', id: call.id, name: call.name, input: call.input })
      const result = await this.runTool(call)
      const text = shorten(result.text, max) || '(no output)'
      this.input.emit({ type: 'toolEnd', id: call.id, ok: !result.error, output: text, ms: Math.max(0, now() - started) })
      const images = this.pictures
        ? (result.images ?? []).filter((one) => pictureTypes.has(one.mime) && one.data.length < maxPicture * 1.37).slice(0, 8)
        : []
      results.push({ id: call.id, name: call.name, text, error: result.error, images })
    }
    return results
  }

  private async runTool(call: StepCall): Promise<ToolResult> {
    if (call.problem) return { text: call.problem, error: true }
    const tool = this.tools.find((one) => one.name === call.name)
    if (!tool) return { text: `There is no tool called ${JSON.stringify(call.name.slice(0, 100))}.`, error: true }
    const problem = schemaProblem(tool.inputSchema, call.input)
    if (problem) return { text: `Nothing ran: ${problem}. Fix the input and try again.`, error: true }
    let live = true
    const work = (async () =>
      tool.run(call.input, {
        id: call.id,
        signal: this.signal,
        progress: (text) => {
          if (live && !this.signal.aborted) this.input.emit({ type: 'toolProgress', id: call.id, text })
        },
      }))().catch((): ToolResult => ({ text: 'The tool failed and gave no reason.', error: true }))
    // After a stop a tool gets a moment to end what it started, then the run ends anyway.
    const result = await until(work, this.signal, 5000)
    live = false
    return result ?? { text: 'Stopped before it finished.', error: true }
  }
}

const cutOff = (call: StepCall): StepCall => ({
  ...call,
  problem: 'The reply reached its length limit before this call was complete, so nothing ran. Send a smaller input.',
})

function once(without: Without, key: keyof Without) {
  if (without[key]) return false
  return (without[key] = true)
}

async function refusal(response: Response, signal: AbortSignal, now: number) {
  const wait = retryAfter(response.headers, now)
  const again = response.headers.get('x-should-retry') === 'false' ? false : undefined
  const body = await readJSON(response, signal).catch(() => undefined)
  const problem = problemFrom('http', body, response.status || 502)
  return new ProviderProblem('http', { ...problem.info, wait, again })
}

/** Reads a small JSON body. A server that never finishes it, or sends too much, is given up on. */
export async function readJSON(response: Response, signal: AbortSignal, max = 16 * 1024 * 1024): Promise<unknown> {
  if (!response.body) throw new ProviderProblem('shape')
  const reader = response.body.getReader()
  const stop = () => void reader.cancel().catch(() => {})
  const all = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  all.addEventListener('abort', stop, { once: true })
  const parts: Uint8Array[] = []
  let size = 0
  try {
    if (all.aborted) throw new ProviderProblem('network')
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > max) throw new ProviderProblem('shape')
      parts.push(value)
    }
  } catch (error) {
    stop()
    throw error instanceof ProviderProblem ? error : new ProviderProblem('network')
  } finally {
    all.removeEventListener('abort', stop)
  }
  if (all.aborted) throw new ProviderProblem('network')
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown
  } catch {
    throw new ProviderProblem('shape')
  }
}

/** The result, or undefined once the signal has been aborted for `grace` milliseconds. */
async function until<T>(work: Promise<T>, signal: AbortSignal, grace = 0): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop = () => {}
  const stopped = new Promise<undefined>((resolve) => {
    stop = () => (timer = setTimeout(() => resolve(undefined), grace))
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([work, stopped])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      resolve()
    }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end, { once: true })
  })

export const newCallID = () => 'call_' + randomUUID().replaceAll('-', '')
