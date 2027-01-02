import { plainFolder } from '../src/shared/folderPath'
import { taskRunner } from '../src/shared/taskRunner'
import { maskSecrets } from '../src/shared/maskSecrets'
import { websiteOrigin } from '../src/shared/vault'
import { itemMetadata, sourceMetadata } from './vault'
import { EditCache, displayExtras } from '../src/shared/changedFiles'
import { activityPayload } from '../src/shared/providerActivity'
import { providerAuth } from '../src/shared/providerAuth'
import { ToolOutputs } from './toolOutputs'
import { ConversationModes, correctReply, questionGuidance } from './conversationModes'
import { conversationText } from '../src/shared/busyMode'
import { stoppedReply } from '../src/shared/stopReply'
import { recentChats } from './shareChats'
import { sameChat } from '../src/shared/macShare'
import { primaryChat, ordinaryChat, outsideChat } from '../src/shared/sessionVisibility'
import { dashboardTranscriptPage, readTranscriptPage } from './transcriptPage'
import { projectDirectory, projectKey } from '../src/shared/projectChats'
import { ThreadSeeds, startSideThread } from './threadSessions'
import { checkPageRequest } from '../src/shared/pageAsk'
import { seededInput } from '../src/shared/threads'
import { chatReports, controlActions } from '../src/shared/agent'
import { CommandHistory } from './commandHistory'
import { chatApproval } from './chatApprovals'
import { accessMessage, approvalRequest } from '../src/shared/hermesCommands'
import { HermesCommands } from './hermesCommands'
import type * as W from '../vendor/hermes/gateway-contract.generated'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'
import type { GatewayEvent } from '../vendor/hermes/gateway-events'
import { isLocalModelAPI, savedURL } from '../src/shared/browser'
import {
  JsonRpcGatewayError,
  jsonRpcErrorReason,
  type ServerRequest,
} from '../vendor/hermes/json-rpc-channel'
import { forgetRemoteProfile, reachability, remoteProfileTarget, wakeRemote } from './gatewayReachability'
import { bootstrap, clientFor, validProfile } from './connection'
import type { DeviceLink } from './userDevice/service'
import { ReadCache } from './readCache'
import { revalidation } from './revalidation'
import type { AuthenticatedFetch } from './remoteTransport'
import { GatewayHttpError, responseJSON } from './gatewayHttp'
import { skillInstallError } from './skillReview'
import { Profiles } from './profiles'
import { Files } from './files'
import { chatFileLimitMessage, maxChatFiles } from '../src/shared/attachmentLimit'
import type { Upload } from './uploads'
import { chatTitle, checkListed, protectedChat, sanitizeChatTitle } from '../src/shared/sessionReview'
import { actionPayload, checkSessionEdit, filteredSessions } from './sessionHistory'
import { jobsToKeep } from '../src/shared/approvalCard'
import { presentQuestion, clarifyLocks, promptDeadline, promptReview } from '../src/shared/questions'
import {
  allowedMethods,
  type Bot,
  type Chat,
  type DesktopEvent,
  type Message,
  type Ops,
  type Outgoing,
  type Page,
  type Question,
  type Receipt,
  type RpcName,
} from '../src/shared/types'
import {
  errorText,
  hash,
  hermesSessionId,
  keyFor,
  millis,
  record,
  string,
  storedId,
} from '../src/shared/identity'
import { ExpiredRules } from './expiredRules'
import { extractFiles, interruptedReply, questionOf, short, toMessages, plain } from '../src/shared/messages'
import { cleanPreviewText } from '../src/hq/bot-preview'
import { lastShownMessage, unreadTime, replyForPerson, withheldTurn } from '../src/shared/chatPreview'
import { displayText, hiddenBody, hiddenMessage } from '../src/shared/displayContent'
import { visibleLinkedChat } from './linkedHistory'
import { botDeliveryCommand } from '../src/shared/backgroundText'
import { mentionsCalling, phoneNoteFor } from '../src/shared/phoneNote'
import { phoneResultHeader } from '../src/shared/phone'
import { visibleRow } from '../src/shared/timeline'
import { checkpoint, DisplayHistory } from './displayHistory'
import { mixedQueuePreviews } from './mixedQueuePreview'
import { publicRows } from '../src/shared/continuity'
import { lockedDetail, lockedError } from '../src/shared/lockedChat'
import { compressionReceipt } from './compression'
import { noFiles } from '../src/shared/commandPlan'
import { editGoal } from './goalEdit'
import { submitReply } from '../src/shared/replyTo'
import { ConnectionCards } from './connectionCards'
import { WaitingReader } from './liveChats'
import { ReplyGate } from './replyGate'

const TITLE = 'Bot Chat'
const HISTORY_PAGE_SIZE = 90
function previewStamp(row: W.CanonicalSessionListRow) {
  return JSON.stringify([
    storedId(row),
    row.message_count,
    row.last_active_at,
    row.running,
    hash(string(row.preview)),
    hash(string(row.last_reply)),
  ])
}
const CACHED_RPC_TTL: Partial<Record<RpcName, { domain: string; ttl: number }>> = {
  'projects.list': { domain: 'projects-meta', ttl: 30000 },
  'projects.tree': { domain: 'project-sessions', ttl: 3000 },
  'projects.project_sessions': { domain: 'project-sessions', ttl: 3000 },
  'profiles.describe': { domain: 'profiles', ttl: 10000 },
  'profiles.get_asset': { domain: 'profiles', ttl: 300000 },
  // Join concurrent reads, but never reuse a receipt after another device may have read it.
  'inbox.list': { domain: 'sessions', ttl: 0 },
  'commands.catalog': { domain: 'misc', ttl: 15000 },
  'model.options': { domain: 'misc', ttl: 10000 },
  'usage.bars': { domain: 'misc', ttl: 0 },
  'provider.auth.status': { domain: 'misc', ttl: 15000 },
}
const MAX_SUBSCRIPTIONS = 256
const MAX_WORKSPACES = 256
const MAX_REQUESTS = 512
const MAX_SENT_APPROVALS = 512
const MAX_APPROVAL_FRAMES = 512
const MAX_PROMPT_DEADLINES = 512
const MAX_SESSION_HISTORY_VERSIONS = 512
const MAX_VISIBLE_UNREAD_CACHE = 512
const MAX_VISIBLE_UNREAD_PAGES = 3
const MAX_PREPARED_DELETES = 64
const PREPARED_DELETE_TTL_MS = 30_000
const PROJECT_WRITES = new Set<RpcName>([
  'projects.create',
  'projects.update',
  'projects.archive',
  'projects.add_folder',
  'projects.remove_folder',
  'projects.set_primary',
  'projects.set_agents',
  'projects.set_active',
])
const refuseLocked = (e: unknown): never => {
  throw lockedError(e) ?? e
}
const ownerRestarting = (e: unknown) =>
  /^runtime_(?:retired|draining)$/.test(e instanceof Error ? e.message : '')
