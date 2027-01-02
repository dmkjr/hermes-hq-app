import { macOrWindows } from '../shared/computer'
import { uiText } from '../shared/localization'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, Plus, RefreshCw, Search, Star, Trash2, X } from 'lucide-react'
import { guardWorkspace, selectBot, startDraft, toast, useHQ } from '../store'
import { isOpenClaw } from '../shared/availability'
import { goalChat } from '../goalPlan'
import { errorText } from '../shared/identity'
import { sourceWords } from '../shared/goalCare'
import { mayAskPlan, needsPlan, planNotAsked, planRequest, updateRequest } from '../shared/goalChat'
import { researchPlanRequest } from '../shared/autonomousWork'
import { taskColors, type GoalChange, type GoalFields, type MeasureSource } from '../shared/taskActions'
import { quickGoal, taskCalendar } from '../shared/taskSchedule'
import type { HQTask, ListedGoal } from '../shared/tasks'
import type { Bot } from '../shared/types'
import { sendGoalRequest } from '../taskThread'
import { Button, Dialog, Row, Section, Feedback, Spinner, useResource } from './ui'
import { GoalCare } from './GoalCare'
import { GoalRing } from './GoalRing'
import { TaskPageView } from './TaskPageView'
import { goalProgress } from './quick/taskModel'
import { GoalChat } from './TaskChat'
import { GoalTasks, type GoalTaskHost } from './GoalTasks'
import { useGoalMenu } from './GoalMenu'
import { favoriteAction } from './favoriteAction'
import { GoalRow } from './GoalRows'
import { goalBar, goalSections } from './goalCards'
import { useTaskOrder } from './TaskOrder'
import { useToday } from './useToday'
import { move, Reorder, useProtect, type SubpageProps } from './TaskTools'

const status = { active: 'Active', paused: 'Paused', achieved: 'Achieved', let_go: 'Let go' }
const blank: GoalFields = {
  title: '',
  why: '',
  due: null,
  status: 'active',
  lead: null,
  helpers: [],
  milestones: [],
  measure: null,
  adds: 'ask',
  review: null,
  known_to_all: true,
  color: '',
}
function GoalPage({ goal, bots }: { goal: ListedGoal; bots: Bot[] }) {
  const page = useResource(() => window.hq.call('taskPage', { profile: 'default', id: 'goal:' + goal.id,
    names: Object.fromEntries(bots.slice(0, 100).map((b) => [b.id, b.name])) }), [goal.id, goal.rev], true)
  const data = page.value
  return <div className="task-panel">
    <Feedback {...page} />
    {data?.html ? <TaskPageView goal title={goal.title} html={data.html} /> : data && <>
      <p>{data.summary || goal.stands || uiText("No goal update yet.")}</p>
      {data.next && <p>{uiText("Next")} · {data.next}</p>}
      {data.blocks.map((block, i) => <section key={i}><h4>{block.title}</h4><p>{block.text}</p>
        {block.numbers.map((n, j) => <p key={j}>{[n.label, n.value, n.note].join(' ')}</p>)}
        {block.table && [block.table.columns, ...block.table.rows].map((row, j) => <p key={j}>{row.join(' · ')}</p>)}
      </section>)}
    </>}
  </div>
}

const sameSource = (a?: MeasureSource, b?: MeasureSource) => JSON.stringify(a ?? 'you') === JSON.stringify(b ?? 'you')
const measureOf = (measure: GoalFields['measure']) =>
  measure && [measure.start, measure.now, measure.target, measure.unit, measure.source ?? 'you']
/** What a save sends. An unchanged number stays out, so it never counts as progress. Its source goes only when it
 *  changed: writing it clears when its Bot last looked. */
function saved(fields: GoalFields, before?: ListedGoal | null): GoalChange {
  if (before && JSON.stringify(measureOf(fields.measure)) === JSON.stringify(measureOf(before.measure))) {
    const { measure: _, ...rest } = fields
    return rest
  }
  if (!fields.measure) return fields
  const { source, ...measure } = fields.measure
  const next = source && source !== 'you' ? { ...source, what: source.what.trim() } : 'you'
  return { ...fields, measure: sameSource(next, before?.measure?.source) ? measure : { ...measure, source: next } }
}

