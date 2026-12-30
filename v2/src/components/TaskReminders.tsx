import { useEffect, useRef } from 'react'
import { get, useHQ } from '../store'
import { alertsOn } from '../shared/notifications'
import { planReminders, readReceipts, reminderLife, reminderReceiptKey, type TaskReceipt } from '../shared/taskReminders'
import type { ReminderTask } from '../shared/tasks'
import { canOpenWork, isRemote } from '../shared/availability'

const event = 'hq.tasks.changed'
export function refreshTaskReminders() {
  if(window.hq?.utility)void window.hq.windowAction({action:'focusOwner',intent:{type:'tasksChanged'}}).catch(()=>{})
  window.dispatchEvent(new Event(event))
}

// Each gateway has one Tasks list, shared by its Bots. This window reads the
// list of its own gateway and keeps receipts for it. Never persist task titles.
export function useTaskReminders() {
  const available = useHQ(
    (s) => canOpenWork(s.host, 'tasks') && s.bots.some((bot) => bot.id === 'default' && !bot.members),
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
      lastFetchAt = 0,
      timer: number | undefined
    function save(receipts: TaskReceipt[]) {
      localStorage.setItem(key, JSON.stringify(receipts))
    }
    async function run() {
      queued = false
      if (closed) return
      const ticket = version
      let delay = 60000
      const stale = () => closed || ticket !== version
      try {
        const shouldFetch =
          enabled &&
          (needFetch || !known.current || known.current.key !== key || Date.now() - lastFetchAt >= 300_000)
        needFetch = false
        const tasks = !enabled
          ? []
          : shouldFetch
            ? await window.hq.call('taskReminders', { profile, previews }).then(
                (rows) => {
                  lastFetchAt = Date.now()
                  return rows
                },
                (e) => {
                  // A deadline still counts while the gateway is away. Use the last list it sent.
                  if (remote && known.current?.key === key) return known.current.tasks
                  throw e
                },
              )
            : known.current!.tasks
        if (enabled) known.current = { key, tasks }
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
        if (enabled && !stale()) timer = window.setTimeout(refresh, Math.max(100, delay))
      }
    }
    function refresh() {
      if (closed) return
      ++version
      window.clearTimeout(timer)
      if (queued) return
      queued = true
      previous.current = previous.current.then(run, run)
    }
    function fetchAndRefresh() {
      needFetch = true
      refresh()
    }
    fetchAndRefresh()
    if (enabled) {
      window.addEventListener('focus', fetchAndRefresh)
      window.addEventListener(event, fetchAndRefresh)
    }
    const stop = window.hq.listen((ev) => {
      if (enabled && ev.kind === 'awake') fetchAndRefresh()
    })
    return () => {
      closed = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', fetchAndRefresh)
      window.removeEventListener(event, fetchAndRefresh)
      stop()
    }
  }, [system,receiptKey, available, zone, active, previews])
}
