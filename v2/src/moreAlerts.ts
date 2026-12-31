import { useCallback, useEffect, useRef, useState } from 'react'
import { useHQ } from './store'
import { isHQ, isOpenClaw } from './shared/availability'
import type { ClawNeed } from './shared/clawTools'
import { offVisibilityChange, onVisibilityChange, windowHidden } from './windowVisibility'

const connectorEvery = 600_000,
  connectorRetry = 11_000,
  settle = 3_000,
  eventPause = 150

/** Keeps one small read current while the window can be seen. A change asked for
 * while it is hidden is read when it comes back. The last answer stands if a read fails. */
function useWatchedRead<T>(
  key: string | undefined,
  read: (key: string) => Promise<T>,
  after: (value?: T) => number,
) {
  const [state, keep] = useState<{ key: string; value: T }>()
  const ask = useRef<(delay?: number) => void>(() => {})
  const latest = useRef({ read, after })
  latest.current = { read, after }
  useEffect(() => {
    if (!key) return
    let stopped = false,
      reading = false,
      again = false,
      due = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const plan = (delay: number) => {
      clearTimeout(timer)
      due = Date.now() + delay
      if (Number.isFinite(delay)) timer = setTimeout(() => void run(), delay)
    }
    async function run() {
      if (stopped || windowHidden()) return
      if (reading) {
        again = true
        return
      }
      reading = true
      let value: T | undefined
      try {
        value = await latest.current.read(key!)
        if (stopped) return
        keep({ key: key!, value })
      } catch {
        /* The page itself explains a gateway that can't answer. */
      } finally {
        reading = false
      }
      if (stopped) return
      plan(again ? eventPause : latest.current.after(value))
      again = false
    }
    ask.current = (delay = 0) => (reading ? void (again = true) : plan(delay))
    const shown = () => {
      if (!windowHidden() && Date.now() >= due) void run()
    }
    onVisibilityChange(shown)
    plan(settle)
    return () => {
      stopped = true
      ask.current = () => {}
      clearTimeout(timer)
      offVisibilityChange(shown)
    }
  }, [key])
  const again = useCallback((delay?: number) => ask.current(delay), [])
  return { value: state && state.key === key ? state.value : undefined, ask: again }
}

/** Connectors that need a sign-in or a repair, across the Bots shown here. */
export function useConnectorIssues(open: boolean) {
  const key = useHQ((s) =>
    s.status === 'online' && !isOpenClaw(s.host)
      ? JSON.stringify([
          s.host?.gatewayId,
          s.host?.account?.user,
          ...s.bots
            .filter((b) => !b.hidden && !b.members && b.id !== 'all')
            .map((b) => b.id)
            .sort((a, b) => Number(b === 'default') - Number(a === 'default') || a.localeCompare(b))
            .slice(0, 30),
        ])
      : undefined,
  )
  const reviewing = useHQ((s) => s.modal === 'agent')
  const { value, ask } = useWatchedRead(
    key,
    async (k) => {
      const profiles = (JSON.parse(k) as string[]).slice(2)
      return profiles.length ? window.hq.call('connectorHealth', { profiles }) : undefined
    },
    (report) => (report?.pending ? connectorRetry : connectorEvery),
  )
  // The report is kept for ten minutes in the main process, so asking again is cheap
  // and picks up a sign-in that was just finished on the connector's own page.
  useEffect(() => {
    if (open) ask()
  }, [open, ask])
  const left = useRef(false)
  useEffect(() => {
    if (left.current && !reviewing) ask()
    left.current = reviewing
  }, [reviewing, ask])
  return value?.issues ?? []
}

/** What an OpenClaw gateway is waiting on, read when it connects and when it reports a change. */
export function useClawNeeds(open: boolean): ClawNeed[] {
  const key = useHQ((s) =>
    s.status === 'online' && isOpenClaw(s.host) && !isHQ(s.host)
      ? JSON.stringify([
          s.host?.gatewayId,
          s.bots.find((b) => b.primary && !b.members)?.id ?? s.bots.find((b) => !b.members)?.id ?? 'main',
        ])
      : undefined,
  )
  const { value, ask } = useWatchedRead(
    key,
    (k) => window.hq.call('clawAttention', { profile: (JSON.parse(k) as string[])[1] }),
    (list) => (list ? Infinity : 60_000),
  )
  useEffect(() => {
    if (open) ask()
  }, [open, ask])
  useEffect(
    () =>
      window.hq.listen((event) => {
        if (event.kind === 'clawChange' && event.page === 'attention') ask(eventPause)
      }),
    [ask],
  )
  return value ?? []
}
