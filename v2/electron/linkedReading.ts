import { createHash } from 'node:crypto'
import { cardsFor, reviewDetails, stableCardId, type Card } from '../src/shared/chatCards'
import { bookings, decisionState, expiresAt, productOrder } from '../src/shared/cardActions'
import { readableText } from '../src/shared/codeFiles'
import { attachmentOf } from '../src/shared/messages'
import { convertedPicture, vectorPicture } from '../src/shared/pictures'
import { composerMessage } from '../src/shared/backgroundText'
import type { LinkedRow } from '../src/shared/linkedBots'
import type { FilePreview, Message, Thread } from '../src/shared/types'
import { pictureURL, viewablePicture } from './convertPicture'

const MiB = 1024 * 1024
export const pdfLimit = 48 * MiB

/** Draw the bytes of one file from a linked chat. Whatever cannot be drawn here goes to Quick Look or Save a copy. */
export async function previewBytes(name: string, data: Buffer): Promise<FilePreview> {
  const { mime } = attachmentOf(name)
  const size = data.length
  const base = { name, size }
  const url = () => 'data:' + mime + ';base64,' + data.toString('base64')
  if (mime === 'application/pdf' && size <= pdfLimit)
    return { ...base, type: 'pdf', data: data.toString('base64') }
  if (size < 24 * MiB) {
    if (/\.xlsx$/i.test(name)) return { ...base, type: 'workbook', data: url() }
    if (convertedPicture(name) || vectorPicture(name)) {
      const picture = await viewablePicture(name, data)
      if (picture) return { ...base, type: 'image', data: pictureURL(picture) }
    }
    const kind = /^(image|audio|video)\//.exec(mime)?.[1] as 'image' | 'audio' | 'video' | undefined
    if (kind) return { ...base, type: kind, data: url() }
  }
  if (readableText(name) && size < 2 * MiB && !data.includes(0))
    return { ...base, type: 'text', data: data.toString('utf8') }
  return { ...base, type: 'other' }
}

const MAX_ROW_ID_CACHE = 4096
const rowIdCache = new Map<string, string>()

// The same name for a message each time its chat opens, so a reader returns to the right place.
export const rowId = (sid: string | undefined, source: string) => {
  const key = (sid ?? '') + '\0' + source
  const hit = rowIdCache.get(key)
  if (hit !== undefined) return hit
  const hashed = createHash('sha256')
    .update(JSON.stringify([sid ?? '', source]))
    .digest('hex')
    .slice(0, 20)
  if (rowIdCache.size >= MAX_ROW_ID_CACHE) {
    const oldest = rowIdCache.keys().next().value
    if (oldest !== undefined) rowIdCache.delete(oldest)
  }
  rowIdCache.set(key, hashed)
  return hashed
}

const cardsMemo = new WeakMap<Message, Card[]>()
export function cachedCardsFor(message: Message): Card[] {
  let cards = cardsMemo.get(message)
  if (!cards) {
    cards = cardsFor(message)
    cardsMemo.set(message, cards)
  }
  return cards
}

const stepMemo = new WeakMap<Message, { id: string; step: Message }>()
const brief = 400
/** A step without its longest output, which the reader asks for when it opens. */
export function readingStep(m: Message, id: string): Message {
  const cached = stepMemo.get(m)
  if (cached && cached.id === id) return cached.step
  const long = !!m.outputToken || (m.result?.length ?? 0) > brief
  const step: Message = {
    id,
    role: 'tool',
    text: m.text,
    time: m.time,
    ...(m.name && { name: m.name }),
    ...(m.args && { args: m.args }),
    ...(m.result && { result: long ? m.result.slice(0, brief) : m.result }),
    ...(long && { outputToken: id }),
    ...(m.partialOutput && !m.outputToken && { partialOutput: true }),
    ...(m.pending && { pending: true }),
    ...(m.toolFailed && { toolFailed: true }),
    ...(m.stopped && { stopped: true }),
    ...(m.outcomeUnavailable && { outcomeUnavailable: true }),
    ...(m.outputWarning && { outputWarning: m.outputWarning }),
  }
  stepMemo.set(m, { id, step })
  return step
}

export type CardRef = { source: string; token: string; review: string; tokens: string[] }
type LinkedCard = NonNullable<LinkedRow['cards']>[number]
type ReadingCardOutput = Pick<LinkedCard, 'card' | 'id' | 'status' | 'previous'>[]
const refs = new WeakMap<Card, { token: string; review: string }>()
function reference(card: Card) {
  let ref = refs.get(card)
  if (!ref) refs.set(card, (ref = { token: stableCardId(card), review: reviewDetails(card) }))
  return ref
}

