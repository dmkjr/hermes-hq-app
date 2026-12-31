import { mergeSentHistory, sentHistory } from '../src/shared/sentHistory'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  linkChoices,
  linkedFace,
  linkedSources,
  placeLinkedBot,
  renameLinkedSection,
  unconfirmedDelivery,
  type LinkedRequest,
  type LinkedSource,
  type LinkedTarget,
  type LinkedView,
} from '../src/shared/linkedBots'
import { type Card } from '../src/shared/chatCards'
import { editTools } from '../src/shared/changedFiles'
import { quietStep } from '../src/shared/chat-steps'
import { localPage, type OutputPage } from '../src/shared/toolOutput'
import { transcript, transcriptFormats, wholeChat } from '../src/shared/transcript'
import { slashTurn, turnBlocker } from '../src/shared/sessionTurns'
import { cardDecision, checkoutURL, reviewedCard } from './cardAnswers'
import {
  cachedCardsFor,
  createReadingContext,
  readingCards,
  readingStep,
  rowId,
  type CardRef,
  type ReadingContext,
} from './linkedReading'
import { composerMessage } from '../src/shared/backgroundText'
import { cardReceipt, decisionMark, requestText } from '../src/shared/conversationText'
import {
  canCancelQueuedMessage,
  withoutQueuedMessage,
  attachmentOf,
  emptyThread,
  eventIn,
  fileLinks,
  updateQuestion,
} from '../src/shared/messages'
import { chunks, joinsPrevious, type Chunk } from '../src/shared/chat-steps'
import { ordinaryChat } from '../src/shared/sessionVisibility'
import { record } from '../src/shared/identity'
import {
  historyPage,
  visibleLinkedChat,
  type Listed,
  type LinkedHistory,
  type SidebarBatch,
} from './linkedHistory'
import { placement, underBot } from '../src/shared/chatPlacement'
import type { OwnerReads } from './ownerReads'
import { explainFirst, promptReview } from '../src/shared/questions'
import { maxChatFiles, chatFileLimitMessage } from '../src/shared/attachmentLimit'
import { memoAsText, missingWords, noSpeech, memoWords, type Memo } from '../src/shared/voiceMemo'
import { memoMeta } from './speech'
import type { Upload } from './uploads'
import type {
  Attachment,
  Bot,
  Chat,
  DesktopEvent,
  FilePreview,
  Message,
  Ops,
  Outgoing,
  Page,
  Receipt,
  Thread,
  WaitingChats,
} from '../src/shared/types'
import type { GatewayBot, GatewaySection } from '../src/shared/gateways'
import type { SealedFile } from './continuity'
import type { LinkedCommands, LinkedModels, LinkedReply, LinkedSetting } from '../src/shared/linkedBots'
import type { CommandReply, CommandRequest } from '../src/shared/hermesCommands'
import { commandInput, commandRefusal, resolveCommand } from '../src/shared/hermesCommands'
import { reactionChips, reactionList, reactionTarget, tapbacks } from '../src/shared/reactions'
import { settingWaits } from '../src/shared/modelPreferences'
import type { ModelOptionsResult } from '../vendor/hermes/gateway-contract.generated'
import { jobsToKeep } from '../src/shared/approvalCard'

export type LinkedClient = {
  owner?: { account: string; generation: string }
  check?(): void
  http?: import('./gatewayHttp').GatewayHttp
  readMark?(profile: string, sid: string, through: number, current: () => boolean): Promise<unknown>
  stop?(profile: string, sid: string, generation: number): Promise<unknown>
  model?(input: Ops['modelChange'][0]): Promise<unknown>
  effort?(input: Extract<Ops['sessionChange'][0], { action: 'reasoning' }>): Promise<Ops['sessionChange'][1]>
  controls?(input: Ops['modelControls'][0]): Promise<Ops['modelControls'][1]>
  start?(input: Ops['startChat'][0]): Promise<Ops['startChat'][1]>
  rename?(input: Ops['rename'][0]): Promise<string>
  models?(profile: string, sid?: string): Promise<unknown>
  react?(profile: string, params: Record<string, unknown>): Promise<unknown>
  commandList?(profile: string, sid?: string): Promise<LinkedCommands>
  command?(input: CommandRequest): Promise<CommandReply>
  rewind?(input: Extract<Ops['sessionAction'][0], { action: 'rewind' }>): Promise<Ops['sessionAction'][1]>
  compress?(input: Extract<Ops['sessionChange'][0], { action: 'compress' }>): Promise<Ops['sessionChange'][1]>
  adopt?(ids: string[]): Promise<Attachment[]>
  /** Every file waiting in this window's drafts. They travel while the message is written. */
  ahead?(profile: string, files: Attachment[]): void
  /** The gateway became read-only, or allows changes again. Nothing may travel to it meanwhile. */
  aheadLocked?(locked: boolean): void
  hermes?: boolean
  /** HQ runs these Bots itself, so a decision made here is bound to the exact request. */
  harness?: 'hq'
  roster(): Promise<Bot[]>
  /** Chats that wait for a person on every Bot. Only Hermes has such a list. */
  waiting?(): Promise<WaitingChats>
  mainSession(bot: Bot): Promise<string | undefined>
  open(input: { profile: string; sid?: string }): Promise<Chat>
  sessions?(profile: string, cursor?: string, check?: () => void): Promise<Ops['sessions'][1]>
  pick?(remaining: number): Promise<Attachment[]>
  transcribe?(profile: string, data: ArrayBuffer): Promise<string>
  memo?(data: ArrayBuffer, metadata: Memo): Promise<{ file: Attachment; release: () => void }>
  save?(profile: string, sid: string, file: Attachment, check: () => void): Promise<void>
  view?(profile: string, sid: string, file: Attachment, check: () => void): Promise<FilePreview>
  output?(input: Ops['toolOutput'][0]): Promise<OutputPage>
  history?(input: Ops['history'][0]): Promise<Page>
  openApproval?(url: string): Promise<void>
  protectedInput?(input: Ops['answer'][0]): Promise<string | undefined>
  supportsSide?(): boolean
  side?(input: Ops['clawSide'][0]): Promise<Ops['clawSide'][1]>
  queue?(
    profile: string,
    operation: 'cancel' | 'steer' | 'resume' | 'replace',
    params: Record<string, unknown>,
  ): Promise<unknown>
  answer?(input: Ops['answer'][0]): Promise<unknown>
  replyRetry?(profile: string, sid: string, run: string): Promise<unknown>
  send(input: Outgoing, assigned: (sid: string) => void, upload: Upload): Promise<Receipt>
  close(): void
}
type Written = Pick<LinkedSource['bots'][number], 'name' | 'face'>
type Link = {
  face?: LinkedView['face']
  scope?: string
  main?: string
  selected?: Listed
  directory?: boolean
  history?: LinkedHistory
  files: Attachment[]
  fileDrafts: Map<string, Attachment[]>
  /** How far each waiting file has come. */
  travelling: Map<string, { state: string; percent?: number }>
  travelled?: string
  memos: Map<string, () => void>
  downloads: Map<string, Attachment>
  tickets: WeakMap<Attachment, string>
  references?: WeakMap<object, Attachment[]>
  /** Set by an open reading view. Other callers keep the plain projection. */
  reading?: { thoughts: boolean }
  steps: Map<string, Message>
  /** The messages a reaction can name, by the row each was shown as. */
  messages: Map<string, Message>
  startId?: string
  /** A chat this view started for a setting. A gateway lists it only after its first message. */
  unlisted?: string
  cards: Map<string, CardRef>
  photos: WeakMap<Card, Attachment>
  presentation?: Map<string, string>
  /** HQ's own Bots: the files of messages that did not go out, by the message's id. */
  unsent?: Map<string, Attachment[]>
  readingCtx?: ReadingContext
  upload?: AbortController
  side?: LinkedView['side']
  /** What a reviewed /undo, /retry or /compress was shown for. */
  plan?: { command: string; sid: string; revision?: number; generation: number; row?: number }
  queued: Map<string, { ticket: string; fingerprint: string; edit?: { text: string; id: string } }>
  review?: { ticket: string; review: string; frame?: string; since: number }
  id: string
  profile: string
  token: string
  client: LinkedClient
  thread?: Thread
  early: DesktopEvent[]
  sending?: boolean
  awaitingReceipt?: boolean
  offline?: boolean
  readOnly?: boolean
  readThrough?: string
  timer?: ReturnType<typeof setTimeout>
}
const changed = 'This link changed. Reopen the Bot from the list.'
const ownId = (id: unknown): id is string => typeof id === 'string' && /^[\da-f-]{36}$/.test(id)
const MAX_FILE_DRAFTS = 16
const MAX_PRESENTATION = 2000
const MAX_UNSURE = 64
const UNSURE_TTL_MS = 3_600_000

const memoTextCache = new WeakMap<Message, ReturnType<typeof memoAsText>>()
function cachedMemoAsText(message: Message) {
  let hit = memoTextCache.get(message)
  if (!hit) {
    hit = memoAsText(message)
    memoTextCache.set(message, hit)
  }
  return hit
}

type ProjectedCard = {
  title: Card['title']
  overline: Card['overline']
  body: Card['body']
  details: Card['details']
  note: Card['note']
  amount: Card['amount']
  before: Card['before']
  after: Card['after']
  choices: Card['choices']
}

const projectedCardsCache = new WeakMap<Message, { raw: Card[]; display: ProjectedCard[] }>()
function projectedCardsFor(message: Message) {
  let hit = projectedCardsCache.get(message)
  if (!hit) {
    const raw = cachedCardsFor(message)
    const display = raw.map(({ title, overline, body, details, note, amount, before, after, choices }) => ({
      title,
      overline,
      body,
      details,
      note,
      amount,
      before,
      after,
      choices,
    }))
    hit = { raw, display }
    projectedCardsCache.set(message, hit)
  }
  return hit
}

function checkChat(chat: Chat, profile: string) {
  if (
    !visibleLinkedChat(record(chat), profile) ||
    !ordinaryChat({ id: chat.sid, session_id: chat.storedId, source: chat.source })
  )
    throw Error(changed)
}

/** Only what a picker shows. Provider sign-ins and addresses stay in the main process. */
export function linkedModels(options: unknown, controls: LinkedModels['controls']): LinkedModels {
  const { providers, model, provider } = record(options) as Partial<ModelOptionsResult>
  return {
    controls,
    ...(typeof model === 'string' && { model }),
    ...(typeof provider === 'string' && { provider }),
    providers: (Array.isArray(providers) ? providers : []).slice(0, 200).flatMap((p) =>
      typeof p?.slug !== 'string' || !p.slug
        ? []
        : [
            {
              slug: p.slug,
              name: p.name || p.slug,
              models: p.models,
              featured_models: p.featured_models,
              unavailable_models: p.unavailable_models,
              is_current: p.is_current,
              warning: p.warning,
              capabilities: p.capabilities,
            },
          ],
    ),
  }
}

