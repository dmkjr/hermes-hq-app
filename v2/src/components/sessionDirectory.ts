import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { get, stableGatewayScope, useHQ, type State } from '../store'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
import type { ProjectInfo, ProjectTreeSession } from '../../vendor/hermes/gateway-contract.generated'
import {
  DIRECTORY_CONCURRENCY,
  collect,
  fetchShared,
  gatewayScope,
  invalidateSessionCache,
  pairKey,
  shallowEqualRecords,
  readCached,
  deleteCached,
  writeCached,
  PROJECTS_SWR_PREFIX,
  clearProjectsSwr,
  currentReadEpoch,
  isCacheEpochValid,
  type CacheDomain,
  type ProfileResults,
} from '../sessionReads'
import { reconcileSideReads, type SessionRow } from '../sessionActions'
import { addProjectUnreads, archivedPage, sessionPage } from '../sessionPage'
import { sessionListMarks } from '../sessionMetadata'
import { useSessionChanges } from '../sessionChanges'
import { keyFor, millis, storedId } from '../shared/identity'
import { owningFolder } from '../shared/projectChats'
import { inOtherApps } from '../shared/chatSource'
import { folderKeys, homeProject, type ProjectHolder, type ProjectRowStatus } from '../shared/sessionProjects'
import { chatOrigin, mergeSession, ordinaryChat, primaryChat } from '../shared/sessionVisibility'
import type { Bot, Ops, Thread } from '../shared/types'

export { clearProjectsSwr, collect, DIRECTORY_CONCURRENCY, invalidateSessionCache, pairKey, stableGatewayScope }

// Singleton IPC invalidation bridge across mounted directory consumers.
let bridgeRefs = 0
let bridgeOff: (() => void) | undefined
let bridgeScope = ''

const PROJECTS_SWR_MAX_AGE_MS = 24 * 60 * 60 * 1000
const PROJECTS_SWR_MAX_SCOPES = 8
export const PROJECT_SNAPSHOT_LIMIT = 10

type ProjectSnapshot = {
  profile: string
  id: string
  updatedAt: number
  openedAt: number
  rows: ProjectTreeSession[]
}

type ProjectsSwrRecord = {
  snapshots?: ProjectSnapshot[]
  updatedAt: number
  profiles: Record<string, { projects: ProjectInfo[]; active_id?: string | null }>
}

function projectRecord(scope: string): ProjectsSwrRecord | undefined {
  if (!scope || typeof localStorage === 'undefined') return undefined
  try {
    const raw = localStorage.getItem(PROJECTS_SWR_PREFIX + scope)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as ProjectsSwrRecord
    if (!parsed || typeof parsed.updatedAt !== 'number' || !parsed.profiles || typeof parsed.profiles !== 'object') {
      localStorage.removeItem(PROJECTS_SWR_PREFIX + scope)
      return undefined
    }
    if (Date.now() - parsed.updatedAt > PROJECTS_SWR_MAX_AGE_MS) {
      localStorage.removeItem(PROJECTS_SWR_PREFIX + scope)
      return undefined
    }
    return parsed
  } catch {
    return undefined
  }
}

export function readProjectsSwr(scope: string) {
  return projectRecord(scope)?.profiles
}

// Store only list metadata alongside the project roster. Its account cleanup,
// expiry and scope limit then apply to both, including after a restart.
export function projectSnapshots(scope: string) {
  return validSnapshots(projectRecord(scope))
}

function validSnapshots(record?: ProjectsSwrRecord) {
  const snapshots = record?.snapshots
  return Array.isArray(snapshots) ? snapshots.filter(s => s && s.updatedAt <= Date.now() && Date.now() - s.updatedAt < PROJECTS_SWR_MAX_AGE_MS &&
    Array.isArray(s.rows) && s.rows.every(row => typeof row?.id === 'string' &&
      (row.title == null || typeof row.title === 'string') && (row.preview == null || typeof row.preview === 'string'))) : []
}

export function saveProjectSnapshot(scope: string, profile: string, id: string, chats: ProjectTreeSession[], opened: boolean) {
  const record = projectRecord(scope)
  if (!record || !Array.isArray(record.profiles[profile]?.projects) ||
      !record.profiles[profile].projects.some(p => p.id === id && !p.archived)) return
  const previous = validSnapshots(record)
  const matches = (s: ProjectSnapshot) => s.profile === profile && s.id === id
  const updatedAt = Date.now()
  const openedAt = opened ? updatedAt : previous.find(matches)?.openedAt ?? 0
  const rows = chats.filter(row => (!row.profile || row.profile === profile) && !row.archived && !row.hidden && ordinaryChat(row))
    .slice(0, 16).map(row => ({
      id: row.id, title: typeof row.title === 'string' ? row.title.slice(0, 160) : undefined,
      preview: typeof row.preview === 'string' ? row.preview.slice(0, 160) : undefined,
      started_at: row.started_at, last_active: row.last_active, message_count: row.message_count, source: row.source,
    }))
  record.snapshots = [{ profile, id, updatedAt, openedAt, rows }, ...previous.filter(s => !matches(s))].slice(0, PROJECT_SNAPSHOT_LIMIT)
  try {
    localStorage.setItem(PROJECTS_SWR_PREFIX + scope, JSON.stringify(record))
  } catch {
    // A full or disabled store must never prevent a live read.
  }
}

