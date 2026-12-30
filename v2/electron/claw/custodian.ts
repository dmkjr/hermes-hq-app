import { randomUUID } from 'node:crypto'
import { record } from '../../src/shared/identity'
import {
  at,
  date,
  label,
  longField,
  parts,
  rows,
  safe,
  secretField,
  strings,
  text,
  validKey,
  type Data,
} from './fields'
import { body, row, screen, type AskSession, type Page } from './page'
import { openLink, wizardFields } from './wizard'
import { custodianApprovals } from './approvals'
import { providers } from './providers'

const chat = 'openclaw.chat'
const history = 'openclaw.chat.history'
const ledger = 'openclaw.changes.list'
const masked = 'Sensitive reply sent'
type Turn = { name: string; message: string }
type Session = { info: AskSession; turns: Turn[]; response: Data }
const askStoreCache = new WeakMap<object, AskSession[] | undefined>()

function readAskStore(store: NonNullable<Page['host']['ask']>) {
  if (askStoreCache.has(store)) {
    const cached = askStoreCache.get(store)
    if (cached !== undefined) store.assertUnlocked?.()
    return structuredClone(cached)
  }
  const value = store.read()
  askStoreCache.set(store, structuredClone(value))
  return value
}

function saveAskStore(store: NonNullable<Page['host']['ask']>, next: AskSession[]) {
  store.save(next)
  askStoreCache.set(store, structuredClone(next))
}

