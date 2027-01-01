import { onThisComputer, macOrWindows } from './shared/computer'
import { openQuietly } from './quietPage'
import { highlightsRelease, launchHighlights } from './shared/whatsNew'
import { startPlace } from './shared/launchPlace'
import { PortraitHistory, portraitRetryDelays } from './shared/portraitHistory'
import { applyDismissals, questionDigests } from './shared/questionDismissals'
import { replyPictures } from './replyPictures'
import { artifactThumbs } from './artifactThumbs'
import { clearProjectsSwr, clearProjectsSwrMatching, gatewayScope } from './sessionReads'
import { noteTurn } from './turnMarks'
import {
  displayIdle,
  resumedInteraction,
  windowHidden,
  onVisibilityChange,
  offVisibilityChange,
} from './windowVisibility'
import { publicRows } from './shared/continuity'
import { groupMemoText, messageWords } from './shared/voiceMemo'
import { forgetMetadata, storageChanged } from './sessionMetadata'
import { headKey } from './hq/heads/head'
import { startViewing } from './viewing'
import { editDraft, markStream, presenceChanged } from './threadViews'
import { stepLine } from './liveLine'
import { mergeSentHistory, sentHistory } from './shared/sentHistory'
import { create } from 'zustand'
import type { LinkedSource, LinkedDestination } from './shared/linkedBots'
import { isViewer, type GatewayEntry } from './shared/utilityWindows'
import { flushSync } from 'react-dom'
import { handleIssue } from './shared/botHandle'
import { prepareTextDrafts, renamePreferences } from './shared/profileRename'
import {
  transcript,
  wholeChat,
  transcriptFilename,
  defaultTranscript,
  type TranscriptOptions,
} from './shared/transcript'
import { localMark, startReadSync } from './readSync'
import { splitLinks, uniqueLinks, withLinks } from './shared/draftLinks'
import { draftTitleKey, readDraftTitle } from './draftTitle'
import { forgetCardEdits, moveCardEdits } from './cardEdits'
import { chatTitle } from './shared/sessionReview'
import { referenceMime } from './shared/composerReferences'
import { replyRow, replyTarget, restoreQuote } from './shared/replyTo'
import {
  persistFiles,
  readRecent,
  restoreAttachments,
  takeReplySelection,
  waitingForFiles,
  watchContinuity,
} from './continuity'
import { trimHistory } from './historyBudget'
import { migrateControls } from './shared/syncedControls'
import { dropLiveChoices } from './shared/liveChoices'
import { startSync } from './sync'
import { startPresence } from './botPresence'
import { setNextTry, useNextTry } from './nextTry'
import { botViewSort } from './shared/botView'
import { gatewayBotFacts } from './shared/gatewayRoster'
import { nativeFavoriteGateway, quickReply, readQuickBoard, type QuickBoard } from './shared/quickActions'
import { accessMessage, approvalRequest, queueHoldWarning } from './shared/hermesCommands'
import { busyMode, typedSend, type BusyMode } from './shared/busyMode'
import { offerAuto } from './autoTip'
import { noteDraftUpload } from './draftUploads'
import { syncNames, type AdvancedPreferences, type SyncName, type SyncStatus } from './shared/sync'
import { watchDeliveries, markDelivery } from './deliveries'
import { readOnlyMessage } from './shared/readOnly'
import { linkOf, mainFor, noteSeen, returnNote, saveLink, setLink } from './sideThreads'
import { createdThread, replyRef, threadKey, type ThreadInfo } from './shared/threads'
import { lockedSession, useSessionChanges } from './sessionChanges'
import { memoRecovery } from './memoRecovery'
import { plainSending, sentRows } from './shared/hqSending'
import { moveQueue, mustQueue, pauseQueue, queueMessage, watchOutbox } from './outbox'
import { uiText } from './shared/localization'
import { errorWords } from './shared/errorWords'
import { presenceStarted } from './presenceAlerts'
import {
  alertsOn,
  categories,
  computerCall,
  changeMute,
  cleanMutes,
  CreditClaims,
  creditKey,
  eventNotice,
  isForeground,
  isMuted,
  quietable,
  type ClearNotices,
  type Notice,
  type NotificationPrefs,
} from './shared/notifications'
import { draftNotice, type ReadyDraft } from './shared/draftNotice'
import { insertReceipt, restoreQuestion, withToolExplanation } from './shared/questions'
import { ownAgain, ownTarget, slashTurn, turnBlocker, turnBoundary, type TurnAction } from './shared/sessionTurns'
import { rememberPages, usePages, closeTab, browserEvent, newTab, startPages, relinkBrowser } from './browser'
import { pageCommand } from './pageCommands'
import { clawWorkSection } from './shared/clawSections'
import { defaultPins, destinations, readPins, type Destination, type Workspace } from './workspace'
import {
  filterHistory,
  mergeDraftTabs,
  readWindowTabs,
  rememberWindowTab,
  type WindowTab,
  type WindowHistory,
} from './shared/windowTabs'
import type { GatewayTabSnapshot, GatewaySelection } from './shared/gatewayTabs'
import { rosterPrefs } from './shared/rosterView'
import { rosterPhoto } from './rosterPhoto'
import type { BotActivity, BotKind } from './shared/botView'
import {
  editGatewayTabs,
  receiveGatewayTabs,
  removeTabDestination,
  renameTabDestination,
  shareRosterView,
} from './windowTabSync'
import { defaultRail } from './shared/rail'
import { canOpenAgent, canOpenWork, canOpenPreference, clawLook, engineName, isHQ, isOpenClaw, isRemote } from './shared/availability'
import { needsReauth } from './shared/gateways'
import { appMethods, type GroupState } from './shared/appGroups'
import { rowReactions } from './shared/reactions'
import { assistantText, displayText, hiddenBody, hiddenMessage } from './shared/displayContent'
import { roomPause, roomPauseSignal } from './shared/rooms'
import { chatFileLimitMessage, draftLimitError, maxChatFiles } from './shared/attachmentLimit'
import { finishUploads, uploadProgress } from './shared/uploadProgress'
import { groupFileError, roomAttachments } from './shared/room-files'
import type {
  Attachment,
  FolderRef,
  Bot,
  BotEdit,
  Chat,
  DesktopEvent,
  HostInfo,
  Ops,
  Message,
  Outgoing,
  Page,
  ReplyLink,
  Thread,
} from './shared/types'
import { readsAloud, autoReadable } from './shared/voicePreferences'
import { playCompletionSound, shouldPlayCue, completionSound, changeCue } from './completionSound'
import { allowsProjectAlert, projectAlertKey, quietProjectChats } from './shared/projectChats'
import {
  chatOrigin,
  mergeSession,
  outsideChat,
  runKind,
  type SessionOrigin,
} from './shared/sessionVisibility'
import { localMainBot } from './shared/mainBot'
import { restartPrompt, restartTitle } from './shared/pluginPages'
import {
  record,
  errorText,
  isHeadMirror,
  keyFor,
  mainBotProfile,
  millis,
  roomAuthor,
  roomBot,
  string,
} from './shared/identity'
import { isPicture } from './shared/pictures'
import {
  DeferredChat,
  emptyThread,
  eventIn,
  isStreamDelta,
  streamDelta,
  streamEvents,
  mergeMessages,
  noticeForSilence,
  queueCancellation,
  short,
  updateQuestion,
} from './shared/messages'
import { cleanPreviewText, previewSource } from './hq/bot-preview'
import { noteRoster } from './shared/rosterNotice'
import {
  alertMessages,
  lastShownMessage,
  unreadMessages,
  unreadTime,
  quietPreview,
} from './shared/chatPreview'
import { notificationPreview } from './shared/notificationPreview'
import { decisionMark } from './shared/conversationText'
import { reviewDetails, type Card, type CardChoice } from './shared/chatCards'
import { responseText, requestText } from './shared/conversationText'
import { voiceRecordMessage } from './shared/voiceRecord'
import { openScreenSetup } from './screenSetup'
import { lockedDetail, Refusals } from './shared/lockedChat'

export type Modal =
  | 'hq2Guide'
  | 'hqAssistance'
  | 'arrival'
  | 'linkedChat'
  | import('./shared/gatewayTools').GatewayTool
  | 'newChatWith'
  | 'newBotChatWith'
  | 'archiveCurrent'
  | 'deleteCurrent'
  | 'pins'
  | 'new'
  | 'importHermes'
  | 'duplicateBot'
  | 'changeBotHandle'
  | 'compareBots'
  | 'deleteBot'
  | 'recovery'
  | 'snippets'
  | 'edit'
  | 'editFace'
  | 'whatsNew'
  | 'reportReply'
  | 'buildNotes'
  | 'search'
  | 'apps'
  | 'shortcuts'
  | 'share'
  | 'sessions'
  | 'otherChats'
  | 'computer'
  | 'screen'
  | 'watchBrowser'
  | 'browserProfile'
  | 'model'
  | 'quickThinking'
  | 'routines'
  | 'group'
  | 'addToGroup'
  | 'sideChat'
  | 'phone'
  | 'voiceMemo'
  | 'voice'
  | 'talkIntro'
  | 'section'
  | 'file'
  | 'library'
  | 'profile'
  | 'skills'
  | 'newProject'
  | 'chatFiles'
  | 'renameChat'
  | 'renameGatewayChat'
  | 'agent'
  | 'members'
  | 'roomInfo'
export const settingsTabs = [
  'General',
  'Appearance',
  'Chat & browser',
  'Typing & shortcuts',
  'Notifications',
  'Voice & microphone',
  'Device Access',
  'Phones',
  'Backup & recovery',
  'About HQ Bot',
  'Tools & permissions',
  'Check-ins',
  'Tile Model',
  'Vault & keys',
  'Usage',
] as const
export type SettingsTab = (typeof settingsTabs)[number]
export type SettingsRoute =
  | import('./shared/agent').AgentRoute
  | {
      page: 'preferences'
      tab: SettingsTab
      focus?: string
    }
export type Preferences = NotificationPrefs & {
  checkPlugins?: boolean
  completionSound?: string
  completionVolume?: number
  dictationKey?: string
  shortAcknowledgement?: boolean
  talkEngine?: Record<string, import('./shared/liveVoice').VoiceEngine | 'standard'>
  liveTalk?: import('./shared/liveChoices').LiveChoiceMap
  dictationPreview?: boolean
  recognition?: import('./shared/liveWords').Recognition
  recognitionLanguage?: string
  toolbar?: { dictate?: boolean; voice?: boolean; files?: boolean; model?: boolean }
  interfaceStyle?: { font?: string; scale?: string; density?: string; corners?: string; look?: string }
  wallpapers?: import('./shared/wallpaper').Wallpapers
  chatStyle?: {
    background?: string
    bubble?: string
    size?: string
    density?: string
    composer?: string
    contrast?: boolean
  }
  theme: 'system' | 'light' | 'dark'
  accent: string
  restoreBrowserTabs: boolean
  rememberBrowserLogins: boolean
  openBotPages: boolean
  linkPreviews: boolean
  openLinksIn: 'system' | 'chat'
  /** The browser for links outside HQ, by its bundle id. Kept on this Mac. */
  linkBrowser?: string
  /** The task plan above the message bar in OpenClaw chats. On unless turned off. */
  showTaskProgress?: boolean
  spellcheck: boolean
  memoOnRelease?: boolean
  memoTranscription?: boolean
  gatewaySpeech?: boolean
  recoverSpeech?: boolean
  /** The gateway's own voice.auto_tts, for as long as the person has not chosen. */
  gatewayReadsReplies?: boolean
  gatewayTranscription?: boolean
  gatewayFallback?: boolean
  hideRecentDock?: boolean
  askNewProject?: boolean
  askProjectOnShortcut?: boolean
  hideChatIntro?: boolean
  hideChatTips?: boolean
  mainBots?: Record<string, string>
  newChatKey?: { mode: 'session' | 'botChat'; profile: string; project?: string; projectKey?: string }
  commandSend: boolean
  microphone: string
  /** Where voice conversations play on this Mac. Unset follows the system. */
  speaker?: string
  voice: string
  speed: number
  voices: Record<string, { voice: string; speed: number }>
  inboxAlerts: Record<string, number>
  compact: boolean
  inspector: boolean
  sidebarWidth: number
  infoWidth: number
  browserWidth: number
  displayName: string
  avatar: string
  collapsed: string[]
  pinned: string[]
  snippets: { id: string; title: string; text: string; favorite?: boolean; updated?: number }[]
  wordFixes: { heard: string; meant: string }[]
  quickBoard: QuickBoard
  quickPage: string
  desktopModels?: boolean
  followGatewayTheme: boolean
  synced: SyncName[]
  appearance: AdvancedPreferences
  sessionPrefs: AdvancedPreferences
  providerPrefs: AdvancedPreferences
  hiddenArtifacts: string[]
  dismissedActivity?: string[]
  replyPeek: boolean
  outsideAlerts: boolean
  railUsage: boolean
  pinCounts: boolean
  nativePins: string[]
  unavailablePins?: string[]
  railLayout?: import('./shared/rail').RailLayout
  workspacePins: Destination[]
  tilePreviews: string[]
  tilePage: string
  sections: string[]
  seen: Record<string, number>
  pinnedLook: 'faces' | 'rows'
  chatsUnder: string
  botChats: Record<string, string>
  readMarks: Record<string, import('./shared/readMark').LocalRead>
  unread: string[]
  replyLinks: Record<string, ReplyLink>
  roomOrder: Record<string, Pick<Bot, 'hidden' | 'pinned' | 'section'>>
  projectsInRecent?: boolean
  hideSessionProjects?: boolean
  gatewayOrder?: string[]
  projectRoots?: Record<string, string>
  projectMembership?: Record<string, string>
  skipIntroSplash?: boolean
  inspectorVisible?: Record<string, boolean>
  launchPage?: 'chat' | 'sessions' | 'tasks' | 'inbox' | 'jobs' | 'last'
  inspectorPages?: Record<string, 'activity' | 'library' | 'tools' | 'helpers'>
  flatSessions?: boolean
  sessionSources?: { outside?: boolean; runs?: boolean; archive?: boolean }
  sessionFilters?: { states: string[]; folders: string[]; projects?: string[] }
  projectDone?: Record<string, boolean>
  sessionFaces?: boolean
  /** Bots' main chats in the Sessions list. Absent is off. */
  sessionBotChats?: import('./shared/botChats').BotChatsChoice
  botSort?: 'recent' | 'manual'
  flatBots?: boolean
  botVisibility?: 'all' | 'pins' | 'none'
  showHiddenBots?: boolean
  rowOrder: string[]
  last: string
  openDraft?: { profile: string; project?: Thread['draftProject'] }
  timezone: string
  showSteps: boolean
  toolLayout: 'line' | 'bottom' | 'header' | 'rows' | 'bubbles'
  offlineChats: boolean
  keepSteps: boolean
  richCards: boolean
  fileChanges: 'expanded' | 'folded' | 'hidden'
  readableThoughts: boolean
  /** Links above the message box for pages a Bot opened or made. This Mac only, on unless turned off. */
  suggestPreviews: boolean
  hiddenSuggestions: string[]
  language: string
  favorites: Record<string, Message[]>
}
export interface State {
  taskChats: ReadonlyMap<string, import('./shared/taskChatIndex').TaskChatRow[]>
  sideUnread: ReadonlyMap<string, ReadonlySet<string>>
  restoringFiles?: 'index' | ReadonlySet<string>
  linkedBots?: LinkedSource[]
  linkedTarget?: LinkedDestination
  /** Info or an editor for a Bot on another gateway. */
  linkedProfile?: import('./shared/linkedBots').LinkedTarget & { page: 'info' | 'edit' | 'face' }
  linkedViewing?: import('./shared/types').Viewing
  gatewayRename?: import('./shared/gatewaySessions').SessionDispatch
  windowTabs: WindowTab[]
  windowHistory: WindowHistory
  gatewayTabs?: GatewayTabSnapshot
  botKind: BotKind
  botActivity: BotActivity
  windowJump?: GatewaySelection
  noChat?: boolean
  talkMuted?: boolean
  /** A voice call is running, not just open. */
  talkOn?: boolean
  liveTalkKey?: string
  /** The chat where a voice conversation just ended, and for how long it ran. */
  voiceEnded?: { key: string; seconds: number }
  railHidden?: boolean
  taskSidebar?: boolean
  shareRequest?: { key: string; command: string; options: TranscriptOptions }
  sessionQuery?: string
  // Return from a search hit to the same window's Sessions query. Never sync or write search terms to disk.
  directoryQuery?: { gateway?: string; text: string }
  /** The model picker opens on its prices. */
  modelPrices?: boolean
  modelRequest?: {
    key: string
    sid?: string
    draft?: string
    model: string
    provider: string
    effort: string
    global: boolean
  }
  quickRoutines?: Record<
    string,
    {
      action: QuickBoard['tiles'][number]
      lines: string[]
      result?: string
      finished: boolean
      running: boolean
    }
  >
  quickNativeGateway?: string
  quickDrafts?: Record<string, { profile: string; text: string }>
  quickReplies?: Record<
    string,
    { question: string; profile: string; sid: string; run: string; at: number; id: string }
  >
  chatCards: import('./shared/kanbanCards').CardIndex
  /** A form to open as soon as its page has loaded. Used once. */
  startForm?: 'agent' | 'card'
  quickBoardTarget?: { profile: string; board: string; column?: string; card?: string }
  artifactRevision?: number
  tileMonitor?: { id: string; page: string }
  quickTile?: string
  quickFolder?: import('./shared/types').FolderGrant
  filesView?: import('./filesPlaces').FilesView
  captureFor?: string
  recordingShortcut?: boolean
  syncStatus?: SyncStatus
  workspace?: Workspace
  // Window-local. The Sessions column shares the roster width, never its collapsed preference.
  sessionPanel?: 'open' | 'collapsed'
  sessionOrigin?: { key: string; noChat?: boolean; inspector?: boolean }
  // Until a Bot is chosen this text does not belong to a profile or a saved draft.
  sessionPrompt?: string
  workEdit?: string
  /** Dismissed page suggestions, once one was dismissed in this window. */
  previewMarks?: string[]
  recording?: string
  readingReply?: { key: string; id: string; run?: string }
  /** A reply that finished on screen, for Read Replies Aloud. */
  replyToRead?: { key: string; id: string; run?: string }
  shortcutMemo?: { key: string; ticket: string }
  discardWork?: () => void
  reply?: { key: string; origin: Message; ref: string }
  prefs: Preferences
  bots: Bot[]
  localBots: Bot[]
  installation?: Ops['localRoster'][1]['installation']
  localGuide?: boolean
  active: string
  key: string
  threads: Record<string, Thread>
  host?: HostInfo
  // This window's last confirmed project status. Never part of synced preferences.
  composioConnected?: boolean
  status: 'connecting' | 'online' | 'offline'
  error?: string
  modal?: Modal
  sideRequest?: import('./shared/clawSide').SideScope & {
    key: string
    scope?: string
    question?: string
    selection?: string
  }
  phoneRequest?: import('./shared/phone').PhoneScope & { key: string; proposal?: string; call?: string }
  gatewayOpen?:
    boolean | GatewayEntry | 'reauth' | 'guide' | 'access' | 'bots' | 'agent' | { id: string; error: string }
  agentRoute?: SettingsRoute
  target?: string
  info: 'activity' | 'library' | 'tools' | 'helpers' | 'sessions'
  sessionsVisit: number
  // Linked Bot Info is owned by this window, independently of its selected chat.
  manage: boolean | { profile: string }
  guardSettingsClose?: (action: () => void) => void
  guardBotInfoClose?: () => Promise<boolean>
  find: false | { selection: string }
  sidebarOpen: boolean
  floatInfo: boolean
  browserOpen: boolean
  peek?: { key: string; profile: string; sid: string; detail: string; title: string; others: number }
  notice?: string
  noticeAction?: { label: string; run: () => void }
  fileSource?: {
    profile: string
    sid?: string
    identity: string
    sources?: import('./shared/artifacts').ArtifactSource[]
    pin?: import('./shared/tiles').Tile
  }
  viewer?: { key: string; profile: string; sid?: string; photos: Attachment[] }
  preview?: Attachment & { folderRef?: FolderRef }
  sectionName?: string
  focusMessage?: string
}
let pendingSettings: Preferences | undefined
const pendingBulkKeys = new Set<keyof Preferences>()
let settingsTimer: ReturnType<typeof setTimeout> | undefined
const bulkPrefKeys = new Set<keyof Preferences>([
  'seen',
  'readMarks',
  'projectMembership',
  'projectRoots',
  'sidebarWidth',
  'infoWidth',
  'browserWidth',
])
export function read<T>(key: string, otherwise: T): T {
  try {
    const stored = JSON.parse(localStorage.getItem('hq.' + key) ?? 'null')
    if (key === 'settings' && pendingSettings && pendingBulkKeys.size) {
      const base = stored && typeof stored === 'object' ? { ...stored } : { ...pendingSettings }
      for (const k of pendingBulkKeys) base[k] = pendingSettings[k]
      return base as T
    }
    return stored ?? otherwise
  } catch {
    if (key === 'settings' && pendingSettings) return pendingSettings as T
    return otherwise
  }
}
function flushSettings() {
  if (settingsTimer !== undefined) clearTimeout(settingsTimer)
  settingsTimer = undefined
  if (!pendingSettings) return
  const next = pendingSettings
  const dirty = [...pendingBulkKeys]
  pendingSettings = undefined
  pendingBulkKeys.clear()
  let merged: Preferences = next
  if (dirty.length) {
    try {
      const raw = localStorage.getItem('hq.settings')
      const stored = raw ? JSON.parse(raw) : null
      if (stored && typeof stored === 'object') {
        const patched = { ...stored } as Record<string, unknown>
        for (const k of dirty) patched[k] = next[k]
        merged = patched as unknown as Preferences
      }
    } catch {
      merged = next
    }
  }
  save('settings', merged)
}
export function flushPersistence() {
  flushSettings()
}
function save(key: string, value: unknown) {
  if (key === 'settings') {
    if (settingsTimer !== undefined) clearTimeout(settingsTimer)
    settingsTimer = undefined
    pendingSettings = undefined
    pendingBulkKeys.clear()
  }
  try {
    localStorage.setItem('hq.' + key, JSON.stringify(value))
    if (key.startsWith('draft:')) forgetMetadata('hq.' + key)
  } catch {
    toast('Your local settings could not be saved.')
  }
}
const defaults: Preferences = {
  theme: 'system',
  accent: 'bot',
  restoreBrowserTabs: true,
  rememberBrowserLogins: false,
  openBotPages: true,
  linkPreviews: true,
  openLinksIn: 'system',
  spellcheck: true,
  commandSend: false,
  microphone: '',
  voice: '',
  speed: 1,
  voices: {},
  notifications: true,
  inboxAlerts: {},
  showBody: false,
  compact: false,
  inspector: true,
  sidebarWidth: 280,
  infoWidth: 320,
  browserWidth: 520,
  displayName: '',
  avatar: '',
  collapsed: ['Hidden Bots'],
  pinned: [],
  snippets: [],
  wordFixes: [],
  quickBoard: readQuickBoard(undefined),
  quickPage: 'main',
  desktopModels: false,
  followGatewayTheme: false,
  synced: [],
  appearance: {},
  sessionPrefs: {},
  providerPrefs: {},
  hiddenArtifacts: [],
  replyPeek: true,
  outsideAlerts: true,
  railUsage: true,
  pinCounts: false,
  nativePins: [],
  workspacePins: defaultPins,
  tilePreviews: [],
  tilePage: 'main',
  sections: [],
  muted: [],
  muteUntil: {},
  disabledAlerts: [],
  approvalActions: false,
  seen: {},
  readMarks: {},
  pinnedLook: 'faces',
  chatsUnder: 'off',
  botChats: {},
  unread: [],
  roomOrder: {},
  rowOrder: [],
  last: 'default',
  timezone: '',
  showSteps: true,
  toolLayout: 'line',
  offlineChats: true,
  keepSteps: true,
  richCards: true,
  fileChanges: 'folded',
  readableThoughts: false,
  suggestPreviews: true,
  hiddenSuggestions: [],
  language: '',
  favorites: {},
  replyLinks: {},
}
const existingSettings = read<Partial<Preferences> | undefined>('settings', undefined)
const prefs = { ...defaults, ...existingSettings }
// Older desktop builds used the Sessions setting for the keyboard shortcut.
// Preserve that local choice once, before importing the native Sessions key.
prefs.askProjectOnShortcut ??= existingSettings?.askNewProject === true
// Installation defaults stay local. Only deliberate choices join the account's appearance preferences.
const installation = read<BusyMode | undefined>('busyInstallation', undefined)
const firstMode =
  installation === 'steer' || installation === 'auto' ? installation : existingSettings ? 'steer' : 'auto'
export function sendMode(p: Preferences) {
  return busyMode(p.appearance, firstMode)
}
if (!prefs.inboxAlerts || typeof prefs.inboxAlerts !== 'object' || Array.isArray(prefs.inboxAlerts))
  prefs.inboxAlerts = {}
prefs.muteUntil = cleanMutes(prefs.muteUntil)
prefs.muted = Array.isArray(prefs.muted) ? prefs.muted.filter((v) => typeof v === 'string') : []
prefs.disabledAlerts = Array.isArray(prefs.disabledAlerts)
  ? prefs.disabledAlerts.filter((k) => Object.hasOwn(categories, k))
  : []
// Reply banners used to start off, and every save kept that. Turn them on once, as on iPhone.
if (existingSettings && !read('replyBanners', false)) {
  prefs.replyPeek = true
  save('settings', prefs)
}
save('replyBanners', true)
prefs.approvalActions = false // Retired. All decisions require the open conversation.
prefs.quickBoard = readQuickBoard(prefs.quickBoard)
prefs.synced = Array.isArray(prefs.synced) ? prefs.synced.filter((name) => syncNames.includes(name)) : []
for (const k of [
  'appearance',
  'sessionPrefs',
  'providerPrefs',
  'readMarks',
  'botChats',
  'roomOrder',
  'replyLinks',
] as const)
  if (!prefs[k] || typeof prefs[k] !== 'object' || Array.isArray(prefs[k])) prefs[k] = {}
migrateControls(prefs)
if (
  typeof prefs.completionSound === 'string' &&
  !Object.hasOwn(prefs.appearance, 'hqn.completionSoundOn') &&
  !Object.hasOwn(prefs.appearance, 'hqn.completionSoundVariant')
)
  Object.assign(prefs, changeCue(prefs, prefs.completionSound))
prefs.wordFixes = Array.isArray(prefs.wordFixes)
  ? prefs.wordFixes.filter((w) => w && typeof w.heard === 'string' && typeof w.meant === 'string')
  : []
prefs.workspacePins = readPins(prefs.workspacePins)
prefs.snippets = Array.isArray(prefs.snippets)
  ? prefs.snippets.filter(
      (s) => s && typeof s.title === 'string' && typeof s.text === 'string' && typeof s.id === 'string',
    )
  : []
prefs.hiddenArtifacts = Array.isArray(prefs.hiddenArtifacts)
  ? prefs.hiddenArtifacts.filter((v) => typeof v === 'string')
  : []
prefs.nativePins = Array.isArray(prefs.nativePins)
  ? [...new Set(prefs.nativePins.filter((k) => typeof k === 'string'))]
  : []
for (const id of ['quick-actions', 'terminal'] as const)
  if (prefs.nativePins.includes(id)) {
    prefs.workspacePins = readPins([...prefs.workspacePins, id])
    prefs.nativePins = prefs.nativePins.filter((key) => key !== id)
  }
if (!Array.isArray(prefs.tilePreviews)) prefs.tilePreviews = []
export const useHQ = create<State>(() => ({
  windowTabs: readWindowTabs(read('windowTabs', [])),
  botKind: 'all',
  botActivity: 'all',
  windowHistory: { history: [], index: -1 },
  taskSidebar: true,
  taskChats: new Map(),
  sideUnread: new Map(),
  prefs,
  bots: [],
  localBots: [],
  active: prefs.last,
  key: keyFor(prefs.last),
  threads: {},
  chatCards: { cards: [], running: new Set<string>() },
  status: 'connecting',
  info: 'activity',
  sessionsVisit: 0,
  manage: false,
  find: false,
  sidebarOpen: false,
  floatInfo: false,
  browserOpen: false,
}))
export const get = useHQ.getState
export const set = useHQ.setState

// Store identifiers only. A task title comes from the current gateway's task
// list, never from a persisted notification or a previous account.
function sideKey(host?: HostInfo) {
  return 'unread-chats.' + gatewayScope(host && { ...host, readOnly: false })
}
function readSideUnread(host?: HostInfo) {
  const rows = read<unknown>(sideKey(host), [])
  const result = new Map<string, Set<string>>()
  if (Array.isArray(rows))
    for (const pair of rows) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !Array.isArray(pair[1])) continue
      const ids = new Set<string>(pair[1].filter((id) => typeof id === 'string' && id))
      if (ids.size) result.set(pair[0], ids)
    }
  return result
}
export function setSideUnread(profile: string, sid?: string, unread = false) {
  const { sideUnread, host } = get()
  const previous = sideUnread.get(profile)
  if (sid ? !!previous?.has(sid) === unread : !previous) return
  const next = new Map(sideUnread)
  const ids = new Set(sid ? previous : undefined)
  if (sid && unread) ids.add(sid)
  else if (sid) ids.delete(sid)
  if (ids.size) next.set(profile, ids)
  else next.delete(profile)
  set({ sideUnread: next })
  save(
    sideKey(host),
    Array.from(next, ([id, chats]) => [id, [...chats]]),
  )
}
function unseenSideReply(key: string, thread: Thread) {
  update(key, { unread: true })
  if (thread.requested && !thread.archived && !runKind(chatOrigin(thread)))
    setSideUnread(thread.profile, thread.requested, true)
  const side = linkOf(thread)
  if (side) setLink(side[0], { unread: true })
}
useHQ.subscribe((state, previous) => {
  if (state.windowTabs !== previous.windowTabs && macOrWindows(state.host?.platform))
    save(
      'windowTabs',
      state.windowTabs.filter((tab) => !tab.draftKey),
    )
  if (
    (state.host !== previous.host || state.gatewayTabs?.id !== previous.gatewayTabs?.id) &&
    (!previous.host ||
      gatewayScope(state.host, state.gatewayTabs?.id) !==
        gatewayScope(previous.host, previous.gatewayTabs?.id))
  ) {
    forgetMetadata()
    replyPictures.clear()
    if (previous.host) {
      const accountChanged =
        (!!previous.host.account && !state.host?.account) ||
        previous.host.account?.provider !== state.host?.account?.provider ||
        previous.host.account?.user !== state.host?.account?.user ||
        previous.host.favoriteAccountDigest !== state.host?.favoriteAccountDigest
      const gatewaySwitchedOrRemoved = !state.host || previous.host.gatewayId !== state.host.gatewayId
      if (accountChanged || gatewaySwitchedOrRemoved) {
        const prevTab = previous.gatewayTabs?.id
        const prevGw = previous.host.gatewayId
        const prevDigest = previous.host.favoriteAccountDigest
        const prevUser = previous.host.account?.user
        clearProjectsSwr(gatewayScope(previous.host, prevTab))
        clearProjectsSwrMatching((parsed) => {
          if (gatewaySwitchedOrRemoved && ((prevTab && parsed[0] === prevTab) || (prevGw && parsed[1] === prevGw))) {
            return true
          }
          if (accountChanged) {
            if (prevGw && parsed[1] === prevGw) return true
            if (prevDigest && parsed[3] === prevDigest) return true
            if (prevUser && parsed[5] === prevUser) return true
          }
          return false
        })
      }
      void memoRecovery.start(toast)
    }
    artifactThumbs.clear()
    set({ taskChats: new Map(), sideUnread: readSideUnread(state.host) })
  }
  if (previous.gatewayTabs?.gateways?.length && state.gatewayTabs !== previous.gatewayTabs) {
    const activeIds = new Set((state.gatewayTabs?.gateways ?? []).map((g) => g.id))
    const removed = previous.gatewayTabs.gateways.filter((g) => !activeIds.has(g.id))
    if (removed.length) {
      const removedIds = new Set(removed.map((g) => g.id))
      clearProjectsSwrMatching(
        (parsed) =>
          (typeof parsed[0] === 'string' && removedIds.has(parsed[0])) ||
          (typeof parsed[1] === 'string' && removedIds.has(parsed[1])),
      )
    }
  }
  const hash = state.host?.favoriteAccountDigest
  const board = state.prefs.quickBoard
  if (hash !== previous.host?.favoriteAccountDigest || board !== previous.prefs.quickBoard) {
    if (hash !== previous.host?.favoriteAccountDigest && state.quickNativeGateway)
      set({ quickNativeGateway: undefined })
    if (hash)
      void nativeFavoriteGateway(board, hash)
        .then((id) => {
          if (get().prefs.quickBoard === board && get().host?.favoriteAccountDigest === hash)
            set({ quickNativeGateway: id })
        })
        .catch(() => {
          /* An unverified native account stays unavailable. */
        })
  }
})
// Reconcile after hydration and sync, including live receipts which acquire
// their durable row only on the next history read. Skip streaming updates.
useHQ.subscribe((state, previous) => {
  const saved = state.prefs.sessionPrefs.questionDismissals
  const refreshed = previous.prefs.sessionPrefs.questionDismissals !== saved
  if (!refreshed && state.threads === previous.threads) return
  let known: Set<string> | undefined
  let threads: State['threads'] | undefined
  let count = 0
  for (const [key, t] of Object.entries(state.threads)) {
    const before = previous.threads[key]
    if (
      !refreshed &&
      before?.sid === t.sid &&
      before?.storedId === t.storedId &&
      (before?.rows === t.rows ||
        (t.running &&
          before?.running &&
          before.rows.length === t.rows.length &&
          before.rows.at(-1)?.role === 'assistant' &&
          t.rows.at(-1)?.pending))
    )
      continue
    if (!known) {
      known = new Set(questionDigests(saved))
      count = known.size
    }
    // Remote compaction must not cause old, still-visible receipts to be
    // published back into the bounded list during this same sync.
    const next = applyDismissals(t, known, !refreshed || before?.rows !== t.rows)
    if (next !== t) (threads ??= { ...state.threads })[key] = next
  }
  if (threads) set({ threads })
  if (known && known.size > count) {
    const values = [...known].slice(-256)
    if (JSON.stringify(values) !== JSON.stringify(saved))
      pref({ sessionPrefs: { ...get().prefs.sessionPrefs, questionDismissals: values } })
  }
})
export const current = () => get().threads[get().key]
export function findInChat(excerpt?: string) {
  const selection = window.getSelection()
  const transcript = document.querySelector('.chat .transcript-inner')
  const selected =
    selection && transcript?.contains(selection.anchorNode) && transcript.contains(selection.focusNode)
      ? selection.toString().trim()
      : ''
  guardBotInfo(() =>
    set({
      find: { selection: excerpt ?? selected },
      manage: false,
      modal: undefined,
      sidebarOpen: false,
      ...(window.innerWidth < 1050 && { browserOpen: false, reply: undefined, floatInfo: false }),
    }),
  )
}
export const libraryKey = (s: State) => (s.key === keyFor(s.active) ? s.active : s.key)
export const activeBot = () => get().bots.find((b) => b.id === get().active)
export function clearNotices(target: ClearNotices) {
  void window.hq?.call('clearNotices', target).catch(() => {})
}
type HostField =
  | 'readOnly'
  | 'canSwitchGateways'
  | 'gatewayName'
  | 'attachmentLimitMB'
  | 'guideBookmark'
  | 'appUpdate'
  | 'hardware'
  | 'gatewayPrefill'
