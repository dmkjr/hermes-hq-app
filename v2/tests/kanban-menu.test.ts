import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { remoteKanban } from '../electron/remoteKanban'
import { GatewayHttpError, type GatewayHttp } from '../electron/gatewayHttp'
import type { BoardCreate, TaskChange, TaskDetail } from '../src/shared/agent'
import { DONE_PAGE_STEP, INITIAL_DONE_CAP, latestFirst, menuLanes, quickMove, requestedChange, visibleColumnRows } from '../src/shared/workCapture'

const scope = { profile: 'default', board: 'default', id: 'shelf' }
function gateway(more: Record<string, unknown> = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = []
  const task = { id: 'shelf', title: 'Build a shelf', status: 'blocked', priority: 1, ...more }
  const http: GatewayHttp = async ({ path, method = 'GET', body }) => {
    const p = path.replace('/api/plugins/kanban', '')
    if (method !== 'GET') calls.push({ method, path: p, body })
    if (p === '/boards') return { current: 'default', boards: [{ slug: 'default', name: 'Studio' }] }
    if (p === '/board') return { latest_event_id: 1, columns: [{ name: 'blocked', tasks: [task] }] }
    if (p === '/tasks/shelf/log') return { content: '' }
    if (p === '/orchestration') return { default_assignee: 'ivy' }
    if (p === '/tasks') return { task: { id: 'new', status: 'triage' } }
    if (p.startsWith('/tasks/new')) return { task: { id: 'new', status: 'blocked' } }
    return { task, comments: [], events: [], attachments: [], runs: [], links: {}, link_tasks: [] }
  }
  const ops = remoteKanban(
    http,
    async () => Buffer.alloc(0),
    async () => ({}),
    { known: (id) => id === 'ivy' },
    () => 'me',
  )
  return { ops, calls }
}

test('a card is deleted in one step, but only for the stage you saw', async () => {
  const { ops, calls } = gateway()
  const { revision } = await ops.agentTask(scope)
  await assert.rejects(
    ops.agentTask({ ...scope, change: { action: 'delete', revision } }),
    /Archive this card/,
  )
  await assert.rejects(
    ops.agentTask({ ...scope, change: { action: 'delete', revision, from: 'ready' } }),
    /Archive this card/,
  )
  await assert.rejects(
    ops.agentTask({ ...scope, change: { action: 'delete', revision: 'old', from: 'blocked' } }),
    /changed/,
  )
  assert.equal(calls.length, 0)
  assert.equal(
    (await ops.agentTask({ ...scope, change: { action: 'delete', revision, from: 'blocked' } })).status,
    'deleted',
  )
  assert.deepEqual(
    calls.map((c) => c.method + c.path),
    ['DELETE/tasks/shelf'],
  )
})

test('a new card waits for every card you ticked', async () => {
  const { ops, calls } = gateway()
  const create = (parents: unknown) =>
    ops.agentBoard({
      profile: 'default',
      board: 'default',
      create: {
        id: '00000000-0000-4000-8000-000000000000',
        title: 'Paint it',
        body: '',
        parents,
      } as BoardCreate,
    })
  for (const bad of [['a', 'a'], ['../a'], [1], 'shelf', Array.from({ length: 41 }, (_, i) => 'c' + i)])
    await assert.rejects(create(bad), /dependencies/)
  assert.equal(calls.length, 0)
  await create(['shelf', 'saw'])
  assert.deepEqual((calls[0].body as { parents: string[] }).parents, ['shelf', 'saw'])
})

