import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { workbench, type MockRPC } from './support/claw-tools'
import { jobList, turnedOff } from '../electron/claw/cron'
import { clawJobs } from '../electron/jobAttention'
import { jobAttention } from '../src/shared/jobAttention'
import { record } from '../src/shared/identity'
import { HostJobs, jobTools, nextCron, nextRun, parseCron } from '../electron/hqHost/jobs'
import { HostError, type ApprovalAnswer, type ApprovalAsk, type Fields, type JobRunner } from '../electron/hqHost/types'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const t0 = Date.UTC(2028, 5, 5, 12) // a Monday
const iso = (at?: number | null) => (at == null ? at : new Date(at).toISOString())
const flush = () => new Promise<void>((done) => setImmediate(done))

type Started = Parameters<JobRunner['run']>[0]
type Ended = Awaited<ReturnType<JobRunner['run']>>
function setup(options: { db?: DatabaseSync; now?: number; hold?: boolean; zone?: string } = {}) {
  const db = options.db ?? new DatabaseSync(':memory:')
  const waiting = new Set<object>()
  const state = {
    now: options.now ?? t0,
    zone: options.zone ?? 'UTC',
    readOnly: false,
    bots: new Set(['main', 'otto', 'maple']),
    live: {} as Record<string, { sid: string; waiting?: 'approval' | 'question' }>,
    result: { ok: true, sid: 'agent:main:hq-1', summary: 'All good' } as Ended,
    timer: undefined as { run: () => void; ms: number } | undefined,
    get timers() {
      return waiting.size
    },
  }
  const started: Started[] = []
  const events: { event: string; payload: Fields }[] = []
  const ends = new Map<string, (end?: Ended) => void>()
  const jobs = new HostJobs({
    db,
    now: () => state.now,
    zone: () => state.zone,
    readOnly: () => state.readOnly,
    setTimer: (run, ms) => {
      const mine = { run, ms }
      state.timer = mine
      waiting.add(mine)
      return () => {
        waiting.delete(mine)
        if (state.timer === mine) state.timer = undefined
      }
    },
    runner: {
      run: (input) => {
        started.push(input)
        return options.hold
          ? new Promise((done) => ends.set(input.run, (end = state.result) => done(end)))
          : Promise.resolve(state.result)
      },
      bot: (id) => state.bots.has(id),
      now: (run) => state.live[run],
      emit: (event, payload) => events.push({ event, payload }),
    },
  })
  const call = (method: string, params: Fields = {}) => jobs.methods[method].run(params)
  const add = (change: Fields = {}) =>
    record(call('cron.add', { agentId: 'main', name: 'Morning', schedule: { kind: 'every', everyMs: hour }, payload: { kind: 'agentTurn', message: 'Check proofs' }, ...change }).job)
  const get = (id: unknown) => record(call('cron.get', { id }).job)
  const fire = async () => {
    const { timer } = state
    assert.ok(timer, 'No timer is waiting')
    state.timer = undefined
    waiting.delete(timer)
    timer.run()
    await flush()
  }
  /** Sleeps through `ms`: the clock jumps, and the timer fires only afterwards. */
  const sleep = async (ms: number) => {
    state.now += ms
    await fire()
  }
  return { db, state, started, events, ends, jobs, call, add, get, fire, sleep }
}
const plain = (pattern: RegExp) => (error: unknown) => error instanceof HostError && pattern.test(error.message)

