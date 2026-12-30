import { approvalFamilies, decisionInfo, decisionRows, prefix } from './decision'
import { isDeepStrictEqual } from 'node:util'
import { record, string } from '../../src/shared/identity'
import {
  at,
  chip,
  count,
  date,
  dated,
  label,
  parts,
  pick,
  rows,
  text,
  textField,
  type Data,
  type Values,
} from './fields'
import { body, row, screen, type Page } from './page'
import { patch, optionalConfig } from './config'

export function policyRules(file: Data, v: Values) {
  const defaults = { ...record(file.defaults) }
  for (const key of ['security', 'ask', 'askFallback', 'autoAllowSkills']) {
    if (v[key] === 'inherit') delete defaults[key]
    else defaults[key] = key === 'autoAllowSkills' ? v[key] === 'on' : v[key]
  }
  return { ...file, version: file.version ?? 1, defaults }
}
async function policy(p: Page, nodeId = '') {
  const get = nodeId ? 'exec.approvals.node.get' : 'exec.approvals.get'
  const set = nodeId ? 'exec.approvals.node.set' : 'exec.approvals.set'
  const target = nodeId ? { nodeId } : {}
  const data = await p.call(get, target, 'admin')
  if (nodeId && data.enabled != null && !data.file) {
    p.group('Host rules', [
      row('Managed on the host Mac', parts(data.defaultAction, count(rows(data.rules).length, 'rule'))),
    ])
    return
  }
  const file = record(data.file),
    defaults = record(file.defaults),
    resolved = record(data.resolvedDefaults)
  const hash = text(data.hash ?? data.baseHash)
  const agent = p.profile,
    agents = record(file.agents),
    entry = record(agents[agent])
  const allowlist = Array.isArray(entry.allowlist) ? entry.allowlist : []
  const mutable = !!hash || data.exists === false
  const agentEdit = (list: unknown[]) => ({
    ...file,
    version: file.version ?? 1,
    agents: { ...agents, [agent]: { ...entry, allowlist: list } },
  })
  async function apply(next: Data) {
    const current = await p.call(get, target, 'admin')
    if (
      !mutable ||
      text(current.hash ?? current.baseHash) !== hash ||
      current.exists !== data.exists ||
      !isDeepStrictEqual(current.file, data.file)
    )
      throw Error('Approval rules changed. Refresh and review them again.')
    await p.call(set, { ...target, file: next, ...(hash ? { baseHash: hash } : {}) }, 'admin')
    return 'Approval rules updated.'
  }
  const choice = (key: string, title: string, options: string[]) =>
    pick(
      key,
      title,
      [['inherit', 'Inherit' + (resolved[key] != null ? ' · ' + say(resolved[key]) : '')], ...options.map((v): [string, string] => [v, say(v)])],
      text(defaults[key]) || 'inherit',
    )
  // Say what each choice does. The gateway keeps its own values.
  const words: Record<string, string> = {
    deny: 'Nothing',
    allowlist: 'Allowed list only',
    full: 'Any command',
    off: 'Never',
    'on-miss': 'When not on the list',
    always: 'Always',
  }
  const say = (v: unknown) => words[text(v)] ?? text(v)
  const security = ['deny', 'allowlist', 'full']
  const rules = [
    choice('security', 'Commands allowed', security),
    choice('ask', 'Ask before running', ['off', 'on-miss', 'always']),
    choice('askFallback', 'If nobody can answer', security),
    pick(
      'autoAllowSkills',
      'Allow skill tools without asking',
      [['inherit', 'Inherit'], ['on', 'On'], ['off', 'Off']],
      defaults.autoAllowSkills == null ? 'inherit' : defaults.autoAllowSkills ? 'on' : 'off',
    ),
  ]
  p.group(nodeId ? 'Node defaults' : 'Gateway defaults', [
    row(
      'Commands',
      mutable
        ? parts(
            resolved.security != null && say(resolved.security),
            resolved.ask != null && 'Asks: ' + say(resolved.ask),
            resolved.askFallback != null && 'If nobody can answer: ' + say(resolved.askFallback),
          ) || 'Uses the gateway’s own defaults.'
        : 'No current revision. Refresh to edit these rules.',
      mutable &&
        p.edit(
          'Edit approval rules',
          set,
          rules,
          'Change execution defaults on ' +
            (nodeId || 'this gateway') +
            '. Full access can allow commands without confirmation.',
          (v) => apply(policyRules(file, v)),
          { sensitive: true },
        ),
    ),
    row(
      'Allowed commands · @' + agent,
      parts(count(allowlist.length, 'command'), entry.security && say(entry.security), entry.ask && 'Asks: ' + say(entry.ask)),
      mutable &&
        p.edit(
          'Add command rule',
          set,
          [textField('pattern', 'Command pattern'), textField('argPattern', 'Argument pattern', '', true)],
          'Allow matching commands for @' + agent + ' on ' + (nodeId || 'this gateway') + '.',
          (v) =>
            apply(
              agentEdit([
                ...allowlist,
                { pattern: v.pattern, ...(v.argPattern ? { argPattern: v.argPattern } : {}) },
              ]),
            ),
          { sensitive: true },
        ),
    ),
    ...allowlist.map((raw, i) => {
      const item = record(raw)
      const command = string(raw) || label(item, 'pattern', 'id')
      return row(
        command,
        parts(item.argPattern, date(item.lastUsedAt)),
        mutable &&
          p.edit(
            'Remove rule',
            set,
            [],
            'Remove this command rule for @' + agent + ' · ' + command,
            () => apply(agentEdit(allowlist.filter((_, index) => index !== i))),
            { danger: true },
          ),
      )
    }),
    ...rows(entry.mcpTools).map((item) =>
      row(label(item, 'tool', 'name'), label(item, 'server', 'serverId')),
    ),
  ])
}
const settle = <T,>(fn: () => Promise<T>) =>
  fn().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