// One private client per open view. The renderer can select an offered chat,
// an exact approval or an attachment ticket, never a path or a command.
const mayHaveArrived = (error: unknown) =>
  String(error).includes(unconfirmedDelivery) ||
  /time.*out|connection|closed|network|socket|disconnected|transport|abort/i.test(String(error))

export class LinkedChats {
  private link?: Link
  private choices: GatewaySection[] = []
  private revision = 0
  private presence = 0
  private reads = new Map<string, symbol>()
  private saved?: LinkedSource[]
  /** Just saved on the Bot's gateway. Its last list can still hold the values from before. */
  private written = new Map<string, { old: Written; next: Written; until: number }>()
  constructor(
    private owner: string,
    private file: Pick<SealedFile<LinkedSource[]>, 'read' | 'save'>,
    private directory: (refresh: boolean, source?: string) => Promise<GatewaySection[]>,
    private create: (id: string, emit: (event: DesktopEvent) => void) => LinkedClient,
    private readOnly: (id: string) => boolean,
    private publish: (token: string, view: LinkedView) => void,
    private sidebarReads?: OwnerReads<SidebarBatch>,
    private retireViewing?: (token: string) => Promise<void>,
  ) {}

  private unsure = new Map<string, { id: string; at: number }>()
  private offers = new Map<string, { ticket: string; keys: Set<string>; current: () => boolean }>()

  private pruneUnsure(now = Date.now()) {
    for (const [key, entry] of this.unsure) {
      if (now - entry.at > UNSURE_TTL_MS) this.unsure.delete(key)
    }
    while (this.unsure.size > MAX_UNSURE) {
      const oldest = this.unsure.keys().next().value
      if (oldest !== undefined) this.unsure.delete(oldest)
      else break
    }
  }

  private pruneTravelling(link: Link) {
    const active = new Set<string>()
    for (const f of link.files) active.add(f.id)
    for (const list of link.fileDrafts.values()) for (const f of list) active.add(f.id)
    for (const list of link.unsent?.values() ?? []) for (const f of list) active.add(f.id)
    for (const id of link.travelling.keys()) {
      if (!active.has(id)) link.travelling.delete(id)
    }
  }

  async sidebar({ id, choices }: Ops['linkedSidebar'][0]): Promise<Ops['linkedSidebar'][1]> {
    if (!this.sidebarReads || !Array.isArray(choices) || !choices.length || choices.length > 500)
      throw Error(changed)
    const profiles = choices.map(({ profile }) => profile)
    const members = new Set(this.saved?.find((s) => s.id === id)?.bots.map((bot) => bot.profile))
    if (
      new Set(profiles).size !== profiles.length ||
      choices.some(
        ({ profile, mode }) => id === this.owner || !members.has(profile) || placement(mode) === 'off',
      )
    )
      throw Error(changed)
    const revision = this.revision
    const saved = this.saved
    const allowed = () => revision === this.revision && this.saved === saved
    const { value, current } = await this.sidebarReads.read(id, profiles, allowed)
    if (!current()) throw Error(changed)
    const ticket = randomUUID()
    const keys = new Set<string>()
    const groups = choices.flatMap(({ profile, mode }) => {
      const { shown, more } = underBot(value.rows.get(profile) ?? [], mode, [])
      if (!shown.length) return []
      keys.add(JSON.stringify([id, profile]))
      for (const { sid } of shown) keys.add(JSON.stringify([id, profile, sid]))
      return [{ id, profile, offer: ticket, shown, more, partial: value.partial }]
    })
    this.offers.set(id, { ticket, keys, current })
    return groups
  }

  async list({ refresh, source, change, placement, section }: Ops['linkedBots'][0]) {
    const saved = (this.saved ??= this.file.read() ?? [])
    if (section) {
      this.presence++
      return this.commit(renameLinkedSection(saved, section.from, section.to), [])
    }
    if (placement) {
      if (!this.includes(placement)) throw Error(changed)
      this.presence++
      return this.commit(placeLinkedBot(saved, placement), [])
    }
    if (!refresh && !change && !saved.length) return { sources: saved, directory: [] }
    // The picker first gets open windows, then checks each closed gateway
    // separately. A slow connection must never hold up another selection.
    const id = change ? change.id : source
    const presence = ++this.presence
    let directory: GatewaySection[]
    if (id !== undefined) {
      const choice = this.choices.find((s) => s.id === id && id !== this.owner)
      if (!choice) throw Error('Refresh the list and choose a gateway.')
      if (change) {
        const prior = saved.find((s) => s.id === id)
        if (
          typeof change.enabled !== 'boolean' ||
          (change.unavailable !== undefined
            ? // Only a sign-in that ended makes every link useless. A gateway out of reach may come back.
              change.unavailable !== true ||
              change.enabled ||
              change.profile !== undefined ||
              !choice.signedOut
            : change.profile === undefined
              ? choice.engine !== 'openclaw'
              : !linkChoices(choice, prior).some((b) => b.profile === change.profile) &&
                !(change.enabled && prior?.excluded?.includes(change.profile)))
        )
          throw Error('Refresh the list and choose an available Bot.')
        directory = [choice]
      } else {
        if (!refresh) throw Error('Refresh the list and choose a gateway.')
        const ticket = Symbol()
        this.reads.set(id, ticket)
        const result = await this.directory(true, id)
        if (this.reads.get(id) !== ticket) return { sources: this.saved!, directory: this.choices }
        this.reads.delete(id)
        directory = result.filter((s) => s.id === id)
        this.choices = this.choices.flatMap((s) => (s.id === id ? directory : [s]))
      }
    } else {
      if (change) throw Error('Refresh the list and choose a gateway.')
      const revision = refresh ? ++this.revision : this.revision
      if (refresh) this.reads.clear()
      directory = await this.directory(false)
      if (revision !== this.revision || (!refresh && presence !== this.presence))
        return { sources: this.saved!, directory: refresh ? this.choices : [] }
      if (refresh) this.choices = directory
      else {
        // Passive window presence can retire a Bot. Don't let a subsequent
        // switch in an old picker bring it back from the previous roster.
        this.choices = this.choices.flatMap((s) => {
          const current = directory.find((g) => g.id === s.id)
          return !current ? [] : [current.state === 'online' ? current : s]
        })
      }
    }
    directory = this.fresh(directory)
    const current = this.saved!
    const updated = linkedSources(current, directory, this.owner, change)
    // Reconcile just the source that was read or changed, against the latest
    // saved choices. Other gateways may have changed while awaiting the read.
    let sources = updated
    if (id !== undefined) {
      sources = current.flatMap((s) => (s.id === id ? updated : [s]))
      if (!current.some((s) => s.id === id)) sources.push(...updated)
    }
    return this.commit(sources, refresh ? directory : [])
  }

  private commit(sources: LinkedSource[], directory: GatewaySection[]) {
    if (!isDeepStrictEqual(sources, this.saved)) {
      const link = this.link
      const previous = link && this.member(link)?.face
      this.file.save(sources)
      this.saved = sources
      this.offers.clear()
      if (link) {
        const bot = this.member(link)
        if (!bot) this.disconnect()
        else if (bot.face && !isDeepStrictEqual(bot.face, previous)) {
          // Keep the open session, grants, approval ticket and composer in place.
          link.face = bot.face
          if (link.thread) this.publish(link.token, this.state(link))
        }
      }
    }
    return { sources, directory }
  }

  /** Show what was just saved on the Bot's own gateway before its next list arrives. */
  remember(
    { id, profile }: LinkedTarget,
    { name, face }: Pick<LinkedSource['bots'][number], 'name' | 'face'>,
  ) {
    if (!this.includes({ id, profile })) return
    this.presence++
    const next = { name, face: face && linkedFace(face, profile) }
    const { name: before, face: drawn } = this.member({ id, profile })!
    this.written.set(JSON.stringify([id, profile]), {
      old: { name: before, face: drawn },
      next,
      until: Date.now() + 90_000,
    })
    this.commit(
      this.saved!.map((s) =>
        s.id !== id
          ? s
          : {
              ...s,
              bots: s.bots.map((b) =>
                b.profile === profile
                  ? { ...b, name, ...(face ? { face: linkedFace(face, profile) } : {}) }
                  : b,
              ),
            },
      ),
      [],
    )
  }

  /** Swaps an old list's values for the ones just saved, until the gateway reports anything else. */
  private fresh(directory: GatewaySection[]) {
    if (!this.written.size) return directory
    return directory.map((section) => ({
      ...section,
      bots: section.bots.map((bot) => {
        const key = JSON.stringify([section.id, bot.profile])
        const write = this.written.get(key)
        if (!write) return bot
        const now = { name: bot.name, face: bot.face && linkedFace(bot.face, bot.profile) }
        if (Date.now() > write.until || !isDeepStrictEqual(now, write.old)) {
          this.written.delete(key)
          return bot
        }
        return { ...bot, ...write.next }
      }),
    }))
  }

  private member({ id, profile }: LinkedTarget) {
    if (id === this.owner) return
    return this.saved?.find((s) => s.id === id)?.bots.find((b) => b.profile === profile)
  }

  includes(target: LinkedTarget) {
    return !!this.member(target)
  }

  private writable(link: Link) {
    return (
      !link.offline &&
      !link.readOnly &&
      !this.readOnly(link.id) &&
      !link.thread?.readonly &&
      !link.thread?.archived
    )
  }

  private route(link: Link) {
    return (
      link.client.owner && {
        ...link.client.owner,
        bot: link.profile,
        session: link.thread?.storedId || link.thread?.sid || (link.selected ? 'new' : 'main'),
      }
    )
  }

  private current(link: Link) {
    link.client.check?.()
    return this.link === link
  }