const ownerRetired = (e: unknown) => e instanceof Error && e.message === 'runtime_retired'
const restartDelays = [0, 500, 1000, 2000, 4000]
const chatEvents = new Set([
  'message.start',
  'message.delta',
  'message.interim',
  'notice',
  'notification.show',
  'notification.clear',
  'plugin.card',
  'reasoning.available',
  'thinking.delta',
  'reasoning.delta',
  'status.update',
  'tool.generating',
  'tool.output_risk',
  'message.complete',
  'prompt.suggestion',
  'tool.start',
  'tool.progress',
  'tool.complete',
  'session.title',
  'session.control.update',
  'todo.updated',
  'subagent.spawn_requested',
  'subagent.start',
  'subagent.tool',
  'subagent.progress',
  'subagent.complete',
  'message.reaction',
  'approval.request',
  'clarify.request',
  'approval.settled',
  'clarify.settled',
  'request.cancel',
  'session.info',
  'error',
  'session.replay_gap',
])
const SESSION_SCOPED_RPC = new Set<RpcName>([
  'process.kill',
  'subagent.interrupt',
  'subagent.steer',
  'subagent.tail',
  'session.interrupt',
  'session.context_breakdown',
  'session.control.read',
  'session.stats',
  'rollback.list',
  'rollback.diff',
  'prompt.cancel',
  'prompt.resume_queue',
  'prompt.steer_queued',
  'prompt.replace_queued',
])
const CRON_ADD_FIELDS = new Set(['action', 'name', 'schedule', 'prompt', 'deliver', 'repeat', 'continuity'])
const CRON_JOB_ID = /^[\w.-]{1,150}$/
const cleanPromptSite = (parts: (string | undefined)[]) =>
  parts
    .map((part) =>
      string(part)
        .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join(' · ')
    .slice(0, 256)
const ref = (profile: string, sid: string, id: string) => JSON.stringify([profile, sid, id])

import { readControls, changeModel } from './chatModel'
import { LivePages } from './livePages'
import { deleteProject, renameProject } from './projectCreate'
import { projectFolders } from '../src/shared/sessionProjects'
// The host is supplied by the gateway. Display a single unambiguous DNS
// name, never a page title, userinfo, path, query or lookalike URL.
function vaultHost(site: unknown, origin: unknown) {
  const parse = (input: unknown) => {
    if (
      typeof input !== 'string' ||
      input.length > 262 ||
      !/^(?:https:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/?$/i.test(input)
    )
      return
    return input
      .replace(/^https:\/\//i, '')
      .replace(/\/$/, '')
      .toLowerCase()
  }
  const host = parse(site || origin)
  return host && (!origin || parse(origin) === host) ? host : undefined
}

function sessionCreationError(error: unknown) {
  if (/does not support these session options:.*\bcwd(?:_explicit)?\b/i.test(String(error)))
    return new Error(
      'This gateway doesn’t support working folders. Your message was not sent. Update Hermes or clear the default folder in Typing & shortcuts.',
    )
  return error
}
class SessionChanged extends Error {}
class RenamedSession extends Error {}

function checkFolder(
  snapshot: W.CanonicalSnapshot,
  project: W.ProjectInfo | undefined,
  directory?: string,
  folder?: string,
) {
  if (folder !== undefined && plainFolder(snapshot.info?.cwd || '/') !== plainFolder(folder))
    throw Error('Hermes could not confirm the project folder. Your message was not sent.')
  if (!project) return
  const info = snapshot.info
  const confirmed = info?.cwd && plainFolder(info.cwd)
  if ((info?.project && info.project.id !== project.id) || (directory && confirmed !== directory))
    throw Error('Hermes could not confirm the project folder. Your message was not sent.')
}
export class Hermes {
  private replies = new ReplyGate(
    (event) => this.emit(event),
    async (profile, sid) => {
      const { source } = await this.storedPage(profile, sid, 48)
      if (source.reset) throw Error('These messages changed. Reopen the chat.')
      return source.rows
    },
  )
  replyRetry({ profile, sid, run }: Ops['replyRetry'][0]) {
    return this.replies.retry(profile, sid, run)
  }
  defaultFolder?: (profile: string) => Promise<string>
  foundFolder?: (profile: string, path: unknown) => Promise<string>
  private async newChatFolder(profile: string) {
    const cwd = await this.defaultFolder?.(profile)
    return cwd ? { cwd, cwd_explicit: true } : {}
  }
  private groupOwner?: GatewayClient
  private clients = new Map<string, GatewayClient>()
  // A transport can reconnect without the wrapper object changing. Guard
  // delayed reads and sends against both a new account and a new socket.
  private connections = new WeakMap<GatewayClient, number>()
  private nextConnection = 0
  // Reading a scope must never start a new client after logout or disposal.
  connectionId(profile: string) {
    const client = this.clients.get(profile)
    return client && this.connections.get(client)
  }
  peekClient(profile: string) {
    return this.clients.get(profile)
  }
  readonly readCache = new ReadCache()
  private readyClients = new WeakSet<GatewayClient>()
  private clientState = new WeakMap<GatewayClient, 'connecting' | 'online' | 'reconnecting' | 'offline'>()
  private clientBootstrapFailed = new WeakSet<GatewayClient>()
  private previewVersion = new Map<string, number>()
  /** Follows chats for a list only. Requests it cannot show belong to someone else. */
  onlooker = false
  readonly waiting = new WaitingReader({
    client: () => this.client('default'),
    rows: () => this.profiles.rows,
    list: (profile) => this.readSessions({ profile, scope: 'live' }, false),
  })
  private remoteSessionsMissing = false
  private remoteProfileSessionsMissing = false
  // Set once the shared list is cut short. Individual profiles continue over per-profile HTTP,
  // while any single profile that itself hits the 200-row cap falls back to its gateway picker.
  private remoteSessionsPartial = false
  private remoteProfilePartial = new Set<string>()
  invalidateProfiles(profile?: string) {
    this.readCache.invalidateDomain('profiles', profile)
  }
  async createBot(q: Ops['create'][0]) {
    try {
      const bot = await this.profiles.create(q)
      // An answer left by an earlier Bot of this name is not this Bot's.
      this.device?.forgetBot(bot.id)
      return bot
    } finally {
      this.invalidateProfiles()
    }
  }
  invalidateReadCache() {
    this.readCache.invalidateAll()
  }
  private closes = 0
  // Hermes answers this way when a Bot's service is restarting or was replaced.
  // Nothing was admitted, so retry the same request and input ID. A retired
  // connection can't recover and needs a new one. A draining service still runs
  // its current replies and approvals on this connection, so keep it.
  private async reattach<T>(profile: string, work: () => Promise<T>): Promise<T> {
    const closes = this.closes
    for (let attempt = 0; ; attempt++) {
      const used = this.clients.get(profile)
      try {
        return await work()
      } catch (e) {
        if (!ownerRestarting(e) || closes !== this.closes) throw e
        const client = used ?? this.clients.get(profile)
        if (ownerRetired(e) && client && this.clients.get(profile) === client) {
          this.offline(profile, client)
          this.clients.delete(profile)
          client.kill()
        }
        const delay = restartDelays[attempt]
        if (delay === undefined) throw Error('This Bot is restarting. Try again in a moment.')
        if (delay) await new Promise((done) => setTimeout(done, delay))
        if (closes !== this.closes) throw e
      }
    }
  }
  private legacyProjectTree = new WeakMap<GatewayClient, number | undefined>()
  private async projectTree(profile: string, params: Record<string, unknown>) {
    const client = this.client(profile)
    if (params.include_discovered !== false) return client.request('projects.tree', params)
    const connection = this.connections.get(client)
    const { include_discovered, ...legacy } = params
    if (this.legacyProjectTree.has(client) && this.legacyProjectTree.get(client) === connection)
      return client.request('projects.tree', legacy)
    const current = this.currentConnection(profile, client)
    try {
      return await client.request('projects.tree', params)
    } catch (error) {
      // Older gateways validate the tree schema strictly. Only retry a parameter refusal.
      const rpc = error instanceof JsonRpcGatewayError ? error : undefined
      const data = record(rpc?.data)
      if (
        !current() ||
        !(
          rpc?.code === 4000 ||
          rpc?.code === -32602 ||
          data.reason === 'invalid_params' ||
          data.error_code === 'invalid_params'
        )
      )
        throw error
      const result = await client.request('projects.tree', legacy)
      if (current()) this.legacyProjectTree.set(client, connection)
      return result
    }
  }
  private modelOptionsSupport = new WeakMap<
    GatewayClient,
    {
      connection: number | undefined
      supported?: boolean
      probe?: Promise<unknown>
    }
  >()
  private async modelOptions(profile: string, params: Record<string, unknown>) {
    const client = this.client(profile)
    if (!Object.hasOwn(params, 'picker_usage')) return client.request('model.options', params)
    const connection = this.connections.get(client)
    const current = this.currentConnection(profile, client)
    let support = this.modelOptionsSupport.get(client)
    if (!support || support.connection !== connection) {
      support = { connection }
      this.modelOptionsSupport.set(client, support)
    }
    // Catalog and usage reads have different cache keys. Only the first read
    // needs to discover which schema this connection accepts.
    while (support.probe) {
      await support.probe.catch(() => {})
      if (!current()) throw Error('The gateway connection changed. Try again.')
    }
    if (support.supported) return client.request('model.options', params)
    const { picker_usage, ...legacy } = params
    if (support.supported === false)
      return picker_usage === true ? { providers: [] } : client.request('model.options', legacy)

    const probe = (async () => {
      try {
        const result = await client.request('model.options', params)
        support.supported = true
        return result
      } catch (error) {
        // A bare 4001 can also mean a missing session. Only retry a parameter refusal.
        const rpc = error instanceof JsonRpcGatewayError ? error : undefined
        const data = record(rpc?.data)
        const invalid =
          rpc?.code === -32602 ||
          data.error_code === 'invalid_params' ||
          data.reason === 'invalid_params' ||
          (error instanceof Error && /invalid_params|extra inputs are not permitted/i.test(error.message))
        if (!invalid || !current()) throw error
        // Confirm that dropping just this field works before remembering the decision.
        const result = await client.request('model.options', legacy)
        support.supported = false
        return picker_usage === true ? { providers: [] } : result
      }
    })()
    support.probe = probe
    try {
      return await probe
    } finally {
      support.probe = undefined
    }
  }
  private currentConnection(profile: string, client: GatewayClient) {
    const connection = this.connections.get(client)
    return () => this.clients.get(profile) === client && this.connections.get(client) === connection
  }
  threadSeeds = new ThreadSeeds()
  outputs = new ToolOutputs()
  private livePages = new LivePages()
  shots?: import('./screenShots').ScreenShots
  conversation = new ConversationModes()
  commandHistory = new CommandHistory()
  readonly commands = new HermesCommands({
    client: (profile) => this.client(profile),
    current: (profile, sid, client) => this.clients.get(profile) === client && this.hasChat(profile, sid),
    snapshot: (profile, sid) => this.subscribe(profile, sid),
    history: () => this.commandHistory,
    stage: (client, profile, sid, files) => this.files.attach(client, sid, files, '', profile),
  })
  private editCache = new EditCache()
  readonly displayHistory = new DisplayHistory(HISTORY_PAGE_SIZE)
  private workspaces = new Map<string, string>()
  private setWorkspace(key: string, cwd: string) {
    this.workspaces.delete(key)
    this.workspaces.set(key, cwd)
    while (this.workspaces.size > MAX_WORKSPACES) this.workspaces.delete(this.workspaces.keys().next().value!)
  }
  private compressions = new Set<string>()
  private compressionPlans = new Map<
    string,
    { focus: string; revision: number; generation: number; current: () => boolean }
  >()
  private subscriptions = new Map<string, string>()
  private setSubscription(key: string, subId: string) {
    this.subscriptions.delete(key)
    this.subscriptions.set(key, subId)
    while (this.subscriptions.size > MAX_SUBSCRIPTIONS)
      this.subscriptions.delete(this.subscriptions.keys().next().value!)
  }
  private historyChecks = new Map<
    string,
    { token: string; stamp: string; until: number; current: () => boolean }
  >()
  private profileHistoryEpoch = new Map<string, number>()
  private sessionHistoryVersion = new Map<string, number>()
  private historyStamp(profile: string, sid: string) {
    return `${this.profileHistoryEpoch.get(profile) ?? 0}:${this.sessionHistoryVersion.get(keyFor(profile, sid)) ?? 0}`
  }
  private bumpSessionHistory(profile: string, sid: string) {
    const key = keyFor(profile, sid)
    const next = (this.sessionHistoryVersion.get(key) ?? 0) + 1
    this.sessionHistoryVersion.delete(key)
    this.sessionHistoryVersion.set(key, next)
    while (this.sessionHistoryVersion.size > MAX_SESSION_HISTORY_VERSIONS)
      this.sessionHistoryVersion.delete(this.sessionHistoryVersion.keys().next().value!)
  }
  private visibleUnreadCache = new Map<string, { quiet: boolean; profile: string }>()
  private visibleUnreadFlights = new Map<string, Promise<boolean>>()
  private visibleUnreadEpoch = new Map<string, number>()
  private globalVisibleUnreadEpoch = 0
  private invalidateVisibleUnread(profile?: string) {
    if (profile === undefined) {
      this.globalVisibleUnreadEpoch++
      this.visibleUnreadCache.clear()
      this.visibleUnreadFlights.clear()
      this.visibleUnreadEpoch.clear()
      return
    }
    this.visibleUnreadEpoch.set(profile, (this.visibleUnreadEpoch.get(profile) ?? 0) + 1)
    for (const [key, entry] of this.visibleUnreadCache) {
      if (entry.profile === profile) this.visibleUnreadCache.delete(key)
    }
    const prefix = JSON.stringify([profile]).slice(0, -1) + ','
    for (const key of this.visibleUnreadFlights.keys()) {
      if (key.startsWith(prefix)) this.visibleUnreadFlights.delete(key)
    }
  }
  private preparedDeletes = new Map<
    string,
    { connection: number | undefined; revision: number; generation: number; archived: boolean; until: number }
  >()
  private invalidatePreparedDeletes(profile?: string) {
    if (profile === undefined) {
      this.preparedDeletes.clear()
      return
    }
    for (const key of this.preparedDeletes.keys()) {
      if (key.startsWith(profile + '::')) this.preparedDeletes.delete(key)
    }
  }
  private invalidateHistory(profile: string) {
    this.profileHistoryEpoch.set(profile, (this.profileHistoryEpoch.get(profile) ?? 0) + 1)
    for (const key of this.sessionHistoryVersion.keys())
      if (key.startsWith(profile + '::')) this.sessionHistoryVersion.delete(key)
    this.previewCache.delete(profile)
    for (const key of this.historyChecks.keys())
      if (key.startsWith(profile + '::')) this.historyChecks.delete(key)
    this.invalidateVisibleUnread(profile)
  }
  private requests = new Map<string, { frame: ServerRequest; question: Question }>()
  private setRequest(key: string, entry: { frame: ServerRequest; question: Question }) {
    const now = Date.now()
    for (const [k, existing] of this.requests) {
      if (existing.question.expiresAt && existing.question.expiresAt <= now) this.requests.delete(k)
    }
    this.requests.delete(key)
    this.requests.set(key, entry)
    while (this.requests.size > MAX_REQUESTS) this.requests.delete(this.requests.keys().next().value!)
  }
  private cards = new ConnectionCards()
  // A transport frame can be replaced or replayed. Reserve the underlying
  // request before writing and keep it reserved if the receipt is lost.
  private sentApprovals = new Set<string>()
  private approvalFrames = new Map<string, string>()
  private approvalFrame(profile: string, sid: string, id: string) {
    const key = ref(profile, sid, id)
    let frame = this.approvalFrames.get(key)
    if (!frame) {
      frame = crypto.randomUUID()
    } else {
      this.approvalFrames.delete(key)
    }
    this.approvalFrames.set(key, frame)
    while (this.approvalFrames.size > MAX_APPROVAL_FRAMES)
      this.approvalFrames.delete(this.approvalFrames.keys().next().value!)
    return this.connectionId(profile) + ':' + frame
  }
  private approvalKey(profile: string, sid: string, q: Question) {
    return JSON.stringify([profile, sid, q.generation, q.approvalId ?? q.id])
  }
  private claimApproval(profile: string, sid: string, q: Question) {
    const key = this.approvalKey(profile, sid, q)
    if (this.sentApprovals.has(key))
      throw Error('A response was already sent. Check the chat for confirmation.')
    this.sentApprovals.add(key)
    while (this.sentApprovals.size > MAX_SENT_APPROVALS)
      this.sentApprovals.delete(this.sentApprovals.values().next().value!)
    return key
  }
  private promptDeadlines = new Map<string, number>()
  private deadline(profile: string, sid: string, id: string, p: Record<string, unknown>) {
    const now = Date.now()
    for (const [k, expires] of this.promptDeadlines) if (expires <= now) this.promptDeadlines.delete(k)
    const key = ref(profile, sid, id)
    const at = Math.min(this.promptDeadlines.get(key) ?? Infinity, promptDeadline(p) ?? Infinity)
    if (!Number.isFinite(at)) return
    this.promptDeadlines.delete(key)
    this.promptDeadlines.set(key, at)
    while (this.promptDeadlines.size > MAX_PROMPT_DEADLINES)
      this.promptDeadlines.delete(this.promptDeadlines.keys().next().value!)
    return at
  }
  private pendingQuestion(profile: string, sid: string, p: W.CanonicalPendingPrompt) {
    const q = questionOf(p)
    if (p.kind === 'approval') {
      q.frame = this.approvalFrame(profile, sid, p.prompt_id)
      q.approvalSent = this.sentApprovals.has(this.approvalKey(profile, sid, q))
    }
    return { ...q, expiresAt: this.deadline(profile, sid, p.prompt_id, record(p)) }
  }
  private creating = new Map<string, Promise<string>>()
  private mixedPreviewCache = new Map<string, { stamp: string; preview: string | null | undefined }>()
  private sessionsChangedCooldown = new Map<string, { until: number; timer?: ReturnType<typeof setTimeout> }>()
  private previewCache = new Map<
    string,
    {
      stamp: string
      preview: Partial<Bot>
      opening?: { rows: Message[]; version?: string; until: number }
    }
  >()
  private finishedProcesses = new Map<string, string>()
  profiles = new Profiles(
    () => this.client('default'),
    undefined,
    () => this.device?.listing(),
  )
  /** Only for a Hermes gateway on another machine. Without it every request for this Mac is refused. */
  device?: DeviceLink
  get deviceBridge() {
    return [...this.clients.values()].some((c) => c.deviceBridge)
  }
  offerDevice() {
    for (const c of this.clients.values()) c.redeclareDevice()
  }
  private askDevice(profile: string, frame: ServerRequest) {
    const { id } = frame
    const sid = string(frame.params.session_id)
    const key = ref(profile, sid, id)
    const lifetime = 600_000 // Hermes stops waiting after ten minutes.
    const question: Question = {
      id,
      type: 'device',
      generation: 0,
      rpc: true,
      frame: crypto.randomUUID(),
      ...this.device!.card(frame),
      choices: ['deny', 'allow'],
      expiresAt: Date.now() + lifetime,
    }
    this.setRequest(key, { frame, question })
    this.emit({ kind: 'request', profile, sid, request: question })
    setTimeout(() => {
      if (this.requests.get(key)?.frame !== frame) return
      frame.respond({ denied: true, reason: 'expired' })
      this.dropDevice(key)
    }, lifetime).unref()
  }
  private dropDevice(key: string) {
    const [profile, sid, id] = JSON.parse(key) as [string, string, string]
    if (this.requests.delete(key))
      this.emit({ kind: 'chat', profile, sid, type: 'request.cancel', payload: { id } })
  }
  /** Something else decided. Answer every card it covers and take those cards away. */
  settleDevice(gone: readonly string[] = []) {
    for (const [key, { frame, question }] of this.requests)
      if (question.type === 'device' && !this.deciding.has(key) && this.device?.settle(frame, gone))
        this.dropDevice(key)
  }
  /** Set once Phone calls is open, so a message that mentions calling can say the Bot may propose one. */
  phoneReady: (profile: string) => boolean = () => false
  constructor(
    readonly files: Files,
    private emit: (ev: DesktopEvent) => void,
    private makeClient = clientFor,
    private browser?: {
      preview: (profile: string, frame: ServerRequest) => Promise<void>
      revoke: (profile?: string) => void
    },
    private remote?: AuthenticatedFetch,
  ) {}
  // Only a confirmed rename may temporarily pair the old display handle
  // with the same main chat. The session stays read-only during the rescan.
  private renamed?: { from: string; to: string; sid: string; path: string; until: number }
  forgetProfile(profile: string, renamedTo?: string) {
    if (this.renamed?.to === profile) this.renamed = undefined
    if (renamedTo) {
      const before = this.profiles.rows.get(profile)?.canonical_session
      const after = this.profiles.rows.get(renamedTo)
      const sid = before?.resolved_id || before?.id
      if (sid && after?.path && sid === (after.canonical_session?.resolved_id || after.canonical_session?.id))
        this.renamed = { from: profile, to: renamedTo, sid, path: after.path, until: Date.now() + 60_000 }
    }
    this.readCache.invalidateProfile(profile)
    this.readCache.invalidateDomain('sessions', '*')
    this.previewVersion.delete(profile)
    if (renamedTo) {
      this.readCache.invalidateProfile(renamedTo)
      this.previewVersion.delete(renamedTo)
    }
    this.invalidateHistory(profile)
    this.profileHistoryEpoch.delete(profile)
    this.visibleUnreadEpoch.delete(profile)
    this.invalidatePreparedDeletes(profile)
    this.replies.reset(profile)
    this.waiting.invalidate()
    if (this.remote) forgetRemoteProfile(this.remote, profile)
    this.commandHistory.disconnect(profile)
    this.creating.delete(profile)
    this.commands.clear(profile)
    this.displayHistory.forget(profile)
    for (const key of this.workspaces.keys()) if (key.startsWith(profile + '::')) this.workspaces.delete(key)
    for (const key of this.compressionPlans.keys())
      if (key.startsWith(profile + '::')) this.compressionPlans.delete(key)
    for (const [key, owner] of this.finishedProcesses)
      if (owner === profile) this.finishedProcesses.delete(key)
    this.files.forget(profile)
    this.shots?.forget(profile)
    this.outputs.forget(profile)
    this.conversation.detach(profile)
    const old = this.clients.get(profile)
    this.clients.delete(profile)
    old?.kill()
    this.editCache.clear(profile)
    for (const key of this.subscriptions.keys())
      if (key.startsWith(profile + '::')) this.subscriptions.delete(key)
    for (const key of this.requests.keys()) if (JSON.parse(key)[0] === profile) this.requests.delete(key)
    this.cards.forget(profile)
    for (const key of this.sentApprovals) if (JSON.parse(key)[0] === profile) this.sentApprovals.delete(key)
    for (const key of this.approvalFrames.keys())
      if (JSON.parse(key)[0] === profile) this.approvalFrames.delete(key)
    for (const key of this.promptDeadlines.keys())
      if (JSON.parse(key)[0] === profile) this.promptDeadlines.delete(key)
    this.previewCache.delete(profile)
    this.remoteProfilePartial.delete(profile)
    const cool = this.sessionsChangedCooldown.get(profile)
    if (cool?.timer) clearTimeout(cool.timer)
    this.sessionsChangedCooldown.delete(profile)
    for (const key of this.mixedPreviewCache.keys())
      if (key.startsWith(profile + '\0')) this.mixedPreviewCache.delete(key)
    this.projectRoots.delete(profile)
    this.profiles.rows.delete(profile)
    this.profiles.local.delete(profile)
  }
  close() {
    this.files.forget()
    this.files.thumbnails?.clear()
    this.closes++
    this.readCache.invalidateAll()
    this.projectRoots.clear()
    this.previewVersion.clear()
    this.remoteSessionsMissing = false
    this.remoteProfileSessionsMissing = false
    this.remoteSessionsPartial = false
    this.remoteProfilePartial.clear()
    if (this.remote) forgetRemoteProfile(this.remote)
    this.commands.clear()
    this.commandHistory.disconnect()
    this.finishedProcesses.clear()
    this.browser?.revoke()
    this.conversation.detach()
    this.shots?.forget()
    this.outputs.forget()
    this.groupOwner?.kill()
    this.groupOwner = undefined
    this.device?.stopRunning()
    this.clients.forEach((c) => c.kill())
    this.clients.clear()
    this.subscriptions.clear()
    this.historyChecks.clear()
    this.profileHistoryEpoch.clear()
    this.sessionHistoryVersion.clear()
    this.invalidateVisibleUnread()
    this.invalidatePreparedDeletes()
    this.replies.reset()
    this.threadSeeds.forget()
    this.renamed = undefined
    this.displayHistory.forget()
    this.workspaces.clear()
    this.compressionPlans.clear()
    this.editCache.clear()
    this.requests.clear()
    this.cards.forget()
    this.waiting.forget()
    this.sentApprovals.clear()
    this.approvalFrames.clear()
    this.promptDeadlines.clear()
    this.creating.clear()
    this.previewCache.clear()
    this.mixedPreviewCache.clear()
    for (const cool of this.sessionsChangedCooldown.values()) if (cool.timer) clearTimeout(cool.timer)
    this.sessionsChangedCooldown.clear()
  }
  wakeReads() {
    for (const client of this.clients.values()) reachability(client).wake()
    if (this.remote) {
      reachability(this.remote).wake()
      wakeRemote(this.remote)
    }
  }
  client(profile: string, start = false) {
    if (!validProfile(profile) || (profile !== 'default' && !this.profiles.rows.has(profile)))
      throw new Error('Unknown Hermes profile.')
    const prior = this.clients.get(profile)
    if (prior) return prior
    const c = this.makeClient(profile, start)
    c.dashboardHistory = (sid, limit, cursor) =>
      dashboardTranscriptPage(this.displayHistory.source, profile, sid, limit, cursor)
    this.clients.set(profile, c)
    this.connections.set(c, ++this.nextConnection)
    this.clientState.set(c, 'connecting')
    let reconnecting = false
    let reconnectSeq = 0
    c.on('event', (e: GatewayEvent) => {
      if (this.clients.get(profile) !== c) return
      const wasReconnecting = reconnecting
      if (e.type === 'gateway.reconnecting') {
        reconnecting = true
        reconnectSeq++
        this.clientState.set(c, 'reconnecting')
      }
      if (e.type === 'gateway.ready') {
        reconnecting = false
        this.clientBootstrapFailed.delete(c)
        this.clientState.set(c, 'online')
      }
      if (e.type === 'gateway.start_timeout') {
        this.clientBootstrapFailed.add(c)
        if (!wasReconnecting) this.clientState.set(c, 'offline')
      }
      if (e.type === 'gateway.ready') reachability(c).socket(true)
      if (e.type === 'gateway.reconnecting') reachability(c).reconnect()
      if (e.type === 'gateway.start_timeout') reachability(c).socket(false)
      this.onEvent(profile, e, wasReconnecting)
      if (e.type === 'gateway.start_timeout' && wasReconnecting) {
        // When a reconnect attempt fails terminally (e.g. GatewayConfigurationError),
        // GatewayClient emits start_timeout without scheduling another reconnect.
        // Non-terminal retries emit gateway.reconnecting synchronously right after.
        const seqAtTimeout = reconnectSeq
        const payload = record(e.payload)
        if (payload.python === 'gateway ensure') {
          queueMicrotask(() => {
            if (this.clients.get(profile) !== c) return
            if (reconnectSeq === seqAtTimeout && this.clientState.get(c) === 'reconnecting') {
              reconnecting = false
              this.clientState.set(c, 'offline')
              this.emit({ kind: 'connection', profile, state: 'offline' })
            }
          })
        }
      }
    })
    c.on('request', (r: ServerRequest) => {
      if (this.clients.get(profile) === c) this.onRequest(profile, r)
    })
    c.on('exit', () => this.offline(profile, c, reconnecting))
    c.start()
    c.drain()
    return c
  }
  private offline(profile: string, c: GatewayClient, reconnecting = false) {
    if (this.clients.get(profile) !== c) return
    this.replies.reset(profile)
    this.waiting.invalidate()
    this.connections.set(c, ++this.nextConnection)
    this.readCache.invalidateProfile(profile)
    this.readCache.invalidateDomain('sessions', '*')
    this.previewVersion.set(profile, (this.previewVersion.get(profile) ?? 0) + 1)
    this.invalidateHistory(profile)
    this.invalidatePreparedDeletes(profile)
    this.creating.delete(profile)
    this.commandHistory.disconnect(profile)
    this.commands.clear(profile)
    this.displayHistory.forget(profile)
    reachability(c).socket(false)
    this.conversation.detach(profile)
    for (const k of this.subscriptions.keys()) if (k.startsWith(profile + '::')) this.subscriptions.delete(k)
    for (const k of this.compressionPlans.keys())
      if (k.startsWith(profile + '::')) this.compressionPlans.delete(k)
    for (const k of this.requests.keys()) if (JSON.parse(k)[0] === profile) this.requests.delete(k)
    for (const k of this.sentApprovals) if (JSON.parse(k)[0] === profile) this.sentApprovals.delete(k)
    for (const k of this.approvalFrames.keys())
      if (JSON.parse(k)[0] === profile) this.approvalFrames.delete(k)
    for (const k of this.promptDeadlines.keys())
      if (JSON.parse(k)[0] === profile) this.promptDeadlines.delete(k)
    this.cards.forget(profile)
    this.browser?.revoke(profile)
    // A transport exit follows gateway.reconnecting synchronously. Preserve
    // that event so the renderer doesn't start a second recovery timer.
    if (!reconnecting) {
      this.clientState.set(c, 'offline')
      this.emit({ kind: 'connection', profile, state: 'offline' })
    }
  }
  private async processClosed(profile: string, sid: string, id: string) {
    const client = this.clients.get(profile)
    const key = JSON.stringify([profile, sid, id])
    if (!client || !id || id.length > 512 || this.finishedProcesses.has(key)) return
    this.finishedProcesses.set(key, profile)
    if (this.finishedProcesses.size > 512)
      this.finishedProcesses.delete(this.finishedProcesses.keys().next().value!)
    try {
      const { processes } = await client.request<W.ProcessListResult>(
        'process.list',
        { session_id: sid },
        15000,
      )
      if (client !== this.clients.get(profile)) return
      const row = processes?.find((p) => p.session_id === id)
      if (
        !row ||
        (!Number.isInteger(row.exit_code) &&
          !/^(failed|exited|completed|finished|killed|stopped|error|done)$/i.test(row.status ?? ''))
      ) {
        this.finishedProcesses.delete(key)
        return
      }
      const failed = !!row.exit_code || /^(failed|killed|error)$/i.test(row.status ?? '')
      if (!failed && botDeliveryCommand(string(row.command))) return
      // The command and its output may contain secrets. Only the status can leave the service.
      this.emit({ kind: 'chat', profile, sid, type: 'process.finished', payload: { process_id: id, failed } })
    } catch {
      if (client === this.clients.get(profile)) this.finishedProcesses.delete(key)
    }
  }
  private noteSessionsChanged(profile: string) {
    // Drop what is now old at once, so opening a chat never shows it. Keep
    // projects-meta (projects.list) and deep older unread pages intact; only
    // coalesce the outgoing refresh event while a burst settles.
    this.readCache.invalidateDomain('sessions', profile)
    this.readCache.invalidateDomain('sessions', '*')
    this.readCache.invalidateDomain('project-sessions', profile)
    this.waiting.invalidate()
    this.previewVersion.set(profile, (this.previewVersion.get(profile) ?? 0) + 1)
    this.invalidateHistory(profile)
    const apply = () => this.emit({ kind: 'refresh', profile, rooms: false })
    const now = Date.now()
    const entry = this.sessionsChangedCooldown.get(profile)
    const cooldownMs = 6000
    if (!entry || now >= entry.until) {
      if (entry?.timer) clearTimeout(entry.timer)
      this.sessionsChangedCooldown.set(profile, { until: now + cooldownMs })
      apply()
      return
    }
    if (!entry.timer) {
      entry.timer = setTimeout(() => {
        entry.timer = undefined
        entry.until = Date.now() + cooldownMs
        apply()
      }, Math.max(50, entry.until - now))
      entry.timer.unref?.()
    }
  }
  private onEvent(profile: string, e: GatewayEvent, wasReconnecting = false) {
    const { type, session_id: sid } = e
    if (type === 'sessions.changed') {
      this.noteSessionsChanged(profile)
      return
    } else if (type.startsWith('gateway.')) {
      const client = this.clients.get(profile)
      const initialReady = type === 'gateway.ready' && !!client && !this.readyClients.has(client)
      if (type === 'gateway.ready' && client) this.readyClients.add(client)
      if (!initialReady) {
        this.readCache.invalidateProfile(profile)
        this.readCache.invalidateDomain('sessions', '*')
        this.waiting.invalidate()
        this.previewVersion.set(profile, (this.previewVersion.get(profile) ?? 0) + 1)
      }
      this.invalidateHistory(profile)
    } else if (sid && chatEvents.has(type)) {
      this.historyChecks.delete(keyFor(profile, sid))
      this.bumpSessionHistory(profile, sid)
    }
    if (type === 'gateway.ready') this.outputs.ready(profile, record(e.payload).performance)
    if (type === 'gateway.ready' || type === 'gateway.reconnecting' || type === 'gateway.start_timeout') {
      if (type !== 'gateway.ready') {
        const client = this.clients.get(profile)
        if (client) this.connections.set(client, ++this.nextConnection)
        this.creating.delete(profile)
        this.invalidatePreparedDeletes(profile)
        this.commandHistory.disconnect(profile)
        this.commands.clear(profile)
        this.displayHistory.forget(profile)
        this.browser?.revoke(profile)
        // A server request belongs to the socket that delivered it. The next
        // connection will issue fresh frames for any still-open requests.
        for (const key of this.requests.keys()) if (JSON.parse(key)[0] === profile) this.requests.delete(key)
        for (const key of this.promptDeadlines.keys())
          if (JSON.parse(key)[0] === profile) this.promptDeadlines.delete(key)
      }
      if (type === 'gateway.start_timeout' && wasReconnecting) return
      this.emit({
        kind: 'connection',
        profile,
        state:
          type === 'gateway.ready' ? 'online' : type === 'gateway.reconnecting' ? 'reconnecting' : 'offline',
        ...(type === 'gateway.reconnecting' &&
          Number.isFinite(record(e.payload).delay_ms) && { retryIn: Number(record(e.payload).delay_ms) }),
      })
      return
    }
    const p = activityPayload(type, record(e.payload))
    if (type === 'btw.complete' || type === 'background.complete') {
      try {
        this.commandHistory.complete(
          profile,
          type === 'btw.complete' ? 'btw' : 'bg',
          string(p.task_id),
          string(p.text),
        )
      } catch {
        this.emit({ kind: 'noticeError', detail: 'Unlock secure storage to restore side answers.' })
      }
      return
    }
    if (type === 'terminal.close' && sid && !e.replayed) {
      void this.processClosed(profile, sid, string(p.process_id).trim())
      return
    }
    // Newer gateways also invalidate the model catalog when accounts change.
    const catalogEvent: string = type
    if (catalogEvent === 'platforms.changed' || catalogEvent === 'connection.update') {
      this.readCache.invalidateDomain('misc', profile)
      this.emit({ kind: 'serviceChanged', profile, service: catalogEvent })
      const change =
        catalogEvent === 'connection.update' && sid ? this.cards.update(profile, sid, p) : undefined
      if (change?.question) this.emit({ kind: 'request', profile, sid: sid!, request: change.question })
      else if (change?.settled)
        this.emit({
          kind: 'chat',
          profile,
          sid: sid!,
          type: 'request.cancel',
          payload: { id: string(p.op_id), connected: change.settled },
          seq: e.seq,
          epoch: e.replay_epoch,
          run: e.admission_id,
        })
      return
    }
    if (type === 'connection.request') {
      const request = sid ? this.cards.open(profile, sid, p) : undefined
      if (request) this.emit({ kind: 'request', profile, sid: sid!, request })
      return
    }
    if (catalogEvent === 'model_catalog.changed' || catalogEvent === 'accounts.changed') {
      this.readCache.invalidateDomain('misc', catalogEvent === 'accounts.changed' ? undefined : profile)
      return this.emit({ kind: 'usageChanged', profile, accounts: catalogEvent === 'accounts.changed' })
    }
    if (catalogEvent === 'provider.auth.changed') {
      const auth = providerAuth(p)
      const owner = string(p.profile)
      const target = owner && validProfile(owner) ? owner : profile
      this.readCache.invalidateDomain('misc', target)
      if (auth) this.emit({ kind: 'providerAuth', profile: target, auth })
      return
    }
    if (catalogEvent === 'projects.changed') {
      const affected = record(e.payload).profiles
      if (Array.isArray(affected) && affected.length) {
        for (const item of affected)
          if (typeof item === 'string' && validProfile(item)) {
            this.readCache.invalidateDomain('projects-meta', item)
            this.readCache.invalidateDomain('project-sessions', item)
          }
      } else {
        this.readCache.invalidateDomain('projects-meta')
        this.readCache.invalidateDomain('project-sessions')
      }
      this.emit({ kind: 'refresh', profile, projects: true })
      return
    }
    if (sid && !e.replayed && (type === 'preview.open' || type === 'preview.close')) {
      const raw = string(p.url).trim()
      const url = raw ? savedURL(raw) : undefined
      if (!url && (raw || type === 'preview.open')) return
      if (type === 'preview.open' && url && isLocalModelAPI(url)) return
      this.emit({
        kind: 'preview',
        sid,
        profile,
        url: url ?? '',
        label: string(p.label).trim().slice(0, 100),
        close: type === 'preview.close',
      })
      return
    }
    if (type.startsWith('voice.')) {
      this.emit({ kind: 'voice', profile, type, text: string(p.text || p.state || p.error) })
      return
    }
    // The add-on's own event, whichever device or Bot changed the list.
    if (catalogEvent === 'tasks.changed' || catalogEvent === 'plugin.hermes-hq-push.tasks.changed')
      return this.emit({ kind: 'refresh', profile, tasks: true })
    if (type === 'cron.changed') {
      this.readCache.invalidateDomain('misc', profile)
      this.readCache.invalidateDomain('jobs', profile)
      return this.emit({ kind: 'refresh', profile, jobs: true })
    }
    if (type === 'groups.changed') {
      this.readCache.invalidateDomain('sessions', profile)
      this.readCache.invalidateDomain('sessions', '*')
      this.readCache.invalidateDomain('misc', profile)
      this.emit({ kind: 'refresh', profile, rooms: true })
      return
    }
    if (!sid || !chatEvents.has(type)) return
    if (type.startsWith('tool.') && hiddenBody(p)) return
    if (type === 'tool.start') this.livePages.start(profile, sid, p)
    if (type === 'tool.complete') {
      const page = this.livePages.finish(profile, sid, p)
      if (page) this.files.track([page], this.workspaces.get(keyFor(profile, sid)), profile, sid)
      const extra = displayExtras(string(p.name), p)
      if (!p.is_error) {
        this.editCache.capture(
          profile,
          sid,
          string(p.tool_id) || string(p.tool_call_id),
          string(p.name),
          extra,
        )
        if (extra.imagePath)
          this.files.track(
            [{ id: 'live', role: 'tool', time: 0, text: '', imagePath: extra.imagePath }],
            undefined,
            profile,
            sid,
          )
      }
      p.screen_capture = this.shots?.capture(profile, sid, p)
      p.output_token = this.outputs.capture(profile, sid, p, plain(p.result_text || p.result || p.summary))
    }
    if (type === 'message.start' && e.admission_id) this.conversation.started(profile, sid, e.admission_id)
    // A live change wins even when a stale resume completes after the event.
    if (type === 'approval.request' || type === 'approval.settled' || type === 'request.cancel') {
      const id = string(p.prompt_id ?? p.request_id ?? p.id)
      this.approvalFrames.delete(ref(profile, sid, id))
      if (type === 'approval.request') {
        p.approvalFrame = this.approvalFrame(profile, sid, id)
        p.approvalSent = this.sentApprovals.has(
          JSON.stringify([profile, sid, e.execution_generation ?? p.execution_generation, id]),
        )
      }
      if (type === 'approval.settled') {
        for (const [key, { question }] of this.requests) {
          if (key === ref(profile, sid, question.id) && question.approvalId === id) this.requests.delete(key)
        }
      }
    }
    if (type === 'approval.request' || type === 'clarify.request') {
      this.waiting.invalidate()
      const at = this.deadline(profile, sid, string(p.prompt_id || p.request_id), p)
      if (at) p.deadline_at = at
    }
    if (type === 'approval.settled' || type === 'clarify.settled' || type === 'request.cancel') {
      this.waiting.invalidate()
      this.promptDeadlines.delete(ref(profile, sid, string(p.prompt_id ?? p.request_id ?? p.id)))
    }
    if (type === 'request.cancel') {
      const key = ref(profile, sid, string(p.id))
      this.expiredRules.remember(profile, sid, this.requests.get(key)?.question, p.reason)
      this.requests.delete(key)
    }
    if (type === 'message.complete' || type === 'session.replay_gap') {
      this.previewCache.delete(profile)
      this.previewVersion.set(profile, (this.previewVersion.get(profile) ?? 0) + 1)
      this.readCache.invalidateDomain('sessions', profile)
      this.readCache.invalidateDomain('sessions', '*')
      this.waiting.invalidate()
      this.invalidateVisibleUnread(profile)
    }
    let resolved: Record<string, string> | undefined
    if (
      (type === 'message.complete' || type === 'message.interim') &&
      !hiddenMessage(p, type === 'message.interim')
    ) {
      const shown = visibleRow({ ...p, role: 'assistant' }, displayText(p))
      if (shown?.role === 'assistant') {
        const live: Message = { id: 'live', role: 'assistant', time: 0, ...extractFiles(shown.text) }
        const paths = live.files?.map((file) => file.path) ?? []
        this.files.track([live], this.workspaces.get(keyFor(profile, sid)), profile, sid)
        // A path in the Bot's working folder opens at once, as it does after a reload.
        for (const [i, file] of (live.files ?? []).entries())
          if (paths[i] && file.path && file.path !== paths[i]) (resolved ??= {})[paths[i]] = file.path
      }
    }
    const payload =
      type === 'session.info'
        ? {
            running: p.running,
            revision: p.revision,
            model: p.model,
            reasoning_effort: p.reasoning_effort,
            service_tier: p.service_tier,
            approval_mode: p.approval_mode,
            yolo: p.yolo,
            context_length: p.context_length,
            provider: p.provider,
            pending: p.pending_submissions ?? p.pending,
            queue_held: p.queue_held,
          }
        : resolved
          ? { ...p, resolved_files: resolved }
          : p
    this.replies.pass({
      kind: 'chat',
      profile,
      sid,
      type,
      payload,
      seq: e.seq,
      epoch: e.replay_epoch,
      run: e.admission_id,
      generation:
        e.execution_generation ??
        (typeof p.execution_generation === 'number' ? p.execution_generation : undefined),
    })
  }
  private onRequest(profile: string, frame: ServerRequest) {
    const { id, method, params: p } = frame
    const sid = p.session_id
    if (this.browser && (method === 'preview.read' || method === 'preview.act')) {
      void this.browser
        .preview(profile, frame)
        .catch(() => frame.fail(-32603, 'The page could not be shared.'))
      return
    }
    if (method.startsWith('device.') && this.device) {
      this.device.request(frame, () => this.askDevice(profile, frame))
      return
    }
    if (
      !sid ||
      ![
        'approval',
        'clarify',
        'secret',
        'sudo',
        'connection',
        'vault.code',
        'vault.unlock_prompt',
        'vault.save_login',
      ].includes(method)
    ) {
      // An onlooker only steps aside. Where Hermes counts that, it settles nothing before the window that can answer.
      if (this.onlooker) frame.decline?.('This chat is not open here.')
      else frame.fail(-32601, 'This request is unavailable in HQ Bot.')
      return
    }
    const question = presentQuestion(
      {
        id,
        ...(method === 'vault.code' || method === 'vault.save_login'
          ? { vaultHost: vaultHost(p.site, p.origin) }
          : {}),
        ...(method === 'vault.code'
          ? { protectedKind: 'code' as const, site: string(p.site) }
          : method === 'vault.unlock_prompt'
            ? {
                protectedKind: 'unlock' as const,
                site: string(p.display_name),
                onePasswordUnlock: p.backend === 'onepassword',
              }
            : method === 'vault.save_login'
              ? {
                  protectedKind: 'save' as const,
                  site: string(p.site || p.origin),
                  vaultOrigin: vaultHost(p.site, p.origin) ? websiteOrigin(p.origin) : undefined,
                }
              : method === 'secret'
                ? { protectedKind: 'password' as const, site: string(p.env_var) }
                : {}),
        recommended: string(p.recommended ?? p.recommended_choice) || undefined,
        locked: method === 'clarify' ? clarifyLocks(p.answers) : undefined,
        type: method.startsWith('vault.') ? 'secret' : (method as Question['type']),
        generation:
          method === 'approval' && Number.isSafeInteger(p.execution_generation)
            ? Number(p.execution_generation)
            : 0,
        rpc: true,
        frame: crypto.randomUUID(),
        expiresAt: this.deadline(profile, sid, id, p),
        reasonAllowed: method === 'approval' && (p.kind === 'access' || p.kind === 'network'),
        title:
          (method === 'vault.code'
            ? 'Enter verification code'
            : method === 'vault.save_login'
              ? 'Save login in vault?'
              : method === 'vault.unlock_prompt'
                ? 'Unlock vault'
                : '') ||
          string(p.question || p.description || p.prompt || p.label) ||
          (method === 'approval' ? 'Allow this action?' : 'Hermes needs your input'),
        detail:
          method === 'approval'
            ? [p.command, p.path, p.access, p.host, p.risk]
                .map((v) => string(v))
                .filter(Boolean)
                .join('\n')
            : string(p.command || p.reason || p.hint || p.origin),
        choices: Array.isArray(p.choices) ? p.choices : undefined,
        questions: Array.isArray(p.questions) ? p.questions : undefined,
        targets: Array.isArray(p.targets) ? p.targets : undefined,
      },
      p,
    )
    const again = this.requests.get(ref(profile, sid, id))?.question
    if (question.type === 'approval') {
      this.approvalFrames.delete(ref(profile, sid, question.approvalId ?? id))
      const key = this.approvalKey(profile, sid, question)
      question.approvalSent = this.sentApprovals.has(key)
      for (const [alias, prior] of this.requests) {
        const q = prior.question
        if (
          q.type !== 'approval' ||
          alias !== ref(profile, sid, q.id) ||
          this.approvalKey(profile, sid, q) !== key
        )
          continue
        if (q.expiresAt) question.expiresAt = Math.min(question.expiresAt ?? Infinity, q.expiresAt)
        this.requests.delete(alias)
        if (q.id !== id) this.promptDeadlines.delete(alias)
      }
    }
    // Every resume delivers what is still open again. In a list it stays the same request
    // until it is settled, its words change or the connection does.
    if (this.onlooker && again && promptReview(again) === promptReview(question)) question.frame = again.frame
    this.setRequest(ref(profile, sid, id), { frame, question })
    this.waiting.invalidate()
    this.emit({ kind: 'request', profile, sid, request: question })
  }
  async connectionCard(q: Ops['connectionCard'][0]) {
    const client = this.client(q.profile)
    await this.cards.act(q, (method, params) => client.request(method, params))
  }
  managerPrompt(a: Ops['answer'][0]) {
    const q = this.requests.get(ref(a.profile, a.sid, a.id))?.question
    if (
      !q?.rpc ||
      !a.rpc ||
      q.type !== 'secret' ||
      a.type !== q.type ||
      !q.frame ||
      a.frame !== q.frame ||
      a.generation !== q.generation ||
      a.review !== promptReview(q) ||
      a.value !== '' ||
      a.nativeInput ||
      a.dismiss ||
      a.lock ||
      a.answers ||
      (q.expiresAt && q.expiresAt <= Date.now())
    )
      throw Error('Review the current vault request.')
    if (q.protectedKind === 'unlock' && q.onePasswordUnlock) return { frame: q.frame }
    if (q.protectedKind === 'save' && q.vaultOrigin) return { frame: q.frame, origin: q.vaultOrigin }
    throw Error('Review the current vault request.')
  }
  protectedPrompt(a: Ops['answer'][0], linked = false) {
    const q = this.requests.get(ref(a.profile, a.sid, a.id))?.question
    if (
      linked &&
      q?.rpc &&
      a.rpc &&
      q.type === a.type &&
      (q.type === 'secret' || q.type === 'sudo') &&
      (q.type === 'sudo' || q.protectedKind === 'password' || q.protectedKind === 'unlock') &&
      a.frame &&
      q.frame === a.frame &&
      q.generation === a.generation &&
      a.review === promptReview(q) &&
      (!q.expiresAt || q.expiresAt > Date.now()) &&
      !a.value &&
      !a.answers &&
      !a.lock &&
      !a.dismiss
    ) {
      return {
        site: cleanPromptSite([q.title, q.site, q.detail]),
        field: q.type,
        expires: Math.min(q.expiresAt ?? Infinity, Date.now() + 180_000),
      }
    }
    if (
      !q?.rpc ||
      !q.vaultHost ||
      !a.rpc ||
      a.type !== 'secret' ||
      q.type !== 'secret' ||
      a.value !== '' ||
      a.dismiss ||
      a.lock ||
      a.answers ||
      a.reason ||
      q.questions ||
      q.choices?.length ||
      !a.frame ||
      q.frame !== a.frame ||
      a.generation !== q.generation ||
      a.review !== promptReview(q) ||
      (q.protectedKind !== 'code' && q.protectedKind !== 'save') ||
      (q.expiresAt && q.expiresAt <= Date.now())
    )
      throw Error('Review the current vault request before entering a response.')
    return {
      site: q.vaultHost,
      field: q.protectedKind,
      expires: Math.min(q.expiresAt ?? Infinity, Date.now() + 180_000),
    }
  }
  private expiredRules = new ExpiredRules()
  saveRule({ profile, sid, request }: Ops['saveRule'][0]) {
    return this.expiredRules.save(profile, sid, request, () =>
      this.client(profile).request('approval.save_rule', { session_id: sid, request_id: request }),
    )
  }
  private deciding = new Set<string>()
  async answer(a: Ops['answer'][0]) {
    const key = ref(a.profile, a.sid, a.id)
    if (this.deciding.has(key)) throw Error('A response is already being checked.')
    this.deciding.add(key)
    try {
      return await this.respond(a)
    } finally {
      this.deciding.delete(key)
    }
  }
  private async respond(a: Ops['answer'][0]): Promise<{ question: Question; remaining?: string[] }> {
    if (
      a.dismiss &&
      (a.dismiss !== true || a.type !== 'clarify' || a.value !== '' || a.answers || a.lock || a.reason)
    )
      throw Error('Only an unanswered question can be dismissed.')
    const client = this.client(a.profile)
    let include: number[] | undefined
    const check = (q: Question) => {
      if (
        q.type !== a.type ||
        q.id !== a.id ||
        q.generation !== a.generation ||
        promptReview(q) !== a.review ||
        q.frame !== a.frame
      )
        throw new Error('This request changed. Review the current request before responding.')
      if (q.expiresAt && q.expiresAt <= Date.now()) throw new Error('This request expired. Refresh the chat.')
      if (q.type === 'approval' && !q.choices?.includes(a.value))
        throw new Error('Choose an available decision.')
      if (q.type === 'approval') include = jobsToKeep(q.approval, a.value, a.include)
      if (
        a.reason &&
        (!q.reasonAllowed || a.value !== 'deny' || typeof a.reason !== 'string' || a.reason.length > 1000)
      )
        throw new Error('This decision does not support that reason.')
    }
    if (a.rpc) {
      const key = ref(a.profile, a.sid, a.id)
      const target = this.requests.get(key)
      if (!target || target.question.type !== a.type) throw new Error('This request is no longer pending.')
      check(target.question)
      const q = target.question
      if (a.lock) {
        const { qid, answer } = a.lock
        if (
          q.type !== 'clarify' ||
          !q.questions?.some((item) => item.qid === qid) ||
          Object.hasOwn(q.locked ?? {}, qid) ||
          (answer !== null && (typeof answer !== 'string' || !answer.trim()))
        )
          throw Error('Review this question again.')
        const result = await client.request<W.ClarifyLockResult>('clarify.lock', {
          request_id: a.id,
          question_id: qid,
          answer,
        })
        // It may have been delivered again meanwhile. The same frame is still the same request.
        const now = this.requests.get(key)?.question
        if (result.status !== 'ok' || !now || now.frame !== q.frame)
          throw Error('This question has expired or changed.')
        q.locked = now.locked = { ...q.locked, ...now.locked, [qid]: answer }
        const remaining =
          result.remaining ??
          q.questions.filter((item) => !Object.hasOwn(q.locked!, item.qid)).map((item) => item.qid)
        if (!remaining.length) {
          this.requests.delete(key)
          this.promptDeadlines.delete(key)
          this.waiting.invalidate()
        }
        return { question: q, remaining }
      }
      if (q.type === 'connection' && !['approve', 'skip'].includes(a.value))
        throw Error('Review this connection again.')
      if (q.type === 'device') {
        if (
          !this.device ||
          (a.value !== 'allow' && a.value !== 'deny') ||
          a.dismiss ||
          a.lock ||
          a.answers ||
          a.reason
        )
          throw Error('Choose an available decision.')
        this.device.answer(target.frame, a.value === 'allow')
        this.requests.delete(key)
        this.waiting.invalidate()
        return { question: q }
      }
      // A closing frame without answers cancels only the remaining questions.
      // Hermes keeps any answers already locked on the request.
      const result = a.dismiss
        ? {}
        : a.type === 'approval'
          ? {
              choice: a.value,
              ...(include ? { include } : {}),
              ...(a.reason?.trim() ? { reason: a.reason.trim() } : {}),
            }
          : a.type === 'clarify'
            ? {
                answers: Object.fromEntries(
                  (q.questions ?? []).map((item) => [
                    item.qid,
                    Object.hasOwn(q.locked ?? {}, item.qid)
                      ? q.locked![item.qid]
                      : (a.answers?.[item.qid] ?? null),
                  ]),
                ),
              }
            : a.type === 'connection'
              ? {
                  settled_by: 'continue',
                  targets: (target.question.targets ?? []).map((t) => ({
                    name: t.name,
                    status: a.value === 'approve' ? 'approved' : 'skipped',
                  })),
                }
              : { value: a.value || (q.protectedKind && q.protectedKind !== 'password' ? '' : null) }
      const claim = q.type === 'approval' && this.claimApproval(a.profile, a.sid, q)
      if (target.frame.respond(result) === false) {
        if (claim) this.sentApprovals.delete(claim)
        throw new Error('Reconnect to Hermes before answering.')
      }
      this.requests.delete(key)
      this.promptDeadlines.delete(key)
      this.waiting.invalidate()
      return { question: q }
    }
    // The canonical wire accepts four fields, and the kept jobs only for a card that lists some. Verify the full displayed
    // prompt against the owner immediately before its generation-fenced answer.
    if (!this.hasChat(a.profile, a.sid)) throw new Error('Reconnect and review the request first.')
    const snapshot = await this.subscribe(a.profile, a.sid)
    const matches = snapshot.prompts?.filter((q) => q.prompt_id === a.id && q.kind === a.type)
    const pending = matches?.length === 1 && matches[0]
    if (
      !pending ||
      (a.type === 'approval' && (!snapshot.subscription_id || !Number.isSafeInteger(a.generation))) ||
      snapshot.session_id !== a.sid ||
      snapshot.execution_generation !== a.generation ||
      this.clients.get(a.profile) !== client ||
      (snapshot.info.profile_name && snapshot.info.profile_name !== a.profile)
    )
      throw new Error('This request is no longer pending.')
    const question = this.pendingQuestion(a.profile, a.sid, pending)
    check(question)
    if (a.lock) throw Error('This gateway needs the whole answer.')
    const payload = { session_id: a.sid, prompt_id: a.id, execution_generation: a.generation }
    const claim = a.type === 'approval' ? this.claimApproval(a.profile, a.sid, question) : ''
    const result =
      a.type === 'approval'
        ? await client
            .request<W.PromptResponseResult>('approval.respond', {
              ...payload,
              choice: a.value,
              ...(include ? { include } : {}),
            })
            .catch((error) => {
              // Hermes checks the answer before it settles anything. A lost or late receipt proves nothing.
              if (jsonRpcErrorReason(error) === 'invalid_params') {
                this.sentApprovals.delete(claim)
                throw Error('Hermes did not accept this answer. Review the request and try again.')
              }
              throw Error('Hermes did not confirm the decision. Check the chat before continuing.')
            })
        : await client.request<W.PromptResponseResult>('clarify.respond', { ...payload, answer: a.value })
    if (result.status !== 'resolved' || result.prompt_id !== a.id)
      throw new Error('This request was already resolved or expired.')
    if (a.type === 'approval') this.approvalFrames.delete(ref(a.profile, a.sid, a.id))
    this.promptDeadlines.delete(ref(a.profile, a.sid, a.id))
    this.waiting.invalidate()
    return { question }
  }
  // The folder each listed project had, for a rename after another device removed it. Never taken from the window.
  private projectRoots = new Map<string, Map<string, string>>()
  private noteProjects<T>(profile: string, answer: T) {
    const { projects } = record(answer)
    const roots = this.projectRoots.get(profile) ?? new Map<string, string>()
    for (const project of Array.isArray(projects) ? projects.slice(0, 1000).map(record) : []) {
      const folder = projectFolders(project as unknown as W.ProjectInfo)[0]
      if (string(project.id) && folder && (roots.has(string(project.id)) || roots.size < 5000))
        roots.set(string(project.id), folder)
    }
    this.projectRoots.set(profile, roots)
    return answer
  }
  async rpc(profile: string, method: RpcName, params: Record<string, unknown>) {
    if (!allowedMethods.includes(method)) throw new Error('This Hermes action is unavailable.')
    if ('profile' in params) throw new Error('Profile selection must match the active connection.')
    if (method === 'session.account_usage') {
      const sid = params.session_id
      if (typeof sid !== 'string' || !this.hasChat(profile, sid))
        throw Error('Open the matching conversation first.')
      return this.client(profile).request(method, { session_id: sid })
    }
    if (method === 'prompt.recheck_detached_hold' || method === 'prompt.resolve_unknown') {
      const { session_id, admission_id, execution_generation } = params
      if (
        typeof session_id !== 'string' ||
        !this.hasChat(profile, session_id) ||
        typeof admission_id !== 'string' ||
        !admission_id ||
        typeof execution_generation !== 'number' ||
        !Number.isSafeInteger(execution_generation) ||
        execution_generation < 0
      )
        throw Error('Reopen this chat to check the interrupted reply.')
      return this.client(profile).request(method, { session_id, admission_id, execution_generation })
    }
    if (method === 'commands.catalog' || method === 'complete.slash') {
      const sid = params.session_id
      if (sid != null && (typeof sid !== 'string' || !this.hasChat(profile, sid)))
        throw Error('Open this conversation to browse commands.')
      const scope = sid ? { session_id: sid } : { profile }
      if (method === 'commands.catalog')
        return this.readCache.get(
          'misc',
          profile,
          JSON.stringify([method, scope]),
          CACHED_RPC_TTL[method]!.ttl,
          () => this.client(profile).request(method, scope),
        )
      const text = string(params.text)
      if (!/^\/[\w.:-]+[ \t][^\r\n]*$/.test(text) || text.length > 2048)
        throw Error('Choose a command to complete.')
      return this.client(profile).request(method, { ...scope, text })
    }
    if (method === 'vault.list' || method === 'vault.sources') {
      const response = record(await this.client(profile).request(method, { profile }))
      return method === 'vault.list'
        ? { items: itemMetadata(response.items ?? []) }
        : { sources: sourceMetadata(response.sources ?? []) }
    }
    if (method === 'skills.manage') {
      const { action, query, page } = params
      if (action === 'browse' && Number.isSafeInteger(page) && Number(page) > 0)
        return this.client(profile).request(method, { profile, action, page, page_size: 20 }, 60000)
      if (
        (action === 'inspect' || action === 'search' || action === 'install') &&
        typeof query === 'string' &&
        query.trim() &&
        query.length <= 1024 &&
        !/[\x00-\x1f]/.test(query)
      )
        return this.client(profile)
          .request(method, { profile, action, query }, 60000)
          .catch((error) => {
            throw action === 'install' ? skillInstallError(error) : error
          })
      if (action !== 'browse' && action !== 'inspect' && action !== 'search' && action !== 'install')
        throw Error('This Marketplace action is unavailable.')
      throw Error('Choose a skill from Marketplace.')
    }
    if (method === 'delegation.status' || method === 'session.active_list')
      return this.client(profile).request(method, { profile })
    if (method === 'session.foreign.list') {
      const { source, offset = 0 } = params
      if (
        (source !== undefined && source !== 'claude' && source !== 'codex') ||
        !Number.isSafeInteger(offset) ||
        Number(offset) < 0
      )
        throw Error('Choose a valid coding session source and page.')
      return this.client(profile).request(method, { profile, source, offset, limit: 50 }, 60000)
    }
    if (method === 'session.foreign.preview' || method === 'session.foreign.import') {
      const id = string(params.id)
      if (!id || id.length > 4096 || /[\x00-\x1F]/.test(id)) throw Error('Choose a session from the gateway.')
      return this.client(profile).request(method, { profile, id }, 60000)
    }
    if (method === 'setup.runtime_check') return this.client(profile).request(method, {})
    if (['groups.capabilities', 'groups.create', 'groups.members.update'].includes(method)) {
      if (profile !== 'default') throw new Error('Choose the primary gateway for groups.')
      if (method !== 'groups.capabilities') {
        const members = params.members
        if (
          !Array.isArray(members) ||
          members.length < 2 ||
          members.length > 6 ||
          new Set(members.map((m) => m?.profile)).size !== members.length ||
          members.some(
            (m) =>
              !this.profiles.rows.has(m?.profile) ||
              m.target?.kind !== 'local' ||
              m.target?.profile !== m.profile,
          )
        ) {
          throw new Error('Choose two to six different Bots from this Mac.')
        }
      }
      if (this.makeClient === clientFor && bootstrap('default')) {
        if (!this.groupOwner) {
          this.groupOwner = clientFor('default', false, true)
          this.groupOwner.start()
          this.groupOwner.drain()
        }
        return this.groupOwner.request(method, params)
      }
    }
    if (method === 'projects.create') {
      const folders = params.folders ?? []
      if (!Array.isArray(folders) || folders.length > 64) throw new Error('Choose the project folders again.')
      params = {
        name: params.name,
        description: params.description,
        folders: folders.map((path) => this.files.chosenDirectory(path)),
        use: params.use === true,
      }
    }
    if (method === 'projects.update') {
      try {
        return await renameProject(
          params,
          this.projectRoots.get(profile)?.get(string(params.id)),
          (change, target) => this.client(profile).request(change, target, 30000),
        )
      } finally {
        this.readCache.invalidateDomain('projects-meta')
        this.readCache.invalidateDomain('project-sessions')
      }
    }
    if (method === 'projects.delete') {
      try {
        return await deleteProject(params.id, (target) => this.client(profile).request(method, target, 30000))
      } finally {
        this.readCache.invalidateDomain('projects-meta')
        this.readCache.invalidateDomain('project-sessions')
      }
    }
    if (method === 'projects.add_folder') this.files.chosenDirectory(params.path)
    if (method === 'message.react') {
      const { session_id, row_id, newest_role, emoji, author } = params
      if (
        !this.hasChat(profile, string(session_id)) ||
        author !== 'user' ||
        (emoji !== null && (typeof emoji !== 'string' || !emoji || emoji.length > 256)) ||
        (row_id != null
          ? !Number.isSafeInteger(row_id) || Number(row_id) <= 0 || newest_role != null
          : !['user', 'assistant'].includes(string(newest_role)))
      )
        throw Error('Choose a message from the open chat.')
      return this.client(profile).request(method, {
        session_id,
        emoji,
        author,
        ...(row_id != null ? { row_id } : { newest_role }),
      })
    }
    if (SESSION_SCOPED_RPC.has(method)) {
      const sid = params.session_id
      if (typeof sid !== 'string' || !this.hasChat(profile, sid))
        throw new Error('Open the matching conversation first.')
    }
    if (method === 'bot_delivery.list') {
      const rows = await this.client(profile).request<W.BotDeliveryListResult>(method, {}, 10000)
      if (rows.sender !== profile || !Array.isArray(rows.deliveries))
        throw Error('Could not verify the sending Bot.')
      return rows
    }
    if (method.startsWith('display.')) {
      // Scope even when several profiles use a shared primary gateway.
      return this.client(profile).request(method, { profile })
    }
    if (method === 'cron.manage') {
      const action = string(params.action)
      if (!['list', 'add', 'pause', 'resume', 'remove'].includes(action))
        throw new Error('Unsupported routine action.')
      if (action === 'list') {
        const listParams: Record<string, unknown> = { action: 'list' }
        if (params.include_disabled !== undefined)
          listParams.include_disabled = params.include_disabled === true
        const response = await this.client(profile).request<Record<string, unknown>>(method, listParams)
        return Array.isArray(response.jobs)
          ? { ...response, jobs: response.jobs.filter((job) => !taskRunner(job)) }
          : response
      }
      if (action === 'add') {
        for (const key of Object.keys(params)) {
          if (!CRON_ADD_FIELDS.has(key)) throw new Error('A job field is invalid or too long.')
        }
        const checkString = (value: unknown, max: number, required: boolean) => {
          if (value == null || (!required && value === '')) return undefined
          if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
            throw new Error('A job field is invalid or too long.')
          if (maskSecrets(value) !== value)
            throw new Error('Remove credentials from the scheduled job before saving.')
          return value
        }
        const schedule = checkString(params.schedule, 256, true)!
        const prompt = checkString(params.prompt, 64000, true)!
        const name = checkString(params.name, 150, false)
        const deliver = checkString(params.deliver, 256, false)
        let repeat: number | string | undefined
        if (params.repeat != null) {
          if (
            (typeof params.repeat === 'number' &&
              Number.isSafeInteger(params.repeat) &&
              params.repeat >= 0 &&
              params.repeat <= 100000) ||
            (typeof params.repeat === 'string' && /^\d{1,6}$/.test(params.repeat))
          ) {
            repeat = params.repeat
          } else {
            throw new Error('A job field is invalid or too long.')
          }
        }
        let continuity: boolean | string | undefined
        if (params.continuity != null) {
          if (
            typeof params.continuity === 'boolean' ||
            (typeof params.continuity === 'string' && ['true', 'false'].includes(params.continuity))
          ) {
            continuity = params.continuity
          } else {
            throw new Error('A job field is invalid or too long.')
          }
        }
        if (taskRunner({ name, prompt })) throw new Error('This routine is managed by Hermes HQ.')
        try {
          return await this.client(profile).request(method, {
            action: 'add',
            schedule,
            prompt,
            ...(name !== undefined ? { name } : {}),
            ...(deliver !== undefined ? { deliver } : {}),
            ...(repeat !== undefined ? { repeat } : {}),
            ...(continuity !== undefined ? { continuity } : {}),
          })
        } finally {
          this.readCache.invalidateDomain('jobs', profile)
        }
      }
      for (const key of Object.keys(params)) {
        if (key !== 'action' && key !== 'name') throw new Error('Select a valid job for this Bot.')
      }
      const name = params.name
      if (typeof name !== 'string' || !CRON_JOB_ID.test(name) || ['unknown', '.', '..'].includes(name))
        throw new Error('Select a valid job for this Bot.')
      const listed = await this.client(profile).request<Record<string, unknown>>(method, {
        action: 'list',
        include_disabled: true,
      })
      if (listed.success === false || listed.error || !Array.isArray(listed.jobs))
        throw new Error('Refresh Jobs to verify this routine before updating it.')
      if (
        listed.jobs.some((job) => {
          const row = record(job)
          return (
            (string(row.job_id) === name || string(row.id) === name || string(row.name) === name) &&
            taskRunner(row)
          )
        })
      ) {
        throw new Error('This routine is managed by Hermes HQ.')
      }
      try {
        return await this.client(profile).request(method, { action, name })
      } finally {
        this.readCache.invalidateDomain('jobs', profile)
      }
    }
    if (method === 'profiles.get_asset' && params.asset !== 'avatar')
      throw new Error('Only profile images are supported.')
    if (method === 'profiles.describe' || method === 'profiles.get_asset') {
      if (params.name !== profile) throw new Error('Profile mismatch.')
      const refresh = params.refresh === true
      // Returning from Tools or Apps needs a new snapshot, including any change made elsewhere.
      if (refresh) this.invalidateProfiles(profile)
      params = method === 'profiles.describe' ? { name: profile } : { name: profile, asset: 'avatar' }
      const policy = CACHED_RPC_TTL[method]!
      const ttl = method === 'profiles.get_asset' && refresh ? 0 : policy.ttl
      return this.readCache.get(policy.domain, profile, JSON.stringify([method, params]), ttl, () =>
        this.client('default').request(method, params),
      )
    }
    const cachePolicy = CACHED_RPC_TTL[method]
    if (cachePolicy) {
      const refresh = params.refresh === true
      const fresh = method === 'model.options' && params.fresh === true
      let requestParams = params
      if ('refresh' in params && method !== 'model.options') {
        const { refresh: _refresh, ...rest } = params
        requestParams = rest
      }
      if ('fresh' in requestParams && method === 'model.options') {
        const { fresh: _fresh, ...rest } = requestParams
        requestParams = rest
      }
      const ttl =
        refresh || (method === 'model.options' && (params.picker_usage === true || Boolean(requestParams.session_id)))
          ? 0
          : cachePolicy.ttl
      if (refresh) this.readCache.invalidateDomain(cachePolicy.domain, profile)
      return this.readCache.get(
        cachePolicy.domain,
        profile,
        JSON.stringify([method, requestParams]),
        ttl,
        () => {
          if (method === 'model.options') return this.modelOptions(profile, requestParams)
          if (method === 'projects.tree') return this.projectTree(profile, requestParams)
          const answer = this.client(profile).request(method, requestParams)
          return method === 'projects.list' ? answer.then((list) => this.noteProjects(profile, list)) : answer
        },
        undefined,
        fresh ? { bypassCache: true } : undefined,
      )
    }
    if (method === 'provider.auth.refresh') {
      try {
        return await this.client(profile).request(method, params)
      } finally {
        this.readCache.invalidateDomain('misc', profile)
      }
    }
    if (PROJECT_WRITES.has(method)) {
      try {
        return await this.client(profile).request(method, params)
      } finally {
        this.readCache.invalidateDomain('projects-meta')
        this.readCache.invalidateDomain('project-sessions')
      }
    }
    if (method === 'inbox.read') {
      try {
        return await this.client(profile).request(method, params)
      } finally {
        this.readCache.invalidateDomain('older', profile)
        this.readCache.invalidateDomain('sessions', profile)
      }
    }
    return this.client(profile).request(method, params)
  }
  async roster({ restart, start }: Ops['roster'][0]) {
    const existing = this.clients.get('default')
    const stale =
      !!existing && (this.clientBootstrapFailed.has(existing) || this.clientState.get(existing) === 'offline')
    if (restart || start || stale) this.close()
    const current = this.client('default', start)
    try {
      return await this.profiles.list()
    } catch (error) {
      if (this.clients.get('default') === current && this.clientState.get(current) !== 'online') {
        this.clientBootstrapFailed.add(current)
      }
      throw error
    }
  }
  // The precise title lookup is separate from the searchable session picker.
  // A failed read never means "no chat": only a confirmed absence may create one.
  async mainSession(profile: string, linked = false) {
    return storedId(await this.registry(profile, linked))
  }
  async mainChatFolder(profile: string) {
    const canonical = this.profiles.rows.get(profile)?.canonical_session
    const metaCwd = string(record(canonical).cwd)
    if (metaCwd) return metaCwd
    const canonicalId = canonical?.resolved_id || canonical?.id
    if (canonicalId) {
      const openCwd = this.workspaces.get(keyFor(profile, canonicalId))
      if (openCwd) return openCwd
    }
    if (!this.peekClient(profile) && this.remote) {
      const listed = await this.remoteSessions(profile, 'stored')
      if (listed) {
        const match = listed.sessions.find(
          (row) => primaryChat(row) && primaryChat(row, canonical?.id, canonical?.resolved_id),
        )
        const remoteCwd = string(match?.cwd)
        if (remoteCwd) return remoteCwd
        if (match) return undefined
      }
    }
    return string((await this.registry(profile, false, false))?.cwd) || undefined
  }
  private async registry(
    profile: string,
    linked = false,
    fresh = true,
  ): Promise<W.CanonicalSessionListRow | undefined> {
    if (!fresh && !linked) {
      return this.readCache.get('sessions', profile, 'registry', 0, () => this.registry(profile, false, true))
    }
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const { sessions, next_cursor } = await client.request<W.CanonicalListResult>('session.list', {
      title: TITLE,
      include_hidden: true,
      limit: 200,
    })
    if (!current()) throw Error('The connection changed. Reopen this chat.')
    if (!Array.isArray(sessions)) throw new Error('Could not check the main conversation.')
    const canonical = this.profiles.rows.get(profile)?.canonical_session
    if (!sessions.length && !next_cursor && !canonical) return
    const candidates = sessions.filter(
      (row) => primaryChat(row) && primaryChat(row, canonical?.id, canonical?.resolved_id),
    )
    if (linked && candidates.some((row) => !visibleLinkedChat(record(row), profile)))
      throw Error('This chat is no longer available.')
    // Repeated title hits can be aliases of the same stored conversation.
    // Never attach to the first of two unrelated matches, or create a second
    // primary chat after an incomplete response.
    const selected = storedId(candidates[0])
    if (!selected || candidates.some((row) => storedId(row) !== selected) || (next_cursor && !canonical))
      throw new Error('Hermes could not confirm this bot’s main conversation. Try refreshing.')
    return candidates[0]
  }
  private async remoteAllSessions(): Promise<Record<string, unknown> | undefined> {
    if (!this.remote || this.remoteSessionsMissing || this.remoteSessionsPartial) return
    const remote = this.remote
    const gate = reachability(this.peekClient('default') ?? remote)
    try {
      return await this.readCache.get('sessions', '*', 'profiles-all', 3000, async () => {
        const note = gate.admit()
        if (note === 'offline' || note === 'stall') throw new GatewayHttpError(0)
        const signal = AbortSignal.timeout(15000)
        let noted = false
        try {
          const res = await remote(
            '/api/profiles/sessions?limit=200&offset=0&min_messages=0&archived=exclude&order=recent&profile=all',
            {
              method: 'GET',
              headers: { accept: 'application/json' },
              credentials: 'omit',
              redirect: 'error',
              signal,
            },
          )
          if (res.status === 404 || res.status === 405) {
            await res.body?.cancel().catch(() => {})
            this.remoteSessionsMissing = true
            noted = true
            note?.(res.status)
            throw new GatewayHttpError(res.status)
          }
          try {
            const parsed = await responseJSON(res)
            noted = true
            note?.(res.status)
            return parsed
          } catch (err) {
            if (err instanceof GatewayHttpError && err.status) {
              noted = true
              note?.(err.status)
            }
            throw err
          }
        } catch (err) {
          if (!noted) {
            if (err instanceof GatewayHttpError && err.status) note?.(err.status)
            else
              note?.(
                signal.aborted || (err instanceof Error && err.name === 'TimeoutError')
                  ? 'timeout'
                  : 'unreachable',
              )
          }
          throw err
        }
      })
    } catch {
      return
    }
  }
  private async remoteProfileSessions(
    profile: string,
    scope: 'stored' | 'live',
  ): Promise<W.CanonicalListResult | undefined> {
    if (!this.remote || this.remoteProfileSessionsMissing || this.remoteProfilePartial.has(profile)) return
    const remote = this.remote
    const gate = reachability(this.peekClient(profile) ?? remoteProfileTarget(remote, profile))
    let data: Record<string, unknown>
    try {
      data = await this.readCache.get('sessions', profile, 'remote-profile-sessions', 3000, async () => {
        const note = gate.admit()
        if (note === 'offline' || note === 'stall') throw new GatewayHttpError(0)
        const signal = AbortSignal.timeout(15000)
        let noted = false
        try {
          const route =
            '/api/sessions?limit=200&offset=0&min_messages=0&archived=exclude&order=recent&profile=' +
            encodeURIComponent(profile)
          const headers: Record<string, string> = { accept: 'application/json' }
          const saved = revalidation(remote, route)
          const kept = saved?.kept(route)
          if (kept) headers['if-none-match'] = kept.tag
          const res = await remote(route, {
            method: 'GET',
            headers,
            credentials: 'omit',
            redirect: 'error',
            signal,
          })
          if (saved && [401, 403].includes(res.status)) saved.clear()
          if (kept && res.status === 304) {
            await res.body?.cancel().catch(() => {})
            noted = true
            note?.(200)
            return JSON.parse(kept.text) as Record<string, unknown>
          }
          if (res.status === 404 || res.status === 405) {
            await res.body?.cancel().catch(() => {})
            this.remoteProfileSessionsMissing = true
            noted = true
            note?.(res.status)
            throw new GatewayHttpError(res.status)
          }
          try {
            const parsed = await responseJSON(res)
            saved?.save(route, res.headers.get('etag'), parsed)
            noted = true
            note?.(res.status)
            return parsed
          } catch (err) {
            if (err instanceof GatewayHttpError && err.status) {
              noted = true
              note?.(err.status)
            }
            throw err
          }
        } catch (err) {
          if (!noted) {
            if (err instanceof GatewayHttpError && err.status) note?.(err.status)
            else
              note?.(
                signal.aborted || (err instanceof Error && err.name === 'TimeoutError')
                  ? 'timeout'
                  : 'unreachable',
              )
          }
          throw err
        }
      })
    } catch {
      return
    }
    if (!data || !Array.isArray(data.sessions)) return
    if (record(data.storage)[profile] === 'corrupt') return
    if (Array.isArray(data.errors) && data.errors.some((e) => string(record(e).profile) === profile)) return
    const topProfile = string(data.profile)
    const topProfileName = string(data.profile_name)
    if ((topProfile && topProfile !== profile) || (topProfileName && topProfileName !== profile)) return
    const rawRows = data.sessions
    const hasTotal = Number.isSafeInteger(data.total)
    if (data.has_more === true || (hasTotal ? Number(data.total) > rawRows.length : rawRows.length >= 200)) {
      this.remoteProfilePartial.add(profile)
      return
    }
    const requireOwner = profile !== 'default' && topProfile !== profile && topProfileName !== profile
    if (
      requireOwner &&
      rawRows.length > 0 &&
      !rawRows.some((raw) => {
        const r = record(raw)
        return (string(r.profile) || string(r.profile_name)) === profile
      })
    )
      return
    return this.mapRemoteSessions(rawRows, profile, scope, requireOwner)
  }
  private mapRemoteSessions(
    rawRows: unknown[],
    profile: string,
    scope: 'stored' | 'live',
    requireOwner: boolean,
  ): W.CanonicalListResult | undefined {
    // Refuse unscoped responses when rows exist in cross-profile batches so we never bleed across profiles.
    if (
      requireOwner &&
      rawRows.length &&
      rawRows.every((raw) => {
        const r = record(raw)
        return !string(r.profile) && !string(r.profile_name)
      })
    )
      return
    const sessions: W.CanonicalSessionListRow[] = []
    const seen = new Set<string>()
    for (const raw of rawRows) {
      const r = record(raw)
      const owner = string(r.profile) || string(r.profile_name)
      if (
        (requireOwner && (!owner || owner !== profile)) ||
        (r.profile && r.profile !== profile) ||
        (r.profile_name && r.profile_name !== profile)
      )
        continue
      if (r.hidden === true || r.archived === true) continue
      const running = typeof r.running === 'boolean' ? r.running : r.is_active === true
      if (scope === 'live' && !running) continue
      const tip = string(r.id) || string(r.session_id)
      if (!tip || tip.length > 200) continue
      const root = string(r._lineage_root_id) || tip
      const id = hermesSessionId(tip, root)
      if (seen.has(id)) continue
      seen.add(id)
      const active = Number(r.last_active ?? r.last_active_at)
      sessions.push({
        session_id: id,
        id: root,
        resolved_id: id,
        title: string(r.title),
        preview: cleanPreviewText(string(r.preview)).slice(0, 180),
        source: string(r.source) || null,
        started_at: Number(r.started_at) || null,
        last_active_at: Number.isFinite(active) ? active : null,
        pinned: !!r.pinned,
        ...(typeof r.unread === 'boolean' ? { unread: r.unread } : {}),
        ...(typeof r.last_read_at === 'number' ? { last_read_at: r.last_read_at } : {}),
        ...(typeof r.project_id === 'string' ? { project_id: r.project_id } : {}),
        message_count: Number(r.message_count) || 0,
        running,
        ...(typeof r.cwd === 'string' ? { cwd: r.cwd } : {}),
        ...(typeof r.workspace === 'string' ? { workspace: r.workspace } : {}),
        ...(typeof r.profile === 'string' ? { profile: r.profile } : {}),
        ...(typeof r.profile_name === 'string' ? { profile_name: r.profile_name } : {}),
      } as W.CanonicalSessionListRow)
    }
    // A complete HTTP batch can include pins beyond the RPC picker's first 50 rows.
    return { scope, sessions, next_cursor: null }
  }
  private async remoteSessions(
    profile: string,
    scope: 'stored' | 'live',
  ): Promise<W.CanonicalListResult | undefined> {
    if (!this.remoteSessionsMissing && !this.remoteSessionsPartial) {
      const data = await this.remoteAllSessions()
      if (data && Array.isArray(data.sessions)) {
        if (record(data.storage)[profile] === 'corrupt') return
        if (Array.isArray(data.errors) && data.errors.some((e) => string(record(e).profile) === profile)) return
        const rawRows = data.sessions
        const hasTotal = Number.isSafeInteger(data.total)
        if (data.has_more === true || (hasTotal ? Number(data.total) > rawRows.length : rawRows.length >= 200)) {
          this.remoteSessionsPartial = true
          // If one profile alone already filled the 200-row batch, its per-profile HTTP
          // list is also cut short, so skip downloading it again only to discard it.
          const counts = new Map<string, number>()
          for (const raw of rawRows) {
            const r = record(raw)
            const owner = string(r.profile) || string(r.profile_name)
            if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1)
          }
          for (const [owner, n] of counts) if (n >= 200) this.remoteProfilePartial.add(owner)
        } else {
          return this.mapRemoteSessions(rawRows, profile, scope, true)
        }
      }
    }
    if (this.remoteSessionsPartial || this.remoteSessionsMissing) {
      return this.remoteProfileSessions(profile, scope)
    }
    return
  }
  // Read only for a verifiable unread boundary. A zero mark is intentional,
  // and a missing one gives us no way to separate a new reply from old text.
  async visibleSessions(profile: string, list: W.CanonicalListResult, unreadOnly = true) {
    const candidates = list.sessions.filter((row) => record(row).unread && millis(record(row).last_read_at) > 0)
    const quiet = new Set<string>()
    const queue: { sid: string; since: number; stampKey: string }[] = []
    for (const row of candidates) {
      const sid = storedId(row)
      if (!sid) continue
      const since = millis(record(row).last_read_at)
      const stampKey = JSON.stringify([
        profile,
        sid,
        since,
        row.message_count ?? null,
        millis(row.last_active_at),
        !!row.running,
        hash(string(row.preview)),
      ])
      const cached = this.visibleUnreadCache.get(stampKey)
      if (cached) {
        this.visibleUnreadCache.delete(stampKey)
        this.visibleUnreadCache.set(stampKey, cached)
        if (cached.quiet) quiet.add(sid)
        continue
      }
      // Every dot is verified once and cached until its chat changes (singleflighted & page-bounded).
      queue.push({ sid, since, stampKey })
    }

    const verify = ({ sid, since, stampKey }: { sid: string; since: number; stampKey: string }) => {
      const active = this.visibleUnreadFlights.get(stampKey)
      if (active) return active
      const gEpoch = this.globalVisibleUnreadEpoch
      const pEpoch = this.visibleUnreadEpoch.get(profile) ?? 0
      const task = (async () => {
        try {
          let cursor: string | undefined
          const history: W.StoredTranscriptRow[] = []
          const seen = new Set<string>()
          let isQuiet = false
          let cacheable = true
          for (let pages = 0; pages < MAX_VISIBLE_UNREAD_PAGES; pages++) {
            const { source: page } = await this.storedPage(profile, sid, 200, cursor)
            if (page.reset) {
              cacheable = false
              break
            }
            if (!page.rows.length) break
            history.unshift(...page.rows)
            cursor = page.next_cursor ?? undefined
            // Include the start of the turn, even when its trigger is older than the read mark.
            if (
              !cursor ||
              page.rows.some(
                (r) => r.role === 'user' && millis(r.timestamp) > 0 && millis(r.timestamp) <= since,
              )
            ) {
              const at = unreadTime(toMessages(history), false)
              if (at !== undefined && at <= since) isQuiet = true
              break
            }
            if (seen.has(cursor)) break
            seen.add(cursor)
          }
          if (
            cacheable &&
            this.globalVisibleUnreadEpoch === gEpoch &&
            (this.visibleUnreadEpoch.get(profile) ?? 0) === pEpoch
          ) {
            this.visibleUnreadCache.delete(stampKey)
            this.visibleUnreadCache.set(stampKey, { quiet: isQuiet, profile })
            while (this.visibleUnreadCache.size > MAX_VISIBLE_UNREAD_CACHE)
              this.visibleUnreadCache.delete(this.visibleUnreadCache.keys().next().value!)
          }
          return isQuiet
        } catch {
          /* Keep the server dot when history cannot be verified. */
          return false
        }
      })().finally(() => {
        if (this.visibleUnreadFlights.get(stampKey) === task) this.visibleUnreadFlights.delete(stampKey)
      })
      this.visibleUnreadFlights.set(stampKey, task)
      return task
    }

    await Promise.all(
      Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (queue.length) {
          const item = queue.shift()!
          if (await verify(item)) quiet.add(item.sid)
        }
      }),
    )
    return {
      ...list,
      sessions: list.sessions.flatMap((row) => {
        if (!quiet.has(storedId(row)!)) return [row]
        return unreadOnly ? [] : [{ ...row, unread: false }]
      }),
    }
  }
  /** `pins`: chats pinned in this app. One too old for the first page is looked up by its id. */
  async shareSessions(profile: string, pins: string[] = []) {
    const [main, page] = await Promise.all([
      this.mainSession(profile),
      this.readSessions({ profile, scope: 'stored' }, true),
    ])
    const missing = pins.filter((sid) => !page.sessions.some((row) => storedId(row) === sid)).slice(0, 12)
    const older = await Promise.all(
      missing.map((sid) =>
        this.readSessions({ profile, query: sid }, true).then(
          (found) => found.sessions.filter((row) => storedId(row) === sid),
          () => [],
        ),
      ),
    )
    return recentChats([...page.sessions, ...older.flat()], main, new Set(pins))
  }
  /** A chat with news moves to the top, so what lies far down the unread index changes only when someone marks an
   * old chat. Keep that part longer, and a long history costs a few reads a minute instead of one for every change. */
  scopedRead<T>({ profile, scope, cursor, query }: Ops['sessions'][0], load: () => Promise<T>): Promise<T> {
    const deep = scope === 'unread' && !query?.trim() && Number(cursor) >= 600
    const key = JSON.stringify(['scoped', scope, cursor ?? '', query ?? ''])
    return this.readCache.get(deep ? 'older' : 'sessions', profile, key, deep ? 60_000 : 0, load)
  }
  async sessions(q: Ops['sessions'][0]): Promise<W.CanonicalListResult> {
    const list = await this.readSessions(q, false)
    this.waiting.note(q.profile, list.sessions)
    // Preserve the HTTP-only roster path: ordinary previews must not attach a
    // websocket (or consume a second reachability admission) just to list chats.
    if (!list.sessions.some((row) => /^\[User message\](?:\s|$)/.test(row.preview ?? ''))) return list
    let needsFetch = false
    const preResolved = list.sessions.map((row) => {
      if (!/^\[User message\](?:\s|$)/.test(row.preview ?? '')) return row
      const sid = storedId(row)
      if (!sid) return row
      const stamp = JSON.stringify([row.message_count ?? null, millis(row.last_active_at), row.preview ?? ''])
      const cached = this.mixedPreviewCache.get(q.profile + '\0' + sid)
      if (cached && cached.stamp === stamp) return { ...row, preview: cached.preview }
      needsFetch = true
      return row
    })
    if (!needsFetch) return { ...list, sessions: preResolved }
    const client = this.client(q.profile)
    const current = this.currentConnection(q.profile, client)
    const shown = await mixedQueuePreviews(
      { ...list, sessions: preResolved },
      async (sid) => {
        const { source } = await this.storedPage(q.profile, sid, 18)
        return source.reset ? [] : source.rows
      },
      (sid) => ({ submitted: (id, text) => this.conversation.matches(q.profile, sid, id, text) }),
    )
    if (!current()) throw Error('The connection changed. Reopen the chat list.')
    for (let i = 0; i < shown.sessions.length; i++) {
      const orig = list.sessions[i]
      const updated = shown.sessions[i]
      if (!orig || !/^\[User message\](?:\s|$)/.test(orig.preview ?? '')) continue
      const sid = storedId(orig)
      if (!sid) continue
      const key = q.profile + '\0' + sid
      const stamp = JSON.stringify([orig.message_count ?? null, millis(orig.last_active_at), orig.preview ?? ''])
      this.mixedPreviewCache.delete(key)
      this.mixedPreviewCache.set(key, { stamp, preview: updated.preview })
      while (this.mixedPreviewCache.size > 500) {
        const oldest = this.mixedPreviewCache.keys().next().value
        if (oldest === undefined) break
        this.mixedPreviewCache.delete(oldest)
      }
    }
    return shown
  }
  private async readSessions(
    { profile, scope, query, cursor }: Ops['sessions'][0],
    fresh: boolean,
  ): Promise<W.CanonicalListResult> {
    if (scope === 'archived' || scope === 'pinned' || scope === 'unread')
      return filteredSessions(this.profiles, { profile, scope, query, cursor })
    const target = scope === 'live' ? 'live' : 'stored'
    if (!fresh && !query && !(target === 'stored' && cursor) && this.remote) {
      const batched = await this.remoteSessions(profile, target)
      if (batched) return batched
    }
    const load = () =>
      target === 'live'
        ? this.client(profile).request<W.CanonicalListResult>('session.list', {
            scope: 'live',
            picker: true,
            limit: 200,
          })
        : this.client(profile).request<W.CanonicalListResult>('session.list', {
            scope: 'stored',
            picker: true,
            limit: 50,
            ...(query ? { query } : {}),
            ...(cursor ? { cursor } : {}),
          })
    if (fresh) return load()
    // Only join a read under way. A kept list hides a chat started elsewhere until something else
    // refreshes, since opening Sessions and pressing Refresh both read once.
    return this.readCache.get(
      'sessions',
      profile,
      JSON.stringify([target, query ?? '', target === 'stored' ? (cursor ?? '') : '']),
      0,
      load,
    )
  }
  // Only for a choice made on an archived chat. The picker leaves those out.
  private async archivedRow({
    profile,
    sid,
    archived,
  }: {
    profile: string
    sid: string
    archived?: boolean
  }) {
    if (archived !== true) return undefined
    const page = await this.readSessions({ profile, scope: 'archived', query: sid }, true).catch(
      () => undefined,
    )
    // An older Hermes has no archive list. Its own record of the chat, read next, then has to say that it is archived.
    const matches = (row: W.CanonicalSessionListRow) =>
      storedId(row) === sid || row.id === sid || row.session_id === sid || row.resolved_id === sid
    return page ? page.sessions.find(matches) : ('unlisted' as const)
  }
  // The user's row may come from the stored search, the live list or a remote
  // host's combined list, which count one chat differently. Compare like with
  // like: it is unchanged if any of those, read now, still matches.
  private async checkShown(
    profile: string,
    sid: string,
    row: W.CanonicalSessionListRow,
    shown: Ops['sessionAction'][0]['listed'],
    action?: Ops['sessionAction'][0]['action'],
  ) {
    try {
      return checkListed(shown, row, action)
    } catch (first) {
      const match = (rows?: W.CanonicalSessionListRow[]) => {
        const other = rows?.find((item) => storedId(item) === sid)
        if (!other) return false
        try {
          checkListed(shown, other, action)
          return true
        } catch {
          return false
        }
      }
      if (match((await this.readSessions({ profile, scope: 'live' }, true)).sessions)) return
      if (this.remote) {
        this.readCache.invalidateDomain('sessions', '*')
        this.readCache.invalidateDomain('sessions', profile)
        if (match((await this.remoteSessions(profile, 'stored'))?.sessions)) return
      }
      throw first
    }
  }
  async sessionAction(q: Ops['sessionAction'][0]): Promise<Ops['sessionAction'][1]> {
    const { action, profile, sid } = q
    if (typeof sid !== 'string' || !sid.trim() || sid.length > 200 || sid === 'draft-new')
      throw new Error('Choose a saved conversation.')
    const key = keyFor(profile, sid)
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    if (action === 'rewind' && !this.subscriptions.has(key))
      throw new Error('Open the matching conversation first.')
    const prepared = action === 'delete' ? this.preparedDeletes.get(key) : undefined
    const preparedValid =
      action === 'delete' &&
      !q.listed &&
      !!prepared &&
      prepared.until > Date.now() &&
      prepared.connection === this.connections.get(client) &&
      prepared.revision === q.revision &&
      prepared.generation === q.generation &&
      prepared.archived === !!q.archived
    if (prepared && !preparedValid) this.preparedDeletes.delete(key)

    const primaryPromise = action === 'rewind' ? Promise.resolve(undefined) : this.registry(profile, false, false)
    let primary: W.CanonicalSessionListRow | undefined
    let unlisted = false
    const matchesSid = (row: W.CanonicalSessionListRow) =>
      storedId(row) === sid || row.id === sid || row.session_id === sid || row.resolved_id === sid
    if (action !== 'rewind' && action !== 'restore' && !preparedValid) {
      // Never promote a hidden task-owned chat to an ordinary side chat. Check
      // visibility again after the Undo interval, even for a cached picker row.
      const [resolvedPrimary, candidates] = await Promise.all([
        primaryPromise,
        this.readSessions({ profile, query: sid }, true),
      ])
      primary = resolvedPrimary
      let listed = candidates.sessions.find(matchesSid)
      if (!listed) {
        const live = await this.readSessions({ profile, scope: 'live' }, true)
        listed = live.sessions.find(matchesSid)
      }
      if (!listed) {
        const recent = await this.readSessions({ profile, scope: 'stored' }, false).catch(() => undefined)
        listed = recent?.sessions.find(matchesSid)
      }
      const found = listed ?? (await this.archivedRow(q))
      if (!found && !preparedValid)
        throw new Error('This chat is hidden or no longer available. Refresh the list.')
      if (found === 'unlisted') unlisted = true
      else if (found) await this.checkShown(profile, sid, found, q.listed, action)
    }
    const [resolvedPrimary, snap] = await Promise.all([
      primary === undefined ? primaryPromise : Promise.resolve(primary),
      this.subscribe(profile, sid, action === 'rewind' && !!q.replay),
    ])
    primary = resolvedPrimary
    if (unlisted && !snap.info.archived)
      throw new Error('This chat is hidden or no longer available. Refresh the list.')
    const change = actionPayload(q, snap, primary)
    if (!current()) throw new Error('The gateway changed. Refresh the conversation.')
    if (!change) {
      if (action === 'prepareDelete') {
        const now = Date.now()
        for (const [k, item] of this.preparedDeletes) if (item.until <= now) this.preparedDeletes.delete(k)
        this.preparedDeletes.delete(key)
        this.preparedDeletes.set(key, {
          connection: this.connections.get(client),
          revision: snap.revision,
          generation: snap.execution_generation,
          archived: !!snap.info.archived,
          until: now + PREPARED_DELETE_TTL_MS,
        })
        while (this.preparedDeletes.size > MAX_PREPARED_DELETES)
          this.preparedDeletes.delete(this.preparedDeletes.keys().next().value!)
      }
      return { revision: snap.revision, generation: snap.execution_generation }
    }
    const result = await client.request<W.SessionMutateResult>('session.mutate', {
      session_id: sid,
      request_id: crypto.randomUUID(),
      expected_generation: snap.execution_generation,
      expected_revision: snap.revision,
      ...change,
    })
    if (
      !current() ||
      result.session_id !== sid ||
      !Number.isSafeInteger(result.revision) ||
      (result.operation && result.operation !== change.operation)
    )
      throw new Error('Hermes could not confirm this change. Refresh the conversation.')
    if (action === 'delete') {
      this.preparedDeletes.delete(key)
      this.commandHistory.forget(profile, sid)
      this.displayHistory.forget(profile, sid)
      this.subscriptions.delete(key)
      this.workspaces.delete(key)
      this.shots?.forget(profile, sid)
      this.editCache.clear(profile, sid)
    }
    if (action === 'rewind') this.previewCache.delete(profile)
    this.readCache.invalidateDomain('older', profile)
    this.readCache.invalidateDomain('sessions', profile)
    this.readCache.invalidateDomain('sessions', '*')
    this.invalidateVisibleUnread(profile)
    this.waiting.invalidate()
    if (['delete', 'archive', 'restore'].includes(action)) {
      this.readCache.invalidateDomain('project-sessions', profile)
      this.remoteProfilePartial.delete(profile)
    }
    if (['delete', 'archive', 'restore', 'rewind'].includes(action))
      this.previewVersion.set(profile, (this.previewVersion.get(profile) ?? 0) + 1)
    const generation = result.execution_generation
    return {
      revision: result.revision!,
      generation:
        typeof generation === 'number' && Number.isSafeInteger(generation)
          ? generation
          : snap.execution_generation,
    }
  }
  preview(profile: string): Promise<Partial<Bot>> {
    return this.readCache.get('sessions', profile, 'preview', 0, async () => {
      const version = this.previewVersion.get(profile) ?? 0
      const row = await this.registry(profile, false, false),
        sid = storedId(row)
      if (!sid || !row) return {}
      const stamp = previewStamp(row)
      const saved = this.previewCache.get(profile)
      if (saved?.stamp === stamp) return saved.preview
      const historyVersion = this.historyStamp(profile, sid)
      // Fold the raw pages together. A silent answer can sit on a different
      // page from the routine that woke the Bot. No extra reads for unread state.
      const history: W.StoredTranscriptRow[] = []
      let identified = true
      const load = async (limit: number, cursor?: string) => {
        const { source } = await this.storedPage(profile, sid, limit, cursor)
        if (source.reset) throw Error('The conversation changed. Refresh the Bot list.')
        if (source.session_id !== sid) identified = false
        history.unshift(...source.rows)
        const rows = toMessages(history, undefined, undefined, {
          submitted: (id, text) => this.conversation.matches(profile, sid, id, text),
        })
        this.editCache.apply(profile, sid, rows)
        return { rows, next: source.next_cursor ?? undefined }
      }
      let { rows, next } = await load(18)
      let last = lastShownMessage(rows)
      // A short page can start mid-turn. Recover the triggering message before
      // deciding whether a long reply was addressed to another Bot.
      for (let i = 0; i < 2 && next; i++) {
        if (last && rows.slice(0, rows.indexOf(last)).some((m) => m.role === 'user' || m.author || m.update))
          break
        const earlier = await load(55, next)
        rows = earlier.rows
        next = earlier.next
        last = lastShownMessage(rows)
      }
      const preview = {
        session: sid,
        preview: short(cleanPreviewText(last?.text), 200),
        unreadAt: unreadTime(rows, !!next),
        lastActive: Math.max(rows.at(-1)?.time ?? 0, millis(row.last_active_at)),
      }
      if (
        historyVersion === this.historyStamp(profile, sid) &&
        version === (this.previewVersion.get(profile) ?? 0)
      ) {
        // Keep only inert text from the already fetched sidebar preview. This
        // never substitutes for a subscription or a freshly loaded transcript.
        // Whether a reply was written to another Bot is often only known from a row
        // further up: classify first, cut after. A window that starts mid-turn
        // cannot say anything about what comes before its first request.
        const from = next ? rows.findIndex((m) => m.role === 'user' || m.author || m.update) : 0
        const recent =
          identified && !row.running && from >= 0
            ? publicRows(rows.slice(from))
                .slice(-8)
                .filter((r) => r.text)
            : []
        const opening = recent.length
          ? { rows: recent, version: historyVersion, until: Date.now() + 60_000 }
          : undefined
        this.previewCache.delete(profile)
        this.previewCache.set(profile, { stamp, preview, opening })
        while (this.previewCache.size > 200) {
          const oldest = this.previewCache.keys().next().value
          if (oldest === undefined) break
          this.previewCache.delete(oldest)
        }
      }
      return preview
    })
  }
  async replyAudience({ profile, sid, id, text, run, row }: Ops['replyAudience'][0]) {
    // Do not attach, capture files, grant previews or alter the transcript cache.
    const { source } = await this.storedPage(profile, sid, 48)
    if (source.reset || source.session_id !== sid) return true
    if (withheldTurn(source.rows, run, row)) return 'withheld'
    return replyForPerson(toMessages(source.rows), id, text)
  }
  private async storedPage(profile: string, sid: string, limit: number, cursor?: string) {
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const source = await readTranscriptPage(client, sid, limit, cursor)
    if (!current()) throw Error('The connection changed. Reopen the chat.')
    if (source.available === false)
      throw Error('These messages are unavailable. Reopen the chat to try again.')
    if (source.session_id && source.session_id !== sid)
      throw Error('These messages belong to a different chat.')
    return { source, current }
  }
  async page(
    profile: string,
    sid: string,
    cursor?: string,
    limit = HISTORY_PAGE_SIZE,
    verified?: (page: Page, rawCount: number) => void,
    sideThread = false,
  ): Promise<Page> {
    const { source, current } = await this.storedPage(profile, sid, limit, cursor)
    const rows = toMessages(
      source.rows,
      (row, text) => this.outputs.capture(profile, sid, row, text),
      (row) => this.shots?.capture(profile, sid, row),
      {
        firstThreadPage: sideThread && !source.next_cursor && !source.reset,
        submitted: (id, text) => this.conversation.matches(profile, sid, id, text),
      },
    )
    this.editCache.apply(profile, sid, rows)
    this.files.track(rows, this.workspaces.get(keyFor(profile, sid)), profile, sid)
    if (source.session_id === sid) verified?.({ rows, next: source.next_cursor ?? undefined }, source.rows.length)
    if (limit === HISTORY_PAGE_SIZE && this.files.thumbnails) {
      const home = this.profiles.rows.get(profile)?.path
      this.files.thumbnails.offer(
        rows,
        home,
        () => current() && this.profiles.rows.get(profile)?.path === home,
      )
    }
    return { rows, next: source.next_cursor ?? undefined, reset: source.reset }
  }
  async verifySession({ profile, sid }: Ops['verifySession'][0]) {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(sid) || sid.startsWith('draft-')) return false
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    // A transcript read doesn't attach a subscription, grant files or create a chat.
    const page = await client.request<W.StoredTranscriptResult>(
      'session.transcript',
      { session_id: sid, order: 'latest', limit: 1 },
      10_000,
    )
    const owner = record(page).profile_name ?? record(page).profile_id
    return (
      current() &&
      (owner == null || owner === profile) &&
      page.session_id === sid &&
      page.available !== false &&
      Array.isArray(page.rows) &&
      (page.available === true || page.rows.length > 0)
    )
  }
  // Only an explicit continuation of an attached conversation can request
  // missing outcomes. Previews, search and delivery checks stay page-only.
  async history({ profile, sid, cursor, sideThread }: Ops['history'][0]) {
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const page = await this.page(profile, sid, cursor, HISTORY_PAGE_SIZE, undefined, sideThread)
    if (cursor && this.hasChat(profile, sid) && current())
      await this.displayHistory.earlier(profile, sid, cursor, page, (omit_messages) =>
        client.request<W.CanonicalSnapshot>('session.resume', { session_id: sid, omit_messages }),
      )
    if (!current()) throw Error('The connection changed. Reopen the chat.')
    return page
  }
  // App-run groups need the exact conversation and outstanding requests.
  // No transcript rows or attachment grants from this hidden session are
  // published directly to the renderer.
  async groupSnapshot(profile: string, sid: string) {
    const client = this.client(profile)
    const snap = await client.request<W.CanonicalSnapshot>('session.resume', { session_id: sid })
    if (
      snap.session_id !== sid ||
      (snap.info?.profile_name && snap.info.profile_name !== profile) ||
      this.clients.get(profile) !== client
    )
      throw Error('This member session changed. Reopen the group.')
    this.setSubscription(keyFor(profile, sid), snap.subscription_id)
    const open = snap.open_requests ? new Set(snap.open_requests.map((r) => r.id)) : undefined
    const live = [...this.requests].flatMap(([key, r]) =>
      key === ref(profile, sid, r.frame.id) && (!open || r.question.type === 'device' || open.has(r.frame.id))
        ? [r.question]
        : [],
    )
    return {
      ...snap,
      questions: [...(snap.prompts ?? []).map((p) => this.pendingQuestion(profile, sid, p)), ...live],
    }
  }
  // All three entry points (first turn, new chat, resume) establish the same
  // scope for commands, file completion and retained transcript identities.
  private attachSession(profile: string, snap: W.CanonicalSnapshot) {
    const sid = snap.session_id
    if (!sid || (snap.info?.profile_name && snap.info.profile_name !== profile))
      throw Error('The conversation changed. Reopen it before continuing.')
    const key = keyFor(profile, sid)
    this.conversation.attach(profile, snap)
    this.commandHistory.attach(profile, sid, snap.stored_session_id)
    this.setSubscription(key, snap.subscription_id)
    if (snap.info?.cwd) this.setWorkspace(key, snap.info.cwd)
    else this.workspaces.delete(key)
  }
  private async subscribe(profile: string, sid: string, full = false) {
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const snap = await client.request<W.CanonicalSnapshot>('session.resume', {
      session_id: sid,
      omit_messages: !full,
    })
    if (snap.session_id !== sid || !current())
      throw new SessionChanged('The conversation changed. Reopen it before continuing.')
    if (snap.info?.profile_name && snap.info.profile_name !== profile) {
      const move = this.renamed
      const row = this.profiles.rows.get(profile)
      if (
        move &&
        move.from === snap.info.profile_name &&
        move.to === profile &&
        move.sid === sid &&
        move.until > Date.now() &&
        !this.profiles.rows.has(move.from) &&
        row?.path === move.path &&
        (row.canonical_session?.resolved_id || row.canonical_session?.id) === sid &&
        (!snap.stored_session_id || snap.stored_session_id === sid)
      )
        throw new RenamedSession('Refresh when the gateway has finished updating the Bot handle.')
      throw new SessionChanged('The conversation changed. Reopen it before continuing.')
    }
    if (this.renamed?.to === profile && this.renamed.sid === sid) this.renamed = undefined
    this.attachSession(profile, snap)
    return snap
  }
  open(q: Ops['open'][0], linked = false): Promise<Chat> {
    let { connect } = q
    return this.reattach(q.profile, () => {
      const request = this.openOnce({ ...q, connect }, linked)
      connect = undefined
      return request.catch(refuseLocked)
    })
  }
  private async openOnce(
    { profile, sid: explicit, connect, historyToken, opening, background, sideThread }: Ops['open'][0],
    linked = false,
  ): Promise<Chat> {
    if (connect) {
      const old = this.clients.get(profile)
      if (old) {
        this.offline(profile, old)
        this.clients.delete(profile)
        old.kill()
      }
      this.client(profile, connect === 'start')
    }
    const main = explicit ? undefined : await this.registry(profile, linked)
    const sid = explicit || storedId(main)
    const base = { running: false, generation: 0, prompts: [], queued: [], rows: [] }
    if (!sid) return base
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const hold = client.holdAttach(sid)
    let snapshot: W.CanonicalSnapshot | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const key = keyFor(profile, sid)
    const version = this.historyStamp(profile, sid)
    // Wait for the canonical lookup before painting anything. In particular,
    // a renamed Bot, changed conversation or linked account cannot reuse it.
    const cached = opening && main && !linked && !background ? this.previewCache.get(profile) : undefined
    const recent = cached?.opening
    const showRecent =
      main &&
      recent &&
      recent.version === version &&
      recent.until > Date.now() &&
      cached?.stamp === previewStamp(main) &&
      current()
    if (opening && showRecent) {
      this.emit({ kind: 'openingHistory', id: opening, profile, sid, rows: recent.rows })
    }
    const saved = this.historyChecks.get(key)
    const check =
      historyToken &&
      saved?.token === historyToken &&
      saved.until > Date.now() &&
      saved.current() &&
      this.hasChat(profile, sid)
        ? saved
        : undefined
    // The canonical profile registry independently binds the main chat.
    // For an explicit side chat wait for its authenticated attach first.
    const scoped = !explicit || this.hasChat(profile, sid)
    let attached = false,
      ahead = false,
      exact = false,
      rawCount = -1
    const page = () =>
      this.page(
        profile,
        sid,
        undefined,
        HISTORY_PAGE_SIZE,
        (first, count) => {
          exact = true
          ahead = !attached
          rawCount = count
          if (!opening || (!scoped && !attached) || timer) return
          // Publish only inert, public text from the requested profile and exact
          // session. Fast opens avoid a second IPC and render altogether.
          timer = setTimeout(() => {
            if (!current() || version !== this.historyStamp(profile, sid)) return
            const rows = publicRows(first.rows).filter((row) => row.text)
            if (rows.length) this.emit({ kind: 'openingHistory', id: opening, profile, sid, rows })
          }, 100)
        },
        !!explicit && sideThread,
      )
    try {
      const resume = this.subscribe(profile, sid).then((snap) => {
        attached = true
        return snap
      })
      if (background && explicit) {
        const snap = await resume
        if (!current()) throw Error('The connection changed. Reopen the chat.')
        // Subscribe without certifying the retained rows. A non-idle snapshot
        // needs the normal page, prompt reconciliation and recovery review.
        if (
          !snap.running &&
          !snap.prompts?.length &&
          !snap.pending?.length &&
          !snap.open_requests?.length &&
          ![...this.requests].some(([key, r]) => key === ref(profile, sid, r.frame.id))
        ) {
          snapshot = snap
          this.historyChecks.delete(key)
          return {
            ...base,
            sid,
            subscriptionOnly: true,
            seq: snap.last_sequence,
            epoch: snap.replay_epoch,
            generation: snap.execution_generation,
          }
        }
      }
      const fallbackPage = (reason: unknown) => {
        if (!current()) throw Error('The connection changed. Reopen the chat.')
        if (reason instanceof SessionChanged || ownerRestarting(reason)) throw reason
        return page()
      }
      // Start transcript in parallel with session.resume on interactive scoped opens
      // so delayed resumes still paint inert preview rows immediately. For non-opening
      // or unscoped side opens (which cannot emit progressive previews before attach),
      // wait for the resume replay fence to avoid a wasted pre-fence read.
      const history = check
        ? resume.then(
            (snap) => {
              if (!current()) throw Error('The connection changed. Reopen the chat.')
              if (
                this.historyChecks.get(key) === check &&
                check.stamp === checkpoint(snap) &&
                !snap.running &&
                !snap.prompts?.length &&
                !snap.pending?.length &&
                !snap.open_requests?.length
              ) {
                return undefined
              }
              return page()
            },
            fallbackPage,
          )
        : opening && scoped
          ? page()
          : resume.then(() => {
              if (!current()) throw Error('The connection changed. Reopen the chat.')
              return page()
            }, fallbackPage)
      const [read, attach] = await Promise.allSettled([history, resume])
      if (!current()) throw Error('The connection changed. Reopen the chat.')
      if (read.status === 'rejected') throw read.reason
      if (
        attach.status === 'rejected' &&
        (attach.reason instanceof SessionChanged ||
          (attach.reason instanceof RenamedSession && !exact) ||
          ownerRestarting(attach.reason))
      )
        throw attach.reason
      const locked = attach.status === 'rejected' && lockedError(attach.reason)
      if (locked)
        return { ...base, ...read.value, sid, locked: lockedDetail(locked.message) ?? locked.message }
      if (attach.status === 'rejected')
        return {
          ...base,
          ...read.value,
          sid,
          readonly: 'This conversation is available to read only. ' + (attach.reason as Error).message,
        }
      snapshot = attach.value
      // A compact page has no revision. Keep a parallel progressive read only when
      // the session is idle, unchanged, single-page, and matches snapshot.message_count;
      // otherwise fetch the authoritative page behind the new replay fence.
      const reuse = read.value === undefined && check && this.historyChecks.get(key) === check
      const steadyAhead =
        ahead &&
        !!read.value &&
        !read.value.reset &&
        !read.value.next &&
        !snapshot.running &&
        !snapshot.prompts?.length &&
        !snapshot.pending?.length &&
        !snapshot.open_requests?.length &&
        version === this.historyStamp(profile, sid) &&
        rawCount >= 0 &&
        rawCount === snapshot.message_count
      const result = reuse ? { rows: [] } : !read.value || (ahead && !steadyAhead) ? await page() : read.value
      const { session_id, info, prompts = [], pending = [] } = snapshot
      if (linked && !visibleLinkedChat(record(info), profile))
        throw Error('This chat is no longer available.')
      if (session_id !== sid || (info.profile_name && info.profile_name !== profile))
        throw Error('The conversation changed. Reopen it before continuing.')
      // Retain the first attach fence so events during the optional read
      // are replayed. Discard any result from another snapshot or page.
      // The standalone page already came from the dashboard display projection.
      if (!reuse && !client.standaloneDashboard)
        await this.displayHistory.open(profile, result, snapshot, (omit_messages) =>
          client.request<W.CanonicalSnapshot>('session.resume', { session_id: sid, omit_messages }),
        )
      if (!current()) throw Error('The connection changed. Reopen the chat.')
      this.files.track(result.rows, info.cwd ?? undefined, profile, sid)
      if (Array.isArray(snapshot.open_requests)) {
        const open = new Set(snapshot.open_requests.map((row) => row.id))
        // Hermes asks one connection for this Mac and never lists that request here.
        for (const [key, { frame, question }] of this.requests)
          if (key === ref(profile, session_id, frame.id) && question.type !== 'device' && !open.has(frame.id))
            this.requests.delete(key)
      }
      this.cards.restore(profile, session_id, snapshot.pending_connection)
      const requests = [...this.requests]
        .filter(([key, r]) => key === ref(profile, session_id, r.frame.id))
        .map(([, r]) => r.question)
      const eligible =
        (reuse || exact) &&
        version === this.historyStamp(profile, sid) &&
        info.profile_name === profile &&
        Number.isSafeInteger(snapshot.authority_epoch) &&
        !snapshot.running &&
        !requests.length &&
        !prompts.length &&
        !pending.length &&
        !snapshot.open_requests?.length &&
        snapshot.subscription_id &&
        snapshot.replay_epoch &&
        snapshot.stored_session_id &&
        [
          snapshot.revision,
          snapshot.message_count,
          snapshot.last_sequence,
          snapshot.execution_generation,
        ].every(Number.isSafeInteger)
      const verified = eligible
        ? reuse
          ? check
          : {
              token: crypto.randomUUID(),
              stamp: checkpoint(snapshot),
              until: Date.now() + 30_000,
              current,
            }
        : undefined
      if (verified) {
        this.historyChecks.set(key, verified)
        if (this.historyChecks.size > 64) this.historyChecks.delete(this.historyChecks.keys().next().value!)
      } else this.historyChecks.delete(key)
      return {
        ...result,
        ...(verified && { historyToken: verified.token }),
        ...(reuse && { reuseHistory: true }),
        sid: session_id,
        title: info.title ?? undefined,
        running: snapshot.running,
        revision: snapshot.revision,
        model: info.model || undefined,
        provider: info.provider || undefined,
        usage: info.usage,
        todos: snapshot.todo_state ?? undefined,
        todoRun: string(record(snapshot.todo_state).admission_id) || undefined,
        source: info.source ?? undefined,
        cwd: info.cwd ?? undefined,
        reasoning: info.reasoning_effort ?? undefined,
        tier: info.service_tier ?? undefined,
        approvalMode: info.approval_mode ?? undefined,
        fullAccess: info.yolo ?? undefined,
        contextLength: info.context_length ?? undefined,
        storedId: snapshot.stored_session_id || undefined,
        modelSession: info.desktop_protocol === 'hermes-gateway-v1',
        autoGuidance: this.conversation.supportsAuto(profile, sid),
        repoBranch: info.branch ?? undefined,
        turnStartedAt: snapshot.running ? millis(record(snapshot).turn_started_at) || undefined : undefined,
        messageCount: Number.isSafeInteger(snapshot.message_count) ? snapshot.message_count : undefined,
        projectId: string(record(info.project).id) || string(record(info).project_id) || undefined,
        projectName: string(record(info.project).name) || string(record(info.project).label) || undefined,
        archived: info.archived ?? false,
        seq: snapshot.last_sequence,
        epoch: snapshot.replay_epoch,
        generation: snapshot.execution_generation ?? 0,
        held: snapshot.queue_held ?? false,
        interruptedReply: interruptedReply(pending),
        queued:
          (this.replies.pending(profile, session_id, pending),
          pending.filter((p) => p.status === 'queued' && p.display_kind !== 'hidden')),
        prompts: [
          ...prompts.map((p) => this.pendingQuestion(profile, session_id, p)),
          ...requests,
          ...this.cards.list(profile, session_id),
        ],
      }
    } finally {
      clearTimeout(timer)
      client.settleAttach(hold, snapshot)
    }
  }
  chatDirectory(profile: string, sid: string) {
    return this.hasChat(profile, sid) ? this.workspaces.get(keyFor(profile, sid)) : undefined
  }
  hasChat(profile: string, sid: string) {
    return this.subscriptions.has(keyFor(profile, sid))
  }
  async providerKey(q: Ops['providerKey'][0]) {
    if (
      !this.profiles.rows.has(q.profile) ||
      typeof q.slug !== 'string' ||
      !/^[a-z0-9][\w.-]{0,100}$/i.test(q.slug)
    )
      throw new Error('Choose a registered provider.')
    const client = this.client(q.profile)
    if (q.action === 'save') {
      if (
        typeof q.apiKey !== 'string' ||
        !q.apiKey.trim() ||
        q.apiKey.length > 16384 ||
        /[\x00-\x1f]/.test(q.apiKey)
      )
        throw new Error('Enter a valid API key.')
      // Never forward credential-bearing parameters, gateway errors or provider payloads to the window.
      try {
        const result = await client.request<W.ModelSaveKeyResult>(
          'model.save_key',
          { slug: q.slug, api_key: q.apiKey.trim() },
          60000,
        )
        if (result.provider.slug !== q.slug || result.provider.authenticated !== true) throw new Error()
      } catch {
        throw new Error('Hermes could not confirm the key. Check the provider and its setup requirements.')
      }
    } else if (q.action === 'disconnect' && q.confirm === q.slug) {
      try {
        const result = await client.request<W.ModelDisconnectResult>('model.disconnect', { slug: q.slug })
        if (!result.disconnected || result.slug !== q.slug) throw new Error()
      } catch {
        throw new Error('Hermes could not confirm disconnection. Check the provider in interactive setup.')
      }
    } else throw new Error('Confirm the provider to disconnect.')
    this.readCache.invalidateDomain('misc')
    this.emit({ kind: 'usageChanged', profile: q.profile, accounts: true })
  }
  async sessionControl(q: Ops['sessionControl'][0]) {
    const { profile, sid, action, revision, args } = q
    if (!this.hasChat(profile, sid) || !controlActions.includes(action))
      throw new Error('Choose an available action in the open chat.')
    const client = this.client(profile)
    const { control } = await client.request<W.SessionControlReadResult>('session.control.read', {
      session_id: sid,
    })
    if (!revision || control.revision !== revision)
      throw new Error('Activity changed. Refresh before continuing.')
    const payload: W.SessionControlArgs = {}
    if (action === 'goal.edit') return editGoal(client, sid, control.goal, args?.text)
    if (action === 'subgoal.add') {
      if (typeof args?.text !== 'string' || !args.text.trim() || args.text.length > 4000)
        throw new Error('Enter a subgoal.')
      payload.text = args.text.trim()
    } else if (action === 'subgoal.remove') {
      const index = args?.index
      if (!index || !Number.isInteger(index) || index < 1 || index > (control.goal?.subgoals.length || 0))
        throw new Error('Choose a subgoal from the list.')
      payload.index = index
    }
    const result = await client.request<W.SessionControlResult>('session.control', {
      session_id: sid,
      action,
      args: payload,
    })
    if (action === 'goal.resume' && result.dispatch.type === 'send') {
      const text = string(result.dispatch.message)
      if (!text.trim() || this.clients.get(profile) !== client || !this.hasChat(profile, sid))
        throw Error('Reopen the chat to check whether the goal resumed.')
      const receipt = await client.request<W.CanonicalSubmitResult>('prompt.submit', {
        session_id: sid,
        input_id: crypto.randomUUID(),
        text,
        display_kind: 'hidden',
        ...(result.goal_resume != null ? { goal_resume: result.goal_resume } : {}),
      })
      if (
        !('ref' in receipt) ||
        receipt.ref.session_id !== sid ||
        receipt.status === 'unknown' ||
        receipt.outcome === 'cancelled'
      )
        throw Error('Check the current goal before resuming it again.')
    }
    return {
      control: result.control,
      output: string(result.dispatch.output || result.dispatch.notice || result.dispatch.display),
    }
  }
  async chatReport({ profile, sid, name }: Ops['chatReport'][0]) {
    if (!sid || !this.subscriptions.has(keyFor(profile, sid)))
      throw new Error('Open this conversation first.')
    if (!chatReports.some((command) => command === name))
      throw new Error('Use the interactive Hermes client for that command.')
    const result = await this.commands.run({ profile, sid, name, command: '/' + name })
    if (result.kind !== 'output') throw Error('Review this command before continuing.')
    return result.text
  }
  async chatApproval(q: Ops['chatApproval'][0]) {
    const client = this.client(q.profile)
    return chatApproval(
      client,
      () => this.clients.get(q.profile) === client && this.hasChat(q.profile, q.sid),
      q,
    )
  }
  async modelControls({ profile, sid }: Ops['modelControls'][0]) {
    if (!sid || !this.hasChat(profile, sid)) throw Error('Open the conversation to see its settings.')
    return readControls(this.client(profile), sid)
  }
  async modelChange(q: Ops['modelChange'][0]) {
    if (!q.sid || !this.hasChat(q.profile, q.sid)) throw Error('Open the chat before changing settings.')
    const client = this.client(q.profile)
    if (q.action === 'access' && q.command !== undefined) {
      const arg = await this.commands.verifyAccess(q.profile, q.sid, q.command)
      if (!q.reviewed || q.on === q.expected || (arg && (arg === 'on') !== q.on))
        throw Error('Review the full access change again.')
    }
    const snapshot = await this.subscribe(q.profile, q.sid)
    if (this.clients.get(q.profile) !== client) throw Error('The connection changed. Review the chat again.')
    try {
      return await changeModel(client, snapshot, q)
    } finally {
      this.readCache.invalidateDomain('misc', q.profile)
    }
  }
  async moveProjectChat(q: Ops['moveProjectChat'][0]) {
    const { profile, sid, project, name, directory, generation, revision, archived } = q
    const client = this.client(profile)
    if (
      !Number.isSafeInteger(generation) ||
      !Number.isSafeInteger(revision) ||
      typeof name !== 'string' ||
      !directory ||
      typeof directory !== 'string'
    )
      throw Error('Review the project and chat first.')
    const item = await this.project(profile, project, name, true)
    if (item.primary_path !== directory || client !== this.clients.get(profile))
      throw Error('This project folder changed. Review the project again.')
    await this.sessionChange(
      { profile, sid, action: 'workspace', directory, generation, revision, archived },
      item.primary_path,
    )
  }
  async sessionChange(q: Ops['sessionChange'][0], verifiedFolder?: string): Promise<Ops['sessionChange'][1]> {
    if (q.action !== 'compress') return this.mutate(q, verifiedFolder)
    const { profile, sid } = q
    const key = keyFor(profile, sid)
    if (this.compressions.has(key)) throw Error('Compression is already running in this chat.')
    this.compressions.add(key)
    try {
      return await this.mutate(q, verifiedFolder)
    } finally {
      this.compressions.delete(key)
    }
  }
  private async mutate(
    q: Ops['sessionChange'][0],
    verifiedFolder?: string,
  ): Promise<Ops['sessionChange'][1]> {
    const { profile, sid, action } = q
    if (!sid || !this.subscriptions.has(keyFor(profile, sid)))
      throw new Error('Open this conversation first.')
    let payload: Record<string, unknown>
    if (
      action === 'reasoning' &&
      ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].includes(
        q.effort,
      )
    )
      payload = { effort: q.effort || null }
    else if (action === 'workspace')
      payload = { cwd: verifiedFolder ?? this.files.chosenDirectory(q.directory) }
    else if (
      action === 'compress' &&
      typeof q.preview === 'boolean' &&
      typeof q.focus === 'string' &&
      q.focus.length < 1000
    )
      payload = { preview: q.preview, focus: q.focus.trim() }
    else throw new Error('Unsupported conversation change.')
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const snap = await this.subscribe(profile, sid)
    if (!current()) throw Error('Reconnect and review this conversation again.')
    if (
      action === 'workspace' &&
      q.revision !== undefined &&
      (q.revision !== snap.revision ||
        q.generation !== snap.execution_generation ||
        (snap.info.archived && q.archived !== true) ||
        snap.pending?.length ||
        snap.prompts?.length ||
        snap.open_requests?.length)
    )
      throw Error('This conversation changed. Review it before moving it.')
    if (q.action === 'reasoning' && q.waiting === true && snap.session_id === sid && !snap.info.archived) {
      // As on iPhone, the running reply keeps its effort and the next one takes this.
      if (q.effort)
        await client.request('config.set', { session_id: sid, key: 'reasoning', value: q.effort }, 15000)
      else
        await client.request(
          'session.mutate',
          {
            operation: action,
            session_id: sid,
            request_id: crypto.randomUUID(),
            expected_generation: snap.execution_generation,
            expected_revision: snap.revision,
            payload,
          },
          45000,
        )
      if (!current()) throw Error('The connection changed. Reopen this chat.')
      return { revision: snap.revision, generation: snap.execution_generation, status: 'ok', lines: [] }
    }
    if (snap.running || snap.session_id !== sid)
      throw new Error('Wait for the current turn to finish and refresh this conversation.')
    if (
      action === 'compress' &&
      !q.preview &&
      (q.revision !== snap.revision || q.generation !== snap.execution_generation)
    )
      throw new Error('The conversation has changed. Preview compression again.')
    const key = keyFor(profile, sid)
    let entry: string | undefined
    if (q.action === 'compress') {
      const plan = this.compressionPlans.get(key)
      this.compressionPlans.delete(key)
      if (snap.info.archived || snap.pending?.length || snap.prompts?.length || snap.open_requests?.length)
        throw Error('Wait until the chat is ready before compressing.')
      if (!q.preview) {
        if (
          !plan ||
          !plan.current() ||
          plan.revision !== q.revision ||
          plan.generation !== q.generation ||
          plan.focus !== q.focus.trim()
        )
          throw Error('The plan changed. Preview compression again.')
        entry = this.commandHistory.start(profile, sid, ('/compress ' + plan.focus).trim(), 'compress')
      }
    }
    let result: W.SessionMutateResult
    let receipt: ReturnType<typeof compressionReceipt> | undefined
    try {
      result = await client.request<W.SessionMutateResult>(
        'session.mutate',
        {
          operation: action,
          session_id: sid,
          request_id: crypto.randomUUID(),
          expected_generation: snap.execution_generation,
          expected_revision: snap.revision,
          payload,
        },
        action === 'compress' ? 660000 : 45000,
      )
      if (!current() || !this.hasChat(profile, sid)) throw Error('The connection changed. Reopen this chat.')
      if (q.action === 'compress' && q.preview) {
        if (
          result.session_id !== sid ||
          (result.operation && result.operation !== 'compress') ||
          result.status !== 'preview' ||
          !Array.isArray(result.lines) ||
          !result.lines.some((s) => string(s).trim())
        )
          throw Error('Hermes could not prepare a compression preview.')
        this.compressionPlans.set(key, {
          current,
          revision: snap.revision,
          generation: snap.execution_generation,
          focus: q.focus.trim(),
        })
        if (this.compressionPlans.size > 64)
          this.compressionPlans.delete(this.compressionPlans.keys().next().value!)
      }
      if (entry) {
        receipt = compressionReceipt(result, sid, snap.revision)
        this.commandHistory.finish(entry, receipt.notice)
      }
    } catch (error) {
      if (entry)
        this.commandHistory.finish(
          entry,
          errorText(error),
          /timeout|timed out|socket|connection/i.test(String(error)) ? 'lost' : 'failed',
        )
      throw error
    }
    if (action === 'workspace') {
      this.setWorkspace(keyFor(profile, sid), q.directory)
      this.readCache.invalidateDomain('project-sessions', profile)
    }
    this.readCache.invalidateDomain('sessions', profile)
    this.readCache.invalidateDomain('sessions', '*')
    if (action === 'compress') this.previewVersion.set(profile, (this.previewVersion.get(profile) ?? 0) + 1)
    return {
      revision: snap.revision,
      generation: snap.execution_generation,
      status: string(result.status),
      ...receipt,
      lines: Array.isArray(result.lines) ? result.lines.filter((l) => typeof l === 'string') : [],
    }
  }
  // Capture the parent's authoritative revision before branching or renaming.
  async branch(q: Ops['branch'][0]): Promise<Ops['branch'][1]> {
    const { profile, parent, row, id, title } = q
    if (!parent || !id || (row === undefined ? q.kind !== 'chat' : !Number.isSafeInteger(row) || row < 1))
      throw new Error('Choose a saved message to start a thread.')
    if (!this.hasChat(profile, parent)) throw new Error('Open this conversation to branch it.')
    const snapshot = await this.subscribe(profile, parent)
    if (q.kind !== 'chat' && (snapshot.running || q.independent || snapshot.pending?.length))
      return startSideThread(this, this.threadSeeds, q, snapshot)
    if (snapshot.running) throw new Error('Wait for this reply to finish before branching this chat.')
    if (
      q.kind === 'chat' &&
      (snapshot.session_id !== parent ||
        (snapshot.info.archived && q.archived !== true) ||
        snapshot.pending?.length ||
        snapshot.prompts?.length ||
        snapshot.open_requests?.length ||
        (snapshot.info.profile_name && snapshot.info.profile_name !== profile) ||
        snapshot.revision !== q.revision ||
        snapshot.execution_generation !== q.generation)
    )
      throw new Error('This conversation changed. Refresh and review the branch point.')
    const receipt = await this.client(profile).request<W.SessionMutateResult>('session.mutate', {
      operation: 'branch',
      session_id: snapshot.session_id,
      request_id: id,
      expected_generation: snapshot.execution_generation,
      expected_revision: snapshot.revision,
      payload: {
        ...(row === undefined ? {} : { through_message_id: row }),
        title: (q.kind === 'chat' ? 'Branch · ' : 'Thread · ') + short(title, 72),
      },
    })
    const sid = string(receipt.branched_session_id)
    if (!sid || sid === parent || sid === snapshot.session_id)
      throw new Error('Hermes couldn’t confirm a separate thread.')
    const tail = await this.page(profile, sid, undefined, 12).catch(() => null)
    this.readCache.invalidateDomain('sessions', profile)
    this.readCache.invalidateDomain('sessions', '*')
    this.readCache.invalidateDomain('project-sessions', profile)
    return { sid, cut: tail?.rows.at(-1)?.id }
  }
  async rename({ profile, sid, title, listed, archived }: Ops['rename'][0]) {
    title = chatTitle(title)
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const primaryPromise = this.registry(profile, false, false)
    let primary: W.CanonicalSessionListRow | undefined
    let unlisted = false
    if (listed) {
      const [resolvedPrimary, page] = await Promise.all([
        primaryPromise,
        this.readSessions({ profile, query: sid }, true),
      ])
      primary = resolvedPrimary
      const row =
        page.sessions.find((item) => storedId(item) === sid) ??
        (await this.readSessions({ profile, scope: 'live' }, true)).sessions.find(
          (item) => storedId(item) === sid,
        ) ??
        (await this.archivedRow({ profile, sid, archived }))
      if (!row) throw Error('This chat is hidden or no longer available. Refresh the list.')
      if (row !== 'unlisted') await this.checkShown(profile, sid, row, listed)
      else unlisted = true
    }
    const [resolvedPrimary, snapshot] = await Promise.all([
      primary === undefined ? primaryPromise : Promise.resolve(primary),
      this.subscribe(profile, sid),
    ])
    primary = resolvedPrimary
    checkSessionEdit({ profile, sid, listed }, snapshot)
    if ([primary?.id, primary?.session_id, storedId(primary)].includes(sid) || snapshot.info.title === TITLE)
      throw new Error('Rename the Bot to change its main chat title.')
    if (
      !current() ||
      (snapshot.info.archived ? archived !== true : unlisted) ||
      (listed?.title && snapshot.info.title && snapshot.info.title !== listed.title)
    )
      throw Error('The conversation changed. Refresh and review it before trying again.')
    return this.writeTitle(profile, client, current, snapshot, title)
  }
  private async writeTitle(
    profile: string,
    client: GatewayClient,
    current: () => boolean,
    snapshot: W.CanonicalSnapshot,
    title: string,
  ) {
    const sid = snapshot.session_id
    let result: W.SessionMutateResult
    try {
      result = await client.request<W.SessionMutateResult>('session.mutate', {
        operation: 'rename',
        session_id: sid,
        request_id: crypto.randomUUID(),
        expected_revision: snapshot.revision,
        expected_generation: snapshot.execution_generation,
        payload: { title },
      })
    } catch (error) {
      throw await this.renameFailure(error, profile, client, current, snapshot, title)
    }
    if (
      !current() ||
      result.session_id !== sid ||
      !Number.isSafeInteger(result.revision) ||
      (result.operation && result.operation !== 'rename')
    )
      throw Error('Hermes could not confirm the new chat title. Refresh the conversation.')
    this.readCache.invalidateDomain('sessions', profile)
    this.readCache.invalidateDomain('sessions', '*')
    this.readCache.invalidateDomain('project-sessions', profile)
    return string(result.title) || title
  }
  private async renameFailure(
    error: unknown,
    profile: string,
    client: GatewayClient,
    current: () => boolean,
    snapshot: W.CanonicalSnapshot,
    title: string,
  ): Promise<unknown> {
    const msg = errorText(error)
    const data =
      error instanceof JsonRpcGatewayError && error.data && typeof error.data === 'object'
        ? (error.data as Record<string, unknown>)
        : undefined
    const combined = [msg, string(data?.reason), string(data?.detail)].filter(Boolean).join('\n')
    if (/already in use|title_in_use|title_conflict/i.test(combined))
      return new Error('That name is already in use by another chat. Choose another name.')
    if (/title too long/i.test(combined)) return new Error('Choose another chat title, up to 100 characters.')
    if (/canonical bot chat/i.test(combined))
      return new Error('Rename the Bot to change its main chat title.')
    const isInternal =
      (error instanceof JsonRpcGatewayError && error.code === -32603) ||
      msg.trim().toLowerCase() === 'internal error'
    if (isInternal) {
      if (current() && (await this.titleInUse(profile, client, snapshot, title)))
        return new Error('That name is already in use by another chat. Choose another name.')
      return new Error('Hermes couldn’t save that chat name. Choose a different name or try again.')
    }
    return error
  }
  private async titleInUse(
    profile: string,
    client: GatewayClient,
    snapshot: W.CanonicalSnapshot,
    title: string,
  ): Promise<boolean> {
    const excluding = new Set(
      [snapshot.session_id, snapshot.stored_session_id].filter((v): v is string => !!v),
    )
    const matchesOther = (row: Record<string, unknown>) => {
      const ids = [row.session_id, row.id, row.resolved_id, row.lineage_root]
        .map((v) => string(v))
        .filter(Boolean)
      if (ids.some((id) => excluding.has(id))) return false
      return (
        sanitizeChatTitle(string(row.title)) === title || sanitizeChatTitle(string(row.root_title)) === title
      )
    }
    const [exact, stored] = await Promise.all([
      client.request<W.CanonicalListResult>('session.list', { title }).catch(() => undefined),
      client
        .request<W.CanonicalListResult>('session.list', {
          scope: 'stored',
          query: title,
          include_hidden: true,
          limit: 200,
        })
        .catch(() => undefined),
    ])
    if (exact?.sessions?.some((row) => matchesOther(record(row)))) return true
    if (stored?.sessions?.some((row) => matchesOther(record(row)))) return true
    if (!this.remote) {
      try {
        const archived = await filteredSessions(this.profiles, { profile, scope: 'archived', query: title })
        if (archived?.sessions?.some((row) => matchesOther(record(row)))) return true
      } catch {
        // Best-effort lookup only.
      }
    } else {
      try {
        const params = new URLSearchParams({ q: title, limit: '50', profile })
        const res = await this.remote('/api/sessions/search?' + params.toString(), {
          method: 'GET',
          headers: { accept: 'application/json' },
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        })
        const data = await responseJSON(res)
        const rows = Array.isArray(data.results)
          ? data.results
          : Array.isArray(data.sessions)
            ? data.sessions
            : []
        if (rows.some((row) => matchesOther(record(row)))) return true
      } catch {
        // Best-effort lookup only.
      }
    }
    return false
  }
  private async firstSession(profile: string) {
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const check = () => {
      if (!current()) throw Error('The gateway changed. Review the draft before sending.')
    }
    const known = storedId(await this.registry(profile))
    check()
    if (known) return (await this.subscribe(profile, known)).session_id
    const location = await this.newChatFolder(profile)
    check()
    let snapshot: W.CanonicalSnapshot
    try {
      snapshot = await client.request<W.CanonicalSnapshot>('session.create', {
        title: TITLE,
        follow_profile_config: true,
        ...location,
      })
    } catch (err) {
      check()
      const winner = storedId(await this.registry(profile))
      check()
      if (winner) return (await this.subscribe(profile, winner)).session_id
      throw sessionCreationError(err)
    }
    check()
    this.attachSession(profile, snapshot)
    return snapshot.session_id
  }
  private async ensure(profile: string, sid?: string) {
    if (sid)
      return this.subscriptions.has(keyFor(profile, sid))
        ? sid
        : (await this.subscribe(profile, sid)).session_id
    const prior = this.creating.get(profile)
    if (prior) return prior
    const task = this.firstSession(profile)
    this.creating.set(profile, task)
    try {
      return await task
    } finally {
      if (this.creating.get(profile) === task) this.creating.delete(profile)
    }
  }
  /** A new, empty side chat. A repeated ID can never make a second one. */
  private async createFresh(
    input: { profile: string; id: string; draftTitle?: string },
    project: W.ProjectInfo | undefined,
    directory: string | undefined,
    folder: string | undefined,
    client: GatewayClient,
    current: () => boolean,
    checkProject: (snapshot: W.CanonicalSnapshot) => void,
    signal?: AbortSignal,
  ) {
    const { profile, id } = input
    const title = input.draftTitle === undefined ? undefined : chatTitle(input.draftTitle)
    const location = project
      ? { project_id: project.id, ...(directory ? { cwd: directory, cwd_explicit: true } : {}) }
      : folder !== undefined
        ? { cwd: folder, cwd_explicit: true }
        : await this.newChatFolder(profile)
    if (!current()) throw Error('The gateway changed. Review the draft before sending.')
    signal?.throwIfAborted()
    let fresh: W.CanonicalSnapshot
    try {
      fresh = await client.request<W.CanonicalSnapshot>('session.create', { request_id: id, ...location })
    } catch (e) {
      if (project && /does not support these session options:.*project_id/i.test(String(e)))
        throw Error(
          'This gateway doesn’t support project chats. Your draft is saved. Update Hermes before sending.',
        )
      throw sessionCreationError(e)
    }
    const sid = fresh.session_id
    if (!current()) throw Error('The gateway changed. Review the draft before sending.')
    checkProject(fresh)
    // Creating by title can reopen an existing chat. Name only the session
    // created for this send, before granting it files or submitting a prompt.
    if (title) {
      if (
        !sid ||
        (fresh.stored_session_id && fresh.stored_session_id !== sid) ||
        !fresh.info ||
        fresh.info.archived ||
        fresh.info.title === TITLE
      )
        throw Error('Hermes could not confirm an empty chat. Your message was not sent.')
      // A retry may already have saved the name before losing the reply.
      if (fresh.info.title !== title) {
        if (fresh.message_count !== 0 || fresh.messages?.length)
          throw Error('The chat already has messages. Review it before sending.')
        checkSessionEdit({ profile, sid }, fresh)
        signal?.throwIfAborted()
        await this.writeTitle(profile, client, current, fresh, title)
      }
    }
    this.attachSession(profile, fresh)
    return sid
  }
  /** Open the chat a draft is for before its first message, so its own settings have somewhere to live. */
  async startChat(q: Ops['startChat'][0]): Promise<Ops['startChat'][1]> {
    const { profile } = q
    if (!/^[\w-]{8,128}$/.test(q.id)) throw Error('Reopen the draft before changing its settings.')
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    let sid: string
    if (q.fresh === true) {
      const folder =
        q.project?.folder === true ? ((await this.foundFolder?.(profile, q.project.key)) ?? '') : undefined
      if (folder === '') throw Error('This project folder changed. Review the project first.')
      const project =
        q.project && folder === undefined
          ? await this.project(profile, q.project.id, q.project.name, true)
          : undefined
      if (project && q.project?.key !== undefined && q.project.key !== projectKey(project, profile))
        throw Error('This project folder changed. Review the project first.')
      const directory = project && projectDirectory(project)
      sid = await this.createFresh(q, project, directory, folder, client, current, (snapshot) =>
        checkFolder(snapshot, project, directory, folder),
      )
      this.readCache.invalidateDomain('project-sessions', profile)
    } else sid = await this.ensure(profile)
    const snap = await this.subscribe(profile, sid)
    if (!current()) throw Error('The gateway changed. Reopen this chat.')
    this.readCache.invalidateDomain('sessions', profile)
    this.readCache.invalidateDomain('sessions', '*')
    return {
      sid: snap.session_id,
      revision: snap.revision,
      generation: snap.execution_generation,
      cwd: this.chatDirectory(profile, sid),
      modelSession: this.conversation.supported(profile, sid),
      autoGuidance: this.conversation.supportsAuto(profile, sid),
    }
  }
  async project(profile: string, id: string, name?: string, fresh = false) {
    if (!id || typeof id !== 'string' || id.length > 512)
      throw Error('Choose a project before starting the chat.')
    if (fresh) this.readCache.invalidateDomain('projects-meta', profile)
    const list = (await this.rpc(profile, 'projects.list', {})) as { projects: W.ProjectInfo[] }
    const matches = list.projects.filter((p) => p.id === id && !p.archived)
    const item = matches[0]
    if (matches.length !== 1 || !item || (name !== undefined && item.name !== name))
      throw Error('The project changed. Open Projects and review it before sending.')
    return item
  }
  send(
    input: Outgoing,
    assigned?: (sid: string, submitted?: string) => void,
    upload?: Upload,
  ): Promise<Receipt> {
    return this.reattach(input.profile, () => this.sendOnce(input, assigned, upload).catch(refuseLocked))
  }
  private async sendOnce(
    input: Outgoing,
    assigned?: (sid: string, submitted?: string) => void,
    upload?: Upload,
  ): Promise<Receipt> {
    const { profile, id, files, text, model } = input
    if (approvalRequest(text)) throw Error(accessMessage)
    if (files.length > maxChatFiles) throw Error(chatFileLimitMessage)
    if (!text.trim() && !files.length) throw new Error('Write a message or add a file.')
    const page = checkPageRequest(text, input.page)
    if (
      page &&
      (input.command ||
        files.length ||
        input.voice ||
        input.threadNote ||
        input.steerGeneration !== undefined)
    )
      throw Error('Send this question on its own.')
    const client = this.client(profile)
    const current = this.currentConnection(profile, client)
    const folder =
      input.project?.folder === true
        ? ((await this.foundFolder?.(profile, input.project.key)) ?? '')
        : undefined
    if (folder !== undefined && (!folder || (!input.fresh && !input.sid)))
      throw Error('This project folder changed. Review the project before sending.')
    const project =
      input.project && folder === undefined
        ? await this.project(profile, input.project.id, input.project.name, true)
        : undefined
    const root = project && projectKey(project, profile)
    if (
      project &&
      ((!input.fresh && !input.sid) || (input.project?.key !== undefined && input.project.key !== root))
    )
      throw Error('This project folder changed. Review the project before sending.')
    // project_id records membership but does not set the working directory.
    // Take the directory only from the selected Bot's fresh project catalog.
    const directory = project && projectDirectory(project)
    const checkProject = (snapshot: W.CanonicalSnapshot) => checkFolder(snapshot, project, directory, folder)
    if (!current()) throw Error('The gateway changed. Review the draft before sending.')
    let sid: string
    if (input.reviewedShare) {
      const target = input.reviewedShare
      const changed = 'The shared chat changed. Review the destination again.'
      if (
        !input.sid ||
        target.sid !== input.sid ||
        input.fresh ||
        input.command ||
        input.seedThread ||
        input.queued ||
        !current()
      )
        throw Error(changed)
      const listed = await this.shareSessions(profile, [target.sid])
      if (!current() || !listed.some((row) => sameChat(row, target))) throw Error(changed)
      const snapshot = await this.subscribe(profile, input.sid)
      const { info } = snapshot
      if (
        info.profile_name !== profile ||
        info.archived ||
        protectedChat(info) ||
        !ordinaryChat(info) ||
        outsideChat(info) ||
        snapshot.running ||
        snapshot.queue_held ||
        snapshot.prompts?.length ||
        snapshot.pending?.length ||
        snapshot.open_requests?.length ||
        (info.title && sanitizeChatTitle(info.title) !== target.title)
      )
        throw Error(changed)
      sid = snapshot.session_id
    } else if (input.fresh && !input.sid) {
      sid = await this.createFresh(
        input,
        project,
        directory,
        folder,
        client,
        current,
        checkProject,
        upload?.signal,
      )
    } else if ((project || folder !== undefined) && input.sid) {
      const snapshot = await this.subscribe(profile, input.sid)
      checkProject(snapshot)
      sid = snapshot.session_id
    } else sid = await this.ensure(profile, input.sid)
    if (!current()) throw Error('The gateway changed. Review the draft before sending.')
    upload?.signal.throwIfAborted()
    assigned?.(sid)
    const command = input.command
      ? await this.commands.expand(profile, sid, text, id, input.commandToken)
      : undefined
    if (command?.goalResume != null && files.length) throw Error(noFiles('goal continue'))
    const { images, refs, memo, context } = await this.files.attach(
      client,
      sid,
      files,
      id,
      profile,
      upload?.signal,
    )
    upload?.commit()
    if (!current()) throw Error('The gateway changed. Review the draft before sending.')
    const apiText = command && [memo, command.body, ...refs].filter(Boolean).join('\n')
    const visible = [memo, text, ...refs].filter(Boolean).join('\n') || 'Please review the attached image.'
    const seed = input.seedThread ? this.threadSeeds.take(profile, sid) : undefined
    if (input.seedThread && !seed)
      throw Error('The starting context could not be recovered. Reopen the main chat and start a new thread.')
    const note = input.threadNote
    if (
      note &&
      (!note.startsWith('[Side thread context —') || note.length > 2400 || input.command || input.fresh)
    )
      throw Error('Refresh the chat before returning to this conversation.')
    const typed = this.conversation.eligible(profile, sid, input)
    if (input.steerGeneration !== undefined) {
      if (
        !typed ||
        !input.queued ||
        !input.sid ||
        input.mode === 'queue' ||
        !Number.isSafeInteger(input.steerGeneration) ||
        input.steerGeneration < 1
      )
        throw Error('This reply changed. Review the message before sending again.')
      assigned?.(sid, visible)
      const result = await correctReply(
        client,
        sid,
        visible,
        input.steerGeneration,
        () => this.clients.get(profile) === client && this.conversation.eligible(profile, sid, input),
      )
      if (result) return result
    }
    if (input.correctionOnly) throw Error('The reply can no longer be steered.')
    const calls =
      !input.command &&
      !input.voice &&
      !input.cardSource &&
      !input.roomThread &&
      !page &&
      !note &&
      !profile.startsWith('room:') &&
      !text.startsWith(phoneResultHeader) &&
      mentionsCalling(text) &&
      phoneNoteFor(text, this.phoneReady(profile))
    const aboutCalls = (request: string) => (calls ? request + '\n\n' + calls : request)
    const auto = typed && input.mode === 'auto' ? this.conversation.prompt(profile, sid, visible) : undefined
    const guidance = auto && { ...auto, text: aboutCalls(auto.text) }
    // Hermes only offers Edit and Send now on plain queued text. Both clarify_batch
    // and generated api_text would turn that text into a non-replaceable CLI turn.
    const plainQueue =
      input.queued &&
      !guidance &&
      !model &&
      !files.length &&
      !input.command &&
      !seed &&
      !note &&
      !input.cardSource &&
      !input.roomThread &&
      !input.replyTo &&
      !page &&
      conversationText(visible)
    const batch = client.clarifyBatch && !input.voice && !plainQueue
    // The note would also make queued text impossible to edit, so a waiting message goes as typed.
    const request =
      guidance?.text ??
      (plainQueue ? (value: string) => value : aboutCalls)(
        (batch ? questionGuidance(input) : undefined) ??
          seededInput((page?.request || apiText || visible) + (note ? '\n\n' + note : ''), seed),
      )
    const modelInput = context ? request + '\n\n--- Attached Context ---\n\n' + context : request
    if (context && Buffer.byteLength(modelInput) > 1_000_000)
      throw Error('Send a shorter message or a smaller set of changes.')
    const payload: W.CanonicalSubmitParams = {
      session_id: sid,
      input_id: id,
      // Hermes validates the exact generated text when it claims a queued goal.
      // Keep it out of history, and never pin a stale copy in api_text.
      text: command?.goalResume != null ? command.body : visible,
      ...(batch ? { clarify_batch: true } : {}),
      ...(command?.goalResume != null
        ? { goal_resume: command.goalResume, display_kind: 'hidden' as const }
        : modelInput !== visible
          ? { api_text: modelInput }
          : {}),
      ...(page?.hidden ? { display_kind: 'hidden' as const } : {}),
      ...(input.queued ? { queued: true } : {}),
      ...(model ? { model_override: model } : {}),
      ...(input.voice ? { voice_turn: true } : {}),
      ...(input.voice && input.interrupted === true ? { interrupted: true } : {}),
      ...(input.voice && typeof input.voiceContext === 'string'
        ? { surface: 'voice-live', voice_context: input.voiceContext.slice(-6000) }
        : {}),
      ...(images.length ? { attachments: images } : {}),
    }
    if (input.stopReply === true) {
      if (input.queued || !input.sid)
        throw Error('This reply changed. Review the message before sending again.')
      const live = await client.request<W.CanonicalSnapshot>('session.resume', {
        session_id: sid,
        omit_messages: true,
      })
      const running = stoppedReply(live)
      if (running) payload.interrupt_admission_id = running
    }
    if (this.clients.get(profile) !== client)
      throw Error('The gateway changed. Review your message before sending again.')
    assigned?.(sid, visible)
    if (guidance) this.conversation.remember(profile, sid, id, guidance.text)
    let receipt: W.CanonicalSubmitResult
    try {
      const submit = (params: W.CanonicalSubmitParams) =>
        client.request<W.CanonicalSubmitResult>('prompt.submit', { ...params })
      receipt = await (input.replyTo && !command
        ? submitReply(payload, input.replyTo, submit, (sent) => assigned?.(sid, sent))
        : submit(payload))
    } catch (error) {
      // Preserve the assigned session across a lost response. Recreating a
      // fresh session on Retry would lose the gateway's input-id protection.
      if (/time.*out|connection|closed|network|socket|disconnected|transport/i.test(String(error)))
        return { sid, status: 'unknown', run: '' }
      throw error
    }
    if ('voice_stopped' in receipt) return { sid, status: 'terminal', run: id }
    if (receipt.ref.session_id !== sid) throw new Error('The gateway returned an unexpected session.')
    if (guidance)
      this.conversation.submitted(profile, sid, guidance.scope, receipt.status, receipt.admission_id)
    if (seed && receipt.status !== 'unknown') this.threadSeeds.clear(profile, sid)
    this.readCache.invalidateDomain('sessions', profile)
    this.readCache.invalidateDomain('sessions', '*')
    this.invalidateVisibleUnread(profile)
    this.waiting.invalidate()
    if (project || input.fresh) this.readCache.invalidateDomain('project-sessions', profile)
    this.previewVersion.set(profile, (this.previewVersion.get(profile) ?? 0) + 1)
    return {
      sid,
      status: receipt.status,
      run: receipt.admission_id ?? (client.standaloneDashboard ? id : ''),
      generation: receipt.execution_generation ?? undefined,
      ...(!input.sid
        ? {
            cwd: this.chatDirectory(profile, sid),
            modelSession: this.conversation.supported(profile, sid),
            autoGuidance: this.conversation.supportsAuto(profile, sid),
          }
        : {}),
    }
  }
}
