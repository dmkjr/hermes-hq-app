import { settingNames } from './hermesSettings'
import { searchText } from './searchText'
import { isSetupArea,modelAreas } from './modelSetup'
import { wizards } from './setup'
import { recordingProblem, speechLabels } from './speechSettings'
/** Only these projections may cross from the local Hermes install into the window. */
export type SettingValue = boolean | number | string | (string | number | boolean)[] | null
export type SettingKind = 'string' | 'select' | 'boolean' | 'number' | 'list'
export interface AgentField {
  key: string
  description: string
  kind: SettingKind
  value?: SettingValue
  original?: SettingValue
  options?: string[]
  custom: boolean
  whole?: boolean
  disabled?: 'managed' | 'protected' | 'reference' | 'special' | 'unknown'
}
export interface AgentConfig {
  browser?:{environment:boolean;address:boolean;provider:boolean;blocker?:string}
  fields: AgentField[]
  revision: string
  issues: { message: string; severity: string; hint?: string }[]
}
export type MemoryTarget = 'memory' | 'user'
export type MemoryChange =
  | { action: 'add'; target: MemoryTarget; content: string }
  | { action: 'replace'; target: MemoryTarget; original: string; content: string }
  | { action: 'remove'; target: MemoryTarget; original: string }
export type MemoryBook = {
  [K in MemoryTarget]: { enabled: boolean; limit: number; used: number; entries: string[] }
}
export type CommandInfo = { name: string; usage: string; summary: string; mutating: boolean }
export type CommandResult = {
  status: 'ok' | 'error' | 'confirm_required' | 'exit' | 'clear'
  output: string
  confirmation?: string
}
export type TaskInfo = {
  id: string
  title: string
  status: string
  priority: number
  assignee?: string | null
  body?: string | null
  result?: string | null
  blockKind?: string
  startedAt?: number | null
  createdAt?: number
  completedAt?: number
  /** Failed runs in a row. */
  failures?: number
  /** Hermes put the card back because its model had no credits left or reached a limit. */
  limited?: boolean
  /** When the Bot working on it last showed a sign of life. */
  heartbeatAt?: number
  /** The pull request this card must deliver. */
  pull?: import('./factory').CardPull
}
export type TaskDetail = TaskInfo & {
  problems?: import('./kanbanCare').CardProblem[]
  lastError?: string
  fallback?: string
  filesLeft?: boolean
  restoreLane?: string | null
  revision: string
  editable: boolean
  writable: boolean
  goalMode: boolean
  skills: string[]
  parents: TaskInfo[]
  children: TaskInfo[]
  events: { id: number; kind: string; at: number; detail: string }[]
  files: { id: number; name: string; size: number; at: number }[]
  log: string
  createdBy?: string
  model?: string
  effort?: string
  /** The folder it works in, on the gateway's computer. */
  workspace?: string
  comments: { id: number; author: string; body: string; at: number }[]
  runs: { id: number; profile?: string; status: string; summary?: string; at: number }[]
}
export type TaskChange = { revision: string } & (
  | { action: 'edit'; title: string; body: string; priority: number }
  | { action: 'assign'; assignee: string }
  | { action: 'comment' | 'block' | 'complete' | 'reclaim' | 'requeue'; text: string }
  | { action: 'move'; lane: 'triage' | 'todo' | 'ready' | 'review' }
  | { action: 'attach'; name: string; data: string }
  | { action: 'unblock' }
  /** `from` is the stage of a card that is not archived. Without it only an archived card is deleted. */
  | { action: 'delete'; from?: string }
  | { action: 'archive'; from?: string }
  | { action: 'restore'; lane: string }
)
export type BoardCreate = {
  instance?: string
  title: string
  body: string
  id: string
  assignee?: string
  priority?: number
  lane?: 'blocked' | 'triage' | 'ready'
  goalMode?: boolean
  skills?: string[]
  parents?: string[]
  /** A Hermes project. Its worker gets a worktree and branch of its own. */
  project?: string
  hours?: number
  /** OWNER/REPO. The card finishes only when its pull request passes. */
  repository?: string
  /** Adds a second card for this Bot that waits for the first. */
  reviewer?: string
}
export type BoardEdit = { revision: string } & (
  { action: 'rename'; name: string } | { action: 'archive' | 'remove'; confirm: string }
)
export type BoardInfo = {
  instance: string
  projects?: { id: string; name: string }[]
  /** This Hermes can hold a card until its pull request passes. */
  contracts?: boolean
  saved?: { id: string; status: string; replayed: boolean } | null
  board: string
  revision: string
  writable: boolean
  boards: { slug: string; name: string }[]
  tasks: TaskInfo[]
  more: boolean
  /** The Bot that runs unassigned cards. Empty when there is none, missing when unknown. */
  fallback?: string
}
export type CardEstimate = { tokens: number; model: string; complexity: string; rationale: string }
type Scope = { profile: string }
export type EnvironmentField = {
  key: string
  label: string
  category: string
  description: string
  present: boolean
  managed: boolean
  password: boolean
  channel: boolean
  changed?: boolean
  advanced: boolean
  /** The key Hermes uses first for its provider. */
  primary?: boolean
  /** The model provider this key belongs to, as Hermes names it. */
  provider?: string
  /** Where a key is made. */
  url?: string
}
export type EnvironmentIndex = { revision: string; fields: EnvironmentField[]; shared: boolean }
export type EnvEdit = { key: string; revision: string } & (
  { action: 'save'; value: string } | { action: 'remove'; confirm: string }
)
export type ChannelField = {
  key: string
  label: string
  description: string
  present: boolean
  password: boolean
  advanced: boolean
  required: boolean
  locked: boolean
}
export type Channel = {
  id: string
  name: string
  description: string
  state: string
  enabled: boolean
  configured: boolean
  fields: ChannelField[]
  shared: boolean
  managed: boolean
  /** The app's own setup guide on the web. */
  guide?: string
}
export type ChannelCatalog = {
  remote?: boolean
  revision: string
  items: Channel[]
  optional: { name: string; title: string; summary: string; blocked: boolean; disclosure?: string; reason?: string; command?: string }[]
  applied?: boolean
  /** Why the running gateway couldn't apply the change itself. */
  restartDetail?: string
  needsCredentials?: boolean
}
export type ChannelEdit = {
  install?: boolean
  id: string
  revision: string
  enabled?: boolean
  changes: Record<string, string>
  remove: string[]
  confirm: string
}
export const series = [
  'fallback_providers',
  'delegation.fallback_providers',
  'moa.presets.default.reference_models',
  'gateway.profile_routes',
] as const
export type SeriesKey = (typeof series)[number]
export type AdvancedEntry = Record<string, string | boolean>
export type AdvancedData = {
  revision: string
  managed: boolean
  present: boolean
  variable?: string
  shared?: boolean
  legacy?: boolean
  entries?: { values: AdvancedEntry; extended: boolean }[]
  inherited?: boolean
}
export type AdvancedEdit = { revision: string; confirm: string } & (
  | { action: 'replace'; value: string }
  | { action: 'reset' }
  | { action: 'list'; entries: (number | AdvancedEntry)[]; inherit?: boolean }
)
export type UsageMetrics = {
  sessions: number
  calls: number
  input: number
  output: number
  cached: number
  reasoning: number
  estimate: number
  actual: number
}
type RankedCount = { name: string; count: number }
export type UsageReport = {
  days: number
  total: UsageMetrics
  daily: (UsageMetrics & { day: string })[]
  models: (UsageMetrics & { name: string })[]
  tasks: (UsageMetrics & { name: string })[]
  skills: RankedCount[]
  tools: RankedCount[]
}
export type PairingAccess = {
  id: string
  user: string
  name: string
  platform: string
  pending: boolean
  actionable: boolean
  at?: number
  age?: number
}
export type PairingIndex = { locked: boolean; items: PairingAccess[] }
export type Webhook = {
  name: string
  url: string
  description: string
  signed: boolean
  signature: string
  enabled: boolean
  deliver: string
  direct?: boolean
  destination?:string
  skills?:string[]
  events: string[]
}
export type WebhookList = { immediate?: boolean; /** Saved, but the receiver waits for a restart. */ restart?: boolean; revision: string; enabled: boolean; locked: boolean; items: Webhook[] }
export type WebhookEdit = { name: string; revision: string; confirm: string } & (
  | { action: 'enable' | 'disable' | 'remove' | 'receiver' }
  | { action: 'create'; activate?: boolean; description?: string; direct?: boolean; secret: string; signature: string; prompt: string; events: string[]; deliver?:string; destination?:string; skills?:string[] }
)
export type AgentOps = import('./tasks').TaskOps & {
  agentUsage: [Scope & { days: number }, UsageReport]
  agentLogs: [
    Scope & { file: string; level: string; component: string; limit: number },
    { files: string[]; components: string[]; lines: string[] },
  ]
  agentPairing: [
    Scope & { edit?: { id: string; confirm: string; action: 'approve' | 'revoke' } },
    PairingIndex,
  ]
  agentWebhooks: [Scope & { edit?: WebhookEdit }, WebhookList]
  agentAdvanced: [Scope & { key: string; edit?: AdvancedEdit }, AdvancedData]
  agentKeys: [Scope & { edit?: EnvEdit }, EnvironmentIndex]
  agentDelivery: [Scope & { platform: string; recipient: string; revision: string; ticket?: string }, { message: string; ticket?: string }]
  agentChannels: [Scope & { edit?: ChannelEdit }, ChannelCatalog]
  agentConfig: [Scope, AgentConfig]
  agentUpdate: [Scope & { revision: string; changes: Record<string, SettingValue> }, AgentConfig]
  agentMemory: [Scope & { edit?: MemoryChange }, MemoryBook]
  agentCommands: [Scope, CommandInfo[]]
  agentRun: [Scope & { line: string; confirmed?: boolean }, CommandResult]
  agentChatCards: [Scope, import('./kanbanCards').ChatCard[]]
  agentTask: [Scope & { board: string; id: string; change?: TaskChange }, TaskDetail]
  agentCardEstimate: [Scope & { board: string; id: string; revision: string }, CardEstimate]
  agentCardEvidence: [Scope & { board: string; id: string; file: number }, { name: string; data: string }]
  agentBoard: [
    Scope & {
      board?: string
      newBoard?: { slug: string; name: string }
      create?: BoardCreate
      manage?: BoardEdit
      archived?: boolean
      offset?: number
      /** Also read what a new card can choose. */
      choices?: boolean
    },
    BoardInfo & { savedAt?: number },
  ]
}

