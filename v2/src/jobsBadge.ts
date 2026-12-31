import { useEffect } from 'react'
import { create } from 'zustand'
import { get } from './store'
import { offVisibilityChange, onVisibilityChange, windowHidden } from './windowVisibility'
import { record } from './shared/identity'
import { uiText } from './shared/localization'
import { badgeText } from './shared/placeBadges'
import {
  addSeen,
  jobAttention,
  jobCount,
  jobFacts,
  jobKey,
  jobMarks,
  jobsRunning,
  jobsBadgeClear,
  jobsBadgeKey,
  nextJobRead,
  type Dismissals,
  type JobFacts,
  type JobRows,
} from './shared/jobAttention'
import type { CronJobRow } from '../vendor/hermes/gateway-contract.generated'

const dismissedKey = 'hq.jobIssues',
  seenKey = 'hq.jobsSeen'
const backstop = 300_000,
  dismissalLimit = 300,
  gatewayLimit = 30

function saved(key: string) {
  try {
    return record(JSON.parse(localStorage.getItem(key) || '{}'))
  } catch {
    return {}
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
const dismissals = () =>
  Object.fromEntries(
    Object.entries(saved(dismissedKey)).filter(([, v]) => typeof v === 'string'),
  ) as Dismissals
const seenOn = (gateway: string) => {
  const marks = saved(seenKey)[gateway]
  return Array.isArray(marks) ? marks.filter((mark): mark is string => typeof mark === 'string') : []
}

/** Jobs that need attention on this window's gateway. Dismissed and seen problems stay on this Mac. */
export const useJobsBadge = create<{
  gateway: string
  rows: JobRows
  seen: readonly string[]
  dismissed: Dismissals
}>(() => ({
  gateway: '',
  rows: new Map(),
  seen: [],
  dismissed: dismissals(),
}))
const gateway = () => {
  const host = get().host
  return JSON.stringify([host?.gatewayId ?? '', host?.account?.provider ?? '', host?.account?.user ?? ''])
}
function attach() {
  const id = gateway()
  if (useJobsBadge.getState().gateway !== id)
    useJobsBadge.setState({ gateway: id, rows: new Map(), seen: seenOn(id) })
}
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key === dismissedKey) useJobsBadge.setState({ dismissed: dismissals() })
    if (event.key === seenKey) useJobsBadge.setState(({ gateway }) => ({ seen: seenOn(gateway) }))
  })

function keep(reads: readonly { profile: string; jobs?: readonly JobFacts[] }[]) {
  const at = Date.now()
  useJobsBadge.setState(({ rows }) => {
    const next = new Map(rows)
    for (const { profile, jobs } of reads) if (jobs) next.set(profile, { jobs, at })
    return { rows: next }
  })
}
/** The Jobs page read these jobs. */
export function listedJobs(profile: string, jobs: readonly CronJobRow[]) {
  attach()
  keep([{ profile, jobs: jobs.map(jobFacts) }])
}
/** The Jobs page is showing these Bots' problems. */
export function sawJobs(profiles?: readonly string[]) {
  const { gateway, rows, seen, dismissed } = useJobsBadge.getState()
  const next = addSeen(seen, jobMarks(rows, dismissed, profiles))
  if (next === seen) return
  useJobsBadge.setState({ seen: next })
  save(
    seenKey,
    Object.fromEntries([
      ...Object.entries(saved(seenKey))
        .filter(([id]) => id !== gateway)
        .slice(1 - gatewayLimit),
      [gateway, next],
    ]),
  )
}
function dismiss(changes: readonly (readonly [string, string])[]) {
  const changed = new Set(changes.map(([key]) => key))
  const kept = Object.entries(useJobsBadge.getState().dismissed).filter(([key]) => !changed.has(key))
  const next = Object.fromEntries([...kept, ...changes].slice(-dismissalLimit))
  useJobsBadge.setState({ dismissed: next })
  return save(dismissedKey, next)
}
/** Returns false when this Mac couldn't save the choice. */
export function dismissJob(profile: string, job: JobFacts) {
  return dismiss([[jobKey(profile, job.job_id), jobAttention(job, Date.now()).dismissal]])
}
/** Shows a dismissed problem again. Returns false when this Mac couldn't save the choice. */
export function restoreJob(profile: string, id: string) {
  const { [jobKey(profile, id)]: _, ...next } = useJobsBadge.getState().dismissed
  useJobsBadge.setState({ dismissed: next })
  return save(dismissedKey, next)
}
/** Failed runs that can be dismissed. A late run stays until it starts. */
export function failedJobs(profiles: readonly string[]) {
  const { rows, dismissed } = useJobsBadge.getState()
  return profiles.flatMap((profile) => {
    const read = rows.get(profile)
    return (read?.jobs ?? [])
      .filter((job) => jobAttention(job, read!.at, dismissed[jobKey(profile, job.job_id)]).failed)
      .map((job) => ({ profile, id: job.job_id, run: jobAttention(job, read!.at).failure! }))
  })
}
/** Only dismisses the failures that were offered, even if a newer one arrived meanwhile. */
export function dismissFailures(failures: ReturnType<typeof failedJobs>) {
  const current = new Map(
    failedJobs([...new Set(failures.map((f) => f.profile))]).map((f) => [jobKey(f.profile, f.id), f.run]),
  )
  return dismiss(
    failures.flatMap(({ profile, id, run }) => {
      const key = jobKey(profile, id)
      return current.get(key) === run ? [[key, run] as const] : []
    }),
  )
}

