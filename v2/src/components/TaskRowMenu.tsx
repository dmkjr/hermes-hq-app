import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useState, type MouseEvent } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  Circle,
  CircleCheck,
  CircleDot,
  CircleHelp,
  CircleMinus,
  CirclePlus,
  Copy,
  CopyPlus,
  Flag,
  Folder,
  ListChecks,
  LoaderCircle,
  Pin,
  Plus,
  Target,
  Trash2,
  User,
  Users,
  Bot as BotIcon,
  type LucideIcon,
} from 'lucide-react'
import type { Bot } from '../shared/types'
import {
  statusLabels,
  taskStatuses,
  type HQTask,
  type TaskFields,
  type TaskList,
  type TaskStatus,
} from '../shared/tasks'
import type { Calendar } from '../shared/taskSchedule'
import { assignFields, goalFields, moveFields, statusChange } from '../shared/taskEdits'
import { scheduleActions } from './TaskScheduleMenu'
import { TaskDateDialog } from './TaskDateDialog'
import { Dialog, Menu, menuGroups, type Action, type MenuPoint } from './ui'

const statusIcons: Record<TaskStatus, LucideIcon> = {
  open: Circle,
  working: LoaderCircle,
  ready: CircleDot,
  needs_you: CircleHelp,
  done: CircleCheck,
}

export type RowMenuHost = {
  list?: TaskList
  dates: Calendar
  bots: Bot[]
  /** The Bot meant when a task names none. */
  lead: string
  pending: boolean
  /** The list is being read again. */
  reading: boolean
  /** Why the last change was refused. */
  error: string
  readOnly: boolean
  open: (task: HQTask) => void
  toggle: (task: HQTask) => void
  /** Watches the task's Bot in its browser, where this window can. */
  watch?: (task: HQTask) => Action | undefined
  copyTitle: (task: HQTask) => void
  /** Offered on a task under Still Need These?. */
  keep?: (task: HQTask) => (() => void) | undefined
  schedule: (task: HQTask, day: string | null) => void
  setDue: (task: HQTask, due: string) => void
  patch: (task: HQTask, fields: TaskFields) => void
  assign: (task: HQTask, fields: TaskFields) => void
  newList: (task: HQTask, name: string) => Promise<boolean>
  duplicate: (task: HQTask) => void
  select: (task: HQTask) => void
  remove: (task: HQTask) => Promise<boolean>
  openGoal: (id: string) => void
}

