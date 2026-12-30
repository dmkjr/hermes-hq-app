import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { get, stableGatewayScope, useHQ, type State } from '../store'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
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
  currentReadEpoch,
  isCacheEpochValid,
  type CacheDomain,
  type ProfileResults,
} from '../sessionReads'
import { reconcileSideReads, type SessionRow } from '../sessionActions'
import { addProjectUnreads, sessionPage } from '../sessionPage'
import { sessionListMarks } from '../sessionMetadata'
import { useSessionChanges } from '../sessionChanges'
import { keyFor, millis, storedId } from '../shared/identity'
import { owningFolder } from '../shared/projectChats'
import { inOtherApps } from '../shared/chatSource'
import { folderKeys, homeProject, type ProjectHolder, type ProjectRowStatus } from '../shared/sessionProjects'
import { chatOrigin, mergeSession, ordinaryChat, primaryChat } from '../shared/sessionVisibility'
import type { Bot, Ops, Thread } from '../shared/types'

export { collect, DIRECTORY_CONCURRENCY, invalidateSessionCache, pairKey, stableGatewayScope }

// Singleton IPC invalidation bridge across mounted directory consumers.
let bridgeRefs = 0
let bridgeOff: (() => void) | undefined
let bridgeScope = ''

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
      } else if (event.kind === 'connection') {
        // Each Bot connects by itself, often one after another as its list is first read. Nothing kept is older than
        // that connection, so only a lost one drops lists, and only that Bot's.
        if (event.state === 'online') return
        invalidateSessionCache({ scope: bridgeScope, profile: event.profile })
        invalidateSessionCache({ scope: bridgeScope, domain: 'search' })
      } else if (event.kind === 'refresh' && event.jobs) {
        invalidateSessionCache({ scope: bridgeScope, profile: event.profile, domain: 'jobs' })
      } else if (event.kind === 'refresh' && event.projects) {
        invalidateSessionCache({ scope: bridgeScope, domain: 'projects' })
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

export function fetchProjectsList(scope: string, profile: string, force = false) {
  return fetchShared(
    scope,
    'projects.list:' + profile,
    () => window.hq.rpc(profile, 'projects.list', {}),
    // Singleflight-only: renderer SWR paints cached rows instantly and revalidates in background.
    { ttlMs: 0, profile, domain: 'projects', force },
  )
}

export function fetchSessionsPage(
  scope: string,
  profile: string,
  kind: 'stored' | 'live',
  options?: { includeRuns?: boolean; force?: boolean; signal?: AbortSignal },
): Promise<Ops['sessions'][1]> {
  const snapshot = get()
  const epoch = currentReadEpoch()
  const includeRuns = !!options?.includeRuns
  const key = kind === 'live' ? 'sessions.live:' + profile : 'sessions.stored:' + profile + ':' + Number(includeRuns)
  const shared = fetchShared(
    scope,
    key,
    // Do not bind a single caller's AbortSignal to the shared singleflight read.
    // Singleflight-only so fresh panel/Inspector opens always observe new server sessions.
    () =>
      kind === 'live'
        ? window.hq.call('sessions', { profile, scope: 'live' })
        : sessionPage({ profile, scope: 'stored' }, includeRuns),
    { ttlMs: 0, profile, domain: 'sessions', force: options?.force },
  )
  const signal = options?.signal
  return shared.then(async (value) => {
    signal?.throwIfAborted()
    if (kind === 'stored' && isCacheEpochValid(scope, epoch, profile, 'sessions'))
      await reconcileSideReads(profile, scope, value, snapshot, signal)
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
  const lastState = useRef<{ owner?: typeof owner; refreshKey?: string; dirtyRev?: number }>({})
  const outstandingRef = useRef<{ owner?: typeof owner; ids: Set<string> }>({ ids: new Set() })
  const refreshKey = JSON.stringify(refresh)
  const activity = cacheOptions?.dirty
  const [batch, setBatch] = useState({ owner, activity })
  const queued = useMemo(() => new Set<string>(), [owner])
  const dirtyInfo = cacheOptions?.deferActivity && batch.owner === owner ? batch.activity : activity
  const dirtyRev = dirtyInfo?.revision
  const stamp = JSON.stringify([refreshKey, dirtyRev, tick, enabled])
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
  // A busy project may receive activity faster than its history can load. Finish
  // the current page, then revalidate the union of bots changed during the read.
  // Scope changes and explicit reloads still supersede the read immediately.
  useLayoutEffect(() => {
    if (!cacheOptions?.deferActivity) return
    if (batch.owner !== owner) {
      queued.clear()
      setBatch({ owner, activity })
      return
    }
    if (!activity || activity.revision === dirtyRev) return
    for (const id of activity.profiles) queued.add(id)
    // Hiding aborts the read, so it cannot publish a final page. Carry all
    // changes into the next visible pass, including earlier hidden revisions.
    if (enabled && (page?.generation !== generation || !page.done)) return
    if (batch.activity && batch.activity.revision !== lastState.current.dirtyRev) {
      for (const id of batch.activity.profiles) queued.add(id)
    }
    setBatch({ owner, activity: { revision: activity.revision, profiles: new Set(queued) } })
    queued.clear()
  }, [owner, enabled, generation, page, activity?.revision, cacheOptions?.deferActivity])
  useLayoutEffect(() => {
    if (!enabled) return
    const forced = forceRef.current
    forceRef.current = false
    const prev = lastState.current
    const sameOwner = prev.owner === owner
    const refreshChanged = sameOwner && prev.refreshKey !== refreshKey
    const onlyDirtyChanged =
      sameOwner &&
      !refreshChanged &&
      dirtyInfo !== undefined &&
      dirtyInfo.revision !== prev.dirtyRev &&
      dirtyInfo.profiles.size > 0
    lastState.current = { owner, refreshKey, dirtyRev: dirtyInfo?.revision }

    let targets = profiles
    let forceRequest = forced
    if (cacheOptions && !forced) {
      if (!sameOwner) {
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
      } else if (onlyDirtyChanged) {
        const pendingIds = outstandingRef.current.owner === owner ? outstandingRef.current.ids : emptyRetained
        const dirtyTargets = dirtyRefreshTargets(profiles, dirtyInfo!.profiles, pendingIds)
        if (dirtyTargets.length) {
          targets = dirtyTargets
          forceRequest = true
        }
      } else if (!refreshChanged) {
        // Re-enabled (e.g. tab became visible again): keep cached rows painted and revalidate.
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
      } else {
        forceRequest = true
      }
    }

    if (cacheOptions && forceRequest) {
      for (const id of targets) deleteCached(gwScope, cacheOptions.id + '\0' + id)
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
          const data = await request(id, signal, forceRequest)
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
      },
      { concurrency: DIRECTORY_CONCURRENCY, prioritize: get().active },
    )
    return () => controller.abort()
  }, [generation])
  const reload = useCallback(() => {
    forceRef.current = true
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
export async function projectOwners(profile: string, ids: ReadonlySet<string>) {
  const tree = await window.hq.rpc(profile, 'projects.tree', { preview_limit: 1, include_discovered: false })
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
      if (!pending.size || windowHidden()) return
      const dirty = new Set(pending)
      pending.clear()
      setState((old) => ({ revision: old.revision + 1, profiles: dirty }))
    }
    const onVisible = () => {
      if (!windowHidden() && pending.size) {
        window.clearTimeout(timer)
        timer = undefined
        flush()
      }
    }
    const off = window.hq.listen(event => {
      const changed = event.kind === 'refresh' && !event.rooms && !event.jobs && !event.tasks && !event.projects
      const turn = event.kind === 'chat' && ['message.start', 'message.complete', 'turn.interrupted', 'error'].includes(event.type)
      if ((!changed && !turn) || !profileSet.has(event.profile)) return
      pending.add(event.profile)
      if (windowHidden() || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        flush()
      }, 1500)
    })
    onVisibilityChange(onVisible)
    return () => { off(); offVisibilityChange(onVisible); window.clearTimeout(timer) }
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
    { id: 'working.sessions', domain: 'sessions', ttlMs: SESSIONS_TTL_MS, dirty: activity },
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
  const owners = useProfileResults(
    [...unresolved.keys()],
    (profile, _signal, force) => {
      // Profiles stream in separately. Reuse a Bot's lookup while other
      // Bots arrive, but refresh when its own active sessions change.
      const ids = unresolved.get(profile)!
      return fetchShared(
        gwScope,
        JSON.stringify(['working.owners', profile, ids, version]),
        () => projectOwners(profile, new Set(ids)),
        // A new chat may join its project a moment later.
        { profile, domain: 'projects', ttlMs: 15_000, force },
      )
    },
    [signature],
    [[...unresolved], version],
    enabled && !!unresolved.size,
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
