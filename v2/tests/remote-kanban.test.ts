import assert from 'node:assert/strict'
import test from 'node:test'
import { GatewayHttpError, type GatewayBytes, type GatewayHttp, type GatewayUpload } from '../electron/gatewayHttp'
import { remoteKanban } from '../electron/remoteKanban'

function makeFixture(opts?: { writable?: () => boolean; owner?: () => string | undefined }) {
  const calls: Array<{ kind: string; path: string; method?: string; query?: Record<string, string>; body?: unknown; contentType?: string }> = []
  const boards = new Map<string, { slug: string; name: string }>([['default', { slug: 'default', name: 'Default' }]])
  let latestEventId = 1
  const tasks = new Map<string, Record<string, unknown>>([
    [
      'card-1',
      {
        id: 'card-1',
        board: 'default',
        title: 'Write smoke test',
        body: 'Cover board ops',
        status: 'ready',
        priority: 2,
        assignee: 'jasper',
        created_at: 100,
        session_id: 'sess-1',
        started_at: 110,
      },
    ],
  ])
  const comments: Array<Record<string, unknown>> = []
  const attachments: Array<Record<string, unknown>> = [{ id: 7, filename: 'report.txt', size: 11, created_at: 120 }]
  let fail409 = false

  const http: GatewayHttp = async (req) => {
    calls.push({ kind: 'json', path: req.path, method: req.method ?? 'GET', query: req.query, body: req.body })
    if (fail409) {
      fail409 = false
      throw new GatewayHttpError(409, 'Conflict')
    }
    if (req.current && !req.current()) throw Error('Owner changed')
    const p = req.path.replace('/api/plugins/kanban', '')
    const m = req.method ?? 'GET'
    const body = (req.body ?? {}) as Record<string, unknown>

    if (m === 'GET' && p === '/boards') {
      return { current: 'default', boards: [...boards.values()] }
    }
    if (m === 'POST' && p === '/boards') {
      boards.set(String(body.slug), { slug: String(body.slug), name: String(body.name) })
      return { slug: body.slug, name: body.name }
    }
    const boardMatch = p.match(/^\/boards\/([^/]+)$/)
    if (boardMatch && m === 'PATCH') {
      const existing = boards.get(boardMatch[1])!
      boards.set(boardMatch[1], { ...existing, name: String(body.name) })
      return { ok: true }
    }
    if (boardMatch && m === 'DELETE') {
      boards.delete(boardMatch[1])
      return { ok: true }
    }
    if (m === 'GET' && p === '/board') {
      const target = req.query?.board || 'default'
      const incArch = req.query?.include_archived === 'true'
      const list = [...tasks.values()].filter((t) => (t.board || 'default') === target && (incArch || t.status !== 'archived'))
      return {
        latest_event_id: latestEventId,
        columns: [
          { name: 'ready', tasks: list.filter((t) => t.status !== 'archived') },
          { name: 'archived', tasks: list.filter((t) => t.status === 'archived') },
        ],
      }
    }
    if (m === 'POST' && p === '/tasks') {
      const id = `card-${tasks.size + 1}`
      const task = {
        id,
        board: req.query?.board || 'default',
        title: String(body.title),
        body: String(body.body || ''),
        status: body.triage ? 'triage' : 'todo',
        priority: typeof body.priority === 'number' ? body.priority : 0,
        assignee: body.assignee || null,
        created_at: 200 + tasks.size,
      }
      tasks.set(id, task)
      latestEventId += 1
      return { task }
    }
    if (m === 'POST' && p === '/dispatch') {
      return { ok: true }
    }
    const taskMatch = p.match(/^\/tasks\/([^/]+)$/)
    if (taskMatch && m === 'GET') {
      const task = tasks.get(taskMatch[1])
      if (!task) throw new GatewayHttpError(404, 'Not found')
      return {
        task,
        comments,
        events: [{ id: latestEventId, kind: 'created', created_at: 100, payload: { author: 'jasper' } }],
        attachments,
        runs: [],
        link_tasks: [],
        links: { parents: [], children: [] },
      }
    }
    if (taskMatch && m === 'PATCH') {
      const task = tasks.get(taskMatch[1])!
      Object.assign(task, body)
      latestEventId += 1
      return { task }
    }
    if (taskMatch && m === 'DELETE') {
      tasks.delete(taskMatch[1])
      latestEventId += 1
      return { ok: true }
    }
    const logMatch = p.match(/^\/tasks\/([^/]+)\/log$/)
    if (logMatch && m === 'GET') return { content: 'Started work\n' }

    const commentMatch = p.match(/^\/tasks\/([^/]+)\/comments$/)
    if (commentMatch && m === 'POST') {
      comments.push({ id: comments.length + 1, author: body.author, body: body.body, created_at: 130 })
      latestEventId += 1
      return { ok: true }
    }
    const reclaimMatch = p.match(/^\/tasks\/([^/]+)\/reclaim$/)
    if (reclaimMatch && m === 'POST') {
      const task = tasks.get(reclaimMatch[1])!
      task.status = 'ready'
      latestEventId += 1
      return { ok: true }
    }
    const estMatch = p.match(/^\/tasks\/([^/]+)\/estimate$/)
    if (estMatch && m === 'POST') {
      return { ok: true, est_tokens: 4200, complexity: 'medium', model: 'test-model', rationale: 'Straightforward' }
    }
    throw Error(`Unhandled mock route: ${m} ${p}`)
  }

  const bytes: GatewayBytes = async (req) => {
    calls.push({ kind: 'bytes', path: req.path, query: req.query })
    return Buffer.from('hello world', 'utf8')
  }

  const upload: GatewayUpload = async (req) => {
    calls.push({ kind: 'upload', path: req.path, method: req.method, query: req.query, contentType: req.contentType })
    assert.ok(req.rawBody.toString('utf8').includes('filename="note.txt"'))
    attachments.push({ id: 8, filename: 'note.txt', size: 4, created_at: 140 })
    return { ok: true }
  }

  const profiles = { known: (id: string) => ['default', 'jasper', 'atlas'].includes(id) }
  const ops = remoteKanban(
    http,
    bytes,
    upload,
    profiles,
    opts?.owner ?? (() => 'remote-owner-1'),
    opts?.writable ?? (() => true),
  )
  return { calls, ops, trigger409: () => { fail409 = true } }
}

