// Read-through discovery only; a manifest or a previous failed read is not proof.
export class GBrainStatusCache {
  private entries = new Map<string, { checked: number; value: boolean | undefined }>()
  private flights = new Map<string, Promise<boolean | undefined>>()
  constructor(private ttl = 600_000) {}
  read(scope: string, profile: string, load: () => Promise<{ installed?: boolean }>, now = Date.now()) {
    const key = JSON.stringify([scope, profile])
    const flight = this.flights.get(key)
    if (flight) return flight
    const cached = this.entries.get(key)
    if (cached && now - cached.checked < this.ttl) return Promise.resolve(cached.value)
    const task: Promise<boolean | undefined> = load().then(result => result?.installed === true ? true : result?.installed === false ? false : undefined,
      () => undefined).then(value => {
      if (this.flights.get(key) !== task) return undefined
      this.entries.set(key, { value, checked: now })
      this.flights.delete(key)
      return value
    })
    this.flights.set(key, task)
    return task
  }
  clear() { this.entries.clear(); this.flights.clear() }
}
