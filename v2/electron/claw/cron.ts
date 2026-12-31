import { validDay } from '../../src/shared/clawAnalytics'
import { record } from '../../src/shared/identity'
import { cronWords, everyWords } from '../../src/shared/schedule'
import { cleanCustom, customPlaceholder, customRecurrence } from '../../src/shared/clawSchedule'
import {
  ours,
  at,
  date,
  integer,
  label,
  longField,
  numberField,
  parts,
  pick,
  rows,
  text,
  textField,
  safe,
  toggle,
  validKey,
  type Values,
  type Data,
} from './fields'
import type { ClawField } from '../../src/shared/clawTools'
import { modelPair } from './models'
import type { Page } from './page'

export const jobID = (j: Data) => label(j, 'id', 'jobId')
export const jobTitle = (j: Data) => label(j, 'name', 'displayName', 'id', 'jobId')
export const jobOwner = (j: Data, fallback: string) =>
  label(j, 'effectiveAgentId', 'agentId') ||
  text(at(j, 'owner', 'agentId')) ||
  /^agent:([^:]+):/.exec(text(j.sessionKey))?.[1] ||
  fallback

type Read = (method: string, params: Data) => Promise<Data>
export type JobListContext = {
  scope: object
  epoch: string
  listen?: (receive: (name: string, payload: Data) => void) => () => void
  ttlMs?: number
}
type JobListState = {
  epoch: string
  version: number
  inFlight?: Promise<Data[]>
  cached?: { items: Data[]; expires: number }
  off?: () => void
}
const jobListCache = new WeakMap<object, JobListState>()

export function cronContext(p: Page): JobListContext {
  return {
    scope: p.wire.scope ?? p.scope ?? p.wire,
    epoch: p.wire.epoch,
    listen: p.wire.listen,
    ttlMs: p.wire.scope ? 3000 : 0,
  }
}

export function invalidateJobList(scope: object) {
  const state = jobListCache.get(scope)
  if (!state) return
  state.version++
  state.inFlight = undefined
  state.cached = undefined
}

async function fetchJobList(read: Read, through?: string) {
  const result = new Map<string, Data>()
  let offset = 0
  for (let page = 0; page < 100; page++) {
    const list = await read('cron.list', { includeDisabled: true, limit: 200, ...(offset ? { offset } : {}) })
    const items = list.jobs ?? list.items
    if (!Array.isArray(items)) throw Error('The gateway did not return a job list.')
    const n = result.size
    for (const j of rows(items)) {
      const id = jobID(j)
      if (!id && jobTitle(j)) {
        // Older compact lists may omit IDs. Keep the summary visible, but
        // never guess a mutation target from the name.
        result.set('\0' + JSON.stringify([jobOwner(j, ''), jobTitle(j), j.schedule]), j)
        continue
      }
      if (!validKey(id) || result.has(id)) continue
      result.set(id, j)
      if (id === through) return [...result.values()]
    }
    const next = typeof list.nextOffset === 'number' ? list.nextOffset : offset + items.length
    const more =
      list.hasMore ??
      (typeof list.total === 'number' ? next < list.total : typeof list.nextOffset === 'number')
    if (!more) return [...result.values()]
    if (!Number.isSafeInteger(next) || next <= offset || n === result.size) break
    offset = next
  }
  throw Error('Could not read the next page of scheduled jobs. Refresh to try again.')
}

