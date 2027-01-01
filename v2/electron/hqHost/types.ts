import type { HQAccess, HQModel, HQModelChoice, HQProvider, HQProviderID } from '../../src/shared/hqHost'

export type Fields = Record<string, unknown>
export type { HQAccess, HQModel, HQModelChoice, HQProvider, HQProviderID }

/** An error whose message a person may read. Anything else is logged by class and shown as a general failure. */
export class HostError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Fields,
  ) {
    super(message)
  }
}

// ---------------------------------------------------------------- Transcript

/** One saved row. HQ's transcript is the truth; an app's own session is only a cache of it. */
export type HostMessage = {
  id: string
  /** 1, 2, 3… within the chat. Never reused. */
  seq: number
  role: 'user' | 'assistant' | 'tool'
  at: number
  run: string
  text: string
  /** User rows: the reply that took this message up while it was working. */
  joined?: string
  /** User rows only. Kept here so edits and deletion remove the associated reports too. */
  teamWork?: { team: string; tasks: import('../../src/shared/hqTeam').HQAssignment[] }
  /** User rows: the reply read an older chat that holds text from web pages. */
  web?: true
  /** The same for text from a connected app. */
  apps?: true
  /** Assistant rows: what the model thought before this step, for the person only. No model, summary or search gets it. */
  thinking?: string
  /** Assistant rows: the calls this step made. */
  calls?: { id: string; name: string; input: unknown }[]
  /** Tool rows: which call this answers. */
  call?: { id: string; name: string; error?: boolean; ms?: number }
  files?: HostFile[]
  /** The provider's own blocks, replayed unchanged to the same provider and model only. */
  native?: { provider: HQProviderID; model: string; content: unknown }
  /** `by` is the `<provider>/<model>` that counted. */
  usage?: HostUsage & { by?: string }
  /** Why an assistant row ends early. */
  ended?: 'stopped' | 'failed' | 'interrupted'
}
export type HostFile = { name: string; mime: string; path: string; size: number; image: boolean; teamDigest?: string }
export type HostUsage = { input: number; output: number; cached?: number; reasoning?: number; cost?: number; context?: number }

// ------------------------------------------------------------------- Drivers

export type HostTool = {
  name: string
  description: string
  inputSchema: Fields
  /** `work` tools touch files, commands and pages. Apps that bring their own get only the `hq` ones. */
  group: 'work' | 'hq'
  /** Resolves with what the model reads. A refusal is a result, not an exception. */
  run(input: unknown, call: ToolCall): Promise<ToolResult>
}
export type ToolCall = { id: string; signal: AbortSignal; progress(text: string): void }
export type ToolResult = { text: string; error?: boolean; images?: { mime: string; data: string }[] }

/** What a driver shows the person before an action it runs itself. */
export type ApprovalAsk = {
  kind: 'command' | 'files' | 'tool' | 'access' | 'control'
  title: string
  /** Everything the decision covers. Shown in full, never shortened. */
  detail: string
  command?: string
  cwd?: string
  /** One fixed sentence on what is easy to miss. Windows translate it. */
  note?: string
  /**
   * What “Allow in this chat” would cover, exactly: `command:<cwd>\n<command>`, `file:<real path>`, `site:<host>` or
   * `tool:<name>`. Leave it out when the answer cannot be remembered. The guard keeps the answers.
   */
  remember?: string
  /** Cannot use a remembered chat answer. Control requests also bypass Bot auto-approval. */
  always?: true
  /** A transfer to another Bot always needs a fresh human decision for both Bots. */
  specialist?: string
}
/**
 * `deny` is a person's no. `expired` means nobody answered in time, and `stopped` that the reply ended or HQ became
 * read-only first. `wrote` means that the person wrote a message instead of answering, whatever it says. All four block
 * the action. Check for `once` and `session`, never for `deny`.
 */
export type ApprovalAnswer = 'once' | 'session' | 'deny' | 'expired' | 'stopped' | 'wrote'
/** Undefined when the person skipped it or the run stopped. After `wrote` their message follows. */
export type QuestionAnswer = Record<string, string[]> | 'expired' | 'wrote' | undefined
export type HostQuestion = {
  id: string
  header?: string
  question: string
  options?: { label: string; description?: string }[]
  multi?: boolean
}

/** What a run may do outside its own process. The host supplies it. */
export type RunGuard = {
  readonly access: HQAccess
  readonly autoApprove?: boolean
  /** Whether this chat holds text from a connected app. Opening a page could then carry some of it out. */
  apps?(): boolean
  /** A tool that brings in text from elsewhere runs. Helpers' tools come only this way. */
  saw?(tool: string): void
  approve(ask: ApprovalAsk, signal?: AbortSignal): Promise<ApprovalAnswer>
  question(questions: HostQuestion[], signal?: AbortSignal): Promise<QuestionAnswer>
}

