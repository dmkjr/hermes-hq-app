import { uiText } from '../../shared/localization'
import { windowHidden, onVisibilityChange, offVisibilityChange } from '../../windowVisibility'
import { useEffect, useState } from 'react'
import { buildProblem, maxHours } from '../../shared/buildCard'
import { matchWords, type BoardCreate, type BoardEdit, type BoardInfo } from '../../shared/agent'
import { get, useHQ } from '../../store'
import { Row, Section, Select, useResource } from '../ui'
import { AgentSearch } from './Config'
import { useAction } from './Workspace'

// Keep the current rows in place for background reads. An explicit refresh
// retains the parent resource's normal progress, retry and focus behavior.
export function useBoardUpdates<T extends { writable: boolean; board?: string }>(
  initial: T | undefined,
  paused: boolean,
  read: () => Promise<T>,
  board?: string,
) {
  const readOnly = useHQ((s) => s.host?.readOnly)
  const [fresh, update] = useState<{ initial: T; current: T }>()
  const current = fresh && fresh.initial === initial ? fresh.current : initial
  const watching = current?.board ?? board
  useEffect(() => {
    if (!initial || paused) return
    let closed = false
    let reading = false
    let pending = false
    let lastFocusRefresh = 0
    async function refresh() {
      if (closed || reading || windowHidden()) return
      lastFocusRefresh = Date.now()
      reading = true
      try {
        const current = await read()
        if (!closed) update({ initial: initial!, current })
      } catch {
        /* Keep a visible board during a temporary disconnect. Manual refresh reports errors. */
      } finally {
        reading = false
        if (pending) {
          pending = false
          void refresh()
        }
      }
    }
    function focusRefresh() {
      if (Date.now() - lastFocusRefresh < 300) return
      void refresh()
    }
    function watch() {
      if (watching) void window.hq.call('watchBoard', { board: watching }).catch(() => {})
    }
    const stop = window.hq.listen((event) => {
      // The shared plugin socket uses the gateway's primary profile even
      // when the currently selected workspace Bot is a different profile.
      if (
        event.kind === 'awake' ||
        (event.kind === 'connection' && event.profile === 'default' && event.state === 'online')
      ) {
        watch()
      } else if (event.kind !== 'boardChanged' || event.board !== watching) return
      // This read may already have taken its snapshot. Coalesce later events
      // into a single follow-up read, scoped to the same visible board or card.
      if (reading) pending = true
      else void refresh()
    })
    watch()
    const id = setInterval(refresh, 20000)
    window.addEventListener('focus', focusRefresh)
    onVisibilityChange(focusRefresh)
    return () => {
      closed = true
      stop()
      if (watching) void window.hq.call('watchBoard', {}).catch(() => {})
      clearInterval(id)
      window.removeEventListener('focus', focusRefresh)
      offVisibilityChange(focusRefresh)
    }
  }, [initial, paused, watching])
  // The helper reports file permissions. The gateway can also be read only
  // on this Mac, even when the underlying SQLite file is writable.
  return current?.writable && readOnly ? { ...current, writable: false } : current
}

// Count and verify every page, including the archive, against the board
// revision that the helper will recheck under its write lock.
async function reviewBoard(profile: string, { board, instance, boards }: BoardInfo) {
  const original = boards.find((b) => b.slug === board)?.name
  let revision: string | undefined
  const pages: string[] = []
  let count = 0
  for (const archived of [false, true]) {
    let offset = 0
    for (;;) {
      const page = await window.hq.call('agentBoard', { profile, board, archived, offset })
      if (page.board !== board || page.instance !== instance || page.boards.find((b) => b.slug === board)?.name !== original)
        throw Error('This board changed. Close Manage boards and review it again.')
      if (!page.writable || get().host?.readOnly) throw Error('This board is read only.')
      revision ??= page.revision
      if (page.revision !== revision) throw Error('The tasks changed. Review this board before confirming again.')
      // Retain a digest per page instead of holding every card in memory.
      const bytes = new TextEncoder().encode(JSON.stringify(page.tasks))
      pages.push(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join())
      count += page.tasks.length
      if (!page.more) break
      if (!page.tasks.length) throw Error('Could not check all tasks on this board.')
      offset += page.tasks.length
    }
  }
  if (!revision) throw Error('Could not verify this board.')
  return { count, signature: pages.join('|'), revision }
}

