import type { GatewaySection } from './gateways'
import { parseHead } from '../hq/heads/head'
import { normalizedColor, record } from './identity'
import { shapes, type Face } from './types'
import type { ApprovalMode, ChatControls } from './modelPreferences'
import type { CommandCatalog, CommandReply } from './hermesCommands'
import type { ClawCommand } from './clawCommands'
import type { ModelOptionProvider } from '../../vendor/hermes/gateway-contract.generated'

type Drawing = Pick<Face, 'shape' | 'color' | 'head' | 'image'>

/** A Bot’s photo as another gateway’s window on this Mac may show it: a small
 * inline picture, never an address to load. */
export function linkedPhoto(value: unknown) {
  return typeof value === 'string' && value.length <= 96_000 &&
    /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined
}

// Only the drawing and the Bot's own photo may follow a link. Rebuild both at the
// boundary, including the nested head, so no asset reference or extra metadata can travel.
export function linkedFace(value: unknown, profile: string): Drawing {
  const face = record(value)
  const image = linkedPhoto(face.image)
  return {
    shape: shapes.find((shape) => shape === face.shape) ?? 'blob',
    color: normalizedColor(face.color, profile),
    head: parseHead(face.head) ?? undefined,
    ...(image ? { image } : {}),
  }
}

// Each window stores only selected identities and local placement. Never
// persist source roster fields such as activity, attention IDs or source pins.
export type LinkedBot = {
  profile: string
  name: string
  face?: Drawing
  individual: boolean
  /** A place in its section when it has one, otherwise among the other linked Bots. */
  order?: number
  pinOrder?: number
  /** One of this window's own Bot sections, by name. */
  section?: string
}
/** `excluded` holds the Bots left out while All Bots is on. */
export type LinkedSource = { id: string; name: string; all: boolean; excluded?: string[]; bots: LinkedBot[] }
export type LinkChange = {
  id: string
  profile?: string
  enabled: boolean
  /** Forget every single link to a gateway whose Bots can't be read. */
  unavailable?: boolean
}
export type LinkedTarget = { id: string; profile: string }
export type LinkedDestination = LinkedTarget & { directory?: boolean; offer?: string; session?: string }
export type LinkedChildren = LinkedTarget & {
  offer: string
  shown: import('./chatPlacement').SidebarChat[]
  more: number
  partial: boolean
}
export type LinkedPlacement = LinkedTarget &
  (
    | { kind: 'pin'; localCount: number; slot?: number }
    | { kind: 'move'; at?: LinkedTarget }
    | { kind: 'section'; section: string; localCount: number; slot?: number }
    | { kind: 'unlink'; all: boolean }
  )
export const unconfirmedDelivery = 'Delivery is unconfirmed. Check the original chat before sending again.'

function validProfile(profile: unknown): profile is string {
  return typeof profile === 'string' && !!profile && profile.length <= 512 && !profile.startsWith('room:')
}

/** Far above any real list, so a damaged number can’t reserve endless places. */
const maxPins = 1000

export function validSection(name: unknown): name is string {
  return typeof name === 'string' && !!name.trim() && name.length <= 60 && !homeless.has(name)
}
/** Built-in groups. Only a section someone named can hold a linked Bot. */
const homeless = new Set(['Unassigned', 'Group chats', 'Hidden Bots', 'All Bots'])
const maxExcluded = 500

