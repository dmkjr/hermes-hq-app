import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { record, string } from '../../../src/shared/identity'
import { channelNames, type Channel, type ChannelReply, type ChannelStatus } from '../../../src/shared/hqChannels'
import { PrivateRecord, type SecureCipher } from '../../privateRecord'
import type { HQHost } from '../host'
import { HostError, type Fields } from '../types'
import { ChannelAPI, SlackInstall } from './api'
import { listen } from './listen'
import { access, admit, digest, invalid, type ChannelEvent, type Incoming, type Route } from './messages'

export type { ChannelEvent } from './messages'
/** Return true to consume it. Exceptions fail closed. No provider credentials cross this boundary. */
export type BeforeChannelChat = (event: ChannelEvent, reply: (text: string) => Promise<void>, signal: AbortSignal) =>
  boolean | void | Promise<boolean | void>
type ReplyTarget = Pick<ChannelEvent, 'provider' | 'agentId' | 'sender' | 'chat' | 'thread' | 'messageId' | 'routeId'>
export type ChannelTarget = ReplyTarget | { provider: Channel; agentId: string; sender: string }
const receipt = (event: ReplyTarget) => digest(event.chat, event.sender, event.thread, event.messageId)
type Options = {
  dir: string
  cipher: SecureCipher
  host: HQHost
  readOnly(): boolean
  fetch?: typeof fetch
  now?: () => number
  listen?: typeof listen
  beforeChat?: BeforeChannelChat
}
type Caller = { here(): void; check(bot: string): void; phone: { id: string; name: string } }
type File = { revision: string; routes: Route[] }
type Live = {
  stop: AbortController
  state: ChannelStatus['routes'][number]['state']
  failed: boolean
  waiting: number
  tasks: Map<string, Promise<void>>
}
const providerOf = (value: unknown) => {
  if (typeof value !== 'string' || !Object.hasOwn(channelNames, value)) throw invalid()
  return value as Channel
}
const valid = (value: unknown): value is File => {
  const data = record(value)
  if (!string(data.revision) || !Array.isArray(data.routes)) return false
  try {
    return data.routes.every((route: Route) => {
      const provider = providerOf(route.provider)
      const ids = access(provider, route.senders.join(','), route.room).senders
      return ids.join(',') === route.senders.join(',') && !!string(route.agentId) && !!string(route.id) &&
        Number.isSafeInteger(route.since) && Number.isSafeInteger(route.order) && !!string(route.account) && !!string(route.token) &&
        (!route.delivered || (Array.isArray(route.delivered) && route.delivered.every(d => Number.isSafeInteger(d.through) &&
          d.through >= 0 && d.through <= 64000 && /^[a-f0-9]{64}$/.test(d.key) && /^[a-f0-9]{64}$/.test(d.event)))) &&
        Array.isArray(route.seen) && route.seen.every(id => /^[a-f0-9]{64}$/.test(id)) &&
        (provider !== 'slack' || !!(route.team && route.appToken)) &&
        (provider !== 'whatsapp' || !!(route.appSecret && route.verifyToken))
    })
  } catch { return false }
}
const stale = () => new HostError('CONFLICT', 'Messaging changed. Refresh and check the Bot and senders again.')
const storage = () => invalid('Unlock secure storage on the computer running HQ and try again.')

/** One receiver for each dedicated provider account, owned by exactly one Bot. */
export class HostChannels {
  private readonly file: PrivateRecord<File>
  private readonly api: ChannelAPI
  private readonly now: () => number
  private readonly oauth = new SlackInstall()
  private readonly live = new Map<string, Live>()
  private running?: AbortController
  constructor(private readonly options: Options) {
    this.file = new PrivateRecord(join(options.dir, 'channels.bin'), options.cipher, valid)
    this.api = new ChannelAPI(options.fetch ?? fetch)
    this.now = options.now ?? Date.now
  }