export async function approvals(p: Page) {
  const [, baseRes, nodesRes] = await Promise.all([
    p.part('Approval rules', () => policy(p)),
    settle(() => optionalConfig(p)),
    settle(() => p.optional('node.list')),
  ])
  if (!baseRes.ok) throw baseRes.error
  if (!nodesRes.ok) throw nodesRes.error
  const base = baseRes.value
  const nodes = rows(nodesRes.value?.nodes)
  const options = nodes
    .filter((n) => text(n.nodeId))
    .map((n): [string, string] => [text(n.nodeId), label(n, 'displayName', 'nodeId')])
  const bound = text(at(base?.value, 'tools', 'exec', 'node'))
  if (bound && !options.some(([id]) => id === bound)) options.push([bound, bound])
  p.group('Where commands run', [
    base &&
      row(
        'Default device',
        bound || 'Automatic',
        patch(
          p,
          base,
          'Bind execution node',
          'Run commands on the selected node.',
          [pick('node', 'Execution node', [['auto', 'Automatic'], ...options], bound || 'auto')],
          (v) => ({ tools: { exec: { node: v.node === 'auto' ? null : v.node } } }),
        ),
      ),
    ...nodes
      .filter((n) => text(n.nodeId))
      .map((n) => ({
        ...row(
          label(n, 'displayName', 'nodeId'),
          text(n.platform),
          p.can('exec.approvals.node.get', 'admin') &&
            p.link(
              'Node rules',
              screen(label(n, 'displayName', 'nodeId'), (page) => policy(page, text(n.nodeId))),
            ),
        ),
        status: chip(n.connected ? 'connected' : 'offline'),
      })),
  ])
}