  private state(link: Link, listing = false): LinkedView {
    const thread = link.thread!
    const rows: LinkedView['rows'] = []
    const downloads = new Map<string, Attachment>()
    const { reading } = link
    link.steps.clear()
    link.messages.clear()
    link.cards.clear()
    const answers = !!reading && link.client.hermes === true && this.writable(link)
    const grant = (file: Attachment) => {
      const id = link.tickets.get(file) ?? randomUUID()
      link.tickets.set(file, id)
      const available = !!link.client.save && !!(file.path || file.url?.startsWith('data:image/'))
      if (available) downloads.set(id, file)
      return { id, name: file.name, available, ...(reading && file.bytes > 0 && { bytes: file.bytes }) }
    }
    const seen = new Map<string, number>()
    const identify = (message: Message) => {
      const count = seen.get(message.id) ?? 0
      seen.set(message.id, count + 1)
      return rowId(thread.sid, message.id + (count ? ':' + count : ''))
    }
    const readingCtx = reading ? createReadingContext(thread, link.readingCtx) : undefined
    link.readingCtx = readingCtx
    const displayKey = (id: string) => {
      const keys = (link.presentation ??= new Map())
      const scoped = JSON.stringify([thread.sid, id])
      const existing = keys.get(scoped)
      if (existing !== undefined) return existing
      const created = randomUUID()
      keys.set(scoped, created)
      if (keys.size > MAX_PRESENTATION) {
        const oldest = keys.keys().next().value
        if (oldest !== undefined) keys.delete(oldest)
      }
      return created
    }
    let previous: Thread['rows'][number] | undefined
    const project = (messages: Thread['rows']): LinkedView['rows'] => {
    const rows: LinkedView['rows'] = []
    for (const message of messages) {
      const { role, text, isVoiceMemo, files: visible } = cachedMemoAsText(message)
      let files = visible
      if (link.client.hermes && message.text.includes('](')) {
        const cache = (link.references ??= new WeakMap())
        let links = cache.get(message)
        if (!links) {
          links = fileLinks(message.text).filter(
            (ref) => !message.files?.some((file) => file.path === ref.path),
          )
          cache.set(message, links)
        }
        if (links.length) files = [...(files ?? []), ...links]
      }
      // Linked cards are read-only. Project display fields, never raw arguments,
      // action URLs, IDs or a local account's write handlers.
      const cardInfo = (role === 'tool' || role === 'assistant') && !message.pending ? projectedCardsFor(message) : undefined
      const cards = cardInfo ? cardInfo.display : []
      const id = reading && identify(message)
      if (cards.length) {
        if (id) {
          const full = readingCards(
            thread,
            message,
            id,
            answers,
            (key, ref) => link.cards.set(key, ref),
            readingCtx,
            cardInfo?.raw,
          )
          rows.push({
            key: displayKey('cards:' + message.id),
            role: 'assistant',
            text: role === 'assistant' ? text : '',
            id,
            time: message.time,
            cards: cards.map((card, i) => {
              const { image, link: page } = full[i].card!
              let photo = link.photos.get(full[i].card!)
              if (!photo && image?.source && !page)
                link.photos.set(full[i].card!, (photo = attachmentOf(image.source)))
              return { ...card, ...full[i], ...(photo && { photo: grant(photo) }) }
            }),
          })
        } else rows.push({ key: displayKey('cards:' + message.id), role: 'assistant', text: '', cards })
        previous = undefined
        // A step that is drawn as a card is not listed again, except an edit.
        if (role === 'assistant' || (id && !editTools.has(message.name || ''))) continue
      }
      if (id && role === 'tool' && !quietStep(message)) {
        link.steps.set(id, message)
        const last = rows.at(-1)
        if (last?.steps) last.steps.push(readingStep(message, id))
        else rows.push({ role: 'assistant', text: '', id, steps: [readingStep(message, id)] })
        previous = undefined
        continue
      }
      if (message.replyCheck) {
        rows.push({ key: displayKey(message.id), role: 'assistant', text: '', unverified: true })
        previous = undefined
        continue
      }
      if (message.update) {
        rows.push({ key: displayKey(message.id), role: 'assistant', text,
          notice: { title: message.update.title, question: message.update.question } })
        previous = undefined
        continue
      }
      if (role !== 'assistant' && role !== 'user' && role !== 'error') continue
      if (!text && !files?.length) continue
      const row: LinkedView['rows'][number] = { key: displayKey(message.id), role, text }
      if (role === 'user' && message.run && link.client.harness === 'hq') row.sent = message.run
      if (id) {
        row.id = id
        const badges =
          message.reaction || message.reactions?.length
            ? reactionChips(message, this.member(link)?.name || 'Bot')
            : []
        if (badges.length) row.reactions = badges
        if (link.client.react && this.writable(link) && reactionTarget(message, thread)) {
          link.messages.set(id, message)
          row.canReact = true
        }
        if (message.time) row.time = message.time
        if (reading.thoughts && message.thought) {
          row.thought = message.thought
          if (message.thoughtSeconds) row.thoughtSeconds = message.thoughtSeconds
        }
      }
      if (isVoiceMemo) row.isVoiceMemo = true
      if (message.sent && !message.delivery) row.historyUntil = message.sent.until
      // Send presentation flags only. Message IDs, authors and turn data stay here.
      if (joinsPrevious(message, previous)) row.joined = true
      if (role === 'assistant' && message.pending && thread.streamId === message.id) row.streaming = true
      previous = message
      if (files?.length) row.files = files.map(grant)
      rows.push(row)
    }
    return rows
    }
    // Classify with source provenance in main, then send display-only members.
    // Never pass gateway IDs, tool arguments or writable cards to the renderer.
    const members = (group: Chunk): Thread['rows'] => group.message ? [group.message]
      : group.source ? [group.source] : group.tools ?? []
    const projection = chunks(thread.rows, true, thread.running ? thread.turn?.id : undefined, { busy: thread.running })
    for (const group of projection.groups) {
      if (group.activity) {
        const children = project(group.activity.flatMap(members))
        if (children.length) rows.push({ key: displayKey(group.id), role: 'assistant', text: '',
          activity: { title: group.title!, rows: children } })
        continue
      }
      const shown = project(members(group))
      const steps = rows.at(-1)?.steps
      // Steps on either side of a hidden row are one run of work.
      if (steps && shown[0]?.steps) steps.push(...shown.shift()!.steps!)
      rows.push(...shown)
    }
    link.downloads = downloads
    const writable = this.writable(link)
    // HQ's own Bots take a message at any time, also while they work or ask something.
    const own = link.client.harness === 'hq'
    const prompt = thread.prompts[0]
    let approval: LinkedView['approval']
    let request: LinkedView['prompt']
    if (prompt && writable && thread.sid && link.client.answer) {
      const review = promptReview(prompt)
      if (!link.review || link.review.frame !== prompt.frame || link.review.review !== review)
        link.review = { ticket: randomUUID(), frame: prompt.frame, review, since: Date.now() }
      // OpenClaw cannot bind a decision to the displayed request. An explicit
      // empty list from either engine must never create new actions.
      const externalApproval = link.client.hermes === false && link.client.harness !== 'hq'
      const choices = (externalApproval ? [] : (prompt.choices ?? ['once', 'deny'])).filter(
        (choice): choice is 'once' | 'deny' => choice === 'once' || choice === 'deny',
      )
      if (prompt.type === 'clarify' && (!prompt.rpc || prompt.questions?.length)) {
        const items = prompt.questions?.map(({ qid, question, choices, multi_select }) => ({
          question,
          choices,
          multi: multi_select,
          locked: Object.hasOwn(prompt.locked ?? {}, qid),
        })) ?? [{ question: prompt.title, choices: prompt.choices, multi: prompt.multi }]
        request = {
          ticket: link.review.ticket,
          type: 'clarify',
          title: prompt.title,
          detail: prompt.detail || prompt.toolExplanation,
          minimized: prompt.minimized,
          items,
        }
      } else if (
        (prompt.type === 'secret' || prompt.type === 'sudo') &&
        prompt.rpc &&
        prompt.frame &&
        link.client.protectedInput &&
        (!['code', 'save'].includes(prompt.protectedKind ?? '') || prompt.vaultHost)
      ) {
        request = {
          ticket: link.review.ticket,
          type: prompt.type,
          title: prompt.title,
          detail: [prompt.site, prompt.detail].filter(Boolean).join(' · '),
          items: [],
        }
      } else if (prompt.type === 'approval' && (choices.length || externalApproval))
        approval = {
          ticket: link.review.ticket,
          title: prompt.title,
          detail: prompt.detail,
          choices,
          ...(prompt.approval && !externalApproval ? { card: prompt.approval } : {}),
        }
    } else link.review = undefined
    const blocked = link.offline
      ? 'Connection lost. Reopen the chat to reconnect.'
      : !writable
        ? 'This chat is read-only.'
        : prompt && !(own && (request || approval))
          ? request
            ? 'Response required.'
            : approval
              ? approval.choices.length
                ? 'Approval required.'
                : 'Respond in OpenClaw.'
              : 'Open the original gateway to review a pending request.'
          : undefined
    const queue =
      link.client.queue && thread.sid
        ? thread.queued.filter(composerMessage).map((row) => {
            const id = row.admission_id
            const fingerprint = JSON.stringify([row.text, row.controls, row.steering, thread.generation])
            let entry = link.queued.get(id)
            if (entry?.fingerprint !== fingerprint) {
              entry = { ticket: randomUUID(), fingerprint }
              link.queued.set(id, entry)
            }
            const plain = writable && !decisionMark(row.text)
            return {
              ticket: entry.ticket,
              text: requestText(row.text) || 'Message',
              edit:
                plain &&
                !!row.controls?.includes('replace') &&
                !thread.rows.some((m) => m.run === id && m.files?.length),
              steer: plain && !thread.held && !thread.interruptedReply && !!row.controls?.includes('steer'),
              cancel: canCancelQueuedMessage(thread, id, !writable),
            }
          })
        : []
    for (const id of link.queued.keys())
      if (!thread.queued.some((q) => q.admission_id === id)) link.queued.delete(id)
    return {
      owner: this.route(link),
      rows,
      ...(request && { prompt: request }),
      ...(own && { hq: true as const, canQueue: writable }),
      ...(link.client.queue &&
        !own &&
        thread.sid && { queue, canQueue: writable && !thread.interruptedReply, held: thread.held }),
      ...(link.client.side &&
        link.client.supportsSide?.() !== false &&
        thread.sid && { canSide: true, side: link.side }),
      ...(reading && {
        ...(link.client.models &&
          link.client.model && {
            model: {
              id: thread.modelOverride?.model || thread.model,
              provider: thread.modelOverride?.provider || thread.provider,
              effort: thread.reasoning,
              fast:
                thread.tier === undefined
                  ? undefined
                  : ['fast', 'priority', 'ultrafast'].includes(thread.tier),
              fullAccess: thread.fullAccess,
            },
          }),
        ...(link.client.commandList && thread.sid && { canCommand: true }),
        ...(link.client.rename && link.selected?.id && writable && { canRename: true }),
      }),
      face: link.face,
      running: thread.running,
      blocked,
      disconnected: link.offline,
      writable,
      approval,
      scope: link.scope,
      session: link.selected && { id: link.selected.id, title: link.selected.title },
      // Avoid re-sending the whole directory with every streamed reply.
      ...(listing && {
        sessions: link.history?.items.map(
          ({ cursor: _, unread: _unread, attention: _attention, ...item }) => item,
        ),
        more: !!link.history?.next,
      }),
      ...(link.client.transcribe && { canTranscribe: true }),
      ...(reading && thread.next && link.client.history && { earlier: true }),
      attachments: link.files.map(({ id, name, memo }) => ({
        id,
        name,
        ...(memo && { memo: true }),
        ...this.travel(link, id),
      })),
    }
  }

  private travel(link: Link, id: string) {
    const now = link.travelling.get(id)
    return (
      now &&
      (now.state === 'waiting' || now.state === 'uploading') && {
        upload: now.state as 'waiting' | 'uploading',
        percent: now.percent,
      }
    )
  }
  private sendAhead(link: Link) {
    if (!link.client.ahead || this.link !== link || this.readOnly(link.id)) return
    const files = [...new Set([...link.files, ...[...link.fileDrafts.values()].flat()])]
    const ids = JSON.stringify(files.map((file) => file.id))
    if (ids === (link.travelled ?? '[]')) return
    link.travelled = ids
    link.client.ahead(link.profile, files)
  }

