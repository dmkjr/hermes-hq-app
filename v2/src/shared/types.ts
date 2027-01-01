import type { Head } from '../hq/heads/head'
import type * as W from '../../vendor/hermes/gateway-contract.generated'

export const shapes = [
  'blob',
  'cloud',
  'square',
  'sparkle',
  'clover',
  'heart',
  'flower',
  'drop',
  'pill',
  'triangle',
  'house',
  'sun',
  'hexagon',
] as const
export const swatches = {
  White: '#fcfcfc',
  Brown: '#a06b39',
  Red: '#fb2b3e',
  Orange: '#fd690f',
  Amber: '#f59312',
  Yellow: '#ffd400',
  Green: '#14c16f',
  Teal: '#13b8a5',
  Blue: '#1e86fc',
  Purple: '#8f59f9',
  Pink: '#fc3199',
  Gray: '#787878',
}
export interface Face {
  head?: Head
  shape: string
  color: string
  image?: string
}
export interface Bot extends Face {
  usesDefaultFace?: boolean
  headRevision?: number
  hasAvatar?: boolean
  avatarRevision?: string
  avatarChecked?: boolean
  primary?: boolean
  gatewayReadOnly?: boolean
  pendingSave?: 'photo' | 'appearance'
  id: string
  name: string
  description: string
  section: string
  pinned: boolean
  hidden: boolean
  /** False when alerts about its screen and browser are off. Shared with iPhone as `screenAutoOpen`. */
  computerAlert?: boolean
  model: string
  provider: string
  preview: string
  lastActive: number
  /** Creation time in milliseconds, for sorting Bots with no messages. */
  createdAt?: number
  /** Time of the last message for the person. Zero means only background work. */
  unreadAt?: number
  session?: string
  photo?: boolean
  members?: string[]
  sessionStamp?: string
  roomRevision?: number
  localRoom?: boolean
  appRoom?: boolean
  /** The group's key in Favorites, as the iPhone writes it. */
  roomKey?: string
  handles?: Record<string, string>
  memberIds?: Record<string, string>
  linkedMembers?: Record<string, string>
  roomSeq?: number
}
export type BotEdit = Partial<
  Pick<Bot, 'name' | 'description' | 'shape' | 'color' | 'section' | 'pinned' | 'hidden' | 'computerAlert'>
