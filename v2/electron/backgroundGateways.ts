import type { GatewayClient } from '../vendor/hermes/node/gateway-client'
import { safePresence, type GatewayMarker, type GatewayPresence } from '../src/shared/gateways'
import { DirectoryReader } from './gatewayDirectory'

type Watch = {
  asleep?: boolean
  markers: GatewayMarker[]
  reader: Pick<DirectoryReader, 'read' | 'close'>
  last?: GatewayPresence
  timer?: ReturnType<typeof setTimeout>
  running?: Promise<GatewayPresence>
}

/** One read-only roster connection per opted-in, closed window. An open
 * window owns its own connection and badge. Nothing survives application quit. */
export class BackgroundGateways {
  private selected = new Set<string>()
  private watching = new Map<string, Watch>()

  constructor(
    private connect: (id: string) => (profile: string) => GatewayClient,
    private changed: () => void,
    private directory?: (id: string, markers: ReadonlyMap<string, GatewayMarker>) => Pick<DirectoryReader, 'read' | 'close'>,
    private alerts?: { start(id: string): void; stop(id: string): void; refresh(id: string): void },
  ) {}

  option(id: string, enabled?: boolean) {
    if (enabled === true) this.selected.add(id)
    else if (enabled === false) this.forget(id)
    else if (enabled !== undefined) throw Error('Choose whether to check this gateway in the background.')
    return this.selected.has(id)
  }

  closed(id: string, markers: GatewayMarker[]) {
    if (!this.selected.has(id) || this.watching.has(id)) return
    const baseline = new Map(markers.map((m) => [m.profile, m]))
    const watch: Watch = { markers, reader: this.directory?.(id, baseline) ?? new DirectoryReader(this.connect(id), baseline) }
    this.watching.set(id, watch)
    this.alerts?.start(id)
    void this.refresh(id)
  }

  refreshing(id: string) {
    return this.watching.has(id)
  }

  last(id: string) {
    return this.watching.get(id)?.last
  }

  report(id: string, value: GatewayPresence) {
    const watch = this.watching.get(id)
    if (!watch) return
    watch.last = safePresence(value)
    this.changed()
  }

  get unread() {
    let count = 0
    for (const watch of this.watching.values()) for (const bot of watch.last?.bots ?? []) count += bot.unread
    return count
  }

  refresh(id: string) {
    const watch = this.watching.get(id)
    if (!watch) return
    if (watch.asleep) return Promise.resolve(watch.last!)
    clearTimeout(watch.timer)
    if (watch.running) return watch.running
    let flight!: Promise<GatewayPresence>
    flight = (async (): Promise<GatewayPresence> => {
      try {
        const result = await watch.reader.read()
        if (this.watching.get(id) === watch && !watch.asleep) {
          watch.last = safePresence(result)
          watch.timer = setTimeout(() => void this.refresh(id), 60_000)
          watch.timer.unref?.()
          this.changed()
          return result
        }
        return { state: 'closed' as const, bots: [] }
      } catch {
        if (this.watching.get(id) === watch && !watch.asleep) {
          watch.last = { state: 'offline', bots: [] }
          watch.timer = setTimeout(() => void this.refresh(id), 60_000)
          watch.timer.unref?.()
          this.changed()
          return watch.last
        }
        return { state: 'closed' as const, bots: [] }
      } finally {
        if (watch.running === flight) watch.running = undefined
      }
    })()
    return (watch.running = flight)
  }

  sleepChanged(id: string, asleep: boolean) {
    const watch = this.watching.get(id)
    if (!watch) return
    if (asleep) {
      watch.asleep = true
      this.alerts?.stop(id)
      clearTimeout(watch.timer)
      watch.reader.close()
      watch.last = { state: 'offline', bots: [] }
      this.changed()
    } else {
      this.watching.delete(id)
      this.closed(id, watch.markers)
    }
  }

  wake() {
    for (const id of this.watching.keys()) {
      void this.refresh(id)
      this.alerts?.refresh(id)
    }
  }

  opened(id: string) {
    const watch = this.watching.get(id)
    if (!watch) return
    this.watching.delete(id)
    this.alerts?.stop(id)
    clearTimeout(watch.timer)
    watch.reader.close()
    this.changed()
  }

  forget(id: string) {
    this.selected.delete(id)
    this.opened(id)
  }

  quit() {
    this.selected.clear()
    for (const id of this.watching.keys()) this.opened(id)
  }
}
