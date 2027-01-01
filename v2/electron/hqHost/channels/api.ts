import { randomUUID } from 'node:crypto'
import { record, string } from '../../../src/shared/identity'
import type { Channel } from '../../../src/shared/hqChannels'
import type { Fields } from '../types'
import { digits, invalid, type Account } from './messages'

const slack = 'https://slack.com/api/'
const discord = 'https://discord.com/api/v10/'
const graph = 'https://graph.facebook.com/v24.0/'
const telegram = (token: string) => 'https://api.telegram.org/bot' + token + '/'
const verifyFailed = () => invalid('Couldn’t verify the messaging account. Check the credentials and permissions.')
export const secret = (v: unknown, pattern = /^[A-Za-z0-9_.:+/=-]{8,4096}$/) => {
  if (typeof v !== 'string' || !pattern.test(v)) throw invalid()
  return v
}
type Post = Fields | URLSearchParams
// Only fixed service URLs. Never follow a redirect carrying credentials or pass a provider error
// upstream. In particular, Telegram requires the token in the URL itself.
export class ChannelAPI {
  constructor(private readonly request: typeof fetch) {}

  private async api(url: string, signal: AbortSignal, authorization?: string, data?: Post, timeout = 12000) {
    try {
      const form = data instanceof URLSearchParams
      const response = await this.request(url, {
        method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        headers: { ...(authorization && { authorization }), ...(data && !form && { 'content-type': 'application/json' }) },
        body: data ? (form ? data : JSON.stringify(data)) : undefined,
      })
      if (!response.ok) throw verifyFailed()
      const result = record(await response.json())
      if (result.error || result.ok === false) throw verifyFailed()
      return result
    } catch {
      throw verifyFailed()
    }
  }

