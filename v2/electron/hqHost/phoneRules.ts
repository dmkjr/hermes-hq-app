import { record, string } from '../../src/shared/identity'
import type { Shown } from './pictures'
import { HostError, type AnsweredBy, type Fields } from './types'

// What a paired phone may do. The host asks here for every request of a phone, whatever scopes it was given. What is not
// listed is refused, also when it is added to the host later.

type Clean = (params: Fields) => Fields
/** Everything else a phone sends is left out before the host sees it. */
const only = (...names: string[]): Clean => (params) =>
  Object.fromEntries(names.flatMap((name) => (Object.hasOwn(params, name) ? [[name, params[name]]] : [])))

const unreadable = () => new HostError('INVALID_REQUEST', 'HQ couldn’t read this request. Update HQ on your phone and try again.')
/** Fields that name something or say which version of it was seen. */
const naming = new Set(['sessionKey', 'key', 'agentId', 'id', 'jobId', 'runId', 'sessionId', 'expectedSessionId', 'expectedLifecycleRevision', 'idempotencyKey', 'parentSessionKey'])
/**
 * One check may look at a name that the action after it takes from another field, or take a wrong kind of value for none at
 * all. So a name is a text or not there, whatever the method.
 */
function named(params: Fields): Fields {
  const clean = { ...params }
  for (const name of naming) {
    if (!Object.hasOwn(clean, name)) continue
    if (clean[name] === null || clean[name] === undefined) delete clean[name]
    else if (typeof clean[name] !== 'string' || !(clean[name] as string).trim()) throw unreadable()
  }
  return clean
}
/** Two fields for the same thing become the first of them. Two different things are no request. */
function same(params: Fields, field: string, other: string): Fields {
  const { [field]: one, [other]: two, ...rest } = params
  if (one !== undefined && two !== undefined && one !== two) throw unreadable()
  const value = one ?? two
  return value === undefined ? rest : { ...rest, [field]: value }
}
/** Anything but yes or no would count as one of them. */
function yesNo(params: Fields, ...names: string[]) {
  if (names.some((name) => params[name] !== undefined && typeof params[name] !== 'boolean')) throw unreadable()
  return params
}

/** Says which version of the chat the phone has seen. These can only make the host refuse. */
const version = ['sessionId', 'expectedSessionId', 'expectedLifecycleRevision'] as const
/** A request about one chat. The host gets its name in `sessionKey` only. */
const inChat = (...names: string[]): Clean => {
  const pick = only('sessionKey', 'key', 'agentId', ...names)
  return (params) => same(pick(params), 'sessionKey', 'key')
}
/** A request about one schedule, or none. */
const aSchedule = (...names: string[]): Clean => {
  const pick = only('id', 'jobId', ...names)
  return (params) => same(pick(params), 'id', 'jobId')
}

const message = inChat(...version, 'message', 'idempotencyKey')
/** The bytes of a file and what it is called. A place on this Mac never gets through. */
const file = only('type', 'mimeType', 'fileName', 'content')
const search = only('query', 'agentId', 'limit')
const making = only('sessionKey', 'key', 'agentId', 'label', 'displayName', 'category', 'model', 'fork', 'parentSessionKey')
const patching = inChat(...version, 'label', 'archived', 'pinned', 'model', 'unread', 'expectedMarkedUnreadAt')
const schedule = aSchedule('expectedConfigRevision')

