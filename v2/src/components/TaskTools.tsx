import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { watchTaskBrowser } from './chatViewing'
import { taskPageData } from './remoteTaskPage'
import { TaskChat } from './TaskChat'
import { TaskPageView } from './TaskPageView'
import { offersTaskPage } from '../shared/taskPageHtml'
import { sendTaskPageUpdate } from '../taskThread'
import { useEffect, useRef, useState, type HTMLAttributes } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronLeft, ChevronRight, Clipboard, Eye, Share } from 'lucide-react'
import { isHQ } from '../shared/availability'
import { get, selectBot, setDraft, shareText, toast, useHQ } from '../store'
import { workSymbols } from './WorkSymbols'
import { useIdeasLook, useIdeaUndo } from './TaskIdeasLook'
import { TaskAttachments } from './TaskAttachments'
import { errorText } from '../shared/identity'
import type { Bot } from '../shared/types'
import type { HQTask, TaskDocumentInput, TaskFields, TaskList } from '../shared/tasks'
import {
  customIntervals, customRepeat, repeatLabel,
  taskColors, ideaSources, offerAlternatives, type OfferOptions,
  type TaskChange,
  type TaskOffer,
  type TaskSection,
  type TaskPreferences,
} from '../shared/taskActions'
import { taskDay } from '../shared/taskViews'
import { offsetDate, type Calendar } from '../shared/taskSchedule'
import { Button, copy, Feedback, Row, Section, useResource } from './ui'

