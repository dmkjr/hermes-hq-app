import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { HQModel, HQProvider, HQProviderID } from '../../src/shared/hqHost'
import type { FallbackModel } from '../../src/shared/hqFallbacks'
import { modelSharing } from '../../src/shared/hqSetup'
import { isPrivateCleartextHost } from '../../src/shared/privateHost'
import { PrivateRecord, type SecureCipher } from '../privateRecord'
import { anthropicAdapter, anthropicHeaders } from './drivers/anthropic'
import {
  createModelDriver,
  isFields,
  nearMs,
  num,
  plainModel,
  problemFrom,
  ProviderProblem,
  readJSON,
  str,
  type ModelAdapter,
  type ModelInfo,
} from './drivers/model'
import { bearer, chatAdapter, responsesAdapter } from './drivers/openai'
import { HostError, type Driver, type DriverRegistry, type Fields } from './types'

// ------------------------------------------------------------ What is saved

/** An address is always saved beside its key, so a key can never follow a changed address. */
type Saved = { key?: string; address?: string; name?: string }
// A random generation identifies the account without storing or sharing a digest of its key.
// Earlier versions ignore this optional top-level field.
type Keys = { version: 1; providers: Record<string, Saved>; generations?: Record<string, string> }

const customID = /^custom-[0-9a-f]{8}$/
const fixed = {
  anthropic: { name: 'Anthropic', address: 'https://api.anthropic.com/v1', adapter: anthropicAdapter },
  openai: { name: 'OpenAI', address: 'https://api.openai.com/v1', adapter: responsesAdapter },
  openrouter: { name: 'OpenRouter', address: 'https://openrouter.ai/api/v1', adapter: chatAdapter('openrouter') },
} satisfies Record<string, { name: string; address: string; adapter: ModelAdapter }>
const local = {
  ollama: { name: 'Ollama', address: 'http://127.0.0.1:11434/v1' },
  lmstudio: { name: 'LM Studio', address: 'http://127.0.0.1:1234/v1' },
}
type FixedID = keyof typeof fixed
type LocalID = keyof typeof local
const isFixed = (id: string): id is FixedID => Object.hasOwn(fixed, id)
const isLocal = (id: string): id is LocalID => Object.hasOwn(local, id)
const isCustom = (id: string): id is `custom-${string}` => customID.test(id)
const appNames: Record<string, string> = { codex: 'Codex', 'claude-code': 'Claude Code' }

function validKeys(value: unknown): value is Keys {
  if (!isFields(value) || value.version !== 1 || !isFields(value.providers)) return false
  if (value.generations !== undefined && (!isFields(value.generations) || Object.entries(value.generations)
    .some(([id, stamp]) => !Object.hasOwn(value.providers as Fields, id) || typeof stamp !== 'string' || !/^[a-f0-9]{32}$/.test(stamp)))) return false
  return Object.entries(value.providers).every(([id, row]) => {
    if (!(isFixed(id) || isLocal(id) || isCustom(id)) || !isFields(row)) return false
    if (Object.entries(row).some(([key, item]) => !['key', 'address', 'name'].includes(key) || typeof item !== 'string'))
      return false
    if (isFixed(id)) return !!row.key && row.address === undefined
    if (typeof row.address !== 'string') return false
    try {
      return modelAddress(row.address) === row.address
    } catch {
      return false
    }
  })
}

// ------------------------------------------------------------ Addresses and keys

const refuse = (message: string) => new HostError('INVALID_REQUEST', message)
const noLonger = () => refuse('This server is no longer saved. Add it again.')

