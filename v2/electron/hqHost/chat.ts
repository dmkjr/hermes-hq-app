import { hqTile } from '../../src/shared/hqTile'
import { hqProjectFolder } from '../../src/shared/hqHost'
import type { ChatProject, DesktopEvent, Message, Ops, Question, WaitingChats } from '../../src/shared/types'
import type { ModelOptionsResult, ProjectInfo, ProjectTreeNode, ProjectTreeSession } from '../../vendor/hermes/gateway-contract.generated'
import { record, string } from '../../src/shared/identity'
import { ownTiles } from '../../src/shared/messages'
import { promptReview } from '../../src/shared/questions'
import type { decisionInfo } from '../claw/decision'
import type { Files } from '../files'
import { mentionedFiles } from '../remoteFiles'
import { OpenClawChat, type Hooks, type Session, type Wire } from '../openClawChat'
import { closedWords } from './phoneRules'
import { HostError, type AnsweredBy } from './types'

type Fields = Record<string, unknown>
type Answer = Ops['answer'][0]

// The choices HQ's own card offers, and what each one tells the host. "Always" is never offered.
const decisions = { once: 'allow-once', session: 'allow-session', deny: 'deny' } as const
type Choice = keyof typeof decisions
const generalFailure = 'HQ couldn’t finish this reply.'
const requestChanged = 'This request changed. Review the current request before responding.'

// OpenClawChat names the product it was written for. These Bots belong to HQ.
const wording: Record<string, string> = {
  'This action isn’t available for this OpenClaw chat.': 'This action isn’t available for this chat.',
  'This action is not supported for this OpenClaw chat.': 'This action isn’t available for this chat.',
  'This chat is read-only in OpenClaw.': 'This chat is read-only.',
  'OpenClaw couldn’t load this conversation.': 'HQ couldn’t load this conversation.',
  'OpenClaw couldn’t load the chat list.': 'HQ couldn’t load the chat list.',
  'OpenClaw couldn’t accept this message.': 'HQ couldn’t accept this message.',
  'OpenClaw couldn’t finish this reply.': generalFailure,
  'Reconnect to OpenClaw and select an available Bot.': 'Refresh Bots and select an available Bot.',
  'No Bots are available on this OpenClaw gateway. Check your account access.': 'Create a Bot to start.',
  'Check this device’s permissions in OpenClaw.': 'This action isn’t available for this chat.',
  'This OpenClaw gateway does not offer usage limits.': 'Usage limits aren’t available for these Bots.',
  'OpenClaw usage limits are unavailable. Refresh to try again.': 'Usage limits aren’t available for these Bots.',
  'This OpenClaw gateway does not offer this section.': 'This section isn’t available for these Bots.',
  'This OpenClaw gateway does not offer Side Chat for the selected account.': 'Side Chat isn’t available for these Bots.',
  'OpenClaw management access is required to change the shared name or photo.':
    'This Bot can’t be changed right now. Refresh Bots and try again.',
  'This gateway cannot clear shared photos.': 'This photo can’t be removed.',
  'This conversation was removed on the gateway.': 'This conversation was deleted.',
  'Wait for this OpenClaw reply to finish before sending.': 'Wait for this reply to finish before sending.',
  'Wait for this OpenClaw message to finish sending.': 'Wait for this message to finish sending.',
  'Use plain text for a follow-up during an OpenClaw reply.': 'Use plain text for a follow-up during a reply.',
  'Choose an available OpenClaw model.': 'Choose an available model.',
}
const tooLarge = ' is too large for this OpenClaw gateway.'

export function hqWords(text: string) {
  if (!text.includes('OpenClaw') && !Object.hasOwn(wording, text)) return text
  if (Object.hasOwn(wording, text)) return wording[text]
  // A file keeps its own name, even one that mentions the product.
  if (text.endsWith(tooLarge)) return text.slice(0, -tooLarge.length) + ' is too large to send.'
  return text
    .replace(/\b(this|an available) OpenClaw /gi, '$1 ')
    .replace(/\ban OpenClaw /g, 'a ')
    .replaceAll('OpenClaw', 'HQ')
}
async function worded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof Error) {
      const text = hqWords(error.message)
      // Codes and other details stay on the same error.
      if (text !== error.message) error.message = text
    }
    throw error
  }
}