export function writeProjectsSwr(
  scope: string,
  profile: string,
  data: { projects: ProjectInfo[]; active_id?: string | null },
  allowedProfiles?: readonly string[],
) {
  if (!scope || typeof localStorage === 'undefined') return
  try {
    const record = projectRecord(scope)
    const existing = record?.profiles ?? {}
    const next: Record<string, { projects: ProjectInfo[]; active_id?: string | null }> = { ...existing }
    if (allowedProfiles) {
      const allowed = new Set(allowedProfiles)
      for (const id of Object.keys(next)) if (!allowed.has(id)) delete next[id]
    }
    // Always overwrite this profile authoritatively (including empty [] when projects were deleted).
    next[profile] = { projects: data.projects, active_id: data.active_id ?? null }
    const snapshots = validSnapshots(record).filter(s => next[s.profile]?.projects?.some(p => p.id === s.id && !p.archived))
    localStorage.setItem(PROJECTS_SWR_PREFIX + scope, JSON.stringify({ updatedAt: Date.now(), profiles: next, snapshots }))
    // Keep stored scopes bounded.
    const keys: { key: string; at: number }[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k?.startsWith(PROJECTS_SWR_PREFIX)) continue
      try {
        const at = (JSON.parse(localStorage.getItem(k) || '{}') as { updatedAt?: number }).updatedAt ?? 0
        keys.push({ key: k, at })
      } catch {
        localStorage.removeItem(k)
      }
    }
    if (keys.length > PROJECTS_SWR_MAX_SCOPES) {
      keys.sort((a, b) => b.at - a.at)
      for (const stale of keys.slice(PROJECTS_SWR_MAX_SCOPES)) localStorage.removeItem(stale.key)
    }
  } catch {
    /* Storage quota or privacy mode: SWR is best-effort only. */
  }
}

function retainCacheBridge(scope: string) {
  if (bridgeScope && bridgeScope !== scope) {
    invalidateSessionCache({ scope: bridgeScope })
  }
  bridgeScope = scope
  bridgeRefs++
  if (!bridgeOff && typeof window !== 'undefined' && window.hq?.listen) {
    bridgeOff = window.hq.listen((event) => {
      if (event.kind === 'usageChanged' && event.accounts) {
        invalidateSessionCache()
        clearProjectsSwr()
      } else if (event.kind === 'connection') {
        // Each Bot connects by itself, often one after another as its list is first read. Nothing kept is older than
        // that connection, so only a lost one drops lists, and only that Bot's.
        if (event.state === 'online') return
        invalidateSessionCache({ scope: bridgeScope, profile: event.profile })
        invalidateSessionCache({ scope: bridgeScope, domain: 'search' })
      } else if (event.kind === 'refresh' && event.jobs) {
        invalidateSessionCache({ scope: bridgeScope, profile: event.profile, domain: 'jobs' })
      } else if (event.kind === 'refresh' && event.projects) {
        invalidateSessionCache({ scope: bridgeScope, profile: event.profile, domain: 'projects' })
        invalidateSessionCache({ scope: bridgeScope, domain: 'search' })
      } else if (event.kind === 'refresh' && !event.rooms && !event.jobs && !event.tasks && !event.projects) {
        invalidateSessionCache({ scope: bridgeScope, profile: event.profile, domain: 'sessions' })
        invalidateSessionCache({ scope: bridgeScope, domain: 'search' })
      }
    })
  }
  return () => {
    bridgeRefs--
    if (bridgeRefs <= 0) {
      bridgeRefs = 0
      bridgeOff?.()
      bridgeOff = undefined
    }
  }
}

export function useGatewayScope() {
  const host = useHQ((s) => s.host)
  const tab = useHQ((s) => s.gatewayTabs?.id)
  const scope = useMemo(() => gatewayScope(host, tab), [host, tab])
  useEffect(() => retainCacheBridge(scope), [scope])
  return scope
}

export function useDirectory() {
  const rawBots = useHQ((s) => s.bots)
  const owner = useGatewayScope()
  const bots = useMemo(() => rawBots.filter((b) => !b.members && !b.hidden), [rawBots])
  const profiles = useMemo(() => bots.map((b) => b.id), [bots])
  const signature = useMemo(() => JSON.stringify([owner, profiles]), [owner, profiles])
  return { bots, profiles, signature, owner }
}

export const PROJECTS_TTL_MS = 60_000
export const SESSIONS_TTL_MS = 8_000
/** Moving between projects reads the same Bot-wide lists. They are kept this long for the next project. */
export const PROJECT_SWITCH_MS = 15_000
export const ARCHIVED_TTL_MS = 30_000

export function fetchProjectsList(scope: string, profile: string, force = false) {
  return fetchShared(
    scope,
    'projects.list:' + profile,
    () => window.hq.rpc(profile, 'projects.list', force ? { refresh: true } : {}),
    // Singleflight-only: renderer SWR paints cached rows instantly and revalidates in background.
    { ttlMs: 0, profile, domain: 'projects', force },
  )
}

