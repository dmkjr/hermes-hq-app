import { uiText } from '../../shared/localization'
import { useMemo, useState } from 'react'
import {
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CirclePause,
  Clock3,
  Columns3,
  Eye,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import { pretty, type TaskInfo } from '../../shared/agent'
import { useHQ } from '../../store'
import { Face } from '../Face'
import { keyboardContext, Select } from '../ui'
import { DONE_PAGE_STEP, INITIAL_DONE_CAP, latestFirst, visibleColumnRows, type CardRequest } from '../../shared/workCapture'
import { useCardMenu } from './KanbanMenu'
import { cardLine } from '../../shared/kanbanCare'
import { AgentSearch } from './Config'
import { useMinute } from './KanbanCare'
import { KanbanFactory } from './KanbanFactory'
import './kanban.css'

// Keep the four normal stages in view. Hermes can also return workflow-specific stages.
const stages = new Map<string, LucideIcon>([
  ['triage', CircleDashed],
  ['todo', Circle],
  ['scheduled', Clock3],
  ['ready', CircleDashed],
  ['running', CircleDot],
  ['blocked', CirclePause],
  ['review', Eye],
  ['done', CircleCheck],
])
const empty = new Map([
  ['ready', 'No tasks ready to run'],
  ['running', 'No tasks running'],
  ['blocked', 'No blocked tasks'],
  ['done', 'No completed tasks yet'],
])

export type BoardLayout = 'board' | 'list' | 'factory'
const layouts: [BoardLayout, string][] = [['board', 'Board'], ['list', 'List'], ['factory', 'Factory']]

type Props = {
  layout: BoardLayout
  arrange: (layout: BoardLayout) => void
  /** The board has more cards than this page. */
  partial: boolean
  drop?: (task: TaskInfo, status: string) => void
  /** Opens a card on the review of a change. Missing on a read-only board. */
  ask?: (task: TaskInfo, request: CardRequest) => void
  archived?: boolean
  fallback?: string
  tasks: TaskInfo[]
  filtered: TaskInfo[]
  query: string
  search: (q: string) => void
  assignee: string
  filter: (id: string) => void
  reset: () => void
  open: (id: string) => void
  /** Cards shown in Done and Archived. The board keeps it while a card is open. */
  limits: Record<string, number>
  setLimits: (limits: Record<string, number>) => void
}

export function KanbanColumns({
  archived, layout, arrange, partial, drop, ask,
  fallback,
  tasks,
  filtered,
  query,
  search,
  assignee,
  filter,
  reset,
  open,
  limits,
  setLimits,
}: Props) {
  const now = useMinute(tasks.some((row) => row.status === 'running'))
  const list = layout === 'list'
  const [dragged, drag] = useState<TaskInfo>()
  const menu = useCardMenu({ open, ask, fallback })
  const bots = useHQ((s) => s.bots)
  const byID = useMemo(() => new Map(bots.filter((b) => !b.members).map((b) => [b.id, b])), [bots])
  const options: [string, string][] = useMemo(() => {
    const assignees = new Set(tasks.map((row) => row.assignee).filter((id): id is string => !!id))
    if (assignee && assignee !== '-') assignees.add(assignee)
    return [
      ['', 'All assignees'],
      ['-', 'Unassigned'],
      ...Array.from(assignees)
        .sort()
        .map((id): [string, string] => [id, byID.get(id)?.name || '@' + id]),
    ]
  }, [tasks, assignee, byID])
  const { columns, statuses } = useMemo(() => {
    const cols = new Map<string, TaskInfo[]>()
    for (const task of filtered) {
      const column = cols.get(task.status)
      if (column) column.push(task)
      else cols.set(task.status, [task])
    }
    for (const status of ['done', 'archived']) {
      const column = cols.get(status)
      if (column) cols.set(status, latestFirst(column))
    }
    const visible = archived
      ? ['archived']
      : [...new Set([...stages.keys(), ...cols.keys()])].filter(
          (status) => empty.has(status) || cols.has(status) || (!!dragged && ['triage','todo','review'].includes(status)),
        )
    return { columns: cols, statuses: visible }
  }, [filtered, archived, dragged])
  const searching = !!(query || assignee)
  return (
    <>
      {menu.view}
      <div className="agent-filters kanban-filters">
        <AgentSearch label={uiText("Search this board")} value={query} change={search} />
        <Select label={uiText("Filter by assignee")} value={assignee} change={filter} options={options} />
        {!archived && (
          <div className="agent-pills" role="group" aria-label={uiText("Kanban layout")}>
            {layouts.map(([id, label]) => (
              <button key={id} aria-pressed={layout === id} onClick={() => arrange(id)}>{uiText(label)}</button>
            ))}
          </div>
        )}
        <small title={uiText("Boards are shared across Hermes profiles on this Mac")}>
          <UsersRound size={14} /> {uiText("Shared board")}
        </small>
      </div>
      {!filtered.length ? (
        <div className="agent-empty" role="status">
          <Columns3 size={24} />
          {searching ? (
            <>
              {uiText("No matching tasks.")}
              <button className="secondary" onClick={reset}>
                {uiText("Clear filters")}
              </button>
            </>
          ) : (
            <>
              {archived ? uiText("No archived tasks.") : 'No tasks here yet. Choose New task to add one for review.'}
            </>
          )}
        </div>
      ) : layout === 'factory' && !archived ? (
        <KanbanFactory tasks={filtered} partial={partial} fallback={fallback} now={now} bots={byID} open={open}
          context={menu.context} />
      ) : (
        <div className={list ? 'kanban-list' : 'kanban-columns'} role="region" aria-label={list ? 'Kanban list' : uiText("Kanban columns")}>
          {statuses.filter(s => !list || columns.has(s)).map((status) => {
            const Icon = stages.get(status) || Circle
            const rows = columns.get(status) || []
            const limit = limits[status] ?? INITIAL_DONE_CAP
            const { rows: shown, remaining } = visibleColumnRows(status, rows, limit, searching)
            return (
              <section className="kanban-column" key={status} data-status={status}
                onDragOver={e => {
                  if (drop && dragged && dragged.status !== status && !['running', 'scheduled'].includes(status))
                    e.preventDefault()
                }}
                onDrop={e => {
                  e.preventDefault()
                  drag(undefined)
                  const card = dragged && filtered.find(row => row.id === dragged.id && row.status === dragged.status)
                  if (card && card.status !== status) drop?.(card, status)
                }}>
                <h3>
                  <Icon size={16} />
                  {pretty(status)}
                  <span>{rows.length}</span>
                </h3>
                {!rows.length && <p>{dragged ? 'Drop to review' : searching ? uiText("No matches") : empty.get(status)}</p>}
                {shown.map((row) => {
                  const bot = row.assignee && byID.get(row.assignee)
                  const line = cardLine({ ...row, fallback }, now)
                  const name = bot ? bot.name : row.assignee ? '@' + row.assignee : 'Unassigned'
                  return (
                    <button
                      key={row.id}
                      id={'kanban-task-' + row.id}
                      className="kanban-card"
                      draggable={!!drop && !list}
                      onDragStart={e => {
                        drag(row)
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('application/x-hq-card', row.id)
                      }}
                      onDragEnd={() => drag(undefined)}
                      onContextMenu={menu.context(row)}
                      onKeyDown={keyboardContext}
                      onClick={(event) => {
                        event.currentTarget.closest('.agent-scroll')?.scrollTo(0, 0)
                        open(row.id)
                      }}
                    >
                      <span className="kanban-title">{row.title}</span>
                      {row.body && <span className="kanban-body">{row.body}</span>}
                      {line && <span className={'kanban-line' + (line.alert ? ' danger' : '')}>{line.text}</span>}
                      <span className="kanban-meta">
                        {bot ? <Face bot={bot} size={20} still /> : <UserRound size={16} />}
                        <span title={row.assignee ? '@' + row.assignee : undefined}>{name}</span>
                        <span>{uiText("Priority")} {row.priority}</span>
                      </span>
                    </button>
                  )
                })}
                {remaining > 0 && (
                  <button
                    type="button"
                    className="secondary kanban-show-more"
                    onClick={() => setLimits({ ...limits, [status]: limit + DONE_PAGE_STEP })}
                  >
                    {uiText('Show more')} ({remaining})
                  </button>
                )}
              </section>
            )
          })}
        </div>
      )}
    </>
  )
}
