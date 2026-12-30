import type { InboxItem } from '../vendor/hermes/gateway-contract.generated'
import { inboxPage } from './shared/inbox'
import {alertsOn} from './shared/notifications'
import { millis } from './shared/identity'
import type { State } from './store'

export async function markDelivery(profile:string,sid:string,read:boolean){
  const ack=await window.hq.rpc(profile,'inbox.read',{session_id:sid,read})
  if(ack.session_id===sid&&ack.unread===!read)return
  // Older gateways acknowledged the request with {ok:true}. Read back the
  // same item before advancing the unread counter on those gateways.
  if(ack.session_id==null&&ack.unread==null){
    const after=await window.hq.rpc(profile,'inbox.list',{limit:200})
    if(inboxPage(after,profile).items.some(row=>row.session_id===sid&&row.unread===!read))return
  }
  throw Error('Hermes did not confirm the Inbox change. Refresh Inbox to check it.')
}

// Scope the watermark to this opt-in, so toggling alerts never replays an
// earlier Inbox. The local cache contains session references only.
export function deliveryNotice(items: InboxItem[], since: number, seen: string[], showBody: boolean, profile?: string) {
  const recent = inboxPage({items,unread_count:0},profile).items
    .filter((item) => item.session_id && !item.running && millis(item.delivered_at) > since)
    .sort((a, b) => b.delivered_at - a.delivered_at)
  const fresh = recent.filter((item) => item.unread && !seen.includes(item.session_id))
  const first = fresh[0]
  return {
    seen: [...new Set([...recent.map((item) => item.session_id), ...seen])].slice(0, 400),
    sid: first?.session_id,
    detail:
      fresh.length > 1
        ? fresh.length + ' new Inbox deliveries'
        : showBody && first?.job_name
          ? first.job_name.replace(/[\u0000-\u001F]/g, ' ').slice(0, 100) + ' · Result ready'
          : 'New Inbox delivery',
  }
}

export const DELIVERIES_STARTUP_DELAY_MS = 3000

export function watchDeliveries(
  get: () => State,
  subscribe: (listener: (s: State, old: State) => void) => () => void,
  options?: { initialDelay?: number },
) {
  const pending = new Set<string>()
  const timers = new Map<string, number>()
  let closed = false
  function owner(profile: string) {
    const { prefs, bots } = get()
    if (
      closed ||
      !alertsOn(prefs,profile,'inbox') ||
      !Object.hasOwn(prefs.inboxAlerts, profile)
    )
      return
    const since = prefs.inboxAlerts[profile]
    const bot = bots.find((b) => b.id === profile && !b.members && !b.hidden)
    if (bot && Number.isFinite(since) && since > 0) return { since, name: bot.name, showBody: prefs.showBody }
  }
  async function check(profile: string) {
    const eligible = owner(profile)
    if (!eligible || pending.has(profile)) return
    pending.add(profile)
    try {
      const { items } = await window.hq.rpc(profile, 'inbox.list', { limit: 200 })
      const current = owner(profile)
      if (!current || current.since !== eligible.since) return
      const key = 'hq.inboxNotified.' + profile
      const saved = JSON.parse(localStorage.getItem(key) || 'null')
      const seen = saved?.since === current.since && Array.isArray(saved?.seen) ? saved.seen : []
      const notice = deliveryNotice(items, current.since, seen, current.showBody, profile)
      if (notice.sid)
        await window.hq.call('notify', {
          title: current.name,
          profile,
          detail: notice.detail,
          sid: notice.sid,
          delivery: true,
        })
      localStorage.setItem(key, JSON.stringify({ since: current.since, seen: notice.seen }))
    } catch {
      // A disconnected profile or unavailable Inbox is retried on the next check.
    } finally {
      pending.delete(profile)
    }
  }
  const queue: string[] = []
  let active = 0
  function drain() {
    while (active < 2 && queue.length && !closed) {
      const profile = queue.shift()!
      if (pending.has(profile) || !owner(profile)) continue
      active++
      void check(profile).finally(() => {
        active--
        drain()
      })
    }
  }
  function schedule(profile: string, delay = 1200) {
    if (!owner(profile) || timers.has(profile) || pending.has(profile) || queue.includes(profile)) return
    timers.set(
      profile,
      window.setTimeout(() => {
        timers.delete(profile)
        if (!closed && owner(profile) && !pending.has(profile) && !queue.includes(profile)) {
          queue.push(profile)
          drain()
        }
      }, delay),
    )
  }
  const all = (delay?: number) => Object.keys(get().prefs.inboxAlerts).forEach((profile) => schedule(profile, delay))
  const stop = window.hq.listen((ev) => {
    if ((ev.kind === 'refresh' && ev.jobs) || (ev.kind === 'connection' && ev.state === 'online'))
      schedule(ev.profile)
  })
  const unsubscribe = subscribe((s, old) => {
    if (
      s.prefs.inboxAlerts !== old.prefs.inboxAlerts ||
      s.prefs.notifications !== old.prefs.notifications || s.prefs.muteUntil!==old.prefs.muteUntil || s.prefs.disabledAlerts!==old.prefs.disabledAlerts ||
      (!old.bots.length && s.bots.length)
    )
      all()
  })
  all(options?.initialDelay ?? DELIVERIES_STARTUP_DELAY_MS)
  const timer = window.setInterval(() => all(), 60000)
  return () => {
    closed = true
    stop()
    unsubscribe()
    window.clearInterval(timer)
    timers.forEach((t) => window.clearTimeout(t))
  }
}