function sessions(p: Page) {
  return (p.host.ask ? readAskStore(p.host.ask) || [] : [])
    .filter((d) => /^hq-custodian-[\da-f-]{8,36}$/.test(d.id))
    .slice(0, 8)
}
function changes(beforeCursor?: string) {
  return screen('Gateway changes', async (p) => {
    const data = await p.call(ledger, { limit: 30, ...(beforeCursor ? { beforeCursor } : {}) }, 'admin')
    const list = rows(data.entries)
    const next = text(data.nextCursor)
    p.group(
      'Changes',
      list.length
        ? list.map((d) =>
            body(
              parts(d.summary, d.invalid ? 'Invalid' : '', d.opaqueChange ? 'Details unavailable' : ''),
              [parts(date(d.at), d.kind, d.source), ...strings(d.changedPaths)].join('\n'),
            ),
          )
        : [row('No changes yet')],
    )
    if (next && next !== beforeCursor)
      p.group('History', [row('Earlier changes', '', p.link('Earlier changes', changes(next)))])
  })
}
async function savedHistory(p: Page) {
  const list = rows((await p.call(history, { limit: 60 }, 'admin')).turns)
  p.group(
    'Saved messages',
    list.length
      ? list.map((d) =>
          body(
            parts(d.role === 'user' ? 'You' : 'OpenClaw', date(d.at)),
            d.sensitive || d.masked ? masked : text(d.text),
          ),
        )
      : [row('No saved messages')],
  )
}
function records(p: Page) {
  p.group('Review', [
    p.can(history, 'admin') &&
      row(
        'Saved history',
        'Recent messages retained by the gateway.',
        p.link('Saved history', screen('Saved history', savedHistory)),
      ),
    p.can(ledger, 'admin') &&
      row('Gateway changes', 'Operations and changed settings.', p.link('Gateway changes', changes())),
  ])
}
// Never keep a private reply in the conversation, session labels or an echoed gateway prompt.
function mask(value: unknown, secret: string): unknown {
  if (typeof value === 'string') return value.replaceAll(secret, '[private]')
  if (Array.isArray(value)) return value.map((v) => mask(v, secret))
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mask(v, secret)]))
  return value
}
async function send(p: Page, state: Session, params: Data = {}, display = '', secret = '') {
  const sessionId = state.info.id
  const raw = await p.call(chat, { sessionId, ...params }, 'admin', 125000)
  if (raw.sessionId && raw.sessionId !== sessionId)
    throw Error('OpenClaw returned a different session. Reopen this conversation.')
  const d = secret ? record(mask(raw, secret)) : raw
  if (params.reset) state.turns = []
  if (display || secret) state.turns.push({ name: 'You', message: secret ? masked : safe(display, 32000) })
  const reply = text(d.reply)
  const last = state.turns.at(-1)
  if (reply && (last?.name !== 'OpenClaw' || last.message !== reply))
    state.turns.push({ name: 'OpenClaw', message: safe(reply, 32000) })
  state.turns = state.turns.slice(-60)
  state.response = d
  const name = label(d, 'sessionTitle', 'sessionLabel') || label(record(d.session), 'title', 'label')
  if (name && !secret) state.info.label = safe(name, 160)
  if (p.host.ask) {
    try {
      saveAskStore(p.host.ask, [state.info, ...sessions(p).filter((s) => s.id !== sessionId)].slice(0, 8))
    } catch {
      return 'The gateway responded. Unlock local storage to remember this session on this Mac.'
    }
  }
  return ''
}
function hosted(p: Page, s: Session, step: Data) {
  const secret = !!(step.sensitive ?? s.response.sensitive)
  const { fields, answer } = wizardFields({ ...step, sensitive: secret }, true)
  const device = record(step.deviceCode)
  const url = text(step.externalUrl ?? device.verificationUriComplete ?? device.verificationUri)
  const code = label(device, 'code', 'userCode')
  const name = text(step.title) || 'Setup step'
  const stepId = text(step.id)
  p.group('Setup', [
    row(
      name,
      secret ? 'Enter your answer privately.' : text(step.message),
      p.edit(
        'Continue setup',
        chat,
        fields,
        'Send this setup answer to OpenClaw · ' + name,
        async (v) => {
          const value = answer(v)
          const input = typeof value === 'string' ? value : ''
          return send(
            p,
            s,
            { wizardAnswer: { stepId, ...(value !== undefined ? { value } : {}) } },
            secret ? masked : input,
            secret ? input : '',
          )
        },
        { sensitive: secret },
      ),
      p.edit('Cancel setup', chat, [], 'Cancel the setup step in this conversation.', () =>
        send(p, s, { wizardCancel: { stepId } }),
      ),
    ),
    /^[a-z0-9 -]{3,20}$/i.test(code) && row('Device code', code),
    !!url && row('Sign in', text(device.message), openLink(p, url, chat)),
  ])
}
function prompt(p: Page, s: Session) {
  const d = s.response,
    q = record(d.question),
    step = record(d.step)
  if (step.id) return hosted(p, s, step)
  const sensitive = !!d.sensitive
  const opts = rows(q.options).filter((o) => text(o.label))
  const hasQuestion = !!q.id
  p.group(hasQuestion ? 'Question' : 'Ask OpenClaw', [
    hasQuestion && row(label(q, 'question', 'header') || 'Choose an answer', text(q.header)),
    ...opts.map((o) => {
      const answer = label(o, 'reply', 'label')
      return row(
        text(o.label),
        parts(o.recommended ? 'Recommended' : '', o.description),
        p.edit(
          'Choose ' + text(o.label),
          chat,
          [],
          parts('Reply to OpenClaw', q.question, o.label),
          () => send(p, s, { message: answer }, text(o.label), sensitive ? answer : ''),
          { sensitive },
        ),
      )
    }),
    (!hasQuestion || q.allowFreeText !== false) &&
      row(
        sensitive ? 'Private reply' : 'Message',
        sensitive ? 'HQ Bot hides this reply from the conversation.' : 'Ask the gateway caretaker for help.',
        p.edit(
          'Send message',
          chat,
          [
            sensitive
              ? { ...secretField('message', 'Private reply'), verbatim: true }
              : longField('message', 'Message'),
          ],
          'Send to the OpenClaw caretaker. It can configure this gateway.',
          (v) =>
            send(
              p,
              s,
              { message: sensitive ? v.message : v.message.trim() },
              v.message,
              sensitive ? v.message : '',
            ),
        ),
      ),
    hasQuestion &&
      q.skipAction !== 'exit' &&
      row(
        'Skip for now',
        '',
        p.edit('Skip question', chat, [], 'Skip this caretaker question.', () =>
          send(p, s, { message: q.isOther ? 'Skip for now' : 'cancel' }, 'Skip for now'),
        ),
      ),
  ])
}
function conversation(s: Session) {
  return screen(s.info.label || 'Ask OpenClaw', async (p) => {
    const d = s.response
    p.group(
      'Conversation',
      s.turns.map((t) => body(t.name, t.message)),
    )
    prompt(p, s)
    const handoff = text(at(d, 'handoff', 'kind'))
    const agent = text(d.agentId) || 'main'
    p.group('Continue', [
      !!handoff &&
        row(
          handoff === 'model-accounts' ? 'Finish model setup' : handoff,
          '',
          handoff === 'model-accounts' && p.link('Model providers', screen('Model providers', providers)),
        ),
      d.action === 'open-agent' &&
        validKey(agent) &&
        !agent.includes(':') &&
        !!p.host.chat &&
        row(
          'Continue with @' + agent,
          '',
          p.edit('Open agent', chat, [], 'Switch to the main conversation for @' + agent + '.', async () => {
            p.host.chat!(agent, 'agent:' + agent + ':main')
            return 'Conversation opened.'
          }),
        ),
    ])
    await custodianApprovals(p)
    records(p)
    p.group('Session', [
      row(
        s.info.label || date(s.info.started),
        'Reset clears the current conversation on the gateway.',
        p.edit('Rejoin session', chat, [], 'Check for a current setup step.', () => send(p, s)),
        p.edit(
          'Reset session',
          chat,
          [],
          'Reset this caretaker session and its setup state.',
          () => send(p, s, { reset: true }),
          { danger: true },
        ),
      ),
    ])
  })
}
export async function custodian(p: Page) {
  if (!p.can(chat, 'admin')) {
    p.group('Ask OpenClaw', [
      row(
        'Caretaker unavailable',
        p.wire.supports(chat)
          ? 'Sign in with management access to ask the caretaker.'
          : 'This gateway does not offer Ask OpenClaw.',
      ),
    ])
    return
  }
  const join = async (info: AskSession) => {
    const s: Session = { info: { ...info }, response: {}, turns: [] }
    const notice = await send(p, s)
    return { notice, next: conversation(s) }
  }
  p.group('Caretaker', [
    row(
      'Ask OpenClaw',
      'Diagnose gateway issues or set up channels and accounts.',
      p.edit('New session', chat, [], 'Start a caretaker conversation on this gateway.', () =>
        join({ id: 'hq-custodian-' + randomUUID(), started: Date.now(), label: '' }),
      ),
    ),
  ])
  await p.part('Recent sessions', async () => {
    p.group(
      'Recent sessions',
      sessions(p).map((info) =>
        row(
          info.label || date(info.started),
          info.label ? date(info.started) : '',
          p.edit(
            'Resume session',
            chat,
            [],
            parts('Rejoin this caretaker session', info.label, date(info.started)),
            () => join(info),
          ),
        ),
      ),
    )
  })
  await custodianApprovals(p)
  records(p)
}
