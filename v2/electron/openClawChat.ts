import {approvalFamilies,decisionId,decisionInfo,decisionRows,prefix,type ApprovalFamily} from './claw/decision'
import { reactionList, rowReactions, tapbacks } from '../src/shared/reactions'
import { affectsTheme } from '../src/shared/clawTheme'
import { avatarOf } from './claw/agents'
import { scrub, validAgentId } from './claw/fields'
import { memoMessage, spokenWords } from './claw/voiceMemo'
import { ChatQuestions } from './claw/chatQuestions'
import { conversationText } from '../src/shared/busyMode'
import {commandCatalog} from '../src/shared/clawCommands'
import {wake as sessionWake} from './claw/sessionCatalog'
import {sessionFacts} from './claw/sessionZone'
import type {ClawFacts} from '../src/shared/clawSessionList'
import { mergeSession } from '../src/shared/sessionVisibility'
import { clawJobs } from './jobAttention'
import { sidebarRows, visibleLinkedChat, type SidebarBatch } from './linkedHistory'
import {sessionOf,sessionSource} from './claw/sessions'
import { matches as matchesBoard } from './claw/widget'
import {ClawAnalytics} from './claw/analytics'
import {ClawSideChats} from './clawSide'
import {clawSection, openClawLimits, openClawSilent} from './clawSections'
import { createHash, randomUUID } from 'node:crypto'
import {
  chatFrame, display, hidden, kindOf, messageDecision, messageText, preview, projected, reply, StreamingReply, textOf,
  toolArguments, toolProgress, toolResult,
} from './openClawText'
import { millis, record, safeName, string, toBot } from '../src/shared/identity'
import { refusedTitle, shortResult, toolTitle } from '../src/shared/messages'
import { catalog, effort, modelPair, modelSelection } from './claw/models'
import { promptReview } from '../src/shared/questions'
import { allowedWhileWorking, checkListed } from '../src/shared/sessionReview'
import type {
  Bot,
  Chat,
  ChatProject,
  DesktopEvent,
  Message,
  Ops,
  Outgoing,
  Page,
  Question,
  Receipt,
  RpcName,
  HostInfo,
} from '../src/shared/types'
import type {
  CanonicalSessionListRow,
  Usage,
} from '../vendor/hermes/gateway-contract.generated'
import type { Files } from './files'
import type { Upload } from './uploads'
import type { Recovery } from './recovery'
import { recoveryKind } from '../src/shared/timeline'
import { hqCan } from '../src/shared/hqCan'
import { waitingFrom } from '../src/shared/hqSending'

type Decision = ReturnType<typeof decisionInfo>

// What HQ lists under Needs you. The same names as the iPhone app watches.
const needsAttention = /^(question\.(requested|resolved)|(exec|plugin|openclaw)\.approval\.(requested|resolved)|device\.pair\.(requested|resolved|changed)|node\.pair\.(requested|resolved)|channels\.changed)$/
type Fields = Record<string, unknown>
export type Hooks = {
  onClose: () => void
  onEvent: (name: string, payload: unknown,seq?:number) => void
  onGap: () => void
}
export type Wire = {
  readonly ready: boolean
  connect(): Promise<Fields>
  close(): void
  request(method: string, params?: Fields, timeout?:number,progress?:(detail:string)=>void): Promise<unknown>
}
type Run = {
  id: string
  raw: string
  shown: string
  beforeTool?: string
  segment?: number
  seq: number
  terminalVisible?: string
  cleaner?: StreamingReply
  flushTimer?: ReturnType<typeof setTimeout>
  lastEmitAt?: number
  dirty?: boolean
}
export type Session = {
  profile: string
  sid: string
  generation: number
  revision: number
  reading?: number
  progressRead?: number
  progressFlight?: Promise<void>
  progressDirty?: boolean
  progress?: NonNullable<Chat['todos']> & { markdown: string; updatedAt: number }
  reactions?: { sessionId?: string; badges: Map<string, unknown[]> }
  seq: number
  sessionId?: string
  lifecycle?: string
  model?: string
  provider?: string
  readonly?: string
  run?: Run
  submitting?: string
  preparing?: string
  questions?: ChatQuestions
}
type Listed = CanonicalSessionListRow & { unread: boolean; markedUnreadAt: number | null; snippetTitle?: boolean; claw?: ClawFacts }
const unavailable = 'This action isn’t available for this OpenClaw chat.'
const changed = 'The conversation changed. Reopen it before continuing.'
const readOnly = 'This chat is read-only in OpenClaw.'
const MiB = 1024 * 1024
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const avatarRevision = (image:string) => createHash('sha256').update(image).digest('hex')
const label = (value: unknown) => string(value).trim()
const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0)
const instant = (n: unknown) => millis(n) || (typeof n === 'string' ? Date.parse(n) || 0 : 0)
const key = (r: Fields) => string(r.key || r.sessionKey)
const wrongAgent = (agentId: unknown, profile: string) => agentId !== undefined && agentId !== profile
const title = (r: Fields) =>
  label(r.customName) ||
  label(r.label) ||
  label(r.derivedTitle) ||
  label(r.displayName) ||
  label(r.subject) ||
  label(r.title)
const matches = sessionOf
const mainTitle = 'Bot Chat'
const sessionTitle = (r: Fields, main: boolean) =>
  main ? mainTitle : title(r) === mainTitle ? 'Other chat' : title(r) || 'New chat'
const timestamp = (r: Fields) => instant(r.lastInteractionAt ?? r.updatedAt ?? r.createdAt)
const isBusy = (r: Fields) => r.hasActiveRun === true || r.status === 'running' || r.running === true

function usage(value: unknown): Usage | undefined {
  const u = record(value)
  const result: Usage = {}
  for (const [key, n] of Object.entries({
    input: u.input ?? u.inputTokens,
    output: u.output ?? u.outputTokens,
    total: u.totalTokens ?? u.total,
    reasoning: u.reasoningTokens,
    cost_usd: record(u.cost).total ?? u.costUsd,
  })) {
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) Object.assign(result, { [key]: n })
  }
  return Object.keys(result).length ? result : undefined
}
// Pagination counts gateway records, not the number of bubbles they produce.
// OpenClaw row IDs stay in the entry: namespace to avoid exposing Hermes rewind.
/**
 * The steps of a reply under way as rows that its next events go on with, and how much of its text stands among them.
 * What was said before steps that are too old to be listed is drawn above them.
 */
function soFar(pending: Fields, rows: Message[]): { rows: Message[]; said: number } {
  const run = label(pending.runId)
  const text = textOf(pending)
  const above = string(pending.above).length
  // As the text has them, before anything is taken out for show.
  const written = new Map(list(pending.steps).map(record).map((message) => [
    'entry:claw:' + label(record(message.__openclaw).id),
    list(message.content).map(record).filter((part) => part.type === 'text').map((part) => string(part.text)).join('').trim(),
  ]))
  let said = above
  let lead = ''
  let words = false
  const live = rows.map((row): Message => {
    if (row.role === 'tool') {
      const { outcomeUnavailable, ...rest } = row
      return { ...rest, run, id: 'tool:' + run + ':' + (row.callId || row.id), ...(outcomeUnavailable ? { pending: true } : {}) }
    }
    const own = written.get(row.id)
    const at = own ? text.indexOf(own, said) : -1
    if (own && at >= 0) {
      if (!words) lead = text.slice(above, at).trim()
      words = true
      said = at + own.length
    }
    return { ...row, run }
  })
  if (lead) live.unshift({ id: 'entry:claw:' + run + ':before', role: 'assistant', text: lead, time: live[0].time, run })
  return { rows: live, said }
}
function transcript(data: Fields, offset: number, byMessage: Map<string, unknown[]>, failed: (row: Fields) => string): Page {
  if (!Array.isArray(data.messages)) throw Error('OpenClaw couldn’t load this conversation.')
  const rows: Message[] = []
  const calls = new Map<string, Message>()
  const total = count(data.totalMessages)
  const messages = data.messages
  for (const [index, value] of messages.entries()) {
    const raw = record(value)
    if (hidden(raw)) continue
    const role = string(raw.role).toLowerCase()
    const time = instant(raw.timestamp ?? raw.ts ?? raw.createdAt)
    const meta = record(raw.__openclaw)
    const sent = record(meta.sent)
    const serial = count(meta.seq) || (total || 2_000_000_000) - offset - messages.length + index + 1
    const messageId = label(meta.id) || label(raw.id)
    const id = 'entry:claw:' + (messageId || serial)
    const tool = (r: Fields, part: number, result: boolean) => {
      const callId = label(r.toolCallId || r.tool_call_id || r.tool_use_id || r.id)
      const prior = callId && result ? calls.get(callId) : undefined
      const name = label(r.name || r.toolName || r.tool_name) || prior?.name || 'tool'
      const item: Message = prior ?? {
        id: id + ':tool:' + part,
        role: 'tool',
        time,
        name,
        text: toolTitle(name),
        callId: callId || undefined,
      }
      if (!prior) rows.push(item)
      if (!result) {
        item.args = shortResult(r.arguments ?? r.input ?? r.args)
        item.outcomeUnavailable = true
        if (callId) calls.set(callId, item)
      } else {
        const output = toolResult(r)
        item.toolFailed = output.is_error
        item.result = output.result_text
        item.text = refusedTitle(output.is_error, output.result_text) || item.text
        item.outcomeUnavailable = false
        calls.delete(callId)
      }
    }
    if (['tool', 'toolresult', 'tool_result'].includes(role)) {
      tool(raw, 0, true)
      continue
    }
    const user = role === 'user' || role === 'human'
    if (!user && role !== 'assistant') continue
    const files: NonNullable<Message['files']> = []
    function attachment(r: Fields, kind: string, metadata = false) {
      if (hidden(r) || projected(r)) return
      const source = record(r.source)
      const mime =
        string(r.mimeType ?? r.contentType ?? source.media_type) ||
        (kind.includes('image') ? 'image/png' : 'application/octet-stream')
      const name =
        safeName(
          label(r.fileName || r.name)
            .split(/[/\\]/)
            .at(-1) ?? '',
        ) || (mime.startsWith('image/') ? 'Photo' : 'Attachment')
      if (metadata && files.some((file) => file.name === name && file.mime === mime)) return
      const bytes = string(r.data ?? source.data)
      const url = bytes
        ? 'data:' + mime + ';base64,' + bytes
        : string(record(r.image_url).url ?? r.image_url ?? r.url)
      const inline =
        url.length < 4 * MiB && /^data:image\/(png|gif|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(url)
      // A server-supplied URL or path is never a local file grant.
      files.push({
        id: id + ':file:' + files.length,
        name,
        mime,
        bytes: count(r.sizeBytes),
        ...(inline ? { url } : { cached: true }),
      })
    }
    for (const [i, block] of list(display(raw)).entries()) {
      const r = record(block)
      if (hidden(r)) continue
      const kind = kindOf(r)
      if (!user && ['toolresult', 'tool_result'].includes(kind)) tool(r, i, true)
      else if (projected(r)) continue
      else if (!user && ['toolcall', 'tool_use', 'tool_call'].includes(kind)) tool(r, i, false)
      else if (
        ['image', 'image_url', 'input_image', 'file', 'document', 'attachment', 'audio', 'video'].includes(
          kind,
        )
      )
        attachment(record(r.attachment ?? r), kind)
    }
    // Stock gateways can return text alone with file descriptors alongside
    // it. Keep their names and sizes, never turn media:// URLs into Mac paths.
    if (!projected(raw)) {
      for (const file of list(meta.media).map(record))
        if (file.fileName || file.name || file.kind) attachment(file, string(file.kind), true)
    }
    const text = messageText(raw, user)
    if (text.trim() || files.length) {
      const listed = messageId && byMessage?.get(messageId)
      const reactions = rowReactions(listed ? {reactions:listed} : raw)
      const decision = user ? messageDecision(raw) : undefined
      rows.push({ id, role: user ? 'user' : 'assistant', text, time, ...reactions,
        ...(decision ? { decision, protectedTurn: true } : {}),
        ...(count(raw.row_id) ? {reactionRow:count(raw.row_id)} : {}), ...(files.length ? { files } : {}),
        // Only HQ's own Bots name the send a row came from, and whether the Bot has yet to take it up.
        ...(user && label(sent.id) ? { run: label(sent.id), ...(sent.waiting === true ? { waiting: true } : {}) } : {}) })
    }
    if (!user && raw.stopReason === 'error' && !text.trim())
      rows.push({ id: id + ':error', role: 'error', time, text: failed(raw) })
  }
  const next = count(data.nextOffset) || offset + messages.length
  const more = data.hasMore === true || (data.hasMore == null && next < total)
  return { rows, next: more && next > offset ? String(next) : undefined, reset: data.windowReset === true }
}

function readOffset(cursor?: string) {
  if (!cursor) return 0
  if (!/^\d{1,9}$/.test(cursor)) throw Error('Refresh this list before loading more.')
  return Number(cursor)
}
export function sessionRow(row: Fields, main: boolean): Listed {
  const sid = key(row)
  const source = sessionSource(row,sid)
  return {
    id: sid,
    session_id: sid,
    source,
    title: sessionTitle(row, main),
    model: modelPair(row.model, row.modelProvider).model,
    preview: preview(row),
    running: isBusy(row),
    message_count: count(row.messageCount),
    started_at: instant(row.createdAt ?? row.startedAt),
    last_active_at: timestamp(row),
    unread: row.unread === true || !!row.markedUnreadAt,
    markedUnreadAt: typeof row.markedUnreadAt === 'number' ? row.markedUnreadAt : null,
    pinned: row.pinned === true || !!row.pinnedAt,
    ...(main ? {} : { claw: sessionFacts(row, sid) }),
  }
}

const MAX_OPENED = 64
const MAX_ENTRIES = 500
const MAX_RECENT_EVENTS = 150
const GATEWAY_LIST_TTL_MS = 5000
const EVENT_COALESCE_MS = 150
const STREAM_COALESCE_MS = 20

function compactEventValue(value: unknown, depth: number, budget: { left: number }): unknown {
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') {
    if (value.length <= 2048 && value.length <= budget.left) {
      budget.left -= value.length
      return value
    }
    const take = Math.max(0, Math.min(2048, budget.left))
    budget.left -= take
    return take < value.length ? value.slice(0, take) + '…' : value
  }
  if (depth >= 5 || budget.left <= 0) return '[truncated]'
  if (Array.isArray(value)) {
    const out: unknown[] = []
    const cap = Math.min(value.length, 40)
    for (let i = 0; i < cap && budget.left > 0; i++) out.push(compactEventValue(value[i], depth + 1, budget))
    return out
  }
  if (typeof value === 'object') {
    const out: Fields = {}
    let n = 0
    for (const [k, v] of Object.entries(value as Fields)) {
      if (n++ >= 40 || budget.left <= 0) break
      out[k] = compactEventValue(v, depth + 1, budget)
    }
    return out
  }
  return undefined
}

