import { computerText } from '../computerText'
import { followJob } from '../liveProgress'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { startVisibleInterval } from '../useVisibleInterval'
import { windowHidden } from '../windowVisibility'
import { placeTone } from '../icons/catalog'
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  CalendarClock,
  History,
  Pencil,
  ChevronDown,
  ChevronRight,
  Clock3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
  Zap,
} from 'lucide-react'
import type { CronJobRow, CronManageParams } from '../../vendor/hermes/gateway-contract.generated'
import type { Bot } from '../shared/types'
import { errorText } from '../shared/identity'
import { jobDraft, jobSchedule, readJobWords } from '../shared/workCapture'
import { atHour, choosePreset, clockWords, presetOf, retype, scheduleFields, scheduleHours, schedulePresets, scheduleWords, type JobWords } from '../shared/jobSchedule'
import { JobText } from './JobText'
import { inboxPage } from '../shared/inbox'
import { PageActionField } from './PageActionField'
import { get, navigate, set, toast, useHQ } from '../store'
import { favoriteAction } from './favoriteAction'
import { SavedCopy, savedSince } from './SavedCopy'
import { Button, Dialog, Feedback, keyboardContext, Menu, menuGroups, Row, useResource, ViewMenu, type Action, type MenuPoint } from './ui'
import { useProfileResults } from './sessionDirectory'
import { JobEditor } from './JobEditor'
import { JobHistory } from './JobHistory'
import { type JobBlueprint, type JobFields, unchangedJob, canUndoJob, weekdayList } from '../shared/jobs'
import { isRemote } from '../shared/availability'
import { jobAttention, jobKey, jobRunning, runOut } from '../shared/jobAttention'
import { attentionText, dismissFailures, dismissJob, failedJobs, listedJobs, restoreJob, sawJobs, useJobCount, useJobsBadge } from '../jobsBadge'
import './jobs.css'

type Props = {
  bot: Bot
  workspace?: boolean
  protect?: (kind?: 'job') => void
}

const states = ['All', 'Active', 'Running', 'Paused', 'Completed', 'Error', 'Issues'] as const
type State = (typeof states)[number]

// Only translate unambiguous fixed-time schedules. Hermes retains the original
// expression and computes all run times in the configured scheduling time zone.
function scheduleLabel(value = '') {
  const fields = /^([0-5]?\d) ([01]?\d|2[0-3]) (\*|1) \* (\*|1-5|[0-7](?:,[0-7])*)$/.exec(value)
  if (!fields) return value
  const [, minute, hours, day, weekday] = fields
  if (day === '1' && weekday !== '*') return value
  const weekdays = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays']
  const days = weekdayList(weekday)
  const cadence =
    day === '1'
      ? 'First of the month'
      : weekday === '*'
        ? 'Daily'
        : weekday === '1-5'
          ? 'Weekdays'
          : days.length === 7
            ? 'Daily'
            : days.join() === '0,6'
              ? 'Weekends'
              : days.length === 1 ? weekdays[days[0]]
                : days.map((day) => weekdays[day].slice(0, 3)).join(', ').replace(/, (\w+)$/, ' and $1')
  const hour = Number(hours)
  return cadence + ' at ' + (hour % 12 || 12) + ':' + minute.padStart(2, '0') + (hour < 12 ? ' AM' : ' PM')
}

const finished = (job: CronJobRow) => job.state === 'completed' || job.state === 'expired'
function status(job: CronJobRow): State {
  // One-shot jobs are disabled after their last run, but can't be resumed.
  if (jobRunning(job)) return 'Running'
  if (finished(job)) return 'Completed'
  if (job.enabled === false || job.state === 'paused') return job.state === 'error' ? 'Error' : 'Paused'
  return job.state === 'error' ? 'Error' : 'Active'
}

/** The whole prompt, read when its job opens. Until then, and if it can't be read here, the start of it. */
function JobPrompt({ profile, id, preview, script }: { profile: string; id: string; preview: string; script: string }) {
  const detail = useResource(() => window.hq.call('jobDetails', { profile, id, action: 'get' }), [profile, id, preview], true)
  const text = detail.value?.job?.prompt || preview
  return <>
    {text ? <JobText text={text} profile={profile} label={uiText("Prompt")} fold />
      : script && <p>{uiText("Script")} · <code>{script}</code></p>}
    {detail.error && text && <small>{uiText("Showing the start of the prompt.")} {errorWords(detail.error)}</small>}
  </>
}