  private read() {
    try { return this.file.read() ?? { revision: 'empty', routes: [] } } catch { throw storage() }
  }
  private write(routes: Route[]) {
    try { this.file.write({ routes, revision: randomUUID() }) } catch { throw storage() }
    this.refresh()
  }
  private eligible(route: Route) {
    const bot = this.options.host.store.getBot(route.agentId)
    return bot?.order === route.order && bot.access === 'ask' && !bot.autoApprove
  }
  private usable(route: Route, live: Live) {
    return !live.stop.signal.aborted && !this.options.readOnly() && this.live.get(route.id) === live && this.eligible(route)
  }
  status(): ChannelStatus {
    const { revision, routes } = this.read()
    const bots = this.options.host.store.bots()
    return {
      revision,
      bots: bots.map(({ id, name, access }) => ({ id, name, eligible: access === 'ask' })),
      routes: routes.filter(r => bots.some(b => r.agentId === b.id && r.order === b.order))
        .map(({ provider, id, agentId, senders, room }) => {
          const live = this.live.get(id)
          return { provider, agentId, senders, room, state: live?.state ?? 'paused', failed: !!live?.failed }
        }),
    }
  }

  readonly methods = {
    'hq.channels.list': { scope: 'read' as const, run: () => this.status() },
    'hq.channels.change': { scope: 'write' as const, run: (p: Fields, by?: Caller) => this.change(p, by) },
  }
  async change(p: Fields, by?: Caller): Promise<ChannelReply> {
    const provider = providerOf(p.provider), agentId = string(p.agentId)
    const signal = this.running?.signal
    const check = () => {
      by?.here()
      if (!signal || signal.aborted || this.options.readOnly() || p.confirm !== true || !agentId) throw invalid()
      const current = this.read()
      if (p.revision !== current.revision) throw stale()
      const bot = this.options.host.store.getBot(agentId)
      if (!bot) throw stale()
      if (p.action !== 'remove') {
        by?.check(agentId)
        if (bot.access !== 'ask') throw invalid('Choose a Bot with Ask first access.')
      }
      return { ...current, order: bot.order }
    }
    const { routes, order } = check()
    const notify = (action: 'connected' | 'disconnected') => {
      if (!by) return
      const { id, name } = by.phone
      this.options.host.runner.emit('hq.access.changed', { kind: 'app', action, name: channelNames[provider], phone: { id, name }, at: this.now() })
    }
    const existing = routes.find(r => r.provider === provider && r.agentId === agentId)
    if (p.action === 'remove') {
      if (!existing) throw stale()
      this.write(routes.filter(r => r !== existing))
      notify('disconnected')
      return this.status()
    }
    if (existing) throw stale()
    // A locked or plaintext backend must fail before a sign-in code or provider token is submitted.
    try { this.file.check() } catch { throw storage() }
    const key = digest(by?.phone.id, agentId, order, p.room, p.senders, p.revision)
    if (p.action === 'install' && provider === 'slack') {
      access(provider, p.senders, p.room)
      return { ...this.status(), url: this.oauth.begin(key, p, this.now()) }
    }
    if (p.action !== 'enable' || !signal) throw invalid()
    const allowed = access(provider, p.senders, p.room)
    const installed = provider === 'slack' && p.callback !== undefined
      ? await this.api.install(this.oauth.finish(key, p, this.now()), signal) : undefined
    const account = await this.api.verify(provider, p, signal, installed)
    const fresh = check()
    if (order !== fresh.order) throw stale()
    // Never change the same polling consumer, Socket Mode app or local webhook behind another Bot.
    if (fresh.routes.some(r => r.provider === provider &&
      (provider === 'whatsapp' || r.account === account.account || (r.appToken && r.appToken === account.appToken))))
      throw invalid('This messaging account or webhook is already in use. Disconnect it first.')
    this.write([...fresh.routes, { ...account, ...allowed, id: randomUUID(), order, agentId, since: Math.floor(this.now() / 1000), seen: [] }])
    notify('connected')
    return this.status()
  }

  start() {
    if (this.options.readOnly()) return
    this.running ??= new AbortController()
    this.refresh()
  }
  stop() {
    this.running?.abort()
    this.running = undefined
    this.oauth.clear()
    for (const live of this.live.values()) live.stop.abort()
    this.live.clear()
  }
  /** Also called on Bot edits. A recreated Bot with the same name cannot inherit a grant. */
  refresh(): void {
    if (!this.running) return
    let routes: Route[]
    try {
      routes = this.read().routes
      const present = routes.filter(r => this.options.host.store.getBot(r.agentId)?.order === r.order)
      if (routes.length !== present.length) return this.write(present)
    } catch {
      // A locked record must never prevent the rest of HQ from starting.
      for (const live of this.live.values()) live.stop.abort()
      this.live.clear()
      return
    }
    const allowed = routes.filter(r => this.eligible(r) && !this.options.readOnly())
    for (const [id, live] of this.live) if (!allowed.some(r => r.id === id)) {
      live.stop.abort()
      this.live.delete(id)
    }
    for (const route of allowed) {
      if (this.live.has(route.id)) continue
      const live: Live = { stop: new AbortController(), state: 'starting', failed: false, waiting: 0, tasks: new Map() }
      this.live.set(route.id, live)
      void (this.options.listen ?? listen)(this.api, route, {
        signal: live.stop.signal, ready: () => { live.state = 'listening' }, retrying: () => { live.state = 'retrying' },
        receive: message => this.receive(route, live, message),
      }).catch(() => { live.state = 'paused' })
    }
  }

