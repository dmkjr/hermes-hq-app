import type {
  ModelOptionProvider,
  ModelOptionsResult,
  SessionStats,
  UsageModel,
} from '../../vendor/hermes/gateway-contract.generated'
import { onDemand, providerLimits, seenFromGateway, type SeenRow, type SeenUsage, type openRouterUsage } from '../shared/usageLimits'
import type { HostInfo, Thread } from '../shared/types'
import { usageSource, type gatewayStatus } from '../gatewayUsage'
import { keyFor } from '../shared/identity'

// The picker can return thousands of models, prices and capability records.
// Retain just the fields used to render usage in this window.
export function usageRows(value: ModelOptionsResult): ModelOptionProvider[] {
  if (!Array.isArray(value?.providers)) return []
  return value.providers
    .filter(Boolean)
    .map(({
      slug,
      name,
      authenticated,
      is_user_defined,
      is_current,
      aliases,
      free_tier_pending,
      limit,
      usage,
      plan_usage,
      usage_pending,
      fetch_mode,
      usage_note,
      usage_seen,
    }) => ({
      slug,
      name,
      authenticated,
      is_user_defined,
      is_current,
      aliases,
      free_tier_pending,
      limit,
      usage,
      plan_usage,
      usage_pending,
      ...(fetch_mode !== undefined ? { fetch_mode } : {}),
      ...(typeof usage_note === 'string' ? { usage_note } : {}),
      ...(usage_seen ? { seen: seenFromGateway(usage_seen) } : {}),
    }))
}

export const demandLifetime = 15 * 60_000
// Recheck ordinary readings on a later visit. This is not a polling interval.
export const visitLifetime = 60_000

// Hermes stops sending a reading after 15 minutes and starts empty after a restart.
export const seenLifetime = 24 * 60 * 60_000
// A row for a single login doesn't say which login. Bridge only the moment Hermes needs to read it again.
export const seenGap = 15_000
// Hermes 1.1 says when it is still reading. This outlasts the follow-ups to that (pendingDelays).
export const pendingGap = 40_000

type Reading<T> = { value?: T; at: number; loading: boolean; error?: boolean }

// One slot per operation. A refresh arriving during a read marks it dirty so
// the visible reader can reconcile once after it settles, without racing it.
export class MeterRead<T> {
  private state: Reading<T> = { at: 0, loading: false }
  private listeners = new Set<() => void>()
  private dirty = true
  private until = 0
  private retriedDeadline = false

  constructor(private lifetime = visitLifetime) {}

  subscribe = (notify: () => void) => {
    this.listeners.add(notify)
    return () => {
      this.listeners.delete(notify)
    }
  }
  snapshot = () => this.state

  private publish(state: Reading<T>) {
    this.state = state
    for (const notify of this.listeners) notify()
  }

  get pending() {
    return this.dirty
  }

  get expired() {
    return !this.state.loading && Date.now() >= this.until
  }

  invalidate() {
    this.retriedDeadline = false
    this.dirty = true
    this.publish({ ...this.state })
  }

  async load(fetch: () => Promise<T>, deadline?: (value: T, now: number) => number) {
    if (this.state.loading || (!this.dirty && Date.now() < this.until)) return
    this.dirty = false
    this.publish({ ...this.state, loading: true, error: false })
    try {
      const started = Date.now()
      const value = await fetch()
      const at = Date.now()
      if (!this.dirty) {
        this.until = Math.min(at + this.lifetime, deadline?.(value, started) ?? Infinity)
        // A slow response may cross its own renewal. Let active subscribers
        // join one follow-up read, even if no timer observed the old row.
        if (this.until > started && this.until <= at && !this.retriedDeadline) {
          this.dirty = true
          this.retriedDeadline = true
        } else {
          this.retriedDeadline = false
          this.publish({ value, at, loading: false })
        }
      }
    } catch {
      this.until = 0
      // Preserve the last settled reading on transient refresh failures; expired
      // windows are still filtered out by `now`, and account changes call `forget`.
      if (!this.dirty) this.publish({ ...this.state, loading: false, error: true })
    }
    if (this.dirty) this.publish({ ...this.state, loading: false })
  }
}

