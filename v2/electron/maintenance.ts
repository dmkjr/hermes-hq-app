import { createHash } from 'node:crypto'
import { record, string } from '../src/shared/identity'
import { maskSecrets } from '../src/shared/maskSecrets'
import { updateCommits, type UpdateReceipt, type UpdateStatus } from '../src/shared/hermesUpdate'
import { GatewayHttpError, type GatewayHttp } from './gatewayHttp'
const routes = {
  'gateway-restart': '/api/gateway/restart',
  'hermes-update': '/api/hermes/update',
  doctor: '/api/ops/doctor',
  'security-audit': '/api/ops/security-audit',
  backup: '/api/ops/backup',
}
export type Operation = keyof typeof routes
const clean = (x: unknown) => maskSecrets(string(x).slice(0, 500))
const list = (x: unknown) => (Array.isArray(x) ? x.slice(0, 800).map(record) : [])
const count = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined)
export { usage } from './gatewayUsage'
// Hermes 1.1 checks saved chats before it changes anything.
const stops: Record<string, string> = {
  incompatible_saved_state:
    'Hermes was not updated. The new version cannot read some of your saved chats, so nothing was changed.',
  state_compat_unverified:
    'Hermes was not updated. It could not check your saved chats, so nothing was changed.',
}
const stopped = (full: unknown) => {
  const name = string(record(full).stop_class)
  return Object.hasOwn(stops, name) ? stops[name] : ''
}
function receipt(value: unknown, full: unknown = value) {
  const v = record(value),
    action = record(v.user_action)
  return {
    outcome: clean(v.outcome),
    stop: stopped(full),
    version: clean(v.post_version) || clean(record(v.post_update).version),
    followup: [...list(v.followups), action]
      .map((r) => [clean(r.step), clean(r.reason)].filter(Boolean).join(' · '))
      .filter(Boolean),
  }
}
export type UpdateChannel = 'stable' | 'canary' | 'main'
const channel = (name: unknown): UpdateChannel | undefined =>
  name === 'stable' || name === 'canary' || name === 'main' ? name : undefined

// Keep raw routes, session keys, worker IDs and changing elapsed times out of
// the UI. A reviewed force request must still describe precisely this work.
function activity(reply: Record<string, unknown>) {
  if (!Array.isArray(reply.active_work)) return undefined
  const rows = reply.active_work
  const total = Math.max(count(reply.count) ?? 0, rows.length)
  const work = rows
    .slice(0, 100)
    .map((value) => {
      const row = record(value)
      const label =
        typeof value === 'string'
          ? clean(value)
          : clean(row.label) || clean(row.title) || clean(row.kind) || 'Active work'
      const profile = clean(row.profile)
      const detail = row.waiting_for_user === true ? 'Waiting for an answer' : clean(row.current_tool)
      const id = string(row.work_id) || string(row.id) || string(row.job_id) || string(row.session_id)
      const identity = JSON.stringify([id, row.profile, row.kind, row.pid, row.job_id, row.session_id])
      return { id, identity, label: [profile && '@' + profile, label, detail].filter(Boolean).join(' · ') }
    })
    .sort((a, b) => a.identity.localeCompare(b.identity))
  const identifiable =
    work.length === total &&
    work.every((row) => !!row.id) &&
    new Set(work.map((row) => row.identity)).size === total
  return {
    count: total,
    labels: work.map((row) => row.label),
    revision: identifiable ? createHash('sha256').update(JSON.stringify(work)).digest('hex') : undefined,
  }
}
export async function updateActivity(http: GatewayHttp) {
  try {
    return activity(
      await http({ profile: 'default', path: '/api/hermes/update/active-work', timeout: 15000 }),
    )
  } catch (error) {
    if (error instanceof GatewayHttpError && [404, 405].includes(error.status)) return undefined
    throw error
  }
}

