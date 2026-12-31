import { record, string } from '../../src/shared/identity'
import { hidden, messageText, toolResult } from '../openClawText'
import { jobID } from './cron'
import {
  at,
  date,
  dated,
  label,
  longField,
  parts,
  pick,
  rows,
  safe,
  text,
  textField,
  type Data,
  type Values,
  ours,
} from './fields'
import type { ClawWord } from '../../src/shared/clawWords'
import { wordsText } from '../../src/shared/clawWords'
import { modelPair } from './models'
import { body, cleanWords, row, screen, type Page } from './page'
import { agentOf, openChat } from './sessions'
import { bytes } from './systems'

// How a run ended. Gateways have used several words for the same result.
export function outcome(status: unknown) {
  const word = text(status).toLowerCase()
  if (['ok', 'success', 'succeeded', 'completed', 'done'].includes(word)) return 'ok'
  if (['error', 'failed', 'failure', 'timeout'].includes(word)) return 'error'
  return word === 'skipped' ? 'skipped' : ''
}
const capital = (word: string) => word && word[0].toUpperCase() + word.slice(1)
const statusWord = (status: unknown) => (text(status).toLowerCase() === 'ok' ? 'OK' : capital(text(status)))
export const duration = (ms: unknown) =>
  typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0
    ? ''
    : ms >= 1000
      ? (ms / 1000).toFixed(1) + 's'
      : Math.round(ms) + 'ms'
export function deliveryWord(status: unknown) {
  const word = text(status).toLowerCase()
  if (word === 'delivered') return 'Delivered'
  if (['not-delivered', 'not_delivered', 'failed'].includes(word)) return 'Not delivered'
  if (['not-requested', 'not_requested'].includes(word)) return 'Not requested'
  return capital(text(status))
}
const compactFormat = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const compact = (n: number) => compactFormat.format(n)
function tokens(run: Data, cache = false) {
  const usage = record(run.usage)
  if (typeof usage.total_tokens !== 'number') return ''
  const extra = cache
    ? [
        typeof usage.cache_read_tokens === 'number' && 'cache read ' + compact(usage.cache_read_tokens),
        typeof usage.cache_write_tokens === 'number' && 'cache write ' + compact(usage.cache_write_tokens),
      ].filter(Boolean)
    : []
  return (
    (usage.total_tokens ? compact(usage.total_tokens) + ' tokens' : 'no tokens') +
    (extra.length ? ' (' + extra.join(', ') + ')' : '')
  )
}
const summary = (run: Data) => label(run, 'summary', 'error', 'errorReason')
const when = (run: Data) => date(run.runAtMs ?? run.startedAtMs ?? run.ts)