export function rowActions(
  task: HQTask,
  host: RowMenuHost,
  ask: (kind: 'date' | 'list' | 'delete') => void,
): Action[] {
  const { list, dates, bots, lead } = host
  const done = task.status === 'done'
  const openTask: Action = { label: uiText('Open Task'), icon: ArrowUpRight, action: () => host.open(task) }
  const watch = host.watch?.(task)
  const plain: Action[] = [
    ...(watch ? [watch] : []),
    { label: uiText('Copy Title'), icon: Copy, action: () => host.copyTitle(task) },
  ]
  if (host.readOnly || !list) return menuGroups([openTask], plain)
  const patch = (fields?: TaskFields) => {
    if (fields) host.patch(task, fields)
  }
  const assign = (who: 'me' | 'together' | 'bot', bot: string | null) => {
    const fields = assignFields(task, who, bot, list.fields)
    if (fields) host.assign(task, fields)
  }
  const helpers = (who: 'together' | 'bot'): Action[] =>
    bots.map((bot) => ({
      label: bot.name,
      checked: task.who === who && (task.bot || lead) === bot.id,
      choice: 'radio',
      action: () => assign(who, bot.id),
    }))
  const triage: Action[] = [
    {
      label: uiText('Status'),
      icon: statusIcons[task.status],
      hint: uiText(statusLabels[task.status]),
      sub: taskStatuses.map((status): Action => ({
        label: uiText(statusLabels[status]),
        icon: statusIcons[status],
        checked: task.status === status,
        choice: 'radio',
        action: () => {
          const change = statusChange(task, status)
          if (change === 'toggle') host.toggle(task)
          else patch(change)
        },
      })),
    },
    {
      label: uiText('Schedule'),
      icon: CalendarDays,
      hint: dates.label(task.due) || undefined,
      sub: scheduleActions(
        task,
        dates,
        (day) => host.schedule(task, day),
        () => ask('date'),
      ),
    },
  ]
  if (list.fields)
    triage.push({
      label: uiText('Priority'),
      icon: Flag,
      sub: [
        ...[uiText('High'), uiText('Medium'), uiText('Low')].map((label, i): Action => ({
          label,
          icon: Flag,
          checked: task.priority === i + 1,
          choice: 'radio',
          action: () => patch({ priority: i + 1 }),
        })),
        ...(task.priority
          ? [{ label: uiText('No Priority'), danger: true, action: () => patch({ priority: 0 }) }]
          : []),
      ],
    })
  if (bots.length)
    triage.push({
      label: uiText('Assign'),
      icon: Users,
      sub: [
        {
          label: uiText('Just Me'),
          icon: User,
          checked: task.who === 'me',
          choice: 'radio',
          action: () => assign('me', null),
        },
        { label: uiText('With Me'), icon: Users, sub: helpers('together') },
        { label: uiText('By Itself'), icon: BotIcon, sub: helpers('bot') },
      ],
    })
  if (list.sections)
    triage.push({
      label: uiText('Move To'),
      icon: Folder,
      sub: [
        ...[{ id: '', name: uiText('No List') }, ...list.sections].map(({ id, name }): Action => ({
          label: name,
          checked: (task.section || '') === id,
          choice: 'radio',
          action: () => patch(moveFields(task, id || null, list.tasks)),
        })),
        { label: uiText('New List…'), icon: Plus, divider: true, action: () => ask('list') },
      ],
    })
  if (list.settings?.goals && list.goals) {
    const place = (goal: string | null, milestone: string | null = null) =>
      patch(goalFields(task, goal, milestone, list.goals))
    const goals = list.goals
      .filter((goal) => goal.status === 'active')
      .map((goal): Action => {
        const here = task.goal === goal.id
        if (!goal.milestones.length)
          return {
            label: goal.title,
            icon: Target,
            checked: here,
            choice: 'radio',
            action: () => place(goal.id),
          }
        return {
          label: goal.title,
          icon: Target,
          checked: here,
          sub: [
            {
              label: uiText('No Milestone'),
              checked: here && !task.milestone,
              choice: 'radio',
              action: () => place(goal.id),
            },
            ...goal.milestones
              .filter((m) => !m.done || m.id === task.milestone)
              .map((m): Action => ({
                label: m.title,
                checked: here && task.milestone === m.id,
                choice: 'radio',
                action: () => place(goal.id, m.id),
              })),
          ],
        }
      })
    const linked = task.goal
    if (linked)
      goals.push(
        { label: uiText('No Goal'), icon: CircleMinus, divider: goals.length > 0, action: () => place(null) },
        { label: uiText('Open Goal'), icon: ArrowUpRight, action: () => host.openGoal(linked) },
      )
    if (goals.length) triage.push({ label: uiText('Add to Goal'), icon: CirclePlus, sub: goals })
  }
  const keep = host.keep?.(task)
  return menuGroups(
    [
      ...(keep ? [{ label: uiText('Keep'), icon: Pin, disabled: host.pending, action: keep }] : []),
      openTask,
      {
        label: done ? uiText('Mark Not Done') : uiText('Mark Done'),
        icon: done ? Circle : CircleCheck,
        disabled: host.pending,
        action: () => host.toggle(task),
      },
    ],
    triage.map((item) => ({ ...item, disabled: host.pending })),
    [
      ...plain,
      {
        label: uiText('Duplicate'),
        icon: CopyPlus,
        disabled: host.pending,
        action: () => host.duplicate(task),
      },
      { label: uiText('Select'), icon: ListChecks, action: () => host.select(task) },
    ],
    [
      {
        label: uiText('Delete…'),
        icon: Trash2,
        danger: true,
        disabled: host.pending,
        action: () => ask('delete'),
      },
    ],
  )
}

