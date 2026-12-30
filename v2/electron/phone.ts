import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { record } from '../src/shared/identity'
import {
  activeCall,
  reviewPhonePlan,
  type PhoneCall,
  type PhoneChoices,
  type PhoneInput,
  type PhoneResponse,
  type PhonePlan,
  type PhoneScope,
} from '../src/shared/phone'
import { phoneResultMessage, resultDue } from '../src/shared/phoneResults'
import { PrivateRecord, type SecureCipher } from './privateRecord'
import {
  destinationList,
  phoneRates,
  planSetup,
  setupStatus,
  verifyPhone,
  type PhoneAccount,
} from './phoneSetup'
import {
  awaitingStop,
  checkCall,
  guideCall,
  outcome,
  phoneDeadline,
  type StopReason,
  type StoredCall,
} from './phoneCall'
import { digest, PhoneDenied, phoneGreeting, samplehost, ringSeconds, callSeconds } from './samplehost'

type Data = { account?: PhoneAccount; records: StoredCall[] }
type Ticket = { root: string; expires: number; revision: string } & (
  { action: 'apply'; choices: PhoneChoices } | { action: 'dial'; sid: string; plan: PhonePlan }
)
const stale = 'This review expired or changed. Review the details again.'
const interrupted = 'The provider did not confirm the dial. Check samplehost before placing another call.'
const stopUnconfirmed = 'End request unconfirmed. Check samplehost or try End call again.'
const storageWarning = 'This Mac couldn’t save the call update. Keep HQ open and check secure storage.'
const valid = (v: unknown): v is Data => {
  const obj = record(v)
  return (
    (!obj.account || typeof record(obj.account).key === 'string') &&
    Array.isArray(obj.records) &&
    obj.records.length <= 50 &&
    obj.records.every(
      (row) =>
        typeof row?.call?.id === 'string' &&
        Array.isArray(row.call.transcript) &&
        typeof row.root === 'string',
    )
  )
}
export function phoneFile(dir: string, identity: string, cipher: SecureCipher) {
  return new PrivateRecord(join(dir, 'phone', digest(identity)), cipher, valid)
}
export function assertPhoneIdle(
  file: Pick<PrivateRecord<Data>, 'read'> & { peek?: PrivateRecord<Data>['peek'] },
  profile?: string,
) {
  const data = file.peek ? file.peek() : file.read()
  if (
    data?.records.some(({ call }) =>
      activeCall(call.state) && (profile === undefined || call.profile === profile))
  )
    throw Error('End the phone call and check its status before making this change.')
}
function same(r: StoredCall, root: string, q: PhoneScope) {
  return r.root === root && r.call.profile === q.profile && r.call.sid === q.sid
}
function needsCheck(row: StoredCall) {
  return (
    row.control &&
    (activeCall(row.call.state) ||
      (row.call.late && Date.now() - (row.settledAt ?? row.call.updated) < 60000))
  )
}
function saveRows(data: Data) {
  data.records = data.records.slice(0, 50)
  for (const row of data.records) {
    if (row.call.transcript.length > 300) row.call.truncated = true
    row.call.transcript = row.call.transcript.slice(-300)
    row.notes = row.notes?.slice(-300)
  }
  return data
}

