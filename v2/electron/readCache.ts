type Entry = { value: unknown; until: number; globalEpoch: number; domainEpoch: string; domain: string; profile: string }
type Flight = { promise: Promise<unknown>; globalEpoch: number; domainEpoch: string; domain: string; profile: string }

const MAX_ENTRIES = 256

function indexAdd(map: Map<string, Set<string>>, bucket: string, key: string) {
  let set = map.get(bucket)
  if (!set) {
    set = new Set()
    map.set(bucket, set)
  }
  set.add(key)
}

function indexRemove(map: Map<string, Set<string>>, bucket: string, key: string) {
  const set = map.get(bucket)
  if (!set) return
  set.delete(key)
  if (!set.size) map.delete(bucket)
}

/**
 * Generation-fenced in-flight deduplication (singleflight) and short-TTL read cache.
 * A read started before an invalidation never populates the cache after it.
 */
export class ReadCache {
  private entries = new Map<string, Entry>()
  private inFlight = new Map<string, Flight>()
  private domainEpochs = new Map<string, number>()
  private globalDomainEpochs = new Map<string, number>()
  private profileEpochs = new Map<string, number>()
  private profileDomains = new Map<string, Set<string>>()
  private scopeEntries = new Map<string, Set<string>>()
  private scopeFlights = new Map<string, Set<string>>()
  private domainEntries = new Map<string, Set<string>>()
  private domainFlights = new Map<string, Set<string>>()
  private profileEntries = new Map<string, Set<string>>()
  private profileFlights = new Map<string, Set<string>>()
  private activeFlightsByProfile = new Map<string, number>()
  private globalEpoch = 0
  private nextEpoch = 0

  private scopeKey(domain: string, profile: string) {
    return `${domain}\0${profile}`
  }

  private domainEpoch(domain: string, profile: string) {
    return this.domainEpochs.get(this.scopeKey(domain, profile)) ?? 0
  }

  private globalDomainEpoch(domain: string) {
    return this.globalDomainEpochs.get(domain) ?? 0
  }

  private profileEpoch(profile: string) {
    return this.profileEpochs.get(profile) ?? 0
  }

  private deleteEntry(fullKey: string) {
    const entry = this.entries.get(fullKey)
    if (!entry) return
    this.entries.delete(fullKey)
    const scope = this.scopeKey(entry.domain, entry.profile)
    indexRemove(this.scopeEntries, scope, fullKey)
    indexRemove(this.domainEntries, entry.domain, fullKey)
    indexRemove(this.profileEntries, entry.profile, fullKey)
  }

  private deleteFlight(fullKey: string) {
    const flight = this.inFlight.get(fullKey)
    if (!flight) return
    this.inFlight.delete(fullKey)
    const scope = this.scopeKey(flight.domain, flight.profile)
    indexRemove(this.scopeFlights, scope, fullKey)
    indexRemove(this.domainFlights, flight.domain, fullKey)
    indexRemove(this.profileFlights, flight.profile, fullKey)
  }

  private pruneIdleEpochs() {
    if (this.domainEpochs.size > MAX_ENTRIES) {
      for (const scope of this.domainEpochs.keys()) {
        if (this.domainEpochs.size <= MAX_ENTRIES) break
        if (this.scopeEntries.has(scope) || this.scopeFlights.has(scope)) continue
        const sep = scope.indexOf('\0')
        const domain = scope.slice(0, sep)
        const profile = scope.slice(sep + 1)
        if ((this.activeFlightsByProfile.get(profile) ?? 0) > 0) continue
        this.domainEpochs.delete(scope)
        indexRemove(this.profileDomains, profile, domain)
      }
    }
    if (this.profileEpochs.size > MAX_ENTRIES) {
      for (const profile of this.profileEpochs.keys()) {
        if (this.profileEpochs.size <= MAX_ENTRIES) break
        if (
          this.profileEntries.has(profile) ||
          this.profileFlights.has(profile) ||
          (this.activeFlightsByProfile.get(profile) ?? 0) > 0
        )
          continue
        this.profileEpochs.delete(profile)
      }
    }
  }

  private bump(domain: string, profile: string) {
    const scope = this.scopeKey(domain, profile)
    this.domainEpochs.set(scope, ++this.nextEpoch)
    indexAdd(this.profileDomains, profile, domain)
    const entries = this.scopeEntries.get(scope)
    if (entries) for (const key of [...entries]) this.deleteEntry(key)
    const flights = this.scopeFlights.get(scope)
    if (flights) for (const key of [...flights]) this.deleteFlight(key)
    this.pruneIdleEpochs()
  }