export type RunFilter = { query: string; status: string; delivery: string; sort: string }
export const allRuns: RunFilter = { query: '', status: 'all', delivery: 'all', sort: 'newest' }
const statuses: [string, string][] = [
  ['all', 'All statuses'],
  ['ok', 'OK'],
  ['error', 'Error'],
  ['skipped', 'Skipped'],
]
const deliveries: [string, string][] = [
  ['all', 'All delivery'],
  ['delivered', 'Delivered'],
  ['not', 'Not delivered'],
]
const orders: [string, string][] = [
  ['newest', 'Newest first'],
  ['oldest', 'Oldest first'],
]
const word = (list: [string, string][], key: string) => list.find(([k]) => k === key)?.[1]
// The gateway returns the newest run first.
export function shownRuns(runs: Data[], f: RunFilter) {
  const query = f.query.trim().toLowerCase()
  const list = runs.filter((run) => {
    if (f.status !== 'all' && outcome(run.status) !== f.status) return false
    const delivered = text(run.deliveryStatus).toLowerCase() === 'delivered'
    if ((f.delivery === 'delivered' && !delivered) || (f.delivery === 'not' && delivered)) return false
    return (
      !query ||
      [run.jobName, summary(run), run.status, when(run)].some((v) => text(v).toLowerCase().includes(query))
    )
  })
  return f.sort === 'oldest' ? list.reverse() : list
}
export function runFilter(
  p: Page,
  f: RunFilter,
  next: (f: RunFilter) => ReturnType<typeof screen>,
  count: number,
) {
  return row(
    count === 1 ? '1 run' : count + ' runs',
    parts(f.query, word(statuses, f.status), !p.host.hq && word(deliveries, f.delivery), word(orders, f.sort)),
    p.link(
      'Filter runs',
      (v: Values) => next({ query: v.query, status: v.status, delivery: v.delivery ?? f.delivery, sort: v.sort }),
      [
        textField('query', 'Summary, error, or task', f.query, true),
        ours(pick('status', 'Status', statuses, f.status)),
        // The Bots of HQ keep their results in their own chats.
        ...(p.host.hq ? [] : [ours(pick('delivery', 'Delivery', deliveries, f.delivery))]),
        ours(pick('sort', 'Order', orders, f.sort)),
      ],
    ),
  )
}
/** What a run of HQ's own Bots waits for. No other gateway says. */
export const waitsFor = (d: Data): { label: string; tone: 'wait' } | undefined =>
  d.waiting === 'approval' ? { label: 'Waiting for your approval', tone: 'wait' }
    : d.waiting === 'question' ? { label: 'Waiting for your answer', tone: 'wait' }
    : undefined