function compactEventPayload(payload: Fields): Fields {
  return record(compactEventValue(payload, 0, { left: 8192 }))
}

type GatewayListCacheEntry = {
  epoch: string
  version: number
  at: number
  value?: Fields
  flight?: Promise<Fields>
}

// One instance and one authenticated socket per HQ window. No gateway method,
// ownership claim or filesystem path is forwarded directly from the renderer.
export class OpenClawChat {
  private wire?: Wire
  private reload = new Set<string>()
  // Only previously verified sessions can receive catch-up events. Never
  // accept a decision while a replacement socket is still proving ownership.
  private restoring = new Map<string, Pick<Session, 'profile' | 'sessionId'>>()
  private early: { sid: string; name: string; data: Fields; bytes: number; id?: string; family?: string }[] = []
  private earlyBytes = 0
  private recoveryExpiry?: ReturnType<typeof setTimeout>
  private writable = false
  private canApprove = false
  private policy: Fields = {}
  private methods = new Set<string>()
  private granted?: Set<string>
  /** What HQ's own Bots offer in chats. Never set for OpenClaw. */
  can?: HostInfo['hqCan']
  private recentEvents: ({ id: number; name: string; at: number; raw?: Fields; payload?: unknown } | undefined)[] =
    new Array(MAX_RECENT_EVENTS)
  private recentHead = 0
  private recentSize = 0
  private eventCount = 0
  private toolEvents=new Set<(name:string,payload:Fields)=>void>()
  private sideChats=new ClawSideChats()
  protected bots = new Map<string, Bot>()
  private photos = new Map<string, string>()
  private resolvedAvatars = new Map<string, { descriptor: string; image?: string }>()
  private avatarRevisions = new Map<string, string>()
  private activeUsageProfiles = new Set<string>()
  protected opened = new Map<string, Session>()
  private entries = new Map<string, Fields>()
  private rosterRows = new Map<string, Fields>()
  private approvalVersion=0
  private questionVersion=0
  private gatewayListCache = new Map<string, GatewayListCacheEntry>()
  protected approvals = new Map<string, { chat: Session; kind:ApprovalFamily; question: Question; revision?: string }>()
  protected finished = new Set<string>()
  private summaries?: { until: number; request: Promise<Fields> }
  private rosterFlight?: { directory: boolean | 'words'; promise: Promise<Bot[]>; stale?: true; next?: Promise<Bot[]> }
  private forksCache?: { store: OpenClawChat['forks']; data: Record<string, string>; hasFile: boolean }
  private refreshTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; pending?: DesktopEvent }>()
  private usageTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; accounts: boolean; pending: boolean }>()
  readonly analytics = new ClawAnalytics()
  private epoch = randomUUID()
  private wireScope: object = {}
  protected ticket = 0
  private rosterVersion = 0

  constructor(
    private make: (callbacks: Hooks) => Wire,
    private emit: (event: DesktopEvent) => void,
    private files?: Pick<Files, 'grant' | 'checkSize' | 'bytesFor'>,
  ) {}
  private newWire() {
    const epoch = this.epoch
    if (this.restoring.size) {
      clearTimeout(this.recoveryExpiry)
      this.recoveryExpiry = setTimeout(() => this.endRecovery(), 90_000)
      this.recoveryExpiry.unref?.()
    }
    return this.make({
      onEvent: (name, payload,seq) => {
        if (epoch !== this.epoch)return
        const data=record(payload)
        if (this.restoring.size && this.deferDuringRecovery(name, data)) return
        this.event(name,name==='terminal.data' && data.seq==null?{...data,seq}:data)
      },
      onClose: () => {
        if (epoch === this.epoch) this.reset(true)
      },
      onGap: () => {
        if (epoch !== this.epoch) return
        this.endRecovery()
        for(const receive of this.toolEvents) receive('connection.gap',{})
        this.approvalVersion++
        this.questionVersion++
        this.gatewayListCache.clear()
        this.approvals.clear()
        this.summaries = undefined
        for (const session of this.opened.values()) {
          if (session.run?.flushTimer) {
            clearTimeout(session.run.flushTimer)
            session.run.flushTimer = undefined
          }
          session.reactions = undefined
          session.questions?.clear()
          this.publish(session, 'session.replay_gap', {})
        }
      },
    })
  }
  private endRecovery() {
    clearTimeout(this.recoveryExpiry)
    this.early = []
    this.earlyBytes = 0
    this.restoring.clear()
  }
  private deferDuringRecovery(name: string, data: Fields) {
    const approval = /^(exec|plugin|openclaw)\.approval\.(requested|removed|resolved)$/.test(name) ||
      name === 'session.approval'
    if (!approval && name !== 'chat' && name !== 'agent') return false
    const item = name === 'session.approval' ? record(data.approval) : data
    const family = name === 'session.approval' ? (item.kind || 'exec') : name.split('.')[0]
    const kind = family === 'plugin' ? 'plugin' : family === 'openclaw' || family === 'system-agent' ? 'system-agent' : 'exec'
    const id = approval ? decisionId(item) : undefined
    const sid = string(data.sessionKey) || (approval ? decisionInfo(item, kind).sid : string(record(data.data).sessionKey))
    if (approval && id && (name.endsWith('.removed') || name.endsWith('.resolved') || data.phase === 'terminal')) {
      const kept: typeof this.early = []
      for (const x of this.early) {
        if (x.id === id && x.family === kind && (!sid || x.sid === sid)) {
          this.earlyBytes = Math.max(0, this.earlyBytes - x.bytes)
        } else {
          kept.push(x)
        }
      }
      this.early = kept
      return false
    }
    if (!this.restoring.has(sid)) return false
    // Never keep an incomplete prefix after a gap. History and supported
    // approval lists remain authoritative if a peer floods the catch-up queue.
    const bytes = Buffer.byteLength(JSON.stringify(data))
    if (this.earlyBytes + bytes > MiB || this.early.length >= 256) this.endRecovery()
    else {
      this.earlyBytes += bytes
      this.early.push({ sid, name, data, bytes, id, family: kind })
    }
    return true
  }
  private replayRecovery(chat: Session, history: Fields) {
    const prior = this.restoring.get(chat.sid)
    if (!prior) return
    this.restoring.delete(chat.sid)
    const frames: typeof this.early = []
    const remaining: typeof this.early = []
    for (const f of this.early) {
      if (f.sid === chat.sid) {
        frames.push(f)
        this.earlyBytes = Math.max(0, this.earlyBytes - f.bytes)
      } else {
        remaining.push(f)
      }
    }
    this.early = remaining
    if (!this.restoring.size) this.endRecovery()
    if (prior.profile !== chat.profile || prior.sessionId !== chat.sessionId) return
    const complete = new Set(list(history.messages).flatMap(value => {
      const row = record(value)
      const run = label(row.runId || record(row.__openclaw).runId)
      return row.role === 'assistant' && run ? [run] : []
    }))
    for (const { name, data } of frames) {
      const request = record(record(data.approval ?? data).request)
      if ([request.sessionId, data.sessionId, record(data.data).sessionId].some(id => id && id !== chat.sessionId)) continue
      if ((name === 'chat' || name === 'agent') && complete.has(label(data.runId))) continue
      this.event(name, data)
    }
  }
  private reset(notify: boolean) {
    const previous = notify ? new Map(this.restoring) : undefined
    this.endRecovery()
    if (previous) {
      this.restoring = previous
      for (const { sid, profile, sessionId, revision } of this.opened.values())
        if (revision) this.restoring.set(sid, { profile, sessionId })
    }
    for (const { run } of this.opened.values()) {
      if (run?.flushTimer) {
        clearTimeout(run.flushTimer)
        run.flushTimer = undefined
      }
    }
    for (const entry of this.refreshTimers.values()) clearTimeout(entry.timer)
    this.refreshTimers.clear()
    for (const entry of this.usageTimers.values()) clearTimeout(entry.timer)
    this.usageTimers.clear()
    this.rosterVersion++
    this.rosterFlight = undefined
    this.wire = undefined
    this.writable = false
    this.canApprove = false
    for (const { profile } of this.opened.values()) this.reload.add(profile)
    this.approvalVersion++
    this.questionVersion++
    this.gatewayListCache.clear()
    this.approvals.clear()
    this.granted=undefined
    this.sideChats=new ClawSideChats()
    this.opened.clear()
    this.entries.clear()
    this.rosterRows.clear()
    this.finished.clear()
    this.summaries = undefined
    this.forksCache = undefined
    this.analytics.clear()
    this.epoch = randomUUID()
    this.wireScope = {}
    for(const receive of this.toolEvents)receive('connection.closed',{})
    this.toolEvents.clear()
    this.recentEvents = new Array(MAX_RECENT_EVENTS)
    this.recentHead = 0
    this.recentSize = 0
    if (notify)
      for (const profile of new Set(['default', ...this.bots.keys()]))
        this.emit({ kind: 'connection', profile, state: 'offline' })
    this.bots.clear()
    this.photos.clear()
    this.resolvedAvatars.clear()
    this.avatarRevisions.clear()
    this.activeUsageProfiles.clear()
  }
  close() {
    const previous = this.wire
    this.reset(false)
    previous?.close()
  }
  hasProfile(profile: string) {
    return this.bots.has(profile)
  }
  get catalogs() {
    const profile = this.bots.keys().next().value
    if (!profile || !this.wire?.ready) return
    // The gateway advertises these methods for the connection, across agents.
    const wire = this.tools(profile)
    const canRead = (method: string) => wire.supports(method) && wire.allows('read', method)
    const canManage = (method: string) => this.methods.has(method) && wire.allows('admin', method)
    return {
      tools: [
        this.methods.has('sessions.catalog.list') && canRead('sessions.catalog.list') && 'externalSessions',
        canRead('sessions.list') && 'sessionWorkspace',
        (canRead('usage.cost') || canRead('sessions.usage')) && 'usageReport',
        canRead('sessions.list') && canRead('progressCard.get') && 'taskProgress',
        (canRead('logbook.status') || canRead('logbook.timeline')) && 'logbook',
        canRead('worktrees.list') && 'worktrees',
        (canRead('environments.list') || canManage('crabbox.images.list')) && 'cloudWorkers',
        (canRead('wiki.status') || canRead('wiki.search') || canRead('wiki.overview')) && 'wiki',
        canRead('skills.library.list') && 'skillLibrary',
        (approvalFamilies.some(k=>wire.supports(prefix(k)+'.approval.list') && wire.allows('approvals',prefix(k)+'.approval.list')) || wire.supports('approval.history') && wire.allows('approvals','approval.history')) && 'decisions',
        canRead('agents.list') && 'agentManager',
        canRead('themes.list') && 'themes',
        canManage('users.list') && 'members',
      ].filter((s): s is string => !!s),
      identity: canManage('agents.update'),
      themes: this.methods.has('themes.list') && canRead('themes.list'),
      botModel: canManage('agents.update') && canRead('agents.list') && canRead('models.list'),
      approvals: canManage('exec.approvals.get') || canManage('config.get'),
      providers: canManage('config.get') || canRead('models.authStatus'),
      usage: this.methods.has('usage.status') && canRead('usage.status'),
      agentFiles: canRead('agents.files.list'),
      agentFileContents: canRead('agents.files.list') && canRead('agents.files.get'),
      jobs: this.methods.has('cron.list') && canRead('cron.list'),
      projects: canRead('projects.list') ||
        (wire.supports('projects.searchRemote') && wire.allows('write', 'projects.searchRemote')) ||
        canManage('projects.add') || canManage('projects.register'),
      memory: canRead('memory.search'),
      channels: canRead('channels.status'),
      mcp: canRead('mcp.app.discover') || (wire.supports('config.get') && wire.allows('admin', 'config.get')),
      skills: canRead('skills.status'),
      skillSearch: canRead('skills.search'),
      skillTools: ['tools.catalog', 'tools.effective', 'skills.curator.status'].some(canRead),
      plugins: canRead('plugins.list'),
      pluginBrowse: canRead('plugins.catalog.browse'),
      pluginPages: canRead('plugins.uiDescriptors'),
    }
  }
  hasChat(profile: string, sid: string) {
    const chat = this.opened.get(sid)
    return (
      this.hasProfile(profile) && this.owned(profile, sid) && chat?.profile === profile && chat.revision > 0
    )
  }
  protected bot(profile: string) {
    const bot = this.bots.get(profile)
    if (!bot || !this.wire?.ready) throw Error('Reconnect to OpenClaw and select an available Bot.')
    return bot
  }
  private owned(profile: string, sid: string) {
    return matches(sid, profile) || (sid === 'global' && this.bots.get(profile)?.primary === true)
  }
  protected chat(profile: string, sid: string, write = false) {
    this.bot(profile)
    const chat = this.opened.get(sid)
    if (!chat || !this.hasChat(profile, sid)) throw Error(changed)
    if (write && chat.readonly) throw Error(chat.readonly)
    return chat
  }
  protected async request(method: string, params: Fields = {}, timeout?:number,progress?:(detail:string)=>void): Promise<Fields> {
    const data = await this.exact(method, params, timeout, progress)
    return Array.isArray(data)?{items:data}:record(data)
  }
  private async exact(method: string, params: Fields = {}, timeout?:number,progress?:(detail:string)=>void): Promise<unknown> {
    const wire = this.wire
    if (!wire?.ready) throw Error(changed)
    const data = await wire.request(method, params,timeout,progress)
    if (wire !== this.wire || !wire.ready) throw Object.assign(Error(changed), { code: 'CONNECTION_LOST' })
    return data
  }
  private controlUi?:string
  private greeting:import('./claw/page').ClawWire['connection']
  /** What the gateway said it runs when it connected. */
  get version() { return this.wire?.ready ? this.greeting?.server : undefined }
  tools(profile:string):import('./claw/page').ClawWire{
    this.bot(profile)
    const epoch=this.epoch
    const scope=this.wireScope
    const valid=()=>this.epoch===epoch&&!!this.wire?.ready&&this.bots.has(profile)
    const progress=(detail:string)=>{if(valid())this.emit({kind:'clawProgress',profile,detail})}
    const applySessionChange = (key: string, action: 'metadata' | 'history' | 'delete' | 'new', from?: string) => {
      if (from) this.rememberFork(key, from)
      const chat = this.opened.get(key)
      const profileId = chat?.profile || /^agent:([^:]+):/.exec(key)?.[1] || profile
      if (action !== 'new') this.entries.delete(key)
      if (chat && !chat.run) {
        if (action === 'delete') {
          chat.readonly = 'This conversation was removed on the gateway.'
          this.opened.delete(key)
        } else if (action === 'history' || action === 'metadata') {
          if (action === 'history') chat.reactions = undefined
          this.publish(chat, 'session.replay_gap', {})
        }
      }
      return profileId
    }
    return {epoch,scope,valid,controlUi:this.controlUi,connection:this.greeting,scopes:this.granted && [...this.granted],
      recentEvents:()=>{
        if (!valid() || !this.recentSize) return []
        const out: { id: number; name: string; at: number; payload: unknown }[] = []
        for (let i = 0; i < this.recentSize; i++) {
          const idx = (this.recentHead - 1 - i + MAX_RECENT_EVENTS) % MAX_RECENT_EVENTS
          const e = this.recentEvents[idx]
          if (!e) continue
          // Redact once, and only when someone reads the log.
          if (e.raw) {
            e.payload = scrub(e.raw)
            e.raw = undefined
          }
          out.push({ id: e.id, name: e.name, at: e.at, payload: e.payload })
        }
        return out
      },
      methods:()=>valid() ? [...this.methods].sort() : [],session:this.bots.get(profile)?.session,progress,
      sideChats:this.sideChats,
      changedAgent:()=>{if(valid()){this.summaries=undefined;if(this.rosterFlight)this.rosterFlight.stale=true;this.resolvedAvatars.clear();this.emit({kind:'refresh',profile})}},
      busyAgent:id=>[...this.opened.values()].some(c=>c.profile===id&&!!c.run),
      sessionBusy:key=>!!this.opened.get(key)?.run,
      changedSession:(key,action,from)=>{
        if(!valid())return
        this.summaries=undefined
        if(this.rosterFlight)this.rosterFlight.stale=true
        const profileId = applySessionChange(key, action, from)
        this.emit({kind:'refresh',profile:profileId})
      },
      changedSessions:(keys,action)=>{
        if(!valid()||!keys.length)return
        this.summaries=undefined
        if(this.rosterFlight)this.rosterFlight.stale=true
        const profiles = new Set<string>()
        for (const key of keys) profiles.add(applySessionChange(key, action))
        for (const p of profiles) this.emit({ kind: 'refresh', profile: p })
      },
      changedGroups:()=>{if(valid())this.emit({kind:'clawChange',profile,page:'sessionGroups'})},
      invalidate:page=>{if(valid())this.emit({kind:'clawChange',profile,page})},
      listen:receive=>{
        if(!valid()) throw Error(changed)
        this.toolEvents.add(receive)
        return ()=>{this.toolEvents.delete(receive)}
      },
      supports:method=>!this.methods.size||this.methods.has(method),
      allows:(grant,method)=>{
        if(!valid())return false
        const granted=this.granted
        if(!granted)return grant==='read'||grant==='write'||grant==='approvals'||grant==='questions'
        if(granted.has('operator.admin')||granted.has('operator.'+grant))return true
        if((grant==='read'||grant==='talk')&&granted.has('operator.write'))return true
        if(grant==='write'&&['sessions.create','sessions.patch','sessions.patchMany','sessions.fork','sessions.github.publish'].includes(method)&&granted.has('operator.sessions.write'))return true
        if(grant==='questions'&&method.startsWith('question.')&&(granted.has('operator.sessions.write')||granted.has('operator.write')))return true
        return grant==='read'&&(method==='session.reactions.list'||(method.startsWith('sessions.')&&!method.startsWith('sessions.catalog.')))&&(granted.has('operator.sessions.read')||granted.has('operator.sessions.write'))
      },
      request:async(method,params,timeout)=>{
        if(!valid())throw Error(changed)
        return this.request(method,params,timeout,method==='plugins.install'?progress:undefined)
      },
      exact:async(method,params,timeout)=>{
        if(!valid())throw Error(changed)
        return this.exact(method,params,timeout)
      }}
  }
  async commands({profile,sid}:Ops['clawCommands'][0]){
    const wire=this.tools(profile)
    const chat=sid?this.chat(profile,sid):undefined
    if(!wire.supports('commands.list')||!wire.allows('read','commands.list'))return []
    const result=await wire.request('commands.list',{agentId:profile,scope:'text',includeArgs:true,...(sid?{sessionKey:sid}:{})},12000)
    if(!wire.valid()||(sid&&chat!==this.opened.get(sid)))throw Error(changed)
    return commandCatalog(result.commands)
  }
  supportsSide() {
    return !this.methods.size || this.methods.has('sessions.companion.state') || this.methods.has('sessions.companion.ask')
  }
  async side(q:Ops['clawSide'][0]){
    const chat=this.chat(q.profile,q.sid,q.action!=='history')
    const wire=this.wire
    const grant=(scope:string)=>!this.granted||this.granted.has('operator.admin')||this.granted.has(scope)
    return this.sideChats.run(q,{
      supports:method=>!this.methods.size||this.methods.has(method),
      read:grant('operator.read')||grant('operator.sessions.read')||grant('operator.write'),
      write:grant('operator.write')&&this.writable&&!chat.readonly,
      current:()=>wire===this.wire&&this.hasChat(q.profile,q.sid)&&this.opened.get(q.sid)===chat,
      request:(method,params,timeout)=>this.request(method,params,timeout)
    })
  }
  async usageLimits({ profile }: Ops['clawUsage'][0]) {
    const wire = this.tools(profile)
    this.activeUsageProfiles.add(profile)
    if (!this.methods.has('usage.status') || !wire.allows('read', 'usage.status'))
      throw Error('This OpenClaw gateway does not offer usage limits.')
    try {
      const status = await wire.request('usage.status', {}, 15000)
      if (!wire.valid()) throw Error(changed)
      return { ...openClawLimits(status), silent: openClawSilent(status) }
    } catch {
      throw Error('OpenClaw usage limits are unavailable. Refresh to try again.')
    }
  }
  jobAttention(profiles: unknown) {
    const primary = [...this.bots.values()].find((bot) => bot.primary)?.id ?? this.bots.keys().next().value ?? 'main'
    return clawJobs(this.tools(primary), profiles, primary)
  }
  async readSection(q:Ops['clawRead'][0]){
    const tools=this.tools(q.profile)
    const wire=this.wire
    return clawSection((method,params)=>{
      if(wire!==this.wire||!tools.valid())throw Error(changed)
      if(this.methods.size&&!this.methods.has(method))throw Error('This OpenClaw gateway does not offer this section.')
      if(!tools.allows('read',method)&&!(method==='device.pair.list'&&tools.allows('pairing',method)))
        throw Error('Check this device’s permissions in OpenClaw.')
      return this.request(method,params)
    },q)
  }
  private async listings(args: Fields) {
    const data = await this.request('sessions.list', {
      rowMode: 'compact',
      includeDerivedTitles: true,
      includeLastMessage: true,
      ...args,
    })
    if (!Array.isArray(data.sessions)) throw Error('OpenClaw couldn’t load the chat list.')
    return data
  }
  async sidebar(current: () => boolean): Promise<SidebarBatch> {
    const data = await this.listings({ limit: 300, includeGlobal: true, includeLastMessage: false })
    if (!current()) throw Error(changed)
    const sessions = list(data.sessions)
    const groups = new Map<string, Listed[]>()
    const primary = [...this.bots.values()].find(bot => bot.primary)?.id
    for (const row of sessions.slice(0, 300).map(record)) {
      const sid = key(row)
      const profile = sid === 'global' ? primary : /^agent:([^:]+):/.exec(sid)?.[1]
      if (!profile || !this.bots.has(profile) || !this.owned(profile, sid)) continue
      if (!visibleLinkedChat(row, profile) || hidden(row) || sessionWake(row) > Date.now()) continue
      const group = groups.get(profile) ?? []
      group.push(this.listed(row, sid === this.bots.get(profile)?.session))
      groups.set(profile, group)
    }
    const rows: SidebarBatch['rows'] = new Map()
    for (const [profile, group] of groups) rows.set(profile, sidebarRows(group, profile, this.bots.get(profile)?.session))
    return { rows, partial: !!data.hasMore || count(data.total) > sessions.length || sessions.length >= 300 }
  }
  /** The listed chats of the last roster, with who is working. Opens none of them. */
  async activity() {
    const primary = [...this.bots.values()].find(bot => bot.primary)?.id
    return list((await this.summariesForRoster()).sessions).map(record).flatMap(row => {
      const sid = key(row)
      const profile = sid === 'global' ? primary : /^agent:([^:]+):/.exec(sid)?.[1]
      if (!profile || !this.bots.has(profile) || !this.owned(profile, sid) || !visibleLinkedChat(row, profile) || hidden(row)) return []
      return [{ sid, profile, main: sid === this.bots.get(profile)?.session, busy: isBusy(row), at: timestamp(row), preview: preview(row) }]
    })
  }
  private summariesForRoster() {
    if (!this.summaries || this.summaries.until < Date.now()) {
      const request = this.listings({ limit: 300, includeGlobal: true })
      this.summaries = { request, until: Date.now() + 1500 }
      void request.catch(() => {
        if (this.summaries?.request === request) this.summaries = undefined
      })
    }
    return this.summaries.request
  }
  private cachedAvatarRevision(image: string) {
    let rev = this.avatarRevisions.get(image)
    if (!rev) {
      rev = avatarRevision(image)
      if (this.avatarRevisions.size >= 64) this.avatarRevisions.delete(this.avatarRevisions.keys().next().value!)
      this.avatarRevisions.set(image, rev)
    }
    return rev
  }

  /** A chat as the lists show it. */
  protected listed(row: Fields, main: boolean): Listed {
    return sessionRow(row, main)
  }
  protected rememberEntry(sid: string, row: Fields) {
    this.entries.delete(sid)
    this.entries.set(sid, row)
    while (this.entries.size > MAX_ENTRIES) {
      let dropped = false
      for (const candidate of this.entries.keys()) {
        if (!this.opened.has(candidate)) {
          this.entries.delete(candidate)
          dropped = true
          break
        }
      }
      if (!dropped) {
        this.entries.delete(this.entries.keys().next().value!)
      }
    }
  }

  private pruneOpened() {
    if (this.opened.size <= MAX_OPENED) return
    for (const [sid, chat] of this.opened) {
      if (this.opened.size <= MAX_OPENED) break
      const active =
        !!chat.run ||
        !!chat.submitting ||
        !!chat.preparing ||
        !!chat.questions?.prompts().length ||
        [...this.approvals.values()].some((entry) => entry.chat === chat)
      if (!active) {
        this.clearRequests(chat)
        this.opened.delete(sid)
      }
    }
  }

  closeChat(sid: string) {
    const chat = this.opened.get(sid)
    if (!chat || chat.run || chat.submitting || chat.preparing) return
    this.clearRequests(chat)
    this.opened.delete(sid)
  }

  async roster(q: Ops['roster'][0] = {}, directory: boolean | 'words' = false): Promise<Bot[]> {
    const under = this.rosterFlight
    if (!q.restart && !q.start && under && under.directory === directory) {
      if (!under.stale) return under.promise
      // Something changed after that read began, so its answer may miss it. Read once more, after it.
      const { epoch } = this
      return (under.next ??= under.promise.catch(() => {}).then(() => {
        if (this.epoch !== epoch) throw Error(changed)
        return this.roster({}, directory)
      }))
    }
    const flight: NonNullable<OpenClawChat['rosterFlight']> = {
      directory,
      promise: this.loadRoster(q, directory),
    }
    this.rosterFlight = flight
    return flight.promise.finally(() => {
      if (this.rosterFlight === flight) this.rosterFlight = undefined
    })
  }

  private async loadRoster(q: Ops['roster'][0] = {}, directory: boolean | 'words' = false): Promise<Bot[]> {
    if (q.restart || q.start) this.close()
    const version = ++this.rosterVersion
    const wire = (this.wire ??= this.newWire())
    const hello = await wire.connect()
    if (wire !== this.wire || version !== this.rosterVersion) throw Error(changed)
    this.policy = record(hello.policy)
    this.controlUi = string(hello.controlUi) || undefined
    const tick = this.policy.tickIntervalMs
    const granting = record(hello.auth)
    this.greeting = {protocol:typeof hello.protocol==='number'?hello.protocol:undefined,server:string(record(hello.server).version)||undefined,
      method:string(granting.method)||undefined,role:string(granting.role)||undefined,tick:typeof tick==='number'&&Number.isFinite(tick)?tick:undefined}
    this.methods = new Set(list(record(hello.features).methods).map(string))
    this.can = this.anytime ? hqCan(hello.features) : undefined
    const scopes = record(hello.auth).scopes
    this.granted=Array.isArray(scopes)?new Set(scopes.map(string)):undefined
    const legacyOrAdmin = !Array.isArray(scopes) || scopes.includes('operator.admin')
    this.writable =
      legacyOrAdmin || scopes.includes('operator.write') || scopes.includes('operator.sessions.write')
    this.canApprove = this.writable && (legacyOrAdmin || scopes.includes('operator.approvals'))
    const [response, summaries] = await Promise.all([
      this.request('agents.list'),
      (directory
        ? this.listings({
            limit: 300,
            includeGlobal: true,
            includeDerivedTitles: false,
            // The shared Bots list shows last messages. Every other directory leaves them out.
            includeLastMessage: directory === 'words',
            includeActivitySummary: false,
          })
        : this.summariesForRoster()
      ).catch(() => undefined),
    ])
    if (version !== this.rosterVersion) throw Error(changed)
    const primary = label(response.defaultId) || 'main'
    const suffix = (label(response.mainKey) || 'main').replace(/^agent:[^:]+:/, '')
    const byKey = new Map(
      list(summaries?.sessions)
        .map(record)
        .map((row) => [key(row), row]),
    )
    const bots = new Map<string, Bot>()
    const photos = new Map<string, string>()
    const unresolved: Array<{ id: string; descriptor: string }> = []
    for (const agent of list(response.agents).map(record)) {
      const id = string(agent.id)
      if (!validAgentId(id) || bots.has(id) || (agent.kind === 'system' && id !== primary)) continue
      const identity = record(agent.identity)
      const sid = 'agent:' + id + ':' + suffix
      if (!matches(sid, id)) continue
      const row = byKey.get(sid)
      const summary = row && !wrongAgent(row.agentId, id) ? row : {}
      let image = avatarOf(identity)
      if (image) {
        photos.set(id, image)
      } else if (
        (identity.avatarUrl || Array.from(label(identity.avatar)).length > 1) &&
        this.methods.has('agent.identity.get') &&
        (legacyOrAdmin ||
          this.granted?.has('operator.read') ||
          this.granted?.has('operator.write') ||
          this.granted?.has('operator.sessions.read') ||
          this.granted?.has('operator.sessions.write'))
      ) {
        const descriptor = JSON.stringify([identity.avatarUrl ?? null, identity.avatar ?? null])
        const cached = this.resolvedAvatars.get(id)
        if (cached && cached.descriptor === descriptor) {
          if (cached.image) {
            image = cached.image
            photos.set(id, image)
          }
        } else {
          unresolved.push({ id, descriptor })
        }
      }
      const bot = toBot({
        name: id,
        path: '',
        display_name: (label(identity.name) || label(agent.name) || id).slice(0, 160),
        description: (label(identity.theme) || label(agent.description)).slice(0, 500),
        ...modelPair(agent.model),
        is_default: id === primary,
      })
      bots.set(id, {
        ...bot,
        primary: id === primary,
        ...(id === primary ? { gatewayReadOnly: !this.writable } : {}),
        pinned: id === primary,
        session: sid,
        photo: photos.has(id),
        ...(image ? {avatarRevision:this.cachedAvatarRevision(image)} : {}),
        preview: directory === true ? '' : preview(summary),
        lastActive: timestamp(summary),
      })
    }
    if (!bots.size) throw Object.assign(Error('No Bots are available on this OpenClaw gateway. Check your account access.'), { code: 'NO_AGENTS' })
    // Resolve gateway paths through the authenticated connection. Never load
    // a gateway-supplied URL directly or issue an unbounded fan-out.
    if (unresolved.length) {
      const queue = unresolved.values()
      await Promise.all(Array.from({length: Math.min(4, unresolved.length)}, async()=>{
        for (const { id, descriptor } of queue) {
          const fresh = await this.request('agent.identity.get', {agentId:id}, 3000).catch(()=>undefined)
          if (version !== this.rosterVersion) throw Error(changed)
          if (!fresh || wrongAgent(fresh.agentId, id)) continue
          const image = avatarOf(fresh)
          this.resolvedAvatars.set(id, { descriptor, image: image || undefined })
          if (!image) continue
          photos.set(id,image)
          Object.assign(bots.get(id)!, {photo:true,avatarRevision:this.cachedAvatarRevision(image)})
        }
      }))
      if (version !== this.rosterVersion) throw Error(changed)
    }
    // A gateway can filter the default agent out of this device's roster.
    // Never assign the global session to another agent in that case.
    if (!bots.has(primary)) bots.values().next().value!.gatewayReadOnly = !this.writable
    if (bots.get(primary)?.primary !== true) this.entries.delete('global')
    this.bots = bots
    for (const [sid, ref] of this.restoring)
      if (!bots.has(ref.profile) || !this.owned(ref.profile, sid)) this.restoring.delete(sid)
    if (!this.restoring.size) this.endRecovery()
    if (!directory) this.rosterRows = byKey
    this.photos = photos
    for (const [sid, chat] of this.opened) {
      if (bots.has(chat.profile) && this.owned(chat.profile, sid)) continue
      this.clearRequests(chat)
      this.opened.delete(sid)
      this.entries.delete(sid)
    }
    // A roster refresh normally reloads only the focused tab. Resume the
    // other open chats from the new socket before accepting further writes.
    for (const profile of this.reload)
      if (bots.has(profile)) this.emit({ kind: 'connection', profile, state: 'online' })
    this.reload.clear()
    return [...bots.values()].sort((a, b) => Number(b.primary) - Number(a.primary))
  }
  async preview({ profile }: Ops['preview'][0]): Promise<Partial<Bot>> {
    const sid = this.bot(profile).session!
    const data = await this.summariesForRoster()
    const row = list(data.sessions)
      .map(record)
      .find((r) => key(r) === sid && !wrongAgent(r.agentId, profile))
    return row ? { session: sid, preview: preview(row), lastActive: timestamp(row) } : {}
  }
  async sessions({ profile, scope, query, cursor }: Ops['sessions'][0], linked = false): Promise<Ops['sessions'][1]> {
    const bot = this.bot(profile)
    const offset = readOffset(cursor)
    const live = scope === 'live'
    // Linked history searches its verified directory locally. An index-only
    // message hit must never make a hidden session selectable.
    const search = linked ? '' : label(query).slice(0, 256)
    // Keep the compact title/metadata list and use the message index only for
    // an explicit search. A search snippet never replaces stored chat metadata.
    const snippets = new Map<string,Fields>()
    // Top-level agentId requires explicit sessionKeys. Use the list scope for transcript search.
    const searchScope = { agentId: profile, ...(bot.primary ? { includeGlobal: true } : {}) }
    const index = search && !offset && (!scope || scope==='stored') && this.methods.has('sessions.search')
      ? this.request('sessions.search', { query: search, scope: searchScope, limit: 25 }, 12000).catch(() => undefined)
      : undefined
    const [data,matches] = await Promise.all([this.listings({
      ...searchScope,
      limit: live ? 200 : 75,
      offset,
      ...(live ? { activeOnly: true } : {}),
      ...(scope === 'archived' ? { archived: true } : {}),
      ...(scope === 'pinned' ? { pinned: true } : {}),
      ...(search ? { search } : {}),
    }),index])
    const searchResults = list(matches?.results).slice(0, 25).map(record)
    const excluded = new Set(
      [
        ...list(matches?.sessions).map(record).filter((row) => wrongAgent(row.agentId, profile)).map(key),
        ...list(data.sessions).map(record).filter((row) => wrongAgent(row.agentId, profile)).map(key),
        ...searchResults.filter((row) => wrongAgent(row.agentId, profile)).map((row) => string(row.sessionKey || row.sessionId)),
      ].filter(Boolean),
    )
    for (const result of searchResults) {
      const sid=string(result.sessionKey||result.sessionId)
      if (!this.owned(profile, sid) || excluded.has(sid) || snippets.has(sid)) continue
      if (wrongAgent(result.agentId, profile)) continue
      const excerpt=preview({preview:string(result.snippet)})
      if(!excerpt)continue
      snippets.set(sid,{key:sid,agentId:profile,source:result.source,updatedAt:result.timestamp,preview:excerpt})
    }
    const rows = list(data.sessions)
    const sessions: Listed[] = []
    for (const row of rows.map(record)) {
      const sid = key(row)
      if (!this.owned(profile, sid) || excluded.has(sid) || wrongAgent(row.agentId, profile)) continue
      if (linked && (!visibleLinkedChat(row, profile) || hidden(row))) continue
      // The full list keeps a snoozed chat, marked with its wake time, for the Snoozed section.
      const asleep = sid !== bot.session && sessionWake(row)>Date.now()
      if (asleep && !search && (linked || live || scope === 'unread' || scope === 'pinned')) continue
      const info = this.listed(row, sid === bot.session)
      if (
        (live && !info.running) ||
        (scope === 'unread' && !info.unread) ||
        (scope === 'pinned' && !info.pinned)
      )
        continue
      this.rememberEntry(sid, row)
      const snippet=snippets.get(sid)
      if(snippet)info.preview=string(snippet.preview)
      snippets.delete(sid)
      sessions.push(info)
    }
    for(const [sid,match] of snippets){
      const prior=this.entries.get(sid)
      const row={...match,...(wrongAgent(prior?.agentId,profile)?{}:prior),key:sid}
      const info=this.listed(row,sid===bot.session)
      info.preview=string(match.preview)
      if(!title(row)&&sid!==bot.session){
        info.title=info.preview
        info.snippetTitle=true
      }
      sessions.push(info)
    }
    const next = count(data.nextOffset) || offset + rows.length
    const more = data.hasMore === true || (linked && data.hasMore == null &&
      (count(data.total) ? next < count(data.total) : count(data.nextOffset) > offset))
    if (linked && more && next <= offset) throw Error('The chat list changed. Refresh to try again.')
    return {
      scope: live ? 'live' : 'stored',
      sessions,
      next_cursor: !live && more && next > offset ? String(next) : undefined,
    }
  }

  private session(profile: string, sid: string) {
    if (!this.owned(profile, sid)) throw Error(changed)
    const current = this.opened.get(sid)
    if (current && current.profile !== profile) throw Error(changed)
    const chat: Session = current ?? { sid, profile, generation: 0, revision: 0, seq: 0 }
    this.opened.delete(sid)
    this.opened.set(sid, chat)
    this.pruneOpened()
    return chat
  }
  private async read(profile: string, sid: string, params: Fields) {
    if (!this.owned(profile, sid)) throw Error(changed)
    const data = await this.request('chat.history', { sessionKey: sid, agentId: profile, ...params })
    const info = record(data.sessionInfo)
    if (
      (data.sessionKey && data.sessionKey !== sid) ||
      (key(info) && key(info) !== sid) ||
      wrongAgent(info.agentId, profile) ||
      wrongAgent(data.agentId, profile)
    )
      throw Error(changed)
    return data
  }
  protected async readPage(profile: string, sid: string, offset: number, chat?: Session) {
    const method = 'session.reactions.list'
    const canRead = this.methods.has(method) && this.tools(profile).allows('read', method)
    const cached = offset > 0 ? chat?.reactions : undefined
    const [data, result] = await Promise.all([
      this.read(profile, sid, { limit: 90, offset }),
      canRead && !cached ? this.request(method, { sessionKey: sid }, 2000).catch(() => undefined) : undefined,
    ])
    const dataSessionId = label(data.sessionId) || undefined
    if (cached && (!cached.sessionId || !dataSessionId || cached.sessionId === dataSessionId)) {
      return { data, page: transcript(data, offset, cached.badges, row => this.rowFailure(row)) }
    }
    let resolved = result
    if (canRead && cached && dataSessionId && cached.sessionId && cached.sessionId !== dataSessionId) {
      resolved = await this.request(method, { sessionKey: sid }, 2000).catch(() => undefined)
    }
    const badges = new Map<string, unknown[]>()
    if (
      resolved &&
      (!resolved.sessionKey || resolved.sessionKey === sid) &&
      !wrongAgent(resolved.agentId, profile) &&
      (!resolved.sessionId || resolved.sessionId === data.sessionId)
    ) {
      for (const item of list(resolved.reactions).slice(0, 5000).map(record)) {
        const id = label(item.messageId)
        if (!id) continue
        const values = badges.get(id) ?? []
        if (values.length < 500)
          values.push(...(Array.isArray(item.reactions) ? item.reactions.slice(0, 500) : [item]))
        badges.set(id, values)
      }
      if (chat) chat.reactions = { sessionId: dataSessionId, badges }
    } else if (chat && offset === 0) {
      chat.reactions = undefined
    }
    const page = transcript(data, offset, badges, row => this.rowFailure(row))
    // A failed reply of HQ's own Bot that nobody wrote after can still be tried again once the chat is reopened.
    const last = this.anytime && !offset ? page.rows.findLast(row => row.role !== 'note') : undefined
    if (last?.role === 'error') last.recovery = recoveryKind(last.text)
    return { data, page }
  }
  private canReact(profile:string) {
    return this.writable && this.methods.has('message.react') && this.tools(profile).allows('write','message.react')
  }
  async history({ profile, sid, cursor }: Ops['history'][0]): Promise<Page> {
    const chat = this.chat(profile, sid)
    const offset = readOffset(cursor)
    const { data, page } = await this.readPage(profile, sid, offset, chat)
    if (chat.sessionId && data.sessionId && data.sessionId !== chat.sessionId) throw Error(changed)
    return page
  }
  // Progress is a separate session resource, not part of chat.history.
  // A change event is only a hint to re-read the authenticated resource.
  private refreshProgress(chat: Session): Promise<void> {
    if (chat.progressFlight) {
      chat.progressDirty = true
      return chat.progressFlight
    }
    const run = this.fetchProgress(chat).finally(() => {
      if (chat.progressFlight === run) chat.progressFlight = undefined
      if (chat.progressDirty && this.opened.get(chat.sid) === chat && this.wire?.ready) {
        chat.progressDirty = false
        void this.refreshProgress(chat).catch(() => {})
      }
    })
    chat.progressFlight = run
    return run
  }
  private async fetchProgress(chat: Session) {
    const method = 'progressCard.get'
    if (!this.methods.has(method) || !this.tools(chat.profile).allows('read',method)) return
    const ref = { sessionKey: chat.sid, agentId: chat.profile }
    const read = chat.progressRead = ++this.ticket
    const session = chat.sessionId
    const result = await this.request(method, ref, 12000)
    if (this.opened.get(chat.sid) !== chat || read !== chat.progressRead || session !== chat.sessionId ||
        !matchesBoard(ref, result) || hidden(result) || projected(result) || (result.sessionId && result.sessionId !== session)) return
    const card = record(result.card)
    if (result.card === null) {
      chat.progress = undefined
    } else {
      if (!Object.keys(card).length || hidden(card) || projected(card) || !matchesBoard(ref,card) ||
          (card.sessionId && card.sessionId !== session)) return
      const revision = count(card.revision) || 1
      if (revision < (chat.progress?.revision ?? 0)) return
      const todos = list(card.steps).slice(0, 200).flatMap(value => {
        const step = record(value)
        const content = label(step.step)
        return !hidden(step) && !projected(step) && content ? [{content: content.slice(0,1500), status: label(step.status) || 'pending'}] : []
      })
      chat.progress = { revision, todos, markdown: string(card.markdown).slice(0,16000), updatedAt: millis(card.updatedAt) }
    }
    this.publish(chat, 'openclaw.progress', chat.progress ? {...chat.progress} : { cleared: true })
  }

  private cachedGatewayList(method: string, getVersion: () => number, timeout = 10000): Promise<Fields> {
    const epoch = this.epoch
    const version = getVersion()
    const now = Date.now()
    const existing = this.gatewayListCache.get(method)
    if (existing && existing.epoch === epoch && existing.version === version) {
      if (existing.flight) return existing.flight
      if (existing.value && now - existing.at < GATEWAY_LIST_TTL_MS) return Promise.resolve(existing.value)
    }
    const flight = this.request(method, {}, timeout)
      .then((data) => {
        const cur = this.gatewayListCache.get(method)
        if (this.epoch === epoch && getVersion() === version && cur?.flight === flight) {
          this.gatewayListCache.set(method, { epoch, version, at: Date.now(), value: data })
        }
        return data
      })
      .catch((err) => {
        const cur = this.gatewayListCache.get(method)
        if (cur?.flight === flight) this.gatewayListCache.delete(method)
        throw err
      })
    this.gatewayListCache.set(method, { epoch, version, at: now, flight })
    return flight
  }

  async open({ profile, sid: explicit }: Ops['open'][0], linked = false): Promise<Chat> {
    const bot = this.bot(profile)
    const sid = explicit || bot.session!
    const chat = this.session(profile, sid)
    const reading = (chat.reading = ++this.ticket)
    const start = chat.seq
    const working = chat.run?.id
    try {
      const {data,page} = await this.readPage(profile,sid,0,chat)
      if (chat !== this.opened.get(sid) || chat.reading !== reading) throw Error(changed)
      const info = record(data.sessionInfo)
      if (linked && (!visibleLinkedChat(info, profile) || hidden(info))) throw Error(changed)
      // Open tabs can resume before the Sessions drawer reloads. The compact
      // roster already has their titles, even when chat.history omits them.
      const row = this.entries.get(sid) ?? this.rosterRows.get(sid)
      if (linked && row && (!visibleLinkedChat(row, profile) || hidden(row))) throw Error(changed)
      const listed =
        row &&
        !wrongAgent(row.agentId, profile) &&
        (!row.sessionId || !data.sessionId || row.sessionId === data.sessionId)
          ? row
          : {}
      const defaults = record(data.defaults)
      const current = info.model ? info : listed.model ? listed : defaults.model ? defaults : bot
      const selected = modelPair(current.model, record(current).modelProvider ?? current.provider)
      const sessionId = label(data.sessionId || info.sessionId || listed.sessionId)
      if (chat.sessionId && sessionId && sessionId !== chat.sessionId) {
        this.finish(chat)
        chat.progress = undefined
      }
      chat.sessionId = sessionId || undefined
      chat.lifecycle = label(info.lifecycleRevision) || undefined
      chat.model = selected.model
      chat.provider = selected.provider
      chat.revision = ++this.ticket
      const archived = (info.archived ?? listed.archived) === true
      chat.readonly = archived
        ? 'Restore this chat before sending a message.'
        : !this.writable ||
            (info.readOnly ?? listed.readOnly) === true ||
            (info.sendPolicy ?? listed.sendPolicy) === 'deny'
          ? readOnly
          : undefined

      // Events delivered while the renderer is loading are replayed there.
      // Don't let a stale history response resurrect a run that just finished.
      const seq = chat.seq
      const pending = record(data.inFlightRun)
      const now = label(pending.runId)
      // HQ's own Bots run in this process, so what they say about a reply under way is newer than every event so far.
      const newest = this.anytime && !!now && (!working || working === now) && (!chat.run || chat.run.id === now)
      if (seq === start || newest) {
        const currentIds = list(info.activeRunIds)
        const run = label(pending.runId) || (currentIds.length === 1 ? label(currentIds[0]) : '')
        if (run && !this.finished.has(run)) {
          if (chat.run && chat.run.id !== run) this.finish(chat)
          const active = this.start(chat, run)
          let text = textOf(pending)
          // The page has what it said above a message it took up, and `steps` what it said and did since.
          if (active && this.anytime) {
            const { rows, said } = soFar(pending, this.liveSteps(chat, pending))
            page.rows.splice(waitingFrom(page.rows), 0, ...rows)
            active.beforeTool = reply(text.slice(0, said), true).trimEnd() || undefined
            if (rows.length && !text.slice(said).trim()) {
              // Its words all stand above its last step. A new one starts a bubble of its own.
              active.raw = text
              active.shown = ''
              active.cleaner?.reset()
              text = ''
            }
          }
          if (active && text && text.startsWith(active.raw)) this.stream(chat, active, text, true)
        } else if (info.hasActiveRun === false && chat.run) this.finish(chat)
      }
      this.replayRecovery(chat, data)
      this.restoreApprovals(chat)
      chat.questions ??= new ChatQuestions(
        chat,
        (method, params) => this.request(method, params),
        (method) => this.opened.get(sid) === chat && !chat.readonly && this.writable &&
          this.methods.has(method) && this.tools(profile).allows('questions', method),
        (request) => this.emit({ kind: 'request', profile, sid, request }),
        (id, replied) => this.publish(chat, 'request.cancel', { prompt_id: id, ...(replied ? { replied } : {}) }),
        () => this.cachedGatewayList('question.list', () => this.questionVersion, 10000),
        () => {
          this.questionVersion++
          this.gatewayListCache.delete('question.list')
        },
      )
      if (chat.readonly) chat.questions.clear()
      else void chat.questions.restore().catch(() => {})
      void this.refreshProgress(chat).catch(() => {})
      const prompts = [...this.approvals.values()].flatMap((entry) =>
        entry.chat === chat && (entry.question.expiresAt ?? 0) > Date.now() ? [entry.question] : [],
      )
      return {
        ...page,
        sid,
        todos: chat.progress,
        source: mergeSession(
          { source: sessionSource(listed, sid) },
          { source: sessionSource({ ...listed, ...info }, sid) },
        ).source,
        title: sessionTitle({ ...listed, ...info }, sid === bot.session),
        parent: this.parentOf({ ...listed, ...info }, profile, sid),
        messageCount: count(info.messageCount ?? listed.messageCount) || undefined,
        running: !!chat.run,
        revision: chat.revision,
        generation: chat.generation,
        seq: newest ? seq : start,
        epoch: this.epoch,
        ...selected,
        modelSession: true,
        reactionsMissing: !this.canReact(profile),
        archived,
        readonly: chat.readonly,
        reasoning: effort(info.thinkingLevel ?? data.thinkingLevel ?? listed.thinkingLevel) || undefined,
        contextLength: count(info.contextWindow ?? defaults.contextWindow) || undefined,
        usage: usage(info.usage ?? info),
        prompts: [...prompts, ...chat.questions.prompts()],
        queued: [],
      }
    } catch (error) {
      if (!chat.revision && chat.reading === reading && this.opened.get(sid) === chat) {
        this.opened.delete(sid)
        this.clearRequests(chat)
      }
      throw error
    }
  }

  /** The rows of `inFlightRun.steps`, by the ids history has. */
  protected liveSteps(_chat: Session, pending: Fields) {
    return transcript({ messages: list(pending.steps) }, 0, new Map(), (row) => this.rowFailure(row)).rows
  }

  /** Which chat each fork made on this Mac came from. Some gateways leave it out of the list. */
  forks?: {
    read(): Record<string, string> | undefined
    save(value: Record<string, string>): void
    assertUnlocked?(): void
  }
  private forkParents() {
    if (!this.forks) return {}
    if (this.forksCache && this.forksCache.store === this.forks) {
      try {
        if (this.forksCache.hasFile) this.forks.assertUnlocked?.()
        return this.forksCache.data
      } catch {
        return {}
      }
    }
    try {
      const raw = this.forks.read()
      const data = record(raw) as Record<string, string>
      this.forksCache = { store: this.forks, data, hasFile: raw !== undefined }
      return data
    } catch {
      return {}
    }
  }
  private rememberFork(key: string, from: string) {
    const saved = Object.entries(this.forkParents()).filter(([child]) => child !== key)
    const next = Object.fromEntries([...saved, [key, from]].slice(-200))
    try {
      this.forks?.save(next)
      if (this.forks) this.forksCache = { store: this.forks, data: next, hasFile: true }
    } catch {
      // The fork itself is safe. Only the way back may be missing on this gateway.
    }
  }
  /** The chat a side chat was spawned or forked from. A name is only given to a chat this Bot owns. */
  private parentOf(row: Fields, profile: string, sid: string): Chat['parent'] {
    const main = this.bots.get(profile)?.session
    if (sid === main) return
    const parent =
      [row.parentSessionKey, row.spawnedBy, row.forkedFrom, row.forkedFromSessionKey, row.forkOf]
        .map(label)
        .find(Boolean) || label(this.forkParents()[sid])
    if (!parent || parent === sid || !this.owned(profile, parent)) return
    if (parent === main) return { sid: parent, main: true }
    const listed = this.entries.get(parent) ?? this.rosterRows.get(parent)
    return { sid: parent, main: false, title: listed ? sessionTitle(listed, false) : undefined }
  }

  protected async patch(profile: string, sid: string, changes: Fields) {
    this.bot(profile)
    if (!this.writable) throw Error(readOnly)
    const listed = this.entries.get(sid)
    const current = this.opened.get(sid)
    if (!this.owned(profile, sid) || (!listed && !current)) throw Error(changed)
    const sessionId = current?.sessionId || label(listed?.sessionId)
    const revision = current?.lifecycle || label(listed?.lifecycleRevision)
    const response = await this.request('sessions.patch', {
      key: sid,
      agentId: profile,
      ...(sessionId ? { expectedSessionId: sessionId } : {}),
      ...(revision ? { expectedLifecycleRevision: revision } : {}),
      ...changes,
    })
    if (response.ok === false || response.applied === false || (key(response) && key(response) !== sid))
      throw Error(changed)
    const entry = record(response.entry)
    const savedSessionId = label(entry.sessionId) || sessionId
    this.rememberEntry(sid, {
      ...listed,
      ...changes,
      ...(changes.unread === false ? { markedUnreadAt: null } : {}),
      ...entry,
      key: sid,
      ...(savedSessionId ? { sessionId: savedSessionId } : {}),
    })
    this.summaries = undefined
    this.emit({ kind: 'refresh', profile })
  }
  async rename({ profile, sid, title, listed, archived }: Ops['rename'][0]) {
    if (
      !label(title) ||
      title.length > 120 ||
      label(title).toLowerCase() === mainTitle.toLowerCase() ||
      this.bot(profile).session === sid
    )
      throw Error('Choose another chat title, up to 120 characters.')
    if (listed) {
      const row = this.entries.get(sid)
      if (!row || (row.archived && archived !== true) || this.opened.get(sid)?.run) throw Error(changed)
      checkListed(listed, this.listed(row, false))
    }
    await this.patch(profile, sid, { label: title.trim() })
    return title.trim()
  }
  async sessionAction(q: Ops['sessionAction'][0]): Promise<Ops['sessionAction'][1]> {
    const { profile, sid, action } = q
    const chat = this.opened.get(sid)
    const row = this.entries.get(sid)
    if (sid === this.bot(profile).session || chat?.run && !allowedWhileWorking(action) || !row) throw Error(changed)
    checkListed(q.listed, this.listed(row, false), action)
    const patch =
      action === 'archive' || action === 'restore'
        ? { archived: action === 'archive' }
        : action === 'pin' || action === 'unpin'
          ? { pinned: action === 'pin' }
          : action === 'read' || action === 'unread'
            ? action === 'unread'
              ? { unread: true }
              : {
                  unread: false,
                  // A read acknowledgement must not erase another device’s newer unread mark.
                  expectedMarkedUnreadAt:
                    q.listed?.markedUnreadAt !== undefined
                      ? q.listed.markedUnreadAt
                      : (row.markedUnreadAt ?? null),
                }
            : undefined
    if (!patch) throw Error(unavailable)
    await this.patch(profile, sid, patch)
    if (chat && action === 'archive') chat.readonly = 'Restore this chat before sending a message.'
    if (chat && action === 'restore') {
      const updated = this.entries.get(sid) ?? row
      chat.readonly = updated.archived === true
        ? 'Restore this chat before sending a message.'
        : !this.writable || updated.readOnly === true || updated.sendPolicy === 'deny'
          ? readOnly
          : undefined
    }
    return { revision: chat?.revision ?? 0, generation: chat?.generation ?? 0 }
  }
  private async models(profile: string, sid?: string) {
    const selected = sid ? this.chat(profile, sid) : this.bot(profile)
    const data = await this.request('models.list', {
      agentId: profile,
      ...(sid ? { sessionKey: sid } : {}),
      includeDetails: true,
    })
    return catalog(data, selected)
  }
  private async selection(
    profile: string,
    sid: string | undefined,
    model: string,
    provider: string,
    level?: string,
  ) {
    return modelSelection(await this.models(profile, sid), model, provider, level)
  }
  async modelControls({ profile, sid }: Ops['modelControls'][0]): Promise<Ops['modelControls'][1]> {
    this.chat(profile, sid)
    return { canFast: false }
  }
  async modelChange(q: Ops['modelChange'][0]): Promise<Ops['modelChange'][1]> {
    const { profile, sid } = q
    if (q.action !== 'model' && q.action !== 'reset') throw Error(unavailable)
    const chat = this.chat(profile, sid, true)
    // A choice made while a reply runs is for the next one, so the chat may have moved on since.
    const moved = () => q.waiting !== true &&
      (!!chat.run || chat.generation !== q.generation || chat.revision !== q.revision)
    if (moved()) throw Error(changed)
    const selection =
      q.action === 'reset'
        ? { model: null }
        : await this.selection(profile, sid, q.model, q.provider, q.effort)
    if (moved() || this.chat(profile, sid, true) !== chat) throw Error(changed)
    const deferred = !!chat.run
    await this.patch(profile, sid, selection)
    chat.revision = ++this.ticket
    return q.action === 'model' ? { model: q.model, provider: q.provider, ...(deferred && { deferred }) } : {}
  }
  async sessionChange(q: Ops['sessionChange'][0]): Promise<Ops['sessionChange'][1]> {
    if (q.action !== 'reasoning') throw Error(unavailable)
    const chat = this.chat(q.profile, q.sid, true)
    const waiting = q.waiting === true
    if (chat.run && !waiting) throw Error(changed)
    const revision = chat.revision
    if (q.effort)
      await this.selection(q.profile, q.sid, chat.model || '', chat.provider || 'openclaw', q.effort)
    if ((!waiting && (chat.run || chat.revision !== revision)) || this.chat(q.profile, q.sid, true) !== chat)
      throw Error(changed)
    await this.patch(q.profile, q.sid, { thinkingLevel: q.effort === 'none' ? 'off' : q.effort || null })
    chat.revision = ++this.ticket
    return { generation: chat.generation, revision: chat.revision, lines: [], status: 'ok' }
  }
  async updateIdentity(profile: string, { name, photoData }: Ops['edit'][0]['changes'], writable: () => boolean, approve: () => Promise<void>) {
    const wire = this.tools(profile)
    const check = () => {
      if (!writable() || !wire.valid() || !this.catalogs?.identity)
        throw Error('OpenClaw management access is required to change the shared name or photo.')
    }
    check()
    const params: Fields = { agentId: profile }
    if (name !== undefined) params.name = name.trim()
    if (photoData !== undefined) {
      await approve()
      check()
    }
    if (photoData === null) {
      if (!this.methods.has('agent.identity.get')) throw Error('This gateway cannot clear shared photos.')
      const current = await this.request('agent.identity.get', { agentId: profile })
      if ((current.agentId !== undefined && current.agentId !== profile) || avatarOf(current) !== this.photos.get(profile))
        throw Error('The photo changed. Refresh Bots and try again.')
      const first = Array.from(label(current.emoji) || label(current.name) || profile)[0]
      params.avatar = /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(first) ? first : profile[0]
    } else if (photoData !== undefined) params.avatar = photoData
    check()
    const reply = await this.request('agents.update', params)
    if (reply.ok !== true || (reply.agentId !== undefined && reply.agentId !== profile)) throw Error(changed)
    if (photoData === null) this.photos.delete(profile)
    else if (photoData) this.photos.set(profile, photoData)
    this.resolvedAvatars.delete(profile)
    wire.changedAgent?.()
    return {
      ...(name !== undefined ? { name: name.trim() } : {}),
      ...(photoData !== undefined ? {
        photo: !!photoData, image: photoData || undefined, avatarRevision:photoData ? this.cachedAvatarRevision(photoData) : undefined,
      } : {}),
    }
  }

  async rpc(profile: string, method: RpcName, params: Fields) {
    this.bot(profile)
    if (method === 'profiles.get_asset' && params.asset === 'avatar' && params.name === profile) {
      const data = this.photos.get(profile)
      return { found: !!data, data }
    }
    if (method === 'model.options') return this.models(profile, string(params.session_id) || undefined)
    // Only gateways explicitly advertising the compatible tapback method
    // can accept edits. The session read method alone never permits a write.
    if (method === 'message.react') {
      const {session_id,row_id,newest_role,author,emoji} = params
      const chat = this.chat(profile,string(session_id),true)
      if (!this.canReact(profile) || !chat.revision || author !== 'user' ||
          (emoji !== null && !tapbacks.some(([key])=>key===emoji)) ||
          (row_id != null ? !count(row_id) || newest_role != null : !['assistant','user'].includes(string(newest_role))))
        throw Error(unavailable)
      const result = await this.request(method,{session_id:chat.sid,author,emoji,
        ...(row_id != null ? {row_id} : {newest_role})})
      if (this.chat(profile,chat.sid,true) !== chat || result.ok === false || !Array.isArray(result.reactions) ||
          (result.session_id && result.session_id !== chat.sid) || (result.sessionKey && result.sessionKey !== chat.sid) ||
          wrongAgent(result.agentId, profile) || (row_id && result.row_id && result.row_id !== row_id))
        throw Error(changed)
      chat.reactions = undefined
      return {reactions:reactionList(result.reactions) ?? [],row_id:count(result.row_id)}
    }
    if (method === 'session.interrupt') {
      const chat = this.chat(profile, string(params.session_id), true)
      if (!chat.run || params.execution_generation !== chat.generation) throw Error(changed)
      const runId = chat.run.id
      const result = await this.request('chat.abort', {
        sessionKey: chat.sid,
        agentId: profile,
        runId,
      })
      const noActiveRun =
        result.aborted === false || result.status === 'no-active-run' || result.abortedRunId === null
      const interrupted = !noActiveRun && result.ok !== false
      if (noActiveRun) {
        const data = await this.read(profile, chat.sid, { limit: 90 })
        if (this.opened.get(chat.sid) === chat && chat.run?.id === runId) {
          const info = record(data.sessionInfo)
          const pending = record(data.inFlightRun)
          const currentIds = list(info.activeRunIds)
          const activeRun = label(pending.runId) || (currentIds.length === 1 ? label(currentIds[0]) : '')
          if (!activeRun || info.hasActiveRun === false || this.finished.has(activeRun)) {
            this.finish(chat)
            this.publish(chat, 'session.replay_gap', {})
          } else if (activeRun !== runId) {
            this.finish(chat)
            this.start(chat, activeRun)
            this.publish(chat, 'session.replay_gap', {})
          }
        }
      }
      return { status: interrupted ? 'interrupted' : 'not_interrupted', interrupted }
    }
    throw Error('This action is not supported for this OpenClaw chat.')
  }

  // Only the grant knows what was heard. The renderer's copy is never trusted.
  private memoText(q: Outgoing) {
    const files = this.files
    if (!files || !q.files.some((file) => file.memo)) return q.text
    return memoMessage(q.files.slice(0, 32).map(({ id }) => files.grant(id).file), q.text)
  }
  private async attachments(q: Outgoing, signal?: AbortSignal) {
    if (!q.files.length) return []
    const files = this.files
    if (!files || q.files.length > 32) throw Error('Choose up to 32 files to attach.')
    const policy = record(this.policy.attachments)
    const maxFile = count(policy.maxBytes) || 20 * MiB
    const maxImage = Math.min(maxFile, count(policy.maxImageBytes) || 6 * MiB)
    let remaining =
      Math.min(64 * MiB, count(this.policy.maxPayload) || 25 * MiB) -
      Buffer.byteLength(JSON.stringify(q.text)) -
      2048
    const result: Fields[] = []
    for (const { id } of q.files) {
      signal?.throwIfAborted()
      // The renderer supplies an opaque picker ID only. Re-read the original
      // metadata and fingerprint on every send, including explicit retries.
      const { file } = files.grant(id)
      files.checkSize(file.bytes)
      if (file.mime === 'inode/directory' || !file.bytes) throw Error('Choose a nonempty file to attach.')
      const image = file.mime.startsWith('image/')
      if (file.bytes > (image ? maxImage : maxFile)) {
        // The words already carry a memo when its recording doesn't fit.
        if (spokenWords(file)) continue
        throw Error(file.name + ' is too large for this OpenClaw gateway.')
      }
      const size = 4 * Math.ceil(file.bytes / 3) + Buffer.byteLength(JSON.stringify(file.name)) + 256
      if (size > remaining && spokenWords(file)) continue
      remaining -= size
      if (remaining < 0) throw Error('These attachments are too large to send together. Try fewer files.')
      this.emit({ kind: 'upload', message: q.id, file: id, state: 'uploading' })
      const bytes = await files.bytesFor(file)
      signal?.throwIfAborted()
      result.push({
        type: image ? 'image' : 'file',
        origin: 'file',
        fileName: file.name,
        mimeType: file.mime,
        sizeBytes: bytes.length,
        content: bytes.toString('base64'),
      })
    }
    return result
  }
  private async create(profile: string, sid: string, id: string, choice: Fields = {}) {
    const response = await this.request('sessions.create', { key: sid, agentId: profile, idempotencyKey: id, ...choice })
    if (key(response) !== sid || response.ok === false) throw Error(changed)
    const created = this.session(profile, sid)
    created.revision = ++this.ticket
    created.sessionId = label(response.sessionId) || undefined
    this.rememberEntry(sid, { ...response, ...choice })
    return created
  }
  /** What makes a new chat start in a project. */
  protected placed(project?: ChatProject): Fields {
    if (project) throw Error(unavailable)
    return {}
  }
  /** Open the chat a draft is for before its first message, so its own settings have somewhere to live. */
  async startChat({ profile, id, fresh, project }: Ops['startChat'][0]): Promise<Ops['startChat'][1]> {
    const bot = this.bot(profile)
    if (!this.writable) throw Error(readOnly)
    if (!/^[\w-]{8,128}$/.test(id) || (project && fresh !== true)) throw Error(unavailable)
    const place = this.placed(project)
    const sid = fresh === true ? 'agent:' + profile + ':hq-' + id.toLowerCase() : bot.session!
    const chat = fresh === true ? await this.create(profile, sid, id, place) : this.chat(profile, sid, true)
    this.summaries = undefined
    return { sid, revision: chat.revision, generation: chat.generation, modelSession: true }
  }
  /** Whether these Bots take a message at any time, and decide themselves how a working reply gets it. */
  protected readonly anytime: boolean = false
  async send(input: Outgoing, assigned?: (sid: string, submitted?: string) => void, upload?: Upload): Promise<Receipt> {
    const { profile, id } = input
    const bot = this.bot(profile)
    if (!this.writable) throw Error(readOnly)
    const text = this.memoText(input)
    if (!/^[\w.:-]{1,128}$/.test(id) || (!text.trim() && !input.files.length))
      throw Error('Write a message or add a file.')
    if (input.seedThread || input.threadNote || input.page || input.roomThread || input.cardSource)
      throw Error(unavailable)
    const place = this.placed(input.project)
    const fresh = input.fresh && !input.sid
    if (input.project && !fresh && !input.sid) throw Error(unavailable)
    const sid = fresh ? 'agent:' + profile + ':hq-' + id.toLowerCase() : input.sid || bot.session!
    const prior = fresh ? undefined : this.chat(profile, sid, true)
    const revision = prior?.revision
    const active = prior?.run
    const session = prior?.sessionId
    const steering = !this.anytime && input.steerGeneration != null
    if (active && !input.queued && !this.anytime) throw Error('Wait for this OpenClaw reply to finish before sending.')
    if (!this.anytime && (prior?.submitting || prior?.preparing)) {
      if (input.queued || steering) throw Error(changed)
      throw Error('Wait for this OpenClaw message to finish sending.')
    }
    if (!this.anytime && (input.queued || steering)) {
      if (!active || !prior || !input.sid || !input.queued ||
          (steering && input.steerGeneration !== prior.generation)) throw Error(changed)
      if (input.files.length || input.command || input.voice || input.model || !conversationText(text))
        throw Error('Use plain text for a follow-up during an OpenClaw reply.')
    }
    const attempt = randomUUID()
    const releasePrep = () => {
      if (prior?.preparing === attempt) prior.preparing = undefined
    }
    if (prior) {
      prior.preparing = attempt
      upload?.signal.addEventListener('abort', releasePrep, { once: true })
    }
    let chat: Session | undefined
    try {
      const attachments = await this.attachments({ ...input, text }, upload?.signal)
      upload?.signal.throwIfAborted()
      if (fresh) {
        const choice = input.model
          ? await this.selection(
              profile,
              undefined,
              input.model.model,
              input.model.provider || 'openclaw',
              input.model.reasoning ?? undefined,
            )
          : {}
        if (this.bot(profile) !== bot) throw Error(changed)
        upload?.signal.throwIfAborted()
        await this.create(profile, sid, id, { ...choice, ...place })
      }
      chat = this.chat(profile, sid, true)
      if (this.anytime) {
        // Replies come and go while a file is read. Only a chat that was reset meanwhile is another conversation.
        if (session && chat.sessionId !== session) throw Error(changed)
      } else if (chat.run !== active || chat.submitting || (chat.preparing && chat.preparing !== attempt) || (prior && (prior !== chat || revision !== chat.revision))) throw Error(changed)
      upload?.commit()
      upload?.signal.removeEventListener('abort', releasePrep)
      assigned?.(sid, text)
      const params = {
        agentId: profile,
        sessionKey: sid,
        message: text,
        idempotencyKey: id,
        deliver: false,
        ...(active && !this.anytime ? { queueMode: steering ? 'steer' : 'followup' } : {}),
        ...(chat.sessionId ? { sessionId: chat.sessionId } : {}),
        ...(attachments.length ? { attachments } : {}),
      }
      const uncertain = { sid, run: id, status: 'unknown' }
      let result: Fields
      chat.submitting = id
      try {
        result = await this.request('chat.send', params)
      } catch (error) {
        if (['CONNECTION_LOST', 'TIMEOUT'].includes(string(record(error).code))) return uncertain
        throw error
      }
      if (result.ok === false || result.status === 'error')
        throw Error('OpenClaw couldn’t accept this message.')
      const run = label(result.runId)
      if (!run || (result.sessionKey && result.sessionKey !== sid)) return uncertain
      this.summaries = undefined
      if (this.anytime && string(result.status) === 'queued') return { sid, run, status: 'scheduled' }
      // A follow-up's admission is not the active run. Only a live event can
      // start its reply, and a late acknowledgement must not reopen the old one.
      if (active && !this.anytime) {
        const status = string(result.status)
        if (result.queued === true || status === 'queued') return { sid, run, status: 'scheduled' }
        if (result.steered === true || status === 'steered') return { sid, run, status: 'steered' }
        if (!['started', 'accepted', 'ok', 'completed'].includes(status)) return uncertain
        return { sid, run, status: steering ? 'steered' : 'scheduled' }
      }
      if (this.finished.has(run) || ['ok', 'completed', 'aborted'].includes(string(result.status)))
        return { sid, run, status: 'terminal', generation: chat.generation, modelSession: true }
      if (!this.start(chat, run)) return uncertain
      return { sid, run, status: 'started', generation: chat.generation, modelSession: true }
    } finally {
      upload?.signal.removeEventListener('abort', releasePrep)
      releasePrep()
      if (chat?.submitting === id) chat.submitting = undefined
    }
  }

  async review(
    journal: Recovery,
    { profile, sid }: Ops['recoveryReview'][0],
    only?: string,
  ): Promise<Ops['recoveryReview'][1]> {
    const result: Ops['recoveryReview'][1] = { accepted: [], waiting: [] }
    const pending = journal.evidence(profile, sid).filter((item) => !only || item.id === only)
    if (!pending.length) return result
    this.bot(profile)
    // A matching body is insufficient proof when someone sends the same
    // message twice. Require the actual admission ID in this conversation.
    const ids = new Set<string>()
    for (let i = 0; i < pending.length; i += 50) {
      try {
        const data = await this.read(profile, sid, {
          limit: 90,
          inputRunIds: pending.slice(i, i + 50).map((item) => item.admission || item.id),
        })
        for (const receipt of list(data.inputReceipts).map(record))
          if (
            receipt.state === 'consumed' ||
            (receipt.state === 'pending' && receipt.queued === true && !receipt.cancelled)
          )
            ids.add(string(receipt.runId))
        for (const message of list(data.messages).map(record)) {
          if (message.role !== 'user') continue
          const meta = record(message.__openclaw)
          const key = string(message.idempotencyKey || meta.idempotencyKey)
          // OpenClaw appends :user to the admission ID in stored history.
          if (key) ids.add(key.endsWith(':user') ? key.slice(0, -5) : key)
          if (meta.runId) ids.add(string(meta.runId))
        }
      } catch (error) {
        if (only) throw error
        break
      }
    }
    const remaining = journal.evidence(profile, sid)
    for (const item of pending) {
      if (
        !remaining.some(
          (row) =>
            row.id === item.id &&
            row.time === item.time &&
            row.submitted === item.submitted &&
            row.admission === item.admission,
        )
      )
        continue
      if (ids.has(item.admission || item.id)) {
        journal.dismiss(item.id, profile)
        result.accepted.push(item.id)
      } else if (!only) {
        result.waiting.push({
          payload: await journal.draft(profile, item.id),
          time: item.time,
          admission: item.admission,
        })
      }
    }
    return result
  }
  async check(journal: Recovery, { profile, id }: Ops['recoveryCheck'][0]): Promise<Ops['recoveryCheck'][1]> {
    const sid = journal.list().find((item) => item.profile === profile && item.id === id)?.sid
    return sid && (await this.review(journal, { profile, sid }, id)).accepted.includes(id)
      ? 'accepted'
      : 'unconfirmed'
  }

  protected publish(chat: Session, type: string, payload: Fields, run?: string) {
    this.emit({
      kind: 'chat',
      profile: chat.profile,
      sid: chat.sid,
      type,
      payload,
      run,
      generation: chat.generation,
      epoch: this.epoch,
      seq: ++chat.seq,
    })
  }
  protected start(chat: Session, id: string) {
    if (this.finished.has(id) || !id || id.length > 256) return
    if (chat.run) return chat.run.id === id ? chat.run : undefined
    if ([...this.opened.values()].some((other) => other.run?.id === id)) return
    const run: Run = { id, raw: '', shown: '', seq: -1 }
    chat.run = run
    chat.generation = ++this.ticket
    this.publish(chat, 'message.start', {}, id)
    return run
  }
  protected finish(chat: Session) {
    if (chat.run) {
      if (chat.run.flushTimer) {
        clearTimeout(chat.run.flushTimer)
        chat.run.flushTimer = undefined
      }
      this.finished.add(chat.run.id)
      if (this.finished.size > 256) this.finished.delete(this.finished.values().next().value!)
      chat.run = undefined
    }
    this.clearRequests(chat)
  }
  private segment(run: Run, text: string) {
    if (run.beforeTool && text.startsWith(run.beforeTool))
      return text.slice(run.beforeTool.length).trimStart()
    run.beforeTool = undefined
    return text
  }
  protected flushStream(chat: Session, run: Run, restore = false) {
    if (run.flushTimer) {
      clearTimeout(run.flushTimer)
      run.flushTimer = undefined
    }
    if (!restore && !run.dirty) return
    run.dirty = false
    run.cleaner ??= new StreamingReply()
    const cleaned = restore ? reply(run.raw, true) : run.cleaner.update(run.raw)
    const shown = this.segment(run, cleaned)
    if (!restore && shown === run.shown) return
    const replace = restore || !shown.startsWith(run.shown)
    const text = replace ? shown : shown.slice(run.shown.length)
    run.shown = shown
    run.lastEmitAt = restore ? 0 : Date.now()
    this.publish(chat, 'message.delta', { text, ...(replace ? { replace: true } : {}), ...(run.segment && { segment: run.segment }) }, run.id)
  }
  private stream(chat: Session, run: Run, raw: string, restore = false, immediate = false) {
    const monotonic = !restore && !immediate && raw.startsWith(run.raw)
    run.raw = raw
    run.dirty = true
    if (restore || immediate || !monotonic || !run.shown) {
      if (!monotonic) run.cleaner?.reset()
      this.flushStream(chat, run, restore)
      return
    }
    const now = Date.now()
    const since = now - (run.lastEmitAt ?? 0)
    if (!run.flushTimer && since >= STREAM_COALESCE_MS) {
      this.flushStream(chat, run, false)
      return
    }
    if (!run.flushTimer) {
      const delay = Math.max(1, STREAM_COALESCE_MS - since)
      run.flushTimer = setTimeout(() => {
        run.flushTimer = undefined
        if (this.opened.get(chat.sid) === chat && chat.run === run) this.flushStream(chat, run, false)
      }, delay)
      run.flushTimer.unref?.()
    }
  }
  private emitCoalescedRefresh(bucket: string, ev: DesktopEvent) {
    const existing = this.refreshTimers.get(bucket)
    if (existing) {
      existing.pending = ev
      return
    }
    this.emit(ev)
    const timer = setTimeout(() => {
      const cur = this.refreshTimers.get(bucket)
      this.refreshTimers.delete(bucket)
      if (cur?.pending && this.wire?.ready) this.emit(cur.pending)
    }, EVENT_COALESCE_MS)
    timer.unref?.()
    this.refreshTimers.set(bucket, { timer })
  }
  private emitCoalescedUsage(profile: string, accounts: boolean) {
    const existing = this.usageTimers.get(profile)
    if (existing) {
      existing.pending = true
      if (accounts) existing.accounts = true
      return
    }
    this.emit({ kind: 'usageChanged', profile, accounts })
    const timer = setTimeout(() => {
      const cur = this.usageTimers.get(profile)
      this.usageTimers.delete(profile)
      if (cur?.pending && this.wire?.ready && this.bots.has(profile))
        this.emit({ kind: 'usageChanged', profile, accounts: cur.accounts })
    }, EVENT_COALESCE_MS)
    timer.unref?.()
    this.usageTimers.set(profile, { timer, accounts, pending: false })
  }
  protected event(name: string, payload: Fields) {
    // Terminal output is high volume and belongs to its own window.
    if (name !== 'terminal.data' && /^[a-z][a-z0-9.-]{0,95}$/i.test(name)) {
      this.recentEvents[this.recentHead] = {
        id: ++this.eventCount,
        name,
        at: Date.now(),
        raw: compactEventPayload(payload),
      }
      this.recentHead = (this.recentHead + 1) % MAX_RECENT_EVENTS
      if (this.recentSize < MAX_RECENT_EVENTS) this.recentSize++
    }
    for(const receive of this.toolEvents) receive(name,payload)
    if (name === 'users.prefs.changed' && affectsTheme(payload.keys))
      this.emit({kind:'clawChange',profile:this.bots.keys().next().value ?? '',page:'theme'})
    // Only a list this gateway can answer. The change carries none of the request.
    if (needsAttention.test(name) &&
        this.methods.has(name === 'channels.changed' ? 'channels.status' : name.replace(/\.[a-z]+$/, '.list')))
      this.emit({kind:'clawChange',profile:this.bots.keys().next().value ?? '',page:'attention'})
    if (name === 'question.requested' || name === 'question.resolved' || name === 'question.removed') {
      this.questionVersion++
      this.gatewayListCache.delete('question.list')
      for (const chat of this.opened.values()) chat.questions?.event(name, payload)
      return
    }
    if (name === 'progressCard.changed') {
      const chat = this.opened.get(string(payload.sessionKey))
      if (chat && !wrongAgent(payload.agentId, chat.profile) &&
          (!payload.sessionId || payload.sessionId === chat.sessionId))
        void this.refreshProgress(chat).catch(() => {})
      return
    }
    if (name === 'cron' || name === 'cron.changed') {
      const profile = this.bots.keys().next().value
      if (profile) this.emitCoalescedRefresh('cron', { kind: 'refresh', profile, jobs: true })
      return
    }
    if (name === 'usage.changed' || name === 'accounts.changed' || name === 'config.changed') {
      const target = string(payload.agentId || payload.profile)
      const accounts = name !== 'usage.changed'
      if (target && this.bots.has(target)) {
        this.emitCoalescedUsage(target, accounts)
      } else {
        const active = new Set<string>()
        for (const chat of this.opened.values()) active.add(chat.profile)
        for (const id of this.activeUsageProfiles) if (this.bots.has(id)) active.add(id)
        if (!active.size) {
          const primary = [...this.bots.values()].find((bot) => bot.primary)?.id ?? this.bots.keys().next().value
          if (primary) active.add(primary)
        }
        for (const profile of active) this.emitCoalescedUsage(profile, accounts)
      }
    }
    if (name === 'sessions.changed' || name === 'agents.changed' || name === 'config.changed') {
      // Always invalidate caches immediately; coalesce only the outgoing UI refresh notice.
      this.summaries = undefined
      if (this.rosterFlight) this.rosterFlight.stale = true
      if (name === 'agents.changed') this.resolvedAvatars.clear()
      const profile = [...this.bots.values()].find((bot) => bot.primary)?.id ?? this.bots.keys().next().value
      if (profile) this.emitCoalescedRefresh(name, { kind: 'refresh', profile })
      return
    }
    if (
      /^(exec|plugin|openclaw)\.approval\.(requested|removed|resolved)$/.test(name) ||
      name === 'session.approval'
    ) {
      this.approval(name, payload)
      return
    }
    if (name !== 'chat' && name !== 'agent') return
    const id = label(payload.runId)
    const data = record(payload.data)
    const sid = string(payload.sessionKey || data.sessionKey)
    const chat = sid ? this.opened.get(sid) : [...this.opened.values()].find((c) => c.run?.id === id)
    if (
      !id ||
      !chat ||
      wrongAgent(payload.agentId, chat.profile) ||
      wrongAgent(data.agentId, chat.profile) ||
      (payload.sessionId && chat.sessionId && payload.sessionId !== chat.sessionId) ||
      (data.sessionId && chat.sessionId && data.sessionId !== chat.sessionId) ||
      (data.sessionKey && data.sessionKey !== chat.sid)
    )
      return
    if (name === 'agent') {
      if (payload.stream === 'lifecycle') {
        if (hidden(payload) || hidden(data) || string(data.phase) !== 'end') return
        const terminal = record(data.terminalReply)
        const visible = terminal.disposition === 'visible' && !hidden(terminal) ? string(terminal.text) : ''
        if (!visible) return
        const run = chat.run?.id === id ? chat.run : chat.submitting === id ? this.start(chat, id) : undefined
        if (run) run.terminalVisible = visible
        return
      }
      // Only HQ's own Bots tell every open window what a person sent, as the row that history has.
      if (payload.stream === 'user') {
        const [message] = this.anytime ? transcript({ messages: [data.message] }, 0, new Map(), () => '').rows : []
        if (message?.run) this.publish(chat, 'message.sent', { message }, id)
        return
      }
      // Only HQ's own Bots say when a message sent meanwhile is taken. Its answer gets a bubble of its own below it.
      if (payload.stream === 'steer' && this.anytime) {
        const { run } = chat
        const runs = list(data.runs).map(label).filter(Boolean)
        if (run?.id === id && data.start !== true) {
          // What it said before still belongs above the message.
          this.flushStream(chat, run)
          run.beforeTool = reply(run.raw, true).trimEnd()
          run.shown = ''
          run.cleaner?.reset()
          run.segment = (run.segment ?? 0) + 1
        }
        if (runs.length) this.publish(chat, 'message.taken', { runs }, id)
        return
      }
      if (payload.stream !== 'tool' || hidden(payload) || hidden(data)) return
      const type = string(data.phase)
      const start = type === 'start'
      if (!start && !['result', 'end', 'complete', 'update', 'progress'].includes(type)) return
      const call = label(data.toolCallId || data.id)
      const run = call && this.start(chat, id)
      if (!run) return
      const tool = { tool_id: call, name: label(data.name || data.toolName) }
      if (start) {
        this.flushStream(chat, run)
        this.publish(chat, 'tool.start', { ...tool, args: toolArguments(data) }, id)
        // A subsequent full snapshot after this tool belongs to a new bubble.
        run.beforeTool = reply(run.raw, true).trimEnd()
        run.shown = ''
        run.cleaner?.reset()
      } else if (['update', 'progress'].includes(type)) {
        this.publish(
          chat,
          'tool.progress',
          { ...tool, message: toolProgress(data) },
          id,
        )
      } else {
        this.publish(
          chat,
          'tool.complete',
          {
            ...tool,
            ...toolResult(data),
            duration_s: count(data.durationMs) / 1000 || undefined,
          },
          id,
        )
      }
      return
    }
    const frame = chatFrame(payload, id, chat.run?.id, chat.submitting)
    if (!frame) return
    const run = this.start(chat, id)
    if (!run) return
    const { state, partial, withheld, snapshot } = frame
    if (partial) {
      if (typeof payload.seq === 'number') {
        if (payload.seq <= run.seq) return
        run.seq = payload.seq
      }
      if (state === 'delta') {
        const chunk = string(payload.deltaText)
        const raw = snapshot ?? (payload.replace === true ? chunk : run.raw + chunk)
        this.stream(chat, run, raw, false, payload.replace === true)
      }
      return
    }
    this.finish(chat)
    this.summaries = undefined
    const message = record(payload.message)
    const retiredFinal =
      state === 'final' &&
      !withheld &&
      snapshot === '' &&
      Array.isArray(message.openclawDisplayContent) &&
      message.openclawDisplayContent.length === 0 &&
      !projected(payload) &&
      !!run.terminalVisible &&
      textOf(message.content) === run.terminalVisible
    const text = withheld
      ? ''
      : this.segment(run, reply(retiredFinal ? run.terminalVisible! : (snapshot ?? run.raw)))
    if (state === 'error') {
      this.publish(chat, 'error', { text, message: this.failure(payload), openclaw: true }, id)
    } else {
      this.publish(
        chat,
        'message.complete',
        {
          text,
          openclaw: true,
          usage: usage(payload.usage ?? record(payload.message).usage),
          ...(state === 'aborted' ? { status: 'interrupted' } : {}),
        },
        id,
      )
    }
  }

  /** Why a live reply failed. A gateway's own error text is never shown. */
  protected failure(payload: Fields): string {
    return payload.errorKind === 'rate_limit'
      ? 'OpenClaw reached a rate limit. Wait a moment before trying again.'
      : payload.errorKind === 'context_length'
        ? 'This chat reached the model’s context limit. Start a new chat.'
        : 'OpenClaw couldn’t finish this reply.'
  }
  /** Why a saved reply failed. */
  protected rowFailure(_row: Fields): string {
    return 'OpenClaw couldn’t finish this reply.'
  }
  /** What the card shows. A real gateway's request offers no choices, because nothing binds a decision to it. */
  protected approvalCard(kind: ApprovalFamily, { detail }: Decision, _item: Fields): { title: string; detail: string; choices: string[]; revision?: string; notes?: string[][] } {
    return {
      title:kind==='exec'?'Allow OpenClaw to run this command?':kind==='plugin'?'Allow this plugin action?':'Allow this OpenClaw system change?',
      detail,choices:[],
    }
  }
  /** Called before a request's run is compared with the chat's own. */
  protected requested(_chat: Session, _run: unknown) {}
  private clearRequests(chat: Session) {
    chat.questions?.clear()
    for (const [id, entry] of this.approvals) if (entry.chat === chat) this.approvals.delete(id)
  }
  private restoreApprovals(chat:Session){
    if(!this.canApprove||chat.readonly)return
    const version=this.approvalVersion
    const revision=chat.revision
    // A list read never supersedes a newer live event or the next connection.
    const active=()=>this.approvalVersion===version&&this.opened.get(chat.sid)===chat&&revision===chat.revision
    for(const kind of approvalFamilies){
      const method=prefix(kind)+'.approval.list'
      if(!this.methods.has(method)) continue
      void this.cachedGatewayList(method,()=>this.approvalVersion,10000).then(data=>{
        if(!active())return
        const pending=decisionRows(data)
        if(!pending)return
        const current=new Set<string>()
        for(const item of pending){
          const info=decisionInfo(item,kind)
          if(info.sid!==chat.sid||info.invalid||info.expired)continue
          current.add(info.id)
          this.approval(prefix(kind)+'.approval.requested',item,true)
        }
        for(const [id,entry] of this.approvals)if(entry.kind===kind&&entry.chat===chat&&!current.has(id))
          this.approval(prefix(kind)+'.approval.resolved',{id,sessionKey:chat.sid},true)
      }).catch(()=>{})
    }
  }
  private approval(event:string,payload:Fields,restored=false){
    if(!this.canApprove)return
    if(!restored){
      this.approvalVersion++
      for(const kind of approvalFamilies)this.gatewayListCache.delete(prefix(kind)+'.approval.list')
    }
    const item=event==='session.approval'?record(payload.approval):payload
    const kind:ApprovalFamily=event.startsWith('plugin.')?'plugin':event.startsWith('openclaw.')?'system-agent':event==='session.approval'&&item.kind==='plugin'?'plugin':event==='session.approval'&&item.kind==='system-agent'?'system-agent':'exec'
    const info=decisionInfo(item,kind)
    const {id,request,shown,detail,expiresAt}=info
    const sid=string(payload.sessionKey)||info.sid
    const current=this.approvals.get(id)
    if(info.invalid||(info.sid&&info.sid!==sid)||(current&&current.kind!==kind))return
    if(event.endsWith('.resolved')||event.endsWith('.removed')||payload.phase==='terminal'){
      if(current&&(!sid||current.chat.sid===sid)){
        this.approvals.delete(id)
        this.publish(current.chat,'approval.settled',{prompt_id:id,...(payload.replied===true?{replied:true}:{})})
      }
      return
    }
    const chat=this.opened.get(sid)
    if(chat?.revision&&!chat.readonly)this.requested(chat,request.runId)
    if(!chat||!chat.revision||chat.readonly||
      (payload.sourceSessionKey&&payload.sourceSessionKey!==sid)||
      (request.sessionId&&chat.sessionId&&request.sessionId!==chat.sessionId)||
      (request.runId&&request.runId!==chat.run?.id)||
      (current&&current.chat!==chat)||
      [payload.agentId,item.agentId,request.agentId,shown.agentId].some(agent=>wrongAgent(agent,chat.profile))
    )return
    if(!info.choices.length||!detail.trim()||detail.length>65536||(kind==='exec'&&!info.command.trim())||expiresAt<=Date.now()){
      // An update can withdraw the last choice while the original prompt is open.
      if(current){
        this.approvals.delete(id)
        this.publish(chat,'request.cancel',{prompt_id:id})
      }
      return
    }
    const view=this.approvalCard(kind,info,item)
    const question:Question={
      id,type:'approval',rpc:true,frame:randomUUID(),generation:chat.generation,
      title:view.title,detail:view.detail,choices:view.choices,expiresAt,...(view.notes?{notes:view.notes}:{}),
    }
    if (
      current &&
      current.revision === view.revision &&
      promptReview(current.question) === promptReview(question) &&
      current.question.expiresAt === expiresAt
    )
      return
    this.approvals.set(id, { chat,kind, question, ...(view.revision ? { revision: view.revision } : {}) })
    this.emit({ kind: 'request', profile: chat.profile, sid, request: question })
  }
  async answer(input: Ops['answer'][0]): Promise<{ question: Question; remaining?: string[] }> {
    if (input.type === 'clarify') {
      const questions = this.chat(input.profile, input.sid, true).questions
      if (!questions) throw Error(changed)
      return questions.answer(input)
    }
    // A list row or a live event cannot bind a decision to the reviewed OpenClaw request.
    throw Error('Review this request here and respond in OpenClaw.')
  }
}