export async function jobList(read: Read, through?: string, ctx?: JobListContext) {
  // Targeted mutation pre-checks always bypass cache and scan fresh.
  if (through !== undefined || !ctx) return fetchJobList(read, through)
  let state = jobListCache.get(ctx.scope)
  if (!state) {
    state = { epoch: ctx.epoch, version: 0 }
    jobListCache.set(ctx.scope, state)
  } else if (state.epoch !== ctx.epoch) {
    state.off?.()
    state.off = undefined
    state.epoch = ctx.epoch
    state.version++
    state.inFlight = undefined
    state.cached = undefined
  }
  if (ctx.listen && !state.off) {
    const owned = state
    owned.off = ctx.listen((name) => {
      if (name === 'cron' || name === 'cron.changed' || name === 'connection.closed' || name === 'connection.gap') {
        owned.version++
        owned.inFlight = undefined
        owned.cached = undefined
        if (name === 'connection.closed') {
          owned.off?.()
          owned.off = undefined
        }
      }
    })
  }
  const ttlMs = ctx.ttlMs ?? 0
  if (ttlMs > 0 && state.cached && state.cached.expires > Date.now()) {
    return state.cached.items.slice()
  }
  if (state.inFlight) return state.inFlight.then((items) => items.slice())
  const epoch = ctx.epoch
  const version = state.version
  const owned = state
  const pending = fetchJobList(read)
    .then((items) => {
      if (owned.inFlight === pending) owned.inFlight = undefined
      if (owned.epoch === epoch && owned.version === version && ttlMs > 0) {
        owned.cached = { items, expires: Date.now() + ttlMs }
      }
      return items
    })
    .catch((err) => {
      if (owned.inFlight === pending) owned.inFlight = undefined
      throw err
    })
  owned.inFlight = pending
  return pending.then((items) => items.slice())
}
// After repeated failures the gateway turns a job off by itself and records why.
export function turnedOff(j: Data) {
  const off = record(at(j, 'state', 'autoDisabled') ?? j.autoDisabled)
  if (j.enabled !== false || !off.reason) return ''
  const when = date(off.atMs),
    count = text(off.consecutiveErrors),
    cause = { 'consecutive-failures': 'failed run', 'schedule-errors': 'schedule error' }[text(off.reason)]
  return (
    'Turned off by the gateway' +
    (when ? ' on ' + when : '') +
    (cause && count ? ' after ' + count + ' ' + cause + (count === '1' ? '' : 's') : '')
  )
}
export function scheduleText(source: unknown) {
  const s = record(source)
  if (s.kind === 'at') return text(s.at)
  if (s.kind === 'every' && typeof s.everyMs === 'number') {
    const ms = s.everyMs
    for (const [unit, size] of [
      ['d', 86400000],
      ['h', 3600000],
      ['m', 60000],
      ['s', 1000],
    ] as const) {
      if (ms % size === 0 || size === 1000) return 'every ' + ms / size + unit
    }
  }
  return text(s.expr)
}
export function scheduleWords(source: unknown) {
  const s = record(source)
  if (s.kind === 'at') return date(s.at) || text(s.at)
  if (s.kind === 'every' && typeof s.everyMs === 'number') return everyWords(s.everyMs) ?? scheduleText(s)
  return cronWords(text(s.expr)) ?? scheduleText(s)
}
export function schedule(v: Values, previous?: unknown): Data {
  // Match the examples in the phone editor. These use the gateway's clock.
  let raw = cleanCustom(v.schedule)
  raw = customRecurrence(raw) ?? raw
  const repeat =
    /^every\s+(\d+(?:\.\d+)?)\s*(w(?:eeks?|ks?)?|d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)$/i.exec(
      raw,
    )
  if (repeat) {
    if (v.tz || v.stagger) throw Error('Time zone and stagger apply only to cron expressions.')
    const unit = repeat[2][0].toLowerCase()
    const ms = Math.round(
      Number(repeat[1]) * ({ w: 604800000, d: 86400000, h: 3600000, m: 60000, s: 1000 }[unit] ?? 0),
    )
    if (!Number.isSafeInteger(ms) || ms < 1000) throw Error('Choose an interval of at least one second.')
    return {
      kind: 'every',
      everyMs: ms,
      ...(v.anchor ? { anchorMs: integer(v.anchor, 0, 8640000000000000) } : {}),
    }
  }
  if (/^\d{4}-\d\d-\d\dT/.test(raw)) {
    if (v.tz || v.stagger || v.anchor) throw Error('Remove recurring options for a one-time job.')
    const match = /^(\d{4}-\d\d-\d\d)T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.exec(raw)
    if (!match || !validDay(match[1]) || !Number.isFinite(Date.parse(raw)))
      throw Error('Include a time and zone, such as 2028-06-04T09:00:00Z.')
    return { kind: 'at', at: raw }
  }
  if (v.anchor) throw Error('An anchor applies only to intervals.')
  if (!/^[\w?,\/*# -]+$/.test(raw) || ![5, 6].includes(raw.split(/\s+/).length) || /^[a-z]/i.test(raw))
    throw Error('Enter a cron expression, an interval such as every 15m, or an ISO date and time.')
  if (v.tz)
    try {
      new Intl.DateTimeFormat(undefined, { timeZone: v.tz })
    } catch {
      throw Error('Enter a valid time zone.')
    }
  return {
    kind: 'cron',
    expr: raw,
    ...(v.tz ? { tz: v.tz } : record(previous).tz != null ? { tz: null } : {}),
    // cron.update keeps a saved stagger that is left out and refuses null. 0 runs exactly on schedule.
    ...(v.stagger
      ? { staggerMs: integer(v.stagger, 0, 86400000) }
      : record(previous).staggerMs != null
        ? { staggerMs: 0 }
        : {}),
  }
}
export function scheduleFields(job: Data = {}, create = false, hq = false): ClawField[] {
  const rule = record(job.schedule)
  return [
    textField(
      'name',
      'Job name',
      job.name,
      create,
      create ? 'Leave the name blank and it’s named after the prompt.' : undefined,
    ),
    longField('description', 'Description', job.description, true),
    {
      ...textField(
        'schedule',
        'Schedule',
        scheduleText(rule) || '0 9 * * *',
        false,
        'Use a cron expression, every 2h, or a date with a zone such as 2028-06-04T09:00:00Z.',
      ),
      kind: 'schedule',
      saved: !create,
      placeholder: customPlaceholder,
    },
    {
      ...textField(
        'tz',
        'Cron time zone',
        rule.tz,
        true,
        hq
          ? 'For example, America/Chicago. Leave empty to use this Mac’s time zone.'
          : 'For example, America/Chicago. Leave empty to use the gateway time zone.',
      ),
      when: { key: 'schedule', schedule: 'cron' },
    },
    // A saved value still shows, so that saving never drops it unseen.
    ...(hq && rule.staggerMs == null ? [] : [{
      ...numberField('stagger', 'Cron stagger in milliseconds', rule.staggerMs, true),
      when: { key: 'schedule', schedule: 'cron' as const },
    }]),
    ...(hq && rule.anchorMs == null ? [] : [{
      ...numberField('anchor', 'Interval anchor in Unix milliseconds', rule.anchorMs, true),
      when: { key: 'schedule', schedule: 'every' as const },
    }]),
    ...(hq ? [] : [ours(
      pick(
        'wake',
        'Wakes the Bot',
        [
          ['now', 'Now'],
          ['next-heartbeat', 'Next heartbeat'],
        ],
        text(job.wakeMode),
      ),
    )]),
    toggle('remove', 'Delete job after run', job.deleteAfterRun === true),
  ]
}
// Where a job runs. The gateway saves the current chat as its own session name.
export const targetWords = (target: unknown, hq = false) => {
  const id = text(target)
  if (hq) return id === 'main' ? 'The Bot’s main chat' : 'A new chat each time'
  return (
    { isolated: 'Isolated', main: 'Main session', current: 'Current' }[id] ??
    (id.startsWith('session:') ? 'Saved conversation' : id)
  )
}
export const editableTarget = (target: unknown) =>
  ['main', 'isolated', 'current'].includes(text(target)) || text(target).startsWith('session:')
export type Models = [string, string][]
export function modelChoices(data: Data): Models {
  const found = new Map<string, string>()
  for (const item of rows(data.models)) {
    const { model, provider } = modelPair(item.id, item.provider)
    if (!model || item.available === false || item.manualSelectionAllowed === false) continue
    const id = !provider || provider === 'openclaw' ? model : provider + '/' + model
    if (safe(id) === id) found.set(id, parts(label(item, 'name') || model, label(item, 'providerName') || provider))
  }
  return [...found]
}
// Keep a saved value that is no longer offered, so a save never changes it.
const kept = (value: string, options: [string, string][]): [string, string][] =>
  !value || options.some(([id]) => id === value) ? options : [...options, [value, value]]
export function taskFields(job: Data = {}, models: Models = [], hq = false): ClawField[] {
  const payload = record(job.payload)
  const target = text(job.sessionTarget)
  const model = text(payload.model)
  const when = { key: 'target', not: ['main'] }
  return [
    ours(
      pick(
        'target',
        'Runs in',
        [
          ['isolated', hq ? targetWords('isolated', hq) : 'Isolated'],
          ['main', hq ? targetWords('main', hq) : 'Main session'],
          ...(hq ? [] : [['current', 'Current'] as [string, string]]),
          ...(target.startsWith('session:') ? [[target, targetWords(target)] as [string, string]] : []),
        ],
        target,
      ),
    ),
    longField('prompt', 'Instructions', label(payload, 'message', 'text')),
    models.length
      ? {
          ...pick('model', 'Model', kept(model, [['', hq ? 'The Bot’s own model' : 'Default (global model)'], ...models]), model),
          when,
          optional: true,
          ...(hq && { ours: [''] }),
        }
      : { ...textField('model', 'Model', model, true, 'Use provider/model.'), when },
    ...(hq ? [] : [{
      ours: true as const,
      ...pick(
        'thinking',
        'Thinking level',
        kept(text(payload.thinking), [
          ['', 'Default'],
          ['off', 'Off'],
          ['low', 'Low'],
          ['medium', 'Medium'],
          ['high', 'High'],
        ]),
        text(payload.thinking),
      ),
      when,
      optional: true,
    },
    { ...numberField('timeout', 'Timeout in seconds', payload.timeoutSeconds, true), when }]),
  ]
}
export function instructions(v: Values, previous?: Data) {
  const main = v.target === 'main'
  // cron.update merges a payload of the same kind, so a cleared choice has to be sent as null.
  const saved = record(previous?.payload)
  const patch =
    !!previous && (saved.kind === 'agentTurn' || (!saved.kind && previous.sessionTarget === v.target))
  if (main && (v.model || v.thinking || v.timeout))
    throw Error('Remove model, thinking and timeout overrides for a main conversation event.')
  const payload: Data = main
    ? { kind: 'systemEvent', text: v.prompt }
    : { kind: 'agentTurn', message: v.prompt }
  if (!main) {
    if (v.model || patch) payload.model = v.model || null
    if (v.thinking || patch) payload.thinking = v.thinking || null
    // Zero means no limit. A saved one stays as it is, and a new job leaves it out.
    if (v.timeout && Number(v.timeout) === 0) {
      if (patch && saved.timeoutSeconds !== 0) payload.timeoutSeconds = null
    } else if (v.timeout || patch)
      payload.timeoutSeconds = v.timeout ? integer(v.timeout, 1, 2147483647) : null
  }
  return { sessionTarget: v.target, payload }
}
// The gateway needs a name. Match the one the iPhone makes from the prompt.
export const jobName = (prompt = '') =>
  prompt.trim().replace(/\s+/g, ' ').slice(0, 48).trim() || 'Scheduled Job'
export function timing(v: Values, previous?: Data) {
  return {
    name: v.name || jobName(v.prompt),
    // cron.update accepts a string, including an empty one to clear a prior description.
    ...(v.description || previous ? { description: v.description || '' } : {}),
    schedule: schedule(v, previous?.schedule),
    ...(v.wake === undefined ? {} : { wakeMode: v.wake }),
    deleteAfterRun: v.remove === 'true',
  }
}
export function deliveryFields(
  job: Data = {},
  channels: [string, string][] = [],
  create = false,
): ClawField[] {
  const d = record(job.delivery)
  const channel = text(d.channel)
  const announce = { key: 'mode', is: ['announce'] }
  return [
    {
      ours: true,
      ...pick(
        'mode',
        'Delivery',
        [
          ['none', 'Keep on gateway'],
          ['announce', 'Send to a channel'],
          ['webhook', 'Send to a webhook'],
        ],
        text(d.mode),
      ),
      when: { key: 'target', not: ['main'] },
      clears: ['to', 'account', 'thread'],
    },
    channels.length
      ? {
          ...pick(
            'channel',
            'Channel',
            kept(channel, [['last', 'Last active channel'], ...channels.filter(([id]) => id !== 'last')]),
            channel,
            'Choose one destination. Changing it clears the previous recipient and thread.',
          ),
          ours: ['last'],
          when: announce,
          clears: ['to', 'account', 'thread'],
        }
      : {
          ...textField(
            'channel',
            'Channel',
            channel,
            true,
            'For channel delivery, enter the channel and recipient.',
          ),
          when: announce,
        },
    {
      ...textField(
        'to',
        'Recipient or HTTPS webhook',
        d.mode === 'webhook' ? '' : d.to,
        true,
        d.mode === 'webhook'
          ? create
            ? 'Leave this empty to use the saved webhook.'
            : 'Enter the webhook again to replace the existing destination.'
          : '',
      ),
      when: { key: 'mode', not: ['none'] },
      clears: ['thread'],
    },
    { ...textField('account', 'Channel account', d.accountId, true), when: announce },
    { ...textField('thread', 'Thread', d.threadId, true), when: announce },
    {
      ...toggle('best', 'Continue on delivery failure', d.bestEffort === true),
      when: { key: 'mode', not: ['none'] },
    },
  ]
}
// `from` is the saved delivery this form started with. A job made on another device may
// have no recipient. It keeps that, but a new channel here needs an exact one.
export function delivery(v: Values, previous?: unknown, from = previous) {
  const mode = v.mode || 'none'
  // cron.update keeps whatever is left out, so a cleared value is sent as null. cron.add refuses null.
  const saved = record(previous)
  const cleared = (...keys: string[]) =>
    Object.fromEntries(keys.filter((key) => saved[key] != null).map((key) => [key, null]))
  if (mode === 'none') {
    if (v.to || v.channel || v.account || v.thread)
      throw Error('Clear the recipient, channel, account and thread to disable delivery.')
    return { mode, ...cleared('channel', 'to', 'accountId', 'threadId') }
  }
  // The last active channel already names its recipient.
  const start = record(from)
  const last =
    mode === 'announce' &&
    (v.channel === 'last' ||
      (start.mode === mode && !text(start.to) && !!v.channel && start.channel === v.channel))
  if (!v.to && !last) throw Error('Choose the exact recipient or webhook.')
  const result: Data = {
    mode,
    ...(v.to ? { to: v.to } : cleared('to')),
    bestEffort: v.best === 'true',
  }
  if (mode === 'webhook') {
    if (v.channel || v.thread || v.account)
      throw Error('Remove the channel, account and thread for webhook delivery.')
    const url = URL.parse(v.to)
    if (url?.protocol !== 'https:' || url.username || url.password || url.hash)
      throw Error('Use an HTTPS webhook without credentials or a fragment.')
  } else {
    if (!v.channel) throw Error('Choose a channel.')
    Object.assign(result, cleared('accountId', 'threadId'), { channel: v.channel })
    if (v.account) result.accountId = v.account
    if (v.thread) result.threadId = v.thread
  }
  return result
}
export const destination = (d: Data) =>
  d.mode === 'webhook'
    ? parts('Webhook', URL.parse(text(d.to))?.origin)
    : d.mode === 'announce'
      ? parts('Announce', d.channel, d.accountId, d.to, d.threadId)
      : d.mode === 'none'
        ? 'Keep on gateway'
        : 'Gateway default'
