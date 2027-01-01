import type { HQBudget, HQCharges, HQLimits, HQPrice, HQSpending, HQSpendingChange } from '../../src/shared/hqSpending'
import type { HostStore } from './store'
import { HostError, type Driver, type DriverRun, type HostUsage, type RunInput } from './types'

// Keep the record independent of chats and their lifecycle. No message, session, file, or tool arguments belong here.
// The Bot's immutable ordinal distinguishes a new Bot that reuses the same name from its predecessor. Zero means all.
const schema = `
  CREATE TABLE IF NOT EXISTS hq_spend_meta (revision INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS hq_limits (bot INTEGER PRIMARY KEY, daily INTEGER, monthly INTEGER);
  CREATE TABLE IF NOT EXISTS hq_prices (model TEXT PRIMARY KEY, input REAL NOT NULL, output REAL NOT NULL, cached REAL);
  CREATE TABLE IF NOT EXISTS hq_spend (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, bot INTEGER NOT NULL, model TEXT NOT NULL,
    input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0,
    nanos INTEGER, source TEXT NOT NULL, guarded INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS hq_spend_at ON hq_spend(at);
  CREATE INDEX IF NOT EXISTS hq_spend_bot_at ON hq_spend(bot, at);
`
const unit = 1e9
const valid = (n: unknown): n is number => typeof n === 'number' && n >= 0 && Number.isFinite(n)
const dollars = (n: number) => n / unit
const nanos = (usd: number) => Math.min(Number.MAX_SAFE_INTEGER, Math.round(usd * unit))
const invalid = () => new HostError('INVALID_REQUEST', 'Check the model, prices and spending limits.')
const changed = () => new HostError('CONFLICT', 'Spending settings changed. Refresh usage and try again.')
const stopped = (msg: string) => new HostError('BUDGET', msg)
const empty = (): HQCharges => ({ reported: 0, estimated: 0, priced: 0, unknown: 0, input: 0, output: 0 })
type LimitRow = { daily: number | null; monthly: number | null }
type Rate = { model: string; input: number; output: number; cached: number | null }
type Receipt = (usage?: HostUsage | 'rejected', partial?: boolean) => void
const limited = (row: HQLimits) => row.daily !== null || row.monthly !== null
const periodStart = (now: Date, day: number) => new Date(now.getFullYear(), now.getMonth(), day).getTime()
const modelOK = (s: unknown): s is string => typeof s === 'string' && s.length <= 400 &&
  !/[\u0000-\u001f\u007f]/.test(s) && /^(?:anthropic|openai|openrouter|ollama|lmstudio|codex|claude-code|custom-[0-9a-f]{8})\/\S/.test(s)

function priceOf(row: Rate): HQPrice {
  return { input: row.input, output: row.output, ...(row.cached === null ? {} : { cached: row.cached }) }
}
function estimate(rate: HQPrice, input: number, output: number, cached: number) {
  return nanos(((input - cached) * rate.input + output * rate.output + cached * (rate.cached ?? rate.input)) / 1e6)
}
const count = (n: unknown) => valid(n) && Number.isSafeInteger(n) ? n : 0

export class Spending {
  private readonly db: HostStore['db']
  private readonly pending = new Map<number, number>()
  private readonly waiting = new Set<() => void>()

  constructor(private readonly store: HostStore, private readonly now: () => number) {
    this.db = store.db
    store.tx(() => {
      this.db.exec(schema)
      if (!this.db.prepare('SELECT 1 FROM hq_spend_meta').get()) {
        this.db.exec('INSERT INTO hq_spend_meta VALUES(1)')
        // Import the counts still available at the upgrade, exactly once. Older builds did not save summaries.
        const rows = this.db.prepare(`
          SELECT b.ord, m.at, json_extract(m.data, '$.usage') AS usage
          FROM messages m JOIN chats c ON c.sid = m.sid JOIN bots b ON b.id = c.bot
          WHERE m.role='assistant' AND m.at >= ? AND substr(m.run,1,4)<>'hqb-'
            AND json_valid(m.data) AND json_type(m.data,'$.usage')='object'`).iterate(this.now() - 91 * 86_400_000)
        for (const row of rows) {
          const usage = JSON.parse(String(row.usage)) as HostUsage & { by?: string }
          const model = modelOK(usage.by) ? usage.by : ''
          const id = this.open(Number(row.ord), model, Number(row.at), false)
          this.record(id, usage, undefined)
        }
      }
      // Never silently forget an interrupted paid request. We cannot know whether the provider charged it.
      this.db.exec("UPDATE hq_spend SET source='unknown' WHERE source='pending'")
      // A restored database only has live Bots in sqlite_sequence. Deleted Bots may still have a higher number
      // in the ledger. Never hand the next Bot their spending or limits, even if it has an unrelated name.
      this.db.exec(`UPDATE sqlite_sequence SET seq=MAX(seq,
        COALESCE((SELECT MAX(bot) FROM hq_spend),0), COALESCE((SELECT MAX(bot) FROM hq_limits),0))
        WHERE name='bots'`)
    })
  }