export type ReadingContext = {
  relevantRows: Message[]
  afterRelevantIndex: WeakMap<Message, number>
  queued: string[]
  queuedSig: string
  version: number
  now: number
}

let nextReadingVersion = 1

function isCardRelevantRow(row: Message): boolean {
  if (row.role === 'user') return true
  if (row.role === 'tool' && row.name === 'order_card') return true
  if ((row.role === 'tool' || row.role === 'assistant') && !row.pending) return cachedCardsFor(row).length > 0
  return false
}

function sameRows(a: Message[], b: Message[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Precomputes card-relevant rows and version stamp once per projection pass so streaming ticks stay O(1) per card. */
export function createReadingContext(thread: Thread, previous?: ReadingContext): ReadingContext {
  const relevantRows: Message[] = []
  const afterRelevantIndex = new WeakMap<Message, number>()
  for (let i = 0; i < thread.rows.length; i++) {
    const row = thread.rows[i]
    if (isCardRelevantRow(row)) relevantRows.push(row)
    afterRelevantIndex.set(row, relevantRows.length)
  }
  const queued = thread.queued.filter(composerMessage).map((row) => row.text)
  const queuedSig = queued.length ? JSON.stringify(queued) : ''
  const unchanged =
    !!previous && previous.queuedSig === queuedSig && sameRows(previous.relevantRows, relevantRows)
  return {
    relevantRows,
    afterRelevantIndex,
    queued,
    queuedSig,
    version: unchanged ? previous.version : nextReadingVersion++,
    now: Date.now(),
  }
}

type CachedCardDecision = {
  id: string
  answers: boolean
  version: number
  validUntil: number
  remembered: Array<[string, CardRef]>
  output: ReadingCardOutput
}

const cardDecisionCache = new WeakMap<Message, CachedCardDecision>()

/** Each result in a message, with what has already been decided about it. */
export function readingCards(
  thread: Thread,
  message: Message,
  id: string,
  answers: boolean,
  remember: (id: string, ref: CardRef) => void,
  ctx?: ReadingContext,
  precomputedCards?: Card[],
): ReadingCardOutput {
  if (ctx) {
    const hit = cardDecisionCache.get(message)
    if (hit && hit.id === id && hit.answers === answers && hit.version === ctx.version && ctx.now < hit.validUntil) {
      for (const [key, ref] of hit.remembered) remember(key, ref)
      return hit.output
    }
  }
  const cards = precomputedCards ?? cachedCardsFor(message)
  const now = ctx?.now ?? Date.now()
  let later: Message[]
  let scopeRows: Message[]
  let queued: string[]
  if (ctx) {
    const afterIdx = ctx.afterRelevantIndex.get(message)
    later = afterIdx !== undefined ? ctx.relevantRows.slice(afterIdx) : []
    scopeRows = ctx.relevantRows
    queued = ctx.queued
  } else {
    const at = thread.rows.lastIndexOf(message)
    later = thread.rows.slice(at + 1)
    scopeRows = thread.rows
    queued = thread.queued.filter(composerMessage).map((row) => row.text)
  }
  const tokens = cards.map((card) => reference(card).token)
  const picked = bookings(cards, tokens, later, queued).at(-1)
  const source = message.callId ? 'call:' + message.callId : message.id
  const remembered: Array<[string, CardRef]> = []
  let validUntil = Infinity
  const output: ReadingCardOutput = cards.map((card, i) => {
    const { token, review } = reference(card)
    const key = id + ':' + i
    if (!answers || !token || card.readOnly) return { card, id: key }
    const ref: CardRef = { source, token, review, tokens }
    remembered.push([key, ref])
    remember(key, ref)
    const exp = expiresAt(card)
    if (exp > now && exp < validUntil) validUntil = exp
    const order = productOrder(card, scopeRows)
    const quote = order && cachedCardsFor(order)[0]
    if (quote) {
      const qExp = expiresAt(quote)
      if (qExp > now && qExp < validUntil) validUntil = qExp
    }
    return {
      card,
      id: key,
      status: decisionState(card, token, later, queued, now, {
        ids: tokens,
        rows: scopeRows,
        orderId: quote && reference(quote).token,
      }),
      ...(picked && { previous: tokens.indexOf(picked) }),
    }
  })
  if (ctx) {
    cardDecisionCache.set(message, {
      id,
      answers,
      version: ctx.version,
      validUntil,
      remembered,
      output,
    })
  }
  return output
}
