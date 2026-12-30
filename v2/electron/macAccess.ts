import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { AuthenticatedFetch } from './remoteTransport'
import {
  accessGrants,
  accessKinds,
  isAccessKind,
  macSharing,
  type AccessGrant,
  type AccessKind,
  type AccessView,
  type MacAccessInput,
  type MacMail,
  type MacRequestEvent,
} from '../src/shared/macAccess'
import { record, string } from '../src/shared/identity'
import type { MacAlarms } from './macAlarms'
import { GatewayHttpError, type GatewayHttp } from './gatewayHttp'
import { PrivateRecord, type SecureCipher } from './privateRecord'
import {
  accessWire,
  failed,
  mailDraft,
  nativeReply,
  requestOf,
  scopesFor,
  unavailable,
  validArguments,
  validGrants,
  type DeviceReply,
  type DeviceRequest,
  type StoredMail,
} from './macRequests'

type Data = {
  device: string
  revision: string
  grants: AccessGrant[]
  since: number
  registered: boolean
  recent: MacRequestEvent[]
  drafts: StoredMail[]
  // A gateway can repeat a pending request after a connection failure. This
  // ledger is separate from clearable recent activity and contains no payloads.
  // Preserve the encrypted record's original key. Reads expire after the
  // gateway retry window, changes and transfers stay protected for a day.
  writes: { id: string; at: number; read?: boolean }[]
}
function valid(raw: unknown): raw is Data {
  const d = record(raw)
  return (
    /^[a-f0-9-]{36}$/.test(string(d.device)) &&
    typeof d.revision === 'string' &&
    validGrants(d.grants) &&
    typeof d.since === 'number' &&
    Number.isSafeInteger(d.since) &&
    d.since >= 0 &&
    typeof d.registered === 'boolean' &&
    Array.isArray(d.drafts) &&
    Array.isArray(d.writes) &&
    d.writes.every(
      (entry) => /^[a-f0-9]{32}$/.test(string(record(entry).id)) && Number.isSafeInteger(record(entry).at),
    ) &&
    Array.isArray(d.recent)
  )
}
export const accountDigest = (value: string) => createHash('sha256').update(value).digest('hex')
export function macFile(dir: string, identity: string, cipher: SecureCipher) {
  return new PrivateRecord(join(dir, 'device-access', accountDigest(identity)), cipher, valid)
}
export type MacBridge = (request: Record<string, unknown>) => Promise<Record<string, unknown>>
type Host = {
  file: Pick<PrivateRecord<Data>, 'read' | 'write'>
  native?: MacBridge
  http: GatewayHttp
  account: string
  writable: () => boolean
  visible: () => boolean
  approve: () => Promise<void>
  privacy: (kind: AccessKind) => Promise<void>
  updated?: (draft?: MacMail) => void
  alarms?: Pick<MacAlarms, 'answer' | 'view' | 'stop' | 'cancel'>
  /** True when APNs push wake is active for this gateway, allowing slower fallback polling. */
  pushActive?: () => boolean
}
const route = '/api/plugins/hermes-hq-push/device-access/'
// Removing a saved account is possible with its window closed or offline.
// Only contact the same account when it previously registered this Mac.
export async function forgetMacAccess(file: Pick<PrivateRecord<Data>, 'read'>, request: AuthenticatedFetch) {
  try {
    const saved = file.read()
    if (!saved?.registered) return true
    const response = await request(route + saved.device, {
      method: 'DELETE',
      credentials: 'omit',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    if (response.redirected) return false
    if (response.status === 204 || response.status === 404) return true
    if (!response.ok) return false
    return record(await response.json()).ok === true
  } catch {
    return false
  }
}

// A cloud photograph or a calendar backend can hang after the user has
// already stopped sharing. Detach the waiter, suppress late answers, and
// keep all subsequently issued writes protected by the local ledger.
export function callMac(native: MacBridge, request: Record<string, unknown>, signal?: AbortSignal) {
  const token = request.action === 'perform' ? randomUUID() : undefined
  const timeout = request.action === 'status' ? 4000 : request.action === 'authorize' ? 65000 : 45000
  const remaining = token && typeof request.expires === 'number' ? request.expires - Date.now() : timeout
  const limit = AbortSignal.timeout(Math.max(1, Math.min(timeout, remaining)))
  const stop = signal ? AbortSignal.any([limit, signal]) : limit
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const expired = () => reject(Error('The Mac service timed out or access changed. Try again.'))
    if (stop.aborted) return expired()
    const end = () => {
      expired()
      if (token) void native({ action: 'cancel', token }).catch(() => {})
    }
    stop.addEventListener('abort', end, { once: true })
    void native(token ? { ...request, token } : request)
      .then(resolve, reject)
      .finally(() => stop.removeEventListener('abort', end))
  })
}

