import { createHmac, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { AgentConfig, AgentField, AgentOps, SettingKind, SettingValue } from '../src/shared/agent'
import { record, string } from '../src/shared/identity'
import { maskSecrets } from '../src/shared/maskSecrets'
import { knownChoices, personalities, toolUseKey } from '../src/shared/settingChoices'
import { recordingProblem, speechKeys, speechSuggestions, ttsKeys } from '../src/shared/speechSettings'
import { checkConfig } from './backupRecords'
import { validProfile } from './connection'
import { GatewayHttpError, type GatewayHttp } from './gatewayHttp'

type Row = Record<string, unknown>
const own = Object.hasOwn
// A gateway names the paths. None of them may reach an object's prototype.
const unsafePath = /(?:^|\.)(?:__proto__|constructor|prototype)(?:\.|$)/
const missing = Symbol()

export const staleConfig = 'Another client changed this Bot. Reload the settings before saving.'
const unconfirmed = 'Hermes did not confirm every change. Reload to check the saved settings.'

// OpenTelemetry attributes are literal dotted keys at the last level.
function parts(path: string) {
  const list = path.split('.')
  return path.startsWith('monitoring.gateway_health_export.resource_attributes.')
    ? [...list.slice(0, 3), list.slice(3).join('.')]
    : list
}
function at(data: unknown, path: string): unknown {
  for (const part of parts(path)) {
    const row = record(data)
    if (!own(row, part)) return missing
    data = row[part]
  }
  return data
}
function assign(target: Row, path: string, value: unknown) {
  const names = parts(path)
  const leaf = names.pop()!
  for (const name of names) target = (target[name] ??= {}) as Row
  target[leaf] = value
}

// Unset by default in Hermes, so the schema cannot tell that they hold a number.
const optionalNumbers = new Set([
  'agent.max_turns',
  'agent.budget_warning_ratio',
  'agent.run_budget_seconds',
  'max_concurrent_sessions',
  'context_file_max_chars',
  'compression.threshold_tokens',
  'compression.codex_responses_compact_threshold',
  'auxiliary.compression.no_progress_timeout',
  'vision.max_calls_per_image',
  'delegation.max_iterations',
  'cron.max_parallel_jobs',
  'kanban.max_in_progress',
  'kanban.max_in_progress_per_profile',
  'database.wal_autocheckpoint',
  'database.journal_size_limit',
])
const wholeNumber =
  /(?:^|[._])(?:limit|days|chars|tokens|port|turns|retries|lines|bytes|length|last_n|snapshots|children|iterations|sessions|jobs)$/
// Structured records can contain routes and credentials. They have their own editors.
const structured = new Set([
  'model',
  'fallback_providers',
  'delegation.fallback_providers',
  'gateway.profile_routes',
  'moa.presets.default.reference_models',
  'plugins.host.launcher',
])
const secretLeaf =
  /^(?:api_?key|key|token|id_token|jwt|passwd|authorization)$|(?:^|_)(?:access_token|refresh_token|auth_token|service_account_token|bearer|cookie|password|password_hash|passphrase|secret|credentials?)$|_(?:key|token)$/i
// Settings every current Hermes reads, even when a gateway's schema leaves them out.
const standard: Record<string, { type: SettingKind; value: SettingValue }> = {
  'agent.reasoning_effort': { type: 'select', value: '' },
  'sessions.auto_archive': { type: 'boolean', value: false },
  'sessions.auto_archive_days': { type: 'number', value: 30 },
}
// Shown when the record holds them although the schema does not describe them.
const curated = [
  'model_context_length',
  'agent.service_tier',
  'display.personality',
  'timezone',
  'display.show_reasoning',
  'agent.clarify_timeout',
  'agent.image_input_mode',
  'terminal.cwd',
  'desktop.repo_scan_enabled',
  'desktop.repo_scan_roots',
  'desktop.repo_scan_exclude_paths',
  'code_execution.mode',
  'terminal.persistent_shell',
  'terminal.env_passthrough',
  'file_read_max_chars',
  'approvals.mode',
  'approvals.timeout',
  'approvals.mcp_reload_confirm',
  'command_allowlist',
  'security.redact_secrets',
  'security.allow_private_urls',
  'checkpoints.enabled',
  'browser.use_real_profile',
  'browser.allow_private_urls',
  'browser.auto_local_for_private_urls',
  'browser.cdp_url',
  'browser.cloud_provider',
  'browser.engine',
  'memory.memory_enabled',
  'memory.user_profile_enabled',
  'memory.memory_char_limit',
  'memory.user_char_limit',
  'memory.provider',
  'context.engine',
  'compression.enabled',
  'compression.threshold',
  'compression.codex_gpt55_autoraise',
  'compression.target_ratio',
  'compression.protect_last_n',
  'auxiliary.compression.timeout',
  'toolsets',
  'terminal.backend',
  'terminal.timeout',
  'terminal.docker_image',
  'terminal.singularity_image',
  'terminal.modal_image',
  'terminal.daytona_image',
  'tool_output.max_bytes',
  'tool_output.max_lines',
  'tool_output.max_line_length',
  'checkpoints.max_snapshots',
  'agent.max_turns',
  'agent.api_max_retries',
  toolUseKey,
  ...speechKeys,
  ...ttsKeys,
]

function secret(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(secret)
  if (typeof value !== 'string') return value !== null && typeof value === 'object'
  return (
    value.includes('\0') ||
    value.includes('${') ||
    maskSecrets(value) !== value ||
    /:\/\/[^/\s]*@|[?&](?:token|key|signature|code)=/i.test(value)
  )
}
const scalar = (v: unknown) =>
  v === null ||
  typeof v === 'string' ||
  typeof v === 'boolean' ||
  (typeof v === 'number' && Number.isFinite(v))
const supported = (v: unknown) =>
  scalar(v) || (Array.isArray(v) && v.every((item) => item !== null && scalar(item)))
const inferred = (v: unknown): SettingKind =>
  typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : Array.isArray(v) ? 'list' : 'string'
// YAML reads a bare `off` as false. Hermes accepts both.
function readable(key: string, value: unknown) {
  if (value !== false) return value
  return key === 'approvals.mode' ? 'off' : key === 'agent.reasoning_effort' ? 'none' : value
}

/** A bounded projection: labels, safe values and choices. Raw records and credentials stay in this process. */
export function configFields(config: Row, response: Row, defaults: Row = {}): AgentField[] {
  const schema: Record<string, Row> = {}
  for (const [key, spec] of Object.entries(record(response.fields ?? response)))
    if (
      /^[\w.-]{1,200}$/.test(key) &&
      !key.startsWith('_') &&
      !unsafePath.test(key) &&
      own(record(spec), 'type')
    )
      schema[key] = record(spec)
  const saved = (key: string) => {
    const value = at(config, key)
    return value === missing ? at(defaults, key) : value
  }
  for (const [key, spec] of Object.entries(standard)) schema[key] ??= { type: spec.type }
  for (const key of curated) {
    const value = saved(key)
    if (!own(schema, key) && value !== missing) schema[key] = { type: inferred(value) }
  }
  return Object.entries(schema).map(([key, spec]) => {
    const fallback = own(standard, key) ? standard[key].value : key === 'model_context_length' ? 0 : null
    let original = at(defaults, key)
    // Without a known default there is nothing to reset to.
    const known = original !== missing || own(standard, key) || key === 'model_context_length'
    if (original === missing) original = fallback
    original = readable(key, original)
    let value = at(config, key)
    value = value === missing ? original : readable(key, value)
    let kind = string(spec.type) || 'string'
    if (kind === 'text') kind = 'string'
    if (optionalNumbers.has(key) || key === 'model_context_length') kind = 'number'
    if (key === 'computer_use.no_overlay') kind = 'boolean'
    if (
      key === 'proxy.upstream_deny_cidrs' ||
      (key === 'kanban.dispatch_profiles' && typeof value !== 'string')
    )
      kind = 'list'
    let options = Array.isArray(spec.options)
      ? spec.options.filter((v): v is string => typeof v === 'string')
      : []
    if (key === 'timezone')
      options = ['', ...(options.length ? options : ['UTC', ...Intl.supportedValuesOf('timeZone')])]
    else if (key === 'display.personality') options = personalities(config)
    else if (own(knownChoices, key)) options = [...knownChoices[key], ...options]
    if (own(speechSuggestions, key)) {
      kind = 'string'
      options = []
    }
    if (key === toolUseKey || (options.length && (kind === 'string' || kind === 'select'))) kind = 'select'
    else if (kind === 'select') kind = 'string'
    const field: AgentField = {
      key,
      kind: kind as SettingKind,
      description: maskSecrets(string(spec.description)).slice(0, 500),
      custom: (known || Object.keys(defaults).length > 0) && !isDeepStrictEqual(value, original),
    }
    const leaf = key.split('.').at(-1)!
    if (
      key === 'browser.cdp_url' &&
      value &&
      (typeof value !== 'string' || !/^(?:https?|wss?):\/\/[a-zA-Z0-9.[\]:-]+\/?$/.test(value))
    )
      field.disabled = 'reference' // A debugger path or query can itself grant browser access.
    else if (secretLeaf.test(leaf) && key !== 'voice.record_key') field.disabled = 'protected'
    else if (structured.has(key)) {
      field.disabled = 'special'
      if (key === 'model' && typeof value === 'string' && !secret(value)) field.value = value
    } else if (
      !['number', 'boolean', 'string', 'list', 'select'].includes(kind) ||
      !supported(value) ||
      !supported(original) ||
      (kind === 'list' ? value !== null && !Array.isArray(value) : Array.isArray(value))
    )
      field.disabled = 'unknown'
    else if (secret(value) || secret(original)) field.disabled = 'reference'
    else {
      field.value = value as SettingValue
      if (known) field.original = original as SettingValue
      if (kind === 'select') {
        const list = options.filter((option) => !secret(option))
        for (const v of [original, value]) if (typeof v === 'string' && v && !list.includes(v)) list.push(v)
        if ((spec.clearable === true || original === '') && !list.includes('')) list.unshift('')
        field.options = [...new Set(list)]
      }
      if (kind === 'number')
        field.whole =
          key === 'model_context_length' ||
          key === 'voice.max_recording_seconds' ||
          (key !== 'agent.budget_warning_ratio' && (optionalNumbers.has(key) || wholeNumber.test(key)))
    }
    return field
  })
}

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
export function checkSetting(field: AgentField, value: unknown) {
  const { key, kind } = field
  const invalid = 'Invalid value for ' + key + '.'
  ensure(!field.disabled, 'Use the dedicated Hermes controls for this setting.')
  if (value === null && field.original === null) return
  ensure(!secret(value), 'Keep credentials and environment references out of this setting.')
  if (kind === 'boolean') ensure(typeof value === 'boolean', invalid)
  else if (kind === 'number') {
    ensure(
      typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER,
      invalid,
    )
    ensure(!field.whole || Number.isSafeInteger(value), invalid)
    if (key === 'sessions.auto_archive_days') ensure(value >= 1, invalid)
    if (key === 'model_context_length')
      ensure(
        value === 0 || (value >= 64_000 && value <= 100_000_000),
        'Use 64K to 100M tokens, or 0 for Automatic.',
      )
    if (['compression.threshold', 'compression.target_ratio', 'agent.budget_warning_ratio'].includes(key))
      ensure(value > 0 && value <= 1, 'Enter a ratio greater than zero and no larger than one.')
    const recording = recordingProblem(key, value)
    ensure(!recording, recording ?? '')
    if (/^memory\..*_char_limit$/.test(key)) ensure(value > 0, 'Memory limits must be positive.')
    if (optionalNumbers.has(key)) ensure(value >= 0, invalid)
    if (/[._]port$/.test(key)) ensure(value >= 0 && value <= 65535, 'Ports must be between 0 and 65535.')
  } else if (kind === 'list')
    ensure(
      Array.isArray(value) && value.length <= 5000 && value.every((v) => v !== null && scalar(v)),
      invalid,
    )
  else if (key === toolUseKey)
    ensure(
      typeof value === 'boolean' ||
        (value !== 'true' &&
          value !== 'false' &&
          typeof value === 'string' &&
          field.options?.includes(value)),
      invalid,
    )
  else {
    ensure(typeof value === 'string' && value.length <= 131072, invalid)
    if (kind === 'select') ensure(field.options?.includes(value), invalid)
  }
}

/** The sparse record a save sends. Hermes merges it, so untouched and unknown keys stay as they are. */
export function configPatch(config: Row, fields: AgentField[], input: unknown) {
  const changes = record(input)
  const patch: Row = {}
  ensure(Object.keys(changes).length, 'There are no pending changes.')
  for (const [key, value] of Object.entries(changes)) {
    const field = fields.find((row) => row.key === key)
    ensure(field, 'This setting is unavailable on this gateway.')
    checkSetting(field, value)
    // A merge keeps the old window when the web form sends 0. An explicit zero clears it. Without a saved
    // window Hermes may hold the model as a plain name, which a record would replace.
    assign(
      patch,
      key === 'model_context_length' && value === 0 && Number(config[key]) > 0 ? 'model.context_length' : key,
      value,
    )
  }
  // HQ for iPhone and the web app always save the two archive settings together.
  if (own(changes, 'sessions.auto_archive') && !own(changes, 'sessions.auto_archive_days')) {
    const days = at(config, 'sessions.auto_archive_days')
    assign(patch, 'sessions.auto_archive_days', typeof days === 'number' && days >= 1 ? days : 30)
  }
  return patch
}

const staticTtlMs = 5 * 60_000
const maxStaticCache = 8

export function gatewayConfig(
  http: GatewayHttp,
  owner: (profile: string) => string | undefined,
  busy: (profile: string) => boolean = () => false,
  version: () => string | undefined = () => undefined,
): Pick<
  { [K in keyof AgentOps]: (q: AgentOps[K][0]) => Promise<AgentOps[K][1]> },
  'agentConfig' | 'agentUpdate'
> {
  const salt = randomBytes(32)
  const writing = new Set<string>()
  const staticCache = new Map<string, { at: number; schema: Row; defaults: Row }>()
  const staticFlights = new Map<string, Promise<{ schema: Row; defaults: Row }>>()
  function session(profile: string) {
    const target = validProfile(profile) && profile !== 'all' ? owner(profile) : undefined
    ensure(target, 'Choose a connected Bot.')
    const check = () => ensure(owner(profile) === target, 'The connection changed. Reopen this page.')
    const send = async (path: string, body?: unknown, timeout = 60000) => {
      check()
      const data = await http({
        profile,
        path,
        body,
        method: body === undefined ? 'GET' : 'PUT',
        includeDefaultProfile: true,
        timeout,
      })
      check()
      return data
    }
    const optional = (path: string) =>
      send(path, undefined, 12000).catch(() => {
        check()
        return {} as Row
      })
    const readStatic = async () => {
      const key = JSON.stringify([target, version() ?? ''])
      const cached = staticCache.get(key)
      if (cached && Date.now() - cached.at < staticTtlMs) {
        staticCache.delete(key)
        staticCache.set(key, cached)
        return { schema: cached.schema, defaults: cached.defaults }
      }
      const inFlight = staticFlights.get(key)
      if (inFlight) {
        const res = await inFlight
        check()
        return res
      }
      const flight = Promise.all([send('/api/config/schema'), optional('/api/config/defaults')])
        .then(([schema, defaults]) => {
          if (owner(profile) === target) {
            staticCache.delete(key)
            staticCache.set(key, { at: Date.now(), schema, defaults })
            while (staticCache.size > maxStaticCache) {
              staticCache.delete(staticCache.keys().next().value!)
            }
          }
          return { schema, defaults }
        })
        .finally(() => {
          if (staticFlights.get(key) === flight) staticFlights.delete(key)
        })
      staticFlights.set(key, flight)
      return flight
    }
    const read = async () => {
      // The defaults, notices and browser check are extras. Older gateways work without them.
      const [config, { schema, defaults }, notices] = await Promise.all([
        send('/api/config'),
        readStatic(),
        optional('/api/config/issues'),
      ])
      checkConfig(config)
      const fields = configFields(config, schema, defaults)
      const browser = record(config.browser)
      const status = browser.use_real_profile === true ? await optional('/api/status') : {}
      const blocker = string(status.real_browser_profile_blocker)
      const result: AgentConfig = {
        fields,
        revision: createHmac('sha256', salt)
          .update(JSON.stringify([target, profile, config]))
          .digest('hex'),
        issues: (Array.isArray(notices.issues) ? notices.issues : []).slice(0, 75).flatMap((item) => {
          const row = record(item)
          const message = maskSecrets(string(row.message)).slice(0, 500)
          return message
            ? [
                {
                  message,
                  severity: string(row.severity) || 'warning',
                  hint: maskSecrets(string(row.hint)).slice(0, 500),
                },
              ]
            : []
        }),
        browser: {
          environment: blocker === 'environment',
          address: !!browser.cdp_url,
          provider: !!browser.cloud_provider,
          blocker: blocker || undefined,
        },
      }
      return { config, result }
    }
    return { read, send }
  }
  return {
    agentConfig: async ({ profile }) => (await session(profile).read()).result,
    agentUpdate: async ({ profile, revision, changes }) => {
      const { read, send } = session(profile)
      ensure(!writing.has(profile), 'Wait for this Bot’s settings to finish saving.')
      ensure(Buffer.byteLength(JSON.stringify(changes ?? null)) < 1024 * 1024, 'These changes are too large.')
      ensure(
        !busy(profile) || !Object.keys(record(changes)).some((key) => key.startsWith('browser.')),
        'Close the active browser or wait for its update first.',
      )
      writing.add(profile)
      try {
        const before = await read()
        ensure(before.result.revision === revision, staleConfig)
        const patch = configPatch(before.config, before.result.fields, changes)
        try {
          const reply = await send('/api/config', { config: patch })
          ensure(
            reply.ok !== false && !reply.error,
            'Hermes declined the save. Check the values and any profile restrictions.',
          )
        } catch (error) {
          if (error instanceof GatewayHttpError && [400, 422, 500].includes(error.status))
            throw Error('Hermes declined the save. Check the values and any profile restrictions.')
          throw error
        }
        let after
        try {
          after = await read()
        } catch {
          throw Error(unconfirmed)
        }
        const now = new Map(after.result.fields.map((field) => [field.key, field.value]))
        for (const [key, value] of Object.entries(changes))
          ensure(
            isDeepStrictEqual(now.get(key), value),
            'Hermes returned a different value for ' + key + '. Reload to check the saved settings.',
          )
        return after.result
      } finally {
        writing.delete(profile)
      }
    },
  }
}
