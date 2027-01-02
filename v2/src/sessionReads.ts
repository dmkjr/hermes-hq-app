import type { HostInfo } from './shared/types'

// A gateway can sign in to a different account with the same Bot IDs.
export function gatewayScope(host?: HostInfo, tab?: string) {
  return JSON.stringify([
    tab,
    host?.gatewayId,
    host?.engine,
    host?.favoriteAccountDigest,
    host?.account?.provider,
    host?.account?.user,
    !!host?.readOnly,
  ])
}

export const DIRECTORY_CONCURRENCY = 3
export type CollectOptions = { concurrency?: number; prioritize?: string }
export type ProfileResults<T> = { results: Map<string, T>; failures: string[] }

// IPC calls already in flight may still resolve. Stop taking work immediately
// and never publish from a superseded generation, including its final flush.
export async function collect<T>(
  profiles: string[],
  request: (profile: string) => Promise<T>,
  signal?: AbortSignal,
  publish?: (value: ProfileResults<T>, done: boolean) => void,
  options?: CollectOptions,
) {
  const priority = options?.prioritize
  const ordered =
    priority && profiles.length > 1 && profiles[0] !== priority && profiles.includes(priority)
      ? [priority, ...profiles.filter((p) => p !== priority)]
      : profiles
  const results = new Map<string, T>()
  const failures: string[] = []
  let cursor = 0
  let frame: number | undefined
  let queuedMicro = false
  const schedule = typeof requestAnimationFrame === 'function'
  const cancel = () => {
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
    queuedMicro = false
  }
  const flush = () => {
    frame = undefined
    queuedMicro = false
    if (!signal?.aborted) publish?.({ results: new Map(results), failures: [...failures] }, false)
  }
  signal?.addEventListener('abort', cancel, { once: true })
  async function work() {
    while (!signal?.aborted && cursor < ordered.length) {
      const profile = ordered[cursor++]
      try {
        const value = await request(profile)
        if (signal?.aborted) return
        results.set(profile, value)
      } catch {
        if (signal?.aborted) return
        failures.push(profile)
      }
      if (publish && frame === undefined && !queuedMicro) {
        if (schedule) frame = requestAnimationFrame(flush)
        else {
          queuedMicro = true
          queueMicrotask(() => {
            if (queuedMicro) flush()
          })
        }
      }
    }
  }
  const workers = Math.max(1, Math.min(options?.concurrency ?? 3, ordered.length))
  try {
    if (ordered.length) await Promise.all(Array.from({ length: workers }, () => work()))
  } finally {
    cancel()
    signal?.removeEventListener('abort', cancel)
  }
  const value = { results, failures }
  if (!signal?.aborted) publish?.(value, true)
  return value
}

export type CacheDomain = 'sessions' | 'projects' | 'jobs' | 'search' | 'files'
type CacheEntry = {
  scope: string
  profile?: string
  domain?: CacheDomain
  value: unknown
  updatedAt: number
  epoch: number
}
type InflightEntry = {
  scope: string
  profile?: string
  domain?: CacheDomain
  promise: Promise<unknown>
  epoch: number
}

const MAX_CACHE_ENTRIES = 128
const MAX_INVALIDATION_KEYS = 512
const DEFAULT_TTL_MS = 15_000
const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, InflightEntry>()
let currentEpoch = 0
let globalInvalidatedAt = 0
const scopeInvalidatedAt = new Map<string, number>()
const profileInvalidatedAt = new Map<string, number>()
const domainInvalidatedAt = new Map<string, number>()

function bumpStamp(map: Map<string, number>, key: string, stamp: number) {
  if (map.size >= MAX_INVALIDATION_KEYS && !map.has(key)) {
    let max = globalInvalidatedAt
    for (const value of map.values()) if (value > max) max = value
    globalInvalidatedAt = max
    map.clear()
  }
  map.set(key, stamp)
}