> & {
  photoData?: string | null
  head?: Head | null
  headRevision?: number
  /** The section is only renamed: a Bot still filed under this name keeps the section's id. */
  sectionFrom?: string
  /** IPC-only: a color choice must not replace the picture. Never persisted. */
  preservePhoto?: boolean
}
export type RoomFile = Required<Omit<W.GroupsAttachmentDownloadParams, 'profile'>>
export interface Attachment {
  /** A file in the list of one of HQ's own Bots. Its id is all a window needs. */
  hqFile?: { profile: string; sid: string; id: string }
  taskFile?: import('./tasks').TaskFile
  memo?: import('./voiceMemo').Memo
  indexed?: import('./artifacts').ArtifactRef
  roomFile?: RoomFile
  missing?: boolean
  cached?: boolean
  upload?: 'waiting' | 'uploading' | 'uploaded' | 'failed'
  /** How much of an upload this gateway can report has left this Mac. */
  uploadPercent?: number
  id: string
  name: string
  mime: string
  bytes: number
  url?: string
  /** Window-local ticket for a user image in verified local history. */
  thumbnail?: string
  path?: string
  /** Where a Bot placed this file, as an offset into the message text. */
  at?: number
}
export interface Message {
  /** A reply whose stored row could not be read yet: the admission to check again. */
  replyCheck?: string
  /** Words of a turn whose answer went to another Bot; folded with the exchange. */
  forBot?: boolean
  id: string
  /** Display marker preserved when a memo is reduced to text for offline reading. */
  isVoiceMemo?: boolean
  voiceTitle?: string
  /** v1 speech turn tags. An explicit empty list disables legacy matching. */
  voiceFolds?: string[]
  role: 'user' | 'assistant' | 'tool' | 'note' | 'error'
  text: string
  time: number
  name?: string
  args?: string
  result?: string
  inlineDiff?: string
  screenCapture?: string
  imagePath?: string
  outputToken?: string
  partialOutput?: boolean
  progress?: string
  durationSeconds?: number
  /** A long command's exit code and error output, read before its result was cut. */
  exit?: { code?: number; stderr?: string }
  /** Wall time of the reply, recorded on its first tool when it finishes. */
  workSeconds?: number
  toolFailed?: boolean
  outcomeUnavailable?: boolean
  /** A connected app got the call and never said how it ended. Also marked failed. */
  outcomeUnknown?: boolean
  stopped?: boolean
  pending?: boolean
  files?: Attachment[]
  author?: string
  authorID?: string
  plugin?: { name: string; attrs: Record<string, string> }
  recovery?: 'billing' | 'reconnect' | 'owner' | 'busy' | 'context' | 'start' | 'retry'
  sourceLine?: string
  sourceId?: string
  replyContext?: { id?: string; text: string }
  fallback?: { title: string; detail?: string; notice?: import('./modelFallback').ModelFallback }
  revealAt?: number
  reaction?: string
  reactionRow?: number
  roomThread?: string
  update?: {
    title: string
    kind: 'job' | 'helper' | 'process' | 'continuation' | 'wake' | 'notice' | 'plugin' | 'command' | 'side'
    question?: boolean
    deliveryTarget?: string
    silent?: boolean
    attention?: boolean
    failed?: boolean
  }
  decision?: { id: string; kind: string; choice: string }
  reactions?: { author: string; emoji: string; at?: number }[]
  callId?: string
  deferredTool?: boolean
  /** Local display state. A live dismissal can also identify its pending tool call. */
  questionSource?: string
  questionDismissed?: boolean
  dismissedCall?: { id?: string; question: string }
  thought?: string
  thoughtSeconds?: number
  outputWarning?: string
  commentary?: boolean
  /** Window-local accepted admission awaiting an authoritative history echo. */
  sent?: { owner: string; sid: string; storedId?: string; groupSource?: string; generation: number; until: number }
  delivery?: 'sending' | 'queued' | 'failed' | 'unknown'
  /** Sent, but its Bot has not taken it up yet. Only for Bots that HQ runs itself, and never shown. */
  waiting?: boolean
  /** A reply of such a Bot took it up while it was working. */
  taken?: true
  uploadAttempt?: string
  /** A projection of a summarized, truncated or command turn cannot be resubmitted as plain text. */
  protectedTurn?: boolean
  /** The rule an unanswered approval proposed before it timed out. */
  expiredRule?: { request: string; keys: string[] }
  /** Exact selection captured for a quoted reply, local to the composer. */
  excerpt?: boolean
  segment?: number
  run?: string
}
export type Question = {
  /** Stable approval identity across deliveries with different frame IDs. */
  approvalId?: string
  approvalSent?: boolean
  /** What Hermes says this approval covers, beyond its text. */
  approval?: import('./approvalCard').ApprovalCard
  id: string
  restored?: boolean
  /** Public introduction from the matching live clarify call, local to this view. */
  toolExplanation?: string
  context?: string
  minimized?: boolean
  protectedKind?: 'password' | 'code' | 'unlock' | 'save'
  vaultHost?: string
  vaultOrigin?: string
  onePasswordUnlock?: boolean
  site?: string
  recommended?: string
  locked?: Record<string, string | null>
  expiresAt?: number
  frame?: string
  reasonAllowed?: boolean
  draft?: { answer: string; answers: Record<string, string>; picks: Record<string, string[]> }
  type: 'approval' | 'clarify' | 'secret' | 'sudo' | 'connection' | 'device'
  /** A Bot on this gateway wants to use this Mac. `bot` is the one the gateway named. */
  device?: { gateway: string; bot?: string }
  generation: number
  rpc?: boolean
  title: string
  detail?: string
  /** The decision reached the Bot, so nothing is left to confirm. */
  settled?: true
  /** Sentences HQ adds to a request of its own Bots, each with the names that go in its %@ marks. */
  notes?: string[][]
  choices?: string[]
  multi?: boolean
  questions?: (W.ClarifyQuestion & { closed?: boolean; optional?: boolean })[]
  targets?: W.ConnectionOperationTarget[]
  /** A connection card the gateway drives by operation id. `seq` orders its updates. */
  operation?: { seq: number }
  /** Apps the Bot suggested when it opened the whole directory. */
  suggested?: string[]
}
export interface Page {
  rows: Message[]
  next?: string
  reset?: boolean
}
export interface Chat extends Page {
  // Main issues this only for a verified, quiet subscription. A warm open
  // still checks the current snapshot before retaining the existing rows.
  historyToken?: string
  reuseHistory?: boolean
  // An idle background resume installs the event subscription only.
  // It does not authorize reads or actions from a retained transcript.
  subscriptionOnly?: true
  sid?: string
  title?: string
  running: boolean
  generation: number
  model?: string
  revision?: number
  provider?: string
  prompts: Question[]
  held?: boolean
  interruptedReply?: { admission: string; generation: number; detached: boolean }
  queued: W.CanonicalPendingAdmission[]
  todos?: W.TodoState
  todoRun?: string
  source?: string
  archived?: boolean
  roomFiles?: boolean
  cwd?: string
  reasoning?: string
  tier?: string
  approvalMode?: string
  fullAccess?: boolean
  storedId?: string
  modelSession?: boolean
  autoGuidance?: boolean
  contextLength?: number
  repoBranch?: string
  messageCount?: number
  /** When the running turn began, as the gateway reports it. */
  turnStartedAt?: number
  /** The chat an OpenClaw side chat came from. */
  parent?: { sid: string; title?: string; main: boolean }
  projectName?: string
  projectId?: string
  reactionsMissing?: boolean
  seq?: number
  epoch?: string
  usage?: W.Usage | null
  readonly?: string
  /** The gateway's words when it refuses to open this chat any more. Only a new chat can go on. */
  locked?: string
  groupActions?: W.RoomDriverStatus['pending_actions']
  groupPause?: string
  // Which group the loaded rows came from. Unlike groupWindow it survives a reconnect.
  groupSource?: string
  groupWindow?: { identity: string; seq: number; pause?: string; events: boolean }
  groupActivity?: W.RoomMemberActivity[]
  groupMethods?: string[]
  groupError?: string
  appGroup?: Omit<import('./appGroups').AppStatus, 'prompts'>
}
export type ReplyLink = {
  sid: string
  cut?: string
  created?: number
  seeded?: boolean
  unread?: boolean
  pendingNote?: boolean
  seen?: number
}
export interface Thread extends Chat {
  /** Last accepted live event, never a successful history read. */
  lastActivityAt?: number
  faceResult?: { state: 'success' | 'failure'; until: number }
  unread?: boolean
  busyThread?: { key: string; at: number; optedOut?: boolean }
  returning?: boolean
  branchProblem?: string
  helpers?: import('./helpers').Helper[]
  promptDisconnected?: boolean
  cachedAt?: number
  openingRows?: Message[]
  waitingReason?: string
  pendingThought?: string
  thinkingSince?: number
  thinkingMs?: number
  compacting?: boolean
  attention?: { key: string; text: string; detail?: string; until?: number; level?: string }[]
  browserScope?: string
  suggestedPage?: { url: string; label: string }
  suggestion?: import('./promptSuggestion').SuggestionTrack
  branch?: {
    parent: string
    row: number
    ref: string
    id: string
    title: string
    expected?: string
    independent?: boolean
  }
  profile: string
  requested?: string
  loading?: boolean
  error?: string
  typing?: string
  draft: string
  draftTitle?: string
  links?: string[]
  draftProject?: ChatProject
  files: Attachment[]
  quoted?: Message
  submitting?: boolean
  streamId?: string
  /** Transient input only. Never copy raw stream data onto a Message or into storage. */
  segmentBuffer?: {
    id: string
    run?: string
    segment?: number
    source: string
    since: number
    incomplete?: boolean
    deferSpeech?: boolean
  }
  /** `joined` marks a turn first seen part way, whose start is unknown. */
  turn?: { id: string; since: number; joined?: boolean }
  activity?: string
  modelOverride?: W.CanonicalModelOverride
}
export type WaitingChats = {
  busy: boolean
  chats: { profile: string; sid: string; main: boolean }[]
  /** Chats that are replying, when their Bot is known. */
  working?: { profile: string; sid: string; main: boolean }[]
}
/** A download this window follows. `total` is absent when the gateway doesn't say. */
export type TransferEvent = { kind: 'transfer'; id: string; received: number; total?: number }
type Followed = { transfer?: string }
export type DesktopEvent =
  | { kind: 'linkedBotsChanged' }
  /** A Bot here was changed from another window. */
  | { kind: 'rosterChanged' }
  | { kind: 'gatewayDirectoryChanged'; view: string; sections: import('./gateways').BrowseSection[] }
  | { kind: 'openingHistory'; id: string; profile: string; sid: string; rows: Message[] }
  | { kind: 'linkedChat'; token: string; view: import('./linkedBots').LinkedView }
  /** The Approvals card should ask again what waits on the other gateways. */
  | { kind: 'gatewayRequests' }
  | import('./macShortcuts').ShortcutEvent
  | { kind: 'reviewConnection'; address: string }
  | import('./appLinks').AppLinkEvent
  | { kind: 'macShareReady' }
  | import('./macShare').ShareSendEvent
  | { kind: 'macAccessChanged'; draft?: import('./draftNotice').ReadyDraft }
  | { kind: 'macPushChanged' }
  | { kind: 'userDeviceChanged' }
  | { kind: 'clawChange'; profile: string; page: string }
  | { kind: 'clawProgress'; profile: string; detail: string }
  | import('./liveVoice').VoiceEvent
  | { kind: 'vaultChanged'; profile?: string }
  | { kind: 'utilityOwner'; intent: import('./utilityWindows').UtilityIntent }
  | { kind: 'utilityAccess'; readOnly: boolean }
  | import('./shells').ShellEvent
  | import('./watch').WatchEvent
  | { kind: 'preview'; profile: string; sid: string; close: boolean; url: string; label: string }
  | { kind: 'noticeError'; detail: string }
  | TransferEvent
  | {
      kind: 'upload'
      message: string
      file: string
      state: NonNullable<Attachment['upload']>
      percent?: number
    }
  /** A file that travels while its message is still written. No state means there is nothing to show. */
  | { kind: 'draftUpload'; file: string; state?: NonNullable<Attachment['upload']>; percent?: number }
  | { kind: 'releaseTools' }
  | { kind: 'awake' }
  /** Another window asked this one to connect again. */
  | { kind: 'reconnect' }
  | { kind: 'audioInterrupted' }
  | { kind: 'serviceChanged'; profile: string; service: 'platforms.changed' | 'connection.update' }
  | { kind: 'usageChanged'; profile: string; accounts?: boolean }
  | { kind: 'providerAuth'; profile: string; auth: import('./providerAuth').ProviderAuth }
  | { kind: 'gatewayRenamed'; name: string }
  | { kind: 'combinedTasksChanged'; source: string }
  | { kind: 'viewingRefresh' }
  | { kind: 'remoteTasks'; available: boolean }
  | { kind: 'gatewaySwitching'; available: boolean }
  | { kind: 'gatewayRosterChanged' }
  | import('./addOns').AddOnEvent
  | { kind: 'hermesUpdates'; answer: import('./hermesUpdate').HermesUpdateAnswer; show?: string }
  | { kind: 'gatewaySessionEdit'; edit: import('./gatewaySessions').SessionDispatch }
  | { kind: 'gatewayTabs'; snapshot: import('./gatewayTabs').GatewayTabSnapshot }
  | ({ kind: 'gatewayTabPage' } & import('./gatewayTabs').GatewaySelection)
  | { kind: 'attachmentLimit'; mb: number }
  | { kind: 'hardware'; enabled: boolean }
  | { kind: 'appUpdate'; phase: HostInfo['appUpdate'] }
  | { kind: 'guideBookmark'; topic: string }
  | { kind: 'recoveryUnavailable' }
  | { kind: 'sendSaved'; id: string; profile: string }
  | import('./browser').BrowserEvent
  | {
      kind: 'chat'
      profile: string
      sid: string
      type: string
      payload: Record<string, unknown>
      seq?: number
      epoch?: string
      generation?: number
      run?: string
    }
  | { kind: 'boardChanged'; board: string }
  | { kind: 'browserActivity'; rows: import('./browserActivity').BrowserActivity[] }
  | { kind: 'commandHistory'; profile: string; sid: string }
  | {
      kind: 'connection'
      profile: string
      state: 'online' | 'offline' | 'reconnecting'
      /** Milliseconds until the connection tries again by itself. */
      retryIn?: number
    }
  | { kind: 'request'; profile: string; sid: string; request: Question }
  | {
      kind: 'navigate'
      action: string
      profile?: string
      sid?: string
      task?: string
      item?: string
      model?: { provider: string; id: string }
      /** Asked for before the window could show it, so the person may have opened something else by now. */
      waited?: true
    }
  | { kind: 'callAsked'; profile: string; sid: string; call: string; question?: { id: string; text: string } }
  | { kind: 'updateEnded'; gateway: string; own: boolean; at: number; title: string; detail: string }
  | { kind: 'refresh'; profile: string; rooms?: boolean; jobs?: boolean; tasks?: boolean; projects?: boolean; /** The board, or the page of one of its tiles. */ tiles?: { tile?: string } }
  | { kind: 'voice'; profile: string; type: string; text: string }

