import { join } from 'node:path'
import type { GatewayMarker, GatewaySnapshot } from '../src/shared/gateways'
import type { GatewayHttp } from './gatewayHttp'
import { MacPush, pushUnavailable, type MacPushStatus, type PushContext } from './macPush'
import { PrivateRecord, type SecureCipher } from './privateRecord'

/** What one saved gateway does with the switch. The page says each in plain words. */
export type PushGatewayState =
  | 'sending'
  | 'off'
  | 'removing'
  | 'failed'
  | 'waiting'
  | 'open'
  | 'unsupported'
  | 'alertsOff'
  | 'readOnly'
  | 'asleep'
  | 'shared'
export type MacPushOverview = MacPushStatus & {
  /** The one switch, for every signed-in Hermes gateway on this Mac. */
  on: boolean
  /** At least one gateway could be registered now. */
  ready: boolean
  /** An older version turned this on for some gateways only. */
  partial: boolean
  gateways: { id: string; name: string; state: PushGatewayState }[]
}
type Gateway = { id: string; name: string; base: string }
type Alerts = NonNullable<GatewaySnapshot['alerts']>
/** The rules a window last reported, so a gateway can register without its window. */
type Rules = { scope: string; markers: GatewayMarker[]; alerts: Alerts }
type Saved = { all?: boolean; rules: Record<string, Rules> }
type Service = { http: GatewayHttp; close(): void }
type Deps = {
  /** Signed-in Hermes gateways. Local Hermes has an empty id. */
  gateways(): Gateway[]
  scope(id: string): string
  /** An authenticated service for a gateway without a window. */
  connect(id: string): Service
  readOnly(id: string): boolean
  sleeping(id: string): boolean
  generation(id: string, profile: string): string
  changed(): void
}
type Binding = ReturnType<MacPush['bind']>
type Open = { binding: Binding; writable: () => boolean; online: boolean; attempt: string }

const failed = 'Push registration could not be confirmed. Local alerts are still available.'
const kinds = ['replies', 'approvals', 'questions'] as const
const MAX_PUSH_CONCURRENCY = 3

