import { uiText } from '../shared/localization'
import { useLayoutEffect, useMemo, useRef, useState, Fragment } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Bot,
  CalendarDays,
  CheckCheck,
  Inbox,
  List,
  ListChecks,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Target,
  type LucideIcon,
} from 'lucide-react'
import { favoriteAction } from './favoriteAction'
import { keyboardContext, Menu, menuGroups, ViewMenu, type Action, type MenuPoint } from './ui'
import { swatches } from '../shared/types'
import { workIcons } from './WorkSymbols'
import { taskTones } from '../icons/catalog'
import type { TaskList } from '../shared/tasks'
import type { Calendar } from '../shared/taskSchedule'
import { canOpenWork } from '../shared/availability'
import { get } from '../store'
import { taskCounts, type TaskView } from '../shared/taskViews'

const views: [Exclude<TaskView, `list:${string}`>, string, LucideIcon][] = [
  ['today', 'Today', Sun],
  ['upcoming', 'Upcoming', CalendarDays],
  ['inbox', 'Inbox', Inbox],
  ['bots', 'Bots', Bot],
  ['all', 'All', ListChecks],
  ['logbook', 'Logbook', CheckCheck],
]
const colors = new Map(Object.entries(swatches).map(([name, color]) => [name.toLowerCase(), color]))

export function viewTitle(view: TaskView) {
  return views.find(([key]) => key === view)?.[1]
}

export function TaskNavigation({
  list,
  dates,
  heading,
  active,
  busy,
  pending,
  switchView,
  launch,
  newList,
  editList,
  moveList,
}: {
  list: TaskList
  dates: Calendar
  heading?: string
  active?: TaskView
  busy: boolean
  pending: boolean
  switchView: (view: TaskView) => void
  launch: (panel: 'goals' | 'suggestions') => void
  newList?: () => void
  /** Missing on a read-only gateway. */
  editList?: (id: string) => void
  moveList?: (id: string, by: number) => void
}) {
  const [menu, show] = useState<{ id: string; at: MenuPoint }>()
  const nav = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const rail = nav.current
    const button = rail?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!rail || !button) return
    if (
      button.offsetTop < rail.scrollTop ||
      button.offsetTop + button.offsetHeight > rail.scrollTop + rail.clientHeight
    )
      rail.scrollTop = button.offsetTop - 8
  }, [active, list.sections, heading])

  const main = useMemo(() => taskCounts(list, dates), [list, dates])
  const counts = new Map<string, number>()
  for (const task of list.tasks) {
    if (task.section && task.status !== 'done') counts.set(task.section, (counts.get(task.section) || 0) + 1)
  }
  type Item = Action & { key: string }
  function item(key: TaskView, label: string, leading: Action['leading'], count = 0): Item {
    return {
      key,
      label,
      checked: active === key,
      disabled: busy,
      leading,
      hint: count > 0 ? String(count) : undefined,
      action: () => switchView(key),
    }
  }
  const lists: Item[] = (list.sections ?? []).map((l) => {
    const Icon = workIcons.get(l.icon || '') || List
    return item(
      `list:${l.id}`,
      l.name,
      <Icon size={17} style={{ color: colors.get(l.color || '') }} />,
      counts.get(l.id),
    )
  })
  if (list.sections && newList)
    lists.push({
      key: 'new',
      label: uiText("New list"),
      leading: <Plus size={17} />,
      disabled: pending || list.sections.length >= 50,
      action: newList,
    })
  const planning: Item[] = []
  if (list.goals && list.settings?.goals)
    planning.push({
      key: 'goals',
      label: uiText("Goals"),
      hint: main.goals ? String(main.goals) : undefined,
      leading: <Target size={17} data-hq-tone={taskTones.goals} />,
      disabled: pending,
      action: () => launch('goals'),
    })
  if (list.ideas || list.offers?.length)
    planning.push({
      key: 'suggestions',
      label: uiText("Suggestions"),
      hint: list.ideas?.length ? String(list.ideas.length) : undefined,
      leading: <Sparkles size={17} data-hq-tone={taskTones.suggested} />,
      disabled: pending,
      action: () => launch('suggestions'),
    })
  const groups = [
    {
      title: '',
      items: views.map(([key, label, Icon]) =>
        item(key, label, <Icon size={17} data-hq-tone={taskTones[key]} />, key in main ? main[key as keyof typeof main] : 0),
      ),
    },
    { title: 'My lists', items: lists },
    { title: 'Planning', items: planning },
  ].filter((group) => group.items.length)
  if (heading) {
    const items = groups.flatMap(({ title, items }) =>
      items.map((entry, index) => ({ ...entry, divider: !!title && index === 0 })),
    )
    return <ViewMenu as="span" label={uiText("Task views")} title={heading} items={items} />
  }
  const position = list.sections?.findIndex((l) => l.id === menu?.id) ?? -1
  const chosen = list.sections?.[position]
  return (
    <div className="tasks-views" ref={nav} role="group" aria-label={uiText("Task views")}>
      {groups.map(({ title, items }) => (
        <Fragment key={title}>
          {title && <h3>{title}</h3>}
          {items.map(({ key, label, leading, hint, checked, disabled, action }) => (
            <button
              key={key}
              title={label}
              aria-label={label}
              aria-pressed={checked}
              className={key === 'new' ? 'new-task-list' : undefined}
              disabled={disabled}
              aria-description={hint && uiText("%@ open").replace('%@', hint)}
              onClick={action}
              onKeyDown={key.startsWith('list:') ? keyboardContext : undefined}
              onContextMenu={key.startsWith('list:') ? (e) => {
                e.preventDefault()
                show({ id: key.slice(5), at: { x: e.clientX, y: e.clientY } })
              } : undefined}
            >
              {leading}
              <span className="ellipsis">{label}</span>
              {hint && <small aria-hidden>{hint}</small>}
            </button>
          ))}
        </Fragment>
      ))}
      {menu && chosen && <Menu at={menu.at} close={() => show(undefined)} items={menuGroups(
        editList ? [{ label: uiText("Edit List…"), icon: SlidersHorizontal, disabled: pending, action: () => editList(chosen.id) }] : [],
        canOpenWork(get().host, 'quick-actions') ? [favoriteAction({ kind: 'tasks', view: `list:${chosen.id}`, name: chosen.name })] : [],
        moveList ? [
          ...(position > 0 ? [{ label: uiText("Move Up"), icon: ArrowUp, disabled: pending, action: () => moveList(chosen.id, -1) }] : []),
          ...(position < list.sections!.length - 1
            ? [{ label: uiText("Move Down"), icon: ArrowDown, disabled: pending, action: () => moveList(chosen.id, 1) }] : []),
        ] : [],
      )} />}
    </div>
  )
}