  private ordinal(agent: string) {
    if (agent === '') return 0
    const bot = typeof agent === 'string' && this.store.getBot(agent)
    if (!bot) throw new HostError('NOT_FOUND', 'This Bot is no longer available. Refresh Bots and try again.')
    return bot.order
  }
  private revision() {
    return Number(this.db.prepare('SELECT revision FROM hq_spend_meta').get()!.revision)
  }
  private rate(model: string) {
    const row = this.db.prepare('SELECT * FROM hq_prices WHERE model=?').get(model) as Rate | undefined
    return row && priceOf(row)
  }
  private limits(bot: number): LimitRow {
    const row = this.db.prepare('SELECT daily, monthly FROM hq_limits WHERE bot=?').get(bot)
    return row ? row as LimitRow : { daily: null, monthly: null }
  }
  /** Third-party agent programs provide no reliable cost data before running. */
  allowsUnmetered(agentId: string) {
    return !limited(this.limits(0)) && !limited(this.limits(this.ordinal(agentId)))
  }
  private budget(agentId: string, now: Date, limits = this.limits(this.ordinal(agentId))): HQBudget {
    const bot = this.ordinal(agentId)
    const since = periodStart(now, 1)
    const today = periodStart(now, now.getDate())
    const from = limits.monthly !== null ? since : today
    const row = this.db.prepare(`
      SELECT TOTAL(nanos) AS month, TOTAL(CASE WHEN at >= ? THEN nanos END) AS today,
        MAX(CASE WHEN guarded=1 AND (source IN ('unknown','pending') OR source LIKE 'partial-%') AND at >= ? THEN id END) AS review
      FROM hq_spend WHERE at >= ? AND (?=0 OR bot=?)`).get(today, from, since, bot, bot)!
    return {
      agentId, today: dollars(Number(row.today)), month: dollars(Number(row.month)),
      daily: limits.daily === null ? null : dollars(limits.daily),
      monthly: limits.monthly === null ? null : dollars(limits.monthly),
      ...(limited(limits) && row.review && !this.pending.has(Number(row.review)) ? { review: Number(row.review) } : {}),
    }
  }

  report(agentId: string, since: number): HQSpending {
    const now = new Date(this.now())
    const bot = this.ordinal(agentId)
    const scope = this.budget(agentId, now)
    const shared = bot ? this.budget('', now) : undefined
    const models = new Map<string, HQCharges>()
    const total = empty()
    const rows = this.db.prepare(`
      SELECT model, TOTAL(input) AS input, TOTAL(output) AS output,
        TOTAL(CASE WHEN source IN ('reported','partial-reported') THEN nanos END) AS reported,
        TOTAL(CASE WHEN source IN ('estimated','partial-estimated') THEN nanos END) AS estimated,
        COUNT(nanos) AS priced, COUNT(CASE WHEN nanos IS NULL OR source LIKE 'partial-%' THEN 1 END) AS unknown
      FROM hq_spend WHERE at >= ? AND (?=0 OR bot=?) GROUP BY model`).all(since, bot, bot)
    for (const row of rows) {
      const part = {
        reported: dollars(Number(row.reported)), estimated: dollars(Number(row.estimated)),
        priced: Number(row.priced), unknown: Number(row.unknown), input: Number(row.input), output: Number(row.output),
      }
      models.set(String(row.model), part)
      for (const key of Object.keys(part) as (keyof HQCharges)[]) total[key] += part[key]
    }
    // Offer prices before the first request, including a new Bot or chat default.
    const include = (model: unknown) => { if (modelOK(model) && !models.has(model)) models.set(model, empty()) }
    for (const row of this.db.prepare("SELECT provider || '/' || model AS id FROM bots UNION SELECT DISTINCT model FROM chats WHERE model<>''").all()) include(row.id)
    for (const row of this.db.prepare(`SELECT json_extract(choice.value, '$.id') AS id
      FROM settings s, json_each(s.value, '$.choices') choice
      WHERE s.name GLOB 'fallbacks.*' AND json_valid(s.value)`).all()) include(row.id)
    const prices = new Map<string, HQPrice>()
    for (const row of this.db.prepare('SELECT * FROM hq_prices').all() as Rate[]) {
      prices.set(row.model, priceOf(row))
      include(row.model)
    }
    return {
      ...total, revision: this.revision(), scope, ...(shared && limited(shared) ? { shared } : {}),
      models: [...models].map(([model, used]) => ({ model, ...used, price: prices.get(model) })),
    }
  }