// HQ names its services with ids of its own, which say nothing to a person.
export const modelWord = (p: Page, model: unknown) => (p.host.hq && modelPair(model).model) || model
export function runRow(
  p: Page,
  run: Data,
  job: { id: string; name: string },
  agentId: string,
  named = false,
) {
  const entry = row(
    parts(statusWord(run.status), named ? job.name : '', when(run)) || 'Run',
    parts(
      summary(run) || (run.status ? '' : 'Completed'),
      run.deliveryError,
      duration(run.durationMs),
      modelWord(p, run.model),
      tokens(run),
      deliveryWord(run.deliveryStatus),
    ),
    opens(p, run, job, agentId),
  )
  const waits = waitsFor(run)
  if (waits) return { ...entry, status: waits }
  return outcome(run.status) === 'error' ? { ...entry, tone: 'bad' as const } : entry
}
const sessionOfRun = (run: Data, agentId: string): Data => {
  const key = text(run.sessionKey)
  return { key, agentId: agentOf({ key }) || agentId, title: label(run, 'jobName') || key }
}
function opens(p: Page, run: Data, job: { id: string; name: string }, agentId: string) {
  if (p.can('cron.history') && job.id && runTarget(run))
    return p.link('Open run', transcript(run, job, agentId))
  return !!run.sessionKey && openChat(p, sessionOfRun(run, agentId))
}
function runTarget(run: Data): Data | undefined {
  if (text(run.runId)) return { runId: text(run.runId) }
  const started =
    typeof run.runAtMs === 'number'
      ? run.runAtMs
      : typeof run.ts === 'number' && typeof run.durationMs === 'number'
        ? run.ts - run.durationMs
        : typeof run.ts === 'number'
          ? run.ts
          : undefined
  return started === undefined ? undefined : { runAtMs: Math.round(started) }
}
type Said = { role: string; content: string; time: string }
export function runMessages(value: unknown): Said[] {
  return rows(value)
    .filter((m) => !hidden(m) && m.display !== false && at(m, '__openclaw', 'silentTurnActivity') !== true)
    .map((m) => {
      const role = text(m.role).toLowerCase() || 'assistant'
      const tool = ['tool', 'toolresult', 'tool_result'].includes(role)
      return {
        role: tool ? 'Tool' : capital(role),
        content: tool ? toolResult(m).result_text : messageText(m, role === 'user'),
        time: date(m.timestamp ?? m.ts ?? m.createdAt),
      }
    })
    .filter((m) => m.content.trim())
}
// The gateway keeps this record of a run. Reading it changes nothing.
function transcript(
  run: Data,
  job: { id: string; name: string },
  agentId: string,
  earlier: Said[] = [],
  activity: string[] = [],
  cursor = '',
) {
  return screen(job.name || 'Run', async (p) => {
    const data = await p.call(
      'cron.history',
      { id: job.id, limit: 100, ...runTarget(run), ...(cursor ? { cursor } : {}) },
      'read',
      25000,
    )
    const messages = [...earlier, ...runMessages(data.messages)]
    const events = [
      ...activity,
      ...(Array.isArray(data.activity) ? data.activity : [])
        .map((a) => string(a).trim() || label(record(a), 'summary', 'title', 'message', 'kind', 'type'))
        .filter(Boolean),
    ]
    p.group(
      'Run summary',
      [
        row(
          parts(statusWord(run.status), when(run)) || 'Run',
          parts(
            duration(run.durationMs) && 'Duration ' + duration(run.durationMs),
            modelWord(p, run.model),
            deliveryWord(run.deliveryStatus),
            tokens(run, true),
          ),
          !!run.sessionKey && openChat(p, sessionOfRun(run, agentId)),
        ),
      ],
      true,
    )
    if (events.length) p.group('Activity', [body('Activity', events.join('\n'))], true)
    p.group(
      'Transcript',
      messages.length
        ? messages.map((m) => body(parts(m.role, m.time), m.content))
        : [ours(row(summary(run) || 'No transcript messages saved for this run.'))],
      true,
    )
    const next = text(data.nextCursor)
    if (next && next !== cursor)
      p.group(
        'More',
        [
          row(
            'More messages',
            '',
            p.link('Load more messages', transcript(run, job, agentId, messages, events, next)),
          ),
        ],
        true,
      )
  })
}
export const scheduler = (p: Page) => p.optional('cron.status').catch(() => undefined)
export function schedulerLine(d: Data): ClawWord[] {
  const next = Number(d.nextWakeAtMs)
  return cleanWords([
    typeof d.enabled === 'boolean' && [d.enabled ? 'Enabled' : 'Disabled'],
    typeof d.jobs === 'number' && jobCount(d.jobs),
    next > 0 && (next > Date.now() ? ['Next wake %@', dated('', next).trim()] : ['Next wake now']),
  ])
}
export const jobCount = (n: number): ClawWord => (n === 1 ? ['1 job'] : ['%@ jobs', String(n)])
export const schedulerRow = (title: string, d?: Data, ...actions: Parameters<typeof row>[2][]) => {
  const words = d ? schedulerLine(d) : []
  return { ...ours(row(title, wordsText(words, (key) => key), ...actions)), ...(words.length && { words }) }
}
export function everyRun(agentId: string, f: RunFilter = allRuns) {
  return screen('Cron runs and status', async (p) => {
    p.watch('cron.changed', 'cron')
    const [status, response] = await Promise.all([
      scheduler(p),
      p.call('cron.runs', { scope: 'all', limit: 100, ...(f.status === 'all' ? {} : { status: f.status }) }),
    ])
    if (status) p.group('Scheduler', [schedulerRow('Scheduler', status)], true)
    // The gateway already chose by status, which may use a word HQ does not know.
    const list = shownRuns(rows(response.entries ?? response.runs ?? response.items), { ...f, status: 'all' })
    p.group('Search runs', [runFilter(p, f, (next) => everyRun(agentId, next), list.length)], true)
    p.group(
      'Run history',
      list.length
        ? list.map((run) => {
            const id = text(run.jobId)
            return runRow(p, run, { id, name: text(run.jobName) || id }, text(run.agentId) || agentId, true)
          })
        : [ours(row('No cron runs matched this filter.'))],
      true,
    )
  })
}
export function runHistory(
  agentId: string,
  read: (p: Page) => Promise<{ job: Data; name: string; detail: string }>,
  f: RunFilter = allRuns,
) {
  return screen('Job history', async (p) => {
    p.watch('cron.changed', 'cron')
    const { job, name, detail } = await read(p)
    const id = jobID(job)
    const response = await p.call('cron.runs', { scope: 'job', id, limit: 200 })
    const runs = rows(response.entries ?? response.runs ?? response.items).filter(
      (d) => !d.jobId || d.jobId === id,
    )
    const list = shownRuns(runs, f)
    p.group(name, [row('Run history', parts('@' + agentId, detail))])
    if (runs.length)
      p.group('Search runs', [runFilter(p, f, (next) => runHistory(agentId, read, next), list.length)], true)
    p.group(
      'Runs',
      list.length
        ? list.map((run) => runRow(p, run, { id, name }, agentId))
        : [ours(row(runs.length ? 'No runs match these filters.' : 'No runs yet'))],
      true,
    )
  })
}