  private async page(link: Link, previous?: LinkedHistory, cursor = previous?.next, check?: () => void) {
    if (!link.client.sessions) throw Error('This gateway cannot list chats.')
    const result = await link.client.sessions(link.profile, cursor, check)
    check?.()
    if (this.link !== link || link.offline) throw Error(changed)
    return historyPage(result, link.profile, link.main, previous, cursor)
  }

  private async owns(link: Link, selected: Listed) {
    if (!selected.id) return !!selected.created
    if (selected.id === link.unlisted) return true
    const first = await this.page(link)
    // A new reply can move an older chat to the front. Otherwise recheck
    // the actual source page that offered it, never a renderer-supplied cursor.
    if (first.items.some((item) => item.id === selected.id)) return true
    if (!selected.cursor || !first.next) return false
    const page = await this.page(link, first, selected.cursor)
    return page.items.some((item) => item.id === selected.id)
  }

  private async bot(link: Link) {
    const roster = await link.client.roster()
    const bot = roster.find((b) => b.id === link.profile && !b.hidden && !b.members)
    if (this.link !== link || link.offline) throw Error(changed)
    if (!bot) {
      this.disconnect()
      throw Error(changed)
    }
    link.readOnly = roster.some((b) => b.gatewayReadOnly)
    return bot
  }

  private async verify(link: Link, selected = link.selected) {
    const bot = await this.bot(link)
    const valid = selected
      ? await this.owns(link, selected)
      : (await link.client.mainSession(bot)) === link.thread?.sid
    if (this.link !== link || link.offline) throw Error(changed)
    if (!valid) {
      if (selected === link.selected) this.disconnect()
      throw Error(changed)
    }
  }

  // Looking at a file or a step changes nothing, so it never waits for a send.
  private async look(
    link: Link,
    q: Extract<LinkedRequest, { action: 'viewFile' | 'output' | 'models' | 'commands' }>,
  ): Promise<LinkedView> {
    const { profile, client } = link
    const sid = link.thread!.sid
    const check = () => {
      if (!this.current(link) || link.offline || link.scope !== q.scope || link.thread?.sid !== sid)
        throw Error(changed)
    }
    check()
    let read: LinkedView['read']
    if (q.action === 'viewFile') {
      const file = link.downloads.get(q.file)
      if (!file || !client.view || !sid) throw Error('Open the attachment again.')
      read = { file: await client.view(profile, sid, file, check) }
    } else if (q.action === 'models') {
      if (!client.models) throw Error('This gateway cannot change this chat’s model.')
      const [options, controls] = await Promise.all([
        client.models(profile, sid || undefined),
        sid && client.controls ? client.controls({ profile, sid }).catch(() => ({})) : {},
      ])
      read = { models: linkedModels(options, controls) }
    } else if (q.action === 'commands') {
      if (!client.commandList || !sid) throw Error('Send the first message before using commands.')
      read = { commands: await client.commandList(profile, sid) }
    } else {
      const step = link.steps.get(q.step)
      const offset = q.offset ?? 0
      if (!step || !Number.isSafeInteger(offset) || offset < 0) throw Error('Open this step again.')
      if (step.outputToken) {
        if (!client.output) throw Error('Only a preview was recorded. The full output is unavailable.')
        read = { output: await client.output({ token: step.outputToken, offset, full: q.full === true }) }
      } else {
        const text = step.result ?? ''
        read = { output: q.full === true ? { text, offset: 0 } : localPage(text, offset) }
      }
    }
    check()
    return { ...this.state(link), read }
  }

  // Read the chat again, find the exact card that was on screen, and let the
  // same rules as an ordinary answer decide whether it can still be sent.
  private async reviewed(link: Link, ref: CardRef | undefined) {
    const { sid } = link.thread!
    if (!ref || !sid || link.client.hermes !== true)
      throw Error('Reopen this conversation and review the card.')
    const chat = await link.client.open({ profile: link.profile, ...(link.selected ? { sid } : {}) })
    if (this.link !== link || link.offline) throw Error(changed)
    checkChat(chat, link.profile)
    if (chat.sid !== sid) throw Error(changed)
    this.renew(link, chat)
    if (!this.writable(link) || chat.prompts.length || chat.held)
      throw Error('The conversation changed. Refresh before answering.')
    return { sid, chat, ...(await reviewedCard(chat.rows, ref)) }
  }

  /** A setting or command for a chat that has no messages yet starts that chat, as on iPhone. */
  private async started(link: Link) {
    const thread = link.thread!
    if (thread.sid) return
    if (!link.client.start) throw Error('Send the first message before changing this chat.')
    const { profile } = link
    const fresh = !!link.selected
    const made = await link.client.start({
      profile,
      id: (link.startId ??= randomUUID()),
      ...(fresh && { fresh }),
    })
    if (this.link !== link || link.offline || link.thread !== thread || !made.sid) throw Error(changed)
    link.startId = undefined
    link.thread = { ...thread, sid: made.sid, revision: made.revision, generation: made.generation }
    if (fresh) {
      link.selected = { ...link.selected!, id: made.sid }
      link.unlisted = made.sid
    } else link.main = made.sid
  }

  /** A fresh read of the chat keeps a model that still waits for the next message. */
  private renew(link: Link, chat: Chat) {
    const { modelOverride } = link.thread!
    link.thread = {
      ...emptyThread(link.profile),
      ...chat,
      rows: mergeSentHistory(link.thread!, chat, link.token),
      ...(modelOverride && { modelOverride }),
    }
  }
  /** The next change must name the chat as this one left it. */
  private async reread(link: Link, sid: string) {
    const chat = await link.client.open({ profile: link.profile, sid })
    if (this.link !== link || link.offline || link.thread?.sid !== sid || chat.sid !== sid)
      throw Error(changed)
    checkChat(chat, link.profile)
    this.renew(link, chat)
  }

  private async setting(link: Link, change: LinkedSetting): Promise<NonNullable<LinkedView['read']>> {
    const { client, profile } = link
    const live = link.thread!
    const sid = live.sid!
    const target = {
      profile,
      sid,
      generation: live.generation,
      revision: live.revision ?? 0,
      ...(settingWaits(live) && { waiting: true }),
    }
    const patch = (next: Partial<Thread>) => {
      if (this.link !== link || link.thread?.sid !== sid) throw Error(changed)
      link.thread = { ...link.thread, ...next }
    }
    const refused = 'This gateway cannot change that setting.'
    if (change.kind === 'effort') {
      if (!client.effort || typeof change.effort !== 'string') throw Error(refused)
      const { status } = await client.effort({
        profile,
        sid,
        action: 'reasoning',
        effort: change.effort,
        ...(target.waiting && { waiting: true }),
      })
      if (['failed', 'error', 'rejected'].includes(status))
        throw Error('The gateway could not apply this reasoning effort.')
      if (!target.waiting) await this.reread(link, sid)
      const { modelOverride } = link.thread!
      patch({
        reasoning: change.effort || undefined,
        ...(modelOverride && { modelOverride: { ...modelOverride, reasoning: change.effort || undefined } }),
      })
      return { deferred: !!target.waiting }
    }
    if (!client.model) throw Error(refused)
    if (change.kind === 'model') {
      // Build the whole request here. The window only names a model.
      const { model, provider, effort, confirm } = change
      const result = record(
        await client.model({ ...target, action: 'model', model, provider, effort, confirm }),
      )
      if (typeof result.warning === 'string' && result.warning)
        return {
          warning: { text: result.warning, ...(typeof result.token === 'string' && { token: result.token }) },
        }
      if (!target.waiting) await this.reread(link, sid)
      // An older gateway that refuses one while it works gets it with the next message.
      patch(
        result.carry === true
          ? { modelOverride: { model, provider, ...(effort && { reasoning: effort }) } }
          : { modelOverride: undefined, model, provider, ...(effort && { reasoning: effort }) },
      )
      return { deferred: result.deferred === true }
    }
    if (client.hermes !== true || !client.controls) throw Error(refused)
    if (change.kind === 'fast') {
      const now = await client.controls({ profile, sid })
      if (!now.canFast || now.fast === undefined) throw Error('Fast is unavailable for this model.')
      if (now.fast !== change.on)
        await client.model({ ...target, action: 'fast', expected: now.fast, on: change.on === true })
      patch({ tier: change.on === true ? 'priority' : 'normal' })
    } else if (change.kind === 'access') {
      await client.model({
        ...target,
        action: 'access',
        expected: change.expected === true,
        on: change.on === true,
        reviewed: change.reviewed === true,
      })
      patch({ fullAccess: change.on === true })
    } else if (change.kind === 'approvals') {
      await client.model({
        ...target,
        action: 'approvals',
        expected: change.expected,
        mode: change.mode,
        reviewed: change.reviewed === true,
      })
      patch({ approvalMode: change.mode })
    } else throw Error(changed)
    return { deferred: false }
  }

  /** Commands this window answers itself come back by name. Everything else runs in the linked chat or is refused. */
  private async command(link: Link, text: string, reviewed: boolean): Promise<LinkedReply> {
    const { client, profile } = link
    const sid = link.thread!.sid
    const parsed = text.length <= 32000 ? commandInput(text) : undefined
    if (!parsed || !sid || !client.commandList) throw Error('Choose a command from this Bot’s list.')
    const list = await client.commandList(profile, sid)
    if (this.link !== link || link.thread?.sid !== sid) throw Error(changed)
    const elsewhere = 'Open this Bot’s own gateway to use this command.'
    if (!list.hermes) {
      const name = parsed.word.slice(1)
      const local =
        ({ clear: 'new', reset: 'new', commands: 'help', side: 'btw' } as Record<string, string>)[name] ??
        name
      if (['new', 'model', 'stop', 'help', 'btw'].includes(local))
        return { kind: 'local', name: local, arg: parsed.arg }
      return { kind: 'message', command: text, token: '' }
    }
    const match = resolveCommand(list.hermes, parsed.word)
    const refusal = commandRefusal(list.hermes, match, parsed.arg)
    if (refusal) throw Error(refusal)
    if (match.kind === 'skill' || match.kind === 'prompt')
      return { kind: 'message', command: text, token: '' }
    if (
      ['new', 'resume', 'title', 'model', 'help', 'save', 'queue', 'yolo', 'approvals'].includes(match.name)
    )
      return { kind: 'local', name: match.name, arg: parsed.arg }
    if (match.name === 'branch' || !client.command) throw Error(elsewhere)
    // The command is checked against the chat as it is now, not as it was when this window opened it.
    const chat = await client.open({ profile, sid })
    if (this.link !== link || link.offline || chat.sid !== sid) throw Error(changed)
    checkChat(chat, profile)
    this.renew(link, chat)
    if (match.name === 'undo' || match.name === 'retry')
      return this.rewind(link, match.name, text, Number(parsed.arg || 1), reviewed)
    if (match.name === 'compress') return this.compress(link, text, parsed.arg, reviewed)
    try {
      return await client.command({
        profile,
        sid,
        command: text,
        name: match.name,
        reviewed,
        generation: chat.generation,
        revision: chat.revision ?? 0,
      })
    } catch (error) {
      if (!reviewed && String(error).includes('Review this command first.')) return { kind: 'review' }
      throw error
    }
  }