export async function checkUpdate(http: GatewayHttp, force = false, summary = false) {
  const check = await http({
    profile: 'default',
    path: '/api/hermes/update/check',
    timeout: 45000,
    query: force ? { force: 'true' } : undefined,
  })
  const available =
    check.update_available === true ||
    (check.update_available === undefined && typeof check.behind === 'number' && check.behind !== 0)
  // The menu needs only the version check. Opening the review fetches
  // active work separately. A temporary failure must not hide an update
  // or be interpreted as the gateway reporting that nothing is running.
  let work: Awaited<ReturnType<typeof updateActivity>>
  const offered = available && check.can_apply === true && !summary
  let activityFailed = false
  if (offered) {
    try {
      work = await updateActivity(http)
    } catch {
      activityFailed = true
    }
  }
  return {
    available,
    known: typeof check.update_available === 'boolean' || typeof check.behind === 'number',
    canApply: offered && !activityFailed,
    /** Hermes can update itself, but the list of active work could not be read. */
    ...(activityFailed ? { offered: true } : {}),
    version: clean(check.current_version),
    target: clean(check.source_version),
    channel: channel(check.channel),
    selectable: check.channel_selectable === true && check.install_method === 'git',
    rollback: clean(check.rollback_to),
    method: clean(check.install_method),
    // What to run on the gateway computer when Hermes can't update itself there.
    command: clean(check.update_command),
    commits: updateCommits(check.commits, clean),
    work,
    message: activityFailed ? activityUnknown : clean(check.message),
  }
}
export async function lastUpdate(http: GatewayHttp) {
  try {
    const reply = await http({ profile: 'default', path: '/api/hermes/update/receipt' })
    return receipt(reply.summary, reply.receipt)
  } catch (error) {
    if (error instanceof GatewayHttpError && error.status === 404) return receipt(undefined)
    throw error
  }
}

/** The version the gateway runs now. Nothing when it doesn't say. */
export async function hermesVersion(http: GatewayHttp) {
  return clean((await http({ profile: 'default', path: '/api/status', timeout: 10000 })).version) || undefined
}
function updateReceipt(value: unknown, full: unknown = value): UpdateReceipt | undefined {
  const v = record(value)
  if (!Object.keys(v).length) return
  const text = (x: unknown) => clean(x) || undefined
  const action = record(v.user_action)
  const next = list(v.followups).find((row) => clean(row.step))
  return {
    outcome: clean(v.outcome).toLowerCase(),
    preSha: text(v.pre_sha) ?? text(record(v.pre_update).sha),
    postSha: text(v.post_sha) ?? text(record(v.post_update).sha),
    version: text(v.post_version) ?? text(record(v.post_update).version),
    ...(stopped(full) && { stop: stopped(full) }),
    owed:
      text(action.reason) ??
      text(action.step) ??
      text(v.user_action) ??
      (next && (text(next.reason) ?? text(next.step))),
  }
}
/** The last update's receipt. One from an earlier run, or one that contradicts how this run ended, is not its result. */
export async function readReceipt(http: GatewayHttp, run?: { actionId?: string; code?: number }) {
  const answer = await http({ profile: 'default', path: '/api/hermes/update/receipt', timeout: 10000 })
  const raw = Object.keys(record(answer.summary)).length ? answer.summary : answer.receipt
  // The summary leaves out why a run stopped, and the full receipt is shared by every run.
  const full = record(answer.receipt)
  const mine = !run?.actionId || actionId(full.action_id) === run.actionId
  const receipt = updateReceipt(raw, mine ? full : undefined)
  const id = actionId(record(raw).action_id)
  if (run?.actionId && id && id !== run.actionId) return
  if (run?.code && receipt && !/^(failed|interrupted|refused)$/.test(receipt.outcome)) return
  return receipt
}
/** One answer about a running update, with its whole log. `lost`: the gateway answers, but not about this run. */
export async function updateStatus(http: GatewayHttp, run: Pick<Run, 'pid' | 'actionId'>) {
  const expected = actionId(run.actionId)
  const r = await http({
    profile: 'default',
    path: '/api/actions/hermes-update/status',
    query: { lines: '2000', ...(expected ? { action_id: expected } : {}) },
    timeout: 10000,
  })
  const id = actionId(r.action_id)
  const lines: string[] = Array.isArray(r.lines) ? r.lines.filter((v) => typeof v === 'string') : []
  const begin = lines.findLastIndex((line) => line.startsWith('=== hermes-update started '))
  const running = r.running === true
  const active = running && r.cancelling !== true && r.cancelled !== true
  const waiting = active && r.waiting_for_idle === true
  const work = activity(r)
  const receipt = record(r.receipt)
  const mine = !id || receipt.action_id === undefined || actionId(receipt.action_id) === id
  const status: UpdateStatus = {
    running,
    code: typeof r.exit_code === 'number' ? r.exit_code : undefined,
    lines: maskSecrets(
      lines
        .slice(Math.max(0, begin))
        .map((line) => line.slice(0, 500))
        .join('\n'),
    )
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => line.slice(0, 500)),
    receipt: mine ? updateReceipt(r.receipt) : undefined,
    waiting,
    remaining: waiting ? count(r.wait_remaining_s) : undefined,
    canCancel: !!id && active && r.can_cancel === true,
    cancelling: r.cancelling === true,
    cancelled: r.cancelled === true,
  }
  return {
    status,
    id,
    pid: processId(r.pid),
    work,
    canForce: !!id && waiting && !!work?.count && !!work.revision,
    lost: expected ? id !== expected : !!run.pid && processId(r.pid) !== run.pid,
  }
}
// The status summary leaves out why a run stopped. The full receipt says it, but is shared by every run.
export async function stopReason(http: GatewayHttp, id: string) {
  try {
    const { receipt: full } = await http({
      profile: 'default',
      path: '/api/hermes/update/receipt',
      timeout: 10000,
    })
    return actionId(record(full).action_id) === id ? stopped(full) : ''
  } catch {
    return ''
  }
}
export type Job = { profile: string; operation: Operation }
export type Run = Job & { pid?: number; actionId?: string }
const processId = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined)
const actionId = (v: unknown) => (typeof v === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(v) ? v : undefined)
function owner({ profile, operation }: Job) {
  if (typeof operation !== 'string' || !Object.hasOwn(routes, operation))
    throw Error('Choose a maintenance operation.')
  return operation === 'hermes-update' ? 'default' : profile
}
/** Hermes answered, and won't update itself there. `command` is what to run instead. */
export class UpdateRefusal extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly command: string,
  ) {
    super(message)
  }
}
const activityUnknown = 'Could not check active work. Refresh before updating.'
type Check = Awaited<ReturnType<typeof checkUpdate>>
/** An update can be offered without the list of active work. Hermes waits for that work either way. */
export const canOffer = (check: Check) =>
  check.canApply || (check.available && check.message === activityUnknown)
