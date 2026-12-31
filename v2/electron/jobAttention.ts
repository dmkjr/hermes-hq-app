import type { CronManageResult } from '../vendor/hermes/gateway-contract.generated'
import { millis, record, string } from '../src/shared/identity'
import { jobFacts, type JobFacts, type JobRead } from '../src/shared/jobAttention'
import { taskRunner } from '../src/shared/taskRunner'
import type { ClawWire } from './claw/page'
import { jobID, jobList, jobOwner } from './claw/cron'
import type { Hermes } from './gateway'
import { ReadCache } from './readCache'

const invalid = 'Choose the Bots to check for job problems.'
export function checkedProfiles(value: unknown) {
  if (!Array.isArray(value) || value.length > 500 || value.some((v) => typeof v !== 'string'))
    throw Error(invalid)
  return [...new Set(value as string[])]
}

const JOBS_TTL_MS = 0
const JOBS_CONCURRENCY = 3
const PROBE_WAIT_MS = 250

type JobsState = {
  cache: ReadCache
  connection?: number
  older: boolean
  probing?: { profile: string; task: Promise<JobRead> }
  active: number
  waiters: (() => void)[]
}

const jobsStates = new WeakMap<object, JobsState>()

function stateFor(hermes: Pick<Hermes, 'client' | 'profiles'> & Partial<Pick<Hermes, 'readCache' | 'connectionId'>>): JobsState {
  const key = hermes.readCache ?? hermes
  let state = jobsStates.get(key)
  if (!state) {
    state = { cache: hermes.readCache ?? new ReadCache(), older: false, active: 0, waiters: [] }
    jobsStates.set(key, state)
  }
  const conn = hermes.connectionId?.('default')
  if (conn !== state.connection) {
    state.connection = conn
    state.older = false
    state.probing = undefined
  }
  return state
}

async function withLimit<T>(state: JobsState, fn: () => Promise<T>): Promise<T> {
  if (state.active >= JOBS_CONCURRENCY) {
    await new Promise<void>((resolve) => state.waiters.push(resolve))
  }
  state.active++
  try {
    return await fn()
  } finally {
    state.active--
    state.waiters.shift()?.()
  }
}

/** Reads every Bot's jobs over the primary connection, so counting problems never opens a connection per Bot. */
export async function hermesJobs(
  hermes: Pick<Hermes, 'client' | 'profiles'> & Partial<Pick<Hermes, 'readCache' | 'connectionId'>>,
  value: unknown,
): Promise<JobRead[]> {
  const pending = checkedProfiles(value).filter((profile) => hermes.profiles.rows.has(profile))
  if (!pending.length) return []
  const state = stateFor(hermes)
  const list = { action: 'list', include_disabled: true }
  const read = (profile: string): Promise<JobFacts[]> =>
    state.cache.get('jobs', profile, 'cron.attention', JOBS_TTL_MS, () =>
      withLimit(state, async () => {
        const own = () => hermes.client(profile).request<CronManageResult>('cron.manage', list)
        const direct = profile === 'default' || state.older
        let reply = direct
          ? await own()
          : await hermes.client('default').request<CronManageResult>('cron.manage', { ...list, profile })
        // Older gateways ignore the profile and answer for the primary Bot, so the rest skip that question.
        if (!direct && reply.scoped !== profile) {
          if (reply.success && !reply.scoped) state.older = true
          reply = await own()
        }
        if (reply.error || reply.success === false || !Array.isArray(reply.jobs)) throw Error()
        return reply.jobs.filter((job) => string(job?.job_id) && !taskRunner(job)).map(jobFacts)
      }),
    )

  const readSafe = async (profile: string): Promise<JobRead> => {
    // One Bot that can't answer keeps its last count without hiding the others.
    try {
      return { profile, jobs: await read(profile) }
    } catch {
      return { profile }
    }
  }

  const results = new Map<string, JobRead>()
  const hasDefault = pending.includes('default')
  const firstOther = pending.find((profile) => profile !== 'default')
  let defaultTask: Promise<JobRead> | undefined
  let probeTask: Promise<JobRead> | undefined
  if (hasDefault) {
    defaultTask = readSafe('default')
  }
  if (firstOther && !state.older) {
    if (!state.probing) {
      probeTask = readSafe(firstOther)
      const entry = { profile: firstOther, task: probeTask }
      state.probing = entry
      void probeTask.finally(() => {
        if (state.probing === entry) state.probing = undefined
      })
    } else if (state.probing.profile === firstOther) {
      probeTask = state.probing.task
    }
    const waitProbe = state.probing.task.then(
      () => {},
      () => {},
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      waitProbe,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PROBE_WAIT_MS)
        timer.unref?.()
      }),
    ])
    if (timer) clearTimeout(timer)
  }

  const rest = pending.filter(
    (profile) => !(defaultTask && profile === 'default') && !(probeTask && profile === firstOther),
  )
  const settled = await Promise.all([
    ...(defaultTask ? [defaultTask] : []),
    ...(probeTask ? [probeTask] : []),
    ...rest.map((profile) => readSafe(profile)),
  ])
  for (const item of settled) results.set(item.profile, item)
  return pending.map((profile) => results.get(profile) ?? { profile })
}

const iso = (value: unknown) => {
  const time = typeof value === 'string' ? Date.parse(value) : millis(value)
  return time > 0 && time < 8.64e15 ? new Date(time).toISOString() : undefined
}
export function clawJobFacts(job: Record<string, unknown>): JobFacts {
  const state = record(job.state)
  const running = iso(state.runningAtMs)
  return jobFacts({
    job_id: jobID(job),
    enabled: job.enabled !== false,
    state: job.enabled === false ? 'paused' : 'scheduled',
    next_run_at: iso(state.nextRunAtMs ?? job.nextRunAtMs),
    last_run_at: iso(state.lastRunAtMs ?? job.lastRunAtMs),
    last_status: string(state.lastRunStatus) || string(state.lastStatus) || string(job.lastRunStatus) || null,
    last_error: string(state.lastError) || string(job.lastRunError) || null,
    ...(running ? { latest_run_status: 'running', latest_run_claimed_at: running } : {}),
  })
}
/** OpenClaw keeps one job list for all its agents. */
export async function clawJobs(wire: ClawWire, value: unknown, primary: string): Promise<JobRead[]> {
  const profiles = checkedProfiles(value)
  const jobs = await jobList(async (method, params) => record(await wire.request(method, params, 45000)))
  if (!wire.valid()) throw Error('The gateway changed. Refresh Jobs.')
  const owned = new Map(profiles.map((profile) => [profile, [] as JobFacts[]]))
  for (const job of jobs) if (jobID(job)) owned.get(jobOwner(job, primary))?.push(clawJobFacts(job))
  return [...owned].map(([profile, jobs]) => ({ profile, jobs }))
}