/** The one form an address is saved in, without a trailing slash. Throws a plain sentence when it may not be used. */
export function modelAddress(raw: string): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) throw refuse('Enter the address of the model server.')
  const url = URL.parse(value)
  if (!/^https?:\/\/[^/]/i.test(value) || !url)
    throw refuse('Enter the full address, starting with https:// (or http:// on this Mac or your own network).')
  if (
    value.length > 2048 ||
    /[\s\\?#\x00-\x1f\x7f]/.test(value) ||
    value.split('/')[2].includes('@') ||
    url.username ||
    url.password ||
    url.port === '0'
  )
    throw refuse('Enter the address without a name, password, ? or #. The key goes in its own field.')
  if (url.protocol === 'http:') {
    // Avoid relying on DNS to keep a plaintext connection on this computer.
    if (/^localhost\.?$/.test(url.hostname)) url.hostname = '127.0.0.1'
    if (!isPrivateCleartextHost(url.hostname))
      throw refuse('Use https:// for this address. http:// works only on this Mac or your own network.')
  }
  // People often paste the address of one call rather than of the server.
  const path = url.pathname.replace(/(?:\/+(?:chat\/completions|completions|responses|models))*\/*$/, '')
  return url.origin + path
}

function modelKey(raw: string | undefined, provider: string): string | undefined {
  const value = (typeof raw === 'string' ? raw : '').trim().replace(/^bearer\s+/i, '')
  if (!value) return
  // Anything else cannot be sent, and usually means more than the key was pasted.
  if (value.length > 4096 || !/^[\x21-\x7e]+$/.test(value))
    throw refuse('That doesn’t look like a key. Copy only the key and try again.')
  if (value.startsWith('sk-ant-oat')) throw refuse('That is a Claude sign-in, not an API key. Create a key in the Claude Console.')
  // A key pasted under the wrong name would reach the wrong company.
  const owner = value.startsWith('sk-ant-') ? 'anthropic' : value.startsWith('sk-or-') ? 'openrouter' : undefined
  if (isFixed(provider) && owner && owner !== provider)
    throw refuse(`This is a key for ${fixed[owner].name}, not ${fixed[provider].name}.`)
  if (provider === 'anthropic' && !owner && value.startsWith('sk-')) throw refuse('This is not an Anthropic key.')
  return value
}

const label = (raw: string | undefined) =>
  (typeof raw === 'string' ? raw : '')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim()
    .slice(0, 60)
    .trim()

// ------------------------------------------------------------ Reading model lists

const effortOrder = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const known = (efforts: unknown) => {
  const list = Array.isArray(efforts) ? efforts : []
  return effortOrder.filter((one) => list.includes(one))
}
const rows = (body: unknown, key = 'data'): Fields[] => {
  const list = Array.isArray(body) ? body : isFields(body) ? body[key] : undefined
  if (!Array.isArray(list)) throw new ProviderProblem('shape')
  return list.filter(isFields)
}
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : undefined
const cloudModel = (row: Fields) => row.remote === true || !!str(row.remote_host) || !!str(row.remote_model)
const looksEmbedding = (id: string) => /embed|(?:^|[/_-])(?:bge|e5|gte|minilm)(?:[-_:.]|$)|rerank/i.test(id)

function anthropicModels(list: Fields[]): ModelInfo[] {
  const out = list.flatMap((row): ModelInfo[] => {
    const id = str(row.id)
    if (!id) return []
    const caps = isFields(row.capabilities) ? row.capabilities : undefined
    const has = (...path: string[]) => {
      let at: unknown = caps
      for (const key of path) at = isFields(at) ? at[key] : undefined
      return isFields(at) && at.supported === true
    }
    const efforts = has('effort') ? effortOrder.filter((level) => has('effort', level)) : []
    return [
      {
        id,
        name: str(row.display_name) ?? id,
        ...(efforts.length ? { efforts } : {}),
        ...(caps ? { images: has('image_input') } : {}),
        tools: true,
        context: num(row.max_input_tokens),
        output: num(row.max_tokens),
        adaptive: has('thinking', 'types', 'adaptive'),
      },
    ]
  })
  // Newest first, as the server lists them.
  return markDefault(out, out.find((model) => /^claude-opus-/.test(model.id)) ?? out[0])
}

/**
 * OpenAI's list has only ids. These limits come from its model pages. A newer model gets careful values, and an effort
 * it turns down is left out by the driver.
 */
export function openAIModel(id: string): ModelInfo | undefined {
  const base = id.replace(/^ft:/, '').split(':')[0]
  if (
    !/^(?:gpt-\d|chatgpt-|o\d)/.test(base) ||
    /audio|realtime|transcribe|tts|image|search|instruct|embed|moderation|deep-research|live|translate|gpt-3/.test(base)
  )
    return
  const name = id.startsWith('ft:')
    ? id
    : base
        .replace(/^gpt-/, 'GPT-')
        .replace(/^chatgpt-/, 'ChatGPT ')
        .replace(/-(?!\d)/g, ' ')
        .replace(/ ([a-z])/g, (_, letter: string) => ' ' + letter.toUpperCase())
  const model = (more: Partial<ModelInfo>): ModelInfo => ({ id, name, images: true, tools: true, ...more })
  if (/^o\d/.test(base))
    return model({
      reasoning: true,
      efforts: ['low', 'medium', 'high'],
      images: !base.startsWith('o3-mini'),
      context: 200_000,
      output: 100_000,
    })
  const [, major = '4', minor = '0'] = /^gpt-(\d+)(?:\.(\d+))?/.exec(base) ?? []
  const version = Number(major) + Number(minor) / 100
  if (version < 5) {
    if (version >= 4.01) return model({ context: 1_047_576, output: 32_768 })
    if (/^gpt-4(?:-\d{4}(?:-\d\d-\d\d)?)?$/.test(base)) return model({ images: false, context: 8192, output: 8192 })
    return model({ context: 128_000, output: 16_384 })
  }
  if (/chat/.test(base)) return model({ context: 128_000, output: 16_384 })
  const small = /mini|nano/.test(base)
  const efforts = /pro/.test(base)
    ? version === 5
      ? ['high']
      : version < 6
        ? ['medium', 'high', 'xhigh']
        : ['low', 'medium', 'high', 'xhigh', 'max']
    : version === 5
      ? ['minimal', 'low', 'medium', 'high']
      : [
          ...(/codex/.test(base) || (version >= 6 && !/^gpt-(?:6-(?:luna|sol)|6\.1-terra)/.test(base)) ? [] : ['none']),
          'low',
          'medium',
          'high',
          ...(version >= 5.02 || /max/.test(base) ? ['xhigh'] : []),
          ...(version >= 5.06 ? ['max'] : []),
        ]
  return model({
    reasoning: true,
    efforts,
    context: version >= 5.04 && !small ? 1_050_000 : 400_000,
    output: 128_000,
  })
}

function openAIModels(list: Fields[]): ModelInfo[] {
  const ids = new Set(list.flatMap((row) => str(row.id) ?? []))
  const made = new Map(list.map((row) => [row.id, num(row.created) ?? 0]))
  const models = [...ids]
    // A dated copy only repeats the name it belongs to.
    .filter((id) => !/-\d{4}-\d\d-\d\d$/.test(id) || !ids.has(id.replace(/-\d{4}-\d\d-\d\d$/, '')))
    .flatMap((id) => openAIModel(id) ?? [])
    .sort((a, b) => (made.get(b.id) ?? 0) - (made.get(a.id) ?? 0) || a.id.localeCompare(b.id))
  const usual =
    models.find((model) => /^gpt-[\d.]+-sol$/.test(model.id)) ??
    models.find((model) => /^gpt-[\d.]+$/.test(model.id)) ??
    models[0]
  return markDefault(models, usual)
}

function openRouterModels(list: Fields[], now: number): ModelInfo[] {
  const models = list.flatMap((row): ModelInfo[] => {
    const id = str(row.id)
    const shape = isFields(row.architecture) ? row.architecture : {}
    const outputs = strings(shape.output_modalities)
    const ends = Date.parse(str(row.expiration_date) ?? '')
    // Batch copies answer hours later, so they are no use in a chat.
    if (!id || id.endsWith(':batch') || (outputs && !outputs.includes('text')) || ends <= now) return []
    const takes = strings(row.supported_parameters)
    const reasoning = isFields(row.reasoning) ? row.reasoning : {}
    const efforts = known(reasoning.supported_efforts)
    const top = isFields(row.top_provider) ? row.top_provider : {}
    const context = num(top.context_length) ?? num(row.context_length)
    return [
      {
        id,
        name: str(row.name) ?? id,
        ...(efforts.length ? { efforts } : {}),
        images: strings(shape.input_modalities)?.includes('image') ?? false,
        ...(takes ? { tools: takes.includes('tools') } : {}),
        ...(context ? { context } : {}),
      },
    ]
  })
  return markDefault(models, models.find((model) => model.id === 'openrouter/auto'))
}

/** Any other compatible server. Extra fields are used when a server happens to send them. */
function compatibleModels(list: Fields[]): ModelInfo[] {
  const models = list.flatMap((row): ModelInfo[] => {
    const id = str(row.id)
    if (!id || looksEmbedding(id) || row.type === 'embeddings' || row.type === 'embedding') return []
    const context =
      num(row.loaded_context_length) ??
      num(row.max_model_len) ??
      num(row.context_length) ??
      num(row.context_window) ??
      num(row.max_context_length)
    const caps = strings(row.capabilities)
    const takes = strings(row.supported_parameters)
    const tools = takes ? takes.includes('tools') : undefined
    return [
      {
        id,
        name: str(row.display_name) ?? str(row.name) ?? id,
        ...(cloudModel(row) && { remote: true }),
        ...(row.type === 'vlm' ? { images: true } : row.type === 'llm' ? { images: false } : {}),
        // LM Studio marks the models made for tools. The others may still manage, so they are not ruled out.
        ...(caps?.includes('tool_use') ? { tools: true } : tools === undefined ? {} : { tools }),
        ...(context ? { context } : {}),
      },
    ]
  })
  return markDefault(models, models.find((model) => model.tools) ?? models[0])
}

function markDefault(models: ModelInfo[], usual: ModelInfo | undefined) {
  if (usual) usual.isDefault = true
  return models
}

// ------------------------------------------------------------ One provider

const localMs = 1000
const awayMs = 15_000

type Answer = { status: number; body: unknown }
type Reader = (path: string, more?: { body?: Fields; base?: string; ms?: number; signal?: AbortSignal }) => Promise<Answer>

/** A list that is read once and shared, kept while fresh, and still used when a later read fails. */
class Source {
  readonly driver: Driver
  models?: ModelInfo[]
  version?: string
  problem?: ProviderProblem
  private at = 0
  private loading?: Promise<ModelInfo[]>
  private readonly shows = new Map<string, Fields>()
  readonly seen = new Map<string, number>()
  private readonly end = new AbortController()

  constructor(
    readonly id: HQProviderID,
    /** Changes when the person renames their server. */
    public name: string,
    readonly address: string,
    private readonly host: {
      fetch: typeof fetch
      patient?: typeof fetch
      now: () => number
      key: () => string | undefined
      describe: () => HQProvider
    },
  ) {
    const load = (this.near && host.patient) || host.fetch
    const now = () => this.name
    this.driver = createModelDriver({
      id,
      get name() {
        return now()
      },
      kind: isFixed(id) ? 'key' : isLocal(id) ? 'local' : 'custom',
      adapter: isFixed(id) ? fixed[id].adapter : chatAdapter(),
      fetch: load,
      address,
      key: host.key,
      needsKey: isFixed(id),
      ...(this.near ? { near: true } : {}),
      ...(id === 'ollama' ? { prepare: (model: string, signal: AbortSignal) => this.prepare(model, signal, load) } : {}),
      now: host.now,
      status: async (refresh) => {
        if (this.near) await this.load(refresh).catch(() => {})
        return host.describe()
      },
      models: (refresh) => this.load(refresh),
    })
  }

  /** On this computer or the person's own network, where asking is quick and tells nobody anything. */
  get near() {
    return isPrivateCleartextHost(new URL(this.address).hostname)
  }

  /** Ollama gives a model less than its most, by the computer's memory, and only says how much once it is loaded. */
  private async prepare(id: string, signal: AbortSignal, slow: typeof fetch): Promise<HQModel | undefined> {
    const find = (models: ModelInfo[]) => models.find((model) => model.id === id)
    try {
      // One that its maker's service answers has nothing to load, and asking it for nothing would still reach that service.
      const model = find(await this.load())
      if (!model || model.remote) return
      await this.reader(this.host.key(), slow)('/api/generate', { body: { model: id, stream: false }, ms: nearMs, signal })
      await this.loading?.catch(() => {})
      const loaded = find(await this.load(true))
      return loaded && plainModel(loaded)
    } catch {
      // The message itself will say what is wrong.
      return
    }
  }

  load(refresh = false): Promise<ModelInfo[]> {
    if (this.loading) return this.loading
    const age = this.host.now() - this.at
    const life = this.near ? 15_000 : this.problem ? 30_000 : 3_600_000
    if (!refresh && this.at && age >= 0 && age < life) {
      if (this.models) return Promise.resolve(this.models)
      if (this.problem) return Promise.reject(this.problem)
    }
    const loading = readModels(this.id, this.reader(this.host.key()), this, this.host.now())
      .then((models) => {
        this.models = models
        this.problem = undefined
        return models
      })
      .catch((error: unknown) => {
        this.problem = error instanceof ProviderProblem ? error : new ProviderProblem('shape')
        // An old list beats none, except when the key itself is refused.
        if (this.models && !refused(this.problem)) return this.models
        this.models = undefined
        throw this.problem
      })
      .finally(() => {
        this.at = this.host.now()
        this.loading = undefined
      })
    this.loading = loading
    return loading
  }

  /** What a check already learned, so opening the list next needs no second trip. */
  learn(from: { models: ModelInfo[]; version?: string }) {
    this.models = from.models
    this.version = from.version ?? this.version
    this.problem = undefined
    this.at = this.host.now()
  }

  reader(key: string | undefined, load = this.host.fetch): Reader {
    const { id, address, near } = this
    return rebased(id, address, reader(load, address, authorize(id, key), this.end.signal, near ? localMs : awayMs))
  }
  shown = (digest: string) => this.shows.get(digest)
  show = (digest: string, body: Fields) => void this.shows.set(digest, body)

  close() {
    this.end.abort()
    return this.driver.close()
  }
}

const refused = (problem?: ProviderProblem) => problem?.info.status === 401 || problem?.info.status === 403
const authorize = (id: string, key: string | undefined) => (id === 'anthropic' ? anthropicHeaders(key) : bearer(key))

function reader(load: typeof fetch, address: string, headers: Record<string, string>, stop: AbortSignal, ms: number): Reader {
  return async (path, more = {}) => {
    const url = (more.base ?? address) + path
    // A key is only ever sent to the address it was saved for.
    if (new URL(url).origin !== new URL(address).origin) throw new ProviderProblem('shape')
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), more.ms ?? ms)
    const signal = AbortSignal.any([stop, limit.signal, ...(more.signal ? [more.signal] : [])])
    try {
      const response = await load(url, {
        method: more.body ? 'POST' : 'GET',
        headers: { accept: 'application/json', ...(more.body ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(more.body ? { body: JSON.stringify(more.body) } : {}),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal,
      })
      if (!response.ok) throw problemFrom('http', await readJSON(response, signal).catch(() => undefined), response.status || 502)
      return { status: response.status, body: await readJSON(response, signal) }
    } catch (error) {
      throw error instanceof ProviderProblem ? error : new ProviderProblem('network')
    } finally {
      clearTimeout(timer)
    }
  }
}

type Memory = {
  version?: string
  shown(digest: string): Fields | undefined
  show(digest: string, body: Fields): void
  /** How much each model held when it was last loaded. */
  readonly seen: Map<string, number>
}

async function readModels(id: HQProviderID, read: Reader, memory: Memory, now: number): Promise<ModelInfo[]> {
  if (id === 'anthropic') {
    const list: Fields[] = []
    let after = ''
    for (let page = 0; page < 10; page++) {
      const { body } = await read('/models?limit=1000' + (after ? '&after_id=' + encodeURIComponent(after) : ''))
      list.push(...rows(body))
      const last = isFields(body) && body.has_more === true ? str(body.last_id) : undefined
      if (!last || last === after) break
      after = last
    }
    return anthropicModels(list)
  }
  if (id === 'openai') return openAIModels(rows((await read('/models')).body))
  if (id === 'openrouter') return openRouterModels(rows((await read('/models')).body), now)
  if (id === 'ollama') return ollamaModels(read, memory)
  if (id === 'lmstudio') {
    const [list, more] = await Promise.all([
      read('/models').then((answer) => rows(answer.body)),
      // LM Studio's own list also says how much each model can hold.
      read('/v0/models', { base: '' }).catch(() => undefined),
    ])
    return compatibleModels(list.map((row) => ({ ...details(more?.body, row.id), ...row })))
  }
  return compatibleModels(rows((await read('/models')).body))
}
const details = (body: unknown, id: unknown) =>
  isFields(body) && Array.isArray(body.data) ? body.data.filter(isFields).find((row) => row.id === id) : undefined

async function ollamaModels(read: Reader, memory: Memory): Promise<ModelInfo[]> {
  const [version, tags, loaded] = await Promise.all([
    read('/api/version'),
    read('/api/tags'),
    read('/api/ps').catch(() => undefined),
  ])
  memory.version = isFields(version.body) ? str(version.body.version) : undefined
  const list = rows(tags.body, 'models').flatMap((row) => {
    const id = str(row.model) ?? str(row.name)
    return id ? [{ row, id, digest: str(row.digest) ?? id }] : []
  })
  const running = isFields(loaded?.body) && Array.isArray(loaded.body.models) ? loaded.body.models.filter(isFields) : []
  // A few at a time. The answers are kept, as they change only with the model itself.
  const waiting = list.filter((one) => !memory.shown(one.digest))
  await Promise.all(
    Array.from({ length: Math.min(6, waiting.length) }, async () => {
      for (let one = waiting.shift(); one; one = waiting.shift()) {
        const { id, digest } = one
        const show = await read('/api/show', { body: { model: id } }).catch(() => undefined)
        if (isFields(show?.body)) memory.show(digest, show.body)
      }
    }),
  )
  const models = list.flatMap(({ row, id, digest }): ModelInfo[] => {
    const show = memory.shown(digest) ?? {}
    const caps = strings(show.capabilities) ?? strings(row.capabilities)
    if (caps ? !caps.includes('completion') : looksEmbedding(id)) return []
    const info = isFields(show.model_info) ? show.model_info : {}
    const kind = isFields(row.details) ? row.details : {}
    const max = num(Object.entries(info).find(([key]) => key.endsWith('.context_length'))?.[1]) ?? num(kind.context_length)
    // Ollama drops the start of a chat that does not fit without saying so, and often gives a model less than its most.
    const set = num(Number(/^\s*num_ctx\s+(\d+)/m.exec(str(show.parameters) ?? '')?.[1]))
    const loaded = running.find((one) => (str(one.model) ?? one.name) === id)
    const now = num(loaded?.context_length)
    if (now) memory.seen.set(digest, now)
    const remote = cloudModel(row) || cloudModel(show) || (loaded && cloudModel(loaded)) || /[:-]cloud$/i.test(id)
    // Its most is not what it gets. Until it was loaded once, HQ does not know.
    const real = now ?? set ?? memory.seen.get(digest) ?? (remote ? max : undefined)
    const context = real ? Math.min(real, max ?? real) : undefined
    return [
      {
        id,
        name: id.replace(/:latest$/, ''),
        ...(caps?.includes('thinking') ? { efforts: ['none', 'low', 'medium', 'high'] } : {}),
        ...(caps ? { images: caps.includes('vision'), tools: caps.includes('tools') } : {}),
        ...(context ? { context } : {}),
        ...(remote ? { remote } : {}),
      },
    ]
  })
  return markDefault(models, models.find((model) => model.tools) ?? models[0])
}

// ------------------------------------------------------------ The registry

export type HostProvidersOptions = {
  /** `<userData>/hq-host`. Keys go in `keys.bin` there. */
  dir: string
  cipher: SecureCipher
  fetch: typeof fetch
  /** For answers from servers nearby, which can take longer than `fetch` waits. */
  patient?: typeof fetch
  /** Codex and Claude Code. */
  apps: Driver[]
  now?: () => number
  /** Longest wait for one provider before the rest are shown without it. */
  patience?: number
}
export type ConnectInput = { provider: HQProviderID | 'custom'; key?: string; address?: string; name?: string }

export class HostProviders implements DriverRegistry {
  private readonly record: PrivateRecord<Keys>
  private readonly sources = new Map<string, Source>()
  private readonly now: () => number
  private readonly stop = new AbortController()
  private keys?: Keys

  constructor(private readonly options: HostProvidersOptions) {
    this.record = new PrivateRecord(join(options.dir, 'keys.bin'), options.cipher, validKeys)
    this.now = options.now ?? Date.now
  }

  /** False when this computer cannot keep keys safely. */
  storage(): boolean {
    try {
      this.record.check()
      this.read()
      return true
    } catch {
      return false
    }
  }

  get(id: string): Driver | undefined {
    return this.options.apps.find((app) => app.id === id) ?? this.source(id)?.driver
  }

  async list(refresh = false): Promise<HQProvider[]> {
    return Promise.all(this.drivers().map((driver) => this.statusOf(driver, refresh)))
  }

  async models(refresh = false, include: (driver: Driver) => boolean = () => true): Promise<{ provider: HQProvider; models: HQModel[] }[]> {
    const all = await Promise.all(
      this.drivers().filter(include).map(async (driver) => {
        const before = await this.statusOf(driver, refresh)
        if (before.state !== 'ready') return
        const source = this.sources.get(driver.id)
        // Asking whether a server nearby answers has just read its list.
        const models = await this.patient(driver.models(refresh && !source?.near)).catch(() => undefined)
        // A read that fails now may also change what the person should be told.
        const provider = source ? this.describe(source) : before
        return provider.state === 'ready' ? { provider, models: models ?? source?.models?.map(plainModel) ?? [] } : undefined
      }),
    )
    return all.filter((one) => one !== undefined)
  }

  /** How one of them is right now. */
  async one(id: HQProviderID): Promise<HQProvider> {
    const driver = this.get(id)
    if (!driver) throw noLonger()
    return this.statusOf(driver, false)
  }
  /** Whether a key or an address is kept. Unlike `kept`, it fails when that can't be read. */
  isSaved(id: string): boolean {
    return !!this.read().providers[id]
  }
  kept(id: string): boolean {
    return !!this.saved(id)
  }
  about(id: HQProviderID): { name: string; address?: string } {
    const { name, address } = this.source(id) ?? { name: appNames[id] }
    if (!name) throw noLonger()
    return { name, address }
  }
  /** Consent uses the configured recipient only, without fetching models or revealing a key. */
  recipient(id: HQProviderID, model: string) {
    const kind: HQProvider['kind'] = isLocal(id) ? 'local' : isCustom(id) ? 'custom' : isFixed(id) ? 'key' : 'app'
    const remote = this.source(id)?.models?.find(one => one.id === model)?.remote
    return { id, kind, ...this.about(id), remote }
  }
  async availableForFallback(id: HQProviderID, model: string, signal: AbortSignal) {
    const source = this.source(id)
    if (!source || signal.aborted) return false
    let stop: () => void
    const cancelled = new Promise<undefined>(resolve => {
      stop = () => resolve(undefined)
      signal.addEventListener('abort', stop, { once: true })
    })
    try {
      const models = await Promise.race([this.patient(source.load(source.near)), cancelled])
      return !!models && !signal.aborted && !!this.fallbackTarget(id, model)
    } catch {
      return false
    } finally {
      signal.removeEventListener('abort', stop!)
    }
  }

  /** Only the direct model loop can prove that no tools ran. Never infer locality from the provider's name. */
  fallbackTarget(id: HQProviderID, model: string, listed = true): FallbackModel | undefined {
    const source = this.source(id)
    if (!source || (isFixed(id) && !this.saved(id)?.key)) return
    if (listed && (source.problem || !source.models?.some(one => one.id === model))) return
    const recipient = this.recipient(id, model)
    const local = !modelSharing(recipient, model, key => key).label
    const generation = this.keys?.generations?.[id]
    const stamp = createHash('sha256').update(JSON.stringify([id, model, generation, recipient, local])).digest('hex')
    const hint = this.describe(source).hint
    const address = new URL(source.address).origin
    return { id: id + '/' + model, stamp, local, recipient: [source.name, address, hint && '••••' + hint].filter(Boolean).join(' · ') }
  }

  /** Only a server the person added has a name of its own. Its replies go on. */
  rename(id: HQProviderID, value: unknown): string {
    const row = this.read().providers[id]
    if (!isCustom(id) || !row) throw noLonger()
    const name = label(typeof value === 'string' ? value : undefined)
    if (!name) throw refuse('Choose a name.')
    if (name !== row.name) this.save(id, { ...row, name })
    return name
  }

  /**
   * Saves a key or an address after a free check. Nothing is kept when the check fails. `still` is asked again after the
   * check and before anything is saved.
   */
  async connect(input: ConnectInput, still?: (id: HQProviderID) => void): Promise<HQProviderID> {
    const { provider } = input
    if (typeof provider !== 'string') throw refuse('Choose where the Bot gets its answers.')
    if (Object.hasOwn(appNames, provider))
      throw refuse(`${appNames[provider]} keeps its own sign-in. Open it in Terminal and sign in there.`)
    this.checkStorage()
    const saved = this.read().providers
    const key = modelKey(input.key, provider)
    if (isFixed(provider)) {
      if (!key) throw refuse(`Paste your ${fixed[provider].name} key.`)
      if (input.address?.trim() && modelAddress(input.address) !== fixed[provider].address)
        throw refuse(`${fixed[provider].name} has a fixed address. To use another one, add your own server.`)
      const { name, address } = fixed[provider]
      const kept = saved[provider]
      const found = await this.check(provider, name, address, key)
      this.unchanged(provider, kept, still)
      this.save(provider, { key })
      this.source(provider)?.learn(found)
      return provider
    }
    if (provider !== 'custom' && !isLocal(provider) && !isCustom(provider)) throw refuse('HQ doesn’t know this provider.')
    const before = provider === 'custom' ? undefined : saved[provider]
    if (isCustom(provider) && !before) throw noLonger()
    const typed = input.address?.trim()
      ? modelAddress(input.address)
      : (before?.address ?? (isLocal(provider) ? local[provider].address : modelAddress('')))
    // Ollama and LM Studio always answer under /v1.
    const address = isLocal(provider) && !typed.endsWith('/v1') ? typed + '/v1' : typed
    // The same server twice would only be confusing.
    const twin = Object.entries(saved).find(([id, row]) => isCustom(id) && row.address === address)
    const id: HQProviderID =
      provider !== 'custom' ? provider : twin ? (twin[0] as HQProviderID) : `custom-${randomBytes(4).toString('hex')}`
    if (isCustom(id) && twin && twin[0] !== id) throw refuse('Another saved server already uses this address.')
    const kept = saved[id]
    // A key belongs to the address it was typed for. A new address starts without one.
    const use = key ?? (kept?.address === address ? kept.key : undefined)
    const name = isLocal(id) ? local[id].name : label(input.name) || kept?.name || new URL(address).host
    const found = await this.check(id, name, address, use)
    this.unchanged(id, kept, still)
    this.save(id, { address: found.address, ...(use ? { key: use } : {}), ...(isLocal(id) ? {} : { name }) })
    this.source(id)?.learn(found)
    return id
  }

  async disconnect(id: HQProviderID): Promise<void> {
    if (Object.hasOwn(appNames, id)) throw refuse(`${appNames[id]} keeps its own sign-in. Sign out in that app.`)
    if (!isFixed(id) && !isLocal(id) && !isCustom(id)) throw refuse('HQ doesn’t know this provider.')
    const keys = this.read()
    if (keys.providers[id]) {
      const providers = { ...keys.providers }
      delete providers[id]
      const generations = { ...keys.generations }
      delete generations[id]
      this.write({ version: 1, providers, generations })
    }
    await this.drop(id)
  }

  async close(): Promise<void> {
    this.stop.abort()
    const all = [...this.sources.values()].map((source) => source.close())
    this.sources.clear()
    await Promise.allSettled([...all, ...this.options.apps.map((app) => app.close())])
  }

  // ---------------------------------------------------------- Saved keys

  private checkStorage() {
    try {
      this.record.check()
    } catch {
      throw new HostError('STORAGE', 'HQ can’t keep keys safely right now. Unlock secure storage on this Mac and try again.')
    }
  }
  private read(): Keys {
    if (this.keys) return this.keys
    try {
      return (this.keys = this.record.read() ?? { version: 1, providers: {} })
    } catch {
      // Never treated as empty: the next save would wipe what is there.
      throw new HostError('STORAGE', 'HQ couldn’t read your saved keys. Unlock secure storage on this Mac and try again.')
    }
  }
  private write(next: Keys) {
    try {
      if (Object.keys(next.providers).length) this.record.write(next)
      else this.record.clear()
    } catch {
      throw new HostError('STORAGE', 'HQ couldn’t save this safely. Unlock secure storage on this Mac and try again.')
    }
    this.keys = next
  }
  private save(id: HQProviderID, row: Saved) {
    const keys = this.read()
    const before = keys.providers[id]
    const generations = { ...keys.generations }
    if (!before || before.key !== row.key || before.address !== row.address) generations[id] = randomBytes(16).toString('hex')
    this.write({ version: 1, providers: { ...keys.providers, [id]: row }, generations })
    // Running answers go on with a new key or name, but never at an address that was replaced.
    if (before?.address !== row.address) return void this.drop(id)
    const source = this.sources.get(id)
    if (source && row.name) source.name = row.name
  }
  /** What was saved in the meantime, on the Mac or another phone, is not written over. */
  private unchanged(id: HQProviderID, kept: Saved | undefined, still?: (id: HQProviderID) => void) {
    if (!still) return
    still(id)
    if (this.read().providers[id] !== kept) throw new HostError('CONFLICT', 'This provider was changed somewhere else. Check it and try again.')
  }
  private saved(id: string): Saved | undefined {
    try {
      return this.read().providers[id]
    } catch {
      return
    }
  }
  private async drop(id: string) {
    const source = this.sources.get(id)
    this.sources.delete(id)
    await source?.close()
  }

  // ---------------------------------------------------------- Checks

  /** Free: reads the model list, and for OpenRouter, whose list is public, what the key may do. Never sends a prompt. */
  private async check(id: HQProviderID, name: string, address: string, key: string | undefined) {
    const near = isPrivateCleartextHost(new URL(address).hostname)
    const at = (where: string) =>
      reader(this.options.fetch, where, authorize(id, key), this.stop.signal, near ? 5000 : awayMs)
    const shows = new Map<string, Fields>()
    const memory: Memory = { shown: (digest) => shows.get(digest), show: (digest, body) => void shows.set(digest, body), seen: new Map() }
    const list = (where: string) => readModels(id, rebased(id, where, at(where)), memory, this.now())
    try {
      if (id === 'openrouter') await at(address)('/key')
      try {
        return { address, models: await list(address), version: memory.version }
      } catch (error) {
        // Most servers answer under /v1, and people leave it out.
        const missing = error instanceof ProviderProblem && (error.kind === 'shape' || [404, 405].includes(error.info.status ?? 0))
        if (!isCustom(id) || !missing || new URL(address).pathname !== '/') throw error
        return { address: address + '/v1', models: await list(address + '/v1'), version: memory.version }
      }
    } catch (error) {
      throw checkFailure(error, name, near, !!key)
    }
  }

  // ---------------------------------------------------------- What people see

  private drivers(): Driver[] {
    let custom: string[] = []
    try {
      custom = Object.keys(this.read().providers).filter(isCustom)
    } catch {
      // Shown as locked on the others.
    }
    const own = (ids: string[]) => ids.flatMap((id) => this.source(id)?.driver ?? [])
    return [...own(Object.keys(fixed)), ...this.options.apps, ...own(Object.keys(local)), ...own(custom)]
  }

  private source(id: string): Source | undefined {
    const there = this.sources.get(id)
    if (there) return there
    const saved = this.saved(id)
    if (!isFixed(id) && !isLocal(id) && !(isCustom(id) && saved)) return
    const name = isFixed(id) ? fixed[id].name : isLocal(id) ? local[id].name : (saved?.name ?? 'Your server')
    const address = isFixed(id) ? fixed[id].address : (saved?.address ?? (isLocal(id) ? local[id].address : ''))
    const source: Source = new Source(id, name, address, {
      fetch: this.options.fetch,
      patient: this.options.patient,
      now: this.now,
      key: () => {
        const row = this.saved(id)
        return isFixed(id) || row?.address === address ? row?.key : undefined
      },
      describe: () => this.describe(source),
    })
    this.sources.set(id, source)
    return source
  }

  private describe(source: Source): HQProvider {
    const { id, name, address, problem, models, version } = source
    const saved = this.saved(id)
    const more = saved?.key && saved.key.length >= 12 ? { hint: saved.key.slice(-4) } : {}
    if (isFixed(id)) {
      const base = { id, name, kind: 'key' as const, ...more }
      if (!saved?.key) {
        let detail = `Add your ${name} key.`
        try {
          this.read()
        } catch (error) {
          detail = (error as Error).message
        }
        return { ...base, state: 'off', detail }
      }
      if (problem?.info.status === 401) return { ...base, state: 'off', detail: `${name} didn’t accept the saved key. Add it again.` }
      if (problem?.kind === 'network' && !models)
        return { ...base, state: 'offline', detail: `HQ couldn’t reach ${name}. Check your connection.` }
      return { ...base, state: 'ready' }
    }
    const base = { id, name, kind: isLocal(id) ? ('local' as const) : ('custom' as const), address, ...more, ...(version ? { version } : {}) }
    if (problem && refused(problem))
      return { ...base, state: 'off', detail: saved?.key ? `${name} didn’t accept the saved key. Add it again.` : `${name} asks for a key.` }
    // An old list helps a running answer, but a server nearby that is closed should say so.
    if (problem && (source.near || !models)) {
      const detail = isLocal(id)
        ? saved
          ? `${name} isn’t answering at this address. Open it there, then try again.`
          : `Install and open ${name} to run models on this Mac.`
        : `${name} isn’t answering. Check that it is on.`
      return { ...base, state: isLocal(id) && !saved ? 'off' : 'offline', detail }
    }
    // Someone's own server may only keep its list to itself, so a typed name still works there.
    if (models && !models.length)
      return { ...base, state: isLocal(id) ? 'noModel' : 'ready', detail: `Install a model in ${name} first.` }
    return { ...base, state: 'ready' }
  }

  private async statusOf(driver: Driver, refresh: boolean): Promise<HQProvider> {
    const status = await this.patient(driver.status(refresh)).catch(() => undefined)
    if (status) return status
    const name = appNames[driver.id] ?? this.sources.get(driver.id)?.name ?? driver.id
    const kind = Object.hasOwn(appNames, driver.id) ? 'app' : isLocal(driver.id) ? 'local' : isFixed(driver.id) ? 'key' : 'custom'
    return { id: driver.id, name, kind, state: 'offline', detail: `${name} didn’t answer. Try again.` }
  }

  /** The result, or undefined when it takes too long. The work goes on and is there next time. */
  private async patient<T>(work: Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        work,
        new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), this.options.patience ?? 6000))),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}