export const pages = [
  [
    'settings',
    'Agent settings',
    'Configuration, personality, reasoning effort, context window, and all Hermes options',
  ],
  ['profile', 'Profile & instructions', 'Bot name, avatar, description, SOUL.md, and custom instructions'],
  [
    'model',
    'Models & providers',
    'Provider accounts, API keys, fallback models, reasoning, mixture of agents',
  ],
  ['memory', 'Memory', 'Bot notes, user profile, learning history, and memory providers'],
  ['projects', 'Projects', 'Workspaces, folders, and project chats'],
  ['board', 'Kanban', 'Boards, tasks, assignments, status, and comments'],
  ['session', 'Conversation', 'Context breakdown, tokens, working folder, compression, and checkpoints'],
  ['inbox', 'Inbox', 'Scheduled job results, unread deliveries, and routines'],
  ['activity', 'Activity', 'Subagents, processes, and delegated work'],
  ['slash', 'Chat commands', 'Slash commands, skills, shortcuts, and plugin commands for a conversation'],
  [
    'keys',
    'Keys & environment',
    'Credentials, API keys, tool integrations, and variables in the profile environment',
  ],
  ['extensions', 'Extensions', 'Plugins, MCP servers, connectors, skills, and tools'],
  ['channels', 'Channels', 'Messaging platforms, pairing, webhooks, and gateway setup'],
  ['system', 'System', 'Status, usage analytics, diagnostic checks, logs, backups, and Hermes version'],
  [
    'setup',
    'Interactive setup',
    'Sign in, configure providers, channels and integrations, or open the full Hermes terminal',
  ],
  ['console', 'Hermes Console', 'Search and run commands from the installed Hermes console'],
] as const
// This set accepts no arguments. Mutations use dedicated actions or the Hermes interactive client.
export type PluginOption = {
  key: string
  type: 'boolean' | 'number' | 'string' | 'enum' | 'secret' | 'json'
  label: string
  description: string
  required: boolean
  value?: string | boolean | number
  choices?: string[]
  env?: string
  present?: boolean
  hidden?: boolean
}
export type PluginView = {
  name: string
  description: string
  key: string
  enabled: boolean
  available: boolean
  source: string
  fields: PluginOption[]
  tools: string[]
  updateAvailable: boolean
  version: string
  revision: string
}
export type PluginChange = (
  { action: 'toggle'; enable: boolean; force?: boolean } | { action: 'settings'; values: Record<string, string | boolean> }
) & { revision: string }
export type McpFilter={mode:'include'|'exclude';names:string[]}
export type McpPair={key:string;value:string}
export type McpAction = { name: string } & (
  | { action: 'add'; preset: string }
  | { action: 'tiles' }
  | { action: 'url'; url: string; oauth: boolean; token?: string; filter?:McpFilter;headers?:McpPair[];clientId?:string;scope?:string }
  | { action:'command';command:string;args:string[];filter?:McpFilter;confirm:string;env?:McpPair[];cwd?:string }
  | { action: 'remove'; confirm: string }
  | { action: 'key'; value: string }
  | { action: 'test' }
)
export const controlActions = [
  'goal.edit',
  'goal.pause',
  'goal.resume',
  'goal.clear',
  'goal.unwait',
  'loop.pause',
  'loop.resume',
  'loop.stop',
  'heartbeat.pause',
  'heartbeat.resume',
  'heartbeat.clear',
  'subgoal.add',
  'subgoal.remove',
  'subgoal.clear',
] as const
export type ControlAction = (typeof controlActions)[number]
export const chatPrompts = ['plan', 'learn', 'init'] as const
export const chatReports = [
  'help',
  'version',
  'context',
  'status',
  'whoami',
  'usage',
  'insights',
  'diff',
  'profile',
  'platforms',
  'toolsets',
  'billing',
  'suggestions',
  'bundles',
  'skills',
] as const
export type AgentPage = (typeof pages)[number][0]
// The recovery directory retains the installed Hermes names. Online search and
// navigation use the same titles, while still matching the older names.
export const settingsPageLabels: Partial<Record<AgentPage, string>> = {
  settings: 'Advanced settings',
  session: 'Context & tokens',
  extensions: 'Apps & extensions',
  channels: 'Channels & pairing',
  system: 'System & setup',
}
export const offlinePages = new Set<AgentPage>([
  'settings',
  'model',
  'memory',
  'board',
  'keys',
  'channels',
  'system',
  'setup',
  'console',
])
export type AgentRoute = { page: AgentPage; query?: string; commandDraft?: string }
export type AgentNavigate = (page: AgentPage, query?: string) => void
export const modelLinks=[
  ['model','helpers',modelAreas.helpers,'Choose auxiliary models for vision, summaries and other tasks'],
  ['model','mixture',modelAreas.mixture,'Manage presets, reference models and aggregators'],
  ['model','fallbacks',modelAreas.fallbacks,'Try backup models in order and review older settings'],
  ['model','delegation',modelAreas.delegation,'Choose the model, fallback policy and limits for delegated work'],
  ['model','routing',modelAreas.routing,'Delegate to models and Bot profiles, or apply a saved preset'],
] as const
export const agentLinks: readonly (readonly [AgentPage, string, string, string])[] = [
  ['model','provider-accounts','Provider accounts','Review sign-ins and usage, auto-switch accounts, rotate keys and remove manual credentials'],
  ['model','custom-endpoints','Custom endpoints','Add a provider URL, discover models and edit context length or model routing'],
  ['system','maintenance','Gateway maintenance','Restart gateway, run Doctor, update Hermes and check operation receipts'],
  ['system','gateway-usage','Gateway usage history','Compare daily tokens, sessions, models and skills across the gateway'],
  ['system','safety','Tool rules','Allow, ask or deny tools, commands on this Mac, suggested jobs, shared chat approvals and group chat search'],
  ['system', 'logs', 'Logs', 'Agent logs, support report, gateway events, warnings, errors, and components'],
  ['system', 'usage', 'Usage analytics', 'Costs, token history, daily activity, skills, and tools'],
  ['channels', 'pairing', 'Direct message pairing', 'Approve or revoke access for messaging accounts'],
  ['channels', 'webhooks', 'Webhooks', 'Incoming events, signing secrets, and subscriptions'],
  [
    'channels',
    'field/gateway.profile_routes',
    'Messaging routes',
    'Select the receiving profile by channel, chat, or user',
  ],
  [
    'channels',
    'catalog',
    'Messaging platforms',
    'Connect Telegram, WhatsApp, Discord, Slack, and other messaging services',
  ],
  ...modelLinks,
  ['model', 'field/fallback_providers', 'Fallback providers', 'Choose and order backup models'],
  [
    'model',
    'field/delegation.fallback_providers',
    'Delegation fallbacks',
    'Select a fallback policy for subagents',
  ],
  [
    'model',
    'field/moa.presets.default.reference_models',
    'Reference models',
    'Default mixture of agents preset',
  ],
  ['extensions','shopping','Shopping & payments','Stripe Link, Shop Pay, saved payment cards and shipping addresses'],
  ['settings','#browser','Browser Use Cloud','Cloud browser key, all Bots or each Bot, browser profile and network'],
  ['extensions','hq-updates','HQ add-on updates','Review HQ push and browser plugin versions'],
  ['extensions','updates','Plugin updates','Check installed plugins, review versions, remove or update automatically'],
  ['extensions','pages','Plugin pages','Open installed dashboards, rescan and check GBrain'],
  ['extensions','health','Connector health','Sign-in problems, connection failures and tool counts across Bots'],
  ['extensions', 'mcp', 'Manage MCP servers', 'Add a server, test tools, view masked configuration and live logs, or configure authentication'],
  ['memory', 'learning', 'Learning history', 'Review improvements and recent activity'],
  ['setup', 'help', 'Full CLI reference', 'Search installed Hermes command-line help'],
  ...wizards
    .filter(([id]) => id !== 'resume')
    .map(([id, label, detail]) => ['setup', id, label, detail] as const),
]
export function agentResults(query: string, local = false) {
  if (!words(query)) return []
  return agentLinks.filter(
    ([page, id, name, detail]) =>
      (!local || (offlinePages.has(page) && !isSetupArea(id) && !['mcp', 'mcp-login', 'learning'].includes(id))) &&
      matchWords(name + ' ' + id + ' ' + detail, query),
  )
}
export const categories = [
  [
    'models',
    'Models & reasoning',
    'Default model, reasoning effort, context window, and fallbacks',
    'model model_context_length agent.reasoning_effort agent.service_tier fallback fallback_providers model_catalog models_dev bedrock openrouter vertex nous',
  ],
  [
    'behavior',
    'Agent behavior',
    'Personality, turn limits, retries, and chat behavior',
    'agent display.personality display.show_reasoning display.busy_input_mode display.prompt_suggestions timezone human_delay loops tool_loop_guardrails goals streaming',
  ],
  [
    'memory',
    'Memory & context',
    'Memory provider, storage limits, compression, and caching',
    'memory compression context prompt_caching',
  ],
  ['delegation', 'Delegation', 'Subagents, routing, and mixture of agents', 'delegation moa'],
  [
    'auxiliary',
    'Auxiliary models',
    'Models for vision, summaries, voice, and other tasks',
    'auxiliary vision',
  ],
  [
    'workspace',
    'Workspace & terminal',
    'Working folder, execution environment, projects, and files',
    'terminal worktrees desktop.repo_scan code_execution attachments context_file_max_chars context_file_read_timeout file_read_max_chars prefill_messages_file lsp',
  ],
  [
    'safety',
    'Safety & privacy',
    'Approvals, checkpoints, secrets, and network access',
    'security privacy approvals checkpoints command_allowlist hooks_auto_accept secrets vault auth proxy network',
  ],
  [
    'browser',
    'Web & computer',
    'Browser profiles, search, and computer control',
    'browser computer_use web x_search bot_desktop',
  ],
  [
    'voice',
    'Voice & speech',
    'Voice conversations, dictation, synthesis, and wake words',
    'stt voice tts wake_word',
  ],
  [
    'tools',
    'Tools & extensions',
    'Skills, plugins, tool output, and MCP discovery',
    'toolsets tools skills tool_output plugins mcp mcp_discovery_timeout mcp_single_query_discovery_timeout curator',
  ],
  [
    'channels',
    'Gateway & channels',
    'Bots, groups, messaging platforms, and media delivery',
    'gateway bot_mode hosted_rooms telegram slack mattermost matrix discord',
  ],
  ['routines', 'Routines & tasks', 'Cron jobs and Kanban dispatch', 'cron kanban'],
  [
    'sessions',
    'Conversations & storage',
    'Session limits, history, and database settings',
    'session sessions max_concurrent_sessions max_live_sessions database',
  ],
  [
    'appearance',
    'Display & input',
    'Appearance and input preferences for native Hermes clients',
    'display desktop paste_collapse_threshold paste_collapse_threshold_fallback paste_collapse_char_threshold',
  ],
  [
    'system',
    'System & diagnostics',
    'Logging, monitoring, web access, and updates',
    'logging updates monitoring doctor telemetry dashboard webapp runtime local_runtime onboarding',
  ],
  ['other', 'Other settings', 'Additional fields in the installed version', ''],
] as const
export type Category = (typeof categories)[number][0]
const groupByKey = new Map<string, Category>()
for (const [id, , , list] of categories)
  for (const part of list.split(' ')) if (part) groupByKey.set(part, id)