test('cron expressions take lists, ranges, steps and names, and refuse what they can’t mean', () => {
  const after = Date.UTC(2028, 5, 5, 12) // Monday
  const next = (expr: string, from = after) => iso(nextCron(parseCron(expr), 'UTC', from))
  for (const [expr, expected] of [
    ['* * * * *', '2028-06-05T12:01:00.000Z'],
    ['0 12 * * *', '2028-06-06T12:00:00.000Z'],
    ['*/15 * * * *', '2028-06-05T12:15:00.000Z'],
    ['5/20 * * * *', '2028-06-05T12:05:00.000Z'],
    ['0 9 * * MON-FRI', '2028-06-06T09:00:00.000Z'],
    ['0 9 * * sat-sun', '2028-06-10T09:00:00.000Z'],
    ['0 9 * * 7', '2028-06-11T09:00:00.000Z'],
    ['0 9 ? jan,MAR 1', '2029-01-01T09:00:00.000Z'],
    ['30 8 1 * *', '2028-07-01T08:30:00.000Z'],
    // Both days named: either will do.
    ['0 9 13 * 5', '2028-06-09T09:00:00.000Z'],
    ['0 9 31 * *', '2028-07-31T09:00:00.000Z'],
    ['0 0 29 2 *', '2032-02-29T00:00:00.000Z'],
    ['59 23 31 12 *', '2028-12-31T23:59:00.000Z'],
  ])
    assert.equal(next(expr), expected, expr)
  // 2100 has no February 29.
  assert.equal(next('0 0 29 2 *', Date.UTC(2097, 0, 1)), '2104-02-29T00:00:00.000Z')
  assert.equal(nextCron(parseCron('0 0 30 2 *'), 'UTC', after), undefined)
  for (const expr of ['* * * *', '0 0 9 * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '5-1 * * * *', '*/0 * * * *', '1,,2 * * * *', '0 9 L * *', '0 9 * * 1#2', '-1 * * * *', '1/2/3 * * * *', 'a * * * *'])
    assert.throws(() => parseCron(expr), HostError, expr)
})
test('a time of day runs once a day through both clock changes, and hourly work keeps to real time', () => {
  const runs = (expr: string, zone: string, from: string, n: number) => {
    let at = Date.parse(from)
    return Array.from({ length: n }, () => iso((at = nextCron(parseCron(expr), zone, at)!)))
  }
  // Chicago, March 10 2024: 2:00 becomes 3:00. A 2:30 job runs when the skipped hour ends.
  assert.deepEqual(runs('30 2 * * *', 'America/Chicago', '2024-03-09T00:00:00Z', 3), [
    '2024-03-09T08:30:00.000Z', '2024-03-10T08:00:00.000Z', '2024-03-11T07:30:00.000Z',
  ])
  assert.deepEqual(runs('*/15 2 * * *', 'America/Chicago', '2024-03-10T07:00:00Z', 2), [
    '2024-03-10T08:00:00.000Z', '2024-03-11T07:00:00.000Z',
  ])
  assert.deepEqual(runs('30 * * * *', 'America/Chicago', '2024-03-10T07:00:00Z', 3), [
    '2024-03-10T07:30:00.000Z', '2024-03-10T08:30:00.000Z', '2024-03-10T09:30:00.000Z',
  ])
  // November 3 2024: 1:00 to 2:00 happens twice.
  assert.deepEqual(runs('30 1 * * *', 'America/Chicago', '2024-11-03T00:00:00Z', 2), [
    '2024-11-03T06:30:00.000Z', '2024-11-04T07:30:00.000Z',
  ])
  assert.deepEqual(runs('30 * * * *', 'America/Chicago', '2024-11-03T06:00:00Z', 3), [
    '2024-11-03T06:30:00.000Z', '2024-11-03T07:30:00.000Z', '2024-11-03T08:30:00.000Z',
  ])
  // Half-hour change, a zone that skips midnight, and one whose clocks go back over midnight.
  assert.deepEqual(runs('15 2 * * *', 'Australia/Lord_Howe', '2024-10-05T00:00:00Z', 2), [
    '2024-10-05T15:30:00.000Z', '2024-10-06T15:15:00.000Z',
  ])
  assert.deepEqual(runs('0 0 * * *', 'America/Sao_Paulo', '2018-11-03T12:00:00Z', 2), [
    '2018-11-04T03:00:00.000Z', '2018-11-05T02:00:00.000Z',
  ])
  assert.deepEqual(runs('30 23 * * *', 'America/Sao_Paulo', '2018-02-17T12:00:00Z', 2), [
    '2018-02-18T01:30:00.000Z', '2018-02-19T02:30:00.000Z',
  ])
  assert.deepEqual(runs('0 9 * * *', 'Asia/Kathmandu', '2024-05-01T00:00:00Z', 1), ['2024-05-01T03:15:00.000Z'])
})
test('every minute of a year agrees with a plain look at the local clock', () => {
  const zone = 'Europe/Berlin'
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
  const cron = parseCron('7,37 */3 * * 1,4')
  for (const start of ['2025-03-29T00:00:00Z', '2025-10-25T00:00:00Z']) {
    const from = Date.parse(start)
    const seen: number[] = []
    for (let at = from + minute; at < from + 4 * day; at += minute) {
      const p = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, value]))
      if (['Mon', 'Thu'].includes(p.weekday) && Number(p.hour) % 3 === 0 && [7, 37].includes(Number(p.minute))) seen.push(at)
    }
    let at = from
    for (const expected of seen) assert.equal((at = nextCron(cron, zone, at)!), expected)
  }
})
test('intervals keep their phase, and a stagger moves every run by the same amount', () => {
  const every = { kind: 'every', everyMs: hour } as const
  assert.equal(nextRun(every, t0, { anchor: t0 }), t0 + hour)
  assert.equal(nextRun(every, t0 + 5.5 * hour, { anchor: t0 }), t0 + 6 * hour)
  assert.equal(nextRun({ ...every, anchorMs: t0 + 10 }, t0), t0 + 10)
  assert.equal(nextRun({ kind: 'at', at: iso(t0)! }, t0), undefined)
  const s = { kind: 'cron', expr: '0 * * * *', staggerMs: 10 * minute } as const
  const first = nextRun(s, t0, { id: 'a', zone: 'UTC' })!
  const second = nextRun(s, first, { id: 'a', zone: 'UTC' })!
  assert.equal(second - first, hour)
  assert.ok(first % hour < 10 * minute)
})