export type ApplyTaskChange = (change: TaskChange, message: string, trouble?: string) => Promise<boolean>
export type SubpageProps = {
  list: TaskList
  bots: Bot[]
  busy: boolean
  back: () => void
  apply: ApplyTaskChange
  protect: (key?: string) => void
}
// A date input reports every keystroke. A half-typed month reads as empty and a half-typed year as
// 0002, so hold what is being typed here and pass on only a finished date or a deliberate clear.
export function DateField({ value, change, focus }: { value: string; change: (day: string) => void; focus?: boolean }) {
  const [typed, setTyped] = useState(value)
  const typing = useRef(false)
  useEffect(() => {
    if (!typing.current) setTyped(value)
  }, [value])
  return (
    <input
      type="date"
      className="field"
      data-focus={focus || undefined}
      value={typed}
      onChange={(e) => {
        const day = e.target.value
        typing.current = true
        setTyped(day)
        if (day ? day >= '1900' && day.length === 10 : !e.target.validity.badInput) change(day)
      }}
      onBlur={(e) => {
        typing.current = false
        setTyped(value)
        if (e.target.validity.badInput) e.target.value = value
      }}
    />
  )
}
export function TaskDates({
  value,
  list,
  dates,
  change,
  openGoal,
}: {
  value: Omit<TaskFields, 'status'>
  list: TaskList
  dates: Calendar
  change: (f: TaskFields) => void
  openGoal: (id: string) => void
}) {
  const [intervalInput, setIntervalInput] = useState<string>()
  const choices = [...(list.repeats ?? []), ...(list.customRepeat ? customIntervals : [])]
  const interval = list.customRepeat && customRepeat.exec(value.repeat || '')
  const day = dates.day(value.due)
  const time = dates.time(value.due)
  const goal = list.settings?.goals && list.goals?.find((g) => g.id === value.goal)
  function schedule(day: string, time: string) {
    try {
      change(day ? { due: dates.stamp(day, time) } : { due: null, alert: null })
    } catch (e) {
      toast(e)
    }
  }
  const minutes = [0, 5, 15, 30, 60, 120, 1440]
  if (value.alert && !minutes.includes(value.alert)) minutes.push(value.alert)
  return (
    <>
      {list.fields && (
        <label>
          {uiText("Start date")}
          <DateField value={value.starts || ''} change={(day) => change({ starts: day || null })} />
        </label>
      )}
      <label>
        {uiText("Due date")}
        <DateField value={day} change={(day) => schedule(day, time)} />
      </label>
      <label>
        {uiText("Due time")}
        <input
          type="time"
          className="field"
          value={time}
          disabled={!day}
          onChange={(e) => schedule(day, e.target.value)}
        />
      </label>
      {list.fields && (
        <label>
          {uiText("Reminder")}
          <select
            className="field"
            disabled={!day || value.who === 'bot'}
            value={value.alert || 0}
            onChange={(e) => change({ alert: Number(e.target.value) || null })}
          >
            {minutes.map((n) => (
              <option key={n} value={n}>
                {!n
                  ? time
                    ? uiText("At due time")
                    : uiText("At 9 AM")
                  : n % 1440 === 0
                    ? n / 1440 + (n === 1440 ? ' day before' : ' days before')
                    : n % 60 === 0
                      ? n / 60 + ' hr before'
                      : n + ' min before'}
              </option>
            ))}
          </select>
        </label>
      )}
      {!!choices.length && (
        <label>
          {uiText("Repeat")}
          <select
            className="field"
            disabled={value.who === 'bot'}
            value={value.repeat || ''}
            onChange={(e) => change({ repeat: e.target.value || null })}
          >
            <option value="">{uiText("Never")}</option>
            {value.repeat && (!list.customRepeat || value.repeat !== 'every:1:days') && !choices.includes(value.repeat) && (
              <option value={value.repeat}>{repeatLabel(value.repeat)}</option>
            )}
            {choices.map((key) => (
              <option key={key} value={key}>
                {repeatLabel(key)}
              </option>
            ))}
            {list.customRepeat && <option value="every:1:days">{uiText("Custom interval…")}</option>}
          </select>
        </label>
      )}
      {interval && value.who !== 'bot' && <>
        <label>Repeat from
          <select className="field" value={interval[1]} onChange={e=>change({repeat: e.target.value+':'+interval[2]+':'+interval[3]+'s'})}>
            <option value="every">{uiText("Due date")}</option>
            <option value="after">{uiText("Completion")}</option>
          </select>
        </label>
        <label>Interval
          <input type="number" className="field" min={1} max={999} required value={intervalInput ?? interval[2]}
            onChange={({ target }) => {
              setIntervalInput(target.value)
              if (target.validity.valid) change({ repeat: interval[1] + ':' + Number(target.value) + ':' + interval[3] + 's' })
            }}
            onBlur={() => setIntervalInput(undefined)} />
        </label>
        <label>{uiText("Unit")}
          <select className="field" value={interval[3]} onChange={e=>change({repeat: interval[1]+':'+interval[2]+':'+e.target.value+'s'})}>
            {['day','week','month','year'].map(unit=><option key={unit} value={unit}>{unit}s</option>)}
          </select>
        </label>
      </>}
      {list.settings?.goals && !!list.goals?.length && (
        <div className="task-goal">
        <label>
          {uiText("Goal")}
          <select
            className="field"
            value={value.goal || ''}
            onChange={(e) => change({ goal: e.target.value || null, milestone: null })}
          >
            <option value="">{uiText("No goal")}</option>
            {list.goals.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>
        </label>
        {goal && <Button plain icon={ArrowUpRight} label={uiText("Open Goal")} onClick={() => openGoal(goal.id)} />}
        </div>
      )}
      {goal && !!goal.milestones.length && (
        <label>
          {uiText("Milestone")}
          <select
            className="field"
            value={value.milestone || ''}
            onChange={(e) => change({ milestone: e.target.value || null })}
          >
            <option value="">{uiText("No milestone")}</option>
            {goal.milestones.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  )
}

export function move<T>(list: T[], index: number, delta: number) {
  const copy = list.slice()
  const [item] = copy.splice(index, 1)
  copy.splice(index + delta, 0, item)
  return copy
}
export function Reorder({
  label,
  index,
  count,
  onMove,
}: {
  label: string
  index: number
  count: number
  onMove: (delta: number) => void
}) {
  if (count < 2) return null
  return (
    <>
      <Button
        label={'Move ' + label + ' up'}
        plain
        size={15}
        icon={ArrowUp}
        disabled={index === 0}
        onClick={() => onMove(-1)}
      />
      <Button
        label={'Move ' + label + ' down'}
        plain
        size={15}
        icon={ArrowDown}
        disabled={index === count - 1}
        onClick={() => onMove(1)}
      />
    </>
  )
}
export function TaskWeek({
  dates,
  chosen,
  select,
  tasks,
  drop,
}: {
  drop?: (day: string) => HTMLAttributes<HTMLElement>
  dates: Calendar
  chosen: string
  select: (day: string) => void
  tasks: HQTask[]
}) {
  const counts = new Map<string, number>()
  for (const task of tasks) {
    const key = taskDay(task, dates)
    if (key) counts.set(key, (counts.get(key) || 0) + 1)
  }
  const anchor = chosen || dates.today
  const monday = offsetDate(anchor, -((new Date(anchor).getUTCDay() + 6) % 7))
  return (
    <div className="task-week">
      <div className="task-inline">
        <Button
          label={uiText("Previous week")}
          plain
          icon={ChevronLeft}
          onClick={() => select(offsetDate(anchor, -7))}
        />
        <span>
          {dates.label(monday)} – {dates.label(offsetDate(monday, 6))}
        </span>
        <Button label={uiText("Next week")} icon={ChevronRight} plain onClick={() => select(offsetDate(anchor, 7))} />
        <button type="button" onClick={() => select(dates.today)}>
          {uiText("Jump to today")}
        </button>
        {chosen && (
          <button type="button" onClick={() => select('')}>
            {uiText("All upcoming")}
          </button>
        )}
      </div>
      <div role="group" aria-label={uiText("Week")}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name, i) => {
          const day = offsetDate(monday, i)
          const total = counts.get(day) || 0
          return (
            <button
              key={day}
              aria-label={name + ' ' + day + ', ' + total + (total === 1 ? ' task' : ' tasks')}
              aria-pressed={chosen === day}
              {...drop?.(day)}
              onClick={() => select(day)}
            >
              <small>{name}</small>
              <b>{day.slice(-2)}</b>
              <small>{total || '–'}</small>
            </button>
          )
        })}
      </div>
    </div>
  )
}

// Asking the task's Bot to change its result opens the chat with the request started.
function useRevision(task: HQTask, disabled: boolean, linkDraft: string) {
  const chat = task.chat
  const target = useHQBot(chat?.profile)
  const readOnly=useHQ(s=>s.host?.readOnly)
  const prepare=async(note:string)=>{
    if(!chat || !target || disabled || linkDraft || readOnly)return
    if(window.hq.utility){
      await window.hq.windowAction({action:'focusOwner',intent:{type:'chat',profile:chat.profile,sid:chat.session_id,note}})
      return
    }
    await selectBot(chat.profile,chat.session_id)
    const {key,threads}=get()
    const current=threads[key]
    if(!current||current.profile!==chat.profile||current.sid!==chat.session_id||current.error||current.readonly||current.archived)return
    if(current.draft||current.quoted||current.files.length||current.submitting)
      return toast('Your draft is still here. Review it before replying.')
    setDraft(note,key)
  }
  const revise=(title?:string)=>void prepare(
    'Please revise “'+(title||task.title)+'” (task '+task.id+').\n\nRequested changes\n',
  ).catch(toast)
  return { chat, target, readOnly, revise }
}

export function TaskTalk({ task, disabled, linkDraft, talk }: {
  task: HQTask
  disabled: boolean
  linkDraft: string
  /** The Bot this task talks to, when its chat can be used here. */
  talk?: Pick<React.ComponentProps<typeof TaskChat>, 'bot' | 'link' | 'ask' | 'asked'>
}) {
  const { chat, target, readOnly, revise } = useRevision(task, disabled, linkDraft)
  const online = useHQ((s) => s.status === 'online')
  const revisable = chat && target && !readOnly
  const watch = talk && online && task.status !== 'done' ? watchTaskBrowser(talk.bot, chat?.session_id) : undefined
  return talk ? (
    <TaskChat {...talk} task={task} disabled={disabled} readOnly={!!readOnly}
      hold={linkDraft ? uiText("Add or clear the link before sending.") : undefined}>
      {(revisable || watch) && (
        <div className="task-inline">
          {revisable && <button type="button" className="secondary" disabled={disabled || !!linkDraft} onClick={()=>revise()}>
            {uiText("Request changes")}
          </button>}
          {watch && <button type="button" className="secondary" onClick={() => watch.action()}>
            <Eye size={14} /> {watch.label}
          </button>}
        </div>
      )}
    </TaskChat>
  ) : chat ? (
    <div className="task-inline">
      <button
        type="button"
        className="secondary"
        disabled={disabled || !target}
        onClick={() => void selectBot(chat.profile, chat.session_id)}
      >
        {uiText("Continue task chat")}
      </button>
    </div>
  ) : null
}

export function TaskResults({
  files, document, linkDraft, setLink,
  task,
  profile,
  disabled,
  talk,
}: {
  task: HQTask
  profile: string
  disabled: boolean
  /** The task's chat can be used here. */
  talk: boolean
  files:boolean
  document:(request:TaskDocumentInput)=>Promise<boolean>
  linkDraft:string
  setLink:(value:string)=>void
}) {
  const hq = useHQ((s) => isHQ(s.host))
  const offered = offersTaskPage(task)
  const page = useResource(
    async () => {
      const names = Object.fromEntries(get().bots.filter(b => !b.members).slice(0, 100).map(b => [b.id, b.name]))
      try {
        const answer = await window.hq.call('taskPage', { profile, id: task.id, names })
        return { ...taskPageData(answer), drawn: offered ? answer.remotePage : undefined }
      } catch (error) {
        throw offered ? Error(uiText("Couldn’t open the Task Page.") + ' ' + errorWords(errorText(error))) : error
      }
    },
    [profile, task.id, task.rev, offered],
    true,
  )
  const data = page.value
  const { chat, target, readOnly, revise } = useRevision(task, disabled, linkDraft)
  const text = [
    task.title,
    task.notes,
    task.status_note,
    data?.summary,
    data?.next,
    ...(data?.blocks.flatMap((b) => [
      b.title,
      b.text,
      ...b.numbers.map((n) => [n.label, n.value, n.note].filter(Boolean).join(' ')),
      b.table?.columns.join('\t'),
      ...(b.table?.rows.map((row) => row.join('\t')) || []),
    ]) || []),
    ...(task.made?.map(m => m.kind === 'file' || m.title === m.ref ? m.title : m.title + ' ' + m.ref) || []),
  ]
    .filter(Boolean)
    .join('\n')
  const share = <>
    <button type="button" className="secondary" onClick={() => void copy(text)}>
      <Clipboard size={14} /> {uiText("Copy result")}
    </button>
    <button type="button" className="secondary" onClick={()=>void shareText(text).catch(toast)}>
      <Share size={14}/> {uiText("Share result")}
    </button>
  </>
  return (
    <>
      <details className="task-panel">
        <summary>{hq ? uiText("Files and links") : uiText("Task page and deliverables")}</summary>
        <TaskAttachments task={task} profile={profile} files={files} disabled={disabled} document={document}
          linkDraft={linkDraft} setLink={setLink} revise={chat&&target&&!readOnly?revise:undefined}/>
        {page.error || !data ? (
          <Feedback {...page} />
        ) : data.drawn ? (
          <TaskPageView title={task.title} html={data.drawn}
            update={chat && talk && !readOnly && !disabled && !linkDraft && !window.hq.utility && task.status !== 'done'
              ? () => sendTaskPageUpdate(chat, task) : undefined}>
            {share}
          </TaskPageView>
        ) : (
          <>
            <div className="task-inline">
              {share}
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  void window.hq.call('export', { name: 'Task result.txt', content: text }).catch(toast)
                }
              >
                {uiText("Export result")}
              </button>
            </div>
            {data?.summary && <p>{data.summary}</p>}
            {data?.next && <p>Next · {data.next}</p>}
            {data?.blocks.map((b, i) => (
              <section key={i}>
                <h4>{b.title}</h4>
                <p>{b.text}</p>
                {b.numbers.map((n, j) => (
                  <p key={j}>
                    {n.label} · {n.value} {n.note}
                  </p>
                ))}
                {b.table && (
                  <div className="task-table">
                    <table>
                      <thead>
                        <tr>
                          {b.table.columns.map((c, j) => (
                            <th key={j}>{c}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {b.table.rows.map((row, j) => (
                          <tr key={j}>
                            {row.map((v, k) => (
                              <td key={k}>{v}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            ))}
            {!data?.summary && !data?.next && !data?.blocks.length && !task.made?.length && (
              <p>{uiText("No deliverables yet.")}</p>
            )}
          </>
        )}
      </details>
      {task.watch && <Row detail={task.watch}>{uiText("Watching for")}</Row>}
      {task.nextCheck && <Row detail={task.nextCheck}>{uiText("Next check")}</Row>}
      {task.pageAt && <Row detail={task.pageAt}>{uiText("Page updated")}</Row>}
      {task.from && <Row detail={task.from}>{uiText("Found in")}</Row>}
      <details className="task-panel">
        <summary>{uiText("Task history")}</summary>
        {task.created_at && <Row detail={new Date(task.created_at).toLocaleString()}>{uiText("Created")}</Row>}
        {task.log
          ?.slice()
          .reverse()
          .map((item, i) => (
            <Row key={i} detail={item.by + ' · ' + new Date(item.at).toLocaleString()}>
              {hq ? logWords(item.text) : item.text}
            </Row>
          ))}
        {!task.log?.length && !task.created_at && <p>{uiText("No changes recorded yet.")}</p>}
      </details>
    </>
  )
}
/** What HQ writes in a task’s history, in the person’s language. A Bot’s own words stay as they are. */
export function logWords(text: string) {
  for (const [form, words] of [[/^Given to (.+)$/, 'Given to %@'], [/^Ticked “(.+)”$/, 'Ticked “%@”'], [/^repeats: due (.+)$/, 'repeats: due %@']] as const) {
    const found = form.exec(text)
    if (found) return uiText(words).replace('%@', () => found[1])
  }
  return uiText(text)
}
function useHQBot(id?: string) {
  return useHQ((s) => s.bots.find((b) => !b.members && b.id === id))
}

export function TaskSettings({ list, bots, apply, protect, busy, back, reminders }: SubpageProps & { reminders?: () => void }) {
  const hq = useHQ((s) => isHQ(s.host))
  const [before] = useState(list.settings!)
  const [fields, stage] = useState<Partial<TaskPreferences>>({})
  function change(update: Partial<TaskPreferences>) {
    stage((prev) => {
      const next = { ...prev, ...update }
      for (const k of Object.keys(next) as (keyof TaskPreferences)[])
        if (JSON.stringify(next[k]) === JSON.stringify(before[k])) delete next[k]
      return next
    })
  }
  const value = { ...before, ...fields },
    dirty = Object.keys(fields).length > 0
  const selected = value.ideas_bots?.length ? value.ideas_bots : [value.ideas_bot || 'default']
  const sources = value.ideas_sources ?? ideaSources()
  const people = [...new Set([...bots.map(b => b.id), ...selected, ...sources.chat_bots])]
  const label = (id: string) => bots.find(b => b.id === id)?.name || id
  const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]
  useProtect(dirty, protect, 'task settings')
  return (
    <form
      className="task-form expanded"
      onSubmit={async (e) => {
        e.preventDefault()
        const patch = { ...fields }
        if (patch.ideas_bots || patch.ideas_bot) {
          patch.ideas_bot = selected[0]
          patch.ideas_bots = selected
        }
        if (patch.ideas_sources) patch.ideas_sources = { ...sources, connectors: sources.connectors.map(s => s.trim()).filter(Boolean) }
        if (dirty && (await apply({ kind: 'preferences', before, fields: patch }, 'Task settings saved'))) back()
      }}
    >
      <h3>{uiText("Task settings")}</h3>
      {reminders && (
        <div className="task-actions">
          <button type="button" className="secondary" disabled={busy} onClick={reminders}>
            {uiText("Import from Apple Reminders")}
          </button>
        </div>
      )}
      <p>
        {hq ? uiText("For all Bots on this Mac. Turning Tasks off keeps your tasks and lists.")
          : 'Applies to all Bots on this gateway. Turning Tasks off keeps your lists and stops background preparation.'}
      </p>
      <fieldset className="task-fields" disabled={busy}>
        <label>
          <input
            type="checkbox"
            checked={value.enabled}
            onChange={(e) => change({ enabled: e.target.checked })}
          />{' '}
          {uiText("Enable Tasks")}
        </label>
        {list.goals && (
          <label>
            <input
              type="checkbox"
              checked={value.goals}
              onChange={(e) => change({ goals: e.target.checked })}
            />{' '}
            {uiText("Enable Goals")}
          </label>
        )}
        <label>
          {uiText("Capture from chat")}
          <select
            className="field"
            value={value.capture}
            onChange={(e) => change({ capture: e.target.value as TaskPreferences['capture'] })}
          >
            <option value="ask">{uiText("Ask first")}</option>
            <option value="auto">{uiText("Automatically")}</option>
            <option value="off">{uiText("Off")}</option>
          </select>
        </label>
        {!hq && <><label>
          {uiText("Preparation runs per day")}
          <input
            type="number"
            className="field"
            required
            min={0}
            max={100}
            value={value.prep_per_day}
            onChange={(e) => change({ prep_per_day: e.target.valueAsNumber })}
          />
        </label>
        <label>
          {uiText("Preparation interval in hours")}
          <input
            type="number"
            className="field"
            required
            min={1}
            max={24}
            value={value.prep_every_hours}
            onChange={(e) => change({ prep_every_hours: e.target.valueAsNumber })}
          />
        </label>
        <label>
          {uiText("Quiet hours start")}
          <input
            className="field"
            required
            type="time"
            value={value.quiet_start}
            onChange={(e) => change({ quiet_start: e.target.value })}
          />
        </label>
        <label>
          {uiText("Quiet hours end")}
          <input
            className="field"
            required
            type="time"
            value={value.quiet_end}
            onChange={(e) => change({ quiet_end: e.target.value })}
          />
        </label></>}
        {list.ideas && (
          <>
            <label className="task-notes">
              <input
                type="checkbox"
                checked={value.ideas}
                onChange={(e) => change({ ideas: e.target.checked })}
              />{' '}
              Suggest tasks daily using the Bots and sources configured in HQ. By default this reads recent
              chats and memory and may use model credits.
            </label>
            {value.ideas && (
              <>
                <div className="task-notes">
                  <strong>{uiText("Bots that suggest tasks")}</strong>
                  <div className="task-inline">{people.map(id => (
                    <label key={id}><input type="checkbox" checked={selected.includes(id)}
                      disabled={selected.length === 1 && selected[0] === id}
                      onChange={() => {
                        const ids = toggle(selected, id)
                        change({ ideas_bots: ids, ideas_bot: ids[0] })
                      }} /> {label(id)}{selected[0] === id && ' (primary)'}</label>
                  ))}</div>
                  <strong>{uiText("Sources")}</strong>
                  <div className="task-inline">{(['chats', 'memory', 'files', 'web'] as const).map(key => (
                    <label key={key}><input type="checkbox" checked={sources[key]}
                      onChange={e => change({ ideas_sources: { ...sources, [key]: e.target.checked } })} />
                      {{ chats: 'Recent chats', memory: 'Memory', files: 'Files', web: 'Web' }[key]}</label>
                  ))}</div>
                  {sources.chats && <>
                    <p>Include recent chats from {sources.chat_bots.length ? 'selected Bots' : 'all Bots'}.</p>
                    <div className="task-inline">{people.map(id => (
                      <label key={id}><input type="checkbox" checked={!sources.chat_bots.length || sources.chat_bots.includes(id)}
                        disabled={people.length === 1 || (sources.chat_bots.length === 1 && sources.chat_bots[0] === id)}
                        onChange={() => {
                          const selected = toggle(sources.chat_bots.length ? sources.chat_bots : people, id)
                          change({ ideas_sources: { ...sources, chat_bots: selected.length === people.length ? [] : selected } })
                        }} />
                        {label(id)}</label>
                    ))}</div>
                  </>}
                  {!!list.ideaConnectors?.length && <div className="task-inline">
                    {list.ideaConnectors.map(app => <label key={app.id}>
                      <input type="checkbox" checked={sources.connectors.includes(app.id)} onChange={e => {
                        const owner = e.target.checked && !app.bots.some(id => selected.includes(id)) &&
                          app.bots.find(id => bots.some(b => b.id === id))
                        change({ ideas_sources: { ...sources, connectors: toggle(sources.connectors, app.id) },
                          ...(owner && { ideas_bots: [...selected, owner], ideas_bot: selected[0] }) })
                      }} /> {app.name} · {app.bots.map(label).join(', ')}
                    </label>)}
                  </div>}
                  <label>Connected app IDs, one per line
                    <textarea className="field" placeholder="mcp:calendar" value={sources.connectors.join('\n')}
                      onChange={e => change({ ideas_sources: { ...sources, connectors: e.target.value.split('\n') } })} />
                  </label>
                  <label>What to look for
                    <textarea className="field" maxLength={800} value={value.ideas_note || ''}
                      onChange={e => change({ ideas_note: e.target.value })} />
                  </label>
                </div>
                <label>
                  {uiText("Suggestion time")}
                  <input
                    className="field"
                    type="time"
                    required
                    value={value.ideas_at}
                    onChange={(e) => change({ ideas_at: e.target.value })}
                  />
                </label>
                <label>
                  {uiText("Suggestions per day")}
                  <input
                    className="field"
                    type="number"
                    min={1}
                    max={5}
                    required
                    value={value.ideas_max}
                    onChange={(e) => change({ ideas_max: e.target.valueAsNumber })}
                  />
                </label>
              </>
            )}
          </>
        )}
      </fieldset>
      <div className="task-actions">
        <button type="button" className="secondary" onClick={back}>
          {uiText("Cancel")}
        </button>
        <button className="primary" disabled={busy || !dirty}>
          {uiText("Save settings")}
        </button>
      </div>
    </form>
  )
}

export function useProtect(dirty: boolean, protect: SubpageProps['protect'], name: string) {
  useEffect(() => {
    if (dirty) {
      protect(name)
      return () => protect()
    }
  }, [dirty, protect, name])
}
export function TaskLists({
  section,
  bots,
  rev,
  busy,
  back,
  protect,
  apply,
}: { section: TaskSection; rev: number } & Omit<SubpageProps, 'list'>) {
  const [value, change] = useState(section)
  const [remove, confirm] = useState(false)
  const dirty = value !== section
  useProtect(dirty, protect, 'list')
  return (
    <form
      className="task-form expanded"
      onSubmit={async (e) => {
        e.preventDefault()
        if (
          await apply(
            { kind: 'section', section: value, rev, remove },
            remove ? 'List deleted' : 'List saved',
          )
        )
          back()
      }}
    >
      <h3>{uiText("Edit list")}</h3>
      <fieldset className="task-fields" disabled={busy || remove}>
        <label>
          {uiText("List name")}
          <input
            className="field"
            required
            maxLength={60}
            value={value.name}
            onChange={(e) => change({ ...value, name: e.target.value })}
          />
        </label>
        <label>List icon (SF Symbol)
          <input className="field" list="task-symbols" maxLength={100} placeholder="checklist" value={value.icon || ''}
            onChange={e => change({ ...value, icon: e.target.value })} />
          <datalist id="task-symbols">{workSymbols.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</datalist>
        </label>
        <label>Bot that manages this list
          <select className="field" value={value.bot || ''} onChange={e => change({ ...value, bot: e.target.value })}>
            <option value="">{uiText("None")}</option>
            {value.bot && !bots.some(b => b.id === value.bot) && <option>{value.bot}</option>}
            {bots.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        {value.bot && <label><input type="checkbox" checked={value.adds === 'ask'}
          onChange={e => change({ ...value, adds: e.target.checked ? 'ask' : 'auto' })} /> Ask before adding tasks</label>}
        {section.checked_at && <p>Last checked · {section.checked_at}</p>}
        <label>
          {uiText("List color")}
          <select
            className="field"
            value={value.color || ''}
            onChange={(e) => change({ ...value, color: e.target.value })}
          >
            <option value="">{uiText("Default")}</option>
            {taskColors.map((c) => (
              <option key={c} value={c}>
                {c[0].toUpperCase() + c.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.today !== false}
            onChange={(e) => change({ ...value, today: e.target.checked })}
          />{' '}
          {uiText("Show next tasks in Today")}
        </label>
      </fieldset>
      {remove && <p>Delete “{section.name}”? Tasks stay in your workspace without a list.</p>}
      <div className="task-actions">
        {!remove && (
          <button type="button" className="danger" disabled={busy} onClick={() => confirm(true)}>
            {uiText("Delete list")}
          </button>
        )}
        <button className="secondary" type="button" onClick={() => (remove ? confirm(false) : back())}>
          {uiText("Cancel")}
        </button>
        <button className="primary" disabled={busy || (!remove && (!dirty || !value.name.trim()))}>
          {remove ? uiText("Confirm deletion") : uiText("Save list")}
        </button>
      </div>
    </form>
  )
}
export function Suggestions({ list, busy: saving, bots, apply, reload }: SubpageProps & { reload: () => void }) {
  const name = (id: string) => bots.find((b) => b.id === id)?.name || id
  const [undo, confirm] = useState('')
  const look = useIdeasLook(!!list.ideas && list.settings?.ideas === true, reload)
  const idea = useIdeaUndo(reload)
  const looker = name(list.settings?.ideas_bot || 'default')
  const [checking, check] = useState(false)
  const [failure, fail] = useState<{ id: string; message: string }>()
  const busy = saving || checking
  async function answer(
    button: HTMLButtonElement,
    offer: TaskOffer,
    action: 'accept' | 'decline' | 'undo',
    message: string,
    options: OfferOptions = {},
  ) {
    if (busy) return
    const change: TaskChange = { kind: 'offer', id: offer.id, action, ...options }
    if (offer.kind === 'list') return apply(change, message)
    // A check-in can stay open while another client disables Goals. Match
    // the proposal again before acting, just as we do for a card in chat.
    fail(undefined)
    check(true)
    try {
      const latest = await window.hq.call('tasks', { profile: 'default' })
      if (!button.isConnected) return
      if (latest.enabled === false) throw Error('Tasks is turned off in HQ.')
      if (latest.settings?.goals === false) throw Error('Goals is turned off in HQ.')
      const current = latest.offers?.find((o) => o.id === offer.id)
      if (!current || JSON.stringify(current) !== JSON.stringify(offer))
        throw Error('This proposal changed in HQ. Refresh Tasks and review it again.')
      await apply(change, message)
    } catch (error) {
      fail({ id: offer.id, message: errorText(error) })
    } finally {
      check(false)
    }
  }
  if (list.enabled === false) return <p className="tasks-empty">{uiText("Tasks is turned off in HQ.")}</p>
  return (
    <>
      <Section title={uiText("Suggested tasks")} action={look.head}>
        {look.error && <Row><span role="alert">{errorWords(look.error)}</span></Row>}
        {list.ideas?.length ? (
          list.ideas.map((i) => (
            <Row
              key={i.id}
              detail={
                <>
                  {[i.why, i.help, name(i.bot)].filter(Boolean).join(' · ')}
                  <span className="task-inline">
                    <button
                      disabled={busy}
                      onClick={() =>
                        void apply({ kind: 'idea', id: i.id, action: 'dismiss' }, 'Suggestion dismissed')
                          .then((done) => { if (done) idea.dismissed(i.id) })
                      }
                    >
                      {uiText("Dismiss")}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => void apply({ kind: 'idea', id: i.id, action: 'add' }, 'Task saved')}
                    >
                      {uiText("Add task")}
                    </button>
                    {i.who !== 'me' && (
                      <button
                        disabled={busy}
                        onClick={() => void apply({ kind: 'idea', id: i.id, action: 'start' }, 'Task saved')}
                      >
                        {uiText("Add and start")}
                      </button>
                    )}
                  </span>
                </>
              }
            >
              {i.title}
            </Row>
          ))
        ) : (
          <Row>
            {list.settings?.ideas ? look.looking
              ? uiText("%@ is looking now. New ideas show here in a minute or two.").replace('%@', () => looker)
              : [uiText("No new suggestions."), look.at && uiText("%1$@ looks again at %2$@.").replace('%1$@', () => looker)
                .replace('%2$@', look.at)].filter(Boolean).join(' ') : 'Enable daily suggestions in Task settings.'}
          </Row>
        )}
      </Section>
      {idea.view}
      <Section title={uiText("Proposals from Bots")}>
        {list.offers?.length ? (
          list.offers.map((o) => (
            <Row
              key={o.id}
              detail={
                <>
                  {[name(o.bot), o.summary, o.why, ...o.milestones, ...o.tasks].filter(Boolean).join(' · ')}
                  {failure?.id === o.id && <span role="alert"> {failure.message}</span>}
                  <span className="task-inline">
                    {o.state === 'new' ? (
                      <>
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={(e) => void answer(e.currentTarget, o, 'decline', 'Proposal declined')}
                        >
                          {uiText("Decline")}
                        </button>
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={(e) => void answer(e.currentTarget, o, 'accept', 'Proposal accepted')}
                        >
                          {uiText("Accept proposal")}
                        </button>
                        {offerAlternatives(o.kind, !!(o.tasks.length || o.milestones.length)).map(([label, options]) =>
                          <button key={label} className="secondary" disabled={busy}
                            onClick={e => void answer(e.currentTarget, o, 'accept', label, options)}>{label}</button>)}
                      </>
                    ) : (
                      <>
                        {o.move && (
                          <>
                            <button
                              disabled={busy}
                              onClick={() =>
                                void apply({ kind: 'offer', id: o.id, action: 'move' }, 'Tasks moved')
                              }
                            >
                              {uiText("Move existing tasks")}
                            </button>
                            <button
                              disabled={busy}
                              onClick={() =>
                                void apply({ kind: 'offer', id: o.id, action: 'leave' }, 'Tasks kept')
                              }
                            >
                              {uiText("Leave in place")}
                            </button>
                          </>
                        )}
                        {undo === o.id ? (
                          <>
                            <span>{uiText("Remove unchanged items added by this proposal?")}</span>
                            <button onClick={() => confirm('')}>{uiText("Keep")}</button>
                            <button
                              className="danger"
                              disabled={busy}
                              onClick={(e) => void answer(e.currentTarget, o, 'undo', 'Acceptance undone')}
                            >
                              Undo acceptance
                            </button>
                          </>
                        ) : (
                          <button disabled={busy} onClick={() => confirm(o.id)}>
                            Undo accepted proposal
                          </button>
                        )}
                      </>
                    )}
                  </span>
                </>
              }
            >
              {o.title || list.goals?.find((g) => g.id === o.goal)?.title || o.kind} ·{' '}
              {o.kind === 'checkin' ? 'Check-in' : o.kind}
            </Row>
          ))
        ) : (
          <Row>{uiText("No pending proposals.")}</Row>
        )}
      </Section>
    </>
  )
}
