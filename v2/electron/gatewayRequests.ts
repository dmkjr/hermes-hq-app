import { randomUUID } from 'node:crypto'
import { jobsToKeep } from '../src/shared/approvalCard'
import {
  requestChanged,
  requestExpired,
  requestReadOnly,
  requestSending,
  requestUnconfirmed,
  type GatewayAnswer,
  type GatewayRequest,
  type GatewayRequestList,
  type GatewayRequestsCall,
  type GatewayRequestsReply,
} from '../src/shared/gatewayRequests'
import { bareChoice, explainFirst, promptReview } from '../src/shared/questions'
import { ordinaryChat } from '../src/shared/sessionVisibility'
import type { Chat, DesktopEvent, Ops, Question } from '../src/shared/types'
import type { LinkedClient } from './linkedChat'

export type RequestGateway = {
  id: string
  /** Unique among the saved gateways. */
  name: string
  openClaw: boolean
  /** HQ runs these Bots itself. */
  hq?: boolean
  /** Connected already. The card never wakes or connects a gateway by itself. */
  online: boolean
  /** Chats its Bots list already marks as waiting. */
  waiting: { profile: string; sid: string }[]
}
type Client = Pick<LinkedClient, 'roster' | 'open' | 'answer' | 'close' | 'waiting' | 'check'>
type Source = {
  /** Every other saved gateway this window shares its lists with. */
  gateways(): Promise<RequestGateway[]>
  /** Still shared and saved right now. Read again around every answer. */
  shares(id: string): boolean
  locked(id: string): boolean
  /** This window is read-only itself, so nothing is answered from it. */
  readOnly(): boolean
  /** One client bound to exactly this gateway. It fails closed once that changes. */
  create(id: string, notify: (event: DesktopEvent) => void): Client
  changed(): void
}
type Item = {
  ticket: string
  profile: string
  bot: string
  sid: string
  /** The request exactly as the gateway sent it. Never leaves this process. */
  prompt?: Question
  review?: string
  since: number
  readOnly?: boolean
}
type Held = {
  id: string
  client: Client
  openClaw: boolean
  hq?: boolean
  items: Item[]
  readAt: number
  ok: boolean
  readOnly: boolean
  reading?: Promise<void>
  again?: boolean
  /** Requests that arrived since the last read, by the frame that carried them. */
  arrived: { sid: string; frame?: string }[]
  arrivedKeys: Set<string>
  stale?: boolean
  /** Read at least once, with or without success. */
  settled?: boolean
  /** The card was drawn without waiting for this read. */
  late?: boolean
  timer?: ReturnType<typeof setTimeout>
}

const settling = 400
const fresh = 4000
/** How long the card waits for a slow gateway before it shows the others. That one follows on its own. */
const patience = 700
const idle = 90_000
const most = 50
const maxConcurrentOpens = 3
const maxArrived = 200

/** Refusals that Hermes or this app gives before anything is settled. */
const refused =
  /changed|expired|no longer pending|no longer open|not accept this answer|Reconnect|Choose an available decision|already resolved|Review this question|needs the whole answer|respond in OpenClaw|Already (allowed|declined) on|You replied instead|The reply was stopped/i

const answerable = (q: Question) =>
  !q.operation && (q.type === 'approval' || (q.type === 'clarify' && (!q.rpc || !!q.questions?.length)))

/** Only what the card draws. Addresses, sign-in details and wire identities stay here. */
function shown(q: Question, ticket: string, openClaw: boolean, sent: boolean): Question {
  const approval = q.type === 'approval'
  return {
    id: ticket,
    frame: ticket,
    type: q.type,
    generation: q.generation,
    rpc: q.rpc,
    title: q.title,
    detail: q.detail,
    notes: q.notes,
    toolExplanation: q.toolExplanation,
    context: approval ? q.context : undefined,
    approval: q.approval,
    approvalSent: approval && (sent || q.approvalSent) ? true : undefined,
    // OpenClaw approvals are settled in OpenClaw, as in its own chat.
    choices: approval && openClaw ? [] : q.choices,
    multi: q.multi,
    questions: q.questions,
    recommended: q.recommended,
    reasonAllowed: q.reasonAllowed,
    restored: q.restored,
    locked: q.locked,
    expiresAt: q.expiresAt,
  }
}