function desk(f: ReturnType<typeof setup>, host: Parameters<typeof workbench>[1] = {}) {
  const methods: MockRPC = {
    'agents.list': () => ({ defaultId: 'main', agents: [{ id: 'main' }, { id: 'maple' }] }),
    'sessions.list': () => ({ sessions: [] }),
  }
  for (const [name, { run }] of Object.entries(f.jobs.methods)) methods[name] = run
  return workbench(methods, host)
}
test('a schedule that waits for a person says so, and opens the conversation that asks', async () => {
  const f = setup({ hold: true })
  f.jobs.start()
  const opened: string[] = []
  const a = desk(f, { hq: true, chat: (_profile: string, sid: string) => void opened.push(sid) } as never)
  const job = f.add()
  await a.open('schedules')
  f.call('cron.run', { id: job.id, mode: 'force' })
  await flush()
  const { run } = f.started.at(-1)!
  assert.doesNotMatch(JSON.stringify(await a.open('schedules')), /Waiting for your/)
  f.state.live[run] = { sid: 'agent:main:cron:x', waiting: 'approval' }
  assert.deepEqual([record(f.get(job.id).state).sessionKey, record(f.get(job.id).state).waiting], ['agent:main:cron:x', 'approval'])
  const page = await a.open('schedules')
  assert.match(JSON.stringify(page), /Waiting for your approval/)
  assert.match(JSON.stringify(page), /Open conversation/)
  const runs = await a.visit(page, 'All runs')
  assert.match(JSON.stringify(runs), /Waiting for your approval/)
  assert.match(JSON.stringify(runs), /Open conversation/)
  assert.doesNotMatch(JSON.stringify(runs), /elivery/)
  // Opening it is no change, so nothing is reviewed and no unlock is asked for.
  await a.visit(runs, 'Open conversation')
  assert.deepEqual(opened, ['agent:main:cron:x'])
  assert.equal(a.state.approvals, 0)
  f.ends.get(run)!()
  await flush()
  delete f.state.live[run]
  assert.doesNotMatch(JSON.stringify(await a.open('schedules')), /Waiting for your/)
})
test('the job form of HQ’s own Bots offers only what HQ keeps, and saves without an unlock', async () => {
  const f = setup()
  f.jobs.start()
  const a = desk(f, { hq: true } as never)
  const page = await a.open('schedules')
  const words = JSON.stringify(page)
  assert.match(words, /Jobs run while HQ is open\./)
  assert.match(words, /this Mac’s time zone/)
  assert.doesNotMatch(words, /gateway|webhook|heartbeat|thinking|stagger|Current session|timeout/i)
  await a.apply(page, 'New job', { prompt: 'Sort the proofs', schedule: 'weekdays at 9am' })
  assert.equal(a.state.approvals, 0)
  const theirs = desk(f)
  assert.match(JSON.stringify(await theirs.open('schedules')), /webhook/i)
})
test('the Schedules pages make, change, run and delete a schedule', async () => {
  const f = setup()
  f.jobs.start()
  const a = desk(f)
  const list = await a.open('schedules')
  await a.apply(list, 'New job', { prompt: 'Sort the\nproofs', schedule: 'weekdays at 9am', tz: 'America/Chicago', now: 'true' })
  await flush()
  assert.equal(f.started.length, 1)
  assert.deepEqual({ ...f.started[0], run: '', job: '' }, { bot: 'main', job: '', run: '', title: 'Sort the proofs', text: 'Sort the\nproofs', main: false })
  assert.match(JSON.stringify(await a.open('schedules')), /Enabled · 1 job · /)
  const detail = await a.visit(await a.open('schedules'), 'Open job')
  assert.match(JSON.stringify(detail), /Last run OK|Weekdays at 9:00 AM/)

  // A review of an old version is refused by the page and by the host.
  const stale = await a.review(detail, 'Pause job')
  const [job] = f.call('cron.list', { includeDisabled: true }).jobs as Fields[]
  f.call('cron.update', { id: job.id, patch: { description: 'New' } })
  await assert.rejects(a.confirm(detail, stale.token), /changed/)
  assert.throws(() => f.call('cron.update', { id: job.id, patch: { enabled: false }, expectedConfigRevision: '1' }), plain(/changed elsewhere/))

  const fresh = await a.visit(await a.open('schedules'), 'Open job')
  const edited = await a.apply(fresh, 'Edit instructions', { prompt: 'Read notes', model: 'anthropic/sample' })
  assert.deepEqual(f.get(job.id).payload, { kind: 'agentTurn', message: 'Read notes', model: 'anthropic/sample' })
  const timed = await a.apply(edited, 'Edit schedule', { schedule: 'every 2h', description: '' })
  assert.deepEqual(f.get(job.id).schedule, { kind: 'every', everyMs: 2 * hour })
  assert.equal(record(f.get(job.id).state).nextRunAtMs, t0 + 2 * hour)
  assert.equal(f.get(job.id).description, undefined)
  await assert.rejects(a.apply(timed, 'Edit delivery', { mode: 'webhook', to: 'https://example.com/x' }), /can’t send results/)

  const paused = await a.apply(await a.visit(await a.open('schedules'), 'Open job'), 'Pause job')
  assert.equal(record(f.get(job.id).state).nextRunAtMs, undefined)
  // By hand, a paused one still runs and stays paused.
  const ran = await a.apply(paused, 'Run now')
  await flush()
  assert.equal(f.started.at(-1)?.model, 'anthropic/sample')
  assert.equal(f.get(job.id).enabled, false)
  const runs = await a.visit(ran, 'Run history')
  assert.match(JSON.stringify(runs), /OK · .*All good/)
  assert.match(JSON.stringify(await a.visit(await a.open('schedules'), 'All runs')), /Read notes|Sort the proofs/)
  await a.apply(await a.visit(await a.open('schedules'), 'Open job'), 'Delete job')
  assert.deepEqual(f.call('cron.list', { includeDisabled: true }).jobs, [])
  assert.equal(f.call('cron.runs', { scope: 'all' }).total, 0)
  assert.deepEqual(f.call('cron.remove', { id: job.id }), { ok: true, removed: false })
  assert.ok(f.events.every((e) => e.event === 'cron.changed'))
  a.service.clear()
})
test('Shortcuts runs a job once and finds its result by the run it was given', async () => {
  const f = setup({ hold: true })
  f.jobs.start()
  const job = f.add()
  const a = desk(f)
  const run = { action: 'run', profile: 'main', id: job.id as string, wait: true } as const
  const first = await a.service.job(run)
  assert.ok(first.runId && first.readable)
  await assert.rejects(a.service.job(run), /already running/)
  assert.deepEqual(f.call('cron.run', { id: job.id, mode: 'force' }), { ok: true, ran: false, jobId: job.id, reason: 'already-running' })
  const runs = async () => (await a.service.job({ action: 'runs', profile: 'main', id: job.id as string })).runs!
  assert.equal((await runs())[0].active, true)
  f.ends.get(first.runId!)!()
  await flush()
  assert.deepEqual(await runs(), [{ key: first.runId, runId: first.runId, started: t0, active: false, text: 'All good' }])
  assert.equal(f.started.length, 1)
  a.service.clear()
})
test('long lists come in pages, and paused jobs only when asked for', async () => {
  const f = setup()
  for (let n = 0; n < 205; n++) f.add({ name: 'Job ' + n, enabled: n % 2 === 0, agentId: n < 3 ? 'otto' : 'main' })
  assert.equal((await jobList(async (m, p) => f.call(m, p))).length, 205)
  const page = f.call('cron.list', { limit: 10 })
  assert.deepEqual([page.total, page.hasMore, page.nextOffset, (page.jobs as Fields[]).length], [103, true, 10, 10])
  const last = f.call('cron.list', { includeDisabled: true, limit: 200, offset: 200 })
  assert.deepEqual([last.hasMore, last.nextOffset], [false, null])
  const read = await clawJobs({ request: async (m: string, p: Fields) => f.call(m, p), valid: () => true } as never, ['otto', 'main'], 'main')
  assert.deepEqual(read.map((r) => r.jobs?.length), [3, 202])
})

