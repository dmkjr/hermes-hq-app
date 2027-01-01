import { createHash } from 'node:crypto'
import { record, string } from '../../../src/shared/identity'
import type { Channel } from '../../../src/shared/hqChannels'
import { HostError } from '../types'

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []

export type Account = {
  provider: Channel
  token: string
  /** Verified provider Bot ID, or business phone number ID. */
  account: string
  team?: string
  appToken?: string
  appSecret?: string
  verifyToken?: string
}
export type Route = Account & {
  id: string
  agentId: string
  order: number
  since: number
  senders: string[]
  room: string
  seen: string[]
  delivered?: { event: string; key: string; through: number }[]
}
export type Incoming = {
  sender: string
  chat: string
  messageId: string
  thread?: string
  text: string
  group: boolean
  /** Unix seconds. Ignore backlogs from before the person opted in. */
  at: number
}
export type ChannelEvent = Readonly<Incoming & {
  provider: Channel
  agentId: string
  routeId: string
  sessionKey: string
}>
export const invalid = (words = 'Check the messaging settings and try again.') => new HostError('INVALID_REQUEST', words)
export const digits = /^[1-9]\d{0,19}$/
const senderPatterns = { slack: /^[UW][A-Z0-9]{2,30}$/, discord: digits, telegram: digits, whatsapp: /^[1-9]\d{5,14}$/ }
const roomPatterns = { slack: /^[CG][A-Z0-9]{2,30}$/, discord: digits, telegram: /^-[1-9]\d{0,18}$/, whatsapp: /^(?!)$/ }
export function access(provider: Channel, senders: unknown, room: unknown) {
  if (typeof senders !== 'string' || senders.length > 2000 || typeof room !== 'string') throw invalid()
  const ids = [...new Set(senders.trim().split(/[,\s]+/))]
  if (!ids.length || ids.length > 50 || ids.some(id => !senderPatterns[provider].test(id)))
    throw invalid('Enter up to 50 exact sender IDs separated by commas.')
  if (room && !roomPatterns[provider].test(room)) throw invalid('Check the group or channel ID.')
  return { senders: ids, room }
}
export const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export function admit(route: Route, message: Incoming, now: number): ChannelEvent | undefined {
  const { provider, agentId, id: routeId, room } = route
  const { sender, chat, thread, messageId, at, text, group } = message
  if (!route.senders.includes(sender) || !senderPatterns[provider].test(sender) || !chat || !messageId ||
      !Number.isFinite(at) || at < route.since || at > now / 1000 + 300 || !text.trim() || text.length > 32000) return
  // A group is a separate audience. A configured group never also grants direct access.
  if (group ? !room || chat !== room : !!room) return
  const key = digest(provider, routeId, sender, chat, thread ?? '')
  return Object.freeze({ ...message, provider, agentId, routeId, sessionKey: 'agent:' + agentId + ':channel:' + key })
}

const id = (n: unknown) => Number.isSafeInteger(n) ? String(n) : ''
const ts = /^\d{1,12}\.\d{1,9}$/
export function slackMessage(account: Account, data: unknown): Incoming | undefined {
  const envelope = record(data), body = record(envelope.payload), event = record(body.event)
  const chat = string(event.channel), sender = string(event.user), messageId = string(event.ts)
  if (envelope.type !== 'events_api' || body.type !== 'event_callback' || body.team_id !== account.team ||
      !list(body.authorizations).some(one => record(one).user_id === account.account && record(one).is_bot === true) ||
      (event.type !== 'message' && event.type !== 'app_mention') || event.subtype || event.bot_id || event.bot_profile || sender === account.account ||
      !/^[DCG][A-Z0-9]{2,30}$/.test(chat) || !ts.test(messageId)) return
  const group = !chat.startsWith('D')
  const thread = string(event.thread_ts) || (group ? messageId : undefined)
  if (thread && !ts.test(thread)) return
  return { sender, chat, thread, messageId, group, at: Number(messageId), text: string(event.text) }
}
export function telegramMessage(update: unknown): Incoming | undefined {
  const m = record(record(update).message), from = record(m.from), peer = record(m.chat)
  const sender = id(from.id), chat = id(peer.id), messageId = id(m.message_id)
  const group = peer.type === 'group' || peer.type === 'supergroup'
  if (from.is_bot !== false || m.sender_chat || m.via_bot || !digits.test(messageId) ||
      (!group && (peer.type !== 'private' || sender !== chat))) return
  const thread = id(m.message_thread_id) || undefined
  if (m.message_thread_id !== undefined && (!thread || !digits.test(thread))) return
  return { sender, chat, messageId, thread, group, at: Number(m.date), text: string(m.text) }
}
export function discordMessage(account: Account, data: unknown): Incoming | undefined {
  const packet = record(data), m = record(packet.d), author = record(m.author)
  const sender = string(author.id), chat = string(m.channel_id), messageId = string(m.id)
  if (packet.op !== 0 || packet.t !== 'MESSAGE_CREATE' || author.bot || author.system || m.webhook_id ||
      sender === account.account || ![0, 19].includes(Number(m.type)) || !digits.test(chat) || !digits.test(messageId)) return
  // A Discord thread has its own channel_id. Replies stay inside that channel.
  return { sender, chat, messageId, group: !!m.guild_id, at: Date.parse(string(m.timestamp)) / 1000, text: string(m.content) }
}
export function whatsappMessages(account: Account, data: unknown): Incoming[] {
  const body = record(data)
  if (body.object !== 'whatsapp_business_account') return []
  const results: Incoming[] = []
  for (const entry of list(body.entry)) for (const change of list(record(entry).changes)) {
    const value = record(record(change).value)
    if (record(change).field !== 'messages' || value.messaging_product !== 'whatsapp' ||
        record(value.metadata).phone_number_id !== account.account) continue
    for (const row of list(value.messages)) {
      const m = record(row), sender = string(m.from), messageId = string(m.id)
      if (m.type !== 'text' || !/^wamid\.[\w=+/-]{1,480}$/.test(messageId)) continue
      results.push({ sender, chat: sender, messageId, group: false, at: Number(m.timestamp), text: string(record(m.text).body) })
    }
  }
  return results
}