export function fetchSessionsPage(
  scope: string,
  profile: string,
  kind: 'stored' | 'live',
  /** `reuseMs` accepts a list read that recently. Without it, only a read under way is shared. */
  options?: { includeRuns?: boolean; force?: boolean; signal?: AbortSignal; reuseMs?: number },
): Promise<Ops['sessions'][1]> {
  const snapshot = get()
  const epoch = currentReadEpoch()
  const includeRuns = !!options?.includeRuns
  const key = kind === 'live' ? 'sessions.live:' + profile : 'sessions.stored:' + profile + ':' + Number(includeRuns)
  const ttlMs = options?.reuseMs ?? 0
  const kept = ttlMs && !options?.force ? readCached(scope, key, { maxAgeMs: ttlMs, profile, domain: 'sessions' }) : undefined
  const reused = !!kept && !kept.stale
  const shared = fetchShared(
    scope,
    key,
    // Do not bind a single caller's AbortSignal to the shared singleflight read.
    // Singleflight-only so fresh panel/Inspector opens always observe new server sessions.
    () =>
      kind === 'live'
        ? window.hq.call('sessions', { profile, scope: 'live' })
        : sessionPage({ profile, scope: 'stored' }, includeRuns),
    { ttlMs, profile, domain: 'sessions', force: options?.force },
  )
  const signal = options?.signal
  return shared.then((value) => {
    signal?.throwIfAborted()
    // A kept list was already reconciled. Its read times may be older than an unread dot added since.
    if (kind === 'stored' && !reused && isCacheEpochValid(scope, epoch, profile, 'sessions')) {
      void reconcileSideReads(profile, scope, value, snapshot, signal).catch(() => {})
    }
    return value
  })
}

export function fetchArchivedSessions(
  scope: string,
  profile: string,
  limit: number,
  options?: { force?: boolean; signal?: AbortSignal },
): Promise<{ rows: SessionRow[]; more: boolean; failed: boolean; readAt: number }> {
  const maxPages = Math.max(1, Math.ceil(limit / 50))
  const key = 'sessions.archived:' + profile + ':' + maxPages
  const shared = fetchShared(
    scope,
    key,
    async () => {
      const rows: SessionRow[] = []
      const readAt = Date.now()
      let cursor: string | undefined,
        failed = false
      try {
        for (let page = 0; page < maxPages; page++) {
          const next = await archivedPage(profile, '', cursor, false)
          rows.push(...next.sessions)
          failed ||= next.partial
          cursor = next.next_cursor || undefined
          if (!cursor) break
        }
      } catch {
        failed = true
      }
      return { rows, more: !!cursor, failed, readAt }
    },
    { ttlMs: ARCHIVED_TTL_MS, profile, domain: 'sessions', force: options?.force },
  )
  const signal = options?.signal
  return shared.then((value) => {
    // The next project tries again instead of keeping a failed read.
    if (value.failed && readCached(scope, key)?.value === value) deleteCached(scope, key)
    signal?.throwIfAborted()
    return value
  })
}

export type ProfileCacheOptions = {
  id: string
  domain?: CacheDomain
  ttlMs?: number
  deferActivity?: boolean
  dirty?: { revision: number; profiles: ReadonlySet<string> }
  retainKey?: string
}

function hydrateProfiles<T>(
  gwScope: string,
  profiles: string[],
  cacheOptions?: ProfileCacheOptions,
): { value: ProfileResults<T>; fresh: Set<string>; epoch: number } | undefined {
  if (!cacheOptions) return undefined
  const epoch = currentReadEpoch()
  const results = new Map<string, T>()
  const fresh = new Set<string>()
  const ttlMs = cacheOptions.ttlMs ?? SESSIONS_TTL_MS
  for (const profile of profiles) {
    const hit = readCached<T>(gwScope, cacheOptions.id + '\0' + profile, {
      maxAgeMs: ttlMs,
      profile,
      domain: cacheOptions.domain,
    })
    if (hit) {
      results.set(profile, hit.value)
      if (!hit.stale) fresh.add(profile)
    }
  }
  return results.size ? { value: { results, failures: [] }, fresh, epoch } : undefined
}

export function mergeProfilePage<T>(
  old:
    | {
        gwScope: string
        retainKey?: string
        owner: unknown
        value: ProfileResults<T>
        retainedIds?: ReadonlySet<string>
      }
    | undefined,
  next: {
    gwScope: string
    retainKey?: string
    owner: unknown
    profiles: string[]
    targetSet: ReadonlySet<string>
    value: ProfileResults<T>
    done: boolean
  },
): { value: ProfileResults<T>; retainedIds: ReadonlySet<string> } {
  const canMergeSameOwner = old?.owner === next.owner
  const canRetainPrior =
    !canMergeSameOwner &&
    next.retainKey !== undefined &&
    old?.gwScope === next.gwScope &&
    old?.retainKey === next.retainKey
  if (!canMergeSameOwner && !canRetainPrior) {
    return { value: next.value, retainedIds: new Set() }
  }
  const results = new Map(old!.value.results)
  const failureSet = new Set(old!.value.failures)
  const retainedIds = new Set(
    canMergeSameOwner ? (old!.retainedIds ?? []) : old!.value.results.keys(),
  )
  // Keep untouched profiles when running a partial (stale-only, dirty-only, or retained) pass.
  if (next.done) {
    const allowed = new Set(next.profiles)
    for (const id of results.keys()) if (!allowed.has(id)) results.delete(id)
    for (const id of failureSet) if (!allowed.has(id)) failureSet.delete(id)
    for (const id of retainedIds) if (!allowed.has(id)) retainedIds.delete(id)
  }
  for (const id of next.targetSet) {
    if (next.value.failures.includes(id)) {
      results.delete(id)
      failureSet.add(id)
      retainedIds.delete(id)
    } else if (next.value.results.has(id)) {
      results.set(id, next.value.results.get(id)!)
      failureSet.delete(id)
      retainedIds.delete(id)
    }
  }
  return { value: { results, failures: [...failureSet] }, retainedIds }
}