const hostFieldVersion = new Map<HostField, number>()
const hostEventValues: Partial<HostInfo> = {}
let hostRevision = 0
let bootGeneration = 0
export function captureHostVersion() {
  return new Map(hostFieldVersion)
}
export function mergeHostRead(incoming: HostInfo, started: Map<HostField, number>): HostInfo {
  const merged: HostInfo = { ...incoming }
  for (const [field, rev] of hostFieldVersion) {
    if (rev !== (started.get(field) ?? 0) && Object.hasOwn(hostEventValues, field)) {
      Object.assign(merged, { [field]: hostEventValues[field] })
    }
  }
  return merged
}
function patchHost(patch: Partial<HostInfo>) {
  const rev = ++hostRevision
  for (const key of Object.keys(patch) as HostField[]) {
    hostFieldVersion.set(key, rev)
    Object.assign(hostEventValues, { [key]: patch[key] })
  }
  const host = get().host
  if (host) set({ host: { ...host, ...patch } })
}
/** The switch belongs to chats that Sessions shows, as on iPhone. Hidden outside chats stay quiet. */
export const outsideAlertsOn = (p: Pick<Preferences, 'outsideAlerts' | 'sessionSources'>) =>
  p.outsideAlerts && p.sessionSources?.outside !== false
export async function changeReadOnly(enabled: boolean) {
  const readOnly = await window.hq.call('gatewayReadOnly', { enabled })
  patchHost({ readOnly })
}
export function muteBot(profile: string, hours?: number | 'forever') {
  pref(changeMute(get().prefs, profile, hours))
  if (isMuted(get().prefs, profile))
    toast(
      uiText(onThisComputer('Only on this Mac. Approval requests still notify you.', get().host?.platform)),
    )
}
// The Mac and Windows apps remember which details tab each chat had open.
const ownDetails=(host:State['host'])=>macOrWindows(host?.platform)

export function pref(changes: Partial<Preferences>, share = true) {
  const prev = get().prefs
  const { key, host } = get()
  const keys = Object.keys(changes) as (keyof Preferences)[]
  let inspectorChanged = false
  let inspectorVisible = prev.inspectorVisible
  if (typeof changes.inspector === 'boolean' && key && ownDetails(host)) {
    const prevEntries = prev.inspectorVisible ? Object.entries(prev.inspectorVisible) : []
    const lastEntry = prevEntries.at(-1)
    if (!lastEntry || lastEntry[0] !== key || lastEntry[1] !== changes.inspector) {
      const open = { ...prev.inspectorVisible }
      delete open[key]
      inspectorVisible = { ...Object.fromEntries(Object.entries(open).slice(-99)), [key]: changes.inspector }
      inspectorChanged = true
    }
  }
  if (!inspectorChanged && keys.every((k) => Object.is(prev[k], changes[k]))) return
  const prefs = { ...prev, ...changes, ...(inspectorChanged ? { inspectorVisible } : {}) }
  if (prefs.restoreBrowserTabs !== prev.restoreBrowserTabs) rememberPages(prefs.restoreBrowserTabs)
  if (changes.notifications === false || changes.showBody === false) clearNotices({ includeReminders: true })
  if (
    get().peek &&
    (changes.showBody === false ||
      !prefs.replyPeek ||
      !alertsOn(prefs, get().peek!.profile, 'replies') ||
      !outsideAlertsOn(prefs))
  )
    set({ peek: undefined })
  for (const category of changes.disabledAlerts ?? [])
    if (!prev.disabledAlerts.includes(category)) clearNotices({ category, includeReminders: true })
  if (changes.muted || changes.muteUntil)
    for (const profile of new Set([...prefs.muted, ...Object.keys(prefs.muteUntil)]))
      if (isMuted(prefs, profile))
        for (const category of quietable) clearNotices({ profile, category, includeReminders: true })
  set({ prefs })
  if (typeof window !== 'undefined' && window.hq?.utility)
    void window.hq
      .windowAction({ action: 'focusOwner', intent: { type: 'preferences', changes } })
      .catch(toast)
  else if (keys.length && keys.every((k) => bulkPrefKeys.has(k)) && !inspectorChanged) {
    pendingSettings = prefs
    for (const k of keys) pendingBulkKeys.add(k)
    if (settingsTimer === undefined) settingsTimer = setTimeout(flushSettings, 150)
  } else save('settings', prefs)
  if (share && get().gatewayTabs?.enabled && rosterPrefs.some((k) => Object.hasOwn(changes, k)))
    shareRosterView()
}
export const toggle = <T extends string>(list: T[], key: T) =>
  list.includes(key) ? list.filter((k) => k !== key) : [...list, key]
export function modal(name?: Modal, target?: string) {
  // Keep the existing dialog as the fallback when the system cannot create a
  // viewer window. No chat transcript, prompt, or draft goes to the viewer.
  const { host, key, bots, active } = get()
  if (isViewer(name) && macOrWindows(host?.platform) && typeof window !== 'undefined' && !window.hq?.utility) {
    const bot = bots.find((b) => b.id === (target ?? active) && !b.members)
    if (bot && window.hq?.windowAction) {
      const thread = current()
      const sid = thread?.profile === bot.id ? thread.sid : undefined
      const chatOnly = key !== keyFor(bot.id)
      set({ modal: undefined, target: undefined })
      void window.hq
        .windowAction({ action: 'open', view: { kind: name, profile: bot.id, bots: [bot], sid, chatOnly } })
        .catch(() => {
          const now = get()
          if (
            now.key === key &&
            now.host === host &&
            !now.modal &&
            !now.gatewayOpen &&
            current()?.sid === sid
          )
            set({ modal: name, target: bot.id })
        })
      return
    }
  }
  set({
    modal: name,
    target,
    shortcutMemo: undefined,
    phoneRequest: undefined,
    sideRequest: undefined,
    shareRequest: undefined,
    modelRequest: undefined,
    modelPrices: undefined,
    sessionQuery: undefined,
    ...(!name ? { sectionName: undefined } : {}),
  })
}
export function stableGatewayScope(host?: HostInfo, tab?: string) {
  return JSON.stringify([
    tab,
    host?.gatewayId,
    host?.engine,
    host?.favoriteAccountDigest,
    host?.account?.provider,
    host?.account?.user,
  ])
}
export function openSide(key: string, selection?: string, question?: string) {
  const { host, gatewayTabs, threads, key: activeKey } = get()
  const thread = threads[key]
  if (!clawLook(host) || !thread?.sid || key !== activeKey)
    return toast('Open an OpenClaw conversation first.')
  const scope = stableGatewayScope(host, gatewayTabs?.id)
  set({
    modal: 'sideChat',
    target: thread.profile,
    sideRequest: { key, profile: thread.profile, sid: thread.sid, scope, selection, question },
  })
}
export function consumeSideQuestion(expected: { key: string; profile: string; sid: string; scope?: string }) {
  const s = get()
  const req = s.sideRequest
  const scope = stableGatewayScope(s.host, s.gatewayTabs?.id)
  if (
    !req ||
    !req.question?.trim() ||
    s.modal !== 'sideChat' ||
    s.key !== expected.key ||
    req.key !== expected.key ||
    req.profile !== expected.profile ||
    req.sid !== expected.sid ||
    (req.scope !== undefined && req.scope !== scope) ||
    (expected.scope !== undefined && expected.scope !== scope)
  )
    return undefined
  const result = { question: req.question.trim(), selection: req.selection }
  set({ sideRequest: { ...req, question: undefined } })
  return result
}
export function guardSettings(action: () => void) {
  const guard = get().guardSettingsClose
  if (guard) guard(action)
  else action()
}

export function guardWorkspace(action: () => void) {
  if (get().workEdit) set({ modal: undefined, discardWork: action })
  else action()
}

export async function guardBotInfo(action: () => void) {
  const guard = get().guardBotInfoClose
  if (!guard || (await guard())) action()
}

// A linked profile can differ from the chat underneath it. Protect its
// instructions before returning to the selected Bot’s own Info page.
export function openBotInfo(profile: string) {
  const { manage, active, noChat, modal: dialog, workspace } = get()
  const switching = noChat || active !== profile
  const show = () => {
    // Reselecting the active Bot would replace a side chat or draft with its main chat.
    if (switching) void selectBot(profile)
    else if (dialog === 'search' || workspace) navigate('chat')
    set({ manage: true, sidebarOpen: false, floatInfo: false })
  }
  if (switching || (typeof manage === 'object' && manage.profile !== profile)) void guardBotInfo(show)
  else show()
}

export function requestCloseBotInfo() {
  void guardBotInfo(() => {
    const close = () => set({ manage: false, sidebarOpen: false })
    if (typeof get().manage === 'object') showConversation(close)
    else close()
  })
}

export function workProfile() {
  const { workspace, active, bots, manage, host } = get()
  const id = workspace?.profile || (typeof manage === 'object' ? manage.profile : active)
  if (bots.some((b) => b.id === id && !b.members)) return id
  return (
    bots.find((b) => b.primary && !b.members)?.id ??
    bots.find((b) => !b.members && !b.hidden)?.id ??
    (isOpenClaw(host) ? 'main' : 'default')
  )
}

// Commit the route and remove inert before the next keystroke. A frame callback
// can both drop that key and steal focus from a control selected in the meantime.
export function showConversation(change: () => void) {
  flushSync(change)
  focusConversation()
}

export function focusConversation() {
  const s = get()
  if (
    (s.noChat && !s.sessionOrigin) ||
    s.workspace ||
    s.manage ||
    s.modal ||
    s.gatewayOpen ||
    s.discardWork ||
    s.sidebarOpen ||
    document.querySelector('dialog[open], :popover-open, [role="menu"]')
  )
    return
  const target = s.browserOpen
    ? '#browser-address'
    : s.reply
      ? '#reply-composer'
      : s.floatInfo
        ? '.inspector [role="tab"][aria-selected="true"]'
        : s.find
          ? '.find-bar input'
          : '#composer'
  document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
}

// Only leaving Sessions via Chat or Escape restores the previous conversation.
// Actions on the new draft (Bot Info, writing tools, etc.) retain their target.
export function returnToBots() {
  const s = get()
  const origin = s.sessionOrigin
  const previous = origin && s.threads[origin.key]
  if (
    !origin ||
    !previous ||
    previous.archived ||
    !s.bots.some((b) => b.id === previous.profile && !b.hidden)
  )
    return navigate('chat')
  if (s.recording) return toast('Finish recording before switching chats.')
  if (s.workEdit) return guardWorkspace(returnToBots)
  if (s.guardBotInfoClose) return void guardBotInfo(returnToBots)
  showConversation(() =>
    set({
      ...leaveEmptyDraft(s),
      sessionPanel: undefined,
      sessionOrigin: undefined,
      key: origin.key,
      active: previous.profile,
      noChat: origin.noChat,
      workspace: undefined,
      manage: false,
      modal: undefined,
      target: undefined,
      sidebarOpen: false,
      browserOpen: false,
      floatInfo: false,
      reply: undefined,
      find: false,
    }),
  )
  pref({
    last: previous.profile,
    openDraft:
      origin.key === newDraftKey(previous.profile, previous.draftProject?.id)
        ? { profile: previous.profile, project: previous.draftProject }
        : undefined,
  })
}

export function navigate(
  page: Destination | 'sessions' | 'chat',
  profile?: string,
  task?: string,
  taskView?: Workspace['taskView'],
) {
  if (window.hq?.utility && page !== 'skills') {
    void window.hq
      .windowAction({ action: 'focusOwner', intent: { type: 'work', page, profile } })
      .catch(toast)
    return
  }
  const s = get()
  if (page !== 'chat' && !canOpenWork(s.host, page)) return toast('Open Local Hermes to use this tool.')
  if (page === 'skills') return modal('skills', profile || workProfile())
  if (s.recording && (page !== 'chat' || s.sessionOrigin))
    return toast('Finish or discard your recording before leaving Chat.')
  const named = profile || (page === 'files' && !s.workspace ? s.active : workProfile())
  // Links and reminders name the main Bot of a gateway. HQ's own Bots have none, and share one list.
  const target = page === 'tasks' && isHQ(s.host) && !s.bots.some((b) => b.id === named && !b.members) ? workProfile() : named
  if (!task && page === s.workspace?.page && target === s.workspace.profile) return modal()
  guardWorkspace(() => {
    // Explicit profile routes are used by Expand Sessions and Search Sessions.
    if (page === 'sessions' && !profile && window.innerWidth >= 760 && !s.host?.readOnly) {
      if (!s.sessionPanel) return openSessionDraft()
      showConversation(() =>
        set({
          sessionPanel: 'open',
          workspace: undefined,
          modal: undefined,
          target: undefined,
          sidebarOpen: false,
        }),
      )
      return
    }
    const change = () =>
      set({
        workspace: page === 'chat' ? undefined : { page, profile: target, task, taskView },
        ...(page === 'chat' ? { sessionPanel: undefined, sessionOrigin: undefined } : {}),
        modal: undefined,
        target: undefined,
        sidebarOpen: false,
      })
    if (page === 'chat') showConversation(change)
    else change()
  })
}

export function closeBrowser() {
  flushSync(() => set({ browserOpen: false }))
  if (get().workspace || get().modal || document.activeElement !== document.body) return
  if (get().find || get().reply || get().floatInfo) focusConversation()
  else document.getElementById('browser-toggle')?.focus({ preventScroll: true })
}

/** Whether a Bot's page can open beside the chat now without covering or closing something in use. */
function roomForPage(thread: Thread) {
  const s = get()
  if (s.prefs.openBotPages === false || s.manage || s.gatewayOpen || s.reply || s.find) return false
  if (s.browserOpen || window.innerWidth >= 1050) return true
  return !thread.prompts.length && document.activeElement?.id !== 'composer'
}
let browserRequest = 0
export async function openBrowser(url?: string) {
  const key = get().key,
    thread = current()
  if (!thread) return
  const ticket = ++browserRequest
  const valid = () =>
    get().key === key &&
    current()?.profile === thread.profile &&
    current()?.sid === thread.sid &&
    ticket === browserRequest &&
    !get().workspace &&
    !get().modal
  if (thread.browserScope) {
    if (url) newTab(thread.browserScope, url)
  } else {
    const { restoreBrowserTabs, rememberBrowserLogins } = get().prefs
    const scope = await startPages(
      { profile: thread.profile, sid: thread.sid },
      restoreBrowserTabs,
      rememberBrowserLogins,
      url,
      valid,
      toast,
    )
    if (!scope || !valid()) return
    update(key, { browserScope: scope })
  }
  set({ browserOpen: true, manage: false, sidebarOpen: false })
}
/** Opens a page outside HQ, in the browser chosen in Settings. */
export function openOutside(url: string) {
  void window.hq.call('external', { url, browser: get().prefs.linkBrowser }).catch(toast)
}
export function openWebLink(url: string) {
  if (get().prefs.openLinksIn !== 'chat' || !current() || get().workspace || get().modal) {
    openOutside(url)
    return
  }
  const key = get().key
  void guardBotInfo(() => {
    if (get().key === key) void openBrowser(url)
  })
}
export function toggleBrowser() {
  if (get().browserOpen) return closeBrowser()
  if (get().guardBotInfoClose) return void guardBotInfo(toggleBrowser)
  void openBrowser()
}

export function chooseInfo(info: State['info']) {
  const { key, prefs, host } = get()
  if (ownDetails(host) && key && info !== 'sessions') {
    const pages = { ...prefs.inspectorPages }
    delete pages[key]
    pref({
      ...(window.innerWidth >= 1050 ? { inspector: true } : {}),
      inspectorPages: { ...Object.fromEntries(Object.entries(pages).slice(-99)), [key]: info },
    })
  }
  set({ info })
}
export function openInspectorTab(info: State['info']) {
  const overlay = window.innerWidth < 1050
  flushSync(() => {
    chooseInfo(info)
    set({ browserOpen: false, reply: undefined, sidebarOpen: false, floatInfo: overlay })
    // An explicit shortcut starts at this Bot, even from a project or All Bots.
    if (info === 'sessions') set((s) => ({ sessionsVisit: s.sessionsVisit + 1 }))
    const origin = get().sessionOrigin
    if (!overlay && origin) set({ sessionOrigin: { ...origin, inspector: true } })
    else if (!overlay && !get().prefs.inspector) pref({ inspector: true })
  })
  document
    .getElementById('info-tab-' + (info === 'helpers' ? 'activity' : info))
    ?.focus({ preventScroll: true })
}

export function openOtherChats() {
  if (!ownDetails(get().host)) return modal('otherChats')
  openInspectorTab('sessions')
  if (matchMedia('(pointer: fine)').matches)
    document.querySelector<HTMLInputElement>('#info-panel-sessions input[type="search"]')?.focus()
}

export function toggleInfo() {
  const origin = get().sessionOrigin
  if (origin && window.innerWidth >= 1050) {
    set({
      sessionOrigin: { ...origin, inspector: !origin.inspector || get().browserOpen },
      browserOpen: false,
      sidebarOpen: false,
    })
    return
  }
  if (get().browserOpen) {
    set({ browserOpen: false, reply: undefined, sidebarOpen: false })
    if (window.innerWidth < 1050) set({ floatInfo: true })
    else if (!get().prefs.inspector) pref({ inspector: true })
    return
  }
  if (get().reply) {
    set({ reply: undefined })
    return
  }
  if (get().floatInfo) showConversation(() => set({ floatInfo: false }))
  else if (window.innerWidth < 1050) set({ floatInfo: true, sidebarOpen: false })
  else if (document.activeElement?.closest('.sessions-inspector'))
    showConversation(() => pref({ inspector: false }))
  else pref({ inspector: !get().prefs.inspector })
}
export function openAgent(
  page: import('./shared/agent').AgentPage = 'settings',
  query?: string,
  profile?: string,
  commandDraft?: string,
) {
  const { host } = get()
  if (!canOpenAgent(host, page, query))
    return toast(
      isHQ(host) ? uiText('Bots that run in HQ don’t have this tool yet.') :
        isOpenClaw(host) ? 'This tool is unavailable on this gateway.' : 'Open Local Hermes to use this tool.',
    )
  const target = profile || workProfile()
  if (page === 'system' && isOpenClaw(host) && clawWorkSection(query) && !window.hq?.utility) return openClawWork(query!, target)
  showAgentPage(page, query, target, commandDraft)
}
/** Keeps the page inside Settings, for a choice made there. */
export function showAgentPage(page: import('./shared/agent').AgentPage, query: string | undefined, target: string, commandDraft?: string) {
  set({ modal: 'agent', target, agentRoute: { page, query, commandDraft } })
}
/** An OpenClaw work page, in the main window like the Hermes ones. */
function openClawWork(section: string, profile: string) {
  const { recording, workspace } = get()
  if (recording) return toast('Finish or discard your recording before leaving Chat.')
  if (workspace?.page === 'openclaw' && workspace.section === section && workspace.profile === profile) return modal()
  guardWorkspace(() => set({
    workspace: { page: 'openclaw', section, profile },
    modal: undefined, target: undefined, agentRoute: undefined, sidebarOpen: false,
  }))
}
export function settings(tab: SettingsTab = 'General', target = workProfile(), focus?: string) {
  if (!canOpenPreference(get().host, tab)) return toast('This setting requires a Hermes gateway.')
  set({ modal: 'agent', target, agentRoute: { page: 'preferences', tab, focus } })
}
let noticeTimer = 0
if (!installation) save('busyInstallation', firstMode)
export function toast(message: unknown, action?: { label: string; run: () => void }) {
  window.clearTimeout(noticeTimer)
  set({ notice: errorWords(errorText(message)), noticeAction: action })
  noticeTimer = window.setTimeout(
    () => set({ notice: undefined, noticeAction: undefined }),
    action ? 8000 : 4400,
  )
}
const isDraftMutation = (old: Thread, next: Thread) =>
  next.draft !== old.draft ||
  next.draftTitle !== old.draftTitle ||
  next.quoted !== old.quoted ||
  next.links !== old.links ||
  next.files !== old.files ||
  next.modelOverride !== old.modelOverride
function setThread(key: string, change: Partial<Thread> | ((thread: Thread) => Thread), system = false) {
  const previous = get().threads[key]
  let blockedReason: string | undefined
  set((state) => {
    const old = state.threads[key]
    if (!old) return state
    const next = typeof change === 'function' ? change(old) : { ...old, ...change }
    if (next === old) return state
    if (!system && !canEditDraft(state.host, old) && isDraftMutation(old, next)) {
      blockedReason = state.host?.readOnly ? readOnlyMessage : old.readonly
      return state
    }
    if (old.busyThread && !next.running) {
      return {
        threads: {
          ...state.threads,
          [key]: { ...next, busyThread: undefined, returning: !old.busyThread.optedOut },
        },
      }
    }
    return { threads: { ...state.threads, [key]: next } }
  })
  if (blockedReason) return toast(blockedReason)
  const updated = get().threads[key]
  if (
    previous &&
    updated &&
    !updated.submitting &&
    ((previous.files !== updated.files && (previous.files.length || updated.files.length)) ||
      previous.links !== updated.links)
  )
    void persistFiles(key, updated.profile, updated.files, toast, updated.links)
}
export function update(key: string, change: Partial<Thread> | ((thread: Thread) => Thread)) {
  return setThread(key, change, false)
}
export function canEditDraft(host?: HostInfo, thread?: Pick<Thread, 'readonly'>) {
  return !host?.readOnly && !!thread && !thread.readonly
}
export function setDraft(text: string, key = get().key) {
  if (!canEditDraft(get().host, get().threads[key])) return
  save('draft:' + key, text)
  set((state) => {
    const threads = editDraft(state.threads, key, text)
    return threads === state.threads ? state : { threads }
  })
}
export function addLink(url: string, key = get().key) {
  const thread = get().threads[key]
  if (!canEditDraft(get().host, thread)) {
    if (get().host?.readOnly || thread?.readonly)
      toast(get().host?.readOnly ? readOnlyMessage : thread?.readonly)
    return false
  }
  if (thread!.submitting && !isHQ(get().host)) {
    toast('Wait for this message to finish sending.')
    return false
  }
  update(key, { links: uniqueLinks([...(thread!.links ?? []), url]) })
  return true
}
export function patchBot(profile: string, values: Partial<Bot>) {
  set((s) => {
    const index = s.bots.findIndex((bot) => bot.id === profile)
    if (index < 0) return s
    const old = s.bots[index]
    if ((Object.keys(values) as (keyof Bot)[]).every((k) => Object.is(old[k], values[k]))) return s
    return { bots: s.bots.with(index, { ...old, ...values }) }
  })
}
const localGroupPhoto = (v: unknown) =>
  typeof v === 'string' && /^data:image\/(?:webp|jpeg);base64,/.test(v) && v.length < 500000
export function placedRoom(room: Parameters<typeof roomBot>[0]): Bot {
  const bot = roomBot(room)
  // An app-run group's photo comes with its shared copy. One saved here before that shows until it has one.
  if (!bot.image) {
    const image = read<string>('group-photo:' + bot.id, '')
    if (localGroupPhoto(image)) bot.image = image
  } else if (bot.appRoom) localStorage.removeItem('hq.group-photo:' + bot.id)
  const placement = get().prefs.roomOrder[bot.id]
  if (!placement) return bot
  bot.hidden = placement.hidden === true
  bot.pinned = placement.pinned === true
  if (typeof placement.section === 'string' && placement.section.trim()) bot.section = placement.section
  return bot
}
/** True when only this device shows the photo of a group whose photos are shared. */
export async function setGroupPhoto(profile: string, image: string | null) {
  if (!profile.startsWith('room:')) throw Error('Choose a group.')
  if (image && !localGroupPhoto(image)) throw Error('Choose a smaller group photo.')
  const key = 'hq.group-photo:' + profile
  if (get().bots.find((b) => b.id === profile)?.appRoom) {
    const { room, photoHere } = await window.hq.call('appGroup', {
      action: 'photo',
      id: profile.slice(5),
      image,
    })
    localStorage.removeItem(key)
    const { image: saved, roomRevision } = placedRoom(room)
    patchBot(profile, { image: saved, roomRevision })
    return !!photoHere
  }
  try {
    if (image) localStorage.setItem(key, JSON.stringify(image))
    else localStorage.removeItem(key)
  } catch {
    throw Error('There’s no space for this photo on the device.')
  }
  patchBot(profile, { image: image || undefined })
  return false
}
export function forgetRoom(id: string) {
  removeTabDestination(id)
  const { prefs } = get()
  const { [id]: drop, ...roomOrder } = prefs.roomOrder
  const remove = (values: string[]) => values.filter((key) => key !== id)
  pref({
    roomOrder,
    pinned: remove(prefs.pinned),
    rowOrder: remove(prefs.rowOrder),
    unread: remove(prefs.unread),
    muted: remove(prefs.muted),
  })
  localStorage.removeItem('hq.group-photo:' + id)
  clearNotices({ profile: id })
}
function placeRoom(profile: string, changes: BotEdit) {
  const { bots, prefs } = get()
  const room = bots.find((b) => b.id === profile && b.members)
  if (!room) throw Error('Refresh this group before moving it.')
  const hidden = changes.hidden ?? room.hidden
  const pinned = changes.pinned ?? room.pinned
  const placement = { hidden, pinned, section: changes.section?.trim() || room.section }
  const order = prefs.pinned.filter((id) => id !== profile)
  pref({
    roomOrder: { ...prefs.roomOrder, [profile]: placement },
    pinned: pinned && prefs.pinned.includes(profile) ? prefs.pinned : pinned ? [...order, profile] : order,
  })
  patchBot(profile, placement)
}
export async function editBot(profile: string, changes: BotEdit) {
  if (profile.startsWith('room:') && changes.name === undefined) {
    placeRoom(profile, changes)
    return
  }
  if (get().host?.readOnly && !isOpenClaw(get().host)) throw Error(readOnlyMessage)
  if (profile.startsWith('room:')) {
    if (!changes.name?.trim() || changes.name.trim().length > 80)
      throw Error('Use a group name of 1 to 80 characters.')
    const group = get().bots.find((b) => b.id === profile && b.members)
    if (!group) throw Error('This group is no longer available.')
    if (
      get().bots.some(
        (b) =>
          b.id !== profile &&
          b.members &&
          b.name.toLocaleLowerCase() === changes.name!.trim().toLocaleLowerCase(),
      )
    )
      throw Error('This group name is already in use.')
    const state = await window.hq.rpc('default', 'groups.state', { room_id: profile.slice(5) })
    if (
      state.room?.room_id !== profile.slice(5) ||
      state.room.revision !== group.roomRevision ||
      state.room.disbanded_at
    )
      throw Error('This group changed. Refresh and try again.')
    const { room } = await window.hq.rpc('default', 'groups.rename', {
      room_id: profile.slice(5),
      name: changes.name.trim(),
      event_id: crypto.randomUUID(),
    })
    patchBot(profile, { name: room.name, roomRevision: room.revision })
    return
  }
  const updated = await window.hq.call('edit', { profile, changes })
  const { photoData, head, headRevision: _revision, sectionFrom: _from, preservePhoto, ...metadata } = changes
  const portrait =
    preservePhoto && (updated.hasAvatar || updated.photo)
      ? get().bots.find((b) => b.id === profile)
      : undefined
  if (!preservePhoto && (head !== undefined || changes.shape || photoData !== undefined))
    savedPortrait(profile)
  patchBot(profile, {
    ...metadata,
    ...(changes.name ? { name: updated.name } : {}),
    ...(changes.section !== undefined && updated.section ? { section: updated.section } : {}),
    pendingSave: updated.pendingSave,
    ...(head !== undefined || changes.shape || photoData !== undefined
      ? {
          head: updated.head,
          usesDefaultFace: updated.usesDefaultFace,
          headRevision: updated.headRevision,
          avatarRevision: updated.avatarRevision,
          shape: updated.shape,
          color: updated.color,
          ...(!updated.pendingSave
            ? {
                hasAvatar: updated.hasAvatar,
                photo: updated.photo,
                image: portrait?.image ?? updated.image,
                avatarChecked: portrait?.avatarChecked ?? !!updated.image,
              }
            : {}),
        }
      : {}),
  })
  const saved = get().bots.find((b) => b.id === profile)
  if (preservePhoto && saved && !saved.avatarChecked && (saved.avatarRevision || saved.photo))
    void fetchPortrait(saved, rosterVersion)
  const pinned = get().prefs.pinned
  if (changes.pinned === true && changes.hidden !== true)
    pref({ pinned: [...pinned.filter((id) => id !== profile), profile] })
  // A hidden Bot keeps its pin and its place, so Undo and Unhide put it back.
  else if (changes.pinned === false && pinned.includes(profile))
    pref({ pinned: pinned.filter((id) => id !== profile) })
  return updated.pendingSave
}
let changingHandle = false
export async function changeBotHandle(bot: Bot, confirmation: string, next: string) {
  if (changingHandle) throw Error('Wait for the current handle change to finish.')
  const state = get()
  const profile = bot.id
  if (state.host?.readOnly) throw Error(readOnlyMessage)
  if (
    state.status !== 'online' ||
    bot.primary ||
    bot.members ||
    profile === 'default' ||
    confirmation !== profile ||
    !state.bots.some((b) => b.id === profile && b.name === bot.name)
  )
    throw Error('Confirm an available Bot by its current handle.')
  const issue = handleIssue(
    next,
    state.bots.map((b) => b.id),
  )
  if (issue) throw Error(issue)
  if (state.bots.some((b) => b.appRoom && b.members?.includes(profile)))
    throw Error('Remove this Bot from its Mac-only groups before changing the handle.')
  if (
    state.recording ||
    state.workEdit ||
    state.reply ||
    Object.values(state.threads).some(
      (t) =>
        t.profile === profile &&
        (t.loading ||
          t.running ||
          t.submitting ||
          t.prompts.length ||
          t.queued.length ||
          t.files.length ||
          t.links?.length ||
          t.quoted ||
          t.branch ||
          t.draftProject ||
          t.rows.some((m) => m.delivery === 'failed' || m.delivery === 'unknown')),
    )
  )
    throw Error('Finish active work, replies and requests, and resolve any draft files for this Bot first.')
  if (Object.values(state.threads).some((t) => t.profile === next))
    throw Error('A previous Bot used this handle. Close its chats or use another handle.')
  const move = prepareTextDrafts(localStorage, profile, next)
  flushPersistence()
  renamePreferences(state.prefs, profile, next, state.host?.gatewayId, state.quickNativeGateway) // Check for conflicting local data before the network write.
  // A registry rescan can briefly contain both handles. A normal polling
  // update must not route the active conversation or draft to another Bot.
  changingHandle = true
  ++rosterVersion
  ++rosterEpoch
  const { bot: renamed, cleanupFailed } = await window.hq
    .call('changeBotHandle', {
      profile,
      confirmation,
      next,
      displayName: bot.name,
    })
    .finally(() => {
      changingHandle = false
    })
  if (renamed.id !== next) throw Error('Refresh Bots to check the changed handle.')
  ++rosterVersion
  ++rosterEpoch
  retireHandle(profile)
  retireHandle(next)
  const s = get()
  let warning = cleanupFailed
  try {
    move()
    moveCardEdits(profile, next)
  } catch {
    warning = true
  } finally {
    forgetMetadata()
    clearProjectsSwr(gatewayScope(s.host, s.gatewayTabs?.id))
  }
  try {
    pref(renamePreferences(s.prefs, profile, next, s.host?.gatewayId, s.quickNativeGateway))
  } catch {
    warning = true
  }
  const threads: State['threads'] = {}
  for (const [key, t] of Object.entries(s.threads)) {
    if (t.profile !== profile) {
      threads[key] = t
      continue
    }
    loading.delete(key)
    deferred.delete(key)
    if (t.browserScope)
      usePages.setState(
        (all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== t.browserScope)),
        true,
      )
    const fresh = next + key.slice(profile.length)
    threads[fresh] = {
      ...emptyThread(next, t.requested),
      draft: t.draft,
      draftTitle: t.draftTitle,
      title: t.draftTitle,
    }
  }
  const key = s.active === profile ? next + s.key.slice(profile.length) : s.key
  renameTabDestination(profile, next)
  for (const sid of s.sideUnread.get(profile) ?? []) setSideUnread(next, sid, true)
  setSideUnread(profile)
  window.dispatchEvent(new Event('hq.tasks.changed'))
  set({
    bots: [...s.bots.filter((b) => b.id !== next && b.id !== profile), renamed],
    active: s.active === profile ? next : s.active,
    key,
    threads,
    manage: typeof s.manage === 'object' && s.manage.profile === profile ? { profile: next } : s.manage,
    workspace: s.workspace?.profile === profile ? { ...s.workspace, profile: next } : s.workspace,
    browserOpen: s.active === profile ? false : s.browserOpen,
    modal: undefined,
    target: undefined,
    quickDrafts: Object.fromEntries(
      Object.entries(s.quickDrafts ?? {}).map(([k, v]) => [
        k,
        v.profile === profile ? { ...v, profile: next } : v,
      ]),
    ),
  })
  if (s.active === profile && !key.startsWith(keyFor(next, 'draft-'))) void loadChat(key)
  void loadRoster('poll')
  toast(
    warning
      ? 'Handle updated. Check local drafts and offline data before continuing.'
      : 'Bot handle changed to @' + next + '.',
  )
}