/** One of HQ's projects in the shape the windows know from Hermes. */
function projectInfo(value: unknown): ProjectInfo {
  const { id: raw, name, createdAt } = record(value)
  const id = string(raw)
  if (!id) throw Error('HQ couldn’t read this project. Refresh and try again.')
  const path = hqProjectFolder(id)
  return {
    id, slug: id, name: string(name), primary_path: path, archived: false,
    created_at: Math.floor((typeof createdAt === 'number' ? createdAt : 0) / 1000), folders: [{ path, is_primary: true }],
  }
}
const wholeNumber = (value: unknown, otherwise: number, most: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, most) : otherwise

const providerNames: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  codex: 'Codex',
  'claude-code': 'Claude Code',
}

/** Why a reply ended, as the host wrote it. It is already one plain sentence. */
function explained(value: unknown) {
  const text = string(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim()
  return text ? text.slice(0, 1000) : generalFailure
}

/** The host's account of a closed request, as a sentence. */
const closedBy = ({ decision, by, reason }: Fields) =>
  closedWords({ decision: decision as 'deny', by: by as AnsweredBy | undefined, reason: (reason ?? 'stopped') as 'answered' })

const changedChat = 'The conversation changed. Reopen it before continuing.'
const thoughtRow = ':thought'
/** The host's id of the row a window shows. */
const rowID = (id: string) => id.replace(/^entry:claw:/, '').replace(/:(tool:\d+|error|thought)$/, '')
/** What the Bot thought before a step, on the step's words. A step without words gets a row for it, above its calls. */
function addThoughts(rows: Message[], messages: unknown) {
  if (!Array.isArray(messages)) return rows
  const thoughts = new Map<string, string>()
  for (const message of messages.map(record)) {
    const [first] = Array.isArray(message.content) ? message.content.map(record) : []
    if (message.role === 'assistant' && first?.type === 'thinking' && string(first.thinking).trim())
      thoughts.set('entry:claw:' + string(record(message.__openclaw).id), string(first.thinking))
  }
  if (!thoughts.size) return rows
  return rows.flatMap((row): Message[] => {
    const id = row.role === 'tool' ? row.id.replace(/:tool:\d+$/, '') : row.id
    const thought = thoughts.get(id)
    if (!thought) return [row]
    thoughts.delete(id)
    return row.role === 'tool' ? [{ id: id + thoughtRow, role: 'assistant', text: '', time: row.time, thought }, row] : [{ ...row, thought }]
  })
}

/** A tile that a reply hands over, as a file under its words. */
const withTiles = (rows: Message[]) =>
  rows.map((row) => {
    if (row.role !== 'assistant' || !row.text.includes('hq-tile:')) return row
    const { text, files } = ownTiles(row.text)
    return files.length ? { ...row, text, files: [...(row.files ?? []), ...files] } : row
  })

/** OpenClaw's client over HQ's own Bots. Here a decision reaches the exact request the person read, so it can be answered. */
export class HQChat extends OpenClawChat {
  private deciding = new Set<string>()
  /** The last messages of each chat that came from this computer. */
  private readonly mine = new Map<string, Set<string>>()
  private readonly tell: (event: DesktopEvent) => void
  protected override readonly anytime = true
  /** The last send of each chat. */
  private sends = new Map<string, Promise<unknown>>()
  /** What became of the last requests, for a click that comes just after someone else answered. */
  private readonly closed: Map<string, string>
  /** Since when each open chat is the version it is now. A window that read it before that has to read it again. */
  private readonly since = new WeakMap<Session, number>()
  /** Thinking of a reply under way, for a window that opens its chat now. */
  private readonly thinking = new WeakMap<Session, { run: string; text: string }>()
  constructor(
    make: (callbacks: Hooks) => Wire,
    emit: (event: DesktopEvent) => void,
    files?: Pick<Files, 'grant' | 'checkSize' | 'bytesFor'>,
    /** What a saved address is called. */
    private providerName: (id: string) => string | undefined = () => undefined,
    /** For a desktop account, only after the catalog and session have accepted the selection. */
    private readonly reviewModel?: (profile: string, sid: string, model: string | null) => Promise<void>,
  ) {
    const closed = new Map<string, string>()
    let projectsChanged = () => {}
    let tilesChanged = (_tile: string) => {}
    super((hooks) => make({
      ...hooks,
      onEvent: (event, payload) => {
        const about = record(payload)
        if (event === 'exec.approval.resolved' && about.reason) {
          closed.set(string(about.id), closedBy(about))
          if (closed.size > 200) closed.delete(closed.keys().next().value!)
        }
        if (event === 'projects.changed') projectsChanged()
        if (event === 'hq.tiles.changed') tilesChanged(string(about.tile))
        if (event === 'tasks.changed') emit({ kind: 'refresh', profile: 'default', tasks: true })
        hooks.onEvent(event, payload)
      },
    }), emit, files)
    this.closed = closed
    this.tell = emit
    tilesChanged = (tile) => emit({ kind: 'refresh', profile: '', tiles: { tile: tile || undefined } })
    // Each Bot's copy of the list is kept by itself.
    projectsChanged = () => {
      for (const profile of this.bots.keys()) emit({ kind: 'refresh', profile, projects: true })
    }
  }

  protected override event(name: string, payload: Fields) {
    const chat = this.opened.get(string(payload.sessionKey))
    if (name === 'sessions.changed' && payload.action === 'reset') this.lost(payload)
    if (chat && name === 'sessions.changed' && payload.agentId === chat.profile) {
      const sessionId = string(payload.sessionId)
      if (payload.action === 'reset' && sessionId && chat.sessionId && sessionId !== chat.sessionId) {
        // Messages were taken away here or on another device. Every window reads the chat again.
        this.finish(chat)
        chat.sessionId = sessionId
        this.since.set(chat, ++this.ticket)
        this.publish(chat, 'session.replay_gap', {})
      }
    }
    if (chat && name === 'agent' && payload.stream === 'thinking') {
      const run = string(payload.runId)
      const text = string(record(payload.data).delta)
      if (!text || payload.agentId !== chat.profile || (payload.sessionId && chat.sessionId && payload.sessionId !== chat.sessionId)) return
      const active = this.start(chat, run)
      if (!active) return
      this.flushStream(chat, active)
      const opening = this.thinking.get(chat)
      if (opening?.run === run) opening.text += text
      return this.publish(chat, 'reasoning.delta', { text }, run)
    }
    super.event(name, payload)
  }
  /** Messages from this computer that nobody will answer, because the chat was changed. The windows still have their words. */
  private lost(payload: Fields) {
    const sid = string(payload.sessionKey)
    const mine = this.mine.get(sid)
    const runs = (Array.isArray(payload.notRead) ? payload.notRead : []).map(string).filter((run) => mine?.has(run))
    if (!runs.length) return
    for (const run of runs) {
      mine!.delete(run)
      // Sent again, it keeps its id and is answered after all.
      this.finished.delete(run)
    }
    this.tell({
      kind: 'chat', profile: string(payload.agentId), sid, type: 'message.unsent',
      payload: {
        runs,
        text: payload.change === 'rewind' ? 'This chat was changed, so your message was not sent.' : 'This chat was started over, so your message was not sent.',
      },
    })
  }
  private sentHere(sid: string, run: string) {
    const runs = this.mine.get(sid) ?? new Set()
    this.mine.set(sid, runs.add(run))
    if (runs.size > 200) runs.delete(runs.values().next().value!)
  }
  protected override liveSteps(chat: Session, pending: Fields) {
    const messages = (Array.isArray(pending.steps) ? pending.steps : []).map(record)
    const present = messages.findIndex((message) => record(message.__openclaw).present === true)
    const thinking = string(pending.thinking)
    if (present < 0 || !thinking.trim()) return addThoughts(withTiles(super.liveSteps(chat, pending)), messages)
    // It led to a step that is there already, so it stands above it.
    this.thinking.delete(chat)
    const content = messages[present].content
    const steps = messages.with(present, { ...messages[present], content: [{ type: 'thinking', thinking }, ...(Array.isArray(content) ? content : [])] })
    return addThoughts(withTiles(super.liveSteps(chat, { ...pending, steps })), steps)
  }
  protected override async readPage(...args: Parameters<OpenClawChat['readPage']>) {
    const read = await super.readPage(...args)
    const [, , offset, chat] = args
    if (chat && !offset) {
      // Ones that wait since before HQ was opened count too.
      for (const message of (Array.isArray(read.data.messages) ? read.data.messages : []).map(record)) {
        const sent = record(record(message.__openclaw).sent)
        if (sent.waiting === true && sent.phone !== true && string(sent.id)) this.sentHere(chat.sid, string(sent.id))
      }
      const { runId, thinking } = record(read.data.inFlightRun)
      if (string(thinking)) this.thinking.set(chat, { run: string(runId), text: string(thinking) })
      else this.thinking.delete(chat)
    }
    return { ...read, page: { ...read.page, rows: addThoughts(withTiles(read.page.rows), read.data.messages) } }
  }
  protected override failure(payload: Fields) {
    return explained(payload.errorMessage)
  }
  protected override rowFailure(row: Fields) {
    return explained(row.errorMessage)
  }
  protected override requested(chat: Session, run: unknown) {
    // A Bot can ask before it has written a word. The host only asks for a run that is under way.
    if (!chat.run && typeof run === 'string') this.start(chat, run)
  }
  protected override approvalCard(
    _kind: string,
    { request, title, command }: ReturnType<typeof decisionInfo>,
    item: Fields,
  ) {
    const allowed: unknown[] = Array.isArray(item.allowedDecisions) ? item.allowedDecisions : []
    const revision = string(item.revision)
    const choices = (Object.keys(decisions) as Choice[]).filter((choice) => allowed.includes(decisions[choice]))
    const heading = string(request.title).trim() || title
    const notes = (Array.isArray(request.notes) ? request.notes : []).filter(Array.isArray).map((note) => note.map(string))
    return {
      title: heading,
      // Everything the decision covers, whole.
      detail: [request.description, command, request.cwd]
        .map(string)
        .filter((text, i, all) => text.trim() && text !== heading && !all.slice(0, i).some((earlier) => earlier.includes(text)))
        .join('\n'),
      // Without its revision a request can be read, never answered.
      choices: revision ? choices : [],
      revision,
      ...(notes.length ? { notes } : {}),
    }
  }
  override async answer(input: Answer): Promise<{ question: Question; remaining?: string[] }> {
    if (input.type !== 'approval') return worded(() => super.answer(input))
    if (this.deciding.has(input.id)) throw Error('A response is already being checked.')
    this.deciding.add(input.id)
    try {
      return await worded(() => this.decide(input))
    } finally {
      this.deciding.delete(input.id)
    }
  }
  private async decide(input: Answer) {
    const { profile, sid, id, value } = input
    if (input.dismiss || input.lock || input.answers) throw Error('Choose an available decision.')
    if (input.reason) throw Error('This decision does not support that reason.')
    const chat = this.chat(profile, sid, true)
    const held = this.approvals.get(id)
    if (!held || held.chat !== chat) throw Error(this.closed.get(id) ?? 'This request is no longer pending.')
    const { question, revision } = held
    if (
      !input.rpc ||
      question.id !== id ||
      question.generation !== input.generation ||
      question.frame !== input.frame ||
      promptReview(question) !== input.review
    )
      throw Error(requestChanged)
    if (!question.expiresAt || question.expiresAt <= Date.now())
      throw Error('This request expired. Refresh the chat.')
    if (!revision || !question.choices?.includes(value) || !Object.hasOwn(decisions, value))
      throw Error('Choose an available decision.')
    const reply = await this.request('approval.resolve', { id, revision, decision: decisions[value as Choice] }).catch((error: unknown) => {
      // A phone or another window was first. The card goes, and the sentence says what counted.
      if (!(error instanceof HostError) || error.code !== 'ALREADY_ANSWERED') throw error
      this.settle(chat, id, held)
      throw Error(closedBy(error.details ?? {}))
    })
    if (reply.ok === false || reply.applied === false || (reply.id !== undefined && reply.id !== id))
      throw Error(requestChanged)
    // The host also announces it. Whichever comes first closes the card, once.
    this.settle(chat, id, held)
    return { question: { ...question, settled: true as const } }
  }
  private settle(chat: Session, id: string, held: unknown) {
    if (this.approvals.get(id) !== held) return
    this.approvals.delete(id)
    this.publish(chat, 'approval.settled', { prompt_id: id })
  }

  botIDs() {
    return [...this.bots.keys()]
  }
  /** Does this open chat name the file? A window cannot ask for any other one. */
  async mentions(profile: string, sid: string, path: string, folder: string) {
    const tile = !!hqTile(path)
    let cursor: string | undefined
    for (let page = 0; page < 60; page++) {
      const { rows, next } = await this.history({ profile, sid, cursor: cursor ?? '' })
      if (rows.some((row) => (tile ? row.role === 'assistant' && row.files?.some((file) => file.path === path) : mentionedFiles(row, folder).includes(path)))) return true
      if (!next || next === cursor) return false
      cursor = next
    }
    return false
  }

  /** Every chat that waits for the person, also one no window opened, such as a schedule's. */
  async waiting(): Promise<WaitingChats> {
    const [approvals, questions] = await Promise.all([this.request('exec.approval.list'), this.request('question.list')])
    const chats = new Map<string, WaitingChats['chats'][number]>()
    for (const row of [approvals.approvals, questions.questions].flatMap((list) => (Array.isArray(list) ? list : []))) {
      const sid = string(row?.sessionKey)
      const profile = /^agent:([^:]+):/.exec(sid)?.[1]
      const bot = profile && this.bots.get(profile)
      if (bot) chats.set(sid, { profile, sid, main: sid === bot.session })
    }
    return { busy: false, chats: [...chats.values()] }
  }

  /** Only pages that work for these Bots. HQ has its own screens for the rest. */
  override get catalogs() {
    const all = super.catalogs
    // OpenClaw's page of projects is about folders and repositories.
    return all && { ...all, projects: false, tools: all.tools.filter((tool) => tool === 'sessionWorkspace') }
  }
  /** Whether this HQ keeps projects. */
  get hasProjects() {
    return !!super.catalogs?.projects
  }
  protected override listed(...[row, main]: Parameters<OpenClawChat['listed']>) {
    const project = string(row.projectId)
    return { ...super.listed(row, main), ...(project ? { cwd: hqProjectFolder(project) } : {}) }
  }
  protected override placed(project?: ChatProject): Fields {
    return !project || project.folder ? super.placed(project) : { projectId: project.id }
  }
  private async projects(profile: string, method: string, params: Fields) {
    this.bot(profile)
    const id = string(params.id)
    const all = async () => {
      const { projects } = await this.request('projects.list')
      return (Array.isArray(projects) ? projects : []).map(projectInfo)
    }
    const node = (project: ProjectInfo, chats: ProjectTreeSession[], limit: number, offset = 0): ProjectTreeNode => {
      const page = chats.slice(offset, offset + limit)
      const next = offset + page.length
      return {
        id: project.id, label: project.name, path: project.primary_path, folders: [project.primary_path!], repos: [],
        sessionCount: chats.length, lastActive: Math.max(0, ...chats.map((chat) => chat.last_active ?? 0)),
        previewSessions: page, sessionIds: chats.map((chat) => chat.id),
        hasMore: next < chats.length, nextCursor: next < chats.length ? String(next) : null,
      }
    }
    switch (method) {
      case 'projects.list':
        return { projects: await all(), active_id: null }
      case 'projects.create':
        return { project: projectInfo((await this.request(method, { name: params.name })).project) }
      case 'projects.update':
        return { project: projectInfo((await this.request(method, { id, name: params.name })).project) }
      case 'projects.delete':
        // Windows ask once for every Bot, and there is one project. It is also gone when another device was first.
        await this.request(method, { id }).catch((error: unknown) => {
          if (!(error instanceof HostError) || error.code !== 'NOT_FOUND') throw error
        })
        return { projects: await all(), active_id: null }
      case 'projects.tree': {
        const [projects, chats] = await Promise.all([all(), this.inProjects(profile)])
        const limit = wholeNumber(params.preview_limit, 3, 200)
        return {
          projects: projects.map((project) => node(project, chats.get(project.id) ?? [], limit)),
          active_id: null,
          scoped_session_ids: [...chats.values()].flat().map((chat) => chat.id),
        }
      }
      case 'projects.project_sessions': {
        const [projects, chats] = await Promise.all([all(), this.inProjects(profile)])
        const project = projects.find((one) => one.id === params.project_id)
        if (!project) throw new HostError('NOT_FOUND', 'This project was deleted.')
        const limit = Math.max(1, wholeNumber(params.limit ?? params.session_limit, 50, 1000))
        return { project: node(project, chats.get(project.id) ?? [], limit, wholeNumber(Number(params.cursor || 0), 0, 1e9)) }
      }
    }
    throw Error('This action isn’t available for these Bots.')
  }
  /** One Bot's chats that are in a project, newest first, by project. */
  private async inProjects(profile: string) {
    const found = new Map<string, ProjectTreeSession[]>()
    for (let offset = 0; ; ) {
      const page = await this.request('sessions.list', { agentId: profile, limit: 1000, offset })
      const rows: Fields[] = (Array.isArray(page.sessions) ? page.sessions : []).map(record)
      for (const row of rows) {
        const project = string(row.projectId)
        if (!project || row.agentId !== profile) continue
        const { id, title, preview, source, model, started_at, last_active_at, message_count, running, unread, pinned, cwd } = this.listed(row, false)
        const chats = found.get(project) ?? []
        chats.push({ id, title, preview, source, model, started_at, last_active: last_active_at, message_count, is_active: running, unread, pinned, cwd, project_id: project, profile })
        found.set(project, chats)
      }
      const next = page.nextOffset
      if (typeof next !== 'number' || next <= offset) return found
      offset = next
    }
  }
  /** HQ makes no folder for a project, so a name is enough. */
  createProject({ profile, name }: Pick<Ops['createProject'][0], 'profile' | 'name'>): Promise<Ops['createProject'][1]> {
    return worded(async () => (await this.projects(profile, 'projects.create', { name })).project as ProjectInfo)
  }
  /** The list of tasks these Bots share with the person. */
  tasks(method: string, params: Fields = {}): Promise<Fields> {
    return worded(() => this.request(method, params))
  }
  /** A chat for one task. It is in no list; the task opens it. The same id again is the same chat. */
  startTaskChat(profile: string, id: string, title: string) {
    return worded(async () => {
      this.bot(profile)
      const sid = 'agent:' + profile + ':hq-' + id
      const row = await this.request('sessions.create', { key: sid, agentId: profile, label: title, hidden: true })
      const { messages } = await this.request('chat.history', { sessionKey: sid, agentId: profile, limit: 1 })
      this.rememberEntry(sid, row)
      return { sid, messages: Array.isArray(messages) ? messages.length : 0 }
    })
  }
  /** Without a project the chat goes back to the others. */
  moveProjectChat({ profile, sid, project }: Pick<Ops['moveProjectChat'][0], 'profile' | 'sid' | 'project'>): Promise<void> {
    return worded(() => this.patch(profile, sid, { projectId: project || null }))
  }
  override async rpc(...args: Parameters<OpenClawChat['rpc']>): ReturnType<OpenClawChat['rpc']> {
    const [profile, method, params] = args
    if (method.startsWith('projects.')) return worded(() => this.projects(profile, method, params)) as never
    const result = await worded(() => super.rpc(...args))
    if (args[1] !== 'model.options') return result
    const options = result as ModelOptionsResult
    return {
      ...options,
      providers: options.providers.map((row) => ({
        ...row,
        name: providerNames[row.slug] ?? this.providerName(row.slug) ?? row.name,
      })),
    }
  }
  override async open(...args: Parameters<OpenClawChat['open']>) {
    const chat = await worded(() => super.open(...args))
    const session = this.opened.get(chat.sid ?? '')
    const thinking = session && this.thinking.get(session)
    if (thinking) {
      this.thinking.delete(session)
      if (session.run?.id === thinking.run) this.publish(session, 'reasoning.delta', { text: thinking.text, replace: true }, thinking.run)
    }
    return chat.readonly ? { ...chat, readonly: hqWords(chat.readonly) } : chat
  }
  override roster(...args: Parameters<OpenClawChat['roster']>) {
    return worded(() => super.roster(...args))
  }
  override preview(...args: Parameters<OpenClawChat['preview']>) {
    return worded(() => super.preview(...args))
  }
  override sessions(...args: Parameters<OpenClawChat['sessions']>) {
    return worded(() => super.sessions(...args))
  }
  override sidebar(...args: Parameters<OpenClawChat['sidebar']>) {
    return worded(() => super.sidebar(...args))
  }
  override history(...args: Parameters<OpenClawChat['history']>) {
    return worded(() => super.history(...args))
  }
  override rename(...args: Parameters<OpenClawChat['rename']>) {
    return worded(() => super.rename(...args))
  }
  override sessionAction(...args: Parameters<OpenClawChat['sessionAction']>) {
    const [q] = args
    return worded(() => (q.action === 'revise' ? this.revise(q) : super.sessionAction(...args)))
  }
  /** Edit, another answer or back. The host does it in one step, also while a reply is under way. */
  private async revise(q: Extract<Ops['sessionAction'][0], { action: 'revise' }>): Promise<Ops['sessionAction'][1]> {
    const chat = this.chat(q.profile, q.sid, true)
    const { sessionId } = chat
    if (!sessionId || q.revision < (this.since.get(chat) ?? 0)) throw Error(changedChat)
    const reply = await this.request('chat.rewind', {
      sessionKey: q.sid, agentId: q.profile, action: q.way, expectedSessionId: sessionId,
      ...(q.target ? { targetId: rowID(q.target) } : {}),
      ...(q.way === 'edit' ? { message: q.text ?? '' } : {}),
      ...(q.lastSent ? { lastSentId: q.lastSent } : {}),
      ...(q.id && q.way !== 'back' ? { idempotencyKey: q.id } : {}),
    })
    return {
      revision: chat.revision, generation: chat.generation,
      ...(reply.runId ? { run: string(reply.runId), status: reply.status === 'queued' ? ('queued' as const) : ('started' as const) } : {}),
      ...(q.way === 'back' ? { text: string(reply.text), files: Array.isArray(reply.files) ? reply.files.map(string) : [] } : {}),
    }
  }
  /** A copy of the chat, whole or up to one message, as a side chat of the same Bot. */
  branch(q: Ops['branch'][0]): Promise<Ops['branch'][1]> {
    return worded(async () => {
      if (q.kind !== 'chat') throw Error('This action isn’t available for this chat.')
      const { profile, parent, target } = q
      if (!this.hasProfile(profile) || !parent.startsWith('agent:' + profile + ':')) throw Error(changedChat)
      const open = this.opened.get(parent)
      if (open && q.revision < (this.since.get(open) ?? 0)) throw Error(changedChat)
      const sid = 'agent:' + profile + ':hq-' + q.id.toLowerCase()
      const row = await this.request('sessions.branch', {
        key: parent, newKey: sid, ...(target ? { targetId: rowID(target) } : {}),
        ...(open?.sessionId ? { expectedSessionId: open.sessionId } : {}),
      })
      this.rememberEntry(sid, row)
      return { sid }
    })
  }
  override modelControls(...args: Parameters<OpenClawChat['modelControls']>) {
    return worded(() => super.modelControls(...args))
  }
  protected override async patch(profile: string, sid: string, changes: Fields) {
    if (this.reviewModel && changes.model !== undefined) {
      const before = this.opened.get(sid)
      if (!before || (typeof changes.model !== 'string' && changes.model !== null)) throw Error(changedChat)
      await this.reviewModel(profile, sid, changes.model)
      if (before !== this.opened.get(sid)) throw Error(changedChat)
    }
    return super.patch(profile, sid, changes)
  }
  override modelChange(...args: Parameters<OpenClawChat['modelChange']>) {
    return worded(() => super.modelChange(...args))
  }
  override sessionChange(...args: Parameters<OpenClawChat['sessionChange']>) {
    return worded(() => super.sessionChange(...args))
  }
  override updateIdentity(...args: Parameters<OpenClawChat['updateIdentity']>) {
    return worded(() => super.updateIdentity(...args))
  }
  override startChat(...args: Parameters<OpenClawChat['startChat']>) {
    return worded(() => super.startChat(...args))
  }
  /** One after the other in each chat: reading a large file must not let a later message pass the one it belongs to. */
  override send(...args: Parameters<OpenClawChat['send']>) {
    const [{ profile, sid, id, fresh }, assigned, upload] = args
    const told = (at: string, submitted?: string) => {
      this.sentHere(at, id)
      assigned?.(at, submitted)
    }
    const chat = profile + '\n' + (sid || (fresh ? id : this.bots.get(profile)?.session))
    const before = this.sends.get(chat) ?? Promise.resolve()
    const sent = before.catch(() => {}).then(() => worded(() => super.send(args[0], told, upload)))
    this.sends.set(chat, sent)
    const clear = () => {
      if (this.sends.get(chat) === sent) this.sends.delete(chat)
    }
    sent.then(clear, clear)
    return sent
  }
  override review(...args: Parameters<OpenClawChat['review']>) {
    return worded(() => super.review(...args))
  }
  override commands(...args: Parameters<OpenClawChat['commands']>) {
    return worded(() => super.commands(...args))
  }
  override side(...args: Parameters<OpenClawChat['side']>) {
    return worded(() => super.side(...args))
  }
  override usageLimits(...args: Parameters<OpenClawChat['usageLimits']>) {
    return worded(() => super.usageLimits(...args))
  }
  override readSection(...args: Parameters<OpenClawChat['readSection']>) {
    return worded(() => super.readSection(...args))
  }
}
