// The same sealed notification as the HQ push add-on. Only the paired device and this Mac know the key.
// The relay sees an APNs token, timing and an opaque box. Even inside it, no reply, command, question or Bot name.
import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { quietPreview } from '../../src/shared/chatPreview'
import { record, string } from '../../src/shared/identity'
import { askedEvent } from '../alertSources'
import type { PhoneCaller } from './phoneBots'
import { HostError, type Fields } from './types'

const topic = 'com.charlesmcdowell.dispatch'
const relay = 'https://push.getdispatchapp.com/v1/push'
const kinds = ['turnDone', 'turnError', 'approval', 'input', 'backgroundDone'] as const
type Kind = typeof kinds[number]
export type PhoneRegistration = {
  token: string
  secret: string
  environment: 'production' | 'sandbox'
  account: string
  kinds: Kind[]
  language: 'en' | 'zh'
  renewed: number
}
type Target = { id: string; push: PhoneRegistration }

function subscription(p: Fields, now: number): PhoneRegistration | undefined {
  const { token, secret, environment, account, language } = p
  if (typeof token !== 'string' || !/^(?:[a-f0-9]{2}){32,100}$/.test(token) ||
      typeof account !== 'string' || !/^[a-f0-9]{64}$/.test(account) ||
      typeof secret !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(secret) || Buffer.from(secret, 'base64').toString('base64') !== secret ||
      (environment !== 'production' && environment !== 'sandbox') || (language !== 'en' && language !== 'zh') ||
      !Array.isArray(p.kinds) || !p.kinds.length || p.kinds.length > kinds.length || !p.kinds.every((k) => kinds.includes(k))) return
  return { token, secret, environment, account, language, kinds: [...new Set<Kind>(p.kinds)], renewed: now }
}

export function validRegistration(p: PhoneRegistration): boolean {
  return !!p && Number.isSafeInteger(p.renewed) && !!subscription(p, p.renewed)
}

export function pushMethod(set: (id: string, push?: PhoneRegistration) => void, writable: () => void, now = Date.now) {
  return {
    'hq.phone.push': {
      scope: 'write' as const,
      readOnly: true, // opting out is always allowed
      run(p: Fields, by?: PhoneCaller) {
        if (!by) throw new HostError('FORBIDDEN', 'This isn’t available on your phone.')
        if (p.on === false) {
          set(by.phone.id)
          return { on: false }
        }
        writable()
        const push = p.on === true && subscription(p, now())
        if (!push) throw new HostError('INVALID_REQUEST', 'HQ couldn’t read this request. Update HQ on your phone and try again.')
        set(by.phone.id, push)
        return { on: true }
      },
    },
  }
}

type Notice = { session: string; kind: Kind; id: string; request?: string; settled?: true; job?: boolean }
const words: Record<Kind | 'jobError', [string, string]> = {
  turnDone: ['A Bot replied.', '机器人已回复。'],
  turnError: ['A Bot couldn’t finish its reply.', '机器人未能完成回复。'],
  approval: ['A Bot needs your approval. Open HQ to review.', '机器人需要你批准。请打开 HQ 查看。'],
  input: ['A Bot has a question for you.', '机器人有问题想问你。'],
  backgroundDone: ['A schedule finished.', '计划任务已完成。'],
  jobError: ['A schedule failed.', '计划任务失败。'],
}

