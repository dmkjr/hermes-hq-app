type Entry = { value: unknown; until: number; globalEpoch: number; domainEpoch: number }
type Flight = { promise: Promise<unknown>; globalEpoch: number; domainEpoch: number }

const MAX_ENTRIES = 256

/**
 * Generation-fenced in-flight deduplication (singleflight) and short-TTL read cache.
 * A read started before an invalidation never populates the cache after it.
 */
export class ReadCache {
  private entries = new Map<string, Entry>()
  private inFlight = new Map<string, Flight>()
  private domainEpochs = new Map<string, number>()
  private globalEpoch = 0

  private scopeKey(domain: string, profile: string) {
    return JSON.stringify([domain, profile])
  }

  private domainEpoch(domain: string, profile: string) {
    return this.domainEpochs.get(this.scopeKey(domain, profile)) ?? 0
  }

  private bump(domain: string, profile: string) {
    const scope = this.scopeKey(domain, profile)
    this.domainEpochs.set(scope, (this.domainEpochs.get(scope) ?? 0) + 1)
    const prefix = JSON.stringify([domain, profile]).slice(0, -1) + ','
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key)
    for (const key of this.inFlight.keys()) if (key.startsWith(prefix)) this.inFlight.delete(key)
  }

  invalidateDomain(domain: string, profile?: string) {
    if (profile !== undefined) {
      this.bump(domain, profile)
      return
    }
    const prefix = JSON.stringify([domain]).slice(0, -1) + ','
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key)
    for (const key of this.inFlight.keys()) if (key.startsWith(prefix)) this.inFlight.delete(key)
    this.globalEpochForDomain(domain)
  }

  private globalDomainEpochs = new Map<string, number>()
  private globalDomainEpoch(domain: string) {
    return this.globalDomainEpochs.get(domain) ?? 0
  }
  private globalEpochForDomain(domain: string) {
    this.globalDomainEpochs.set(domain, (this.globalDomainEpochs.get(domain) ?? 0) + 1)
  }

  invalidateProfile(profile: string) {
    const domains = new Set<string>()
    for (const scope of this.domainEpochs.keys()) {
      const [domain, owner] = JSON.parse(scope) as [string, string]
      if (owner === profile) domains.add(domain)
    }
    for (const key of this.entries.keys()) {
      const [domain, owner] = JSON.parse(key) as [string, string]
      if (owner === profile) domains.add(domain)
    }
    for (const key of this.inFlight.keys()) {
      const [domain, owner] = JSON.parse(key) as [string, string]
      if (owner === profile) domains.add(domain)
    }
    for (const domain of domains) this.bump(domain, profile)
  }

  invalidateAll() {
    this.globalEpoch++
    this.entries.clear()
    this.inFlight.clear()
  }

  private epoch(domain: string, profile: string) {
    return this.domainEpoch(domain, profile) + this.globalDomainEpoch(domain)
  }

  get<T>(
    domain: string,
    profile: string,
    key: string,
    ttlMs: number,
    load: () => Promise<T>,
    now = Date.now(),
  ): Promise<T> {
    const fullKey = JSON.stringify([domain, profile, key])
    const gEpoch = this.globalEpoch
    const dEpoch = this.epoch(domain, profile)

    if (ttlMs > 0) {
      const cached = this.entries.get(fullKey)
      if (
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
      if (cached) this.entries.delete(fullKey)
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
    const flight: Flight = { promise, globalEpoch: gEpoch, domainEpoch: dEpoch }
    this.inFlight.set(fullKey, flight)

    const settled = promise.then(
      (value) => {
        if (this.inFlight.get(fullKey) === flight) this.inFlight.delete(fullKey)
        if (ttlMs > 0 && this.globalEpoch === gEpoch && this.epoch(domain, profile) === dEpoch) {
          this.entries.delete(fullKey)
          this.entries.set(fullKey, { value, until: now + ttlMs, globalEpoch: gEpoch, domainEpoch: dEpoch })
          while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!)
        }
        return value
      },
      (error) => {
        if (this.inFlight.get(fullKey) === flight) this.inFlight.delete(fullKey)
        throw error
      },
    )
    flight.promise = settled
    return settled
  }
}