export const allowedMethods = [
  'profiles.describe',
  'projects.list',
  'projects.tree',
  'projects.project_sessions',
  'projects.create',
  'projects.update',
  'projects.set_active',
  'projects.archive',
  'projects.delete',
  'projects.add_folder',
  'projects.remove_folder',
  'projects.set_primary',
  'projects.set_agents',
  'session.context_breakdown',
  'session.control.read',
  'rollback.list',
  'rollback.diff',
  'inbox.list',
  'inbox.read',
  'subagent.tail',
  'subagent.interrupt',
  'subagent.steer',
  'process.kill',
  'learning.frames',
  'insights.get',
  'bot_delivery.list',
  'skills.manage',
  'delegation.status',
  'session.active_list',
  'session.foreign.list',
  'session.foreign.preview',
  'session.foreign.import',
  'subagent.list',
  'process.list',
  'plugins.list',
  'mcp.servers.status',
  'commands.catalog',
  'complete.slash',
  'setup.status',
  'setup.runtime_check',
  'mcp.catalog',
  'profiles.get_asset',
  'model.options',
  'provider.auth.status',
  'provider.auth.refresh',
  'session.stats',
  'session.account_usage',
  'usage.bars',
  'connectors.catalog',
  'connectors.list',
  'connectors.connect',
  'connectors.operation.status',
  'connectors.tools',
  'vault.list',
  'vault.sources',
  'cron.manage',
  'display.status',
  'display.thumbnail',
  'display.start',
  'display.stop',
  'groups.list',
  'groups.log',
  'groups.state',
  'groups.capabilities',
  'groups.rename',
  'groups.members.update',
  'groups.create',
  'groups.stop',
  'session.interrupt',
  'prompt.cancel',
  'prompt.recheck_detached_hold',
  'prompt.resolve_unknown',
  'prompt.resume_queue',
  'prompt.steer_queued',
  'prompt.replace_queued',
  'message.react',
] as const
type RpcMap = Omit<W.RpcMethods, keyof W.CanonicalRpcMethods> & W.CanonicalRpcMethods
export type RpcName = Extract<(typeof allowedMethods)[number], keyof RpcMap>
// The desktop host consumes the refresh/fresh cache hints before calling Hermes.
export type RpcInput<M extends RpcName> = RpcMap[M]['params'] &
  (M extends
    | 'profiles.describe'
    | 'profiles.get_asset'
    | 'projects.list'
    | 'projects.tree'
    | 'projects.project_sessions'
    | 'provider.auth.status'
    ? { refresh?: boolean }
    : unknown) &
  (M extends 'model.options' ? { fresh?: boolean } : unknown) &
  (M extends 'projects.tree' ? { include_discovered?: false } : unknown)
export type RpcOutput<M extends RpcName> = RpcMap[M]['result']
export type HostInfo = {
  /** Renderer-only, account-scoped positive GBrain status results. */
  gbrainProfile?: string
  gbrainInstalled?: Record<string, boolean>
  /** Renderer-only: pages that plugins add, with the Bots that have them. */
  pluginPages?: import('./pluginPages').PluginPlace[]
  appUpdate?: 'downloading' | 'ready'
  guideBookmark?: string
  readOnly?: boolean
  forcedReadOnly?: boolean
  deviceReadOnly?: boolean
  attachmentLimitMB: number
  hardware: boolean
  startupHardware: boolean
  name: string
  machine: string
  system: string
  version: string
  platform: string
  quitReminders?: boolean
  /** This app carries the Tile and Tasks widgets for the desktop. */
  tileWidgets?: boolean
  macPush?: boolean
  protectedPrompt?: boolean
  nativeWorkspace?: boolean
  /** Stable identity of this window's gateway. Never resolve Favorites by display name. */
  gatewayId?: string
  favoriteAccountDigest?: string
  pluginAccountScope?: string
  gatewayName?: string
  /** This window reaches its gateway over SSH, so pages on that computer open through the same tunnel. */
  sshPages?: boolean
  canSwitchGateways?: boolean
  remoteTasks?: boolean
  engine?: 'openclaw'
  /** HQ itself runs these Bots. `engine` stays the dialect it answers in. */
  harness?: 'hq'
  /** “Run Bots on this Mac” is offered. A released app may keep it hidden. */
  ownBots?: boolean
  /** This gateway is a Hermes Cloud agent: its address's host name. */
  cloudAgent?: string
  clawCatalogs?: {
    tools?: string[]
    identity?: boolean
    themes?: boolean
    botModel?: boolean
    approvals?: boolean
    providers?: boolean
    agentFiles?: boolean
    agentFileContents?: boolean
    jobs?: boolean
    projects?: boolean
    memory?: boolean
    channels?: boolean
    mcp?: boolean
    usage?: boolean
    skills: boolean
    skillSearch: boolean
    skillTools: boolean
    plugins: boolean
    pluginBrowse: boolean
    pluginPages: boolean
  }
  /** What HQ's own Bots can do in chats, once connected. Nothing here means the controls are left out. */
  hqCan?: { projects: boolean; rewind: boolean; branch: boolean; files: boolean; usage: boolean; tasks: boolean; thinking: boolean; tiles: boolean }
  account?: { user: string; provider: string }
  gatewayPrefill?: { address: string; name: string }
  zone: string
}
/** A file one of HQ's own Bots made, or that a chat with it names or was sent. */
export type HQListedFile = {
  id: string
  sid: string
  name: string
  mime: string
  size: number
  at: number
  kind: 'made' | 'named' | 'sent'
  state: 'ok' | 'missing' | 'tooLarge'
  picture: boolean
}
export type HQFileList = { files: HQListedFile[]; more: boolean }
export type ChatRef = { profile: string; sid?: string }
// `folder` starts the chat in the folder `key`, which nobody saved as a project.
export type ChatProject = { id: string; name: string; key?: string; folder?: boolean }
export type FoundFolder = { path: string; name: string; own?: boolean }
export type RecoveryItem = ChatRef & {
  id: string
  text: string
  time: number
  files: string[]
  admission?: string
  cardSource?: string
  roomThread?: string
}
export type RecoveredSend = { payload: Outgoing; time: number; admission?: string }
export type DeliveryReview = { accepted: string[]; waiting: RecoveredSend[] }
export type Outgoing = ChatRef & {
  /** Taken from this Mac's queue. The main process sends each queued message once. */
  outbox?: true
  /** Local to a single IPC send. Never serialized to the gateway or recovery journal. */
  uploadAttempt?: string
  reviewedShare?: import('./macShare').ShareChat
  /** Largest numbered row in this chat before the optimistic bubble. */
  after?: number
  /** Latest timestamp from saved history, in gateway milliseconds. */
  afterAt?: number
  text: string
  id: string
  files: Attachment[]
  cardSource?: string
  fresh?: boolean
  draftTitle?: string
  project?: ChatProject
  queued?: boolean
  command?: boolean
  commandToken?: string
  roomThread?: string
  replyTo?: import('./replyTo').ReplyTo
  seedThread?: boolean
  threadNote?: string
  /** Model-only words for a question about a page, or a prompt the page sent. */
  page?: import('./pageAsk').PageRequest
  /** A user-typed chat message only. Automatic actions, replies and retries never redirect an execution. */
  mode?: import('./busyMode').BusyMode
  steerGeneration?: number
  correctionOnly?: boolean
  /** Stop the running reply and send this ahead of the queue. The main process finds that reply itself. */
  stopReply?: boolean
  model?: W.CanonicalModelOverride
  voice?: boolean
  voiceContext?: string
  /** The person talked over the last reply. */
  interrupted?: boolean
}
export type Receipt = {
  sid: string
  status: string
  run: string
  cwd?: string
  generation?: number
  queueId?: string
  modelSession?: boolean
  autoGuidance?: boolean
}
/** What a queued correction reached after its answer was lost. */
export type SteerOutcome =
  'consumed' | 'needs_confirmation' | 'unknown' | 'delivered' | 'cancelled' | 'unsupported'
