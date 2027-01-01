import { previewSource } from '../../src/hq/bot-preview'
import { quietPreview } from '../../src/shared/chatPreview'
import { record, string } from '../../src/shared/identity'
import { uiText } from '../../src/shared/localization'
import { notificationPreview } from '../../src/shared/notificationPreview'
import { quietable, type ClearNotices, type Notice } from '../../src/shared/notifications'
import { requestDetail } from '../../src/shared/requestNotice'
import { askedEvent } from '../alertSources'
import type { AlertPreferences } from '../backgroundAlerts'
import type { Fields } from './types'

export type HostAlertsDeps = {
  /** As the last window left them. Without any, HQ does not know that alerts are wanted. */
  preferences(): AlertPreferences | undefined
  mutedUntil(profile: string): number
  name(profile: string): string
  /** An open window has this chat, so it tells of everything there itself. */
  followed(profile: string, sid: string): boolean
  /** The background check is on, which tells of replies in a Bot's own chat. */
  watched(): boolean
  send(notice: Notice): void
  clear(target: ClearNotices): void
  /** Shows a notification of HQ's own, whatever the person chose about alerts. */
  tell(title: string, detail: string): void
}

/** Alerts for what no window shows: a chat nobody opened that waits for the person, and a schedule that ended. */
export class HostAlerts {
  private readonly asked = new Map<string, ClearNotices>()
  constructor(private readonly deps: HostAlertsDeps) {}

  receive(event: string, payload: Fields) {
    if (event === 'chat' && payload.checkIn === true && payload.state === 'final') {
      const sid = string(payload.sessionKey)
      const profile = owner(sid)
      if (!profile || this.deps.followed(profile, sid) || (sid.endsWith(':main') && this.deps.watched())) return
      if (this.deps.preferences()?.projectNotify?.some((p) => p.profile === profile && p.session === sid)) return
      // No personal commitment or filename in a background banner.
      return this.send({ profile, sid, eventId: 'reply:' + sid + ':' + String(record(payload.message).timestamp),
        title: '', category: 'replies', detail: uiText('New check-in') })
    }
    if (event === 'hq.access.changed') return this.gave(payload)
    if (event === 'cron.changed') return payload.action === 'finished' ? this.ran(payload) : undefined
    const ask = askedEvent(event, payload)
    if (!ask) return
    if (ask.over) {
      const target = this.asked.get(ask.id)
      this.asked.delete(ask.id)
      return target && this.deps.clear(target)
    }
    const { id, sid, question } = ask
    const profile = owner(sid)
    if (!question || !profile || this.asked.has(id) || this.deps.followed(profile, sid)) return
    const eventId = 'request:' + id
    this.asked.set(id, { profile, sid, eventId })
    const approval = question.type === 'approval'
    this.send({
      profile, sid, eventId, title: '', category: approval ? 'approvals' : 'questions', expires: question.expiresAt,
      detail: this.deps.preferences()?.showBody
        ? requestDetail(question)
        : uiText(approval ? 'Review an approval request' : 'A question needs your reply'),
    })
  }
  /** A phone changed where Bots get their answers. */
  private provider(p: Fields, phone: string) {
    const said: Record<string, string> = { phone, provider: notificationPreview(string(p.name)), name: notificationPreview(string(p.renamed)) }
    const words = uiText(
      p.action === 'removed' ? '{phone} removed {provider}.' : p.action === 'renamed' ? '{phone} renamed {provider} “{name}”.'
        : p.action === 'changed' ? '{phone} changed {provider}.' : '{phone} added {provider}.')
    this.deps.tell(uiText('Models & keys'), words.replace(/\{(phone|provider|name)\}/g, (_, name) => said[name]))
  }
  /** A phone changed which apps Bots can reach. */
  private app(p: Fields, phone: string) {
    const name = notificationPreview(string(p.name))
    const words = uiText(
      p.action === 'key' ? '{phone} set up Connect Apps with a Composio key.' : p.action === 'forgot' ? '{phone} removed the Composio key.'
        : p.action === 'connected' ? '{phone} connected {app}.' : p.action === 'disconnected' ? '{phone} disconnected {app}.'
          : name ? '{phone} let {app} use connected apps.' : '{phone} let all Bots use connected apps.')
    this.deps.tell(uiText('Connect Apps'), words.replace(/\{(phone|app)\}/g, (_, key) => (key === 'phone' ? phone : name)))
  }
  /** A phone gave Full access. Whoever sits here must hear of it, so no switch and no quiet hour holds it back. */
  private gave(p: Fields) {
    const phone = notificationPreview(string(record(p.phone).name)) || uiText('Your phone')
    if (p.kind === 'provider') return this.provider(p, phone)
    if (p.kind === 'app') return this.app(p, phone)
    const bot = notificationPreview(string(p.name)) || string(p.agentId)
    if (p.kind === 'fallbacks') {
      const detail = uiText('{phone} changed fallback models for {Bot}.').replace(/\{(phone|Bot)\}/g, (_, field) => field === 'phone' ? phone : bot)
      return this.deps.tell(uiText('Fallback models'), detail)
    }
    const named = notificationPreview(string(p.renamed))
    const words = uiText(
      p.kind !== 'bot' ? '{phone} can now use Bots with Full access.'
        : p.autoApprove === true ? '{phone} turned on Full access and auto-approval for {Bot}.'
        : named ? '{phone} gave {Bot} Full access and renamed it “{name}”.' : '{phone} gave {Bot} Full access.')
    const said: Record<string, string> = { phone, Bot: bot, name: named }
    this.deps.tell(uiText('Full access'), words.replace(/\{(phone|Bot|name)\}/g, (_, name) => said[name]))
  }
  private ran(p: Fields) {
    const sid = string(p.sessionKey)
    const profile = string(p.agentId)
    // Whoever stopped it knows.
    if (!profile || p.stopped === true || (sid && this.deps.followed(profile, sid))) return
    const ok = p.status === 'ok'
    const main = !!sid && !sid.includes(':cron:')
    if (main && this.deps.watched()) return
    const said = string(ok ? p.summary : p.error)
    if (ok && said && quietPreview(said)) return
    const words = this.deps.preferences()?.showBody ? notificationPreview(ok ? previewSource(said) : said) : ''
    this.send({
      profile, ...(sid ? { sid } : {}), eventId: 'job:' + string(p.runId), title: '', category: ok ? 'work' : 'errors',
      detail: words || uiText(ok ? 'A schedule finished' : 'A schedule failed'),
    })
  }
  private send(notice: Notice) {
    const preferences = this.deps.preferences()
    const category = notice.category!
    if (!preferences?.notifications || preferences.disabledAlerts.includes(category)) return
    if (quietable.includes(category) && this.deps.mutedUntil(notice.profile) > Date.now()) return
    this.deps.send({ ...notice, title: this.deps.name(notice.profile) })
  }
}
const owner = (sid: string) => /^agent:([^:]+):/.exec(sid)?.[1]
