import { randomUUID } from 'node:crypto'
import type { ClawField } from '../../src/shared/clawTools'
import { at, label, parts, pick, safe, text, textField, type Data, type Values } from './fields'
import { row, type Page, type Screen } from './page'
import { agentOf, keyOf, sessionOf, sessionTitle } from './sessions'
import {
  archived,
  busy,
  checkSessionReply,
  current,
  invalidateSessionIndex,
  pinned,
  revision,
  sessionGroup,
  unread,
  wake,
} from './sessionCatalog'
import { categoryPicker, freshGroups } from './sessionGroups'

export function snoozeChoices(now = new Date()) {
  const next = (hour: number, days: number) => {
    const d = new Date(now)
    d.setDate(d.getDate() + days)
    d.setHours(hour, 0, 0, 0)
    return d.getTime()
  }
  const hour = 3600000
  const evening = next(18, 0)
  const choices: [number, string][] = [
    [now.getTime() + hour, 'In one hour'],
    [now.getTime() + 3 * hour, 'In three hours'],
  ]
  if (evening > now.getTime() + hour) choices.push([evening, 'This evening'])
  choices.push([next(9, 1), 'Tomorrow'])
  if (now.getDay() !== 0) choices.push([next(9, 8 - now.getDay()), 'Next Monday'])
  return choices.map(([ts, name]): [string, string] => [
    String(ts),
    name + ' · ' + new Date(ts).toLocaleString(),
  ])
}
function sameMetadata(d: Data) {
  return JSON.stringify([
    pinned(d),
    archived(d),
    unread(d),
    d.markedUnreadAt,
    wake(d),
    d.label,
    d.customName,
    d.icon,
    d.color,
    sessionGroup(d),
  ])
}
export function sessionEdits(
  p: Page,
  s: Data,
  groups: Data[] | undefined,
  detail: (key: string) => Screen,
  editOptions: { verified?: boolean } = {},
) {
  const key = keyOf(s),
    agent = agentOf(s)
  const title = sessionTitle(s)
  const main = key === p.wire.session || key === 'agent:' + agent + ':main'
  if (busy(p, s) || s.readOnly === true) {
    p.group('Session', [
      row(
        busy(p, s) ? 'Session in progress' : 'Read-only session',
        'Refresh to check whether changes are available.',
      ),
    ])
    return
  }
  const save = (title: string, fields: ClawField[], params: (v: Values) => Data, danger = false) =>
    p.edit(
      title,
      'sessions.patch',
      fields,
      title + ' for ' + sessionTitle(s) + ' on the gateway.',
      async (v) => {
        if (!editOptions.verified) {
          const fresh = await current(p, key, s, true)
          if (sameMetadata(fresh) !== sameMetadata(s))
            throw Error('Session details changed. Reload before editing.')
        }
        const patch = params(v)
        if ('category' in patch && groups) await freshGroups(p, groups)
        const result = await p.call('sessions.patch', { ...revision(s), ...patch }, 'write')
        if (keyOf(result) && keyOf(result) !== key)
          throw Error('The gateway returned another session. Refresh before continuing.')
        invalidateSessionIndex(p, key)
        p.wire.changedSession?.(key, 'metadata')
        return 'Session updated.'
      },
      { grant: 'write', danger },
    )
  const group =
    groups && (groups.length || sessionGroup(s)) ? categoryPicker(groups, sessionGroup(s)) : undefined
  const options = [
    !main && save(pinned(s) ? 'Unpin session' : 'Pin session', [], () => ({ pinned: !pinned(s) })),
    save(unread(s) ? 'Mark as read' : 'Mark as unread', [], () =>
      unread(s) ? { unread: false, expectedMarkedUnreadAt: s.markedUnreadAt ?? null } : { unread: true },
    ),
    !main &&
      save(
        'Rename session',
        [
          {
            ...textField(
              'label',
              'Title',
              label(s, 'customName', 'label'),
              true,
              'Leave blank to use the generated title.',
            ),
            limit: 120,
          },
        ],
        (v) => ({ label: v.label || null }),
      ),
    save(
      'Icon and color',
      [textField('icon', 'Icon', s.icon, true), textField('color', 'Color', s.color, true)],
      (v) => ({ icon: v.icon || null, color: v.color || null }),
    ),
    group && save('Move to group', [group.field], (v) => ({ category: group.value(v) })),
    !main &&
      (wake(s) > Date.now()
        ? save('Wake session', [], () => ({ snoozedUntil: null }))
        : save('Snooze session', [pick('until', 'Wake', snoozeChoices())], (v) => {
            if (Number(v.until) <= Date.now()) throw Error('Choose a future time.')
            return { snoozedUntil: Number(v.until) }
          })),
    !main &&
      save(archived(s) ? 'Restore session' : 'Archive session', [], () => ({ archived: !archived(s) })),
  ]
  if (options.some(Boolean))
    p.group('Organize', [row(title, parts(s.icon, s.color, sessionGroup(s)), ...options)])
  const change = (action: string, method: string, reason: string, danger = false) =>
    p.edit(
      action,
      method,
      [],
      reason + ' ' + title + ' (' + key + ').',
      async () => {
        const fresh = await current(p, key, s, true)
        if (fresh.updatedAt !== s.updatedAt || fresh.messageCount !== s.messageCount)
          throw Error('New activity arrived. Review this session again.')
        const params: Data =
          method === 'sessions.delete'
            ? revision(s)
            : method === 'sessions.reset'
              ? {
                  key,
                  ...(agent ? { agentId: agent } : {}),
                  ...(typeof s.sessionId === 'string' && s.sessionId.trim()
                    ? { expectedSessionId: s.sessionId }
                    : {}),
                }
              : {
                  key,
                  ...(agent ? { agentId: agent } : {}),
                }
        const result = await p.call(method, params, 'admin', 60000)
        if (result.deleted === false || result.reset === false)
          throw Error('The gateway declined this change.')
        if (method === 'sessions.compact' && result.compacted === false) {
          const pending = at(result, 'result', 'details', 'pending') === true
          const reason = safe(text(result.reason), 240)
          return {
            notice: pending
              ? 'Compaction started. Check back shortly.'
              : reason
                ? 'Session was not compacted: ' + reason
                : 'Session was not compacted.',
          }
        }
        const deleted = method === 'sessions.delete'
        invalidateSessionIndex(p, key)
        p.wire.changedSession?.(key, deleted ? 'delete' : 'history')
        return { notice: action + ' completed.', next: deleted ? 'back' : undefined }
      },
      { danger, sensitive: true },
    )
  const idempotencyKey = randomUUID()
  const actions = [
    p.edit(
      'Fork session',
      'sessions.create',
      [],
      'Start a separate session from the last completed turn of ' + title + '.',
      async () => {
        if (!editOptions.verified) await current(p, key, s, true)
        const result = await p.call(
          'sessions.create',
          { parentSessionKey: key, fork: true, forkFrom: 'last-completed', idempotencyKey },
          'write',
        )
        checkSessionReply(result, key, true)
        const next = keyOf(result)
        if (next === key || !sessionOf(next, agent))
          throw Error('The gateway did not identify the fork. Check your session list before retrying.')
        invalidateSessionIndex(p)
        p.wire.changedSession?.(next, 'new', key)
        return { notice: 'Session forked.', next: detail(next) }
      },
      { grant: 'write' },
    ),
    change('Compact session', 'sessions.compact', 'Summarize the earlier context of'),
    change('Reset session', 'sessions.reset', 'Reset the conversation history of', true),
    !main && change('Delete session', 'sessions.delete', 'Permanently remove', true),
  ]
  if (actions.some(Boolean)) p.group('History', [row('Session actions', key, ...actions)])
}