  /** The step a person reviewed must still be the one that runs. */
  private planned(link: Link, command: string, row?: number) {
    const { plan, thread } = link
    link.plan = undefined
    if (
      !plan ||
      plan.command !== command ||
      plan.sid !== thread!.sid ||
      plan.row !== row ||
      plan.revision !== thread!.revision ||
      plan.generation !== thread!.generation
    )
      throw Error('The conversation changed. Refresh and review it before trying again.')
  }

  private async rewind(
    link: Link,
    name: 'undo' | 'retry',
    command: string,
    count: number,
    reviewed: boolean,
  ): Promise<LinkedReply> {
    const { client, profile } = link
    let thread = link.thread!
    const sid = thread.sid!
    if (!client.rewind) throw Error('Open this Bot’s own gateway to use this command.')
    const here = () => this.current(link) && !link.offline && link.thread?.sid === sid
    if (thread.next && client.history) {
      // A turn is counted over the whole chat, not over the part that is loaded.
      const { rows, next, revision } = thread
      const all = await wholeChat(
        { rows, next },
        (cursor) => client.history!({ profile, sid, cursor }),
        () => here() && link.thread!.revision === revision,
      )
      thread = { ...link.thread!, rows: all, next: undefined }
    }
    if (!here()) throw Error(changed)
    const reason = turnBlocker(thread)
    if (reason) throw Error(reason)
    const turn = slashTurn(thread, count)
    if (!turn)
      throw Error(
        'There is no saved request to rewind to. Edit an earlier message on this Bot’s own gateway.',
      )
    const words = turn.target.text
    if (!reviewed) {
      link.plan = { command, sid, revision: thread.revision, generation: thread.generation, row: turn.row }
      const shown = words.length > 160 ? words.slice(0, 160) + '…' : words
      return { kind: 'review', plan: { name, text: shown } }
    }
    this.planned(link, command, turn.row)
    const kept = (notice: string): LinkedReply => ({ kind: 'prefill', draft: words, notice })
    let done: Ops['sessionAction'][1]
    try {
      done = await client.rewind({
        action: 'rewind',
        profile,
        sid,
        row: turn.row,
        replay: { count, text: words },
        revision: thread.revision!,
        generation: thread.generation,
      })
    } catch (error) {
      if (here() && !mayHaveArrived(error)) throw error
      return kept('The connection ended during the rewind. Check the chat before sending.')
    }
    // The turn is gone from here on. Whatever happens next, its words come back to the person.
    try {
      await this.reread(link, sid)
    } catch {
      if (here())
        link.thread = {
          ...link.thread!,
          rows: thread.rows.slice(0, turn.start),
          next: undefined,
          revision: undefined,
        }
      return kept('The chat was rewound, but it couldn’t refresh. Review the draft before sending.')
    }
    if (name === 'undo')
      return kept('Rewound the chat. Your message is back in the composer. Files are unchanged.')
    const now = link.thread!
    if (
      now.revision !== done.revision ||
      now.generation !== done.generation ||
      turnBlocker({ ...now, next: undefined })
    )
      return kept('Chat rewound. Review the draft before sending.')
    return { kind: 'resend', draft: words }
  }

  private async compress(
    link: Link,
    command: string,
    focus: string,
    reviewed: boolean,
  ): Promise<LinkedReply> {
    const { client, profile } = link
    const sid = link.thread!.sid!
    if (!client.compress) throw Error('Open this Bot’s own gateway to use this command.')
    const reason = turnBlocker({ ...link.thread!, next: undefined })
    if (reason) throw Error(reason)
    const target = { profile, sid, action: 'compress' as const, focus }
    if (!reviewed) {
      const plan = await client.compress({ ...target, preview: true })
      if (!this.current(link) || link.thread?.sid !== sid) throw Error(changed)
      link.plan = { command, sid, revision: plan.revision, generation: plan.generation }
      return { kind: 'review', plan: { name: 'compress', text: plan.lines.join('\n') } }
    }
    this.planned(link, command)
    const { revision, generation } = link.thread!
    const done = await client.compress({ ...target, preview: false, revision: revision!, generation })
    // The summary is saved even if this window cannot read the chat again.
    await this.reread(link, sid).catch(() => {})
    return { kind: 'output', text: done.notice || 'Hermes completed the compression request.' }
  }

