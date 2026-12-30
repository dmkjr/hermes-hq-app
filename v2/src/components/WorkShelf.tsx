import { uiText } from '../shared/localization'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
import { errorWords } from '../shared/errorWords'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  CircleAlert,
  CircleX,
  Clock3,
  CornerDownRight,
  Play,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react'
import {
  progressCard,
  teammateRows,
  workRows,
  rememberDismissals,
  type TeammateWait,
} from '../shared/chatActivity'
import {
  browserEntry,
  browsing,
  currentActivity,
  goalEntry,
  helperEntry,
  orderActivity,
  phoneEntry,
  pillWords,
  soleAttention,
  taskEntry,
  teammateEntry,
  failedHelper,
  type ActivityEntry,
  type ActivityKind,
} from '../shared/activityPill'
import { dismissTeammates, teammateDismissalsKey, teammateDismissed } from '../shared/teammateDismissals'
import { cardRunning, cardSummary, type ChatCard } from '../shared/kanbanCards'
import type { GoalSnapshot } from '../../vendor/hermes/gateway-contract.generated'
import { GoalActions } from './GoalActions'
import { canOpenAgent } from '../shared/availability'
import { errorText } from '../shared/identity'
import type { Helper } from '../shared/helpers'
import type { Thread } from '../shared/types'
import { get, loadChat, modal, openAgent, openPhone, pref, selectBot, useHQ } from '../store'
import { useChatPhone } from './PhoneCall'
import { usePhoneResults } from '../phoneDelivery'
import { Button, copy, Dialog, Row, Section } from './ui'
import { usePresence } from '../botPresence'
import { chatBrowser, chatIds } from '../shared/browserActivity'
import { StepDisclosure } from './ToolOutput'
import { Helpers, useHelperList } from './Helpers'
import { CardList } from './KanbanCards'
import { activeDelay, idleDelay, unsupported, watchActivity } from './activityReads'
import { useClawProgress } from './useClawProgress'
import { useChatVisibility } from './useChatVisibility'
import './workShelf.css'

type Card = NonNullable<ReturnType<typeof progressCard>>
type Job = ReturnType<typeof workRows>[number]
const noHelpers: Helper[] = []
function dismiss(...keys: string[]) {
  pref({ dismissedActivity: rememberDismissals(get().prefs.dismissedActivity, keys) })
}
function dismissRows(...rows: TeammateWait[]) {
  const { appearance } = get().prefs
  pref({
    appearance: {
      ...appearance,
      [teammateDismissalsKey]: dismissTeammates(appearance[teammateDismissalsKey], rows),
    },
  })
}
/** Braille frames, as on iPhone. Reduce Motion holds a still mark. */
const Working = () => <span className="activity-spinner" aria-hidden="true" />

