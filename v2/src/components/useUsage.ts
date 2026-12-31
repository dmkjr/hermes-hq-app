import { usageBarsKey, usageDirection } from '../shared/allowance'
import { windowHidden, onVisibilityChange, offVisibilityChange } from '../windowVisibility'
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import type { ModelOptionProvider, PlanGauge } from '../../vendor/hermes/gateway-contract.generated'
import { gatewayStatus, usageSource } from '../gatewayUsage'
import {
  activePlanWindows,
  canWarmUsage,
  isColdUsage,
  isNousSlug,
  matchesProvider,
  onDemand,
  openRouterRow,
  openRouterUsage,
  pendingDelay,
  providerLimits,
} from '../shared/usageLimits'
import { useHQ, type State } from '../store'
import {
  demandDeadline,
  demandLifetime,
  type MeterRead,
  SessionReading,
  ProfileUsage,
  RailUsage,
  usageIdentity,
  usageRows,
} from './railUsage'

// One cache per renderer, including a detached Settings window without a rail.
// The event subscription outlives individual panels, providers and chat switches.
const cache = new RailUsage()
const listeners = new Set<() => void>()
let stop: (() => void) | undefined

export function threadFor(s: State, profile: string) {
  const thread = s.threads[s.key]
  return thread?.profile === profile && !thread.loading ? thread : undefined
}