export class Phone {
  private reviews = new Map<string, Ticket>()
  private pending = false
  private closed = false
  private checking = new Map<string, Promise<PhoneResponse>>()
  private stopping = new Map<string, Promise<PhoneResponse>>()
  private watcher?: { id: string; timer: NodeJS.Timeout }
  private endOnConnect = new Set<string>()
  private dialing = new Set<string>()
  /** Told while a placed call is being followed, so this Mac does not sleep through its questions. */
  live: (active: boolean) => void = () => {}
  private unsaved?: StoredCall
  constructor(
    private file: Pick<PrivateRecord<Data>, 'check' | 'read' | 'write'> & { peek?: PrivateRecord<Data>['peek'] },
    private owner: (profile: string) => string | undefined,
    private approve: () => Promise<void>,
    private portal: () => Promise<void>,
    private writable: () => boolean,
    private client = (key: string) => new samplehost(key),
    /** A live call's assistant started or stopped waiting for the person. */
    private asked: (call: PhoneCall) => void = () => {},
  ) {}
  private asking?: string
  private tellQuestion(call: PhoneCall) {
    const question = activeCall(call.state) ? call.question?.id : undefined
    const next = question && JSON.stringify([call.id, question])
    if (next === this.asking) return
    this.asking = next
    if (!this.closed) this.asked(next ? call : { ...call, question: undefined })
  }
  // Supervision belongs to one gateway window. Resume it on roster load
  // even when another chat, a dashboard or Settings opens first.
  resume() {
    if (this.closed) return
    try {
      this.watch(this.read())
    } catch {
      // A locked Keychain can be retried on the next roster or phone read.
    }
  }
  /** Phone calls can be placed from this chat's Bot now. */
  ready(profile: string) {
    try {
      const data = this.file.peek ? this.file.peek() : this.file.read()
      return this.writable() && !!this.owner(profile) && !!data?.account?.setup
    } catch {
      // A locked Keychain cannot place a call either.
      return false
    }
  }
  assertIdle(profile: string) {
    if (this.pending) throw Error('Finish the current phone request first.')
    assertPhoneIdle(this.file, profile)
  }
  leavingCall() {
    if (this.dialing.size || this.stopping.size || this.unsaved) return true
    try {
      const data = this.file.peek ? this.file.peek() : this.file.read()
      return !!data?.records.some(({ call }) => activeCall(call.state))
    } catch {
      // Never claim that it is safe to leave if the call record is locked.
      return true
    }
  }
  close() {
    this.closed = true
    this.live(false)
    this.reviews.clear()
    clearTimeout(this.watcher?.timer)
    this.watcher = undefined
  }
  // The intent must be durable before dialing or guiding. Once the provider
  // has a call, a failed write must never discard its handle or block End.
  private saveCall(data: Data, row: StoredCall) {
    this.tellQuestion(row.call)
    try {
      this.file.write(saveRows(data))
      this.unsaved = undefined
    } catch (error) {
      if (this.unsaved && row.call.id !== this.unsaved.call.id) throw error
      this.unsaved = structuredClone(row)
      return storageWarning
    }
  }
  private read() {
    const data: Data = this.file.read() ?? { records: [] }
    const pending = this.unsaved
    if (pending) {
      const index = data.records.findIndex(
        (row) =>
          row.call.id === pending.call.id &&
          same(row, pending.root, pending.call) &&
          row.credential === pending.credential &&
          activeCall(row.call.state),
      )
      if (index >= 0 && data.account && digest(data.account.key) === pending.credential) {
        const row = structuredClone(pending)
        data.records[index] = row
        this.saveCall(data, row)
      } else this.unsaved = undefined
    }
    for (const row of data.records) {
      if (row.call.state === 'dialing' && !row.control && !this.dialing.has(row.call.id)) {
        row.call.state = 'uncertain'
        row.call.unconfirmed = true
        row.call.detail = interrupted
      }
      if (row.call.state === 'ending' && row.hangup && !row.stopAccepted && !this.stopping.has(row.call.id))
        row.call.detail ??= stopUnconfirmed
    }
    return data
  }
  private info(data: Data): PhoneResponse {
    const row = data.records.find((r) => activeCall(r.call.state))
    const active = row && this.owns(row) ? row.call : undefined
    return {
      connected: !!data.account,
      setup: data.account?.setup,
      sendResults: data.account?.sendResults !== false,
      active: !!row,
      current: active && { profile: active.profile, sid: active.sid, id: active.id },
      ...(this.unsaved ? { notice: storageWarning } : {}),
    }
  }
  /** Turning sending off also cancels every result that has not gone out. Turning it on covers future calls. */
  private share(data: Data, on: boolean): PhoneResponse {
    if (typeof on !== 'boolean') throw Error('Unknown phone request.')
    if (!data.account) throw Error('Connect samplehost in Phone calls first.')
    data.account.sendResults = on ? undefined : false
    if (!on) for (const { call } of data.records) if (call.result === 'waiting') call.result = 'off'
    this.file.write(saveRows(data))
    if (!on && this.unsaved?.call.result === 'waiting') this.unsaved.call.result = 'off'
    return this.info(data)
  }
  /** Hands a finished call's result to its chat. It is saved as sent first, so it goes out at most once. */
  private claim(data: Data, row: StoredCall): PhoneResponse {
    const { call } = row
    const over = row.settledAt ?? call.ended ?? call.updated
    const ready =
      !!data.account && !this.unsaved && !!row.control && call.result === 'waiting' && !activeCall(call.state) &&
      resultDue(call, { over, changed: row.changedAt, conversation: !!row.conversation }, Date.now())
    if (!ready) return { ...this.info(data), call }
    call.result = 'sent'
    this.file.write(saveRows(data))
    return { ...this.info(data), call, message: phoneResultMessage(call) }
  }
  private owns(row: StoredCall) {
    const { profile } = row.call
    const home = this.owner(profile)
    return !!home && digest([profile, home]) === row.root
  }
  private root(profile: string) {
    if (this.closed) throw Error(stale)
    const home = this.owner(profile)
    if (!home) throw Error('Open the Bot that owns this phone setup.')
    return digest([profile, home])
  }
  private ticket(request: Ticket, heading: string, items: string[], confirm: string) {
    const token = randomUUID()
    // Starting another review invalidates a previous confirmation, even in a detached window.
    this.reviews.clear()
    this.reviews.set(token, request)
    return {
      token,
      heading,
      items,
      confirm,
      expires: request.expires,
      ...(request.action === 'dial' ? { recipient: request.plan.to } : {}),
    }
  }
  // The originating chat can be minimized, unmounted or restored after a
  // restart. Keep the provider's time limit backed up in the main process.
  private watch(data: Data) {
    if (this.closed) return
    this.live(data.records.some((r) => !!r.control && activeCall(r.call.state) && this.owns(r)))
    const credential = data.account && digest(data.account.key)
    const row = data.records.find((r) => needsCheck(r) && r.credential === credential && this.owns(r))
    if (this.watcher?.id === row?.call.id) return
    clearTimeout(this.watcher?.timer)
    this.watcher = undefined
    if (!row) return
    const { id, profile, sid } = row.call
    const remaining = activeCall(row.call.state) ? phoneDeadline(row.call) - Date.now() : 10000
    const timer = setTimeout(
      async () => {
        this.watcher = undefined
        if (this.closed) return
        try {
          const latest = this.read()
          const saved = latest.records.find((r) => r.call.id === id)
          if (!saved || !needsCheck(saved) || !same(saved, this.root(profile), { profile, sid })) return
          // After a dropped stop receipt, read the leg before retrying the same command.
          if (activeCall(saved.call.state) && Date.now() >= phoneDeadline(saved.call) && !saved.hangup)
            await this.stop(saved, latest, saved.stopReason ?? 'limit')
          else if (Date.now() - saved.call.updated >= 8000 || saved.hangup)
            await this.run({ profile, sid, id, action: 'check' })
        } catch {
          // The next foreground read also resumes supervision after a locked device.
        } finally {
          this.resume()
        }
      },
      remaining <= 0 && row.hangup ? 5000 : Math.max(0, Math.min(remaining, 10000)),
    )
    timer.unref?.()
    this.watcher = { id, timer }
  }
  private stop(row: StoredCall, data: Data, reason: StopReason) {
    const { id } = row.call
    const pending = this.stopping.get(id)
    if (pending) return pending
    const task = this.sendStop(row, data, reason).finally(() => this.stopping.delete(id))
    this.stopping.set(id, task)
    return task
  }
  private async sendStop(row: StoredCall, data: Data, reason: StopReason): Promise<PhoneResponse> {
    const { account } = data
    if (!account || row.credential !== digest(account.key) || !row.control || !activeCall(row.call.state))
      throw Error('There is no confirmed active call to end.')
    const waiting = 'End requested. Waiting for confirmation.'
    if (awaitingStop(row) && !row.call.unconfirmed)
      return { ...this.info(data), call: row.call, notice: waiting }
    const command = (row.hangup ??= randomUUID())
    row.stopReason ??= reason
    row.stopRequested = Date.now()
    row.call.state = 'ending'
    row.call.detail = undefined
    row.asked = undefined
    row.call.question = undefined
    this.saveCall(data, row)
    let ended = false,
      failed = false
    try {
      await this.client(account.key).action(row.control, 'hangup', command)
    } catch (e) {
      ended = e instanceof PhoneDenied && e.ended
      failed = !ended
    }
    const latest = this.read()
    const saved = latest.records.find((r) => r.call.id === row.call.id && r.hangup === command)
    if (!saved || !this.owns(saved)) throw Error(stale)
    if (!activeCall(saved.call.state)) return { ...this.info(latest), call: saved.call }
    saved.stopAccepted = !failed
    saved.call.detail = failed ? stopUnconfirmed : undefined
    if (ended) {
      outcome(saved, { is_alive: false }, [])
      saved.call.late = true
    }
    const warning = this.saveCall(latest, saved)
    this.watch(latest)
    if (failed) throw Error(stopUnconfirmed)
    return {
      ...this.info(latest),
      call: saved.call,
      notice: warning || (ended ? undefined : waiting),
    }
  }
  private async update(saved: StoredCall, data: Data, root: string): Promise<PhoneResponse> {
    const { id, profile } = saved.call
    const before = digest(saved)
    if (!data.account || saved.credential !== digest(data.account.key) || !saved.control)
      return {
        ...this.info(data),
        call: saved.call,
        notice:
          saved.call.state === 'uncertain'
            ? interrupted
            : 'Only the saved details are available on this Mac.',
      }
    const notice = await checkCall(this.client(data.account.key), saved)
    if (!data.account.callback) {
      saved.asked = undefined
      saved.call.question = undefined
    }
    if (root !== this.root(profile)) throw Error(stale)
    const latest = this.read()
    const current = latest.records.find((r) => r.call.id === id)
    if (!current) throw Error('Call history changed.')
    // Never let an old poll replace a newer hangup, reply or receipt.
    if (before !== digest(current) || digest(data.account) !== digest(latest.account ?? null))
      return { ...this.info(latest), call: current.call }
    const active = activeCall(current.call.state)
    Object.assign(current, saved)
    if (active) this.saveCall(latest, current)
    else {
      this.tellQuestion(current.call)
      this.file.write(saveRows(latest))
    }
    this.watch(latest)
    if (
      current.call.state === 'ending' &&
      current.stopReason &&
      (current.stopReason !== 'owner' || Date.now() >= phoneDeadline(current.call)) &&
      !current.stopAccepted
    ) {
      try {
        return await this.stop(current, latest, current.stopReason)
      } catch {
        if (!this.owns(current)) throw Error(stale)
        const pending = this.read()
        return {
          ...this.info(pending),
          call: pending.records.find((r) => r.call.id === id)?.call,
          notice: stopUnconfirmed,
        }
      }
    }
    return {
      ...this.info(latest),
      call: current.call,
      notice: this.unsaved ? storageWarning : notice || undefined,
    }
  }