test('a card says when it was made, by whom, how it went and where it works', async () => {
  const facts = {
    created_at: 100,
    created_by: 'ivy',
    completed_at: 200,
    consecutive_failures: 2,
    model_override: 'studio-large',
    reasoning_effort: 'high',
    workspace_path: '/srv/work/shelf',
  }
  const read = async (more: object) => {
    const { createdAt, createdBy, completedAt, failures, model, effort, workspace } = await gateway(
      more as Record<string, unknown>,
    ).ops.agentTask(scope)
    return { createdAt, createdBy, completedAt, failures, model, effort, workspace }
  }
  assert.deepEqual(await read(facts), {
    createdAt: 100,
    createdBy: 'ivy',
    completedAt: 200,
    failures: 2,
    model: 'studio-large',
    effort: 'high',
    workspace: '/srv/work/shelf',
  })
  assert.deepEqual(Object.values(await read({ consecutive_failures: 0 })).filter(Boolean), [])
})

test('the menu offers only the steps a card can take, and each opens as a review', () => {
  assert.deepEqual(['blocked', 'triage', 'todo', 'done', 'ready', 'running'].map(quickMove), [
    'Unblock',
    'Mark Ready',
    'Mark Ready',
    'Reopen',
    undefined,
    undefined,
  ])
  assert.deepEqual(menuLanes('ready'), ['triage', 'todo', 'blocked', 'done'])
  assert.deepEqual(menuLanes('todo'), ['triage', 'ready', 'blocked', 'done'])
  assert.deepEqual(menuLanes('running'), ['triage', 'todo', 'ready', 'blocked', 'done'])
  // Hermes returns a review to Ready even when Todo is asked for.
  assert.deepEqual(menuLanes('review'), ['triage', 'ready', 'blocked', 'done'])
  assert.deepEqual(menuLanes('archived'), [])
  const task = (status: string, more: object = {}) =>
    ({ id: 'shelf', status, revision: 'r', writable: true, parents: [], ...more }) as unknown as TaskDetail
  const ask = (status: string, request: object, more?: object): TaskChange | undefined =>
    requestedChange(task(status, more), { status, ...request } as Parameters<typeof requestedChange>[1])
  // Every offered step has a review behind it.
  for (const status of ['blocked', 'triage', 'todo', 'done', 'ready', 'review', 'scheduled', 'running'])
    for (const lane of menuLanes(status)) assert(ask(status, { lane }), status + ' to ' + lane)
  assert.deepEqual(ask('blocked', { action: 'unblock' }), { action: 'unblock', revision: 'r' })
  assert.deepEqual(ask('scheduled', { action: 'unblock' }), { action: 'unblock', revision: 'r' })
  assert.equal(ask('ready', { action: 'unblock' }), undefined)
  assert.equal(ask('archived', { action: 'unblock' }), undefined)
  assert.deepEqual(ask('blocked', { action: 'delete' }), { action: 'delete', revision: 'r', from: 'blocked' })
  assert.deepEqual(ask('archived', { action: 'delete' }), { action: 'delete', revision: 'r' })
  assert.deepEqual(ask('todo', { action: 'archive' }), { action: 'archive', revision: 'r', from: 'todo' })
  assert.deepEqual(ask('todo', { assign: '' }), { action: 'assign', revision: 'r', assignee: '' })
  assert.deepEqual(ask('running', { assign: 'ivy' }), { action: 'assign', revision: 'r', assignee: 'ivy' })
  assert.deepEqual(ask('running', { action: 'delete' }), { action: 'delete', revision: 'r', from: 'running' })
  assert.deepEqual(ask('todo', { lane: 'blocked' }), { action: 'block', revision: 'r', text: '' })
  assert.equal(ask('running', { lane: 'review' }), undefined)
  assert.equal(ask('archived', { assign: 'ivy' }), undefined)
  assert.equal(ask('todo', { assign: 'ivy' }, { writable: false }), undefined)
  // The card moved on while the menu was open.
  assert.equal(requestedChange(task('ready'), { status: 'todo', action: 'delete' }), undefined)
})

