import { macOrWindows } from '../shared/computer'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { noteList } from '../moreDetails'
import { PageActionField } from './PageActionField'
import { placeTone } from '../icons/catalog'
import { createPortal } from 'react-dom'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Settings2,
  ListFilter,
  PanelLeft,
  ListChecks,
  Reply,
  Circle,
  CircleCheck,
  ClipboardCheck,
  Download,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { errorText } from '../shared/identity'
import { startWords, statusLabels, taskChatTarget, taskRequest, taskStatuses, taskWatcher, type HQTask, type TaskStatus, type ListedGoal, type TaskDocumentInput, type TaskFields, type TaskOps } from '../shared/tasks'
import { taskCalendar, quickTask } from '../shared/taskSchedule'
import { repeatLabel, type TaskChange, type TaskSection } from '../shared/taskActions'
import { TaskGoals } from './TaskGoals'
import { GoalShelf } from './GoalRows'
import { refreshTaskReminders } from './TaskReminders'
import { TaskSelection } from './TaskSelection'
import {
  TaskDates,
  TaskResults,
  TaskTalk,
  TaskLists,
  TaskSettings,
  Suggestions,
  TaskWeek,
  move,
  Reorder,
} from './TaskTools'
import { isStale, taskDay, taskGroups, taskPosition, taskSummary, type TaskFilter, type TaskView } from '../shared/taskViews'
import { TaskNavigation, viewTitle } from './TaskNavigation'
import { favoriteAction } from './favoriteAction'
import { useTaskOrder } from './TaskOrder'
import { useDayDrag } from './TaskDayDrag'
import { useToday } from './useToday'
import { TaskScheduleMenu } from './TaskScheduleMenu'
import { useTaskRowMenu } from './TaskRowMenu'
import { useTaskSort } from './useTaskSort'
import { assignmentAsks, clearDue, duplicateFields, moveFields, stepOwnerShown } from '../shared/taskEdits'
import type { Bot } from '../shared/types'
import { useDetachAction } from '../utilityWindows'
import { canOpenWork, isHQ } from '../shared/availability'
import { get, set, modal, guardWorkspace, selectBot, sendTyped, setDraft, startDraft, toast, useHQ } from '../store'
import { tellPlanTaken } from '../goalPlan'
import { watchTaskBrowser } from './chatViewing'
import { showTaskFile } from '../taskThread'
import { TaskNotes } from './TaskNotes'
import { TaskTags } from './TaskTags'
import { tagCandidates } from '../shared/taskTags'
import { TaskRowCopy } from './TaskRowCopy'
import { ReminderImport } from './ReminderImport'
import { anchor, keyboardContext, Menu, menuGroups, type Action, type MenuPoint, Button, Feedback, Row, Section, Select, Spinner, copy, useMedia, useResource } from './ui'
import './tasks.css'

const sortOptions: [string, string][] = [
  ['default', 'Default sort'],
  ['due', 'Due date'],
  ['priority', 'Priority'],
  ['added', 'Newest first'],
  ['title', 'Title'],
  ['position', 'Manual order'],
]
const priority = ['None', 'High', 'Medium', 'Low']
const status = {
  open: 'Open',
  working: 'Working',
  ready: 'Ready for you',
  needs_you: 'Needs you',
  done: 'Completed',
}
// The same scope name the iPhone uses. No Bot can have it.
const justMe = '@me'
type Props = { showSearch: boolean; bot: Bot; titleSlot: HTMLSpanElement | null; protect: (kind?: string) => void }

export function Tasks(props: Props) {
  const unavailable = useHQ(s => s.host?.remoteTasks === false)
  const hq = useHQ(s => isHQ(s.host))
  // Retire the entire detail, including drafts and optimistic rows, when the
  // window loses its remote Tasks grant. Never leave stale actions visible.
  if (unavailable) return (
    <div className="tasks-empty" role="status">
      <h3>{hq ? uiText("Tasks isn’t available right now") : uiText("Tasks isn’t available on this gateway")}</h3>
      <p>{hq ? uiText("Close this window and open it again.") : uiText("Check the connection and make sure Tasks is enabled in the HQ add-on.")}</p>
    </div>
  )
  return <TaskWorkspace {...props} />
}

