import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { remoteKanban } from '../electron/remoteKanban'
import type { GatewayHttp } from '../electron/gatewayHttp'
import type { TaskInfo } from '../src/shared/agent'
import { cardPull, factory, factoryLines } from '../src/shared/factory'

const now = 1_800_000_000_000
const ago = (seconds: number) => now / 1000 - seconds
const day = 86_400
const card = (id: string, status: string, more: Partial<TaskInfo> = {}): TaskInfo => ({
  id, status, title: id, body: '', result: '', priority: 0, assignee: 'ivy', ...more,
})
const ids = (rows: TaskInfo[]) => rows.map((row) => row.id)

test('every card has one place, and only cards a person must act on need you', () => {
  const view = factory([
    card('idea', 'triage'), card('later', 'todo'), card('timed', 'scheduled'),
    card('next', 'ready'), card('active', 'running'), card('proof', 'review'),
    card('ask', 'blocked', { blockKind: 'needs_input' }), card('unsaid', 'blocked'),
    card('waits', 'blocked', { blockKind: 'dependency' }), card('retry', 'blocked', { blockKind: 'transient' }),
    card('nobody', 'ready', { assignee: null }), card('new', 'some_new_stage'), card('gone', 'archived'),
  ], '', now)
  assert.deepEqual(ids(view.needs), ['ask', 'unsaid', 'nobody', 'new'])
  assert.deepEqual(ids(view.stages.find), ['idea', 'later', 'timed', 'waits'])
  assert.deepEqual(ids(view.stages.build), ['active', 'next', 'retry'])
  assert.deepEqual(ids(view.stages.check), ['proof'])
  assert.equal(view.working, 1)
  // A default Bot will take the unassigned card.
  assert.deepEqual(ids(factory([card('nobody', 'ready', { assignee: null })], 'otto', now).needs), [])
})

test('finished work covers seven days and never guesses a missing time', () => {
  const view = factory([
    card('old', 'done', { createdAt: ago(9 * day), completedAt: ago(8 * day) }),
    card('slow', 'done', { createdAt: ago(3 * day), completedAt: ago(day) }),
    card('quick', 'done', { createdAt: ago(4 * 3600), completedAt: ago(2 * 3600) }),
    card('unknown', 'done'),
  ], undefined, now)
  assert.deepEqual(ids(view.stages.ship), ['quick', 'slow'])
  assert.deepEqual([view.finished, view.before, view.earlier], [2, 1, 2])
  assert.equal(view.pace, (2 * 3600 + 2 * day) / 2)
  assert.equal(factory([card('unknown', 'done')], undefined, now).pace, undefined)
})

test('a card shows a quiet worker, repeated failures and its pull request without claiming a merge', () => {
  const pull = cardPull('https://github.com/sample/print/pull/42')
  assert.deepEqual(pull, { url: 'https://github.com/sample/print/pull/42', number: 42 })
  for (const other of [undefined, null, 7, 'local-only', 'sample/print', 'https://github.com/sample/print/pull/0',
    'https://github.com/sample/print/pull/42/files', 'https://example.com/sample/print/pull/42',
    'http://github.com/sample/print/pull/42', 'https://github.com/sample/print/pull/42\n'])
    assert.equal(cardPull(other), undefined)
  const said = (more: Partial<TaskInfo>, status = 'running') =>
    factoryLines(card('a', status, more), undefined, now).map((line) => line.text)
  assert.deepEqual(said({ startedAt: ago(3600), heartbeatAt: ago(60) }), ['Running 1 hr'])
  assert.deepEqual(said({ startedAt: ago(3600), heartbeatAt: ago(1200), failures: 2 }),
    ['Running 1 hr', 'No activity for 20 min', 'Last 2 runs failed'])
  assert.deepEqual(said({ limited: true }, 'ready'), ['Model credits or limit reached'])
  assert.deepEqual(said({ pull }, 'review'), ['Pull request #42'])
  assert.deepEqual(said({ pull, heartbeatAt: ago(day) }, 'done'), ['Pull request #42 · Checks passed'])
})

const row = {
  id: 'c1', title: 'Fold', status: 'running', created_at: 10, completed_at: null, consecutive_failures: 2,
  last_heartbeat_at: 40, completion_contract: 'https://github.com/sample/print/pull/42',
}
const limit = 'pid 7 exited rate-limited (quota wall) — requeued without counting a failure'
const expected = {
  createdAt: 10, failures: 2, heartbeatAt: 40,
  pull: { url: 'https://github.com/sample/print/pull/42', number: 42 },
}

test('a gateway board and an open card carry the same progress', async () => {
  const http: GatewayHttp = async ({ path }) => {
    if (path.endsWith('/orchestration')) return {}
    if (path.endsWith('/boards')) return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] }
    if (path.endsWith('/board')) return { columns: [{ name: 'running', tasks: [row, { id: 'c2', title: 'Plain', status: 'todo', last_failure_error: limit },
      { id: 'c3', title: 'Stalled', status: 'ready', last_failure_error: limit }] }] }
    if (path.endsWith('/log')) return { content: '' }
    return { task: row }
  }
  const ops = remoteKanban(http, (async () => Buffer.alloc(0)) as never, (async () => ({})) as never,
    { known: () => true }, () => 'one')
  const pick = ({ createdAt, failures, heartbeatAt, pull }: TaskInfo) => ({ createdAt, failures, heartbeatAt, pull })
  const { tasks } = await ops.agentBoard({ profile: 'default' })
  const [plain, fold] = ['c2', 'c1'].map((id) => tasks.find((task) => task.id === id)!)
  assert.deepEqual(pick(fold), expected)
  assert.equal(tasks.find((task) => task.id === 'c3')!.limited, true)
  for (const key of ['createdAt', 'completedAt', 'failures', 'limited', 'heartbeatAt', 'pull']) assert(!(key in plain), key)
  assert.deepEqual(pick(await ops.agentTask({ profile: 'default', board: 'default', id: 'c1' })), expected)
})

test('the local helper reads the same progress and tolerates an older board', () => {
  const output = execFileSync('python3', ['-B', '-c', `
import json, runpy, sys
progress = runpy.run_path('electron/agent.py')['card_progress']
rows = json.load(sys.stdin)
print(json.dumps([progress(row) for row in rows]))
`], { input: JSON.stringify([row, { id: 'old' }, { ...row, completion_contract: row.completion_contract + '\n' },
    { status: 'ready', last_failure_error: limit }, { status: 'running', last_failure_error: limit }]), encoding: 'utf8' })
  const { pull: _, ...without } = expected
  assert.deepEqual(JSON.parse(output), [expected, {}, without, { limited: true }, {}])
})