export function TaskGoals(props: SubpageProps & {
  open: (t: HQTask) => void
  initial?: string
  tasks: Omit<GoalTaskHost, 'open'>
  /** Makes the goal's chat with its lead when it has none yet. Nothing is sent. */
  link: (goal: ListedGoal) => Promise<ListedGoal>
}) {
  const [current, edit] = useState<ListedGoal | null>()
  const [q, search] = useState('')
  const { list, open, bots, busy, protect, apply } = props
  const goals =
    list.goals?.filter((g) =>
      [g.title, g.why, g.lead, ...g.helpers, ...g.milestones.map((m) => m.title)]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase()),
    ) || []
  const [fields, update] = useState<GoalFields>(blank)
  const [page, showPage] = useState(false)
  const [dirty, touch] = useState(false)
  const [literal, keepLiteral] = useState(false)
  useHQ((s) => s.prefs.quickBoard) // The Favorites button follows the board.
  const language = useHQ((s) => s.prefs.language)
  const timezone = useHQ((s) => s.prefs.timezone)
  const today = useToday(timezone)
  const dates = useMemo(() => taskCalendar(language, timezone), [language, timezone, today])
  const [adding, type] = useState(false)
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  // The same connections whose tasks have a chat of their own. The rest keep a draft you review.
  const linked = useHQ((s) => !!s.host && !isOpenClaw(s.host) &&
    (s.host.remoteTasks === true || (macOrWindows(s.host.platform) && s.host.gatewayName === undefined)))
  const canChat = useHQ((s) => !s.host?.readOnly && !isOpenClaw(s.host))
  useProtect(dirty || adding, protect, 'goal')
  // Open Goal in a task's menu lands on that goal, with the list behind it.
  useEffect(() => {
    const goal = list.goals?.find((g) => g.id === props.initial)
    if (goal) choose(goal)
  }, [])
  // Its lead or another device can change an open goal. Without unsaved words the page follows.
  useEffect(() => {
    const latest = list.goals?.find((g) => g.id === current?.id)
    if (!current || !latest || latest.rev <= current.rev) return
    // Making the goal's chat is this page's own write. It touches nothing you are editing.
    // A Bot looking at the number again changes only when it looked.
    const fields = (g: ListedGoal) => JSON.stringify((Object.keys(blank) as (keyof GoalFields)[])
      .map((key) => key === 'measure' ? measureOf(g.measure) : g[key]))
    if (dirty && fields(latest) !== fields(current)) return
    edit(latest)
    if (!dirty) update(latest)
  }, [list.goals, current, dirty])
  function choose(next?: ListedGoal | null) {
    type(false)
    showPage(false)
    addUnder(undefined)
    edit(next)
    update(next || blank)
    touch(false)
    keepLiteral(false)
  }
  function patch(changes: Partial<GoalFields>) {
    update({ ...fields, ...changes })
    touch(true)
  }
  const [asking, ask] = useState<string>()
  const [byHand, setByHand] = useState(false)
  const [spot, addUnder] = useState<{ milestone: string }>()
  const value = useRef<HTMLInputElement>(null)
  const name = (id: string) => bots.find((b) => b.id === id)?.name || id
  // One request to the goal's lead, in the goal's own chat, which is made when there is none yet.
  async function askLead(goal: ListedGoal, text: string, quiet: boolean) {
    if (asking) return
    if (quiet && window.hq.utility)
      return void window.hq.windowAction({ action: 'focusOwner', intent: { type: 'goalUpdate', goal: goal.id } }).catch(toast)
    ask(quiet ? 'update' : 'step')
    try {
      const chat = await goalChat(goal, props.link)
      // A detached window holds no chats. The words wait in the main window for you to send.
      if (window.hq.utility)
        return void await window.hq.windowAction({ action: 'focusOwner', intent: {
          type: 'chat', profile: chat.profile, sid: chat.session_id, note: text } })
      await sendGoalRequest(chat, text, quiet)
      if (quiet) toast(uiText("Asked %@ for an update.").replace('%@', () => name(chat.profile)))
    } catch (e) {
      toast(errorText(e))
    } finally {
      ask(undefined)
    }
  }
  const lead = useRef<HTMLSelectElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const [unfolded, unfold] = useState<string[]>([])
  const sections = goalSections(goals)
  const active = goalSections(list.goals ?? []).find((section) => section.id === 'active')?.goals ?? []
  // Only goals that moved are written, each as its own small change, so nothing else on them can be lost.
  const order = useTaskOrder({
    enabled: !readOnly && !busy && !q.trim(),
    apply: async (change, message) => {
      if (change.kind !== 'batch') return false
      for (const { id, rev, fields: { position } } of change.items)
        if (!(await apply({ kind: 'goalAnswer', task: { id, rev }, fields: { position: position! } }, message))) return false
      return true
    },
    focus: (id) => requestAnimationFrame(() => rows.current?.querySelector<HTMLElement>('[data-goal="' + CSS.escape(id) + '"]')?.focus()),
    fail: toast,
  })
  const menu = useGoalMenu({
    goals: list.goals, busy, apply, open: choose, gone: () => choose(),
    team: list.teams && bots.length ? (goal) => {
      choose(goal)
      requestAnimationFrame(() => {
        lead.current?.scrollIntoView({ block: 'center' })
        lead.current?.focus()
      })
    } : undefined,
    move: (goal) => {
      const at = q.trim() ? -1 : active.findIndex((g) => g.id === goal.id)
      return at < 0 ? {} : {
        ...(at > 0 && { up: () => void order.move(active, at, at - 1) }),
        ...(at < active.length - 1 && { down: () => void order.move(active, at, at + 1) }),
      }
    },
  })
  if (list.enabled === false) return <p className="tasks-empty">{uiText("Tasks is turned off in HQ.")}</p>
  if (list.settings?.goals === false)
    return <p className="tasks-empty">{uiText("Enable Goals in Task settings to view goals.")}</p>
  if (current === undefined)
    return (
      <>
        <div className="task-quick">
          <input
            type="search"
            className="field"
            aria-label={uiText("Search goals")}
            value={q}
            placeholder={uiText("Search goals")}
            onChange={(e) => search(e.target.value)}
          />
          <button className="primary" disabled={busy} onClick={() => choose(null)}>
            <Plus size={16} /> {uiText("New goal")}
          </button>
        </div>
        <div ref={rows} className="goal-groups">
          {sections.map(({ id, title, goals, folds }) => {
            const shown = !folds || !!q.trim() || unfolded.includes(id)
            return (
              <Section key={id} className="task-group" title={<><span>{uiText(title)}</span>{' '}<small>{goals.length}</small></>}
                action={folds && !q.trim() && (
                  <button type="button" aria-expanded={shown} aria-label={(shown ? uiText("Hide") : uiText("Show")) + ' ' + uiText(title)}
                    onClick={() => unfold(shown ? unfolded.filter((key) => key !== id) : [...unfolded, id])}>
                    {shown ? uiText("Hide") : uiText("Show")}
                  </button>
                )}>
                {shown && goals.map((goal, index) => (
                  <GoalRow key={goal.id} goal={goal} list={list} dates={dates} bots={bots} busy={busy} readOnly={readOnly}
                    open={() => choose(goal)} tick={props.tasks.toggle} context={menu.context(goal)}
                    order={id === 'active' ? order.row(goals, index) : {}} />
                ))}
              </Section>
            )
          })}
        </div>
        {!goals.length && (
          <p className="tasks-empty">
            {q ? uiText("No matching goals.") : 'Add a goal, then link tasks to its milestones.'}
          </p>
        )}
        {menu.view}
      </>
    )
  const proposed = !current && !literal && !fields.due && quickGoal(fields.title, dates)
  const leadBot = bots.find((b) => b.id === fields.lead)
  const missingHelpers = fields.helpers.filter((id) => !bots.some((b) => b.id === id))
  const measure = fields.measure
  const source = measure?.source && measure.source !== 'you' ? measure.source : undefined
  const readers = [...new Set([fields.lead, ...fields.helpers, source?.bot].filter((id): id is string => !!id))]
  const read = current?.measure && source && sameSource(source, current.measure.source) ? sourceWords(current.measure, dates, name) : ''
  const review = fields.review
  const chat = current?.chat
  const leader = current && bots.find((b) => b.id === current.lead)
  const latest = list.goals?.find((g) => g.id === current?.id)
  const favorite = latest && favoriteAction({ kind: 'goal', goal: latest.id, name: latest.title })
  const stale = !!current && latest?.rev !== current.rev
  // The lead can be asked here: the add-on keeps teams and this window can use the goal's chat.
  const askable = !!current && !!leader && !!list.teams && linked && canChat && !list.offline
  return (
    <>
      <form
        className="task-form expanded"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!dirty || busy || stale || !fields.title.trim()) return
          if (
            await apply(
              { kind: 'goal', task: current ? { id: current.id, rev: current.rev } : undefined, fields: saved(fields, current) },
              'Goal saved',
            )
          )
            choose()
        }}
      >
        <div className="task-inline">
          <Button
            label={uiText("Back to goals")}
            plain
            icon={ChevronLeft}
            onClick={() => guardWorkspace(() => choose())}
          />
          {current && <GoalRing color={fields.color} fraction={goalProgress(current, list, dates).fraction}
            quiet={current.status === 'paused' || current.status === 'let_go'} />}
          <h3>{current ? uiText("Goal details") : uiText("New goal")}</h3>
          {current && <button type="button" className="secondary" aria-expanded={page}
            onClick={() => showPage(!page)}>{page ? uiText("Hide goal page") : uiText("View goal page")}</button>}
          {askable && (
            <>
              <button type="button" className="secondary" disabled={dirty || stale || !!asking}
                onClick={() => void askLead(current, updateRequest(current), true)}>
                {asking === 'update' ? <Spinner size={14} /> : <RefreshCw size={14} />} {uiText("Ask for an Update")}
              </button>
              <button type="button" className="secondary" disabled={dirty || stale || !!asking}
                onClick={() => void askLead(current, researchPlanRequest(current, { depth: 'deep', allowWebResearch: true }), false)}>
                {asking === 'step' ? <Spinner size={14} /> : <Search size={14} />} {uiText("Research & plan")}
              </button>
            </>
          )}
        </div>
        {current && <p className="task-owner-note">{goalBar(current, list, dates)}</p>}
        {current && page && <GoalPage goal={current} bots={bots} />}
        {current && !readOnly && (
          <GoalCare key={'care:' + current.id} goal={current} list={list} dates={dates} name={name}
            disabled={dirty || stale || busy || !!asking || !!list.offline}
            answer={(fields, message) => apply({ kind: 'goalAnswer', task: { id: current.id, rev: current.rev }, fields }, message)}
            ask={askable ? (text) => askLead(current, text, false) : undefined}
            addTask={(milestone) => addUnder({ milestone })} />
        )}
        {/* What the lead says comes before the form, as on a task. */}
        {current && leader && list.teams && (linked || chat) ? (
          <GoalChat
            key={current.id}
            goal={current}
            bot={leader}
            disabled={dirty || stale}
            readOnly={readOnly}
            hold={list.offline ? uiText("Reconnect before sending.") : undefined}
            link={() => props.link(current)}
            finished={() => window.dispatchEvent(new Event('hq.tasks.changed'))}
            offer={linked && needsPlan(current, list.tasks, list.offers) ? {
              title: uiText("No plan yet"),
              label: uiText("Ask %@ for a Plan").replace('%@', () => leader.name),
              text: planRequest(current),
              send: (deliver) => {
                if (!mayAskPlan(current.id)) return toast(uiText("Already asked %@ for a plan.").replace('%@', () => leader.name))
                void deliver().then((sent) => { if (!sent) planNotAsked(current.id) })
              },
            } : undefined}
          />
        ) : chat && bots.some((b) => b.id === chat.profile) && (
          <button type="button" className="secondary" onClick={() => void selectBot(chat.profile, chat.session_id)}>
            {uiText("Continue goal chat")}
          </button>
        )}
        <fieldset className="task-fields" disabled={busy}>
          <label className="task-notes">
            {uiText("Goal title")}
            <input
              autoFocus
              required
              className="field"
              maxLength={200}
              value={fields.title}
              onChange={(e) => {
                keepLiteral(false)
                patch({ title: e.target.value })
              }}
            />
          </label>
          {proposed && (
            <div className="task-inline task-preview task-notes">
              <span>
                {proposed.title} · {dates.label(proposed.due)}
              </span>
              <button type="button" className="secondary" onClick={() => patch(proposed)}>
                {uiText("Use details")}
              </button>
              <button type="button" onClick={() => keepLiteral(true)}>
                {uiText("Keep as typed")}
              </button>
            </div>
          )}
          <label className="task-notes">
            {uiText("Why this matters")}
            <input
              className="field"
              maxLength={300}
              value={fields.why}
              onChange={(e) => patch({ why: e.target.value })}
            />
          </label>
          <label>
            {uiText("Goal due date")}
            <input
              type="date"
              className="field"
              value={fields.due || ''}
              onChange={(e) => {
                keepLiteral(true)
                patch({ due: e.target.value || null })
              }}
            />
          </label>
          <label>
            {uiText("Color")}
            <select className="field" value={fields.color || ''} onChange={(e) => patch({ color: e.target.value })}>
              {!fields.color && <option value="">{current ? uiText("Default") : uiText("Automatic")}</option>}
              {taskColors.map((c) => <option key={c} value={c}>{uiText(c[0].toUpperCase() + c.slice(1))}</option>)}
            </select>
          </label>
          {current && (
            <label>
              {uiText("Goal status")}
              <select
                className="field"
                value={fields.status}
                onChange={(e) => patch({ status: e.target.value as GoalFields['status'] })}
              >
                {Object.entries(status).map(([s, label]) => (
                  <option key={s} value={s}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="task-notes">
            <input
              type="checkbox"
              checked={!!measure}
              onChange={(e) =>
                patch({ measure: e.target.checked ? { start: 0, now: 0, target: 100, unit: '' } : null })
              }
            />{' '}
            {uiText("Track a number")}
          </label>
          {measure && (
            <>
              {(['start', 'now', 'target'] as const).map((key) => (
                <label key={key}>
                  {{ start: 'Starting value', now: 'Current value', target: 'Target value' }[key]}
                  <input
                    type="number"
                    required
                    step="any"
                    ref={key === 'now' ? value : undefined}
                    readOnly={key === 'now' && !!source}
                    className="field"
                    value={Number.isFinite(measure[key]) ? measure[key] : ''}
                    onChange={(e) => patch({ measure: { ...measure, [key]: e.target.valueAsNumber } })}
                  />
                </label>
              ))}
              <label>
                {uiText("Unit")}
                <input
                  type="text"
                  className="field"
                  placeholder={uiText("e.g. pages")}
                  maxLength={20}
                  value={measure.unit}
                  onChange={(e) => patch({ measure: { ...measure, unit: e.target.value } })}
                />
              </label>
              {source && (
                <div className="task-notes task-inline">
                  <span>{uiText("Read by %@").replace('%@', () => name(source.bot))}{read && ' · ' + read}</span>
                  <button type="button" onClick={() => setByHand(true)}>{uiText("Set It Myself")}</button>
                </div>
              )}
              {list.teams && (readers.length > 0) && (
                <label>
                  {uiText("Number From")}
                  <select className="field" value={source?.bot || ''} onChange={(e) =>
                    patch({ measure: { ...measure, source: e.target.value ? { bot: e.target.value, what: source?.what || '' } : 'you' } })}>
                    <option value="">{uiText("You")}</option>
                    {readers.map((id) => <option key={id} value={id}>{name(id)}</option>)}
                  </select>
                </label>
              )}
              {list.teams && source && (
                <label>
                  {uiText("Where Does %@ Read It?").replace('%@', () => name(source.bot))}
                  <input className="field" maxLength={40} placeholder="TestFlight" value={source.what}
                    onChange={(e) => patch({ measure: { ...measure, source: { ...source, what: e.target.value } } })} />
                  <small>{uiText("Name the place it checks, like TestFlight or your bank. It never guesses: if it can’t check, it asks you.")}</small>
                </label>
              )}
            </>
          )}
        </fieldset>
        <Section
          title={uiText("Milestones")}
          action={
            <button
              type="button"
              disabled={busy || fields.milestones.length >= 30}
              onClick={() =>
                patch({
                  milestones: [
                    ...fields.milestones,
                    { id: crypto.randomUUID(), title: '', done: false, due: null },
                  ],
                })
              }
            >
              <Plus size={15} />
              {uiText("Add milestone")}
            </button>
          }
        >
          {fields.milestones.map((m, i) => {
            const set = (changes: Partial<typeof m>) =>
              patch({
                milestones: fields.milestones.map((item) => (item === m ? { ...item, ...changes } : item)),
              })
            return (
              <div className="row task-step" key={m.id}>
                <input
                  type="checkbox"
                  aria-label={'Complete milestone ' + (m.title || i + 1)}
                  checked={m.done}
                  onChange={(e) => set({ done: e.target.checked })}
                />
                <input
                  className="field"
                  required
                  maxLength={120}
                  aria-label={'Milestone ' + (i + 1)}
                  placeholder={uiText("Milestone")}
                  value={m.title}
                  onChange={(e) => set({ title: e.target.value })}
                />
                <input
                  type="date"
                  className="field"
                  aria-label={'Milestone date ' + (i + 1)}
                  value={m.due || ''}
                  onChange={(e) => set({ due: e.target.value || null })}
                />
                <Reorder
                  index={i}
                  count={fields.milestones.length}
                  label={'milestone ' + (i + 1)}
                  onMove={(d) => patch({ milestones: move(fields.milestones, i, d) })}
                />
                <Button
                  plain
                  label={'Remove milestone ' + (i + 1)}
                  icon={X}
                  onClick={() => patch({ milestones: fields.milestones.filter((item) => item !== m) })}
                />
              </div>
            )
          })}
        </Section>
        {list.teams && (
          <fieldset className="task-fields" disabled={busy}>
            <label>
              {uiText("Lead Bot")}
              <select
                ref={lead}
                className="field"
                value={fields.lead || ''}
                onChange={(e) =>
                  patch({
                    lead: e.target.value || null,
                    // Promoting a helper swaps roles without dropping the former lead.
                    helpers: fields.helpers.flatMap((id) =>
                      id !== e.target.value ? [id] : leadBot ? [leadBot.id] : [],
                    ),
                    review: e.target.value ? review : null,
                  })
                }
              >
                <option value="">{uiText("No lead")}</option>
                {fields.lead && !leadBot && (
                  <option value={fields.lead} disabled>
                    {fields.lead} {uiText("(Unavailable)")}
                  </option>
                )}
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · @{b.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {uiText("When a Bot adds tasks")}
              <select
                className="field"
                value={fields.adds}
                onChange={(e) => patch({ adds: e.target.value === 'auto' ? 'auto' : 'ask' })}
              >
                <option value="ask">{uiText("Ask me first")}</option>
                <option value="auto">{uiText("Add automatically")}</option>
              </select>
            </label>
            <div className="task-notes">
              {uiText("Helpers · up to five")}
              <div className="task-inline">
                {[
                  ...bots.filter((b) => b !== leadBot),
                  ...missingHelpers.map((id) => ({ id, name: id + ' (Unavailable)' })),
                ].map((b) => (
                  <label key={b.id}>
                    <input
                      type="checkbox"
                      checked={fields.helpers.includes(b.id)}
                      disabled={fields.helpers.length >= 5 && !fields.helpers.includes(b.id)}
                      onChange={(e) =>
                        patch({
                          helpers: e.target.checked
                            ? [...fields.helpers, b.id]
                            : fields.helpers.filter((id) => id !== b.id),
                        })
                      }
                    />{' '}
                    {b.name}
                  </label>
                ))}
              </div>
            </div>
            <label className="task-notes">
              <input
                type="checkbox"
                checked={fields.known_to_all}
                onChange={(e) => patch({ known_to_all: e.target.checked })}
              />{' '}
              Share the goal name and reason with all Bots
            </label>
            {leadBot && (
              <label className="task-notes">
                <input
                  type="checkbox"
                  checked={!!review}
                  onChange={(e) => patch({ review: e.target.checked ? { day: 0, time: '08:00' } : null })}
                />{' '}
                Schedule a weekly check-in by {leadBot.name}
              </label>
            )}
            {leadBot && review && (
              <>
                <label>
                  {uiText("Review day")}
                  <select
                    className="field"
                    value={review.day}
                    onChange={(e) => patch({ review: { ...review, day: Number(e.target.value) } })}
                  >
                    {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
                      (s, i) => (
                        <option key={s} value={i}>
                          {s}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  {uiText("Review time on gateway")}
                  <input
                    required
                    type="time"
                    className="field"
                    value={review.time}
                    onChange={(e) => patch({ review: { ...review, time: e.target.value } })}
                  />
                </label>
              </>
            )}
          </fieldset>
        )}
        {stale && (
          <p role="alert">
            {uiText("This goal changed in HQ.")}{' '}
            <button type="button" onClick={() => guardWorkspace(() => choose(latest))}>
              {uiText("Reload goal")}
            </button>
          </p>
        )}
        <div className="task-actions">
          {favorite && <button type="button" className="secondary" onClick={favorite.action}>
            <Star size={15} /> {favorite.label}
          </button>}
          {current && latest && menu.ask && (
            <button type="button" className="secondary danger" disabled={busy} onClick={() => menu.ask?.(current.id)}>
              <Trash2 size={15} /> {uiText("Delete Goal…")}
            </button>
          )}
          {current && leader && canChat && !(linked && list.teams) && (
            <button
              type="button"
              className="secondary"
              disabled={dirty || busy || stale}
              onClick={() => startDraft(leader.id, planRequest(current))}
            >
              {uiText("Ask for a plan")}
            </button>
          )}
          <button type="button" className="secondary" disabled={busy} onClick={() => choose()}>
            {uiText("Cancel")}
          </button>
          <button className="primary" disabled={!dirty || !fields.title.trim() || stale || busy}>
            {uiText("Save goal")}
          </button>
        </div>
      </form>
      {menu.view}
      {byHand && measure && source && (
        <Dialog label={uiText("Set It Yourself?")} header onClose={() => setByHand(false)} footer={
          <>
            <button type="button" className="secondary" data-focus onClick={() => setByHand(false)}>{uiText("Cancel")}</button>
            <button type="button" className="primary" onClick={() => {
              patch({ measure: { ...measure, source: 'you' } })
              setByHand(false)
              requestAnimationFrame(() => value.current?.select())
            }}>{uiText("Set It Myself")}</button>
          </>
        }>
          <div className="dialog-body"><p>
            {(source.what.trim() ? uiText("%1$@ reads this number from %2$@. If you set it, the number is yours from now on and %1$@ stops reading it.")
              : uiText("%1$@ reads this number. If you set it, the number is yours from now on and %1$@ stops reading it."))
              .replace(/%([12])\$@/g, (_, at) => at === '1' ? name(source.bot) : source.what.trim())}
          </p></div>
        </Dialog>
      )}
      {current?.stands && (
        <Section title={uiText("Progress update")}>
          <Row detail={current.next && 'Next · ' + current.next}>{current.stands}</Row>
        </Section>
      )}
      {current && (
        <GoalTasks
          key={'tasks:' + current.id}
          goal={current}
          tasks={list.tasks}
          bots={bots}
          dates={dates}
          busy={busy}
          hold={dirty || stale}
          readOnly={readOnly}
          typing={type}
          start={spot}
          host={{ ...props.tasks, open }}
        />
      )}
    </>
  )
}
