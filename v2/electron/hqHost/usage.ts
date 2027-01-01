import type { HQUsage } from '../../src/shared/hqHost'
import { string } from '../../src/shared/identity'
import type { HostStore } from './store'
import type { Spending } from './spending'
import { HostError, type Fields } from './types'

// How many tokens HQ's own Bots used, from the counts that are saved with each reply. Nothing is guessed: a reply whose
// provider gave no count is left out, and what was deleted or started over is gone from here too.

type Deps = {
  spending?: Spending
  store: Pick<HostStore, 'db' | 'getBot'>
  now(): number
  /** What a model is called, by `provider/model`. */
  modelName(id: string): string | undefined
}
type Count = { input: number; output: number; messages: number }

const most = 90
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0)
const two = (value: number) => String(value).padStart(2, '0')
/** The day on this computer's own calendar. */
const dayOf = (at: number) => {
  const day = new Date(at)
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`
}
const nothing = (): Count => ({ input: 0, output: 0, messages: 0 })
const add = (to: Count, input: number, output: number) => {
  to.input += input
  to.output += output
  to.messages++
}
const into = (map: Map<string, Count>, key: string) => {
  const there = map.get(key) ?? nothing()
  map.set(key, there)
  return there
}
const ranked = (map: Map<string, Count>) => [...map].sort(([a, x], [b, y]) => y.input + y.output - x.input - x.output || a.localeCompare(b))

/** `input` holds everything the model read, also what came from the provider's cache. `output` holds its thinking too. */
export function readUsage(deps: Deps, p: Fields): HQUsage {
  const { days } = p
  if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > most)
    throw new HostError('INVALID_REQUEST', 'Choose a period of up to 90 days.')
  const agentId = p.agentId === undefined || p.agentId === null ? '' : string(p.agentId)
  if (p.agentId != null && !(agentId && deps.store.getBot(agentId)))
    throw new HostError('NOT_FOUND', 'This Bot is no longer available. Refresh Bots and try again.')

  const now = new Date(deps.now())
  const daily = new Map<string, Count>()
  // By the calendar, as a day can have 23 or 25 hours.
  const start = (back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)
  for (let back = (days as number) - 1; back >= 0; back--) daily.set(dayOf(start(back).getTime()), nothing())
  const since = start((days as number) - 1).getTime()

  const total = { ...nothing(), chats: 0 }
  const models = new Map<string, Count>(), bots = new Map<string, Count>(), chats = new Set<string>()
  // A chat changes with every reply, so the ones that were quiet since then need no reading (`CROSS JOIN` keeps that order).
  // A copied chat brings its old replies along under runs of their own (`hqb-`), counted where they were written.
  const rows = deps.store.db.prepare(`
    SELECT m.sid, c.bot, m.at, json_extract(m.data, '$.usage.input') AS input, json_extract(m.data, '$.usage.output') AS output,
      json_extract(m.data, '$.usage.by') AS model
    FROM chats c CROSS JOIN messages m ON m.sid = c.sid
    WHERE c.updated >= ? AND (? = '' OR c.bot = ?) AND m.role = 'assistant' AND m.at >= ? AND substr(m.run, 1, 4) <> 'hqb-'
      AND json_type(m.data, '$.usage') = 'object'`).iterate(since, agentId, agentId, since)
  for (const row of rows as Iterable<Fields>) {
    const input = count(row.input), output = count(row.output)
    const day = daily.get(dayOf(Number(row.at)))
    // A clock that was set back leaves replies from tomorrow.
    if (!day || !(input || output)) continue
    for (const one of [day, total, into(models, string(row.model)), into(bots, string(row.bot))]) add(one, input, output)
    chats.add(string(row.sid))
  }
  return {
    days: days as number,
    ...(deps.spending ? { spending: deps.spending.report(agentId, since) } : {}),
    daily: [...daily].map(([day, used]) => ({ day, ...used })),
    models: ranked(models).map(([model, used]) => ({ model, name: deps.modelName(model) || model.slice(model.indexOf('/') + 1) || 'Unknown model', ...used })),
    bots: ranked(bots).map(([agentId, used]) => ({ agentId, ...used })),
    total: { ...total, chats: chats.size },
  }
}
export function usageMethods(deps: Deps): Record<string, { scope: 'read'; run(p: Fields, phone?: unknown): unknown }> {
  return {
    'hq.usage.get': {
      scope: 'read',
      run(p, phone) {
        const report = readUsage(deps, p)
        // Prices and draft model IDs are local settings. A paired device only displays the amounts and limits.
        if (phone && report.spending) report.spending.models = []
        return report
      },
    },
  }
}