/** `files` is for HQ's own Bots: whether the Bot's folder goes too. */
export async function removeBot(bot: Bot, confirmation: string, files = false) {
  const state = get()
  const id = bot.id
  const hq = isHQ(state.host)
  if (state.host?.readOnly) throw Error(readOnlyMessage)
  if (
    (!hq && (id === 'default' || bot.primary)) ||
    bot.members ||
    !state.bots.some((b) => b.id === id) ||
    id !== confirmation
  )
    throw Error('Confirm an eligible Bot by its handle.')
  if (state.status !== 'online') throw Error('Connect to this Bot before deleting it.')
  // HQ stops its own Bot first. The person was told what goes with it.
  if (
    !hq &&
    Object.values(state.threads).some(
      (t) => t.profile === id && (t.running || t.submitting || t.prompts.length),
    )
  )
    throw Error('Finish pending chats and requests for this Bot first.')
  const result: Awaited<ReturnType<typeof window.hq.call<'deleteBot'>>> = hq
    ? await window.hq.call('hqHost', { action: 'deleteBot', profile: id, ...(files && { files }) }).then(() => ({ removed: true }))
    : await window.hq.call('deleteBot', { profile: id, displayName: bot.name, confirmation })
  if (!result.removed) throw Error('The gateway did not confirm deletion.')
  savedPortrait(id)
  creditClaims.forget(id)
  ++rosterVersion
  ++rosterEpoch
  retireHandle(id)
  const { active, bots, threads, prefs } = get()
  const rest = bots.filter((b) => b.id !== id)
  const prefix = keyFor(id)
  for (const [key, t] of Object.entries(threads))
    if (t.profile === id) {
      loading.delete(key)
      deferred.delete(key)
      if (t.browserScope)
        usePages.setState(
          (all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== t.browserScope)),
          true,
        )
    }
  for (const key of Object.keys(localStorage))
    if (key.startsWith('hq.draft:' + prefix)) localStorage.removeItem(key)
  forgetCardEdits(id)
  forgetMetadata()
  clearProjectsSwr(gatewayScope(get().host, get().gatewayTabs?.id))
  const omit = <T>(values: Record<string, T>) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => key !== id && !key.startsWith(prefix)))
  const drop = (values: string[]) => values.filter((value) => value !== id && !value.startsWith(prefix))
  pref({
    pinned: drop(prefs.pinned),
    rowOrder: drop(prefs.rowOrder),
    seen: omit(prefs.seen),
    readMarks: omit(prefs.readMarks),
    botChats: omit(prefs.botChats),
    unread: drop(prefs.unread),
    muted: drop(prefs.muted),
    muteUntil: omit(prefs.muteUntil),
    favorites: omit(prefs.favorites),
    voices: omit(prefs.voices),
    ...(prefs.talkEngine ? { talkEngine: omit(prefs.talkEngine) } : {}),
    ...(prefs.liveTalk ? { liveTalk: dropLiveChoices(prefs.liveTalk, id) } : {}),
  })
  set({
    quickDrafts: Object.fromEntries(
      Object.entries(get().quickDrafts ?? {}).filter(([, entry]) => entry.profile !== id),
    ),
  })
  const destination = rest.find((b) => b.id === 'default') ?? rest.find((b) => !b.hidden)
  if (id === active && destination) await selectBot(destination.id)
  removeTabDestination(id)
  setSideUnread(id)
  window.dispatchEvent(new Event('hq.tasks.changed'))
  const { manage } = get()
  set({
    bots: rest,
    threads: omit(get().threads),
    modal: undefined,
    target: undefined,
    manage: typeof manage === 'object' && manage.profile === id ? false : manage,
  })
  if (result.cleanupFailed)
    toast(
      'Bot deleted. Some local data could not be cleared. Unlock secure storage and clear offline data in Settings.',
    )
  else if (result.groupsLeft === false)
    toast(uiText('Bot deleted. Some group chats still list it. Edit their members to remove it.'))
  void loadRoster('poll')
}
export function readVisibleChats(main = true, reply = true) {
  if ((!main && !reply) || !document.hasFocus() || windowHidden()) return
  const s = get()
  if (main && isForeground(s.key, s, true)) {
    markSeen(s.active)
    if (s.threads[s.key]?.requested) noteSeen(s.key)
  }
  if (reply && s.reply && isForeground(s.reply.key, s, true)) {
    const thread = s.threads[s.reply.key]
    noteSeen(s.reply.key)
    if (thread?.sid) clearNotices({ profile: thread.profile, sid: thread.sid })
  }
}
export function markSeen(profile: string, time = Date.now(), all = false, visit = false) {
  const { seen, unread } = get().prefs
  const changes: Partial<Preferences> = {}
  if (visit && (get().prefs.last !== profile || get().prefs.openDraft))
    Object.assign(changes, { last: profile, openDraft: undefined })
  const t = current()
  // A side chat's reply also marks its Bot unread.
  if (all)
    for (const [key, thread] of Object.entries(get().threads))
      if (thread.profile === profile && thread.requested && thread.unread) {
        noteSeen(key)
        update(key, { unread: false })
      }
  if (all) {
    setSideUnread(profile)
    clearNotices({ profile })
  } else if (t?.profile === profile && (t.sid || profile.startsWith('room:')))
    clearNotices({ profile, sid: profile.startsWith('room:') ? undefined : t.sid })
  if (all || t?.profile !== profile || (!t.requested && get().key === keyFor(profile))) {
    if (seen[profile] === undefined || time > seen[profile]) changes.seen = { ...seen, [profile]: time }
    if (unread.includes(profile)) changes.unread = unread.filter((k) => k !== profile)
    Object.assign(changes, localMark(get(), profile, false, all))
  }
  if (Object.keys(changes).length) pref(changes)
}
export function markUnread(profile: string) {
  const s = get()
  pref({ unread: [...new Set([...s.prefs.unread, profile])], ...localMark(s, profile, true, true) })
}
export function hasUnread(b: Bot, p: Preferences) {
  return (
    p.unread.includes(b.id) ||
    (p.seen[b.id] !== undefined && (b.unreadAt ?? b.lastActive) > p.seen[b.id] + 1000)
  )
}

let rosterVersion = 0
let rosterEpoch = 0
// A removed or renamed handle can later belong to a different Bot.
const handleEpochs = new Map<string, number>()
const retireHandle = (id: string) => handleEpochs.set(id, (handleEpochs.get(id) ?? 0) + 1)
let setupRequest: string | undefined
let setupPaused = false
export function cancelSetup() {
  if (get().bots.length || get().status !== 'connecting' || !setupRequest) return
  const id = setupRequest
  setupRequest = undefined
  setupPaused = true
  ++rosterVersion
  ++rosterEpoch
  set({ status: 'offline', error: undefined })
  void window.hq.call('cancelSetup', { id }).catch(toast)
}
const portraitHistory = new PortraitHistory()
export function savedPortrait(id: string) {
  portraitHistory.written(id)
}
const portraitInFlight = new Map<string, Promise<void>>()
const portraitWaiters: (() => void)[] = []
let portraitActive = 0
function runPortraitSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      portraitActive++
      task()
        .then(resolve, reject)
        .finally(() => {
          portraitActive--
          portraitWaiters.shift()?.()
        })
    }
    if (portraitActive < 3) start()
    else portraitWaiters.push(start)
  })
}
// A native save changes the face record first, then replaces the shared image.
// If we catch it halfway through, check the same revision once more.
function fetchPortrait(
  bot: Bot,
  version: number,
  followUp = false,
  attempt = 0,
  missing = false,
): Promise<void> {
  const { id, avatarRevision } = bot
  const gateway = get().host?.gatewayId
  const portraitRead = portraitHistory.begin(gateway)
  const dedupeKey = JSON.stringify([gateway, version, id, avatarRevision, portraitRead])
  const existing = portraitInFlight.get(dedupeKey)
  if (existing) return existing
  function matches() {
    const current = get().bots.find((row) => row.id === id)
    return (
      version === rosterVersion &&
      gateway === get().host?.gatewayId &&
      !portraitHistory.changed(id, portraitRead) &&
      current &&
      !current.pendingSave &&
      current.avatarRevision === avatarRevision &&
      (avatarRevision || current.photo) &&
      current.image === bot.image
    )
  }
  if (!matches()) return Promise.resolve()
  function retry(absent = false) {
    const delay = portraitRetryDelays[attempt]
    if (delay && matches())
      window.setTimeout(() => {
        if (matches()) void fetchPortrait(bot, version, followUp, attempt + 1, absent)
      }, delay)
  }
  const run = runPortraitSlot(async () => {
    if (!matches()) return
    try {
      const asset = await window.hq.rpc(id, 'profiles.get_asset', { name: id, asset: 'avatar' })
      if (!matches()) return
      if (!asset.found) {
        if (asset.found === false && missing && bot.image)
          patchBot(id, { photo: false, avatarChecked: true, image: undefined })
        else retry(asset.found === false)
        return
      }
      if (!asset.data || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(asset.data)) return retry()
      const photo = !avatarRevision || !isHeadMirror(asset.data)
      const image = photo ? asset.data : undefined
      patchBot(id, { photo, avatarChecked: true, image })
      if (followUp && image === bot.image)
        window.setTimeout(() => {
          if (matches()) void fetchPortrait(bot, version)
        }, 10000)
    } catch {
      retry()
    }
  }).finally(() => {
    portraitInFlight.delete(dedupeKey)
  })
  portraitInFlight.set(dedupeKey, run)
  return run
}

let refreshingFaces = false
// The session summaries don't carry profile changes. Update only the picture
// on focus and on the regular 45-second poll, without reopening a conversation.
async function refreshFaces() {
  if (refreshingFaces || get().status !== 'online' || isOpenClaw(get().host)) return
  refreshingFaces = true
  const version = rosterVersion
  const portraitRead = portraitHistory.begin(get().host?.gatewayId)
  const before = new Map(get().bots.map((bot) => [bot.id, bot]))
  try {
    const rows = await window.hq.call('roster', {})
    if (version !== rosterVersion) return
    const roster = portraitHistory.roster(get().bots, rows, portraitRead)
    for (const next of roster) {
      const old = before.get(next.id)
      if (
        !old ||
        old.hidden ||
        old.members ||
        (old.headRevision === next.headRevision &&
          old.avatarRevision === next.avatarRevision &&
          old.image === next.image)
      )
        continue
      const current = get().bots.find((bot) => bot.id === next.id)
      if (
        !current ||
        current.pendingSave ||
        current.headRevision !== old.headRevision ||
        current.avatarRevision !== old.avatarRevision ||
        (next.headRevision ?? 0) < (old.headRevision ?? 0)
      )
        continue
      const { head, headRevision, color, shape, avatarRevision } = next
      const image = next.image
      patchBot(next.id, {
        head,
        usesDefaultFace: next.usesDefaultFace,
        hasAvatar: next.hasAvatar,
        headRevision,
        color,
        shape,
        avatarRevision,
        image,
        photo: !!image || next.photo,
        avatarChecked: false,
      })
      if (avatarRevision)
        window.setTimeout(() => {
          if (!portraitHistory.changed(next.id, portraitRead)) void fetchPortrait(next, version, true)
        }, 2000)
    }
    return roster
  } catch {
    // A failed background read must not interrupt the chat or drop an edit.
  } finally {
    refreshingFaces = false
  }
}

let clawPolling = false
async function refreshRosterPreviews() {
  if (isOpenClaw(get().host)) {
    if (clawPolling || get().status !== 'online' || changingHandle) return
    clawPolling = true
    try {
      await loadRoster('poll')
    } finally {
      clawPolling = false
    }
    return
  }
  if (refreshingFaces) return
  const version = rosterVersion
  const roster = await refreshFaces()
  if (version !== rosterVersion) return
  const fresh = new Map(roster?.map((bot) => [bot.id, bot]))
  const due = get().bots.filter((bot) => {
    const next = fresh.get(bot.id),
      last = verifiedPreviews.get(bot.id)
    return (
      !next?.sessionStamp ||
      !last ||
      last.stamp !== next.sessionStamp ||
      bot.session !== next.session ||
      Date.now() - last.at >= 180_000
    )
  })
  await refreshPreviews(
    due.map((bot) => bot.id),
    fresh,
  )
}

// A roster hint is usable only after this window verified the matching
// session by title. Session events always bypass hints, including edits.
const previewEpochs = new Map<string, number>()
const verifiedPreviews = new Map<string, { stamp: string; at: number }>()
function sameRecord(a?: Record<string, string>, b?: Record<string, string>) {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k])
}
function sameBot(a: Bot, b: Bot) {
  return (
    a === b ||
    (a.id === b.id &&
      a.name === b.name &&
      a.description === b.description &&
      a.section === b.section &&
      a.hidden === b.hidden &&
      a.pinned === b.pinned &&
      a.primary === b.primary &&
      a.shape === b.shape &&
      a.color === b.color &&
      a.photo === b.photo &&
      a.image === b.image &&
      a.avatarChecked === b.avatarChecked &&
      a.hasAvatar === b.hasAvatar &&
      a.avatarRevision === b.avatarRevision &&
      a.headRevision === b.headRevision &&
      a.model === b.model &&
      a.provider === b.provider &&
      a.session === b.session &&
      a.preview === b.preview &&
      a.lastActive === b.lastActive &&
      a.sessionStamp === b.sessionStamp &&
      a.pendingSave === b.pendingSave &&
      a.gatewayReadOnly === b.gatewayReadOnly &&
      a.roomRevision === b.roomRevision &&
      a.roomSeq === b.roomSeq &&
      a.localRoom === b.localRoom &&
      a.appRoom === b.appRoom &&
      a.roomKey === b.roomKey &&
      a.members?.length === b.members?.length &&
      (!a.members || a.members.every((id, i) => id === b.members![i])) &&
      sameRecord(a.handles, b.handles) &&
      sameRecord(a.memberIds, b.memberIds) &&
      sameRecord(a.linkedMembers, b.linkedMembers) &&
      (a.head === b.head || (!!a.head && !!b.head && headKey(a.head) === headKey(b.head))) &&
      a.usesDefaultFace === b.usesDefaultFace)
  )
}
function sameBots(a: Bot[], b: Bot[]) {
  return a.length === b.length && a.every((bot, i) => sameBot(bot, b[i]))
}
async function hydrate(b: Bot, version: number, initialSeen: Record<string, number>) {
  if (b.members) return
  const { id } = b
  const epoch = previewEpochs.get(id)
  if (!b.avatarChecked && (b.avatarRevision || (b.photo && !b.image))) void fetchPortrait(b, version)
  try {
    const summary = await window.hq.call('preview', { profile: id })
    if (version !== rosterVersion || epoch !== previewEpochs.get(id)) return
    const fresh = get().bots.find((x) => x.id === id)
    if (!fresh || (fresh.lastActive > (summary.lastActive ?? 0) && fresh.preview)) return
    if (b.sessionStamp && b.session === summary.session && b.lastActive === summary.lastActive)
      verifiedPreviews.set(id, { stamp: b.sessionStamp, at: Date.now() })
    else verifiedPreviews.delete(id)
    patchBot(id, summary)
    if (summary.lastActive && get().prefs.seen[id] == null) initialSeen[id] = summary.lastActive
  } catch {
    /* A sleeping bot still has its saved identity and an explicit retry on open. */
  }
}
async function previews(bots: Bot[], version: number) {
  const active = get().active
  const pool = bots
    .filter((b) => !b.hidden && !b.members)
    .sort((a, b) => Number(b.id === active) - Number(a.id === active))
  const initialSeen: Record<string, number> = {}
  await Promise.all(
    [0, 1, 2].map(async () => {
      while (pool.length && version === rosterVersion) {
        await hydrate(pool.shift()!, version, initialSeen)
      }
    }),
  )
  if (version !== rosterVersion) return
  const entries = Object.entries(initialSeen).filter(([id]) => get().prefs.seen[id] == null)
  if (entries.length) pref({ seen: { ...get().prefs.seen, ...Object.fromEntries(entries) } })
}
function closeOrphanedBotModals(bots: Bot[], rosterNow: Bot[]) {
  const { manage, target, modal: view, active } = get()
  if (typeof manage === 'object' && !bots.some((b) => b.id === manage.profile && !b.hidden))
    set({ manage: false })
  const botModals = new Set<Modal>([
    'sessions',
    'otherChats',
    'edit',
    'editFace',
    'hqAssistance',
    'model',
    'quickThinking',
    'sideChat',
    'agent',
    'skills',
    'apps',
    'connectors',
    'deleteBot',
    'changeBotHandle',
    'duplicateBot',
    'compareBots',
    'addToGroup',
    'routines',
    'phone',
    'computer',
    'screen',
    'watchBrowser',
    'browserProfile',
    'share',
  ])
  const owner =
    target ??
    (view && (botModals.has(view) || view === 'roomInfo' || view === 'members') ? active : undefined)
  if (
    owner &&
    (typeof manage === 'object' ||
      (view && (botModals.has(view) || view === 'roomInfo' || view === 'members'))) &&
    !(view === 'share' || view === 'roomInfo' || view === 'members' ? rosterNow : bots).some(
      (b) => b.id === owner && (typeof manage !== 'object' || !b.hidden),
    )
  )
    modal()
}
const hasThreadDraft = (t?: Thread) => !!(t && (t.draft || t.files.length || t.links?.length || t.quoted))
let hostVersion = 0
let hostInitialized = false
async function loadHost(initial = false) {
  const version = ++hostVersion
  const started = captureHostVersion()
  const host = await window.hq.call('host', undefined)
  if (version !== hostVersion) return get().host
  if (initial && !hostInitialized) {
    hostInitialized = true
    if (macOrWindows(host.platform))
      void window.hq.call('gatewayTabs', {}).then(receiveGatewayTabs).catch(toast)
    if (isOpenClaw(host) && !existingSettings) pref(defaultRail(host))
  }
  const merged = mergeHostRead(host, started)
  set((s) => ({
    host: merged,
    ...(initial && merged.gatewayPrefill && !s.gatewayOpen ? { gatewayOpen: 'add' as const } : {}),
  }))
  return merged
}
export async function loadRoster(
  mode: 'boot' | 'refresh' | 'retry' | 'recover' | 'start' | 'poll' = 'refresh',
  boot?: number,
) {
  if (changingHandle) return
  const version = ++rosterVersion
  const stale = () => version !== rosterVersion || (boot !== undefined && boot !== bootGeneration)
  if (mode === 'retry' || mode === 'start' || mode === 'boot' || mode === 'refresh') {
    transportRetry = false
    reconnectPaused = false
  }
  if (mode !== 'poll') {
    ++rosterEpoch
    verifiedPreviews.clear()
    roomPreviews.clear()
  }
  setupPaused = false
  setupRequest = !get().bots.length && mode !== 'poll' ? crypto.randomUUID() : undefined
  if (mode !== 'poll')
    set({
      error: undefined,
      status: get().bots.length && get().status === 'online' ? 'online' : 'connecting',
    })
  try {
    if (!get().host) {
      const hostStarted = captureHostVersion()
      const fetchedHost = await window.hq.call('host', undefined)
      if (stale()) return
      if (!hostInitialized) {
        hostInitialized = true
        if (macOrWindows(fetchedHost.platform))
          void window.hq.call('gatewayTabs', {}).then(receiveGatewayTabs).catch(toast)
        if (isOpenClaw(fetchedHost) && !existingSettings) pref(defaultRail(fetchedHost))
      }
      const mergedHost = mergeHostRead(fetchedHost, hostStarted)
      set((s) => ({
        host: mergedHost,
        ...(mergedHost.gatewayPrefill && !s.gatewayOpen ? { gatewayOpen: 'add' as const } : {}),
      }))
    }
    const portraitRead = portraitHistory.begin(get().host?.gatewayId)
    const roster = await window.hq.call('roster', {
      restart: mode === 'retry' || mode === 'start',
      start: mode === 'start',
      setupId: setupRequest,
    })
    if (stale()) return
    // Read the negotiated catalog support and effective device permissions
    // after sign-in. Neither is known when the window first requests its host.
    const host = get().host
    if (
      isOpenClaw(host) &&
      (mode !== 'poll' ||
        !host?.clawCatalogs ||
        !!host.deviceReadOnly !== roster.some((bot) => bot.gatewayReadOnly))
    ) {
      await loadHost(false).catch(() => undefined)
      if (stale()) return
    }
    const previousBots = get().bots
    const oldById = new Map(previousBots.map((b) => [b.id, b]))
    const rows = isOpenClaw(host) ? roster : portraitHistory.roster(previousBots, roster, portraitRead)
    const bots = rows.map((b) => {
      const old = oldById.get(b.id)
      return {
        ...b,
        ...(b.avatarRevision && b.avatarRevision === old?.avatarRevision && old.avatarChecked
          ? { image: old.image, photo: old.photo, avatarChecked: mode === 'poll' }
          : b.photo && !b.avatarRevision
            ? { image: b.image ?? old?.image }
            : {}),
        preview:
          old && old.session === b.session && (!b.preview || old.lastActive >= b.lastActive)
            ? old.preview
            : b.preview,
        session: b.session || old?.session,
        unreadAt:
          old && old.session === b.session && old.lastActive >= b.lastActive ? old.unreadAt : b.unreadAt,
        lastActive: Math.max(old?.lastActive || 0, b.lastActive || 0),
      }
    })
    const present = new Set(bots.map((b) => b.id))
    for (const b of previousBots) if (!b.members && !present.has(b.id)) retireHandle(b.id)
    if (mode === 'poll') {
      const oldVisible = previousBots.filter((b) => !b.members)
      if (
        oldVisible.length !== bots.length ||
        bots.some((b, i) => b.id !== oldVisible[i]?.id || b.hidden !== oldVisible[i]?.hidden)
      )
        ++rosterEpoch
    }
    let existing = get().bots.filter((b) => b.members)
    const restoreRoom = get().active.startsWith('room:')
    const rooms = isOpenClaw(get().host)
      ? Promise.resolve([])
      : window.hq
          .rpc('default', 'groups.list', {})
          .then((res) => res.rooms.map(placedRoom))
          .catch(() => existing)
    if (restoreRoom) {
      existing = await rooms
      if (stale()) return
    }
    const rosterNow = [...bots, ...existing]
    const destination =
      bots.find((b) => b.id === get().active) ||
      existing.find((b) => b.id === get().active) ||
      bots.find((b) => !b.hidden) ||
      bots[0]
    if (!destination) {
      closeOrphanedBotModals([], [])
      reconnectPaused = true
      set({ bots: [] })
      throw Object.assign(
        new Error(isHQ(host)
          ? 'No Bots are available on this computer yet.'
          : 'No Bots are available on this OpenClaw gateway. Check your account access.'),
        {
          code: 'NO_AGENTS',
          nonRetryable: true,
          retryable: false,
        },
      )
    }
    noteRoster(host?.gatewayId)
    // Capture the pre-poll active snapshot before committing polled previews/timestamps.
    const prevActiveBot = previousBots.find((b) => b.id === destination.id)
    const prevActiveThread = current()
    // A removed profile must never retarget an open editor or history to the current chat.
    closeOrphanedBotModals(bots, rosterNow)
    const warm = current()?.cachedAt
    if (
      mode !== 'poll' ||
      !sameBots(get().bots, rosterNow) ||
      get().status !== 'online' ||
      get().error ||
      get().localBots.length ||
      get().localGuide ||
      get().installation
    ) {
      reconnectPaused = false
      set({
        bots: rosterNow,
        localBots: [],
        localGuide: false,
        installation: undefined,
        status: 'online',
        error: undefined,
      })
    }
    let openingActiveMain = false
    const sessionChanged =
      !!destination.session && !!prevActiveThread?.sid && destination.session !== prevActiveThread.sid
    if (
      !current() ||
      warm ||
      mode === 'retry' ||
      mode === 'recover' ||
      mode === 'start' ||
      mode === 'refresh' ||
      get().active !== destination.id
    ) {
      // A roster refresh behind a workspace must not leave a branch or drop an open reply.
      if (get().key.startsWith(keyFor(destination.id, 'draft-')) && current()) {
        // Local new-chat drafts have no session to resume yet.
      } else if (
        (mode === 'recover' || get().workspace || get().noChat || isOpenClaw(get().host)) &&
        current() &&
        get().active === destination.id
      ) {
        if (!current().submitting && !get().key.includes('::draft-')) {
          if (sessionChanged && !current().requested) {
            if (!hasThreadDraft(current())) {
              openingActiveMain = !get().workspace && !get().noChat
              void loadChat(get().key, true, undefined, false, false, destination.session)
            }
          } else {
            openingActiveMain = !current().requested && !get().workspace && !get().noChat
            void loadChat(get().key, true)
          }
        }
      } else {
        openingActiveMain =
          !destination.members &&
          !get().noChat &&
          !get().workspace &&
          !(get().active === destination.id && current()?.requested)
        void selectBot(
          destination.id,
          get().active === destination.id ? current()?.requested : undefined,
          true,
        )
      }
    } else if (
      mode === 'poll' &&
      prevActiveBot &&
      !prevActiveBot.members &&
      prevActiveThread?.sid &&
      !prevActiveThread.loading &&
      !prevActiveThread.cachedAt &&
      !prevActiveThread.running &&
      !prevActiveThread.requested &&
      !prevActiveThread.submitting &&
      get().key === keyFor(destination.id) &&
      (sessionChanged ||
        destination.lastActive > prevActiveBot.lastActive ||
        destination.preview !== prevActiveBot.preview ||
        destination.session !== prevActiveBot.session)
    ) {
      if (sessionChanged) {
        if (!hasThreadDraft(prevActiveThread)) {
          openingActiveMain = true
          void loadChat(get().key, true, undefined, false, false, destination.session)
        }
      } else {
        openingActiveMain = true
        void loadChat(get().key, true)
      }
    }
    if (mode !== 'poll') {
      const valid = () => get().status === 'online'
      void restoreAttachments(get, set, (key) => read('draft:' + key, ''), valid).catch(() => {
        if (valid()) toast('Unable to restore file selections. Check secure storage.')
      })
    }
    // Ready can precede roster verification, including an open draft with
    // quiet cached siblings or a running chat on a second profile.
    for (const profile of pendingReady) {
      if (profile === 'default' || bots.some((b) => b.id === profile)) resumeProfile(profile)
    }
    pendingReady.clear()
    const previewBots = bots.filter((b) => {
      if (openingActiveMain && b.id === destination.id) {
        if (!b.avatarChecked && (b.avatarRevision || (b.photo && !b.image))) void fetchPortrait(b, version)
        return false
      }
      if (mode === 'poll') {
        const last = verifiedPreviews.get(b.id)
        if (
          b.sessionStamp &&
          last &&
          last.stamp === b.sessionStamp &&
          oldById.get(b.id)?.session === b.session &&
          Date.now() - last.at < 180_000
        )
          return false
      }
      return true
    })
    const baseline =
      mode === 'poll' && prevActiveBot && !prevActiveBot.members
        ? { bot: prevActiveBot, thread: prevActiveThread }
        : undefined
    void refreshPreviews(
      previewBots.map((b) => b.id),
      new Map(previewBots.map((b) => [b.id, b])),
      baseline,
    )
    if (!restoreRoom)
      void rooms.then((rows) => {
        if (stale()) return
        const currentBots = get().bots
        const priorRooms = currentBots.filter((b) => b.members)
        if (!sameBots(priorRooms, rows))
          set((s) => ({ bots: [...s.bots.filter((b) => !b.members), ...rows] }))
      })
  } catch (error) {
    if (!stale()) {
      const message = errorText(error)
      const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
      const confirmedNoAgents = code === 'NO_AGENTS' || /^No Bots (?:found|are available)\b/i.test(message)
      if (isNonRetryable(error) || isTerminalErrorText(message) || confirmedNoAgents) reconnectPaused = true
      if (confirmedNoAgents) {
        closeOrphanedBotModals([], [])
        set({ bots: [] })
      }
      const recovery = get().bots.length
        ? undefined
        : await window.hq.call('localRoster', undefined).catch(() => undefined)
      if (!stale())
        set({
          status: 'offline',
          error: message,
          localBots: recovery?.bots ?? [],
          installation: recovery?.installation,
        })
    }
  } finally {
    if (version === rosterVersion) setupRequest = undefined
  }
}

