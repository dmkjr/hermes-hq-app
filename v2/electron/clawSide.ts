import { randomUUID } from 'node:crypto'
import { record, string } from '../src/shared/identity'
import {
  sideLimit,
  selectionLimit,
  type SideRequest,
  type SideState,
  type SideTurn,
} from '../src/shared/clawSide'
import { maskSecrets } from '../src/shared/maskSecrets'

type Wire = {
  request: (
    method: string,
    args: Record<string, unknown>,
    timeout: number,
  ) => Promise<Record<string, unknown>>
  supports: (method: string) => boolean
  write: boolean
  read: boolean
  current: () => boolean
}
const unavailable = 'This OpenClaw gateway does not offer Side Chat for the selected account.'
const busy = 'Wait for the current side question to finish, then retry.'
const unconfirmed = 'Delivery couldn’t be confirmed. Refresh Side Chat before retrying.'
const refreshBeforeRetry = 'Refresh Side Chat before retrying this unconfirmed question.'
const delivered = (value: unknown) => maskSecrets(string(value).trim()).slice(0, 64000)
const sideDate = (raw: unknown) => {
  const n = typeof raw === 'number' ? raw : Date.parse(string(raw))
  return Number.isFinite(n) ? (n < 1e11 ? n * 1000 : n) : undefined
}
const sideKeep = 24
type Exchange = { question: string; answer: string; at?: number }
type ParsedExchange = { rawIndex: number; exchange: Exchange }
type BagEntry = { answer: string; at?: number; count: number }
type ExchangeBag = Map<string, BagEntry[]>
type Confirmed = { id: string; question: string; answer: string; at?: number }
type Uncertain = {
  question: string
  baseline: ExchangeBag
  baselineKnown: boolean
  knownConfirmed: Set<string>
  refreshed: boolean
}
type Reconciliation = {
  turns: SideTurn[]
  parsed: ParsedExchange[]
  exchanges: Exchange[]
  reconciledIds: Set<string>
  matchedByRawIndex: Map<number, SideTurn>
  refreshedIds: Set<string>
}
const parseExchange = (raw: unknown): Exchange | undefined => {
  const row = record(raw)
  const question = delivered(row.question),
    answer = delivered(row.answer)
  if (!question || !answer) return
  return { question, answer, at: sideDate(row.ts ?? row.answeredAtMs ?? row.createdAtMs) }
}
const parseTail = (rawExchanges: unknown[]): ParsedExchange[] => {
  const parsed: ParsedExchange[] = []
  const start = Math.max(0, rawExchanges.length - sideKeep)
  for (let i = start; i < rawExchanges.length; i++) {
    const exchange = parseExchange(rawExchanges[i])
    if (exchange) parsed.push({ rawIndex: i, exchange })
  }
  return parsed
}
const bagKey = (answer: string, at?: number) => (at === undefined ? 'u' : String(at)) + ':' + answer.length
const addToBag = (bag: ExchangeBag, answer: string, at?: number) => {
  const k = bagKey(answer, at)
  const list = bag.get(k)
  if (!list) {
    bag.set(k, [{ answer, at, count: 1 }])
    return
  }
  const hit = list.find((item) => item.at === at && item.answer === answer)
  if (hit) hit.count++
  else list.push({ answer, at, count: 1 })
}
const cloneBag = (bag: ExchangeBag): ExchangeBag => {
  const next: ExchangeBag = new Map()
  for (const [k, list] of bag) next.set(k, list.map((item) => ({ ...item })))
  return next
}
const takeFromBag = (bag: ExchangeBag, answer: string, at?: number): boolean => {
  const list = bag.get(bagKey(answer, at))
  if (!list) return false
  const hit = list.find((item) => item.count > 0 && item.at === at && item.answer === answer)
  if (!hit) return false
  hit.count--
  return true
}
const countQuestion = (exchanges: Exchange[], question: string) => {
  const counts: ExchangeBag = new Map()
  for (const e of exchanges) {
    if (e.question !== question) continue
    addToBag(counts, e.answer, e.at)
  }
  return counts
}
const filterAdded = (
  exchanges: Exchange[],
  question: string,
  baseline: ExchangeBag,
  confirmed: readonly Confirmed[],
  knownConfirmed: ReadonlySet<string>,
): { added: { index: number; exchange: Exchange }[]; ambiguous: boolean } => {
  const remaining = cloneBag(baseline)
  let added: { index: number; exchange: Exchange }[] = []
  for (const [index, e] of exchanges.entries()) {
    if (e.question !== question) continue
    if (!takeFromBag(remaining, e.answer, e.at)) added.push({ index, exchange: e })
  }
  const relevant = confirmed.filter((c) => !knownConfirmed.has(c.id) && c.question === question)
  for (const c of relevant) {
    if (c.at === undefined) continue
    const idx = added.findIndex((item) => item.exchange.answer === c.answer && item.exchange.at === c.at)
    if (idx >= 0) added.splice(idx, 1)
  }
  for (const c of relevant) {
    if (c.at !== undefined) continue
    const matches = added.filter((item) => item.exchange.answer === c.answer)
    if (matches.length > 1) return { added: [], ambiguous: true }
    if (matches.length === 1) added = added.filter((item) => item !== matches[0])
  }
  return { added, ambiguous: false }
}