export function readLinkedBots(value: unknown): LinkedSource[] {
  if (!Array.isArray(value)) return []
  const sources = new Map<string, LinkedSource>()
  for (const source of value) {
    if (typeof source?.id !== 'string' || typeof source.name !== 'string' || !Array.isArray(source.bots))
      continue
    const bots = new Map<string, LinkedBot>()
    const all = source.all === true
    for (const bot of source.bots.slice(0, 500)) {
      if (!validProfile(bot?.profile) || typeof bot.name !== 'string' || (!all && bot.individual !== true))
        continue
      bots.set(bot.profile, {
        profile: bot.profile,
        name: bot.name,
        individual: bot.individual === true,
        ...(bot.face ? { face: linkedFace(bot.face, bot.profile) } : {}),
        ...(Number.isSafeInteger(bot.order) && bot.order >= 0 ? { order: bot.order } : {}),
        ...(Number.isSafeInteger(bot.pinOrder) && bot.pinOrder >= 0 && bot.pinOrder < maxPins
          ? { pinOrder: bot.pinOrder }
          : {}),
        ...(validSection(bot.section) ? { section: bot.section } : {}),
      })
    }
    const excluded = all && Array.isArray(source.excluded)
      ? [...new Set<string>(source.excluded.filter(validProfile))].slice(0, maxExcluded) : []
    for (const profile of excluded) bots.delete(profile)
    if (all || bots.size)
      sources.set(source.id, {
        id: source.id, name: source.name, all, ...(excluded.length ? { excluded } : {}), bots: [...bots.values()],
      })
  }
  return [...sources.values()]
}

export function linkChoices(source: GatewaySection, saved?: LinkedSource) {
  if (source.state !== 'online') return saved?.bots ?? []
  const profiles = new Set<string>()
  return source.bots.filter(({ profile }) => {
    if (!validProfile(profile) || profiles.has(profile)) return false
    profiles.add(profile)
    return true
  })
}

// A fresh roster is authoritative. A closed or offline window can still be
// opened or unlinked, but it must never silently erase a saved choice.
export function linkedSources(
  saved: LinkedSource[],
  directory: GatewaySection[],
  active: string,
  change?: LinkChange,
): LinkedSource[] {
  const links: LinkedSource[] = []
  for (const source of directory) {
    const { id, name } = source
    if (id === active) continue
    const previous = saved.find((s) => s.id === id)
    const edit = change?.id === id ? change : undefined
    if (!previous && !edit) continue
    const all =
      source.engine === 'openclaw' &&
      (edit && edit.profile === undefined && !edit.unavailable ? edit.enabled : !!previous?.all)
    const prior = new Map(previous?.bots.map((b) => [b.profile, b]))
    const selected = new Set(previous?.bots.filter((b) => b.individual).map((b) => b.profile))
    // Turning All Bots on or off starts over. Leaving one out keeps the rest, and later arrivals.
    const excluded = new Set(all && (!edit || edit.profile !== undefined || edit.unavailable) ? previous?.excluded : [])
    if (edit?.unavailable) {
      if (source.state !== 'online') selected.clear()
    } else if (edit?.profile) {
      if (!edit.enabled) selected.delete(edit.profile)
      else if (!all) selected.add(edit.profile)
      if (all && edit.enabled) excluded.delete(edit.profile)
      else if (all && excluded.size < maxExcluded) excluded.add(edit.profile)
    }
    const bots: LinkedBot[] = []
    for (const { profile, name, face } of linkChoices(source, previous)) {
      const individual = selected.has(profile)
      if (all ? !excluded.has(profile) : individual)
        bots.push({
          ...prior.get(profile),
          profile,
          name,
          individual,
          ...(face ? { face: linkedFace(face, profile) } : {}),
        })
    }
    if (all || bots.length)
      links.push({ id, name, all, ...(excluded.size ? { excluded: [...excluded] } : {}), bots })
  }
  return links
}

export function linkedRows(sources: LinkedSource[], pinned: boolean) {
  const field = pinned ? 'pinOrder' : 'order'
  return sources
    .flatMap((source) =>
      source.bots.filter((bot) => (bot.pinOrder !== undefined) === pinned).map((bot) => ({ source, bot })),
    )
    .sort((a, b) => (a.bot[field] ?? Infinity) - (b.bot[field] ?? Infinity))
}

/** Linked Bots filed under one of the window's sections. A pin wins over its section. */
export const linkedInSection = (sources: LinkedSource[], section: string) =>
  linkedRows(sources, false).filter((row) => row.bot.section === section)