const conflict = 'The scratchpad changed elsewhere'
function readScratch(d: Data) {
  const scratch = d.scratch === undefined ? d : record(d.scratch)
  const revision = d.currentRevision ?? scratch.revision ?? d.revision
  return {
    content: string(scratch.content),
    revision: typeof revision === 'number' && Number.isSafeInteger(revision) ? revision : undefined,
    max: typeof d.maxBytes === 'number' && d.maxBytes > 0 ? d.maxBytes : undefined,
  }
}
// Notes a job keeps between runs. Another run can write them at any time.
export function scratchpad(id: string, name: string, draft?: string) {
  return screen('Job scratchpad', async (p) => {
    const { content, revision, max } = readScratch(await p.call('cron.scratch.get', { id }))
    const limit = Math.min(160000, Math.max(max ?? 64000, 1))
    const send = async (value: string | null) => {
      p.assert('cron.scratch.set', 'admin')
      // A conflict is an answer here, not a failure, so the draft can be kept.
      const reply = await p.wire.request(
        'cron.scratch.set',
        { id, content: value, ...(revision === undefined ? {} : { expectedRevision: revision }) },
        15000,
      )
      if (reply.ok === false) {
        const why = conflict + ' (' + (safe(reply.reason, 100) || 'revision-conflict') + ').'
        return {
          notice: why + ' Review the latest version before saving.',
          next: scratchpad(id, name, value ?? undefined),
          replace: true,
        }
      }
      return {
        notice: value === null ? 'Scratchpad cleared.' : 'Scratchpad saved.',
        next: scratchpad(id, name),
        replace: true,
      }
    }
    const fits = (value: string) => {
      const over = Buffer.byteLength(value) - (max ?? Infinity)
      if (over > 0) throw Error('Remove ' + over.toLocaleString() + ' bytes to save.')
    }
    const editor = (title: string, value: string) =>
      safe(value, limit) === value &&
      p.edit(
        title,
        'cron.scratch.set',
        [longField('content', 'Scratchpad', value, true, undefined, limit)],
        'Save the shared notes for ' + name + '.',
        (v) => send(v.content),
        { validate: (v) => fits(v.content) },
      )
    const hint = p.can('cron.scratch.set', 'admin')
      ? parts('These notes are shared across runs of this job.', max ? 'Up to ' + bytes(max) + '.' : '')
      : 'These notes are shared across runs. Your access is read-only.'
    if (draft !== undefined)
      p.group(
        'Unsaved draft',
        [body('Your unsaved draft is still available.', draft, editor('Restore draft', draft))],
        true,
      )
    p.group(name, [
      body(
        'Job scratchpad',
        content || 'No notes yet',
        editor('Edit scratchpad', content),
        !!content &&
          p.edit(
            'Clear scratchpad',
            'cron.scratch.set',
            [],
            'Clear the shared scratchpad for this job? ' + name + '.',
            () => send(null),
            { danger: true },
          ),
      ),
      ours(row(hint)),
      safe(content, limit) !== content &&
        row('Edit these notes on the gateway', 'They contain protected or oversized text.'),
    ])
  })
}