test('completed and archived columns cap initial cards and expand with show more', () => {
  const fifty = Array.from({ length: 50 }, (_, i) => i)
  const initial = visibleColumnRows('done', fifty, INITIAL_DONE_CAP, false)
  assert.equal(initial.rows.length, INITIAL_DONE_CAP)
  assert.equal(initial.remaining, 50 - INITIAL_DONE_CAP)
  const next = visibleColumnRows('done', fifty, INITIAL_DONE_CAP + DONE_PAGE_STEP, false)
  assert.equal(next.rows.length, INITIAL_DONE_CAP + DONE_PAGE_STEP)
  assert.equal(next.remaining, 50 - INITIAL_DONE_CAP - DONE_PAGE_STEP)
  assert.equal(visibleColumnRows('archived', fifty, INITIAL_DONE_CAP, false).remaining, 50 - INITIAL_DONE_CAP)
  // Searching shows all matching rows; active columns are never capped.
  assert.equal(visibleColumnRows('done', fifty, INITIAL_DONE_CAP, true).rows.length, 50)
  assert.equal(visibleColumnRows('ready', fifty, INITIAL_DONE_CAP, false).rows.length, 50)
})

test('finished cards list the latest first, so the cap hides the oldest', () => {
  const cards = [
    { id: 'old', createdAt: 1, completedAt: 10 },
    { id: 'dropped', createdAt: 20 },
    { id: 'new', createdAt: 2, completedAt: 30 },
    { id: 'unknown' },
  ]
  assert.deepEqual(latestFirst(cards).map(c => c.id), ['new', 'dropped', 'old', 'unknown'])
  assert.equal(cards[0].id, 'old')
})

test('a running card on a gateway can be handed over, moved, blocked and finished', async () => {
  const send = async (status: string, change: object) => {
    const { ops, calls } = gateway({ status })
    const { revision } = await ops.agentTask(scope)
    await ops.agentTask({ ...scope, change: { ...change, revision } as TaskChange })
    return calls.filter((c) => c.path !== '/dispatch').map((c) => [c.method + c.path, c.body])
  }
  assert.deepEqual(await send('running', { action: 'assign', assignee: 'ivy' }), [
    ['POST/tasks/shelf/reassign', { profile: 'ivy', reclaim_first: true }],
  ])
  assert.deepEqual(await send('todo', { action: 'assign', assignee: '' }), [
    ['PATCH/tasks/shelf', { assignee: '' }],
  ])
  assert.deepEqual(await send('running', { action: 'move', lane: 'todo' }), [
    ['PATCH/tasks/shelf', { status: 'todo' }],
  ])
  assert.deepEqual(await send('todo', { action: 'block', text: 'Waiting for wood' }), [
    ['PATCH/tasks/shelf', { status: 'blocked', block_reason: 'Waiting for wood' }],
  ])
  assert.deepEqual(await send('running', { action: 'complete', text: 'Built' }), [
    ['PATCH/tasks/shelf', { status: 'done', result: 'Built' }],
  ])
  await assert.rejects(send('running', { action: 'assign', assignee: 'nobody' }), /existing Bot/)
  await assert.rejects(send('running', { action: 'edit', title: 'x', body: '', priority: 1 }), /running/)
  await assert.rejects(send('running', { action: 'move', lane: 'review' }), /different stage/)
})

test('a card on a gateway stays the same card while it ages and its Bot works, and changes when it does', async () => {
  let seconds = 100,
    title = 'Build a shelf',
    beat = 1
  const calls: string[] = []
  const http: GatewayHttp = async ({ path, method = 'GET' }) => {
    if (method !== 'GET') calls.push(method + path)
    seconds++
    if (path.endsWith('/log')) return { content: '' }
    return {
      task: {
        id: 'shelf',
        title,
        status: 'running',
        age: { created_age_seconds: seconds },
        last_heartbeat_at: beat,
        claim_expires: beat + 900,
      },
      events: [
        { id: 1, kind: 'claimed' },
        { id: 1 + beat, kind: 'heartbeat' },
      ],
    }
  }
  const ops = remoteKanban(
    http,
    async () => Buffer.alloc(0),
    async () => ({}),
    { known: () => true },
    () => 'me',
  )
  const { revision } = await ops.agentTask(scope)
  beat = 60
  const change = { action: 'block', revision, text: 'Waiting for wood' } as const
  await ops.agentTask({ ...scope, change })
  assert.ok(calls.some((c) => c.startsWith('PATCH')))
  title = 'Build two shelves'
  await assert.rejects(ops.agentTask({ ...scope, change }), /The task changed/)
})