// A linked pin reserves a position, never a local Bot ID. The other positions
// keep the native order. Any pin can lead, the primary Bot included.
export function linkedPinLayout(pins: ReturnType<typeof linkedRows>, localCount: number, field: 'pinOrder' | 'order' = 'pinOrder') {
  const layout: (number | (typeof pins)[number])[] = Array.from({ length: localCount }, (_, i) => i)
  let first = 0
  for (const row of pins) {
    const index = Math.min(layout.length, Math.max(first, row.bot[field] ?? Infinity))
    layout.splice(index, 0, row)
    first = index + 1
  }
  return layout
}

// Resolve the move against the current sealed membership. A drop can never
// inject a new row or source metadata.
export function placeLinkedBot(sources: LinkedSource[], change: LinkedPlacement): LinkedSource[] {
  const source = sources.find((s) => s.id === change.id)
  const bot = source?.bots.find((b) => b.profile === change.profile)
  const stale = 'This link changed. Reopen the Bot from the list.'
  if (!source || !bot) throw Error(stale)
  if (change.kind === 'unlink') {
    if (source.all !== change.all) throw Error(stale)
    // Leaving one out of All Bots keeps the others and the ones still to come.
    const bots = source.bots.filter((b) => b !== bot)
    const excluded = source.all ? [...(source.excluded ?? []), bot.profile].slice(-maxExcluded) : undefined
    return sources.flatMap((s) =>
      s !== source ? [s] : source.all || bots.length ? [{ ...s, bots, ...(excluded ? { excluded } : {}) }] : [])
  }
  const ranks = new Map<LinkedBot, number>()
  if (change.kind === 'pin' || change.kind === 'section') {
    const { localCount, slot } = change
    if (!Number.isInteger(localCount) || localCount < 0 || localCount >= maxPins) throw Error(stale)
    if (change.kind === 'section' && !validSection(change.section)) throw Error('Choose one of your sections.')
    const mixed = change.kind === 'pin'
      ? linkedPinLayout(linkedRows(sources, true), localCount)
      : linkedPinLayout(linkedInSection(sources, change.section), localCount, 'order')
    const layout = mixed.filter((row) => typeof row === 'number' || row.bot !== bot)
    if (layout.length >= maxPins) throw Error(stale)
    const index = slot === undefined ? layout.length : slot
    if (!Number.isInteger(index) || index < 0 || index > layout.length) throw Error(stale)
    layout.splice(index, 0, { source, bot })
    layout.forEach((row, i) => {
      if (typeof row !== 'number') ranks.set(row.bot, i)
    })
  } else if (change.kind === 'move') {
    const { at } = change
    if (at !== undefined) {
      const beside = sources.find((s) => s.id === at.id)?.bots.find((b) => b.profile === at.profile)
      // Places inside a section are counted there, so this list never renumbers them.
      const rows = linkedRows(sources, false).filter((row) => !row.bot.section || row.bot === beside)
      const index = rows.findIndex((row) => row.source.id === at?.id && row.bot.profile === at?.profile)
      if (index < 0) throw Error(stale)
      const next = rows.map((row) => row.bot).filter((b) => b !== bot)
      next.splice(index, 0, bot)
      next.forEach((b, i) => { if (b === bot || !b.section) ranks.set(b, i) })
    }
  } else throw Error(stale)
  return sources.map((s) => ({
    ...s,
    bots: s.bots.map((b) => {
      const rank = ranks.get(b)
      if (rank === undefined && b !== bot) return b
      if (b !== bot) return change.kind === 'pin' ? { ...b, pinOrder: rank } : { ...b, order: rank }
      const { pinOrder: _, section, order, ...row } = b
      if (change.kind === 'section') return { ...row, section: change.section, order: rank }
      // A place in a section means nothing outside it.
      const kept = { ...row, ...(section === undefined && order !== undefined ? { order } : {}) }
      return change.kind === 'pin' ? { ...kept, pinOrder: rank } : rank === undefined ? kept : { ...kept, order: rank }
    }),
  }))
}