export function BoardManager({
  profile,
  info,
  done,
  protect,
}: {
  profile: string
  info: BoardInfo
  done: (id?: string) => void
  protect: (what?: 'task') => void
}) {
  const { board, boards, writable, revision } = info
  const original = boards.find((b) => b.slug === board)?.name || board
  const [q, search] = useState('')
  const [name, rename] = useState(original)
  const [removing, remove] = useState<{ action: 'archive' | 'remove'; count: number; signature: string; revision: string }>()
  const [confirm, type] = useState('')
  const action = useAction()
  const dirty = name !== original || !!confirm
  const matches = boards.filter((b) => matchWords(b.name + ' ' + b.slug, q))
  useEffect(() => {
    if (dirty) protect('task')
    return () => protect()
  }, [dirty, protect])
  useEffect(() => {
    if (!writable) {
      remove(undefined)
      type('')
    }
  }, [writable])
  function review(kind: 'archive' | 'remove') {
    void action.run(async () => {
      const review = await reviewBoard(profile, info)
      remove({ action: kind, ...review })
    })
  }
  function submit(manage: BoardEdit) {
    if (!writable) return
    void action.run(async () => {
      try {
        if (manage.action !== 'rename') {
          const latest = await reviewBoard(profile, info)
          if (latest.signature !== removing?.signature || latest.revision !== manage.revision)
            throw Error('The tasks changed. Review this board before confirming again.')
        }
        const result = await window.hq.call('agentBoard', { profile, board, manage })
        done(result.board)
      } catch (error) {
        // Every failure ends the destructive confirmation, even a failed
        // page read or a concurrent edit while the write lock was pending.
        remove(undefined)
        type('')
        throw error
      }
    })
  }
  return (
    <div className="agent-form">
      <h3>{uiText("Manage boards")}</h3>
      <AgentSearch label={uiText("Find a board")} value={q} change={search} />
      <Section title={uiText("Shared boards")}>
        {!matches.length && (
          <Row>
            <span role="status">{uiText("No matching boards.")}</span>
          </Row>
        )}
        {matches.map((b) => (
          <Row
            key={b.slug}
            detail={b.slug}
            action={!dirty && !action.busy && b.slug !== board ? () => done(b.slug) : undefined}
            right={b.slug === board ? <small>{uiText("Selected")}</small> : undefined}
          >
            {b.name}
          </Row>
        ))}
      </Section>
      <label>
        {uiText("Board name")}
        <input
          className="field"
          maxLength={90}
          value={name}
          disabled={!writable || !!removing || action.busy}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      {board === 'default' ? (
        <p>{uiText("The default board always stays available.")}</p>
      ) : !writable ? (
        <p>{uiText("This board is read only.")}</p>
      ) : removing ? (
        <>
          <p>
            {removing.action === 'archive' ? uiText("Archive") : 'Permanently delete'} “{original}” and its{' '}
            {removing.count.toLocaleString()} {removing.count === 1 ? uiText("task") : 'tasks'} for every profile.{' '}
            {removing.action === 'archive'
              ? 'Hermes keeps an archived copy with the evidence.'
              : 'This also deletes the evidence.'}
          </p>
          <label>
            {uiText("Type")} {board} to confirm
            <input
              className="field"
              autoFocus
              disabled={action.busy}
              value={confirm}
              onChange={(e) => type(e.target.value)}
            />
          </label>
        </>
      ) : null}
      {action.feedback}
      {action.busy && <p role="status">{uiText("Checking board…")}</p>}
      <div className="agent-actions">
        {!removing && board !== 'default' && writable && (
          <>
            <button className="secondary" disabled={dirty || action.busy} onClick={() => review('archive')}>
              {uiText("Archive board")}
            </button>
            <button
              className="secondary danger"
              disabled={dirty || action.busy}
              onClick={() => review('remove')}
            >
              {uiText("Delete board")}
            </button>
          </>
        )}
        <span className="spacer" />
        <button
          className="secondary"
          disabled={action.busy}
          onClick={() => {
            if (removing) {
              remove(undefined)
              type('')
            } else done()
          }}
        >
          {uiText("Cancel")}
        </button>
        {removing && writable ? (
          <button
            className="primary"
            disabled={action.busy || confirm !== board}
            onClick={() => submit({ action: removing.action, confirm, revision: removing.revision })}
          >
            {removing.action === 'archive' ? uiText("Confirm archive") : uiText("Permanently delete board")}
          </button>
        ) : (
          <button
            className="primary"
            disabled={!writable || action.busy || !name.trim() || name.trim() === original}
            onClick={() => submit({ action: 'rename', revision, name })}
          >
            {uiText("Save name")}
          </button>
        )}
      </div>
    </div>
  )
}