test('remote quick capture stages default and blocked cards through triage without dispatch', async () => {
  const { calls, ops } = makeFixture()
  for (const lane of [undefined, 'blocked', 'triage'] as const) {
    const result = await ops.agentBoard({ profile: 'default', board: 'default',
      create: { id: 'sample-' + lane, title: 'Review proofs', body: '', lane } })
    assert.equal(result.saved?.status, lane ?? 'blocked')
  }
  assert.equal(calls.filter(c => c.path.endsWith('/tasks') && c.method === 'POST' &&
    (c.body as {triage:boolean}).triage).length, 3)
  assert.equal(calls.filter(c => c.path.endsWith('/dispatch')).length, 0)
})

test('remoteKanban manages boards, creates cards, nudges dispatch, and enforces writable/revision guards', async () => {
  let writable = true
  const { calls, ops, trigger409 } = makeFixture({ writable: () => writable })

  const createdBoard = await ops.agentBoard({ profile: 'default', newBoard: { slug: 'ops', name: 'Operations' } })
  assert.equal(createdBoard.board, 'ops')

  const renamed = await ops.agentBoard({
    profile: 'default',
    board: 'ops',
    manage: { action: 'rename', name: 'Ops Team', revision: createdBoard.revision },
  })
  assert.equal(renamed.boards.find((b) => b.slug === 'ops')?.name, 'Ops Team')

  const withCard = await ops.agentBoard({
    profile: 'default',
    board: 'default',
    create: { id: 'req-1', title: 'Check logs', body: 'Look at today', assignee: 'jasper', lane: 'ready', priority: 1 },
  })
  assert.equal(withCard.saved?.status, 'todo')
  assert.ok(calls.some((c) => c.path === '/api/plugins/kanban/dispatch'))

  await assert.rejects(
    () =>
      ops.agentBoard({
        profile: 'default',
        board: 'default',
        create: { id: 'req-2', title: 'Leak', body: 'sk-1234567890abcdefghijklmnop', lane: 'ready' },
      }),
    /omit credentials/,
  )

  writable = false
  await assert.rejects(
    () => ops.agentBoard({ profile: 'default', newBoard: { slug: 'ro', name: 'ReadOnly' } }),
    /read only/,
  )

  writable = true
  trigger409()
  await assert.rejects(() => ops.agentBoard({ profile: 'default' }), /task changed/)
})