  async run(input: PhoneInput): Promise<PhoneResponse> {
    const q = structuredClone(input)
    const { profile, action } = q
    const root = this.root(profile)
    if (
      ('sid' in q || action === 'review' || action === 'dial') &&
      (!('sid' in q) ||
        typeof q.sid !== 'string' ||
        !q.sid.trim() ||
        q.sid.length > 1024 ||
        /[\x00-\x1f]/.test(q.sid))
    )
      throw Error('Open a saved chat to place a call.')
    const guard = () => {
      if (this.root(profile) !== root) throw Error(stale)
      if (!this.writable()) throw Error('This Mac is read-only.')
    }
    const data = this.read()
    this.watch(data)
    const info = this.info(data)
    const scope = (row: StoredCall) => row.root === root && row.call.profile === profile
    if (q.action === 'status') return info
    if (q.action === 'history')
      return { ...info, calls: data.records.filter((r) => same(r, root, q)).map((r) => r.call) }
    if (q.action === 'recent') return { ...info, calls: data.records.filter(scope).map((r) => r.call) }
    if (q.action === 'cancel') {
      if (q.token && this.reviews.get(q.token)?.root === root) this.reviews.delete(q.token)
      return info
    }
    if (q.action === 'portal') {
      await this.portal()
      return info
    }
    const { account } = data
    if (q.action === 'refresh') {
      if (!account) return info
      const api = this.client(account.key)
      const settings = await setupStatus(api, account, await api.directory())
      if (root !== this.root(profile) || digest(account) !== digest(this.read().account ?? null))
        throw Error(stale)
      return { ...info, ...settings }
    }
    const row = 'id' in q && data.records.find((r) => r.call.id === q.id && same(r, root, q))
    if ('id' in q && !row) throw Error('Open the original chat for this call.')
    if (q.action === 'check' && row) {
      if (this.checking.has(q.id)) return this.checking.get(q.id)!
      const task = this.update(row, data, root).finally(() => this.checking.delete(q.id))
      this.checking.set(q.id, task)
      return task
    }
    // A local stop must work during a read or after read-only mode was enabled.
    if (q.action === 'hangup' && row) {
      if (this.dialing.has(row.call.id) && !row.control && row.call.state === 'dialing') {
        this.endOnConnect.add(row.call.id)
        return { ...info, call: row.call, notice: 'End requested. Waiting for samplehost to confirm the dial.' }
      }
      return this.stop(row, data, 'owner')
    }
    guard()
    // These are one local write each, so they also work while a dial or a review is under way.
    if (q.action === 'sharing') return this.share(data, q.on)
    if (q.action === 'claim' && row) return this.claim(data, row)
    if (q.action === 'unsent' && row) {
      if (row.call.result === 'sent') {
        row.call.result = 'failed'
        this.file.write(saveRows(data))
      }
      return { ...info, call: row.call }
    }
    if (this.pending) throw Error('Wait for the current phone request to finish.')
    this.pending = true
    try {
      if (q.action === 'forget' || q.action === 'remove') {
        if (q.action === 'remove' && !row) throw Error('Open the original chat for this call.')
        const selected =
          q.action === 'remove' ? (r: StoredCall) => same(r, root, q) && r.call.id === q.id : scope
        if (data.records.some((r) => selected(r) && activeCall(r.call.state)))
          throw Error('End the active call first.')
        await this.approve()
        guard()
        const current = this.read()
        if (current.records.some((r) => selected(r) && activeCall(r.call.state))) throw Error(stale)
        current.records = current.records.filter((r) => !selected(r))
        this.file.write(current)
        const calls =
          q.action === 'remove' ? current.records.filter((r) => same(r, root, q)).map((r) => r.call) : []
        return { ...this.info(current), calls }
      }
      if (row) {
        if (q.action === 'intervene') {
          if (!account || digest(account.key) !== row.credential) throw Error(stale)
          await this.run({ action: 'check', profile, id: q.id, sid: q.sid })
          guard()
          const current = this.read()
          const live = current.records.find((r) => r.call.id === q.id && same(r, root, q))
          if (!live?.control || live.credential !== row.credential || current.account?.key !== account.key)
            throw Error(stale)
          const guide = guideCall(live, q.text, q.question, row.guidance)
          if (!guide) return { ...this.info(current), call: live.call }
          this.file.write(current)
          await this.client(account.key).action(
            live.control,
            'ai_assistant_add_messages',
            guide.command,
            guide.messages,
          )
          const latest = this.read()
          const saved = latest.records.find((r) => r.call.id === q.id && same(r, root, q))
          if (!saved) throw Error(stale)
          guide.confirm(saved)
          this.saveCall(latest, saved)
          if (!this.owns(saved)) throw Error(stale)
          return { ...this.info(latest), call: saved.call }
        } else if (q.action === 'acknowledge') {
          if (row.call.state !== 'uncertain' || row.control)
            throw Error('Only an unconfirmed dial can be cleared here.')
          await this.approve()
          guard()
          row.call.state = 'unknown'
          row.call.ended = Date.now()
          row.call.detail = 'You confirmed the call is no longer active in samplehost.'
          row.call.unconfirmed = false
          // Nobody followed this call, so it has no result to send.
          row.call.result = 'off'
        } else if (q.action === 'reported' && !activeCall(row.call.state)) row.call.reported = true
        else throw Error('This action is unavailable for the selected call.')
        const current = this.read()
        const found = current.records.find((r) => r.call.id === row.call.id)
        if (!found) throw Error(stale)
        const result = row.call.result === 'off' ? 'off' : found.call.result
        Object.assign(found, row)
        found.call.result = result
        this.file.write(saveRows(current))
        return { ...this.info(current), call: row.call }
      }
      if (info.active) throw Error('Finish the current call and check its status first.')
      if (q.action === 'connect' || q.action === 'replace') {
        if (q.action === 'connect' && account) throw Error('Disconnect the current phone service first.')
        if (q.action === 'replace' && !account) throw Error(stale)
        const key = q.key?.trim()
        if (!/^[\x21-\x7e]{12,1024}$/.test(key)) throw Error('Enter the API key from your samplehost account.')
        this.file.check()
        await this.approve()
        guard()
        const client = this.client(key)
        const directory = await client.directory()
        const next = { ...account, key }
        if (next.setup) await verifyPhone(client, next)
        guard()
        const current = this.read()
        if (digest(current.account ?? null) !== digest(account ?? null) || this.info(current).active)
          throw Error(stale)
        current.account = next
        this.reviews.clear()
        this.file.write(current)
        return { ...this.info(current), directory, notice: account ? 'API key replaced.' : undefined }
      }
      if (!account) throw Error('Connect samplehost in Phone calls first.')
      const api = this.client(account.key)
      if (q.action === 'disconnect') {
        await this.approve()
        guard()
        this.reviews.clear()
        const current = this.read()
        if (this.info(current).active || digest(account) !== digest(current.account ?? null))
          throw Error(stale)
        current.account = undefined
        // A later account must not send what this one left behind.
        for (const { call } of current.records) if (call.result === 'waiting') call.result = 'off'
        this.file.write(current)
        return this.info(current)
      }
      if (q.action === 'prepare') {
        const { items, revision } = await planSetup(api, account, q.choices)
        guard()
        return {
          ...info,
          review: this.ticket(
            { root, revision, action: 'apply', choices: q.choices, expires: Date.now() + 180000 },
            'Review phone setup',
            items,
            'Apply phone setup',
          ),
        }
      }
      if (q.action === 'review') {
        if (!account.setup) throw Error('Finish setting up Phone calls in Voice & microphone first.')
        const plan = reviewPhonePlan(q.plan, account.setup)
        const { saved, connection, agent, revision } = await verifyPhone(api, account)
        guard()
        return {
          ...info,
          review: this.ticket(
            { root, revision, action: 'dial', sid: q.sid, plan, expires: Date.now() + 120000 },
            'Review call',
            [
              'Call ' + (plan.name ? plan.name + ' · ' : '') + plan.to,
              'From ' + saved.from + ' · ' + saved.label + (saved.owner ? ' for ' + saved.owner : ''),
              ...(plan.callingOwner ? ['Calling you directly.'] : []),
              account.sendResults === false || plan.sendResult === false
                ? 'HQ won’t send this call’s results to chat. You can find them in Call History.'
                : 'Your bot will receive the outcome, answers and transcript.',
              'Purpose · ' + plan.purpose,
              ...(plan.shareNames ? ['Share names with samplehost · ' + [plan.calleeName, plan.botName].filter(Boolean).join(' · ')] : []),
              ...(plan.chatContext ? ['Share chat context with samplehost · ' + plan.chatContext] : []),
              'Opening line · ' + phoneGreeting(plan, saved),
              plan.voicemail ? 'Leave a brief voicemail if needed.' : 'Hang up on voicemail.',
              plan.recording
                ? 'Recording on. Confirm you have permission to record.'
                : 'Audio recording off. samplehost still creates a transcript.',
              'Call events go to ' + connection.webhook.host + '.',
              'Allowed destinations · ' + destinationList(connection.countries),
              ...(!agent.compatible ? ['Realtime models may ignore call instructions or live guidance.'] : []),
              ...(agent.interruptions === false
                ? ['Recipient interruptions are off for this assistant in samplehost.']
                : []),
              ...(account.callback
                ? ['Questions also go to ' + new URL(account.callback).hostname + '.']
                : []),
              'Ring up to ' + ringSeconds + ' seconds · Call up to ' + callSeconds / 60 + ' minutes',
              phoneRates,
            ],
            'Place call',
          ),
        }
      }
      if (q.action !== 'apply' && q.action !== 'dial') throw Error('Unknown phone request.')
      const review = this.reviews.get(q.token)
      const check = () => {
        guard()
        if (
          !review ||
          this.reviews.get(q.token) !== review ||
          review.root !== root ||
          review.expires <= Date.now() ||
          review.action !== action ||
          digest(account) !== digest(this.read().account ?? null)
        )
          throw Error(stale)
      }
      check()
      if (!review || (review.action === 'dial' && (q.action !== 'dial' || q.sid !== review.sid)))
        throw Error(stale)
      this.file.check()
      await this.approve()
      check()
      if (review.action === 'apply') {
        const plan = await planSetup(api, account, review.choices)
        if (plan.revision !== review.revision) throw Error(stale)
        check()
        const updated = await plan.apply(check)
        const current = this.read()
        current.account = { ...updated, ...(account.sendResults === false && { sendResults: false }) }
        this.file.write(current)
        return { ...this.info(current), notice: 'Phone setup verified.' }
      }
      const { saved, revision } = await verifyPhone(api, account)
      if (revision !== review.revision) throw Error(stale)
      check()
      const id = randomUUID(),
        now = Date.now()
      // The context and Bot identity belong only to this one approved dial.
      const { chatContext, calleeName, botName, shareContext, shareNames, sendResult, ...history } = review.plan
      const stored: StoredCall = {
        root,
        credential: digest(account.key),
        call: {
          id,
          profile,
          sid: review.sid,
          from: saved.from,
          assistant: saved.label,
          ...history,
          created: now,
          updated: now,
          state: 'dialing',
          result: sendResult === false || account.sendResults === false ? 'off' : 'waiting',
          transcript: [],
        },
      }
      const latest = this.read()
      if (this.info(latest).active) throw Error(stale)
      latest.records.unshift(stored)
      this.dialing.add(id)
      try {
        // Persist the intent first. An interruption must never trigger an automatic second POST.
        this.file.write(saveRows(latest))
        try {
          Object.assign(
            stored,
            await api.dial({ ...review.plan, command: id, config: saved, callback: account.callback }),
          )
          stored.call.state = 'ringing'
        } catch (e) {
          if (e instanceof PhoneDenied) {
            stored.call.state = 'failed'
            stored.call.ended = Date.now()
            stored.call.detail = e.message
          } else {
            stored.call.state = 'uncertain'
            stored.call.unconfirmed = true
            stored.call.detail = interrupted
          }
        }
        stored.call.updated = Date.now()
        let current: Data
        try {
          current = this.read()
        } catch {
          this.unsaved = stored
          throw Error(storageWarning)
        }
        const intent = current.records.find((r) => r.call.id === id)
        if (!intent) throw Error(stale)
        // Sending can be turned off while the provider answers. A call that was never placed has no result.
        if (!stored.control || intent.call.result === 'off') stored.call.result = 'off'
        Object.assign(intent, stored)
        if (stored.control && this.endOnConnect.has(id)) return await this.stop(intent, current, 'owner')
        this.saveCall(current, intent)
        this.watch(current)
        if (!this.owns(stored)) throw Error(stale)
        return { ...this.info(current), call: stored.call }
      } finally {
        this.endOnConnect.delete(id)
        this.dialing.delete(id)
      }
    } finally {
      if (q.action === 'apply' || q.action === 'dial') this.reviews.delete(q.token)
      this.pending = false
    }
  }
}