  private async action(
    link: Link,
    q: Exclude<
      LinkedRequest,
      { action: 'send' | 'open' | 'close' | 'card' | 'viewFile' | 'output' | 'models' | 'commands' }
    >,
  ) {
    const thread = link.thread!
    const check = () => {
      if (!this.current(link) || link.offline || link.scope !== q.scope) throw Error(changed)
    }
    const write = () => {
      check()
      if (!this.writable(link)) throw Error('This chat is read-only.')
    }
    const profile = link.profile
    switch (q.action) {
      case 'retryReply': {
        check()
        if (!thread.sid || !link.client.replyRetry) throw Error(changed)
        for (const row of thread.rows)
          if (row.replyCheck) await link.client.replyRetry(profile, thread.sid, row.replyCheck)
        check()
        break
      }
      case 'stop': {
        write()
        if (!thread.sid || !thread.running || !link.client.stop)
          throw Error('There is no running reply to stop.')
        await this.verify(link)
        write()
        await link.client.stop(profile, thread.sid, thread.generation)
        break
      }
      case 'model': {
        write()
        if (!thread.sid || thread.running || thread.prompts.length || !link.client.model)
          throw Error('Reopen the chat to change its model.')
        await this.verify(link)
        write()
        // Construct the complete target here, never spread renderer-owned scope fields.
        const { model, provider, effort } = q.change
        const result = record(
          await link.client.model({
            action: 'model',
            model,
            provider,
            effort,
            profile,
            sid: thread.sid,
            generation: thread.generation,
            revision: thread.revision ?? 0,
          }),
        )
        if (result.warning) throw Error('Review this model change in the original gateway.')
        break
      }
      case 'setting': {
        write()
        const { change } = q
        if (!change || typeof change !== 'object') throw Error(changed)
        await this.verify(link)
        write()
        await this.started(link)
        // The chat has its own ID from here on, even when the setting itself is refused.
        this.publish(link.token, this.state(link))
        write()
        const read = await this.setting(link, change)
        check()
        return { ...this.state(link), read }
      }
      case 'command': {
        write()
        if (typeof q.text !== 'string') throw Error(changed)
        await this.verify(link)
        write()
        const reply = await this.command(link, q.text.trim(), q.reviewed === true)
        // The words of a turn that is already gone reach the person even if the connection went with it.
        if (this.link !== link || (reply.kind !== 'prefill' && reply.kind !== 'resend')) check()
        return { ...this.state(link), read: { reply } }
      }
      case 'react': {
        write()
        const message = link.messages.get(q.row)
        const place = message && reactionTarget(message, thread)
        if (!thread.sid || !place || !link.client.react) throw Error('Refresh this chat before reacting.')
        if (q.emoji !== null && !tapbacks.some(([emoji]) => emoji === q.emoji)) throw Error(changed)
        const { sid } = thread
        let result: Record<string, unknown>
        try {
          result = record(
            await link.client.react(profile, { session_id: sid, emoji: q.emoji, author: 'user', ...place }),
          )
        } catch (error) {
          if (!/-32601|method not found|unknown method|no such method/i.test(String(error))) throw error
          link.thread!.reactionsMissing = true
          throw Error('This gateway doesn’t support reactions.')
        }
        check()
        if (!Array.isArray(result.reactions)) throw Error('The Bot could not confirm that reaction.')
        const reactions = reactionList(result.reactions)
        const live = link.thread!
        if (live.sid !== sid) throw Error(changed)
        const row = Number(result.row_id)
        link.thread = {
          ...live,
          rows: live.rows.map((m) =>
            m.id !== message.id
              ? m
              : {
                  ...m,
                  reactions,
                  reaction: reactions?.find((r) => r.author === 'user')?.emoji,
                  ...(Number.isSafeInteger(row) && row > 0 && { reactionRow: row }),
                },
          ),
        }
        break
      }
      case 'rename': {
        write()
        const { selected } = link
        if (!selected?.id || !thread.sid || !link.client.rename || typeof q.title !== 'string')
          throw Error('Open the chat before renaming it.')
        await this.verify(link)
        write()
        const title = await link.client.rename({ profile, sid: thread.sid, title: q.title })
        check()
        link.selected = { ...selected, title }
        link.thread = { ...link.thread!, title }
        if (link.history)
          link.history.items = link.history.items.map((item) =>
            item.id === selected.id ? { ...item, title } : item,
          )
        break
      }
      case 'attach': {
        write()
        if (
          !link.client.adopt ||
          !Array.isArray(q.files) ||
          !q.files.length ||
          q.files.some((id) => typeof id !== 'string')
        )
          throw Error(changed)
        if (link.files.length + q.files.length > maxChatFiles) throw Error(chatFileLimitMessage)
        const files = await link.client.adopt(q.files)
        write()
        if (link.files.length + files.length > maxChatFiles) throw Error(chatFileLimitMessage)
        link.files.push(...files)
        break
      }
      case 'read': {
        await this.verify(link)
        check()
        const chat = await link.client.open({ profile, ...(thread.sid ? { sid: thread.sid } : {}) })
        check()
        checkChat(chat, profile)
        if (chat.sid !== thread.sid) throw Error(changed)
        this.renew(link, chat)
        break
      }
      case 'earlier': {
        if (!thread.sid || !thread.next || !link.client.history) break
        const page = await link.client.history({ profile, sid: thread.sid, cursor: thread.next })
        check()
        const live = link.thread!
        if (page.reset || live.sid !== thread.sid || live.next !== thread.next)
          throw Error('The conversation changed. Reopen it to load earlier messages.')
        const known = new Set(live.rows.map((row) => row.id))
        link.thread = {
          ...live,
          rows: [...page.rows.filter((row) => !known.has(row.id)), ...live.rows],
          next: page.next,
        }
        break
      }
      case 'transcript': {
        if (!thread.sid || !Object.hasOwn(transcriptFormats, q.format)) throw Error(changed)
        const { sid } = thread
        const rows = await wholeChat(
          { rows: thread.rows, next: thread.next },
          (cursor) => {
            if (!link.client.history) throw Error('Could not load the entire chat. Nothing was exported.')
            return link.client.history({ profile, sid, cursor })
          },
          () => this.current(link) && !link.offline && link.scope === q.scope && link.thread?.sid === sid,
        )
        check()
        const name = this.member(link)?.name || 'Conversation'
        return {
          ...this.state(link),
          read: {
            transcript: transcript(
              rows,
              name,
              { format: q.format, redact: q.redact === true },
              q.plain === true,
            ),
          },
        }
      }
      case 'checkout': {
        write()
        const ref = link.cards.get(q.card)
        const { chat, card, later } = await this.reviewed(link, ref)
        write()
        if (!link.client.openApproval) throw Error('Reopen the original order.')
        await link.client.openApproval(checkoutURL({ chat, card, later }, ref!.token))
        break
      }
      case 'sessions': {
        if (q.more && !link.history?.next) break
        await this.bot(link)
        let page = q.more ? link.history : undefined
        const prior = page?.items.length ?? 0
        // Filtered pages can contain zero conversations. Search can read
        // ahead, but keep a manual continuation for very long histories.
        for (let i = 0; i < 10; i++) {
          page = await this.page(link, page)
          if (!page.next || (!q.search && page.items.length > prior)) break
        }
        check()
        link.history = page
        break
      }
      case 'select': {
        const previous = JSON.stringify([!!link.selected, thread.sid])
        const selected = q.fresh
          ? { id: '', title: 'New chat', created: true }
          : link.history?.items.find((item) => item.id === q.session)
        if (q.session !== undefined && (!selected || q.fresh)) throw Error(changed)
        if (q.fresh) write()
        if (selected) await this.verify(link, selected)
        else await this.bot(link)
        check()
        if (q.fresh) write()
        link.awaitingReceipt = true
        try {
          const chat = q.fresh
            ? emptyThread(profile)
            : await link.client.open(selected ? { profile, sid: selected.id } : { profile })
          check()
          checkChat(chat, profile)
          if (selected && !q.fresh && chat.sid !== selected.id) throw Error(changed)
          link.directory = false
          // File grants live only on this isolated client, scoped by the
          // actual conversation even if the gateway replaces its main chat.
          if (link.files.length) {
            link.fileDrafts.delete(previous)
            link.fileDrafts.set(previous, link.files)
            while (link.fileDrafts.size > MAX_FILE_DRAFTS) {
              const oldest = link.fileDrafts.keys().next().value
              if (oldest === undefined) break
              const evicted = link.fileDrafts.get(oldest)
              link.fileDrafts.delete(oldest)
              if (evicted) for (const f of evicted) this.releaseMemo(link, f.id)
            }
          }
          const current = JSON.stringify([!!selected, chat.sid])
          link.files = link.fileDrafts.get(current) ?? []
          link.fileDrafts.delete(current)
          link.presentation?.clear()
          link.readingCtx = undefined
          this.pruneTravelling(link)
          if (!selected) link.main = chat.sid
          link.thread = { ...emptyThread(profile), ...chat }
          link.queued.clear()
          link.side = undefined
          link.scope = randomUUID()
          link.selected = selected
          link.review = undefined
          link.downloads.clear()
        } finally {
          this.replay(link)
        }
        break
      }
      case 'unsent': {
        const files = link.unsent?.get(q.id) ?? []
        if (q.edit) {
          write()
          if (link.files.length + files.length > maxChatFiles) throw Error(chatFileLimitMessage)
          if (files.some((file) => file.memo) && link.files.some((file) => file.memo))
            throw Error('Send one voice memo at a time.')
          link.files = [...files, ...link.files]
        } else for (const file of files) if (file.memo) this.releaseMemo(link, file.id)
        link.unsent?.delete(q.id)
        break
      }
      case 'remove':
        if (link.files.some((file) => file.id === q.file)) this.releaseMemo(link, q.file)
        link.files = link.files.filter((file) => file.id !== q.file)
        break
      case 'memo': {
        const checkDraft = () => {
          write()
          if (link.thread!.prompts.length) throw Error('Review the pending request first.')
          if (link.files.length >= maxChatFiles) throw Error(chatFileLimitMessage)
          if (link.files.some((file) => file.memo)) throw Error('Send one voice memo at a time.')
        }
        checkDraft()
        if (!link.client.memo) throw Error('Voice memos are unavailable on this gateway.')
        const metadata = memoMeta(q.data, q.wave, q.typedTranscript ?? missingWords)
        await this.verify(link)
        if (!this.writable(link)) this.publish(link.token, this.state(link))
        checkDraft()
        if (q.transcribe === true && q.typedTranscript === undefined && link.client.transcribe) {
          try {
            metadata.transcript = memoWords(await link.client.transcribe(profile, q.data)) || noSpeech
          } catch {
            metadata.transcript = missingWords
          }
          checkDraft()
          await this.verify(link)
          checkDraft()
        }
        const { file, release } = await link.client.memo(q.data, metadata)
        try {
          checkDraft()
          link.memos.set(file.id, release)
          link.files.push(file)
        } catch (error) {
          release()
          throw error
        }
        break
      }
      case 'pick': {
        write()
        if (!link.client.pick || link.files.length >= maxChatFiles) throw Error(chatFileLimitMessage)
        const files = await link.client.pick(maxChatFiles - link.files.length)
        write()
        if (link.files.length + files.length > maxChatFiles) throw Error(chatFileLimitMessage)
        link.files.push(...files)
        break
      }
      case 'saveFile': {
        const file = link.downloads.get(q.file)
        if (!file || !link.client.save || !thread.sid) throw Error('Open the attachment again.')
        await link.client.save(profile, thread.sid, file, check)
        break
      }
      case 'side': {
        if (!thread.sid || !link.client.side || link.client.supportsSide?.() === false) throw Error(changed)
        const action = q.request.action
        if (!['history', 'ask', 'retry', 'clear'].includes(action)) throw Error(changed)
        await this.verify(link)
        if (action !== 'history') write()
        else check()
        const result = await link.client.side({ ...q.request, profile, sid: thread.sid })
        check()
        link.side = result
        break
      }
      case 'queue': {
        write()
        if (!thread.sid || !link.client.queue) throw Error(changed)
        await this.verify(link)
        write()
        const view = this.state(link)
        const shown = view.queue?.find((row) => row.ticket === q.ticket)
        const found = [...link.queued].find(([, entry]) => entry.ticket === q.ticket)
        if (!shown || !found) throw Error(changed)
        const [id, entry] = found
        const original = link.thread!.queued.find((row) => row.admission_id === id)!
        const params = { session_id: thread.sid, admission_id: id }
        if (q.operation === 'resume' && view.held && !link.thread!.interruptedReply) {
          await link.client.queue(profile, 'resume', { session_id: thread.sid })
          check()
          link.thread!.held = false
          break
        }
        const text = typeof q.text === 'string' ? q.text.trim() : ''
        if (q.operation === 'replace' && shown.edit && text && text.length <= 100000) {
          if (entry.edit?.text !== text) entry.edit = { id: randomUUID(), text }
          const receipt = record(
            await link.client.queue(profile, 'replace', { ...params, text, submission_id: entry.edit.id }),
          )
          check()
          if (
            !['queued', 'started', 'terminal'].includes(String(receipt.status)) ||
            typeof receipt.admission_id !== 'string' ||
            !receipt.admission_id ||
            record(receipt.ref).session_id !== thread.sid
          )
            throw Error('Couldn’t confirm the edit. Check the queue.')
          const live = link.thread!
          if (!live.queued.some((row) => row.admission_id === id)) break
          live.queued = live.queued.filter((row) => row.admission_id !== id)
          if (
            receipt.status === 'queued' &&
            !live.queued.some((row) => row.admission_id === receipt.admission_id)
          )
            live.queued.push({
              ...original,
              text,
              admission_id: receipt.admission_id,
              input_id: entry.edit.id,
            })
          live.rows = live.rows.map((m) =>
            m.run === id
              ? {
                  ...m,
                  text,
                  run: String(receipt.admission_id),
                  delivery: receipt.status === 'queued' ? 'queued' : undefined,
                }
              : m,
          )
          break
        }
        if (q.operation === 'cancel' && shown.cancel) {
          const receipt = record(await link.client.queue(profile, 'cancel', params))
          check()
          if (
            receipt.admission_id !== id ||
            record(receipt.ref).session_id !== thread.sid ||
            receipt.status !== 'terminal' ||
            !['cancelled', 'canceled'].includes(String(receipt.outcome))
          )
            throw Error('Couldn’t confirm cancellation. Check the queue.')
          link.thread = withoutQueuedMessage(link.thread!, id)
        } else if (q.operation === 'steer' && shown.steer) {
          await link.client.queue(profile, 'steer', params)
          check()
          link.thread!.queued = link.thread!.queued.filter((row) => row.admission_id !== id)
          link.thread!.rows = link.thread!.rows.map((m) => (m.run === id ? { ...m, delivery: undefined } : m))
        } else throw Error(changed)
        break
      }
      case 'protected':
      case 'clarify': {
        write()
        const review = link.review
        if (!review || !thread.sid || !link.client.answer || review.ticket !== q.ticket) throw Error(changed)
        const current = () => {
          write()
          const prompt = link.thread!.prompts[0]
          if (
            !prompt ||
            this.state(link).prompt?.ticket !== q.ticket ||
            prompt.frame !== review.frame ||
            promptReview(prompt) !== review.review ||
            (prompt.expiresAt && prompt.expiresAt <= Date.now())
          )
            throw Error(changed)
          return prompt
        }
        await this.verify(link)
        const prompt = current()
        const answer: Ops['answer'][0] = {
          profile,
          sid: thread.sid,
          id: prompt.id,
          type: prompt.type,
          generation: prompt.generation,
          rpc: prompt.rpc,
          frame: prompt.frame,
          review: review.review,
          value: '',
        }
        if (q.action === 'protected') {
          if ((prompt.type !== 'secret' && prompt.type !== 'sudo') || !link.client.protectedInput)
            throw Error(changed)
          const value = q.decline === true ? '' : await link.client.protectedInput(answer)
          if (value === undefined) break
          await this.verify(link)
          current()
          answer.value = value
        } else {
          if (prompt.type !== 'clarify') throw Error(changed)
          if (q.dismiss === true) answer.dismiss = true
          else if (q.explain === true) {
            if (Object.keys(prompt.locked ?? {}).length || q.answers) throw Error(changed)
            if (prompt.questions)
              answer.answers = Object.fromEntries(
                prompt.questions.map(({ qid }, i) => [qid, i === 0 ? explainFirst : null]),
              )
            else answer.value = explainFirst
          } else {
            const values = q.answers
            if (
              !Array.isArray(values) ||
              values.length !== (prompt.questions?.length ?? 1) ||
              values.some((v) => typeof v !== 'string' || v.length > 16000)
            )
              throw Error('Review the answers.')
            if (
              values.some((value, i) => {
                const item = prompt.questions?.[i]
                if (item && Object.hasOwn(prompt.locked ?? {}, item.qid)) return false
                if (!(item?.multi_select ?? prompt.multi)) return !value.trim()
                try {
                  const choices = JSON.parse(value)
                  return (
                    !Array.isArray(choices) ||
                    !choices.length ||
                    choices.some((v) => typeof v !== 'string' || !v.trim())
                  )
                } catch {
                  return true
                }
              })
            )
              throw Error('Answer each question before submitting.')
            if (prompt.questions)
              answer.answers = Object.fromEntries(prompt.questions.map(({ qid }, i) => [qid, values[i]]))
            else answer.value = values[0]
          }
        }
        // A protected response can never become part of an IPC error.
        if (q.action === 'protected') {
          try {
            await link.client.answer(answer)
          } catch {
            throw Error('The gateway could not confirm the response. Review the request again.')
          }
        } else await link.client.answer(answer)
        check()
        link.thread!.prompts = link.thread!.prompts.filter(
          (p) => p.frame !== review.frame || promptReview(p) !== review.review,
        )
        link.review = undefined
        break
      }
      case 'answer': {
        write()
        const prompt = thread.prompts[0]
        const review = link.review
        if (
          !prompt ||
          prompt.type !== 'approval' ||
          !thread.sid ||
          !review ||
          !link.client.answer ||
          q.ticket !== review.ticket ||
          !this.state(link).approval?.choices.includes(q.value) ||
          (q.value === 'once' && Date.now() - review.since < 500)
        )
          throw Error('Review the current request first.')
        const include = jobsToKeep(prompt.approval, q.value, q.include)
        await this.verify(link)
        write()
        const current = link.thread!.prompts[0]
        if (
          !current ||
          current.frame !== review.frame ||
          promptReview(current) !== review.review ||
          (current.expiresAt && current.expiresAt <= Date.now()) ||
          this.state(link).approval?.ticket !== q.ticket
        )
          throw Error('The request changed or expired. Review the current request.')
        await link.client.answer({
          profile,
          sid: thread.sid,
          id: current.id,
          type: 'approval',
          generation: current.generation,
          rpc: current.rpc,
          frame: current.frame,
          review: review.review,
          value: q.value,
          ...(include ? { include } : {}),
        })
        check()
        link.thread!.prompts = link.thread!.prompts.filter(
          (p) => p.frame !== review.frame || promptReview(p) !== review.review,
        )
        link.review = undefined
        break
      }
      default:
        throw Error(changed)
    }
    if (q.action !== 'select') check()
    return this.state(link, q.action === 'sessions')
  }

