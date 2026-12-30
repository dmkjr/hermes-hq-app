// One probe budget per connection, shared by its HTTP clients. The chat
// socket already retries on its own. No operation is queued or replayed.
const gatewayDown = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530])
export class GatewayReachability {
  private open = false
  private holdUntil = 0
  private delay = 2000
  private timeouts = 0
  private failures = 0
  private held?: 'offline' | 'stall'
  private epoch = 0
  constructor(private clock: () => number = () => performance.now()) {}
  socket(connected: boolean) {
    this.epoch++
    this.open = connected
    if (connected) {
      this.failures = 0
      this.recover()
    } else if (this.held === 'stall') this.recover()
  }
  reconnect() {
    if (this.open) this.socket(false)
    else if (++this.failures >= 2) this.unreachable()
  }
  private recover() {
    this.held = undefined
    this.holdUntil = 0
    this.delay = 2000
    this.timeouts = 0
  }
  private hold() {
    this.holdUntil = this.clock() + this.delay
    this.delay = Math.min(this.delay * 2, 30000)
  }
  private unreachable() {
    if (this.open || this.held) return
    this.held = 'offline'
    this.hold()
  }
  wake() {
    this.holdUntil = 0
  }
  peek(): 'offline' | 'stall' | undefined {
    if (this.held && this.clock() < this.holdUntil) return this.held
    return undefined
  }
  // Capture a socket generation. A late timeout from the old connection
  // must not put a freshly reconnected gateway back into a stall.
  admit() {
    if (this.held) {
      if (this.clock() < this.holdUntil) return this.held
      this.hold()
    }
    const epoch = this.epoch
    return (outcome: number | 'timeout' | 'unreachable') => {
      if (epoch !== this.epoch) return
      if (typeof outcome === 'number' && !gatewayDown.has(outcome)) {
        this.recover()
        return
      }
      if (outcome === 'timeout' && this.open) {
        if (!this.held && ++this.timeouts >= 3) {
          this.held = 'stall'
          this.hold()
        }
      } else this.unreachable()
    }
  }
}

const MAX_REMOTE_PROFILES = 256
const gates = new WeakMap<object, GatewayReachability>()
const remoteTargets = new WeakMap<object, Map<string, object>>()
export function reachability(client: object) {
  let gate = gates.get(client)
  if (!gate) {
    gate = new GatewayReachability()
    gates.set(client, gate)
  }
  return gate
}
export function remoteProfileTarget(owner: object, profile: string) {
  let map = remoteTargets.get(owner)
  if (!map) {
    map = new Map()
    remoteTargets.set(owner, map)
  }
  let target = map.get(profile)
  if (target) {
    map.delete(profile)
    map.set(profile, target)
    return target
  }
  target = {}
  map.set(profile, target)
  while (map.size > MAX_REMOTE_PROFILES) map.delete(map.keys().next().value!)
  return target
}
export function forgetRemoteProfile(owner: object, profile?: string) {
  if (profile === undefined) {
    remoteTargets.delete(owner)
    return
  }
  remoteTargets.get(owner)?.delete(profile)
}
export function wakeRemote(owner: object) {
  const map = remoteTargets.get(owner)
  if (!map) return
  for (const target of map.values()) reachability(target).wake()
}