test('remoteKanban links a review card and never drops a pull request the gateway would ignore', async () => {
  const { calls, ops } = makeFixture()
  const create = { id: 'req-9', title: 'Fold guide', body: '', lane: 'triage' as const, assignee: 'jasper', reviewer: 'jasper', project: 'p1', hours: 2 }
  const made = await ops.agentBoard({ profile: 'default', board: 'default', create })
  const [build, review] = calls.filter((c) => c.path === '/api/plugins/kanban/tasks').map((c) => c.body as Record<string, unknown>)
  assert.deepEqual([build.project_id, build.max_runtime_seconds, build.idempotency_key], ['p1', 7200, 'hq-bot:req-9'])
  assert.deepEqual([review.title, review.parents, review.triage, review.idempotency_key],
    ['Review: Fold guide', [made.saved?.id], undefined, 'hq-bot-review:req-9'])
  const count = calls.length
  await assert.rejects(ops.agentBoard({ profile: 'default', board: 'default', create: { ...create, id: 'req-10', repository: 'sample/print' } }),
    /pull request/)
  await assert.rejects(ops.agentBoard({ profile: 'default', board: 'default', create: { ...create, id: 'req-11', hours: 0 } }), /time limit/)
  assert.ok(!calls.slice(count).some((c) => c.path === '/api/plugins/kanban/tasks'))
  assert.deepEqual((await ops.agentBoard({ profile: 'default', board: 'default', choices: true })).projects, [])
})

test('remoteKanban supports card lifecycle, multipart upload, binary evidence, estimate, and chat cards', async () => {
  const { calls, ops } = makeFixture()

  let detail = await ops.agentTask({ profile: 'default', board: 'default', id: 'card-1' })
  assert.equal(detail.log, 'Started work\n')

  detail = await ops.agentTask({
    profile: 'default',
    board: 'default',
    id: 'card-1',
    change: { action: 'comment', text: 'Looks good', revision: detail.revision },
  })
  assert.equal(detail.comments.length, 1)
  // The gateway names whoever is signed in, so HQ sends no name of its own.
  const comment = calls.find((c) => String(c.path).endsWith('/comments'))!
  assert.deepEqual(comment.body, { body: 'Looks good' })

  detail = await ops.agentTask({
    profile: 'default',
    board: 'default',
    id: 'card-1',
    change: { action: 'attach', name: 'note.txt', data: Buffer.from('test').toString('base64'), revision: detail.revision },
  })
  assert.ok(calls.some((c) => c.kind === 'upload' && c.contentType?.startsWith('multipart/form-data; boundary=')))

  const evidence = await ops.agentCardEvidence({ profile: 'default', board: 'default', id: 'card-1', file: 7 })
  assert.equal(evidence.name, 'report.txt')
  assert.equal(Buffer.from(evidence.data, 'base64').toString('utf8'), 'hello world')

  const estimate = await ops.agentCardEstimate({ profile: 'default', board: 'default', id: 'card-1', revision: detail.revision })
  assert.equal(estimate.tokens, 4200)

  const cards = await ops.agentChatCards({ profile: 'default' })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].sessionId, 'sess-1')

  await assert.rejects(
    () =>
      ops.agentTask({
        profile: 'default',
        board: 'default',
        id: 'card-1',
        change: { action: 'comment', text: 'stale', revision: 'wrong-rev' },
      }),
    /task changed/,
  )

  detail = await ops.agentTask({
    profile: 'default',
    board: 'default',
    id: 'card-1',
    change: { action: 'archive', revision: detail.revision },
  })
  assert.equal(detail.status, 'archived')

  const deleted = await ops.agentTask({
    profile: 'default',
    board: 'default',
    id: 'card-1',
    change: { action: 'delete', revision: detail.revision },
  })
  assert.equal(deleted.status, 'deleted')
})