  bindWorkflows() {
    this.options.host.workflows.setReply(({ accountId, platform, eventId, botId, sender, channel, thread, text, deliveryId, signal }) => {
      if (!accountId) throw stale()
      return this.send({ routeId: accountId, provider: platform, agentId: botId, sender, chat: channel, thread, messageId: eventId }, text, signal, deliveryId)
    })
  }

  /** For trusted main-process workflows only. Direct routes can only send to an allowed
   * sender. Group routes can only send into the exact configured conversation. */
  async send(target: ChannelTarget, text: string, caller?: AbortSignal, deliveryId?: string) {
    const route = this.read().routes.find(r => r.agentId === target.agentId && r.provider === target.provider)
    const live = route && this.live.get(route.id)
    if (!route || !live || !this.usable(route, live) || !route.senders.includes(target.sender)) throw invalid()
    const signal = caller ? AbortSignal.any([live.stop.signal, caller]) : live.stop.signal
    signal.throwIfAborted()
    if ('routeId' in target) {
      if (route.id !== target.routeId || !route.seen.includes(receipt(target))) throw stale()
      if (!deliveryId) return this.api.send(route, target, text, signal)
      // A reviewed retry resumes after the last acknowledged chunk, even after HQ restarts.
      const event = receipt(target), key = digest(event, deliveryId, text)
      return this.api.send(route, target, text, signal, {
        through: route.delivered?.find(item => item.key === key)?.through ?? 0,
        accepted: through => {
          const data = this.read(), current = data.routes.find(r => r.id === route.id)
          if (!current || !current.seen.includes(event)) throw stale()
          current.delivered = [...(current.delivered ?? []).filter(d => d.key !== key), { event, key, through }]
          this.file.write(data)
        },
      })
    }
    const chat = route.room || await this.api.direct(route, target.sender, signal)
    if (!this.usable(route, live)) throw invalid()
    await this.api.send(route, { chat }, text, signal)
  }

  private receive(route: Route, live: Live, message: Incoming) {
    if (!this.usable(route, live)) return
    const event = admit(route, message, this.now())
    if (!event) return
    const data = this.read(), saved = data.routes.find(r => r.id === route.id)
    const key = receipt(event)
    if (!saved || saved.seen.includes(key)) return
    if (live.waiting >= 64) throw invalid()
    // Commit the receipt before any side effect, including the workflow hook. No chat text in this file.
    saved.seen = [...saved.seen.slice(-511), key]
    if (saved.delivered) saved.delivered = saved.delivered.filter(d => saved.seen.includes(d.event))
    this.file.write(data)
    live.waiting++
    const sid = event.sessionKey
    const work = (live.tasks.get(sid) ?? Promise.resolve()).then(async () => {
      if (!this.usable(route, live)) return
      const { signal } = live.stop
      const reply = async (text: string) => {
        if (!this.usable(route, live)) throw invalid()
        await this.api.send(route, event, text, signal)
      }
      if (await this.options.beforeChat?.(event, reply, signal) !== true && this.usable(route, live)) {
        let matched = false
        this.options.host.workflows.incoming({
          platform: event.provider, botId: event.agentId, accountId: event.routeId, eventId: event.messageId,
          sender: event.sender, channel: event.chat, thread: event.thread, text: event.text,
        }, () => { matched = true })
        if (!matched) {
          const text = await this.options.host.channelReply(event, signal)
          if (text) await reply(text)
        }
      }
      live.failed = false
    }).catch(() => { live.failed = true }).finally(() => {
      live.waiting--
      if (live.tasks.get(sid) === work) live.tasks.delete(sid)
    })
    live.tasks.set(sid, work)
  }
}
