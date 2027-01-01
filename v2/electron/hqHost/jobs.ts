import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { validDay } from '../../src/shared/clawAnalytics'
import { record, string } from '../../src/shared/identity'
import { readOnlyMessage } from '../../src/shared/readOnly'
import { scheduleText, scheduleWords } from '../claw/cron'
import { allowed, blocked } from './answers'
import { visible } from './policy'
import { HostError, type ApprovalAnswer, type Fields, type HostTool, type JobRunner, type ToolContext, type ToolResult } from './types'

const minute = 60_000
const day = 86_400_000
/** Timers stop while a computer sleeps, so no wait is ever longer than this. */
const longestWait = minute
const keptRuns = 100
const failureLimit = 5
const jobLimit = 500
const textLimit = 100_000

const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const missing = () => new HostError('NOT_FOUND', 'This schedule no longer exists. Refresh and try again.')
const changed = () => new HostError('CONFLICT', 'This schedule changed elsewhere. Refresh and try again.')

// ---------------------------------------------------------------- Cron times

export type Cron = {
  minutes: number[]
  hours: number[]
  dates: Set<number>
  months: Set<number>
  weekdays: Set<number>
  /** Either day field starts with `*`, so a day must match both. Otherwise matching one is enough. */
  both: boolean
  /** The hour starts with `*`: real time passing, not a time of day. Such a job runs in both hours when clocks go back. */
  flowing: boolean
}
const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

function values(field: string, low: number, high: number, names: string[] = []) {
  const bad = () => invalid('“' + field + '” isn’t valid in a cron expression. Try something like 0 9 * * 1-5.')
  const one = (token: string) => {
    const name = names.indexOf(token.toUpperCase())
    const n = name >= 0 ? name + low : /^\d{1,2}$/.test(token) ? Number(token) : NaN
    if (!(n >= low && n <= high)) throw bad()
    return n
  }
  const found = new Set<number>()
  for (const part of field.split(',')) {
    const [span, every, extra] = part.split('/')
    if (extra !== undefined || (every !== undefined && !/^\d{1,2}$/.test(every))) throw bad()
    const step = every === undefined ? 1 : Number(every)
    if (!step) throw bad()
    let from = low,
      to = high
    if (span !== '*') {
      const ends = span.split('-')
      if (ends.length > 2) throw bad()
      from = one(ends[0])
      // `5/10` starts at 5 and goes on to the end, `5` is only 5.
      to = ends.length === 2 ? one(ends[1]) : every === undefined ? from : high
      // Sunday closes a week as well as opening it, as in SAT-SUN.
      if (high === 7 && ends.length === 2 && to === 0 && from > 0) to = 7
      if (to < from) throw bad()
    }
    for (let n = from; n <= to; n += step) found.add(n)
  }
  return [...found].sort((a, b) => a - b)
}
export function parseCron(expr: string): Cron {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5)
    throw invalid('Use a cron expression with five parts: minute, hour, day, month and weekday.')
  const [minutes, hours, , months] = fields
  const [dates, weekdays] = [fields[2], fields[4]].map((f) => (f === '?' ? '*' : f))
  return {
    minutes: values(minutes, 0, 59),
    hours: values(hours, 0, 23),
    dates: new Set(values(dates, 1, 31)),
    months: new Set(values(months, 1, 12, monthNames)),
    weekdays: new Set(values(weekdays, 0, 7, dayNames).map((d) => d % 7)),
    both: dates.startsWith('*') || weekdays.startsWith('*'),
    flowing: hours.startsWith('*'),
  }
}

const formats = new Map<string, Intl.DateTimeFormat>()
function format(zone: string) {
  let found = formats.get(zone)
  if (!found) {
    try {
      found = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
    } catch {
      throw invalid('Enter a valid time zone, such as America/Chicago.')
    }
    formats.set(zone, found)
  }
  return found
}
/** How far the zone's clock is ahead of UTC at this moment. */
function offset(at: number, zone: string) {
  const p: Record<string, number> = {}
  for (const { type, value } of format(zone).formatToParts(at)) p[type] = Number(value)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000
}
/**
 * The moments of one local day, soonest after `after`. `date` is that day's midnight written as if it were UTC.
 * Clocks going forward skip some times: a job set for one of them runs once when the skipped hour ends. Clocks
 * going back repeat some: a job set for a time of day runs in the first one only.
 */
function inDay(cron: Cron, date: number, zone: string, after: number) {
  let low = date - day,
    high = date + 2 * day
  const before = offset(low, zone),
    later = offset(high, zone)
  if (before !== later)
    while (high - low > 1000) {
      const middle = low + Math.floor((high - low) / 2000) * 1000
      if (offset(middle, zone) === before) low = middle
      else high = middle
    }
  const change = before === later ? Infinity : high
  let best = Infinity
  for (const hour of cron.hours)
    for (const min of cron.minutes) {
      const wall = date + hour * 60 * minute + min * minute
      const first = wall - before,
        second = wall - later
      const early = first < change,
        late = second >= change && change !== Infinity
      const times =
        early && late ? (cron.flowing ? [first, second] : [first])
        : early ? [first]
        : late ? [second]
        : cron.flowing ? []
        : [change]
      for (const time of times) if (time > after && time < best) best = time
    }
  return best
}
/** The first run after a moment, or undefined when there never is one. */
export function nextCron(cron: Cron, zone: string, after: number): number | undefined {
  const today = Math.floor((after + offset(after, zone)) / day) * day
  // The longest honest wait is February 29 on a chosen weekday, 40 years across 2100.
  for (let n = -1; n <= 41 * 366; n++) {
    const date = today + n * day
    if (!onDay(cron, date)) continue
    const time = Math.min(inDay(cron, date, zone, after), neighbour(cron, date + day, zone, after))
    if (time < Infinity) return time
  }
}
// Clocks can go back across midnight, so the next day may hold the earlier moment.
const neighbour = (cron: Cron, date: number, zone: string, after: number) =>
  onDay(cron, date) ? inDay(cron, date, zone, after) : Infinity