  private event(link: Link, event: DesktopEvent) {
    if (event.kind === 'draftUpload') {
      if (this.link !== link) return
      if (event.state) {
        link.travelling.delete(event.file)
        link.travelling.set(event.file, { state: event.state, percent: event.percent })
        if (link.travelling.size > MAX_FILE_DRAFTS * 4) this.pruneTravelling(link)
      } else link.travelling.delete(event.file)
      if (link.thread && link.files.some((file) => file.id === event.file)) this.publishSoon(link)
      return
    }
    if (this.link !== link || link.offline || !('profile' in event) || event.profile !== link.profile) return
    if (event.kind !== 'chat' && event.kind !== 'request' && event.kind !== 'connection') return
    if (link.directory && !link.awaitingReceipt && event.kind !== 'connection') return
    if (!link.thread || (link.awaitingReceipt && event.kind !== 'connection')) {
      link.early.push(event)
      return
    }
    if (event.kind === 'connection') {
      if (event.state === 'online') return
      link.offline = true
    } else {
      if (event.sid !== link.thread.sid) return
      if (event.kind === 'chat' && event.type === 'session.replay_gap') link.offline = true
      else
        link.thread =
          event.kind === 'request' ? updateQuestion(link.thread, event.request) : eventIn(link.thread, event)
      // A checked reply of a delivered turn may belong inside a Bot exchange,
      // which only stored history can tell.
      if (event.kind === 'chat' && event.payload.reply_check === 'shown')
        setTimeout(() => void this.recheck(link), 100)
    }
    this.publishSoon(link)
  }
  private publishSoon(link: Link) {
    link.timer ??= setTimeout(() => {
      link.timer = undefined
      if (this.link === link) this.publish(link.token, this.state(link))
    }, 60)
  }

  private async recheck(link: Link) {
    const thread = link.thread
    if (this.link !== link || link.offline || !thread?.sid || link.sending) return
    try {
      const chat = await link.client.open({ profile: link.profile, ...(link.selected ? { sid: thread.sid } : {}) })
      checkChat(chat, link.profile)
      if (this.link !== link || link.offline || link.thread !== thread || chat.sid !== thread.sid) return
      link.thread = { ...emptyThread(link.profile), ...chat, rows: mergeSentHistory(thread, chat, link.token) }
      this.publish(link.token, this.state(link))
    } catch { /* The live reply stays; the next open reads history again. */ }
  }