async function roomPage(
  room_id: string,
  until: number,
  limit = 180,
  complete = false,
  state?: GroupState,
  previous?: Thread,
): Promise<Page & Pick<Chat, 'groupPause' | 'groupSource' | 'groupWindow'>> {
  const roomInfo = state?.room
  const identity =
    roomInfo &&
    JSON.stringify([
      room_id,
      roomInfo.authority_gateway_id,
      roomInfo.authority_epoch,
      roomInfo.revision,
      roomInfo.members,
      !!state?.app,
    ])
  const groupSource =
    roomInfo &&
    JSON.stringify([room_id, roomInfo.authority_gateway_id, roomInfo.authority_epoch, !!state?.app])
  const saved = previous?.groupWindow
  const canReuse =
    saved &&
    previous &&
    previous.sid === room_id &&
    saved.identity === identity &&
    !previous.error &&
    !previous.cachedAt &&
    !previous.rows.some((row) => row.delivery || row.sent) &&
    roomInfo?.latest_seq != null &&
    saved.seq <= until &&
    until - saved.seq <= limit
  if (canReuse && saved.seq === until) {
    return {
      groupSource,
      rows: previous.rows,
      next: previous.next,
      groupWindow: { ...saved, events: state?.change_events === true },
      groupPause: roomPause([], state?.driver_status, saved.pause),
    }
  }
  if (canReuse) limit = until - saved.seq
  const start = Math.max(0, until - limit)
  const log = await window.hq.rpc('default', 'groups.log', { room_id, since_seq: start, limit })
  if (
    roomInfo &&
    log.authority &&
    ((roomInfo.authority_gateway_id && log.authority.gateway_id !== roomInfo.authority_gateway_id) ||
      (roomInfo.authority_epoch != null && log.authority.epoch !== roomInfo.authority_epoch))
  )
    throw Error('The group changed while loading. Refresh the group and try again.')
  if (log.events.some((e) => e.room_id && e.room_id !== room_id))
    throw Error('This gateway returned history for a different group. Refresh the group and try again.')
  const contiguous =
    log.events.length === until - start && log.events.every((e, i) => e.seq === start + i + 1)
  if (canReuse && (!contiguous || log.has_more || (log.latest_seq != null && log.latest_seq !== until)))
    return roomPage(room_id, until, 180, false, state)
  // Older gateways can omit the beginning of the log (e.g. the room
  // creation event). Show an ordered suffix on a full legacy read, but
  // never use it as a delta checkpoint, pause signal or complete export.
  const legacyTail =
    !log.authority &&
    log.latest_seq == null &&
    !log.has_more &&
    log.events.length > 0 &&
    log.events.length < until - start &&
    log.events.every((e, i) => e.seq === until - log.events.length + i + 1)
  if (state && until > 0 && !contiguous && !legacyTail)
    throw Error('Group history is incomplete. Refresh the group and try again.')
  if (complete && !contiguous)
    throw Error('This gateway did not return the entire group history. Nothing was exported.')
  const room = state?.room ? roomBot(state.room) : get().bots.find((b) => b.id === 'room:' + room_id)
  const rows: Message[] = []
  for (const e of log.events) {
    if (e.seq > until && until > 0) continue
    const member = e.kind === 'message.member' || e.actor.kind === 'member'
    const actor = roomAuthor(room, e.actor)
    const author =
      actor.name ||
      (actor.profile && get().bots.find((b) => b.id === actor.profile && !b.members)?.name) ||
      e.actor.profile ||
      e.actor.id
    const base = {
      id: e.event_id,
      time: millis(e.created_at),
      roomThread: string(e.payload.thread_id) || e.event_id,
    }
    if (['message', 'message.member', 'message.user'].includes(e.kind)) {
      if (hiddenMessage(e.payload)) continue
      const body = displayText(e.payload)
      const memo = member ? undefined : groupMemoText(body)
      const text = member ? responseText(assistantText(e.payload, body)) : (memo ?? requestText(body))
      const files = roomAttachments(room_id, e.event_id, e.payload.attachments)
      if (!text && !files.length) continue
      rows.push({
        ...base,
        role: member ? 'assistant' : 'user',
        text,
        ...(memo ? { isVoiceMemo: true } : {}),
        files,
        author: member ? author : e.actor.id.startsWith('cron') ? 'Scheduled' : undefined,
        authorID: member ? actor.id : e.actor.id,
        ...rowReactions(e.payload),
      })
    } else if (e.kind === 'turn.failed' || e.kind === 'member.unavailable') {
      rows.push({
        ...base,
        role: 'error',
        author,
        text: string(e.payload.error || e.payload.reason) || 'This Bot couldn’t respond.',
      })
    } else if (e.kind === 'room.stop_requested') rows.push({ ...base, role: 'note', text: 'Stopped' })
  }
  const exact = contiguous && !log.has_more && (log.latest_seq == null || log.latest_seq === until)
  const pause = roomPauseSignal(log.events, canReuse ? saved.pause : undefined)
  const groupWindow =
    identity &&
    exact &&
    Number.isSafeInteger(roomInfo?.latest_seq) &&
    Number.isSafeInteger(roomInfo?.revision) &&
    until >= 0
      ? { identity, seq: until, pause, events: state?.change_events === true }
      : undefined
  return {
    rows: canReuse ? mergeMessages(previous.rows, rows) : rows,
    next: canReuse ? previous.next : start ? String(start) : undefined,
    groupSource,
    groupWindow,
    groupPause: state && exact ? roomPause([], state.driver_status, pause) : undefined,
  }
}
function withGroupDismissals(rows: Message[], group?: Chat['appGroup']) {
  for (const { anchor, receipt } of group?.dismissals ?? []) {
    if (rows.some((row) => row.id === anchor)) rows = insertReceipt(rows, receipt, anchor)
  }
  return rows
}
async function readRoom(profile: string, previous?: Thread): Promise<Chat> {
  const room_id = profile.slice(5)
  const state: GroupState = await window.hq.rpc('default', 'groups.state', { room_id })
  if (state.room?.room_id !== room_id || state.room.disbanded_at)
    throw Error('This group is no longer available.')
  const [page, methods] = await Promise.all([
    roomPage(room_id, state.room.latest_seq ?? 0, 180, false, state, previous),
    state.app
      ? appMethods
      : (previous?.groupMethods ??
        window.hq
          .rpc('default', 'groups.capabilities', {})
          .then((r) => r.methods)
          .catch(() => undefined)),
  ])
  const roomFiles = !!methods?.includes('groups.attachment.upload')
  const bot = get().bots.find((b) => b.id === profile)
  if (bot && state.room.revision !== bot.roomRevision) patchBot(profile, placedRoom(state.room))
  return {
    sid: room_id,
    ...page,
    rows:
      previous &&
      page.rows === previous.rows &&
      JSON.stringify(previous.appGroup?.dismissals) === JSON.stringify(state.app?.dismissals)
        ? page.rows
        : withGroupDismissals(
            page.rows.filter((row) => !previous?.appGroup?.dismissals?.some((d) => d.receipt.id === row.id)),
            state.app,
          ),
    roomFiles,
    queued: [],
    generation: 0,
    running: !!state.driver_status?.working,
    prompts: state.app?.prompts ?? [],
    appGroup: state.app
      ? {
          activity: state.app.activity,
          holds: state.app.holds,
          holdDetection: state.app.holdDetection,
          omitted: state.app.omitted,
          retry: state.app.retry,
          reconcile: state.app.reconcile,
          dismissals: state.app.dismissals,
        }
      : undefined,
    groupActions: state.driver_status?.pending_actions,
    groupMethods: methods,
    groupActivity: state.driver_status?.member_activity,
    groupError: state.driver_status?.last_error || undefined,
  }
}
async function historyPage(profile: string, sid: string, cursor: string) {
  return profile.startsWith('room:')
    ? roomPage(sid, Number(cursor))
    : window.hq.call('history', {
        profile,
        sid,
        cursor,
        ...(mainFor({ profile, sid, requested: sid }) && { sideThread: true }),
      })
}
let requestN = 0
const loading = new Map<string, number>()
const accountChanges = new Map<string, number>()
function sentOwner() {
  const host = get().host
  return JSON.stringify([
    host?.gatewayId,
    host?.favoriteAccountDigest,
    host?.account?.provider,
    host?.account?.user,
  ])
}
// Whose chats these are. A refresh must not change it, or lists blank while they reload.
export function sessionDirectoryScope(profile: string) {
  const { host, gatewayTabs } = get()
  return JSON.stringify([
    profile,
    stableGatewayScope(host, gatewayTabs?.id),
    !!host?.readOnly,
    handleEpochs.get(profile),
    accountChanges.get(profile),
  ])
}
// Changes when the same Bot may have newer chats. The rows already shown stay valid.
export function sessionDirectoryRevision(profile: string) {
  return JSON.stringify([rosterEpoch, previewEpochs.get(profile)])
}
const reloadAfter = new Set<string>()
const pendingSessionReload = new Map<string, string>()
const pendingReady = new Set<string>()
const resumes = new Map<string, { profile: string; sid?: string; urgent: boolean }>()
let resuming = 0
function urgentResume(key: string, t: Thread) {
  return (
    key === get().key ||
    key === get().reply?.key ||
    t.running ||
    (t.loading && !t.rows.length) ||
    t.error ||
    t.prompts.length ||
    t.queued.length ||
    t.promptDisconnected ||
    linkOf(t)?.[1].pendingNote ||
    t.rows.some((row) => row.delivery || row.pending)
  )
}
// A single queue spans profiles. Explicit navigation can bypass it, including
// when all workers are waiting on an unhealthy profile.
function drainResumes() {
  while (resuming < 3 && resumes.size) {
    const state = get()
    const key = [...resumes].find(([, ref]) => ref.urgent)?.[0] ?? resumes.keys().next().value!
    const ref = resumes.get(key)!
    resumes.delete(key)
    const t = state.threads[key]
    if (!t || t.profile !== ref.profile || t.sid !== ref.sid || loading.has(key)) continue
    if (t.submitting) {
      reloadAfter.add(key)
      continue
    }
    resuming++
    void loadChat(key, !t.loading, undefined, false, !urgentResume(key, t)).finally(() => {
      resuming--
      drainResumes()
    })
  }
}
function resumeProfile(profile: string) {
  const state = get()
  for (const [key, t] of Object.entries(state.threads)) {
    if (loading.has(key)) continue
    if (profile === 'default' && t.profile.startsWith('room:') && key === state.key) revalidate(key)
    if (t.profile !== profile || !(t.sid || t.error || (key === state.key && t.loading))) continue
    if (t.submitting) reloadAfter.add(key)
    else if (key === state.key) void loadChat(key, !t.loading)
    else resumes.set(key, { profile, sid: t.sid, urgent: !!urgentResume(key, t) })
  }
  drainResumes()
}
function revalidate(key: string) {
  const t = get().threads[key]
  if (!t) return
  if (loading.has(key) || t.submitting) reloadAfter.add(key)
  else {
    reloadAfter.delete(key)
    void loadChat(key, true)
  }
}
function finishLoad(key: string) {
  if (reloadAfter.has(key) && !loading.has(key) && !get().threads[key]?.submitting) {
    reloadAfter.delete(key)
    const nextSession = pendingSessionReload.get(key)
    pendingSessionReload.delete(key)
    if (get().status === 'online') {
      const latestThread = get().threads[key]
      const botSession =
        latestThread && !latestThread.requested && !key.includes('::draft-')
          ? get().bots.find((b) => b.id === latestThread.profile)?.session
          : undefined
      const targetSid = nextSession
        ? botSession && botSession !== nextSession
          ? botSession
          : nextSession
        : undefined
      if (targetSid && latestThread?.sid && targetSid !== latestThread.sid && hasThreadDraft(latestThread))
        return
      void loadChat(key, !latestThread?.loading, undefined, false, false, targetSid)
    }
  }
}
const openingPages = new Map<string, { key: string; request: number }>()
// Keep proof on the precise row array. A live edit or an offline restoration
// cannot inherit permission to skip a fresh transcript.
const verifiedPages = new WeakMap<Message[], string>()
const deferred = new Map<string, DeferredChat>()
type ChatFrame = Extract<DesktopEvent, { kind: 'chat' }>
const streamDeltas = new Map<string, ChatFrame[]>()
let streamFrame = 0
let streamFallback: ReturnType<typeof setTimeout> | undefined
let queuedChars = 0
function stopFrame() {
  if (streamFrame) cancelAnimationFrame(streamFrame)
  streamFrame = queuedChars = 0
  clearTimeout(streamFallback)
  streamFallback = undefined
}

function sameThreadMeta(a: Thread, b: Thread) {
  return (
    a.profile === b.profile &&
    a.sid === b.sid &&
    a.requested === b.requested &&
    a.title === b.title &&
    a.running === b.running &&
    a.submitting === b.submitting &&
    a.unread === b.unread &&
    a.archived === b.archived &&
    a.error === b.error &&
    a.loading === b.loading &&
    a.cachedAt === b.cachedAt &&
    a.readonly === b.readonly &&
    a.activity === b.activity &&
    a.cwd === b.cwd &&
    a.projectId === b.projectId &&
    a.draftProject?.id === b.draftProject?.id &&
    a.source === b.source &&
    a.prompts === b.prompts &&
    a.queued === b.queued &&
    a.groupActions === b.groupActions &&
    a.draft === b.draft &&
    a.draftTitle === b.draftTitle &&
    a.files === b.files &&
    a.links === b.links &&
    a.quoted === b.quoted &&
    a.branch === b.branch &&
    a.modelOverride === b.modelOverride &&
    a.modelSession === b.modelSession &&
    a.autoGuidance === b.autoGuidance &&
    a.roomFiles === b.roomFiles &&
    a.model === b.model &&
    a.provider === b.provider
  )
}

function flushDeltas(only?: string) {
  if (!streamDeltas.size) return
  let pending: [string, ChatFrame[]][]
  if (only) {
    const batch = streamDeltas.get(only)
    if (!batch?.length) return
    streamDeltas.delete(only)
    if (!streamDeltas.size) stopFrame()
    pending = [[only, batch]]
  } else {
    stopFrame()
    pending = [...streamDeltas.entries()]
    streamDeltas.clear()
  }
  set((state) => {
    let threads = state.threads
    let changed = false
    let metaOnly = true
    for (const [k, batch] of pending) {
      if (!batch.length) continue
      const old = threads[k]
      if (!old) continue
      const reduced = streamEvents(old, batch)
      if (reduced === old) continue
      const next =
        old.busyThread && !reduced.running
          ? { ...reduced, busyThread: undefined, returning: !old.busyThread.optedOut }
          : reduced
      if (!changed) {
        threads = { ...threads }
        changed = true
      }
      threads[k] = next
      if (
        metaOnly &&
        (!sameThreadMeta(old, next) ||
          stepLine(old) !== stepLine(next) ||
          batch.some((ev) => !isStreamDelta(ev)))
      )
        metaOnly = false
    }
    if (!changed) return state
    if (metaOnly) markStream(state.threads, threads)
    return { threads }
  })
}

function needsStream(item: ChatFrame) {
  return (
    item.type === 'message.complete' &&
    item.payload.text == null &&
    !Object.hasOwn(item.payload, 'display_content') &&
    !displayText(item.payload) &&
    !hiddenMessage(item.payload)
  )
}

function replay(key: string) {
  flushDeltas(key)
  const items = deferred.get(key)
  deferred.delete(key)
  if (!items) return
  const receipts: ChatFrame[] = []
  for (const item of items.events) {
    if (
      items.destination &&
      item.kind === 'chat' &&
      needsStream(item) &&
      item.sid === items.destination.sid &&
      item.profile === items.destination.profile
    ) {
      // Never finalize a prefix from before the gap. A matching verified
      // row, rather than the incomplete local buffer, can supply the notice.
      if (!['cancelled', 'canceled'].includes(string(item.payload.outcome))) receipts.push(item)
      receive({ ...item, payload: { ...item.payload, text: '' } })
    } else receive(item)
  }
  if (items.destination) recoverGap(items.destination, receipts)
}
function recoverGap({ profile, sid }: Pick<ChatFrame, 'profile' | 'sid'>, receipts: ChatFrame[]) {
  const target = eventKey(profile, sid)
  if (!target) return
  // A running snapshot can preserve a partial bubble from before a reported
  // gap. Its prefix cannot supply a later completion, even without more deltas.
  const thread = get().threads[target]
  if (thread?.sid === sid && thread.segmentBuffer && !thread.segmentBuffer.incomplete)
    update(target, { segmentBuffer: { ...thread.segmentBuffer, source: '', incomplete: true } })
  if (!receipts.length || loading.has(target) || get().threads[target]?.submitting) return revalidate(target)
  const account = accountChanges.get(profile)
  const gateway = get().host?.gatewayId
  void loadChat(target).then(() => {
    const state = get()
    const thread = state.threads[target]
    if (
      !thread ||
      thread.sid !== sid ||
      thread.profile !== profile ||
      thread.error ||
      thread.cachedAt ||
      thread.loading ||
      accountChanges.get(profile) !== account ||
      state.host?.gatewayId !== gateway ||
      isForeground(target, state, document.hasFocus() && !windowHidden())
    )
      return
    const visible =
      isOpenClaw(state.host) || profile.startsWith('room:')
        ? undefined
        : new Set(alertMessages(thread.rows).map((m) => m.id))
    const unread = new Set(unreadMessages(thread.rows).map((m) => m.id))
    const announced = new Set<string>()
    for (const event of receipts) {
      const stored = record(event.payload.persisted_turn).final_assistant_row_id
      const row = thread.rows.findLast(
        (m) =>
          (m.role === 'assistant' || m.update?.kind === 'job') &&
          !m.pending &&
          !m.commentary &&
          (typeof stored === 'number' ? m.id === 'row:' + stored : !!event.run && m.run === event.run),
      )
      if (!row || !row.text.trim() || announced.has(row.id) || (visible && !visible.has(row.id))) continue
      announced.add(row.id)
      if (thread.requested) {
        unseenSideReply(target, thread)
      } else if ((!visible || unread.has(row.id)) && !get().prefs.unread.includes(profile))
        pref({ unread: [...get().prefs.unread, profile] })
      notifyEvent(target, event, thread, row.text)
    }
  })
}
export async function loadChat(
  key: string,
  quiet = false,
  connect?: 'retry' | 'start',
  returning = false,
  background = false,
  sessionOverride?: string,
) {
  resumes.delete(key)
  flushDeltas(key)
  const thread = get().threads[key]
  if (!thread || thread.submitting || (!thread.sid && !sessionOverride && key.includes('::draft-'))) return
  if (loading.has(key)) {
    if (quiet && sessionOverride && !thread.requested && !key.includes('::draft-')) {
      pendingSessionReload.set(key, sessionOverride)
      reloadAfter.add(key)
    }
    return
  }
  // One OpenClaw socket serves all Bots. Reconnect through the roster so the
  // window and its open chats see the same device permissions and identity.
  if (connect && isOpenClaw(get().host) && get().status !== 'online') {
    if (get().status === 'offline') await loadRoster('retry')
    return
  }
  const { profile, requested } = thread
  const openSid = sessionOverride ?? (thread.sid || requested)
  const id = ++requestN
  const asked = Date.now()
  const account = accountChanges.get(profile)
  reloadAfter.delete(key)
  pendingSessionReload.delete(key)
  loading.set(key, id)
  if (!quiet) update(key, { loading: true, error: undefined, openingRows: undefined })
  const hermes = !profile.startsWith('room:') && !isOpenClaw(get().host)
  const opening =
    hermes && !quiet && !thread.rows.length && !thread.cachedAt && !thread.branch
      ? crypto.randomUUID()
      : undefined
  if (opening) openingPages.set(opening, { key, request: id })
  const historyToken =
    returning &&
    hermes &&
    !sessionOverride &&
    thread.sid &&
    !thread.readonly &&
    !thread.error &&
    !thread.running &&
    !thread.prompts.length &&
    !thread.queued.length &&
    !thread.rows.some((m) => m.delivery || m.pending || m.sent)
      ? verifiedPages.get(thread.rows)
      : undefined
  let reveal: ReturnType<typeof setTimeout> | undefined
  try {
    const chat = profile.startsWith('room:')
      ? await readRoom(profile, quiet ? thread : undefined)
      : await window.hq.call('open', {
          profile,
          sid: openSid,
          connect,
          showCards: get().prefs.richCards,
          ...(hermes && mainFor({ profile, sid: openSid, requested }) && { sideThread: true }),
          ...(opening && { opening }),
          ...(historyToken && { historyToken }),
          ...(background && hermes && { background }),
        })
    if (loading.get(key) !== id) return
    if (chat.subscriptionOnly) {
      if (!background || chat.sid !== thread.sid) throw Error('Reopen this chat to refresh it.')
      update(key, {
        loading: false,
        cachedAt: thread.cachedAt ?? Date.now(),
        seq: chat.seq,
        epoch: chat.epoch,
        generation: chat.generation,
      })
      if (get().key === key || get().reply?.key === key) reloadAfter.add(key)
      return
    }
    if (chat.reuseHistory) {
      if (!historyToken || chat.historyToken !== historyToken || chat.sid !== thread.sid)
        throw Error('The conversation changed. Refresh this chat.')
      chat.rows = thread.rows
      chat.next = thread.next
    }
    if (opening && chat.sid && chat.rows.length && !get().threads[key]?.openingRows) {
      const sid = chat.sid
      reveal = setTimeout(() => showOpeningPage(opening, profile, sid, publicRows(chat.rows)), 100)
    }
    if (
      profile.startsWith('room:') &&
      chat.rows === thread.rows &&
      !thread.prompts.length &&
      !chat.prompts.length &&
      thread.running === chat.running &&
      thread.groupPause === chat.groupPause &&
      thread.groupError === chat.groupError &&
      thread.roomFiles === chat.roomFiles &&
      JSON.stringify([
        thread.groupActions,
        thread.groupActivity,
        thread.appGroup,
        thread.groupMethods,
        thread.groupWindow,
      ]) ===
        JSON.stringify([
          chat.groupActions,
          chat.groupActivity,
          chat.appGroup,
          chat.groupMethods,
          chat.groupWindow,
        ])
    )
      return
    const review = chat.sid
      ? await window.hq.call('recoveryReview', { profile, sid: chat.sid }).catch(() => {
          toast('Unable to check unconfirmed messages. Review this chat before resending.')
        })
      : undefined
    if (loading.get(key) !== id || get().threads[key]?.submitting) return
    const isMainThread = !requested && !key.includes('::draft-')
    const isSuperseded = () => {
      if (!isMainThread || !chat.sid) return false
      if (!quiet && !sessionOverride && !pendingSessionReload.has(key)) return false
      const currentBotSession = get().bots.find((b) => b.id === profile)?.session
      return (
        !!currentBotSession &&
        currentBotSession !== chat.sid &&
        (currentBotSession !== openSid || pendingSessionReload.has(key))
      )
    }
    const queueSupersedingSession = () => {
      const latestSession = get().bots.find((b) => b.id === profile)?.session
      if (latestSession) {
        pendingSessionReload.set(key, latestSession)
        reloadAfter.add(key)
      }
    }
    const shouldAbortDraftSwap = (old?: Thread) =>
      !!(quiet && isMainThread && old?.sid && chat.sid && chat.sid !== old.sid && hasThreadDraft(old))
    if (isSuperseded()) {
      queueSupersedingSession()
      return
    }
    if (shouldAbortDraftSwap(get().threads[key])) return
    const arrived = new Set(review?.accepted)
    for (const confirmed of arrived) forgetRetry(confirmed)
    const restored: Message[] = []
    for (const { payload, time, admission } of review?.waiting ?? []) {
      if (
        payload.profile !== profile ||
        !chat.sid ||
        payload.sid !== chat.sid ||
        removedSends.has(payload.id)
      )
        continue
      if (isHQ(get().host)) {
        // One still going out is no longer in doubt, and one the saved chat has arrived.
        if (openSends.has(payload.id)) continue
        if (chat.rows.some((row) => row.role === 'user' && row.run === payload.id)) {
          forgetRetry(payload.id)
          void window.hq.call('recoveryRemove', { profile, id: payload.id }).catch(() => {})
          continue
        }
      }
      retries.set(payload.id, payload)
      restored.push({
        id: payload.id,
        role: 'user',
        time,
        files: payload.files,
        ...(voiceRecordMessage(payload.text) ?? { text: requestText(payload.text) }),
        ...(payload.replyTo ? replyRow(payload.replyTo) : {}),
        // HQ's own Bots know each message by its ID, so sending it again is always safe.
        delivery: isHQ(get().host) ? 'failed' : 'unknown',
        run: isHQ(get().host) ? payload.id : admission,
        roomThread: payload.roomThread,
      })
    }
    for (const [id, { sid, message }] of unsent)
      if (sid === chat.sid && !restored.some((m) => m.id === id)) restored.push(message)
    let committed = false
    update(key, (old) => {
      if (isSuperseded()) {
        queueSupersedingSession()
        return old
      }
      if (shouldAbortDraftSwap(old)) return old
      committed = true
      const same = chat.sid === old.sid
      const pending = same
        ? old.rows.filter((m) => (m.delivery === 'failed' || m.delivery === 'unknown') && !arrived.has(m.id))
        : []
      for (const item of restored) {
        const prior = pending.find((p) => p.id === item.id)
        if (!prior) pending.push(item)
        else if (item.files?.some((f) => f.missing))
          pending[pending.indexOf(prior)] = { ...prior, files: item.files }
      }
      pending.sort((a, b) => a.time - b.time)
      let rows = chat.rows
      const first = rows[0]?.id
      if (chat.reuseHistory && old.rows !== thread.rows) rows = old.rows
      // A reconnect or a message that arrives mid-read clears the reusable
      // window. The earlier rows still belong to the same group.
      const compatible =
        !profile.startsWith('room:') || !old.groupSource || old.groupSource === chat.groupSource
      let index =
        same && compatible && first && !chat.reuseHistory ? old.rows.findIndex((m) => m.id === first) : -1
      // A new connection revoked the old preview capabilities. Preserve the
      // fresh page cursor so Earlier can retrieve newly authorized tickets.
      if (
        index > 0 &&
        (thread.loading || thread.cachedAt) &&
        old.rows.some((m, i) => i < index && m.files?.some((f) => f.thumbnail))
      )
        index = -1
      if (index > 0)
        rows = mergeMessages(
          old.rows
            .slice(0, index)
            .filter(
              (m) =>
                m.id.startsWith('row:') ||
                m.id.startsWith('entry:') ||
                (profile.startsWith('room:') && !m.delivery),
            ),
          rows,
        )
      const continuing =
        same && chat.running && chat.generation === old.generation && chat.epoch === old.epoch
      const partial = continuing ? old.rows.filter((m) => m.pending && !m.id.startsWith('row:')) : []
      const local = isHQ(get().host)
      const streamed = local
        ? sentRows(
            [
              ...(same ? old.rows : []).filter((m) => continuing || m.role === 'user'),
              ...restored.filter((item) => !same || !old.rows.some((m) => m.id === item.id)),
            ],
            rows,
            (m) =>
              m.delivery === 'failed' ||
              openSends.has(m.id) ||
              (settledSends.get(m.id) ?? 0) >= asked ||
              (!!m.waiting && chat.running),
          )
        : partial.length || pending.length
          ? mergeMessages(rows, [...partial, ...pending])
          : rows
      // A message on its way has already started the reply, also when this page was read just before it.
      const running = chat.running || (local && same && old.running && old.rows.some((m) => openSends.has(m.id)))
      const liveRows = mergeSentHistory(old, chat, sentOwner(), streamed)
      if (
        chat.historyToken &&
        !partial.length &&
        !pending.length &&
        !liveRows.some((row) => row.sent) &&
        liveRows === chat.rows
      )
        verifiedPages.set(liveRows, chat.historyToken)
      const prompts = chat.prompts.map((q) =>
        withToolExplanation(q, liveRows, continuing ? old.turn?.id : undefined),
      )
      return {
        ...old,
        ...chat,
        usage: account === accountChanges.get(profile) ? chat.usage : undefined,
        source:
          mergeSession(same || old.requested === chat.sid ? chatOrigin(old) : undefined, chatOrigin(chat))
            .source ?? undefined,
        helpers: same ? old.helpers : undefined,
        todoRun:
          chat.todoRun || (same && old.todos?.revision === chat.todos?.revision ? old.todoRun : undefined),
        cachedAt: undefined,
        promptDisconnected: false,
        prompts: same
          ? prompts.map((q) =>
              restoreQuestion(
                old.prompts.find((p) => p.id === q.id && p.rpc === q.rpc),
                q,
              ),
            )
          : prompts,
        rows: liveRows,
        openingRows: undefined,
        next: index > 0 || chat.reuseHistory ? old.next : chat.next,
        running,
        activity: running ? (continuing ? old.activity : undefined) || 'Thinking…' : undefined,
        loading: false,
        error: undefined,
        readonly: chat.readonly,
        locked: chat.locked,
        streamId: continuing ? old.streamId : undefined,
        segmentBuffer: continuing ? old.segmentBuffer : undefined,
        turn: continuing ? old.turn : undefined,
        pendingThought: continuing ? old.pendingThought : undefined,
        waitingReason: continuing ? old.waitingReason : undefined,
        thinkingSince: continuing ? old.thinkingSince : undefined,
        thinkingMs: continuing ? old.thinkingMs : undefined,
        compacting: continuing ? old.compacting : undefined,
      }
    })
    if (!committed) return
    if (requested && isForeground(key, get(), document.hasFocus() && !windowHidden())) noteSeen(key)
    if (!requested && !key.includes('::draft-')) {
      const rows = get().threads[key]?.rows ?? chat.rows
      const last = lastShownMessage(rows, profile.startsWith('room:'))
      // An open but covered room already read the new rows. Notify from
      // that verified delta, without fetching a second preview transcript.
      // App-run rooms change revision on every append and cap their log.
      // Verify the source and compare the actual tail independently of the
      // stricter revision/sequence check used to reuse a hosted transcript.
      const sameAppRoom =
        thread.appGroup && chat.appGroup && thread.groupSource && thread.groupSource === chat.groupSource
      const advanced =
        thread.groupWindow &&
        chat.groupWindow &&
        thread.groupWindow.identity === chat.groupWindow.identity &&
        chat.groupWindow.seq > thread.groupWindow.seq
      if (
        chat.groupWindow &&
        (sameAppRoom || advanced) &&
        get().active === profile &&
        !get().noChat &&
        !isForeground(key, get(), document.hasFocus() && !windowHidden())
      ) {
        const member = rows.findLast((row) => row.role === 'assistant' || row.role === 'user')
        const room = get().bots.find((bot) => bot.id === profile)
        const prior =
          sameAppRoom && thread.rows.findLast((row) => row.role === 'assistant' || row.role === 'user')
        if (
          room &&
          member?.role === 'assistant' &&
          (!prior || member.time >= prior.time) &&
          !thread.rows.some((row) => row.id === member.id)
        )
          notifyRoom(room, member)
      }
      const lastTime = chat.rows.at(-1)?.time ?? 0
      const currentBotSession = get().bots.find((b) => b.id === profile)?.session
      const keepNewerSession =
        !!openSid && chat.sid === openSid && !!currentBotSession && currentBotSession !== openSid
      patchBot(profile, {
        preview: short(cleanPreviewText(last?.text), 200),
        unreadAt:
          profile.startsWith('room:') || isOpenClaw(get().host) ? undefined : unreadTime(rows, !!chat.next),
        ...(lastTime > 0
          ? { lastActive: Math.max(get().bots.find((b) => b.id === profile)?.lastActive || 0, lastTime) }
          : {}),
        ...(!keepNewerSession ? { session: chat.sid } : {}),
      })
      // A reply can arrive with this read instead of its live event. In front it
      // is seen now, without waiting for the next focus. Keep a manual mark.
      const state = get(),
        bot = state.bots.find((b) => b.id === profile),
        open = state.threads[key]
      if (
        bot &&
        open &&
        !open.loading &&
        !open.error &&
        !open.cachedAt &&
        !state.prefs.unread.includes(profile) &&
        hasUnread(bot, state.prefs) &&
        isForeground(key, state, document.hasFocus() && !windowHidden())
      )
        markSeen(profile)
    }
  } catch (e) {
    // A disconnect can drop this load before its own request fails. Show the
    // failure unless a newer load has replaced it.
    if (loading.get(key) === id || (!quiet && !loading.has(key) && get().threads[key]?.loading))
      update(key, {
        loading: false,
        openingRows: undefined,
        error: errorText(e),
        locked: lockedDetail(errorText(e)),
      })
  } finally {
    clearTimeout(reveal)
    if (opening) openingPages.delete(opening)
    if (loading.get(key) === id) {
      loading.delete(key)
      replay(key)
      finishLoad(key)
    }
  }
}
/** HQ's own Bots change a chat in one step: the message goes, and what replaces it is already sent. */
async function reviseOwn(key: string, mid: string, action: TurnAction, text: string, thread: Thread, id: string) {
  const reason = turnBlocker(thread, action)
  if (reason) throw Error(reason)
  if (!turnBoundary(thread, mid, action, true)) throw Error('Select a saved request in this conversation.')
  const target = thread.rows.find((m) => m.id === mid)
  if (action === 'edit' && !text.trim() && !target?.files?.length) throw Error('Enter a message before sending.')
  const way = action === 'regenerate' ? 'again' : action === 'rewind' ? 'back' : 'edit'
  let current = thread
  let row = target
  // A message sent since the chat was opened gets its lasting id when the chat is read again.
  if (way !== 'again' && !ownTarget(row)) {
    await loadChat(key, true)
    current = get().threads[key]
    row = current?.sid === thread.sid ? ownAgain(thread.rows, mid, current.rows) : undefined
    if (!ownTarget(row) || current.revision === undefined || current.running)
      throw Error('This conversation changed. Refresh it and review the turn again.')
  }
  const { profile, sid, revision, generation } = current
  update(key, { submitting: true })
  let result
  try {
    result = await window.hq.call('sessionAction', {
      action: 'revise',
      way,
      profile,
      sid: sid!,
      ...(way === 'again' ? {} : { target: ownTarget(row) }),
      ...(way === 'edit' ? { text: text.trim() } : {}),
      ...(way === 'back' ? {} : { id }),
      // One that was not sent is only here.
      lastSent: current.rows.findLast((m) => m.role === 'user' && !m.waiting && !m.delivery && !!m.run)?.run,
      revision: revision!,
      generation,
    })
  } finally {
    update(key, { submitting: false })
    replay(key)
  }
  if (get().threads[key]?.sid !== sid) return
  if (way === 'back') {
    if (result.text && !get().threads[key].draft) setDraft(result.text, key)
    if (result.files?.length) toast(uiText('Add these files again if you need them: ') + result.files.join(', '))
  }
  await loadChat(key, true)
}
export async function reviseTurn(
  key: string,
  mid: string,
  action: TurnAction,
  text: string,
  expected: Pick<Thread, 'sid' | 'revision' | 'generation'>,
  command?: { count: number; retry: boolean; draft: string },
  request: string = crypto.randomUUID(),
) {
  const thread = get().threads[key]
  if (
    get().key !== key ||
    !thread?.sid ||
    thread.revision === undefined ||
    expected.sid !== thread.sid ||
    expected.revision !== thread.revision ||
    expected.generation !== thread.generation ||
    loading.has(key)
  )
    throw Error('This conversation changed. Refresh it and review the turn again.')
  const { profile, sid, revision, generation } = thread
  if (get().status !== 'online' || get().recording || lockedSession(profile, sid))
    throw Error('Reconnect and finish any active work first.')
  if (command && (thread.draft !== command.draft || slashTurn(thread, command.count)?.target.id !== mid))
    throw Error('Review the command and the original draft again.')
  if (get().host?.hqCan?.rewind) return reviseOwn(key, mid, action, text, thread, request)
  const reason = turnBlocker(command ? { ...thread, draft: '' } : thread)
  if (reason) throw Error(reason)
  const boundary = turnBoundary(thread, mid, action)
  if (!boundary) throw Error('Select a saved request in this conversation.')
  const prompt = command || action === 'regenerate' ? boundary.target.text : text.trim()
  if (action !== 'rewind' && !prompt) throw Error('Enter a message before sending.')
  update(key, { submitting: true })
  let result
  try {
    result = await window.hq.call('sessionAction', {
      action: 'rewind',
      profile,
      sid,
      row: boundary.row,
      ...(command && { replay: { count: command.count, text: prompt } }),
      revision,
      generation,
    })
  } finally {
    update(key, { submitting: false })
    replay(key)
  }
  // The rewind and the replacement turn are separate Hermes operations. Keep
  // the reviewed replacement as a recoverable draft until the fresh head loads.
  const same = get().threads[key]
  if (same?.sid !== sid) return
  if (action !== 'rewind' && same.draft === (command?.draft ?? '')) setDraft(prompt, key)
  update(key, { rows: thread.rows.slice(0, boundary.start), next: undefined, revision: undefined })
  if (!thread.requested) patchBot(profile, { preview: '', lastActive: 0, unreadAt: undefined })
  await loadChat(key)
  const head = get().threads[key]
  if (action === 'rewind' || (command && !command.retry)) return
  if (
    get().key !== key ||
    head?.sid !== sid ||
    head.revision !== result.revision ||
    head.generation !== result.generation ||
    head.draft !== prompt ||
    head.readonly ||
    head.error ||
    head.running ||
    head.submitting ||
    head.held ||
    head.links?.length ||
    head.queued.length ||
    head.prompts.length ||
    head.files.length ||
    head.quoted ||
    get().status !== 'online'
  ) {
    toast('Chat rewound. Review the draft before sending.')
    return
  }
  await send(prompt, false, undefined, key)
}
export async function openDelivery(profile: string, sid: string, unread = true) {
  await selectBot(profile, sid)
  const thread = current()
  if (
    !unread ||
    thread?.profile !== profile ||
    thread.sid !== sid ||
    thread.error ||
    get().host?.readOnly ||
    get().status === 'offline'
  )
    return
  try {
    await markDelivery(profile, sid, true)
  } catch {
    toast('Opened the result. Hermes could not confirm it was marked read. Check Inbox to retry.')
  }
}
export async function selectBot(
  profile: string,
  sid?: string,
  force = false,
  origin?: SessionOrigin,
  fromDirectory = false,
) {
  if (fromDirectory && get().recording) return toast('Finish recording before switching chats.')
  if (typeof window !== 'undefined' && window.hq?.utility) {
    await window.hq.windowAction({ action: 'focusOwner', intent: { type: 'chat', profile, sid } })
    return
  }
  if (sid && lockedSession(profile, sid))
    return toast('This chat is being updated. Wait or undo the deletion first.')
  if (get().workEdit && activeBot())
    return guardWorkspace(() => void selectBot(profile, sid, force, origin, fromDirectory))
  const guard = get().guardBotInfoClose
  if (guard && activeBot() && !(await guard())) return
  const known = sid
    ? Object.entries(get().threads).find(([, t]) => t.profile === profile && t.sid === sid)
    : undefined
  const key = known?.[0] ?? keyFor(profile, sid)
  flushDeltas(key)
  const old = get().threads[key]
  const initial = old ?? { ...emptyThread(profile, sid), draft: read('draft:' + key, '') }
  const thread =
    sid && origin && (runKind(origin) || outsideChat(origin))
      ? { ...initial, source: mergeSession(origin, chatOrigin(initial)).source ?? undefined }
      : initial
  const change = () =>
    set((s) => ({
      ...(ownDetails(s.host) &&
      s.info !== 'sessions' &&
      typeof s.prefs.inspectorVisible?.[key] === 'boolean' &&
      s.prefs.inspectorVisible[key] !== s.prefs.inspector
        ? { prefs: { ...s.prefs, inspector: s.prefs.inspectorVisible[key] } }
        : {}),
      workspace: undefined,
      ...(fromDirectory ? { sessionPanel: 'open' as const } : {}),
      ...(key !== s.key ? leaveEmptyDraft(s) : {}),
      sessionOrigin: undefined,
      noChat: false,
      active: profile,
      key,
      browserOpen: false,
      reply: undefined,
      ...(ownDetails(s.host) && s.info !== 'sessions'
        ? { info: s.prefs.inspectorPages?.[key] ?? (s.info === 'helpers' ? 'activity' : s.info) }
        : {}),
      threads: { ...s.threads, [key]: thread },
      manage: false,
      // A linked Bot's chat opened while the Bots were still loading stays open once they arrive.
      ...(force && s.modal === 'linkedChat' ? {} : { modal: undefined, target: undefined }),
      sidebarOpen: false,
      floatInfo: false,
      find: false,
      sectionName: undefined,
      focusMessage: undefined,
    }))
  // A background roster refresh must leave the user's current control alone.
  if (force) change()
  else showConversation(change)
  markSeen(profile, Date.now(), false, true)
  if (thread.requested && isForeground(key, get(), document.hasFocus() && !windowHidden())) noteSeen(key)
  if (get().status === 'offline' && old?.cachedAt) return
  if (!old || force || old.error || old.cachedAt || (old.requested && !old.sid)) await loadChat(key)
  else if (!old.running && !old.submitting) void loadChat(key, true, undefined, true)
}
export function openPhone(key: string, proposal?: string, call?: string) {
  const { threads, host } = get()
  const t = threads[key]
  if (key !== get().key || !t?.sid || host?.engine === 'openclaw' || t.profile !== get().active)
    return toast('Open the original chat for this call.')
  set({
    modal: 'phone',
    phoneRequest: { key, sid: t.sid, profile: t.profile, proposal, call },
    target: t.profile,
  })
}
export async function returnToCall(scope: import('./shared/phone').PhoneScope, id: string) {
  if (window.hq.utility) {
    await window.hq.windowAction({
      action: 'focusOwner',
      intent: {
        type: 'phone',
        profile: scope.profile,
        sid: scope.sid,
        call: id,
      },
    })
    return
  }
  await selectBot(scope.profile, scope.sid)
  const { threads, key } = get(),
    t = threads[key]
  if (
    !get().modal &&
    !get().gatewayOpen &&
    !get().recording &&
    t?.profile === scope.profile &&
    t.sid === scope.sid
  )
    openPhone(key, undefined, id)
}
export function newChat() {
  newChatFor(get().active)
}
// Row menus supply their Bot, not the focused chat; all entry points share the same guards and draft path.
export function newChatFor(profile: string) {
  if (get().host?.readOnly) return toast(readOnlyMessage)
  if (get().workEdit) return guardWorkspace(() => newChatFor(profile))
  if (profile.startsWith('room:')) return modal('group')
  startDraft(profile)
}
export function newDraftKey(profile: string, project?: string) {
  return keyFor(profile, project ? 'draft-project-' + encodeURIComponent(project) : 'draft-new')
}
export function nameDraft(key: string, name: string) {
  const { host, threads } = get()
  const draft = threads[key]
  if (
    !draft ||
    key !== newDraftKey(draft.profile, draft.draftProject?.id) ||
    draft.requested ||
    draft.sid ||
    draft.submitting ||
    draft.readonly ||
    host?.readOnly ||
    isOpenClaw(host)
  )
    throw Error('Reopen the draft before naming it.')
  const draftTitle = name.trim() ? chatTitle(name) : undefined
  if (draftTitle) localStorage.setItem(draftTitleKey(key), JSON.stringify(draftTitle))
  else localStorage.removeItem(draftTitleKey(key))
  forgetMetadata(draftTitleKey(key))
  update(key, { title: draftTitle || draft.draftProject?.name || 'New chat', draftTitle })
}
function newDraft(profile: string, project?: Thread['draftProject']) {
  const key = newDraftKey(profile, project?.id)
  const draftTitle = readDraftTitle(key)
  const open = get().threads[key]
  return {
    ...(get().threads[key] ?? {
      ...emptyThread(profile),
      modelOverride: projectModel(profile, project?.key),
    }),
    // The saved copy of a message that is still sending is not a new draft.
    draft:
      open?.submitting || open?.rows.some((m) => m.delivery)
        ? open.draft
        : open?.draft || read('draft:' + key, ''),
    draftTitle,
    title: draftTitle || project?.name || 'New chat',
    draftProject: project,
    requested: undefined,
  }
}
// A new chat to try a setting in, with the model chosen there. It keeps an unsent draft.
export function openModelChat(profile: string, model?: { provider: string; id: string }) {
  const { discardWork, recording, gatewayOpen, bots, threads } = get()
  if (discardWork || recording || gatewayOpen)
    return toast(uiText('Finish the open action in this window first.'))
  if (!bots.some((b) => b.id === profile && !b.members)) return toast(uiText('Choose an available Bot.'))
  const key = newDraftKey(profile)
  const draft = threads[key]
  if (
    read('draft:' + key, '') ||
    (draft &&
      (draft.draft ||
        draft.draftTitle ||
        draft.files.length ||
        draft.links?.length ||
        draft.rows.length ||
        draft.quoted ||
        draft.submitting))
  )
    return toast(uiText('This Bot has an unsent new chat. Finish it first to keep both drafts.'))
  startDraft(profile, '', undefined, false, model && { provider: model.provider, model: model.id })
}
// Workspace suggestions open for review. They never send a turn or replace unsent work.
function projectModel(profile: string, key?: string) {
  if (!key) return
  const defaults = record(record(get().prefs.sessionPrefs.projectNewChat)[key])
  const bot = get().bots.find((b) => b.id === profile)
  const model = string(defaults.model) || (defaults.reasoning ? bot?.model : undefined)
  if (model)
    return {
      model,
      provider: string(defaults.provider) || (!defaults.model ? bot?.provider : undefined),
      reasoning: string(defaults.reasoning) || undefined,
    }
}
function leaveEmptyDraft(s: State) {
  const t = s.threads[s.key]
  if (
    !s.sessionOrigin ||
    s.sessionOrigin.key === s.key ||
    !t ||
    s.key !== newDraftKey(t.profile) ||
    t.draft ||
    t.draftTitle ||
    t.files.length ||
    t.links?.length ||
    t.modelOverride ||
    t.quoted ||
    t.running ||
    t.submitting ||
    t.rows.length ||
    s.windowTabs.some((tab) => tab.draftKey === s.key && tab.pinned)
  )
    return
  return {
    windowTabs: s.windowTabs.filter((tab) => tab.draftKey !== s.key),
    windowHistory: filterHistory(s.windowHistory, (route) => route.draftKey !== s.key),
  }
}