export function dirtyRefreshTargets(
  profiles: string[],
  dirtyProfiles: ReadonlySet<string>,
  outstanding: ReadonlySet<string>,
) {
  return profiles.filter((p) => dirtyProfiles.has(p) || outstanding.has(p))
}

const emptyRetained: ReadonlySet<string> = new Set()

// Keep matching rows mounted through refreshes. Each profile replaces its
// own rows, never the remaining profiles' still-valid pages. When cacheOptions
// is provided, hydrate synchronously from the gateway-scoped SWR cache and
// revalidate only stale/missing (or explicitly dirty/forced) profiles.
export function useProfileResults<T>(
  profiles: string[],
  request: (profile: string, signal: AbortSignal, force: boolean) => Promise<T>,
  scope: unknown[],
  refresh: unknown[],
  enabled = true,
  cacheOptions?: ProfileCacheOptions,
) {
  const gwScope = useGatewayScope()
  const key = JSON.stringify([gwScope, ...scope])
  const owner = useMemo(() => ({ key }), [key])
  const [tick, retry] = useState(0)
  const forceRef = useRef(false)
  const pendingForceRef = useRef<{ owner?: typeof owner; ids: Set<string> }>({ ids: new Set() })
  const lastState = useRef<{ owner?: typeof owner; refreshKey?: string; dirtyRev?: number }>({})
  const outstandingRef = useRef<{ owner?: typeof owner; ids: Set<string> }>({ ids: new Set() })
  const queuedDirtyRef = useRef<{ owner?: typeof owner; profiles: Set<string> }>({ profiles: new Set() })
  const deferredRunRef = useRef<Set<string> | undefined>(undefined)
  const seenDirtyRef = useRef<{ owner?: typeof owner; rev?: number; appliedRev: number }>({ appliedRev: 0 })
  const refreshKey = JSON.stringify(refresh)
  const dirtyInfo = cacheOptions?.dirty
  const deferActivity = !!cacheOptions?.deferActivity
  if (seenDirtyRef.current.owner !== owner) {
    queuedDirtyRef.current = { owner, profiles: new Set() }
    deferredRunRef.current = undefined
    seenDirtyRef.current = { owner, rev: dirtyInfo?.revision, appliedRev: dirtyInfo?.revision ?? 0 }
  } else if (dirtyInfo && dirtyInfo.revision !== seenDirtyRef.current.rev) {
    seenDirtyRef.current.rev = dirtyInfo.revision
    const relevant = profiles.filter((p) => dirtyInfo.profiles.has(p))
    if (relevant.length > 0) {
      const inFlight = outstandingRef.current.owner === owner && outstandingRef.current.ids.size > 0
      // While hidden or while a read is in flight, batch dirty profiles for one follow-up pass.
      if (deferActivity && (!enabled || inFlight)) {
        for (const p of relevant) queuedDirtyRef.current.profiles.add(p)
      } else {
        seenDirtyRef.current.appliedRev = dirtyInfo.revision
      }
    }
  }
  const appliedDirtyRev = seenDirtyRef.current.appliedRev
  const stamp = JSON.stringify([refreshKey, appliedDirtyRev, tick, enabled])
  const generation = useMemo(() => ({ owner, stamp }), [owner, stamp])
  const cacheId = cacheOptions?.id
  const cacheDomain = cacheOptions?.domain
  const cacheTtl = cacheOptions?.ttlMs
  const hydrated = useMemo(
    () => (enabled && cacheOptions ? hydrateProfiles<T>(gwScope, profiles, cacheOptions) : undefined),
    [enabled, owner, cacheId, cacheDomain, cacheTtl],
  )
  const validHydrated =
    hydrated &&
    isCacheEpochValid(gwScope, hydrated.epoch, undefined, cacheDomain) &&
    Array.from(hydrated.value.results.keys()).every((profile) =>
      isCacheEpochValid(gwScope, hydrated.epoch, profile, cacheDomain),
    )
      ? hydrated
      : undefined
  const [page, setPage] = useState<{
    gwScope: string
    retainKey?: string
    owner: typeof owner
    generation: typeof generation
    value: ProfileResults<T>
    retainedIds: ReadonlySet<string>
    done: boolean
  }>(() =>
    validHydrated
      ? {
          gwScope,
          retainKey: cacheOptions?.retainKey,
          owner,
          generation,
          value: validHydrated.value,
          retainedIds: emptyRetained,
          done: validHydrated.fresh.size === profiles.length,
        }
      : (undefined as never),
  )
  useLayoutEffect(() => {
    if (!enabled) return
    const forced = forceRef.current
    forceRef.current = false
    const deferredProfiles = deferredRunRef.current
    deferredRunRef.current = undefined
    const prev = lastState.current
    const sameOwner = prev.owner === owner
    const refreshChanged = sameOwner && prev.refreshKey !== refreshKey
    const dirtyRevChanged =
      sameOwner &&
      !refreshChanged &&
      dirtyInfo !== undefined &&
      appliedDirtyRev !== prev.dirtyRev &&
      dirtyInfo.profiles.size > 0
    const onlyDirtyChanged = dirtyRevChanged && !deferredProfiles?.size
    lastState.current = { owner, refreshKey, dirtyRev: appliedDirtyRev }

    let targets = profiles
    let forceSet: ReadonlySet<string> | undefined
    if (!sameOwner) {
      pendingForceRef.current = { owner, ids: new Set() }
    }
    if (forced) {
      queuedDirtyRef.current.profiles.clear()
      pendingForceRef.current = { owner, ids: new Set(targets) }
      forceSet = new Set(targets)
    } else if (cacheOptions) {
      if (!sameOwner) {
        queuedDirtyRef.current = { owner, profiles: new Set() }
        // True SWR: paint cached rows immediately on mount, then revalidate in background.
        const snap = hydrateProfiles<T>(gwScope, profiles, cacheOptions)
        if (snap) {
          setPage({
            gwScope,
            retainKey: cacheOptions.retainKey,
            owner,
            generation,
            value: snap.value,
            retainedIds: emptyRetained,
            done: profiles.length === 0,
          })
        }
      } else if (deferredProfiles?.size) {
        const combined = new Set<string>(deferredProfiles)
        if (dirtyRevChanged && dirtyInfo) {
          for (const p of dirtyInfo.profiles) combined.add(p)
        }
        const dirtyInScope = new Set(profiles.filter((p) => combined.has(p)))
        if (!dirtyInScope.size) return
        const pendingIds = outstandingRef.current.owner === owner ? outstandingRef.current.ids : emptyRetained
        const dirtyTargets = dirtyRefreshTargets(profiles, dirtyInScope, pendingIds)
        if (!dirtyTargets.length) return
        targets = dirtyTargets
        forceSet = new Set([
          ...dirtyInScope,
          ...(pendingForceRef.current.owner === owner ? pendingForceRef.current.ids : []),
        ])
      } else if (onlyDirtyChanged) {
        const dirtyInScope = new Set(profiles.filter((p) => dirtyInfo!.profiles.has(p)))
        if (!dirtyInScope.size) return
        const pendingIds = outstandingRef.current.owner === owner ? outstandingRef.current.ids : emptyRetained
        const dirtyTargets = dirtyRefreshTargets(profiles, dirtyInScope, pendingIds)
        if (!dirtyTargets.length) return
        targets = dirtyTargets
        // Force ONLY actually dirty profiles (plus any unfinished forced reload); unfinished outstanding profiles keep singleflight.
        forceSet = new Set([
          ...dirtyInScope,
          ...(pendingForceRef.current.owner === owner ? pendingForceRef.current.ids : []),
        ])
      } else if (!refreshChanged) {
        const queuedHidden =
          deferActivity && queuedDirtyRef.current.owner === owner && queuedDirtyRef.current.profiles.size > 0
            ? new Set(queuedDirtyRef.current.profiles)
            : undefined
        queuedDirtyRef.current.profiles.clear()
        if (queuedHidden) {
          // Returning from hidden with accumulated activity: refresh every changed bot
          // plus any interrupted unfinished read without re-fetching untouched bots.
          const dirtyInScope = new Set(profiles.filter((p) => queuedHidden.has(p)))
          const pendingIds = outstandingRef.current.owner === owner ? outstandingRef.current.ids : emptyRetained
          const dirtyTargets = dirtyRefreshTargets(profiles, dirtyInScope, pendingIds)
          if (!dirtyTargets.length) return
          targets = dirtyTargets
          forceSet = new Set([
            ...dirtyInScope,
            ...(pendingForceRef.current.owner === owner ? pendingForceRef.current.ids : []),
          ])
        } else {
          // Re-enabled (e.g. tab became visible again): keep cached rows painted and revalidate.
          // Preserve any unfinished forced reload profiles so switching tabs mid-refresh still refreshes them.
          if (pendingForceRef.current.owner === owner && pendingForceRef.current.ids.size > 0) {
            forceSet = new Set(pendingForceRef.current.ids)
          }
          const snap = hydrateProfiles<T>(gwScope, profiles, cacheOptions)
          if (snap) {
            setPage((old) =>
              old?.owner === owner && old.generation === generation
                ? old
                : {
                    gwScope,
                    retainKey: cacheOptions.retainKey,
                    owner,
                    generation,
                    value: snap.value,
                    retainedIds: emptyRetained,
                    done: profiles.length === 0,
                  },
            )
          }
        }
      } else {
        queuedDirtyRef.current.profiles.clear()
        pendingForceRef.current = { owner, ids: new Set(targets) }
        forceSet = new Set(targets)
      }
    }

    if (cacheOptions && forceSet?.size) {
      for (const id of forceSet) deleteCached(gwScope, cacheOptions.id + '\0' + id)
    }

    const controller = new AbortController()
    const { signal } = controller
    const startedEpoch = currentReadEpoch()
    const targetSet = new Set(targets)
    const activeIds =
      outstandingRef.current.owner === owner ? new Set(outstandingRef.current.ids) : new Set<string>()
    for (const id of targetSet) activeIds.add(id)
    outstandingRef.current = { owner, ids: activeIds }
    void collect(
      targets,
      async (id) => {
        try {
          const data = await request(id, signal, !!forceSet?.has(id))
          if (!signal.aborted && pendingForceRef.current.owner === owner) {
            pendingForceRef.current.ids.delete(id)
          }
          if (cacheOptions && !signal.aborted) {
            writeCached(gwScope, cacheOptions.id + '\0' + id, data, {
              profile: id,
              domain: cacheOptions.domain,
              startedEpoch,
            })
          }
          return data
        } catch (err) {
          if (cacheOptions && !signal.aborted) {
            deleteCached(gwScope, cacheOptions.id + '\0' + id)
          }
          throw err
        }
      },
      signal,
      (value, done) => {
        if (!signal.aborted && outstandingRef.current.owner === owner) {
          for (const id of value.results.keys()) outstandingRef.current.ids.delete(id)
          for (const id of value.failures) outstandingRef.current.ids.delete(id)
        }
        setPage((old) => {
          const merged = mergeProfilePage(old, {
            gwScope,
            retainKey: cacheOptions?.retainKey,
            owner,
            profiles,
            targetSet,
            value,
            done,
          })
          return {
            gwScope,
            retainKey: cacheOptions?.retainKey,
            owner,
            generation,
            value: merged.value,
            retainedIds: merged.retainedIds,
            done,
          }
        })
        if (done && !signal.aborted && queuedDirtyRef.current.owner === owner && queuedDirtyRef.current.profiles.size > 0) {
          deferredRunRef.current = new Set(queuedDirtyRef.current.profiles)
          queuedDirtyRef.current.profiles.clear()
          retry((n) => n + 1)
        }
      },
      { concurrency: DIRECTORY_CONCURRENCY, prioritize: get().active },
    )
    return () => controller.abort()
  }, [generation])
  const reload = useCallback(() => {
    forceRef.current = true
    queuedDirtyRef.current.profiles.clear()
    deferredRunRef.current = undefined
    retry((n) => n + 1)
  }, [])
  const sameOwner = page?.owner === owner
  const retained =
    !sameOwner &&
    !validHydrated &&
    cacheOptions?.retainKey !== undefined &&
    page?.gwScope === gwScope &&
    page?.retainKey === cacheOptions.retainKey &&
    !!page.value
  const value = sameOwner ? page.value : validHydrated?.value ?? (retained ? page.value : undefined)
  const retainedProfiles: ReadonlySet<string> = retained
    ? new Set(page.value.results.keys())
    : sameOwner && page.retainedIds.size
      ? page.retainedIds
      : emptyRetained
  const pending = enabled && (page?.generation !== generation || !page.done)
  return { value, pending, loading: pending && !value, retained: retained || retainedProfiles.size > 0, retainedProfiles, reload }
}