/** A build card is an ordinary card with a project, a time limit and a second card that reviews it. */
function KanbanBuild({ task, board, profile, edit }: {
  task: BoardCreate
  board: string
  profile: string
  edit: (t: BoardCreate) => void
}) {
  const bots = useHQ((s) => (s.bots.length ? s.bots : s.localBots))
  const [open, show] = useState(false)
  // Read once when someone opens this, not on every refresh of the board.
  const choices = useResource(
    async () => (open ? await window.hq.call('agentBoard', { profile, board, choices: true }) : undefined),
    [open, profile, board],
  )
  const { projects = [], contracts } = choices.value ?? {}
  const problem = buildProblem(task)
  return (
    <details className="kanban-build" onToggle={(e) => e.currentTarget.open && show(true)}>
      <summary>{uiText("Build options")}</summary>
      <div className="kanban-routing">
        {projects.length > 0 && (
          <div>
            {uiText("Project")}
            <Select
              label={uiText("Project")}
              value={task.project || ''}
              change={(project) => edit({ ...task, project })}
              options={[['', uiText("Board default")], ...projects.map((p): [string, string] => [p.id, p.name])]}
            />
          </div>
        )}
        <div>
          {uiText("Review by")}
          <Select
            label={uiText("Review by")}
            value={task.reviewer || ''}
            change={(reviewer) => edit({ ...task, reviewer })}
            options={[
              ['', uiText("No review card")],
              ...bots.filter((b) => !b.members).map((b): [string, string] => [b.id, b.name + ' · @' + b.id]),
            ]}
          />
        </div>
        <label>
          {uiText("Time limit in hours")}
          <input
            className="field"
            type="number"
            min="1"
            max={maxHours}
            step="1"
            placeholder={uiText("No limit")}
            value={task.hours == null || Number.isNaN(task.hours) ? '' : task.hours}
            onChange={(e) => edit({ ...task, hours: e.target.value ? e.target.valueAsNumber : undefined })}
          />
        </label>
        {contracts && (
          <label>
            {uiText("Pull request repository")}
            <input
              className="field"
              placeholder="owner/name"
              maxLength={140}
              spellCheck={false}
              value={task.repository ?? ''}
              onChange={(e) => edit({ ...task, repository: e.target.value.trim() || undefined })}
            />
          </label>
        )}
      </div>
      {problem && <p role="alert">{uiText(problem)}</p>}
      {task.reviewer && <p>{uiText("Adds a review card that starts when this card is done.")}</p>}
      {task.repository && !problem && <p>{uiText("The card finishes only when its pull request passes its required checks.")}</p>}
    </details>
  )
}