export function openSessionDraft() {
  const s = get()
  if (s.host?.readOnly) return toast(readOnlyMessage)
  if (s.recording) return toast('Finish recording before switching chats.')
  if (s.workEdit) return guardWorkspace(openSessionDraft)
  if (s.guardBotInfoClose) return void guardBotInfo(openSessionDraft)
  const profile = mainBotProfile(s.bots, s.prefs.newChatKey?.profile)
  if (profile && !s.sessionPrompt) return startDraft(profile, '', undefined, 'landing')
  showConversation(() =>
    set({
      ...leaveEmptyDraft(s),
      sessionOrigin: s.sessionOrigin ?? { key: s.key, noChat: s.noChat },
      sessionPanel: 'open',
      noChat: true,
      sidebarOpen: false,
      workspace: undefined,
      modal: undefined,
      browserOpen: false,
      manage: false,
      reply: undefined,
      floatInfo: false,
      find: false,
      target: undefined,
    }),
  )
}

// Change the destination of one local draft. A different Bot never inherits
// the previous Bot's project, file grants, browser, or model override.
export function changeSessionDraft(key: string, profile: string, project?: Thread['draftProject']) {
  const s = get()
  const from = s.threads[key]
  if (
    s.key !== key ||
    !s.sessionPanel ||
    s.workspace ||
    s.host?.readOnly ||
    s.recording ||
    !s.bots.some((bot) => bot.id === profile && !bot.hidden && !bot.members)
  )
    return
  if (s.noChat && s.sessionOrigin) return startDraft(profile, s.sessionPrompt, undefined, 'landing')
  if (
    !from ||
    key !== newDraftKey(from.profile, from.draftProject?.id) ||
    from.submitting ||
    from.sid ||
    from.rows.length ||
    from.quoted ||
    from.running ||
    from.readonly ||
    from.requested
  )
    return
  const nextKey = newDraftKey(profile, project?.id)
  if (nextKey === key) return focusConversation()
  const next = newDraft(profile, project)
  const attached = !!(from.files.length || from.links?.length)
  // A model picked by hand stays when only the project changes.
  if (
    from.profile === profile &&
    from.modelOverride &&
    JSON.stringify(from.modelOverride) !== JSON.stringify(projectModel(profile, from.draftProject?.key))
  )
    next.modelOverride = from.modelOverride
  if (from.profile !== profile && attached) return toast('Remove attachments before changing Bots.')
  if (
    next.submitting ||
    next.running ||
    next.rows.length ||
    next.readonly ||
    next.sid ||
    ((from.draft || from.draftTitle || attached) &&
      (next.draft || next.draftTitle || next.files.length || next.links?.length || next.quoted))
  )
    return toast('That destination already has a draft. Finish it first to keep both drafts.')
  if (from.draft) next.draft = from.draft
  if (from.draftTitle) next.title = next.draftTitle = from.draftTitle
  if (attached) {
    next.files = from.files
    next.links = from.links
  }
  try {
    if (from.draft) localStorage.setItem('hq.draft:' + nextKey, JSON.stringify(from.draft))
    if (from.draftTitle) localStorage.setItem(draftTitleKey(nextKey), JSON.stringify(from.draftTitle))
    localStorage.removeItem('hq.draft:' + key)
    localStorage.removeItem(draftTitleKey(key))
  } catch {
    return toast('Could not move the local draft. Keep this chat open and try again.')
  }
  forgetMetadata(draftTitleKey(key))
  forgetMetadata(draftTitleKey(nextKey))
  const tab = { profile, draftKey: nextKey, title: next.title }
  showConversation(() =>
    set((state) => {
      const threads = { ...state.threads, [nextKey]: next }
      delete threads[key]
      return {
        key: nextKey,
        active: profile,
        threads,
        windowTabs: rememberWindowTab(state.windowTabs, tab, key),
        windowHistory: {
          ...state.windowHistory,
          history: state.windowHistory.history.map((route) =>
            route.draftKey === key ? { ...route, ...tab } : route,
          ),
        },
      }
    }),
  )
  if (attached) {
    void persistFiles(nextKey, profile, next.files, toast, next.links).then((saved) => {
      if (saved && !get().threads[key]) void persistFiles(key, profile, [], toast)
    })
  }
  pref({ last: profile, openDraft: { profile, project } })
}

export function startDraft(
  profile: string,
  text = '',
  project?: Thread['draftProject'],
  fromDirectory: boolean | 'landing' = false,
  model?: Thread['modelOverride'],
) {
  if (fromDirectory && get().recording) return toast('Finish recording before switching chats.')
  if (typeof window !== 'undefined' && window.hq?.utility) {
    void window.hq
      .windowAction({ action: 'focusOwner', intent: { type: 'draft', profile, text } })
      .catch(toast)
    return
  }
  if (!get().bots.some((b) => b.id === profile && !b.members)) return toast('Choose an available Bot.')
  if (get().workEdit) return guardWorkspace(() => startDraft(profile, text, project, fromDirectory, model))
  const key = newDraftKey(profile, project?.id)
  const draft = newDraft(profile, project)
  if (
    text &&
    (draft.draftTitle ||
      draft.draft ||
      draft.files.length ||
      draft.links?.length ||
      draft.rows.length ||
      draft.quoted ||
      draft.submitting)
  ) {
    return toast('This Bot has an unsent new chat. Finish it first to keep both drafts.')
  }
  if (get().guardBotInfoClose)
    return void guardBotInfo(() => startDraft(profile, text, project, fromDirectory, model))
  showConversation(() =>
    set((s) => ({
      key,
      active: profile,
      noChat: false,
      browserOpen: false,
      reply: undefined,
      workspace: undefined,
      ...(fromDirectory ? { sessionPanel: 'open' as const } : {}),
      sessionOrigin:
        fromDirectory === 'landing' ? (s.sessionOrigin ?? { key: s.key, noChat: s.noChat }) : undefined,
      ...(s.key !== key ? leaveEmptyDraft(s) : {}),
      ...(fromDirectory === 'landing' ? { sessionPrompt: undefined } : {}),
      sidebarOpen: false,
      floatInfo: false,
      threads: { ...s.threads, [key]: model ? { ...draft, modelOverride: model } : draft },
      modal: undefined,
      manage: false,
      find: false,
    })),
  )
  if (text) setDraft(text, key)
  pref({ last: profile, openDraft: { profile, project } })
}
export { replyRef }
export function openReply(origin: Message, info?: ThreadInfo, additional?: string) {
  const parent = current()
  const { profile, sid } = parent
  if (!sid || !/^row:[1-9]\d*$/.test(origin.id) || profile.startsWith('room:')) return
  const ref = info?.ref ?? createdThread(profile, sid, origin.id, additional)
  const saved = info?.link ?? get().prefs.replyLinks[ref]
  if (saved && saved.sid === sid) return
  const key = saved
    ? keyFor(profile, saved.sid)
    : threadKey(profile, sid, origin.id + (additional ? '-' + additional : ''))
  if (info && !get().prefs.replyLinks[ref]) saveLink(ref, info.link)
  const thread = get().threads[key] ?? {
    ...emptyThread(profile, saved?.sid),
    ...(saved ? {} : (takeReplySelection(get(), key, profile) ?? {})),
    draft: read('draft:' + key, ''),
    modelOverride: parent.modelOverride,
    branch: saved
      ? undefined
      : {
          parent: sid,
          ref,
          expected: origin.text,
          independent: !!additional,
          row: Number(origin.id.slice(4)),
          id: crypto.randomUUID(),
          title: messageWords(origin) || origin.files?.[0]?.name || 'Reply',
        },
  }
  set((s) => ({
    threads: { ...s.threads, [key]: thread },
    reply: { origin, ref, key },
    browserOpen: false,
    floatInfo: false,
    sidebarOpen: false,
    manage: false,
    find: false,
  }))
  if (saved && isForeground(key, get(), document.hasFocus() && !windowHidden())) noteSeen(key)
  if (saved && !thread.running && !thread.submitting)
    void loadChat(key, !!thread.sid).then(() => {
      const s = get()
      if (s.reply?.key === key && isForeground(key, s, document.hasFocus() && !windowHidden())) noteSeen(key)
    })
}
export function closeReply() {
  showConversation(() => set({ reply: undefined }))
}
async function branchAndSend(key: string, t: Thread) {
  if (!t.branch) return
  const { profile, branch } = t
  update(key, { submitting: true })
  try {
    const result = await window.hq.call('branch', { profile, ...branch })
    const nextKey = keyFor(profile, result.sid)
    const source = get().threads[key]
    const thread = { ...source, requested: result.sid, sid: result.sid, branch: undefined, submitting: false }
    save('draft:' + nextKey, thread.draft)
    if (thread.files.length || thread.links?.length) {
      await persistFiles(nextKey, profile, thread.files, toast, thread.links)
      await persistFiles(key, profile, [], toast)
    }
    saveLink(branch.ref, result)
    set((s) => {
      const threads = { ...s.threads, [nextKey]: thread }
      delete threads[key]
      return { threads, reply: s.reply?.key === key ? { ...s.reply, key: nextKey } : s.reply }
    })
    localStorage.removeItem('hq.draft:' + key)
    forgetMetadata('hq.draft:' + key)
    await loadChat(nextKey)
    const created = get().threads[nextKey]
    if (!created || created.error) return
    if (created.draft !== t.draft || created.files !== t.files || created.links !== t.links)
      return toast('Your draft changed. Review it before sending.')
    await send(undefined, false, undefined, nextKey)
  } catch (e) {
    update(key, { submitting: false, branchProblem: errorText(e) })
    toast(e)
  }
}
export async function earlier(key: string) {
  const t = get().threads[key]
  if (!t?.next || !t.sid) return
  const p = await historyPage(t.profile, t.sid, t.next)
  if (t.appGroup) p.rows = withGroupDismissals(p.rows, t.appGroup)
  update(key, (old) =>
    old.next !== t.next
      ? old
      : { ...old, rows: p.reset ? p.rows : mergeMessages(p.rows, old.rows), next: p.next },
  )
}
export async function addFiles(files: Attachment[], key = get().key) {
  const thread = get().threads[key]
  if (!thread || !files.length) return
  if (!canEditDraft(get().host, thread))
    return toast(get().host?.readOnly ? readOnlyMessage : thread.readonly)
  if (isHQ(get().host) && files.some((file) => file.mime === 'inode/directory')) {
    // These Bots work on this computer. A folder is told by its place, which gives the Bot no access it lacks.
    const places = files.filter((file) => file.mime === 'inode/directory').flatMap((file) => file.path ?? [])
    setDraft([thread.draft.trimEnd(), ...places].filter(Boolean).join('\n'), key)
    return addFiles(files.filter((file) => file.mime !== 'inode/directory'), key)
  }
  const limit = draftLimitError(files, get().host?.attachmentLimitMB)
  if (limit) return toast(limit)
  if ([...thread.files, ...files].filter((f) => f.memo).length > 1)
    return toast('Send or remove the current memo before adding another.')
  if (isRemote(get().host) && files.some((file) => file.mime === 'inode/directory'))
    return toast('Choose individual files for a remote gateway.')
  if (thread.branch && thread.submitting)
    return toast('Wait for the thread to open before attaching more files.')
  if (thread.profile.startsWith('room:')) {
    const memo = !thread.files.length && files.length === 1 && files[0].memo
    // The memo travels as a message of its own, so every member reads its words.
    if (!memo && [...thread.files, ...files].some((f) => f.memo))
      return toast(uiText('Send the voice memo on its own in a group.'))
    if (!thread.roomFiles && !memo) return toast('This group does not support attachments.')
    const error = !memo && groupFileError([...thread.files, ...files])
    if (error) return toast(error)
  } else if (thread.files.length + files.length > maxChatFiles) return toast(chatFileLimitMessage)
  update(key, (t) => ({ ...t, files: [...t.files, ...files] }))
}
export async function chooseFiles(folder = false, key = get().key) {
  const t = get().threads[key]
  if (!canEditDraft(get().host, t)) return toast(get().host?.readOnly ? readOnlyMessage : t?.readonly)
  if (folder && isRemote(get().host) && !isHQ(get().host)) return toast('Choose individual files for a remote gateway.')
  if (t?.profile.startsWith('room:') && (!t.roomFiles || folder))
    return toast(
      folder ? 'Choose individual files for a group chat.' : 'This group does not support attachments.',
    )
  try {
    const picked = await window.hq.call('pick', { folder })
    if (!canEditDraft(get().host, get().threads[key]))
      return toast(get().host?.readOnly ? readOnlyMessage : get().threads[key]?.readonly)
    await addFiles(picked, key)
  } catch (e) {
    toast(e)
  }
}
export function showFile(
  file: Attachment & { folderRef?: FolderRef },
  fileSource?: State['fileSource'],
  key = get().key,
  photos: Attachment[] = [file],
) {
  const thread = get().threads[key]
  const profile =
    file.taskFile?.owner ?? fileSource?.profile ?? file.folderRef?.profile ?? thread?.profile ?? get().active
  const viewer = {
    key,
    profile,
    sid: file.taskFile ? file.taskFile.sid : thread?.sid,
    photos: photos.filter((f) => isPicture(f) && !f.cached && !f.missing),
  }
  set({ modal: 'file', preview: file, fileSource, viewer })
}
function eventKey(profile: string, sid: string) {
  const { threads, key: active } = get()
  if (threads[active]?.profile === profile && threads[active].sid === sid) return active
  const owned = Object.keys(threads).filter((key) => threads[key].profile === profile)
  // A new session may send its first event before the submission receipt.
  // Always prefer a known session over an in-flight creation on the same Bot.
  return (
    owned.find((key) => threads[key].sid === sid) ??
    owned.find((key) => threads[key].requested === sid && loading.has(key)) ??
    owned.find(
      (key) =>
        !threads[key].sid && !threads[key].requested && !threads[key].branch && threads[key].submitting,
    ) ??
    owned.find((key) => !threads[key].sid && !threads[key].requested && loading.has(key))
  )
}

export async function answerCard(
  key: string,
  source: Message,
  card: Card,
  token: string,
  choice: CardChoice,
  entry: string,
  previous?: string,
) {
  const t = get().threads[key]
  const sid = t?.sid
  if (
    !sid ||
    !t.rows.includes(source) ||
    t.cachedAt ||
    t.submitting ||
    t.loading ||
    t.prompts.length ||
    t.held ||
    t.readonly ||
    t.archived ||
    t.error ||
    loading.has(key) ||
    get().status !== 'online' ||
    (get().key !== key && get().reply?.key !== key)
  )
    throw Error('Return to the original chat and refresh before answering.')
  await submitDecision(key, sid, () =>
    window.hq.call('answerCard', {
      profile: t.profile,
      sid,
      generation: t.generation,
      source: source.callId ? 'call:' + source.callId : source.id,
      token,
      review: reviewDetails(card),
      action: choice.action,
      entry,
      previous,
    }),
  )
}
async function submitDecision(key: string, sid: string, call: () => Promise<Ops['answerCard'][1]>) {
  update(key, { submitting: true })
  try {
    const response = await call()
    if (get().threads[key]?.sid !== sid || response.sid !== sid)
      throw Error('Check delivery in the original chat.')
    const row: Message = {
      role: 'user',
      text: response.label,
      run: response.run,
      id: 'answer:' + response.run,
      time: Date.now(),
      protectedTurn: true,
      decision: decisionMark(response.mark),
      delivery:
        response.status === 'queued' ? 'queued' : response.status === 'unknown' ? 'unknown' : undefined,
    }
    update(key, (old) => ({
      ...old,
      rows: [...old.rows, row],
      running: old.running || response.status === 'started',
      generation: response.generation ?? old.generation,
    }))
    if (response.status === 'unknown')
      toast('Delivery unconfirmed. Check the original conversation before answering again.')
  } finally {
    update(key, { submitting: false })
    replay(key)
  }
}
// Starts an offered task from Favorites in the Bot's main chat, which need not be on show.
export async function startSuggestion(profile: string, id: string, title: string) {
  const t = await loadMain(profile)
  const { sid } = t
  if (
    !sid ||
    t.submitting ||
    t.prompts.length ||
    t.held ||
    t.readonly ||
    t.archived ||
    t.branch ||
    get().host?.readOnly
  )
    throw Error(isHQ(get().host) ? 'Check the selected Bot. This chat can’t take messages now.' : 'Check the selected Bot and finish any pending turn before starting this task.')
  await submitDecision(keyFor(profile), sid, () =>
    window.hq.call('startSuggestion', { profile, sid, generation: t.generation, id, title }),
  )
}

const retries = new Map<string, Outgoing>()
/** Messages this window sent that are waiting in the gateway's queue, by admission. */
export const queuedSends = new Map<string, Outgoing>()
/** Send a message again under its new ID, with the files and options it already had. */
export function resend(key: string, payload: Outgoing) {
  retries.set(payload.id, payload)
  return send(undefined, false, payload.id, key)
}
const sentDrafts = new Map<string, { key: string; text: string }>()
function clearSentDraft(id: string) {
  const draft = sentDrafts.get(id)
  // The outgoing text may also include a quote or links. Only the matching
  // composer draft belongs to this attempt, even if it gained a session ID.
  if (draft?.text && !get().threads[draft.key]?.draft && read('draft:' + draft.key, '') === draft.text)
    save('draft:' + draft.key, '')
  sentDrafts.delete(id)
}
function forgetRetry(id: string) {
  clearSentDraft(id)
  retries.delete(id)
  unsent.delete(id)
}
/** The last messages to HQ's own Bots, in case their chat is changed before they are read. */
const accepted = new Map<string, { payload: Outgoing; time: number }>()
/** Messages such a change took away. They stay in their chat, here only, until they are sent again or dismissed. */
const unsent = new Map<string, { sid: string; message: Message }>()
function notSent({ profile, sid, payload }: ChatFrame) {
  const at = eventKey(profile, sid)
  const thread = at ? get().threads[at] : undefined
  const reason = string(payload.text)
  for (const id of (Array.isArray(payload.runs) ? payload.runs : []).map(string)) {
    const row = thread?.rows.find((m) => m.role === 'user' && (m.run ?? m.id) === id)
    const known = accepted.get(id)
    const sent = known?.payload ?? retries.get(id)
    // After a restart only the bubble has the words. Its files have to be chosen again.
    if ((!sent && !row) || removedSends.has(id)) continue
    const files = sent?.files ?? (row?.files ?? []).map((f) => ({ ...f, missing: true }))
    const send: Outgoing = { ...(sent ?? { profile, id, text: row!.text }), sid, files, fresh: false, outbox: undefined }
    accepted.delete(id)
    retries.set(id, send)
    const message: Message = {
      ...(row ?? {
        role: 'user', time: known?.time ?? Date.now(), ...(voiceRecordMessage(send.text) ?? { text: requestText(send.text) }),
      }),
      id, run: id, files, waiting: undefined, delivery: 'failed', result: reason,
    }
    unsent.set(id, { sid, message })
    if (at && thread?.sid === sid)
      update(at, (t) => ({
        ...t,
        rows: row ? t.rows.map((m) => (m.id === row.id ? message : m)) : [...t.rows, message],
      }))
  }
  if (at && at === get().key && reason) toast(reason)
}
const removedSends = new Set<string>()
const openSends = new Set<string>()
const withdrawnSends = new Set<string>()
export const sendPayload = (id: string) => retries.get(id)
/** Chats with one of HQ's own Bots shown as working only because a message is on its way to them. */
const guessed = new Set<string>()
/** When each message to one of HQ's own Bots was accepted. A page read before that does not have it yet. */
const settledSends = new Map<string, number>()
function noteSettled(id: string) {
  settledSends.set(id, Date.now())
  if (settledSends.size > 100) settledSends.delete(settledSends.keys().next().value!)
}
/**
 * HQ's own Bots take a message at any time. A chat that is still opening, or whose first message is on its way, is a
 * matter of moments, so a sender waits for it here instead of being told to. Returns the chat's key, which can change.
 */