export type Inspection = Pick<
  W.ProfilesDescribeResult,
  'soul' | 'toolsets' | 'skills' | 'model' | 'mcp_servers'
>
// Browse a remote gateway's folders. The window never names a path of its own.
export type ProjectFolderRequest = { profile: string } & (
  | { action: 'start'; from?: string }
  | { action: 'open'; grant: string; name: string }
  | { action: 'up' | 'retry' | 'use'; grant: string }
)
export type ProjectFolderPage = {
  grant: string
  path: string
  name: string
  shown: string
  folders: string[]
  // The folder above by name, empty for the top. Missing at the top itself.
  up?: string
  error?: string
}
export type FolderGrant = {
  remote?: boolean
  grant: string
  profile: string
  root: string
  jump?: { changes: boolean; file?: string; cwd?: string }
}
export type FolderRef = Pick<FolderGrant, 'grant' | 'profile'> & { path: string }
export type FolderRow = { name: string; kind: 'file' | 'folder' | 'link' }
export type PlayerRequest = {
  ticket: string
  position: number
  playing: boolean
  volume: number
  muted: boolean
  speed: number
}
export type FilePreview = {
  sourceId?: string
  ticket?: string
  name: string
  type: 'image' | 'text' | 'audio' | 'video' | 'other' | 'workbook' | 'pdf'
  truncated?: boolean
  data?: string
  size: number
}
export type ScreenOwner = 'bot' | 'you' | 'another'
export type ScreenPacket = { id: string } & (
  | { kind: 'open' | 'close' }
  | { kind: 'owner'; owner: ScreenOwner; mac?: boolean; epoch?: number }
  | { kind: 'data'; data: ArrayBuffer }
)
export type RemoteGatewayState = {
  active: string
  gateways: {
    id: string
    name: string
    base: string
    engine?: 'openclaw'
    /** The one record for Bots that HQ runs on this computer. */
    harness?: 'hq'
    transport?: 'ssh' | 'cloud'
    access?: true
    /** It has a window of its own right now, so it can't be removed. */
    open?: true
  }[]
}
export type Viewing = {
  profile: string
  session: string
  linked?: { token: string; scope?: string; owner: import('./linkedBots').ConversationOwner }
}
export type Ops = import('./diagnostics').DiagnosticsOps &
  import('./desktopThemes').DesktopThemeOps &
  import('./addOns').AddOnOps &
  import('./outbox').OutboxOps &
  import('../../electron/camera').CameraOps &
  import('./memoTakes').MemoTakeOps &
  import('./combinedTasks').CombinedTaskOps &
  import('./dockIcon').DockOps &
  import('./tasks').TaskDocumentOps &
  import('./macShortcuts').ShortcutOps &
  import('./macShare').ShareOps &
  import('./tileWidgets').TileWidgetOps &
  import('./tasksWidget').TasksWidgetOps &
  import('./macTasks').MacTaskOps &
  import('./macAccess').MacAccessOps &
  import('./clawCommands').CommandOps &
  import('./clawTools').ClawToolOps &
  import('./clawSide').SideOps &
  import('./phone').PhoneOps &
  import('./liveVoice').LiveVoiceOps &
  import('./liveWords').WordsOps &
  import('../../electron/composio').ComposioOps &
  import('../../electron/nousAccounts').NousOps &
  import('../../electron/dashboard').DashboardOps &
  import('../../electron/connectorHealth').HealthOps &
  import('../../electron/marketplace').MarketOps &
  import('../../electron/mcpPolicies').PolicyOps &
  import('../../electron/mcpAccounts').McpAccountOps &
  import('../../electron/connectorDirectory').ConnectorDirectoryOps &
  import('../../electron/linkWallet').LinkOps &
  import('./vault').VaultOps &
  import('../../electron/browserPolicy').BrowserPolicyOps &
  import('./ssh').SSHOps &
  import('./agent').AgentOps &
  import('../../electron/serviceSettings').ServiceOps &
  import('../../electron/terminalBackends').TerminalBackendOps &
  import('./liveVoices').LiveVoiceChoiceOps &
  import('./clawSession').ClawSessionOps &
  import('./liveAccess').LiveAccessOps &
  import('./botTransfer').BotTransferOps &
  import('../../electron/debugShare').DebugShareOps &
  import('./speechToText').SpeechToTextOps &
  import('../../electron/jobExtras').JobExtrasOps &
  import('../../electron/safetyRules').SafetyOps &
  import('./userDevice').UserDeviceOps &
  import('./expiredRule').SaveRuleOps &
  import('./hqHost').HQHostOps & {
    recentChats: [undefined, import('./continuity').Shelf | undefined]
    keepChats: [import('./continuity').Shelf, void]
    clearChats: [undefined, void]
    /** Whether lists, boards and seen pictures are kept for offline use. Turning it off removes them. */
    offlineCopies: [{ on: boolean }, void]
    /** A picture that was shown before, by the label its saved chat keeps. */
    offlinePicture: [{ id: string }, string | undefined]
    draftIndex: [undefined | { generation: string }, import('./continuity').DraftIndex[]]
    draftFiles: [import('./continuity').DraftRef & { ids: string[]; links?: string[] }, void]
    restoreFiles: [
      { generation: string } & (import('./continuity').DraftRef | { finish: true }),
      Attachment[] | undefined,
    ]
    desktopModels: [
      import('../../electron/uiPreferences').ModelView,
      import('../../electron/uiPreferences').ModelView,
    ]
    preferenceSync: [import('./sync').SyncRequest, import('./sync').SyncAnswer]
    gatewayReadOnly: [{ enabled: boolean }, boolean]
    gatewayRename: [{ id: string; name: string }, RemoteGatewayState]
    gatewayList: [undefined, RemoteGatewayState]
    /** This window's Cloudflare Access token. The secret is never read back. */
    gatewayAccess: [{ access?: { client: string; secret?: string } | null }, { client?: string }]
    cloud: [import('./cloud').CloudCommand, import('./cloud').CloudView]
    systemChat: [{ enabled?: boolean }, boolean]
    shareMenuSettings: [undefined, void]
    menuCommands: [undefined, import('./menuSearch').PaletteCommand[]]
    desktopMenu: [import('./desktop').DesktopMenu, void]
    closeWindow: [undefined, void]
    lookUp: [undefined, void]
    liveTool: [{ token: string; tool: import('../liveTools').LiveTool; active: boolean }, void]
    keepAwake: [import('./keepAwake').AwakeRequest, void]
    gatewayProbe: [
      { address: string; access?: import('./gateways').AccessToken },
      import('./gateways').SignInOptions,
    ]
    gatewayAdd: [import('./gateways').GatewayLogin, { gateway: string } | void]
    /** The Hermes or OpenClaw version this window's gateway runs, when it says. */
    gatewayVersion: [undefined, string | undefined]
    gatewayStatus: [undefined, ReturnType<typeof import('../../electron/favoriteStatus').gatewayStatus>]
    gatewayLogs: [{ profile: string; level: import('./gatewayLogs').LogLevel }, string[]]
    hermesUpdate: [import('./hermesUpdate').HermesUpdateRequest, import('./hermesUpdate').HermesUpdateAnswer]
    /** Starts a sleeping Hermes Cloud gateway and reads its Bots again. */
    /** False when the machine started but its gateway hasn't answered yet. */
    gatewayWake: [{ id: string }, boolean]
    /** Connects an offline gateway in the combined list again, in its own window when that is open. */
    gatewayReconnect: [{ id: string }, void]
    signInUpdate: [import('./gateways').SignInUpdateRequest, import('./gateways').SignInUpdate]
    openClawFind: [undefined, import('./gateways').NearbyClaw[]]
    openClawInspect: [{ address: string }, { address: string; fingerprint: string; trusted: boolean }]
    openClawAdd: [import('./gateways').OpenClawLogin, { pairing: string; request?: string } | undefined]
    gatewayCancel: [undefined, void]
    gatewayUse: [{ id: string } & Partial<import('./gatewayTabs').GatewaySelection>, void]
    gatewayTabs: [import('./gatewayTabs').GatewayTabRequest, import('./gatewayTabs').GatewayTabSnapshot]
    gatewayViewing: [Viewing[], void]
    gatewayPresence: [import('./gateways').GatewaySnapshot, void]
    gatewayBackground: [{ enabled?: boolean }, boolean]
    gatewayChildren: [
      { id: string; choices: { profile: string; mode: string }[] },
      import('./gateways').GatewayChildren[],
    ]
    gatewayDirectory: [{ refresh: boolean }, import('./gateways').GatewaySection[]]
    gatewayBrowse: [import('./gateways').BrowseRequest, import('./gateways').BrowseResult]
    linkedBots: [
      {
        refresh?: boolean
        source?: string
        change?: import('./linkedBots').LinkChange
        placement?: import('./linkedBots').LinkedPlacement
        /** One of this window's sections was renamed. */
        section?: { from: string; to: string }
        edit?: import('./linkedBots').LinkedTarget
        info?: import('./linkedBots').LinkedTarget
      },
      {
        sources: import('./linkedBots').LinkedSource[]
        directory: import('./gateways').GatewaySection[]
      },
    ]
    gatewaySessions: [
      import('./gatewaySessions').SessionRequest,
      import('./gatewaySessions').SessionList | undefined,
    ]
    linkedSidebar: [
      { id: string; choices: { profile: string; mode: string }[] },
      import('./linkedBots').LinkedChildren[],
    ]
    linkedProfile: [
      import('./linkedProfile').LinkedProfileRequest,
      import('./linkedProfile').LinkedProfileResult,
    ]
    linkedChat: [
      import('./linkedBots').LinkedRequest & Followed,
      import('./linkedBots').LinkedView | undefined,
    ]
    gatewayRequests: [
      import('./gatewayRequests').GatewayRequestsCall,
      import('./gatewayRequests').GatewayRequestsReply,
    ]
    gatewayRemove: [{ id: string }, RemoteGatewayState]
    gatewayPending: [{ id: string }, import('./memoTakes').GatewayPending]
    /** Removes this window's gateway, closes the window and opens the next saved gateway. */
    gatewaySignOut: [undefined, void]
    hqImport: [import('./legacy').LegacyRequest, import('./legacy').LegacyResult]
    gatewayBackup: [
      import('./gatewayBackup').GatewayBackupRequest,
      import('./gatewayBackup').GatewayBackupResult,
    ]
    modelSetup: [import('./modelSetup').ModelSetupRequest, import('./modelSetup').ModelSetupResult]
    jobDetails: [import('./jobs').JobRequest, import('./jobs').JobResponse]
    waitingChats: [undefined, WaitingChats]
    jobAttention: [{ profiles: string[] }, import('./jobAttention').JobRead[]]
    tileWindow: [import('./tileWindow').WindowRequest, boolean]
    tileWork: [import('./tileRequests').TileWorkChange, import('./tileRequests').TileWorkState]
    tiles: [import('./tiles').TileRequest, import('./tiles').TileBoard]
    pageVersions: [import('./tiles').VersionRequest, import('./tiles').VersionResult]
    tileVersions: [import('./tiles').VersionRequest, import('./tiles').VersionResult]
    tileSnapshot: [import('./tiles').TileSnapshot, Uint8Array | undefined]
    artifactList: [import('./artifacts').ArtifactQuery, import('./artifacts').ArtifactResult]
    remotePreview: [import('./artifacts').ArtifactRef & Followed, FilePreview & { path: string }]
    /** A file of a chat with a Bot that HQ runs: by its `id` in the chat's list, or by the path the chat names. */
    hqFile: [
      { profile: string; sid: string; path?: string; id?: string; action: 'preview' | 'reveal' },
      (FilePreview & { path: string }) | undefined,
    ]
    /** The files of a chat, or of all chats of a Bot that HQ runs. */
    hqFiles: [{ profile: string; sid?: string }, HQFileList]
    /** `bot` narrows it to one of them. */
    hqUsage: [{ profile: string; days: number; bot?: string }, import('./hqHost').HQUsage]
    historyThumbnail: [{ ticket: string }, string | undefined]
    replyImage: [import('./artifacts').ArtifactRef, FilePreview | undefined]
    artifactPreview: [import('./artifacts').ArtifactRef & Followed, FilePreview & { path: string }]
    /** Whether opening this file failed because it is gone, not because the gateway is away. */
    artifactGone: [import('./artifacts').ArtifactRef, boolean]
    /** Stops a download this window follows. False once it has finished. */
    cancelTransfer: [{ id: string }, boolean]
    videoPoster: [
      { ref: import('./videoCard').VideoRef; save?: import('./videoCard').VideoFacts },
      import('./videoCard').VideoFacts | undefined,
    ]
    artifactThumbnail: [
      import('./artifacts').ArtifactRef,
      import('./artifacts').ArtifactThumbnail | undefined,
    ]
    tilePreview: [
      { profile: string; id: string; media?: boolean; quiet?: boolean } & Followed,
      FilePreview & { managedTile?: boolean; usage?: import('./dashboard').TileUsage; /** Of a Bot that runs in HQ. */ jobs?: import('../../vendor/hermes/gateway-contract.generated').CronJobRow[] },
    ]
    terminalOpen: [import('./setup').TerminalOpen, void]
    terminalClose: [{ id: string }, void]
    hermesHelp: [{ profile: string; topic?: string }, import('./setup').HelpIndex]
    providerKey: [
      { profile: string; slug: string } & (
        { action: 'save'; apiKey: string } | { action: 'disconnect'; confirm: string }
      ),
      void,
    ]
    managePlugin: [import('./plugins').PluginManagement, import('./plugins').PluginReport]
    checkins: [import('./checkins').CheckRequest, import('./checkins').CheckOverview]
    deck: [import('./checkins').DeckRequest, import('./checkins').DeckSnapshot]
    gbrain: [import('./gbrain').GBrainQuery, import('./gbrain').GBrainData]
    pluginAction: [
      { profile: string; key: string; change?: import('./agent').PluginChange },
      {
        plugin: import('./agent').PluginView
        restart?: boolean
        refused?: import('../../electron/pluginRefusal').PluginRefusal
      },
    ]
    mcpAction: [
      { profile: string } & import('./agent').McpAction,
      { message: string; tools?: { name: string; description: string; hints?: string[] }[] },
    ]
    sessionControl: [
      {
        profile: string
        sid: string
        action: import('./agent').ControlAction
        revision: string
        args?: W.SessionControlArgs
      },
      { output: string; control: W.SessionControlSnapshot },
    ]
    chatReport: [{ profile: string; sid: string; name: string }, string]
    chatApproval: [import('./chatApprovals').ChatApprovalRequest, import('./chatApprovals').ChatApprovalState]
    chatCommand: [import('./hermesCommands').CommandRequest, import('./hermesCommands').CommandReply]
    commandHistory: [{ profile: string; sid: string }, import('./hermesCommands').CommandEntry[]]
    modelContext: [
      { profile: string },
      { model?: string; provider?: string; automatic?: number; configured?: number },
    ]
    toolOutput: [{ token: string; offset?: number; full?: boolean }, import('./toolOutput').OutputPage]
    modelControls: [{ profile: string; sid: string }, import('./modelPreferences').ChatControls]
    modelChange: [import('./modelPreferences').ModelChange, import('./modelPreferences').ControlResult]
    createProject: [
      { profile: string; name: string; folder?: string; description?: string },
      import('../../vendor/hermes/gateway-contract.generated').ProjectInfo,
    ]
    projectFolder: [ProjectFolderRequest, ProjectFolderPage]
    moveProjectChat: [
      {
        profile: string
        sid: string
        project: string
        name: string
        directory: string
        generation: number
        revision: number
        archived?: boolean
      },
      void,
    ]
    startChat: [
      { profile: string; id: string; fresh?: boolean; project?: ChatProject; draftTitle?: string },
      {
        sid: string
        revision: number
        generation: number
        cwd?: string
        modelSession?: boolean
        autoGuidance?: boolean
      },
    ]
    sessionChange: [
      { profile: string; sid: string } & (
        | { action: 'reasoning'; effort: string; waiting?: boolean }
        | {
            action: 'workspace'
            directory: string
            generation?: number
            revision?: number
            archived?: boolean
          }
        | { action: 'compress'; focus: string; preview: true }
        | { action: 'compress'; focus: string; preview: false; generation: number; revision: number }
      ),
      { generation: number; revision: number; lines: string[]; status: string; notice?: string },
    ]
    watchBoard: [{ board?: string; cards?: string[] }, void]
    environmentReveal: [import('../../electron/environment').RevealRequest, void]
    providerSignIn: [
      import('../../electron/providerSignIn').ProviderQuery,
      Awaited<ReturnType<import('../../electron/providerSignIn').ProviderSignIns['run']>>,
    ]
    providerRotation: [import('../../electron/providerPool').RotationQuery, string]
    providerPool: [
      import('../../electron/providerPool').PoolQuery,
      Awaited<ReturnType<typeof import('../../electron/providerPool').providerPool>>,
    ]
    browserCloud: [
      { edit?: import('../../electron/cloudBrowser').CloudEdit },
      import('../../electron/cloudBrowser').CloudState,
    ]
    agentMachines: [import('./agentMachines').MachinesRequest, import('./agentMachines').MachinesView]
    watchConfig: [
      { profile: string; change?: import('./watch').BrowserChange; sources?: boolean; review?: string },
      import('./watch').BrowserConfig,
    ]
    shells: [import('./shells').ShellRequest, import('./shells').ShellView | undefined]
    /** Follow every bot's browser while the bot list is on screen. */
    browserActivity: [{ on: boolean }, void]
    watchBrowser: [import('./watch').WatchRequest, void]
    browserSnapshot: [{ id: string; scope: string; document: number; url: string }, ArrayBuffer]
    browserLogin: [import('./browser').LoginTarget & { handle: string }, number]
    browser: [import('./browser').BrowserCommand, void]
    browserHistory: [import('./browser').BrowserHistoryCommand, import('./browser').SavedPages]
    screenOpen: [{ profile: string; id: string }, void]
    screenClose: [{ id: string }, void]
    screenCheck: [{ profile: string }, string]
    screenHealth: [{ profile: string }, import('./macScreen').MacScreen | undefined]
    screenSetup: [undefined, { sha256: string; file: Attachment }]
    screenShots: [import('./screenShots').CaptureRequest, import('./screenShots').CaptureResult]
    screenControl: [{ id: string; take: boolean; force?: boolean }, ScreenOwner]
    localRoster: [undefined, { bots: Bot[]; installation?: 'installed' | 'missing' | 'override' }]
    host: [undefined, HostInfo]
    reviewAppUpdate: [undefined, void]
    guideBookmark: [string, void]
    clawUpdates: [{ profile: string }, { gateway: boolean; plugins: string[] }]
    clawAttention: [{ profile: string }, import('./clawTools').ClawNeed[]]
    gatewayInfo: [
      { profile: string },
      { version?: string; status?: string; platforms: { label: string; state: string }[] },
    ]
    favoriteStatus: [
      { profile: string },
      Awaited<ReturnType<typeof import('../../electron/favoriteStatus').favoriteStatus>>,
    ]
    cancelSetup: [{ id: string }, void]
    roster: [{ restart?: boolean; start?: boolean; setupId?: string }, Bot[]]
    preview: [{ profile: string }, Partial<Bot>]
    open: [
      ChatRef & {
        sideThread?: boolean
        connect?: 'retry' | 'start'
        showCards?: boolean
        opening?: string
        historyToken?: string
        background?: boolean
      },
      Chat,
    ]
    verifySession: [{ profile: string; sid: string }, boolean]
    history: [{ profile: string; sid: string; cursor: string; sideThread?: boolean }, Page]
    /** Take back a message by the ID it was sent with, even before Hermes has admitted it. */
    withdrawSend: [
      { profile: string; sid: string; id: string },
      'withdrawn' | 'stopped' | 'received' | 'unconfirmed' | 'unsupported',
    ]
    steerQueued: [
      { profile: string; sid: string; admission: string },
      { sent: true } | { sent: false; error: string; outcome?: SteerOutcome },
    ]
    steerReceipt: [{ profile: string; sid: string; admission: string }, SteerOutcome]
    withdrawQueued: [
      { profile: string; sid: string; admission: string; text: string; generation: number },
      boolean,
    ]
    branch: [
      { profile: string; parent: string; id: string; title: string } & (
        | { kind?: 'reply'; row: number; expected?: string; fromQueue?: string; independent?: boolean }
        | {
            kind: 'chat'
            row?: number
            /** HQ's own Bots: the message to copy up to, as `Message.id`. Without it, the whole chat. */
            target?: string
            generation: number
            revision: number
            archived?: boolean
          }
      ),
      ReplyLink,
    ]
    rename: [
      {
        profile: string
        sid: string
        title: string
        listed?: import('./sessionReview').ReviewStamp
        archived?: boolean
      },
      string,
    ]
    readMark: [
      { profile: string; sid: string; intent?: import('./readMark').ReadIntent },
      import('./readMark').ReadResult,
    ]
    sessionAction: [
      // `archived` says the person chose this from an archived chat. Otherwise an archived chat is left alone.
      { profile: string; sid: string; listed?: import('./sessionReview').ReviewStamp; archived?: boolean } & (
        | { action: 'archive' | 'restore' | 'pin' | 'unpin' | 'read' | 'unread' | 'prepareDelete' }
        | { action: 'delete'; revision: number; generation: number }
        | {
            action: 'rewind'
            row: number
            replay?: { count: number; text: string }
            revision: number
            generation: number
          }
        | {
            /** HQ's own Bots: edit a message, answer it again, or go back to before it. All in one step. */
            action: 'revise'
            way: 'edit' | 'again' | 'back'
            /** `Message.id`. Left out only for `again`, which then means the newest reply. */
            target?: string
            /** `edit`: the new words. */
            text?: string
            /** `Message.run` of the newest message of the person this window shows that no longer waits. */
            lastSent?: string
            /** `edit` and `again`: a new UUID. The same one repeats a request whose answer was lost. */
            id?: string
            revision: number
            generation: number
          }
      ),
      // `run` and `status` name the message sent by `edit` or `again`. `text` and `files` are what `back` took out.
      { revision: number; generation: number; run?: string; status?: 'started' | 'queued'; text?: string; files?: string[] },
    ]
    searchMessages: [
      {
        profile: string
        query: string
        scope?: 'stored' | 'archived' | 'pinned' | 'unread'
        includeArchived?: boolean
      },
      import('./sessionSearch').SessionMatches,
    ]
    sessions: [
      {
        profile: string
        scope?: 'live' | 'stored' | 'history' | 'archived' | 'unread' | 'pinned'
        query?: string
        cursor?: string
      },
      /** `savedAt` marks the copy this Mac kept, shown while the gateway is away. */
      W.CanonicalListResult & { savedAt?: number; readReceipts?: { sid: string; at: number }[] },
    ]
    cancelUpload: [{ profile: string; id: string; attempt: string }, boolean]
    /** Tries a file of a draft again. */
    draftUpload: [{ id: string }, void]
    sendGroup: [Outgoing, W.GroupsSendResult]
    getGroupFile: [RoomFile, Attachment]
    reactionSetting: [{ profile: string; sid: string; on: boolean }, void]
    appGroup: [import('./appGroups').LocalGroupRequest, import('./appGroups').LocalGroupResponse]
    groupControl: [import('./rooms').RoomRequest, import('./rooms').RoomResult]
    recoveryList: [undefined, RecoveryItem[]]
    recoveryReview: [{ profile: string; sid: string }, DeliveryReview]
    recoveryDraft: [{ profile: string; id: string }, Outgoing]
    recoveryRemove: [{ profile: string; id: string }, void]
    recoveryCheck: [{ profile: string; id: string }, 'accepted' | 'unconfirmed' | 'uncertain']
    send: [Outgoing, Receipt]
    dismissQuestionCard: [{ profile: string; sid: string; source: string; review: string }, void]
    orderCheckout: [
      Pick<Ops['answerCard'][0], 'profile' | 'sid' | 'generation' | 'source' | 'token' | 'review'>,
      void,
    ]
    cardAccess: [{ profile: string; repair: boolean }, { title: string; state: string }[]]
    answerCard: [
      {
        profile: string
        sid: string
        generation: number
        source: string
        token: string
        action: string
        entry: string
        review: string
        previous?: string
      },
      Receipt & { label: string; mark: string },
    ]
    startSuggestion: [
      { profile: string; sid: string; generation: number; id: string; title: string },
      Receipt & { label: string; mark: string },
    ]
    connectionCard: [
      {
        profile: string
        sid: string
        id: string
        action: 'approve' | 'skip' | 'retry' | 'continue' | 'wake'
        name?: string
        env?: Record<string, string>
      },
      void,
    ]
    answer: [
      {
        profile: string
        sid: string
        id: string
        generation: number
        type: Question['type']
        value: string
        review: string
        dismiss?: boolean
        dismissedCall?: string
        frame?: string
        reason?: string
        /** The listed jobs to keep, on an approval that lists any. */
        include?: number[]
        answers?: Record<string, string | null>
        lock?: { qid: string; answer: string | null }
        anchor?: string
        rpc?: boolean
        nativeInput?: boolean
        managerTicket?: string
      },
      { remaining?: string[]; receipt?: Message; cancelled?: boolean },
    ]
    instructions: [
      (
        | { profile: string; action: 'read' | 'forget' }
        | { profile: string; action: 'remember'; draft: { original: string; text: string } }
      ),
      { original: string; text: string } | undefined,
    ]
    photo: [{ profile: string; data: string | null }, Bot]
    changeBotHandle: [
      { profile: string; confirmation: string; displayName: string; next: string },
      { bot: Bot; cleanupFailed?: boolean },
    ]
    deleteBot: [
      { profile: string; confirmation: string; displayName: string },
      { removed: boolean; cleanupFailed?: boolean; groupsLeft?: boolean },
    ]
    create: [
      {
        head?: Head | null
        cloneFrom?: string
        id: string
        name: string
        shape: string
        color: string
        description?: string
        section?: string
        photoData?: string | null
      },
      Bot,
    ]
    edit: [{ profile: string; changes: BotEdit }, Bot]
    configure: [
      {
        profile: string
        expectedSoul?: string
        changes: Pick<
          W.ProfilesConfigureParams,
          | 'soul'
          | 'model'
          | 'provider'
          | 'enabled_toolsets'
          | 'disabled_skills'
          | 'enabled_mcp_servers'
          | 'confirm_expensive_model'
        >
      },
      W.ProfilesConfigureResult,
    ]
    folderOpen: [
      ChatRef & {
        projectId?: string
        startAt?: string
        favorite?: { id: string; action: 'open' | 'choose' | 'forget' }
      },
      FolderGrant | undefined,
    ]
    referenceList: [
      ChatRef & { kind: 'file' | 'folder'; value: string },
      import('./composerReferences').ReferencePath[],
    ]
    referencePick: [
      ChatRef & { choice: import('./composerReferences').ReferenceChoice; grant?: string },
      Attachment,
    ]
    referenceReview: [ChatRef & { id: string }, import('./composerReferences').ReferencePreview]
    folderClose: [{ grant: string }, void]
    folderRead: [FolderRef & { hidden: boolean }, FolderRow[]]
    folderPreview: [FolderRef, FilePreview & { path: string }]
    folderReveal: [FolderRef, void]
    folderChanges: [FolderRef, { name: string; code: string }[]]
    folderDiff: [FolderRef & { name: string }, { staged: string; working: string }]
    defaultFolder: [
      { action: 'read' | 'choose' | 'clear'; profile?: string; path?: string },
      string | undefined,
    ]
    pick: [{ folder?: boolean; showHidden?: boolean }, Attachment[]]
    stage: [{ name: string; mime: string; data: ArrayBuffer }, Attachment]
    inspect: [{ path: string }, FilePreview]
    showFile: [{ path: string }, void]
    mediaClose: [{ ticket: string }, void]
    webVideoOpen: [{ url: string }, FilePreview]
    webVideoSave: [{ url: string }, boolean]
    memoAudio: [{ ticket: string }, ArrayBuffer | undefined]
    mediaWindow: [PlayerRequest, void]
    fileRelease: [{ token: string }, void]
    fileExport: [{ token: string; share?: boolean } & Followed, boolean]
    // Quick Look: its first page as a picture, or the whole document in its own panel.
    filePreview: [{ token: string; open?: boolean }, string | undefined]
    linkedNote: [{ token: string; href: string }, FilePreview & { path: string }]
    mediaThumb: [{ id: string; path: string }, FilePreview | undefined]
    savePhoto: [{ name: string; data: ArrayBuffer; share: boolean }, boolean]
    channelSetup: [
      Parameters<ReturnType<typeof import('../../electron/channelSetup').channelSetup>>[0],
      Awaited<ReturnType<ReturnType<typeof import('../../electron/channelSetup').channelSetup>>>,
    ]
    clawTheme: [import('./clawTheme').ThemeRequest, import('./clawTheme').GatewayTheme]
    clawRead: [import('./clawSections').ClawRead, import('./clawSections').ClawItem[]]
    clawAnalytics: [import('./clawAnalytics').ReportRequest, import('./clawAnalytics').Analytics]
    clawUsageDetail: [{ profile: string; token: string; id: string }, import('./clawAnalytics').SessionDetail]
    clawUsage: [
      { profile: string },
      {
        groups: import('./usageLimits').ProviderLimits[]
        refreshing: boolean
        silent?: { name: string; failed: boolean }[]
      },
    ]
    maintenanceCheck: [
      { force?: boolean; summary?: boolean },
      Awaited<ReturnType<typeof import('../../electron/maintenance').checkUpdate>>,
    ]
    maintenanceReceipt: [{}, Awaited<ReturnType<typeof import('../../electron/maintenance').lastUpdate>>]
    maintenanceStatus: [
      import('../../electron/maintenance').Run,
      Awaited<ReturnType<typeof import('../../electron/maintenance').operationStatus>>,
    ]
    maintenanceRun: [
      import('../../electron/maintenance').Job & { review?: string },
      import('../../electron/maintenance').Run,
    ]
    maintenanceChange: [
      import('../../electron/maintenance').UpdateChange,
      Awaited<ReturnType<typeof import('../../electron/maintenance').changeUpdate>>,
    ]
    billing: [{ profile: string }, Awaited<ReturnType<typeof import('../../electron/billing').billing>>]
    gatewayUsage: [{ days: number }, Awaited<ReturnType<typeof import('../../electron/maintenance').usage>>]
    mergedChats: [{ profile: string; ids: string[] }, string[]]
    chatPulls: [
      { profile: string; ids: string[]; fresh?: boolean },
      { supported: false } | { supported: true; chats: Record<string, import('./pullStatus').PullStatus> },
    ]
    foundFolders: [{ profile: string }, FoundFolder[]]
    projectRepository: [{ profile: string; project: string }, { supported: boolean; linked?: string }]
    projectCheckout: [{ profile: string; project: string }, import('./checkout').Checkout | undefined]
    codingHistory: [
      { profile: string; id: string; started?: number; limit: number },
      import('./codingHistory').CodingHistory,
    ]
    projectAutoLink: [{ profile: string; project: string }, 'linked' | 'notRepository' | 'unsupported']
    projectReview: [
      { profile: string } & (
        { kind: 'repo'; project: string } | { kind: 'status'; id: string; brief?: boolean }
      ),
      {
        /** Where the chat stands as a whole. */
        lead?: { state: string; number?: number }
        repository?: { path: string; main: string; publicRepo: string; mirror: boolean }
        folders?: string[]
        destinations?: string[]
        manual?: boolean
        items?: {
          state: string
          title: string
          branch: string
          base: string
          repo: string
          checks: string[]
          files: string[]
          comments: string[]
          summary: string
          url?: string
          number?: number
          failed: boolean
          patches: { path: string; patch: string; cut: boolean }[]
          tally?: import('./pullStatus').PullChecks
          changes: { path: string; counts?: string; note?: 'binary' | 'large' }[]
          more: number
        }[]
        /** Which item the chat's own mark stands for. */
        leadIndex?: number
      },
    ]
    projectReviewChange: [
      { profile: string } & (
        | { kind: 'mark'; id: string; closed: boolean }
        | {
            kind: 'link' | 'unlink'
            project: string
            folder?: string
            publicRepo: string
            before?: Ops['projectReview'][1]['repository']
          }
      ),
      void,
    ]
    skillContent: [{ profile: string; name: string }, string]
    skillHub: [
      import('../../electron/skillHub').SkillHubRequest,
      import('../../electron/skillHub').SkillHubResult,
    ]
    toolsetUsage: [{ profile: string }, import('./gatewayTools').ToolStats[]]
    settingsIndex: [{ profile: string }, import('./settingsIndex').FieldInfo[]]
    skillReview: [
      import('../../electron/skillReview').SkillReviewRequest,
      import('../../electron/skillReview').SkillReviewResult,
    ]
    learningGraph: [{ profile: string }, ReturnType<typeof import('./gatewayTools').learningGraph>]
    learningRecord: [{ profile: string; id: string }, string]
    notices: [undefined, string]
    /** `browser` is one of `linkBrowsers`. Without it, or when it is gone, the default browser opens the page. */
    external: [{ url: string; browser?: string }, void]
    linkBrowsers: [undefined, import('./linkBrowsers').LinkBrowser[]]
    clipboardText: [undefined, string]
    /** True once, for the first window to connect on a new Mac. */
    arrival: [undefined, boolean]
    clipboardImage: [undefined, Uint8Array<ArrayBuffer> | undefined]
    export: [{ name: string; content: string }, boolean]
    shareText: [{ text: string; chooseFile?: boolean }, void]
    shareTable: [{ rows: string[][] }, boolean]
    linkPreview: [{ url: string }, import('./browser').LinkPreview]
    placePicture: [import('./placeMap').PlaceView, string | undefined]
    cardPhoto: [import('./cardPhotos').CardPhotoRequest, import('./cardPhotos').CardPhoto]
    reminderSchedule: [{ rows: import('../../electron/quitReminders').Deadline[] }, string[]]
    replyRetry: [{ profile: string; sid: string; run: string }, void]
    replyAudience: [
      { profile: string; sid: string; id: string; text: string; run?: string; row?: number },
      boolean | 'withheld',
    ]
    notify: [import('./notifications').Notice, void]
    /** What runs in this window, for the menu bar. */
    liveProgress: [import('./liveProgress').LiveProgress, void]
    liveProgressChoice: [Partial<import('./liveProgress').LiveChoice>, import('./liveProgress').LiveChoice]
    /** `ids` are the allowances on screen. The answer names the ones with a reminder. */
    resetReminder: [
      { q: import('../../electron/resetReminders').ResetQuestion; ids: string[] },
      { set: string[]; denied?: boolean },
    ]
    notificationAccess: [
      { action: 'status' | 'open' },
      { app: string; status: import('../../electron/macBridge').AlertPermission },
    ]
    macPush: [
      { action: 'status' | 'check' | 'enable' | 'disable' },
      import('../../electron/macPushGateways').MacPushOverview,
    ]
    /** Each Bot's face as a small PNG for its alerts, or null when it left. */
    alertFaces: [{ faces: { profile: string; png: string | null }[] }, void]
    clearNotices: [import('./notifications').ClearNotices, void]
    openWorkspace: [{ id: string }, void]
    relaunch: [undefined, void]
    attachmentLimit: [{ mb: number }, void]
    hardware: [{ enabled: boolean }, void]
    stageMemo: [{ data: ArrayBuffer; wave: number[]; transcript: string }, Attachment]
    speechClip: [{ profile: string; text: string }, string]
    macSpeech: [{ text: string; voice: string; speed: number }, ArrayBuffer]
    /** The language some text is written in, when this Mac is sure. */
    textLanguage: [{ text: string }, string | undefined]
    /** Languages this Mac's speech models offer. */
    speechLanguages: [void, string[]]
    /** The voices of the gateway's ElevenLabs account. Null when it cannot list them. */
    elevenLabsVoices: [{ profile: string }, { id: string; label: string }[] | null]
    microphoneAccess: [
      { open?: boolean },
      { status: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown' },
    ]
    talkTiming: [
      { profile: string },
      import('./talkEndpoint').TalkTiming & {
        barge?: import('./bargeIn').BargeSettings
        speechToTextOff?: boolean
        readsReplies?: boolean
      },
    ]
    /** `known` means the gateway keeps live engines of its own and lists every one it has. */
    speechStatus: [
      { profile: string },
      { mode: string; known?: boolean; engines: { id: string; available: boolean; reason?: string }[] },
    ]
    transcribe: [
      {
        profile: string
        data: ArrayBuffer
        mime?: import('./recordingFormat').RecordingMime
        relay?: boolean
      },
      string,
    ]
  }
export interface Bridge {
  /** This window belongs to the Microsoft Store version. */
  storeApp?: boolean
  utility?: import('./utilityWindows').WindowView['kind']
  windowAction(
    command: import('./utilityWindows').UtilityCommand,
  ): Promise<import('./utilityWindows').UtilityLaunch | void>
  call<K extends keyof Ops>(key: K, payload: Ops[K][0]): Promise<Ops[K][1]>
  rpc<M extends RpcName>(profile: string, method: M, params: RpcInput<M>): Promise<RpcOutput<M>>
  listen(fn: (event: DesktopEvent) => void): () => void
  dropped(file: File): Promise<Attachment>
  terminalSend(packet: import('./setup').TerminalInput): void
  terminalListen(fn: (packet: import('./setup').TerminalOutput) => void): () => void
  clawLiveListen(fn: (packet: import('./clawLive').LivePacket) => void): () => void
  screenSend(id: string, data: ArrayBuffer): void
  tileListen(fn: (event: import('./tileWindow').TileWindowEvent) => void): () => void
  viewerVisible?(fn: (visible: boolean) => void): () => void
  screenListen(fn: (packet: ScreenPacket) => void): () => void
}
declare global {
  interface Window {
    hq: Bridge
  }
}