// The project RPC often finishes well before history and unread checks. Its
// rows are for display only, never cache or persist them as a completed page.
export function useProjectPreview(signature: string, key: string, holders: string) {
  const owner = useMemo(() => ({}), [signature, key, holders])
  type Rows = import('../../vendor/hermes/gateway-contract.generated').ProjectTreeSession[]
  const [preview, setPreview] = useState<{ owner: object; rows: Map<string, Rows> }>()
  const publish = useCallback((profile: string, rows: Rows, signal: AbortSignal) => {
    if (signal.aborted || !rows.length) return
    setPreview(old => {
      if (signal.aborted) return old
      const next = new Map(old?.owner === owner ? old.rows : undefined)
      next.set(profile, rows)
      return { owner, rows: next }
    })
  }, [owner])
  return { publish, rows: preview?.owner === owner ? preview.rows : undefined }
}

export function projectBotChoice(saved: string, ids: Set<string>, profile: string) {
  if (saved) return ids.has(saved) ? saved : 'ask'
  return ids.size === 1 ? profile : 'ask'
}

// Like Chats, merge the two pickers before excluding scheduled runs. A
// shared folder can contain work by a Bot without its own project record.
async function projectSessions(gwScope: string, profile: string, signal: AbortSignal, force: boolean) {
  const [stored, live] = await Promise.all([
    fetchSessionsPage(gwScope, profile, 'stored', { force, signal }).catch(() => undefined),
    fetchSessionsPage(gwScope, profile, 'live', { force }).catch(() => undefined),
  ])
  signal.throwIfAborted()
  const rows = new Map<string, SessionRow>()
  for (const page of [stored, live]) {
    for (const row of page?.sessions ?? []) {
      const sid = storedId(row)
      if (sid) rows.set(sid, mergeSession(rows.get(sid), row))
    }
  }
  if (!stored || stored.next_cursor || [...rows.values()].some(row => row.unread == null))
    await addProjectUnreads(profile, rows, signal)
  return { rows: [...rows].filter(([, row]) => ordinaryChat(row)), more: !!stored?.next_cursor, complete: !!stored && !!live }
}