/** A renamed section keeps its linked Bots. */
export function renameLinkedSection(sources: LinkedSource[], from: string, to: string): LinkedSource[] {
  if (!validSection(from) || !validSection(to)) return sources
  return sources.map((s) => ({ ...s, bots: s.bots.map((b) => (b.section === from ? { ...b, section: to } : b)) }))
}

export type LinkedSession = {
  id: string
  title: string
  updated?: number
  pinned?: boolean
  running?: boolean
}
export type LinkedFile = { id: string; name: string; available?: boolean; memo?: boolean; bytes?: number; upload?: 'waiting' | 'uploading'; percent?: number }
export type LinkedQueue = { ticket: string; text: string; edit: boolean; steer: boolean; cancel: boolean }
export type LinkedPrompt = {
  ticket: string
  type: 'clarify' | 'secret' | 'sudo'
  title: string
  detail?: string
  minimized?: boolean
  items: { question: string; choices?: string[] | null; multi?: boolean; locked?: boolean }[]
}
export type LinkedRow = {
  cards?: {
    title: string
    overline: string
    body?: string
    details: string[]
    note?: string
    amount?: string
    before?: string
    after?: string
    choices?: string[]
    // The fields below reach an open reading view only.
    /** The whole result, drawn like one from a Bot on this gateway. */
    card?: import('./chatCards').Card
    id?: string
    /** Set when its Bot takes answers. An empty status is still open. */
    status?: string
    /** The option in the same result that was already picked. */
    previous?: number
    photo?: LinkedFile
  }[]
  /** Reading view only. */
  id?: string
  time?: number
  thought?: string
  thoughtSeconds?: number
  steps?: import('./types').Message[]
  /** Opaque display identity, not a gateway message ID or action ticket. */
  key?: string
  /** HQ's own Bots: the id a window gave this message, so its bubble stays the same one. */
  sent?: string
  activity?: { title: string; rows: LinkedRow[] }
  notice?: { title: string; question?: boolean }
  role: 'user' | 'assistant' | 'error'
  text: string
  files?: LinkedFile[]
  isVoiceMemo?: boolean
  historyUntil?: number
  /** A neutral place for a reply whose stored row could not be read. */
  unverified?: boolean
  joined?: boolean
  streaming?: boolean
  /** Tapbacks on this message, and whether the reader can add one. Reading view only. */
  reactions?: { emoji: string; authors: string[]; mine: boolean }[]
  canReact?: boolean
}
/** One choice for a linked chat. The main process fills in which chat it is for. */
export type LinkedSetting =
  | { kind: 'model'; model: string; provider: string; effort?: string; confirm?: string }
  | { kind: 'effort'; effort: string }
  | { kind: 'fast'; on: boolean }
  | { kind: 'access'; on: boolean; expected: boolean; reviewed: boolean }
  | { kind: 'approvals'; mode: ApprovalMode; expected: ApprovalMode; reviewed: boolean }
export type LinkedModels = {
  providers: ModelOptionProvider[]
  model?: string
  provider?: string
  controls: ChatControls
}
export type LinkedCommands = { hermes?: CommandCatalog; claw?: ClawCommand[] }
/** What a typed command asks this window to do next. */
export type LinkedReply = CommandReply | { kind: 'local'; name: string; arg: string }
  /** Asked first. `plan` names the request that goes, or how the chat is summarized. */
  | { kind: 'review'; plan?: { name: 'undo' | 'retry' | 'compress'; text: string } }
  /** The turn is gone and its words go out again. */
  | { kind: 'resend'; draft: string }