  invalidateDomain(domain: string, profile?: string) {
    if (profile !== undefined) {
      this.bump(domain, profile)
      return
    }
    const entries = this.domainEntries.get(domain)
    if (entries) for (const key of [...entries]) this.deleteEntry(key)
    const flights = this.domainFlights.get(domain)
    if (flights) for (const key of [...flights]) this.deleteFlight(key)
    this.globalDomainEpochs.set(domain, ++this.nextEpoch)
  }

  invalidateProfile(profile: string) {
    this.profileEpochs.set(profile, ++this.nextEpoch)
    const domains = this.profileDomains.get(profile)
    if (domains) {
      for (const domain of domains) this.domainEpochs.delete(this.scopeKey(domain, profile))
      this.profileDomains.delete(profile)
    }
    const entries = this.profileEntries.get(profile)
    if (entries) for (const key of [...entries]) this.deleteEntry(key)
    const flights = this.profileFlights.get(profile)
    if (flights) for (const key of [...flights]) this.deleteFlight(key)
    this.pruneIdleEpochs()
  }

  invalidateAll() {
    this.globalEpoch++
    this.entries.clear()
    this.inFlight.clear()
    this.domainEpochs.clear()
    this.globalDomainEpochs.clear()
    this.profileEpochs.clear()
    this.profileDomains.clear()
    this.scopeEntries.clear()
    this.scopeFlights.clear()
    this.domainEntries.clear()
    this.domainFlights.clear()
    this.profileEntries.clear()
    this.profileFlights.clear()
  }

  private epoch(domain: string, profile: string) {
    return `${this.globalDomainEpoch(domain)}:${this.profileEpoch(profile)}:${this.domainEpoch(domain, profile)}`
  }

  get<T>(
    domain: string,
    profile: string,
    key: string,
    ttlMs: number,
    load: () => Promise<T>,
    now = Date.now(),
    options?: { bypassCache?: boolean },
  ): Promise<T> {
    const fullKey = JSON.stringify([domain, profile, key])
    const gEpoch = this.globalEpoch
    const dEpoch = this.epoch(domain, profile)
    const bypass = options?.bypassCache === true

    if (ttlMs > 0) {
      const cached = this.entries.get(fullKey)
      if (
        !bypass &&
        cached &&
        cached.until > now &&
        cached.globalEpoch === gEpoch &&
        cached.domainEpoch === dEpoch
      ) {
        // Refresh insertion order for lightweight LRU eviction.
        this.entries.delete(fullKey)
        this.entries.set(fullKey, cached)
        return Promise.resolve(cached.value as T)
      }
      if (cached) this.deleteEntry(fullKey)
    }

    const active = this.inFlight.get(fullKey)
    if (active && active.globalEpoch === gEpoch && active.domainEpoch === dEpoch) {
      return active.promise as Promise<T>
    }

    let promise: Promise<T>
    try {
      promise = Promise.resolve(load())
    } catch (error) {
      promise = Promise.reject(error)
    }
    const scope = this.scopeKey(domain, profile)
    const flight: Flight = { promise, globalEpoch: gEpoch, domainEpoch: dEpoch, domain, profile }
    if (this.inFlight.has(fullKey)) this.deleteFlight(fullKey)
    this.inFlight.set(fullKey, flight)
    indexAdd(this.scopeFlights, scope, fullKey)
    indexAdd(this.domainFlights, domain, fullKey)
    indexAdd(this.profileFlights, profile, fullKey)
    this.activeFlightsByProfile.set(profile, (this.activeFlightsByProfile.get(profile) ?? 0) + 1)

    const releaseActive = () => {
      const remaining = (this.activeFlightsByProfile.get(profile) ?? 1) - 1
      if (remaining > 0) this.activeFlightsByProfile.set(profile, remaining)
      else this.activeFlightsByProfile.delete(profile)
    }

    const settled = promise.then(
      (value) => {
        if (this.inFlight.get(fullKey) === flight) this.deleteFlight(fullKey)
        releaseActive()
        if (ttlMs > 0 && this.globalEpoch === gEpoch && this.epoch(domain, profile) === dEpoch) {
          this.deleteEntry(fullKey)
          this.entries.set(fullKey, { value, until: now + ttlMs, globalEpoch: gEpoch, domainEpoch: dEpoch, domain, profile })
          indexAdd(this.scopeEntries, scope, fullKey)
          indexAdd(this.domainEntries, domain, fullKey)
          indexAdd(this.profileEntries, profile, fullKey)
          while (this.entries.size > MAX_ENTRIES) this.deleteEntry(this.entries.keys().next().value!)
        }
        return value
      },
      (error) => {
        if (this.inFlight.get(fullKey) === flight) this.deleteFlight(fullKey)
        releaseActive()
        throw error
      },
    )
    flight.promise = settled
    return settled
  }
}