function onDay(cron: Cron, date: number) {
  const d = new Date(date)
  if (!cron.months.has(d.getUTCMonth() + 1)) return false
  const dated = cron.dates.has(d.getUTCDate()),
    named = cron.weekdays.has(d.getUTCDay())
  return cron.both ? dated && named : dated || named
}

export type JobSchedule =
  | { kind: 'cron'; expr: string; tz?: string; staggerMs?: number }
  | { kind: 'every'; everyMs: number; anchorMs?: number }
  | { kind: 'at'; at: string }

const localZone = () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return zone && zone !== 'Etc/Unknown' ? zone : 'UTC'
}
/** The first run of a schedule after a moment. `anchor` is when an interval without one of its own began. */
export function nextRun(
  s: JobSchedule,
  after: number,
  { anchor = after, id = '', zone = localZone() }: { anchor?: number; id?: string; zone?: string } = {},
): number | undefined {
  if (s.kind === 'at') {
    const at = Date.parse(s.at)
    return at > after ? at : undefined
  }
  if (s.kind === 'every') {
    const from = s.anchorMs ?? anchor
    if (after < from) return from
    return from + (Math.floor((after - from) / s.everyMs) + 1) * s.everyMs
  }
  // Each job keeps its own delay within the stagger, so its runs stay evenly apart.
  const delay = s.staggerMs ? createHash('sha256').update(id).digest().readUInt32BE(0) % s.staggerMs : 0
  const time = nextCron(parseCron(s.expr), s.tz ?? zone, after - delay)
  return time === undefined ? undefined : time + delay
}

// ------------------------------------------------------------- What is saved

type Payload = { kind: 'agentTurn'; message: string; model?: string } | { kind: 'systemEvent'; text: string }
type Config = {
  name: string
  description?: string
  schedule: JobSchedule
  sessionTarget: 'isolated' | 'main'
  wakeMode: 'now' | 'next-heartbeat'
  deleteAfterRun: boolean
  payload: Payload
  delivery: { mode: 'none' }
}
type Row = {
  id: string
  bot: string
  config: string
  enabled: number
  revision: number
  created: number
  updated: number
  anchor: number
  next: number | null
  failures: number
  last_at: number | null
  last_ms: number | null
  last_status: string | null
  last_error: string | null
  off_reason: string | null
  off_at: number | null
  off_count: number | null
}
type RunRow = {
  run: string
  job: string
  bot: string
  name: string
  started: number
  ended: number | null
  status: string
  summary: string | null
  error: string | null
  session: string | null
  model: string | null
}
type Claim = { job: string; run: string; at: number; scheduled: boolean; schedule: JobSchedule; phone?: string }

const words = (value: unknown, limit: number, what: string) => {
  if (value != null && typeof value !== 'string') throw invalid(what + ' must be text.')
  const found = string(value).trim()
  if (found.length > limit) throw invalid(what + ' is too long. Use up to ' + limit.toLocaleString('en-US') + ' characters.')
  return found
}
const flag = (value: unknown, fallback: boolean, what: string) => {
  if (value == null) return fallback
  if (typeof value !== 'boolean') throw invalid(what + ' must be on or off.')
  return value
}
const whole = (value: unknown, low: number, high: number, message: string) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < low || value > high) throw invalid(message)
  return value
}
function checkedSchedule(value: unknown): JobSchedule {
  const s = record(value)
  if (s.kind === 'every') {
    const everyMs = whole(s.everyMs, minute, 3650 * day, 'Choose an interval of at least one minute.')
    return {
      kind: 'every',
      everyMs,
      ...(s.anchorMs == null ? {} : { anchorMs: whole(s.anchorMs, 0, 8.64e15, 'Enter a valid interval anchor.') }),
    }
  }
  if (s.kind === 'at') {
    const at = string(s.at).trim()
    const match = /^(\d{4}-\d\d-\d\d)T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.exec(at)
    if (!match || !validDay(match[1]) || !Number.isFinite(Date.parse(at)))
      throw invalid('Include a date, a time and a zone, such as 2028-06-04T09:00:00Z.')
    return { kind: 'at', at }
  }
  if (s.kind !== 'cron') throw invalid('Choose when this runs.')
  const expr = words(s.expr, 500, 'The schedule').replace(/\s+/g, ' ')
  const tz = words(s.tz, 100, 'The time zone')
  const cron = parseCron(expr)
  if (tz) format(tz)
  if (nextCron(cron, tz || 'UTC', Date.UTC(2024, 0, 1)) === undefined)
    throw invalid('That date never comes, so this would never run. Choose another day.')
  return {
    kind: 'cron',
    expr,
    ...(tz ? { tz } : {}),
    ...(s.staggerMs == null
      ? {}
      : { staggerMs: whole(s.staggerMs, 0, day, 'Choose a stagger of up to one day.') }),
  }
}
/** What a run says follows from where it runs. A phone may change only the place and leave the rest as it was. */
function checkedPayload(value: unknown, main: boolean): Payload {
  const p = record(value)
  if (p.kind !== 'agentTurn' && p.kind !== 'systemEvent') throw invalid('Write instructions for the Bot.')
  const text = words(p.kind === 'agentTurn' ? p.message : p.text, textLimit, 'The instructions')
  if (!text) throw invalid('Write instructions for the Bot.')
  if (p.thinking) throw invalid('A schedule can’t choose its own thinking level here. Choose Default.')
  if (p.timeoutSeconds) throw invalid('A schedule can’t have its own timeout here. Leave the timeout empty.')
  const model = words(p.model, 300, 'The model')
  if (main) {
    if (model) throw invalid('The main chat uses its Bot’s own model. Choose Default for this schedule.')
    return { kind: 'systemEvent', text }
  }
  return { kind: 'agentTurn', message: text, ...(model ? { model } : {}) }
}
export function checkedConfig(c: Fields): Config {
  const target = c.sessionTarget ?? 'isolated'
  if (target !== 'isolated' && target !== 'main')
    throw invalid('Choose Isolated or Main session for where this runs.')
  const wake = c.wakeMode ?? 'now'
  if (wake !== 'now' && wake !== 'next-heartbeat') throw invalid('Choose when this wakes the Bot.')
  const mode = record(c.delivery).mode ?? 'none'
  if (mode !== 'none')
    throw invalid('Bots run by HQ can’t send results to a channel or webhook. Turn delivery off.')
  if (c.trigger != null) throw invalid('This kind of schedule doesn’t work here. Choose a time instead.')
  const payload = checkedPayload(c.payload, target === 'main')
  const text = payload.kind === 'agentTurn' ? payload.message : payload.text
  const description = words(c.description, 20_000, 'The description')
  const schedule = checkedSchedule(c.schedule)
  return {
    // One line, so a name can't pass for the lines below it where a person approves the schedule.
    name: words(c.name, 300, 'The name').replace(/\s+/g, ' ') || text.replace(/\s+/g, ' ').slice(0, 48).trim(),
    ...(description ? { description } : {}),
    schedule,
    sessionTarget: target,
    wakeMode: wake,
    deleteAfterRun: flag(c.deleteAfterRun, schedule.kind === 'at', 'Delete after run'),
    payload,
    delivery: { mode: 'none' },
  }
}
const without = (value: Fields) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null))
/** A patch leaves out what it keeps and sends null for what it clears. */
function merged(config: Config, patch: Fields): Fields {
  const next: Fields = { ...config, ...patch }
  if (patch.payload !== undefined) {
    const p = record(patch.payload)
    next.payload = without(p.kind == null || p.kind === config.payload.kind ? { ...config.payload, ...p } : p)
  }
  if (patch.schedule !== undefined) {
    const s = record(patch.schedule)
    next.schedule = without(s.kind === 'cron' && config.schedule.kind === 'cron' ? { ...config.schedule, ...s } : s)
  }
  if (patch.delivery !== undefined) next.delivery = without({ ...config.delivery, ...record(patch.delivery) })
  return next
}
const patchable = new Set([
  'name', 'description', 'schedule', 'sessionTarget', 'wakeMode', 'deleteAfterRun', 'payload', 'delivery', 'enabled', 'agentId',
])