// Keep turns and quoted text only for this connection.
// Uncertain timeouts or disconnects may still have reached the gateway.
export class ClawSideChats {
  private entries = new Map<string, SideState>()
  private pending = new Map<string, Promise<SideState>>()
  private uncertain = new Map<string, Uncertain>()
  private confirmed = new Map<string, Confirmed[]>()
  private reconcile(
    sourceTurns: SideTurn[],
    rawExchanges: unknown[],
    confirmed: readonly Confirmed[],
    markRefreshed = false,
    uncertain: ReadonlyMap<string, Uncertain> = this.uncertain,
  ): Reconciliation {
    const turns = sourceTurns.map((t) => ({ ...t }))
    const all = parseTail(rawExchanges)
    const exchanges = all.map((entry) => entry.exchange)
    const questionCounts = new Map<string, number>()
    for (const t of turns) {
      const meta = uncertain.get(t.id)
      if (meta) questionCounts.set(meta.question, (questionCounts.get(meta.question) ?? 0) + 1)
    }
    const reconciledIds = new Set<string>()
    const refreshedIds = new Set<string>()
    const matchedByRawIndex = new Map<number, SideTurn>()
    for (const t of turns) {
      const meta = uncertain.get(t.id)
      if (!meta) continue
      if (!meta.baselineKnown || (questionCounts.get(meta.question) ?? 0) > 1) continue
      const { added, ambiguous } = filterAdded(exchanges, meta.question, meta.baseline, confirmed, meta.knownConfirmed)
      if (ambiguous) continue
      if (added.length === 1) {
        const hit = added[0]
        t.answer = hit.exchange.answer
        t.at = hit.exchange.at
        delete t.error
        reconciledIds.add(t.id)
        matchedByRawIndex.set(all[hit.index].rawIndex, {
          id: t.id,
          question: hit.exchange.question,
          answer: hit.exchange.answer,
          at: hit.exchange.at,
        })
      } else if (added.length === 0 && markRefreshed) {
        refreshedIds.add(t.id)
      }
    }
    return { turns, parsed: all, exchanges, reconciledIds, matchedByRawIndex, refreshedIds }
  }
  run(q: SideRequest, wire: Wire) {
    const key = JSON.stringify([q.profile, q.sid])
    const pending = this.pending.get(key)
    if (pending) {
      if (q.action === 'history') return pending
      throw Error(busy)
    }
    const request = this.perform(q, wire, key).finally(() => this.pending.delete(key))
    this.pending.set(key, request)
    return request
  }
  private async perform(q: SideRequest, wire: Wire, key: string): Promise<SideState> {
    if (!wire.read) throw Error(unavailable)
    const previous = this.entries.get(key)
    let turns = previous?.turns.map((t) => ({ ...t })) ?? []
    const sessionConfirmed = this.confirmed.get(key) ?? []
    const params = { agentId: q.profile, sessionKey: q.sid }
    const save = (
      rows: SideTurn[],
      notice?: string,
      changes?: {
        reconciledIds?: Set<string>
        refreshedIds?: Set<string>
        setUncertain?: [string, Uncertain]
        clearUncertain?: string
        addConfirmed?: Confirmed
        clearSession?: boolean
      },
    ) => {
      if (!wire.current()) throw Error('The OpenClaw session changed. Reopen Side Chat.')
      if (changes?.clearSession) {
        this.confirmed.delete(key)
        for (const old of previous?.turns ?? []) this.uncertain.delete(old.id)
      }
      if (changes?.addConfirmed) {
        const next = [...(this.confirmed.get(key) ?? []).filter((c) => c.id !== changes.addConfirmed!.id), changes.addConfirmed].slice(-240)
        this.confirmed.set(key, next)
      }
      if (changes?.clearUncertain) this.uncertain.delete(changes.clearUncertain)
      if (changes?.setUncertain) this.uncertain.set(changes.setUncertain[0], changes.setUncertain[1])
      if (changes?.reconciledIds) for (const id of changes.reconciledIds) this.uncertain.delete(id)
      if (changes?.refreshedIds) {
        for (const id of changes.refreshedIds) {
          const meta = this.uncertain.get(id)
          if (meta) meta.refreshed = true
        }
      }
      const keptRows = rows.slice(-24)
      const kept = new Set(keptRows.map((t) => t.id))
      for (const old of [...(previous?.turns ?? []), ...rows]) {
        if (!kept.has(old.id)) this.uncertain.delete(old.id)
      }
      const value = {
        turns: keptRows,
        notice,
        revision: randomUUID(),
        canAsk: wire.write && wire.supports('sessions.companion.ask'),
        canClear: wire.write && wire.supports('sessions.companion.reset'),
      }
      this.entries.delete(key)
      this.entries.set(key, value)
      if (this.entries.size > 80) {
        const droppedKey = this.entries.keys().next().value!
        for (const t of this.entries.get(droppedKey)?.turns ?? []) this.uncertain.delete(t.id)
        this.confirmed.delete(droppedKey)
        this.entries.delete(droppedKey)
      }
      return value
    }
    if (q.action === 'history') {
      if (!wire.supports('sessions.companion.state'))
        return save(
          turns,
          wire.supports('sessions.companion.ask')
            ? 'Only this connection’s questions are available.'
            : unavailable,
        )
      const result = await wire.request('sessions.companion.state', params, 15000)
      if (!Array.isArray(result.exchanges)) throw Error('Could not read side chat history.')
      const rec = this.reconcile(turns, result.exchanges, sessionConfirmed, true)
      const entries: SideTurn[] = []
      const remainingConfirmed = rec.turns.filter((t) => !t.error && !rec.reconciledIds.has(t.id))
      for (const { rawIndex, exchange } of rec.parsed) {
        const matched = rec.matchedByRawIndex.get(rawIndex)
        if (matched) {
          entries.push(matched)
          continue
        }
        const { question, answer, at } = exchange
        const index = remainingConfirmed.findIndex(
          (t) => t.question === question && t.answer === answer && t.at === at,
        )
        entries.push(index < 0 ? { id: randomUUID(), question, answer, at } : remainingConfirmed.splice(index, 1)[0])
      }
      return save([...entries, ...rec.turns.filter((t) => t.error && !rec.reconciledIds.has(t.id))], undefined, rec)
    }
    if (!wire.write) throw Error('Side Chat is read-only for this account.')
    if (q.action === 'clear') {
      if (!previous || previous.revision !== q.revision || !wire.supports('sessions.companion.reset'))
        throw Error('Refresh Side Chat before clearing it.')
      const result = await wire.request('sessions.companion.reset', params, 15000)
      if (result.ok !== true) throw Error('The gateway did not confirm clearing Side Chat.')
      return save([], undefined, { clearSession: true })
    }
    if (!wire.supports('sessions.companion.ask')) throw Error(unavailable)
    const retry = q.action === 'retry' ? turns.find((t) => t.id === q.id && t.error) : undefined
    if (q.action !== 'ask' && !retry) throw Error('Choose a failed side question to retry.')
    const question = retry?.question ?? (q.action === 'ask' ? string(q.question).trim() : '')
    const selection = retry?.selection ?? (q.action === 'ask' ? string(q.selection).trim() : '')
    if (!question || question.length > sideLimit || selection.length > selectionLimit)
      throw Error('Use a question of up to 400 characters and a selection of up to 16,000.')
    let baseline: ExchangeBag = new Map()
    let baselineKnown = false
    let knownConfirmed = new Set<string>()
    let pendingRec: Reconciliation | undefined
    const priorUncertain = retry ? this.uncertain.get(retry.id) : undefined
    if (priorUncertain) {
      if (wire.current() && wire.supports('sessions.companion.state')) {
        try {
          const state = await wire.request('sessions.companion.state', params, 15000)
          if (Array.isArray(state.exchanges)) {
            const rec = this.reconcile(turns, state.exchanges, sessionConfirmed, false)
            if (rec.reconciledIds.has(retry!.id)) return save(rec.turns, undefined, rec)
            const shared = rec.turns.filter((t) => this.uncertain.get(t.id)?.question === question).length > 1
            const { added, ambiguous } = priorUncertain.baselineKnown
              ? filterAdded(rec.exchanges, question, priorUncertain.baseline, sessionConfirmed, priorUncertain.knownConfirmed)
              : { added: [], ambiguous: false }
            if (!priorUncertain.baselineKnown || shared || ambiguous || added.length > 0 || !priorUncertain.refreshed)
              throw Error(refreshBeforeRetry)
            pendingRec = rec
            turns = rec.turns
            baseline = priorUncertain.baseline
            knownConfirmed = priorUncertain.knownConfirmed
            baselineKnown = true
          } else {
            throw Error(refreshBeforeRetry)
          }
        } catch (err) {
          if (err instanceof Error && err.message === refreshBeforeRetry) throw err
          throw Error(refreshBeforeRetry)
        }
      } else {
        throw Error(refreshBeforeRetry)
      }
    } else if (wire.current() && wire.supports('sessions.companion.state')) {
      try {
        const state = await wire.request('sessions.companion.state', params, 15000)
        if (Array.isArray(state.exchanges)) {
          const exchanges = parseTail(state.exchanges).map((entry) => entry.exchange)
          baseline = countQuestion(exchanges, question)
          baselineKnown = true
          const baselinePool = cloneBag(baseline)
          const sessionIds = new Set(sessionConfirmed.map((c) => c.id))
          const confirmedCandidates = [
            ...sessionConfirmed,
            ...turns
              .filter((t) => !t.error && t.answer && !this.uncertain.has(t.id) && !sessionIds.has(t.id))
              .map((t) => ({ id: t.id, question: t.question, answer: t.answer!, at: t.at })),
          ]
          // Only exclude confirmations demonstrably represented (exact timestamp + answer) in baseline.
          for (const c of confirmedCandidates) {
            if (c.question !== question || c.at === undefined) continue
            if (takeFromBag(baselinePool, c.answer, c.at)) knownConfirmed.add(c.id)
          }
        }
      } catch { /* Without a baseline, any timeout/disconnect stays strictly unconfirmed. */ }
    }
    const turn: SideTurn = { id: retry?.id ?? randomUUID(), question, selection: selection || undefined }
    const retryIndex = retry ? turns.findIndex((t) => t.id === retry.id) : -1
    if (retryIndex >= 0) turns.splice(retryIndex, 1, turn)
    else turns.push(turn)
    try {
      const result = await wire.request(
        'sessions.companion.ask',
        { ...params, question, ...(selection ? { selectionContext: selection } : {}) },
        60000,
      )
      turn.answer = delivered(result.answer)
      turn.at = sideDate(result.ts)
      if (!turn.answer) turn.error = 'The gateway returned an empty answer.'
      return save(turns, undefined, {
        ...pendingRec,
        clearUncertain: turn.id,
        ...(turn.answer ? { addConfirmed: { id: turn.id, question: turn.question, answer: turn.answer, at: turn.at } } : {}),
      })
    } catch (e) {
      const code = string(record(e).code)
      if (['SESSION_COMPANION_BUSY', 'BUSY'].includes(code)) {
        turn.error = busy
        return save(turns, undefined, { ...pendingRec, clearUncertain: turn.id })
      }
      if (['TIMEOUT', 'CONNECTION_LOST'].includes(code)) {
        const meta: Uncertain = { question, baseline, baselineKnown, knownConfirmed, refreshed: false }
        turn.error = unconfirmed
        if (baselineKnown && wire.current() && wire.supports('sessions.companion.state')) {
          try {
            const state = await wire.request('sessions.companion.state', params, 15000)
            if (Array.isArray(state.exchanges)) {
              const overlay = new Map(this.uncertain)
              if (pendingRec) for (const id of pendingRec.reconciledIds) overlay.delete(id)
              overlay.set(turn.id, meta)
              const rec = this.reconcile(turns, state.exchanges, sessionConfirmed, false, overlay)
              const mergedReconciled = new Set([...(pendingRec?.reconciledIds ?? []), ...rec.reconciledIds])
              return save(rec.turns, undefined, { setUncertain: [turn.id, meta], reconciledIds: mergedReconciled })
            }
          } catch { /* Leave delivery unconfirmed until Side Chat is refreshed. */ }
        }
        return save(turns, undefined, { ...pendingRec, setUncertain: [turn.id, meta] })
      }
      turn.error = 'The side question could not be answered. Try again.'
      return save(turns, undefined, { ...pendingRec, clearUncertain: turn.id })
    }
  }
}