export type ConversationOwner = { account: string; generation: string; bot: string; session: string }
// Stable across transport reconnects, but never across signed-in identities.
export function linkedDraftKey(owner: Pick<ConversationOwner, 'account' | 'bot' | 'session'>) {
  return 'hq.ownerDraft:' + JSON.stringify([owner.account, 'bot', owner.bot, owner.session])
}
export type LinkedView = {
  owner?: ConversationOwner
  canTranscribe?: boolean
  /** This chat's own model and thinking. Absent where the gateway cannot change them. */
  model?: { id?: string; provider?: string; effort?: string; fast?: boolean; fullAccess?: boolean }
  canCommand?: boolean
  canRename?: boolean
  /** Older messages can still be loaded. */
  earlier?: boolean
  /** The answer to a single viewing request. It is never part of an update. */
  read?: { models?: LinkedModels; commands?: LinkedCommands; reply?: LinkedReply; warning?: { text: string; token?: string }; deferred?: boolean; file?: import('./types').FilePreview; output?: import('./toolOutput').OutputPage; transcript?: string }
  rows: LinkedRow[]
  face?: Drawing
  scope?: string
  session?: LinkedSession
  sessions?: LinkedSession[]
  more?: boolean
  attachments?: LinkedFile[]
  writable?: boolean
  canQueue?: boolean
  /** HQ runs this Bot itself, so a message can go to it at any time. */
  hq?: true
  queue?: LinkedQueue[]
  held?: boolean
  prompt?: LinkedPrompt
  canSide?: boolean
  side?: import('./clawSide').SideState
  approval?: { ticket: string; title: string; detail?: string; choices: ('once' | 'deny')[]; card?: import('./approvalCard').ApprovalCard }
  running: boolean
  blocked?: string
  disconnected?: boolean
}
export type LinkedRequest =
  | ({ action: 'open'; token: string; reading?: { thoughts?: boolean } } & LinkedDestination)
  | ({ token: string; scope?: string; owner?: ConversationOwner } & (
      | { action: 'stop' | 'read' | 'earlier' | 'retryReply' }
      | { action: 'viewFile'; file: string }
      | { action: 'output'; step: string; offset?: number; full?: boolean }
      | { action: 'transcript'; format: import('./transcript').TranscriptFormat; plain?: boolean; redact?: boolean }
      | { action: 'card'; card: string; choice: string; entry: string; previous?: number }
      | { action: 'checkout'; card: string }
      | { action: 'model'; change: Omit<Extract<import('./modelPreferences').ModelChange, {action:'model'}>, 'profile' | 'sid' | 'generation' | 'revision' | 'confirm'> }
      | { action: 'models' }
      | { action: 'commands' }
      | { action: 'setting'; change: LinkedSetting }
      | { action: 'react'; row: string; emoji: string | null }
      | { action: 'rename'; title: string }
      | { action: 'command'; text: string; reviewed?: boolean }
      /** Files dropped or pasted into this window, by the ticket each was given. */
      | { action: 'attach'; files: string[] }
      | { action: 'sessions'; more?: boolean; search?: boolean }
      | { action: 'select'; session?: string; fresh?: boolean }
      | { action: 'pick' }
      | { action: 'memo'; data: ArrayBuffer; wave: number[]; typedTranscript?: string; transcribe?: boolean }
      | { action: 'remove' | 'saveFile'; file: string }
      | { action: 'answer'; ticket: string; value: 'once' | 'deny'; include?: number[] }
      | { action: 'clarify'; ticket: string; answers?: string[]; dismiss?: boolean; explain?: boolean }
      | { action: 'protected'; ticket: string; decline?: boolean }
      | {
          action: 'queue'
          ticket: string
          operation: 'cancel' | 'steer' | 'resume' | 'replace'
          text?: string
        }
      | { action: 'side'; request: import('./clawSide').SideAction }
      /** HQ's own Bots: a message that did not go out. Editing gives its files back to the message box. */
      | { action: 'unsent'; id: string; edit: boolean }
      /** `again`: written earlier, so it takes only the files it was kept with. */
      | { action: 'send'; id?: string; again?: boolean; queued?: boolean; text: string; memoId?: string; command?: boolean; commandToken?: string }
    ))
  | { action: 'close'; token: string }