export type DriverEvent =
  /** New visible text. Text after a tool call starts a new step. */
  | { type: 'text'; delta: string }
  /** The full text of the current step. Replaces what `text` built. */
  | { type: 'textSnapshot'; text: string }
  | { type: 'thinking'; delta: string }
  /** The model has these messages now. What follows was written with them in mind. */
  | { type: 'steered'; ids: string[] }
  | { type: 'toolStart'; id: string; name: string; input: unknown }
  | { type: 'toolProgress'; id: string; text: string }
  | { type: 'toolEnd'; id: string; ok: boolean; output: string; ms?: number }
  /** A finished assistant step, in the provider's own shape. */
  | { type: 'native'; content: unknown }
  | { type: 'usage'; usage: HostUsage }
  /** A token that reopens the app's own session. Emitted only once it can be resumed. */
  | { type: 'resume'; token: string }
  | { type: 'notice'; text: string }

export type DriverEnd =
  | { reason: 'done' }
  | { reason: 'stopped' }
  | { reason: 'failed'; error: DriverFailure }
export type DriverFailure = {
  code: 'signIn' | 'billing' | 'planLimit' | 'rateLimit' | 'offline' | 'provider' | 'badModel' | 'context' | 'refused' | 'missingApp' | 'unknown'
  /** One plain sentence, safe to show. Never holds a key or a raw response. */
  message: string
  /** True when no text or tool ran, so the same message may be sent again. */
  clean?: boolean
  /** Only an explicit, pre-stream HTTP rejection can send the message to another account. */
  fallback?: true
}

/** Where HQ keeps skills, and the folders of those one Bot may read. Nothing in `root` is ever written without a question. */
export type SkillPlaces = { root: string; folders: string[] }

export type RunInput = {
  /** Checked after admission and immediately before every fallback request, including summaries. */
  allowRequest?: () => boolean
  /** Do not spend a retry on a rejected model when a reviewed alternative is next. */
  hasFallback?: boolean
  /** A specialist works from supplied text, without built-in app tools or other agents. */
  textOnly?: boolean
  /** Direct APIs call this before every paid request, including retries. App drivers are metered per reply. */
  beginRequest?: (signal: AbortSignal) => Promise<(usage?: HostUsage | 'rejected') => void>
  run: string
  bot: string
  sid: string
  model: string
  effort?: string
  /** Who the Bot is and how it should behave. Already complete. */
  instructions: string
  /** Every earlier row, oldest first, without the new message. */
  history: HostMessage[]
  message: { text: string; files: HostFile[] }
  folder: string
  skills?: SkillPlaces
  tools: HostTool[]
  guard: RunGuard
  resume?: string
  /** What others wrote since that session last answered, as text. A new session gets `history` instead. */
  missed?: string
  signal: AbortSignal
  emit(event: DriverEvent): void
}
/** A message a person wrote while a reply was under way. */
export type AddedMessage = { id: string; text: string; files: HostFile[] }
export type DriverRun = {
  /** Settles exactly once. Never rejects. */
  done: Promise<DriverEnd>
  /**
   * Hands over a message at the next safe point. False when that can't be done now; the host offers it again or answers it
   * next. True is only a promise: a message counts as taken once a `steered` event names it.
   */
  steer?(message: AddedMessage): Promise<boolean>
}

/** One way to answer: an API, a local server, or an app on this computer. */
export interface Driver {
  readonly metersRequests?: boolean
  readonly id: HQProviderID
  status(refresh?: boolean): Promise<HQProvider>
  models(refresh?: boolean): Promise<HQModel[]>
  /** On this computer or the person's network, so its first word can take many minutes. */
  readonly near?: boolean
  /** Loads a model before a message, without a prompt, and says how much it really holds. Never rejects. */
  prepare?(model: string, signal: AbortSignal): Promise<HQModel | undefined>
  /** Aborting `input.signal` stops it. `done` settles once its processes are gone. */
  run(input: RunInput): DriverRun
  /** Puts away what earlier versions of HQ left in the app's own list of chats. Answers with the tokens it is done with. */
  tidy?(tokens: string[]): Promise<string[]>
  /** Lets go of an app session that a chat no longer needs. */
  release?(sid: string): void
  close(): Promise<void>
}

// ---------------------------------------------------------------------- Host