// On a return after a reset there was no mounted timer to invalidate the read.
export function resetDeadline(rows: ModelOptionProvider[], now: number) {
  const groups = providerLimits({ providers: rows, current: '', now })
  return Math.min(...groups.flatMap((g) => [...g.windows, ...g.notes].map((w) => Math.min(w.expiresAt ?? Infinity, w.resetsAt ?? Infinity))))
}

// Keep empty on-demand replies from pinning the cache for 15 minutes.
export function demandDeadline(rows: ModelOptionProvider[], now: number) {
  const groups = providerLimits({ providers: rows, current: '', now })
  if (!groups.length) return now + visitLifetime
  return Math.min(...groups.flatMap((g) => [...g.windows, ...g.notes].map((w) => Math.min(w.expiresAt ?? Infinity, w.resetsAt ?? Infinity))))
}

export class SessionReading extends MeterRead<SessionStats> {
  openRouter = new MeterRead<ReturnType<typeof openRouterUsage>>()
}

export class ProfileUsage {
  status = new MeterRead<Awaited<ReturnType<typeof gatewayStatus>>>()
  catalog = new MeterRead<ModelOptionsResult>()
  demand = new MeterRead<ModelOptionProvider[]>(demandLifetime)
  bars = new MeterRead<UsageModel>()
  private sessions = new Map<string, SessionReading>()
  private catalogRequest?: Promise<ModelOptionsResult>
  private providerSet = ''
  private seen = new Map<string, Record<string, SeenUsage>>()
  private lastReset = 0
  private catalogFresh = false
  warmTries = 0
  statusTries = 0
  pendingTries = 0
  manualWarm = false

  constructor(readonly id: number, readonly profile: string, readonly offline = false) {}

  // A picker without a session can join the very same request. Never keep
  // full models, capabilities or prices in the meter cache after it settles.
  readCatalog(fetch: () => Promise<ModelOptionsResult>) {
    return this.catalogRequest ??= fetch().finally(() => {
      this.catalogRequest = undefined
    })
  }

  // Retain only the latest provider set, including across A → B → A. A late
  // completion writes to its detached slot and cannot replace current data.
  acceptCatalog(value: ModelOptionsResult, now: number) {
    const rows = Array.isArray(value?.providers) ? value.providers : []
    const key = JSON.stringify(
      rows
        .filter(Boolean)
        .map((p) => JSON.stringify([
          p.slug, p.authenticated !== false, !!p.is_user_defined, onDemand(p), !!p.usage?.accounts?.length,
        ]))
        .sort(),
    )
    if (this.providerSet !== key) {
      this.providerSet = key
      this.demand = new MeterRead(demandLifetime)
      this.bars = new MeterRead()
      for (const session of this.sessions.values()) session.openRouter = new MeterRead()
    }
    return resetDeadline(rows, now)
  }

  // Keep each login's last reading for a reply that comes back without one.
  recall(rows: ModelOptionProvider[], now: number): SeenRow[] {
    return rows.map((row) => {
      const usage = row.usage
      const sent = (row as SeenRow).seen
      if (!usage && !this.seen.has(row.slug)) return row
      const last = { ...this.seen.get(row.slug) }
      for (const [id, reading] of Object.entries(sent ?? {})) if (!(last[id]?.at >= reading.at)) last[id] = reading
      const kept: Record<string, SeenUsage> = {}
      const recalled: Record<string, SeenUsage> = {}
      const accounts = usage?.accounts?.length ? usage.accounts.filter(Boolean) : undefined
      const logins = accounts?.map((a) => ({ id: a.id, windows: a.windows, empty: a.state === 'unknown' }))
        ?? [{ id: '', windows: usage?.windows, empty: !usage?.last_known && !usage?.unavailable && !onDemand(row) }]
      for (const { id, windows, empty } of logins) {
        if (windows?.length) kept[id] = { windows, at: now, until: now + seenLifetime }
        else if (empty && last[id]) {
          kept[id] = recalled[id] = id ? last[id] : { ...last[id], until: Math.min(last[id].until, now + (row.usage_pending ? pendingGap : seenGap)) }
        }
      }
      this.seen.set(row.slug, kept)
      return Object.keys(recalled).length ? { ...row, seen: recalled } : row
    })
  }