/** Ollama's own calls sit beside `/v1`, and LM Studio's under `/api`. */
function rebased(id: string, address: string, read: Reader): Reader {
  const root = address.replace(/\/v1$/, '')
  if (id === 'ollama') return (path, more) => read(path, { ...more, base: root })
  if (id === 'lmstudio') return (path, more) => read(path, more?.base === '' ? { ...more, base: root + '/api' } : more)
  return read
}

function checkFailure(error: unknown, name: string, near: boolean, key: boolean): HostError {
  const problem = error instanceof ProviderProblem ? error : new ProviderProblem('shape')
  const { status, detail = '' } = problem.info
  if (problem.kind === 'network')
    return new HostError(
      'OFFLINE',
      near ? `${name} isn’t answering. Check that it is open and that the address is right.` : `HQ couldn’t reach ${name}. Check the address and your connection.`,
    )
  // Said by OpenAI for a key that was made with fewer rights.
  if ((status === 401 || status === 403) && /scope|permission/i.test(detail) && key)
    return new HostError('SIGN_IN', `This key can’t read the list of ${name} models. Allow that for the key, or use another one.`)
  if (status === 401 || status === 403)
    return new HostError('SIGN_IN', key ? `${name} didn’t accept this key. Check it and try again.` : `${name} asks for a key.`)
  if (status === 402) return new HostError('BILLING', `Your ${name} account has a billing problem.`)
  if (status === 429) return new HostError('RATE_LIMIT', `${name} is limiting requests right now. Try again in a few minutes.`)
  if (problem.kind === 'shape' || status === 404 || status === 405)
    return new HostError('NO_MODELS', `HQ found no list of models at this address. Check the address of ${name}.`)
  return new HostError('PROVIDER', `${name} is having trouble right now. Try again in a few minutes.`)
}
