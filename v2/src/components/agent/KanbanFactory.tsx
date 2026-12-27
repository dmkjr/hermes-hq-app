import { useMemo } from 'react'
import { CircleAlert, GitPullRequest, Hammer, Lightbulb, SearchCheck, UserRound, type LucideIcon } from 'lucide-react'
import { pretty, type TaskInfo } from '../../shared/agent'
import { factory, factoryLines, factoryStages, type FactoryStage } from '../../shared/factory'
import { runningFor } from '../../shared/kanbanCare'
import { uiText } from '../../shared/localization'
import type { Bot } from '../../shared/types'
import { Face } from '../Face'
import { keyboardContext } from '../ui'

const stages: Record<FactoryStage, { icon: LucideIcon; label: string; empty: string }> = {
  find: { icon: Lightbulb, label: 'Find', empty: 'Nothing waiting' },
  build: { icon: Hammer, label: 'Build', empty: 'No one is building' },
  check: { icon: SearchCheck, label: 'Check', empty: 'Nothing to check' },
  ship: { icon: GitPullRequest, label: 'Ship', empty: 'Nothing finished this week' },
}

/** The same cards by where they stand in the work. Read only: opening a card is how anything changes. */
export function KanbanFactory({ tasks, partial, fallback, now, bots, open, context }: {
  tasks: TaskInfo[]
  /** The board has more cards than this page. */
  partial: boolean
  fallback?: string
  now: number
  bots: Map<string, Bot>
  open: (id: string) => void
  context: (task: TaskInfo) => React.MouseEventHandler
}) {
  const view = useMemo(() => factory(tasks, fallback, now), [tasks, fallback, now])
  function card(row: TaskInfo) {
    const bot = row.assignee ? bots.get(row.assignee) : undefined
    return (
      <button key={row.id} id={'kanban-task-' + row.id} className="kanban-card"
        onContextMenu={context(row)} onKeyDown={keyboardContext}
        onClick={(event) => {
          event.currentTarget.closest('.agent-scroll')?.scrollTo(0, 0)
          open(row.id)
        }}>
        <span className="kanban-title">{row.title}</span>
        {factoryLines(row, fallback, now).map((line) => (
          <span key={line.text} className={'kanban-line' + (line.alert ? ' danger' : line.quiet ? ' quiet' : '')}>{line.text}</span>
        ))}
        <span className="kanban-meta">
          {bot ? <Face bot={bot} size={20} still /> : <UserRound size={16} />}
          <span>{bot ? bot.name : row.assignee ? '@' + row.assignee : uiText('Unassigned')}</span>
          <span>{pretty(row.status)}</span>
        </span>
      </button>
    )
  }
  const facts: [string, string][] = [
    [uiText('Working now'), String(view.working)],
    [uiText('Finished in 7 days'), String(view.finished)],
    [uiText('The 7 days before'), String(view.before)],
    [uiText('Typical time to finish'), view.pace === undefined ? '–' : runningFor(now / 1000 - view.pace, now)],
  ]
  return (
    <div className="kanban-factory" role="region" aria-label={uiText('Factory')}>
      <dl className="kanban-pace">
        {facts.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {partial && <p className="agent-note">{uiText('These numbers cover the cards on this page.')}</p>}
      {view.needs.length > 0 && (
        <section className="kanban-column kanban-needs">
          <h3><CircleAlert size={16} />{uiText('Needs you')}<span>{view.needs.length}</span></h3>
          <div>{view.needs.map(card)}</div>
        </section>
      )}
      <div className="kanban-columns">
        {factoryStages.map((stage) => {
          const { icon: Icon, label, empty } = stages[stage]
          const rows = view.stages[stage]
          return (
            <section className="kanban-column" key={stage} data-stage={stage}>
              <h3><Icon size={16} />{uiText(label)}<span>{rows.length}</span></h3>
              {!rows.length && <p>{uiText(empty)}</p>}
              {rows.map(card)}
              {stage === 'ship' && view.earlier > 0 && (
                <small>{uiText('%@ finished earlier').replace('%@', String(view.earlier))}</small>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
