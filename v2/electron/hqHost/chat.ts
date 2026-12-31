import type { DesktopEvent, Ops, Question, WaitingChats } from '../../src/shared/types'
import type { ModelOptionsResult } from '../../vendor/hermes/gateway-contract.generated'
import { record, string } from '../../src/shared/identity'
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

/** OpenClaw's client over HQ's own Bots. Here a decision reaches the exact request the person read, so it can be answered. */
export class HQChat extends OpenClawChat {
  private deciding = new Set<string>()
  protected override readonly anytime = true
  /** The last send of each chat. */
  private sends = new Map<string, Promise<unknown>>()
  /** What became of the last requests, for a click that comes just after someone else answered. */
  private readonly closed: Map<string, string>
  constructor(
    make: (callbacks: Hooks) => Wire,
    emit: (event: DesktopEvent) => void,
    files?: Pick<Files, 'grant' | 'checkSize' | 'bytesFor'>,
    /** What a saved address is called. */
    private providerName: (id: string) => string | undefined = () => undefined,
  ) {
    const closed = new Map<string, string>()
    super((hooks) => make({
      ...hooks,
      onEvent: (event, payload) => {
        const about = record(payload)
        if (event === 'exec.approval.resolved' && about.reason) {
          closed.set(string(about.id), closedBy(about))
          if (closed.size > 200) closed.delete(closed.keys().next().value!)
        }
        hooks.onEvent(event, payload)
      },
    }), emit, files)
    this.closed = closed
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

  /** Does this open chat name the file? A window cannot ask for any other one. */
  async mentions(profile: string, sid: string, path: string, folder: string) {
    let cursor: string | undefined
    for (let page = 0; page < 60; page++) {
      const { rows, next } = await this.history({ profile, sid, cursor: cursor ?? '' })
      if (rows.some((row) => mentionedFiles(row, folder).includes(path))) return true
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
    return all && { ...all, tools: all.tools.filter((tool) => tool === 'sessionWorkspace') }
  }
  override async rpc(...args: Parameters<OpenClawChat['rpc']>) {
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
    return worded(() => super.sessionAction(...args))
  }
  override modelControls(...args: Parameters<OpenClawChat['modelControls']>) {
    return worded(() => super.modelControls(...args))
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
    const [{ profile, sid, id, fresh }] = args
    const chat = profile + '\n' + (sid || (fresh ? id : this.bots.get(profile)?.session))
    const before = this.sends.get(chat) ?? Promise.resolve()
    const sent = before.catch(() => {}).then(() => worded(() => super.send(...args)))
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
