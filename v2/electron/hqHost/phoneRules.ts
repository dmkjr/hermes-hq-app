import { maxFallbacks } from '../../src/shared/hqFallbacks'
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
const naming = new Set(['sessionKey', 'key', 'agentId', 'id', 'jobId', 'runId', 'sessionId', 'expectedSessionId', 'expectedLifecycleRevision', 'idempotencyKey', 'parentSessionKey',
  'targetId', 'lastSentId', 'newKey'])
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

/** `null` takes a chat out of its project, so it must not be lost on the way. */
function inProject(params: Fields) {
  const { projectId } = params
  if (projectId !== undefined && projectId !== null && (typeof projectId !== 'string' || !projectId.trim())) throw unreadable()
  return params
}
/** Anything but these kinds would be taken for something the person did not mean. A field that is not there is fine. */
function kinds(params: Fields, fits: (value: unknown) => boolean, ...names: string[]) {
  if (names.some((name) => params[name] !== undefined && !fits(params[name]))) throw unreadable()
  return params
}
const isText = (value: unknown) => typeof value === 'string'
const orNone = (fits: (value: unknown) => boolean) => (value: unknown) => value === null || fits(value)
function needs(params: Fields, ...names: string[]) {
  if (names.some((name) => params[name] === undefined || params[name] === null)) throw unreadable()
  return params
}
/** How a chat looks and thinks. `null` takes each of these away. */
function look(params: Fields) {
  kinds(params, orNone(isText), 'thinkingLevel')
  kinds(params, orNone((value) => isText(value) && (value as string).length <= 200), 'icon', 'color')
  return kinds(params, orNone((value) => typeof value === 'number' && Number.isFinite(value)), 'snoozedUntil')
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
const making = only('sessionKey', 'key', 'agentId', 'label', 'displayName', 'category', 'model', 'thinkingLevel', 'fork', 'parentSessionKey', 'projectId', 'hidden')
const patching = inChat(...version, 'label', 'archived', 'pinned', 'model', 'unread', 'expectedMarkedUnreadAt', 'thinkingLevel', 'icon', 'color', 'snoozedUntil', 'projectId')
const schedule = aSchedule('expectedConfigRevision')
/** Never a folder. A setting these Bots don't have gets through, so that it is refused and not lost without a word. */
const jobFields = only('agentId', 'name', 'description', 'schedule', 'sessionTarget', 'wakeMode', 'payload', 'enabled', 'deleteAfterRun', 'delivery')
const jobParts: Record<string, Clean> = {
  schedule: only('kind', 'expr', 'tz', 'staggerMs', 'everyMs', 'anchorMs', 'at'),
  payload: only('kind', 'message', 'text', 'model', 'thinking', 'timeoutSeconds'),
  delivery: only('mode'),
}
function job(params: Fields): Fields {
  const clean = yesNo(jobFields(params), 'enabled', 'deleteAfterRun')
  for (const [name, part] of Object.entries(jobParts)) if (clean[name] !== undefined) clean[name] = part(record(clean[name]))
  return clean
}

const botFields = only('agentId', 'expectedRevision', 'name', 'model', 'thinkingLevel', 'emoji', 'avatar', 'instructions', 'access', 'confirmFullAccess', 'autoApprove', 'confirmAutoApprove')
/** What a phone says about a Bot. Never where it works. */
function aBot(params: Fields): Fields {
  const clean = yesNo(botFields(params), 'confirmFullAccess', 'autoApprove', 'confirmAutoApprove')
  kinds(clean, isText, 'name', 'model', 'emoji', 'instructions', 'access')
  return kinds(clean, orNone(isText), 'thinkingLevel', 'avatar')
}
/** Text that is saved over the version it was read from. */
const notes = (...names: string[]): Clean => {
  const pick = only('revision', 'text', ...names)
  return (params) => needs(kinds(pick(params), isText, 'revision', 'text'), 'revision', 'text')
}

/** Changing one that is saved needs a yes that the person just gave. */
const aProvider = (...names: string[]): Clean => (p) =>
  needs(kinds(yesNo(only('provider', 'confirm', ...names)(p), 'confirm'), isText, 'provider', ...names), 'provider')

/** A request about connected apps. Every one of these is a text that has to be there. */
const anApp = (...names: string[]): Clean => {
  const pick = only('revision', ...names)
  return (params) => needs(kinds(pick(params), isText, 'revision', ...names), 'revision', ...names)
}
/** With a yes that the person just gave. */
const confirmed = (clean: Clean): Clean => (p) => ({ ...clean(p), ...yesNo(only('confirm')(p), 'confirm') })

const taskFields = only('title', 'notes', 'who', 'bot', 'status', 'due', 'repeat', 'section', 'position', 'starts', 'alert', 'priority', 'tags', 'steps', 'chat', 'source', 'watch', 'keep_open')
const taskStep = only('id', 'title', 'who', 'done')
const taskList = only('id', 'name', 'color', 'icon', 'bot', 'today', 'adds')
const taskSource = only('kind', 'profile', 'session_id', 'reminder_id', 'hq_recurrence')
/** What a phone writes on a task, down to the last field. */
function aTask(value: unknown): Fields {
  const clean = taskFields(record(value))
  kinds(clean, isText, 'title', 'notes', 'who', 'status', 'watch')
  kinds(clean, orNone(isText), 'bot', 'due', 'repeat', 'section', 'starts')
  if (clean.steps !== undefined) {
    if (!Array.isArray(clean.steps)) throw unreadable()
    clean.steps = clean.steps.map((one) => taskStep(record(one)))
  }
  if (clean.chat !== undefined) clean.chat = only('profile', 'session_id')(record(clean.chat))
  if (clean.source !== undefined) {
    const source = taskSource(record(clean.source))
    clean.source = { ...source, ...(source.hq_recurrence === undefined ? {} : { hq_recurrence: only('due', 'repeat', 'zone', 'rev')(record(source.hq_recurrence)) }) }
  }
  return clean
}

const rules: Record<string, Clean> = {
  'agents.list': only(),
  'agent.identity.get': only('agentId'),
  'sessions.list': only('agentId', 'limit', 'offset', 'archived', 'pinned', 'search', 'activeOnly'),
  'sessions.search': (p) => {
    const { agentId } = named(record(p.scope))
    return { ...search(p), ...(agentId ? { scope: { agentId } } : {}) }
  },
  // `fork` and `parentSessionKey` are there to be refused. Without them a copy would come back as an empty chat.
  'sessions.create': (p) => look(yesNo(inProject(same(making(p), 'key', 'sessionKey')), 'fork', 'hidden')),
  'sessions.patch': (p) => look(yesNo(inProject(patching(p)), 'archived', 'pinned', 'unread')),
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
  'hq.team.get': inChat(),
  'hq.team.set': (p) => needs(kinds(inChat('revision', 'members')(p), isText, 'revision'), 'revision', 'members'),
  'hq.team.stop': (p) => needs(inChat('id')(p), 'id'),
  'chat.rewind': inChat('expectedSessionId', 'action', 'targetId', 'message', 'lastSentId', 'idempotencyKey'),
  'sessions.branch': only('key', 'newKey', 'targetId', 'label', 'expectedSessionId'),
  'models.list': only(),
  'projects.list': only(),
  'projects.create': only('name'),
  'projects.update': only('id', 'name'),
  'projects.delete': only('id'),
  'tasks.list': (p) => kinds(only('since')(p), Number.isSafeInteger, 'since'),
  'tasks.create': (p) => needs({ ...only('idempotencyKey')(p), fields: aTask(p.fields) }, 'fields'),
  'tasks.update': (p) => needs(kinds({ ...only('id', 'rev')(p), fields: aTask(p.fields) }, Number.isSafeInteger, 'rev'), 'id', 'rev'),
  'tasks.delete': (p) => needs(only('id')(p), 'id'),
  'tasks.settings.get': only(),
  'tasks.settings.set': (p) => ({ fields: only('enabled', 'capture', 'sort', 'group', 'goals', 'ideas')(record(p.fields)) }),
  'tasks.sections.set': (p) => {
    if (!Array.isArray(p.sections)) throw unreadable()
    return { ...kinds(kinds(only('expectedRev', 'known')(p), Number.isSafeInteger, 'expectedRev'), Array.isArray, 'known'), sections: p.sections.map((one) => taskList(record(one))) }
  },
  // The bytes of a file and its name, or a link. A place on this Mac never gets through.
  'tasks.attach': (p) => needs(kinds(only('id', 'kind', 'name', 'data', 'url', 'title')(p), isText, 'kind', 'name', 'data', 'url', 'title'), 'id', 'kind'),
  'tasks.detach': (p) => needs(kinds(only('id', 'item')(p), isText, 'item'), 'id', 'item'),
  'tasks.file.read': (p) => needs(kinds(only('id', 'item', 'offset', 'revision')(p), isText, 'item'), 'id', 'item'),
  'question.list': only(),
  'question.get': only('id'),
  'question.resolve': only('id', 'answers', 'cancel'),
  'exec.approval.list': only(),
  'approval.resolve': only('id', 'revision', 'decision'),
  'cron.list': only('agentId', 'query', 'enabled', 'includeDisabled', 'limit', 'offset'),
  'hq.workflows.list': only(),
  'hq.workflows.get': only('agentId', 'id', 'runId'),
  // The same strict definition parser handles both clients. No caller can supply run state or a return address.
  'hq.workflows.change': only('op', 'agentId', 'id', 'revision', 'runId', 'version', 'definition', 'secret'),
  'cron.get': aSchedule(),
  'cron.runs': aSchedule('runId', 'scope', 'status', 'statuses', 'query', 'sortDir', 'limit', 'offset'),
  'cron.status': only(),
  'cron.run': aSchedule('mode'),
  'cron.add': job,
  'cron.update': (p) => {
    const patch = job(named(record(p.patch)))
    const fields = Object.keys(patch)
    // Without any nothing would change, and the answer would still look like a yes.
    if (!fields.length) throw unreadable()
    // Phones already out there turn a schedule on or off without saying which version they saw.
    return { ...(fields.length === 1 && fields[0] === 'enabled' ? schedule(p) : needs(schedule(p), 'expectedConfigRevision')), patch }
  },
  'cron.remove': (p) => needs(schedule(p), 'expectedConfigRevision'),
  'agents.create': (p) => {
    const { agentId: _agentId, expectedRevision: _expectedRevision, ...bot } = aBot(p)
    return bot
  },
  'agents.update': (p) => needs(kinds(aBot(p), Number.isSafeInteger, 'expectedRevision'), 'expectedRevision'),
  'agents.duplicate': (p) => kinds(only('agentId', 'name')(p), isText, 'name'),
  // The files a Bot made stay on the Mac.
  'agents.delete': only('agentId'),
  'hq.hermes.choose': only(),
  'hq.hermes.review': (p) => needs(yesNo(kinds(only('ticket', 'history')(p), isText, 'ticket'), 'history'), 'ticket', 'history'),
  'hq.hermes.create': (p) => {
    const flags = ['history', 'instructions', 'notes', 'skills', 'schedules']
    const text = ['ticket', 'revision', 'name', 'model']
    return needs(yesNo(kinds(only(...flags, ...text, 'thinkingLevel')(p), isText, ...text, 'thinkingLevel'), ...flags), ...text, ...flags)
  },
  'hq.bot.get': only('agentId'),
  'hq.bot.approvals': only(),
  'hq.fallbacks.get': only('agentId'),
  'hq.fallbacks.save': (p) => {
    const clean = needs(yesNo(only('agentId', 'confirm', 'revision', 'localOnly', 'choices')(p), 'confirm', 'localOnly'),
      'agentId', 'revision', 'localOnly', 'choices')
    if (!Array.isArray(clean.choices) || clean.choices.length > maxFallbacks) throw unreadable()
    clean.choices = clean.choices.map(one => only('id', 'stamp')(record(one)))
    return clean
  },
  'hq.phone.full': (p) => needs(yesNo(only('on', 'confirm')(p), 'on', 'confirm'), 'on'),
  'hq.notes.get': only('agentId'),
  'hq.notes.save': notes('agentId'),
  'hq.about.get': only(),
  'hq.about.save': notes(),
  'hq.assistance.get': only('agentId'),
  'hq.assistance.change': (p) => needs(kinds(only('agentId', 'revision', 'field', 'value')(p), isText, 'revision', 'field'), 'agentId', 'revision', 'field', 'value'),
  'hq.skills.list': only('agentId'),
  'hq.skills.set': (p) => needs(kinds(yesNo(only('agentId', 'name', 'on', 'revision')(p), 'on'), isText, 'name', 'revision'), 'name', 'on', 'revision'),
  // A phone knows a file by its id in the chat, never by where it is.
  'hq.files.list': only('sessionKey', 'agentId'),
  'hq.files.read': (p) => yesNo(only('sessionKey', 'id', 'offset', 'revision', 'small')(p), 'small'),
  'hq.direct.status': (p) => needs(only('agentId')(p), 'agentId'),
  'hq.direct.change': confirmed(anApp('agentId', 'slug', 'mode')),
  'hq.mcp.list': only(),
  'hq.mcp.change': confirmed((p) => {
    const text = ['op', 'revision', 'id', 'agentId', 'name', 'url', 'token']
    return needs(kinds(yesNo(only(...text, 'on')(p), 'on'), isText, ...text), 'op', 'revision')
  }),
  'hq.channels.list': only(),
  'hq.channels.change': confirmed((p) => {
    const fields = ['revision', 'action', 'provider', 'agentId', 'senders', 'room', 'token', 'appToken', 'clientId', 'redirect',
      'clientSecret', 'callback', 'phoneId', 'appSecret', 'verifyToken']
    return needs(kinds(only(...fields)(p), isText, ...fields), 'revision', 'action', 'provider', 'agentId')
  }),
  'hq.apps.status': only(),
  // The key goes in only. No answer has it.
  'hq.apps.setup': confirmed((p) => needs(kinds(only('revision', 'key', 'label')(p), isText, 'revision', 'key', 'label'), 'revision', 'key')),
  'hq.apps.forget': confirmed(anApp()),
  'hq.apps.catalog': (p) => ({
    ...yesNo(only('connected', 'scan')(p), 'connected', 'scan'), ...needs(kinds(only('revision', 'search', 'cursor')(p), isText, 'revision', 'search', 'cursor'), 'revision'),
  }),
  'hq.apps.detail': anApp('slug'),
  'hq.apps.mac': only(),
  'hq.apps.macAccess': confirmed((p) => ({ ...anApp('agentId', 'kind')(p), ...needs(yesNo(only('on')(p), 'on'), 'on') })),
  'hq.apps.permission': confirmed(anApp('agentId', 'slug', 'id', 'before', 'mode')),
  'hq.apps.access': confirmed((p) => {
    const changes = record(p.changes)
    if (typeof p.revision !== 'string' || Object.values(changes).some((on) => typeof on !== 'boolean')) throw unreadable()
    return { ...needs(yesNo(only('revision', 'all')(p), 'all'), 'all'), changes }
  }),
  'hq.apps.connect': confirmed((p) => ({ ...anApp('slug', 'before')(p), ...kinds(only('alias')(p), isText, 'alias') })),
  'hq.apps.check': anApp('ticket'),
  'hq.apps.cancel': (p) => needs(kinds(only('ticket')(p), isText, 'ticket'), 'ticket'),
  'hq.apps.identity': anApp('slug', 'id', 'before'),
  'hq.apps.rename': anApp('slug', 'id', 'before', 'alias'),
  'hq.apps.disconnect': confirmed(anApp('slug', 'id', 'before')),
  // A tile goes by its id as well. The host refuses a board that names a place.
  'hq.sync.get': only('name'),
  'hq.sync.save': (p) => needs(kinds(only('name', 'value', 'expectedRevision')(p), Number.isSafeInteger, 'expectedRevision'), 'name', 'value', 'expectedRevision'),
  'hq.tiles.add': only('sessionKey', 'id'),
  'hq.tiles.read': (p) => yesNo(only('id', 'offset', 'revision', 'small')(p), 'small'),
  'hq.approval.status': only('id'),
  'hq.usage.get': only('agentId', 'days'),
  'hq.providers.list': (p) => yesNo(only('refresh')(p), 'refresh'),
  'hq.providers.connect': aProvider('key', 'address', 'name'),
  'hq.providers.rename': aProvider('name'),
  'hq.providers.disconnect': aProvider(),
  'hq.phone.push': (p) => yesNo(only('on', 'token', 'secret', 'environment', 'account', 'kinds', 'language')(p), 'on'),
  // The listener answers this one: only it knows this Mac's addresses.
  'hq.phone.info': only(),
}
export const phoneMethods: Readonly<Record<string, Clean>> = Object.fromEntries(
  Object.entries(rules).map(([name, clean]) => [name, (params) => clean(named(params))]))
/** Windows on this Mac have no use for these. */
export const phoneOnly: ReadonlySet<string> = new Set([
  'hq.hermes.choose', 'hq.hermes.review', 'hq.hermes.create',
  'hq.approval.status', 'hq.phone.info', 'hq.phone.push', 'hq.bot.get', 'hq.bot.approvals', 'hq.phone.full', 'hq.notes.get', 'hq.notes.save', 'hq.about.get', 'hq.about.save',
  'hq.fallbacks.get', 'hq.fallbacks.save', 'hq.assistance.get', 'hq.assistance.change', 'hq.skills.list', 'hq.skills.set', 'hq.providers.list', 'hq.providers.connect', 'hq.providers.rename', 'hq.providers.disconnect', 'hq.apps.status', 'hq.apps.catalog', 'hq.apps.detail', 'hq.apps.access', 'hq.apps.setup', 'hq.apps.forget', 'hq.apps.connect',
  'hq.apps.check', 'hq.apps.cancel', 'hq.apps.identity', 'hq.apps.rename', 'hq.apps.disconnect',
  'hq.channels.list', 'hq.channels.change',
  'hq.apps.mac', 'hq.apps.macAccess', 'hq.apps.permission', 'hq.mcp.list', 'hq.mcp.change',
  'hq.direct.status', 'hq.direct.change',
])

/** `tick` and `hq.phone.info` come from the listener. `hq.access.changed` is for this Mac only: it tells the person there. */
export const phoneEvents: ReadonlySet<string> = new Set([
  'chat', 'agent', 'sessions.changed', 'agents.changed', 'question.requested', 'question.resolved', 'exec.approval.requested',
  'exec.approval.resolved', 'cron.changed', 'projects.changed', 'tasks.changed', 'shutdown', 'tick', 'hq.phone.info', 'hq.providers.changed', 'hq.apps.changed',
  'hq.tiles.changed',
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
