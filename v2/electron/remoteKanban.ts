import { createHmac, randomBytes } from 'node:crypto'
import type { AgentOps, BoardInfo, CardEstimate, TaskDetail, TaskInfo } from '../src/shared/agent'
import type { CardProblem } from '../src/shared/kanbanCare'
import { buildProblem, reviewBody, reviewTitle } from '../src/shared/buildCard'
import { cardPull, modelLimited } from '../src/shared/factory'
import type { ChatCard } from '../src/shared/kanbanCards'
import { record, string } from '../src/shared/identity'
import { maskSecrets } from '../src/shared/maskSecrets'
import { GatewayHttpError, type GatewayBytes, type GatewayHttp, type GatewayUpload } from './gatewayHttp'
import type { Profiles } from './profiles'

type Row = Record<string, unknown>
const base = '/api/plugins/kanban'
const seg = (id: string) => encodeURIComponent(id)
const validBoard = (slug: string) => /^[a-z][a-z0-9_-]{0,47}$/.test(slug)
const validTaskId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(record) : [])
const safe = (v: unknown, max: number) => maskSecrets(string(v)).slice(0, max)
const hasSecret = (v: string) => maskSecrets(v) !== v
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

function boardTasks(payload: Row, archived: boolean): Row[] {
  const columns = rows(payload.columns)
  const out: Row[] = []
  for (const col of columns) {
    const isArchived = col.name === 'archived'
    if (archived !== isArchived) continue
    for (const task of rows(col.tasks)) out.push(task)
  }
  out.sort(
    (a, b) =>
      num(b.priority) - num(a.priority) ||
      num(a.created_at) - num(b.created_at) ||
      string(a.id).localeCompare(string(b.id)),
  )
  return out
}

// The run under way, or when the card first started on an older gateway.
const started = (task: Row) => num(task.current_run_started_at) || num(task.started_at) || null

const actionKinds = ['reclaim', 'unblock', 'cli_hint'] as const
export function cardProblems(value: unknown): CardProblem[] {
  return rows(value).slice(0, 20).map((d) => ({
    severity: d.severity === 'error' || d.severity === 'critical' ? 'error' as const : 'warning' as const,
    title: safe(d.title, 200),
    detail: safe(typeof d.detail === 'string' ? d.detail : d.detail == null ? '' : JSON.stringify(d.detail), 4000),
    count: Math.max(1, Math.trunc(num(d.count, 1))),
    actions: rows(d.actions).flatMap((action) => {
      const kind = actionKinds.find((k) => k === action.kind)
      if (!kind) return []
      const command = safe(record(action.payload).command, 1000)
      return [{ kind, label: safe(action.label, 120) || kind, ...(command && { command }) }]
    }).slice(0, 6),
  })).filter((d) => d.title || d.detail)
}

/** How far along a card is. Older gateways leave some of it out. */
function progress(task: Row): Pick<TaskInfo, 'createdAt' | 'completedAt' | 'failures' | 'limited' | 'heartbeatAt' | 'pull'> {
  const pull = cardPull(task.completion_contract)
  return {
    ...(num(task.created_at) > 0 && { createdAt: num(task.created_at) }),
    ...(num(task.completed_at) > 0 && { completedAt: num(task.completed_at) }),
    ...(num(task.consecutive_failures) > 0 && { failures: Math.trunc(num(task.consecutive_failures)) }),
    ...(modelLimited(task.status, task.last_failure_error) && { limited: true }),
    ...(num(task.last_heartbeat_at) > 0 && { heartbeatAt: num(task.last_heartbeat_at) }),
    ...(pull && { pull }),
  }
}

function projectTaskInfo(task: Row): TaskInfo {
  return {
    id: string(task.id),
    title: safe(task.title, 512),
    status: string(task.status) || 'todo',
    priority: num(task.priority),
    assignee: string(task.assignee) || null,
    body: safe(task.body, 2200) || null,
    result: safe(task.result, 1000) || null,
    ...(task.block_kind ? { blockKind: string(task.block_kind).slice(0, 40) } : {}),
    ...(started(task) ? { startedAt: started(task) } : {}),
    ...progress(task),
  }
}

