import { useEffect, useRef } from 'react'
import { offVisibilityChange, onVisibilityChange, windowHidden } from './windowVisibility'

export type VisibleIntervalOptions = {
  runOnVisible?: boolean
  runImmediately?: boolean
}

// Suspend periodic timers while the window is hidden/minimized and snap
// up-to-date once on return so timestamps and watchers stay accurate without
// waking an idle renderer.
export function startVisibleInterval(
  callback: () => void,
  ms: number,
  options?: { runOnVisible?: boolean },
) {
  const runOnVisible = options?.runOnVisible ?? true
  let timer: ReturnType<typeof setInterval> | undefined
  let stopped = false

  const start = () => {
    if (stopped || timer !== undefined || windowHidden()) return
    const setInt = typeof window !== 'undefined' && window.setInterval ? window.setInterval.bind(window) : setInterval
    timer = setInt(callback, ms)
  }

  const stop = () => {
    if (timer !== undefined) {
      const clearInt = typeof window !== 'undefined' && window.clearInterval ? window.clearInterval.bind(window) : clearInterval
      clearInt(timer)
      timer = undefined
    }
  }

  const onVisibility = () => {
    if (stopped) return
    if (windowHidden()) {
      stop()
    } else if (timer === undefined) {
      start()
      if (runOnVisible) callback()
    }
  }

  start()
  onVisibilityChange(onVisibility)
  return () => {
    stopped = true
    stop()
    offVisibilityChange(onVisibility)
  }
}

export function useVisibleInterval(
  callback: () => void,
  ms: number | null | undefined,
  options?: VisibleIntervalOptions,
) {
  const cbRef = useRef(callback)
  cbRef.current = callback
  const runOnVisible = options?.runOnVisible ?? true
  const runImmediately = options?.runImmediately ?? false

  useEffect(() => {
    if (ms == null || ms <= 0) return
    if (runImmediately && !windowHidden()) cbRef.current()
    return startVisibleInterval(() => cbRef.current(), ms, { runOnVisible })
  }, [ms, runOnVisible, runImmediately])
}