test('a move Hermes refuses says so, and a card that changed says that instead', async () => {
  const attempt = async (changed: boolean) => {
    let title = 'Build a shelf'
    const http: GatewayHttp = async ({ path, method = 'GET' }) => {
      if (method === 'PATCH') {
        if (changed) title = 'Build two shelves'
        throw new GatewayHttpError(409)
      }
      if (path.endsWith('/log')) return { content: '' }
      return { task: { id: 'shelf', title, status: 'todo' } }
    }
    const ops = remoteKanban(
      http,
      async () => Buffer.alloc(0),
      async () => ({}),
      { known: () => true },
      () => 'me',
    )
    const { revision } = await ops.agentTask(scope)
    return ops.agentTask({ ...scope, change: { action: 'block', revision, text: 'Waiting for wood' } })
  }
  await assert.rejects(attempt(false), /does not allow that move/)
  await assert.rejects(attempt(true), /The task changed/)
})

// A stand-in for Hermes' own board, with only what these changes touch.
const board = `
import contextlib, json, os, runpy, sqlite3, sys, tempfile
from pathlib import Path
from types import SimpleNamespace as NS
m = runpy.run_path('electron/agent.py')
g = m['task_detail'].__globals__
root = Path(tempfile.mkdtemp()).resolve(); path = root / 'board.db'
raw = sqlite3.connect(path); raw.row_factory = sqlite3.Row
raw.executescript("""create table tasks(id,title,body,status,priority,assignee,result,claim_lock,completed_at,skills,goal_mode,last_heartbeat_at);
create table task_events(id integer primary key,task_id,kind,payload); create table task_attachments(id,task_id,stored_path);
insert into tasks values('shelf','Build a shelf','','blocked',1,null,'',null,null,null,0,1796115600);
insert into task_attachments values(1,'shelf','x')"""); raw.commit()
log = []
def get_task(conn, tid):
    row = conn.execute('select * from tasks where id=?', (tid,)).fetchone()
    return NS(**dict(row)) if row else None
def write(conn, sql):
    conn.execute('BEGIN IMMEDIATE'); done = conn.execute(sql).rowcount; conn.connection.commit(); return done == 1
def archive_task(conn, tid):
    log.append('archive'); return write(conn, "update tasks set status='archived' where id='shelf'")
def delete_archived_task(conn, tid):
    log.append('delete')
    if FAIL: return False
    return write(conn, "delete from tasks where id='shelf' and status='archived'")
def reclaim_task(conn, tid, reason=None):
    log.append('reclaim'); return write(conn, "update tasks set status='ready' where id='shelf'")
def reassign_task(conn, tid, who, reclaim_first=False):
    log.append(['reassign', who, reclaim_first]); return write(conn, "update tasks set status='ready' where id='shelf'")
def complete_task(conn, tid, result=None, force=False):
    log.append(['complete', result, force]); return write(conn, "update tasks set status='done' where id='shelf'")
def block_task(conn, tid, reason=None, kind=None):
    log.append(['block', reason]); return False
FAIL = sys.argv[2] == 'fail'
if len(sys.argv) > 3: raw.execute('update tasks set status=?', (sys.argv[3],)); raw.commit()
db = NS(list_boards=lambda **k: [{'slug': 'default'}], kanban_db_path=lambda **k: path, get_task=get_task, list_comments=lambda *a: [], list_runs=lambda *a: [],
    list_attachments=lambda c, t: [NS(id=1)], parent_ids=lambda *a: [], child_ids=lambda *a: [], reclaim_task=reclaim_task, reassign_task=reassign_task, complete_task=complete_task, block_task=block_task,
    archive_task=archive_task, delete_archived_task=delete_archived_task,
    _append_event=lambda c, t, kind, payload: log.append([kind, payload]))
@contextlib.contextmanager
def connect_closing(board): yield raw
sys.modules['agent'] = NS(); sys.modules['agent.redact'] = NS(redact_sensitive_text=lambda text, **k: text)
sys.modules['hermes_cli'] = NS(kanban_db=db); sys.modules['hermes_cli.kanban_db'] = db
sys.modules['hermes_cli.kanban_db_connect'] = NS(connect_closing=connect_closing)
g.update(kanban_writable=lambda p: True, board_instance=lambda *a: 'one', card_file_stamps=lambda *a: {}, clear_card_files=lambda *a: True)
import hashlib
def revision():
    t = get_task(raw, 'shelf')
    t.last_heartbeat_at = None  # A sign of life is no change.
    return hashlib.sha256(repr(('one', t, [], [], [NS(id=1)], [], [], None, {})).encode()).hexdigest()
change = json.loads(sys.argv[1]); change['revision'] = revision()
try: answer = m['task_detail']({'board': 'default', 'id': 'shelf', 'change': change}, 'agentTask')
except Exception as e: answer = str(e)
print(json.dumps([answer, log, raw.execute('select count(*) from task_attachments').fetchone()[0], raw.execute('select count(*) from tasks').fetchone()[0]]))
`
test('on this Mac an active card is archived and then deleted, and its files stay if that fails', () => {
  const run = (change: object, fail = '') =>
    JSON.parse(execFileSync('python3', ['-c', board, JSON.stringify(change), fail], { encoding: 'utf8' }))
  assert.deepEqual(run({ action: 'delete' }), ['Archive this card before deleting it.', [], 1, 1])
  assert.deepEqual(run({ action: 'delete', from: 'ready' }), [
    'Archive this card before deleting it.',
    [],
    1,
    1,
  ])
  assert.deepEqual(run({ action: 'delete', from: 'blocked' }), [
    { id: 'shelf', status: 'deleted', filesLeft: false },
    ['archive', ['archive_requested', { from: 'blocked' }], 'delete'],
    0,
    0,
  ])
  const [answer, , files, cards] = run({ action: 'delete', from: 'blocked' }, 'fail')
  assert.match(answer, /in the archive/)
  assert.deepEqual([files, cards], [1, 1])
})