export function Routines(props: Props) {
  return <Jobs key={props.bot.id} {...props} />
}

function FavoriteButton({ label, icon: Icon, action }: Action) {
  return (
    <button className="secondary" onClick={action}>
      {Icon && <Icon size={15} />}
      {label}
    </button>
  )
}

function BrowseBlueprints({ bot, choose }: { bot: Bot; choose: (blueprint: JobBlueprint) => void }) {
  const catalog = useResource(() => window.hq.call('jobDetails', { profile: bot.id, action: 'catalog' }), [bot.id])
  const blueprints = catalog.value?.blueprints
  if (!blueprints?.length) return null
  return (
    <ViewMenu
      as="span"
      label={bot.name}
      title={uiText("Browse Blueprints")}
      items={blueprints.map((blueprint) => ({ label: blueprint.title, action: () => choose(blueprint) }))}
    />
  )
}

function Jobs({ bot, workspace = false, protect }: Props) {
  const remote = useHQ((s) => isRemote(s.host))
  const [editing, edit] = useState<{ bot: Bot; id?: string; blueprint?: JobBlueprint; preset?: JobFields
    /** A finished job, with the time it had. */
    done?: string }>()
  const [dismissing, askDismiss] = useState<ReturnType<typeof failedJobs>>()
  const [busy, wait] = useState(false)
  const [quick, capture] = useState<JobWords>({ text: '' })
  const [created, remember] = useState<{ job: CronJobRow; revision: string; words: JobWords }>()
  const creation = useRef(0)
  const inbox = useResource(async () => workspace
    ? inboxPage(await window.hq.rpc(bot.id, 'inbox.list', { limit: 200 }), bot.id).unread_count : 0, [workspace, bot.id])
  const reloadInbox = useRef(inbox.reload)
  reloadInbox.current = inbox.reload
  useEffect(() => {
    if (!workspace) return
    let lastFocus = 0
    const refresh = () => {
      if (windowHidden()) return
      lastFocus = Date.now()
      reloadInbox.current()
    }
    const onFocus = () => {
      if (windowHidden() || Date.now() - lastFocus < 15_000) return
      refresh()
    }
    const stopPoll = startVisibleInterval(refresh, 30000, { runOnVisible: false })
    window.addEventListener('focus', onFocus)
    return () => { stopPoll(); window.removeEventListener('focus', onFocus) }
  }, [workspace])
  const [history, showHistory] = useState('')
  const [run, confirmRun] = useState('')
  const [combined, combine] = useState(false)
  const dismissed = useJobsBadge(s => s.dismissed)
  const badge = useJobsBadge(s => s.rows)
  const bots = useHQ((s) => s.bots)
  const scope = useMemo(
    () => (combined ? bots.filter((b) => !b.members && !b.hidden) : [bot]),
    [combined, bots, bot],
  )
  const scopeProfiles = useMemo(() => scope.map((b) => b.id), [scope])
  const scopeKey = useMemo(() => JSON.stringify(scopeProfiles), [scopeProfiles])
  const botById = useMemo(() => new Map(scope.map((b) => [b.id, b])), [scope])
  const [query, type] = useState('')
  const [filter, select] = useState<State>('All')
  const [error, fail] = useState('')
  const [open, expand] = useState('')
  const [remove, confirm] = useState('')
  const [menu, setMenu] = useState<{ at: MenuPoint; items: Action[] }>()
  useHQ((s) => s.prefs.quickBoard) // The Favorites button follows the board.
  const language = useHQ((s) => s.prefs.language)
  const timezone = useHQ((s) => s.prefs.timezone)
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(language || undefined, {
        timeZone: timezone || undefined,
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }),
    [language, timezone],
  )
  const time = (value?: string | null) =>
    value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : ''
  const jobErrorsRef = useRef(new Map<string, string>())
  const loadJobs = useCallback(
    async (profile: string) => {
      const owner = botById.get(profile)
      try {
        const res = await window.hq.rpc(profile, 'cron.manage', {
          action: 'list',
          include_disabled: true,
        })
        if (res.success === false || res.error)
          throw new Error(res.error || 'Unable to load scheduled jobs.')
        jobErrorsRef.current.delete(profile)
        const warning =
          res.warning || res.gateway_running === false
            ? (owner?.name || profile) + ' · ' + (res.warning || 'Start the gateway to run jobs.')
            : undefined
        const { savedAt } = res as { savedAt?: number }
        return { jobs: res.jobs ?? [], warning: savedAt ? undefined : warning, savedAt }
      } catch (e) {
        jobErrorsRef.current.set(profile, errorText(e))
        throw e
      }
    },
    [botById],
  )
  const resource = useProfileResults(
    scopeProfiles,
    loadJobs,
    [combined, scopeKey],
    [],
    true,
    { id: 'jobs:' + Number(combined), domain: 'jobs', ttlMs: 15_000 },
  )
  const resourceError = useMemo(() => {
    if (!combined && resource.value?.failures.includes(bot.id))
      return jobErrorsRef.current.get(bot.id) || 'Unable to load scheduled jobs.'
    return undefined
  }, [combined, resource.value, bot.id])
  const warnings = useMemo(() => {
    const out: string[] = []
    const failed: string[] = []
    for (const owner of scope) {
      if (resource.value?.failures.includes(owner.id)) {
        failed.push(owner.name)
        continue
      }
      const entry = resource.value?.results.get(owner.id)
      if (entry?.warning) out.push(entry.warning)
    }
    if (failed.length) out.push('Could not load jobs for ' + failed.join(', ') + '.')
    return out
  }, [scope, resource.value])
  const loadingRef = useRef(resource.pending)
  loadingRef.current = resource.pending
  const reloadRef = useRef(resource.reload)
  reloadRef.current = resource.reload
  const [running, setRunning] = useState(false)
  useEffect(() => {
    if (editing || busy) return
    let timer: ReturnType<typeof setTimeout>
    const stop = window.hq.listen((ev) => {
      if (ev.kind === 'refresh' && ev.jobs && !loadingRef.current && scope.some((b) => b.id === ev.profile)) {
        clearTimeout(timer)
        timer = setTimeout(() => reloadRef.current(), 400)
      }
    })
    const stopPoll = startVisibleInterval(() => {
      if (!windowHidden() && !loadingRef.current) reloadRef.current()
    }, running ? 15_000 : 60_000, { runOnVisible: false })
    return () => {
      stopPoll()
      clearTimeout(timer)
      stop()
    }
  }, [editing, busy, scopeKey, scope, running])

  // A run ends at the handoff, minutes before the Bot is done with it. The add-on knows. One failed read keeps
  // what was known, two in a row clear it.
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set())
  const unread = useRef({ failed: false, missing: false })
  useEffect(() => {
    if (!resource.value || resource.pending || unread.current.missing) return
    let live = true
    window.hq.call('jobDetails', { profile: bot.id, action: 'working' }).then(({ working }) => {
      if (!live) return
      unread.current = { failed: false, missing: !working }
      setWorking(new Set((working ?? []).map((job) => jobKey(job.profile, job.id))))
    }).catch(() => {
      if (!live) return
      if (unread.current.failed) setWorking(new Set())
      unread.current.failed = true
    })
    return () => { live = false }
  }, [resource.value, resource.pending, bot.id])
  const all = useMemo(
    () =>
      scope.flatMap((owner) =>
        (resource.value?.results.get(owner.id)?.jobs ?? []).map((read) => {
          const key = jobKey(owner.id, read.job_id)
          const job: CronJobRow = working.has(key) ? { ...read, bot_working: true } : read
          const { issue, dismissed: hidden } = jobAttention(job, Date.now(), dismissed[key])
          const searchBlob = [
            owner.name,
            owner.id,
            job.name,
            job.job_id,
            job.prompt_preview,
            job.schedule,
            scheduleLabel(job.schedule),
          ]
            .join(' ')
            .toLocaleLowerCase()
          return { owner, job, key, issue: status(job) === 'Running' ? '' : issue, hidden, state: status(job), searchBlob }
        }),
      ),
    [scope, resource.value, dismissed, working],
  )
  useEffect(() => setRunning(all.some((row) => row.state === 'Running')), [all])
  // A link to one job opens its row. A job this Bot doesn't list leaves Jobs open as it is.
  const linked = useHQ((s) => workspace && s.workspace?.page === 'jobs' ? s.workspace.task : undefined)
  useEffect(() => {
    if (!linked || !resource.value || resource.pending) return
    const route = get().workspace
    if (route?.task === linked) set({ workspace: { ...route, task: undefined } })
    const row = all.find(({ job }) => job.job_id === linked)
    if (!row) return
    type('')
    select('All')
    expand(row.key)
    requestAnimationFrame(() => document.querySelector('.job [aria-expanded=true]')?.scrollIntoView({ block: 'center' }))
  }, [linked, resource.value, resource.pending, all])
  const search = query.trim().toLocaleLowerCase()
  // The count in the sidebar follows what this page reads, and a job counts as seen once it is listed here.
  useEffect(() => {
    if (!resource.value || resource.pending) return
    for (const [profile, read] of resource.value.results) listedJobs(profile, read.jobs)
    if (workspace && !search && (filter === 'All' || filter === 'Issues') && !windowHidden()) sawJobs(scopeProfiles)
  }, [resource.value, resource.pending, workspace, search, filter, scopeProfiles])
  const others = useMemo(() => bots.filter(b => !b.members && !b.hidden && b.id !== bot.id).map(b => b.id), [bots, bot.id])
  const appearance = useHQ(s => s.prefs.appearance)
  const elsewhere = useJobCount(others, appearance)
  const jobs = useMemo(
    () =>
      all.filter(
        ({ state, issue, searchBlob }) =>
          (filter === 'All' || (filter === 'Issues' ? issue : state === filter)) &&
          (!search || searchBlob.includes(search)),
      ),
    [all, filter, search],
  )
  const stateCounts = useMemo(() => {
    const counts: Record<State, number> = {
      All: all.length,
      Active: 0,
      Running: 0,
      Paused: 0,
      Completed: 0,
      Error: 0,
      Issues: 0,
    }
    for (const item of all) {
      counts[item.state]++
      if (item.issue) counts.Issues++
    }
    return counts
  }, [all])
  function resetSelection() {
    expand('')
    confirm('')
    confirmRun('')
    showHistory('')
    fail('')
  }
  async function act(profile: string, params: CronManageParams | { action: 'run'; name: string; again?: true }) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const current=await window.hq.rpc(profile,'cron.manage',{action:'list',include_disabled:true})
      const before=all.find(r=>r.owner.id===profile&&r.job.job_id===params.name)
      if(!before||current.error||current.success===false)throw Error('Refresh Jobs to check the current schedule.')
      unchangedJob(before.job,current.jobs??[])
      if (params.action === 'run') {
        const result = await window.hq.call('jobDetails', { profile, id: params.name, action: 'run', ...(params.again && { again: true }) })
        followJob(profile, params.name, before.job.name || 'Job', before.job.last_run_at)
        toast(remote || result.dispatch === 'claimed'
          ? 'Hermes accepted the run. Open history to check the result.'
          : 'Run queued for the next scheduler check.')
      } else {
        const res = await window.hq.rpc(profile, 'cron.manage', params)
        if (res.success === false || res.error)
          throw new Error(res.error || 'Hermes could not save this job.')
        if (res.warning) toast(res.warning)
      }
      resetSelection()
      resource.reload()
    } catch (e) {
      fail(errorText(e))
      confirm('')
      confirmRun('')
    } finally {
      wait(false)
    }
  }
  // Hermes leaves a finished job off when only its time changes. A new time means it should run.
  async function revive(owner: Bot, id: string, before: string) {
    const read = async () => {
      const list = await window.hq.rpc(owner.id, 'cron.manage', { action: 'list', include_disabled: true })
      if (list.error || list.success === false) throw Error(list.error || 'Unable to load scheduled jobs.')
      return list.jobs?.find((job) => job.job_id === id)
    }
    const off = (job?: CronJobRow) => !!job && (job.state === 'completed' || job.enabled === false)
    try {
      const job = await read()
      if (!off(job) || job!.schedule === before) return
      const result = await window.hq.rpc(owner.id, 'cron.manage', { action: 'resume', name: id })
      if (result.error || result.success === false) throw Error(result.error || uiText("Hermes could not turn this job back on."))
      if (off(await read())) throw Error(uiText("Hermes could not turn this job back on."))
    } catch (error) {
      fail(uiText("The new time was saved, but the job is still off.") + ' ' + errorWords(errorText(error)))
    } finally { resource.reload() }
  }
  async function receipt(id: string, fields: JobFields, token: number, words: JobWords) {
    const [detail, list] = await Promise.all([
      window.hq.call('jobDetails', { profile: bot.id, action: 'get', id }),
      window.hq.rpc(bot.id, 'cron.manage', { action: 'list', include_disabled: true }),
    ])
    const rows = list.jobs?.filter(row => row.job_id === id)
    if (token !== creation.current || !detail.revision || !detail.job || detail.job.name !== fields.name ||
        detail.job.prompt !== fields.prompt || list.error || list.success === false || rows?.length !== 1 ||
        !canUndoJob(rows[0])) return
    remember({ job: rows[0], revision: detail.revision, words })
  }
  async function undoCreate() {
    if (!created || busy) return
    wait(true)
    fail('')
    try {
      const id = created.job.job_id
      const [detail, list] = await Promise.all([
        window.hq.call('jobDetails', { profile: bot.id, action: 'get', id }),
        window.hq.rpc(bot.id, 'cron.manage', { action: 'list', include_disabled: true }),
      ])
      const job = unchangedJob(created.job, list.jobs ?? [])
      if (detail.revision !== created.revision || list.error || list.success === false ||
          !canUndoJob(job) || job.next_run_at !== created.job.next_run_at)
        throw Error('The job changed or started running. Check its history before deleting it.')
      const result = await window.hq.rpc(bot.id, 'cron.manage', { action: 'remove', name: id })
      if (result.error || result.success === false) throw Error(result.error || 'Could not undo this job.')
      if (created.words.text) capture(old => old.text ? old : created.words)
      toast('Job removed.')
    } catch (error) { fail(errorText(error)) }
    finally { remember(undefined); wait(false); resource.reload() }
  }
  const actions = (
    <button
      className="primary"
      disabled={busy}
      onClick={() => {
        edit({ bot })
        resetSelection()
      }}
    >
      <Plus size={16} />
      {workspace ? uiText("New job") : uiText("Create a routine")}
    </button>
  )
  const form = editing && (
    <JobEditor
      {...editing}
      bots={workspace ? bots.filter((b) => !b.members && !b.hidden) : undefined}
      choose={(owner) => edit({ ...editing, bot: owner, blueprint: undefined })}
      protect={protect}
      routine={!workspace}
      cancel={() => edit(undefined)}
      onSave={(id, _model, fields) => {
        const token = ++creation.current
        remember(undefined)
        if (workspace && id && fields && editing.bot.id === bot.id)
          void receipt(id, fields, token, editing.preset ? quick : { text: '' }).catch(() => { /* No undo without a verified receipt. */ })
        if (editing.id && editing.done !== undefined) void revive(editing.bot, editing.id, editing.done)
        if (!editing.id && editing.bot.id !== bot.id) {
          // Show it where it is, beside this Bot's own jobs.
          combine(true)
          toast(uiText("Job created for %@.").replace('%@', () => editing.bot.name))
        }
        if (editing.preset) capture({ text: '' })
        edit(undefined)
        resetSelection()
        if (!editing.id) {
          type('')
          select('All')
        }
        resource.reload()
      }}
    />
  )

  // Only what this page lists can be dismissed together. The question keeps the failures it was asked about.
  const failures = useMemo(() => failedJobs(scopeProfiles), [scopeProfiles, badge, dismissed])
  const question = dismissing && (
    <Dialog label={dismissing.length === 1 ? uiText("Dismiss Failure?") : uiText("Dismiss %@ Failures?").replace('%@', String(dismissing.length))}
      header onClose={() => askDismiss(undefined)} footer={<>
        <button className="secondary" data-focus onClick={() => askDismiss(undefined)}>{uiText("Cancel")}</button>
        <button className="primary" onClick={() => {
          if (!dismissFailures(dismissing)) toast(computerText('This dismissal could not be saved on this Mac.'))
          askDismiss(undefined)
        }}>{uiText("Dismiss")}</button>
      </>}>
      <div className="dialog-body"><p>
        {uiText("Dismissal applies only to this device. Schedules and run history stay the same. New failures and overdue runs still appear.")}
      </p></div>
    </Dialog>
  )
  const schedule = jobSchedule(quick)
  const read = readJobWords(quick.text)
  const setSchedule = (line?: string) => capture({ text: quick.text, ...(line ? { chosen: line } : { keep: !!read.schedule }) })
  function scheduleMenu(): Action[] {
    const preset = presetOf(schedule)
    const { hour, minute } = scheduleFields(schedule)
    return menuGroups(
      schedulePresets.map(({ title }) => ({ label: uiText(title), choice: 'radio' as const, checked: title === preset,
        action: () => setSchedule(choosePreset(title, schedule)) })),
      schedule && preset && preset !== 'Hourly' && preset !== 'Every 15 minutes' ? [{ label: uiText("Time"), icon: Clock3, sub: scheduleHours.map((at) => ({
        label: clockWords(at, 0, language), choice: 'radio' as const, checked: hour === at && minute === 0, action: () => setSchedule(atHour(schedule, at)) })) }] : [],
      schedule ? [{ label: read.schedule ? uiText("Keep Words in Prompt") : uiText("Clear Schedule"), icon: X, action: () => setSchedule() }] : [],
    )
  }

  const searchLabel = workspace ? 'Search jobs' : 'Search routines'
  const searchBox = (
    <label className="search-field">
      <Search size={15} />
      <input
        data-focus
        aria-label={searchLabel}
        type="search"
        placeholder={searchLabel}
        value={query}
        onChange={(e) => {
          type(e.target.value)
          resetSelection()
        }}
      />
      {query && <Button icon={X} label={uiText("Clear search")} plain size={15} onClick={() => type('')} />}
    </label>
  )
  const feedback = (
    <>
      {(!resource.value || resourceError) && (
        <Feedback loading={resource.loading} error={resourceError} reload={resource.reload} />
      )}
      <SavedCopy at={savedSince(resource.value?.results.values())} reload={resource.reload} />
      {warnings.map((warning, i) => (
        <p className="hint" key={i}>
          {warning}
        </p>
      ))}
    </>
  )
  const failure = error && (
    <div className="error" role="alert">
      {errorWords(error)}
    </div>
  )
  const rows = jobs.map(({ job, owner, key, issue, hidden }) => {
    const id = job.job_id
    const state = status(job)
    const paused = state === 'Paused' || job.enabled===false
    const next = state === 'Active' && time(job.next_run_at)
    const last = time(job.last_run_at)
    const toggle = () => {
      resetSelection()
      expand(open === key ? '' : key)
    }
    const favorite = () => favoriteAction({ kind: 'job', bot: owner.id, job: id, name: job.name || id })
    const change = () => {
      edit({ bot: owner, id, ...(finished(job) && { done: job.schedule ?? '' }) })
      resetSelection()
    }
    const dismissIssue = () => {
      if (!dismissJob(owner.id, job)) toast(computerText('This dismissal could not be saved on this Mac.'))
    }
    // Running and removing are confirmed in the job itself, so the menu opens it at that question.
    const ask = (question: (key: string) => void) => () => {
      resetSelection()
      expand(key)
      question(key)
    }
    const showMenu = (e: MouseEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      setMenu({
        at: { x: e.clientX, y: e.clientY },
        items: menuGroups(
          issue ? [{ label: uiText("Dismiss issue"), icon: X, action: dismissIssue }] : [],
          [
            { label: uiText("Run now"), icon: Zap, disabled: busy || runOut(job), action: ask(confirmRun) },
            ...(finished(job) ? [] : [{ label: paused ? uiText("Resume") : uiText("Pause"), icon: paused ? Play : Pause, disabled: busy,
              action: () => void act(owner.id, { action: paused ? 'resume' : 'pause', name: id }) }]),
            { label: uiText("Edit"), icon: Pencil, disabled: busy, action: change },
          ],
          [{ label: uiText("History"), icon: History, action: ask(showHistory) }, favorite()],
          [{ label: uiText("Remove"), icon: Trash2, danger: true, disabled: busy, action: ask(confirm) }],
        ),
      })
    }
    return (
      <div key={key} className="job">
        {workspace ? (
          <button className="row job-summary" aria-expanded={open === key} onClick={toggle}
            onContextMenu={showMenu} onKeyDown={keyboardContext}>
            <span className="job-title">
              <span className="ellipsis">
                {combined && owner.name + ' · '}
                {job.name || id}
              </span>
              {job.prompt_preview && <small className="ellipsis">{job.prompt_preview}</small>}
            </span>
            <span className="job-schedule" title={job.schedule}>
              {scheduleLabel(job.schedule) || '—'}
            </span>
            <span className="job-next" title={next ? job.next_run_at || undefined : undefined}>
              <span className="sr-only">{uiText("Next run")} </span>
              {next || '—'}
            </span>
            <span className="job-status" data-state={state}>
              {state}
              {issue && state !== 'Error' && (
                <span className="danger" aria-label={uiText("Needs attention")}>
                  !
                </span>
              )}
            </span>
            {open === key ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        ) : (
          <Row
            icon={Clock3}
            detail={[paused ? state : job.schedule, next && 'Next run ' + next].filter(Boolean).join(' · ')}
            action={toggle}
            onContextMenu={showMenu}
            right={open === key ? <ChevronDown size={16} /> : undefined}
          >
            {job.name || id}
          </Row>
        )}
        {open === key && (
          <div className="job-details">
            <JobPrompt profile={owner.id} id={id} preview={job.prompt_preview || ''} script={job.script || ''} />
            <small>
              {[state === 'Running' && uiText("Running"), job.schedule, last && 'Last run ' + last, job.last_status, job.deliver]
                .filter(Boolean)
                .join(' · ')}
            </small>
            {(job.last_error || job.last_fire_error || job.last_delivery_error) && (
              <small className="danger">
                {job.last_error || job.last_fire_error || job.last_delivery_error}
              </small>
            )}
            {hidden && (
              <div className="job-template">
                <small>{computerText("You dismissed this problem on this Mac.")}</small>
                <button className="secondary" onClick={() => {
                  if (!restoreJob(owner.id, id)) toast(computerText('This dismissal could not be saved on this Mac.'))
                }}>
                  {uiText("Restore Failure Alert")}
                </button>
              </div>
            )}
            {issue && (
              <div className="job-template">
                <small className="danger">{issue.startsWith('Overdue') ? issue : uiText("Needs attention")}</small>
                <button
                  className="secondary"
                  onClick={dismissIssue}
                >
                  {uiText("Dismiss issue")}
                </button>
              </div>
            )}
            {job.model && (
              <small>
                {uiText("Model ·")} {job.provider && job.provider + ' / '}
                {job.model}
              </small>
            )}
            <div className="job-actions">
              <button
                className="secondary"
                disabled={busy}
                onClick={change}
              >
                <Pencil size={15} />
                {uiText("Edit")}
              </button>
              <button
                className="secondary"
                disabled={busy || runOut(job)}
                onClick={() => {
                  confirmRun(key)
                  confirm('')
                }}
              >
                {uiText("Run now")}
              </button>
              {(
                <button
                  className="secondary"
                  disabled={busy}
                  aria-expanded={history === key}
                  onClick={() => showHistory(history === key ? '' : key)}
                >
                  <History size={15} />
                  {uiText("History")}
                </button>
              )}
              {!finished(job) && (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => void act(owner.id, { action: paused ? 'resume' : 'pause', name: id })}
                >
                  {paused ? <Play size={15} /> : <Pause size={15} />}
                  {paused ? uiText("Resume") : uiText("Pause")}
                </button>
              )}
              <FavoriteButton {...favorite()} />
              <button
                className="danger"
                disabled={busy}
                onClick={() =>
                  remove === key ? void act(owner.id, { action: 'remove', name: id }) : confirm(key)
                }
              >
                <Trash2 size={15} />
                {remove === key ? uiText("Confirm removal") : uiText("Remove")}
              </button>
            </div>
            {run === key && (
              <div className="job-run" role="group" aria-label={uiText("Run job now")}>
                <p>
                  {uiText("Run")} {job.name || id} once on {owner.name}?{paused && !finished(job) ? ' The schedule will stay paused.' : ''}{' '}
                  Results go to {job.deliver || 'the configured destination'}.
                </p>
                <div className="job-actions">
                  <button className="secondary" disabled={busy} onClick={() => confirmRun('')}>
                    {uiText("Cancel")}
                  </button>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void act(owner.id, { action: 'run', name: id, ...(finished(job) ? { again: true as const } : {}) })}
                  >
                    {uiText("Confirm run")}
                  </button>
                </div>
              </div>
            )}
            {history === key && <JobHistory profile={owner.id} id={id} />}
          </div>
        )}
      </div>
    )
  })
  const jobMenu = menu && <Menu {...menu} close={() => setMenu(undefined)} />
  if (!workspace) {
    return (
      <Dialog
        label={editing ? (editing.id ? uiText("Edit routine") : uiText("Create a routine")) : uiText("Routines")}
        header
        className="routine-dialog"
        footer={!editing && actions}
      >
        <div className="dialog-body">
          {failure}
          {editing ? (
            form
          ) : (
            <>
              {searchBox}
              {feedback}
              {resource.value && (
                <p className="hint">
                  {jobs.length
                    ? bot.name + ' · ' + jobs.length + ' routines'
                    : query
                      ? uiText("No matching routines")
                      : 'No routines for ' + bot.name + ' yet.'}
                </p>
              )}
              {rows}
            </>
          )}
          {jobMenu}
        </div>
      </Dialog>
    )
  }

  return (
    <div className="jobs-workspace">
      {jobMenu}
      {editing ? (
        form
      ) : (
        <>
          <div className="jobs-toolbar">
            <ViewMenu
              label={uiText("Filter jobs")}
              title={filter === 'All' ? uiText("All jobs") : filter}
              items={states.flatMap((state) => {
                const count = stateCounts[state]
                if (!count && state !== 'All' && filter !== state) return []
                return [
                  {
                    label: state === 'All' ? uiText("All jobs") : state,
                    hint: String(count),
                    checked: state === filter,
                    action: () => {
                      select(state)
                      resetSelection()
                    },
                  },
                ]
              })}
            />
            {searchBox}
            <button className="secondary" disabled={busy} onClick={() => navigate('inbox', bot.id)}
              title={'Job deliveries for ' + bot.name}>{uiText("Inbox")}{inbox.value ? ' (' + inbox.value + ')' : ''}</button>
            <button
              className="secondary"
              aria-pressed={combined}
              title={!combined && elsewhere ? attentionText(elsewhere) : undefined}
              disabled={busy}
              onClick={() => {
                combine(!combined)
                resetSelection()
                select('All')
              }}
            >
              {uiText("All Bots")}{!combined && elsewhere ? ' (' + elsewhere + ')' : ''}
            </button>
            {failures.length > 0 && (
              <button className="secondary" onClick={() => askDismiss(failures)}>
                {failures.length === 1 ? uiText("Dismiss Failure") : uiText("Dismiss %@ Failures").replace('%@', String(failures.length))}
              </button>
            )}
            <Button
              data-page-refresh label={uiText("Refresh jobs")}
              icon={RefreshCw}
              plain
              size={16}
              disabled={busy || resource.loading}
              onClick={() => {
                resetSelection()
                resource.reload()
              }}
            />
            {actions}
          </div>
          {created && <div className="agent-banner" role="status">
            Scheduled “{created.job.name}” for {bot.name}.
            <button className="secondary" disabled={busy} onClick={() => void undoCreate()}>{uiText("Undo")}</button>
            <Button plain icon={X} label={uiText("Dismiss job notice")} onClick={() => remember(undefined)} />
          </div>}
          {question}
          {feedback}
          {failure}
          {!!jobs.length && (
            <div className="jobs-list box">
              <div className="jobs-heading" aria-hidden="true">
                <span>{uiText("Job")}</span>
                <span>{uiText("Schedule")}</span>
                <span>{uiText("Next run")}</span>
                <span>{uiText("Status")}</span>
              </div>
              {rows}
            </div>
          )}
          {resource.value && !jobs.length && (
            <div className="jobs-empty" role="status">
              <CalendarClock size={28} data-hq-tone={placeTone('jobs')} />
              <h3>
                {all.length
                  ? uiText("No matching jobs")
                  : combined
                    ? uiText("No jobs yet")
                    : 'No jobs for ' + bot.name + ' yet'}
              </h3>
              {all.length ? (
                <button
                  className="secondary"
                  onClick={() => {
                    type('')
                    select('All')
                  }}
                >
                  {uiText("Clear filters")}
                </button>
              ) : (
                <>
                  <p>{uiText("Choose New job to schedule a recurring task.")}</p>
                  {!search && filter === 'All' && !resource.pending && !resource.value.failures.length && (
                    <BrowseBlueprints bot={bot} choose={(blueprint) => edit({ bot, blueprint })} />
                  )}
                </>
              )}
            </div>
          )}
          <PageActionField page="jobs" query={query} search={v => { type(v); resetSelection() }}
            create={busy ? undefined : { label: 'New job, daily at 9 am', limit: 4000, text: quick.text,
              write: text => capture(retype(quick, text, readJobWords)),
              menu: { label: uiText("Set Schedule"), title: schedule ? scheduleWords(schedule, language) : '', icon: CalendarClock, items: scheduleMenu() },
              review: () => { resetSelection(); edit({ bot, preset: jobDraft(quick) }) } }} />
        </>
      )}
    </div>
  )
}