  async request(q: LinkedRequest): Promise<LinkedView | undefined> {
    const link = this.link
    try {
      return await this.handle(q)
    } catch (error) {
      // A message to one of HQ's own Bots stays in the chat with its files, and the message box is free for the next.
      if (q.action === 'send' && !q.again && ownId(q.id) && link && this.link === link && link.token === q.token &&
          link.client.harness === 'hq') {
        ;(link.unsent ??= new Map()).set(q.id, link.files)
        link.files = []
        this.publish(link.token, this.state(link))
      }
      throw error
    }
  }
  private async handle(q: LinkedRequest): Promise<LinkedView | undefined> {
    if (typeof q.token !== 'string' || !q.token || q.token.length > 128) throw Error(changed)
    if (q.action === 'close') {
      if (this.link?.token === q.token) this.close()
      return
    }
    if (q.action === 'open') {
      const { id, profile, token, session } = q
      const offer = this.offers.get(id)
      const check = () => {
        if (!this.includes(q)) throw Error(changed)
        if (q.offer === undefined && session === undefined) return
        const key = session === undefined ? [id, profile] : [id, profile, session]
        if (
          !offer ||
          offer.ticket !== q.offer ||
          !offer.keys.has(JSON.stringify(key)) ||
          !offer.current() ||
          !!q.directory !== (session === undefined)
        )
          throw Error(changed)
      }
      check()
      this.close()
      const client = this.create(id, (event) => this.event(link, event))
      const link: Link = {
        id,
        profile,
        token,
        client,
        early: [],
        files: [],
        fileDrafts: new Map(),
        travelling: new Map(),
        memos: new Map(),
        downloads: new Map(),
        tickets: new WeakMap(),
        queued: new Map(),
        steps: new Map(),
        messages: new Map(),
        cards: new Map(),
        photos: new WeakMap(),
        ...(q.reading && { reading: { thoughts: q.reading.thoughts === true } }),
      }
      this.link = link
      try {
        const bot = await this.bot(link)
        check()
        // Reuse the source's drawn face, with the photo its list already shows.
        const listed = [...this.choices, ...(this.saved ?? [])]
          .find((s) => s.id === id && s.bots.some((b) => b.profile === profile && b.face?.image))
          ?.bots.find((b) => b.profile === profile)
        link.face = linkedFace({ ...bot, image: listed?.face?.image }, profile)
        if (session !== undefined) {
          link.main = await client.mainSession(bot)
          check()
          if (this.link !== link || link.offline) throw Error(changed)
          // Revalidate against the isolated client's current history. A stale
          // child must never silently open the main conversation.
          let page: LinkedHistory | undefined
          for (let i = 0; i < 10; i++) {
            page = await this.page(link, page, page?.next, check)
            check()
            link.selected = page.items.find((item) => item.id === session)
            if (link.selected || !page.next) break
          }
          if (!link.selected) throw Error(changed)
          const chat = await client.open({ profile, sid: link.selected.id })
          check()
          if (link.offline || chat.sid !== link.selected.id) throw Error(changed)
          checkChat(chat, profile)
          link.scope = randomUUID()
          link.thread = { ...emptyThread(profile), ...chat }
        } else if (q.directory) {
          // Listing from Bots must not attach to a transcript or authorize
          // a send. Only a subsequent explicit selection opens a chat.
          link.directory = true
          link.main = await client.mainSession(bot)
          check()
          link.thread = emptyThread(profile)
        } else {
          const chat = await client.open({ profile })
          checkChat(chat, profile)
          link.main = chat.sid
          link.thread = { ...emptyThread(profile), ...chat }
        }
        if (this.link !== link) throw Error(changed)
        for (const event of link.early.splice(0)) this.event(link, event)
        return this.state(link)
      } catch (error) {
        if (this.link === link) this.close()
        throw error
      }
    }
    const link = this.link
    if (!link?.thread || q.token !== link.token || q.scope !== link.scope || !this.includes(link))
      throw Error(changed)
    link.client.check?.()
    if (link.client.owner && !isDeepStrictEqual(q.owner, this.route(link))) throw Error(changed)
    if (link.directory && q.action !== 'sessions' && q.action !== 'select') throw Error(changed)
    if (q.action === 'viewFile' || q.action === 'output' || q.action === 'models' || q.action === 'commands')
      return this.look(link, q)
    const own = link.client.harness === 'hq'
    // Stop works also while a message is on its way.
    if (own && q.action === 'stop' && link.sending && !link.offline) return this.action(link, q)
    if (link.sending) throw Error('Wait for the reply to finish.')
    if (q.action !== 'send' && q.action !== 'card') {
      if (link.offline) throw Error(changed)
      link.sending = true
      try {
        return await this.action(link, q)
      } finally {
        link.sending = false
        this.sendAhead(link)
      }
    }
    const view = this.state(link)
    // An answer carries its own words. It never takes the draft or its files along.
    const answer = q.action === 'card' ? q : undefined
    const ref = answer && link.cards.get(answer.card)
    // A card's words are ready-made, so they could be taken as the answer to an open question.
    if (own && answer && link.thread.prompts.length) throw Error('Answer the question first.')
    if (answer && (!ref || typeof answer.entry !== 'string' || answer.entry.length > 256000))
      throw Error('Reopen this conversation and review the card.')
    const queuing = q.action === 'send' && !own ? q.queued === true : view.running
    if (view.blocked || view.running !== queuing || (queuing && !view.canQueue) || link.sending)
      throw Error(view.blocked || 'Wait for the reply to finish.')
    // A stale text send must never carry a newly staged recording. Likewise a
    // delayed memo send cannot silently fall back to sending just its caption.
    const kept = own && q.action === 'send' && q.again ? link.unsent?.get(q.id ?? '') ?? [] : undefined
    const staged = kept ?? link.files
    const memo = answer ? undefined : staged.find((file) => file.memo)
    if (q.action === 'send' && q.memoId !== memo?.id)
      throw Error('Review the voice memo in this chat before sending.')
    if (
      q.action === 'send' &&
      (typeof q.text !== 'string' || (!q.text.trim() && !staged.length) || q.text.length > 100000)
    )
      throw Error('Check your message.')
    // The window's own name for the message keeps its bubble in place once it is saved. Trying again keeps it too, so
    // HQ knows a message it already has.
    const named = own && q.action === 'send' && ownId(q.id) ? q.id : undefined
    if (named && link.thread.rows.some((row) => row.role === 'user' && row.run === named)) {
      link.unsent?.delete(named)
      return view
    }
    link.sending = true
    let id: string = named ?? randomUUID()
    let text = q.action === 'send' ? q.text.trim() : ''
    let settle: (() => void) | undefined
    let committed = false
    try {
      await this.verify(link)
      const checked = this.state(link)
      if (checked.blocked || (!own && checked.running !== queuing) || (queuing && !checked.canQueue)) {
        this.publish(link.token, checked)
        throw Error(checked.blocked || 'Wait for the reply to finish.')
      }
      if (answer) {
        link.awaitingReceipt = true
        const reviewed = await this.reviewed(link, ref)
        const { profile } = link
        const previous = answer.previous === undefined ? undefined : ref!.tokens[answer.previous]
        const decision = await cardDecision(
          {
            profile,
            sid: reviewed.sid,
            source: ref!.source,
            token: ref!.token,
            action: answer.choice,
            entry: answer.entry,
            previous,
          },
          reviewed,
        )
        const latest = this.state(link)
        if (this.link !== link || latest.blocked || (!own && latest.running !== queuing) || link.scope !== q.scope)
          throw Error(changed)
        // The same answer keeps its id, so trying it again is safe. A different
        // one could contradict an answer that arrived without a receipt.
        const now = Date.now()
        this.pruneUnsure(now)
        const sent = JSON.stringify([link.id, reviewed.sid, ref!.source])
        const existingUnsure = this.unsure.get(sent)
        if ((existingUnsure?.id ?? decision.id) !== decision.id)
          throw Error('A previous answer has unconfirmed delivery. Check the original chat first.')
        this.unsure.delete(sent)
        this.unsure.set(sent, { id: decision.id, at: now })
        this.pruneUnsure(now)
        settle = () => this.unsure.delete(sent)
        ;({ text, id } = decision)
      }
      // A fast gateway can stream the entire answer before acknowledging
      // the submission. Apply those frames after installing its user row.
      link.awaitingReceipt = true
      const files = answer ? [] : staged
      const fresh = !!link.selected && !link.selected.id
      link.upload = new AbortController()
      const receipt = await link.client.send(
        {
          profile: link.profile,
          sid: link.thread.sid,
          text,
          files,
          id,
          ...(queuing || own ? { queued: true } : {}),
          ...(fresh ? { fresh: true } : {}),
          ...(q.action === 'send' && q.command === true && link.client.hermes === true && !files.length
            ? {
                command: true,
                ...(typeof q.commandToken === 'string' && q.commandToken && { commandToken: q.commandToken }),
              }
            : {}),
          ...(!answer && link.thread.modelOverride ? { model: link.thread.modelOverride } : {}),
        },
        (sid) => {
          if (link.thread && !link.thread.sid) {
            link.thread.sid = sid
            if (fresh && link.selected) {
              link.selected = { ...link.selected, id: sid }
              if (this.link === link) this.publish(link.token, this.state(link))
            } else link.main = sid
          }
        },
        {
          signal: link.upload.signal,
          commit: () => {
            const interrupted = link.early.some(
              (event) =>
                (event.kind === 'request' ||
                  (event.kind === 'chat' &&
                    ['session.replay_gap', 'approval.request', 'clarify.request', 'message.start'].includes(
                      event.type,
                    ))) &&
                event.sid === link.thread?.sid,
            )
            if (
              this.link !== link ||
              !this.writable(link) ||
              link.offline ||
              (!own && (!!link.thread?.prompts.length || interrupted))
            )
              throw Error(changed)
            committed = true
          },
        },
      )
      if (
        this.link !== link ||
        !['started', 'queued', 'terminal', ...(own ? ['steered', 'scheduled'] : [])].includes(receipt.status) ||
        !receipt.run ||
        !receipt.sid ||
        (link.thread.sid && receipt.sid !== link.thread.sid)
      ) {
        link.offline = true
        if (this.link === link) this.publish(link.token, this.state(link))
        throw Error(unconfirmedDelivery)
      }
      settle?.()
      link.unlisted = undefined
      if (kept) link.unsent?.delete(id)
      else if (!answer) link.files = []
      if (memo) this.releaseMemo(link, memo.id)
      if (fresh && link.selected) link.selected = { ...link.selected, id: receipt.sid }
      const terminal = receipt.status === 'terminal'
      const finished = () =>
        link.early.some(
          (event) =>
            event.kind === 'chat' &&
            event.sid === receipt.sid &&
            (!event.run || event.run === receipt.run) &&
            (event.type === 'message.complete' || event.type === 'error'),
        )
      link.thread = {
        ...link.thread,
        sid: receipt.sid,
        running: !terminal || (queuing && link.thread.running),
        ...(receipt.status === 'queued' && !own && {
          queued: [
            ...link.thread.queued,
            {
              admission_id: receipt.run,
              status: 'queued' as const,
              text,
              input_id: id,
              ref: { session_id: receipt.sid, profile_id: link.profile },
              sequence: 0,
              authority_epoch: 0,
              outcome: null,
              execution_generation: receipt.generation ?? link.thread.generation,
            },
          ],
        }),
        generation: Math.max(link.thread.generation, receipt.generation ?? 0),
        rows: [
          ...link.thread.rows,
          {
            id,
            role: 'user',
            text: answer ? cardReceipt(text) : text,
            ...(answer && { decision: decisionMark(text) }),
            ...(files.length ? { files } : {}),
            run: own ? id : receipt.run,
            ...(own && receipt.status !== 'started' && !terminal && { waiting: true }),
            ...(link.client.hermes && { sent: sentHistory({ ...link.thread, sid: receipt.sid,
              generation: Math.max(link.thread.generation, receipt.generation ?? 0) }, link.token) }),
            ...(receipt.status === 'queued' && !own && { delivery: 'queued' as const }),
            time: Date.now(),
          },
        ],
      }
      if (terminal && !finished() && !link.offline) {
        try {
          const beforeHistory = link.early.length
          const chat = await link.client.open({
            profile: link.profile,
            ...(link.selected ? { sid: receipt.sid } : {}),
          })
          checkChat(chat, link.profile)
          if (chat.sid !== receipt.sid) throw Error(changed)
          if (!finished()) {
            // This snapshot supersedes progress from before the terminal
            // receipt. Keep frames that arrived during the read itself.
            link.early.splice(0, beforeHistory)
            link.thread = { ...emptyThread(link.profile), ...chat,
              rows: mergeSentHistory(link.thread!, chat, link.token) }
          }
        } catch {
          // The send succeeded. Reconnect to check history without resending.
          link.offline = true
        }
      }
      if (this.link !== link) throw Error(unconfirmedDelivery)
      this.replay(link)
      return this.state(link)
    } catch (error) {
      // Nothing left this Mac, or the gateway refused it: another answer is
      // safe. A lost transport may have delivered it, so the hold stays.
      if (!committed || !mayHaveArrived(error)) settle?.()
      throw error
    } finally {
      link.upload = undefined
      if (link.awaitingReceipt) this.replay(link)
      link.sending = false
      this.sendAhead(link)
    }
  }

  private releaseMemo(link: Link, id: string) {
    link.memos.get(id)?.()
    link.memos.delete(id)
  }

  private replay(link: Link) {
    link.awaitingReceipt = false
    for (const event of link.early.splice(0)) this.event(link, event)
  }

  hasOpen() { return !!this.link }

  viewing(q: import('../src/shared/types').Viewing): import('./ownedViewing').ViewingOwner {
    const link = this.link
    const claim = q.linked
    const valid = () => {
      try {
        return !!link && this.current(link) && this.writable(link) && !link.directory &&
          !!link.client.hermes && !!link.client.http && !!claim && claim.token === link.token &&
          claim.scope === link.scope && q.profile === link.profile && q.session === this.route(link)?.session &&
          isDeepStrictEqual(claim.owner, this.route(link)) && !!link.thread?.sid && !!link.thread.storedId &&
          !link.thread.subscriptionOnly && !link.thread.loading && !link.thread.error
      } catch { return false }
    }
    if (!link || !valid()) throw Error(changed)
    const identity = link.client.owner!
    const key = link.token + ':' + JSON.stringify([link.scope, q.profile, q.session, identity])
    return {
      key,
      http: request => link.client.http!(request),
      // Withdrawal needs transport authority, not continued selection of this view.
      owner: profile => {
        try { link.client.check?.(); return profile === link.profile ? JSON.stringify(identity) : undefined }
        catch { return undefined }
      },
      current: valid,
      read: async visible => {
        const current = () => valid() && visible()
        if (!current() || !link.client.readMark || !link.thread || link.selected) return
        const through = Math.max(0, ...link.thread.rows.map(row => row.time ?? 0))
        const stamp = JSON.stringify([q.session, through])
        if (!through || link.readThrough === stamp) return
        await link.client.readMark(q.profile, q.session, through, current)
        if (current()) link.readThrough = stamp
      },
    }
  }

  uses(source: string) {
    return this.link?.id === source
  }

  tracks(source: string) {
    return this.saved?.some((s) => s.id === source)
  }

  needsRefresh(source: string, roster: Map<string, GatewayBot>) {
    const saved = this.saved?.find((s) => s.id === source)
    return saved?.bots.some((bot) => {
      const current = roster.get(bot.profile)
      return !current || current.name !== bot.name || !isDeepStrictEqual(current.face, bot.face)
    })
  }

  accessChanged(source: string) {
    const link = this.link
    if (link?.thread && (source === this.owner || source === link.id)) {
      const view = this.state(link)
      if (!view.writable) link.upload?.abort(Error('This chat is read-only.'))
      link.client.aheadLocked?.(this.readOnly(link.id))
      this.sendAhead(link)
      this.publish(link.token, view)
    }
  }

  invalidate(source: string) {
    if (source === this.owner) {
      this.offers.clear()
      this.unsure.clear()
    } else {
      this.offers.delete(source)
      const prefix = JSON.stringify([source]).slice(0, -1) + ','
      for (const key of this.unsure.keys()) if (key.startsWith(prefix)) this.unsure.delete(key)
    }
    this.revision++
    this.reads.delete(source)
    this.choices = this.choices.filter((s) => s.id !== source)
    if (!this.link || (this.link.id !== source && source !== this.owner)) return
    this.disconnect()
  }

  private disconnect() {
    if (!this.link) return
    const { token } = this.link
    this.close()
    this.publish(token, { rows: [], running: false, blocked: changed, disconnected: true })
  }

  close() {
    const link = this.link
    this.link = undefined
    clearTimeout(link?.timer)
    link?.upload?.abort()
    if (link) for (const release of link.memos.values()) release()
    if (link) {
      const finish = () => link.client.close()
      if (this.retireViewing) void this.retireViewing(link.token).then(finish, finish)
      else finish()
    }
  }
}
