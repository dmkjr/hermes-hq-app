import type { AwakeLevel, AwakeRequest } from '../src/shared/keepAwake'

type Kind = 'prevent-display-sleep' | 'prevent-app-suspension'
export type Blocker = { start(kind: Kind): number; stop(id: number): unknown }
const kinds = { display: 'prevent-display-sleep', app: 'prevent-app-suspension' } as const
const reasons = ['screen', 'reply', 'voice', 'note', 'microphone']
/** The longest one running reply keeps the display on, as on iPhone. */
export const replyCap = 600_000

/** Counts who needs this Mac awake and asks the system once for each kind, only while someone does. */
export class KeepAwake {
  private holds = new Map<string, { level: AwakeLevel; timer?: NodeJS.Timeout }>()
  private blocks: Partial<Record<AwakeLevel, number>> = {}
  private away = false
  constructor(private blocker: Blocker) {}
  hold(owner: string, level: AwakeLevel, cap?: number) {
    const held = this.holds.get(owner)
    if (held) clearTimeout(held.timer)
    const timer = cap ? setTimeout(() => this.release(owner), cap) : undefined
    timer?.unref?.()
    this.holds.set(owner, { level, timer })
    this.apply()
  }
  release(owner: string) {
    clearTimeout(this.holds.get(owner)?.timer)
    if (this.holds.delete(owner)) this.apply()
  }
  /** Everything one window asked for, when it closes, reloads or stops responding. */
  releaseAll(prefix: string) {
    for (const owner of [...this.holds.keys()]) if (owner.startsWith(prefix)) this.release(owner)
  }
  /** A locked Mac may turn its display off. A hold still wanted comes back after the unlock. */
  locked(away: boolean) {
    this.away = away
    this.apply()
  }
  /** The renderer is not trusted: only a known reason with a random token can hold anything. */
  request(prefix: string, { token, reason, level }: AwakeRequest) {
    if (
      typeof token !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(token) ||
      !reasons.includes(reason) ||
      (level !== undefined && !Object.hasOwn(kinds, level))
    )
      throw Error('Invalid activity.')
    const owner = prefix + token
    if (!level) return this.release(owner)
    if (
      !this.holds.has(owner) &&
      [...this.holds.keys()].filter((name) => name.startsWith(prefix)).length >= 32
    )
      throw Error('Invalid activity.')
    this.hold(owner, level, reason === 'reply' ? replyCap : undefined)
  }
  private apply() {
    const levels = new Set([...this.holds.values()].map((hold) => hold.level))
    for (const level of ['display', 'app'] as const) {
      const wanted = levels.has(level) && !(level === 'display' && this.away)
      const block = this.blocks[level]
      if (wanted && block === undefined) this.blocks[level] = this.blocker.start(kinds[level])
      else if (!wanted && block !== undefined) {
        delete this.blocks[level]
        this.blocker.stop(block)
      }
    }
  }
}

/**
 * Keeps this computer from sleeping while a Bot that HQ runs is working, also when no window shows it. Electron tells
 * whether the computer runs on battery but not how much is left, so there one hold lasts as long as a window's would.
 */
export class WorkAwake {
  private on = false
  constructor(
    private awake: Pick<KeepAwake, 'hold' | 'release'>,
    private owner: string,
    private onBattery: () => boolean,
  ) {}
  working(on: boolean) {
    if (on === this.on) return
    this.on = on
    if (on) this.hold()
    else this.awake.release(this.owner)
  }
  /** Plugged in or unplugged. */
  powerChanged() {
    if (this.on) this.hold()
  }
  private hold() {
    this.awake.hold(this.owner, 'app', this.onBattery() ? replyCap : undefined)
  }
}