/** Where drivers come from. `electron/hqHost/providers.ts` implements it. */
export interface DriverRegistry {
  get(id: string): Driver | undefined
  /** Every provider, saved or not, for setup. Quick: local checks only. */
  list(refresh?: boolean): Promise<HQProvider[]>
  /** Models of every ready provider. One slow provider never holds up the rest. */
  models(refresh?: boolean): Promise<{ provider: HQProvider; models: HQModel[] }[]>
  close(): Promise<void>
}

/** Where text may come from. It stays with what a Bot saves and goes along to whoever reads that. */
export type Origin = { web?: boolean; apps?: boolean }
export type ToolContext = {
  /** Only a live, unscheduled reply. Ends on Stop, sleep or completion. */
  interactive?: { sessionId: string; name: string; signal: AbortSignal }
  bot: string
  sid: string
  run: string
  folder: string
  skills?: SkillPlaces
  guard: RunGuard
  /** Whether this chat holds text from web pages. */
  web?(): boolean
  /** This chat reads text that was saved in one that held such text, so from now on it holds some as well. */
  carry?(from: Origin): void
  /** The Bot's own notes. HQ keeps them; there is no file. */
  memory: { read(): string; write(text: string): void }
  /** What was said before this message in the Bot's own chats, and in no other Bot's. */
  chats?: {
    /** Messages that hold every word, newest first. */
    search(words: string[], limit: number): ChatPassage[]
    around(id: string, before: number, after: number): ChatPart | undefined
  }
}
export type ChatPassage = { id: string; at: number; chat: string; person: boolean; text: string }
/** Oldest first. `earlier` and `later` say whether the chat goes on. */
export type ChatPart = { before: ChatPassage[]; found: ChatPassage; after: ChatPassage[]; earlier: boolean; later: boolean }
export type ToolFactory = (context: ToolContext) => HostTool[]

/** Who is asking. Windows on this computer have every scope. */
export type Principal = {
  device?: string
  scopes: ReadonlySet<string>
  /** Set for a paired phone. The host then goes by `phoneMethods` and never by scopes alone. */
  phone?: HostPhone
}
export type HostPhone = {
  id: string
  /** Read on every use, as the person may rename it or change it while it is connected. */
  readonly name: string
  /** May write to Bots with Full access. */
  readonly full: boolean
}
/** Who answered a request, for the other screens. */
export type AnsweredBy = { kind: 'mac' | 'phone'; name: string }
export type HostListener = (event: string, payload: Fields) => void

/**
 * A smaller copy of a picture for a phone, with its longest side at most `edge`. Nothing when it isn't a picture or can't
 * be read. It must not hold up the main process.
 */
export type ShrinkPicture = (picture: { path: string; data?: undefined } | { path?: undefined; data: Buffer }, edge: number) =>
  Promise<{ data: Buffer; mime: string } | undefined>

export type HostDeps = {
  /** `<userData>/hq-host` */
  dir: string
  /** Where new Bots get their folder: `~/HQ/Bots`. */
  folders: string
  folderOnly?: boolean
  version: string
  drivers: DriverRegistry
  fallbackProviders?: import('./providers').HostProviders
  recipient?(choice: HQModelChoice): { label: string; address?: string; remote?: boolean }
  tools: ToolFactory
  notionGrant?(id: string): string | undefined
  notionRead?(id: string, guard: RunGuard): HostTool | undefined
  forgetBrowser?(bot: string, sid: string, sessionId: string): void
  /** What one Bot is told about its skills, read again for every message. */
  skills?: (bot: string) => Promise<{ text: string; places: SkillPlaces }>
  /** A Bot was copied. Part of the same save, so a failure leaves no copy. */
  copied?: (from: string, to: string) => void
  now?: () => number
  readOnly?: () => boolean
  /** Without it, phones get only pictures that are small already. */
  shrink?: ShrinkPicture
  /** Whether any reply is working. One that only waits for the person is not. */
  awake?: (working: boolean) => void
  /** Names, outcomes and timings only. Never text, paths or keys. */
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void
}

/** The part of `HQHost` that jobs need. */
export interface JobRunner {
  /** Starts a run in a chat of its own, or in the main chat. Resolves once it ends. */
  run(input: { bot: string; job: string; run: string; title: string; text: string; main: boolean; model?: string }): Promise<{
    ok: boolean
    sid: string
    summary: string
    error?: string
    /** A person ended it. */
    stopped?: boolean
  }>
  bot(id: string): boolean
  /** The chat of a run under way, and what it waits for from the person. */
  now?(run: string): { sid: string; waiting?: 'approval' | 'question' } | undefined
  emit(event: string, payload: Fields): void
}