test('on this Mac a running card is reclaimed before it is deleted or handed over, and finished as a deliberate override', () => {
  const run = (change: object, status: string) =>
    JSON.parse(
      execFileSync('python3', ['-c', board, JSON.stringify(change), '', status], { encoding: 'utf8' }),
    )
  assert.deepEqual(run({ action: 'delete', from: 'running' }, 'running'), [
    { id: 'shelf', status: 'deleted', filesLeft: false },
    ['reclaim', ['archive_requested', { from: 'running' }], 'archive', 'delete'],
    0,
    0,
  ])
  assert.deepEqual(run({ action: 'delete', from: 'todo' }, 'running')[1], [])
  assert.deepEqual(run({ action: 'assign', assignee: 'ivy' }, 'running')[1], [['reassign', 'ivy', true]])
  assert.deepEqual(run({ action: 'complete', text: 'Built' }, 'running')[1], [['complete', 'Built', true]])
  assert.deepEqual(run({ action: 'complete', text: 'Built' }, 'blocked')[1], [['complete', 'Built', false]])
  const [answer, log] = run({ action: 'block', text: 'Waiting for wood' }, 'todo')
  assert.match(answer, /does not allow that move/)
  assert.deepEqual(log, [['block', 'Waiting for wood']])
  assert.match(run({ action: 'edit', title: 'x', body: '', priority: 1 }, 'running')[0], /running/)
})