const sameUpdate = (check: Check, review?: string) => {
  const facts = (c: Check) => JSON.stringify([c.version, c.target, c.rollback, c.channel, c.method])
  try {
    return canOffer(check) && facts(JSON.parse(review ?? '') as Check) === facts(check)
  } catch {
    return false
  }
}
/** `anyWork`: Hermes waits for Bots, so work that came or went since the review doesn't change what was approved. */
export async function runMaintenance(http: GatewayHttp, q: Job & { review?: string }, anyWork = false) {
  const profile = owner(q)
  if (q.operation === 'hermes-update') {
    const check = await checkUpdate(http, true)
    if (anyWork ? !sameUpdate(check, q.review) : !check.canApply || JSON.stringify(check) !== q.review)
      throw Error('The available update changed. Review it again.')
  }
  const r = await http({
    profile,
    path: routes[q.operation],
    method: 'POST',
    body: q.operation === 'doctor' || q.operation === 'backup' ? {} : undefined,
    timeout: 30000,
  })
  if (r.ok === false && q.operation === 'hermes-update')
    throw new UpdateRefusal(
      clean(r.message) || clean(r.error) || 'The gateway declined this request.',
      string(r.error).slice(0, 80),
      clean(r.update_command),
    )
  if (r.ok === false) throw Error(clean(r.message) || 'The gateway declined this request.')
  if (r.name !== q.operation && !(r.name === undefined && r.ok === true))
    throw Error('The gateway did not confirm the operation. Check its status before retrying.')
  return { profile, operation: q.operation, pid: processId(r.pid), actionId: actionId(r.action_id) }
}
export async function operationStatus(http: GatewayHttp, q: Run) {
  const profile = owner(q)
  const update = q.operation === 'hermes-update'
  const expected = update ? actionId(q.actionId) : undefined
  if (update && q.actionId !== undefined && !expected) throw Error('Choose a valid update run.')
  const unavailable = (reason: string, lost = false) => ({
    lost,
    running: false,
    code: undefined,
    receipt: receipt(undefined),
    lines: [] as string[],
    reason,
    update: undefined,
  })
  let r
  try {
    r = await http({
      profile,
      path: '/api/actions/' + q.operation + '/status',
      query: { lines: '2000', ...(expected ? { action_id: expected } : {}) },
      timeout: 10000,
    })
  } catch (error) {
    if (error instanceof GatewayHttpError && [404, 405].includes(error.status))
      return unavailable('This gateway does not report progress for this operation.')
    throw error
  }
  if (r.name !== undefined && r.name !== q.operation) throw Error('This status belongs to another operation.')
  // Hermes reuses each action's log and PID slot across profiles. Never
  // present a later request's result as confirmation of the one we started.
  if (expected ? actionId(r.action_id) !== expected : q.pid && processId(r.pid) !== q.pid)
    return unavailable('The gateway no longer identifies this run. Check its status on the host.', true)
  const code = typeof r.exit_code === 'number' ? r.exit_code : undefined
  const lines: string[] = Array.isArray(r.lines) ? r.lines.filter((v) => typeof v === 'string') : []
  const begin = lines.findLastIndex((line) => line.startsWith('=== ' + q.operation + ' started '))
  const id = update ? actionId(r.action_id) : undefined
  const active = r.running === true && r.cancelling !== true && r.cancelled !== true
  const waiting = active && r.waiting_for_idle === true
  const work = update ? activity(r) : undefined
  const result = receipt(
    update && id && record(r.receipt).action_id !== undefined && actionId(record(r.receipt).action_id) !== id
      ? undefined
      : r.receipt,
  )
  if (update && id && r.running !== true && r.cancelled !== true && code !== 0 && !result.stop)
    result.stop = await stopReason(http, id)
  return {
    lost: false,
    running: r.running === true,
    update: update
      ? {
          id,
          waiting,
          work,
          remaining: waiting ? count(r.wait_remaining_s) : undefined,
          cancelling: r.cancelling === true,
          cancelled: r.cancelled === true,
          canCancel: !!id && active && r.can_cancel === true,
          canForce: !!id && waiting && !!work?.count && !!work.revision,
        }
      : undefined,
    code,
    reason: '',
    receipt: result,
    lines: maskSecrets(
      lines
        .slice(Math.max(0, begin))
        .slice(-2000)
        .map((line) => line.slice(0, 500))
        .join('\n'),
    )
      .split('\n')
      .filter(Boolean)
      .slice(-2000)
      .map((line) => line.slice(0, 500)),
  }
}