// These move on their own while a card is open: its age, and the signs of life of the Bot working on it.
const steady = ({ age: _age, last_heartbeat_at: _beat, claim_expires: _claim, ...task }: Row) => task
const refusedMove = 'Hermes does not allow that move from the card’s current stage. Check what it depends on, or move it to Ready first.'
const moveLanes = new Set(['ready', 'triage', 'todo', 'review'])
const archiveLanes = new Set(['done', 'blocked', 'scheduled', 'review', 'ready', 'triage', 'todo'])

function multipartFile(name: string, data: Buffer) {
  const cleanName =
    name
      .replace(/^.*[\\/]/, '')
      .replace(/[\x00-\x1f\x7f"\\]/g, '_')
      .trim()
      .replace(/^[.\s]+/, '')
      .trim()
      .slice(0, 200) || 'attachment'
  const boundary = '----hqbot-' + randomBytes(12).toString('hex')
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${cleanName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    'utf8',
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    rawBody: Buffer.concat([head, data, tail]),
  }
}

function priorLane(events: Row[], task: Row): string | null {
  if (task.status !== 'archived') return null
  const recent = events.slice(-2)
  if (recent.length === 2) {
    const prev = recent[0]
    if (prev.kind === 'completed' && task.completed_at != null) return 'done'
    if (prev.kind === 'archive_requested') {
      const payload = record(prev.payload)
      const from = string(payload.from)
      if (['done', 'blocked', 'scheduled', 'review', 'ready', 'triage', 'todo'].includes(from)) return from
    }
  }
  return null
}

function describeEvent(event: Row) {
  const payload = record(event.payload)
  return safe(
    ['author', 'by', 'assignee', 'reason', 'to', 'summary', 'filename']
      .map((k) => string(payload[k]))
      .filter(Boolean)
      .join(' · '),
    320,
  )
}

export function remoteKanban(
  http: GatewayHttp,
  bytes: GatewayBytes,
  upload: GatewayUpload,
  profiles: Pick<Profiles, 'known'>,
  owner: (profile: string) => string | undefined,
  writable: () => boolean = () => true,
) {
  const secret = randomBytes(32)
  const chatCardsTtlMs = 5_000
  let writeQueue: Promise<unknown> = Promise.resolve()
  let writeEpoch = 0
  let chatCardsCache: { identity: string; epoch: number; at: number; cards: ChatCard[] } | undefined
  let chatCardsFlight: { identity: string; epoch: number; promise: Promise<ChatCard[]> } | undefined
  const invalidateChatCards = () => {
    chatCardsCache = undefined
    chatCardsFlight = undefined
  }
  const serializedWrite = <T>(fn: () => Promise<T>): Promise<T> => {
    writeEpoch++
    invalidateChatCards()
    const work = writeQueue.catch(() => {}).then(async () => {
      writeEpoch++
      invalidateChatCards()
      try {
        return await fn()
      } finally {
        writeEpoch++
        invalidateChatCards()
      }
    })
    writeQueue = work
    return work
  }

  function ensureOwner(profile: string) {
    const id = owner('default') ?? owner(profile)
    if (!id) throw Error('Reconnect to this gateway before opening Kanban.')
    return id
  }

  const digest = (identity: string, scope: string, value: unknown) =>
    createHmac('sha256', secret)
      .update(JSON.stringify([identity, scope, value]))
      .digest('hex')

  async function json(
    profile: string,
    path: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
    query?: Record<string, string>,
    body?: unknown,
    timeout?: number,
  ) {
    const identity = ensureOwner(profile)
    try {
      const res = await http({
        profile: 'default',
        path: base + path,
        method,
        query,
        body,
        timeout,
        includeDefaultProfile: true,
        current: () => (owner('default') ?? owner(profile)) === identity,
      })
      if ((owner('default') ?? owner(profile)) !== identity)
        throw Error('The connection changed. Refresh Kanban and try again.')
      return res
    } catch (e) {
      if (e instanceof GatewayHttpError && e.status === 409)
        throw Error('The task changed. Refresh before editing it.')
      throw e
    }
  }

  async function nudge(profile: string, board: string) {
    await json(profile, '/dispatch', 'POST', board ? { board } : undefined, {}).catch(() => {})
  }

  // The default Bot rarely changes. Read it at most once a minute, and say nothing when it cannot be read.
  let settings: { identity: string; at: number; fallback?: string } | undefined
  let settingsFlight: { identity: string; promise: Promise<string | undefined> } | undefined
  async function defaultBot(profile: string) {
    const identity = ensureOwner(profile)
    if (settings?.identity === identity && Date.now() - settings.at < 60_000) return settings.fallback
    if (settingsFlight?.identity === identity) return settingsFlight.promise
    const flight = json(profile, '/orchestration')
      .catch(() => undefined)
      .then((raw) => {
        const fallback = raw && string(raw.default_assignee).trim()
        if ((owner('default') ?? owner(profile)) === identity) {
          settings = { identity, at: Date.now(), fallback }
        }
        return fallback
      })
    const entry = { identity, promise: flight }
    settingsFlight = entry
    try {
      return await flight
    } finally {
      if (settingsFlight === entry) settingsFlight = undefined
    }
  }

  async function readBoardInfo(profile: string, choice: string | undefined, archived: boolean, offset: number): Promise<BoardInfo> {
    const identity = ensureOwner(profile)
    const listedPromise = json(profile, '/boards')
    const optimisticSlug = choice && validBoard(choice) ? choice : undefined
    const optimisticBoardPromise = optimisticSlug
      ? json(profile, '/board', 'GET', {
          ...(optimisticSlug !== 'default' ? { board: optimisticSlug } : {}),
          ...(archived ? { include_archived: 'true' } : {}),
        }).then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        )
      : undefined
    const fallbackPromise = defaultBot(profile)
    const [listed, fallback] = await Promise.all([listedPromise, fallbackPromise])
    const boards = rows(listed.boards)
      .map((b) => ({ slug: string(b.slug), name: safe(b.name, 90) || string(b.slug) }))
      .filter((b) => !!b.slug)
    const current = string(listed.current) || 'default'
    const slug = choice && boards.some((b) => b.slug === choice) ? choice : boards.some((b) => b.slug === current) ? current : 'default'
    let raw: Row
    if (optimisticBoardPromise && slug === optimisticSlug) {
      const outcome = await optimisticBoardPromise
      if (!outcome.ok) throw outcome.error
      raw = outcome.value
    } else {
      raw = await json(profile, '/board', 'GET', {
        ...(slug !== 'default' ? { board: slug } : {}),
        ...(archived ? { include_archived: 'true' } : {}),
      })
    }
    const all = boardTasks(raw, archived)
    const page = all.slice(offset, offset + 500)
    const instance = digest(identity, 'board-instance', slug)
    const revision = digest(identity, 'board-rev:' + slug, [raw.latest_event_id, all.map((t) => [t.id, t.status, t.priority, t.title, t.assignee])])
    return {
      board: slug,
      instance,
      boards: boards.length ? boards : [{ slug: 'default', name: 'Default' }],
      tasks: page.map(projectTaskInfo),
      writable: writable(),
      revision,
      more: all.length > offset + 500,
      ...(fallback !== undefined && { fallback }),
    }
  }

  async function readTaskDetail(profile: string, board: string, tid: string) {
    const identity = ensureOwner(profile)
    const query = board && board !== 'default' ? { board } : undefined
    const rawPromise = json(profile, `/tasks/${seg(tid)}`, 'GET', query)
    const logPromise = json(profile, `/tasks/${seg(tid)}/log`, 'GET', { ...(query ?? {}), tail: '20000' }).catch(
      () => ({ content: '' }),
    )
    const fallbackPromise = defaultBot(profile)
    const [raw, logRes, fallback] = await Promise.all([rawPromise, logPromise, fallbackPromise])
    const task = record(raw.task)
    const comments = rows(raw.comments)
    const events = rows(raw.events)
    const attachments = rows(raw.attachments)
    const runs = rows(raw.runs)
    const linkTasks = rows(raw.link_tasks)
    const links = record(raw.links)
    const parentIds = new Set(Array.isArray(links.parents) ? links.parents.map(string) : [])
    const childIds = new Set(Array.isArray(links.children) ? links.children.map(string) : [])
    const revision = digest(identity, `task-rev:${board}:${tid}`, [
      steady(task),
      comments.length,
      events.findLast((event) => event.kind !== 'heartbeat')?.id,
      attachments.map((a) => a.id),
      runs.length,
    ])
    const title = safe(task.title, 512)
    const body = safe(task.body, 32000)
    const detail: TaskDetail = {
      id: string(task.id) || tid,
      title,
      body,
      result: safe(task.result, 12000),
      priority: num(task.priority),
      assignee: string(task.assignee) || null,
      status: string(task.status) || 'todo',
      editable:
        body.length <= 32000 &&
        title.length <= 240 &&
        !task.claim_lock &&
        !hasSecret(string(task.title)) &&
        !hasSecret(string(task.body)),
      revision,
      writable: writable(),
      log: safe(logRes.content, 20000),
      restoreLane: priorLane(events, task),
      skills: Array.isArray(task.skills) ? task.skills.map(string).filter(Boolean) : [],
      goalMode: task.goal_mode === true,
      problems: cardProblems(task.diagnostics),
      lastError: safe(task.last_failure_error, 4000),
      ...(task.block_kind ? { blockKind: string(task.block_kind).slice(0, 40) } : {}),
      startedAt: started(task),
      ...progress(task),
      ...(string(task.created_by) && { createdBy: safe(task.created_by, 80) }),
      ...(string(task.model_override) && { model: safe(task.model_override, 120) }),
      ...(string(task.reasoning_effort) && { effort: safe(task.reasoning_effort, 40) }),
      ...(string(task.workspace_path) && { workspace: safe(task.workspace_path, 1000) }),
      ...(fallback !== undefined && { fallback }),
      parents: linkTasks.filter((t) => parentIds.has(string(t.id))).map(projectTaskInfo),
      children: linkTasks.filter((t) => childIds.has(string(t.id))).map(projectTaskInfo),
      events: events.slice(-100).map((e) => ({
        id: num(e.id),
        kind: string(e.kind),
        at: num(e.created_at),
        detail: describeEvent(e),
      })),
      files: attachments.map((a) => ({
        id: num(a.id),
        name: safe(a.filename, 200),
        size: num(a.size),
        at: num(a.created_at),
      })),
      comments: comments.slice(-90).map((c) => ({
        id: num(c.id),
        author: safe(c.author, 80),
        body: safe(c.body, 12000),
        at: num(c.created_at),
      })),
      runs: runs.slice(-50).map((r) => ({
        id: num(r.id),
        profile: string(r.profile) || undefined,
        status: string(r.status),
        at: num(r.started_at),
        summary: safe(r.summary || r.error, 2800),
      })),
    }
    return { detail, rawTask: task, attachments }
  }

  const readProjects = (profile: string) =>
    json(profile, '/projects', 'GET')
      .catch(() => undefined)
      .then((found) =>
        (Array.isArray(found?.projects) ? found.projects : [])
          .slice(0, 200)
          .map(record)
          .map((p) => ({ id: string(p.id), name: safe(p.name, 120) }))
          .filter((p) => p.id && p.id.length <= 128 && p.name),
      )

  return {
    agentBoard: async (q: AgentOps['agentBoard'][0]): Promise<BoardInfo> => {
      if ([q.newBoard, q.create, q.manage].filter((v) => v != null).length > 1)
        throw Error('Choose one board operation.')
      if (q.create?.assignee && !profiles.known(q.create.assignee))
        throw Error('Choose an existing Bot.')
      const offset = Number.isInteger(q.offset) && (q.offset ?? 0) >= 0 ? q.offset! : 0
      if (!q.newBoard && !q.create && !q.manage) {
        if (q.choices) {
          const [result, projects] = await Promise.all([
            readBoardInfo(q.profile, q.board, q.archived === true, offset),
            readProjects(q.profile),
          ])
          result.projects = projects
          return result
        }
        return readBoardInfo(q.profile, q.board, q.archived === true, offset)
      }
      return serializedWrite(async () => {
        if (q.newBoard) {
          if (!writable()) throw Error('This board is read only.')
          const slug = q.newBoard.slug,
            name = q.newBoard.name.trim()
          if (!validBoard(slug) || !name || name.length > 90 || slug === 'default')
            throw Error('Start the board ID with a lowercase letter. Use letters, digits, dashes and underscores.')
          await json(q.profile, '/boards', 'POST', undefined, { slug, name })
          return readBoardInfo(q.profile, slug, false, 0)
        }
        if (q.manage) {
          const info = await readBoardInfo(q.profile, q.board, false, 0)
          if (!info.writable || q.board !== info.board || q.manage.revision !== info.revision)
            throw Error('This board changed or is read only. Refresh before editing.')
          if (q.manage.action === 'rename') {
            const name = q.manage.name.trim()
            if (!name || name.length > 90 || hasSecret(name)) throw Error('Enter a board name.')
            await json(q.profile, `/boards/${seg(info.board)}`, 'PATCH', undefined, { name })
            return readBoardInfo(q.profile, info.board, false, 0)
          }
          if (info.board === 'default' || q.manage.confirm !== info.board)
            throw Error('Type the board ID. The default board cannot be removed.')
          await json(
            q.profile,
            `/boards/${seg(info.board)}`,
            'DELETE',
            q.manage.action === 'remove' ? { delete: 'true' } : undefined,
          )
          return readBoardInfo(q.profile, 'default', false, 0)
        }
        let saved: BoardInfo['saved'] = null
        if (q.create) {
          const info = await readBoardInfo(q.profile, q.board, false, 0)
          if (!info.writable || q.board !== info.board)
            throw Error('This board changed or is read only. Refresh before editing.')
          if (q.create.instance && q.create.instance !== info.instance)
            throw Error('This board was replaced. Review the new board before creating a task.')
          const title = q.create.title.trim(),
            body = q.create.body.trim()
          if (!title || title.length > 240 || body.length > 32000 || hasSecret(title) || hasSecret(body))
            throw Error('Choose a writable board and omit credentials.')
          const problem = buildProblem(q.create)
          if (problem) throw Error(problem)
          const { project, hours, repository, reviewer } = q.create
          // A gateway ignores a field it doesn't know. The card would then finish without its pull request.
          if (repository) throw Error('This gateway can’t hold a card for a pull request yet.')
          if (reviewer && !profiles.known(reviewer)) throw Error('Choose an existing Bot.')
          const build = { ...(project && { project_id: project }), ...(hours && { max_runtime_seconds: hours * 3600 }) }
          const parents = q.create.parents ?? []
          if (!Array.isArray(parents) || parents.length > 40 || new Set(parents).size !== parents.length ||
              parents.some((id) => typeof id !== 'string' || !validTaskId(id)))
            throw Error('Check the selected dependencies.')
          const created = await json(
            q.profile,
            '/tasks',
            'POST',
            info.board !== 'default' ? { board: info.board } : undefined,
            {
              title,
              body,
              assignee: q.create.assignee || null,
              priority: q.create.priority ?? 0,
              triage: q.create.lane !== 'ready',
              goal_mode: q.create.goalMode === true,
              skills: q.create.skills?.length ? q.create.skills : undefined,
              parents,
              ...build,
              idempotency_key: `hq-bot:${q.create.id}`,
            },
          )
          const task = record(created.task)
          const id = string(task.id)
          if (reviewer) {
            // Both keys repeat on a retry, so trying again adds only the card that is missing.
            const review = validTaskId(id) && await json(
              q.profile,
              '/tasks',
              'POST',
              info.board !== 'default' ? { board: info.board } : undefined,
              { title: reviewTitle(title), body: reviewBody(title), assignee: reviewer, priority: q.create.priority ?? 0,
                parents: [id], ...build, idempotency_key: `hq-bot-review:${q.create.id}` },
            ).catch(() => undefined)
            if (!review || !validTaskId(string(record(review.task).id)))
              throw Error('The card was saved without its review card. Try again to add the review.')
          }
          const lane = q.create.lane ?? 'blocked'
          let status = string(task.status)
          if (lane === 'blocked' && validTaskId(id) && status === 'triage') {
            const blocked = await json(
              q.profile,
              `/tasks/${seg(id)}`,
              'PATCH',
              info.board !== 'default' ? { board: info.board } : undefined,
              { status: 'blocked' },
            ).catch(() => undefined)
            const updated = record(blocked?.task)
            if (updated.id === id && updated.status === 'blocked') status = 'blocked'
          }
          saved = { id, status: status || 'unconfirmed', replayed: false }
          if (lane === 'ready' && validTaskId(id)) await nudge(q.profile, info.board)
        }
        const [result, projects] = q.choices
          ? await Promise.all([readBoardInfo(q.profile, q.board, q.archived === true, offset), readProjects(q.profile)])
          : [await readBoardInfo(q.profile, q.board, q.archived === true, offset), undefined]
        if (projects) result.projects = projects
        return saved ? { ...result, saved } : result
      })
    },

    agentTask: async (q: AgentOps['agentTask'][0]): Promise<TaskDetail> => {
      if (!validTaskId(q.id)) throw Error('Select a card on this board.')
      const board = q.board || 'default'
      const query = board !== 'default' ? { board } : undefined
      if (!q.change) return (await readTaskDetail(q.profile, board, q.id)).detail
      return serializedWrite(async () => {
        if (!writable()) throw Error('This board is read only.')
        const { detail, rawTask } = await readTaskDetail(q.profile, board, q.id)
        if (q.change!.revision !== detail.revision)
          throw Error('The task changed. Refresh before editing it.')
        const c = q.change!
        const currentStatus = string(rawTask.status) || 'todo'
        const archivedAction = currentStatus === 'archived' && (c.action === 'delete' || c.action === 'restore')
        const activeAction =
          currentStatus !== 'archived' &&
          (c.action === 'comment' ||
            c.action === 'delete' ||
            c.action === 'reclaim' ||
            c.action === 'attach' ||
            (currentStatus === 'running' && ['assign', 'move', 'block', 'complete'].includes(c.action)) ||
            (currentStatus !== 'running' && !rawTask.claim_lock))
        if (!archivedAction && !activeAction)
          throw Error('This task is running or archived. Refresh after the worker finishes.')
        if (c.action === 'assign' && c.assignee && !profiles.known(c.assignee))
          throw Error('Choose an existing Bot.')
        const checkNote = (raw: string) => {
          const text = typeof raw === 'string' ? raw.trim() : ''
          if (!text || text.length > 16000 || hasSecret(text))
            throw Error('Enter a short note without credentials.')
          return text
        }
        // Hermes answers 409 for a stage it won't move to from here, and for a card that changed. Say which it was.
        const setStatus = (body: Record<string, string>) =>
          json(q.profile, `/tasks/${seg(q.id)}`, 'PATCH', query, body).catch(async (error: unknown) => {
            const now = await readTaskDetail(q.profile, board, q.id).catch(() => undefined)
            throw now?.detail.revision === detail.revision && error instanceof Error && /^The task changed/.test(error.message)
              ? Error(refusedMove) : error
          })
        if (c.action === 'comment') {
          const text = checkNote(c.text)
          await json(q.profile, `/tasks/${seg(q.id)}/comments`, 'POST', query, { body: text })
        } else if (c.action === 'reclaim') {
          if (currentStatus !== 'running') throw Error('Choose a running task.')
          const text = checkNote(c.text)
          await json(q.profile, `/tasks/${seg(q.id)}/reclaim`, 'POST', query, { reason: text })
          await nudge(q.profile, board)
        } else if (c.action === 'attach') {
          if (
            typeof c.name !== 'string' ||
            !c.name ||
            c.name.length > 200 ||
            /[\x00/\\]/.test(c.name)
          )
            throw Error('Select a file.')
          const data = Buffer.from(c.data, 'base64')
          if (!data.length || data.length > 25 * 1024 * 1024) throw Error('Choose a file up to 25 MB.')
          const identity = ensureOwner(q.profile)
          const body = multipartFile(c.name, data)
          await upload({
            profile: 'default',
            path: `${base}/tasks/${seg(q.id)}/attachments`,
            method: 'POST',
            query,
            contentType: body.contentType,
            rawBody: body.rawBody,
            includeDefaultProfile: true,
            timeout: 120_000,
            current: () => (owner('default') ?? owner(q.profile)) === identity,
          })
        } else if (c.action === 'delete') {
          if (currentStatus !== 'archived' && c.from !== currentStatus) throw Error('Archive this card before deleting it.')
          await json(q.profile, `/tasks/${seg(q.id)}`, 'DELETE', query)
          return { ...detail, status: 'deleted', filesLeft: false }
        } else if (c.action === 'edit') {
          const title = c.title.trim(),
            body = c.body.trim()
          if (
            !title ||
            title.length > 240 ||
            body.length > 32000 ||
            typeof c.priority !== 'number' ||
            !Number.isInteger(c.priority) ||
            c.priority <= -100000 ||
            c.priority >= 100000
          )
            throw Error('Check the task title, description and priority.')
          if (
            hasSecret(title) ||
            hasSecret(body) ||
            hasSecret(string(rawTask.title)) ||
            hasSecret(string(rawTask.body))
          )
            throw Error('Edit sensitive task text in its original client.')
          await json(q.profile, `/tasks/${seg(q.id)}`, 'PATCH', query, {
            title,
            body,
            priority: c.priority,
          })
          await nudge(q.profile, board)
        } else if (c.action === 'assign') {
          // A running card is taken from its worker first, as on the iPhone.
          if (currentStatus === 'running')
            await json(q.profile, `/tasks/${seg(q.id)}/reassign`, 'POST', query, { profile: c.assignee || '', reclaim_first: true })
          else await json(q.profile, `/tasks/${seg(q.id)}`, 'PATCH', query, { assignee: c.assignee || '' })
          await nudge(q.profile, board)
        } else if (c.action === 'move') {
          if (!moveLanes.has(c.lane) || c.lane === currentStatus) throw Error('Choose a different stage.')
          if (currentStatus === 'review' && c.lane === 'todo') throw Error('Return a review to Ready first.')
          if (currentStatus === 'running' && c.lane === 'review') throw Error('Choose a different stage.')
          await setStatus({ status: c.lane })
          await nudge(q.profile, board)
        } else if (c.action === 'requeue') {
          const text = checkNote(c.text)
          await json(q.profile, `/tasks/${seg(q.id)}/comments`, 'POST', query, { body: text })
          await json(q.profile, `/tasks/${seg(q.id)}`, 'PATCH', query, { status: 'ready' })
          await nudge(q.profile, board)
        } else if (c.action === 'block') {
          if (currentStatus === 'blocked') throw Error('Choose a different stage.')
          const text = checkNote(c.text)
          await setStatus({ status: 'blocked', block_reason: text })
        } else if (c.action === 'unblock') {
          if (currentStatus !== 'blocked' && currentStatus !== 'scheduled') throw Error('Choose a blocked task.')
          await json(q.profile, `/tasks/${seg(q.id)}`, 'PATCH', query, { status: 'ready' })
          await nudge(q.profile, board)
        } else if (c.action === 'complete') {
          if (currentStatus === 'done') throw Error('Choose an unfinished task.')
          const text = checkNote(c.text)
          await setStatus({ status: 'done', result: text })
          await nudge(q.profile, board)
        } else if (c.action === 'archive') {
          if (!archiveLanes.has(currentStatus) || (currentStatus !== 'done' && c.from !== undefined && c.from !== currentStatus))
            throw Error('Review this task and its dependencies before archiving it.')
          await json(q.profile, `/tasks/${seg(q.id)}`, 'PATCH', query, { status: 'archived' })
        } else if (c.action === 'restore') {
          if (
            currentStatus !== 'archived' ||
            rawTask.claim_lock ||
            !archiveLanes.has(c.lane) ||
            detail.restoreLane !== c.lane
          )
            throw Error('Review the archived task and its original stage.')
          await json(q.profile, `/tasks/${seg(q.id)}`, 'PATCH', query, { status: c.lane })
          await nudge(q.profile, board)
        } else {
          throw Error('Unknown task action.')
        }
        return (await readTaskDetail(q.profile, board, q.id)).detail
      })
    },

    agentCardEstimate: async (q: AgentOps['agentCardEstimate'][0]): Promise<CardEstimate> => {
      if (!validTaskId(q.id)) throw Error('Select a card on this board.')
      const board = q.board || 'default'
      const { detail, rawTask } = await readTaskDetail(q.profile, board, q.id)
      if (q.revision !== detail.revision) throw Error('This card changed. Refresh before estimating.')
      if (hasSecret(string(rawTask.title)) || hasSecret(string(rawTask.body)))
        throw Error('Omit credentials before estimating.')
      const res = await json(
        q.profile,
        `/tasks/${seg(q.id)}/estimate`,
        'POST',
        board !== 'default' ? { board } : undefined,
        {},
        75_000,
      )
      if (res.ok !== true) throw Error('Hermes could not estimate this card. Check the auxiliary model configuration.')
      return {
        tokens: num(res.est_tokens),
        complexity: safe(res.complexity, 40),
        model: safe(res.model, 120),
        rationale: safe(res.rationale, 1200),
      }
    },

    agentCardEvidence: async (q: AgentOps['agentCardEvidence'][0]) => {
      if (!validTaskId(q.id)) throw Error('Select a card on this board.')
      const board = q.board || 'default'
      const { attachments } = await readTaskDetail(q.profile, board, q.id)
      const file = attachments.find((a) => num(a.id) === q.file)
      if (!file) throw Error('Choose an attachment up to 25 MB on this card.')
      const identity = ensureOwner(q.profile)
      const data = await bytes({
        profile: 'default',
        path: `${base}/attachments/${seg(String(q.file))}`,
        query: board !== 'default' ? { board } : undefined,
        includeDefaultProfile: true,
        timeout: 120_000,
        current: () => (owner('default') ?? owner(q.profile)) === identity,
      })
      return { name: safe(file.filename, 200) || 'attachment', data: data.toString('base64') }
    },

    agentChatCards: async ({ profile, refresh }: AgentOps['agentChatCards'][0] & { refresh?: boolean }): Promise<ChatCard[]> => {
      const identity = ensureOwner(profile)
      if (refresh) {
        writeEpoch++
        invalidateChatCards()
      }
      const epoch = writeEpoch
      if (
        !refresh &&
        chatCardsCache &&
        chatCardsCache.identity === identity &&
        chatCardsCache.epoch === epoch &&
        Date.now() - chatCardsCache.at < chatCardsTtlMs
      ) {
        return chatCardsCache.cards
      }
      if (!refresh && chatCardsFlight && chatCardsFlight.identity === identity && chatCardsFlight.epoch === epoch) {
        return chatCardsFlight.promise
      }
      const fetchCards = async (): Promise<ChatCard[]> => {
        const listed = await json(profile, '/boards')
        const slugs = rows(listed.boards).map((b) => string(b.slug)).filter(Boolean)
        const cards: ChatCard[] = []
        const active = new Set(['running', 'review', 'ready', 'todo', 'scheduled'])
        let next = 0
        async function worker() {
          while (next < slugs.length) {
            const slug = slugs[next++]
            const raw = await json(profile, '/board', 'GET', slug !== 'default' ? { board: slug } : undefined).catch(() => undefined)
            if (!raw) continue
            const all = boardTasks(raw, false)
            const byId = new Map(all.map((t) => [string(t.id), t]))
            for (const task of all) {
              const sid = string(task.session_id)
              const status = string(task.status)
              if (!sid || !active.has(status)) continue
              if ((status === 'todo' || status === 'scheduled') && !string(task.assignee)) continue
              const waitingOn =
                status === 'todo' && Array.isArray(task.parents)
                  ? task.parents.map((p) => string(byId.get(string(p))?.title)).find(Boolean) ?? ''
                  : ''
              cards.push({
                board: slug,
                id: string(task.id),
                sessionId: sid,
                title: safe(task.title, 512),
                status: status as ChatCard['status'],
                assignee: string(task.assignee) || null,
                startedAt: typeof task.current_run_started_at === 'number' ? task.current_run_started_at : num(task.started_at) || null,
                createdAt: num(task.created_at) || null,
                waitingOn: safe(waitingOn, 512),
              })
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(3, slugs.length) }, worker))
        if (writeEpoch === epoch && (owner('default') ?? owner(profile)) === identity) {
          chatCardsCache = { identity, epoch, at: Date.now(), cards }
        }
        return cards
      }
      const promise = fetchCards()
      const entry = { identity, epoch, promise }
      if (!refresh) chatCardsFlight = entry
      try {
        return await promise
      } finally {
        if (chatCardsFlight === entry) chatCardsFlight = undefined
      }
    },
  } satisfies {
    [K in 'agentBoard' | 'agentTask' | 'agentCardEstimate' | 'agentCardEvidence' | 'agentChatCards']: (
      q: AgentOps[K][0],
    ) => Promise<AgentOps[K][1]>
  }
}
