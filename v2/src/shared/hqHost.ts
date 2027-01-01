import type { AssistanceChange, HQAssistance } from './hqAssistance'

/** What a window may ask of the Bots HQ runs on this computer. Keys only travel inward. */

/** Which program answers for a Bot. A saved custom address is `custom-` and eight hex digits. */
export type HQProviderID =
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'ollama'
  | 'lmstudio'
  | 'codex'
  | 'claude-code'
  | `custom-${string}`

/** `ask` reads its own folder and asks for the rest. `folder` also works inside it. `full` includes unrestricted commands. Auto-approval is separate. */
export type HQAccess = 'ask' | 'folder' | 'full'
export const hqAccess: readonly HQAccess[] = ['ask', 'folder', 'full']

export type HQProvider = {
  id: HQProviderID
  name: string
  kind: 'key' | 'local' | 'app' | 'custom'
  /** `signedOut` and `missing` are for apps. `off` is a key or address nobody saved. `noModel` runs but has nothing to answer with. */
  state: 'ready' | 'off' | 'noModel' | 'missing' | 'signedOut' | 'unsupported' | 'offline'
  /** An address the person may see. Never carries a key. */
  address?: string
  /** The last four characters of a saved key. */
  hint?: string
  version?: string
  /** One plain sentence on what to do next. */
  detail?: string
}
export type HQModel = {
  id: string
  name: string
  efforts?: string[]
  images?: boolean
  /** False when the model can chat but cannot use tools. */
  tools?: boolean
  context?: number
  isDefault?: boolean
}
export type HQModelChoice = { provider: HQProviderID; model: string; effort?: string }
export type HQBot = {
  id: string
  name: string
  instructions: string
  access: HQAccess
  /** Explicit opt-in, valid for this Bot with Full access only. */
  autoApprove?: boolean
  folder: string
  model?: HQModelChoice
  /** Goes up on every save. A stale save is refused. */
  revision: number
}
/**
 * HQ's own projects have no folder. Lists compare chats by folder, so each project gets a made-up one inside the app. It is
 * never shown, opened or sent.
 */
const projectFolder = /^\/hq-projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i
export const hqProjectFolder = (id: string) => '/hq-projects/' + id
/** The project a made-up folder stands for, or nothing for a real one. */
export const hqProjectID = (path?: string | null) => projectFolder.exec(path ?? '')?.[1]
/** Text a person and a Bot can both change. `revision` is a digest of `text`; a stale save is refused. */
export type HQNotes = { text: string; revision: string; limit: number }

/** A file of a chat: what its Bot made or named, and what the person sent. `id` says which one, and nothing about where it is. */
export type HQChatFile = {
  id: string
  sessionKey: string
  agentId: string
  /** The row where it was last made, named or sent. */
  messageId: string
  name: string
  mime: string
  size: number
  at: number
  kind: 'made' | 'named' | 'sent'
  picture: boolean
  /** `tooLarge` is over 20 MiB. */
  state: 'ok' | 'missing' | 'tooLarge'
  /** How the Bot's text calls it, word for word, so that those words can open it. */
  written: string[]
  /** Only for windows on this Mac. */
  path?: string
}
/** A skill as one Bot has it, for a phone. */
export type HQChatSkill = {
  name: string
  description: string
  on: boolean
  /** On for every Bot, also those made later. */
  everyone: boolean
  scripts: boolean
  revision: string
  problem?: string
}

/** Which Bots may use a skill. `all` includes Bots made later. */
export type HQSkillBots = 'all' | string[]
export type HQSkill = {
  /** The folder's name: lower-case letters, digits and single hyphens. */
  name: string
  description: string
  bots: HQSkillBots
  folder: string
  /** Files beside `SKILL.md`. */
  files: number
  /** True when it brings a program a Bot could be told to run. */
  scripts: boolean
  /** A digest of `SKILL.md`. */
  revision: string
  /** One plain sentence when it cannot be used, such as a missing description. */
  problem?: string
}
/** A skill found on this computer that HQ could copy. */
export type HQFoundSkill = {
  /** Names it for `addSkills`. Windows never send a path. */
  ticket: string
  name: string
  description: string
  from: 'Claude Code' | 'Codex' | 'Hermes' | 'Agents' | 'Folder'
  files: number
  scripts: boolean
  /** A skill with this name is already in HQ. */
  taken: boolean
  problem?: string
}
export type HQHostStatus = {
  /** The saved gateway record, once HQ runs Bots here. */
  gateway?: string
  /** Bot data remains here after disconnecting, or after saving a key before setup. */
  canErase?: boolean
  bots: number
  /** False when this computer cannot keep keys safely. */
  storage: boolean
  providers: HQProvider[]
}