function TaskWorkspace({ bot, protect, titleSlot, showSearch }: Props) {
  const profile = bot.id
  const route = useHQ((s) => s.workspace)
  const editing = useHQ((s) => !!s.workEdit)
  const detach = useDetachAction({
    profile,
    view: { kind: 'tasks', task: route?.task, taskView: route?.taskView },
    disabled: editing,
  })
  const [menu, showMenu] = useState<MenuPoint>()
  const readOnly = useHQ(s => s.host?.readOnly)
  const own = useHQ(s => macOrWindows(s.host?.platform) && !s.host?.readOnly && s.host?.gatewayName === undefined)
  const darwin = useHQ(s => s.host?.platform === 'darwin')
  const remote = useHQ(s => s.host?.remoteTasks === true)
  const hq = useHQ(s => isHQ(s.host))
  const canChat = useHQ(s => !s.host?.readOnly && (s.host?.engine !== 'openclaw' || isHQ(s.host)))
  const sidebar = useHQ((s) => s.taskSidebar)
  const wide = useMedia('(min-width: 840px)')
  const bots = useHQ((s) => s.bots)
  const language = useHQ((s) => s.prefs.language)
  const zone = useHQ((s) => s.prefs.timezone)
  const roster = useMemo(() => new Map(bots.filter((b) => !b.members).map((b) => [b.id, b])), [bots])
  const name = useCallback((id: string) => roster.get(id)?.name || id, [roster])
  /** The Bot meant when a task names none. HQ’s own Bots have no main one, so it is the Bot this page was opened for. */
  const lead = hq ? profile : 'default'
  const data = useResource(() => window.hq.call('tasks', { profile }), [profile], true)
  const list = data.value
  useEffect(() => { if (list) noteList({ tasks: list.enabled === false ? undefined : list.tasks }) }, [list])
  // Apple Reminders are read on this Mac and copied to whichever Hermes gateway this window shows.
  const canImport = darwin && !hq && (own || (remote && canChat)) && list?.enabled !== false
  const currentDay = useToday(zone)
  const dates = useMemo(() => taskCalendar(language, zone), [language, zone, list, currentDay])
  const { timezone } = dates
  const initial = get().workspace?.taskView
  const linkedPanel = initial === 'goals' || initial === 'suggestions' ? initial : undefined
  const [view, select] = useState<TaskFilter>(() =>
    initial === 'goals' || initial === 'suggestions' ? 'today' : initial ?? 'today')
  const [query, search] = useState('')
  const [waitingOnly, focusWaiting] = useState(false)
  const [tools, showTools] = useState(false)
  const [sort, sortBy] = useTaskSort(list?.settings, !!readOnly, (before, sort) =>
    apply({ kind: 'preferences', before, fields: { sort } }, uiText("Order saved")))
  const [selectedBot, filterBot] = useState('')
  const [selectedTag, filterTag] = useState('')
  const [selectedPriority, filterPriority] = useState('')
  const [day, pickDay] = useState('')
  const [selection, choose] = useState<HQTask[]>()
  const [shownGoal, showGoal] = useState<string>()
  const [asking, askLater] = useState<{ id: string; words: string }>()
  const [panel, setPanel] = useState<'settings' | 'suggestions' | 'goals' | 'list' | 'reminders' | undefined>(linkedPanel)
  const [editingList, setEditingList] = useState<{ section: TaskSection; rev: number }>()
  const [confirmDelete, remove] = useState(false)
  const [literal, keepLiteral] = useState(false)
  const linked = useHQ((s) => s.workspace?.task)

  const [current, edit] = useState<HQTask>()
  const [linkDraft,setLink]=useState('')
  const [listName, nameList] = useState<string>()
  const listing = listName !== undefined
  const [expanded, expand] = useState(false)
  const [fields, setFields] = useState<TaskFields>({})
  const [tagText, tags] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [completed, markCompleted] = useState<HQTask>()
  // The last thing Undo can take back: a finished task, one just added, or one dropped on another day.
  const [undoable, offerUndo] = useState<{ task: HQTask; label: string; undo: () => void }>()
  const setCompleted = (task?: HQTask) => {
    markCompleted(task)
    offerUndo(undefined)
  }
  useEffect(() => {
    if (!undoable) return
    const timer = window.setTimeout(() => offerUndo(undefined), 6000)
    return () => clearTimeout(timer)
  }, [undoable])
  useEffect(() => {
    if (!completed || data.loading) return
    const timer = window.setTimeout(() => setCompleted(undefined), 6000)
    return () => window.clearTimeout(timer)
  }, [completed, data.loading])
  const title = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  // Move focus in the same commit as the editor or row, before the next key.
  const [focusTarget, requestFocus] = useState<{ id?: string }>()
  function focus(id?: string) {
    requestFocus({ id })
  }
  useLayoutEffect(() => {
    if (!focusTarget) return
    const { id } = focusTarget
    const row = id && root.current?.querySelector<HTMLButtonElement>('[data-task="' + CSS.escape(id) + '"]')
    if (row) row.focus()
    else title.current?.focus()
  }, [focusTarget])
  const dirty = !!listName || Object.keys(fields).length > 0 || tagText !== (current?.tags || []).join(', ')
  const pending = busy || data.loading || !list
  // Tasks read themselves again after every change and on focus. A choice made
  // during that read waits for it, then acts on the newest list.
  const live = useRef({ busy, loading: data.loading, list })
  live.current = { busy, loading: data.loading, list }
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  async function settled() {
    if (live.current.busy) return
    live.current.busy = true
    wait(true)
    while (shown.current && live.current.loading) await new Promise((done) => setTimeout(done, 40))
    if (shown.current && live.current.list) return live.current.list
    wait(false)
  }
  const lists = useMemo(() => list?.sections ?? [], [list])
  const listNames = useMemo(() => new Map(lists.map((l) => [l.id, l.name])), [lists])
  const activeView = view
  const section = lists.find((l) => 'list:' + l.id === activeView)
  // Keep the field synchronous. A superseded query need not sort and render
  // every task. Clear immediately on Escape, a view switch or a saved task.
  const deferred = useDeferredValue(query.trim())
  const term = query.trim() ? deferred : ''
  const updating = term !== query.trim()
  const searching = !!term
  // Words typed in the Logbook look through finished tasks alone.
  const logbook = activeView === 'logbook'
  const upcoming = activeView === 'upcoming' && !searching
  const today = !searching && activeView === 'today'
  const filtered = useMemo(
    () =>
      (list?.tasks ?? []).filter(
        (t) =>
          (!selectedBot || (selectedBot === justMe ? (t.who || 'me') === 'me' : t.bot === selectedBot && t.who !== 'me')) &&
          (!selectedTag || t.tags?.includes(selectedTag)) &&
          (!selectedPriority || String(t.priority || 0) === selectedPriority),
      ),
    [list, selectedBot, selectedTag, selectedPriority],
  )
  const grouped = useMemo(
    () => (list ? taskGroups({ ...list, tasks: filtered }, activeView, term, dates, name, day) : []),
    [list, filtered, activeView, term, dates, name, day],
  )
  const summary = useMemo(() => taskSummary(grouped), [grouped])
  const canFocus = today && summary.waiting.length > 0
  useEffect(() => {
    if (!canFocus) focusWaiting(false)
  }, [canFocus])
  const groups = useMemo(() => {
    const visible: typeof grouped =
      canFocus && waitingOnly ? [{ label: 'Waiting on you', rows: summary.waiting }] : grouped
    // Upcoming is already by day and time, so Due date reads as the default there.
    if (logbook || sort === 'default' || (upcoming && sort === 'due')) return visible
    return visible.map((group) => group.stale ? group : ({
      ...group,
      rows: [...group.rows].sort((a, b) =>
        sort === 'position'
          ? taskPosition(a) - taskPosition(b)
          : sort === 'priority'
            ? (a.priority || 4) - (b.priority || 4)
            : sort === 'added'
              ? (b.created_at || '').localeCompare(a.created_at || '')
              : sort === 'title'
                ? a.title.localeCompare(b.title)
                : (a.due || 'z').localeCompare(b.due || 'z'),
      ),
    }))
  }, [canFocus, waitingOnly, summary, grouped, logbook, upcoming, sort])
  const tagOptions = useMemo(
    () =>
      tools
        ? [...new Set(list?.tasks.flatMap((t) => t.tags || []))].map((tag): [string, string] => [
            tag,
            '#' + tag,
          ])
        : [],
    [tools, list],
  )
  const proposed =
    !expanded && !literal && !listing
      ? quickTask(fields.title || '', dates, list?.fields, list?.repeats)
      : undefined

  const [invalidation, invalidate] = useState(0)
  // An open goal follows its lead while nothing on it is unsaved. The other panels keep what they opened with.
  const held = panel === 'goals' ? editing : !!panel
  const connected = useHQ(s => s.status === 'online')
  useEffect(() => {
    const refresh = () => invalidate(n => n + 1)
    window.addEventListener('hq.tasks.changed', refresh)
    return () => window.removeEventListener('hq.tasks.changed', refresh)
  }, [])
  const wasConnected = useRef(connected)
  useEffect(() => {
    if (connected && !wasConnected.current) invalidate(n => n + 1)
    wasConnected.current = connected
  }, [connected])
  useEffect(() => {
    if (!invalidation || busy || dirty || held || selection || data.loading) return
    const timer = window.setTimeout(() => {
      invalidate(0)
      data.reload()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [!!invalidation, busy, dirty, held, selection, data.loading])
  const latest = useMemo(() => current && list?.tasks.find((t) => t.id === current.id), [list, current])
  const stale = !!current && !!list && current.rev !== latest?.rev
  // A Bot writes to its task while it is open. Without unsaved words the page simply follows.
  useEffect(() => {
    if (!current || !latest || latest.rev <= current.rev || dirty || linkDraft || busy || confirmDelete) return
    edit(latest)
    tags((latest.tags || []).join(', '))
  }, [current, latest, dirty, linkDraft, busy, confirmDelete])

  useEffect(() => {
    if (dirty || linkDraft) {
      protect(listing ? 'list' : 'task')
      return () => protect()
    }
  }, [dirty, linkDraft, protect, listing])
  const lastFocusReload = useRef(0)
  useEffect(() => {
    if (busy || dirty || held || selection) return
    const refresh = () => {
      if (document.hidden || Date.now() - lastFocusReload.current < 15_000) return
      lastFocusReload.current = Date.now()
      data.reload()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [busy, dirty, held, selection])
  useEffect(() => {
    if (!linked || !list || data.loading) return
    const item = list.tasks.find((t) => t.id === linked)
    const workspace = get().workspace
    if (workspace?.task === linked) set({ workspace: { ...workspace, task: undefined } })
    if (item) open(item)
    else toast(uiText("This task is no longer available."))
  }, [linked, list, data.loading])
  // The widget's New Task: the full form, as + opens it on the iPhone.
  const starting = !!route?.newTask
  useEffect(() => {
    if (!starting || !list || data.loading) return
    const workspace = get().workspace
    if (workspace) set({ workspace: { ...workspace, newTask: undefined } })
    guardWorkspace(() => {
      reset()
      expand(true)
      focus()
    })
  }, [starting, list, data.loading])
  useEffect(() => {
    choose(undefined)
  }, [selectedBot, selectedTag, selectedPriority, query])
  function clearFilters() {
    filterBot('')
    filterTag('')
    filterPriority('')
  }
  function resetTools() {
    clearFilters()
    void sortBy('default')
  }
  function launch(next: typeof panel) {
    guardWorkspace(() => {
      reset()
      if (next === 'list' && section && list) setEditingList({ section, rev: list.rev })
      setPanel(next)
    })
  }
  function back() {
    setPanel(undefined)
    showGoal(undefined)
    setEditingList(undefined)
    fail('')
  }
  async function apply(change: TaskChange, message: string, trouble = '') {
    if (!await settled()) return false
    setCompleted(undefined)
    wait(true)
    fail('')
    try {
      const next = await window.hq.call('taskChange', { profile, change, timezone })
      data.reloadWith(next)
      refreshTaskReminders()
      toast(next.warning || message)
      if (change.kind === 'offer' && change.action === 'accept') void tellPlanTaken(next, change.id)
      return true
    } catch (e) {
      const message = errorText(e)
      fail(trouble ? trouble + ' ' + message : message)
      if (message.includes('changed in HQ')) {
        choose(undefined)
        data.reload()
      }
      return false
    } finally {
      wait(false)
    }
  }

  async function documentChange(change:TaskDocumentInput) {
    if(pending || stale || dirty || current?.id!==change.id || current?.rev!==change.rev)return false
    wait(true)
    fail('')
    try {
      const {list}=await window.hq.call('taskDocument',change)
      if(!list)return false
      const updated=list.tasks.find(item=>item.id===change.id)
      data.reloadWith(list)
      edit(before=>before?.id===change.id&&before.rev===change.rev ? updated : before)
      refreshTaskReminders()
      toast(list.warning || (change.action==='detach'?uiText("Attachment removed"):uiText("Attachment added")))
      return true
    } catch(e){
      const message=errorText(e)
      fail(message)
      if(message.includes('changed in HQ'))data.reload()
      return false
    } finally {
      wait(false)
    }
  }

  function reset(task?: HQTask) {
    setLink('')
    setCompleted(undefined)
    edit(task)
    back()
    remove(false)
    choose(undefined)
    keepLiteral(false)
    nameList(undefined)
    expand(!!task)
    setFields({})
    tags((task?.tags || []).join(', '))
    fail('')
  }
  function open(task: HQTask) {
    guardWorkspace(() => {
      reset(task)
      focus()
    })
  }
  useEffect(() => {
    const close = (event: Event) => {
      if (current || listing || expanded || dirty || selection) {
        event.preventDefault()
        if (selection) choose(undefined)
        else guardWorkspace(cancel)
      }
    }
    window.addEventListener('hq-back', close)
    return () => window.removeEventListener('hq-back', close)
  })
  function cancel() {
    if (busy) return
    reset()
    focus(current?.id)
  }
  function scrollToTop() {
    root.current?.closest('.work-scroll')?.scrollTo(0, 0)
  }
  function switchView(next: TaskView, selectedDay = '') {
    guardWorkspace(() => {
      reset()
      search('')
      focusWaiting(false)
      select(next)
      scrollToTop()
      pickDay(selectedDay)
      clearFilters()
    })
  }

  // Patch only edited fields. A change to a title must leave a timed due
  // date, Bot notes, list membership and recurring schedule intact.
  const defaults: TaskFields = current
    ? {}
    : {
        ...(activeView === 'today'
          ? { due: dates.today }
          : activeView === 'upcoming'
            ? { due: day || dates.tomorrow }
            : {}),
        ...(activeView.startsWith('list:') ? { section: activeView.slice(5) } : {}),
      }
  const value = { ...defaults, ...current, ...fields }
  const change = (patch: TaskFields) =>
    setFields((old) => {
      const next = { ...old, ...patch }
      const original = current || defaults
      for (const key of Object.keys(next) as (keyof TaskFields)[]) {
        if (next[key] === original[key] || (!next[key] && !original[key])) delete next[key]
      }
      return next
    })

  function duplicate(task: HQTask) {
    const { notes, who, bot, section, due, priority, starts, repeat, goal, milestone, alert } = task
    reset()
    expand(true)
    tags((task.tags || []).join(', '))
    setFields({
      title: ('Copy of ' + task.title).slice(0, 200),
      notes,
      who,
      bot,
      section,
      due,
      priority,
      starts: starts || null,
      repeat: repeat || null,
      goal,
      milestone,
      alert,
      steps: task.steps?.map((step) => ({ ...step, id: crypto.randomUUID(), done: false })),
    })
    focus()
  }
  async function openTaskChat(task: HQTask, action: 'draft' | 'reply' | 'send' = 'draft') {
    const reply = action === 'reply'
    const watcher = taskWatcher(task, lists)
    const target=taskChatTarget(task,id=>roster.has(id),lists,lead)
    const sending = action === 'send'
    const unsent = 'No request sent. Open the task to review its chat.'
    if (sending && (!canChat || !target || task.who !== 'together' || task.status !== 'open' ||
        task.queued || task.chat || window.hq.utility || !roster.has(target))) return toast(unsent)
    if (!target || task.status==='done' || !canChat) return
    const panel = root.current
    const opening = get().key
    wait(true)
    fail('')
    try {
      if (!own && !remote && watcher) {
        // Gateways without linked task chats can still open a reviewed draft.
        const fresh = await window.hq.call('tasks', { profile })
        if (!panel?.isConnected || get().key !== opening) return
        const latest = fresh.tasks.find(t => t.id === task.id)
        if (fresh.enabled === false || !latest || latest.rev !== task.rev || latest.chat ||
            taskWatcher(latest, fresh.sections) !== watcher)
          throw Error('This task or its Bot changed. Refresh Tasks and review it again.')
        startDraft(target, taskRequest(latest, reply, true))
        return
      }
      const linked=await window.hq.call('taskChat',{profile,id:task.id,rev:task.rev,bot:target,watcher})
      refreshTaskReminders()
      if (!panel?.isConnected || get().key !== opening) {
        if (sending) toast(unsent)
        return
      }
      const chat=linked.chat
      if (!chat || chat.profile!==target) throw Error('Refresh Tasks and check the assigned Bot.')
      data.reload()
      edit(value=>value?.id===task.id && value.rev===task.rev ? linked : value)
      const note=taskRequest(linked,reply,!!watcher)
      if (sending && (linked.who !== 'together' || linked.bot !== target || linked.status !== 'open' ||
          linked.id !== task.id || note !== taskRequest(task))) return toast(unsent)
      if (window.hq.utility) {
        await window.hq.windowAction({action:'focusOwner',intent:{type:'chat',profile:chat.profile,sid:chat.session_id,note}})
        return
      }
      await selectBot(chat.profile,chat.session_id)
      const {key,threads,host}=get()
      const thread=threads[key]
      if (!thread || thread.profile!==chat.profile || thread.sid!==chat.session_id || thread.loading ||
          thread.error || thread.readonly || thread.archived || host?.readOnly) {
        if (sending) toast(unsent)
        return
      }
      if (thread.draft || thread.quoted || thread.files.length || thread.links?.length || thread.submitting)
        return toast(sending ? 'No request sent. Review your existing draft first.' : 'Your draft is still here. Review it before replying.')
      if (sending && (thread.running || thread.rows.length || thread.branch || thread.held ||
          thread.prompts.length || thread.queued.length)) return toast(unsent)
      setDraft(note,key)
      if (sending) await sendTyped(key)
    } catch (e) {
      if (sending) toast(uiText('Task saved. Couldn’t send the help request.') + ' ' + errorWords(errorText(e)))
      else if (panel?.isConnected) {
        fail(errorText(e))
        data.reload()
      }
    } finally {
      wait(false)
    }
  }

  // The task's own chat, made when it has none yet. Nothing is sent and no chat is selected.
  async function linkChat(task: HQTask) {
    const target = taskChatTarget(task, id => roster.has(id), lists, lead)
    if (!target) throw Error(uiText("Refresh Tasks and check the assigned Bot."))
    const linked = await window.hq.call('taskChat', {
      profile, id: task.id, rev: task.rev, bot: target, watcher: taskWatcher(task, lists) })
    if (linked.chat?.profile !== target) throw Error(uiText("Refresh Tasks and check the assigned Bot."))
    refreshTaskReminders()
    edit(value => value?.id === task.id && value.rev === task.rev ? linked : value)
    // An older row in the list would make this copy look changed and hold back the next message.
    const { list } = live.current
    if (list) data.reloadWith({ ...list, tasks: list.tasks.map(item => item.id === linked.id ? linked : item) })
    else data.reload()
    return linked
  }

  async function save(task?: HQTask, toggle = false, after?: 'draft' | 'send') {
    if (toggle ? !await settled() : pending) return
    setCompleted(undefined)
    wait(true)
    fail('')
    try {
      if (listing && !toggle) {
        const created = await window.hq.call('taskListCreate', {
          profile,
          rev: list!.rev,
          name: listName.trim(),
        })
        reset()
        select(`list:${created.id}`)
        search('')
        data.reloadWith({ ...list!, sections: [...lists, created] })
        focus()
        toast(uiText("List created"))
        return
      }
      const patch: TaskFields = toggle
        ? { status: task?.status === 'done' ? 'open' : 'done' }
        : { ...defaults, ...fields }
      if (!toggle && tagText !== (task?.tags || []).join(', ')) {
        patch.tags = tagCandidates(tagText)
      }
      const saved = task
        ? await window.hq.call('taskUpdate', { profile, timezone, id: task.id, rev: task.rev, fields: patch,
            ...(after === 'send' ? {exactRevision: true} : {}) })
        : await window.hq.call('taskCreate', { profile, timezone, fields: patch })
      refreshTaskReminders()
      if (!toggle) {
        reset()
        if (!task) {
          focusWaiting(false)
          search('')
          clearFilters()
          pickDay('')
          if (!taskGroups({ ...list!, tasks: [saved] }, activeView, '', dates, name).length) {
            select(saved.who === 'bot' ? 'bots' : 'all')
          }
        }
        focus(task?.id)
      }
      if (saved.queued && !task && !after) {
        set({ notice: undefined })
        offerUndo({ task: saved, label: uiText('Task queued. It will sync when connected.'), undo: () => void undoAdd(saved) })
      } else if (saved.queued) toast(after === 'send'
        ? 'Task saved on this device. No request sent. Reopen it after syncing to ask for help.'
        : 'Saved on this device. Tasks will sync when connected.')
      else if (saved.status === 'done' && (toggle || patch.status === 'done')) {
        // A repeated occurrence that has already rolled forward is a new task state.
        // Never use it or a refreshed revision to undo the preceding completion.
        set({ notice: undefined })
        setCompleted(saved)
      } else if (!task && !after) {
        set({ notice: undefined })
        offerUndo({ task: saved, label: uiText('Added “%@”').replace('%@', () => saved.title), undo: () => void undoAdd(saved) })
      } else {
        toast(
          toggle
            ? task?.status === 'done'
              ? uiText("Task reopened")
              : uiText("Next occurrence scheduled")
            : task
              ? uiText("Task saved")
              : uiText("Task added"),
        )
      }
      // A row can be opened again before HQ finishes refreshing the list.
      // Use the returned revision immediately, including for step-only edits.
      const tasks = task
        ? live.current.list!.tasks.map((item) => (item.id === saved.id ? saved : item))
        : [...live.current.list!.tasks, saved]
      data.reloadWith({ ...live.current.list!, tasks })
      if (after && !toggle && !saved.queued) {
        if (after === 'send' && (saved.bot !== helper?.id || (task && saved.id !== task.id)))
          return toast('Task saved. No request sent. Check the assigned Bot.')
        await openTaskChat(saved,after)
      }
    } catch (e) {
      const message = errorText(e)
      fail(message)
      if (message.includes('changed in HQ')) data.reload()
    } finally {
      wait(false)
    }
  }

  // One change to one task, from its row. The editor and its draft stay out of it.
  async function patchTask(task: HQTask, fields: TaskOps['taskUpdate'][0]['fields'], message?: string) {
    const list = await settled()
    if (!list) return
    wait(true)
    fail('')
    try {
      const saved = await window.hq.call('taskUpdate', { profile, timezone, id: task.id, rev: task.rev, fields })
      setCompleted(undefined)
      data.reloadWith({ ...list, tasks: list.tasks.map(t => t.id === saved.id ? saved : t) })
      refreshTaskReminders()
      if (saved.queued) toast('Saved on this device. Tasks will sync when connected.')
      else if (message) toast(message)
      focus(task.id)
      return saved
    } catch (e) {
      const message = errorText(e)
      fail(message)
      if (message.includes('changed in HQ')) data.reload()
    } finally {
      wait(false)
    }
  }
  async function addTask(fields: TaskFields) {
    const list = await settled()
    if (!list) return false
    wait(true)
    fail('')
    try {
      const saved = await window.hq.call('taskCreate', { profile, timezone, fields })
      data.reloadWith({ ...list, tasks: [...list.tasks, saved] })
      refreshTaskReminders()
      setCompleted(undefined)
      set({ notice: undefined })
      offerUndo({ task: saved, label: saved.queued ? uiText('Task queued. It will sync when connected.')
        : uiText('Added “%@”').replace('%@', () => saved.title), undo: () => void undoAdd(saved) })
      return true
    } catch (e) {
      fail(errorText(e))
      return false
    } finally {
      wait(false)
    }
  }
  async function linkGoal(goal: ListedGoal) {
    const saved = await window.hq.call('goalChat', { profile, id: goal.id, rev: goal.rev, bot: goal.lead || '' })
    if (saved.chat?.profile !== goal.lead) throw Error(uiText("Refresh Tasks and check the assigned Bot."))
    data.reload()
    return saved
  }
  async function undoAdd(task: HQTask) {
    if (task.queued) {
      setCompleted(undefined)
      wait(true)
      fail('')
      try {
        // Reading Tasks may have sent it meanwhile. Then it is a saved task to open, not one to drop here.
        const now = await window.hq.call('tasks', { profile })
        const edit = now.pendingEdits?.find((row) => row.id === task.id && !row.blocked)
        if (!edit) {
          data.reloadWith(now)
          return toast(uiText('The task changed. Open it to review.'))
        }
        await window.hq.call('discardTaskEdit', { key: edit.key })
        data.reload()
        toast(uiText("Task removed"))
        focus()
      } catch (e) {
        fail(errorText(e))
      } finally {
        wait(false)
      }
      return
    }
    if (await apply({ kind: 'delete', items: [{ id: task.id, rev: task.rev }] }, uiText("Task removed")))
      focus()
  }
  async function reschedule(task: HQTask, day: string) {
    let due: string
    try {
      due = dates.stamp(day, dates.time(task.due))
    } catch (e) { return fail(errorText(e)) }
    if (due === task.due) return
    const saved = await patchTask(task, { due })
    if (!saved || saved.queued) return
    const back = task.due
    offerUndo({ task: saved, label: uiText("Scheduled for %@").replace('%@', () => dates.label(due)),
      undo: () => void (back ? setDue(saved, back) : patchTask(saved, clearDue(saved), uiText("Cleared due date"))) })
  }
  async function schedule(task: HQTask, day: string | null) {
    if (!day) return void await patchTask(task, clearDue(task), uiText("Cleared due date"))
    try {
      await setDue(task, dates.stamp(day, dates.time(task.due)))
    } catch (e) { fail(errorText(e)) }
  }
  async function setDue(task: HQTask, due: string) {
    if (due !== task.due) await patchTask(task, { due }, uiText("Scheduled for %@").replace('%@', () => dates.label(due)))
  }
  async function copyTask(task: HQTask) {
    const list = await settled()
    if (!list) return
    wait(true)
    fail('')
    try {
      const saved = await window.hq.call('taskCreate', { profile, timezone,
        fields: duplicateFields(task, { fields: list.fields, goals: !!list.goals && list.settings?.goals !== false }) })
      data.reloadWith({ ...list, tasks: [...list.tasks, saved] })
      if (task.prep && !saved.queued && saved.who !== 'me')
        data.reloadWith(await window.hq.call('taskChange', { profile, timezone,
          change: { kind: 'prepare', task: { id: saved.id, rev: saved.rev }, enabled: true } }))
      refreshTaskReminders()
      toast(saved.queued ? 'Saved on this device. Tasks will sync when connected.'
        : uiText("Duplicated “%@”").replace('%@', () => saved.title))
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  async function moveToNewList(task: HQTask, name: string) {
    const list = await settled()
    if (!list) return false
    wait(true)
    fail('')
    let created: { id: string; name: string } | undefined
    try {
      created = await window.hq.call('taskListCreate', { profile, rev: list.rev, name })
      await window.hq.call('taskUpdate', { profile, timezone, id: task.id, rev: task.rev,
        fields: moveFields(task, created.id, list.tasks)! })
      select(`list:${created.id}`)
      return true
    } catch (e) {
      fail((created ? uiText("The list was made, but the task didn’t move.") + ' ' : '') + errorWords(errorText(e)))
      return !!created
    } finally {
      wait(false)
      data.reload()
    }
  }
  // It stays on the list and leaves Still Need These? for two weeks.
  const keepTask = (task: HQTask) => patchTask(task, { keep: true })
  async function createList(name: string) {
    const list = await settled()
    if (!list) return
    wait(true)
    fail('')
    try {
      const made = await window.hq.call('taskListCreate', { profile, rev: list.rev, name })
      data.reload()
      return made.id
    } catch (e) {
      const message = errorText(e)
      fail(message)
      if (message.includes('changed in HQ')) data.reload()
    } finally {
      // The move that follows starts before this page draws again.
      live.current.busy = false
      wait(false)
    }
  }
  function moveList(id: string, by: number) {
    const ids = lists.map((item) => item.id)
    const at = ids.indexOf(id)
    if (!list || at < 0 || !ids[at + by]) return
    void apply({ kind: 'sectionOrder', rev: list.rev, ids: move(ids, at, by) }, uiText("List moved"))
  }
  function beginSelection(items: HQTask[]) {
    guardWorkspace(() => {
      reset()
      if (items.length !== 1) scrollToTop()
      choose(items)
    })
  }
  const rowMenu = useTaskRowMenu({
    list,
    dates,
    // The main Bot comes first, as on the iPhone.
    bots: useMemo(() => [...roster.values()].sort((a, b) => Number(b.id === 'default') - Number(a.id === 'default')), [roster]),
    lead,
    pending: busy,
    reading: data.loading,
    error,
    readOnly: !!readOnly,
    open,
    toggle: (task) => void save(task, true),
    keep: (task) => activeView === 'inbox' && !searching && isStale(task) ? () => void keepTask(task) : undefined,
    watch: (task) => {
      const watched = roster.get(task.chat?.profile || (task.who === 'me' ? '' : task.bot || lead))
      return watched && watchTaskBrowser(watched, task.chat?.session_id)
    },
    copyTitle: (task) => void copy(task.title),
    schedule: (task, day) => void schedule(task, day),
    setDue: (task, due) => void setDue(task, due),
    patch: (task, fields) => void patchTask(task, fields),
    assign: (task, fields) => void assignTask(task, fields),
    newList: moveToNewList,
    duplicate: (task) => void copyTask(task),
    select: (task) => beginSelection([task]),
    remove: (task) => apply({ kind: 'delete', items: [{ id: task.id, rev: task.rev }] }, uiText("Task removed")),
    openGoal,
  })
  function openGoal(id: string) {
    guardWorkspace(() => {
      reset()
      showGoal(id)
      setPanel('goals')
    })
  }
  // Giving a task to another Bot asks that Bot at once, as assigning it anywhere else in HQ does.
  async function assignTask(task: HQTask, fields: TaskFields) {
    const asks = canChat && assignmentAsks(task, fields)
    const saved = await patchTask(task, fields)
    if (!saved || saved.queued || !asks) return
    if (window.hq.utility) return void await openTaskChat(saved)
    guardWorkspace(() => {
      reset(saved)
      askLater({ id: saved.id, words: startWords(saved) })
    })
  }

  const order = useTaskOrder({
    enabled: sort === 'position' && !selection && !pending && !logbook,
    apply,
    focus,
    fail,
  })

  const days = useDayDrag({
    enabled: upcoming && !selection && !readOnly && !pending && !searching,
    find: (id) => live.current.list?.tasks.find((t) => t.id === id),
    dayOf: (task) => taskDay(task, dates),
    drop: (task, day) => void reschedule(task, day),
  })

  function refresh() {
    fail('')
    data.reload()
  }
  useEffect(() => {
    const page = titleSlot?.closest('main')
    if (!page || pending || panel || current) return
    page.addEventListener('hq:page-refresh', refresh)
    return () => page.removeEventListener('hq:page-refresh', refresh)
  })

  const searchWords = logbook ? uiText("Search Completed Tasks") : uiText("Search all tasks")
  const favoriteFilter = view === 'mine' || view === 'open'
  const heading = searching && !logbook
    ? 'Search results'
    : view === 'mine'
      ? 'Assigned to me'
      : view === 'open'
        ? 'Open tasks'
        : section?.name || viewTitle(view) || 'Tasks'
  const showSidebar = wide && sidebar && !!list
  const navigation = useMemo(
    () =>
      list &&
      !panel && (
        <TaskNavigation
          list={list}
          dates={dates}
          heading={showSidebar ? undefined : heading}
          active={searching && !logbook ? undefined : favoriteFilter ? 'all' : view}
          busy={busy}
          pending={pending}
          switchView={switchView}
          launch={launch}
          moveList={readOnly ? undefined : moveList}
          editList={readOnly ? undefined : (id) => guardWorkspace(() => {
            const section = lists.find((item) => item.id === id)
            if (!section) return
            reset()
            setEditingList({ section, rev: list.rev })
            setPanel('list')
          })}
          newList={
            listing
              ? undefined
              : () =>
                  guardWorkspace(() => {
                    reset()
                    nameList('')
                    focus()
                  })
          }
        />
      ),
    [
      list,
      panel,
      showSidebar,
      heading,
      searching,
      logbook,
      favoriteFilter,
      view,
      busy,
      pending,
      listing,
      section,
      dates,
      readOnly,
    ],
  )
  const week = useMemo(
    () =>
      !current &&
      !panel &&
      upcoming && (
        <TaskWeek
          dates={dates}
          chosen={day}
          select={(d) =>
            guardWorkspace(() => {
              reset()
              pickDay(d)
            })
          }
          tasks={filtered}
          drop={days.day}
        />
      ),
    [current, panel, upcoming, dates, day, filtered, days.enabled],
  )
  // Row callbacks use the displayed task revision. Only the non-toggle
  // submit path reads the editor fields, so typing needn't rebuild this tree.
  const sections = useMemo(
    () =>
      current || panel || list?.enabled === false
        ? null
        : groups.map((group, i) => (
            <Section
              key={i}
              className="task-group"
              drop={upcoming && group.label !== 'Overdue' && group.rows[0] ? days.day(taskDay(group.rows[0], dates)) : undefined}
              title={
                i === 0 && group.label === heading ? undefined : (
                  <>
                    <span className={group.label === 'Overdue' ? 'danger' : ''}>{group.stale ? uiText("Still Need These?") : group.label}</span>{' '}
                    <small>{group.rows.length}</small>
                  </>
                )
              }
              action={
                group.more && group.more > 0 && group.view ? (
                  <button onClick={() => switchView(group.view!)}>
                    {group.more} {uiText("more")} <ChevronRight size={14} />
                  </button>
                ) : null
              }
            >
              {group.stale && <div className="row muted">
                {uiText("Bots added these and nobody touched them for 2 weeks. Keep the ones you still want.")}
              </div>}
              {group.rows.map((t, index) => {
                const done = t.status === 'done'
                const assigned = t.who !== 'me'
                const face = assigned ? roster.get(t.bot || lead) : undefined
                const waiting = t.status === 'needs_you' || t.status === 'ready'
                const watching = taskWatcher(t, lists)
                const responder = waiting && (!readOnly || t.chat) && roster.get(t.chat?.profile || watching || t.bot || '')
                const listName = t.section && listNames.get(t.section)
                const description = group.stale ? [
                  uiText("Added by %@").replace('%@', () => name(t.createdBy || 'default')),
                  dates.label(dates.day(t.created_at)),
                ].filter(Boolean).join(' · ') : [
                  assigned && (t.who === 'together' ? 'With ' : '') + name(t.bot || lead),
                  listName && (searching || (!section && !group.view)) && listName,
                  !!t.steps?.length && t.steps.filter((s) => s.done).length + '/' + t.steps.length + ' steps',
                  t.repeat && repeatLabel(t.repeat),
                  ...(t.tags?.map((tag) => '#' + tag) || []),
                ]
                  .filter(Boolean)
                  .join(' · ')
                const due = dates.day(t.due)
                const dueText =
                  (today && due === dates.today) || (upcoming && due === taskDay(t, dates))
                    ? dates.timeLabel(t.due)
                    : dates.label(t.due)
                return (
                  <div
                    key={t.id}
                    {...days.row(t, group.stale ? {} : order.row(group.rows, index))}
                    onContextMenu={selection ? undefined : rowMenu.context(t.id)}
                    className={
                      'task-row' + (done ? ' completed' : '') + (t.id === completed?.id ? ' just-done' : '')
                    }
                  >
                    {selection ? (
                      <input
                        type="checkbox"
                        aria-label={'Select ' + t.title}
                        checked={selection.some((s) => s.id === t.id)}
                        onChange={(e) =>
                          choose(
                            e.target.checked ? [...selection, t] : selection.filter((s) => s.id !== t.id),
                          )
                        }
                      />
                    ) : (
                      <Button
                        icon={done ? CircleCheck : Circle}
                        size={20}
                        plain
                        disabled={busy}
                        label={(done ? 'Reopen ' : 'Complete ') + t.title}
                        onClick={() => void save(t, true)}
                      />
                    )}
                    <button
                      type="button"
                      data-task={t.id}
                      disabled={busy}
                      onKeyDown={selection ? undefined : keyboardContext}
                      onClick={() =>
                        selection
                          ? choose(
                              selection.some((s) => s.id === t.id)
                                ? selection.filter((s) => s.id !== t.id)
                                : [...selection, t],
                            )
                          : open(t)
                      }
                    >
                      <TaskRowCopy task={t} description={description} face={face} />
                      {due && (
                        <small className={done || selection ? 'task-due' : 'sr-only'}>
                          {dates.label(t.due)}
                        </small>
                      )}
                    </button>
                    {responder && !selection && (
                      <button
                        className="task-reply"
                        aria-label={'Reply to ' + responder.name + ' about ' + t.title}
                        title={t.chat ? uiText("Continue task chat") : uiText("Open a reply draft for review")}
                        disabled={pending}
                        onClick={() => {
                          if (t.chat) void selectBot(t.chat.profile, t.chat.session_id)
                          else if (canChat && (watching || (t.bot && t.who !== 'me')))
                            guardWorkspace(() => void openTaskChat(t, 'reply'))
                          else
                            startDraft(
                              responder.id,
                              ['About “' + t.title + '” (task ' + t.id + ')', t.status_note, 'My reply']
                                .filter(Boolean)
                                .join('\n\n') + '\n',
                            )
                        }}
                      >
                        <Reply size={15} /> {uiText("Reply")}
                      </button>
                    )}
                    {group.stale && !selection && !readOnly && (
                      <button className="task-reply" disabled={busy} onClick={() => void keepTask(t)}
                        aria-label={uiText("Keep %@").replace('%@', () => t.title)}>
                        {uiText("Keep")}
                      </button>
                    )}
                    {!done && !selection && (
                      <TaskScheduleMenu
                        task={t}
                        dates={dates}
                        dueText={dueText}
                        disabled={busy}
                        schedule={(day) => void schedule(t, day)}
                        setDue={(due) => void setDue(t, due)}
                      />
                    )}
                    {sort === 'position' && !group.stale && !selection && !pending && !done && !logbook && (
                      <Reorder
                        label={t.title}
                        index={index}
                        count={group.rows.length}
                        onMove={(delta) => order.move(group.rows, index, index + delta)}
                      />
                    )}
                  </div>
                )
              })}
            </Section>
          )),
    [
      current,
      panel,
      list,
      groups,
      heading,
      roster,
      section,
      searching,
      dates,
      today,
      upcoming,
      selection,
      completed,
      pending,
      busy,
      canChat,
      lead,
      profile,
      sort,
      logbook,
      name,
      listNames,
      readOnly,
    ],
  )

  const undoToast = undoable && !completed && list?.tasks.some((t) => t.id === undoable.task.id && t.rev === undoable.task.rev) &&
    createPortal(
      <div className="toast task-undo" role="status">
        <CircleCheck size={17} /> <span className="ellipsis">{undoable.label}</span>
        <button disabled={pending} onClick={undoable.undo}>
          {uiText("Undo")}
        </button>
      </div>,
      document.body,
    )
  if (!list && !dirty) return <Feedback {...data} />
  if (list && panel) {
    const props = { list, busy: pending, back, apply, protect, bots: [...roster.values()] }
    return (
      <div
        className="tasks-workspace"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing && !busy) {
            e.preventDefault()
            guardWorkspace(back)
          }
        }}
      >
        <div className="task-inline">
          <button type="button" className="secondary" disabled={busy} onClick={() => guardWorkspace(back)}>
            <ChevronLeft size={16} />
            {uiText("Tasks")}
          </button>
          <h3>
            {{ reminders: 'Reminders', settings: 'Preferences', goals: 'Goals', suggestions: 'Suggestions', list: 'Lists' }[panel]}
          </h3>
          {panel === 'goals' && (
            <button className="secondary" onClick={() => launch('suggestions')}>
              {uiText("Review proposals")}
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="feedback">
            {errorWords(error)}
          </p>
        )}
        {undoToast}
        {panel === 'settings' && list.settings && (
          <TaskSettings
            {...props}
            reminders={canImport ? () => launch('reminders') : undefined}
          />
        )}
        {panel === 'reminders' && canImport && (
          <ReminderImport
            key={profile}
            profile={profile}
            busy={busy}
            wait={wait}
            reload={() => {
              data.reload()
              refreshTaskReminders()
            }}
          />
        )}
        {panel === 'goals' && <TaskGoals key={shownGoal} {...props} busy={busy} open={open} initial={shownGoal} link={linkGoal}
          tasks={{ add: addTask, patch: (task, fields) => void patchTask(task, fields), toggle: (task) => void patchTask(task,
            { status: task.status === 'done' ? 'open' : 'done' }, uiText("Task updated")) }} />}
        {panel === 'suggestions' && <Suggestions {...props} reload={data.reload} />}
        {panel === 'list' && editingList && <TaskLists {...props} {...editingList} />}
      </div>
    )
  }
  if (list?.enabled === false)
    return (
      <div className="tasks-empty" role="status">
        <h3>{uiText("Tasks is turned off in HQ")}</h3>
        <p>{hq ? uiText("Your tasks and lists are kept. Turn Tasks back on to continue.") : uiText("Your lists and goals are kept. Turn Tasks back on to continue.")}</p>
        {list.settings && (
          <button className="primary" onClick={() => launch('settings')}>
            {uiText("Task settings")}
          </button>
        )}
        <button className="secondary" onClick={data.reload}>
          {uiText("Refresh tasks")}
        </button>
      </div>
    )
  const owner = value.who || 'me'
  const personal = owner === 'me' && current?.who === 'me' ? current : undefined
  const watcher = personal && taskWatcher(personal, lists)
  const recipient = personal && canChat
    ? taskChatTarget(personal, id => roster.has(id), lists, lead)
    : profile
  const helper = roster.get(owner === 'me' ? recipient || '' : value.bot || lead)
  // Who the open task talks to. A gateway without linked task chats keeps its reviewed drafts.
  const speaker = current && canChat && (own || remote || current.chat) && !current.queued
    ? roster.get(taskChatTarget(current, id => roster.has(id), lists, lead) || '')
    : readOnly && current?.chat ? roster.get(current.chat.profile) : undefined
  const conversation = current && <>
    {(current.status_note || current.page?.summary || current.page?.next) && (
      <Section title={status[current.status]}>
        {current.status_note && <Row>{uiText(current.status_note)}</Row>}
        {current.page?.summary && <Row>{current.page.summary}</Row>}
        {current.page?.next && <Row detail={current.page.next}>{uiText("Next")}</Row>}
      </Section>
    )}
    <TaskTalk key={current.id} task={current} disabled={dirty || busy || stale} linkDraft={linkDraft}
      talk={speaker && (current.status !== 'done' || current.chat) ? { bot: speaker, link: () => linkChat(current),
        ask: asking?.id === current.id ? asking.words : undefined, asked: () => askLater(undefined) } : undefined} />
  </>
  const offerHelp = canChat && helper && owner === 'together' && !window.hq.utility &&
    !current?.queued && (!current || (value.status === 'open' && (!current.chat || current.bot !== helper.id)))
  if (list && !current && !dirty && view.startsWith('list:') && !section)
    return <div className="tasks-empty" role="status">
      <h3>{uiText("This task list is unavailable.")}</h3>
      <button className="secondary" onClick={data.reload}>{uiText("Refresh tasks")}</button>
      <button className="secondary" onClick={() => switchView('all')}>{uiText("Show all tasks")}</button>
    </div>
  const filters = [
    selectedBot && (selectedBot === justMe ? uiText("Just Me") : name(selectedBot)),
    selectedPriority && priority[Number(selectedPriority)] + ' priority',
    selectedTag && '#' + selectedTag,
  ].filter(Boolean)
  const hasFilters = filters.length > 0 || sort !== 'default'
  const caughtUp = today && !!list?.tasks.length && !filters.length && summary.done === summary.total
  const actions: Action[] = []
  if (!listing && !expanded) {
    if (!selection && !updating && groups.length) {
      actions.push({ label: uiText("Select tasks"), icon: ListChecks, action: () => beginSelection([]) })
      if (groups[0].label === 'Overdue')
        actions.push({ label: uiText("Select overdue"), icon: ListChecks, action: () => beginSelection(groups[0].rows.slice(0, 200)) })
    }
    if (section) {
      actions.push({ label: uiText("Edit list"), icon: SlidersHorizontal, action: () => launch('list') })
      const at = lists.indexOf(section)
      if (!readOnly && at > 0)
        actions.push({ label: uiText("Move List Up"), icon: ArrowUp, disabled: pending, action: () => moveList(section.id, -1) })
      if (!readOnly && at < lists.length - 1)
        actions.push({ label: uiText("Move List Down"), icon: ArrowDown, disabled: pending, action: () => moveList(section.id, 1) })
      if (canOpenWork(get().host, 'quick-actions')) actions.push(favoriteAction({ kind: 'tasks', view: `list:${section.id}`, name: section.name }))
    }
  }
  const utilities: Action[] = []
  if (list?.settings)
    utilities.push({ label: uiText("Task settings"), icon: Settings2, disabled: pending, action: () => launch('settings') })
  if (canImport && list?.settings)
    utilities.push({ label: uiText("Import from Reminders…"), icon: Download, disabled: pending, action: () => launch('reminders') })
  utilities.push({ label: uiText("Refresh tasks"), icon: RefreshCw, disabled: pending, action: refresh })
  const windowActions: Action[] = []
  if (showSearch) windowActions.push({ label: uiText("Search HQ"), icon: Search, action: () => modal('search') })
  if (detach) windowActions.push(detach)
  const placeholder = section
    ? 'Add to ' + section.name
    : defaults.due
      ? 'Add a task for ' + dates.label(defaults.due).toLowerCase()
      : 'Add a task'
  return (
    <div
      className={'tasks-workspace' + (showSidebar ? ' with-list' : '')}
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        if (selection || confirmDelete) {
          e.preventDefault()
          choose(undefined)
          remove(false)
        } else if (expanded || listing || dirty) {
          e.preventDefault()
          guardWorkspace(cancel)
        } else if (query) {
          e.preventDefault()
          search('')
        }
      }}
    >
      {completed &&
        list?.tasks.some((t) => t.id === completed.id && t.rev === completed.rev && t.status === 'done') &&
        createPortal(
          <div className="toast task-undo" role="status">
            <CircleCheck size={17} /> {uiText("Task completed")}
            <button disabled={pending} onClick={() => void save(completed, true)}>
              {uiText("Undo")}
            </button>
          </div>,
          document.body,
        )}
      {undoToast}
      {titleSlot &&
        navigation &&
        createPortal(
          <>
            {showSidebar ? <span className="ellipsis">{heading}</span> : navigation}
            {!listing && !expanded && summary.total > 0 && (
              <span className={remote ? 'task-overview remote-overview' : 'task-overview'}>
                <span className="task-progress">
                  {today && (
                    <svg width="17" height="17" viewBox="0 0 20 20" fill="none" strokeWidth="2.5"
                      role="progressbar" aria-label={uiText("Today’s progress")} aria-valuenow={summary.done}
                      aria-valuetext={remote ? `${summary.done} of ${summary.total} done` : undefined}
                      aria-valuemin={0} aria-valuemax={summary.total}>
                      <circle cx="10" cy="10" r="8" stroke="var(--line)" />
                      <circle cx="10" cy="10" r="8" stroke="var(--positive)" pathLength="1"
                        strokeDasharray={summary.done / summary.total + ' 1'} transform="rotate(-90 10 10)" />
                    </svg>
                  )}
                  {logbook
                    ? summary.done + ' done'
                    : today
                      ? remote ? <>
                          <span className="today-full">{summary.done} of {summary.total} done</span>
                          <span className="today-short" aria-hidden="true">{summary.done}/{summary.total}</span>
                        </> : summary.done + ' of ' + summary.total + ' done'
                      : summary.total - summary.done + ' open · ' + summary.done + ' done'}
                </span>
                {canFocus && !selection && (
                  <button
                    className="task-waiting"
                    aria-pressed={waitingOnly}
                    aria-label={waitingOnly ? uiText("Show all of Today") : summary.waiting.length + ' waiting on you'}
                    onClick={() => {
                      scrollToTop()
                      focusWaiting(!waitingOnly)
                    }}
                  >
                    {waitingOnly ? <X size={15} /> : <MessageCircle size={15} />}
                    {waitingOnly ? uiText("Show all") : summary.waiting.length + ' waiting'}
                  </button>
                )}
              </span>
            )}
            <span className="tasks-toolbar">
              {wide && (
                <Button
                  plain
                  icon={PanelLeft}
                  label={sidebar ? uiText("Hide Tasks sidebar") : uiText("Show Tasks sidebar")}
                  aria-pressed={sidebar}
                  onClick={() => set({ taskSidebar: !sidebar })}
                />
              )}
              <label className={'search-field' + (query ? ' has-query' : '')} title={searchWords}>
                <Search size={18} />
                <input
                  type="search"
                  aria-label={searchWords}
                  placeholder={searchWords}
                  value={query}
                  onChange={(e) => {
                    scrollToTop()
                    search(e.target.value)
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
                    e.preventDefault()
                    search('')
                    titleSlot.closest('header')?.querySelector('h2')?.focus()
                  }}
                />
                {query && <Button label={uiText("Clear search")} icon={X} plain size={15} onClick={() => search('')} />}
              </label>
              <Button
                plain
                icon={ListFilter}
                label={uiText("Sort and filter tasks")}
                aria-pressed={tools || hasFilters}
                aria-expanded={tools}
                onClick={() => {
                  if (!tools) scrollToTop()
                  showTools(!tools)
                }}
              />
              <Button
                plain
                icon={Ellipsis}
                label={uiText("Task actions")}
                aria-haspopup="menu"
                aria-expanded={!!menu}
                onClick={(event) => showMenu(menu ? undefined : anchor(event, false, true))}
              />
              {menu && <Menu at={menu} items={menuGroups(actions, utilities, windowActions)} close={() => showMenu(undefined)} />}
            </span>
          </>,
          titleSlot,
        )}
      {rowMenu.view}
      {showSidebar && navigation}
      <div className="task-content" aria-busy={updating} inert={updating}>
        {!current && (
          <>
            {selection && (
              <button className="secondary" onClick={() => choose(groups.flatMap((g) => g.rows).slice(0, 200))}>
                {groups.reduce((n, group) => n + group.rows.length, 0) > 200
                  ? uiText("Select first 200")
                  : uiText("Select all shown")}
              </button>
            )}
            {!tools && hasFilters && (
              <div className="task-inline task-filters">
                <span>
                  {[...filters, sort !== 'default' && sortOptions.find(([id]) => id === sort)?.[1]]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <button onClick={resetTools}>{uiText("Reset")}</button>
              </div>
            )}
          </>
        )}
        {!current && tools && (
          <div className="task-inline task-filters">
            <Select label={uiText("Sort tasks")} value={sort} disabled={pending} change={(next) => void sortBy(next)} options={sortOptions} />
            <Select
              label={uiText("Filter by Bot")}
              value={selectedBot}
              change={filterBot}
              options={[
                ['', uiText("All Bots")],
                [justMe, uiText("Just Me")],
                ...[...roster.values()].map((b): [string, string] => [b.id, b.name]),
              ]}
            />
            <Select
              label={uiText("Filter by priority")}
              value={selectedPriority}
              change={filterPriority}
              options={[['', uiText("All priorities")], ...priority.map((s, i): [string, string] => [String(i), s])]}
            />
            <Select
              label={uiText("Filter by tag")}
              value={selectedTag}
              change={filterTag}
              options={[
                ['', uiText("All tags")],
                ...tagOptions,
              ]}
            />
            <button className="secondary" onClick={resetTools}>
              {uiText("Reset")}
            </button>
          </div>
        )}
        {selection && list && (
          <TaskSelection
            items={selection}
            list={list}
            dates={dates}
            busy={pending}
            apply={apply}
            createList={createList}
            close={() => choose(undefined)}
          />
        )}
        {week}
        {current && (
          <div className="task-inline">
            <button type="button" className="secondary" disabled={busy} title={uiText("Back")} onClick={() => guardWorkspace(cancel)}>
              <ChevronLeft size={16} />
              {uiText(heading)}
            </button>
            <h3>{uiText("Task details")}</h3>
          </div>
        )}
        {current?.suggestedTitle && !dirty && !stale && (
          <button className="secondary" disabled={pending || list?.offline || current.queued}
            onClick={async () => {
              wait(true)
              fail('')
              try {
                const saved = await window.hq.call('taskUpdate', { profile, id: current.id, rev: current.rev,
                  fields: { title: current.suggestedTitle }, exactRevision: true })
                reset(saved)
                if (saved.title !== current.suggestedTitle) fail('HQ returned a different title. Review the saved task.')
              } catch (e) { fail(errorText(e)) }
              finally { wait(false); data.reload() }
            }}>Use suggested title · {current.suggestedTitle}</button>
        )}
        {!selection && (
          <form
            className={'task-form' + (expanded ? ' expanded' : '')}
            onSubmit={(e) => {
              e.preventDefault()
              const review = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='review'
              if (listing ? listName.trim() : dirty && value.title?.trim() && !stale)
                void save(current, false, review ? 'draft' : undefined)
            }}
          >
            {listing ? (
              <div className="task-quick">
                <input
                  ref={title}
                  aria-label={uiText("List name")}
                  className="field"
                  maxLength={60}
                  placeholder={uiText("List name")}
                  disabled={busy}
                  value={listName}
                  onChange={(e) => nameList(e.target.value)}
                />
                <button type="button" className="secondary" disabled={busy} onClick={cancel}>
                  {uiText("Cancel")}
                </button>
                <button className="primary" disabled={pending || !listName.trim()}>
                  {uiText("Create list")}
                </button>
              </div>
            ) : (
              <div className="task-quick">
                <input
                  ref={title}
                  aria-label={uiText("Task title")}
                  className="field"
                  maxLength={200}
                  placeholder={placeholder}
                  disabled={busy}
                  value={value.title || ''}
                  onChange={(e) => {
                    keepLiteral(false)
                    change({ title: e.target.value })
                  }}
                />
                {!expanded && (
                  <>
                    <Button
                      icon={SlidersHorizontal}
                      plain
                      label={uiText("Task options")}
                      disabled={busy}
                      onClick={() => expand(true)}
                    />
                    <button className="primary" disabled={!value.title?.trim() || pending}>
                      <Plus size={16} />
                      {uiText("Add task")}
                    </button>
                  </>
                )}
              </div>
            )}
            {proposed && (
              <div className="task-inline task-preview">
                <span>
                  {proposed.fields.title} · {proposed.summary}
                </span>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    const { tags: parsed, ...patch } = proposed.fields
                    change(patch)
                    tags((parsed || []).join(', '))
                    expand(true)
                  }}
                >
                  {uiText("Use details")}
                </button>
                <button type="button" onClick={() => keepLiteral(true)}>
                  {uiText("Keep as typed")}
                </button>
              </div>
            )}
            {expanded && (
              <>
                {/* What a Bot asks or says comes before the form, as on the iPhone. */}
                {current && current.who !== 'me' && conversation}
                <fieldset disabled={busy} className="task-fields">
                  {list && <TaskDates value={value} dates={dates} list={list} change={change} openGoal={openGoal} />}
                  {!!lists.length && (
                    <label>
                      {uiText("List")}
                      <select
                        className="field"
                        value={value.section || ''}
                        onChange={(e) => change({ section: e.target.value || null })}
                      >
                        <option value="">{uiText("No list")}</option>
                        {lists.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {current && (
                    <label>
                      {uiText("Status")}
                      <select className="field" value={value.status}
                        onChange={(e) => change({ status: e.target.value as TaskStatus })}>
                        {taskStatuses.map((id) => <option key={id} value={id}>{uiText(statusLabels[id])}</option>)}
                      </select>
                    </label>
                  )}
                  <label>
                    {uiText("Assigned to")}
                    <select
                      className="field"
                      value={owner}
                      onChange={(e) =>
                        change({
                          who: e.target.value as TaskFields['who'],
                          bot: e.target.value === 'me' ? null : value.bot || bot.id,
                          ...(e.target.value === 'me' && value.steps?.some(step=>step.who==='bot')
                            ? {steps:value.steps.map(step=>({...step,who:'me' as const}))} : {}),
                        })
                      }
                    >
                      <option value="me">{uiText("Me")}</option>
                      <option value="together">{uiText("Together")}</option>
                      <option value="bot" disabled={!!value.repeat}>
                        {uiText("Bot")}
                      </option>
                    </select>
                  </label>
                  {owner !== 'me' && (
                    <label>
                      {uiText("Bot")}
                      <select
                        className="field"
                        value={value.bot || lead}
                        onChange={(e) => change({ bot: e.target.value })}
                      >
                        {!helper && (
                          <option value={value.bot || lead} disabled>
                            {value.bot || lead} {uiText("(Unavailable)")}
                          </option>
                        )}
                        {[...roster.values()].map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name} · @{b.id}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {list?.fields && (
                    <>
                      <label>
                        {uiText("Priority")}
                        <select
                          className="field"
                          value={value.priority || 0}
                          onChange={(e) => change({ priority: Number(e.target.value) })}
                        >
                          {priority.map((p, i) => (
                            <option key={p} value={i}>
                              {p}
                            </option>
                          ))}
                        </select>
                      </label>
                      <TaskTags text={tagText} change={tags} tasks={list.tasks} />
                    </>
                  )}
                  <TaskNotes key={current?.id ?? 'new'} value={value.notes || ''}
                    change={(notes) => change({ notes })} open={(path) => showTaskFile(path, current)} />
                </fieldset>
                {(current?.status !== 'done' || !!value.steps?.length) && (
                  <Section
                    title={<>{uiText("Steps")}{!!value.steps?.length && <small> {value.steps.filter((s) => s.done).length}/{value.steps.length}</small>}</>}
                    action={
                      current?.status !== 'done' && (
                        <button
                          type="button"
                          disabled={busy || (value.steps?.length || 0) >= 50}
                          onClick={() =>
                            change({
                              steps: [
                                ...(value.steps || []),
                                { id: crypto.randomUUID(), title: '', who: 'me', done: false },
                              ],
                            })
                          }
                        >
                          <Plus size={15} /> {uiText("Add step")}
                        </button>
                      )
                    }
                  >
                    {value.steps?.map((step, i) => {
                      const stepName = step.who === 'bot' ? helper?.name || uiText("Bot") : uiText("Me")
                      const modify = (patch: Partial<typeof step>) =>
                        change({ steps: value.steps?.map((s) => (step === s ? { ...s, ...patch } : s)) })
                      return (
                        <div className="row task-step" key={step.id}>
                          <input
                            aria-label={step.title + ' · ' + stepName}
                            type="checkbox"
                            checked={step.done}
                            disabled={busy}
                            onChange={() => modify({ done: !step.done })}
                          />
                          <input
                            className="field"
                            required
                            autoFocus={!step.title}
                            aria-label={uiText("Step title")}
                            placeholder={uiText("Step title")}
                            maxLength={120}
                            disabled={busy}
                            value={step.title}
                            onChange={(e) => modify({ title: e.target.value })}
                          />
                          {stepOwnerShown(owner, step.who) && <select
                            aria-label={uiText("Step owner")}
                            className="field"
                            disabled={busy}
                            value={step.who}
                            onChange={(e) => modify({ who: e.target.value === 'bot' ? 'bot' : 'me' })}
                          >
                            <option value="me">{uiText("Me")}</option>
                            <option value="bot" disabled={owner==='me'}>{helper?.name || uiText("Bot")}</option>
                          </select>}
                          <Reorder
                            index={i}
                            count={value.steps!.length}
                            label={'step ' + (i + 1)}
                            onMove={(d) => change({ steps: move(value.steps!, i, d) })}
                          />
                          {current && !step.done && (
                            <button
                              type="button"
                              disabled={dirty || pending}
                              onClick={async () => {
                                if (
                                  await apply(
                                    {
                                      kind: 'promote',
                                      task: { id: current.id, rev: current.rev },
                                      step: step.id,
                                    },
                                    'Step moved to a new task',
                                  )
                                )
                                  cancel()
                              }}
                            >
                              {uiText("Promote")}
                            </button>
                          )}
                          <Button
                            icon={X}
                            label={'Remove step ' + (i + 1)}
                            plain
                            disabled={busy}
                            onClick={() => change({ steps: value.steps?.filter((s) => s !== step) })}
                          />
                        </div>
                      )
                    })}
                  </Section>
                )}
                {current?.who === 'me' && conversation}
                {current && <TaskResults key={current.id} task={current} profile={profile} disabled={dirty || pending || stale}
                  files={!!list?.files} document={documentChange} linkDraft={linkDraft} setLink={setLink}
                  talk={!!speaker} />}
                {current && (
                  <div className="task-inline task-options">
                    {!hq && owner !== 'me' && !!current.bot && current.status !== 'done' && (
                      <button
                        type="button"
                        disabled={dirty || pending}
                        onClick={async () => {
                          if (
                            await apply(
                              {
                                kind: 'prepare',
                                task: { id: current.id, rev: current.rev },
                                enabled: !current.prep,
                              },
                              'Preparation updated',
                            )
                          )
                            cancel()
                        }}
                      >
                        {owner==='bot'
                          ? current.prep ? 'Stop extra preparation' : 'Allow extra preparation'
                          : current.prep ? uiText("Stop Bot preparation") : uiText("Allow Bot preparation")}
                      </button>
                    )}
                    <button type="button" disabled={dirty || pending} onClick={() => duplicate(current)}>
                      {uiText("Duplicate task")}
                    </button>
                    <button type="button" onClick={() => void copy(current.title)}>
                      {uiText("Copy Title")}
                    </button>
                    {!confirmDelete ? (
                      <button
                        type="button"
                        className="danger"
                        disabled={dirty || pending}
                        onClick={() => remove(true)}
                      >
                        {uiText("Delete task")}
                      </button>
                    ) : (
                      <>
                        <span>{uiText("Permanently delete this task and its attached files?")}</span>
                        <button type="button" onClick={() => remove(false)}>
                          {uiText("Keep task")}
                        </button>
                        <button
                          type="button"
                          className="danger"
                          disabled={dirty || pending}
                          onClick={async () => {
                            if (
                              await apply(
                                { kind: 'delete', items: [{ id: current.id, rev: current.rev }] },
                                'Task removed',
                              )
                            )
                              cancel()
                          }}
                        >
                          {uiText("Confirm deletion")}
                        </button>
                      </>
                    )}
                  </div>
                )}
                {canChat && !hq && helper && owner==='bot' && value.status!=='done' && (
                  <p className="task-owner-note">
                    {helper.name} can work on assigned tasks in the background and use model credits.
                  </p>
                )}
                {watcher && !dirty && (
                  <p className="task-owner-note">
                    {roster.has(watcher) ? 'Watched by ' + name(watcher) : 'The Bot watching this list is unavailable.'}
                  </p>
                )}
                {offerHelp && helper && (
                  <p className="task-owner-note">
                    {dirty && 'Saving alone won’t send a message. '}
                    {connected
                      ? `Send the task details to ${helper.name} so they can ask which parts to take on.`
                      : `Reconnect to send a help request to ${helper.name}.`}
                  </p>
                )}
                <div className="task-actions">
                  {current && helper && !readOnly && !(canChat && current.chat) && !(offerHelp && dirty) && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={pending || dirty || stale || !!linkDraft}
                      title={uiText("Open a new draft for review")}
                      onClick={() => canChat && current.status!=='done'
                        ? void openTaskChat(current)
                        : startDraft(
                          helper.id,
                          'Can you help me with this task?\n\n' +
                            current.title +
                            '\n(Task id ' +
                            current.id +
                            ')',
                        )
                      }
                    >
                      <MessageCircle size={16} />
                      <span className="ellipsis">{offerHelp ? 'Review draft' : 'Ask ' + helper.name}</span>
                    </button>
                  )}
                  <button type="button" className="secondary" disabled={busy} onClick={cancel}>
                    {uiText("Cancel")}
                  </button>
                  {(!offerHelp || dirty) && (
                    <button className={offerHelp ? 'secondary' : 'primary'} disabled={pending || !dirty || !value.title?.trim() || stale}>
                      {busy && <Spinner />}
                      {current ? uiText("Save task") : uiText("Add task")}
                    </button>
                  )}
                  {canChat && !current && helper && owner!=='me' && (
                    <button className="secondary" type="submit" value="review"
                      disabled={pending || !dirty || !value.title?.trim()}
                      title={'Review the first message in a new task chat with '+helper.name}>
                      Add and open chat
                    </button>
                  )}
                  {offerHelp && (
                    <button type="button" className="primary"
                      disabled={pending || stale || !value.title?.trim() || !!linkDraft || !connected}
                      onClick={() => current && !dirty ? void openTaskChat(current,'send') : void save(current,false,'send')}>
                      {!current ? 'Add and send' : dirty ? 'Save and send' : 'Send help request'}
                    </button>
                  )}
                </div>
              </>
            )}
          </form>
        )}
        {stale ? (
          <div role="alert" className="feedback">
            {latest
              ? uiText("This task changed in HQ. Reload it to review the latest version.")
              : uiText("This task was removed in HQ.")}
            {latest && <button onClick={() => open(latest)}>{uiText("Reload task")}</button>}
          </div>
        ) : (
          error && (
            <div role="alert" className="feedback">
              {errorWords(error)}
            </div>
          )
        )}
        {list?.offline && <div className="feedback" role="status">{uiText("Offline · Showing tasks saved on this device.")}</div>}
        {list?.pendingEdits?.map(item => <details key={item.key}>
          <summary>{item.blocked ? 'Review unsynced changes' : 'Waiting to sync'} · {item.title}</summary>
          {item.blocked && <p role="alert">{uiText("Check the current task before applying these changes manually. HQ couldn’t confirm the save.")}</p>}
          {Object.entries(item.fields).map(([key,value])=><p key={key}>{key} · {typeof value === 'string' ? value : JSON.stringify(value)}</p>)}
          <button className="secondary" disabled={pending} onClick={async()=>{
            wait(true)
            try { await window.hq.call('discardTaskEdit',{key:item.key}); data.reload() }
            catch (e) { fail(errorText(e)) } finally { wait(false) }
          }}>{uiText("Discard local changes")}</button>
        </details>)}
        {data.error && <Feedback {...data} />}
        {!current && caughtUp && !selection && !expanded && !listing && (
          <div className="tasks-empty task-caught-up" role="status">
            <CircleCheck size={28} />
            <h3>{uiText("You’re all caught up")}</h3>
            <button onClick={() => switchView('upcoming', dates.tomorrow)}>
              {uiText("View tomorrow")} <ChevronRight size={15} />
            </button>
          </div>
        )}
        {!current && list && !waitingOnly && (
          <GoalShelf list={list} dates={dates} bots={[...roster.values()]} bot={selectedBot} today={activeView === 'today'}
            searching={searching} disabled={busy || !!selection} open={openGoal} all={() => launch('goals')} />
        )}
        {!current &&
          (groups.length
            ? sections
            : !caughtUp &&
              !data.loading &&
              !data.error && (
                <div className="tasks-empty" role="status">
                  <ClipboardCheck size={30} data-hq-tone={placeTone('tasks')} />
                  <h3>
                    {searching || filters.length
                      ? uiText("No matching tasks")
                      : upcoming && day
                        ? 'Nothing scheduled for ' + dates.label(day)
                        : uiText("No tasks here yet")}
                  </h3>
                  <p>
                    {filters.length
                      ? uiText("Clear your filters to see more tasks.")
                      : searching
                        ? uiText("Try another title, tag or Bot.")
                        : uiText("Add a task above or check another view.")}
                  </p>
                  {filters.length > 0 && (
                    <button className="secondary" onClick={clearFilters}>
                      {uiText("Clear filters")}
                    </button>
                  )}
                  {searching && (
                    <button className="secondary" onClick={() => search('')}>
                      {uiText("Clear search")}
                    </button>
                  )}
                </div>
              ))}
        {!current && !expanded && !listing && !selection && <PageActionField page="tasks" query={query}
          search={search} create={!list || busy ? undefined : { label: placeholder, text: fields.title || '', limit: 200,
            write: title => { keepLiteral(false); change({ title }) },
            review: () => {
              if (proposed) {
                const { tags: parsed, ...patch } = proposed.fields
                change(patch)
                tags((parsed || []).join(', '))
              }
              expand(true)
              focus()
            } }} />}
      </div>
    </div>
  )
}