  session(sid: string) {
    let slot = this.sessions.get(sid)
    if (!slot) {
      slot = new SessionReading()
      this.sessions.set(sid, slot)
      for (const key of this.sessions.keys()) {
        if (this.sessions.size <= 8) break
        if (key !== sid) this.sessions.delete(key)
      }
    }
    return slot
  }

  // Several surfaces can observe the same reset while a read is in flight.
  resetAt(at: number) {
    if (at <= this.lastReset) return
    this.lastReset = at
    this.refresh()
  }

  markCatalogFresh() {
    this.catalogFresh = true
  }

  consumeCatalogFresh() {
    const fresh = this.catalogFresh
    this.catalogFresh = false
    return fresh
  }

  refresh(manual = false) {
    this.statusTries = 0
    this.pendingTries = 0
    this.warmTries = 0
    this.manualWarm = manual
    this.catalogFresh = true
    this.status.invalidate()
    this.catalog.invalidate()
    this.bars.invalidate()
    for (const read of this.sessions.values()) {
      read.invalidate()
      read.openRouter.invalidate()
    }
    if (manual || this.demand.expired) this.demand.invalidate()
  }
}

export function usageIdentity(host?: HostInfo) {
  return JSON.stringify([
    host?.gatewayId,
    host?.favoriteAccountDigest,
    host?.account?.provider,
    host?.account?.user,
    usageSource(host),
    !!host?.readOnly,
    !!host?.forcedReadOnly,
    !!host?.deviceReadOnly,
  ])
}

// Owned by one renderer. Never persist catalog entries or reuse a generation
// after sign-out, even if a later login has the same labels and provider IDs.
export class RailUsage {
  private next = 0
  private profiles = new Map<string, ProfileUsage>()
  private offlineProfiles = new Set<string>()
  private obsolete = new WeakSet<object>()
  private unsettled = new Map<string, string>()

  profile(profile: string) {
    let entry = this.profiles.get(profile)
    if (!entry) {
      entry = new ProfileUsage(++this.next, profile, this.offlineProfiles.has(profile))
      this.profiles.set(profile, entry)
    }
    return entry
  }

  setOffline(profile: string, offline: boolean) {
    const had = this.offlineProfiles.has(profile)
    if (offline) this.offlineProfiles.add(profile)
    else this.offlineProfiles.delete(profile)
    return had !== offline
  }

  changed(profile: string) {
    this.profiles.get(profile)?.refresh()
  }

  forget(threads: Record<string, Thread>, profile?: string) {
    if (profile === undefined) {
      this.profiles.clear()
      this.offlineProfiles.clear()
    } else this.profiles.delete(profile)
    // Chat snapshots can outlive a provider login in the store.
    for (const [key, thread] of Object.entries(threads)) {
      if (profile !== undefined && thread.profile !== profile) continue
      if (thread.loading || thread.submitting || thread.running) this.unsettled.set(key, key)
      this.discardGauge(thread)
    }
  }

  // A resume, submit or live reply can deliver a fallback from the previous
  // login after the replacement catalog. Leave fresh catalog reads alone.
  resumed(threads: Record<string, Thread>) {
    if (!this.unsettled.size) return
    for (const [key, assigned] of this.unsettled) {
      // A fresh draft gets its session ID just before the store promotes it.
      const current = threads[key] ? key : assigned
      const thread = threads[current]
      if (thread) this.discardGauge(thread)
      if (!thread || (!thread.loading && !thread.submitting && !thread.running)) {
        this.unsettled.delete(key)
      } else if (thread.sid) {
        if (current !== key) this.unsettled.delete(key)
        this.unsettled.set(current, keyFor(thread.profile, thread.sid))
      }
    }
  }

  private discardGauge(thread: Thread) {
    const gauge = thread.usage?.plan_gauge
    if (gauge && typeof gauge === 'object') this.obsolete.add(gauge)
  }

  valid(gauge: object) {
    return !this.obsolete.has(gauge)
  }
}
