import { uiText } from '../../shared/localization'
import { errorWords } from '../../shared/errorWords'
import { PageActionField } from '../PageActionField'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  CircleHelp,
  Brain,
  Check,
  Clock3,
  Archive,
  Settings2,
  Copy,
  CornerDownLeft,
  History,
  LockKeyhole,
  PenLine,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  SquareTerminal,
  Trash2,
  UserRound,
  X,
} from 'lucide-react'
import type { FeatureProps } from './AgentHub'
import {
  matchWords,
  pretty,
  type CommandResult,
  type BoardCreate,
  type CardEstimate,
  type MemoryChange,
  type MemoryTarget,
} from '../../shared/agent'
import { isRemote } from '../../shared/availability'
import { errorText } from '../../shared/identity'
import { get,set,useHQ } from '../../store'
import { Button, Feedback, Row, Section, Select, Spinner, copy, useResource } from '../ui'
import { SavedCopy } from '../SavedCopy'
import { RestoreDetails, Task } from './Task'
import { KanbanHelp } from './KanbanMenu'
import { AgentSearch } from './Config'
import { BoardManager, KanbanRouting, useBoardUpdates } from './KanbanTools'
import { cardDraft, type CardRequest } from '../../shared/workCapture'
import { buildProblem } from '../../shared/buildCard'
import { KanbanColumns, type BoardLayout } from './KanbanColumns'