export type UpdateChange =
  | { action: 'channel'; channel: UpdateChannel; review: string }
  | { action: 'cancel'; actionId: string }
  | { action: 'force'; actionId: string; revision: string }

const changing = new WeakSet<GatewayHttp>()
export async function changeUpdate(http: GatewayHttp, q: UpdateChange) {
  if (changing.has(http)) throw Error('Wait for the current update request to finish.')
  changing.add(http)
  try {
    return await applyUpdateChange(http, q)
  } finally {
    changing.delete(http)
  }
}

async function applyUpdateChange(http: GatewayHttp, q: UpdateChange) {
  const profile = 'default'
  if (q.action === 'channel') {
    const requested = channel(q.channel)
    if (!requested) throw Error('Choose a Hermes update channel.')
    const review = await checkUpdate(http, true)
    if (!review.selectable || review.channel === requested || JSON.stringify(review) !== q.review)
      throw Error('The update channel changed. Review it again.')
    const reply = await http({
      profile,
      path: '/api/hermes/update/channel',
      method: 'POST',
      body: { channel: requested },
      timeout: 45000,
    })
    if (reply.ok === false || channel(reply.channel) !== requested)
      throw Error('The gateway did not confirm the channel. Refresh before trying again.')
    return { action: 'channel' as const }
  }
  const id = actionId(q.actionId)
  if (!id || (q.action !== 'cancel' && q.action !== 'force')) throw Error('Choose a valid update run.')
  const status = await operationStatus(http, { profile, operation: 'hermes-update', actionId: id })
  const state = status.update
  if (!state || state.id !== id || !status.running)
    throw Error('This update is no longer active. Check its status again.')
  if (q.action === 'cancel') {
    if (!state.canCancel) throw Error('This update can no longer be cancelled safely.')
    const reply = await http({
      profile,
      path: '/api/hermes/update/cancel',
      method: 'POST',
      body: { action_id: id },
      timeout: 30000,
    })
    if (
      reply.ok !== true ||
      reply.cancelled !== true ||
      (reply.action_id !== undefined && actionId(reply.action_id) !== id)
    )
      throw Error('Cancellation was not confirmed. Check the update status.')
    return { action: 'cancel' as const, pending: reply.pending_exit === true }
  }
  if (!state.canForce || !q.revision || q.revision !== state.work?.revision)
    throw Error('The active work changed. Review it again.')
  // This is never the initial update request. A capable gateway refuses
  // escalation after the named run stops waiting or is replaced.
  const reply = await http({
    profile,
    path: '/api/hermes/update',
    method: 'POST',
    body: { action_id: id, escalate: true, force: true },
    timeout: 30000,
  })
  if (
    reply.ok !== true ||
    reply.forced !== true ||
    actionId(reply.action_id) !== id ||
    reply.name !== 'hermes-update'
  )
    throw Error('The gateway did not confirm stopping the work. Check update status.')
  return { action: 'force' as const }
}
