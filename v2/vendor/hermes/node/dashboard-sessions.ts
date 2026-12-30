import type {
  PromptSubmitResult, SessionActiveListResult, SessionListResult, SessionResumeResult, StoredTranscriptResult
} from '../gateway-contract.generated.js'

type Params = Record<string, unknown>
type Send = <T>(method: string, params: Params) => Promise<T>
export type DashboardHistory = (sid: string, limit: number, cursor?: string) => Promise<StoredTranscriptResult>

const changed = 'The conversation changed. Reopen it before continuing.'

/** A connection speaks only for its own Bot. The Jobs count is the one exception: it lists every Bot's
 * jobs over the primary connection and checks which Bot the gateway answered for (`scoped`). */
export function wrongProfile(own: string, method: string, params: Record<string, unknown>) {
  if (params.profile == null || params.profile === own) return false
  return !(own === 'default' && method === 'cron.manage' && params.action === 'list')
}

const MAX_SESSIONS = 256

/** A standalone dashboard addresses live RPCs by a transient runtime id. HQ keeps
 * the stored id everywhere outside this socket, including for inbound events. */
export class DashboardSessions {
  private readonly live = new Map<string, string>()
  private readonly stored = new Map<string, string>()

  constructor(private readonly profile: string) {}

  storedId(runtime: string) {
    return this.stored.get(runtime)
  }

  async request(method: string, original: Params, send: Send, history?: DashboardHistory) {
    const params = { ...original }
    if (wrongProfile(this.profile, method, params)) throw Error('Hermes profile changed. Reopen this conversation.')
    const sid = typeof params.session_id === 'string' ? params.session_id : ''

    if (method === 'session.transcript') {
      if (!history || !sid || params.subagent_id || params.order !== 'latest') throw Error('This dashboard cannot read that transcript.')
      return history(sid, Number(params.limit), typeof params.cursor === 'string' ? params.cursor : undefined)
    }

    if (method === 'session.list' && params.scope === 'live') {
      const { sessions } = await send<SessionActiveListResult>('session.active_list', {})
      return { sessions: sessions.filter(row => row.session_key).map(row => ({ ...row, id: row.session_key })) }
    }
    if (method === 'session.list' && params.scope === 'stored') {
      if (params.cursor) throw Error('Refresh the saved chat list.')
      const { sessions } = await send<SessionListResult>('session.list', { limit: params.limit })
      const query = typeof params.query === 'string' && params.query.trim().toLowerCase()
      return { sessions: query ? sessions.filter(row =>
        [row.id, row.title, row.preview].some(value => value?.toLowerCase().includes(query))) : sessions }
    }

    if (method === 'session.create' || method === 'session.resume') {
      if (method === 'session.create') {
        params.source = 'desktop'
        if (params.request_id) params.idempotency_key = params.request_id
        delete params.request_id
      } else if (!sid) throw Error(changed)
      const snapshot = await send<SessionResumeResult>(method, params)
      const runtime = snapshot.session_id
      const stored = snapshot.stored_session_id || snapshot.session_key || snapshot.resumed
      if (!runtime || typeof runtime !== 'string' || !stored || typeof stored !== 'string' ||
          !snapshot.info || (snapshot.info.profile_name && snapshot.info.profile_name !== this.profile) ||
          (method === 'session.resume' && (stored !== sid || (snapshot.resumed && snapshot.resumed !== sid))) ||
          (snapshot.open_requests && (!Array.isArray(snapshot.open_requests) ||
            snapshot.open_requests.some(req => req?.params?.session_id !== runtime))) ||
          (this.stored.has(runtime) && this.stored.get(runtime) !== stored)) throw Error(changed)
      const prior = this.live.get(stored)
      if (prior) this.stored.delete(prior)
      this.live.delete(stored)
      this.live.set(stored, runtime)
      this.stored.set(runtime, stored)
      while (this.live.size > MAX_SESSIONS) {
        const oldestStored = this.live.keys().next().value!
        const oldestRuntime = this.live.get(oldestStored)
        this.live.delete(oldestStored)
        if (oldestRuntime) this.stored.delete(oldestRuntime)
      }
      return { ...snapshot, session_id: stored, stored_session_id: stored, running: !!snapshot.running }
    }

    if (sid) {
      const runtime = this.live.get(sid)
      if (!runtime) throw Error(changed)
      this.live.delete(sid)
      this.live.set(sid, runtime)
      params.session_id = runtime
    }
    if (method === 'prompt.submit') {
      if (!sid) throw Error(changed)
      // These IDs belong to the authority's durable queue. A standalone
      // dashboard only reports a real admission when it forwarded the turn.
      delete params.input_id
      delete params.submission_id
      const receipt = await send<PromptSubmitResult>(method, params)
      if (receipt.voice_stopped) return receipt
      if (receipt.status === 'cancelled') throw Error('Hermes cancelled this message.')
      const status = receipt.status === 'streaming' || receipt.status === 'redirected' ? 'started' : receipt.status
      return { status: status ?? 'unknown', ref: { session_id: sid }, admission_id: receipt.admission_id }
    }
    return send(method, params)
  }
}