  async verify(provider: Channel, p: Fields, signal: AbortSignal, installed?: string): Promise<Account> {
    switch (provider) {
      case 'slack': {
        const token = secret(installed ?? p.token, /^xoxb-[\w-]{8,4096}$/)
        const appToken = secret(p.appToken, /^xapp-[\w-]{8,4096}$/)
        const who = await this.api(slack + 'auth.test', signal, 'Bearer ' + token, {})
        if (!who.ok || !who.bot_id || !who.user_id || !who.team_id) throw verifyFailed()
        await this.socketURL(appToken, signal)
        return { provider, token, account: string(who.user_id), team: string(who.team_id), appToken }
      }
      case 'telegram': {
        const token = secret(p.token, /^\d{3,20}:[\w-]{8,256}$/)
        const me = record((await this.api(telegram(token) + 'getMe', signal)).result)
        if (me.is_bot !== true || !Number.isSafeInteger(me.id)) throw verifyFailed()
        const hook = record((await this.api(telegram(token) + 'getWebhookInfo', signal)).result)
        if (hook.url !== '') throw invalid('Use a dedicated Telegram bot with no webhook.')
        return { provider, token, account: String(me.id) }
      }
      case 'discord': {
        const token = secret(p.token)
        const me = await this.api(discord + 'users/@me', signal, 'Bot ' + token)
        if (me.bot !== true || !digits.test(string(me.id))) throw verifyFailed()
        return { provider, token, account: string(me.id) }
      }
      case 'whatsapp': {
        const token = secret(p.token), account = secret(p.phoneId, digits)
        const appSecret = secret(p.appSecret), verifyToken = secret(p.verifyToken, /^[\w-]{16,128}$/)
        const phone = await this.api(graph + account + '?fields=id,display_phone_number', signal, 'Bearer ' + token)
        if (phone.id !== account || !phone.display_phone_number) throw verifyFailed()
        return { provider, token, account, appSecret, verifyToken }
      }
    }
  }
  async install(fields: URLSearchParams, signal: AbortSignal) {
    const answer = await this.api(slack + 'oauth.v2.access', signal, undefined, fields)
    if (!answer.ok || answer.token_type !== 'bot' || answer.expires_in) throw verifyFailed()
    return secret(answer.access_token, /^xoxb-[\w-]{8,4096}$/)
  }
  async socketURL(appToken: string, signal: AbortSignal) {
    const answer = await this.api(slack + 'apps.connections.open', signal, 'Bearer ' + appToken, new URLSearchParams())
    if (!answer.ok || !/^wss:\/\/[a-z0-9.-]+\.slack\.com\//i.test(string(answer.url))) throw verifyFailed()
    return string(answer.url)
  }
  async updates(token: string, signal: AbortSignal, offset?: number) {
    const answer = await this.api(telegram(token) + 'getUpdates', signal, undefined,
      { offset, timeout: 25, allowed_updates: ['message'] }, 40000)
    if (!answer.ok || !Array.isArray(answer.result)) throw verifyFailed()
    return answer.result as unknown[]
  }

  async send({ provider, token, account }: Account, target: { chat: string; thread?: string; messageId?: string }, text: string, signal: AbortSignal,
    delivery?: { through: number; accepted(through: number): void }) {
    const { chat, thread, messageId } = target
    if (!text.trim() || text.length > 64000) throw invalid()
    // Use UTF-16 limits conservatively and never cut a surrogate pair in two.
    const limit = provider === 'discord' ? 2000 : 4000
    for (let start = delivery?.through ?? 0; start < text.length;) {
      let end = start + limit
      if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--
      const part = text.slice(start, end)
      start = end
      if (!part.trim()) continue
      signal.throwIfAborted()
      switch (provider) {
        case 'slack': {
          const reply = await this.api(slack + 'chat.postMessage', signal, 'Bearer ' + token, {
            channel: chat, thread_ts: thread, text: part, mrkdwn: false, parse: 'none', unfurl_links: false, unfurl_media: false,
          })
          if (!reply.ok || !reply.ts) throw verifyFailed()
          break
        }
        case 'telegram': {
          const reply = await this.api(telegram(token) + 'sendMessage', signal, undefined, {
            chat_id: chat, text: part, link_preview_options: { is_disabled: true },
            ...(thread && { message_thread_id: Number(thread) }),
            ...(messageId && { reply_parameters: { message_id: Number(messageId) } }),
          })
          if (!reply.ok || !record(reply.result).message_id) throw verifyFailed()
          break
        }
        case 'discord': {
          if (!digits.test(chat)) throw invalid()
          const reply = await this.api(discord + 'channels/' + chat + '/messages', signal, 'Bot ' + token, {
            content: part, allowed_mentions: { parse: [], replied_user: false },
            ...(messageId && { message_reference: { message_id: messageId, channel_id: chat } }),
          })
          if (!reply.id) throw verifyFailed()
          break
        }
        case 'whatsapp': {
          const reply = await this.api(graph + account + '/messages', signal, 'Bearer ' + token, {
            messaging_product: 'whatsapp', to: chat, type: 'text', text: { body: part, preview_url: false },
            ...(messageId && { context: { message_id: messageId } }),
          })
          if (!Array.isArray(reply.messages) || !record(reply.messages[0]).id) throw verifyFailed()
          break
        }
      }
      delivery?.accepted(Math.min(end, text.length))
    }
  }

  async direct(account: Account, sender: string, signal: AbortSignal) {
    if (account.provider !== 'discord') return sender
    const dm = await this.api(discord + 'users/@me/channels', signal, 'Bot ' + account.token, { recipient_id: sender })
    return secret(dm.id, digits)
  }
}

/** The operator owns the Slack app and its registered HTTPS landing page. Keep the
 * one-use state on the host, bound to the same caller, Bot, audience and revision.
 * The app secret is supplied only when redeeming the returned URL. */
export class SlackInstall {
  private pending = new Map<string, { redirect: string; clientId: string; state: string; expires: number }>()
  begin(key: string, p: Fields, now: number) {
    const clientId = secret(p.clientId, /^\d{1,32}\.\d{1,32}$/)
    const redirect = string(p.redirect)
    if (redirect.length > 1024 || !URL.canParse(redirect)) throw invalid()
    const url = new URL(redirect)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href !== redirect) throw invalid()
    const state = randomUUID()
    for (const [id, item] of this.pending) if (item.expires <= now) this.pending.delete(id)
    if (this.pending.size >= 32 && !this.pending.has(key)) throw invalid()
    this.pending.set(key, { redirect, clientId, state, expires: now + 600000 })
    const scope = ['chat:write', ...(!p.room ? ['im:history'] : ['app_mentions:read', string(p.room).startsWith('G') ? 'groups:history' : 'channels:history,groups:history'])]
    return 'https://slack.com/oauth/v2/authorize?' + new URLSearchParams({ client_id: clientId, redirect_uri: redirect, scope: scope.join(','), state })
  }
  finish(key: string, p: Fields, now: number) {
    const pending = this.pending.get(key)
    const raw = string(p.callback)
    const failed = () => invalid('Slack sign-in expired or changed. Start again.')
    if (!pending || pending.expires <= now || raw.length > 4096 || !URL.canParse(raw)) throw failed()
    const callback = new URL(raw)
    const params = new URLSearchParams(callback.search)
    const code = params.get('code')
    callback.search = ''
    if (callback.href !== pending.redirect || !code || params.get('state') !== pending.state || params.has('error')) throw failed()
    this.pending.delete(key)
    return new URLSearchParams({
      client_id: pending.clientId, client_secret: secret(p.clientSecret), redirect_uri: pending.redirect, code,
    })
  }
  clear() { this.pending.clear() }
}