export function KanbanRouting({
  task,
  info,
  profile,
  edit,
}: {
  task: BoardCreate
  info: BoardInfo
  profile: string
  edit: (t: BoardCreate) => void
}) {
  const bots = useHQ((s) => (s.bots.length ? s.bots : s.localBots))
  const [skills, type] = useState('')
  const dependencies = info.tasks.filter((t) => t.status !== 'done' && t.status !== 'archived')
  const parents = task.parents ?? []
  const titles = new Map<string, number>()
  for (const { title } of dependencies) titles.set(title, (titles.get(title) ?? 0) + 1)
  return (
    <>
      <div className="kanban-routing">
        <div>
          {uiText("Starting stage")}
          <Select
            label={uiText("Starting stage")}
            value={task.lane || 'blocked'}
            change={(v) => edit({ ...task, lane: v as BoardCreate['lane'] })}
            options={[
              ['blocked', uiText("Blocked")],
              ['triage', uiText("Triage")],
              ['ready', uiText("Ready")],
            ]}
          />
        </div>
        <div>
          {uiText("Assignee")}
          <Select
            label={uiText("New task assignee")}
            value={task.assignee || ''}
            change={(assignee) => edit({ ...task, assignee })}
            options={[
              ['', uiText("Unassigned")],
              ...bots.filter((b) => !b.members).map((b): [string, string] => [b.id, b.name + ' · @' + b.id]),
            ]}
          />
        </div>
        <label>
          {uiText("Priority")} <small>{uiText("(higher first)")}</small>
          <input
            className="field"
            type="number"
            aria-label={uiText("Priority")}
            title={uiText("Higher numbers go first")}
            min="-99999"
            max="99999"
            step="1"
            value={Number.isNaN(task.priority) ? '' : (task.priority ?? 0)}
            onChange={(e) => edit({ ...task, priority: e.target.valueAsNumber })}
          />
        </label>
        <label>
          {uiText("Skills")}
          <input
            className="field"
            placeholder={uiText("Comma-separated names")}
            value={skills}
            maxLength={1400}
            onChange={(e) => {
              type(e.target.value)
              edit({
                ...task,
                skills: [
                  ...new Set(
                    e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  ),
                ],
              })
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!task.goalMode}
            onChange={(e) => edit({ ...task, goalMode: e.target.checked })}
          />{' '}
          {uiText("Goal mode")}
        </label>
      </div>
      <details className="kanban-depends">
        <summary>{uiText("Depends on (%@)").replace('%@', String(parents.length))}</summary>
        {parents.length > 0 && (
          <button type="button" className="secondary" onClick={() => edit({ ...task, parents: [] })}>{uiText("Clear dependencies")}</button>
        )}
        {!dependencies.length && <p>{uiText("No open tasks on this board.")}</p>}
        <div>
          {dependencies.map(({ id, title }) => (
            <label key={id}>
              <input type="checkbox" checked={parents.includes(id)} disabled={!parents.includes(id) && parents.length >= 40}
                onChange={(e) => edit({ ...task, parents: e.target.checked ? [...parents, id] : parents.filter((p) => p !== id) })} />
              <span>{titles.get(title) === 1 ? title : title + ' · ' + id}</span>
            </label>
          ))}
        </div>
      </details>
      <KanbanBuild task={task} board={info.board} profile={profile} edit={edit} />
      {task.goalMode && <p>{uiText("Hermes can take multiple turns to reach the goal.")}</p>}
      <p>
        {task.lane === 'ready'
          ? task.parents?.length
            ? parents.length > 1 ? uiText("Hermes can dispatch this task as soon as every dependency is complete. Model and tool charges may apply.")
              : 'Hermes can dispatch this task as soon as its dependency is complete. Model and tool charges may apply.'
            : 'Hermes can dispatch this task immediately. Model and tool charges may apply.'
          : task.lane === 'triage'
            ? 'Starts in Triage for review.'
            : 'Stays blocked until you unblock it.'}
      </p>
    </>
  )
}