// The overview includes IDs beyond the previews, even for projects without
// a folder. Never fetch a page of conversations for every project.
export async function projectOwners(profile: string, ids: ReadonlySet<string>, force = false) {
  const tree = await window.hq.rpc(profile, 'projects.tree', {
    preview_limit: 1,
    include_discovered: false,
    ...(force ? { refresh: true } : {}),
  })
  const owners = new Map<string, string>()
  for (const project of tree.projects) {
    if (project.isAuto || project.isNoProject) continue
    for (const id of project.sessionIds ?? []) if (ids.has(id)) owners.set(id, project.id)
  }
  return owners
}

function cardRunning(cards: ReadonlySet<string> | undefined, sid: string, row?: SessionRow, thread?: Thread) {
  return cards && [sid, row?.id, row?.session_id, thread?.storedId, thread?.requested].some(id => id && cards.has(id))
}

export function useProfileActivity(profiles: string[], signature: string, enabled = true) {
  const [state, setState] = useState<{ revision: number; profiles: ReadonlySet<string> }>(() => ({
    revision: 0,
    profiles: new Set(),
  }))
  const profileSet = useMemo(() => new Set(profiles), [signature])
  useEffect(() => {
    if (!enabled) return
    let timer: number | undefined
    const pending = new Set<string>()
    const flush = () => {
      timer = undefined
      if (windowHidden() || !pending.size) return
      const dirty = new Set(pending)
      pending.clear()
      setState((old) => ({ revision: old.revision + 1, profiles: dirty }))
    }
    const schedule = () => {
      if (windowHidden() || timer !== undefined || !pending.size) return
      timer = window.setTimeout(flush, 1500)
    }
    const off = window.hq.listen(event => {
      const changed =
        event.kind === 'refresh' &&
        !event.rooms &&
        !event.jobs &&
        !event.tasks &&
        !event.projects
      const turn = event.kind === 'chat' && ['message.start', 'message.complete', 'turn.interrupted', 'error'].includes(event.type)
      if ((!changed && !turn) || !profileSet.has(event.profile)) return
      pending.add(event.profile)
      schedule()
    })
    const onVisible = () => {
      if (!windowHidden() && pending.size) {
        window.clearTimeout(timer)
        flush()
      }
    }
    onVisibilityChange(onVisible)
    return () => {
      off()
      offVisibilityChange(onVisible)
      window.clearTimeout(timer)
    }
  }, [signature, enabled, profileSet])
  return state
}