const denied = 'Device Access is paused on this Mac. Check the account and read-only setting.'
const changed = 'Device Access changed. Reload it and review your choices.'
const missing = 'Install or update Hermes HQ Push on the gateway to use Device Access.'
const localOnly = 'Sharing is off on this Mac. Reconnect to remove this Mac from the gateway.'
const disconnected = 'Could not reach Device Access. Reconnect and check the gateway plugin.'
const stamp = () => Date.now()
const day = 86400000
const requestLifetime = 600000
const changes = new Set(['reminders.create', 'reminders.update', 'calendar.create', 'alarms.set', 'alarms.timer', 'alarms.cancel', 'music.control', 'drafts.create'])
/** Nothing in System Settings guards these. */
const ownKinds: AccessKind[] = ['drafts', 'alarms']
const expired = (request: DeviceRequest, since: number) => {
  const now = stamp()
  return (
    !request.created ||
    request.created < since ||
    request.created + requestLifetime <= now ||
    request.created > now + 30000
  )
}
function permitted(kind: AccessKind, permission: unknown, scopes: string[]) {
  if (permission === 'allowed') return true
  if (permission !== 'limited') return false
  switch (kind) {
    case 'contacts':
    case 'photos':
      return true
    case 'calendar':
      return scopes.includes('write') && !scopes.includes('read')
    case 'location':
      return !scopes.includes('locked')
    default:
      return false
  }
}
function empty(): Data {
  return {
    device: randomUUID(),
    revision: randomUUID(),
    grants: [],
    since: 0,
    registered: false,
    drafts: [],
    recent: [],
    writes: [],
  }
}