function minValidEpoch(scope: string, profile?: string, domain?: CacheDomain) {
  let min = globalInvalidatedAt
  const s = scopeInvalidatedAt.get(scope)
  if (s !== undefined && s > min) min = s
  if (profile !== undefined) {
    const p = profileInvalidatedAt.get(scope + '\0' + profile)
    if (p !== undefined && p > min) min = p
    const gp = profileInvalidatedAt.get('*\0' + profile)
    if (gp !== undefined && gp > min) min = gp
  }
  if (domain !== undefined) {
    const gd = domainInvalidatedAt.get('*\0' + domain)
    if (gd !== undefined && gd > min) min = gd
    const d = domainInvalidatedAt.get(scope + '\0' + domain)
    if (d !== undefined && d > min) min = d
    if (profile !== undefined) {
      const pd = domainInvalidatedAt.get(scope + '\0' + profile + '\0' + domain)
      if (pd !== undefined && pd > min) min = pd
      const gpd = domainInvalidatedAt.get('*\0' + profile + '\0' + domain)
      if (gpd !== undefined && gpd > min) min = gpd
    }
  }
  return min
}

export function directoryBusy(scope: string) {
  return [...inflight.values()].some(entry => entry.scope === scope)
}

export function currentReadEpoch() {
  return currentEpoch
}

export function isCacheEpochValid(scope: string, epoch: number, profile?: string, domain?: CacheDomain) {
  return epoch >= minValidEpoch(scope, profile, domain)
}

export function readCached<T>(
  scope: string,
  key: string,
  options?: { maxAgeMs?: number; profile?: string; domain?: CacheDomain },
): { value: T; stale: boolean; updatedAt: number } | undefined {
  const fullKey = scope + '\0' + key
  const entry = cache.get(fullKey)
  if (!entry) return undefined
  const profile = entry.profile ?? options?.profile
  const domain = entry.domain ?? options?.domain
  if (entry.epoch < minValidEpoch(scope, profile, domain)) {
    cache.delete(fullKey)
    return undefined
  }
  // LRU touch
  cache.delete(fullKey)
  cache.set(fullKey, entry)
  const maxAgeMs = options?.maxAgeMs
  return {
    value: entry.value as T,
    stale: maxAgeMs !== undefined ? Date.now() - entry.updatedAt > maxAgeMs : false,
    updatedAt: entry.updatedAt,
  }
}

