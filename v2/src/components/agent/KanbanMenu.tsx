import { useState } from 'react'
import {
  Archive,
  ArrowRightCircle,
  ArrowUpRight,
  Inbox,
  Play,
  RotateCcw,
  Trash2,
  UserRound,
} from 'lucide-react'
import { pretty, type TaskInfo } from '../../shared/agent'
import { uiText } from '../../shared/localization'
import { menuLanes, quickMove, type CardRequest } from '../../shared/workCapture'
import { useHQ } from '../../store'
import { Dialog, Menu, menuGroups, type Action, type MenuPoint } from '../ui'

/** The board's default Bot runs a card nobody has. */
export const nobodyWords = (fallback?: string) =>
  fallback ? uiText('%@ (default)').replace('%@', () => fallback) : uiText('No One')

/** Right-click, Shift+F10 or the context-menu key on a card. */
export function useCardMenu({
  open,
  ask,
  fallback,
}: {
  open: (id: string) => void
  /** Missing on a board that can't be changed. */
  ask?: (card: TaskInfo, request: CardRequest) => void
  fallback?: string
}) {
  const [menu, show] = useState<{ card: TaskInfo; at: MenuPoint }>()
  const bots = useHQ((s) => (s.bots.length ? s.bots : s.localBots))
  const name = (id: string) => bots.find((b) => b.id === id)?.name || id
  function items(card: TaskInfo): Action[] {
    const { status } = card
    const first: Action[] = [{ label: uiText('Open Task'), icon: ArrowUpRight, action: () => open(card.id) }]
    if (!ask) return first
    const send = (request: CardRequest) => () => ask(card, request)
    const quick = quickMove(status),
      lanes = menuLanes(status)
    const running = status === 'running',
      archived = status === 'archived'
    return menuGroups(
      first,
      [
        ...(quick
          ? [
              {
                label: uiText(quick),
                icon: quick === 'Unblock' ? Play : quick === 'Reopen' ? RotateCcw : ArrowRightCircle,
                action: send(quick === 'Unblock' ? { status, action: 'unblock' } : { status, lane: 'ready' }),
              },
            ]
          : []),
        ...(lanes.length
          ? [
              {
                label: uiText('Move To'),
                icon: Inbox,
                sub: lanes.map((lane) => ({ label: uiText(pretty(lane)), action: send({ status, lane }) })),
              },
            ]
          : []),
        ...(archived
          ? []
          : [
              {
                label: uiText('Assign To'),
                icon: UserRound,
                sub: [
                  ...bots
                    .filter((b) => !b.members)
                    .map((b): Action => ({
                      label: b.name,
                      choice: 'radio',
                      checked: card.assignee === b.id,
                      action: card.assignee === b.id ? undefined : send({ status, assign: b.id }),
                    })),
                  {
                    label: nobodyWords(fallback && name(fallback)),
                    divider: true,
                    choice: 'radio' as const,
                    checked: !card.assignee,
                    action: card.assignee ? send({ status, assign: '' }) : undefined,
                  },
                ],
              },
            ]),
      ],
      [
        ...(running || archived
          ? []
          : [{ label: uiText('Archive'), icon: Archive, action: send({ status, action: 'archive' }) }]),
        {
          label: uiText('Delete Task…'),
          icon: Trash2,
          danger: true,
          action: send({ status, action: 'delete' }),
        },
      ],
    )
  }
  return {
    view: menu && <Menu at={menu.at} items={items(menu.card)} close={() => show(undefined)} />,
    context: (card: TaskInfo) => (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault()
      show({ card, at: { x: event.clientX, y: event.clientY } })
    },
  }
}

const help = [
  ['blocked', 'Waiting on something, often you.'],
  ['triage', 'A bot turns the idea into a proper task first.'],
  ['todo', 'Waits until the tasks it depends on are done.'],
  ['scheduled', 'Waiting for its scheduled time.'],
  ['ready', 'The assigned bot picks it up within a minute.'],
  ['running', 'A bot is working on it.'],
  ['review', 'A bot is checking the work.'],
  ['done', 'Finished. The result is on the task.'],
]
export function KanbanHelp({ close }: { close: () => void }) {
  return (
    <Dialog label={uiText('How Kanban Works')} header onClose={close}>
      <div className="dialog-body kanban-help">
        <p>
          {uiText(
            'You don’t run the tasks; your bots do. Put a task in Ready with someone assigned and that bot picks it up within a minute.',
          )}
        </p>
        <dl>
          {help.map(([status, words]) => (
            <div key={status}>
              <dt>
                {uiText(pretty(status))}
                {['scheduled', 'running', 'review'].includes(status) && (
                  <small>{uiText('Set by the board')}</small>
                )}
              </dt>
              <dd>{uiText(words)}</dd>
            </div>
          ))}
        </dl>
        <p>
          {uiText(
            'Right-click a task for Move To, Assign To and Delete, or drag it to another column. You review each change before it is sent.',
          )}
        </p>
        <p>{uiText('Kanban can stay in the sidebar or in More. To choose, use Edit pins.')}</p>
      </div>
    </Dialog>
  )
}
