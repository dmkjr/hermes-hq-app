import { liveStep } from './botPresence'
import { get, useHQ, type State } from './store'
import { record } from './shared/identity'
import { jobAttention, jobIsRunning } from './shared/jobAttention'
import { chatKey, elsewhere, LiveFollower, type LiveTalk } from './shared/liveProgress'
import { attached, useLiveWaiting } from './liveWaiting'
import { chatOrigin, ordinaryChat } from './shared/sessionVisibility'
import type { Thread } from './shared/types'
import { threadMeta } from './threadViews'
import { windowHidden } from './windowVisibility'

type RunJob = {
  profile: string
  id: string
  title: string
  gateway?: string
  asked: number
  before?: string
  state: 'running' | 'done' | 'failed'
  seen?: boolean
}
const jobs = new Map<string, RunJob>()
const jobKey = (profile: string, id: string) => 'job:' + JSON.stringify([profile, id])
let wake: (() => void) | undefined
/** A job the person ran from Jobs is followed until it ends. */
export function followJob(profile: string, id: string, title: string, before?: string | null) {
  if (jobs.size >= 20) jobs.delete(jobs.keys().next().value!)
  jobs.set(jobKey(profile, id), {
    profile,
    id,
    title,
    gateway: get().host?.gatewayId,
    asked: Date.now(),
    before: before ?? '',
    state: 'running',
  })
  wake?.()
}
const failedTurn = (thread?: Thread) =>
  thread?.faceResult?.state === 'failure' ||
  thread?.rows.findLast((row) => row.role === 'assistant' || row.role === 'error')?.role === 'error'

export function runningChats(state: Pick<State, 'threads' | 'bots' | 'liveTalkKey'>) {
  return Object.entries(state.threads).flatMap(([key, thread]) => {
    const { profile, sid } = thread
    // The voice call has its own place at the top.
    if (
      !thread.running ||
      !sid ||
      thread.archived ||
      key === state.liveTalkKey ||
      !ordinaryChat(chatOrigin(thread))
    )
      return []
    const bot = state.bots.find((item) => item.id === profile && !item.hidden)
    if (!bot) return []
    return [
      {
        id: chatKey(profile, sid),
        kind: 'chat' as const,
        profile,
        name: bot.name,
        sid: thread.requested || sid,
        ...(thread.requested && thread.title ? { title: thread.title } : {}),
        step: liveStep(thread) || undefined,
      },
    ]
  })
}

/** Tells the main process what runs in this window, for the menu bar. */
export function startLiveProgress() {
  const follower = new LiveFollower()
  let timer: ReturnType<typeof setTimeout> | undefined, poll: ReturnType<typeof setTimeout> | undefined
  let linger: ReturnType<typeof setTimeout> | undefined
  let sent = '',
    last = 0,
    talkKey: string | undefined,
    talkStart = 0,
    stopped = false,
    reading = false,
    gateway = get().host?.gatewayId
  const away = () => !document.hasFocus() || windowHidden()
  function publish() {
    timer = undefined
    if (stopped) return
    last = Date.now()
    const state = get(),
      key = state.liveTalkKey ?? (state.modal === 'voice' ? state.key : undefined)
    // The clock starts with the call, not with its window, and a pause keeps it.
    if (key !== talkKey) {
      talkKey = key
      talkStart = 0
    }
    if (key && state.talkOn) talkStart ||= last
    const caller = key && state.bots.find((bot) => bot.id === state.threads[key]?.profile)
    const talk: LiveTalk | undefined =
      key && state.talkOn
        ? { name: caller ? caller.name : 'Talk', since: talkStart, muted: !!state.talkMuted }
        : undefined
    const running = [...jobs.entries()]
      .filter(([, job]) => job.state === 'running')
      .map(([id, job]) => ({
        id,
        kind: 'job' as const,
        profile: job.profile,
        job: job.id,
        title: job.title,
        name: state.bots.find((bot) => bot.id === job.profile)?.name ?? job.profile,
      }))
    const threads = Object.values(state.threads)
    const rows = follower.update(
      [
        ...runningChats(state),
        ...elsewhere<Thread>(state.threads, state.bots, useLiveWaiting.getState().working, attached),
        ...running,
      ],
      (id) =>
        jobs.has(id)
          ? jobs.get(id)!.state === 'failed'
          : failedTurn(threads.find((thread) => thread.sid && chatKey(thread.profile, thread.sid) === id)),
      away(),
    )
    for (const [id, job] of jobs) if (job.state !== 'running') jobs.delete(id)
    clearTimeout(linger)
    const next = follower.next()
    if (next) linger = setTimeout(soon, next)
    const value = { rows, ...(talk ? { talk } : {}) },
      text = JSON.stringify(value)
    if (text === sent) return
    sent = text
    void window.hq.call('liveProgress', value).catch(() => {
      /* Progress outside the window is optional. */
    })
  }
  /** A step can change many times a second. The menu bar needs one a second. */
  function soon() {
    timer ??= setTimeout(publish, Math.max(50, 1000 - (Date.now() - last)))
  }
  async function readJobs() {
    if (stopped || reading) return
    clearTimeout(poll)
    const open = [...jobs.values()].filter((job) => job.state === 'running')
    if (!open.length) return
    reading = true
    try {
      const reads = await window.hq.call('jobAttention', {
        profiles: [...new Set(open.map((job) => job.profile))],
      })
      for (const { profile, jobs: rows } of reads)
        for (const job of rows ? open.filter((item) => item.profile === profile) : []) {
          const row = rows!.find((item) => item.job_id === job.id)
          // A one-time job can leave the list with its last run.
          if (!row) {
            jobs.delete(jobKey(profile, job.id))
            continue
          }
          if (jobIsRunning(row)) {
            job.seen = true
            continue
          }
          // The gateway's clock can differ from this Mac's, so compare its own times.
          const ran = String(row.last_run_at ?? '') !== job.before
          // A queued run waits for the scheduler. Give it time to start.
          if (!job.seen && !ran) {
            if (Date.now() - job.asked > 180_000) jobs.delete(jobKey(profile, job.id))
            continue
          }
          job.state = jobAttention(row, Date.now()).failure ? 'failed' : 'done'
        }
    } catch {
      /* The next read tries again. */
    } finally {
      reading = false
    }
    if (stopped) return
    soon()
    if ([...jobs.values()].some((job) => job.state === 'running'))
      poll = setTimeout(() => void readJobs(), 10_000)
  }
  wake = () => {
    soon()
    void readJobs()
  }
  const stop = useHQ.subscribe((state, old) => {
    if (state.host?.gatewayId !== gateway) {
      gateway = state.host?.gatewayId
      jobs.clear()
      follower.clear()
    }
    if (
      threadMeta(state) !== threadMeta(old) ||
      state.bots !== old.bots ||
      state.liveTalkKey !== old.liveTalkKey ||
      state.modal !== old.modal ||
      state.talkMuted !== old.talkMuted ||
      state.talkOn !== old.talkOn
    )
      soon()
  })
  const stopWorking = useLiveWaiting.subscribe((state, old) => {
    if (state.working !== old.working) soon()
  })
  const events = window.hq.listen((event) => {
    if (event.kind === 'refresh' && record(event).jobs) void readJobs()
  })
  window.addEventListener('focus', soon)
  soon()
  return () => {
    stopped = true
    wake = undefined
    stop()
    stopWorking()
    events()
    window.removeEventListener('focus', soon)
    for (const item of [timer, poll, linger]) clearTimeout(item)
    jobs.clear()
  }
}
