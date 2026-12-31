import { useEffect } from 'react'
import { create } from 'zustand'
import { keyFor } from './shared/identity'
import type { Thread, WaitingChats } from './shared/types'
import { offVisibilityChange, onVisibilityChange, windowHidden } from './windowVisibility'

type Chat = WaitingChats['chats'][number]
/** Chats Hermes says are waiting for a person, whether or not this window opened them. */
export const useLiveWaiting = create<{ chats: readonly Chat[]; working?: readonly Chat[] }>(() => ({
  chats: [],
}))

/** An attached chat receives its own questions and answers, so its state is newer than the last list. */
export const attached = (t?: Thread) =>
  !!t?.sid && !t.cachedAt && !t.promptDisconnected && !t.loading && !t.error
export function waitingKeys(chats: readonly Chat[], threads: Readonly<Record<string, Thread>>) {
  const keys = new Set<string>()
  for (const { profile, sid, main } of chats) {
    const listed = keyFor(profile, main ? undefined : sid)
    const key = threads[listed]
      ? listed
      : (Object.keys(threads).find((key) => {
          const t = threads[key]
          return t.profile === profile && (t.sid === sid || t.storedId === sid || t.requested === sid)
        }) ?? listed)
    if (!attached(threads[key])) keys.add(key)
  }
  return keys
}

export const chatId = (chat: Chat) => keyFor(chat.profile, chat.sid)
/** A page or terminal read also waits for a moment. Two reads in a row mean a person. */
export function confirmWaiting(read: readonly Chat[], shown: ReadonlySet<string>, once: ReadonlySet<string>) {
  return {
    chats: read.filter((chat) => shown.has(chatId(chat)) || once.has(chatId(chat))),
    once: new Set(read.map(chatId).filter((id) => !shown.has(id) && !once.has(id))),
  }
}

let ask: (() => void) | undefined
/** A Sessions list asks again when it opens. Lists that open together share one read. */
export function useFreshWaiting(open: boolean) {
  useEffect(() => {
    if (open) ask?.()
  }, [open])
}

export function sameWaitingChats(a: readonly Chat[] | undefined, b: readonly Chat[] | undefined) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].profile !== b[i].profile || a[i].sid !== b[i].sid || a[i].main !== b[i].main) return false
  }
  return true
}

export const WAITING_STARTUP_DELAY_MS = 1500
const changeGap = 3000,
  confirmGap = 2000,
  busyGap = 10_000,
  idleGap = 30_000,
  hiddenBusyGap = 30_000
/** Keeps that list current while the window can be seen, at the iPhone's pace. */
export function useWaitingReads(active: boolean, scope: string, initialDelay = WAITING_STARTUP_DELAY_MS) {
  useEffect(() => {
    if (!active) return
    let stopped = false,
      reading = false,
      dirty = false,
      busy = false,
      failures = 0,
      last = 0
    let once: ReadonlySet<string> = new Set()
    let timer: ReturnType<typeof setTimeout> | undefined
    // The menu bar still follows a running chat while the window is hidden.
    const resting = () => windowHidden() && !useLiveWaiting.getState().working?.length
    function plan() {
      clearTimeout(timer)
      if (stopped || reading || resting()) return
      const pace = failures
        ? Math.min(60_000, 2000 * 2 ** failures)
        : windowHidden()
          ? hiddenBusyGap
          : once.size
            ? confirmGap
            : dirty
              ? changeGap
              : busy
                ? busyGap
                : idleGap
      timer = setTimeout(read, Math.max(0, last + pace - Date.now()))
    }
    async function read() {
      if (stopped || reading || resting()) return
      reading = true
      dirty = false
      last = Date.now()
      try {
        const result = await window.hq.call('waitingChats', undefined)
        if (stopped) return
        failures = 0
        busy = result.busy
        const old = useLiveWaiting.getState().chats
        if (!sameWaitingChats(result.working, useLiveWaiting.getState().working))
          useLiveWaiting.setState({ working: result.working })
        const next = confirmWaiting(result.chats, new Set(old.map(chatId)), once)
        once = next.once
        if (!sameWaitingChats(next.chats, old)) useLiveWaiting.setState({ chats: next.chats })
      } catch {
        // A failed read cannot confirm that a chat is still waiting.
        failures++
        once = new Set()
      } finally {
        reading = false
      }
      plan()
    }
    const off = window.hq.listen((event) => {
      const asked = event.kind === 'clawChange' && event.page === 'attention'
      if (!asked && (event.kind !== 'refresh' || event.rooms || event.jobs || event.tasks || event.projects)) return
      dirty = true
      if (!windowHidden()) plan()
    })
    const requestFresh = () => {
      if (windowHidden()) return
      dirty = true
      if (last === 0) {
        clearTimeout(timer)
        void read()
      } else {
        plan()
      }
    }
    const onVisibility = () => {
      if (windowHidden()) {
        // Never set dirty on hide; pause or back off to slow hidden cadence.
        clearTimeout(timer)
        plan()
        return
      }
      dirty = true
      plan()
    }
    onVisibilityChange(onVisibility)
    ask = requestFresh
    if (initialDelay > 0) timer = setTimeout(read, initialDelay)
    else void read()
    return () => {
      stopped = true
      if (ask === requestFresh) ask = undefined
      clearTimeout(timer)
      off()
      offVisibilityChange(onVisibility)
      useLiveWaiting.setState({ chats: [] })
    }
  }, [active, scope, initialDelay])
}