// A picker row can outlive the turn it reported, including turns in other windows.
export function useSessionActivity(profiles: string[], signature: string, enabled = true) {
  return useProfileActivity(profiles, signature, enabled).revision
}

export function useProjectStatus(
  bots: Bot[], signature: string, projects: Map<string, ProjectHolder[]>,
  threads: Record<string, Thread>, needs: Set<string>, enabled: boolean,
  // The project page leaves out each Bot's main chat, so the count does too.
  withoutMain = false,
) {
  const gwScope = useGatewayScope()
  const { version, pending, localRevision } = useSessionChanges()
  const sideUnread = useHQ(s => s.sideUnread)
  const membership = useHQ(s => s.prefs.projectMembership)
  const profiles = useMemo(() => bots.map(bot => bot.id), [bots])
  const profileSet = useMemo(() => new Set(profiles), [profiles])
  const activity = useProfileActivity(profiles, signature, enabled)
  const loadProjectSessions = useCallback(
    (profile: string, signal: AbortSignal, force: boolean) => projectSessions(gwScope, profile, signal, force),
    [gwScope],
  )
  const page = useProfileResults(
    profiles,
    loadProjectSessions,
    [signature],
    [version],
    enabled,
    { id: 'working.sessions', domain: 'sessions', ttlMs: SESSIONS_TTL_MS, dirty: activity, deferActivity: true },
  )
  // Mac builds with the Cards shelf also count work attached to an idle
  // chat. Read its existing index so a card change needs no picker refresh.
  const cards = useHQ((s: State & { chatCards?: { running: ReadonlySet<string> } }) => s.chatCards?.running)
  const projectIndex = useMemo(() => {
    const byId = new Map<string, string>()
    const registered = new Set<string>()
    for (const [root, holders] of projects) {
      for (const { profile, item } of holders) {
        byId.set(pairKey(profile, item.id), root)
        registered.add(profile)
      }
    }
    return { folders: folderKeys(projects), byId, registered }
  }, [projects])
  const pendingSet = useMemo(() => new Set(pending.map((p) => pairKey(p.profile, p.sid))), [pending])
  const { candidates, unresolved } = useMemo(() => {
    const candidates: { profile: string; sid: string; key: string; row?: SessionRow; working: boolean; unread: boolean; waiting: boolean; listed: boolean }[] = []
    const unresolved = new Map<string, string[]>()
    const listed = new Set<string>()
    const marksCache = new Map<string, ReturnType<typeof sessionListMarks>>()
    function add(profile: string, sid: string, key: string, row?: SessionRow, main = false) {
      const thread = threads[key]
      if (thread?.archived || thread?.branch ||
          (thread && !ordinaryChat(chatOrigin(thread)))) return
      let marks = marksCache.get(profile)
      if (!marks) {
        marks = sessionListMarks(profile)
        marksCache.set(profile, marks)
      }
      const saved = marks[sid]
      if (saved?.archived || !ordinaryChat(saved ?? {}) || pendingSet.has(pairKey(profile, sid))) return
      const working = !thread?.prompts.length && !needs.has(key) &&
        !!(row?.running || thread?.running || cardRunning(cards, sid, row, thread))
      const unread = key !== keyFor(profile) &&
        !!(sideUnread.get(profile)?.has(sid) || thread?.unread || (row?.unread ?? saved?.unread))
      const hidden = main && withoutMain
      const waiting = !hidden && (needs.has(key) || !!thread?.prompts.length)
      const listed = !!row && !hidden
      if (!working && !unread && !waiting && !listed) return
      candidates.push({ profile, sid, key, row, working, unread, waiting, listed })
      // A quiet chat is placed by its folder alone. Only news is worth a read.
      if (!working && !unread && !waiting) return
      // A Bot without a project can still match a shared folder by path.
      if (row?.project_id || thread?.projectId || !projectIndex.registered.has(profile)) return
      const ids = unresolved.get(profile) ?? []
      ids.push(sid)
      if (row && row.id !== sid) ids.push(row.id)
      unresolved.set(profile, ids)
    }
    if (enabled) {
      for (const bot of bots) {
        const profile = bot.id
        for (const [sid, row] of page.value?.results.get(profile)?.rows ?? []) {
          const main = primaryChat(row, bot.session, threads[keyFor(profile)]?.sid)
          const key = keyFor(profile, main ? undefined : sid)
          listed.add(key)
          add(profile, sid, key, row, main)
        }
      }
      for (const [key, thread] of Object.entries(threads)) {
        if (thread.sid && profileSet.has(thread.profile) && !listed.has(key))
          add(thread.profile, thread.sid, key, undefined, key === keyFor(thread.profile))
      }
      for (const ids of unresolved.values()) ids.sort()
    }
    return { candidates, unresolved }
  }, [enabled, projectIndex, threads, needs, pendingSet, bots, page.value, cards, profileSet, sideUnread, localRevision, withoutMain])
  const unresolvedProfiles = useMemo(() => [...unresolved.keys()], [unresolved])
  const prevUnresolved = useRef<{
    sig: string
    snapshotSig: string
    byProfile: Map<string, string>
    revision: number
    result: { revision: number; profiles: ReadonlySet<string> }
  }>({
    sig: '',
    snapshotSig: '',
    byProfile: new Map(),
    revision: 0,
    result: { revision: 0, profiles: emptyRetained },
  })
  const ownersDirty = useMemo(() => {
    const tracker = prevUnresolved.current
    if (!enabled) return tracker.result
    const nextByProfile = new Map<string, string>()
    for (const [profile, ids] of unresolved) nextByProfile.set(profile, ids.join('\0'))
    const snapshotSig = JSON.stringify([...nextByProfile.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    if (tracker.sig === signature && tracker.snapshotSig === snapshotSig) return tracker.result
    if (tracker.sig !== signature) {
      tracker.sig = signature
      tracker.snapshotSig = snapshotSig
      tracker.byProfile = nextByProfile
      tracker.revision = 0
      tracker.result = { revision: 0, profiles: emptyRetained }
      return tracker.result
    }
    const changed = new Set<string>()
    for (const [profile, nextSig] of nextByProfile) {
      if (tracker.byProfile.get(profile) !== nextSig) changed.add(profile)
    }
    tracker.byProfile = nextByProfile
    tracker.snapshotSig = snapshotSig
    if (changed.size) {
      tracker.revision++
      tracker.result = { revision: tracker.revision, profiles: changed }
    }
    return tracker.result
  }, [enabled, signature, unresolved])
  const owners = useProfileResults(
    unresolvedProfiles,
    (profile, _signal, force) => {
      // Profiles stream in separately. Reuse a Bot's lookup while other
      // Bots arrive, but refresh when its own active sessions change.
      const ids = unresolved.get(profile)
      if (!ids?.length) return Promise.resolve(new Map<string, string>())
      return fetchShared(
        gwScope,
        JSON.stringify(['working.owners', profile, ids, version]),
        () => projectOwners(profile, new Set(ids), force),
        // A new chat may join its project a moment later.
        { profile, domain: 'projects', ttlMs: 15_000, force },
      )
    },
    [signature],
    [version],
    enabled && !!unresolved.size,
    { id: 'working.owners', domain: 'projects', ttlMs: PROJECTS_TTL_MS, dirty: ownersDirty, deferActivity: true },
  )
  const previous = useRef<ReadonlyMap<string, ProjectRowStatus>>(new Map())
  const status = useMemo(() => {
    const status = new Map<string, ProjectRowStatus>()
    const results = page.value?.results
    const complete = !!results && profiles.every(profile => results.get(profile)?.complete && !results.get(profile)!.more)
    for (const root of [...projects.keys(), homeProject]) status.set(root, { waiting: false, working: 0, unread: 0, count: 0, time: 0, more: false, complete })
    const { byId, folders } = projectIndex
    const roots = [...folders.keys()]
    const owned = new Map<string, string | undefined>()
    const byFolder = (cwd: string) => {
      if (!owned.has(cwd)) owned.set(cwd, folders.get(owningFolder(cwd, roots) ?? ''))
      return owned.get(cwd)
    }
    for (const { profile, sid, key, row, working, unread, waiting, listed } of candidates) {
      const thread = threads[key]
      const ids = owners.value?.results.get(profile)
      const projectId = row?.project_id || ids?.get(sid) || (row && ids?.get(row.id)) || thread?.projectId
      const cwd = thread?.cwd || row?.cwd || row?.workspace
      const known = membership?.[JSON.stringify([profile, sid])]
      const root = (projectId && byId.get(pairKey(profile, projectId))) || (cwd && byFolder(cwd)) ||
        ((!cwd || known?.startsWith('id:')) && known)
      // Home counts what no project has, without the other apps, which have a page of their own.
      // A chat whose project is still being looked up is nobody's yet.
      const asked = !root && !!unresolved.get(profile)?.includes(sid) && !ids
      const item = root ? status.get(root) : row && !asked && !inOtherApps(row) ? status.get(homeProject) : undefined
      if (!item) continue
      if (working) item.working++
      if (unread) item.unread++
      if (waiting) item.waiting = true
      if (!listed) continue
      item.count++
      item.more ||= !!results?.get(profile)?.more
      item.time = Math.max(item.time, millis(row!.last_active_at ?? row!.started_at) || 0)
    }
    // An unchanged row keeps its value, so only a row with news draws again.
    for (const [root, item] of status) {
      const old = previous.current.get(root)
      if (old && shallowEqualRecords(old, item)) status.set(root, old)
    }
    return previous.current = status
  }, [projects, projectIndex, profiles, threads, candidates, unresolved, owners.value, membership, page.value])
  // Every Bot has answered or failed, so the order can settle.
  const ready = !!page.value && profiles.every(profile => page.value!.results.has(profile) || page.value!.failures.includes(profile))
  return { status, ready, reload: owners.reload }
}
