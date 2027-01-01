import { useEffect } from 'react'
import { useGatewayScope } from './sessionDirectory'
import { get, set, useHQ } from '../store'
import { canOpenWork, isHQ, isOpenClaw } from '../shared/availability'
import { gatewayScope } from '../sessionReads'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'

export const TASK_CHATS_STARTUP_DELAY_MS = 2000

function sameTaskChats(current: ReadonlyMap<string, unknown[]>, entries: readonly [string, unknown[]][]) {
  if (current.size !== entries.length) return false
  for (const [profile, rows] of entries) {
    const old = current.get(profile)
    if (!old || old.length !== rows.length) return false
    if (JSON.stringify(old) !== JSON.stringify(rows)) return false
  }
  return true
}

// A single read for the whole gateway. Keep names in memory and let Tasks
// own creation, reassignment, deletion and cross-device updates.
export function useTaskChats() {
  const scope = useGatewayScope()
  const available = useHQ(s => !!s.host && s.status === 'online' && (isHQ(s.host) ? canOpenWork(s.host, 'tasks')
    : !isOpenClaw(s.host) && s.bots.some(b => b.id === 'default' && !b.members)))
  useEffect(() => {
    if (!available || window.hq.utility) return
    let generation = 0
    let last = 0
    let dirty = false
    let startupPending = !windowHidden()
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = () => {
      clearTimeout(timer)
      timer = undefined
      if (windowHidden()) {
        dirty = true
        return
      }
      startupPending = false
      dirty = false
      const ticket = ++generation
      last = Date.now()
      void window.hq.call('taskChatIndex', undefined).then(entries => {
        if (ticket !== generation || scope !== gatewayScope(get().host, get().gatewayTabs?.id)) return
        if (!sameTaskChats(get().taskChats, entries)) set({ taskChats: new Map(entries) })
      }).catch(() => { /* The add-on may be unavailable. Retry on focus or a task change. */ })
    }
    const schedule = (delay: number) => {
      startupPending = false
      if (windowHidden()) {
        dirty = true
        return
      }
      clearTimeout(timer)
      timer = setTimeout(run, delay)
    }
    const changed = () => schedule(250)
    const focus = () => {
      if (windowHidden() || (startupPending && !dirty)) return
      if (dirty || Date.now() - last >= 30000) run()
    }
    const onVisible = () => {
      if (windowHidden()) {
        clearTimeout(timer)
        timer = undefined
        return
      }
      if (dirty || (!startupPending && last === 0)) run()
      else if (startupPending && timer === undefined) timer = setTimeout(run, TASK_CHATS_STARTUP_DELAY_MS)
    }
    if (windowHidden()) dirty = true
    else timer = setTimeout(run, TASK_CHATS_STARTUP_DELAY_MS)
    window.addEventListener('hq.tasks.changed', changed)
    window.addEventListener('focus', focus)
    onVisibilityChange(onVisible)
    return () => {
      ++generation
      clearTimeout(timer)
      window.removeEventListener('hq.tasks.changed', changed)
      window.removeEventListener('focus', focus)
      offVisibilityChange(onVisible)
    }
  }, [scope, available])
}

export function useBotTasks(profile: string) {
  return useHQ(s => s.taskChats.get(profile))
}