const rules: Record<string, Clean> = {
  'agents.list': only(),
  'agent.identity.get': only('agentId'),
  'sessions.list': only('agentId', 'limit', 'offset', 'archived', 'pinned', 'search', 'activeOnly'),
  'sessions.search': (p) => {
    const { agentId } = named(record(p.scope))
    return { ...search(p), ...(agentId ? { scope: { agentId } } : {}) }
  },
  // `fork` and `parentSessionKey` are there to be refused. Without them a copy would come back as an empty chat.
  'sessions.create': (p) => yesNo(same(making(p), 'key', 'sessionKey'), 'fork'),
  'sessions.patch': (p) => yesNo(patching(p), 'archived', 'pinned', 'unread'),
  'sessions.delete': inChat(...version),
  'sessions.reset': inChat(...version),
  'chat.history': inChat('limit', 'offset', 'inputRunIds'),
  'chat.send': (p) => {
    const files = p.attachments ?? []
    // Sending the words without the files would look as if both had arrived.
    if (!Array.isArray(files)) throw unreadable()
    return { ...message(p), ...(files.length ? { attachments: files.map((one) => file(record(one))) } : {}) }
  },
  'chat.abort': inChat('runId'),
  'models.list': only(),
  'question.list': only(),
  'question.get': only('id'),
  'question.resolve': only('id', 'answers', 'cancel'),
  'exec.approval.list': only(),
  'approval.resolve': only('id', 'revision', 'decision'),
  'cron.list': only('agentId', 'query', 'enabled', 'includeDisabled', 'limit', 'offset'),
  'cron.get': aSchedule(),
  'cron.runs': aSchedule('runId', 'scope', 'status', 'statuses', 'query', 'sortDir', 'limit', 'offset'),
  'cron.status': only(),
  'cron.run': aSchedule('mode'),
  // On or off, and nothing else about a schedule.
  'cron.update': (p) => {
    const patch = only('enabled')(record(p.patch))
    // Without it nothing would change, and the answer would still look like a yes.
    if (typeof patch.enabled !== 'boolean') throw unreadable()
    return { ...schedule(p), patch }
  },
  'hq.approval.status': only('id'),
  // The listener answers this one: only it knows this Mac's addresses.
  'hq.phone.info': only(),
}
export const phoneMethods: Readonly<Record<string, Clean>> = Object.fromEntries(
  Object.entries(rules).map(([name, clean]) => [name, (params) => clean(named(params))]))
/** Windows on this Mac have no use for these. */
export const phoneOnly: ReadonlySet<string> = new Set(['hq.approval.status', 'hq.phone.info'])

/** `tick` and `hq.phone.info` come from the listener. */
export const phoneEvents: ReadonlySet<string> = new Set([
  'chat', 'agent', 'sessions.changed', 'agents.changed', 'question.requested', 'question.resolved', 'exec.approval.requested',
  'exec.approval.resolved', 'cron.changed', 'shutdown', 'tick', 'hq.phone.info',
])

/**
 * How many bytes of pictures one answer or message brings a phone. In base64 a slow connection of 100 KB a second takes
 * about 17 seconds for them. The phone's own signs of life wait behind an answer, so more would look like a lost Mac.
 */
export const phonePictures = 1.25 * 1024 * 1024
/** The smaller copy of a picture in a message, which windows never see. */
export const smallCopy = Symbol('smallCopy')
/** Windows and phones call the same button by their own words. */
const phoneWords = (sentence: unknown) => typeof sentence === 'string' ? sentence.replace(/^“Allow in this chat” /, '“Allow in This Chat” ') : sentence
/** A request for approval, for a phone. */
export function phoneRequest(view: Fields): Fields {
  const request = record(view.request)
  if (!Array.isArray(request.notes)) return view
  return { ...view, request: { ...request, notes: request.notes.map((note) => (Array.isArray(note) ? [phoneWords(note[0]), ...note.slice(1)] : note)) } }
}
/** What the host tells everyone, for a phone. */
export function phoneEvent(event: string, payload: Fields): Fields {
  if (event === 'exec.approval.requested') return phoneRequest(payload)
  const data = record(payload.data)
  const message = record(data.message)
  if (event !== 'agent' || payload.stream !== 'user' || !Array.isArray(message.content)) return payload
  let room = phonePictures
  const content = [...message.content].reverse().map((part: Fields & { [smallCopy]?: Shown }) => {
    const { [smallCopy]: copy, data: full, ...file } = part ?? {}
    const data = copy?.data || string(full)
    if (!data) return file
    room -= data.length * 0.75
    return room < 0 ? file : { ...file, ...(copy ? { mimeType: copy.mime } : {}), data }
  }).reverse()
  return { ...payload, data: { ...data, message: { ...message, content } } }
}

// ---------------------------------------------- One request on two screens

/** What became of a request for approval. */
export type Closed = {
  decision: 'allow-once' | 'allow-session' | 'deny'
  /** Only when a person answered it. */
  by?: AnsweredBy
  reason: 'answered' | 'expired' | 'wrote' | 'stopped'
  at: number
}
/** One plain sentence for whoever answers second. It must never look as if their own answer had counted. */
export function closedWords({ decision, by, reason }: Pick<Closed, 'decision' | 'by' | 'reason'>) {
  if (reason === 'expired') return 'This request expired.'
  if (reason === 'wrote') return 'You replied instead.'
  if (reason === 'stopped') return 'The reply was stopped, so this was not allowed.'
  return (decision === 'deny' ? 'Already declined on ' : 'Already allowed on ') + (by?.name || (by?.kind === 'phone' ? 'your phone' : 'your Mac')) + '.'
}