  /** Only called from the desktop op. A stale form can never overwrite another window's limits. */
  save(revision: number, change: HQSpendingChange) {
    this.store.tx(() => {
      if (revision !== this.revision()) throw changed()
      if (change?.kind === 'price') {
        const { model, price } = change
        if (!modelOK(model)) throw invalid()
        if (price === null) this.db.prepare('DELETE FROM hq_prices WHERE model=?').run(model)
        else {
          if (!price || !valid(price.input) || !valid(price.output) || (price.cached !== undefined && !valid(price.cached)) ||
            Math.max(price.input, price.output, price.cached ?? 0) > 1e6) throw invalid()
          this.db.prepare('INSERT OR REPLACE INTO hq_prices VALUES(?,?,?,?)').run(model, price.input, price.output, price.cached ?? null)
          // Fill gaps once. Later price changes leave both actual charges and earlier estimates intact.
          const fill = this.db.prepare("UPDATE hq_spend SET nanos=?, source='estimated' WHERE id=?")
          const rows = this.db.prepare("SELECT id, input, output, cached FROM hq_spend WHERE model=? AND source='unknown' AND input+output>0").all(model)
          for (const row of rows) fill.run(estimate(price, Number(row.input), Number(row.output), Number(row.cached)), Number(row.id))
        }
      } else if (change?.kind === 'limits') {
        const bot = this.ordinal(change.agentId)
        const limit = (amount: number | null) => {
          if (amount === null) return null
          if (!valid(amount) || amount > 1e6 || amount < 0.01) throw invalid()
          return nanos(amount)
        }
        this.db.prepare('INSERT OR REPLACE INTO hq_limits VALUES(?,?,?)').run(bot, limit(change.daily), limit(change.monthly))
      } else if (change?.kind === 'review') {
        const bot = this.ordinal(change.agentId)
        if (!change.through || this.budget(change.agentId, new Date(this.now())).review !== change.through) throw changed()
        this.db.prepare("UPDATE hq_spend SET guarded=0 WHERE (source IN ('unknown','pending') OR source LIKE 'partial-%') AND id<=? AND (?=0 OR bot=?)")
          .run(change.through, bot, bot)
      } else throw invalid()
      this.db.exec('UPDATE hq_spend_meta SET revision=revision+1')
    })
  }

  private open(bot: number, model: string, at: number, guarded: boolean) {
    return Number(this.db.prepare("INSERT INTO hq_spend(at,bot,model,source,guarded) VALUES(?,?,?,'pending',?)")
      .run(at, bot, model, Number(guarded)).lastInsertRowid)
  }
  private record(id: number, usage: HostUsage | undefined, rate?: HQPrice, partial = false) {
    const input = count(usage?.input), output = count(usage?.output), cached = Math.min(input, count(usage?.cached))
    const reported = valid(usage?.cost) ? nanos(usage.cost) : null
    const cost = reported ?? (rate && input + output > 0 ? estimate(rate, input, output, cached) : null)
    const source = reported !== null ? 'reported' : cost !== null ? 'estimated' : 'unknown'
    this.db.prepare('UPDATE hq_spend SET input=?, output=?, cached=?, nanos=?, source=? WHERE id=?')
      .run(input, output, cached, cost, partial ? 'partial-' + source : source, id)
  }
  private check(agent: string, limits: LimitRow, now: Date) {
    if (!limited(limits)) return
    const budget = this.budget(agent, now, limits)
    if (budget.review) throw stopped('A provider didn’t report usage. Review spending in Token Usage on this computer before continuing.')
    if (budget.daily !== null && budget.today >= budget.daily)
      throw stopped(agent ? 'This Bot reached its daily spending limit.' : 'Your Bots reached their shared daily spending limit.')
    if (budget.monthly !== null && budget.month >= budget.monthly)
      throw stopped(agent ? 'This Bot reached its monthly spending limit.' : 'Your Bots reached their shared monthly spending limit.')
  }

