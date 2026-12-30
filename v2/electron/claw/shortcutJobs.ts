import type { ClawJobRequest, ClawJobResult, ClawJobRun } from '../../src/shared/clawTools'
import { cronContext, invalidateJobList, jobID, jobList, jobOwner, jobTitle } from './cron'
import { at, label, rows, safe, text, validKey, type Data } from './fields'
import type { Page } from './page'

const changed = 'This job changed. Open Jobs in HQ and choose it again.'
const access = 'This device can’t run jobs on this OpenClaw gateway. Check administrator access in HQ.'
const unsure = 'HQ couldn’t confirm whether the job started. Check Run History before trying again.'
const refused = 'OpenClaw didn’t confirm a new run. Check Run History before trying again.'
const busy = 'This job is already running.'

/** An agent id is only read from the gateway when some job doesn't name its owner. */
async function owners(p: Page, jobs: Data[]) {
  const fallback = jobs.some((job) => !jobOwner(job, '')) ? text((await p.call('agents.list')).defaultId) : ''
  return (job: Data) => jobOwner(job, fallback)
}
async function choices(p: Page) {
  if (!p.can('cron.list')) return []
  const jobs = await jobList(p.call.bind(p), undefined, cronContext(p))
  const owner = await owners(p, jobs)
  return jobs.flatMap((job) => {
    const id = jobID(job),
      profile = owner(job)
    return validKey(id) && validKey(profile) ? [{ id, profile, name: safe(jobTitle(job), 160) || id }] : []
  })
}
async function runs(p: Page, id: string): Promise<ClawJobRun[]> {
  const answer = await p.call('cron.runs', { scope: 'job', id, limit: 20 }, 'read', 10000)
  const list = answer.entries ?? answer.runs
  if (!Array.isArray(list)) throw Error(changed)
  return rows(list)
    .filter((row) => !row.jobId || row.jobId === id)
    .map((row) => {
      const status = text(row.status) || text(row.lastRunStatus)
      const ms = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
      const ended = ms(row.ts),
        took = ms(row.durationMs)
      const started =
        ms(row.runAtMs) ??
        ms(row.startedAtMs) ??
        (ended !== undefined && took !== undefined ? Math.max(0, ended - took) : 0)
      const runId = text(row.runId) || undefined
      return {
        // One run keeps one identity while its status changes only when the gateway names it.
        key: runId ?? JSON.stringify([ms(row.runAtMs) ?? ended ?? 0, status]),
        runId,
        started,
        active: ['running', 'queued', 'started'].includes(status.toLowerCase()),
        text:
          safe(label(row, 'summary', 'error', 'errorReason'), 64000) ||
          (status ? status[0].toUpperCase() + status.slice(1) : 'Completed'),
      }
    })
}
/** cron.run with force runs once and leaves the schedule alone, also for a paused job. The id alone proves no owner. */
async function run(p: Page, id: string, wait: boolean): Promise<ClawJobResult> {
  const reply = await p.optional('cron.get', { id })
  const job = reply
    ? reply.job && typeof reply.job === 'object'
      ? (reply.job as Data)
      : reply
    : (await jobList(p.call.bind(p), id)).find((row) => jobID(row) === id)
  if (!job || jobID(job) !== id || (await owners(p, [job]))(job) !== p.profile) throw Error(changed)
  if (at(job, 'state', 'runningAtMs')) throw Error(busy)
  if (!p.can('cron.run', 'admin')) throw Error(access)
  // Without an earlier list, only the run id this call returns can say which result is ours.
  const readable = p.can('cron.runs')
  const seen =
    wait && readable
      ? await runs(p, id).then(
          (list) => list.map((row) => row.key),
          () => undefined,
        )
      : undefined
  const started = Date.now()
  let answer: Data
  try {
    answer = await p.call('cron.run', { id, mode: 'force' }, 'admin', wait ? 110000 : 15000)
  } catch (error) {
    // An answer that says no is not the same as no answer.
    throw Error(error instanceof Error && /did not confirm/.test(error.message) ? refused : unsure)
  }
  if (
    (answer.jobId !== undefined && answer.jobId !== id) ||
    answer.ok === false ||
    answer.ran === false ||
    answer.queued === false ||
    !(answer.ran === true || answer.queued === true || answer.ok === true)
  )
    throw Error(refused)
  invalidateJobList(p.wire.scope ?? p.scope ?? p.wire)
  const runId = text(answer.runId) || undefined
  return {
    name: safe(jobTitle(job), 160) || id,
    started,
    runId,
    seen,
    readable: readable && !!(seen || runId),
  }
}

export async function shortcutJob(p: Page, q: ClawJobRequest): Promise<ClawJobResult> {
  if (q.action === 'choices') return { choices: await choices(p) }
  if (typeof q.id !== 'string' || !validKey(q.id)) throw Error(changed)
  if (q.action === 'runs') return { runs: await runs(p, q.id) }
  if (q.action !== 'run') throw Error(changed)
  return run(p, q.id, q.wait === true)
}