export class MacAccess {
  private cached?: Data
  private notice = ''
  private generation = 0
  private session = randomUUID()
  private synced = ''
  private task?: Promise<void>
  private interval?: ReturnType<typeof setInterval>
  private intervalMs = 0
  private pushOn = false
  private idlePolls = 0
  private closed = false
  private saving = false
  private lifecycle = new AbortController()
  private prepared?: StoredMail
  private composing = new Set<string>()
  private writable() {
    if (this.closed) return false
    try {
      return this.host.writable()
    } catch {
      return false
    }
  }
  private get data() {
    return (this.cached ??= this.host.file.read() ?? empty())
  }
  private save(patch: Partial<Data>) {
    const next = { ...this.data, ...patch }
    this.host.file.write(next)
    this.cached = next
  }
  constructor(private host: Host) {}
  private pruneDrafts() {
    const drafts = this.data.drafts.filter((draft) => stamp() - draft.at < day)
    if (drafts.length !== this.data.drafts.length) this.save({ drafts })
  }
  /** Informs polling cadence whether APNs wake is active for this gateway. */
  setPushActive(active: boolean) {
    this.pushOn = active
    if (this.interval) this.syncInterval()
  }
  private nextPollMs() {
    const push = this.pushOn || this.host.pushActive?.() === true
    if (push && this.idlePolls > 0) return 60_000
    return 12_000
  }
  private syncInterval() {
    if (this.closed) return
    const desired = this.nextPollMs()
    if (this.interval && this.intervalMs === desired) return
    clearInterval(this.interval)
    this.intervalMs = desired
    this.interval = setInterval(() => void this.poll(), desired)
    this.interval.unref?.()
  }
  // A disabled account has no timers, no network traffic and no permission requests.
  start(immediate = true) {
    if (this.closed || !this.host.native || !this.writable() || this.interval) return
    try {
      this.pruneDrafts()
      if (!this.data.grants.length && !this.data.registered) return
      this.syncInterval()
      if (immediate) void this.poll()
    } catch {
      /* A locked Keychain stays locked. The settings page shows the error. */
    }
  }
  pause() {
    ++this.generation
    this.session = randomUUID()
    this.lifecycle.abort()
    this.lifecycle = new AbortController()
    this.idlePolls = 0
    clearInterval(this.interval)
    this.interval = undefined
    this.intervalMs = 0
    this.synced = ''
  }
  close() {
    this.pause()
    this.closed = true
  }
  private ensure(generation: number) {
    if (this.closed || this.generation !== generation || !this.writable()) throw Error(denied)
  }
  private async view(): Promise<AccessView> {
    const permissions: AccessView['permissions'] = {}
    const native = this.host.native
    if (native) {
      const result = await callMac(native, { action: 'status' }).catch(() => ({}) as Record<string, unknown>)
      for (const kind of accessKinds) {
        const value = result[kind]
        permissions[kind] =
          value === 'allowed' || value === 'limited' || value === 'unknown' || value === 'denied'
            ? value
            : 'unavailable'
      }
      permissions.alarms = this.host.alarms ? 'allowed' : 'unavailable'
    }
    this.pruneDrafts()
    const { revision, grants, recent, drafts } = this.data
    return structuredClone({
      revision,
      grants,
      recent,
      drafts: drafts.map(({ attachments, ...draft }) => ({
        ...draft,
        ...(attachments && { attachments: attachments.map(({ name, bytes }) => ({ name, bytes })) }),
      })),
      alarms: this.host.alarms?.view(accountDigest(this.host.account)) ?? [],
      available: !!native,
      permissions,
      notice: this.notice || undefined,
    })
  }
  async run(q: MacAccessInput): Promise<AccessView> {
    if (this.closed) throw Error(denied)
    if (q.action === 'compose' || q.action === 'discard') this.pruneDrafts()
    const current = this.data
    switch (q.action) {
      case 'status':
        break
      case 'privacy':
        if (!isAccessKind(q.kind) || ownKinds.includes(q.kind)) throw Error('Choose an available permission.')
        await this.host.privacy(q.kind)
        break
      case 'stop':
        await this.change([], current.revision)
        break
      case 'save':
        if (!validGrants(q.grants) || q.revision !== current.revision) throw Error(changed)
        await this.change(
          accessGrants.filter((k) => q.grants.includes(k)),
          q.revision,
        )
        break
      case 'clear':
        this.save({ recent: [] })
        break
      case 'discard':
      case 'compose': {
        const draft = current.drafts.find((item) => item.id === q.id)
        if (!draft) throw Error('This draft is no longer available.')
        if (q.action === 'discard')
          this.save({ drafts: current.drafts.filter((item) => item.id !== draft.id) })
        else {
          this.ensure(this.generation)
          if (!this.host.native || this.composing.has(draft.id)) throw Error(draft.kind === 'text' ? 'Check this draft in Messages.' : 'Check this draft in Mail.')
          this.composing.add(draft.id)
          try {
            const result = await callMac(
              this.host.native,
              { action: 'compose', draft },
              this.lifecycle.signal,
            )
            if (result.status !== 'done') throw Error(draft.kind === 'text' ? 'Set up Messages on this Mac and try again.' : 'Open a mail app on this Mac and try again.')
          } finally {
            this.composing.delete(draft.id)
          }
        }
        break
      }
      case 'alarmStop':
      case 'alarmCancel':
        if (typeof q.id !== 'string') throw Error('That alarm wasn’t found.')
        this.host.alarms?.[q.action === 'alarmStop' ? 'stop' : 'cancel'](accountDigest(this.host.account), q.id)
        break
      case 'sync':
        this.ensure(this.generation)
        this.synced = ''
        await this.poll()
        break
      default:
        throw Error('Choose a Device Access action.')
    }
    return this.view()
  }
  private async change(grants: AccessGrant[], revision: string) {
    const native = this.host.native
    const more = grants.filter((key) => !this.data.grants.includes(key))
    // Stop is always available, including during a grant prompt or an offline period.
    if (grants.length) {
      if (!native) throw Error('Use the installed Mac app to share device data.')
      if (this.saving) throw Error('Wait for the current access change to finish.')
      this.saving = true
      const generation = this.generation
      try {
        this.ensure(generation)
        if (more.length) {
          await this.host.approve()
          this.ensure(generation)
          for (const kind of accessKinds) {
            if (ownKinds.includes(kind) || !more.some((key) => key.startsWith(kind + '.'))) continue
            const scopes = grants.filter((key) => key.startsWith(kind + '.')).map((key) => key.split('.')[1])
            const { permission } = await callMac(
              native,
              { action: 'authorize', kind, scopes },
              this.lifecycle.signal,
            )
            this.ensure(generation)
            if (!permitted(kind, permission, scopes))
              throw Error('Allow ' + macSharing[kind].title + ' access in System Settings, then try again.')
          }
        }
        if (this.data.revision !== revision) throw Error(changed)
      } finally {
        this.saving = false
      }
    }
    this.pause()
    this.save({ grants, revision: randomUUID(), since: stamp() })
    this.host.updated?.()
    this.notice = grants.length ? 'Waiting to connect to the gateway.' : this.data.registered ? localOnly : ''
    if (this.writable()) {
      const generation = this.generation
      await this.poll()
      if (generation === this.generation) this.start(false)
    }
  }
  private waking = false
  async wake() {
    if (this.waking || !this.interval || !this.writable() || !this.data.grants.length) return
    this.waking = true
    const generation = this.generation
    try {
      await this.task
      if (generation === this.generation && this.interval) await this.poll()
    } finally { this.waking = false }
  }
  private async poll() {
    if (this.closed || !this.writable()) return
    const generation = this.generation
    if (this.task) {
      const revision = this.data.revision
      await this.task
      if (
        !this.task &&
        generation === this.generation &&
        this.synced !== revision &&
        revision === this.data.revision &&
        !this.closed &&
        this.writable()
      )
        await this.poll()
      return
    }
    this.task = this.check(generation)
      .catch((e) => {
        if (this.closed || this.generation !== generation) return
        this.notice = !this.data.grants.length
          ? localOnly
          : e instanceof GatewayHttpError && e.status === 404
            ? missing
            : disconnected
      })
      .finally(() => {
        this.task = undefined
      })
    return this.task
  }
  private async check(generation: number) {
    const { grants, device, revision } = this.data
    const call = (method: 'POST' | 'DELETE' | 'PUT', suffix = '', body?: unknown) => {
      this.ensure(generation)
      return this.host.http({
        profile: 'default',
        method,
        path: route + device + suffix,
        body,
        timeout: 16000,
      })
    }
    if (!grants.length) {
      if (this.data.registered) {
        const result = await call('DELETE').catch((error) => {
          if (error instanceof GatewayHttpError && error.status === 404) return { ok: true }
          throw error
        })
        this.ensure(generation)
        // gatewayHttp returns an empty object for a successful 204.
        if (Object.keys(result).length && result.ok !== true) throw Error(disconnected)
        this.save({ registered: false })
      }
      this.notice = ''
      this.synced = revision
      clearInterval(this.interval)
      this.interval = undefined
      this.intervalMs = 0
      return
    }
    if (!this.host.native) throw Error(denied)
    if (revision !== this.synced) {
      // Record a possible registration before sending. A lost reply must
      // still be followed by a DELETE when access is switched off.
      if (!this.data.registered) this.save({ registered: true })
      const result = await call('PUT', '', {
        access: accessWire(grants),
        account: accountDigest(this.host.account),
        name: 'Mac',
        platform: 'mac',
      })
      this.ensure(generation)
      if (result.ok !== true) throw Error(disconnected)
      // The plugin normalizes switches and may not know a new capability.
      // Compare enabled values only, since it can also add disabled keys.
      const enabled = Object.entries(record(result.access)).flatMap(([kind, fields]) =>
        Object.entries(record(fields))
          .filter(([, value]) => value === true)
          .map(([key]) => kind + '.' + key),
      )
      if (enabled.length !== grants.length || !grants.every((key) => enabled.includes(key)))
        throw new GatewayHttpError(404, missing)
      this.synced = revision
    }
    const pending = await call('POST', '/pending', {})
    this.ensure(generation)
    if (!Array.isArray(pending.requests)) throw Error(disconnected)
    this.notice = ''
    const batch = new Map<string, DeviceRequest>()
    const conflicts = new Set<string>()
    // Limit work to the first page, but check the entire response for a
    // conflicting version of any ID we might act on, including malformed ones.
    for (const [index, item] of pending.requests.entries()) {
      const id = string(record(item).id)
      const previous = batch.get(id)
      if (index >= 20 && !previous) continue
      const request = requestOf(item)
      if (!request || (previous && !isDeepStrictEqual(previous, request))) conflicts.add(id)
      else if (!previous) batch.set(id, request)
    }
    if (batch.size === 0) this.idlePolls++
    else this.idlePolls = 0
    if (this.interval) this.syncInterval()
    let dirty = false
    const flushBatch = () => {
      if (!dirty) return
      dirty = false
      this.host.file.write(this.data)
    }
    try {
      for (const request of batch.values()) {
        this.ensure(generation)
        const { id, profile, op } = request
        const at = stamp()
        const kept = this.data.writes.filter((entry) => at - entry.at < (entry.read ? 660000 : day))
        let entry: MacRequestEvent | undefined
        let response: DeviceReply
        if (kept.some((item) => item.id === id))
          response = failed('Already handled on this Mac. Check before repeating the request.')
        else if (kept.length >= 4096) response = unavailable('Too many requests on this Mac.')
        else {
          const isReadOnly = !changes.has(op) && op !== 'photos.get'
          entry = { at, profile, op, outcome: 'undelivered' }
          const patch: Partial<Data> = {
            recent: [entry, ...this.data.recent].slice(0, 40),
            writes: [...kept, { id, at, read: isReadOnly }],
          }
          if (!isReadOnly) {
            // Reserve durably on disk BEFORE any side effect, including a photo transfer.
            // A pause, crash or loss of the result still leaves a redacted local receipt.
            this.save(patch)
            dirty = false
          } else {
            this.cached = { ...this.data, ...patch }
            dirty = true
          }
          response = conflicts.has(id)
            ? failed('Conflicting requests. Ask again.')
            : await this.answer(request, generation)
          if (op === 'drafts.create') dirty = false
        }
        this.ensure(generation)
        let delivered = false
        try {
          if (op === 'location.get' && !this.host.visible() && !grants.includes('location.locked'))
            response = unavailable('Open HQ Bot on this Mac to share location.')
          if (response.status === 'done' && expired(request, this.data.since))
            response = unavailable('This request expired. Check before repeating the request.')
          if (response.file) {
            const upload = await call('POST', '/files/' + id, response.file)
            this.ensure(generation)
            if (upload.ok !== true || upload.accepted === false)
              response = failed('The photo could not be shared.')
          }
          const result = await call('POST', '/results/' + id, {
            status: response.status,
            result: response.result,
            error: response.error,
          })
          this.ensure(generation)
          delivered =
            result.ok === true &&
            result.accepted !== false &&
            (!result.status || result.status === response.status)
        } catch {
          this.ensure(generation)
        }
        if (!delivered) this.notice = 'A request could not be confirmed. Check Recent requests.'
        if (!entry) continue
        const count = response.result?.count
        const completed: MacRequestEvent = {
          ...entry,
          outcome: !delivered ? 'undelivered' : response.status === 'done' ? 'answered' : response.status,
          ...(typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? { count } : {}),
        }
        this.cached = {
          ...this.data,
          recent: this.data.recent.map((row) => (row === entry ? completed : row)),
        }
        dirty = true
        const draft = this.prepared
        this.prepared = undefined
        this.host.updated?.(response.status === 'done' ? draft : undefined)
      }
    } finally {
      if (dirty && !this.closed && this.generation === generation && this.writable()) {
        try {
          flushBatch()
        } catch {
          /* Locked Keychain or write failure will be surfaced on next operation. */
        }
      }
    }
  }
  private async answer(r: DeviceRequest, generation: number): Promise<DeviceReply> {
    this.ensure(generation)
    const { grants, since } = this.data
    if (expired(r, since)) return unavailable('This request expired. Ask again.')
    let scopes = scopesFor(r, grants, this.host.visible())
    if (!scopes.length) return unavailable('This Mac is not sharing that information.')
    if (!validArguments(r))
      return failed(
        r.op === 'drafts.create'
          ? 'These attachments are unavailable. Use up to five inline files totaling 96 KB and check the email fields.'
          : 'Check the request details and try again.',
      )
    try {
      if (r.op === 'drafts.create') {
        this.pruneDrafts()
        if (this.data.drafts.length >= 20) return unavailable('Review existing drafts on this Mac first.')
        let draft: StoredMail
        try {
          draft = mailDraft(r)
        } catch {
          return failed(r.args.kind === 'text' ? 'That draft needs someone to send it to and words to send.' : 'Check the email recipients, subject and body.')
        }
        this.save({ drafts: [draft, ...this.data.drafts] })
        this.prepared = draft
        return {
          status: 'done',
          result: {
            draft: 'waiting',
            kind: draft.kind ?? 'email',
            note: 'Waiting for review on this Mac. Only the user can send it.',
          },
        }
      }
      if (r.op.startsWith('alarms.'))
        return this.host.alarms?.answer(accountDigest(this.host.account), r.profile, r.op, r.args) ??
          unavailable('Alarms are unavailable on this Mac.')
      const kind = r.op.split('.')[0] as AccessKind
      const native = this.host.native!
      const signal = this.lifecycle.signal
      const permission = async () => (await callMac(native, { action: 'status', kind }, signal))[kind]
      const before = await permission()
      this.ensure(generation)
      const blocked = unavailable('Check permissions in System Settings on this Mac.')
      if (kind === 'calendar' && before === 'limited') {
        if (r.op !== 'calendar.create' || r.args.calendar !== undefined) return blocked
        // A downgrade can leave a saved read grant. Never use it with write-only EventKit access.
        scopes = ['write']
      }
      if (kind === 'location') {
        if (!this.host.visible() && (!scopes.includes('locked') || before !== 'allowed')) return blocked
        if (before === 'limited') scopes = scopes.filter((scope) => scope !== 'locked')
      }
      if (!permitted(kind, before, scopes)) return blocked
      if (expired(r, since)) return unavailable('This request expired. Ask again.')
      const raw = await callMac(
        native,
        {
          action: 'perform',
          expires: r.created + requestLifetime,
          op: r.op,
          scopes,
          args: r.args,
          device: accountDigest(
            JSON.stringify([
              this.host.account,
              this.data.device,
              this.session,
              this.data.revision,
              r.profile,
            ]),
          ),
        },
        signal,
      )
      if (raw.status === 'done' && (await permission()) !== before) return blocked
      if (kind === 'location' && !this.host.visible() && !scopes.includes('locked')) return blocked
      this.ensure(generation)
      return nativeReply(raw, r, scopes)
    } catch {
      return failed(
        changes.has(r.op)
          ? 'The Mac could not confirm the change. Check before repeating the request.'
          : 'The Mac could not complete this request.',
      )
    }
  }
}