export function writeCached<T>(
  scope: string,
  key: string,
  value: T,
  options?: { profile?: string; domain?: CacheDomain; startedEpoch?: number },
) {
  const startedEpoch = options?.startedEpoch ?? currentEpoch
  if (startedEpoch < minValidEpoch(scope, options?.profile, options?.domain)) return
  const fullKey = scope + '\0' + key
  cache.delete(fullKey)
  cache.set(fullKey, {
    scope,
    profile: options?.profile,
    domain: options?.domain,
    value,
    updatedAt: Date.now(),
    epoch: startedEpoch,
  })
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export function deleteCached(scope: string, key: string) {
  const fullKey = scope + '\0' + key
  cache.delete(fullKey)
  inflight.delete(fullKey)
}

export function invalidateSessionCache(filter?: {
  scope?: string
  profile?: string
  domain?: CacheDomain
}) {
  const stamp = ++currentEpoch
  const scope = filter?.scope
  const profile = filter?.profile
  const domain = filter?.domain
  if (!scope && !profile && !domain) {
    globalInvalidatedAt = stamp
    cache.clear()
    inflight.clear()
    scopeInvalidatedAt.clear()
    profileInvalidatedAt.clear()
    domainInvalidatedAt.clear()
    return
  }
  if (scope && !profile && !domain) bumpStamp(scopeInvalidatedAt, scope, stamp)
  else if (scope && profile && !domain) bumpStamp(profileInvalidatedAt, scope + '\0' + profile, stamp)
  else if (!scope && profile && !domain) bumpStamp(profileInvalidatedAt, '*\0' + profile, stamp)
  else if (scope && !profile && domain) bumpStamp(domainInvalidatedAt, scope + '\0' + domain, stamp)
  else if (!scope && !profile && domain) bumpStamp(domainInvalidatedAt, '*\0' + domain, stamp)
  else if (scope && profile && domain) bumpStamp(domainInvalidatedAt, scope + '\0' + profile + '\0' + domain, stamp)
  else if (!scope && profile && domain) bumpStamp(domainInvalidatedAt, '*\0' + profile + '\0' + domain, stamp)
  else {
    globalInvalidatedAt = stamp
    cache.clear()
    inflight.clear()
    return
  }
  const matches = (entry: { scope: string; profile?: string; domain?: CacheDomain }) =>
    (!scope || entry.scope === scope) &&
    (!profile || entry.profile === profile) &&
    (!domain || entry.domain === domain)
  for (const [k, entry] of cache) if (matches(entry)) cache.delete(k)
  for (const [k, entry] of inflight) if (matches(entry)) inflight.delete(k)
}

export function fetchShared<T>(
  scope: string,
  key: string,
  load: () => Promise<T>,
  options?: { ttlMs?: number; profile?: string; domain?: CacheDomain; force?: boolean },
): Promise<T> {
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS
  const profile = options?.profile
  const domain = options?.domain
  const fullKey = scope + '\0' + key
  if (options?.force) {
    cache.delete(fullKey)
    const active = inflight.get(fullKey)
    if (active && active.epoch >= currentEpoch && active.epoch >= minValidEpoch(scope, profile, domain)) {
      return active.promise as Promise<T>
    }
  } else {
    const hit = readCached<T>(scope, key, { maxAgeMs: ttlMs, profile, domain })
    if (hit && !hit.stale) return Promise.resolve(hit.value)
    const active = inflight.get(fullKey)
    if (active && active.epoch >= minValidEpoch(scope, profile, domain)) return active.promise as Promise<T>
  }
  const startedEpoch = currentEpoch
  const entry: InflightEntry = {
    scope,
    profile,
    domain,
    epoch: startedEpoch,
    promise: undefined as unknown as Promise<T>,
  }
  const promise = Promise.resolve()
    .then(load)
    .then((value) => {
      writeCached(scope, key, value, { profile, domain, startedEpoch })
      return value
    })
    .finally(() => {
      if (inflight.get(fullKey) === entry) inflight.delete(fullKey)
    })
  entry.promise = promise
  inflight.set(fullKey, entry)
  return promise
}

// Order-independent shallow comparison for large flat maps (e.g. projectMembership).
export function shallowEqualRecords<T extends string | number | boolean>(
  a: Record<string, T> | undefined,
  b: Record<string, T> | undefined,
): boolean {
  if (a === b) return true
  const left = a ?? {}
  const right = b ?? {}
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length) return false
  for (let i = 0; i < leftKeys.length; i++) {
    const k = leftKeys[i]
    if (!Object.hasOwn(right, k) || left[k] !== right[k]) return false
  }
  return true
}

// Collision-free ephemeral map/set key for (profile, id) pairs without JSON.stringify.
export function pairKey(profile: string, id: string) {
  return profile.length + ':' + profile + id
}

export const PROJECTS_SWR_PREFIX = 'hq.projects.swr.v1:'

export function clearProjectsSwr(scope?: string) {
  if (typeof localStorage === 'undefined') return
  try {
    if (scope) {
      localStorage.removeItem(PROJECTS_SWR_PREFIX + scope)
      return
    }
    const toDelete: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(PROJECTS_SWR_PREFIX)) toDelete.push(k)
    }
    for (const k of toDelete) localStorage.removeItem(k)
  } catch {
    /* Best-effort cleanup. */
  }
}

export function clearProjectsSwrMatching(predicate: (scope: unknown[]) => boolean) {
  if (typeof localStorage === 'undefined') return
  try {
    const toDelete: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith(PROJECTS_SWR_PREFIX)) continue
      try {
        const parsed = JSON.parse(k.slice(PROJECTS_SWR_PREFIX.length))
        if (Array.isArray(parsed) && predicate(parsed)) toDelete.push(k)
      } catch {
        /* Ignore malformed entry. */
      }
    }
    for (const k of toDelete) localStorage.removeItem(k)
  } catch {
    /* Best-effort cleanup. */
  }
}
