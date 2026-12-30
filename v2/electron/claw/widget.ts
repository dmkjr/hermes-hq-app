import { say } from '../dialogText'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { record } from '../../src/shared/identity'
import { authorizationPage } from '../authorizationPage'
import { pretty, rows, safe, scrub, text, validKey, type Data } from './fields'
import { resolveFrame } from './frames'
import type { ClawWire, Grant, Page } from './page'

export type BoardRef = { agentId: string; sessionKey: string }
export function matches(ref: BoardRef, d: Data) {
  const key = text(d.sessionKey)
  const canon = (s: string) => (s.startsWith('agent:') ? s : 'agent:' + ref.agentId + ':' + s)
  return (!key || canon(key) === canon(ref.sessionKey)) && (!d.agentId || d.agentId === ref.agentId)
}
export const readable = (item: Data) => ['none', 'granted'].includes(text(item.grantState) || 'none')
export function sameWidget(a: Data, b: Data) {
  return [
    'instanceId',
    'name',
    'revision',
    'grantState',
    'declared',
    'declaredSummary',
    'pluginKind',
    'contentKind',
    'title',
  ].every((k) => isDeepStrictEqual(a[k], b[k]))
}
type Confirm = (title: string, reason: string) => Promise<void>
export type WidgetView = {
  title: string
  url: string
  valid: () => boolean
  close: () => void
  signal: AbortSignal
  onInvalid?: (fn: () => void) => () => void
  invoke: (method: string, params: Data, confirm: Confirm) => Promise<unknown>
}
const key = (value: unknown) => {
  const id = text(value)
  if (!validKey(id)) throw Error('Invalid widget field.')
  return id
}
function validWidgetParams(value: unknown, depth = 0): boolean {
  if (depth > 18) return false
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object') return false
  if (Array.isArray(value)) return value.length <= 500 && value.every((item) => validWidgetParams(item, depth + 1))
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  const entries = Object.entries(value)
  if (entries.length > 500) return false
  return entries.every(([k, v]) => validKey(k) && validWidgetParams(v, depth + 1))
}
// A widget gets a capability for this window only. Its view ticket and gateway
// credentials stay in main. No request from the frame selects an RPC method.
// Inside HQ's page a widget is still readable while changes are off. Only its
// actions stop, and it outlives the refreshes of the page that opened it.
export function widgetView(p: Page, ref: BoardRef, widget: Data, inline = false): WidgetView {
  let closed = false
  const life = new AbortController()
  const valid = () => !closed && p.wire.valid() && (inline || p.writable())
  const title = safe(widget.title || widget.name, 120)
  const frame = p.host.gateway && resolveFrame(p.host.gateway(), widget.frameUrl)
  if (!frame || !text(widget.viewTicket) || !readable(widget))
    throw Error('Refresh the dashboard to obtain a valid widget.')
  const wire: ClawWire = p.wire
  let ticket = text(widget.viewTicket)
  let renewed = Date.now()
  const ttl = Number(widget.viewTicketTtlMs)
  const emitted = new Map<string, number>()
  let attempts: number[] = []
  let busy = false
  const call = async (method: string, params: Data, grant: Grant = 'write') => {
    if (!valid() || !wire.supports(method) || !wire.allows(grant, method) || (grant !== 'read' && !p.writable()))
      throw Error('Unavailable widget capability.')
    const result = await wire.request(method, params, 30000)
    if (!valid() || result.ok === false || result.applied === false) throw Error('Widget request failed.')
    return result
  }
  async function refresh() {
    const result = await call('board.get', ref, 'read')
    const found = rows(result.widgets).filter(
      (w) => w.name === widget.name && isDeepStrictEqual(w.instanceId, widget.instanceId),
    )
    const latest = found.length === 1 ? found[0] : undefined
    if (
      !matches(ref, result) ||
      !latest ||
      !sameWidget(widget, latest) ||
      !readable(latest) ||
      !text(latest.viewTicket)
    )
      throw Error('Widget changed. Reopen the dashboard.')
    ticket = text(latest.viewTicket)
    renewed = Date.now()
  }
  async function invoke(method: string, d: Data, confirm: Confirm) {
    if (!valid()) throw Error('Gateway disconnected.')
    if (method === 'host.open') {
      const link = authorizationPage(d.url)
      await confirm(say('Open link'), link.host)
      if (!valid()) throw Error('Gateway disconnected.')
      await p.host.open(link.url)
      return { ok: true }
    }
    if (ttl > 0 && Date.now() - renewed >= Math.max(0, ttl - 1000)) await refresh()
    if (method === 'data.read') {
      const bindingId = key(d.bindingId)
      return scrub(
        await call(
          'board.data.read',
          { ticket, bindingId, ...(d.params ? { params: record(d.params) } : {}) },
          'read',
        ),
      )
    }
    if (method === 'state.emit') {
      const payload = d.payload ?? null
      const raw = JSON.stringify(payload)
      if (Buffer.byteLength(raw) > 8192) throw Error('Widget state is too large.')
      const now = Date.now()
      for (const [k, when] of emitted) if (when + 5000 <= now) emitted.delete(k)
      if (emitted.has(raw)) return { ok: true, appended: false, coalesced: true }
      attempts = attempts.filter((n) => n + 60000 > now)
      if (attempts.length >= 12) throw Error('Too many widget updates.')
      attempts.push(now)
      emitted.set(raw, now)
      try {
        return scrub(await call('board.event', { ticket, payload }))
      } catch (e) {
        emitted.delete(raw)
        throw e
      }
    }
    if (busy) throw Error('Finish the previous widget action.')
    busy = true
    try {
      if (method === 'prompt.send') {
        const message = text(d.text)
        if (!message || message.length > 8000 || safe(message, 8000) !== message)
          throw Error('Review this message in chat.')
        await call('board.prompt.authorize', { ticket })
        await confirm(say('Send to %@', ref.sessionKey), message)
        await refresh()
        await call('chat.send', { sessionKey: ref.sessionKey, message, idempotencyKey: randomUUID() })
        return { ok: true }
      }
      if (method === 'action.run' || method === 'cron.trigger') {
        const action = method === 'cron.trigger' ? method : key(d.action)
        const params = method === 'cron.trigger' ? { jobId: key(d.jobId) } : { params: record(d.params) }
        if (!validWidgetParams(params)) throw Error('Check this action on the gateway.')
        const raw = JSON.stringify(params, null, 2)
        const display = pretty(params)
        if (!raw || raw.length > 8000 || display !== raw || safe(action) !== action)
          throw Error('Check this action on the gateway.')
        await confirm(say('Run %@', action), display)
        await refresh()
        return scrub(await call('board.action', { ticket, action, ...params }))
      }
      throw Error('Unsupported widget request.')
    } finally {
      busy = false
    }
  }
  const signal = inline ? life.signal : p.signal
  return {
    title,
    url: frame.href,
    valid,
    signal,
    onInvalid: (fn) => {
      const off = wire.listen?.((name) => {
        if (name === 'connection.closed' || !valid()) fn()
      })
      signal.addEventListener('abort', fn, { once: true })
      return () => {
        off?.()
        signal.removeEventListener('abort', fn)
      }
    },
    invoke,
    close: () => {
      closed = true
      life.abort()
    },
  }
}
