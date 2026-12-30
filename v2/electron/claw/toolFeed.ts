import { randomUUID } from 'node:crypto'
import type { ClawToolEvent } from '../../src/shared/clawTools'
import { millis, record } from '../../src/shared/identity'
import { hidden, projected, toolProgress } from '../openClawText'
import { label, safe, text, type Data } from './fields'
import type { Page } from './page'

const keep = 120
const maxNames = 500
const linger = 300000
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
export function toolStatus(data: Data, phase: string): ClawToolEvent['status'] {
  if (phase.includes('err') || phase.includes('fail')) return 'error'
  if (!['result', 'end', 'done', 'completed', 'complete'].includes(phase)) return 'running'
  const result = record(data.result)
  const status = (text(data.status) || text(result.status)).toLowerCase()
  return data.isError === true ||
    data.is_error === true ||
    result.isError === true ||
    result.is_error === true ||
    status.includes('error') ||
    status.includes('fail') ||
    number(result.exitCode ?? data.exitCode) !== 0
    ? 'error'
    : 'done'
}
// The tool calls of every session on this gateway while the page is open. They
// stay in memory, newest first, and end with the page.
export class ToolFeed {
  readonly id = randomUUID()
  events: ClawToolEvent[] = []
  private seq = 0
  private off?: () => void
  private names = new Map<string, string>()
  name(sessions: Iterable<readonly [string, string]>) {
    for (const [key, words] of sessions) {
      this.names.delete(key)
      this.names.set(key, safe(words, 300))
      if (this.names.size > maxNames) this.names.delete(this.names.keys().next().value!)
    }
  }
  read(name: string, payload: Data, now = Date.now()): ClawToolEvent | undefined {
    if (name !== 'agent' && name !== 'session.tool') return
    const data = payload.data === undefined ? payload : record(payload.data)
    if (hidden(payload) || hidden(data)) return
    const stream = text(payload.stream)
    const candidate = stream === 'item' && data.kind === 'answer_candidate'
    if (stream !== 'tool' && !candidate && (stream || name !== 'session.tool')) return
    const phase = (label(data, 'phase') || label(payload, 'phase', 'status')).toLowerCase()
    const state = text(data.status)
    if (candidate && !['candidate', 'superseded', 'selected'].includes(state)) return
    const status = candidate ? (state === 'candidate' ? 'running' : 'done') : toolStatus(data, phase)
    const runId = text(payload.runId)
    const call = text(candidate ? data.itemId : data.toolCallId)
    // A result replaces the row of its own call, whichever stream brings it.
    const id = runId && call ? [runId, candidate ? 'answer' : 'tool', call].join(':') : randomUUID()
    const previous = this.events.find((e) => e.id === id)
    const sessionKey = text(payload.sessionKey) || text(data.sessionKey) || previous?.sessionKey || ''
    const detail = projected(data) ? toolProgress(data) : label(data, 'summary', 'error') || state || phase
    const event: ClawToolEvent = {
      id: safe(id, 600),
      seq: ++this.seq,
      at: millis(payload.ts) || now,
      sessionKey: safe(sessionKey, 512),
      who: this.names.get(sessionKey) || safe(sessionKey, 300),
      runId: safe(runId, 256) === runId ? runId : '',
      tool: candidate
        ? 'Answer candidate'
        : safe(label(data, 'name') || label(payload, 'toolName') || previous?.tool || 'Tool', 200),
      status,
      detail: safe(detail, 4000),
    }
    this.events = [event, ...this.events.filter((e) => e.id !== event.id)].slice(0, keep)
    return event
  }
  private pages = new Set<Page>()
  private epoch = ''
  private latest?: Page
  private waiting = new Map<string, ClawToolEvent>()
  private timer?: ReturnType<typeof setTimeout>
  private rest?: ReturnType<typeof setTimeout>
  private stop() {
    this.off?.()
    this.off = undefined
    clearTimeout(this.timer)
    clearTimeout(this.rest)
    this.timer = this.rest = undefined
    this.waiting.clear()
    this.latest = undefined
    this.pages.clear()
    this.epoch = ''
  }
  private send() {
    this.timer = undefined
    const events = [...this.waiting.values()].reverse()
    this.waiting.clear()
    const page = this.latest
    page?.host.live?.({ page: page.id, data: { kind: 'tools', feed: this.id, events } })
  }
  // One listener serves every refresh of the page, also one that fails, and a run opened from it.
  // It ends with the connection, or a while after the last page that shows the feed has gone.
  attach(page: Page) {
    if (this.epoch !== page.wire.epoch) this.stop()
    clearTimeout(this.rest)
    this.rest = undefined
    this.latest = page
    this.pages.add(page)
    if (!this.off) {
      this.epoch = page.wire.epoch
      this.off = page.wire.listen?.((name, payload) => {
        if (name === 'connection.closed') return this.stop()
        const event = this.read(name, payload)
        if (!event) return
        this.waiting.delete(event.id)
        this.waiting.set(event.id, event)
        if (this.waiting.size > keep) this.waiting.delete(this.waiting.keys().next().value!)
        this.timer ??= setTimeout(() => this.send(), 120)
        this.timer.unref()
      })
    }
    page.signal.addEventListener(
      'abort',
      () => {
        this.pages.delete(page)
        if (this.pages.size || !this.off) return
        clearTimeout(this.rest)
        this.rest = setTimeout(() => this.stop(), linger)
        this.rest.unref()
      },
      { once: true },
    )
  }
}