function pageOf(params: Fields, fallback: number) {
  const n = (value: unknown, otherwise: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : otherwise
  return {
    limit: Math.min(200, Math.max(1, n(params.limit, fallback))),
    offset: Math.max(0, n(params.offset, 0)),
  }
}
function paged<T>(name: string, items: T[], total: number, offset: number, limit: number): Fields {
  const next = offset + items.length
  const hasMore = next < total
  return { [name]: items, total, offset, limit, hasMore, nextOffset: hasMore ? next : null }
}

// ----------------------------------------------------------------- Scheduler

/** The scope is the operator scope a caller needs. */
export type JobMethod = { scope: 'operator.read' | 'operator.admin'; run(params: Fields, by?: JobCaller): Fields }
/** A paired phone that asks. `check` refuses a Bot this phone may not put to work. */
export type JobCaller = { phone: { readonly id: string }; check(bot: string): void }
/** What the host offers jobs. It also hears when a phone started a run. */
export type HostRunner = Omit<JobRunner, 'run'> & {
  run(input: Parameters<JobRunner['run']>[0] & { phone?: string }): ReturnType<JobRunner['run']>
}
export type HostJobsDeps = {
  db: DatabaseSync
  runner: HostRunner
  now?: () => number
  readOnly?: () => boolean
  /** Runs once after a wait. Returns how to cancel it. */
  setTimer?: (run: () => void, ms: number) => () => void
  /** The computer's own time zone, for schedules that name none. */
  zone?: () => string
}

export class HostJobs {
  private readonly db: DatabaseSync
  private readonly runner: HostRunner
  private readonly now: () => number
  private readonly readOnly: () => boolean
  private readonly setTimer: (run: () => void, ms: number) => () => void
  private readonly zone: () => string
  private readonly running = new Map<string, Claim>()
  private cancel?: () => void
  private started = false
  private closed = false
  private lastZone = ''
  private lastTick = 0

  constructor(deps: HostJobsDeps) {
    this.db = deps.db
    this.runner = deps.runner
    this.now = deps.now ?? Date.now
    this.readOnly = deps.readOnly ?? (() => false)
    this.zone = deps.zone ?? localZone
    this.setTimer =
      deps.setTimer ??
      ((run, ms) => {
        const timer = setTimeout(run, ms)
        timer.unref?.()
        return () => clearTimeout(timer)
      })
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hq_jobs (
        id TEXT PRIMARY KEY, bot TEXT NOT NULL, config TEXT NOT NULL, enabled INTEGER NOT NULL,
        revision INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, anchor INTEGER NOT NULL,
        next INTEGER, failures INTEGER NOT NULL DEFAULT 0, last_at INTEGER, last_ms INTEGER, last_status TEXT,
        last_error TEXT, off_reason TEXT, off_at INTEGER, off_count INTEGER
      );
      CREATE TABLE IF NOT EXISTS hq_job_runs (
        run TEXT PRIMARY KEY, job TEXT NOT NULL, bot TEXT NOT NULL, name TEXT NOT NULL, started INTEGER NOT NULL,
        ended INTEGER, status TEXT NOT NULL, summary TEXT, error TEXT, session TEXT, model TEXT
      );
      CREATE INDEX IF NOT EXISTS hq_job_runs_job ON hq_job_runs (job, started);
    `)
  }

  /** Call once the host can take runs. Anything missed while HQ was closed runs once. */
  start() {
    if (this.started || this.closed) return
    this.started = true
    this.interrupt()
    this.lastZone = this.zone()
    this.lastTick = this.now()
    // The computer may have moved to another zone while HQ was closed.
    this.replan()
    this.tick()
  }
  /** Runs still out are ended by the host. Their schedules stay as they are. */
  close() {
    if (this.closed) return
    this.cancel?.()
    this.cancel = undefined
    if (this.started)
      try {
        this.interrupt()
      } catch {
        // The next start marks them.
      }
    this.closed = true
    this.running.clear()
  }
  /** Drops a deleted Bot's schedules and their history. */
  removeBot(bot: string) {
    this.save(() => {
      this.write('DELETE FROM hq_job_runs WHERE bot = ?', bot)
      this.write('DELETE FROM hq_jobs WHERE bot = ?', bot)
    })
    this.after('removed', {})
  }

  readonly methods: Record<string, JobMethod> = {
    'cron.list': { scope: 'operator.read', run: (p) => this.list(p) },
    'cron.get': { scope: 'operator.read', run: (p) => this.reply(this.find(p)) },
    'cron.runs': { scope: 'operator.read', run: (p) => this.runs(p) },
    'cron.status': { scope: 'operator.read', run: () => this.status() },
    'cron.add': { scope: 'operator.admin', run: (p, by) => this.add(p, by) },
    'cron.update': { scope: 'operator.admin', run: (p, by) => this.update(p, by) },
    'cron.remove': { scope: 'operator.admin', run: (p, by) => this.remove(p, by) },
    'cron.run': { scope: 'operator.admin', run: (p, by) => this.runNow(p, by) },
  }

  // ---- Reading

  private rows<T>(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args) as T[]
  }
  private write(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args)
  }
  private row(id: string) {
    return this.rows<Row>('SELECT * FROM hq_jobs WHERE id = ?', id)[0]
  }
  private find(params: Fields) {
    const row = this.row(string(params.id) || string(params.jobId))
    if (!row) throw missing()
    return row
  }
  private view(row: Row): Fields {
    const running = this.running.get(row.id)
    const state = {
      nextRunAtMs: row.next,
      runningAtMs: running?.at,
      ...(running ? this.live(running.run) : {}),
      lastRunAtMs: row.last_at,
      lastRunStatus: row.last_status,
      lastStatus: row.last_status,
      lastDurationMs: row.last_ms,
      lastError: row.last_error,
      consecutiveErrors: row.failures,
      autoDisabled: row.off_reason && { reason: row.off_reason, atMs: row.off_at, consecutiveErrors: row.off_count },
      autoDisabledReason: row.off_reason,
    }
    return {
      id: row.id,
      agentId: row.bot,
      enabled: !!row.enabled,
      createdAtMs: row.created,
      updatedAtMs: row.updated,
      configRevision: String(row.revision),
      ...(JSON.parse(row.config) as Config),
      state: Object.fromEntries(Object.entries(state).filter(([, v]) => v != null)),
    }
  }
  // Clients read a job either from `job` or from the reply itself.
  private reply(row: Row): Fields {
    const job = this.view(row)
    return { ...job, job }
  }
  /** A run under way has no saved chat yet, but the person may have to answer it there. */
  private live(run: string): Fields {
    const now = this.runner.now?.(run)
    return now ? { sessionKey: now.sid, ...(now.waiting ? { waiting: now.waiting } : {}) } : {}
  }
  private list(params: Fields) {
    const { limit, offset } = pageOf(params, 50)
    const all = params.includeDisabled === true || params.enabled === 'all'
    const bot = string(params.agentId)
    const query = string(params.query).trim().toLowerCase()
    const found = this.rows<Row>('SELECT * FROM hq_jobs ORDER BY next IS NULL, next, created, id').filter(
      (row) =>
        (all || (params.enabled === 'disabled' ? !row.enabled : !!row.enabled)) &&
        (!bot || row.bot === bot) &&
        (!query || (JSON.parse(row.config) as Config).name.toLowerCase().includes(query)),
    )
    const items = found.slice(offset, offset + limit).map((row) => this.view(row))
    return paged('jobs', items, found.length, offset, limit)
  }
  private runs(params: Fields) {
    const { limit, offset } = pageOf(params, 50)
    const id = string(params.id) || string(params.jobId)
    if (!id && params.scope === 'job') throw invalid('Choose a schedule to see its runs.')
    const where: string[] = [],
      args: SQLInputValue[] = []
    if (id && params.scope !== 'all') {
      where.push('job = ?')
      args.push(id)
    }
    if (string(params.runId)) {
      where.push('run = ?')
      args.push(string(params.runId))
    }
    const statuses = (Array.isArray(params.statuses) ? params.statuses : [params.status])
      .filter((s): s is string => typeof s === 'string' && !!s && s !== 'all')
      .slice(0, 10)
    if (statuses.length) {
      where.push('status IN (' + statuses.map(() => '?').join(', ') + ')')
      args.push(...statuses)
    }
    const query = string(params.query).trim()
    if (query) {
      where.push("instr(lower(name || ' ' || coalesce(summary, '') || ' ' || coalesce(error, '')), ?) > 0")
      args.push(query.toLowerCase())
    }
    const only = where.length ? ' WHERE ' + where.join(' AND ') : ''
    const order = params.sortDir === 'asc' ? 'ASC' : 'DESC'
    const [{ total }] = this.rows<{ total: number }>('SELECT count(*) AS total FROM hq_job_runs' + only, ...args)
    const entries = this.rows<RunRow>(
      'SELECT * FROM hq_job_runs' + only + ` ORDER BY started ${order}, rowid ${order} LIMIT ? OFFSET ?`,
      ...args,
      limit,
      offset,
    ).map((r) =>
      without({
        jobId: r.job,
        jobName: r.name,
        agentId: r.bot,
        runId: r.run,
        action: r.ended === null ? 'started' : 'finished',
        ts: r.ended ?? r.started,
        runAtMs: r.started,
        durationMs: r.ended === null ? null : Math.max(0, r.ended - r.started),
        status: r.status,
        summary: r.summary,
        error: r.error,
        sessionKey: r.session,
        model: r.model,
        ...(r.ended === null ? this.live(r.run) : {}),
      }),
    )
    return paged('entries', entries, total, offset, limit)
  }
  /** No prompts, identifiers or error details in operational reports. */
  summary() {
    const [row] = this.rows<{ active: number; failed: number }>(
      "SELECT count(CASE WHEN enabled THEN 1 END) AS active, count(CASE WHEN last_status IN ('error','interrupted') THEN 1 END) AS failed FROM hq_jobs",
    )
    return { ...this.status(), ...row }
  }
  private status() {
    const [{ jobs, next }] = this.rows<{ jobs: number; next: number | null }>(
      'SELECT count(*) AS jobs, min(CASE WHEN enabled THEN next END) AS next FROM hq_jobs',
    )
    const enabled = this.started && !this.closed && !this.readOnly()
    return { enabled, jobs, nextWakeAtMs: enabled ? next : null }
  }

  // ---- Changing

  private writable() {
    if (this.closed) throw new HostError('UNAVAILABLE', 'HQ is closing. Try again after you open it.')
    if (this.readOnly()) throw new HostError('READ_ONLY', readOnlyMessage)
  }
  /** Nests inside the store's own transaction when there is one. */
  private save<T>(work: () => T): T {
    this.db.exec('SAVEPOINT hq_jobs')
    try {
      const result = work()
      this.db.exec('RELEASE hq_jobs')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK TO hq_jobs')
      this.db.exec('RELEASE hq_jobs')
      throw error
    }
  }
  /** Tells every client, then waits for whatever is due next. */
  private after(action: string, about: Fields) {
    try {
      this.runner.emit('cron.changed', { action, ...about })
    } catch {
      // The change is saved. A listener can't undo it.
    }
    this.arm()
  }
  private owner(value: unknown) {
    const bot = string(value)
    if (!bot || !this.runner.bot(bot)) throw invalid('Choose a Bot for this schedule.')
    return bot
  }
  private plan(schedule: JobSchedule, id: string, anchor: number) {
    const next = nextRun(schedule, this.now(), { anchor, id, zone: this.zone() })
    if (next === undefined) throw invalid('That time has passed. Choose a time in the future.')
    return next
  }
  /** Checks everything `cron.add` would, without saving. */
  check(params: Fields) {
    this.writable()
    const bot = this.owner(params.agentId)
    const config = checkedConfig(params)
    const enabled = flag(params.enabled, true, 'Enabled')
    const next = enabled ? this.plan(config.schedule, '', this.now()) : null
    const [{ n }] = this.rows<{ n: number }>('SELECT count(*) AS n FROM hq_jobs')
    if (n >= jobLimit) throw invalid('HQ can keep ' + jobLimit + ' schedules. Delete one you no longer need.')
    return { bot, config, enabled, next }
  }
  /** The importing Bot and its schedules commit together. Announce only after the enclosing transaction commits. */
  importPaused(agentId: string, config: Config) {
    const added = this.add({ ...config, agentId, enabled: false }, undefined, true)
    return () => this.after('added', { jobId: added.id, agentId })
  }
  private add(params: Fields, by?: JobCaller, defer = false): Fields {
    const { bot, config, enabled } = this.check(params)
    // Also when it is off: whoever turns it on later goes by what stands there.
    by?.check(bot)
    const id = randomUUID(),
      now = this.now()
    this.write(
      'INSERT INTO hq_jobs (id, bot, config, enabled, revision, created, updated, anchor, next) VALUES (?,?,?,?,1,?,?,?,?)',
      id,
      bot,
      JSON.stringify(config),
      Number(enabled),
      now,
      now,
      now,
      enabled ? this.plan(config.schedule, id, now) : null,
    )
    if (!defer) this.after('added', { jobId: id, agentId: bot })
    return this.reply(this.row(id))
  }
  private update(params: Fields, by?: JobCaller) {
    this.writable()
    const row = this.find(params)
    const expected = params.expectedConfigRevision
    if (expected != null && String(expected) !== String(row.revision)) throw changed()
    const patch = record(params.patch)
    const unknown = Object.keys(patch).find((key) => !patchable.has(key) && patch[key] != null)
    if (unknown) throw invalid('This setting can’t be changed here: ' + unknown.slice(0, 60) + '.')
    const old = JSON.parse(row.config) as Config
    const config = checkedConfig(merged(old, patch))
    const bot = patch.agentId === undefined ? row.bot : this.owner(patch.agentId)
    const enabled = flag(patch.enabled, !!row.enabled, 'Enabled')
    const moved = !isDeepStrictEqual(config.schedule, old.schedule)
    const resumed = enabled && !row.enabled
    // Turning one off is all a phone may do for a Bot it can only read.
    if (Object.keys(patch).length !== 1 || patch.enabled !== false) {
      by?.check(row.bot)
      by?.check(bot)
    }
    if (enabled && !this.runner.bot(bot)) throw invalid('Choose a Bot for this schedule.')
    const now = this.now()
    const anchor = moved ? now : row.anchor
    const next = !enabled ? null : moved || resumed ? this.plan(config.schedule, row.id, anchor) : row.next
    this.write(
      'UPDATE hq_jobs SET bot = ?, config = ?, enabled = ?, revision = revision + 1, updated = ?, anchor = ?, next = ? WHERE id = ?',
      bot,
      JSON.stringify(config),
      Number(enabled),
      now,
      anchor,
      next,
      row.id,
    )
    // Turning it on again is a person's fresh start.
    if (resumed)
      this.write('UPDATE hq_jobs SET failures = 0, off_reason = NULL, off_at = NULL, off_count = NULL WHERE id = ?', row.id)
    this.after('updated', { jobId: row.id, agentId: bot })
    return this.reply(this.row(row.id))
  }
  private remove(params: Fields, by?: JobCaller) {
    this.writable()
    const id = string(params.id) || string(params.jobId)
    const row = this.row(id)
    if (!row) return { ok: true, removed: false }
    by?.check(row.bot)
    const expected = params.expectedConfigRevision
    if (expected != null && String(expected) !== String(row.revision)) throw changed()
    this.save(() => {
      this.write('DELETE FROM hq_job_runs WHERE job = ?', id)
      this.write('DELETE FROM hq_jobs WHERE id = ?', id)
    })
    this.after('removed', { jobId: id, agentId: row.bot })
    return { ok: true, removed: true }
  }
  private runNow(params: Fields, by?: JobCaller) {
    this.writable()
    const row = this.find(params)
    const mode = params.mode ?? 'force'
    if (mode !== 'force' && mode !== 'due') throw invalid('Choose how to run this schedule.')
    const no = (reason: string) => ({ ok: true, ran: false, jobId: row.id, reason })
    if (!this.runner.bot(row.bot)) throw invalid('This schedule’s Bot no longer exists.')
    by?.check(row.bot)
    if (this.running.has(row.id)) return no('already-running')
    if (mode === 'due' && !(row.enabled && row.next !== null && row.next <= this.now())) return no('not-due')
    const claim = this.begin(row, mode === 'due', by?.phone.id)
    return { ok: true, ran: true, enqueued: true, jobId: row.id, runId: claim.run }
  }

  // ---- Running

  private arm() {
    this.cancel?.()
    this.cancel = undefined
    if (!this.started || this.closed) return
    let next: number | null
    try {
      next = this.rows<{ next: number | null }>('SELECT min(next) AS next FROM hq_jobs WHERE enabled = 1')[0].next
    } catch {
      next = this.now() + longestWait
    }
    if (next === null) return
    // Something due that can't start yet, such as a run still out, is looked at again without spinning.
    const wait = this.readOnly() ? longestWait : next - this.now()
    this.cancel = this.setTimer(() => this.tick(), Math.min(longestWait, wait > 0 ? wait : 1000))
  }
  /** Starts what is due. A long sleep leaves one run per job, never a backlog. */
  private tick() {
    if (!this.started || this.closed) return
    try {
      const now = this.now(),
        zone = this.zone()
      if (zone !== this.lastZone || now < this.lastTick - minute) {
        this.lastZone = zone
        this.replan()
      }
      this.lastTick = now
      if (!this.readOnly())
        for (const row of this.rows<Row>('SELECT * FROM hq_jobs WHERE enabled = 1 AND next <= ? ORDER BY next, id', now))
          try {
            this.due(row, now)
          } catch {
            // One damaged row must not hold up the others.
          }
    } catch {
      // The disk may be full or busy. The next look tries again.
    }
    this.arm()
  }
  private due(row: Row, now: number) {
    if (!this.runner.bot(row.bot)) {
      this.write(
        "UPDATE hq_jobs SET enabled = 0, next = NULL, revision = revision + 1, off_reason = 'missing-bot', off_at = ?, last_error = ? WHERE id = ?",
        now,
        'This schedule’s Bot no longer exists.',
        row.id,
      )
      this.after('updated', { jobId: row.id, agentId: row.bot })
      return
    }
    if (!this.running.has(row.id)) {
      this.begin(row, true)
      return
    }
    // A one-time run waits for the run that is out. A repeating one skips this turn.
    const { schedule } = JSON.parse(row.config) as Config
    if (schedule.kind !== 'at') this.write('UPDATE hq_jobs SET next = ? WHERE id = ?', this.following(row, schedule), row.id)
  }
  private following(row: Row, schedule: JobSchedule) {
    return nextRun(schedule, this.now(), { anchor: row.anchor, id: row.id, zone: this.zone() }) ?? null
  }
  /** Repeating schedules get a new time when the zone or the clock moved. What is already due stays due. */
  private replan() {
    const now = this.now()
    for (const row of this.rows<Row>('SELECT * FROM hq_jobs WHERE enabled = 1 AND next > ?', now))
      try {
        const { schedule } = JSON.parse(row.config) as Config
        if (schedule.kind === 'at') continue
        const next = this.following(row, schedule)
        if (next !== row.next) this.write('UPDATE hq_jobs SET next = ? WHERE id = ?', next, row.id)
      } catch {
        // Keep its time.
      }
  }
  /** Saves the run and the next time before anything starts, so a crash can never start it twice. */
  private begin(row: Row, scheduled: boolean, phone?: string): Claim {
    const config = JSON.parse(row.config) as Config
    const claim: Claim = { job: row.id, run: randomUUID(), at: this.now(), scheduled, schedule: config.schedule, ...(phone ? { phone } : {}) }
    const model = config.payload.kind === 'agentTurn' ? config.payload.model : undefined
    this.save(() => {
      if (scheduled) this.write('UPDATE hq_jobs SET next = ? WHERE id = ?', this.following(row, config.schedule), row.id)
      this.write(
        "INSERT INTO hq_job_runs (run, job, bot, name, started, status, model) VALUES (?,?,?,?,?,'running',?)",
        claim.run,
        row.id,
        row.bot,
        config.name,
        claim.at,
        model ?? null,
      )
    })
    this.running.set(row.id, claim)
    this.after('started', { jobId: row.id, agentId: row.bot, runId: claim.run })
    void this.execute(claim, row.bot, config, model)
    return claim
  }
  private async execute(claim: Claim, bot: string, config: Config, model?: string) {
    let end: Awaited<ReturnType<JobRunner['run']>>
    try {
      // The caller of `cron.run` hears that it started first.
      await Promise.resolve()
      if (this.closed) return
      end = await this.runner.run({
        bot,
        job: claim.job,
        run: claim.run,
        title: config.name,
        text: config.payload.kind === 'agentTurn' ? config.payload.message : config.payload.text,
        main: config.sessionTarget === 'main',
        ...(model ? { model } : {}),
        ...(claim.phone ? { phone: claim.phone } : {}),
      })
      if (!end) throw Error()
    } catch (error) {
      end = {
        ok: false,
        sid: '',
        summary: '',
        error: error instanceof HostError ? error.message : 'This run stopped because of a problem in HQ.',
      }
    }
    if (this.closed) return
    try {
      this.save(() => this.finish(claim, end))
    } catch {
      // The row stays open and is marked at the next start. The schedule itself has already moved on.
    }
    this.running.delete(claim.job)
    this.after('finished', {
      jobId: claim.job, agentId: bot, runId: claim.run, sessionKey: end.sid, status: end.ok ? 'ok' : 'error',
      // For the alert, which shows a line or two.
      ...(end.ok ? { summary: string(end.summary).slice(0, 2000) } : { error: string(end.error).slice(0, 2000) }),
      ...(end.stopped ? { stopped: true } : {}),
    })
  }
  private finish(claim: Claim, end: Awaited<ReturnType<JobRunner['run']>>) {
    const now = this.now()
    const status = end.ok ? 'ok' : 'error'
    const error = end.ok ? null : (end.error || 'The run failed.').slice(0, 2000)
    this.write(
      'UPDATE hq_job_runs SET ended = ?, status = ?, summary = ?, error = ?, session = ? WHERE run = ?',
      now,
      status,
      string(end.summary).slice(0, 8000) || null,
      error,
      end.sid || null,
      claim.run,
    )
    const row = this.row(claim.job)
    if (row) {
      // Running it by hand never counts against the schedule, but a good run clears the count.
      const failures = end.ok ? 0 : row.failures + Number(claim.scheduled)
      this.write(
        'UPDATE hq_jobs SET last_at = ?, last_ms = ?, last_status = ?, last_error = ?, failures = ? WHERE id = ?',
        claim.at,
        Math.max(0, now - claim.at),
        status,
        error,
        failures,
        row.id,
      )
      const config = JSON.parse(row.config) as Config
      // An edit during the run set a new time, which this result says nothing about.
      const same = claim.scheduled && isDeepStrictEqual(config.schedule, claim.schedule)
      if (same && end.ok && config.deleteAfterRun) this.write('DELETE FROM hq_jobs WHERE id = ?', row.id)
      else if (same && config.schedule.kind === 'at') this.pause(row, end.ok ? 0 : 1, error)
      else if (claim.scheduled && row.enabled && failures >= failureLimit)
        this.pause(row, failures, 'HQ paused this after ' + failures + ' failed runs in a row. The last problem: ' + error)
    }
    this.prune(claim.job)
  }
  private pause(row: Row, failures: number, error: string | null) {
    this.write(
      'UPDATE hq_jobs SET enabled = 0, next = NULL, revision = revision + 1, last_error = ?, off_reason = ?, off_at = ?, off_count = ? WHERE id = ?',
      error,
      failures ? 'consecutive-failures' : null,
      failures ? this.now() : null,
      failures || null,
      row.id,
    )
  }
  private prune(job: string) {
    this.write(
      `DELETE FROM hq_job_runs WHERE job = ? AND status != 'running' AND run NOT IN
        (SELECT run FROM hq_job_runs WHERE job = ? ORDER BY started DESC, rowid DESC LIMIT ?)`,
      job,
      job,
      keptRuns,
    )
    // Jobs that delete themselves leave their result behind. Those share one limit.
    this.write(
      `DELETE FROM hq_job_runs WHERE status != 'running' AND job NOT IN (SELECT id FROM hq_jobs) AND run NOT IN
        (SELECT run FROM hq_job_runs WHERE job NOT IN (SELECT id FROM hq_jobs) ORDER BY started DESC, rowid DESC LIMIT ?)`,
      keptRuns,
    )
  }
  /** A run that HQ's quit or crash cut off is never started again by itself. */
  private interrupt() {
    const error = 'HQ closed before this run finished.'
    this.save(() => {
      for (const run of this.rows<RunRow>("SELECT * FROM hq_job_runs WHERE status = 'running'")) {
        const now = Math.max(run.started, this.now())
        this.write("UPDATE hq_job_runs SET status = 'interrupted', ended = ?, error = ? WHERE run = ?", now, error, run.run)
        this.write(
          "UPDATE hq_jobs SET last_at = ?, last_ms = ?, last_status = 'interrupted', last_error = ? WHERE id = ?",
          run.started,
          now - run.started,
          error,
          run.job,
        )
      }
      // A one-time job whose moment was used up has nothing left to wait for.
      this.write(
        `UPDATE hq_jobs SET enabled = 0, revision = revision + 1, off_reason = 'interrupted', off_at = ?
          WHERE enabled = 1 AND next IS NULL AND json_extract(config, '$.schedule.kind') = 'at'`,
        this.now(),
      )
    })
  }

  /** The tools for one run of one Bot. */
  readonly tools = (context: Pick<ToolContext, 'bot' | 'guard'>): HostTool[] =>
    jobTools({ bot: context.bot, guard: context.guard, jobs: this })
  /** For `jobTools`: this computer's zone and clock. */
  clock() {
    return { now: this.now(), zone: this.zone() }
  }
}

// ----------------------------------------------------------- A Bot's own tools

export type JobToolContext = Pick<ToolContext, 'bot' | 'guard'> & { jobs: HostJobs }

const spoken = (at: number, zone: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'full', timeStyle: 'short' }).format(at) + ' (' + zone + ')'

/** Lets a Bot see and change its own schedules, and no other Bot's. Every change is shown to the person first. */
export function jobTools(context: JobToolContext): HostTool[] {
  const { bot, guard, jobs } = context
  const review = guard.autoApprove ? 'HQ automatically approves this Bot’s requests.' : 'The person is asked first.'
  const call = (method: string, params: Fields) => jobs.methods[method].run(params)
  const own = () => {
    const found: Fields[] = []
    for (let offset: unknown = 0; typeof offset === 'number'; ) {
      const page = call('cron.list', { agentId: bot, includeDisabled: true, limit: 200, offset })
      found.push(...(page.jobs as Fields[]))
      offset = page.nextOffset
    }
    return found
  }
  const answer = (work: (input: Fields, signal: AbortSignal) => Promise<string> | string): HostTool['run'] =>
    async (input, { signal }): Promise<ToolResult> => {
      try {
        return { text: await work(record(input), signal) }
      } catch (error) {
        // The model can mend a plain mistake. Anything else is only named.
        return { text: error instanceof HostError ? error.message : 'HQ couldn’t do that. Try again.', error: true }
      }
    }
  const refused = (answer: ApprovalAnswer) => new HostError('DENIED', blocked(answer, 'The person said no. Don’t ask again unless they bring it up.'))
  const about = (job: Fields) => {
    const s = record(job.schedule)
    return scheduleWords(s) + (s.kind === 'cron' ? ' (' + scheduleText(s) + ', ' + (string(s.tz) || jobs.clock().zone) + ')' : '')
  }
  return [
    {
      name: 'schedule_list',
      group: 'hq',
      description: 'List your own schedules: messages HQ sends you at set times. Also gives the current time and time zone.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: answer(() => {
        const { now, zone } = jobs.clock()
        return JSON.stringify({
          now: new Date(now).toISOString(),
          localTime: spoken(now, zone),
          timeZone: zone,
          schedules: own().map((job) => {
            const state = record(job.state),
              payload = record(job.payload)
            const text = string(payload.message) || string(payload.text)
            const time = (value: unknown) => (typeof value === 'number' ? new Date(value).toISOString() : undefined)
            return {
              id: job.id,
              name: job.name,
              when: about(job),
              enabled: job.enabled,
              message: text.length > 1000 ? text.slice(0, 1000) + '…' : text,
              nextRun: time(state.nextRunAtMs),
              lastRun: time(state.lastRunAtMs),
              lastResult: state.lastRunStatus,
              lastError: state.lastError,
            }
          }),
        })
      }),
    },
    {
      name: 'schedule_add',
      group: 'hq',
      description:
        'Schedule a message to yourself. It starts a new chat of its own each time, so put everything you need in the message. ' +
        'Give exactly one of cron, every_minutes or at. ' + review + ' It runs while HQ is open. A run missed ' +
        'while HQ is closed happens once when it opens.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'A short name.' },
          message: { type: 'string', description: 'Full instructions for each run.' },
          cron: { type: 'string', description: 'Five parts: minute, hour, day, month, weekday. For example 0 9 * * 1-5.' },
          time_zone: { type: 'string', description: 'For cron, such as America/Chicago. Leave out for the person’s own.' },
          every_minutes: { type: 'integer', minimum: 1, description: 'Repeat at this interval.' },
          at: { type: 'string', description: 'Run once, with a zone: 2028-06-04T09:00:00-05:00.' },
        },
        required: ['name', 'message'],
        additionalProperties: false,
      },
      run: answer(async (input, signal) => {
        if (['cron', 'every_minutes', 'at'].filter((key) => input[key] != null && input[key] !== '').length !== 1)
          throw invalid('Give exactly one of cron, every_minutes or at.')
        const { zone } = jobs.clock()
        // The zone the person reads is the one that is saved.
        const schedule: Fields =
          input.at ? { kind: 'at', at: input.at }
          : input.cron ? { kind: 'cron', expr: input.cron, tz: input.time_zone || zone }
          : { kind: 'every', everyMs: Number(input.every_minutes) * minute }
        const params = {
          agentId: bot,
          name: input.name,
          enabled: true,
          sessionTarget: 'isolated',
          wakeMode: 'now',
          schedule,
          payload: { kind: 'agentTurn', message: input.message },
          delivery: { mode: 'none' },
        }
        const { config, next } = jobs.check(params)
        const ok = await guard.approve(
          {
            kind: 'tool',
            title: 'Add a schedule',
            detail: [
              'Name: ' + visible(string(config.name)),
              'When: ' + about(config),
              'First run: ' + spoken(next!, string(schedule.tz) || zone),
              ...(config.deleteAfterRun ? ['It is removed after it runs.'] : []),
              'Message sent to the Bot each time:',
              visible(string(record(config.payload).message)),
            ].join('\n'),
            note: 'Each run uses what this Bot may do at that time.',
          },
          signal,
        )
        if (signal.aborted || !allowed(ok)) throw refused(signal.aborted ? 'stopped' : ok)
        const job = record(call('cron.add', params).job)
        const first = record(job.state).nextRunAtMs as number
        return 'Added “' + config.name + '” (' + string(job.id) + '). First run: ' + new Date(first).toISOString() + '.'
      }),
    },
    {
      name: 'schedule_remove',
      group: 'hq',
      description: 'Delete one of your own schedules for good, by its id from schedule_list. ' + review,
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      run: answer(async (input, signal) => {
        const job = own().find((j) => j.id === input.id)
        if (!job) throw invalid('You have no schedule with that id. Use schedule_list to see yours.')
        const payload = record(job.payload)
        const ok = await guard.approve(
          {
            kind: 'tool',
            title: 'Delete a schedule',
            detail: [
              'Name: ' + visible(string(job.name)),
              'When: ' + about(job),
              'Message:',
              visible(string(payload.message) || string(payload.text)),
            ].join('\n'),
          },
          signal,
        )
        if (signal.aborted || !allowed(ok)) throw refused(signal.aborted ? 'stopped' : ok)
        // Only what the person read may go.
        const reply = call('cron.remove', { id: job.id, expectedConfigRevision: job.configRevision })
        if (!reply.removed) throw missing()
        return 'Deleted “' + string(job.name) + '”.'
      }),
    },
  ]
}