const words = (value: unknown): value is string => typeof value === 'string' && value.length <= 16000
/** `null` when a list answer is not one the card could have made. */
function picked(value: string): string[] | null {
  try {
    const rows = JSON.parse(value)
    return Array.isArray(rows) && rows.every((v) => typeof v === 'string' && v.trim()) ? rows : null
  } catch {
    return null
  }
}

/** The words of an answer, checked against the request it is for. Never against another one. */
export function answerFor(
  q: Question,
  a: GatewayAnswer,
): Pick<Ops['answer'][0], 'value' | 'answers' | 'include' | 'reason' | 'dismiss' | 'lock'> {
  if (!words(a.value)) throw Error('Review the answers.')
  if (q.type === 'approval') {
    if (a.answers || a.dismiss || a.lock) throw Error('Choose an available decision.')
    if (!(q.choices ?? []).includes(a.value)) throw Error('Choose an available decision.')
    const include = jobsToKeep(q.approval, a.value, a.include)
    if (
      a.reason !== undefined &&
      (!q.reasonAllowed || a.value !== 'deny' || typeof a.reason !== 'string' || a.reason.length > 1000)
    )
      throw Error('This decision does not support that reason.')
    return {
      value: a.value,
      ...(include ? { include } : {}),
      ...(a.reason?.trim() ? { reason: a.reason.trim() } : {}),
    }
  }
  if (a.include !== undefined || a.reason !== undefined) throw Error('Review the answers.')
  const saved = (qid: string) => Object.hasOwn(q.locked ?? {}, qid)
  if (a.dismiss !== undefined) {
    if (a.dismiss !== true || a.value || a.answers || a.lock)
      throw Error('Only an unanswered question can be dismissed.')
    return { value: '', dismiss: true }
  }
  const check = (item: { choices?: unknown; multi_select?: unknown; closed?: boolean }, value: string) => {
    const list = item.multi_select ? picked(value) : [value]
    if (!list) return false
    if (!item.closed) return true
    const offered = (Array.isArray(item.choices) ? item.choices : []).map((c) => bareChoice(String(c)))
    return list.every((v) => offered.includes(v))
  }
  if (a.lock !== undefined) {
    const { qid, answer } = a.lock ?? {}
    const item = q.questions?.find((i) => i.qid === qid)
    if (
      !q.rpc ||
      !item ||
      saved(item.qid) ||
      (answer !== null && (!words(answer) || !answer.trim() || !check(item, answer)))
    )
      throw Error('Review this question again.')
    return { value: '', lock: { qid: item.qid, answer } }
  }
  if (!q.questions?.length) {
    if (a.answers) throw Error('Review the answers.')
    if (!a.value.trim() || (q.multi && a.value !== explainFirst && !picked(a.value)?.length))
      throw Error('Answer each question before submitting.')
    return { value: a.value }
  }
  const given = a.answers
  if (!given || typeof given !== 'object' || a.value) {
    // Asking for context first is one fixed sentence. It never takes the place of a choice.
    if (a.value !== explainFirst || !given) throw Error('Review the answers.')
  }
  const items = q.questions
  if (Object.keys(given).some((qid) => !items.some((i) => i.qid === qid))) throw Error('Review the answers.')
  if (a.value === explainFirst) {
    if (
      Object.keys(q.locked ?? {}).length ||
      items.some((item, i) => (given[item.qid] ?? null) !== (i ? null : explainFirst))
    )
      throw Error('Review the answers.')
    return { value: '', answers: Object.fromEntries(items.map((i, at) => [i.qid, at ? null : explainFirst])) }
  }
  return {
    value: '',
    answers: Object.fromEntries(
      items.map((item) => {
        if (saved(item.qid)) return [item.qid, q.locked![item.qid]]
        const value = given[item.qid] ?? ''
        if (!words(value)) throw Error('Review the answers.')
        const empty = item.multi_select ? !value || !picked(value)?.length : !value.trim()
        if (empty && !item.optional) throw Error('Answer each question before submitting.')
        if (!empty && !check(item, value)) throw Error('Review the answers.')
        return [item.qid, empty ? null : value]
      }),
    ),
  }
}