/** An iPhone or iPad the person let in. Never carries its token or key. */
export type HQPhone = {
  id: string
  /** What the person calls it. Starts as “iPhone” or “iPad”. */
  name: string
  kind: 'iPhone' | 'iPad'
  added: number
  seen?: number
  /** Connected right now. */
  here: boolean
  /** May write to Bots with Full access. The person allows it in a dialog of the system's. */
  full: boolean
}
export type HQPhones = {
  remote?: 'off' | 'waiting' | 'online'
  /** False where phones aren't supported yet. The page is not shown. */
  supported: boolean
  on: boolean
  /** One plain sentence when it should be on and isn't, such as another app using the same number. */
  problem?: string
  /** What phones call this Mac. */
  mac: string
  /** Where a phone can reach it, best first. */
  addresses: { address: string; kind: 'name' | 'home' | 'tailscale' }[]
  phones: HQPhone[]
}
/** A code for one phone. It stops working when the sheet closes. */
export type HQPhoneCode = {
  id: string
  /** What the QR code holds, and what Copy Code copies. */
  code: string
  expires: number
}
/** `asking`: the system's dialog is open. `used`: another phone tried the same code, so it is cancelled. */
export type HQPhoneCodeState = { id: string; state: 'waiting' | 'asking' | 'added' | 'refused' | 'expired' | 'used'; phone?: HQPhone }

export type HQStartupStatus = {
  running: boolean
  background: boolean
  login: 'off' | 'on' | 'blocked' | 'unavailable' | 'unknown'
}

export type InstalledAgentStatus = {
  name: string
  argument: '' | 'acp' | '--acp'
  available: boolean
  revision: string
}

export type HQHostRequest =
  | { action: 'installedAgent'; profile: string }
  | { action: 'setInstalledAgent'; profile: string; revision: string; argument: InstalledAgentStatus['argument'] | null }
  | { action: 'directStatus'; agentId: string }
  | ({ action: 'directChange' } & import('./hqDirect').DirectChange)
  | { action: 'mcp'; query: import('./hqMcp').HQMcpRequest }
  | { action: 'channelStatus' }
  | { action: 'channelChange'; change: import('./hqChannels').ChannelChange }
  | import('./hqWorkflows').WorkflowRequest
  | import('./hqTeam').HQTeamRequest
  /** Desktop only. Neither a path nor a confirmation can come from the window. */
  | { action: 'erase'; folders: boolean; skills: boolean }
  | { action: 'backupBots' | 'restoreBots'; password: string; profile?: string }
  | { action: 'startup' }
  | { action: 'startAtLogin'; on: boolean }
  /** Only the desktop may set prices or change a spending limit. */
  | { action: 'saveSpending'; revision: number; change: import('./hqSpending').HQSpendingChange }
  | { action: 'phones' }
  /** Off closes every connection and keeps the list. */
  | { action: 'phonesOn'; on: boolean }
  | { action: 'remoteAccess'; on: boolean }
  /** Turns phones on if they are off, and cancels the code before. */
  | { action: 'addPhone' }
  /** The sheet asks once a second. */
  | { action: 'phoneCode'; id: string }
  | { action: 'cancelPhoneCode'; id: string }
  | { action: 'renamePhone'; id: string; name: string }
  | { action: 'phoneFull'; id: string; full: boolean }
  | { action: 'removePhone'; id: string }
  | { action: 'status'; refresh?: boolean }
  | { action: 'models'; provider: HQProviderID; refresh?: boolean }
  /** Saves a key or address after a free check. Never sends a prompt. */
  | { action: 'connect'; provider: HQProviderID | 'custom'; key?: string; address?: string; name?: string }
  | { action: 'disconnect'; provider: HQProviderID }
  /** Turns HQ's own Bots on, with a first Bot if there is none, and opens their window. */
  | { action: 'start'; bot?: HQBotDraft; hermes?: import('./hermesImport').HermesSelection }
  | { action: 'chooseHermes' }
  | { action: 'reviewHermes'; ticket: string; history: boolean }
  | { action: 'createBot'; bot: HQBotDraft; hermes?: import('./hermesImport').HermesSelection }
  | { action: 'fallbacks'; profile: string }
  | { action: 'saveFallbacks'; profile: string; change: import('./hqFallbacks').FallbackChange }
  | { action: 'bot'; profile: string }
  | {
      action: 'saveBot'
      profile: string
      revision: number
      change: Partial<Pick<HQBot, 'name' | 'instructions' | 'access' | 'autoApprove' | 'folder' | 'model'>>
    }
  | { action: 'deleteBot'; profile: string; files?: boolean }
  /** Opens the system's folder dialog. Only a folder chosen there may be saved. */
  | { action: 'chooseFolder' }
  /** What one Bot remembers. */
  | { action: 'notes'; profile: string }
  | { action: 'saveNotes'; profile: string; revision: string; text: string }
  /** What every Bot knows about the person. Only the person writes it. */
  | { action: 'about' }
  | { action: 'saveAbout'; revision: string; text: string }
  | { action: 'assistance'; profile: string }
  | ({ action: 'changeAssistance'; profile: string; revision: string } & AssistanceChange)
  | { action: 'skills' }
  /** One skill with its instructions. */
  | { action: 'skill'; name: string }
  | { action: 'createSkill'; name: string; description: string; instructions: string; bots: HQSkillBots }
  | { action: 'saveSkill'; name: string; revision: string; description: string; instructions: string }
  | { action: 'skillBots'; name: string; bots: HQSkillBots }
  /** Moves the skill's folder to the Trash. */
  | { action: 'deleteSkill'; name: string; revision: string }
  /** Looks where Claude Code, Codex and Hermes keep skills. Reads `SKILL.md` files only. */
  | { action: 'findSkills' }
  /** Opens the folder dialog and lists the skills inside the chosen folder. */
  | { action: 'chooseSkills' }
  /** Copies found skills into HQ. The originals stay as they are. */
  | { action: 'addSkills'; tickets: string[]; bots: HQSkillBots }
  /** Shows the skill's folder in Finder or File Explorer. */
  | { action: 'showSkill'; name: string }