  /** No two requests may spend the last available amount together. Never hold a direct API slot during a tool call. */
  async begin(agent: string, model: string, signal: AbortSignal, nested = false): Promise<Receipt> {
    for (;;) {
      signal.throwIfAborted()
      const bot = this.ordinal(agent)
      const shared = this.limits(0), own = this.limits(bot)
      const guarded = limited(shared) || limited(own)
      if ((limited(shared) && this.pending.size) || (limited(own) && [...this.pending.values()].includes(bot))) {
        // An app can hold this very slot until the tool returns. Never wait on a parent or bypass a limit.
        if (nested) throw stopped('Another reply is using the spending limit. Ask the team again when it finishes.')
        await new Promise<void>((done) => {
          const wake = () => { signal.removeEventListener('abort', wake); this.waiting.delete(wake); done() }
          this.waiting.add(wake)
          signal.addEventListener('abort', wake, { once: true })
        })
        continue
      }
      const now = this.now()
      this.check('', shared, new Date(now))
      this.check(agent, own, new Date(now))
      const rate = this.rate(model)
      if (guarded && !rate) throw stopped('Set this model’s prices in Token Usage on this computer before using it with a spending limit.')
      const id = this.open(bot, model, now, guarded)
      this.pending.set(id, bot)
      let ended = false
      const release = () => {
        ended = true
        signal.removeEventListener('abort', cancelled)
        this.pending.delete(id)
        for (const wake of this.waiting) wake()
      }
      // A driver may never settle after a stop. Keep any partial count and release its place immediately.
      const cancelled = () => {
        try {
          this.db.prepare("UPDATE hq_spend SET source='unknown' WHERE id=? AND source='pending'").run(id)
        } catch {
          // The pending row survives a full disk. The next admission also checks it.
        } finally {
          release()
        }
      }
      signal.addEventListener('abort', cancelled, { once: true })
      return (usage, partial = false) => {
        if (ended) return
        try {
          if (usage === 'rejected') this.db.prepare('DELETE FROM hq_spend WHERE id=?').run(id)
          else this.record(id, usage, rate, partial)
        } finally {
          if (!partial) release()
        }
      }
    }
  }

  /** App drivers can report several cumulative readings for one reply. Count the last one, never their sum. */
  async run(driver: Driver, input: RunInput, nested = false): Promise<DriverRun> {
    const begin = (signal: AbortSignal) => this.begin(input.bot, driver.id + '/' + input.model, signal, nested)
    if (driver.metersRequests) {
      input.beginRequest = begin
      return driver.run(input)
    }
    const finish = await begin(input.signal)
    let usage: HostUsage | undefined
    const emit = input.emit
    input.emit = (event) => {
      if (event.type === 'usage') {
        usage = { ...event.usage }
        // Codex can run for a while between counts. A crash must keep the latest one.
        try {
          finish(usage, true)
        } catch {
          // Don't let a temporary write failure escape into a driver's event handler. The final write tries again.
        }
      }
      emit(event)
    }
    try {
      if (input.signal.aborted) {
        finish('rejected')
        return { done: Promise.resolve({ reason: 'stopped' }) }
      }
      const run = driver.run(input)
      const done = run.done.then((result) => {
        const refused = result.reason === 'failed' && result.error.clean && ['missingApp', 'badModel', 'signIn', 'planLimit'].includes(result.error.code)
        finish(!usage && refused ? 'rejected' : usage)
        return result
      }, (error: unknown) => {
        finish(usage)
        throw error
      })
      return { steer: run.steer?.bind(run), done }
    } catch (error) {
      finish(usage)
      throw error
    }
  }
}