function sealed(push: PhoneRegistration, notice: Notice) {
  const { token, environment, account, language } = push
  const { kind, session, request, settled } = notice
  const profile = /^agent:([^:]+):/.exec(session)?.[1]
  if (!profile || session.length > 512) return
  const key = Buffer.from(push.secret, 'base64')
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('dispatch-push seal v1'))
  const body = words[notice.job && kind === 'turnError' ? 'jobError' : kind][language === 'zh' ? 1 : 0]
  const aps = settled ? { 'content-available': 1 } : { alert: { title: 'HQ', body }, 'thread-id': session, sound: 'default' }
  const dispatch = { kind, session, profile, account, request, settled, hqMac: true }
  const box = Buffer.concat([nonce, cipher.update(JSON.stringify({ aps, dispatch })), cipher.final(), cipher.getAuthTag()]).toString('base64')
  const kid = createHash('sha256').update(key).digest('hex').slice(0, 16)
  const collapseId = createHmac('sha256', key).update('hq-alert:' + notice.id).digest('hex').slice(0, 32)
  const payload = {
    aps: settled ? { 'content-available': 1 } : {
      alert: { title: 'Hermes HQ', body: 'New notification' }, 'mutable-content': 1, sound: 'default',
      'interruption-level': 'active', 'relevance-score': request ? 1 : 0.5,
    },
    seal: { v: 1, kid, box },
  }
  return { token, environment, topic, pushType: settled ? 'background' : 'alert', collapseId, payload }
}

export type PhoneRelay = (body: NonNullable<ReturnType<typeof sealed>>) => Promise<number>
async function send(body: Parameters<PhoneRelay>[0]) {
  const response = await fetch(relay, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10_000),
  })
  await response.body?.cancel()
  return response.status
}

/** Independent of Mac alert preferences, the front window and a phone's socket. Never log a registration or a response. */
export class PhonePush {
  private readonly waiting = new Map<string, Notice>()
  constructor(private readonly deps: {
    targets(): Target[]
    gone(id: string, push: PhoneRegistration): void
    job(run: string): boolean
    send?: PhoneRelay
  }) {}

  receive(event: string, p: Fields) {
    const notice = this.notice(event, p)
    if (!notice) return
    for (const target of this.deps.targets()) {
      if (!target.push.kinds.includes(notice.kind)) continue
      void this.deliver(target, notice).catch(() => {}) // A failed delivery cannot interrupt a Bot.
    }
  }

  private notice(event: string, p: Fields): Notice | undefined {
    const session = string(p.sessionKey)
    const id = string(p.runId)
    if (event === 'chat') {
      if (!id || (p.state !== 'final' && p.state !== 'error') || this.deps.job(id)) return
      const content = record(p.message).content
      if (p.state === 'final' && Array.isArray(content) && quietPreview(content.map((item) => string(record(item).text)).join('\n'))) return
      return { session, kind: p.state === 'final' ? 'turnDone' : 'turnError', id: 'chat:' + id }
    }
    if (event === 'cron.changed') {
      if (p.action !== 'finished' || p.stopped || !id || (p.status === 'ok' && quietPreview(string(p.summary)))) return
      return { session: session || 'agent:' + string(p.agentId) + ':main', kind: p.status === 'ok' ? 'backgroundDone' : 'turnError', id: 'job:' + id, job: true }
    }
    const ask = askedEvent(event, p)
    if (!ask) return
    if (ask.over) {
      const previous = this.waiting.get(ask.id)
      this.waiting.delete(ask.id)
      return previous && { ...previous, settled: true }
    }
    if (!ask.question || this.waiting.has(ask.id)) return
    const next: Notice = { session: ask.sid, kind: ask.question.type === 'approval' ? 'approval' : 'input', id: ask.id, request: ask.id }
    this.waiting.set(ask.id, next)
    return next
  }

  private async deliver({ id, push }: Target, notice: Notice) {
    const body = sealed(push, notice)
    if (!body) return
    for (const delay of [0, 2_000, 10_000]) {
      if (delay) {
        await new Promise((done) => setTimeout(done, delay).unref())
        if (!this.deps.targets().some((t) => t.id === id && t.push === push)) return
        if (notice.request && !notice.settled && !this.waiting.has(notice.request)) return
      }
      const status = await (this.deps.send ?? send)(body).catch(() => 0)
      if (status === 410) this.deps.gone(id, push)
      if (status && status !== 429 && status < 500) return
    }
  }
}