export function categoryOf(key: string): Category {
  if (key.startsWith('desktop.repo_scan_')) return 'workspace'
  return groupByKey.get(key) ?? groupByKey.get(key.split('.')[0]) ?? 'other'
}
export function words(text: string) {
  return searchText(text)
    .replaceAll(/[._-]+/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
}
export function matchWords(text: string, query: string) {
  const hay = words(text)
  return words(query)
    .split(' ')
    .every((term) => hay.includes(term))
}
const names: Record<string, string> = {
  'monitoring.gateway_health_export.resource_attributes.service.name': 'Service name',
  'monitoring.gateway_health_export.resource_attributes.deployment.environment.name':
    'Deployment environment',
  model: 'Default model',
  model_context_length: 'Context window',
  'agent.service_tier': 'Fast Mode',
  'display.personality': 'Personality',
  'display.show_reasoning': 'Reasoning blocks',
  timezone: 'Time zone',
  command_allowlist: 'Command allowlist',
  'browser.cdp_url': 'Browser debug address',
  'browser.use_real_profile': 'Use my real browser profile',
  'browser.allow_private_urls': 'Browser opens private addresses',
  'browser.auto_local_for_private_urls': 'Use the local browser for private addresses',
  'compression.codex_gpt55_autoraise': 'Compress later for ChatGPT sign-in',
  'auxiliary.compression.timeout': 'Compression model timeout',
  'sessions.auto_archive': 'Auto-archive stale chats',
  'sessions.auto_archive_days': 'Archive after (days)',
  'agent.max_turns': 'Maximum turns',
  'agent.reasoning_effort': 'Reasoning effort',
  'agent.clarify_timeout': 'Clarification timeout',
  'agent.image_input_mode': 'Image attachments',
  'agent.api_max_retries': 'Maximum API retries',
  'agent.tool_use_enforcement': 'Make models use tools',
  toolsets: 'Tool groups Bots can use',
  'desktop.repo_scan_enabled': 'Discover local repositories',
  'desktop.repo_scan_roots': 'Folders to scan for repositories',
  'desktop.repo_scan_exclude_paths': 'Excluded repository paths',
  'code_execution.mode': 'Code execution mode',
  'terminal.backend': 'Terminal backend',
  'terminal.singularity_image': 'Singularity image',
  'terminal.persistent_shell': 'Persistent shell',
  'terminal.env_passthrough': 'Environment variables for commands',
  'terminal.timeout': 'Command timeout',
  file_read_max_chars: 'Maximum characters per file read',
  'tool_output.max_bytes': 'Maximum output bytes',
  'tool_output.max_lines': 'Maximum output lines',
  'tool_output.max_line_length': 'Maximum output line length',
  'approvals.timeout': 'Approval timeout',
  'approvals.mcp_reload_confirm': 'Confirm MCP reload',
  'security.allow_private_urls': 'Allow private network URLs',
  'checkpoints.enabled': 'Enable checkpoints',
  'checkpoints.retention_days': 'Days to keep checkpoints',
  'checkpoints.max_snapshots': 'Maximum snapshots',
  'compression.enabled': 'Compress long conversations',
  'compression.protect_last_n': 'Recent messages to keep',
  'context.engine': 'Context engine',
  'memory.memory_enabled': 'Remember Bot notes',
  'memory.user_profile_enabled': 'Remember user details',
  'memory.memory_char_limit': 'Bot memory character limit',
  'memory.user_char_limit': 'User profile character limit',
  'memory.provider': 'Memory provider',
  'approvals.mode': 'Approval mode',
  'approvals.shared_chat_always': 'Allow “Always” in shared chats',
  'cron.proactive': 'Suggest scheduled jobs',
  'privacy.private_account_usage': 'Show account usage only in private chats',
  'terminal.cwd': 'Working folder',
  'compression.threshold': 'Compression threshold',
  'compression.target_ratio': 'Target ratio',
  ...speechLabels,
  'voice.voice_chat_mode': 'Voice chat mode',
  'security.redact_secrets': 'Redact secrets',
  'display.busy_input_mode': 'Messages while busy',
  'display.prompt_suggestions': 'Make message suggestions',
  ...settingNames,
}
export const knownFields = Object.keys(names).map(key => ({ key, description: '' }))
export function pretty(value: string) {
  return value
    .replaceAll('_', ' ')
    .replaceAll(/\b(mcp|api|cpu|url|id|ssh|tts|stt|ui|cli|llm|tls|sql|lsp|http|dns|oauth|sdk|gpu)\b/gi, (w) =>
      w.toUpperCase(),
    )
    .replace(/^./, (s) => s.toUpperCase())
}
export function fieldLabel(key: string) {
  if (Object.hasOwn(names, key)) return names[key]
  const leaf = key.split('.').at(-1)!
  return pretty(leaf)
}
export function activeTerminalSetting(key: string, backend: SettingValue | undefined) {
  const image = /^terminal\.(docker|singularity|modal|daytona|vercel)_image$/.exec(key)
  if (!image) return true
  const name = backend === 'managed_modal' ? 'modal' : backend === 'vercel_sandbox' ? 'vercel' : backend
  return name === image[1]
}

export function matchField(f: AgentField, query: string) {
  return matchWords([f.key, fieldLabel(f.key), f.description].join(' '), query)
}
export function displayValue(value: SettingValue | undefined) {
  if (value === null || value === undefined) return 'Automatic'
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  if (Array.isArray(value)) return value.length ? JSON.stringify(value) : 'Empty list'
  return value === '' ? 'Default' : String(value)
}
export type SettingDraft = { value: SettingValue; error?: string; raw?: string }
export function parseSetting(f: AgentField, text: string): SettingDraft {
  if (f.kind === 'number') {
    const n = Number(text)
    if(f.key==='sessions.auto_archive_days'&&(!Number.isSafeInteger(n)||n<1))
      return {value:null,raw:text,error:'Enter at least one whole day.'}
    const recording = recordingProblem(f.key, text)
    if (recording) return { value: null, raw: text, error: recording }
    if (!text.trim() && f.original === null) return { value: null, raw: '' }
    if (!text.trim() || !Number.isFinite(n) || (f.whole && !Number.isSafeInteger(n)))
      return { value: null, raw: text, error: f.whole ? 'Enter a whole number.' : 'Enter a number.' }
    return { value: n, raw: text }
  }
  if (f.kind === 'list') {
    try {
      const items: unknown = JSON.parse(text)
      if (
        Array.isArray(items) &&
        items.every((i) =>
          typeof i === 'number' ? Number.isFinite(i) : typeof i === 'string' || typeof i === 'boolean',
        )
      )
        return { value: items, raw: text }
    } catch {
      /* keep the text intact during edits */
    }
    return { value: null, raw: text, error: 'Use a JSON array of strings, numbers, or switches.' }
  }
  return { value: !text && f.original === null ? null : text }
}