export function sendable(key: string, limit = 30_000): Promise<string> {
  const ready = (at: string) => {
    const thread = get().threads[at]
    if (!isHQ(get().host) || !thread || thread.readonly || get().host?.readOnly) return true
    if (thread.loading || thread.submitting) return false
    // Its first message has a session now, and the chat is about to move to it.
    if (at.includes('::draft-') && thread.sid) return false
    return get().status === 'online' && !thread.cachedAt && (!thread.requested || !!thread.sid || !!thread.error)
  }
  if (ready(key)) return Promise.resolve(key)
  return new Promise((resolve) => {
    let at = key
    const done = () => {
      clearTimeout(timer)
      stop()
      resolve(at)
    }
    const timer = setTimeout(done, limit)
    const stop = useHQ.subscribe((s, old) => {
      // A new chat gets its own key with its first message.
      if (!s.threads[at] && old.threads[at]) {
        const same = Object.entries(s.threads).find(
          ([name, t]) => !old.threads[name] && t.profile === old.threads[at].profile && t.sid && t.sid === old.threads[at].sid,
        )
        if (!same) return done()
        at = same[0]
      }
      if (ready(at)) done()
    })
  })
}
/** The same, for a sender that also needs the saved chat read to its end. */
async function untilLoaded(key: string, limit = 30_000) {
  await sendable(key, limit)
  for (const end = Date.now() + limit; loading.has(key) && Date.now() < end; )
    await new Promise((resolve) => setTimeout(resolve, 25))
}
/** A message this computer could not store or send stays in the chat, where the person can try again. */
export function keepUnsent(key: string, payload: Outgoing, error: unknown) {
  const reason = plainSending(errorText(error))
  retries.set(payload.id, { ...payload, outbox: undefined })
  update(key, (t) => ({
    ...t,
    rows: [
      ...t.rows.filter((m) => m.id !== payload.id),
      {
        id: payload.id,
        run: payload.id,
        role: 'user',
        ...(voiceRecordMessage(payload.text) ?? { text: requestText(payload.text) }),
        files: payload.files,
        time: Date.now(),
        delivery: 'failed',
        result: reason,
      },
    ],
  }))
  toast(reason)
}
const savedSends = new Map<string, () => void>()
function sendPoint(rows: Message[]) {
  let after = 0,
    afterAt = 0
  for (const message of rows) {
    if (!/^row:\d+$/.test(message.id)) continue
    after = Math.max(after, Number(message.id.slice(4)))
    // A copied row can have a newer number and an older timestamp.
    afterAt = Math.max(afterAt, message.time || 0)
  }
  return { after: after || (rows.length ? undefined : 0), afterAt: afterAt || undefined }
}
const refusals = new Refusals()
const checkingReferences = new Set<string>()
/** Send a message that waited on this Mac. It keeps its ID, so the gateway sees one message. */
export async function sendQueued(key: string, payload: Outgoing) {
  const thread = get().threads[key]
  if (!thread) return
  retries.set(payload.id, { ...payload, ...sendPoint(thread.rows), sid: thread.sid, queued: thread.running })
  await send(undefined, false, payload.id, key)
}
type SelectionSend = { text: string; roomThread?: string; admitted?: boolean }
export async function sendTyped(key: string, picked?: BusyMode, selection?: SelectionSend) {
  const thread = get().threads[key]
  if (!thread || checkingReferences.has(key)) return
  if (selection) {
    if (thread.archived || thread.branch || (get().key !== key && get().reply?.key !== key)) return false
    await send(
      selection.text,
      false,
      undefined,
      key,
      false,
      undefined,
      selection.roomThread,
      picked ?? sendMode(get().prefs),
      selection,
    )
    return !!selection.admitted
  }
  const references = thread.files.filter((file) => file.mime === referenceMime)
  if (references.length && !mustQueue(thread, key)) {
    // Keep an invalid selection in the composer, where it can be replaced.
    // The main process independently validates the ticket at submission.
    checkingReferences.add(key)
    try {
      for (const { id } of references)
        await window.hq.call('referenceReview', { id, profile: thread.profile, sid: thread.sid })
      const current = get().threads[key]
      if (
        (get().key !== key && get().reply?.key !== key) ||
        !current ||
        current.sid !== thread.sid ||
        current.cwd !== thread.cwd ||
        current.draft !== thread.draft ||
        current.files !== thread.files ||
        current.links !== thread.links ||
        current.quoted !== thread.quoted ||
        current.modelOverride !== thread.modelOverride ||
        (!isHQ(get().host) &&
          (current.running !== thread.running || current.generation !== thread.generation))
      )
        return toast('The draft or chat changed. Review it before sending.')
    } catch (e) {
      return toast(e)
    } finally {
      checkingReferences.delete(key)
    }
  }
  // A mode picked for this one message is not a reason to suggest another default.
  if (picked) unpicked.delete(key)
  else unpicked.add(key)
  try {
    return await send(
      undefined,
      false,
      undefined,
      key,
      false,
      undefined,
      undefined,
      picked ?? sendMode(get().prefs),
    )
  } finally {
    unpicked.delete(key)
  }
}
const unpicked = new Set<string>()
function inviteAuto(key: string) {
  const s = get(),
    t = s.threads[key]
  return (
    unpicked.has(key) &&
    !!t?.autoGuidance &&
    (s.key === key || s.reply?.key === key) &&
    !s.workspace &&
    !s.modal &&
    !s.manage &&
    !s.gatewayOpen &&
    !s.notice &&
    !t.readonly &&
    !t.error &&
    !t.held &&
    document.hasFocus() &&
    !windowHidden() &&
    offerAuto(s.prefs, sendMode(s.prefs))
  )
}
/** A draft got its session. Everything that pointed at the draft now points at that chat. */
function promoteDraft(key: string, from: Pick<Thread, 'profile' | 'draftTitle'>, sid: string) {
  const nextKey = keyFor(from.profile, sid)
  // Promote the draft as soon as Hermes assigns a session. Both Search
  // and the history picker can now reuse the same live conversation.
  const finished = get().threads[key]
  const source: Thread = {
    ...finished,
    requested: sid,
    // A chat with one of HQ's own Bots can move between projects, also from a phone. Its row says where it is.
    projectId: isHQ(get().host) ? undefined : (finished.draftProject?.folder ? undefined : finished.draftProject?.id) ?? finished.projectId,
    draftProject: undefined,
    draftTitle: undefined,
  }
  set((state) => {
    const threads = { ...state.threads, [nextKey]: source }
    delete threads[key]
    const draft = state.windowTabs.find((tab) => tab.draftKey === key)
    const saved = { profile: from.profile, sid, title: source.title }
    if (draft && state.gatewayTabs?.enabled) {
      void editGatewayTabs((book, gateway) => ({
        ...book,
        tabs: rememberWindowTab(
          mergeDraftTabs(
            book.tabs,
            state.windowTabs.filter((t) => t.draftKey),
          ),
          { ...saved, gateway },
          key,
        ),
      }))
    }
    const windowTabs = !draft
      ? state.windowTabs
      : state.gatewayTabs?.enabled
        ? state.windowTabs.filter((t) => t !== draft)
        : rememberWindowTab(state.windowTabs, saved, key)
    const windowHistory = {
      ...state.windowHistory,
      history: state.windowHistory.history.map((t) =>
        t.draftKey === key ? { ...saved, gateway: t.gateway } : t,
      ),
    }
    return {
      threads,
      key: state.key === key ? nextKey : state.key,
      windowTabs,
      windowHistory,
      // A voice conversation goes on in the chat it just started.
      ...(state.liveTalkKey === key ? { liveTalkKey: nextKey } : {}),
      ...(state.key === key ? { sessionOrigin: undefined } : {}),
    }
  })
  moveQueue(from.profile, key, nextKey)
  memoRecovery.move(from.profile, key, nextKey)
  if (get().key === nextKey) pref({ openDraft: undefined })
  save('draft:' + nextKey, source.draft)
  if (source.files.length || source.links?.length) {
    void persistFiles(nextKey, from.profile, source.files, toast, source.links)
    void persistFiles(key, from.profile, [], toast)
  }
  // The new draft may already belong to a second window.
  if (read('draft:' + key, '') === source.draft) localStorage.removeItem('hq.draft:' + key)
  if (readDraftTitle(key) === from.draftTitle) localStorage.removeItem(draftTitleKey(key))
  forgetMetadata(draftTitleKey(key))
  return nextKey
}
const settingStarts = new Map<string, Promise<string>>()
const settingIds = new Map<string, string>()
const settingDrafts = new Map<string, string>()
/** The key a chat had as a draft, so an open dialog stays the same one when a setting starts its chat. */
export const draftBefore = (key: string) => settingDrafts.get(key) ?? key
/** Open the chat for a draft, so a setting can be saved before its first message. Returns the chat's key. */
export function startForSetting(key: string): Promise<string> {
  const pending = settingStarts.get(key)
  if (pending) return pending
  const thread = get().threads[key]
  if (thread?.sid) return Promise.resolve(key)
  if (
    !thread ||
    thread.submitting ||
    thread.requested ||
    thread.branch ||
    thread.readonly ||
    get().host?.readOnly ||
    get().status !== 'online' ||
    thread.profile.startsWith('room:')
  )
    return Promise.reject(Error('Reconnect with write access to change settings.'))
  const fresh = key.includes('::draft-')
  // A lost answer is asked again with the same ID, so a retry can never open a second chat.
  const slot = JSON.stringify([gatewayScope(get().host, get().gatewayTabs?.id), key])
  const id = settingIds.get(slot) ?? crypto.randomUUID()
  settingIds.set(slot, id)
  update(key, { submitting: true })
  const task = (async () => {
    try {
      const { sid, ...made } = await window.hq.call('startChat', {
        profile: thread.profile,
        id,
        ...(fresh && {
          fresh,
          draftTitle: thread.draftTitle,
          project: thread.draftProject && {
            id: thread.draftProject.id,
            name: thread.draftProject.name,
            key: thread.draftProject.key,
            ...(thread.draftProject.folder && { folder: true }),
          },
        }),
      })
      settingIds.delete(slot)
      if (!get().threads[key]) throw Error('Reopen the chat before changing its settings.')
      update(key, {
        sid,
        revision: made.revision,
        generation: made.generation,
        submitting: false,
        ...(made.cwd && { cwd: made.cwd }),
        ...(made.modelSession !== undefined && { modelSession: made.modelSession }),
        ...(made.autoGuidance !== undefined && { autoGuidance: made.autoGuidance }),
      })
      if (thread.browserScope) relinkBrowser(thread.browserScope, sid)
      if (fresh) {
        settingDrafts.set(keyFor(thread.profile, sid), key)
        return promoteDraft(key, thread, sid)
      }
      patchBot(thread.profile, { session: sid })
      return key
    } catch (error) {
      if (get().threads[key]) update(key, { submitting: false })
      throw error
    }
  })()
  settingStarts.set(key, task)
  void task.finally(() => settingStarts.delete(key)).catch(() => {})
  return task
}
export async function send(
  text?: string,
  voice: boolean | 'interrupted' = false,
  retryId?: string,
  key = get().key,
  command: boolean | string = false,
  background?: {
    id: string
    correctionGeneration?: number
    reviewedShare?: import('./shared/macShare').ShareChat
    voiceContext?: string
    files?: Attachment[]
    receipt?: import('./shared/types').Receipt
    inline?: { action: string; at: number }
    page?: import('./shared/pageAsk').PageRequest
    error?: string
  },
  replyThread?: string,
  mode?: BusyMode,
  selection?: SelectionSend,
): Promise<void> {
  // One of HQ's own Bots takes a message at any time, so nothing here tells the person to wait.
  const own = isHQ(get().host)
  if (own && (text !== undefined || retryId)) key = await sendable(key)
  const thread = get().threads[key]
  if (get().host?.readOnly) return toast(readOnlyMessage)
  // The chat went while a message waited for it. Nothing is lost without a word.
  if (own && !thread) {
    const gone = 'This chat is no longer available.'
    if (background) background.error = gone
    return toast(gone)
  }
  // Only a message from the composer waits. Other senders need their receipt now.
  const deferring =
    text === undefined && (mode !== undefined || (own && !retryId)) && !!thread && mustQueue(thread, key)
  if (selection && (thread?.archived || thread?.branch)) return
  if (!thread || thread.readonly || (!deferring && (thread.loading || thread.submitting || thread.error)))
    return
  if (!deferring && thread.requested && !thread.sid)
    return toast('Wait for this chat to open. Your draft is saved.')
  if (!deferring && (thread.cachedAt || get().status !== 'online'))
    return toast('Reconnect before sending. Your draft is saved.')
  // A spoken turn has its own text. Opening Talk from Favorites must never
  // pick up the composer's files, links, reply target, or pending edit.
  const separate = !!background || voice || !!selection
  if (!separate && !retryId && waitingForFiles(get(), key)) return toast('Checking saved attachments…')
  if (
    voice &&
    (thread.branch ||
      !text?.trim() ||
      (!own && (thread.running || thread.held || thread.queued.length || thread.prompts.length)))
  )
    return toast('Finish the pending chat action before talking.')
  if (!separate && thread.files.some((f) => f.missing))
    return toast('Replace or remove missing files before sending.')
  const id = retryId ?? background?.id ?? crypto.randomUUID()
  const retry = retries.get(id)
  if (retry?.files.some((f) => f.missing))
    return toast('Edit the message to replace or remove the missing files.')
  if (retryId && (!retry || retry.profile !== thread.profile || (retry.sid && retry.sid !== thread.sid)))
    return toast('Check the original chat before retrying.')
  const typed = (text ?? thread.draft).trim()
  const outgoingText = (retry ? retry.text : typed).trim()
  if (!command && !voice && isOpenClaw(get().host) && isOpenClawLocalCommand(outgoingText)) {
    const msg = isHQ(get().host)
      ? 'Keep chat commands separate from messages and attachments.'
      : 'Keep OpenClaw commands separate from messages and attachments.'
    if (background) throw Error(msg)
    return toast(msg)
  }
  if (!command && !isOpenClaw(get().host) && approvalRequest(outgoingText)) {
    if (background) throw Error(accessMessage)
    return toast(accessMessage)
  }
  const limit = draftLimitError(
    retry?.files ?? (separate ? (background?.files ?? []) : thread.files),
    get().host?.attachmentLimitMB,
  )
  if (limit) return toast(limit)
  const links = separate || retry ? undefined : thread.links
  if (!retry && !typed && !(separate ? background?.files : thread.files)?.length && !links?.length) return
  if (thread.branch) return branchAndSend(key, thread)
  const quote =
    !separate && thread.quoted
      ? ' > ' +
        (thread.quoted.excerpt
          ? thread.quoted.text.replace(/\n/g, '\n> ')
          : short(thread.quoted.text, 1000)) +
        '\n\n'
      : ''
  // A structured reply keeps the quote out of the saved text. Groups, OpenClaw and unsaved rows still need it there.
  const replyTo =
    !separate && !command && !thread.profile.startsWith('room:') && !isOpenClaw(get().host)
      ? replyTarget(thread.quoted)
      : undefined
  const linked = linkOf(thread)
  const note = !background && !command && !retry && typed && !voice ? returnNote(thread) : undefined
  const typedOptions =
    mode &&
    !own &&
    !background &&
    !command &&
    !retry &&
    !voice &&
    (!replyThread || !!selection) &&
    !note &&
    !linked?.[1].seeded
      ? typedSend(
          selection ? { ...thread, draft: typed, files: [], links: undefined, quoted: undefined } : thread,
          mode,
        )
      : undefined
  if (isOpenClaw(get().host) && !own && thread.running && !typedOptions && !deferring)
    return toast('Use a plain text follow-up or wait for the OpenClaw reply to finish.')
  // Redirects have no idempotent input ID. Even an explicit retry must be a new queued admission.
  const payload: Outgoing = retry
    ? { ...retry, steerGeneration: undefined, ...(own && { queued: thread.running, sid: thread.sid ?? retry.sid }) }
    : {
        ...typedOptions,
        ...(background?.correctionGeneration && !own && {
          mode: 'steer' as const,
          steerGeneration: background.correctionGeneration,
          correctionOnly: true,
        }),
        ...sendPoint(thread.rows),
        ...(background?.reviewedShare
          ? { reviewedShare: background.reviewedShare }
          : linked?.[1].seeded
            ? { seedThread: true }
            : {}),
        ...(note ? { threadNote: note.text } : {}),
        profile: thread.profile,
        sid: thread.sid,
        text: withLinks(((replyTo ? '' : quote) + typed).trim(), links),
        ...(replyTo ? { replyTo } : {}),
        id,
        files: separate ? (background?.files ?? []) : thread.files,
        fresh: key.includes('::draft-') && !thread.sid,
        project: thread.draftProject && {
          id: thread.draftProject.id,
          name: thread.draftProject.name,
          key: thread.draftProject.key,
          ...(thread.draftProject.folder && { folder: true }),
        },
        roomThread:
          selection?.roomThread ?? (separate ? undefined : (replyThread ?? thread.quoted?.roomThread)),
        model: background ? undefined : thread.modelOverride,
        ...(background?.page ? { page: background.page } : {}),
        ...(command
          ? { command: true, commandToken: typeof command === 'string' ? command : undefined }
          : {}),
        voice: !!voice,
        ...(voice === 'interrupted' ? { interrupted: true } : {}),
        ...(voice && background?.voiceContext ? { voiceContext: background.voiceContext } : {}),
        queued: thread.running,
      }
  if (payload.fresh) payload.draftTitle = thread.draftTitle
  if (deferring) return queueMessage(key, thread, payload)
  // Retain the message ID across explicit retries, but never an old
  // cancellation token. Background actions have their own receipt owner.
  // HQ's own Bots read a file from this computer, so there is no upload to follow.
  const uploadAttempt = payload.files.length && !separate && !own ? crypto.randomUUID() : undefined
  const delivery = uploadAttempt ? { ...payload, uploadAttempt } : payload
  const acceptedOwner = sentOwner()
  const optimistic: Message = {
    id,
    uploadAttempt,
    role: 'user',
    ...(voiceRecordMessage(payload.text) ?? { text: requestText(payload.text) }),
    ...(payload.replyTo ? replyRow(payload.replyTo) : {}),
    files: own ? payload.files : payload.files.map((f) => ({ ...f, upload: 'waiting' as const })),
    time: Date.now(),
    delivery: 'sending',
    ...(own && { run: id, waiting: thread.running || undefined }),
  }
  // With its session known, the chat stays live while this goes out: the reply under way keeps coming in, and the next
  // message can follow at once. Only a new chat's first message has to arrive before anything else.
  const live = own && !!thread.sid
  if (live && !thread.running) guessed.add(key)
  if (selection) selection.admitted = true
  // Only the first dispatch takes the message out of the queue. A retry belongs to the recovery journal.
  retries.set(id, { ...payload, outbox: undefined })
  unsent.delete(id)
  // A quiet validation is older than this send. Its eventual response
  // cannot replace the receipt, and deferred events belong to the send.
  if (!live && loading.delete(key)) reloadAfter.add(key)
  update(key, (t) => ({
    ...t,
    // A page's own prompt has no bubble, as on iPhone.
    rows: payload.page?.hidden ? t.rows : [...t.rows.filter((m) => m.id !== id), optimistic],
    ...(live ? { running: true, activity: (t.running && t.activity) || 'Thinking…' } : { submitting: true }),
    ...(!retry && !separate ? { draft: '', files: [], links: undefined, quoted: undefined } : {}),
  }))
  // The encrypted journal takes ownership before submission. Keep the draft
  // until that handoff or acceptance, and never clear a newer edit.
  if (!retry && !separate && thread.draft && read('draft:' + key, '') === thread.draft)
    sentDrafts.set(id, { key, text: thread.draft })
  const clearOriginal = () => {
    if (separate) return
    const current = get().threads[key]
    if (
      (payload.files.length || links?.length || (retry && splitLinks(payload.text).links.length)) &&
      current
    )
      void persistFiles(key, thread.profile, current.files, toast, current.links)
    clearSentDraft(id)
  }
  if (!retry && !separate) savedSends.set(id, clearOriginal)
  openSends.add(id)
  try {
    if (thread.profile.startsWith('room:')) {
      const receipt = await window.hq.call('sendGroup', delivery)
      if (receipt.accepted === false) throw new Error('Hermes did not accept this group message.')
      clearOriginal()
      update(key, (t) => ({
        ...t,
        submitting: false,
        running: true,
        rows: t.rows.map((row) =>
          row.id === id
            ? {
                ...row,
                delivery: undefined,
                uploadAttempt: undefined,
                files: finishUploads(row.files),
                sent: sentHistory(t, acceptedOwner),
              }
            : row,
        ),
      }))
      forgetRetry(id)
      void loadChat(key, true)
      return
    }
    const receipt = await window.hq.call('send', delivery)
    if (background) background.receipt = receipt
    if (receipt.status === 'queued' && receipt.run) {
      queuedSends.set(receipt.run, { ...payload, sid: receipt.sid })
      if (queuedSends.size > 100) queuedSends.delete(queuedSends.keys().next().value!)
    }
    if (withdrawnSends.has(id)) return
    // Its chat was changed before this answer came.
    if (unsent.has(id)) return clearSentDraft(id)
    if (own && receipt.status !== 'unknown') {
      accepted.set(id, { payload: { ...payload, sid: receipt.sid }, time: optimistic.time })
      if (accepted.size > 50) accepted.delete(accepted.keys().next().value!)
    }
    if (receipt.status !== 'unknown') {
      if (payload.seedThread && linked) setLink(linked[0], { seeded: false })
      if (note) for (const ref of note.refs) setLink(ref, { pendingNote: false })
    }
    if (background?.inline && receipt.status !== 'unknown') {
      const { action, at } = background.inline
      // Register the exact run before replaying events that arrived during send.
      set((s) => ({
        quickReplies: {
          ...s.quickReplies,
          [action]: {
            run: receipt.run,
            sid: receipt.sid,
            id,
            at,
            profile: thread.profile,
            question: typed,
          },
        },
      }))
    }
    if (receipt.status !== 'unknown') {
      clearOriginal()
      forgetRetry(id)
      refusals.clear(key)
    } else retries.set(id, { ...payload, outbox: undefined, sid: receipt.sid, fresh: false })
    if (own && receipt.status === 'unknown') throw Error('HQ couldn’t send this message.')
    if (live) {
      noteSettled(id)
      guessed.delete(key)
      // Events say where the reply is. The receipt only settles the bubble, which may be answered already.
      setThread(
        key,
        (t) => ({
          ...t,
          rows: t.rows.map((r): Message =>
            r.id === id ? { ...r, uploadAttempt: undefined, files: finishUploads(r.files), delivery: undefined } : r,
          ),
          modelSession: receipt.modelSession ?? t.modelSession,
          cwd: receipt.cwd ?? t.cwd,
          generation: Math.max(t.generation, receipt.generation ?? 0),
        }),
        true,
      )
      if (!thread.requested && !key.includes('::draft-'))
        patchBot(thread.profile, { session: receipt.sid, lastActive: Date.now() })
      if (receipt.status === 'terminal') void loadChat(key, true)
      return
    }
    setThread(
      key,
      (t) => {
        const correction = receipt.status === 'steered' || receipt.status === 'scheduled'
        const queued = receipt.status === 'queued'
        const done = receipt.status === 'terminal'
        const unknown = receipt.status === 'unknown'
        const rows = t.rows.map((r): Message =>
          r.id === id
            ? {
                ...r,
                uploadAttempt: undefined,
                files: finishUploads(r.files),
                run: own ? id : correction ? undefined : receipt.run,
                sent:
                  !unknown && !correction && !isOpenClaw(get().host)
                    ? sentHistory(
                        { ...t, sid: receipt.sid, generation: receipt.generation ?? t.generation },
                        acceptedOwner,
                      )
                    : undefined,
                delivery: queued ? 'queued' : unknown ? 'unknown' : undefined,
              }
            : r,
        )
        if (correction || (payload.queued && (queued || unknown)))
          return { ...t, rows, sid: receipt.sid, submitting: false }
        return {
          ...t,
          rows,
          sid: receipt.sid,
          modelSession: receipt.modelSession ?? t.modelSession,
          cwd: receipt.cwd ?? t.cwd,
          modelOverride: payload.fresh && !unknown && isOpenClaw(get().host) ? undefined : t.modelOverride,
          autoGuidance: receipt.autoGuidance ?? t.autoGuidance,
          generation: receipt.generation ?? t.generation,
          submitting: false,
          running: !done && !unknown,
          held: false,
          activity: !done && !unknown ? 'Thinking…' : undefined,
        }
      },
      true,
    )
    if (!own && receipt.status === 'steered' && !inviteAuto(key)) toast('Sent to the current reply')
    if (!own && receipt.status === 'scheduled') toast('Queued for the next reply')
    if (thread.browserScope && !thread.sid) relinkBrowser(thread.browserScope, receipt.sid)
    if (payload.fresh) {
      promoteDraft(key, thread, receipt.sid)
    }
    if (!thread.requested && !key.includes('::draft-'))
      patchBot(thread.profile, {
        session: receipt.sid,
        lastActive: Date.now(),
      })
    if (receipt.status === 'terminal' || receipt.status === 'unknown')
      void loadChat(payload.fresh ? keyFor(thread.profile, receipt.sid) : key, true)
  } catch (e) {
    if (withdrawnSends.has(id)) return
    const reason = own ? plainSending(errorText(e)) : errorText(e)
    // Nothing else is under way, so no reply is coming.
    const last = live && guessed.has(key) &&
      !get().threads[key]?.rows.some((m) => m.id !== id && openSends.has(m.id))
    if (last) guessed.delete(key)
    if (background) background.error = reason
    if (payload.page?.hidden) forgetRetry(id)
    const lost = /time.*out|connection|closed|network|socket|disconnected/i.test(reason)
    // Messages written after this one must not go out before it. The person decides what goes next.
    // A message from the queue is settled there.
    if (!payload.outbox) pauseQueue(key)
    update(key, (t) => ({
      ...t,
      submitting: false,
      ...(last && !t.turn && { running: false, activity: undefined }),
      rows: t.rows.map((m) =>
        m.id === id
          ? {
              ...m,
              waiting: undefined,
              uploadAttempt: undefined,
              files: own ? m.files : finishUploads(m.files, true),
              delivery: lost && !own ? 'unknown' : 'failed',
              result: reason,
            }
          : m,
      ),
    }))
    const locked = refusals.note(key, reason)
    if (locked !== undefined) {
      update(key, { locked })
      // The words go back to the message box, so the new chat can take them along.
      if (!separate && !payload.page && editFailed(id, key)) return
    }
    // A duplicate toast can cover the failed attachment and its Retry action.
    const view = get()
    const inline =
      payload.files.length &&
      !lost &&
      view.key === key &&
      !view.workspace &&
      !view.modal &&
      !view.gatewayOpen &&
      !view.manage &&
      !view.browserOpen &&
      view.threads[key]?.rows.some((m) => m.id === id && m.delivery === 'failed')
    // The page viewer shows its own failure beside the question.
    if (!inline && !(background && 'page' in background)) toast(reason)
  } finally {
    savedSends.delete(id)
    openSends.delete(id)
    if (withdrawnSends.delete(id))
      void window.hq.call('recoveryRemove', { profile: thread.profile, id }).catch(toast)
    replay(key)
    finishLoad(key)
  }
}
export async function loadMain(profile: string) {
  if (get().status !== 'online' || !get().bots.some((b) => b.id === profile && !b.members && !b.hidden))
    throw Error('Reconnect and choose an available Bot.')
  const key = keyFor(profile)
  if (!get().threads[key])
    set((s) => ({
      threads: { ...s.threads, [key]: { ...emptyThread(profile), draft: read('draft:' + key, '') } },
    }))
  if (isHQ(get().host)) await untilLoaded(key)
  const t = get().threads[key]
  if (!t.submitting && !t.running && (!t.sid || t.error || t.cachedAt)) await loadChat(key, true)
  const next = get().threads[key]
  if (!next || loading.has(key) || next.cachedAt || next.loading || next.error || next.profile !== profile)
    throw Error('Wait for this conversation to finish loading.')
  return next
}
// Only an answer showing in an open Favorites card counts as a viewed reply.
// A saved answer in a different page, or another turn in the same chat, does not.
const openAsks = new Map<string, HTMLElement>()
export function showInlineAsk(action: string, element: HTMLElement) {
  openAsks.set(action, element)
  return () => {
    if (openAsks.get(action) === element) openAsks.delete(action)
  }
}
function inlineAnswerShown(chat: Thread, message: Thread['rows'][number]) {
  const state = get()
  if (state.modal || state.manage || !document.hasFocus() || windowHidden()) return false
  for (const [action, element] of openAsks) {
    const answer = state.quickReplies?.[action]
    if (!answer || chat.profile !== answer.profile || chat.sid !== answer.sid || !element.checkVisibility())
      continue
    if (quickReply(chat.rows, answer) === message) return true
  }
  return false
}
// A share is a separate send. Loading the exact side chat must not select
// it, mark it read, or consume the composer's existing files and reply.
export async function loadShareChat(profile: string, sid: string) {
  const key = keyFor(profile, sid)
  if (isHQ(get().host)) await untilLoaded(key)
  const prior = get().threads[key]
  if (
    loading.has(key) ||
    lockedSession(profile, sid) ||
    prior?.submitting ||
    (prior && (prior.profile !== profile || prior.requested !== sid || (prior.sid && prior.sid !== sid)))
  )
    throw Error('Wait for this conversation to finish loading.')
  if (!prior)
    set((s) => ({
      threads: {
        ...s.threads,
        [key]: {
          ...emptyThread(profile, sid),
          draft: read('draft:' + key, ''),
        },
      },
    }))
  await loadChat(key)
  if (loading.has(key) || get().threads[key]?.sid !== sid) throw Error('Review the destination again.')
}
/** A new chat a share starts by itself. It never touches the draft waiting in this Bot's New Chat. */
export function openShareDraft(profile: string, ticket: string) {
  const key = keyFor(profile, 'draft-share-' + ticket)
  set((s) => ({ threads: { ...s.threads, [key]: { ...emptyThread(profile), title: 'New chat' } } }))
  return key
}
export function dropShareDraft(key: string) {
  set((s) => {
    const threads = { ...s.threads }
    delete threads[key]
    return { threads }
  })
}
export async function quickSend(
  profile: string,
  text: string,
  command = false,
  action?: string,
  files?: Attachment[],
  verify?: () => void,
) {
  const own = isHQ(get().host)
  const t = await loadMain(profile)
  verify?.()
  if (
    (!text.trim() && !files?.length) ||
    t.readonly ||
    t.branch ||
    t.archived ||
    (!own && (t.submitting || t.prompts.length > 0 || t.running)) ||
    get().host?.readOnly
  )
    throw Error(own ? 'Check the selected Bot. This chat can’t take messages now.' : 'Check the selected Bot and finish any pending turn before sending.')
  const key = keyFor(profile)
  const id = crypto.randomUUID()
  const pass: {
    id: string
    files?: Attachment[]
    receipt?: import('./shared/types').Receipt
    inline?: { action: string; at: number }
  } = { id, files, inline: action ? { action, at: Date.now() } : undefined }
  await send(text, false, undefined, key, command, pass)
  const next = get().threads[key]
  const row = next?.rows.find((m) => m.id === id)
  if (
    !pass.receipt ||
    pass.receipt.status === 'unknown' ||
    !next?.sid ||
    row?.delivery === 'unknown' ||
    row?.delivery === 'failed'
  )
    throw Error(
      row?.delivery === 'failed'
        ? 'Could not send. Check the original chat.'
        : 'Delivery unconfirmed. Check the chat before trying again.',
    )
  return { key, sid: next.sid, id, run: pass.receipt.run }
}
export function restoreSend(
  key: string,
  payload: Pick<Outgoing, 'text' | 'roomThread' | 'fresh' | 'draftTitle' | 'replyTo'>,
  files: Attachment[] = [],
) {
  const t = get().threads[key]
  if (t && !canEditDraft(get().host, t)) {
    toast(get().host?.readOnly ? readOnlyMessage : t.readonly)
    return false
  }
  if (
    !t ||
    t.submitting ||
    t.quoted ||
    t.files.length ||
    t.links?.length ||
    (t.draftTitle && t.draftTitle !== payload.draftTitle) ||
    (t.draft && t.draft !== payload.text)
  ) {
    toast('Finish the current draft first. Your unsent message is still available.')
    return false
  }
  const quoted = payload.roomThread ? t.rows.find((m) => m.roomThread === payload.roomThread) : undefined
  if (payload.roomThread && !quoted) {
    toast('Open the original group thread before replying. The recovery copy stays in Settings.')
    return false
  }
  const prefix = quoted ? ' > ' + short(quoted.text, 1000) + '\n\n' : ''
  if (payload.fresh && payload.draftTitle && !t.draftTitle) nameDraft(key, payload.draftTitle)
  const restored = splitLinks(payload.text)
  if (prefix && restored.text.startsWith(prefix.trimStart()))
    restored.text = restored.text.slice(prefix.trimStart().length)
  update(key, {
    files,
    quoted: payload.replyTo ? restoreQuote(payload.replyTo, t.rows) : quoted,
    links: restored.links.length ? restored.links : undefined,
  })
  setDraft(restored.text, key)
  return true
}
export function editFailed(id: string, key: string) {
  const payload = retries.get(id)
  const t = get().threads[key]
  if (!payload || payload.profile !== t?.profile || (payload.sid && payload.sid !== t?.sid))
    return toast('Open the original chat to edit this message.')
  if (restoreSend(key, { ...payload, draftTitle: t.draftTitle }, payload.files)) {
    discardFailed(id, key)
    return true
  }
}
// Hermes confirmed that this message will not run. Its ID is spent, so what comes back is a new message.
export function takeBack(id: string, key: string, payload: Outgoing) {
  const row = get().threads[key]?.rows.find((m) => m.id === id)
  const sending = openSends.has(id)
  if (sending) withdrawnSends.add(id)
  removedSends.add(id)
  update(key, (t) => ({
    ...t,
    ...(sending ? { submitting: false } : {}),
    rows: t.rows.filter((m) => m.id !== id),
    queued: t.queued.filter((q) => q.input_id !== id),
  }))
  if (!restoreSend(key, { ...payload, fresh: false }, payload.files)) {
    const next = crypto.randomUUID()
    retries.set(next, { ...payload, id: next })
    update(key, (t) => ({
      ...t,
      rows: [
        ...t.rows,
        {
          time: Date.now(),
          ...row,
          id: next,
          role: 'user',
          text: row?.text ?? requestText(payload.text),
          run: undefined,
          uploadAttempt: undefined,
          delivery: 'failed',
          result: 'Not sent',
        },
      ],
    }))
  }
  forgetRetry(id)
  if (!sending) void window.hq.call('recoveryRemove', { profile: payload.profile, id }).catch(toast)
}
export async function checkFailed(id: string, key = get().key) {
  const t = get().threads[key]
  if (!t || !t.rows.some((m) => m.id === id && m.delivery === 'unknown')) return
  const scope = gatewayScope(get().host, get().gatewayTabs?.id)
  try {
    const result = await window.hq.call('recoveryCheck', { profile: t.profile, id })
    if (scope !== gatewayScope(get().host, get().gatewayTabs?.id)) return
    const now = get().threads[key]
    if (
      now?.profile !== t.profile ||
      now.sid !== t.sid ||
      !now.rows.some((m) => m.id === id && m.delivery === 'unknown')
    )
      return
    if (result === 'accepted') {
      discardFailed(id, key)
      await loadChat(key, true)
      toast('The gateway accepted this message.')
      return true
    }
    return result === 'uncertain' ? ('unknown' as const) : false
  } catch (error) {
    toast(error)
    return 'unknown' as const
  }
}
export function discardFailed(id: string, key = get().key) {
  const thread = get().threads[key]
  removedSends.add(id)
  if (removedSends.size > 512) removedSends.delete(removedSends.values().next().value!)
  const failed = retries.get(id)
  if (
    !sentDrafts.has(id) &&
    !thread?.draft &&
    failed &&
    read('draft:' + key, '').trim() === splitLinks(failed.text).text
  )
    save('draft:' + key, '')
  update(key, (t) => ({ ...t, rows: t.rows.filter((m) => m.id !== id) }))
  if (
    failed &&
    (failed.files.length || splitLinks(failed.text).links.length) &&
    thread &&
    !thread.files.length &&
    !thread.links?.length
  )
    void persistFiles(key, thread.profile, [], toast)
  forgetRetry(id)
  const profile = get().threads[key]?.profile
  if (profile) void window.hq.call('recoveryRemove', { profile, id }).catch(toast)
}
/** Take one file that would not upload out of an unsent message. The rest stays ready to send again. */
export function removeFailedFile(id: string, key: string, file: string) {
  const payload = retries.get(id)
  const row = get().threads[key]?.rows.find((m) => m.id === id)
  if (!payload || row?.delivery !== 'failed') return
  const files = payload.files.filter((f) => f.id !== file)
  if (!files.length && !payload.text.trim()) return discardFailed(id, key)
  retries.set(id, { ...payload, files })
  update(key, (t) => ({
    ...t,
    rows: t.rows.map((m) => (m.id === id ? { ...m, files: m.files?.filter((f) => f.id !== file) } : m)),
  }))
}
const stops = new Set<string>()
export async function interrupt(key = get().key) {
  const t = get().threads[key]
  if (!t?.sid || t.readonly || get().host?.readOnly || get().status !== 'online') return
  const token = JSON.stringify([t.profile, t.sid, t.generation, t.turn?.id])
  if (stops.has(token)) return
  stops.add(token)
  pauseQueue(key)
  try {
    if (t.profile.startsWith('room:')) {
      const stopped = await window.hq.rpc('default', 'groups.stop', { room_id: t.sid })
      // App-managed groups forward the member's pause warning. Older hosted rooms only return a count.
      if (
        stopped &&
        'hold_stored' in stopped &&
        stopped.hold_stored === false &&
        get().key === key &&
        get().threads[key]?.sid === t.sid
      )
        toast(queueHoldWarning)
      await loadChat(key, true)
    } else {
      const stopped = await window.hq.rpc(t.profile, 'session.interrupt', {
        session_id: t.sid,
        execution_generation: t.generation,
        // What the person wrote to one of HQ's own Bots meanwhile is answered next.
        ...(!isHQ(get().host) && { hold_queue: true }),
      })
      if (stopped?.hold_stored === false && get().key === key && get().threads[key]?.sid === t.sid)
        toast(queueHoldWarning)
    }
    if (get().threads[key]?.running) update(key, { activity: 'Stopping…' })
    window.setTimeout(() => {
      if (get().threads[key]?.running) void loadChat(key, true)
    }, 1500)
    window.setTimeout(() => stops.delete(token), 1500)
    return true
  } catch (e) {
    stops.delete(token)
    toast(e)
  }
}
export async function shareText(text: string) {
  if (get().host?.platform === 'darwin') return window.hq.call('shareText', { text })
  if (navigator.share) {
    try {
      await navigator.share({ text })
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) throw e
    }
  } else {
    await navigator.clipboard.writeText(text)
    toast('Copied to clipboard')
  }
}

