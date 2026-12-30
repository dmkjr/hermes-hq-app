import type * as W from '../vendor/hermes/gateway-contract.generated'
import type { Ops, Question } from '../src/shared/types'
import { record, string } from '../src/shared/identity'
import { promptDeadline } from '../src/shared/questions'
import { nowConnected } from '../src/shared/connectionWords'

/* Hermes opens a connection card with an event and drives it by operation id. Nothing here is
   a server request: the Bot waits on its own operation, so a card that HQ never shows holds
   that Bot until the operation's deadline. */
type Rpc = (method: 'connection.respond' | 'connectors.connect' | 'connectors.operation.wake', params: Record<string, unknown>) => Promise<unknown>
const ref = (...parts: string[]) => JSON.stringify(parts)
const connected = (targets: W.ConnectionOperationTarget[]) =>
  targets.filter(nowConnected).map((target) => target.display || target.name)

const MAX_CARDS = 128

export class ConnectionCards {
  private cards = new Map<string, Question>()

  private prune(now = Date.now()) {
    for (const [key, q] of this.cards) {
      if (q.expiresAt && q.expiresAt <= now) this.cards.delete(key)
    }
  }
  private store(key: string, q: Question) {
    this.cards.delete(key)
    this.cards.set(key, q)
    while (this.cards.size > MAX_CARDS) this.cards.delete(this.cards.keys().next().value!)
  }

  private question(p: Record<string, unknown>): Question | undefined {
    const id = string(p.op_id)
    if (!id || !Array.isArray(p.targets)) return
    const suggested = record(p.display).suggested
    return {
      id,
      type: 'connection',
      generation: 0,
      frame: id,
      title: 'Connect an app',
      operation: { seq: Number(p.seq) || 0 },
      expiresAt: promptDeadline(p),
      targets: p.targets as W.ConnectionOperationTarget[],
      ...(Array.isArray(suggested) && { suggested: suggested.filter((slug) => typeof slug === 'string') }),
    }
  }
  open(profile: string, sid: string, payload: Record<string, unknown>) {
    this.prune()
    const q = this.question(payload)
    if (!q) return
    if (q.expiresAt && q.expiresAt <= Date.now()) return
    const old = this.get(profile, sid, q.id)
    // A replayed request can arrive after a newer update.
    if (old && old.operation!.seq > q.operation!.seq) return old
    this.store(ref(profile, sid, q.id), q)
    return q
  }
  /** Apply one transition. A settled operation returns the apps it connected. */
  update(profile: string, sid: string, payload: Record<string, unknown>): { question?: Question; settled?: string[] } | undefined {
    const old = this.get(profile, sid, string(payload.op_id))
    if (!old) return
    const next = this.question(payload)
    if (!next || next.operation!.seq < old.operation!.seq) return
    if (payload.settled === true) {
      this.cards.delete(ref(profile, sid, old.id))
      return { settled: connected(next.targets!) }
    }
    const question = { ...next, suggested: old.suggested }
    this.store(ref(profile, sid, old.id), question)
    return { question }
  }
  /** The resume snapshot names the one open operation, or none. */
  restore(profile: string, sid: string, pending: unknown) {
    this.prune()
    const p = record(pending)
    for (const [key, q] of this.cards)
      if (key === ref(profile, sid, q.id) && q.id !== p.op_id) this.cards.delete(key)
    return this.open(profile, sid, p)
  }
  get(profile: string, sid: string, id: string) {
    const key = ref(profile, sid, id)
    const card = this.cards.get(key)
    if (card?.expiresAt && card.expiresAt <= Date.now()) {
      this.cards.delete(key)
      return undefined
    }
    return card
  }
  list(profile: string, sid: string) {
    this.prune()
    return [...this.cards].filter(([key, q]) => key === ref(profile, sid, q.id)).map(([, q]) => q)
  }
  forget(profile?: string) {
    if (profile === undefined) this.cards.clear()
    else for (const key of this.cards.keys()) if (JSON.parse(key)[0] === profile) this.cards.delete(key)
  }
  async act(q: Ops['connectionCard'][0], request: Rpc) {
    const card = this.get(q.profile, q.sid, q.id)
    if (!card || (card.expiresAt && card.expiresAt <= Date.now()))
      throw Error('This request is no longer pending. Refresh the chat.')
    const params = { op_id: card.id, owner: { type: 'session', session_id: q.sid } }
    if (q.action === 'wake') return void (await request('connectors.operation.wake', params))
    if (q.action === 'continue')
      return void (await request('connection.respond', { ...params, result: { settled_by: 'continue' } }))
    const target = card.targets?.find((target) => target.name === q.name)
    if (!target) throw Error('This request changed. Review the current request before responding.')
    if (q.action === 'retry')
      return void (await request('connectors.connect', { owner: params.owner, connectors: [target.name], reconnect: true }))
    if (q.action !== 'approve' && q.action !== 'skip') throw Error('Review this connection again.')
    const asked = new Set(target.required_env?.map((field) => field.name))
    const env = q.action === 'approve'
      ? Object.fromEntries(Object.entries(q.env ?? {}).filter(([key, value]) => asked.has(key) && typeof value === 'string' && value))
      : {}
    await request('connection.respond', {
      ...params,
      result: {
        targets: [{
          name: target.name,
          status: q.action === 'approve' ? 'approved' : 'skipped',
          ...(Object.keys(env).length && { env }),
        }],
      },
    })
  }
}