function watchAccounts() {
  const forget = (profile?: string) => {
    // Handle every transition synchronously, including a batched A → B → A.
    cache.forget(useHQ.getState().threads, profile)
    for (const notify of listeners) notify()
  }
  const unsubscribe = useHQ.subscribe((state, previous) => {
    if (state.threads !== previous.threads) cache.resumed(state.threads)
    if (
      state.status !== previous.status ||
      (state.host !== previous.host && usageIdentity(state.host) !== usageIdentity(previous.host))
    ) {
      forget()
    } else if (state.bots !== previous.bots) {
      const roster = new Map(state.bots.map((bot) => [bot.id, bot]))
      for (const old of previous.bots) {
        const bot = roster.get(old.id)
        if (!bot || !!bot.members !== !!old.members || !!bot.gatewayReadOnly !== !!old.gatewayReadOnly)
          forget(old.id)
      }
    }
  })
  const off = window.hq.listen((event) => {
    if (event.kind === 'usageChanged') {
      if (event.accounts) forget(event.profile)
      else cache.changed(event.profile)
    } else if (event.kind === 'chat' && event.type === 'message.complete') {
      const state = useHQ.getState()
      const active = state.workspace?.profile || state.active
      if (
        state.railHidden ||
        !state.prefs.railUsage ||
        event.profile !== active ||
        event.sid !== threadFor(state, active)?.sid
      )
        cache.changed(event.profile)
    } else if (event.kind === 'awake') {
      const state = useHQ.getState()
      cache.changed(state.workspace?.profile || state.active)
    } else if (event.kind === 'connection') {
      if (event.state !== 'online') {
        cache.setOffline(event.profile, true)
        forget(event.profile)
      } else if (cache.setOffline(event.profile, false)) {
        forget(event.profile)
      }
    }
  })
  return () => {
    off()
    unsubscribe()
    cache.forget(useHQ.getState().threads)
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  stop ??= watchAccounts()
  return () => {
    listeners.delete(notify)
    if (!listeners.size) {
      stop?.()
      stop = undefined
    }
  }
}

export function useUsageProfile(profile: string) {
  return useSyncExternalStore(subscribe, () => cache.profile(profile))
}

export const USAGE_RAIL_STARTUP_DELAY_MS = 1200

function useReading<T>(
  slot: MeterRead<T>,
  enabled: boolean,
  load: () => Promise<T>,
  deadline?: (value: T, now: number) => number,
  visit?: string,
  wait = false,
  startupDelay = 0,
) {
  const state = useSyncExternalStore(slot.subscribe, slot.snapshot)
  const pending = slot.pending ? state : undefined
  const read = useEffectEvent(() => {
    if (enabled && !wait && !windowHidden()) void slot.load(load, deadline)
  })
  useEffect(() => {
    if (!enabled || wait) return
    let timer: number | undefined
    if (startupDelay > 0 && state.at === 0 && !slot.snapshot().at) {
      timer = window.setTimeout(read, startupDelay)
    } else {
      read()
    }
    onVisibilityChange(read)
    return () => {
      window.clearTimeout(timer)
      offVisibilityChange(read)
    }
  }, [slot, enabled, pending, visit, wait, startupDelay])
  return enabled
    ? { ...state, loading: state.loading || !!pending }
    : { value: undefined, at: 0, loading: false, error: false }
}

// Only retry OpenClaw while the gateway explicitly reports a pending refresh.
export const usageDelays = [1000, 2000, 4000, 6000]
export function useStatus(entry: ProfileUsage, enabled = true) {
  const result = useReading(
    entry.status,
    enabled,
    () => gatewayStatus(entry.profile),
    (value) =>
      Math.min(
        value.refreshing && entry.statusTries < usageDelays.length ? value.at + usageDelays[entry.statusTries] : Infinity,
        ...value.groups.flatMap((group) => group.windows.map((w) => w.resetsAt ?? Infinity)),
      ),
  )
  useEffect(() => {
    const value = result.value
    if (!value || result.loading) return
    if (!value.refreshing) entry.statusTries = 0
    const delay = value.refreshing ? usageDelays[entry.statusTries] : undefined
    const reset = Math.min(...value.groups.flatMap(g => g.windows.map(w => w.resetsAt ?? Infinity)).filter(at => at > value.at))
    const next = Math.min(reset, delay === undefined ? Infinity : value.at + delay)
    if (!Number.isFinite(next)) return
    let timer: number | undefined
    const trigger = () => {
      if (windowHidden()) return
      offVisibilityChange(trigger)
      if (entry.status.snapshot().value !== value || entry.status.pending || entry.status.snapshot().loading) return
      if (reset <= Date.now()) entry.resetAt(reset)
      else {
        entry.statusTries++
        entry.status.invalidate()
      }
    }
    const schedule = () => {
      const remaining = next - Date.now()
      if (remaining > 0) timer = window.setTimeout(schedule, Math.min(2_147_483_647, remaining))
      else if (windowHidden()) onVisibilityChange(trigger)
      else trigger()
    }
    schedule()
    return () => {
      window.clearTimeout(timer)
      offVisibilityChange(trigger)
    }
  }, [entry, result.value, result.loading])
  const refreshExhausted = !result.loading && !!result.value?.refreshing && entry.statusTries >= usageDelays.length
  return { ...result, refreshExhausted }
}

function usePending(
  entry: ProfileUsage,
  catalog: { value?: { providers?: ModelOptionProvider[] | null }; loading: boolean },
  live: boolean,
) {
  const { value, loading } = catalog
  useEffect(() => {
    if (!live || !value || loading) return
    const delay = pendingDelay(value.providers ?? [], entry.pendingTries)
    if (delay === undefined) return
    let timer: number | undefined
    const trigger = () => {
      if (windowHidden()) return
      offVisibilityChange(trigger)
      // Another open panel may already have asked again.
      if (entry.catalog.snapshot().value !== value || entry.catalog.pending || entry.catalog.snapshot().loading) return
      entry.pendingTries++
      entry.markCatalogFresh()
      entry.catalog.invalidate()
    }
    const read = () => {
      timer = undefined
      if (entry.catalog.snapshot().value !== value || entry.catalog.pending || entry.catalog.snapshot().loading) return
      if (windowHidden()) onVisibilityChange(trigger)
      else trigger()
    }
    timer = window.setTimeout(read, delay)
    return () => {
      window.clearTimeout(timer)
      offVisibilityChange(trigger)
    }
  }, [entry, live, value, loading])
  return loading || pendingDelay(value?.providers ?? [], entry.pendingTries) !== undefined
}

export function readProfileCatalog(entry: ProfileUsage, fresh = false) {
  return entry.readCatalog(() => {
    const bypass = entry.consumeCatalogFresh() || fresh
    return window.hq.rpc(entry.profile, 'model.options', {
      include_unconfigured: false,
      picker_usage: false,
      ...(bypass ? { fresh: true } : {}),
    })
  })
}

const noSession = new SessionReading()

// The session-specific model picker has prices, previews and menu data that
// may outlive a login. Only the current profile's usage catalog supplies meters.
export function useUsage(
  entry: ProfileUsage,
  {
    sid,
    current,
    fallback,
    gauge,
    offline,
    quick,
    settings,
    select,
  }: {
    sid?: string
    current?: string
    fallback?: string
    gauge?: PlanGauge | null
    offline?: boolean
    quick?: boolean
    settings?: boolean
    select?: (rows: ModelOptionProvider[]) => ModelOptionProvider[]
  },
) {
  const { profile } = entry
  const source = useHQ((s) => usageSource(s.host))
  const online = useHQ((s) => s.status === 'online') && !offline && !entry.offline
  const live = online && source === 'providers'
  const status = useStatus(entry, online && source === 'status')
  const startupDelay = quick && !settings ? USAGE_RAIL_STARTUP_DELAY_MS : 0
  const catalog = useReading(
    entry.catalog,
    live,
    async () => {
      const result = await readProfileCatalog(entry)
      return { provider: result?.provider, providers: entry.recall(usageRows(result), Date.now()) }
    },
    (value, now) => entry.acceptCatalog(value, now),
    sid,
    false,
    startupDelay,
  )
  const checking = usePending(entry, catalog, live)
  const listed = catalog.value?.providers ?? []
  // Once the follow-ups run out, say what an ordinary missing reading says.
  const raw = checking ? listed : listed.map((p) => p.usage_pending ? { ...p, usage_pending: false } : p)
  const rows = select ? select(raw) : raw
  const provider =
    current || catalog.value?.provider || fallback || rows.find((p) => p.is_current)?.slug || ''
  const active = quick && provider ? rows.find((p) => matchesProvider(p, provider)) : undefined
  const requested = quick ? !!active && onDemand(active) : rows.some(onDemand)
  // Wait for the profile catalog before starting supplements. A replacement
  // provider set detaches old readings, even if the provider count is unchanged.
  const demand = useReading(
    entry.demand,
    live && requested,
    async () =>
      usageRows(
        await window.hq.rpc(profile, 'model.options', {
          picker_usage: true,
          include_unconfigured: false,
        }),
      ),
    demandDeadline,
    sid,
    catalog.loading && entry.demand.pending,
  )
  const session = sid ? entry.session(sid) : noSession
  const stats = useReading(
    session,
    live && !!sid,
    () => window.hq.rpc(profile, 'session.stats', { session_id: sid! }),
    (stats, now) => {
      const groups = providerLimits({ stats, current: '', now })
      return Math.min(
        ...groups.flatMap((g) =>
          [...g.windows, ...g.notes].map((w) => w.expiresAt ?? w.resetsAt ?? Infinity),
        ),
      )
    },
  )
  const openRouterEnabled = live && !!sid && !quick && !!openRouterRow(rows, provider)
  const router = useReading(
    session.openRouter,
    openRouterEnabled,
    async () => openRouterUsage(await window.hq.rpc(profile, 'session.account_usage', { session_id: sid! })),
    undefined,
    sid,
    catalog.loading && session.openRouter.pending,
  )
  const retriedRouter = useRef<string>('')
  useEffect(() => {
    const key = entry.id + ':' + (sid ?? '') + ':' + stats.at
    if (
      openRouterEnabled &&
      stats.at > 0 &&
      router.error &&
      !router.loading &&
      retriedRouter.current !== key
    ) {
      retriedRouter.current = key
      session.openRouter.invalidate()
    }
  }, [openRouterEnabled, stats.at, router.error, router.loading, entry.id, sid, session])
  const now = Date.now()
  const liveGauge =
    live && gauge && cache.valid(gauge) && (!gauge.resets_at_ms || gauge.resets_at_ms > now)
      ? gauge
      : undefined
  const nous = rows.find((row) => isNousSlug(row.slug))
  const nousHasPlan = !!(nous?.plan_usage?.gauges?.length || nous?.plan_usage?.paused_reason)
  const activeSlug = active?.slug ?? provider
  const credits =
    !liveGauge &&
    (!quick || isNousSlug(activeSlug)) &&
    (nous
      ? !nous.is_user_defined && nous.authenticated !== false && !nousHasPlan
      : isNousSlug(provider))
  const bars = useReading(
    entry.bars,
    live && (!!settings || credits),
    () => window.hq.rpc(profile, 'usage.bars', {}),
    (value, now) => {
      const reset = Date.parse(value?.renews_at ?? '')
      return reset > now ? reset : Infinity
    },
    sid,
    catalog.loading && entry.bars.pending,
  )

  // Warm cold built-in subscription providers across every surface (even when railUsage is off).
  useEffect(() => {
    if (!live || !catalog.value || catalog.loading) return
    const manualPending = entry.manualWarm && !entry.warmTries
    const ordinary = raw.filter(canWarmUsage)
    const cold = ordinary.some(isColdUsage)
    if (!cold && !(manualPending && ordinary.length)) return
    const warmDelays = cold ? [1000, 3000, 6000] : [4000]
    const attempt = entry.warmTries
    if (entry.warmTries >= warmDelays.length) return
    const delay = Math.max(0, catalog.at + warmDelays[entry.warmTries] - Date.now())
    const retry = () => {
      if (windowHidden()) return
      offVisibilityChange(retry)
      if (entry.warmTries !== attempt || entry.catalog.snapshot().at !== catalog.at) return
      entry.warmTries++
      entry.markCatalogFresh()
      entry.catalog.invalidate()
    }
    const timer = window.setTimeout(() => {
      if (windowHidden()) onVisibilityChange(retry)
      else retry()
    }, delay)
    return () => {
      window.clearTimeout(timer)
      offVisibilityChange(retry)
    }
  }, [live, catalog.value, catalog.loading, catalog.at, entry])

  const staleAt = demand.at && demand.at + demandLifetime
  const renewal = Date.parse(bars.value?.renews_at ?? '')
  const balance = bars.value && renewal <= now
    ? { ...bars.value, plan_bar: undefined, subscription_remaining_display: undefined,
        total_spendable_display: undefined, renews_display: undefined }
    : bars.value
  const groups = live
    ? providerLimits({
        providers: rows,
        current: provider,
        demand: staleAt && staleAt <= now ? [] : demand.value ?? (demand.error ? [] : undefined),
        stats: stats.value,
        gauge: liveGauge,
        bars: settings ? undefined : balance,
        openRouter: router.value,
        explain: !!settings,
        now,
      })
    : activePlanWindows(status.value?.groups ?? [], now)
  const [, tick] = useState(0)
  const reset = Math.min(
    renewal > now ? renewal : Infinity,
    ...groups
      .flatMap((g) => [...g.windows.map((w) => w.resetsAt), ...g.notes.map((n) => n.resetsAt)])
      .filter((at): at is number => !!at && at > now),
  )
  const expiry = Math.min(
    reset,
    staleAt && staleAt > now ? staleAt : Infinity,
    ...groups
      .flatMap((g) => [...g.windows, ...g.notes].map((w) => w.expiresAt ?? Infinity))
      .filter((at) => at > now),
  )
  // A wake or another provider's reply can rerender after a deadline but
  // before the scheduled callback. The expired row is already filtered out
  // of groups in that render. Consume its old deadline before replacing it.
  const scheduled = useRef({ entry, reset })
  useEffect(() => {
    const previous = scheduled.current
    scheduled.current = { entry, reset }
    if (previous.entry === entry && previous.reset <= Date.now()) entry.resetAt(previous.reset)
    if (!Number.isFinite(expiry)) return
    let timer: number
    const schedule = () => {
      const remaining = expiry - Date.now()
      if (remaining > 0) timer = window.setTimeout(schedule, Math.min(2_147_483_647, remaining))
      else {
        tick((v) => v + 1)
        if (reset <= Date.now()) entry.resetAt(reset)
      }
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [expiry, reset, entry])

  const reload = () => entry.refresh(true)
  const loading = catalog.loading || demand.loading || bars.loading || status.loading || router.loading
  const failed = live
    ? !!(
        catalog.error ||
        (!groups.length && (demand.error || (bars.error && (!settings || !bars.value))))
      )
    : !!status.error
  return {
    source,
    rows,
    catalog,
    requested,
    activeSlug,
    bars: { ...bars, value: balance },
    groups,
    now,
    stats: {
      ...stats,
      error: stats.error ? 'Couldn’t load session details.' : undefined,
      reload: () => session.invalidate(),
    },
    limits: { loading, error: failed ? 'Couldn’t load limits.' : undefined, reload },
  }
}

export function useUsageDirection() {
  return useHQ(s => usageDirection(s.prefs.appearance[usageBarsKey]))
}