function ProgressBody({ t, initial }: { t: Thread; initial: Card }) {
  const [busy, working] = useState(false)
  const key = useHQ((s) => s.key)
  const current = progressCard(t)
  const same = current && current.id === initial.id
  const p = current && same ? current : initial
  const canRead = useHQ((s) => s.status === 'online')
  const [error, fail] = useState('')
  return (
    <>
      {!same && (
        <p role="status">{uiText('This update has ended. Reopen progress to see the latest work.')}</p>
      )}
      {error && <p role="alert">{errorWords(error)}</p>}
      {p.summary && <p>{p.summary}</p>}
      {!!p.steps.length && (
        <ul className="activity-steps">
          {p.steps.map((s, i) => {
            const Mark =
              s.state === 'completed'
                ? Check
                : s.state === 'in_progress'
                  ? Play
                  : s.state === 'cancelled'
                    ? CircleX
                    : Circle
            return (
              <li key={i} data-state={s.state}>
                <Mark size={14} />
                <span>
                  {s.title}
                  <small>
                    {[
                      s.state === 'completed'
                        ? 'Done'
                        : s.state === 'in_progress'
                          ? 'In progress'
                          : s.state === 'cancelled'
                            ? 'Cancelled'
                            : 'Not started',
                      s.note,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {p.notes && (
        <>
          <h4>{uiText('Notes')}</h4>
          <p>{p.notes}</p>
        </>
      )}
      {!!p.timeline.length && (
        <>
          <h4>{uiText('Steps and notes')}</h4>
          {p.timeline.map((m) =>
            m.role === 'tool' ? <StepDisclosure key={m.id} call={m} /> : <p key={m.id}>{m.text}</p>,
          )}
        </>
      )}
      <footer>
        <small>
          {p.updated > 0 && uiText('Updated') + ' ' + new Date(p.updated).toLocaleString() + ' · '}Revision{' '}
          {p.revision}
          {p.run ? ' · Run ' + p.run : ''}
        </small>
        <Button
          icon={RefreshCw}
          plain
          size={14}
          busy={busy}
          disabled={busy || !canRead || !!t.submitting || !same}
          label={uiText('Refresh progress')}
          onClick={async () => {
            if (get().threads[key]?.sid !== t.sid) return
            working(true)
            await loadChat(key, true)
            working(false)
            fail(get().threads[key]?.error || '')
          }}
        />
      </footer>
    </>
  )
}
function ProgressView({ t, initial, close }: { t: Thread; initial: Card; close: () => void }) {
  return (
    <Dialog
      header
      label={uiText('Task progress')}
      className="chat-work"
      onClose={close}
      footer={
        <button className="primary" onClick={close}>
          {uiText('Done')}
        </button>
      }
    >
      <div className="dialog-body activity-body">
        <ProgressBody t={t} initial={initial} />
      </div>
    </Dialog>
  )
}

export function SavedProgress({ t }: { t: Thread }) {
  const [item, open] = useState<Card>()
  const p = progressCard(t)
  return (
    <>
      {p && (
        <Section
          title={uiText('Tasks')}
          action={
            <button className="link" onClick={() => open(p)}>
              {uiText('Progress details')}
            </button>
          }
        >
          {p.steps.length > 0 && (
            <small>
              {p.done} of {p.steps.length}
            </small>
          )}
          {p.steps.map((step, i) => (
            <Row
              key={i}
              icon={step.state === 'completed' ? Check : step.state === 'in_progress' ? Play : Clock3}
              className={step.state === 'completed' ? 'task-done' : ''}
            >
              {step.title}
            </Row>
          ))}
          {!p.steps.length && <Row detail={p.summary || p.notes}>{uiText('Task progress')}</Row>}
        </Section>
      )}
      {item && <ProgressView initial={item} t={t} close={() => open(undefined)} />}
    </>
  )
}

const stateMarks = {
  queued: Clock3,
  claimed: CornerDownRight,
  waiting_on_you: CircleAlert,
  failed: TriangleAlert,
}
function age(time: number, now: number) {
  const minutes = time > 0 ? Math.max(0, Math.floor((now - time) / 60000)) : 0
  return minutes < 1 ? '<1m' : minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h'
}
function Teammates({ rows, stale }: { rows: TeammateWait[]; stale: boolean }) {
  const bots = useHQ((s) => s.bots)
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
      if (windowHidden()) return
      tick(Date.now())
      timer = setInterval(() => tick(Date.now()), 30000)
    }
    onVisibilityChange(sync)
    sync()
    return () => {
      offVisibilityChange(sync)
      if (timer !== undefined) clearInterval(timer)
    }
  }, [])
  return (
    <>
      {stale && <p role="status">{uiText('Couldn’t refresh. Showing the last known status.')}</p>}
      {rows.map((row) => {
        const bot =
          bots.find((b) => !b.members && !b.hidden && b.id === row.target) ??
          bots.find((b) => !b.members && !b.hidden && b.id.toLowerCase() === row.target.toLowerCase())
        const name = bot?.name || row.name
        const Mark =
          row.state === 'failed' && !row.attention
            ? CircleX
            : stateMarks[row.state as keyof typeof stateMarks]
        return (
          <article
            key={row.id}
            className="teammate-row"
            data-tone={row.state === 'waiting_on_you' ? 'waiting' : row.attention ? 'failed' : undefined}
          >
            <span className="activity-mark">{Mark ? <Mark size={14} /> : <Working />}</span>
            <div>
              <header>
                <strong className="ellipsis">{name}</strong>
                <time title={row.time > 0 ? new Date(row.time).toLocaleString() : undefined}>
                  {age(row.time, now)}
                </time>
              </header>
              <span className="teammate-state">{row.detail}</span>
              {row.preview && <p>{row.preview}</p>}
              <div className="work-buttons">
                <button
                  className="activity-open"
                  aria-label={'Open ' + name}
                  disabled={!bot}
                  onClick={() => {
                    if (bot) void selectBot(bot.id)
                  }}
                >
                  {uiText('Open')}
                </button>
                <button
                  className="activity-quiet"
                  aria-label={'Dismiss ' + name}
                  onClick={() => dismissRows(row)}
                >
                  {uiText('Dismiss')}
                </button>
              </div>
            </div>
          </article>
        )
      })}
      {rows.some((row) => row.detail === 'Outcome unknown') && (
        <small>
          {uiText(
            'Items here are never resent automatically. Outcome unknown means the teammate may already have acted — open its chat before asking again.',
          )}
        </small>
      )}
    </>
  )
}

function GoalBody({
  goal,
  profile,
  sid,
  busy,
}: {
  goal: GoalSnapshot
  profile: string
  sid?: string
  busy: boolean
}) {
  const activity = useHQ((s) => canOpenAgent(s.host, 'activity'))
  const readOnly = useHQ((s) => !!s.host?.readOnly || s.status !== 'online')
  return (
    <>
      <p>
        <strong>{goal.title}</strong>
      </p>
      {!!goal.subgoals?.length && (
        <ul className="activity-steps">
          {goal.subgoals.map((text, i) => (
            <li key={i}>
              <Circle size={14} />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      )}
      {goal.paused_reason && <p>{goal.paused_reason}</p>}
      {goal.wait_barrier?.reason && <p>{goal.wait_barrier.reason}</p>}
      {goal.last_reason && <p>{goal.last_reason}</p>}
      {sid && !readOnly && <GoalActions key={sid} goal={goal} profile={profile} sid={sid} busy={busy} />}
      {activity && (
        <div className="work-buttons">
          <button className="activity-open" onClick={() => openAgent('activity', undefined, profile)}>
            {uiText('Manage goal')}
          </button>
        </div>
      )}
    </>
  )
}

export function Background({
  jobs,
  stale,
  refresh,
  t,
  sid,
}: {
  jobs: Job[]
  stale: boolean
  refresh: () => void
  t: Thread
  sid: string
}) {
  const [confirm, ask] = useState<Job>()
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const allowed = useHQ((s) => !s.host?.readOnly && s.status === 'online')
  const live =
    confirm &&
    jobs.find(
      (j) =>
        j.id === confirm.id &&
        j.started === confirm.started &&
        j.pid === confirm.pid &&
        j.command === confirm.command,
    )
  async function stop() {
    if (!live || busy || !allowed || stale || t.readonly) return
    working(true)
    fail('')
    try {
      const list = await window.hq.rpc(t.profile, 'process.list', { session_id: sid })
      const job = workRows(list.processes).find((j) => j.id === live.id)
      const current = get().threads[get().key]
      if (
        !job ||
        current?.profile !== t.profile ||
        current.sid !== sid ||
        job.started !== live.started ||
        job.pid !== live.pid ||
        job.command !== live.command
      )
        throw Error('The task changed or finished. Check the latest list.')
      const result = await window.hq.rpc(t.profile, 'process.kill', { session_id: sid, process_id: live.id })
      if (!['killed', 'already_exited'].includes(result.status))
        throw Error('Couldn’t confirm the stop. Check activity before trying again.')
      ask(undefined)
    } catch (e) {
      fail(errorText(e))
    } finally {
      working(false)
      refresh()
    }
  }
  return (
    <>
      {stale && <p role="status">{uiText('Couldn’t refresh. Showing the last known tasks.')}</p>}
      {error && <p role="alert">{errorWords(error)}</p>}
      {jobs.map((job) => (
        <article key={job.id} className="job-row">
          <header>
            <Working />
            <strong>{job.title}</strong>
          </header>
          <small>
            {[
              job.folder,
              job.pid ? 'PID ' + job.pid : '',
              job.seconds != null ? 'Running for ' + job.seconds + 's' : 'Running',
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
          {job.command !== job.title && <pre>{job.command}</pre>}
          {job.tail ? (
            <pre tabIndex={0} aria-label={'Output of ' + job.title}>
              {job.tail}
            </pre>
          ) : (
            <p>{uiText('No output yet.')}</p>
          )}
          {(!!job.watching.length || !!job.watchHit) && (
            <p className="job-watching">
              <small>{uiText('Watching')}</small>
              {!!job.watching.length && <span>{job.watching.join(' · ')}</span>}
              {job.watchHit && <span>{uiText('Matched: %@').replace('%@', () => job.watchHit)}</span>}
            </p>
          )}
          {live?.id === job.id ? (
            <div
              role="alertdialog"
              aria-label={uiText('Stop this task?')}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !busy) {
                  e.preventDefault()
                  ask(undefined)
                }
              }}
            >
              <p>{uiText('Stop this task? Any unsaved work in this process may be lost.')}</p>
              <div className="work-buttons">
                <button className="secondary" autoFocus disabled={busy} onClick={() => ask(undefined)}>
                  {uiText('Cancel')}
                </button>
                <button
                  className="primary"
                  disabled={!allowed || busy || stale || !!t.readonly}
                  onClick={() => void stop()}
                >
                  {uiText('Confirm stop')}
                </button>
              </div>
            </div>
          ) : (
            <div className="work-buttons">
              {job.tail && (
                <button className="activity-quiet" onClick={() => void copy(job.tail)}>
                  {uiText('Copy output')}
                </button>
              )}
              {job.fullCommand && (
                <button className="activity-quiet" onClick={() => void copy(job.fullCommand)}>
                  {uiText('Copy command')}
                </button>
              )}
              <button
                className="activity-quiet danger"
                disabled={!allowed || busy || stale || !!t.readonly}
                onClick={() => ask(job)}
              >
                {uiText('Stop task')}
              </button>
            </div>
          )}
        </article>
      ))}
    </>
  )
}

/** One pill above the composer for everything still going in this chat. It opens in place into the
 * categories, then into one of them, as on iPhone and iPad. */
export function WorkShelf({
  t,
  sid,
  chatKey,
  cards,
  claw = false,
  children,
}: {
  t: Thread
  sid: string
  chatKey: string
  cards: ChatCard[]
  claw?: boolean
  children?: ReactNode
}) {
  const online = useHQ((s) => s.status === 'online') && !t.cachedAt && !t.error
  const readable = online && !claw
  const dismissed = useHQ((s) => s.prefs.dismissedActivity)
  const dismissedRows = useHQ((s) => s.prefs.appearance[teammateDismissalsKey])
  const profile = t.profile
  const phone = useChatPhone({ profile, sid }, !claw)
  usePhoneResults({ profile, sid }, chatKey, readable)
  const [waits, list] = useState<TeammateWait[]>([])
  const [tasks, show] = useState<Job[]>([])
  const [waitStale, waitError] = useState(false)
  const [jobsStale, jobError] = useState(false)
  const { visible, canRead } = useChatVisibility(chatKey)
  const refreshJobs = useRef<() => void>(undefined)
  const [goal, setGoal] = useState<GoalSnapshot | null>()
  const [expanded, expand] = useState(false)
  const [selected, select] = useState<ActivityKind>()
  const [helper, openHelper] = useState('')
  const main = !t.requested
  const helpersUnavailable = useHelperList(t, sid, chatKey, visible && readable, canRead)
  useEffect(() => {
    if (!readable || !visible) return
    const running = () => get().threads[chatKey]?.running
    const delay = running() ? 0 : 320
    const failure = (kind: 'mates' | 'jobs', error: unknown) => {
      if (unsupported(error)) {
        if (kind === 'mates') {
          list([])
          waitError(false)
        } else {
          show([])
          jobError(false)
        }
        return false
      }
      if (kind === 'mates') waitError(true)
      else jobError(true)
      return true
    }
    const mates = main
      ? watchActivity(
          canRead,
          () => window.hq.rpc(profile, 'bot_delivery.list', {}),
          (result) => {
            const current = teammateRows(result, profile, Date.now())
            list(current)
            waitError(false)
            return current.length || running() ? activeDelay : idleDelay
          },
          (error) => failure('mates', error),
          delay,
        )
      : undefined
    // The main process has already verified a completion with process.list.
    // A slower shelf read that predates that event must not revive the job.
    let finishedDuringRead: Set<string> | undefined
    const jobs = watchActivity(
      canRead,
      async () => {
        const finished = (finishedDuringRead = new Set<string>())
        try {
          const result = await window.hq.rpc(profile, 'process.list', { session_id: sid })
          return workRows(result.processes).filter((job) => !finished.has(job.id))
        } finally {
          finishedDuringRead = undefined
        }
      },
      (current) => {
        show(current)
        jobError(false)
        return current.length || running() ? activeDelay : undefined
      },
      (error) => failure('jobs', error),
      delay,
    )
    refreshJobs.current = jobs?.refresh
    const goals = watchActivity(
      canRead,
      () => window.hq.rpc(profile, 'session.control.read', { session_id: sid }),
      (result) => {
        setGoal(result.control?.goal ?? null)
        return undefined
      },
      (error) => {
        if (!unsupported(error)) return true
        setGoal(null)
        return false
      },
      delay,
    )
    const stop = window.hq.listen((event) => {
      if (event.kind === 'awake') {
        mates?.refresh()
        jobs?.refresh()
        goals.refresh()
        return
      }
      if (event.kind !== 'chat' || event.profile !== profile || event.sid !== sid) return
      const tool = event.type === 'tool.complete' ? event.payload.name : undefined
      if (event.type === 'process.finished') {
        const id = event.payload.process_id
        if (typeof id === 'string') {
          finishedDuringRead?.add(id)
          show((rows) => (rows.some((job) => job.id === id) ? rows.filter((job) => job.id !== id) : rows))
        }
      } else if (event.type === 'session.control.update') goals.refresh()
      else if (tool === 'terminal' || tool === 'process') jobs.refresh()
      else if (
        tool === 'send_bot_message' ||
        tool === 'message_agent' ||
        event.type.startsWith('approval.') ||
        event.type.startsWith('clarify.')
      )
        mates?.refresh()
      else if (
        event.type === 'message.start' ||
        event.type === 'message.complete' ||
        event.type === 'session.replay_gap'
      ) {
        mates?.refresh()
        jobs?.refresh()
        goals.refresh()
      }
    })
    return () => {
      stop()
      refreshJobs.current = undefined
      mates?.stop()
      jobs?.stop()
      goals.stop()
    }
  }, [main, sid, profile, readable, visible, canRead, chatKey])
  const hidden = (key: string) => Array.isArray(dismissed) && dismissed.includes(key)
  const rows = waits.filter((row) => !hidden(row.key) && !teammateDismissed(dismissedRows, row))
  const saved = progressCard(t)
  const planned = useHQ((s) => s.prefs.showTaskProgress !== false)
  const clawTasks = useClawProgress(claw, planned && saved && !hidden(saved.key) ? saved : undefined)
  const p = claw ? clawTasks.shown : saved && !hidden(saved.key) ? saved : undefined
  const working = claw ? !!p : !!t.running
  const helpers = claw ? noHelpers : (t.helpers ?? noHelpers)
  // A list that finishes while it is open keeps its place under its new name.
  const wanted =
    selected === 'tasks' && !working
      ? 'previousTasks'
      : selected === 'previousTasks' && working
        ? 'tasks'
        : selected
  const inBrowser = !claw && browsing(t.rows, !!t.running)
  const browsers = usePresence((s) => s.browsers)
  const botName = useHQ((s) => s.bots.find((bot) => bot.id === profile)?.name)
  const shownBrowser = useRef<string>(undefined)
  const browser = claw
    ? undefined
    : chatBrowser(browsers, profile, chatIds(t), shownBrowser.current, !!t.running)
  useEffect(() => {
    shownBrowser.current = browser?.id
  }, [browser?.id])
  const entries = (
    [
      claw ? undefined : goalEntry(goal, !!t.running),
      claw ? clawTasks.entry : taskEntry(p, !!t.running),
      helperEntry(helpers, expanded && selected === 'helpers'),
      cards.length
        ? {
            kind: 'cards',
            title: cards.length === 1 ? 'Card' : 'Cards',
            words: cards.length + (cards.length === 1 ? ' card' : ' cards'),
            value: cardSummary(cards),
            running: cards.some(cardRunning),
          }
        : undefined,
      tasks.length
        ? {
            kind: 'background',
            title: 'Background',
            words: tasks.length + ' background',
            value: tasks.length + ' running',
            running: true,
          }
        : undefined,
      teammateEntry(rows),
      claw ? undefined : browserEntry(browser, botName || uiText('This bot'), inBrowser),
      phoneEntry(phone?.live),
    ] as (ActivityEntry | undefined)[]
  ).filter((entry) => !!entry)
  const detail = expanded ? entries.find((entry) => entry.kind === wanted) : undefined
  const current = currentActivity(entries)
  const shown = current.length > 0 || !!detail
  const urgent = entries.some((entry) => entry.attention)
  const busy = !!t.running || entries.some((entry) => entry.running)
  const root = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLButtonElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const card = useRef<HTMLElement>(null)
  const [limit, fit] = useState(Infinity)
  const full = pillWords(entries)
  const words = pillWords(entries, limit)

  // Name every current category while they fit; the rest become "+N more".
  const [width, resized] = useState(0)
  useLayoutEffect(() => fit(Infinity), [full, width, !!children])
  useLayoutEffect(() => {
    const el = label.current
    if (el && el.scrollWidth > el.clientWidth) fit((n) => Math.max(1, Math.min(n, current.length) - 1))
  }, [words, expanded, width, !!children])
  useEffect(() => {
    if (!root.current) return
    const observer = new ResizeObserver(([entry]) => resized(Math.round(entry.contentRect.width)))
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [])
  // Move focus in the same frame as the change, so a second Escape always reaches the card.
  const focusNext = useRef<() => void>(undefined)
  useLayoutEffect(() => {
    const move = focusNext.current
    focusNext.current = undefined
    move?.()
  })
  const settle = useCallback((find: () => HTMLElement | null | undefined) => {
    const origin = document.activeElement
    focusNext.current = () => {
      if (document.activeElement === document.body || document.activeElement === origin) find()?.focus()
    }
  }, [])
  useLayoutEffect(() => {
    if (!expanded || detail || (!selected && shown)) return
    // A disappearing category must not reopen itself on a later update.
    select(undefined)
    if (!shown) expand(false)
    if (document.activeElement === document.body) {
      if (shown) card.current?.querySelector<HTMLElement>('.activity-row')?.focus()
      else document.querySelector<HTMLElement>('#composer')?.focus()
    }
  }, [shown, expanded, selected, detail])

  function choose(kind: ActivityKind) {
    if (kind === 'browser') return modal('watchBrowser', profile)
    if (kind === 'phone') return phone?.live && openPhone(chatKey, undefined, phone.live.id)
    openHelper('')
    select(kind)
    settle(() => card.current?.querySelector<HTMLElement>('.activity-back'))
  }
  function toggle() {
    const only = soleAttention(entries)
    // Calls and the Bot's browser have their own controls.
    if (only === 'browser') return choose('browser')
    if (only === 'phone' || (current.length === 1 && current[0].kind === 'phone')) return choose('phone')
    if (current.length === 1 && current[0].kind === 'browser') return choose('browser')
    expand(true)
    select(only ?? (entries.length === 1 && entries[0].kind === 'teammates' ? 'teammates' : undefined))
    openHelper(only === 'helpers' ? (helpers.find((h) => failedHelper(h) && !h.failureRead)?.id ?? '') : '')
    settle(() => card.current?.querySelector<HTMLElement>('.activity-back,.activity-row'))
  }
  function back() {
    const from = wanted
    select(undefined)
    settle(
      () =>
        card.current?.querySelector<HTMLElement>('[data-kind="' + from + '"]') ??
        card.current?.querySelector<HTMLElement>('.activity-row'),
    )
  }
  function collapse() {
    select(undefined)
    expand(false)
    settle(() => pill.current ?? document.querySelector<HTMLElement>('#composer'))
  }
  const body =
    detail &&
    {
      goal: () => goal && <GoalBody goal={goal} profile={profile} sid={sid} busy={!!t.running} />,
      tasks: () => p && <ProgressBody key={p.id} t={t} initial={p} />,
      previousTasks: () => p && <ProgressBody key={p.id} t={t} initial={p} />,
      helpers: () => (
        <Helpers
          key={helper}
          threadKey={chatKey}
          t={t}
          sid={sid}
          shelf
          initial={helper}
          unavailable={helpersUnavailable}
        />
      ),
      cards: () => <CardList cards={cards} profile={profile} threadKey={chatKey} />,
      background: () => (
        <Background
          jobs={tasks}
          stale={jobsStale || !online}
          t={t}
          sid={sid}
          refresh={() => refreshJobs.current?.()}
        />
      ),
      teammates: () => <Teammates rows={rows} stale={waitStale || !online} />,
      browser: () => null,
      phone: () => null,
    }[detail.kind]()
  const action =
    detail?.kind === 'teammates'
      ? {
          label: rows.length === 1 ? 'Dismiss' : 'Dismiss all',
          run: () => dismissRows(...rows),
        }
      : p && (detail?.kind === 'tasks' || detail?.kind === 'previousTasks')
        ? { label: 'Hide from chat', run: () => dismiss(p.key) }
        : undefined
  return (
    <>
      <div className="dock-float" ref={root}>
        <span className="sr-only" aria-live="polite">
          {shown && urgent ? full : ''}
        </span>
        {shown && !expanded && (
          <button
            ref={pill}
            className="activity-pill"
            aria-expanded={false}
            data-attention={urgent || undefined}
            aria-label={uiText('Activity') + ': ' + full + (busy ? ', running' : '')}
            onClick={toggle}
          >
            {busy && <Working />}
            <span ref={label} className="ellipsis">
              {words}
            </span>
            <ChevronDown size={13} />
          </button>
        )}
        {shown && expanded && (
          <section
            ref={card}
            className="activity-card"
            aria-label={uiText('Activity')}
            data-view={detail?.kind ?? 'all'}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return
              e.preventDefault()
              e.stopPropagation()
              if (detail) back()
              else collapse()
            }}
          >
            <header className="activity-head">
              {detail ? (
                <button className="activity-back" onClick={back}>
                  <ChevronLeft size={14} />
                  {uiText('Activity')}
                </button>
              ) : (
                <strong className="ellipsis">{urgent ? full : uiText('Activity')}</strong>
              )}
              <Button
                plain
                icon={ChevronUp}
                label={uiText('Collapse activity')}
                size={14}
                onClick={collapse}
              />
            </header>
            {detail ? (
              <>
                <div className="activity-title">
                  {detail.running && <Working />}
                  <h3>{uiText(detail.title)}</h3>
                  <span className="ellipsis">{detail.value}</span>
                  {action && (
                    <button className="activity-quiet" onClick={action.run}>
                      {uiText(action.label)}
                    </button>
                  )}
                </div>
                <div
                  className={
                    'activity-scroll' + (['helpers', 'cards'].includes(detail.kind) ? '' : ' activity-body')
                  }
                >
                  {body}
                </div>
              </>
            ) : (
              <div className="activity-scroll">
                {orderActivity(entries).map((entry) => (
                  <button
                    key={entry.kind}
                    data-kind={entry.kind}
                    className="activity-row"
                    data-attention={entry.attention || undefined}
                    onClick={() => choose(entry.kind)}
                  >
                    {entry.running && <Working />}
                    <span>{uiText(entry.title)}</span>
                    <small>{entry.value}</small>
                    <ChevronRight size={13} />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
        {!(shown && expanded) && children}
      </div>
      {phone?.shortcut}
    </>
  )
}