/**
 * Requests that wait on the other saved gateways, for the Approvals card.
 *
 * Each gateway has its own client, bound to that account. A ticket names one
 * request in one chat of one Bot there, and an answer goes only to that
 * client. When anything about the request changed, the ticket is refused.
 * Nothing here looks up another request, gateway or Bot to answer instead.
 */
export class GatewayRequests {
  private held = new Map<string, Held>()
  private gateways: RequestGateway[] = []
  /** Decisions already sent. Their request may stay listed until Hermes confirms. */
  private sent = new Set<string>()
  private sending = new Set<string>()
  /** Chats just answered here. Their gateway may call them waiting a moment longer. */
  private answered = new Map<string, number>()
  private timer?: ReturnType<typeof setTimeout>
  private epoch = 0
  private openActive = 0
  private openQueue: (() => void)[] = []
  constructor(
    private source: Source,
    private now = Date.now,
  ) {}

  private acquireOpenSlot(): Promise<void> | undefined {
    if (this.openActive < maxConcurrentOpens) {
      this.openActive++
      return undefined
    }
    return new Promise<void>((resolve) => this.openQueue.push(resolve))
  }
  private releaseOpenSlot() {
    const next = this.openQueue.shift()
    if (next) next()
    else this.openActive--
  }

  uses(id: string) {
    return this.held.has(id)
  }
  close() {
    this.epoch++
    clearTimeout(this.timer)
    this.timer = undefined
    this.gateways = []
    for (const held of [...this.held.values()]) this.drop(held)
  }
  /** Its account, connection or lock changed. What was shown can no longer be answered. */
  invalidate(id: string) {
    const held = this.held.get(id)
    if (!held) return
    this.drop(held)
    this.source.changed()
  }
  accessChanged() {
    if (this.held.size) this.source.changed()
  }

  async request(q: GatewayRequestsCall): Promise<GatewayRequestsReply> {
    if (q?.action === 'close') {
      this.close()
      return {}
    }
    if (q?.action === 'list') return { list: await this.list() }
    if (q?.action === 'answer') return this.answer(q)
    throw Error(requestChanged)
  }

  private drop(held: Held) {
    if (this.held.get(held.id) !== held) return
    this.held.delete(held.id)
    clearTimeout(held.timer)
    held.items = []
    held.client.close()
  }

  private current(held: Held) {
    if (this.held.get(held.id) !== held || !this.source.shares(held.id)) return false
    try {
      held.client.check?.()
      return true
    } catch {
      return false
    }
  }