const kinds: Record<string, string> = { exec: 'Command', plugin: 'Plugin', 'system-agent': 'System agent' }
const choices: Record<string, string> = {
  'allow-once': 'Allowed once',
  'allow-always': 'Always allowed',
  deny: 'Denied',
  denied: 'Denied',
}
function history(cursor = '') {
  return screen('Approval history', async (p) => {
    const result = await p.call('approval.history', { limit: 40, ...(cursor ? { cursor } : {}) }, 'approvals')
    const entries = rows(result.items).map((a) => ({
      ...row(
        label(record(a.presentation), 'commandText', 'title') || label(a, 'command', 'title', 'id'),
        parts(kinds[text(a.kind)] ?? a.kind, choices[text(a.decision)] ?? a.decision, a.reason, date(a.resolvedAtMs ?? a.createdAtMs)),
      ),
      status: chip(/^den/.test(text(a.decision)) ? 'Denied' : a.status === 'resolved' ? '' : a.status),
    }))
    const next = string(result.nextCursor)
    p.group('Approval history', [
      ...entries,
      !entries.length && row('No decisions yet'),
      next && next !== cursor
        ? row('Earlier decisions', '', p.link('Show earlier decisions', history(next)))
        : undefined,
    ])
  })
}
const waitingTitle: Record<string, string> = {
  exec: 'Commands waiting',
  plugin: 'Plugin requests waiting',
  'system-agent': 'System agent requests waiting',
}
async function approvalQueue(p: Page, onlyKind?: string) {
  const grant = 'approvals'
  let empty = 0
  const active = approvalFamilies
    .map((kind) => ({ kind, method: prefix(kind) + '.approval.list' }))
    .filter(({ kind, method }) => (!onlyKind || onlyKind === kind) && p.can(method, grant))
  for (const { kind } of active) {
    p.watch(...['requested', 'resolved', 'removed'].map((s) => prefix(kind) + '.approval.' + s))
  }
  const results = await Promise.all(
    active.map(({ method }) =>
      settle(async () => {
        const r = await p.call(method, {}, grant)
        return decisionRows(r) ?? []
      }),
    ),
  )
  for (let i = 0; i < active.length; i++) {
    const { kind } = active[i]
    const res = results[i]
    await p.part('Pending ' + kind, async () => {
      if (!res.ok) throw res.error
      const items = res.value
      if (!items.length) {
        empty++
        return
      }
      p.group(
        waitingTitle[kind],
        items.map((current) => {
          const info = decisionInfo(current, kind)
          // The first line of the request is already the title.
          const said = info.detail.split('\n').filter((line) => line !== info.title)
          const desc = said.join('\n')
          const agent = /^agent:([^:]+):/.exec(info.sid)?.[1]
          const status = info.invalid || info.expired ? 'Unavailable or expired.' : 'Respond in OpenClaw.'
          return {
            ...body(info.title, desc),
            ...(agent && { bot: agent }),
            detail: parts(agent && '@' + agent, dated('Expires', info.expiresAt), status),
            tone: 'wait' as const,
            controlUi: !info.invalid && !info.expired,
          }
        }),
      )
    })
  }
  // A family that could not be read shows its own problem instead.
  if (active.length && empty === active.length) p.group('Waiting for you', [row('Nothing awaiting approval')])
}
export const custodianApprovals = (p: Page) => approvalQueue(p, 'system-agent')
export async function decisions(p: Page) {
  const grant = 'approvals'
  const grantsPromise = settle(() => p.optional('exec.approval.grants.list', { limit: 100 }, grant))
  await approvalQueue(p)
  const grantsRes = await grantsPromise
  await p.part('Standing grants', async () => {
    if (!grantsRes.ok) throw grantsRes.error
    const grants = grantsRes.value
    if (!grants) return
    p.group(
      'Allowed without asking',
      rows(grants.grants).map((g) => {
        // The gateway keeps revoked and expired grants as history.
        const revoked = !!g.revokedAtMs
        const ended = revoked || (typeof g.expiresAtMs === 'number' && g.expiresAtMs <= Date.now())
        return row(
          label(g, 'command', 'grantId'),
          parts(
            g.agentId && '@' + g.agentId,
            g.cwd,
            g.cronJobName,
            revoked ? dated('Revoked', g.revokedAtMs) : dated(ended ? 'Expired' : 'Expires', g.expiresAtMs),
          ),
          !ended &&
            !!g.grantId &&
            p.operation(
              'Revoke grant',
              'exec.approval.grants.revoke',
              [],
              'Revoke the standing grant for ' + label(g, 'command', 'grantId') + '.',
              { grantId: g.grantId },
              { grant, danger: true },
            ),
        )
      }),
    )
  })
  if (p.can('approval.history', grant))
    p.group('Activity', [
      row('Approval history', 'Recent decisions and their sources.', p.link('View decisions', history())),
    ])
}