export type HQBotDraft = {
  name: string
  model: HQModelChoice
  instructions?: string
  access?: HQAccess
  autoApprove?: boolean
  folder?: string
}
export type HQHostReply = {
  installedAgent?: InstalledAgentStatus
  direct?: import('./hqDirect').DirectStatus
  mcp?: import('./hqMcp').HQMcpStatus
  channels?: import('./hqChannels').ChannelReply
  fallbacks?: import('./hqFallbacks').FallbackSettings
  workflows?: import('./hqWorkflows').WorkflowReply
  hermesProfiles?: import('./hermesImport').HermesProfiles
  hermesReview?: import('./hermesImport').HermesReview
  team?: import('./hqTeam').HQTeam
  erased?: boolean
  backup?: { bots: number; chats: number; files: number; skipped: number; externalFolders: number; schedules: number }
  startup?: HQStartupStatus
  phones?: HQPhones
  phoneCode?: HQPhoneCode
  phoneCodeState?: HQPhoneCodeState
  status?: HQHostStatus
  models?: HQModel[]
  bot?: HQBot
  profile?: string
  gateway?: string
  folder?: string
  provider?: HQProviderID
  notes?: HQNotes
  assistance?: HQAssistance
  skills?: HQSkill[]
  skill?: HQSkill & { instructions: string }
  found?: HQFoundSkill[]
  /** Skills that could not be copied, with a plain reason. */
  failed?: { name: string; reason: string }[]
}
export type HQHostOps = { hqHost: [HQHostRequest, HQHostReply] }

type HQTokens = { input: number; output: number; messages: number }
/** What `hq.usage.get` answers. `messages` are replies that came with a count, `models` and `bots` start with the most tokens. */
export type HQUsage = {
  /** Stored separately from the replies. Absent on an older computer. */
  spending?: import('./hqSpending').HQSpending
  days: number
  /** One for every day, the oldest first. */
  daily: ({ day: string } & HQTokens)[]
  /** `model` is `provider/model`. */
  models: ({ model: string; name: string } & HQTokens)[]
  bots: ({ agentId: string } & HQTokens)[]
  total: HQTokens & { chats: number }
}
