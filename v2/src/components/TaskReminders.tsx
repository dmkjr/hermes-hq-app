import { useEffect, useRef } from 'react'
import { get, useHQ } from '../store'
import { alertsOn } from '../shared/notifications'
import { planReminders, readReceipts, reminderLife, reminderReceiptKey, type TaskReceipt } from '../shared/taskReminders'
import type { ReminderTask } from '../shared/tasks'
import { canOpenWork, isHQ, isRemote } from '../shared/availability'
import { windowHidden } from '../windowVisibility'

export const TASK_REMINDERS_STARTUP_DELAY_MS = 3000
const FETCH_INTERVAL_MS = 300_000
const FOCUS_COOLDOWN_MS = 30_000
const event = 'hq.tasks.changed'
export function refreshTaskReminders() {
  if(window.hq?.utility)void window.hq.windowAction({action:'focusOwner',intent:{type:'tasksChanged'}}).catch(()=>{})
  window.dispatchEvent(new Event(event))
}

// Each gateway has one Tasks list, shared by its Bots. This window reads the
// list of its own gateway and keeps receipts for it. Never persist task titles.
export function useTaskReminders() {
  const available = useHQ(
    (s) => canOpenWork(s.host, 'tasks') && (isHQ(s.host) || s.bots.some((bot) => bot.id === 'default' && !bot.members)),
  )
  const system=useHQ(s=>s.host?.quitReminders)
  const active = useHQ((s) => alertsOn(s.prefs, 'default', 'tasks'))
  const zone = useHQ((s) => s.prefs.timezone)
  const previews = useHQ((s) => s.prefs.showBody)
  const previous = useRef(Promise.resolve())
  // A gateway's window has its own storage. The key also holds the gateway, so
  // receipts never carry over if two lists ever share one.
  const receiptKey = useHQ((s) => s.host && reminderReceiptKey(s.host))
  const known = useRef<{ key: string; tasks: ReminderTask[] }>(undefined)
  useEffect(() => {
    if (!receiptKey||window.hq?.utility) return
    const profile = 'default',
      key = receiptKey, remote = isRemote(get().host)
    const enabled = available && active
    let closed = false,
      version = 0,
      queued = false,
      needFetch = true,
      startupPending = enabled,
      lastFetch = 0,
      timer: number | undefined
    function save(receipts: TaskReceipt[]) {
      localStorage.setItem(key, JSON.stringify(receipts))
    }
    async function run() {
      queued = false
      startupPending = false
      if (closed) return
      const ticket = version
      let delay = 60000
      const stale = () => closed || ticket !== version
      try {
        const nowBefore = Date.now()
        const shouldFetch =
          enabled &&
          (needFetch || !known.current || known.current.key !== key || nowBefore - lastFetch >= FETCH_INTERVAL_MS)
        needFetch = false
        let tasks: ReminderTask[]
        if (!enabled) {
          tasks = []
        } else if (shouldFetch) {
          let fetched = false
          tasks = await window.hq.call('taskReminders', { profile, previews }).then(
            (res) => {
              fetched = true
              return res
            },
            (e) => {
              // A deadline still counts while the gateway is away. Use the last list it sent.
              if (remote && known.current?.key === key) return known.current.tasks
              throw e
            },
          )
          if (fetched) {
            lastFetch = Date.now()
            known.current = { key, tasks }
          }
        } else {
          tasks = known.current!.tasks
        }
        if (stale()) return
        const now = Date.now()
        const receipts = readReceipts(localStorage.getItem(key))
        const plan = planReminders(tasks, receipts, zone, now)
        const delivered=new Set(system&&(available||!active)?await window.hq.call('reminderSchedule',{rows:plan.schedule}).catch(()=>[]):[])
        if(stale())return
        delay = plan.delay
        for (const id of plan.clear) {
          if (stale()) return
          await window.hq.call('notify', { profile, task: id, category: 'tasks', title: '', detail: '' })
        }
        if (stale()) return
        if (receipts.length) save(plan.keep)
        for (const task of plan.send) {
          if (stale() || !alertsOn(get().prefs, profile, 'tasks')) return
          if(!delivered.has(task.id))await window.hq.call('notify', {
            profile,
            task: task.id,
            category: 'tasks',
            title: 'Task reminder',
            detail:
              previews && get().prefs.showBody && task.title
                ? task.title
                : 'Open Tasks to review your deadline.',
            expires: task.at + reminderLife,
          })
          // Record each accepted alert before a second edit, focus or wake can
          // reconcile it, even if the next alert fails.
          plan.keep.push([task.id, task.at])
          save(plan.keep)
        }
      } catch {
        /* Missing or unavailable add-on. Check again on focus. */
      } finally {
        if (enabled && !stale()) timer = window.setTimeout(() => scheduleRun(false), Math.max(100, delay))
      }
    }
    function scheduleRun(forceFetch: boolean) {
      if (closed) return
      if (forceFetch) needFetch = true
      ++version
      window.clearTimeout(timer)
      if (queued) return
      queued = true
      previous.current = previous.current.then(run, run)
    }
    const refresh = () => {
      startupPending = false
      scheduleRun(true)
    }
    const onFocus = () => {
      if (windowHidden() || startupPending) return
      if (Date.now() - lastFetch >= FOCUS_COOLDOWN_MS) scheduleRun(true)
    }
    if (enabled) {
      timer = window.setTimeout(() => scheduleRun(true), TASK_REMINDERS_STARTUP_DELAY_MS)
      window.addEventListener('focus', onFocus)
      window.addEventListener(event, refresh)
    } else {
      scheduleRun(false)
    }
    const stop = window.hq.listen((ev) => {
      if (!enabled) return
      if (ev.kind === 'awake' || (ev.kind === 'refresh' && ev.tasks)) {
        startupPending = false
        scheduleRun(true)
      }
    })
    return () => {
      closed = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener(event, refresh)
      stop()
    }
  }, [system,receiptKey, available, zone, active, previews])
}