// Right-click, Shift+F10 or the context-menu key on a task row.
export function useTaskRowMenu(host: RowMenuHost) {
  const [menu, show] = useState<{ id: string; at: MenuPoint }>()
  const [asking, ask] = useState<{ id: string; kind: 'date' | 'list' | 'delete' }>()
  const [name, write] = useState('')
  const [busy, wait] = useState(false)
  const [failed, refuse] = useState(false)
  const find = (id?: string) => host.list?.tasks.find((task) => task.id === id)
  const task = find(menu?.id)
  const subject = find(asking?.id)
  const close = () => {
    ask(undefined)
    write('')
    refuse(false)
  }
  async function run(work: Promise<boolean>) {
    wait(true)
    refuse(false)
    try {
      if (await work) close()
      else refuse(true)
    } finally {
      wait(false)
    }
  }
  // The page behind the dialog has the same words, but the dialog covers them.
  const trouble = failed && host.error && (
    <p role="alert" className="danger">
      {errorWords(host.error)}
    </p>
  )
  const view = (
    <>
      {menu && task && (
        <Menu
          at={menu.at}
          items={rowActions(task, host, (kind) => ask({ id: task.id, kind }))}
          close={() => show(undefined)}
        />
      )}
      {asking?.kind === 'date' && subject && (
        <TaskDateDialog
          task={subject}
          dates={host.dates}
          close={close}
          set={(due) => host.setDue(subject, due)}
        />
      )}
      {asking?.kind === 'delete' && subject && (
        <Dialog
          label={uiText('Delete “%@”?').replace('%@', () => subject.title)}
          header
          onClose={busy ? () => {} : close}
          footer={
            <>
              <button className="secondary" data-focus disabled={busy} onClick={close}>
                {uiText('Cancel')}
              </button>
              <button
                className="secondary danger"
                disabled={busy || host.pending || (failed && host.reading)}
                onClick={() => void run(host.remove(subject))}
              >
                {uiText('Delete Task')}
              </button>
            </>
          }
        >
          <div className="dialog-body">
            <p>{uiText('It goes from the list for you and your bots.')}</p>
            {trouble}
          </div>
        </Dialog>
      )}
      {asking?.kind === 'list' && subject && (
        <Dialog
          label={uiText('New List')}
          header
          onClose={busy ? () => {} : close}
          footer={
            <>
              <button type="button" className="secondary" disabled={busy} onClick={close}>
                {uiText('Cancel')}
              </button>
              <button
                type="submit"
                form="task-new-list"
                className="primary"
                disabled={busy || host.pending || !name.trim()}
              >
                {uiText('Add')}
              </button>
            </>
          }
        >
          <form
            id="task-new-list"
            className="dialog-body"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim() && !busy && !host.pending) void run(host.newList(subject, name.trim()))
            }}
          >
            <p className="hint">{uiText('Group your tasks your way, like Home, Work or Errands.')}</p>
            <input
              className="field"
              data-focus
              aria-label={uiText('List name')}
              placeholder={uiText('List name')}
              maxLength={60}
              value={name}
              onChange={(e) => write(e.target.value)}
            />
            {trouble}
          </form>
        </Dialog>
      )}
    </>
  )
  return {
    view,
    context: (id: string) => (event: MouseEvent<HTMLElement>) => {
      event.preventDefault()
      event.currentTarget.querySelector<HTMLElement>('[data-task]')?.focus({ preventScroll: true })
      show({ id, at: { x: event.clientX, y: event.clientY } })
    },
  }
}
