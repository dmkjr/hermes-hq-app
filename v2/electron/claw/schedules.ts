import { isDeepStrictEqual } from 'node:util'
import { record } from '../../src/shared/identity'
import type { ClawField, ClawRow } from '../../src/shared/clawTools'
import { everyRun, jobCount, modelWord, outcome, runHistory, scheduler, schedulerRow, scratchpad, waitsFor } from './cronRuns'
import {
  cronContext,
  editableTarget,
  invalidateJobList,
  modelChoices,
  targetWords,
  type Models,
  delivery,
  deliveryFields,
  destination,
  instructions,
  jobID,
  jobList,
  jobOwner,
  jobTitle,
  scheduleFields,
  scheduleText,
  scheduleWords,
  taskFields,
  timing,
  turnedOff,
} from './cron'
import {
  at,
  chip,
  dated,
  label,
  ours,
  parts,
  pick,
  rows,
  safe,
  strings,
  text,
  toggle,
  validAgentId,
  validKey,
  type Data,
  type Values,
} from './fields'
import { body, row, screen, worded, type Page } from './page'
import { openChat } from './sessions'

const title = (job: Data) => parts(jobTitle(job), job.enabled === false ? 'Paused' : 'Enabled')
function timingSummary(j: Data) {
  return parts(
    scheduleWords(j.schedule),
    at(j, 'schedule', 'tz'),
    j.deleteAfterRun === true ? 'Remove after running' : '',
  )
}
const state = (j: Data) => {
  const d = record(j.state)
  return parts(
    turnedOff(j),
    dated('Next', d.nextRunAtMs),
    dated('Last ran', d.lastRunAtMs),
    d.lastError,
  )
}
// How the job is doing: running now, or how its last run went.
const health = (j: Data): ClawRow['status'] => {
  const d = record(j.state)
  if (d.runningAtMs) return waitsFor(d) ?? chip('running')
  const last = text(d.lastRunStatus || d.lastStatus)
  return outcome(last) === 'ok' ? { label: 'Last run OK', tone: 'good' }
    : outcome(last) === 'error' ? { label: 'Last run failed', tone: 'bad' }
    : chip(last)
}
/** The chat of the run under way, when that run waits for the person. */
const waitingChat = (p: Page, j: Data, agentId: string) => {
  const d = record(j.state)
  return !!waitsFor(d) && openChat(p, { key: d.sessionKey, agentId, title: jobTitle(j) }, 'cron.list')
}
const updated = 'This schedule or its owner changed. Refresh and review the latest job.'
async function load(p: Page, id: string, agentId: string) {
  const data = await p.optional('cron.get', { id })
  const raw = data
    ? record(data.job ?? data)
    : (await jobList(p.call.bind(p), id)).find((j) => jobID(j) === id)
  if (!raw || jobID(raw) !== id) throw Error(updated)
  const fallback = jobOwner(raw, '') ? '' : text((await p.call('agents.list')).defaultId) || 'main'
  if (jobOwner(raw, fallback) !== agentId) throw Error(updated)
  return raw
}
async function fresh(p: Page, job: Data, agentId: string) {
  const current = await load(p, jobID(job), agentId)
  const fields = (j: Data) => [
    j.name,
    j.description,
    j.configRevision,
    j.createdAtMs,
    j.enabled,
    j.deleteAfterRun,
    j.schedule,
    j.sessionTarget,
    j.sessionKey,
    j.wakeMode,
    j.payload,
    j.delivery,
    j.failureAlert,
  ]
  if (!isDeepStrictEqual(fields(current), fields(job))) throw Error(updated)
  return current
}
async function channels(p: Page): Promise<[string, string][]> {
  const d = await p.optional('channels.status', { probe: false }).catch(() => undefined)
  if (!d) return []
  const names = record(d.channelLabels)
  return [
    ...new Set([
      ...strings(d.channelOrder),
      ...Object.keys(record(d.channels)),
      ...Object.keys(record(d.channelAccounts)),
    ]),
  ]
    .filter((id) => validKey(id) && safe(id) === id)
    .map((id) => [id, text(names[id]) || id])
}
const modelList = async (p: Page): Promise<Models> => {
  const data = await p.optional('models.list').catch(() => undefined)
  return data ? modelChoices(data) : []
}
function editable(fields: ClawField[]) {
  return fields.every((field) => !field.initial || field.initial === safe(field.initial, field.limit || 2048))
}
function detail(agentId: string, id: string) {
  return screen('Scheduled job', async (p) => {
    p.watch('cron.changed', 'cron')
    const job = await load(p, id, agentId)
    const payload = record(job.payload),
      d = record(job.delivery)
    const rev = text(job.configRevision)
    const { hq = false } = p.host
    const desc = parts(jobTitle(job), '@' + agentId, timingSummary(job), !hq && destination(d))
    function update(name: string, fields: ClawField[], build: (v: Values) => Data, reason: string) {
      return (
        editable(fields) &&
        p.edit(
          name,
          'cron.update',
          fields,
          reason + ' ' + desc + '.',
          async (v) => {
            await fresh(p, job, agentId)
            const result = await p.call(
              'cron.update',
              { id, patch: build(v), ...(rev ? { expectedConfigRevision: rev } : {}) },
              'admin',
            )
            if (result.updated === false) throw Error(updated)
            invalidateJobList(p.wire.scope ?? p.scope ?? p.wire)
            return 'Schedule updated.'
          },
          {
            validate: (v) => {
              build(v)
            },
            sensitive: true,
          },
        )
      )
    }
    const enabled = job.enabled !== false
    const parameters = scheduleFields(job, false, hq)
    const known =
      ['agentTurn', 'systemEvent'].includes(text(payload.kind)) && editableTarget(job.sessionTarget)
    const offered =
      p.can('cron.update', 'admin') || p.can('cron.add', 'admin')
        ? await offers(p)
        : { channels: [], models: [] }
    const task = taskFields(job, offered.models, hq)
    const destinations = deliveryFields(job, offered.channels)
    const safeTime =
      !!scheduleText(job.schedule) &&
      ['at', 'cron', 'every'].includes(text(at(job, 'schedule', 'kind'))) &&
      ['now', 'next-heartbeat'].includes(text(job.wakeMode))
    p.group('Schedule', [
      row(
        title(job),
        parts('@' + agentId, timingSummary(job), state(job)),
        update(
          enabled ? 'Pause job' : 'Resume job',
          [],
          () => ({ enabled: !enabled }),
          enabled ? 'Pause automatic runs of' : 'Resume automatic runs of',
        ),
        waitingChat(p, job, agentId),
        p.can('cron.runs') &&
          p.link(
            'Run history',
            runHistory(agentId, async (page) => {
              const latest = await load(page, id, agentId)
              return { job: latest, name: jobTitle(latest), detail: state(latest) }
            }),
          ),
        safeTime &&
          update('Edit schedule', parameters, (v) => timing(v, job), 'Replace the timing and options for'),
      ),
      !!text(job.description) && body('Description', text(job.description)),
      body(
        parts(
          'Instructions',
          targetWords(job.sessionTarget, hq),
          (hq && offered.models.find(([id]) => id === payload.model)?.[1]) || modelWord(p, payload.model),
          payload.thinking,
        ),
        label(payload, 'message', 'text') || 'Managed by the gateway',
        known &&
          update(
            'Edit instructions',
            task,
            (v) => {
              if (v.target === 'main' && d.mode && d.mode !== 'none')
                throw Error('Disable external delivery before switching to the main conversation.')
              return instructions(v, job)
            },
            'Change what runs for',
          ),
      ),
      !known && row('Gateway-managed action', 'Edit this type of action on the gateway.'),
      !hq && row(
        'Delivery',
        destination(d),
        job.sessionTarget !== 'main' &&
          known &&
          update(
            'Edit delivery',
            destinations,
            (v) => ({ delivery: delivery(v, d) }),
            'Change where future output is delivered for',
          ),
      ),
      (!safeTime || !editable(parameters) || (known && !editable(task))) &&
        row(
          'Some fields need the gateway editor',
          'Protected values and custom schedules cannot be replaced here.',
        ),
    ])
    p.group('Advanced', [
      scheduleWords(job.schedule) !== scheduleText(job.schedule) &&
        row('Schedule code', parts(scheduleText(job.schedule), at(job, 'schedule', 'tz'))),
      !hq && !!text(payload.kind) && row('Action type', text(payload.kind)),
      !hq && row('Job ID', id),
    ])
    p.group('Actions', [
      p.can('cron.scratch.get') &&
        ours(
          row(
            'Job scratchpad',
            'Shared notes kept across runs of this job.',
            p.link('Job scratchpad', scratchpad(id, jobTitle(job))),
          ),
        ),
      known &&
        safeTime &&
        ours(
          row(
            'Copy this job',
            'Starts a new job with the same settings.',
            create(p, 'Clone job', agentId, offered, {
              ...job,
              name: jobTitle(job) + ' (Copy)',
            }),
          ),
        ),
      p.can('cron.run', 'admin') &&
        row(
          'Manual run',
          parts(jobTitle(job), !hq && destination(d)),
          p.edit(
            'Run now',
            'cron.run',
            [],
            hq
              ? 'Run this job once, even when paused. It can use your plan or cost money.'
              : 'Run this job once, even when paused. It may send output or incur charges. ' + desc + '.',
            async () => {
              const current = await fresh(p, job, agentId)
              if (at(current, 'state', 'runningAtMs')) throw Error('This job is already running.')
              const result = await p.call('cron.run', { id, mode: 'force' }, 'admin', 60000)
              if (result.ran === false || result.queued === false)
                throw Error('The gateway did not start a new run. Check run history before retrying.')
              invalidateJobList(p.wire.scope ?? p.scope ?? p.wire)
              return 'Run requested. Check run history for the result.'
            },
            { sensitive: true, ...(hq && { summarize: () => [['Job name', jobTitle(job)]] }) },
          ),
        ),
      p.can('cron.remove', 'admin') &&
        row(
          'Remove schedule',
          'Stops this job for good.',
          p.edit(
            'Delete job',
            'cron.remove',
            [],
            'Permanently remove this scheduled job. ' + desc + '.',
            async () => {
              await fresh(p, job, agentId)
              const result = await p.call('cron.remove', { id }, 'admin')
              if (result.removed === false) throw Error(updated)
              invalidateJobList(p.wire.scope ?? p.scope ?? p.wire)
              return { notice: 'Scheduled job removed.', next: 'back' }
            },
            { danger: true },
          ),
        ),
    ])
  })
}
function build(v: Values, agentId: string, from: Data = {}) {
  const start = record(from.delivery)
  // A webhook address stays in main. A copy uses it without showing it.
  const webhook = v.mode === 'webhook' && !v.to && start.mode === 'webhook' ? text(start.to) : ''
  const dest = delivery(webhook ? { ...v, to: webhook } : v, undefined, start)
  if (dest.mode !== 'none' && v.target === 'main')
    throw Error('Choose an isolated conversation for external delivery.')
  return { agentId, ...timing(v), ...instructions(v), delivery: dest, enabled: v.enabled === 'true' }
}
type Offers = { channels: [string, string][]; models: Models; agents?: [string, string][] }
const offers = async (p: Page): Promise<Offers> => {
  const [names, models] = await Promise.all([channels(p), modelList(p)])
  return { channels: names, models }
}
// New job and Clone job are one form. A clone starts from the saved job.
function create(p: Page, title: string, agentId: string, offered: Offers, from: Data = {}) {
  const { hq = false } = p.host
  const fields = [
    ...(offered.agents ? [pick('agent', 'Bot', offered.agents, agentId)] : []),
    ...scheduleFields(from, true, hq),
    ...taskFields(from, offered.models, hq),
    ...(hq ? [] : deliveryFields(from, offered.channels, true)),
    toggle('enabled', 'Enable this job', true),
    toggle('now', 'Run once now', false, 'Runs it as soon as it’s created, so you can check the result.'),
  ]
  if (!editable(fields)) return
  const owner = (v: Values) => v.agent || agentId
  return p.edit(
    title,
    'cron.add',
    fields,
    hq
      ? 'Enabled jobs run by themselves while HQ is open. Each run can use your plan or cost money.'
      : 'Create a schedule for ' +
        (offered.agents ? 'the chosen Bot' : '@' + agentId) +
        '. Enabled jobs run automatically and can incur charges or deliver output to the selected destination.',
    async (v) => {
      if (p.can('agents.list') && !rows((await p.call('agents.list')).agents).some((a) => a.id === owner(v)))
        throw Error(updated)
      const result = await p.call('cron.add', build(v, owner(v), from), 'admin')
      if (result.created === false) throw Error('The gateway did not create a scheduled job.')
      invalidateJobList(p.wire.scope ?? p.scope ?? p.wire)
      if (v.now !== 'true') return 'Scheduled job created.'
      const id = jobID(record(result.job ?? result))
      try {
        if (!id) throw Error('The gateway did not name the new job.')
        const run = await p.call('cron.run', { id, mode: 'force' }, 'admin', 60000)
        if (run.ran === false || run.queued === false) throw Error('The gateway did not start it.')
        return 'Scheduled job created. Its first run has started.'
      } catch (e) {
        return (
          'Scheduled job created, but its first run did not start. ' + (e instanceof Error ? e.message : '')
        )
      }
    },
    {
      sensitive: true,
      validate: (v) => {
        build(v, owner(v), from)
      },
    },
  )
}
function groups(p: Page, list: Data[], owner: (j: Data) => string, named = false) {
  for (const enabled of [true, false]) {
    p.group(
      enabled ? 'Enabled' : 'Paused',
      list
        .filter((j) => (j.enabled !== false) === enabled)
        .map((j) => ({
          ...row(
            jobTitle(j),
            parts(named ? '@' + owner(j) : '', timingSummary(j), state(j)),
            validKey(jobID(j)) && p.link('Open job', detail(owner(j), jobID(j))),
            waitingChat(p, j, owner(j)),
          ),
          ...(named && { bot: owner(j) }),
          status: health(j),
        })),
      true,
    )
  }
}
// Every Bot's jobs together, as the iPhone lists them.
function everyJob(agentId: string) {
  return screen('All jobs', async (p) => {
    p.watch('cron.changed', 'cron')
    const canAdd = p.can('cron.add', 'admin')
    const [list, agents, offered] = await Promise.all([
      jobList(p.call.bind(p), undefined, cronContext(p)),
      p.optional('agents.list'),
      canAdd ? offers(p) : { channels: [], models: [] },
    ])
    const bots = rows(agents?.agents)
      .filter((a) => validAgentId(a.id))
      .map((a): [string, string] => [text(a.id), label(record(a.identity), 'name') || label(a, 'name', 'id')])
    p.group('Scheduled jobs', [
      ours(
        worded(
          'All Bots',
          [jobCount(list.length)],
          canAdd && create(p, 'New job', agentId, bots.length > 1 ? { ...offered, agents: bots } : offered),
        ),
      ),
    ])
    const fallback = text(agents?.defaultId) || 'main'
    groups(p, list, (j) => jobOwner(j, fallback), true)
  })
}
export async function schedules(p: Page, agentId = p.profile) {
  p.watch('cron.changed', 'cron')
  const canAdd = p.can('cron.add', 'admin')
  const [list, agents, offered, status] = await Promise.all([
    jobList(p.call.bind(p), undefined, cronContext(p)),
    p.optional('agents.list'),
    canAdd ? offers(p) : { channels: [], models: [] },
    scheduler(p),
  ])
  const fallback = text(agents?.defaultId) || 'main'
  const current = list.filter((j) => jobOwner(j, fallback) === agentId)
  const others = list.length - current.length
  p.group('Scheduled jobs', [
    { ...worded(
      '@' + agentId,
      [jobCount(current.length), ['Run history stays separate from ordinary chats.']],
      canAdd && create(p, 'New job', agentId, offered),
    ), bot: agentId },
    others > 0 && ours({ ...worded('All Bots', [jobCount(list.length)], p.link('All jobs', everyJob(agentId))) }),
    (!!status || p.can('cron.runs')) &&
      schedulerRow(
        'Scheduler status and all runs',
        status,
        p.can('cron.runs') && p.link('All runs', everyRun(agentId)),
      ),
    !!p.host.hq && ours(row('Jobs run while HQ is open.')),
  ], true)
  groups(p, current, (j) => jobOwner(j, fallback))
}