  private async list(): Promise<GatewayRequestList> {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.close(), idle)
    this.timer.unref?.()
    const epoch = this.epoch
    const gateways = (await this.source.gateways()).filter((g) => this.source.shares(g.id))
    if (epoch !== this.epoch) return { requests: [], read: [], checking: [], unchecked: [] }
    this.gateways = gateways
    for (const held of [...this.held.values()])
      if (!gateways.some((g) => g.id === held.id && g.online) || !this.current(held)) this.drop(held)
    const reads = gateways
      .filter((g) => g.online)
      .map((g) => {
        let held = this.held.get(g.id)
        try {
          held ??= this.hold(g)
        } catch {
          // It went away, or sleeps. The card says it was not checked.
          return
        }
        if (held.reading || this.now() - held.readAt > fresh) return { held, done: this.read(held) }
      })
    let slow: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.all(reads.map((r) => r?.done)),
      new Promise((done) => {
        slow = setTimeout(done, patience)
        slow.unref?.()
      }),
    ])
    clearTimeout(slow)
    for (const r of reads) if (r?.held.reading) this.follow(r.held)
    return this.state()
  }

  /** Tells the card when a read it did not wait for has something to show. */
  private follow(held: Held) {
    if (held.late) return
    held.late = true
    const { settled } = held
    const before = this.stamp(held)
    void held.reading!.then(() => {
      held.late = false
      if (this.held.get(held.id) === held && (!settled || this.stamp(held) !== before)) this.source.changed()
    })
  }

  private hold(g: RequestGateway) {
    const early: { held?: Held } = {}
    const client = this.source.create(g.id, (event) => early.held && this.event(early.held, event))
    const held: Held = {
      id: g.id,
      client,
      openClaw: g.openClaw,
      hq: g.hq,
      items: [],
      arrived: [],
      arrivedKeys: new Set(),
      readAt: 0,
      ok: false,
      readOnly: false,
    }
    early.held = held
    this.held.set(g.id, held)
    return held
  }

  /** Any change is read again from the gateway. Nothing is patched together from events. */
  private event(held: Held, event: DesktopEvent) {
    if (this.held.get(held.id) !== held) return
    let spacing = 1500
    if (event.kind === 'connection') {
      // Rows from a lost connection may be answered already. Keep them out until the next read.
      if (event.state !== 'offline') return
      held.ok = false
      held.items = []
      this.source.changed()
      return
    } else if (held.hq && event.kind === 'clawChange' && event.page === 'attention') held.stale = true
    else if (event.kind === 'request') {
      const frame = event.request.frame
      const key = event.sid + '\u0000' + (frame ?? '')
      if (!held.arrivedKeys.has(key)) {
        if (held.arrived.length >= maxArrived) {
          const dropped = held.arrived.shift()
          if (dropped) held.arrivedKeys.delete(dropped.sid + '\u0000' + (dropped.frame ?? ''))
          held.stale = true
        }
        held.arrivedKeys.add(key)
        held.arrived.push({ sid: event.sid, frame })
      }
    } else if (event.kind === 'refresh' && !event.jobs && !event.tasks && !event.rooms) {
      spacing = 5000
      held.stale = true
    } else if (
      event.kind === 'chat' &&
      held.items.some((i) => i.sid === event.sid) &&
      /settled|request|complete|replay_gap|error/.test(event.type)
    )
      held.stale = true
    else return
    if (!held.timer) {
      held.timer = setTimeout(
        () => {
          held.timer = undefined
          void this.catchUp(held)
        },
        Math.max(settling, held.readAt + spacing - this.now()),
      )
      held.timer.unref?.()
    }
  }
  private async catchUp(held: Held) {
    await held.reading
    // Opening a chat delivers its open requests again. Those are on the card already.
    const { stale } = held
    const news = held.arrived.some(
      (n) => !held.items.some((i) => i.sid === n.sid && i.prompt && i.prompt.frame === n.frame),
    )
    held.arrived = []
    held.arrivedKeys.clear()
    held.stale = false
    if (this.held.get(held.id) !== held || (!stale && !news)) return
    const before = this.stamp(held)
    await this.read(held, true)
    if (this.held.get(held.id) === held && this.stamp(held) !== before) this.source.changed()
  }
  private stamp(held: Held) {
    return JSON.stringify([held.ok, held.items.map((i) => [i.ticket, i.prompt?.locked, i.prompt?.approvalSent])])
  }

  private read(held: Held, newer = false): Promise<void> {
    if (held.reading) {
      if (newer) held.again = true
      return held.reading
    }
    const work = async () => {
      do {
        held.again = false
        try {
          await this.readOnce(held)
          held.ok = true
        } catch {
          // Old rows could name a request that is gone. Show the gateway as not checked.
          held.ok = false
          held.items = []
        }
        held.settled = true
        held.readAt = this.now()
      } while (held.again && this.current(held))
    }
    const flight = work().finally(() => {
      if (held.reading === flight) held.reading = undefined
    })
    return (held.reading = flight)
  }

  private async readOnce(held: Held) {
    const roster = await held.client.roster()
    const bots = new Map(roster.filter((b) => !b.hidden && !b.members).map((b) => [b.id, b]))
    const live = await held.client.waiting?.()
    // An older Hermes and OpenClaw have no such list. Their Bots list still marks who waits.
    const marked = this.gateways.find((g) => g.id === held.id)?.waiting ?? []
    const listed = new Set((live ? live.chats : marked).map((r) => JSON.stringify([r.profile, r.sid])))
    const rows = [...(live?.chats ?? []), ...marked]
    const chats = [...new Map(rows.map((r) => [JSON.stringify([r.profile, r.sid]), r])).values()]
      .filter((r) => bots.has(r.profile))
      .slice(0, most)
    const next: Item[] = []
    for (let i = 0; i < chats.length; i += 3)
      next.push(
        ...(
          await Promise.all(
            chats.slice(i, i + 3).map(({ profile, sid }) => 
              this.chat(held, profile, bots.get(profile)!.name, sid, listed.has(JSON.stringify([profile, sid]))),
            ),
          )
        ).flat(),
      )
    if (!this.current(held)) throw Error(requestChanged)
    held.readOnly = roster.some((b) => b.gatewayReadOnly)
    held.items = next
  }

  private async chat(held: Held, profile: string, bot: string, sid: string, listed: boolean): Promise<Item[]> {
    let chat: Chat | undefined
    const wait = this.acquireOpenSlot()
    if (wait) await wait
    try {
      if (!this.current(held)) return []
      chat = await held.client.open({ profile, sid })
    } catch {
      /* Its words are unknown. The row still leads to the chat. */
    } finally {
      this.releaseOpenSlot()
    }
    const base = { profile, bot, since: this.now() }
    if (!chat?.sid)
      return [{ ...base, sid, ticket: this.known(held, profile, sid) ?? randomUUID() }]
    // HQ names every chat that waits, so a schedule's own chat belongs here too.
    if (chat.archived || (!held.hq && !ordinaryChat({ id: chat.sid, session_id: chat.storedId, source: chat.source }))) return []
    const rows = chat.prompts.map((prompt): Item => {
      const review = promptReview(prompt)
      const same = held.items.find(
        (i) => i.profile === profile && i.sid === chat.sid && i.review === review && i.prompt?.frame === prompt.frame,
      )
      return {
        ...base,
        sid: chat.sid!,
        prompt,
        review,
        ticket: same?.ticket ?? randomUUID(),
        since: same?.since ?? base.since,
        readOnly: !!chat.readonly,
      }
    })
    // A mark can be older than the chat, which then has nothing to answer.
    if (!listed || rows.length || (this.answered.get(JSON.stringify([held.id, profile, chat.sid])) ?? 0) > this.now()) return rows
    return [{ ...base, sid: chat.sid, ticket: this.known(held, profile, sid) ?? randomUUID() }]
  }
  private known(held: Held, profile: string, sid: string) {
    return held.items.find((i) => !i.prompt && i.profile === profile && i.sid === sid)?.ticket
  }

  private key(held: Held, item: Item) {
    const q = item.prompt!
    return JSON.stringify([held.id, item.profile, item.sid, q.generation, q.type, q.approvalId ?? q.id])
  }

  private state(): GatewayRequestList {
    const requests: GatewayRequest[] = []
    const read: string[] = []
    const checking: string[] = []
    const unchecked: string[] = []
    const own = this.source.readOnly()
    for (const g of this.gateways) {
      const held = this.held.get(g.id)
      if (!held?.ok || !this.current(held)) {
        if (held?.reading && !held.settled && this.current(held)) checking.push(g.name)
        else unchecked.push(g.name)
        continue
      }
      read.push(g.id)
      const locked = held.readOnly || this.source.locked(g.id)
      for (const item of held.items) {
        const q = item.prompt
        const sent = !!q && this.sent.has(this.key(held, item))
        // An answered question can stay listed for a moment. It is not asked twice.
        if (sent && q.type !== 'approval') continue
        requests.push({
          ticket: item.ticket,
          gateway: g.id,
          name: g.name,
          profile: item.profile,
          bot: item.bot,
          sid: item.sid,
          openClaw: g.openClaw,
          ...(g.hq && { hq: true }),
          ...(own ? { blocked: 'window' as const } : locked ? { blocked: 'gateway' as const } : item.readOnly ? { blocked: 'chat' as const } : {}),
          ...(q && answerable(q) ? { question: shown(q, item.ticket, g.openClaw, sent) } : q ? { ownChat: true } : {}),
        })
      }
    }
    const approval = (r: GatewayRequest) => r.question?.type === 'approval'
    return { requests: [...requests.filter(approval), ...requests.filter((r) => !approval(r))], read, checking, unchecked }
  }

  private async answer(a: GatewayAnswer): Promise<GatewayRequestsReply> {
    const held =
      typeof a.ticket === 'string'
        ? [...this.held.values()].find((h) => h.items.some((i) => i.ticket === a.ticket && i.prompt))
        : undefined
    const item = held?.items.find((i) => i.ticket === a.ticket)
    if (!held || !item?.prompt || !item.review) throw Error(requestChanged)
    const { profile, sid, review } = item
    const frame = item.prompt.frame
    const key = this.key(held, item)
    if (this.sending.has(key)) throw Error(requestSending)
    if (this.sent.has(key)) throw Error('A response was already sent. Check the chat for confirmation.')
    /** The same request, on the same gateway, still allowed and still in time. */
    const checked = () => {
      if (!this.current(held)) throw Error(requestChanged)
      if (held.readOnly || item.readOnly || this.source.locked(held.id)) throw Error(requestReadOnly)
      const live = held.items.find((i) => i.ticket === a.ticket)?.prompt
      if (!live || live.frame !== frame || promptReview(live) !== review || !answerable(live) || live.approvalSent)
        throw Error(requestChanged)
      if (live.expiresAt && live.expiresAt <= this.now()) throw Error(requestExpired)
      return held.openClaw && live.type === 'approval' ? { ...live, choices: [] } : live
    }
    answerFor(checked(), a)
    // A click meant for what was there before must not allow something that just appeared.
    if (item.prompt.type === 'approval' && a.value !== 'deny' && this.now() - item.since < 500)
      throw Error('Review the current request first.')
    this.sending.add(key)
    let dispatched = false
    try {
      // The gateway says once more that this Bot, this chat and this very request are still there.
      const bot = (await held.client.roster()).find((b) => b.id === profile && !b.hidden && !b.members)
      if (!bot) throw Error(requestChanged)
      if (bot.gatewayReadOnly) throw Error(requestReadOnly)
      const chat = await held.client.open({ profile, sid })
      const live = chat.prompts.filter((p) => p.frame === frame && promptReview(p) === review)
      if (chat.sid !== sid || chat.archived || live.length !== 1) throw Error(requestChanged)
      if (chat.readonly) throw Error('This conversation is available to read only.')
      const target = held.items.find((i) => i.ticket === a.ticket)
      if (!target) throw Error(requestChanged)
      target.prompt = live[0]
      const prompt = checked()
      const words = answerFor(prompt, a)
      if (!held.client.answer) throw Error(requestChanged)
      dispatched = true
      if (!words.lock) this.remember(key)
      const reply = (await held.client.answer({
        profile,
        sid,
        id: prompt.id,
        type: prompt.type,
        generation: prompt.generation,
        rpc: prompt.rpc,
        frame,
        review,
        ...words,
      })) as { remaining?: string[] } | undefined
      const remaining = words.lock ? reply?.remaining : undefined
      if (words.lock && !remaining?.length) this.remember(key)
      if (!remaining?.length) {
        this.answered.set(JSON.stringify([held.id, profile, sid]), this.now() + 10_000)
        while (this.answered.size > 100) this.answered.delete(this.answered.keys().next().value!)
      }
      if (!remaining?.length) held.items = held.items.filter((i) => i.ticket !== a.ticket)
      this.soon(held)
      return remaining?.length ? { remaining } : {}
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      const here = this.current(held)
      // A lease that ended after the answer left says nothing about whether it arrived.
      const unsettled = !dispatched || (here && refused.test(message))
      if (unsettled || item.prompt.type !== 'approval') this.sent.delete(key)
      if (message !== requestReadOnly) held.items = held.items.filter((i) => i.ticket !== a.ticket)
      this.soon(held)
      if (!unsettled) throw Error(requestUnconfirmed)
      if (message === requestReadOnly) throw error
      if (!here || /already resolved/.test(message)) throw Error(requestChanged)
      if (/expired/.test(message) && !/changed/.test(message)) throw Error(requestExpired)
      if (/changed|no longer|Review this question/.test(message)) throw Error(requestChanged)
      throw error
    } finally {
      this.sending.delete(key)
    }
  }

  private remember(key: string) {
    this.sent.delete(key)
    this.sent.add(key)
    while (this.sent.size > 500) this.sent.delete(this.sent.values().next().value!)
  }
  private soon(held: Held) {
    held.readAt = 0
    if (this.current(held)) void this.read(held, true).then(() => this.source.changed())
    else {
      this.drop(held)
      this.source.changed()
    }
  }
}