async function mapLimited<T, R>(items: T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await work(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
const alerting = (alerts?: Alerts) =>
  alerts?.notifications === true && kinds.some((kind) => !alerts.disabledAlerts.includes(kind))
function valid(value: unknown): value is Saved {
  const saved = value as Saved
  return (
    !!saved &&
    typeof saved === 'object' &&
    (saved.all === undefined || typeof saved.all === 'boolean') &&
    !!saved.rules &&
    typeof saved.rules === 'object' &&
    !Array.isArray(saved.rules) &&
    Object.values(saved.rules).every(
      (rule) =>
        !!rule &&
        /^[0-9a-f]{64}$/.test(rule.scope) &&
        Array.isArray(rule.markers) &&
        rule.markers.length <= 500 &&
        rule.markers.every((m) => typeof m?.profile === 'string' && Number.isSafeInteger(m.mutedUntil)) &&
        !!rule.alerts &&
        typeof rule.alerts.notifications === 'boolean' &&
        Array.isArray(rule.alerts.disabledAlerts),
    )
  )
}

/** One choice for the alerts of every signed-in gateway. Each still has its own
 * registration, key and device id in MacPush. A gateway whose window is closed
 * is registered with the mutes and kinds its window last reported. */
export class MacPushGateways {
  private file: PrivateRecord<Saved>
  private saved?: Saved
  private open = new Map<string, Open>()
  private errors = new Map<string, string>()
  private queues = new Map<string, Promise<unknown>>()
  constructor(
    path: string,
    cipher: SecureCipher,
    private push: MacPush,
    private deps: Deps,
  ) {
    this.file = new PrivateRecord(join(path, 'mac-push-gateways.bin'), cipher, valid)
  }
  private read(): Saved {
    return (this.saved ??= this.file.read() ?? { rules: {} })
  }
  private write(next: Saved) {
    this.file.write(next)
    this.saved = next
  }
  private registration(id: string) {
    return this.push.registration({ gateway: id, scope: this.deps.scope(id) })
  }
  private rules(id: string): Rules | undefined {
    const { rules } = this.read()
    const own = Object.hasOwn(rules, id) ? rules[id] : undefined
    return own?.scope === this.deps.scope(id) ? own : undefined
  }
  private list() {
    return this.deps
      .gateways()
      .filter(({ id }) => id || this.open.has(id) || this.rules(id) || this.registration(id))
  }
  private on() {
    return this.read().all ?? this.list().some(({ id }) => this.registration(id)?.enabled)
  }
  private error(id: string) {
    const open = this.open.get(id)
    if (!open) return this.errors.get(id) ?? ''
    try {
      return open.binding.state().detail
    } catch {
      return failed
    }
  }
  private sending(id: string) {
    const entry = this.registration(id)
    return !!entry?.enabled && entry.confirmed && !this.error(id)
  }
  // Two sign-ins at one address reach the same Hermes. Registering both would alert twice.
  private covered({ id, base }: Gateway) {
    return (
      !!base &&
      this.list().some(
        (other) => other.id !== id && other.base === base && !!this.registration(other.id)?.enabled,
      )
    )
  }
  private readOnly(id: string) {
    const open = this.open.get(id)
    return open?.online ? !open.writable() : this.deps.readOnly(id)
  }
  private able(gateway: Gateway) {
    const { id } = gateway
    const open = this.open.get(id)
    return (
      !this.readOnly(id) &&
      !this.deps.sleeping(id) &&
      alerting(this.rules(id)?.alerts) &&
      (!open || open.online)
    )
  }
  private state(gateway: Gateway): PushGatewayState {
    const { id } = gateway
    const entry = this.registration(id)
    if (entry && !entry.enabled) return 'removing'
    if (entry) return this.sending(id) ? 'sending' : 'failed'
    if (!this.on() || this.read().all === undefined) return 'off'
    if (this.covered(gateway)) return 'shared'
    if (this.readOnly(id)) return 'readOnly'
    const rules = this.rules(id)
    if (rules && !alerting(rules.alerts)) return 'alertsOff'
    if (this.deps.sleeping(id)) return 'asleep'
    const error = this.error(id)
    if (error === pushUnavailable) return 'unsupported'
    const open = this.open.get(id)
    if (!open && !rules) return 'open'
    if (open && !open.online) return 'waiting'
    return error ? 'failed' : 'waiting'
  }
  private async closed<T>(id: string, work: (binding: Binding) => Promise<T>) {
    const service = this.deps.connect(id)
    const binding = this.push.bind({
      gateway: id,
      scope: this.deps.scope(id),
      http: service.http,
      writable: () => !this.open.has(id) && !this.deps.readOnly(id),
      generation: (profile) => this.deps.generation(id, profile),
      warn: () => {},
    })
    try {
      return await work(binding)
    } finally {
      try {
        const { detail } = binding.state()
        if (detail) this.errors.set(id, detail)
        else this.errors.delete(id)
      } finally {
        binding.dispose()
        service.close()
      }
    }
  }
  /** Makes one gateway match the switch. Gateways at the same address take turns. */
  private apply(gateway: Gateway) {
    const key = gateway.base || gateway.id
    const job = (this.queues.get(key) ?? Promise.resolve()).then(async () => {
      const { id } = gateway
      const open = this.open.get(id)
      const entry = this.registration(id)
      const rules = this.rules(id)
      try {
        if (this.read().all === true && alerting(rules?.alerts)) {
          if (this.sending(id) || !this.able(gateway) || (!entry && this.covered(gateway))) return
          if (open) await open.binding.set(true)
          else
            await this.closed(id, async (binding) => {
              binding.presence({ state: 'online', bots: [], markers: rules!.markers, alerts: rules!.alerts })
              await binding.set(true)
            })
        } else if (!entry) {
          // Turning the switch off also clears what an earlier attempt said.
          if (this.read().all === false) await open?.binding.set(false)
        } else if (this.read().all === true && entry.enabled && !rules) {
          // An older version registered it and no window has reported its rules yet. It still works, so it stays.
        } else if (this.read().all !== undefined || !entry.enabled) {
          if (open) await open.binding.set(false)
          else if (!this.deps.sleeping(id)) await this.closed(id, (binding) => binding.set(false))
        }
      } catch {
        this.errors.set(id, failed)
      }
    })
    this.queues.set(key, job)
    return job.finally(() => {
      if (this.queues.get(key) === job) this.queues.delete(key)
    })
  }
  private applyAll(first?: string) {
    // The asking gateway goes first, so macOS asks for permission once.
    const rows = [...this.list()].sort((a, b) => Number(b.id === first) - Number(a.id === first))
    return mapLimited(rows, MAX_PUSH_CONCURRENCY, (row) => this.apply(row))
  }
  status(id: string): MacPushOverview {
    const open = this.open.get(id)
    if (!open) throw Error('The gateway changed. Open Notifications again.')
    const rows = this.list()
    const on = this.on()
    const gateways = rows.map((row) => ({ id: row.id, name: row.name, state: this.state(row) }))
    const own = open.binding.state()
    // The list already says what a gateway without the add-on or connection is waiting for.
    const state = gateways.find((row) => row.id === id)?.state
    const quiet = on && !!state && !['failed', 'removing'].includes(state)
    return {
      ...own,
      ...this.push.totals(),
      detail: quiet
        ? ''
        : own.detail || (on ? '' : (rows.map((row) => this.error(row.id)).find(Boolean) ?? '')),
      pending: gateways.some((row) => row.state === 'removing'),
      on,
      ready: rows.some((row) => this.able(row)),
      partial:
        on &&
        this.read().all === undefined &&
        rows.some((row) => !this.registration(row.id) && !this.covered(row)),
      gateways,
    }
  }
  /** Asks every gateway that could be registered whether it can alert a Mac. Shares nothing. */
  async check(id: string): Promise<MacPushOverview> {
    const rows = this.list().filter((row) => this.able(row))
    if (!rows.length) throw Error('Connect to your gateway first.')
    const results = await mapLimited<Gateway, PromiseSettledResult<{ supported?: boolean }>>(
      rows,
      MAX_PUSH_CONCURRENCY,
      async (row) => {
        try {
          const open = this.open.get(row.id)
          if (open) return { status: 'fulfilled', value: await open.binding.check() }
          const service = this.deps.connect(row.id)
          try {
            const supported = await this.push.supports(
              service.http,
              Object.fromEntries(this.rules(row.id)!.markers.map((m) => [m.profile, 0])),
            )
            return { status: 'fulfilled', value: { supported } }
          } finally {
            service.close()
          }
        } catch (reason) {
          return { status: 'rejected', reason }
        }
      },
    )
    const supported = results.some((r) => r.status === 'fulfilled' && r.value.supported === true)
    const own = results[rows.findIndex((row) => row.id === id)] ?? results[0]
    if (!supported && own.status === 'rejected') throw own.reason
    return { ...this.status(id), supported }
  }
  async set(id: string, on: boolean): Promise<MacPushOverview> {
    if (typeof on !== 'boolean') throw Error('Choose a notification setting.')
    const before = this.read()
    this.write({ ...before, all: on })
    if (!on) for (const [gateway] of this.errors) this.errors.delete(gateway)
    await this.applyAll(id)
    // Nothing registered: the switch stays off and the page says why.
    if (on && !this.list().some((row) => this.registration(row.id)?.enabled))
      this.write({ ...this.read(), all: before.all })
    this.deps.changed()
    return this.status(id)
  }
  /** After a launch or a wake: finish what a closed gateway could not confirm. */
  async reconcile() {
    try {
      await mapLimited(
        this.list().filter(({ id }) => !this.open.has(id)),
        MAX_PUSH_CONCURRENCY,
        (row) => this.apply(row),
      )
    } catch {
      /* A locked Keychain is reported by the page. */
    }
    this.deps.changed()
  }
  forget(id: string) {
    this.errors.delete(id)
    try {
      const { [id]: gone, ...rules } = this.read().rules
      if (gone) this.write({ ...this.read(), rules })
    } catch {
      /* Its rules match no other sign-in. */
    }
  }
  private remember(id: string, snapshot: GatewaySnapshot) {
    const { alerts } = snapshot
    if (!alerts || typeof alerts.notifications !== 'boolean' || !Array.isArray(alerts.disabledAlerts)) return
    const prior = this.rules(id)
    // An offline roster is empty. Keep the last known Bots and take the new choices.
    const listed = snapshot.state === 'online' && snapshot.markers.length
    const markers = listed
      ? snapshot.markers
          .filter((m) => Number.isSafeInteger(m.mutedUntil))
          .map(({ profile, mutedUntil }) => ({ profile, mutedUntil, through: 0, unread: false }))
      : prior?.markers
    if (!markers) return
    const { notifications, disabledAlerts, projectNotify, outside } = alerts
    const next: Rules = {
      scope: this.deps.scope(id),
      markers,
      alerts: {
        notifications,
        disabledAlerts: [...disabledAlerts],
        ...(projectNotify ? { projectNotify } : {}),
        ...(outside === false ? { outside } : {}),
      },
    }
    if (JSON.stringify(next) !== JSON.stringify(prior))
      this.write({ ...this.read(), rules: { ...this.read().rules, [id]: next } })
  }
  bind(context: PushContext) {
    const id = context.gateway
    const binding = this.push.bind(context)
    const own: Open = { binding, writable: context.writable, online: false, attempt: '' }
    this.open.set(id, own)
    return {
      ...binding,
      presence: (snapshot: GatewaySnapshot) => {
        if (this.open.get(id) !== own) return
        own.online = snapshot.state === 'online'
        try {
          this.remember(id, snapshot)
        } catch {
          /* The window still registers itself below. */
        }
        binding.presence(snapshot)
        if (!own.online) own.attempt = ''
        const attempt = JSON.stringify([
          own.online,
          snapshot.alerts?.notifications,
          snapshot.alerts?.disabledAlerts,
        ])
        if (!own.online || !alerting(snapshot.alerts) || attempt === own.attempt) return
        own.attempt = attempt
        // A gateway that signs in or connects later follows the same switch.
        try {
          const gateway = this.list().find((row) => row.id === id)
          if (gateway && this.read().all === true && !this.registration(id)?.enabled)
            void this.apply(gateway).then(() => this.deps.changed())
        } catch {
          /* A locked Keychain is reported by the page. */
        }
      },
      dispose: () => {
        if (this.open.get(id) === own) this.open.delete(id)
        binding.dispose()
      },
    }
  }
}