export const attentionText = (count: number) =>
  uiText('Jobs that need attention: %@').replace('%@', badgeText(count))
export const runningText = (count: number) => uiText('Jobs running: %@').replace('%@', badgeText(count))
export const useJobsRunning = (profiles: readonly string[]) =>
  useJobsBadge((s) => jobsRunning(s.rows, profiles))
export function useJobCount(profiles: readonly string[], appearance: Readonly<Record<string, unknown>>) {
  const clear = jobsBadgeClear(appearance[jobsBadgeKey])
  return useJobsBadge((s) => jobCount(s.rows, s.dismissed, s.seen, clear, profiles))
}

export const JOBS_STARTUP_DELAY_MS = 250

/** Reads the jobs once, then on a change, just after a run is due, and every five minutes. */
export function watchJobs(profiles: readonly string[], options?: { initialDelay?: number }) {
  attach()
  let stopped = false,
    reading = false,
    failed = false,
    all = true,
    lastAll = 0,
    last = 0
  const initialDelay = options?.initialDelay ?? 0
  let startupPending = initialDelay > 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const waiting = new Set<string>()
  /** Bots whose last read failed, or whose connection dropped: either way a change may have been missed. */
  const missed = new Set<string>()
  const claw = get().host?.engine === 'openclaw'
  async function read() {
    if (stopped || reading || windowHidden()) return // Everything asked for meanwhile is read on return.
    const targets = all || claw ? [...profiles] : profiles.filter((p) => waiting.has(p))
    const whole = all || claw
    all = false
    waiting.clear()
    if (targets.length) {
      reading = true
      last = Date.now()
      if (whole) lastAll = last
      try {
        const reads = await window.hq.call('jobAttention', { profiles: targets })
        if (stopped) return
        keep(reads)
        for (const { profile, jobs } of reads) if (!jobs) missed.add(profile)
        failed = reads.some((r) => !r.jobs)
      } catch {
        failed = true
        for (const profile of targets) missed.add(profile)
        /* The last count stands. Jobs itself explains a gateway that can't answer. */
      } finally {
        reading = false
      }
    }
    plan()
  }
  function plan() {
    if (stopped) return
    clearTimeout(timer)
    if (all || waiting.size) {
      timer = setTimeout(read, lastAll === 0 ? 5000 : 2000)
      return
    }
    const now = Date.now(),
      next = failed ? undefined : nextJobRead(useJobsBadge.getState().rows, now),
      full = lastAll + backstop
    timer = setTimeout(
      () => {
        if (next && next.at < full) for (const profile of next.profiles) waiting.add(profile)
        else all = true
        void read()
      },
      Math.max(2000, Math.min(next?.at ?? Infinity, full) - now),
    )
  }
  const ask = (profile?: string) => {
    if (profile) waiting.add(profile)
    else all = true
    if (!reading && !startupPending) plan()
  }
  const off = window.hq.listen((event) => {
    if (event.kind === 'refresh' && event.jobs) ask(event.profile)
    else if (event.kind !== 'connection') return
    else if (claw || event.profile === 'default') {
      if (event.state === 'online' && Date.now() - last > 5000) ask()
    } else if (event.state !== 'online') missed.add(event.profile)
    // Every Bot's jobs come over the primary connection, so a chat that first opens another Bot's changes nothing.
    // One that comes back reads that Bot alone, because its job changes may arrive only there.
    else if (missed.delete(event.profile)) ask(event.profile)
  })
  const flushStartup = () => {
    if (!startupPending || stopped) return
    startupPending = false
    clearTimeout(timer)
    timer = undefined
    if (typeof window !== 'undefined') window.removeEventListener('pointerdown', flushStartup, true)
    void read()
  }
  const visible = () => {
    if (windowHidden()) return
    if (startupPending) return
    if (Date.now() - lastAll > 30_000) all = true
    void read()
  }
  onVisibilityChange(visible)
  if (initialDelay > 0) {
    if (typeof window !== 'undefined') window.addEventListener('pointerdown', flushStartup, { capture: true, once: true })
    timer = setTimeout(flushStartup, initialDelay)
  } else void read()
  return () => {
    stopped = true
    clearTimeout(timer)
    if (typeof window !== 'undefined') window.removeEventListener('pointerdown', flushStartup, true)
    off()
    offVisibilityChange(visible)
  }
}
/** Keeps the count current while Jobs is in the sidebar. */
export function useJobReads(profiles: readonly string[], active: boolean, scope: string) {
  const key = JSON.stringify([scope, profiles])
  useEffect(() => {
    if (active && profiles.length) return watchJobs(profiles, { initialDelay: JOBS_STARTUP_DELAY_MS })
  }, [key, active])
}