test('one timer, never longer than a minute, and a missed job runs once', async () => {
  const f = setup()
  f.jobs.start()
  assert.equal(f.state.timer, undefined)
  const job = f.add({ schedule: { kind: 'cron', expr: '0 * * * *' } })
  f.add({ name: 'Later', schedule: { kind: 'cron', expr: '0 0 1 1 *' } })
  assert.equal(f.state.timers, 1)
  assert.equal(f.state.timer!.ms, minute)
  await f.sleep(minute)
  assert.equal(f.started.length, 0)
  // Two days asleep is 48 missed runs.
  await f.sleep(2 * day)
  assert.deepEqual(f.started.map((s) => s.job), [job.id])
  assert.equal(record(f.get(job.id).state).nextRunAtMs, t0 + 2 * day + hour)
  await f.fire()
  assert.equal(f.started.length, 1)
  assert.equal(f.state.timers, 1)
  f.jobs.close()
  assert.equal(f.state.timers, 0)
})
test('a job missed while HQ was closed runs once at the next start', async () => {
  const f = setup()
  f.jobs.start()
  const repeating = f.add()
  const once = f.add({ schedule: { kind: 'at', at: iso(t0 + hour) }, deleteAfterRun: true })
  f.jobs.close()
  const g = setup({ db: f.db, now: t0 + 10 * day })
  g.jobs.start()
  await flush()
  assert.deepEqual(g.started.map((s) => s.job).sort(), [repeating.id, once.id].sort())
  assert.throws(() => g.get(once.id), plain(/no longer exists/))
  // Its result outlives it.
  assert.equal(g.call('cron.runs', { scope: 'all' }).total, 2)
})
test('the same job never overlaps itself', async () => {
  const f = setup({ hold: true })
  f.jobs.start()
  const job = f.add({ schedule: { kind: 'every', everyMs: minute } })
  await f.sleep(minute)
  assert.equal(f.started.length, 1)
  assert.equal(record(f.get(job.id).state).runningAtMs, t0 + minute)
  for (let n = 0; n < 5; n++) await f.sleep(minute)
  assert.equal(f.started.length, 1)
  f.ends.get(f.started[0].run)!()
  await flush()
  assert.equal(record(f.get(job.id).state).runningAtMs, undefined)
  assert.equal(f.started.length, 1)
  await f.sleep(minute)
  assert.equal(f.started.length, 2)
})
test('a one-time job waits for a run started by hand, then runs and turns off', async () => {
  const f = setup({ hold: true })
  f.jobs.start()
  const job = f.add({ schedule: { kind: 'at', at: iso(t0 + minute) }, deleteAfterRun: false })
  f.call('cron.run', { id: job.id })
  await flush()
  await f.sleep(minute)
  assert.equal(f.started.length, 1)
  f.ends.get(f.started[0].run)!()
  await flush()
  assert.equal(f.get(job.id).enabled, true)
  await f.fire()
  assert.equal(f.started.length, 2)
  f.ends.get(f.started[1].run)!()
  await flush()
  assert.equal(f.get(job.id).enabled, false)
  assert.equal(turnedOff(f.get(job.id)), '')
  assert.throws(() => f.call('cron.update', { id: job.id, patch: { enabled: true } }), plain(/time has passed/))
  f.call('cron.update', { id: job.id, patch: { enabled: true, schedule: { kind: 'at', at: iso(t0 + day) } } })
  assert.equal(record(f.get(job.id).state).nextRunAtMs, t0 + day)
})
test('an edit during a run keeps its new time', async () => {
  const f = setup({ hold: true })
  f.jobs.start()
  const job = f.add({ schedule: { kind: 'at', at: iso(t0 + minute) } })
  await f.sleep(minute)
  f.call('cron.update', { id: job.id, patch: { schedule: { kind: 'at', at: iso(t0 + day) } } })
  f.ends.get(f.started[0].run)!()
  await flush()
  assert.equal(f.get(job.id).enabled, true)
  assert.equal(record(f.get(job.id).state).nextRunAtMs, t0 + day)
})
test('five failures in a row pause a job and say why; one good run starts the count again', async () => {
  const f = setup()
  f.jobs.start()
  const job = f.add()
  const bad = { ok: false, sid: 'agent:main:hq-2', summary: '', error: 'Your key was refused.' }
  const good = f.state.result
  const run = async (end: Ended) => {
    f.state.result = end
    f.state.now = Number(record(f.get(job.id).state).nextRunAtMs)
    await f.fire()
  }
  for (const end of [bad, bad, bad, bad, good, bad, bad, bad, bad]) await run(end)
  assert.equal(f.get(job.id).enabled, true)
  const [{ jobs }] = await clawJobs({ request: async (m: string, p: Fields) => f.call(m, p), valid: () => true } as never, ['main'], 'main')
  assert.equal(jobAttention(jobs![0], f.state.now).kind, 'failed')
  // By hand it doesn't count.
  f.call('cron.run', { id: job.id })
  await flush()
  assert.equal(f.get(job.id).enabled, true)
  await run(bad)
  const paused = f.get(job.id)
  assert.equal(paused.enabled, false)
  assert.equal(record(paused.state).lastError, 'HQ paused this after 5 failed runs in a row. The last problem: Your key was refused.')
  assert.match(turnedOff(paused), /after 5 failed runs/)
  assert.equal(f.state.timer, undefined)
  const resumed = record(f.call('cron.update', { id: job.id, patch: { enabled: true } }).job)
  assert.deepEqual([record(resumed.state).consecutiveErrors, record(resumed.state).autoDisabled], [0, undefined])
})
test('a run cut off by a crash is marked and never repeated', async () => {
  const f = setup({ hold: true })
  f.jobs.start()
  const once = f.add({ schedule: { kind: 'at', at: iso(t0 + minute) } })
  const repeating = f.add()
  await f.sleep(hour)
  assert.equal(f.started.length, 2)
  // No close(): HQ is simply gone.
  const g = setup({ db: f.db, now: t0 + hour + minute })
  g.jobs.start()
  await flush()
  assert.equal(g.started.length, 0)
  const entries = g.call('cron.runs', { scope: 'all' }).entries as Fields[]
  assert.deepEqual(entries.map((e) => [e.status, e.error, e.durationMs]), Array(2).fill(['interrupted', 'HQ closed before this run finished.', minute]))
  assert.equal(g.get(once.id).enabled, false)
  assert.equal(g.get(repeating.id).enabled, true)
  assert.equal(record(g.get(repeating.id).state).consecutiveErrors, 0)
})
test('closing marks what is out, and a late answer changes nothing', async () => {
  const f = setup({ hold: true })
  f.jobs.start()
  const job = f.add()
  f.call('cron.run', { id: job.id })
  await flush()
  f.jobs.close()
  f.ends.get(f.started[0].run)!()
  await flush()
  const [entry] = f.call('cron.runs', { scope: 'job', id: job.id }).entries as Fields[]
  assert.equal(entry.status, 'interrupted')
  assert.throws(() => f.add(), plain(/closing/))
})
test('read-only starts nothing and changes nothing, then catches up once', async () => {
  const f = setup()
  f.jobs.start()
  const job = f.add()
  f.state.readOnly = true
  await f.sleep(5 * hour)
  await f.fire()
  assert.equal(f.started.length, 0)
  assert.equal(f.call('cron.status').enabled, false)
  for (const [method, params] of [
    ['cron.add', { agentId: 'main' }], ['cron.update', { id: job.id, patch: { enabled: false } }],
    ['cron.remove', { id: job.id }], ['cron.run', { id: job.id }],
  ] as const)
    assert.throws(() => f.call(method, params), plain(/Read-only/))
  assert.equal((f.call('cron.list').jobs as Fields[]).length, 1)
  f.state.readOnly = false
  await f.fire()
  assert.equal(f.started.length, 1)
})
test('a job without a zone follows the computer to a new one', async () => {
  const f = setup({ zone: 'America/Chicago' })
  f.jobs.start()
  const local = f.add({ schedule: { kind: 'cron', expr: '0 9 * * *' } })
  const fixed = f.add({ schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'America/Chicago' } })
  const next = (id: unknown) => iso(record(f.get(id).state).nextRunAtMs as number)
  assert.equal(next(local.id), '2028-06-05T14:00:00.000Z')
  f.state.zone = 'Asia/Tokyo'
  await f.sleep(minute)
  assert.equal(next(local.id), '2028-06-06T00:00:00.000Z')
  assert.equal(next(fixed.id), '2028-06-05T14:00:00.000Z')
})
test('history keeps the last hundred runs of each job', async () => {
  const f = setup()
  f.jobs.start()
  const job = f.add()
  const other = f.add({ name: 'Other' })
  f.call('cron.run', { id: other.id })
  await flush()
  for (let n = 0; n < 104; n++) {
    f.state.now += 1000
    f.call('cron.run', { id: job.id })
    await flush()
  }
  const page = f.call('cron.runs', { scope: 'job', id: job.id, limit: 30, offset: 90 })
  assert.deepEqual([page.total, (page.entries as Fields[]).length, page.hasMore], [100, 10, false])
  assert.equal(((f.call('cron.runs', { scope: 'job', id: job.id, limit: 1 }).entries as Fields[])[0]).runAtMs, f.state.now)
  assert.equal(f.call('cron.runs', { scope: 'all' }).total, 101)
  assert.equal(f.call('cron.runs', { scope: 'all', status: 'error' }).total, 0)
})
test('what can’t work is refused in plain words before it is saved', () => {
  const f = setup()
  const no = (change: Fields, words: RegExp) => assert.throws(() => f.add(change), plain(words))
  no({ agentId: 'nobody' }, /Choose a Bot/)
  no({ schedule: { kind: 'every', everyMs: 1000 } }, /at least one minute/)
  no({ schedule: { kind: 'at', at: iso(t0 - 1) } }, /time has passed/)
  no({ schedule: { kind: 'at', at: '2028-08-20T09:00' } }, /zone/)
  no({ schedule: { kind: 'at', at: '2029-02-30T09:00:00Z' } }, /date/)
  no({ schedule: { kind: 'cron', expr: '0 0 30 2 *' } }, /never/)
  no({ schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Mars/Base' } }, /time zone/)
  no({ sessionTarget: 'current' }, /Isolated or Main/)
  no({ payload: { kind: 'agentTurn', message: ' ' } }, /instructions/)
  no({ payload: { kind: 'agentTurn', message: 'x', thinking: 'high' } }, /thinking/)
  no({ payload: { kind: 'agentTurn', message: 'x', timeoutSeconds: 9 } }, /timeout/)
  no({ delivery: { mode: 'announce', channel: 'last' } }, /delivery/)
  assert.equal(f.call('cron.status').jobs, 0)
  const job = f.add({ schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Tokyo', staggerMs: 5000 }, payload: { kind: 'systemEvent', text: 'Hi' }, sessionTarget: 'main' })
  f.call('cron.update', { id: job.id, patch: { schedule: { kind: 'cron', expr: '0 10 * * *', tz: null } } })
  assert.deepEqual(f.get(job.id).schedule, { kind: 'cron', expr: '0 10 * * *', staggerMs: 5000 })
  assert.throws(() => f.call('cron.update', { id: job.id, patch: { failureAlert: { after: 2 } } }), plain(/failureAlert/))
})
test('a change of place alone, as the iPhone sends it, keeps the instructions', () => {
  const f = setup()
  const job = f.add({ delivery: { mode: 'none', bestEffort: false } })
  const move = (sessionTarget: string) => record(f.call('cron.update', { id: job.id, patch: { sessionTarget } }).job).payload
  assert.deepEqual(move('main'), { kind: 'systemEvent', text: 'Check proofs' })
  assert.deepEqual(move('isolated'), { kind: 'agentTurn', message: 'Check proofs' })
  f.call('cron.update', { id: job.id, patch: { payload: { kind: 'agentTurn', model: 'openai/sample' } } })
  assert.throws(() => move('main'), plain(/own model/))
  // iPhone and Android clear with null.
  f.call('cron.update', { id: job.id, patch: { payload: { kind: 'agentTurn', model: null, thinking: null, timeoutSeconds: null } } })
  assert.deepEqual(f.get(job.id).payload, { kind: 'agentTurn', message: 'Check proofs' })
})
test('a crash in a run and a missing Bot are both told plainly', async () => {
  const f = setup()
  f.jobs.start()
  const job = f.add()
  f.state.result = undefined as never // A broken answer.
  f.call('cron.run', { id: job.id })
  await flush()
  assert.equal(record(f.get(job.id).state).runningAtMs, undefined)
  assert.equal(((f.call('cron.runs', { id: job.id }).entries as Fields[])[0]).status, 'error')
  f.state.bots.delete('main')
  await f.sleep(hour)
  assert.equal(f.get(job.id).enabled, false)
  assert.match(String(record(f.get(job.id).state).lastError), /no longer exists/)
  f.jobs.removeBot('main')
  assert.equal(f.call('cron.status').jobs, 0)
})
test('a Bot sees and changes only its own schedules, and the person reads all of it first', async () => {
  const f = setup({ zone: 'America/Chicago' })
  f.jobs.start()
  const other = f.add({ agentId: 'maple', name: 'Not yours' })
  const asks: ApprovalAsk[] = []
  let reply: ApprovalAnswer = 'deny'
  const tools = jobTools({
    bot: 'otto',
    jobs: f.jobs,
    guard: { access: 'ask', approve: async (ask) => (asks.push(ask), reply), question: async () => undefined },
  })
  assert.ok(tools.every((t) => t.group === 'hq'))
  const signal = new AbortController().signal
  const use = (name: string, input: Fields = {}) => tools.find((t) => t.name === name)!.run(input, { id: '1', signal, progress() {} })
  const long = 'Read https://example.com and ' + 'look '.repeat(3000) + 'END'
  const params = { name: 'Read', message: long, cron: '0 9 * * 1-5' }
  assert.equal((await use('schedule_add', params)).error, true)
  assert.equal(f.call('cron.list', { agentId: 'otto' }).total, 0)
  assert.ok(asks[0].detail.includes(long) && asks[0].detail.includes('America/Chicago') && asks[0].detail.includes('Weekdays at 9:00 AM'))
  assert.equal(asks[0].remember, undefined)
  await use('schedule_add', { ...params, name: 'Tidy\nWhen: never' })
  assert.match(asks[1].detail, /^Name: Tidy When: never\nWhen: Weekdays/)
  await use('schedule_add', { ...params, message: 'Say hello.\u{e0041}\u202e' })
  assert.ok(asks[2].detail.endsWith('Say hello.[U+E0041][U+202E]'))
  assert.match(asks[2].note!, /may do at that time/)
  reply = 'expired'
  assert.match((await use('schedule_add', params)).text, /Nobody answered/)
  assert.equal(f.call('cron.list', { agentId: 'otto' }).total, 0)
  reply = 'once'
  assert.match((await use('schedule_add', params)).text, /Added “Read”/)
  const listed = JSON.parse((await use('schedule_list')).text)
  assert.deepEqual(listed.schedules.map((s: Fields) => s.name), ['Read'])
  assert.equal(listed.timeZone, 'America/Chicago')
  // Mistakes never reach the person.
  const before = asks.length
  for (const wrong of [{ ...params, every_minutes: 5 }, { name: 'x', message: 'y' }, { name: 'x', message: 'y', every_minutes: 0.5 }, { name: 'x', message: 'y', cron: 'soon' }])
    assert.equal((await use('schedule_add', wrong)).error, true)
  assert.equal((await use('schedule_remove', { id: other.id })).error, true)
  assert.equal(asks.length, before)
  assert.match((await use('schedule_remove', { id: listed.schedules[0].id })).text, /Deleted/)
  assert.ok(asks.at(-1)!.detail.includes(long))
  assert.equal(f.call('cron.list', { includeDisabled: true }).total, 1)
})
