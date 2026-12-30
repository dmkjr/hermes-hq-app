import type { CronManageResult } from '../vendor/hermes/gateway-contract.generated'
import { millis, record, string } from '../src/shared/identity'
import { jobFacts, type JobFacts, type JobRead } from '../src/shared/jobAttention'
import { taskRunner } from '../src/shared/taskRunner'
import type { ClawWire } from './claw/page'
import { jobID, jobList, jobOwner } from './claw/cron'
import type { Hermes } from './gateway'

const invalid = 'Choose the Bots to check for job problems.'
export function checkedProfiles(value: unknown) {
  if (!Array.isArray(value) || value.length > 500 || value.some((v) => typeof v !== 'string'))
    throw Error(invalid)
  return [...new Set(value as string[])]
}

/** Reads every Bot's jobs over the primary connection, so counting problems never opens a connection per Bot. */
export async function hermesJobs(
  hermes: Pick<Hermes, 'client' | 'profiles'>,
  value: unknown,
): Promise<JobRead[]> {
  const pending = checkedProfiles(value).filter((profile) => hermes.profiles.rows.has(profile))
  const list = { action: 'list', include_disabled: true }
  const results: JobRead[] = []
  let older = false
  async function read(profile: string) {
    const own = () => hermes.client(profile).request<CronManageResult>('cron.manage', list)
    const direct = profile === 'default' || older
    let reply = direct
      ? await own()
      : await hermes.client('default').request<CronManageResult>('cron.manage', { ...list, profile })
    // Older gateways ignore the profile and answer for the primary Bot, so the rest skip that question.
    if (!direct && reply.scoped !== profile) {
      if (reply.success && !reply.scoped) older = true
      reply = await own()
    }
    if (reply.error || reply.success === false || !Array.isArray(reply.jobs)) throw Error()
    return reply.jobs.filter((job) => string(job?.job_id) && !taskRunner(job)).map(jobFacts)
  }
  async function work() {
    for (let profile = pending.shift(); profile; profile = pending.shift()) {
      // One Bot that can't answer keeps its last count without hiding the others.
      try {
        results.push({ profile, jobs: await read(profile) })
      } catch {
        results.push({ profile })
      }
    }
  }
  // Two at a time leaves the shared connection free for chats, and one slow Bot can't hold up all the others.
  await Promise.all([work(), work()])
  return results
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