export function useAction() {
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [notice, inform] = useState('')
  const pending = useRef(false)
  const run = async (action: () => Promise<void | string>, message?: string) => {
    if (pending.current) return
    pending.current = true
    fail('')
    inform('')
    wait(true)
    try {
      const notice = await action()
      if (message || notice) inform(message || notice || '')
    } catch (e) {
      fail(errorText(e))
    } finally {
      pending.current = false
      wait(false)
    }
  }
  return {
    run,
    busy,
    error,
    reset: () => {
      fail('')
      inform('')
    },
    feedback: error ? (
      <p role="alert" className="danger agent-banner">
        {errorWords(error)}
      </p>
    ) : notice ? (
      <p className="agent-banner" role="status">
        <Check size={15} />
        {errorWords(notice)}
      </p>
    ) : null,
  }
}
export function Refresh({ label, refresh }: { label: string; refresh: () => void }) {
  return <Button plain icon={RefreshCw} size={15} data-page-refresh label={'Refresh ' + label} onClick={refresh} />
}
type Book = MemoryTarget | 'learning'
function Learning({ profile }: { profile: string }) {
  const [q, type] = useState('')
  const resource = useResource(
    () => window.hq.rpc(profile, 'learning.frames', { cols: 80, rows: 18, frames: 1 }),
    [profile],
  )
  const buckets = useMemo(() => {
    const raw = resource.value?.buckets || []
    return raw
      .slice()
      .reverse()
      .map((b) => ({
        bucket: b,
        nodes: b.nodes.filter((n) => matchWords(n.fullLabel + ' ' + n.meta + ' ' + n.body, q)),
      }))
      .filter(({ nodes }) => nodes.length > 0)
  }, [resource.value, q])
  return (
    <>
      <AgentSearch label={uiText("Search learning history")} value={q} change={type} />
      <Feedback {...resource} />
      {resource.value && <p className="agent-copy">{resource.value.count} entries from memory and skills</p>}
      {buckets.map(({ bucket: b, nodes }) => (
        <Section title={b.label + ' · ' + b.date} key={b.index}>
          {nodes.map((n) => (
            <details key={n.id} className="agent-disclosure">
              <summary>{n.fullLabel || n.label}</summary>
              <small>{n.meta}</small>
              <p>{n.body}</p>
            </details>
          ))}
        </Section>
      ))}
      {resource.value && !resource.value.buckets?.length && <p className="agent-empty">{uiText("No learning history yet.")}</p>}
    </>
  )
}
export function Memories(props: FeatureProps) {
  const remote = useHQ((s) => isRemote(s.host))
  return remote ? <Learning profile={props.bot.id} /> : <ProfileMemory {...props} />
}
function ProfileMemory({ bot, go, query, protect, local }: FeatureProps) {
  const profile = bot.id
  const data = useResource(() => window.hq.call('agentMemory', { profile }), [profile])
  const [tab, pick] = useState<Book>(query === 'learning' ? 'learning' : 'memory')
  const [edit, start] = useState<MemoryChange>()
  useEffect(() => {
    if (edit && 'content' in edit && edit.content) protect('note')
    return () => protect()
  }, [edit, protect])
  const [q, type] = useState('')
  const action = useAction()
  const store = tab !== 'learning' ? data.value?.[tab] : undefined
  const notes = useMemo(() => store?.entries.filter((text) => matchWords(text, q)), [store, q])
  const items = [
    ['memory', 'Bot notes', Brain],
    ['user', 'About you', UserRound],
    ['learning', 'Learning history', History],
  ] as const
  const save = () =>
    edit &&
    action.run(
      async () => {
        await window.hq.call('agentMemory', { profile, edit })
        start(undefined)
        data.reload()
      },
      edit.action === 'remove' ? 'Note removed.' : 'Saved in Hermes. New conversations will use this memory.',
    )
  return (
    <>
      <div className="agent-pills">
        {items
          .filter(([id]) => !local || id !== 'learning')
          .map(([id, label, Icon]) => (
            <button
              key={id}
              disabled={!!edit}
              aria-pressed={tab === id}
              onClick={() => {
                pick(id)
                type('')
                action.reset()
              }}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
      </div>
      {tab === 'learning' ? (
        <Learning profile={profile} />
      ) : (
        <>
          <p className="agent-note">
            {tab === 'memory'
              ? uiText("Persistent notes this Bot keeps across conversations.")
              : uiText("Details this Bot remembers about you.")}{' '}
            {uiText("External memory providers keep their own data.")}
          </p>
          {action.feedback}
          <Feedback {...data} />
          {store && (
            <>
              <div className="agent-actions">
                <small>
                  {store.used.toLocaleString()} of {store.limit.toLocaleString()} {uiText("characters")}
                  {!store.enabled ? ' · Off' : ''}
                </small>
                <button className="secondary" onClick={() => go('setup', 'memory')} disabled={!!edit}>
                  {uiText("Provider setup")}
                </button>
                <button className="secondary" onClick={() => go('settings', '#memory')} disabled={!!edit}>
                  <SlidersHorizontal size={14} />
                  {uiText("Memory settings")}
                </button>
                <button
                  className="primary"
                  disabled={!store.enabled || !!edit}
                  onClick={() => {
                    type('')
                    action.reset()
                    start({ action: 'add', target: tab, content: '' })
                  }}
                >
                  <Plus size={14} />
                  {uiText("Add note")}
                </button>
              </div>
              <progress aria-label={uiText("Memory used")} max={Math.max(store.limit, 1)} value={store.used} />
              {edit ? (
                <div className="agent-form">
                  <h3>
                    {edit.action === 'remove'
                      ? uiText("Remove this note?")
                      : edit.action === 'add'
                        ? uiText("New note")
                        : uiText("Edit note")}
                  </h3>
                  {edit.action === 'remove' ? (
                    <p>{edit.original}</p>
                  ) : (
                    <textarea
                      className="field"
                      aria-label={uiText("Note")}
                      autoFocus
                      value={edit.content}
                      onChange={(e) => start({ ...edit, content: e.target.value })}
                    />
                  )}
                  <div className="agent-actions">
                    <button
                      className="secondary"
                      disabled={action.busy}
                      onClick={() => {
                        start(undefined)
                        action.reset()
                      }}
                    >
                      {uiText("Cancel")}
                    </button>
                    <button
                      className="primary"
                      disabled={action.busy || (edit.action !== 'remove' && !edit.content.trim())}
                      onClick={() => void save()}
                    >
                      {action.busy ? <Spinner /> : edit.action === 'remove' ? uiText("Remove note") : uiText("Save note")}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="agent-filters">
                    <AgentSearch value={q} change={type} label={uiText("Find a note")} />
                    <Refresh label={uiText("memory")} refresh={data.reload} />
                  </div>
                  <Section>
                    {notes?.map((note, i) => (
                      <div key={i} className="memory-note">
                        <p>{note}</p>
                        <Button
                          icon={PenLine}
                          label={'Edit note ' + (i + 1)}
                          plain
                          size={14}
                          disabled={!store.enabled}
                          onClick={() => {
                            action.reset()
                            start({ action: 'replace', target: tab, original: note, content: note })
                          }}
                        />
                        <Button
                          icon={Trash2}
                          label={'Remove note ' + (i + 1)}
                          plain
                          size={14}
                          disabled={!store.enabled}
                          onClick={() => {
                            action.reset()
                            start({ action: 'remove', target: tab, original: note })
                          }}
                        />
                      </div>
                    ))}
                  </Section>
                  {!notes?.length && (
                    <div className="agent-empty">
                      <BookOpen size={23} />
                      {q ? uiText("No matching notes.") : uiText("No saved notes here yet.")}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </>
  )
}

export function TaskBoard({ bot, go, protect, workspace = false }: FeatureProps & { workspace?: boolean }) {
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const destination=useRef(get().quickBoardTarget?.profile===bot.id?get().quickBoardTarget:undefined)
  const [board, choose] = useState<string|undefined>(destination.current?.board)
  useEffect(()=>{if(destination.current)set({quickBoardTarget:undefined})},[])
  const [archived, showArchive] = useState(false)
  const [undo, remember] = useState<{
    board: string
    instance: string
    profile: string
    id: string
    revision: string
    title: string
    lane: string
    review?: boolean
  }>()
  const [added, offerUndo] = useState<{ board: string; instance: string; id: string; revision: string; lane: string; title: string }>()
  const [offset, page] = useState(0)
  const [managing, manage] = useState(false)
  const estimates = useRef(new Map<string, Promise<CardEstimate>>())
  const [selected, view] = useState(destination.current?.card || '')
  const [newBoard, createBoard] = useState<{ name: string; slug: string }>()
  const [query, type] = useState(destination.current?.column||'')
  const [assignee, filter] = useState('')
  const [limits, setLimits] = useState<Record<string, number>>({})
  const restoreCard = useRef('')
  const detail = useRef<HTMLDivElement>(null)
  const [task, edit] = useState<BoardCreate>()
  const [layout, arrange] = useState<BoardLayout>('board')
  const [drop, reviewDrop] = useState<CardRequest>()
  const [help, showHelp] = useState(false)
  const bots = useHQ(s => s.bots.length ? s.bots : s.localBots)
  const [quick, capture] = useState('')
  const [fromQuick, setQuick] = useState(false)
  function reviewCard(text: string) {
    if (!current?.writable || readOnly || archived || !text.trim()) return
    setQuick(true)
    edit({ ...cardDraft(text, bots.filter(b => !b.members)), lane: 'blocked', body: '', id: crypto.randomUUID(), instance: current.instance })
    action.reset()
  }
  function resetFilters() {
    type('')
    filter('')
    setLimits({})
    showArchive(false)
    page(0)
  }
  useEffect(() => {
    if (
      (task &&
        (task.title ||
          task.body ||
          task.lane ||
          task.assignee ||
          task.goalMode ||
          task.skills?.length ||
          task.priority ||
          task.parents?.length ||
          task.project ||
          task.hours ||
          task.repository ||
          task.reviewer)) ||
      (newBoard && (newBoard.slug || newBoard.name))
    )
      protect('task')
    return () => protect()
  }, [task, newBoard, protect])
  const profile = bot.id
  const readBoard = async () => ({
    ...(await window.hq.call('agentBoard', { profile, board, archived, offset })),
    requested: board,
  })
  const data = useResource(readBoard, [profile, board, archived, offset])
  const action = useAction()
  const current = useBoardUpdates(
    data.value,
    !!(selected || newBoard || task || managing || action.busy || data.loading),
    readBoard,
    data.value?.board,
  )
  useEffect(() => {
    if (board && current?.requested === board && board !== current.board && !task && !selected && !managing) {
      choose(current.board)
      resetFilters()
    }
  }, [current, board, task, selected, managing])

  const starting = useHQ((s) => s.startForm === 'card')
  useEffect(() => () => { if (get().startForm === 'card') set({ startForm: undefined }) }, [])
  useEffect(() => {
    if (!starting || !current || data.loading) return
    set({ startForm: undefined })
    // Unsaved work keeps its place. Otherwise the form opens over whatever part of the board was showing.
    if (task || newBoard || managing || !current.writable || readOnly) return
    if (archived) resetFilters()
    view('')
    setQuick(false)
    edit({ title: '', body: '', id: crypto.randomUUID(), instance: current.instance })
  }, [starting, current, data.loading])
  useEffect(() => {
    if (selected && current) detail.current?.focus()
    if (selected || managing || newBoard || task || archived) {
      remember(undefined)
      offerUndo(undefined)
    }
  }, [selected, !!current, managing, newBoard, task, archived])
  useEffect(() => {
    remember(undefined)
    offerUndo(undefined)
  }, [board, profile])
  // Takes back a card nothing has touched since it was added. Any later change keeps it on the board.
  function undoAdd() {
    if (!added || !current?.writable || readOnly || current.instance !== added.instance) return
    void action.run(async () => {
      const { board, id, revision, lane } = added
      const now = await window.hq.call('agentTask', { profile, board, id })
      offerUndo(undefined)
      if (now.revision !== revision || now.status !== lane) {
        data.reload()
        return uiText('The card changed. It’s still on the board.')
      }
      const result = await window.hq.call('agentTask', { profile, board, id, change: { action: 'archive', revision, from: lane } })
      data.reload()
      return result.status === 'archived' ? uiText('Card removed') : uiText('Check the board. Undo couldn’t be confirmed.')
    })
  }
  function undoArchive() {
    if (!undo || !current?.writable || current.instance !== undo.instance || profile !== undo.profile) return
    if (undo.lane !== 'done' && !undo.review) return remember({ ...undo, review: true })
    void action.run(async () => {
      const { profile, board, id, revision, lane } = undo
      const result = await window.hq.call('agentTask', {
        profile, board, id, change: { action: 'restore', revision, lane },
      })
      remember(undefined)
      restoreCard.current = id
      data.reload()
      return 'Task restored to ' + pretty(result.status) + '.'
    })
  }
  useEffect(() => {
    if (!current || !restoreCard.current) return
    const card = document.getElementById('kanban-task-' + restoreCard.current)
    const target = card || document.querySelector<HTMLInputElement>('.kanban-filters input')
    target?.focus()
    restoreCard.current = ''
  }, [current])
  const { filtered, states } = useMemo(() => {
    const list =
      current?.tasks.filter(
        (row) =>
          (!assignee || assignee === (row.assignee || '-')) &&
          matchWords([row.id, row.title, row.assignee, row.status, row.body].join(' '), query),
      ) || []
    return { filtered: list, states: [...new Set(list.map((row) => row.status))] }
  }, [current, assignee, query])
  if (managing && current)
    return (
      <BoardManager
        profile={profile}
        info={current}
        protect={protect}
        done={(id) => {
          manage(false)
          if (id) {
            resetFilters()
            choose(id)
            data.reload()
            action.reset()
          }
        }}
      />
    )
  if (selected && current && board && current.board !== board) {
    // The board reader falls back to default if the requested board was archived.
    // Never use a matching id on that other board.
    return <p role="status">{uiText("This board is no longer available.")}</p>
  }
  if (selected && current) {
    const details = (
      <Task
        key={current.board + ':' + selected}
        follow={(id) => {
          detail.current?.closest('.agent-scroll')?.scrollTo(0, 0)
          reviewDrop(undefined)
          view(id)
        }}
        estimates={estimates.current}
        protect={protect}
        id={selected}
        drop={drop}
        onArchive={({ id, title, status, revision, restoreLane }) => {
          if (restoreLane && status === 'archived')
            remember({ board: current.board, instance: current.instance, profile, id, title, revision, lane: restoreLane })
        }}
        board={current.board}
        profile={profile}
        back={() => {
          if (workspace) restoreCard.current = selected
          reviewDrop(undefined)
          view('')
          data.reload()
          action.reset()
        }}
      />
    )
    return workspace ? (
      <div className="kanban-details" role="region" aria-label={uiText("Task details")} tabIndex={-1} ref={detail}>
        {details}
      </div>
    ) : (
      details
    )
  }
  if (newBoard)
    return (
      <div className="agent-form">
        <h3>{uiText("New board")}</h3>
        <label>
          {uiText("Board name")}
          <input
            autoFocus
            className="field"
            value={newBoard.name}
            maxLength={90}
            onChange={(e) =>
              createBoard({
                name: e.target.value,
                slug: e.target.value
                  .toLowerCase()
                  .replace(/[^a-z0-9_-]+/g, '-')
                  .slice(0, 48),
              })
            }
          />
        </label>
        <label>
          {uiText("Board ID")}
          <input
            className="field"
            value={newBoard.slug}
            maxLength={48}
            onChange={(e) => createBoard({ ...newBoard, slug: e.target.value })}
          />
        </label>
        <p>{uiText("Other Hermes profiles on this Mac will be able to use this board.")}</p>
        {action.feedback}
        <div className="agent-actions">
          <button
            className="secondary"
            disabled={action.busy}
            onClick={() => {
              createBoard(undefined)
              action.reset()
            }}
          >
            {uiText("Cancel")}
          </button>
          <button
            className="primary"
            disabled={readOnly || !newBoard.name.trim() || !newBoard.slug || action.busy}
            onClick={() =>
              void action.run(async () => {
                const r = await window.hq.call('agentBoard', { profile, newBoard })
                createBoard(undefined)
                choose(r.board)
                resetFilters()
              }, 'Board created.')
            }
          >
            {uiText("Create board")}
          </button>
        </div>
      </div>
    )
  function create() {
    if (!task || !current?.writable || readOnly) return
    void action.run(async () => {
      const { saved } = await window.hq.call('agentBoard', { profile, board: current.board, create: task })
      if (saved && fromQuick) capture('')
      if (!saved) throw Error('Check the board before trying again.')
      edit(undefined)
      resetFilters()
      data.reload()
      // Undo archives one card. A build card would leave its review waiting for it.
      if (!saved.replayed && !task.reviewer && ['blocked', 'triage'].includes(saved.status)) {
        // The card as it was added. Undo compares against this and nothing older.
        const made = await window.hq.call('agentTask', { profile, board: current.board, id: saved.id }).catch(() => undefined)
        if (made?.status === saved.status && !made.runs.length && !made.comments.length)
          offerUndo({ board: current.board, instance: current.instance, id: saved.id, revision: made.revision, lane: saved.status, title: made.title })
      }
      if (saved.replayed) return 'Task already saved in ' + pretty(saved.status) + '.'
      if ((task.lane ?? 'blocked') === 'blocked' && saved.status !== 'blocked')
        return 'Card saved. Hermes did not confirm Blocked. Check the board before continuing.'
      switch (saved.status) {
        case 'ready': return 'Task queued for dispatch.'
        case 'todo': return (task.parents?.length ?? 0) > 1 ? uiText("Task queued behind its dependencies.") : 'Task queued behind its dependency.'
        case 'triage': return 'Task saved in Triage.'
        case 'blocked': return 'Task saved as blocked. It will wait for you to unblock it.'
        default: return 'Task saved in ' + pretty(saved.status) + '.'
      }
    })
  }
  return (
    <>
      {!workspace && (
        <p className="agent-note">
          Hermes shares Kanban boards across profiles on this machine. Blocked tasks wait for your approval.
        </p>
      )}
      {action.feedback}
      <Feedback {...data} />
      {current && (
        <>
          <SavedCopy at={current.savedAt} reload={data.reload} />
          {undo && current.writable && current.board === undo.board && current.instance === undo.instance &&
            profile === undo.profile && !task && (
              <div className="agent-banner" role="status">
                <span>Archived “{undo.title}”.</span>
                {undo.review && <RestoreDetails lane={undo.lane} />}
                <button className="secondary" disabled={action.busy} onClick={undoArchive}>
                  {undo.review ? 'Restore to ' + pretty(undo.lane) : 'Undo archive'}
                </button>
                <Button plain icon={X} label={uiText("Dismiss archive notice")} disabled={action.busy} onClick={() => remember(undefined)} />
              </div>
            )}
          {added && current.writable && !readOnly && current.board === added.board && current.instance === added.instance && !task && (
            <div className="agent-banner" role="status">
              <span>{uiText('Added “%@”').replace('%@', () => added.title)}</span>
              <button className="secondary" disabled={action.busy} onClick={undoAdd}>{uiText('Undo')}</button>
              <Button plain icon={X} label={uiText('Dismiss')} disabled={action.busy} onClick={() => offerUndo(undefined)} />
            </div>
          )}
          <div className={'agent-actions left' + (workspace ? ' kanban-actions' : '')}>
            {!task ? (
              <Select
                label={uiText("Kanban board")}
                options={current.boards.map((b) => [b.slug, b.name])}
                value={current.board}
                change={(b) => {
                  capture('')
                  choose(b)
                  resetFilters()
                  action.reset()
                }}
              />
            ) : (
              <span>{current.boards.find((b) => b.slug === current.board)?.name}</span>
            )}
            {!task && (
              <>
                <Refresh label={uiText("Kanban")} refresh={data.reload} />
                <Button plain icon={Settings2} label={uiText("Manage boards")} disabled={!!current.savedAt} onClick={() => manage(true)} />
                <Button
                  plain
                  icon={Archive}
                  label={archived ? uiText("Show active tasks") : uiText("Show archived tasks")}
                  aria-pressed={archived}
                  onClick={() => {
                    resetFilters()
                    showArchive(!archived)
                    action.reset()
                  }}
                />
                {archived && <span>{uiText("Archived")}</span>}
                {!current.writable && <span>{uiText("Read only")}</span>}
              </>
            )}
            {!task && <Button plain icon={CircleHelp} label={uiText("How Kanban Works")} onClick={() => showHelp(true)} />}
            {help && <KanbanHelp close={() => showHelp(false)} />}
            {workspace ? (
              <Button
                plain
                icon={SquareTerminal}
                size={16}
                label={uiText("Board commands")}
                onClick={() => go('console', 'kanban')}
                disabled={!!task}
              />
            ) : null}
            <span className="spacer" />
            {!workspace && (
              <button className="secondary" onClick={() => go('console', 'kanban')} disabled={!!task}>
                {uiText("Board commands")}
              </button>
            )}
            <button
              className="secondary"
              disabled={!!task || readOnly}
              onClick={() => {
                action.reset()
                createBoard({ name: '', slug: '' })
              }}
            >
              {uiText("New board")}
            </button>
            <button
              className="primary"
              disabled={!!task || !current.writable || archived}
              onClick={() => {
                setQuick(false)
                edit({ title: '', body: '', id: crypto.randomUUID(), instance: current.instance })
                action.reset()
              }}
            >
              <Plus size={15} />
              {uiText("New task")}
            </button>
          </div>
          {task ? (
            <div className="agent-form">
              {workspace && <p>{uiText("This board is shared across profiles on this Mac.")}</p>}
              <input
                maxLength={240}
                aria-label={uiText("Task title")}
                placeholder={uiText("Task title")}
                className="field"
                value={task.title}
                autoFocus
                onChange={(e) => edit({ ...task, title: e.target.value })}
              />
              <textarea
                className="field"
                placeholder={uiText("Details")}
                aria-label={uiText("Task details")}
                maxLength={32000}
                value={task.body}
                onChange={(e) => edit({ ...task, body: e.target.value })}
              />
              {fromQuick && quick && task.title !== quick && <button className="secondary"
                onClick={() => edit({ ...task, title: quick, assignee: undefined, priority: undefined })}>{uiText("Keep as typed")}</button>}
              <KanbanRouting task={task} info={current} edit={edit} profile={profile} />
              <div className="agent-actions">
                <button disabled={action.busy} className="secondary" onClick={() => edit(undefined)}>
                  {uiText("Cancel")}
                </button>
                <button
                  disabled={action.busy || !current.writable || !task.title.trim() || !Number.isSafeInteger(task.priority ?? 0) || !!buildProblem(task)}
                  className="primary"
                  onClick={create}
                >
                  {action.busy ? <Spinner /> : task.lane === 'ready' ? uiText("Queue task") : uiText("Save task")}
                </button>
              </div>
            </div>
          ) : workspace ? (
            <>
            {current.writable && !readOnly && !archived && <form className="agent-actions left"
              onSubmit={e => { e.preventDefault(); reviewCard(quick) }}>
              <input className="field" aria-label={uiText("Quick add card")} maxLength={240} value={quick}
                onChange={e => capture(e.target.value)} placeholder="Task, @Bot, high priority" />
              <button className="secondary" disabled={!quick.trim()}>{uiText("Review card")}</button>
            </form>}
            <KanbanColumns
              key={current.instance}
              layout={layout}
              arrange={arrange}
              partial={current.more || offset > 0}
              drop={!current.writable || archived || readOnly ? undefined : (card, lane) => {
                reviewDrop({ status: card.status, lane })
                view(card.id)
              }}
              ask={!current.writable || readOnly ? undefined : (card, request) => {
                reviewDrop(request)
                view(card.id)
              }}
              archived={archived}
              fallback={current.fallback}
              tasks={current.tasks}
              filtered={filtered}
              query={query}
              search={type}
              assignee={assignee}
              filter={filter}
              reset={() => {
                type('')
                filter('')
              }}
              open={view}
              limits={limits}
              setLimits={setLimits}
            />
            <PageActionField page="kanban" query={query} search={type}
              create={!current.writable || archived ? undefined : { label: 'Quick add card', text: quick, write: capture,
                limit: 240, review: () => reviewCard(quick) }} />
            </>
          ) : (
            <AgentSearch label={uiText("Search this board")} value={query} change={type} />
          )}
          {!workspace && !states.length && (
            <p className="agent-empty">
              {query ? uiText("No matching tasks.") : uiText("There are no active tasks on this board.")}
            </p>
          )}
          {!workspace &&
            states.map((status) => {
              const rows = filtered.filter((row) => row.status === status)
              return (
                <Section key={status} title={pretty(status) + ' · ' + rows.length}>
                  {rows.map((row) => (
                    <Row
                      key={row.id}
                      detail={
                        (row.assignee ? '@' + row.assignee : 'Unassigned') + ' · Priority ' + row.priority
                      }
                      action={() => {
                        view(row.id)
                        document.querySelector('.agent-scroll')?.scrollTo(0, 0)
                      }}
                    >
                      {row.title}
                    </Row>
                  ))}
                </Section>
              )
            })}
          {!task && (offset > 0 || current.more) && (
            <div className="agent-actions">
              <small>{uiText("Page")} {1 + offset / 500} · Filters apply to this page</small>
              <button className="secondary" disabled={!offset} onClick={() => page(offset - 500)}>
                {uiText("Previous page")}
              </button>
              <button className="secondary" disabled={!current.more} onClick={() => page(offset + 500)}>
                {uiText("Next page")}
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}

export function Console({ bot, query, go, invalidate }: FeatureProps) {
  const profile = bot.id
  const list = useResource(() => window.hq.call('agentCommands', { profile }), [profile])
  const [q, type] = useState(query?.startsWith('>') ? '' : query || '')
  const [line, input] = useState(query?.startsWith('>') ? query.slice(1) : '')
  const [answer, show] = useState<CommandResult>()
  const [last, remember] = useState('')
  const action = useAction()
  const field = useRef<HTMLInputElement>(null)
  const matches = list.value?.filter((c) => matchWords(c.name + ' ' + c.summary + ' ' + c.usage, q)) || []
  const run = (confirmed = false) => {
    if (action.busy || !line.trim()) return
    const command = line.trim()
    if (confirmed && (!answer || answer.status !== 'confirm_required' || command !== last)) return
    show(undefined)
    remember(command)
    void action.run(async () => {
      const reply = await window.hq.call('agentRun', { profile, line: command, confirmed })
      show(reply.status === 'clear' || reply.status === 'exit' ? undefined : reply)
      if (reply.status === 'exit') go('settings')
      if (confirmed && reply.status === 'ok') invalidate()
    })
  }
  return (
    <>
      <p className="agent-note">
        Run a command from Hermes’ own catalog for <strong>@{profile}</strong>. Some commands affect the whole
        machine. For credentials, use the interactive setup.
      </p>
      <form
        className="agent-console"
        onSubmit={(e) => {
          e.preventDefault()
          run()
        }}
      >
        <SquareTerminal size={16} />
        <span>hermes</span>
        <input
          aria-label={uiText("Hermes command")}
          ref={field}
          value={line}
          disabled={action.busy}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={uiText("e.g. version")}
          onChange={(e) => {
            input(e.target.value)
            show(undefined)
            action.reset()
          }}
        />
        <button
          className="primary"
          type="submit"
          disabled={!line.trim() || action.busy || answer?.status === 'confirm_required'}
        >
          {action.busy ? (
            <Spinner />
          ) : (
            <>
              <CornerDownLeft size={14} />
              {uiText("Run")}
            </>
          )}
        </button>
      </form>
      {action.feedback}
      {answer?.status === 'confirm_required' ? (
        <div className="agent-form">
          <h3>
            <ShieldCheck size={16} /> Confirm for {bot.name}
          </h3>
          <p>{answer.confirmation || 'Allow this change?'}</p>
          <code>{last}</code>
          <div className="agent-actions">
            <button className="secondary" onClick={() => show(undefined)}>
              {uiText("Cancel")}
            </button>
            <button className="primary" onClick={() => run(true)}>
              Confirm command
            </button>
          </div>
        </div>
      ) : (
        answer && (
          <div className="console-output">
            <div className="agent-actions">
              <small>{answer.status === 'error' ? 'Command failed' : uiText("Command result")}</small>
              <Button
                icon={Copy}
                plain
                size={14}
                label={uiText("Copy command result")}
                onClick={() => void copy(answer.output)}
              />
              <Button icon={X} plain size={14} label={uiText("Clear result")} onClick={() => show(undefined)} />
            </div>
            <pre className={answer.status === 'error' ? 'danger' : ''} role="status">
              {answer.output || 'Completed.'}
            </pre>
          </div>
        )
      )}
      <div className="agent-filters">
        <AgentSearch value={q} change={type} label={uiText("Search commands")} />
        <Refresh label={uiText("command list")} refresh={list.reload} />
      </div>
      <Feedback {...list} />
      {list.value && (
        <>
          <div className="scope-summary">
            <small>{matches.length} {uiText("commands")}</small>
            <small>
              <LockKeyhole size={12} /> {uiText("Confirmation required")}
            </small>
          </div>
          {!matches.length && <p className="agent-empty">{uiText("No commands match this search.")}</p>}
          <Section className="console-list">
            {matches.map((c) => (
              <Row
                key={c.name}
                detail={c.summary}
                action={() => {
                  input(c.name + (c.usage !== c.name ? ' ' : ''))
                  show(undefined)
                  action.reset()
                  field.current?.focus()
                }}
                right={
                  c.mutating ? (
                    <LockKeyhole size={14} aria-label={uiText("Confirmation required")} />
                  ) : (
                    <CornerDownLeft size={14} />
                  )
                }
              >
                <code>{c.usage}</code>
              </Row>
            ))}
          </Section>
        </>
      )}
      <Section>
        <Row icon={SquareTerminal} action={() => go('setup')}>
          Interactive setup and sign-in
        </Row>
        <Row icon={BookOpen} action={() => go('setup', 'help')}>
          {uiText("Full CLI reference")}
        </Row>
      </Section>
      <p className="agent-copy">
        <Clock3 size={14} /> Closing this panel clears the displayed output. It does not undo a command.
      </p>
    </>
  )
}
