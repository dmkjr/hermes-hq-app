import type { ClawSessionRequest, ClawSessionResult } from '../../src/shared/clawSession'
import { checkListed, type ReviewStamp } from '../../src/shared/sessionReview'
import { record } from '../../src/shared/identity'
import type { CanonicalSessionListRow } from '../../vendor/hermes/gateway-contract.generated'
import type { Data, Values } from './fields'
import type { Page, Screen } from './page'
import { keyOf, sessionOf } from './sessions'
import { current, groupId, groupName, invalidateSessionIndex, sessionGroups, wake } from './sessionCatalog'
import { sessionEdits } from './sessionEdits'
import { creationDefaults } from './sessionGroups'

const longest = 366 * 86400000
const refresh = 'This list changed. Refresh Sessions and try again.'

// The Sessions row menu runs the same reviewed edits as Session workspace, one at a time, on a page of its own.
// Everything in `raw` comes from the window, so it is checked here first.
export async function clawSession(
  p: Page,
  raw: ClawSessionRequest,
  listedRow: (row: Data) => CanonicalSessionListRow,
): Promise<ClawSessionResult> {
  const q = record(raw)
  if (q.action === 'info') {
    let partial = false
    const listed = await sessionGroups(p).catch(() => {
      partial = true
      return undefined
    })
    const groups = listed ?? []
    const patch = p.can('sessions.patch', 'write')
    return {
      info: {
        groups: groups.map((g) => ({ id: groupId(g), name: groupName(g) })),
        ...(partial ? { partial } : {}),
        can: {
          snooze: patch,
          move: patch && (!!listed || partial),
          fork: p.can('sessions.create', 'write'),
          compact: p.can('sessions.compact', 'admin'),
          reset: p.can('sessions.reset', 'admin'),
          delete: p.can('sessions.delete', 'admin'),
          create: p.can('sessions.create', 'write'),
        },
      },
    }
  }
  if (q.action === 'create') {
    if (typeof q.group !== 'string') throw Error(refresh)
    const groups = await sessionGroups(p)
    if (!groups?.some((g) => groupId(g) === q.group)) throw Error(refresh)
    const made = await p.call(
      'sessions.create',
      { agentId: p.profile, ...(await creationDefaults(p, groups, q.group)) },
      'write',
    )
    const sid = keyOf(made)
    if (!sessionOf(sid, p.profile))
      throw Error('The gateway did not identify the new chat. Refresh Sessions before trying again.')
    invalidateSessionIndex(p)
    p.wire.changedSession?.(sid, 'new')
    return { sid }
  }
  const sid = q.sid
  if (typeof sid !== 'string' || !sessionOf(sid, p.profile)) throw Error(refresh)
  if (q.action === 'room') {
    const session = await current(p, sid)
    const used = Number(session.totalTokens)
    const limit = Number(session.contextTokens)
    if (!(used > 0 && limit > 0 && Number.isFinite(used + limit))) return {}
    return { room: { used, limit, about: session.totalTokensFresh === false, row: listedRow(session) } }
  }
  let label: string
  const values: Values = {}
  if (q.action === 'snooze') {
    if (q.until === null) label = 'Wake session'
    else {
      const until = Number(q.until)
      if (typeof q.until !== 'number' || !Number.isSafeInteger(until) || until > Date.now() + longest)
        throw Error('Choose a snooze time in the next year.')
      if (until <= Date.now()) throw Error('Choose a future time.')
      label = 'Snooze session'
      values.until = String(until)
    }
  } else if (q.action === 'group') {
    if (q.group !== null && typeof q.group !== 'string') throw Error(refresh)
    label = 'Move to group'
  } else if (q.action === 'fork') label = 'Fork session'
  else if (q.action === 'compact') label = 'Compact session'
  else if (q.action === 'reset') label = 'Reset session'
  else if (q.action === 'delete') label = 'Delete session'
  else throw Error('This action is unavailable.')

  const session = await current(p, sid, undefined, true)
  if (q.action === 'compact' || q.action === 'reset' || q.action === 'delete') {
    const listed = q.listed && record(q.listed)
    // A search row may show an excerpt for its title, so activity alone decides.
    checkListed(listed ? ({ ...listed, title: '' } as ReviewStamp) : undefined, listedRow(session))
  }
  const groups = q.action === 'group' ? await sessionGroups(p) : undefined
  if (q.action === 'group') {
    const target = q.group === null ? undefined : groups?.find((g) => groupId(g) === q.group)
    if (!groups || (q.group !== null && !target)) throw Error(refresh)
    values.category = target ? groupId(target) : '__none__'
  }
  if (q.action === 'snooze' && q.until === null && wake(session) <= Date.now()) return {}
  let opened = ''
  const sensitiveAction = q.action === 'compact' || q.action === 'reset' || q.action === 'delete'
  // Reuse the freshly verified row from line 92 when no approval dialog intervenes
  // so snooze/wake/group/fork avoid a duplicate linear scan inside sessionEdits.
  sessionEdits(
    p,
    session,
    groups,
    (key): Screen => {
      opened = key
      return { title: '', draw() {} }
    },
    { verified: !sensitiveAction },
  )
  const control = [...p.controls.values()].find((c) => c.view.label === label)
  if (control?.op.kind !== 'edit') throw Error('The gateway does not offer this for this chat.')
  const { op } = control
  op.validate?.(values)
  // Compact, Reset and Delete ask for Touch ID, as they do in Session workspace.
  if (typeof op.sensitive === 'function' ? op.sensitive(values) : op.sensitive) await p.host.approve(op.approval)
  const done = await op.complete(values)
  const said = typeof done === 'string' ? done : done.notice
  // Nothing-to-do and still-working answers keep their reason.
  const notice = said === 'Compact session completed.' ? 'Session compacted on OpenClaw.' : said
  return { notice, ...(opened ? { sid: opened } : {}) }
}