export async function exportChat(
  options: TranscriptOptions = defaultTranscript,
  share = false,
  stillOpen = () => true,
) {
  const t = current(),
    bot = activeBot(),
    key = get().key
  if (!t || !bot || t.profile !== bot.id) return
  try {
    if (t.cachedAt || t.loading || t.error)
      throw Error('Wait for this chat to finish loading before sharing it.')
    if (t.running || t.submitting || t.queued.length)
      throw Error('Wait for this conversation to finish before exporting it.')
    if (!t.sid && t.next) throw Error('Could not load the entire chat. Nothing was exported.')
    const valid = () => {
      const next = current()
      return (
        stillOpen() &&
        get().key === key &&
        next?.sid === t.sid &&
        next?.generation === t.generation &&
        next.revision === t.revision &&
        next.rows === t.rows &&
        !next.loading &&
        !next.running &&
        !next.submitting
      )
    }
    // A room may have a trimmed or partially cached local log. Read from its
    // saved high-water mark and verify every event in each page before writing.
    const room = !!bot.members
    const sid = t.sid || ''
    let page: Page = t
    if (room) {
      if (!sid) throw Error('This group has no saved history.')
      const { room: state } = await window.hq.rpc('default', 'groups.state', { room_id: sid })
      const end = state.latest_seq
      if (typeof end !== 'number' || !Number.isSafeInteger(end) || end <= 0)
        throw Error('No complete group history is available.')
      page = await roomPage(sid, end, 180, true)
    }
    const rows = await wholeChat(
      page,
      (cursor) => (room ? roomPage(sid, Number(cursor), 180, true) : historyPage(bot.id, sid, cursor)),
      valid,
    )
    const content = transcript(rows, bot.name, options, share)
    if (share) {
      await shareText(content)
      return
    }
    const name = transcriptFilename(
      options.filename || (options.redact ? 'Conversation' : bot.name + ' conversation'),
      options.format,
    )
    if (await window.hq.call('export', { name, content })) {
      const request = get().shareRequest
      if (request?.key === key && get().threads[key]?.draft === request.command) {
        setDraft('', key)
        set({ shareRequest: undefined })
      }
      toast('Conversation exported')
    }
  } catch (e) {
    if (stillOpen()) toast(e)
  }
}
let refreshTimer = 0
let roomsDirty = false
let previewsDirtyAll = false
const HIDDEN_PREVIEW_MS = 30_000
const VISIBLE_PREVIEW_MS = 1000
// The first change shows promptly while visible, and a hidden window still keeps
// the Dock count current at a calm 30s cadence instead of polling every burst.
function planPreviews() {
  if (refreshTimer) return
  const hidden = windowHidden()
  const delay = hidden ? HIDDEN_PREVIEW_MS : VISIBLE_PREVIEW_MS
  refreshTimer = window.setTimeout(() => {
    refreshTimer = 0
    const profiles = [...changedProfiles]
    changedProfiles.clear()
    if (profiles.length) void refreshPreviews(profiles, undefined, undefined, hidden)
  }, delay)
}
const changedProfiles = new Set<string>()
let groupTimer = 0
// Listing a sequence is separate from successfully reading its preview.
const roomPreviews = new Map<string, string>()
// The last state checked for alerts. A cancelled refresh has already updated the row.
const roomAlerts = new Map<string, { seq?: number; appRevision?: number; time: number; carried?: boolean }>()
function notifyRoom(bot: Bot, last: Message) {
  const { prefs } = get()
  if (!prefs.unread.includes(bot.id)) pref({ unread: [...prefs.unread, bot.id] })
  if (!alertsOn(prefs, bot.id, 'groups')) return
  void window.hq
    .call('notify', {
      title: bot.name,
      profile: bot.id,
      category: 'groups',
      eventId: last.id,
      detail: prefs.showBody
        ? notificationPreview(
            (last.author || bot.name) +
              ': ' +
              (previewSource(last.text) || last.files?.[0]?.name || 'Attachment'),
          )
        : 'New group message',
    })
    .catch(() => {})
}
let groupVersion = 0
// A second HQ client can create, rename, or use a room while a different
// conversation is active. Refresh room rows without navigating away or
// replacing the active direct-chat draft.
export async function syncGroups() {
  const generation = ++groupVersion,
    version = rosterVersion
  if (get().status !== 'online' || isOpenClaw(get().host)) return
  try {
    const list = await window.hq.rpc('default', 'groups.list', {})
    if (generation !== groupVersion || version !== rosterVersion) return
    const previous = new Map(
      get()
        .bots.filter((b) => b.members)
        .map((b) => [b.id, b]),
    )
    const stamps = new Map(
      list.rooms.map((room) => [
        'room:' + room.room_id,
        JSON.stringify([room.authority_gateway_id, room.authority_epoch, room.revision, room.latest_seq]),
      ]),
    )
    for (const id of roomPreviews.keys()) if (!stamps.has(id)) roomPreviews.delete(id)
    const rooms = list.rooms.map(placedRoom).map((bot) => {
      const old = previous.get(bot.id)
      if (old && !bot.appRoom && (old.roomRevision ?? 0) > (bot.roomRevision ?? 0)) return old
      return {
        ...bot,
        session: old?.session,
        preview: old?.preview || '',
        lastActive: Math.max(old?.lastActive ?? 0, bot.lastActive),
      }
    })
    const selected = get().active
    if (selected.startsWith('room:') && !rooms.some((r) => r.id === selected)) {
      void selectBot('default')
      toast('That group is no longer available.')
    }
    for (const id of roomAlerts.keys()) if (!rooms.some((room) => room.id === id)) roomAlerts.delete(id)
    const prior = [...previous.values()]
    if (!sameBots(prior, rooms))
      set((state) => ({ bots: [...state.bots.filter((b) => !b.members), ...rooms] }))
    const openRoom = () => (get().noChat ? undefined : get().active)
    if (openRoom()?.startsWith('room:')) revalidate(get().key)
    const queue = rooms.filter(
      (bot) => bot.id !== openRoom() && bot.roomSeq && roomPreviews.get(bot.id) !== stamps.get(bot.id),
    )
    const queued = new Set(queue.map((bot) => bot.id))
    for (const id of roomAlerts.keys()) if (!queued.has(id)) roomAlerts.delete(id)
    for (const bot of queue) {
      const waiting = roomAlerts.get(bot.id)
      const old = previous.get(bot.id)
      if (waiting) waiting.carried = true
      else if (old)
        roomAlerts.set(bot.id, {
          seq: old.roomSeq,
          appRevision: old.appRoom ? old.roomRevision : undefined,
          time: old.lastActive || 0,
        })
    }
    const work = [...queue]
    const seenUpdates: Record<string, number> = {}
    await Promise.all(
      Array.from({ length: Math.min(3, work.length) }, async () => {
        while (work.length && generation === groupVersion && version === rosterVersion) {
          const bot = work.shift()!
          const page = await roomPage(bot.id.slice(5), bot.roomSeq!, 24).catch(() => null)
          const last = page?.rows.findLast((m) => m.role === 'assistant' || m.role === 'user')
          if (!page || generation !== groupVersion || version !== rosterVersion || bot.id === openRoom())
            continue
          roomPreviews.set(bot.id, stamps.get(bot.id)!)
          if (!last) continue
          const preview = [
            last.author || 'You',
            short(cleanPreviewText(messageWords(last)) || last.files?.[0]?.name || 'Attachment'),
          ].join(': ')
          patchBot(bot.id, { preview, lastActive: last.time })
          const { prefs } = get()
          const old = roomAlerts.get(bot.id)
          roomAlerts.delete(bot.id)
          if (
            old &&
            last.role === 'assistant' &&
            last.time > old.time &&
            (!old.carried || last.time > (prefs.seen[bot.id] ?? 0)) &&
            (old.seq !== bot.roomSeq ||
              (bot.appRoom && old.appRevision !== undefined && old.appRevision !== bot.roomRevision))
          ) {
            notifyRoom(bot, last)
          } else if (prefs.seen[bot.id] === undefined) seenUpdates[bot.id] = last.time
        }
      }),
    )
    if (generation === groupVersion && version === rosterVersion) {
      const missing = Object.entries(seenUpdates).filter(([id]) => get().prefs.seen[id] === undefined)
      if (missing.length) pref({ seen: { ...get().prefs.seen, ...Object.fromEntries(missing) } })
    }
  } catch {
    /* Keep the last room list during reconnects and on older gateways. */
  }
}
// A reconnect can leave the triggering turn outside the loaded page.
function verifyReply(key: string, ev: ChatFrame, thread: Thread, last: Message, deliver?: () => void) {
  const gateway = get().host?.gatewayId
  const seen = get().prefs.seen[ev.profile]
  const account = accountChanges.get(ev.profile)
  const sid = thread.storedId || thread.requested || ev.sid
  const saved = record(ev.payload.persisted_turn).final_assistant_row_id
  void window.hq
    .call('replyAudience', {
      profile: ev.profile,
      sid,
      id: last.id,
      text: last.text.length <= 8192 ? last.text : '',
      run: ev.run,
      row: typeof saved === 'number' ? saved : undefined,
    })
    .catch(() => true)
    .then((visible) => {
      const now = get()
      const active = now.threads[key]
      if (visible === 'withheld') {
        // The streamed answer has no stored counterpart to replace it.
        if (
          now.host?.gatewayId === gateway &&
          accountChanges.get(ev.profile) === account &&
          active?.sid === ev.sid
        )
          update(key, (old) => ({ ...old, rows: old.rows.filter((m) => m.id !== last.id) }))
        return
      }
      // Live frames do not say who started the turn. Stored rows do, so a reply
      // written to another Bot is read back and folded rather than left loose.
      if (!visible && now.host?.gatewayId === gateway && active?.sid === ev.sid) revalidate(key)
      // In the chat being read this only holds back a withheld answer.
      if (
        !deliver ||
        (!visible && !isForeground(key, now, document.hasFocus() && !windowHidden())) ||
        (!thread.requested && now.prefs.seen[ev.profile] !== seen) ||
        now.host?.gatewayId !== gateway ||
        accountChanges.get(ev.profile) !== account ||
        !active ||
        active.sid !== ev.sid ||
        active.profile !== ev.profile ||
        active.loading ||
        active.error ||
        active.cachedAt ||
        active.rows.findLast((m) => m.role === 'assistant' && !m.commentary)?.id !== last.id
      )
        return
      deliver()
    })
}
const creditClaims = new CreditClaims()
const tellNotice = (notice: Notice) => void window.hq.call('notify', notice).catch(() => {})
/** A screen or browser started in a chat this window has not opened. */
function presenceElsewhere(ev: ChatFrame) {
  const state = get(),
    bot = state.bots.find((b) => b.id === ev.profile && !b.hidden && !b.members)
  if (!bot || presenceStarted(ev, bot, state, document.hasFocus() && !windowHidden(), tellNotice)) return
  const n = eventNotice(ev, emptyThread(ev.profile, ev.sid), state.prefs, bot.name, '')
  if (n?.category === 'computer' && bot.computerAlert !== false) tellNotice(n)
}
function notifyEvent(
  key: string,
  ev: Extract<DesktopEvent, { kind: 'chat' | 'request' }>,
  thread: Thread,
  body: string,
) {
  const state = get()
  const bot = state.bots.find((b) => b.id === ev.profile)
  if (!bot || bot.hidden) return
  const front = document.hasFocus() && !windowHidden()
  if (ev.kind === 'chat' && presenceStarted(ev, bot, state, front, tellNotice)) return
  const n = eventNotice(ev, thread, state.prefs, bot.name, body)
  if (n?.category === 'computer' && bot.computerAlert === false) return
  if (n?.category === 'billing' && n.eventId && creditKey(n.eventId)) {
    const claim = creditClaims.show(ev.profile, ev.sid, n.eventId, n.occurrence || '')
    if (claim.withdraw) clearNotices({ profile: ev.profile, category: 'billing', eventId: claim.withdraw })
    if (!claim.fresh || front) return
  } else if (isForeground(key, state, front)) return
  const levels = record(state.prefs.sessionPrefs.projectNotify)
  const project = projectAlertKey(thread, state.prefs, levels)
  if (!n || !allowsProjectAlert(project && levels[project], n.category ?? '')) return
  if (n.sid) n.chat = thread.storedId || thread.requested || n.sid
  if (state.prefs.showBody && thread.requested && thread.title) n.place = thread.title
  n.viewing = key === state.key
  n.outside = outsideChat(chatOrigin(thread))
  // Credits belong to the account, not the chat.
  if (n.outside && !outsideAlertsOn(state.prefs) && n.category !== 'billing') return
  if (n.category === 'replies') {
    if (front && state.prefs.replyPeek && !state.modal && !state.gatewayOpen && !state.recording) {
      const old = state.peek
      set({
        peek: {
          key,
          profile: ev.profile,
          sid: ev.sid,
          title: n.title,
          detail: n.detail,
          others: old ? old.others + Number(old.key !== key) : 0,
        },
      })
      return
    }
  }
  void window.hq.call('notify', n).catch(() => {})
}
function showOpeningPage(id: string, profile: string, sid: string, rows: Message[]) {
  const entry = openingPages.get(id)
  const s = get()
  if (!entry || s.key !== entry.key || loading.get(entry.key) !== entry.request || s.status !== 'online')
    return
  const t = s.threads[entry.key]
  // The exact transcript may arrive after a shorter sidebar preview while
  // resume is still pending. Both displays remain inert until open finishes.
  if (
    !t?.loading ||
    t.profile !== profile ||
    t.rows.length ||
    !rows.length ||
    ((t.sid || t.requested) && (t.sid || t.requested) !== sid)
  )
    return
  update(entry.key, { openingRows: rows })
}

function draftReady(draft: ReadyDraft) {
  const { prefs, bots } = get()
  if (document.hasFocus() && !windowHidden()) {
    if (!document.querySelector('.mac-access'))
      toast(
        uiText(
          draft.kind === 'text'
            ? 'A text draft is ready in Settings → Device Access.'
            : 'An email draft is ready in Settings → Device Access.',
        ),
      )
  } else if (prefs.notifications && !isMuted(prefs, draft.profile))
    void window.hq
      .call(
        'notify',
        draftNotice(draft, bots.find((b) => b.id === draft.profile)?.name ?? '', prefs.showBody),
      )
      .catch(() => {})
}

/** The person sees the request, then Send opens the main Bot's chat and sends it. The composer's draft stays. */
function askPluginRestart({ profile, plugin, label }: { profile: string; plugin: string; label: string }) {
  const state = get()
  if (state.host?.readOnly) return toast(readOnlyMessage)
  // The one that runs beside the server, as on the iPhone, whichever Bot is the main one here.
  if (!state.bots.some((b) => b.id === 'default' && !b.members)) return toast('Choose an available Bot.')
  const words = restartPrompt({
    label,
    plugin,
    bot: state.bots.find((b) => b.id === profile)?.name ?? '@' + profile,
  })
  void import('./chatRequest')
    .then((m) =>
      m.confirmRequest({ profile: 'default', title: uiText(restartTitle).replace('%@', () => label), words }),
    )
    .catch(toast)
}
export function receive(ev: DesktopEvent) {
  if (ev.kind === 'openingHistory') return showOpeningPage(ev.id, ev.profile, ev.sid, ev.rows)
  if (ev.kind === 'rosterChanged') {
    if (get().status === 'online') void loadRoster('poll')
    return
  }
  if (
    ev.kind === 'linkedChat' ||
    ev.kind === 'gatewayRequests' ||
    ev.kind === 'linkedBotsChanged' ||
    ev.kind === 'gatewayDirectoryChanged'
  )
    return
  if (ev.kind === 'usageChanged' && ev.accounts) {
    accountChanges.set(ev.profile, (accountChanges.get(ev.profile) ?? 0) + 1)
    replyPictures.clear()
    artifactThumbs.clear()
  }
  if (
    ev.kind === 'serviceChanged' ||
    ev.kind === 'usageChanged' ||
    ev.kind === 'providerAuth' ||
    ev.kind === 'macPushChanged'
  )
    return
  if (ev.kind === 'clawChange' && ev.page === 'sessionGroups')
    useSessionChanges.setState((s) => ({ version: s.version + 1 }))
  if (ev.kind === 'clawProgress' || ev.kind === 'clawChange') return
  if (ev.kind === 'reviewConnection') {
    const { host, modal, gatewayOpen, recording, discardWork, workEdit, guardBotInfoClose } = get()
    if (
      !host ||
      modal ||
      gatewayOpen ||
      recording ||
      discardWork ||
      workEdit ||
      guardBotInfoClose ||
      document.querySelector('dialog[open],:popover-open')
    )
      return toast('Finish the open action, then open the gateway link again.')
    patchHost({ gatewayPrefill: { address: ev.address, name: '' } })
    set({ gatewayOpen: 'add' })
    return
  }
  if (
    ev.kind === 'appLink' ||
    ev.kind === 'macShareReady' ||
    ev.kind === 'macShareSend' ||
    ev.kind === 'macShortcut' ||
    ev.kind === 'shortcutCancelled'
  )
    return
  if (ev.kind === 'macAccessChanged') {
    if (ev.draft && !window.hq.utility) draftReady(ev.draft)
    return
  }
  if (ev.kind === 'vaultChanged' || ev.kind === 'userDeviceChanged') return
  if (ev.kind === 'utilityAccess') {
    patchHost({ readOnly: ev.readOnly })
    return
  }
  if (ev.kind === 'utilityOwner') {
    const q = ev.intent
    if (q.type === 'preferences') return pref(q.changes)
    if (q.type === 'planTaken')
      return void import('./goalPlan').then((m) => m.tellPlanFrom(q.offer)).catch(toast)
    if (q.type === 'goalUpdate')
      return void import('./goalPlan').then((m) => m.askUpdateFrom(q.goal)).catch(toast)
    if (q.type === 'tasksChanged') {
      window.dispatchEvent(new Event('hq.tasks.changed'))
      return
    }
    const state = get()
    if (q.type === 'pluginRestart' && state.modal === 'agent' && state.guardSettingsClose)
      return state.guardSettingsClose(() => {
        modal()
        askPluginRestart(q)
      })
    if (state.recording || state.modal || state.gatewayOpen)
      return toast('Finish the open action in this window first.')
    if (q.type === 'pluginRestart') return askPluginRestart(q)
    if (q.type === 'gateways') return set({ gatewayOpen: q.entry ?? true })
    if (q.type === 'work') return navigate(q.page, q.profile)
    if (!state.bots.some((b) => b.id === q.profile)) return toast('This Bot is no longer available.')
    if (q.type === 'computer') return q.setup ? openScreenSetup(q.profile) : modal('computer', q.profile)
    if (q.type === 'watchBrowser')
      return void import('./components/chatViewing')
        .then((m) => {
          const bot = get().bots.find((b) => b.id === q.profile)
          if (bot) m.watchTaskBrowser(bot, q.sid)?.action()
        })
        .catch(toast)
    if (q.type === 'phone') return guardWorkspace(() => void returnToCall(q, q.call).catch(toast))
    if (q.type === 'draft') {
      if (state.host?.readOnly) return toast(readOnlyMessage)
      return startDraft(q.profile, q.text)
    }
    if (q.type === 'chat')
      return guardWorkspace(
        () =>
          void selectBot(q.profile, q.sid).then(() => {
            if (!q.note) return
            const t = current()
            if (
              !t ||
              t.profile !== q.profile ||
              t.sid !== q.sid ||
              t.readonly ||
              t.archived ||
              t.loading ||
              t.submitting ||
              t.error ||
              t.draft ||
              t.quoted ||
              t.files.length ||
              get().host?.readOnly
            )
              return toast('Check the original chat first. Its draft is unchanged.')
            setDraft(q.note)
          }),
      )
    return
  }
  if (ev.kind === 'gatewaySessionEdit') {
    const { action, profile, row } = ev.edit
    const s = get()
    if (
      s.modal ||
      s.gatewayOpen ||
      s.host?.readOnly ||
      s.status !== 'online' ||
      !s.gatewayTabs?.enabled ||
      !s.bots.some((b) => b.id === profile && !b.hidden && !b.members)
    )
      return toast('Finish the current task and refresh Sessions before changing this chat.')
    if (action === 'rename') return set({ modal: 'renameGatewayChat', gatewayRename: ev.edit })
    void import('./sessionActions')
      .then(({ changeSession }) => changeSession(profile, row, action))
      .catch(toast)
    return
  }
  // Updates and add-ons keep their own copies.
  if (ev.kind === 'gatewayRosterChanged' || ev.kind === 'hermesUpdates' || ev.kind === 'addOns') return
  if (ev.kind === 'gatewayTabs') return receiveGatewayTabs(ev.snapshot)
  if (ev.kind === 'gatewayTabPage') {
    if (!get().bots.some((b) => b.id === ev.profile) || get().recording) return
    if (ev.sid && lockedSession(ev.profile, ev.sid))
      return toast('This chat is being updated. Wait or undo the deletion first.')
    if (ev.page && (!Object.hasOwn(destinations, ev.page) || !canOpenWork(get().host, ev.page))) return
    const { gatewayOpen, modal: dialog } = get()
    if (gatewayOpen || (dialog && dialog !== 'agent'))
      return toast('Finish the open action in this window first.')
    const jump = () => {
      set({ windowJump: ev })
      if (ev.page) navigate(ev.page, ev.profile)
      else if (ev.directory) modal('sessions', ev.profile)
      else void selectBot(ev.profile, ev.sid)
    }
    return guardSettings(() => guardWorkspace(() => void guardBotInfo(jump)))
  }
  if (ev.kind === 'watch' || ev.kind === 'shells' || ev.kind === 'liveVoice' || ev.kind === 'commandHistory')
    return
  if (ev.kind === 'noticeError') return toast(ev.detail)
  if (ev.kind === 'releaseTools' || ev.kind === 'audioInterrupted') {
    window.speechSynthesis?.cancel()
    return
  }
  if (ev.kind === 'reconnect') {
    if (get().status === 'offline') void loadRoster('retry')
    return
  }
  if (ev.kind === 'awake') {
    if (canReconnect() && navigator.onLine && !windowHidden()) void loadRoster('recover')
    else if (get().status === 'online') {
      if (!windowHidden()) {
        void refreshPreviews()
        void syncGroups()
      } else {
        roomsDirty = true
        previewsDirtyAll = true
      }
    }
    return
  }
  if (ev.kind === 'remoteTasks') {
    const { host } = get()
    if (host) set({ host: { ...host, remoteTasks: ev.available } })
    return
  }
  if (ev.kind === 'gatewaySwitching') {
    patchHost({ canSwitchGateways: ev.available })
    return
  }
  if (ev.kind === 'gatewayRenamed') {
    patchHost({ gatewayName: ev.name })
    return
  }
  if (ev.kind === 'draftUpload') return noteDraftUpload(ev)
  if (ev.kind === 'transfer') return
  if (ev.kind === 'upload') {
    set((state) => {
      let threads = state.threads
      let changed = false
      for (const [key, t] of Object.entries(state.threads)) {
        const rows = uploadProgress(t.rows, ev)
        if (rows === t.rows) continue
        if (!changed) {
          threads = { ...state.threads }
          changed = true
        }
        threads[key] = { ...t, rows }
      }
      return changed ? { threads } : state
    })
    return
  }
  if (ev.kind === 'attachmentLimit') {
    patchHost({ attachmentLimitMB: ev.mb })
    return
  }
  if (ev.kind === 'guideBookmark') {
    patchHost({ guideBookmark: ev.topic })
    return
  }
  if (ev.kind === 'appUpdate') {
    patchHost({ appUpdate: ev.phase })
    return
  }
  if (ev.kind === 'hardware') {
    patchHost({ hardware: ev.enabled })
    return
  }
  if (ev.kind === 'refresh' && ev.tasks) {
    window.dispatchEvent(new Event('hq.tasks.changed'))
    return
  }
  if (ev.kind === 'refresh' && ev.tiles) {
    window.dispatchEvent(new CustomEvent('hq.tiles.changed', { detail: ev.tiles }))
    return
  }
  if (ev.kind === 'refresh' && ev.jobs) return
  if (ev.kind === 'sendSaved') {
    if (retries.get(ev.id)?.profile === ev.profile) savedSends.get(ev.id)?.()
    savedSends.delete(ev.id)
    return
  }
  if (ev.kind === 'recoveryUnavailable')
    return toast('Encrypted recovery unavailable. Keep this window open until delivery is confirmed.')
  if (ev.kind === 'browser') {
    const { browserOpen, workspace, modal } = get()
    return browserEvent(
      ev,
      browserOpen && !workspace && !modal ? current()?.browserScope : undefined,
      closeBrowser,
    )
  }
  if (ev.kind === 'navigate') {
    if (ev.action === 'editLinkedBot' || ev.action === 'infoLinkedBot') {
      const state = get()
      if (
        state.modal ||
        state.gatewayOpen ||
        state.recording ||
        state.discardWork ||
        (ev.action === 'infoLinkedBot' && (state.workspace || state.manage))
      )
        return toast('Finish the open action in this window first.')
      const bot = state.bots.find((b) => b.id === ev.profile && !b.hidden && !b.members)
      if (!bot || state.status !== 'online') return toast('Refresh Bots and choose an available Bot.')
      if (ev.action === 'editLinkedBot') return modal('edit', bot.id)
      return set({ manage: { profile: bot.id }, sidebarOpen: false })
    }
    // A new sign-in or device grant can arrive while Gateways or Settings is still open.
    // Reconnect without dismissing settings, changing the selection or clearing a draft.
    if (ev.action === 'reauthenticated') {
      reconnectPaused = false
      void loadRoster('retry')
      return
    }
    if (ev.action.startsWith('desk.') || ev.action.startsWith('need.')) return
    if (ev.action === 'modelChat') return openModelChat(ev.profile ?? '', ev.model)
    if (ev.action === 'task' && ev.task) {
      if (get().modal || get().discardWork) return toast('Finish the open dialog to view Tasks.')
      return navigate('tasks', ev.profile, ev.task)
    }
    if (ev.action === 'alarms') {
      const { modal, gatewayOpen, discardWork, recording } = get()
      if (modal || gatewayOpen || discardWork || recording)
        return toast(uiText('An alarm is ringing. Stop it in Settings → Device Access.'))
      return settings('Device Access', undefined, 'alarms')
    }
    if (ev.action === 'mail') {
      const { modal, gatewayOpen, discardWork, recording } = get()
      if (modal || gatewayOpen || discardWork || recording)
        return toast(uiText('Finish the open dialog, then review the draft in Settings → Device Access.'))
      return settings('Device Access', ev.profile, 'mail')
    }
    if (ev.action === 'providers') {
      if (get().modal || get().discardWork) return toast('Finish the open dialog to view Provider accounts.')
      return openAgent('model', 'provider-accounts', ev.profile)
    }
    // A new window of HQ's own Bots hears which Bot to show a moment after it opened. If it already shows that Bot,
    // whatever the person opened over it by then stays. A click on an alert always goes to the chat.
    if (ev.waited && isHQ(get().host) && ev.action === 'chat' && !ev.sid && !get().noChat &&
      ev.profile === get().active && get().key === keyFor(ev.profile)) return
    command(ev.action, ev.profile, ev.sid)
    return
  }
  if (
    ev.kind === 'viewingRefresh' ||
    ev.kind === 'combinedTasksChanged' ||
    ev.kind === 'voice' ||
    ev.kind === 'boardChanged' ||
    ev.kind === 'browserActivity' ||
    ev.kind === 'callAsked' ||
    ev.kind === 'updateEnded'
  )
    return
  if (ev.kind === 'refresh') {
    if (ev.tasks || ev.jobs || ev.projects || ev.tiles) return
    if (ev.rooms) {
      if (ev.profile === 'default') {
        clearTimeout(groupTimer)
        groupTimer = window.setTimeout(() => void syncGroups(), 350)
      }
      return
    }
    // Always invalidate immediately on event arrival; throttle fetches while hidden.
    previewEpochs.set(ev.profile, (previewEpochs.get(ev.profile) ?? 0) + 1)
    verifiedPreviews.delete(ev.profile)
    changedProfiles.add(ev.profile)
    planPreviews()
    return
  }
  if (ev.kind === 'connection') {
    if (ev.profile === 'default') transportRetry = ev.state === 'reconnecting'
    if (ev.state !== 'online') {
      pendingReady.delete(ev.profile)
      for (const [key, ref] of resumes) if (ref.profile === ev.profile) resumes.delete(key)
      // The first preview may itself open the connection. Only an actual
      // disconnect invalidates the read that is waiting for gateway.ready.
      previewEpochs.set(ev.profile, (previewEpochs.get(ev.profile) ?? 0) + 1)
      verifiedPreviews.delete(ev.profile)
      if (ev.profile === 'default') roomPreviews.clear()
      for (const [id, { key }] of openingPages) {
        const thread = get().threads[key]
        if (thread?.profile !== ev.profile) continue
        openingPages.delete(id)
        if (thread.openingRows) update(key, { openingRows: undefined })
      }
    }
    flushDeltas()
    if (ev.state !== 'online') {
      const stale: Record<string, Thread> = {}
      for (const [key, t] of Object.entries(get().threads)) {
        if (t.profile === ev.profile || (ev.profile === 'default' && t.profile.startsWith('room:'))) {
          loading.delete(key)
          deferred.delete(key)
          reloadAfter.delete(key)
          // The default profile may stay online when another socket fails.
          // Block actions on the old authority before any queued resume or
          // user selection, without blocking edits to the main composer.
          if (t.sid && !t.cachedAt && !t.submitting && t.profile === ev.profile)
            stale[key] = { ...t, loading: true }
          if (t.groupWindow || t.groupMethods)
            stale[key] = { ...(stale[key] ?? t), groupWindow: undefined, groupMethods: undefined }
        }
        if (t.profile === ev.profile && t.prompts.length)
          stale[key] = {
            ...(stale[key] ?? t),
            promptDisconnected: true,
            prompts: t.prompts.filter((q) => q.type !== 'secret' && q.type !== 'sudo'),
          }
      }
      if (Object.keys(stale).length) set((s) => ({ threads: { ...s.threads, ...stale } }))
    }
    // A transport can be ready even when the account's roster was refused.
    // A cold offline copy may only resume with a verified roster.
    if (
      ev.state === 'online' &&
      get().status !== 'online' &&
      (get().status === 'connecting' ||
        current()?.cachedAt ||
        !get().bots.length ||
        pendingReady.size ||
        (isOpenClaw(get().host) && ev.profile === 'default' && canReconnect()))
    ) {
      pendingReady.add(ev.profile)
      if (ev.profile === 'default' && canReconnect()) void loadRoster('recover')
      return
    }
    if (
      ev.profile === 'default' &&
      get().bots.length &&
      (ev.state === 'online' || get().status !== 'connecting')
    ) {
      if (ev.state === 'offline' && reconnectPaused) return
      if (ev.state === 'online' && reconnectPaused && isOpenClaw(get().host)) return
      const priorError = get().error
      const keepError = get().status === 'offline' && !!priorError && !/^Reconnecting to /.test(priorError)
      set({
        status: ev.state === 'online' ? 'online' : 'offline',
        error:
          ev.state === 'online'
            ? undefined
            : keepError
              ? priorError
              : 'Reconnecting to ' + engineName(get().host) + '…',
      })
    }
    if (ev.profile === 'default' && ev.state === 'reconnecting')
      setNextTry(ev.retryIn === undefined ? undefined : Date.now() + ev.retryIn)
    if (ev.state === 'online') resumeProfile(ev.profile)
    return
  }
  if (ev.kind === 'chat' && ev.type === 'message.unsent') return notSent(ev)
  const key = eventKey(ev.profile, ev.sid)
  if (ev.kind === 'chat' && ev.type === 'process.finished') {
    const thread = key && get().threads[key]
    if (key && thread && thread.sid === ev.sid) notifyEvent(key, ev, thread, '')
    return
  }
  if (!key) {
    if (ev.kind === 'chat') presenceElsewhere(ev)
    return
  }
  if (loading.has(key) || get().threads[key].submitting) {
    flushDeltas(key)
    const q = deferred.get(key) ?? new DeferredChat()
    q.push(isStreamDelta(ev) ? streamDelta(ev) : ev)
    deferred.set(key, q)
    return
  }
  if (isStreamDelta(ev) && typeof requestAnimationFrame === 'function') {
    const batch = streamDeltas.get(key) ?? []
    const delta = streamDelta(ev)
    batch.push(delta)
    streamDeltas.set(key, batch)
    // Hidden windows can suspend animation frames indefinitely. Bound both
    // the number and size of retained deltas, even when timers are throttled.
    const chunk = delta.payload.text
    queuedChars += 128 + (typeof chunk === 'string' ? chunk.length : 0)
    if (batch.length >= 256 || queuedChars >= 128 * 1024) flushDeltas()
    else if (!streamFrame && !streamFallback) {
      if (!windowHidden()) streamFrame = requestAnimationFrame(() => flushDeltas())
      streamFallback = setTimeout(() => flushDeltas(), 250)
    }
    return
  }
  flushDeltas(key)
  // A terminal event can use the buffered answer without repeating it.
  // Compare notification and preview content to the just-flushed state.
  const t = get().threads[key]
  if (ev.kind === 'preview') {
    if (t.sid !== ev.sid || key !== get().key || get().modal || get().workspace || get().noChat) return
    if (ev.close) {
      if (!ev.url || ev.url === t.suggestedPage?.url) update(key, { suggestedPage: undefined })
      if (get().browserOpen && t.browserScope) {
        const pages = usePages.getState()[t.browserScope]
        const tab = pages?.tabs.find((tab) => tab.id === pages.selected && tab.sharing)
        if (tab && tab.url === ev.url) void closeTab(t.browserScope, tab.id).catch(toast)
        else if (tab && !ev.url) closeBrowser()
      }
    } else if (ev.url && roomForPage(t)) {
      openQuietly(ev.url)
      update(key, { suggestedPage: undefined })
      void openBrowser(ev.url).catch(toast)
    } else if (ev.url) update(key, { suggestedPage: { url: ev.url, label: ev.label } })
    return
  }
  if (ev.kind === 'request') {
    update(key, (old) => updateQuestion(old, ev.request))
    notifyEvent(key, ev, get().threads[key], '')
    return
  }
  if (ev.type === 'session.replay_gap') return recoverGap(ev, [])
  update(key, (old) => {
    const next = eventIn(old, ev)
    // Kept before the finished reply is drawn, so its time shows at once.
    if (ev.type === 'message.complete') noteTurn(old, next, ev.payload, get().host, get().gatewayTabs?.id)
    return next
  })
  const next = get().threads[key]
  if (next === t || queueCancellation(t, ev)) return
  if (
    isOpenClaw(get().host) &&
    next.revision === undefined &&
    t.running &&
    !next.running &&
    ['message.complete', 'turn.interrupted', 'error'].includes(ev.type)
  )
    void loadChat(key, true)
  // Approval alerts open the conversation. Replaying the same request changes
  // its review frame, but the existing alert still points to the right chat.
  for (const old of t.prompts) {
    const pending = next.prompts.some(
      (q) =>
        q.id === old.id &&
        q.generation === old.generation &&
        (q.frame === old.frame || (old.type === 'approval' && q.type === 'approval')),
    )
    if (!pending)
      clearNotices({ profile: ev.profile, sid: ev.sid, eventId: 'request:' + old.id + ':' + old.generation })
  }
  if (ev.type === 'notification.clear') {
    const id = string(ev.payload.key ?? ev.payload.id)
    if (creditKey(id)) {
      if (creditClaims.clear(ev.profile, ev.sid, id, ev.payload.scope))
        clearNotices({ profile: ev.profile, eventId: id, category: 'billing' })
      if (ev.payload.scope === 'account')
        for (const [other, chat] of Object.entries(get().threads))
          if (chat.profile === ev.profile && chat.attention?.some((n) => n.key === id))
            update(other, { attention: chat.attention.filter((n) => n.key !== id) })
    } else if (id)
      for (const category of ['billing', 'work'] as const)
        clearNotices({ profile: ev.profile, sid: ev.sid, eventId: id, category })
  }
  // One notice speaks for the whole turn, so Watch stays at hand between two tools.
  if (['message.complete', 'error', 'turn.interrupted'].includes(ev.type))
    clearNotices({ profile: ev.profile, sid: ev.sid, category: 'computer' })
  if (
    needsStream(ev) &&
    !hiddenBody(ev.payload) &&
    !ev.payload.error &&
    ev.payload.status !== 'error' &&
    ev.payload.status !== 'interrupted' &&
    !assistantText(ev.payload, '')
  ) {
    // session.info can mark the run idle and retire the segment just before
    // its receipt arrives. Only fetch a missing public row, never a replay.
    const saved = record(ev.payload.persisted_turn).final_assistant_row_id
    if (
      typeof saved === 'number'
        ? !next.rows.some((m) => m.id === 'row:' + saved && m.role === 'assistant')
        : t.segmentBuffer?.incomplete
    )
      return recoverGap(ev, [ev])
  }
  // An answer in words that was never streamed still comes from the saved reply.
  if (noticeForSilence(t, ev)) return revalidate(key)
  if (ev.type === 'message.complete' || ev.type === 'approval.request' || ev.type === 'clarify.request') {
    const last = next.rows.findLast(
      (r) =>
        (r.role === 'assistant' || r.role === 'error' || r.update?.kind === 'job') &&
        (!ev.run || r.run === ev.run || (r.role === 'error' && !t.rows.includes(r))),
    )
    if (
      ev.type === 'message.complete' &&
      (!last ||
        t.rows.includes(last) ||
        hiddenMessage(ev.payload) ||
        (last.role !== 'error' &&
          !responseText(
            assistantText(
              ev.payload,
              displayText(ev.payload, t.streamId && ev.payload.text == null ? t.segmentBuffer?.source : ''),
            ),
          ).trim()))
    )
      return
    // The person's own message is in the rows under the run it started. Any
    // other turn can end with a reply the gateway kept for the Bot that asked.
    const ownTurn = !!ev.run && next.rows.some((m) => m.role === 'user' && m.run === ev.run)
    const quiet =
      ev.type === 'message.complete' &&
      !!last &&
      !isOpenClaw(get().host) &&
      !ev.profile.startsWith('room:') &&
      !alertMessages(next.rows).some((m) => m.id === last.id)
    // A collapsed scheduled report can alert without marking the Bot unread.
    const collapsed =
      ev.type === 'message.complete' &&
      last?.update?.kind === 'job' &&
      !unreadMessages(next.rows).some((m) => m.id === last.id)
    const checkAudience =
      ev.type === 'message.complete' &&
      last?.role === 'assistant' &&
      !last.update &&
      !isOpenClaw(get().host) &&
      !ev.profile.startsWith('room:')
    const silent = quiet || (!!checkAudience && quietPreview(last.text))
    if (silent && (ownTurn || !checkAudience)) return
    const deliver = () => {
      const shown = ev.type === 'message.complete' && last && lastShownMessage(next.rows)?.id === last.id
      const body =
        ev.type === 'message.complete'
          ? shown
            ? short(cleanPreviewText(last.text))
            : ''
          : 'Waiting for your reply'
      const when = Date.now()
      // The sidebar derives its waiting label from live prompts. Preserve the
      // conversation preview for a dismissal that produces no follow-up text.
      if (!next.requested && !key.includes('::draft-') && body)
        patchBot(ev.profile, {
          ...(ev.type === 'message.complete' ? { preview: body } : {}),
          lastActive: when,
          unreadAt: when,
        })
      const state = get()
      const cue = completionSound(state.prefs)
      const reads =
        shown &&
        readsAloud(state.prefs) &&
        t.running &&
        autoReadable(last) &&
        !t.prompts.length &&
        key === state.key &&
        !state.liveTalkKey &&
        state.modal !== 'voice'
      if (reads) set({ replyToRead: { key, id: last.id, run: ev.run || last.run } })
      if (
        shown &&
        last.role === 'assistant' &&
        !state.recording &&
        !state.liveTalkKey &&
        state.modal !== 'voice' &&
        !isMuted(state.prefs, ev.profile) &&
        isForeground(key, state, document.hasFocus() && !windowHidden())
      ) {
        const levels = record(state.prefs.sessionPrefs.projectNotify)
        const folder = projectAlertKey(next, state.prefs, levels)
        if (allowsProjectAlert(folder && levels[folder], 'replies')) {
          if (!reads && cue && shouldPlayCue(key, when))
            void playCompletionSound(cue, state.prefs.completionVolume).catch(() => {})
        }
      }
      const viewed = ev.type === 'message.complete' && last && inlineAnswerShown(next, last)
      if (!viewed && !isForeground(key, state, document.hasFocus() && !windowHidden())) {
        if (next.requested) {
          unseenSideReply(key, next)
        } else if (!collapsed && !state.prefs.unread.includes(ev.profile))
          pref({ unread: [...state.prefs.unread, ev.profile] })
        notifyEvent(key, ev, next, shown ? last.text : '')
      } else if (next.requested) noteSeen(key)
      else markSeen(ev.profile, when)
    }
    if (checkAudience && !ownTurn) verifyReply(key, ev, next, last, silent ? undefined : deliver)
    else deliver()
  } else notifyEvent(key, ev, next, '')
}

let checking = false
let allowHiddenRefresh = false
const pendingPreviews = new Map<string, Bot | undefined>()
export async function refreshPreviews(
  profiles?: string[],
  roster?: Map<string, Bot>,
  baseline?: { bot: Bot; thread?: Thread },
  allowHidden = false,
) {
  if (get().status !== 'online') return
  if (allowHidden) allowHiddenRefresh = true
  for (const id of profiles ?? get().bots.map((bot) => bot.id)) pendingPreviews.set(id, roster?.get(id))
  if (checking) return
  checking = true
  try {
    while (pendingPreviews.size && get().status === 'online') {
      if (windowHidden() && !allowHiddenRefresh) {
        for (const id of pendingPreviews.keys()) changedProfiles.add(id)
        pendingPreviews.clear()
        break
      }
      allowHiddenRefresh = false
      const before = baseline?.bot ?? activeBot(),
        opened = baseline?.thread ?? current()
      baseline = undefined
      const work = get()
        .bots.filter((bot) => !bot.members && pendingPreviews.has(bot.id))
        .map((bot) => pendingPreviews.get(bot.id) ?? { ...bot, sessionStamp: undefined })
      pendingPreviews.clear()
      const version = rosterVersion
      await previews(work, version)
      const after = activeBot(),
        t = current()
      // An open or stream can update its own sidebar preview while the
      // remaining profiles are read. Do not replace that newer transcript
      // or invalidate a review someone has already started on it.
      const sessionMoved = !!after?.session && !!t?.sid && after.session !== t.sid
      if (
        version === rosterVersion &&
        before &&
        before.id === after?.id &&
        work.some((bot) => bot.id === before.id) &&
        opened?.sid &&
        !opened.loading &&
        !opened.cachedAt &&
        opened.sid === t?.sid &&
        opened.rows === t.rows &&
        (sessionMoved ||
          after.lastActive > before.lastActive ||
          after.preview !== before.preview ||
          after.session !== before.session) &&
        !t.running &&
        !t.requested &&
        !t.submitting &&
        !t.loading &&
        get().key === keyFor(after.id)
      ) {
        if (sessionMoved) {
          if (!hasThreadDraft(t)) void loadChat(get().key, true, undefined, false, false, after.session)
        } else {
          void loadChat(get().key, true)
        }
      }
    }
  } finally {
    pendingPreviews.clear()
    checking = false
  }
}
export function command(action: string, profile?: string, sid?: string) {
  // The linked conversation owns its draft and outstanding delivery.
  // A global shortcut must not replace that dialog underneath a send.
  if (get().modal === 'linkedChat') {
    if (action === 'find') window.dispatchEvent(new Event('hq.linked.find'))
    return
  }
  if (action === 'find' || action === 'refresh') {
    if (
      get().modal === 'agent' &&
      action === 'find' &&
      !get().gatewayOpen &&
      !get().discardWork &&
      document.querySelectorAll('dialog[open]').length === 1 &&
      !document.querySelector(':popover-open,[role="menu"]')
    ) {
      window.dispatchEvent(new Event('hq.settings.find'))
      return
    }
    if (pageCommand(action, get())) return
  }
  if (get().gatewayOpen) return
  if (action === 'gateways') return set({ gatewayOpen: true })
  if (isOpenClaw(get().host) && ['apps', 'new', 'agent', 'watch'].includes(action) && !(['new', 'apps'].includes(action) && isHQ(get().host))) return
  if (get().host?.readOnly && ['new', 'attach', 'newChat', 'watch'].includes(action))
    return toast(readOnlyMessage)
  if (get().modal === 'agent' && action === 'search') {
    window.dispatchEvent(new Event('hq.settings.find'))
    return
  }
  // Global accelerators must not dismiss a settings review or an active Hermes wizard.
  if (get().modal === 'agent' || get().discardWork) return
  if (get().modal === 'otherChats' && ['compact', 'info', 'browser'].includes(action)) modal()
  if (get().noChat && ['find', 'info', 'browser', 'attach', 'export'].includes(action))
    return toast('Select a Bot first.')
  if (get().workspace && ['info', 'browser', 'attach', 'export'].includes(action)) {
    guardWorkspace(() => {
      navigate('chat')
      command(action, profile, sid)
    })
    return
  }
  if (!get().bots.length) {
    if (get().localBots.length && (action === 'agent' || action === 'settings'))
      openAgent('settings', undefined, 'default')
    else if (action === 'refresh') void loadRoster('retry')
    return
  }
  switch (action) {
    case 'delivery':
      if (profile && sid && get().bots.some((b) => b.id === profile && !b.members)) {
        guardWorkspace(() => {
          void openDelivery(profile, sid)
        })
      }
      break
    case 'watch':
      if (profile && sid && get().bots.some((b) => b.id === profile && !b.members))
        void selectBot(profile, sid).then(() => {
          if (
            current()?.profile === profile &&
            current()?.sid === sid &&
            !current()?.error &&
            current()?.rows.some(
              (m) => (m.pending || current()?.running) && m.role === 'tool' && computerCall(m.name || ''),
            )
          )
            modal('screen', profile)
          else toast('This computer session is no longer live.')
        })
      break
    case 'chat':
      if (profile && get().bots.some((b) => b.id === profile)) void selectBot(profile, sid)
      break
    case 'agent':
      openAgent()
      break
    case 'settings':
      settings()
      break
    case 'apps':
      modal('apps', workProfile())
      break
    case 'new':
    case 'search':
    case 'shortcuts':
      modal(action)
      break
    case 'newChat':
      newChat()
      break
    case 'find':
      findInChat()
      break
    case 'compact':
      if (window.innerWidth < 760) set((s) => ({ sidebarOpen: !s.sidebarOpen, floatInfo: false }))
      else if (get().sessionPanel && !get().workspace)
        set({ sessionPanel: get().sessionPanel === 'open' ? 'collapsed' : 'open' })
      else pref({ compact: !get().prefs.compact })
      break
    case 'browser':
      if (!get().modal) toggleBrowser()
      break
    case 'info':
      toggleInfo()
      break
    case 'attach': {
      const focus = document.activeElement
      const reply = focus?.closest('.reply-pane') ? get().reply : undefined
      if (!get().modal) void chooseFiles(false, reply?.key ?? get().key)
      break
    }
    case 'export':
      if (!get().modal && current()) modal('share')
      break
    case 'refresh': {
      // A local draft has no session to resume. Refresh the roster without
      // opening the profile's main conversation over the draft.
      const draft = get().key.includes('::draft-')
      void loadRoster(get().status === 'offline' ? 'retry' : draft ? 'poll' : 'refresh')
      break
    }
  }
}
// A background retry must not dismiss a setup step or tear down an offline
// Settings editor or terminal. An explicit check always remains available.
const openClawLocalCommands = new Set([
  '/',
  '/help',
  '/commands',
  '/new',
  '/model',
  '/reset',
  '/clear',
  '/stop',
])
export function isOpenClawLocalCommand(text: string) {
  const firstLine = text.trim().split(/\r?\n/, 1)[0].trim()
  if (!firstLine.startsWith('/')) return false
  const token = firstLine.split(/\s+/, 1)[0].toLowerCase()
  return openClawLocalCommands.has(token)
}
let navGeneration = 0
export const navigationGeneration = () => navGeneration
export function bumpNavigation() {
  return ++navGeneration
}
useHQ.subscribe((s, old) => {
  if (
    s.workspace !== old.workspace ||
    s.active !== old.active ||
    s.key !== old.key ||
    s.modal !== old.modal ||
    s.manage !== old.manage ||
    s.noChat !== old.noChat ||
    s.sessionPanel !== old.sessionPanel ||
    s.gatewayOpen !== old.gatewayOpen
  )
    navGeneration++
})
const terminalErrorCodes = new Set([
  'PAIRING_REQUIRED',
  'NOT_PAIRED',
  'AUTH_RATE_LIMITED',
  'RATE_LIMITED',
  'PROTOCOL_MISMATCH',
  'PROTOCOL_VERSION_MISMATCH',
  'CERTIFICATE_CHANGED',
  'CERTIFICATE_UNAVAILABLE',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'BOOTSTRAP_TOKEN_INVALID',
  'NO_AGENTS',
])
const terminalErrorPattern =
  /sign in|sign-in|authorization|unauthoriz|not authorized|permission|access refused|expired|credentials|approve this device|pair(?:ing)? required|not paired|limiting requests|rate.?limit|certificate|fingerprint|supports protocol|protocol (?:4|mismatch|version)/i
const isTerminalErrorText = (text?: string) => terminalErrorPattern.test(text ?? '')
let reconnectPaused = false
function isNonRetryable(error: unknown) {
  if (error && typeof error === 'object') {
    const rec = error as { nonRetryable?: unknown; retryable?: unknown; code?: unknown }
    if (rec.retryable === false || rec.nonRetryable === true) return true
    if (typeof rec.code === 'string' && terminalErrorCodes.has(rec.code)) return true
  }
  return false
}
let transportRetry = false
function canReconnect() {
  const s = get()
  if (needsReauth(s.error) || reconnectPaused || isTerminalErrorText(s.error)) return false
  return (
    !setupPaused &&
    !transportRetry &&
    s.status === 'offline' &&
    (s.bots.length > 0 ||
      (!s.modal &&
        !s.localGuide &&
        !s.gatewayOpen &&
        // HQ's own Bots never wait for Hermes to be installed.
        (isHQ(s.host) || (s.installation !== 'missing' && s.installation !== 'override'))))
  )
}
export function start() {
  if (!window.hq) {
    set({ status: 'offline', error: 'Open HQ Bot in the desktop app to connect to Hermes.' })
    return
  }
  // A first launch may end in setup before a roster is available.
  if (!existingSettings && !installation) save('whatsNew', highlightsRelease)
  const stop = window.hq.listen(receive)
  let hiddenSince: number | undefined
  const flushOnVisibility = () => {
    flushDeltas()
    if (windowHidden()) {
      hiddenSince ??= Date.now()
      clearTimeout(refreshTimer)
      refreshTimer = 0
      if (changedProfiles.size) planPreviews()
      clearTimeout(groupTimer)
      flushPersistence()
      return
    }
    clearTimeout(refreshTimer)
    refreshTimer = 0
    if (previewsDirtyAll) {
      previewsDirtyAll = false
      changedProfiles.clear()
      void refreshPreviews()
    } else if (changedProfiles.size) {
      const profiles = [...changedProfiles]
      changedProfiles.clear()
      void refreshPreviews(profiles)
    }
    if (roomsDirty) {
      roomsDirty = false
      void syncGroups()
    }
  }
  onVisibilityChange(flushOnVisibility)
  window.addEventListener('pagehide', flushPersistence)
  window.addEventListener('beforeunload', flushPersistence)
  window.addEventListener('storage', storageChanged)
  const stopViewing = startViewing(get, useHQ.subscribe)
  const stopMarks = startReadSync(get, pref, useHQ.subscribe)
  const stopSync = startSync(get, set, pref, useHQ.subscribe)
  const stopPresenceStates = startPresence(get, useHQ.subscribe)
  const stopDeliveries = watchDeliveries(get, useHQ.subscribe)
  const stopContinuity = watchContinuity(get, useHQ.subscribe, toast)
  const stopOutbox = watchOutbox()
  void memoRecovery.start(toast)
  let trimTimer: ReturnType<typeof setTimeout> | undefined
  const stopBudget = useHQ.subscribe((state, prior) => {
    if (state.key === prior.key || trimTimer || Object.keys(state.threads).length <= 24) return
    trimTimer = setTimeout(() => {
      trimTimer = undefined
      const threads = trimHistory(
        get(),
        (key) =>
          loading.has(key) ||
          deferred.has(key) ||
          streamDeltas.has(key) ||
          resumes.has(key) ||
          reloadAfter.has(key),
      )
      if (threads) set({ threads })
    }, 750)
  })
  let mounted = true
  let publish: ReturnType<typeof setTimeout> | undefined
  let signature = ''
  const stopPresence = useHQ.subscribe((s, old) => {
    if (
      publish ||
      (s.bots === old.bots &&
        !presenceChanged(s, old) &&
        s.status === old.status &&
        (s.status !== 'offline' || s.error === old.error) &&
        s.prefs.seen === old.prefs.seen &&
        s.prefs.botSort === old.prefs.botSort &&
        s.prefs.rowOrder === old.prefs.rowOrder &&
        s.gatewayTabs?.enabled === old.gatewayTabs?.enabled &&
        s.prefs.roomOrder === old.prefs.roomOrder &&
        s.prefs.unread === old.prefs.unread &&
        s.sideUnread === old.sideUnread &&
        s.prefs.synced === old.prefs.synced &&
        s.prefs.muteUntil === old.prefs.muteUntil &&
        s.prefs.muted === old.prefs.muted &&
        s.prefs.mainBots === old.prefs.mainBots &&
        s.prefs.notifications === old.prefs.notifications &&
        s.prefs.showBody === old.prefs.showBody &&
        s.prefs.disabledAlerts === old.prefs.disabledAlerts &&
        outsideAlertsOn(s.prefs) === outsideAlertsOn(old.prefs) &&
        s.prefs.sessionPrefs.projectNotify === old.prefs.sessionPrefs.projectNotify &&
        s.prefs.projectMembership === old.prefs.projectMembership &&
        s.prefs.projectRoots === old.prefs.projectRoots)
    )
      return
    publishPresence()
  })
  function publishPresence() {
    if (publish || !mounted) return
    publish = setTimeout(() => {
      publish = undefined
      const state = get()
      const chats = new Map<string, Thread[]>()
      for (const t of Object.values(state.threads)) {
        const own = chats.get(t.profile)
        if (own) own.push(t)
        else chats.set(t.profile, [t])
      }
      const visible = state.bots.filter((b) => !b.hidden)
      const markers = visible.map((b) => ({
        profile: b.id,
        through: state.prefs.seen[b.id] ?? b.lastActive,
        mutedUntil: state.prefs.muted.includes(b.id)
          ? Number.MAX_SAFE_INTEGER
          : state.prefs.muteUntil[b.id] || 0,
        unread: hasUnread(b, state.prefs),
      }))
      // Hidden ones first, so a long list never drops one.
      const groups = Object.entries(state.prefs.roomOrder)
        .filter(([, place]) => place.hidden || place.pinned)
        .map(([profile, { hidden, pinned }]) => ({ profile, hidden, pinned }))
        .sort((a, b) => Number(!!b.hidden) - Number(!!a.hidden))
      const alerts = {
        notifications: state.prefs.notifications,
        showBody: state.prefs.showBody,
        disabledAlerts: state.prefs.disabledAlerts,
        outside: outsideAlertsOn(state.prefs),
        projectNotify: quietProjectChats(
          state.prefs,
          record(state.prefs.sessionPrefs.projectNotify),
          Object.values(state.threads),
        ),
      }
      const main = localMainBot(state)
      const order =
        botViewSort(state.prefs.botSort, state.prefs.rowOrder) === 'manual' ? state.prefs.rowOrder : undefined
      // Last messages leave this window only while its Bots share one list. A draft never does.
      const words = !!state.gatewayTabs?.enabled
      const portrait = (b: Bot, head: Bot['head']) => {
        const image = b.image ? rosterPhoto(b.image, publishPresence) || undefined : undefined
        return {
          face: { shape: b.shape, color: b.color, head, image },
          photoPending:
            (!image && (b.image ? true : !b.members && !!(b.photo || b.hasAvatar) && !b.avatarChecked)) ||
            undefined,
        }
      }
      const hidden = state.bots
        .filter((b) => b.hidden)
        .map((b) => ({
          profile: b.id,
          name: b.name,
          working: false,
          unread: 0,
          ...portrait(b, b.head),
          ...gatewayBotFacts(b, order, words),
        }))
      const data = {
        state: state.status,
        ...(state.status === 'offline' && isRemote(state.host) && needsReauth(state.error)
          ? { signedOut: true }
          : {}),
        sessionSync: state.prefs.synced.includes('sessions'),
        markers,
        groups,
        alerts,
        hidden,
        bots: visible.map((b) => {
          const own = chats.get(b.id) ?? []
          const needs = own.find((t) => t.prompts.length || t.groupActions?.length)
          const head = b.usesDefaultFace && b.head ? { ...b.head, accentDot: main === b.id } : b.head
          return {
            ...gatewayBotFacts(b, order, words),
            profile: b.id,
            name: b.name,
            working: own.some((t) => t.running),
            ...portrait(b, head),
            attention: needs?.sid,
            ...(words && hasUnread(b, state.prefs) ? { chatUnread: true } : {}),
            ...(words && state.threads[keyFor(b.id)]?.running ? { chatWorking: true } : {}),
            unread:
              !isMuted(state.prefs, b.id) && (hasUnread(b, state.prefs) || state.sideUnread.has(b.id))
                ? 1
                : 0,
          }
        }),
      }
      const next = JSON.stringify(data)
      if (signature !== next) {
        signature = next
        void window.hq.call('gatewayPresence', data).catch(() => {})
      }
    }, 180)
  }
  // The page left open here, for Settings › Open at launch › Last page. Each gateway window has its own.
  const stopPlace = useHQ.subscribe((s, old) => {
    if (s.workspace === old.workspace && s.sessionPanel === old.sessionPanel) return
    const at = (page?: string, panel?: string) => page === 'openclaw' ? 'chat' : page ?? (panel ? 'sessions' : 'chat')
    const place = at(s.workspace?.page, s.sessionPanel)
    if (place !== at(old.workspace?.page, old.sessionPanel)) save('lastPage', place)
  })
  const myBoot = ++bootGeneration
  const hostStarted = captureHostVersion()
  const initialHost = window.hq.call('host', undefined).then((host) => {
    if (!mounted || myBoot !== bootGeneration) return undefined
    if (!hostInitialized) {
      hostInitialized = true
      if (macOrWindows(host.platform))
        void window.hq.call('gatewayTabs', {}).then(receiveGatewayTabs).catch(toast)
      if (isOpenClaw(host) && !existingSettings) pref(defaultRail(host))
    }
    const merged = mergeHostRead(host, hostStarted)
    set((s) => ({
      host: merged,
      ...(merged.gatewayPrefill && !s.gatewayOpen ? { gatewayOpen: 'add' as const } : {}),
    }))
    return merged
  })
  const bootRecent = readRecent(get, set, (key) => read('draft:' + key, '')).catch(() =>
    toast('Unable to read the offline copy. Check secure storage.'),
  )
  void Promise.all([
    initialHost.then(
      (host) => ({ ok: true as const, host }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    bootRecent,
  ])
    .then(([hostResult]) => {
      if (!mounted || myBoot !== bootGeneration) return
      if (!hostResult.ok) {
        const message = errorText(hostResult.error) || 'Could not initialize gateway connection.'
        if (isNonRetryable(hostResult.error) || isTerminalErrorText(message)) reconnectPaused = true
        set({ status: 'offline', error: message })
        return
      }
      if (!hostResult.host) return
      // A shelf may predate the last keystroke. Reopen the exact draft the
      // user chose, even when that project has no saved conversation yet.
      const { last, openDraft } = get().prefs
      const project = openDraft?.project
      if (
        openDraft?.profile === last &&
        typeof last === 'string' &&
        (!project ||
          (typeof project.id === 'string' && project.id.length <= 512 && typeof project.name === 'string'))
      ) {
        const key = newDraftKey(last, project?.id)
        const fresh = newDraft(last, project)
        set((s) => ({ key, active: last, threads: { ...s.threads, [key]: fresh } }))
      }
      if (setupPaused) return
      return loadRoster('boot', myBoot)
    })
    .then(async () => {
      if (!mounted || myBoot !== bootGeneration || !get().bots.length) return
      const s = get(),
        page = startPlace(s.prefs.launchPage, read<unknown>('lastPage', undefined))
      const thread = current()
      const highlights = launchHighlights(
        read<string | undefined>('whatsNew', undefined),
        !!existingSettings || !!installation,
        !!(
          s.windowJump ||
          s.gatewayOpen ||
          s.recording ||
          s.modal ||
          s.workspace ||
          s.shareRequest ||
          s.manage ||
          s.prefs.openDraft ||
          (page && page !== 'chat') ||
          s.status !== 'online' ||
          thread?.draft ||
          thread?.files.length ||
          thread?.quoted ||
          thread?.links?.length ||
          thread?.draftTitle ||
          thread?.running ||
          thread?.prompts.length ||
          document.hidden
        ),
      )
      if (highlights === 'stamp') save('whatsNew', highlightsRelease)
      if (highlights === 'show') modal('whatsNew')
      if (
        page &&
        page !== 'chat' &&
        !s.prefs.openDraft &&
        !s.modal &&
        !s.workspace &&
        !s.windowJump &&
        !s.gatewayOpen &&
        !s.recording &&
        canOpenWork(s.host, page)
      )
        navigate(page)
      try {
        const pending = await window.hq.call('recoveryList', undefined)
        if (pending.length) toast('Check unconfirmed messages in Settings → Backup & recovery.')
      } catch {
        toast('Could not read the encrypted recovery file.')
      }
    })
  let expiryTimer: number | undefined
  function expireMutes() {
    window.clearTimeout(expiryTimer)
    const saved = get().prefs.muteUntil
    const muteUntil = cleanMutes(saved)
    if (Object.keys(saved).length !== Object.keys(muteUntil).length) return pref({ muteUntil })
    const next = Math.min(...Object.values(muteUntil))
    if (Number.isFinite(next))
      expiryTimer = window.setTimeout(expireMutes, Math.max(0, Math.min(2147483647, next - Date.now())))
  }
  const watchMutes = useHQ.subscribe((s, old) => {
    if (s.prefs.muteUntil !== old.prefs.muteUntil) expireMutes()
  })
  expireMutes()
  const FOCUS_REFRESH_COOLDOWN_MS = 12_000
  let lastCheck = 0
  let pendingFocus: number | undefined
  const refreshAfterIdle = (fromVisibility = false) => {
    window.clearTimeout(pendingFocus)
    if (windowHidden()) return
    expireMutes()
    const awayMs = hiddenSince !== undefined ? Date.now() - hiddenSince : 0
    const bypassCooldown = awayMs >= 5000
    if (!bypassCooldown && Date.now() - lastCheck < FOCUS_REFRESH_COOLDOWN_MS) {
      if (fromVisibility) hiddenSince = undefined
      return
    }
    hiddenSince = undefined
    lastCheck = Date.now()
    void refreshRosterPreviews()
    void syncGroups()
  }
  const onFocus = () => {
    readVisibleChats()
    refreshAfterIdle(false)
  }
  const onVisibilityFocus = () => {
    if (windowHidden()) return
    readVisibleChats()
    refreshAfterIdle(true)
  }
  const onResumedInteraction = () => refreshAfterIdle(false)
  window.addEventListener('focus', onFocus)
  onVisibilityChange(onVisibilityFocus)
  document.addEventListener(resumedInteraction, onResumedInteraction)
  let backoff = 0
  let reconnect: ReturnType<typeof setTimeout> | undefined
  const canAttemptNow = (s: State) =>
    canReconnect() &&
    (navigator.onLine || !isRemote(s.host)) &&
    (!windowHidden() || (isOpenClaw(s.host) && s.bots.length > 0))
  const scheduleReconnect = () => {
    clearTimeout(reconnect)
    reconnect = undefined
    const s = get()
    if (s.status !== 'offline' || !canReconnect()) return
    const delay = Math.min(120000, 5000 * 2 ** Math.min(5, backoff))
    const due = Date.now() + delay
    setNextTry(due)
    reconnect = setTimeout(() => {
      reconnect = undefined
      // The connection may be counting down to a try of its own.
      if (useNextTry.getState().due === due) setNextTry()
      const now = get()
      if (!canAttemptNow(now)) return
      backoff = Math.min(5, backoff + 1)
      void loadRoster('recover')
    }, delay)
  }
  const reconnectWhenVisible = () => {
    const s = get()
    // OpenClaw has no transport retry. Keep established notification
    // subscriptions alive while minimized. Never restart sibling profiles.
    if (canAttemptNow(s)) {
      clearTimeout(reconnect)
      reconnect = undefined
      void loadRoster('recover')
    } else if (s.status === 'offline' && canReconnect() && !reconnect) {
      scheduleReconnect()
    }
  }
  const observe = useHQ.subscribe((s, prior) => {
    if (s.status !== prior.status) {
      clearTimeout(reconnect)
      reconnect = undefined
      setNextTry()
      if (s.status === 'online') {
        backoff = 0
        return
      }
      if (s.status === 'offline') scheduleReconnect()
      return
    }
    const dialogClosed =
      (prior.gatewayOpen && !s.gatewayOpen) ||
      (prior.modal && !s.modal) ||
      (prior.localGuide && !s.localGuide)
    if (s.status === 'offline' && dialogClosed && !reconnect) scheduleReconnect()
  })
  window.addEventListener('online', reconnectWhenVisible)
  onVisibilityChange(reconnectWhenVisible)
  const timer = setInterval(() => {
    if (!windowHidden() && (!displayIdle() || Date.now() - lastCheck >= 120_000)) {
      lastCheck = Date.now()
      void refreshRosterPreviews()
      void syncGroups()
    }
  }, 45000)
  let roomChecked = 0
  const rooms = setInterval(() => {
    const t = current()
    // Focus and groups.changed already revalidate immediately. Poll only
    // active work and groups without change notifications: legacy gateways,
    // and app-run groups, which another device can also drive.
    if (!t?.profile.startsWith('room:') || t.submitting || windowHidden()) return
    if (
      t.running ||
      (document.hasFocus() &&
        !t.groupWindow?.events &&
        (!displayIdle() || t.groupActions?.length || t.prompts.length || Date.now() - roomChecked >= 12_000))
    ) {
      roomChecked = Date.now()
      void loadChat(get().key, true)
    }
  }, 4000)
  return () => {
    stop()
    offVisibilityChange(flushOnVisibility)
    window.removeEventListener('pagehide', flushPersistence)
    window.removeEventListener('beforeunload', flushPersistence)
    flushDeltas()
    flushPersistence()
    window.removeEventListener('storage', storageChanged)
    mounted = false
    stopPlace()
    hostInitialized = false
    if (bootGeneration === myBoot) bootGeneration++
    stopDeliveries()
    stopSync()
    stopPresenceStates()
    stopViewing()
    stopMarks()
    stopContinuity()
    stopOutbox()
    stopBudget()
    clearTimeout(trimTimer)
    stopPresence()
    resumes.clear()
    pendingReady.clear()
    watchMutes()
    window.clearTimeout(expiryTimer)
    clearTimeout(publish)
    observe()
    clearTimeout(reconnect)
    window.removeEventListener('online', reconnectWhenVisible)
    offVisibilityChange(reconnectWhenVisible)
    clearInterval(timer)
    clearInterval(rooms)
    clearTimeout(refreshTimer)
    refreshTimer = 0
    allowHiddenRefresh = false
    roomsDirty = false
    previewsDirtyAll = false
    changedProfiles.clear()
    pendingPreviews.clear()
    clearTimeout(groupTimer)
    window.clearTimeout(pendingFocus)
    window.removeEventListener('focus', onFocus)
    offVisibilityChange(onVisibilityFocus)
    document.removeEventListener(resumedInteraction, onResumedInteraction)
  }
}
