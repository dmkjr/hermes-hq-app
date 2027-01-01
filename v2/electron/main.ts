import { storeVersion } from './storeApp'
import { storeUpdates } from './storeUpdates'
import { noPayments, paymentsAvailable } from '../src/shared/payments'
import { absoluteFolder } from '../src/shared/folderPath'
import { macOrWindows, thisComputer, onThisComputer } from '../src/shared/computer'
import { interfaceLanguage, uiText } from '../src/shared/localization'
import { clearDraft } from '../src/shared/draftNotice'
import { isLoopbackHost } from '../src/shared/browser'
import {
  app,
  BrowserWindow,
  clipboard,
  ShareMenu,
  Notification,
  autoUpdater,
  globalShortcut,
  Menu,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  systemPreferences,
  net,
  powerMonitor,
  powerSaveBlocker,
  pushNotifications,
  screen,
  protocol,
  safeStorage,
  session,
  shell,
  Tray,
} from 'electron'
import { existsSync, readFileSync, writeFileSync,unlinkSync } from 'node:fs'
import { realpath, stat, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import {folderHint} from '../src/shared/folderPreferences'
import { homedir,hostname, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import type { DesktopEvent, Ops, RpcName } from '../src/shared/types'
import { record, string, safeName } from '../src/shared/identity'
import {allowsRead,allowsQuery,readOnlyMessage} from '../src/shared/readOnly'
import { Folders } from './folders'
import { FavoriteFolders } from './favoriteFolders'
import { favoriteAccountDigest, favoriteStatus, gatewayStatus, localFavoriteGateway } from './favoriteStatus'
import { gatewayLogs } from './gatewayLogs'
import {LinkPreviews} from './linkPreview'
import { ProductPhotos } from './productPhotos'
import {WebVideos} from './webVideo'
import {BrowserHistory} from './browserHistory'
import { Recovery } from './recovery'
import { Outbox } from './outbox'
import { MemoTakes } from './memoTakes'
import { gatewayPending } from './gatewayPending'
import { Uploads } from './uploads'
import {ToolOutputs} from './toolOutputs'
import {ConversationModes} from './conversationModes'
import { Delivery } from './delivery'
import {PreferenceSync} from './sync'
import { Continuity, SealedFile } from './continuity'
import {DesktopAlerts,type AlertLook} from './notifications'
import {MenuBarProgress} from './menuBarProgress'
import {menuBarIcon} from './menuBarIcon'
import {readProgress} from '../src/shared/liveProgress'
import {ResetReminders} from './resetReminders'
import {AlertFaces} from './alertFaces'
import {AnswerBook} from './answers'
import { cardAnswers, orderCheckout } from './cardAnswers'
import { CardCapabilities } from './cardCapabilities'
import {dialogLanguage,say} from './dialogText'
import {chatCommands,dockCommands,goCommands,menuState,restoreWindow} from './desktopMenu'
import type {DesktopMenu} from '../src/shared/desktop'
import { betaUpdates, macChannel, windowsChannel } from './betaUpdates'
import { writeUpdaterFailure, type UpdaterFailure } from './updaterFailures'
import { MediaWindows } from './mediaWindows'
import { bindInlinePage } from './inlinePage'
import { Files, replyImageBytes, replyImageType } from './files'
import { DeviceAttachmentLimit } from './attachmentLimit'
import guideTopics from '../src/shared/hq2Guide.json'
import { hasWorkspace, openWorkspace, workspaceMenu } from './workspace'
import { screenSetupArchive, checkScreenSetup, screenHealth } from './screenSetup'
import { jobOperations } from './jobs'
import { hermesJobs } from './jobAttention'
import {modelSettings} from './modelSetup'
import {gatewayBackup} from './gatewayBackup'
import {HQImport} from './hqImport'
import {ArtifactLibrary} from './artifactLibrary'
import {ArtifactThumbnails} from './artifactThumbnails'
import {artifactGone} from './artifactGone'
import {mapPicture,PlacePictures} from './placePictures'
import {mapTiles} from './mapTiles'
import {Transfers,transferId} from './transfers'
import {shrinkPicture} from './shrinkPicture'
import {VideoPosters} from './videoPosters'
import {OpenedFiles} from './openedFiles'
import {DocumentPreviews} from './documentPreview'
import {documentPage} from './convertPicture'
import {drawDocument} from './documentDraw'
import {windowsDocumentPage} from './windowsDocument'
import {RemoteFiles} from './remoteFiles'
import {RemoteFolders} from './remoteFolders'
import { ArtifactGrants } from './artifactGrants'
import { SectionMemory } from './sectionMemory'
import {TileWork} from './tileWork'
import { allowedDesktopFile, TileWindow } from './tileWindow'
import { managedTileRoot } from './managedTiles'
import { tileOperations } from './tiles'
import { MacShortcuts, type ShortcutWindow } from './macShortcuts'
import type { ShareChat } from '../src/shared/macShare'
import { connectAddress } from './connectLink'
import { storeFolder, TaskbarBadge, claimConnectLinks, ensureStartShortcut, identifyWindowsApp, linkArgument } from './windowsDesktop'
import { NotificationAreaIcon, hidesOnClose } from './windowsTray'
import { WindowsUpdater, acceptsUpdates } from './windowsUpdates'
import { appLink, type AppLink } from '../src/shared/appLinks'
import { TileWidgets } from './tileWidgets'
import { tileDrawer } from './tileWidgetDraw'
import { TasksWidget, widgetWords, type TasksSource } from './tasksWidget'
import { closedTasks, finished } from './closedTasks'
import { widgetKey } from '../src/shared/tileWidgets'
import { ChatDonations, donatedChat } from './chatDonations'
import { sharePins, sheetRows } from './shareChats'
import { shareOwnerKey } from '../src/shared/shareDirectory'
import { DuplicateShare, MacShares, shareSendTicket, shareTicket } from './macShare'
import { MacTasks } from './macTasks'
import { DockIcon } from './dockIcon'
import { taskDocuments } from './taskDocuments'
import { taskChatIndex } from '../src/shared/taskChatIndex'
import { taskChats } from './taskChat'
import { goalChats } from './goalChat'
import { goalLinkStore, taskIdeas } from './taskIdeas'
import { localGoalPage } from './goalPage'
import { createOwnedChat } from './ownedChat'
import { agentOperations, chatLinkStore, documentStore, localRoster, reminderStore } from './agent'
import { Hermes } from './gateway'
import {ThreadSeeds,withdrawQueued} from './threadSessions'
import {steerQueued,steerReceipt,withdrawSend} from './queuedInput'
import {AppGroups} from './appGroups'
import {RoomControls} from './roomControls'
import {schemaIndex} from '../src/shared/settingsIndex'
import {learningGraph} from '../src/shared/gatewayTools'
import {NotificationRoutes,type RestoredAlert} from './notificationRoutes'
import {ReminderClaims,ReminderGateways} from './reminderGateways'
import {browserPolicy} from './browserPolicy'
import {liveVoiceChoice} from './liveVoiceChoice'
import {gatewayConfig} from './gatewayConfig'
import {remoteEnvironment,EnvironmentReveal} from './environment'
import {connectorHealth,healthFile} from './connectorHealth'
import {marketCatalog} from './marketplace'
import {mcpPolicies} from './mcpPolicies'
import {jobExtras} from './jobExtras'
import {safetyRules} from './safetyRules'
import { followPage } from './pageLifecycle'
import { confirmDevice } from './userDevice/confirm'
import { findOnPath, UserDevices, type DeviceLink } from './userDevice/service'
import { detectDeviceFacts, realDescriptorHost } from './userDevice/descriptor'
import { USER_DEVICE_SETTINGS_FILE } from './userDevice/settings'
import {agentMachines} from './agentMachines'
import {shellMachines} from './shellMachines'
import {Composio,projectFile} from './composio'
import {ComposioApi} from './composioApi'
import {ComposioGateway} from './composioGateway'
import {connectorSignIn} from './connectorSignIn'
import {NousAccounts} from './nousAccounts'
import {McpAccounts} from './mcpAccounts'
import {ConnectorDirectory} from './connectorDirectory'
import {AppLogos} from './appLogos'
import {LinkWallet} from './linkWallet'
import {OnePasswordManager} from './onePassword'
import {vaultManager} from './vault'
import {deviceSheet,approveDevice} from './deviceApproval'
import {ProviderSignIns} from './providerSignIn'
import {providerRotation,providerPool} from './providerPool'
import {browserCloud} from './cloudBrowser'
import { accountDigest, MacAccess, macFile, forgetMacAccess } from './macAccess'
import { LinkBrowsers } from './linkBrowsers'
import { addDesktopTheme } from './desktopTheme'
import { MacAlarms, validAlarms } from './macAlarms'
import { ringAlarm } from './macAlarmRing'
import { nativeAlerts, nativeMacAccess, nativeMacPush, nativeWidgets, macPrivacy, microphoneAccess } from './macBridge'
import { notificationPane } from './notificationPane'
import { MacPush } from './macPush'
import { MacPushGateways } from './macPushGateways'
import { closedGatewayHttp } from './closedGatewayHttp'
import { Phone, assertPhoneIdle, phoneFile } from './phone'
import { KeepAwake, WorkAwake } from './keepAwake'
import { talkTiming } from '../src/shared/talkEndpoint'
import { macSpeech } from './macSpeech'
import { textLanguage } from './textLanguage'
import { speechLanguages } from './speechLanguages'
import { elevenLabsVoices } from './elevenLabsVoices'
import { bargeSettings } from '../src/shared/bargeIn'
import { LiveVoice } from './liveVoice'
import { geminiModels, liveAccess, saveLiveAccess } from './liveAccess'
import { shareDebugReport } from './debugShare'
import { speechToText, saveSpeechToText } from './speechToText'
import { LiveWords, openRecognizer, languageModel } from './liveWords'
import { SpeechModels, spokenLanguages } from './speechModels'
import { modelRecognizer } from './windowsWords'
import {remoteMessaging} from './remoteMessaging'
import {channelSetup} from './channelSetup'
import * as serviceSettings from './serviceSettings'
import { skillHub } from './skillHub'
import * as maintenance from './maintenance'
import { skillReview } from './skillReview'
import {chatPulls,linkProjectFolder,mergedChats,projectRepository,reviewProject,updateProjectReview} from './projectReview'
import {projectDirectory} from '../src/shared/projectChats'
import { OwnedViewing } from './ownedViewing'
import {gatewayReadMark} from './readMark'
import {scopedHistory} from './scopedHistory'
import {ScreenShots} from './screenShots'
import {terminalBackends,setTerminalBackend} from './terminalBackends'
import {DashboardWindows} from './dashboardWindow'
import {dashboardManager} from './dashboard'
import {dashboardTransport,gatewayHttp,gatewayBytes,gatewayUpload,captureDownload,GatewayHttpError,responseJSON} from './gatewayHttp'
import {taskOutbox} from './taskOutbox'
import { CombinedTaskReads, type TaskSource } from './combinedTasks'
import { normalizeTaskList } from '../src/shared/tasks'
import { repeatRules } from '../src/shared/taskActions'
import {remoteTasks} from './remoteTasks'
import {remoteKanban} from './remoteKanban'
import { OfflinePages } from './offlinePages'
import { releaseStaged, stagedUpload } from './stagedUpload'
import { DraftUploads } from './draftUploads'
import { CameraGrants, mayUseCamera, signature } from './camera'
import { gbrainService } from './gbrain'
import {replyCSV} from '../src/shared/replyTable'
import {botHistory, searchMessages} from './sessionSearch'
import { FoundFolders } from './foundFolders'
import { createProject } from './projectCreate'
import { projectCheckout } from './projectCheckout'
import { codingHistory } from './codingHistory'
import { RemoteProjectFolders } from './remoteProjectFolders'
import {createHash,randomUUID} from 'node:crypto'
import {Suggestions} from './suggestions'
import {startSuggestion} from './startSuggestion'
import { bindFieldMenu } from './fieldMenu'
import {pluginManager} from './plugins'
import {checkins} from './checkins'
import { extensionOperations } from './extensions'
import { HermesTerminal } from './terminal'
import { ChatBrowser } from './browser'
import { Screens } from './screen'
import {gatewayTranscript,gatewaySpeech,speechAvailability,memoMeta} from './speech'
import { transcribe } from './transcribe'

import { GatewayAccounts } from './accounts'
import { GatewayTabs } from './gatewayTabs'
import type { GatewaySelection } from '../src/shared/gatewayTabs'
import { OpenClawError } from './openClawTransport'
import { DesktopPreferences, preferencePath } from './uiPreferences'
import { OpenClawProfiles } from './openClawProfiles'
import { Page as ClawPage } from './claw/page'
import { clawSession } from './claw/rowActions'
import { sessionRow, type OpenClawChat } from './openClawChat'
import { gatewayTheme } from './claw/themes'
import { clawService } from './claw'
import { clawHost } from './claw/host'
import { hqOperations, openClawClient, openClawOperations, OpenClawSignIn } from './openClawAccount'
import { fallbackReview } from '../src/shared/hqFallbacks'
import { HQHostService, type ConfirmChatModel } from './hqHost/service'
import { macGoogle } from './macGoogle'
import { HQStartup, loginFlag, loginItem } from './hqHost/startup'
import { phonePicture } from './phonePicture'
import { HQChat } from './hqHost/chat'
import { supervisedDesktop } from './hqHost/desktop'
import { hqTasks } from './hqTasks'
import { offersOwnBots } from './ownBots'
import { hqTiles } from './hqTiles'
import { hqFile, type HQFileRequest } from './hqHost/files'
import { hqUsage } from './hqUsage'
import { hqFileList } from './hqFileList'
import { HostAlerts } from './hqHost/alerts'
import {DirectoryReader} from './gatewayDirectory'
import { conversationClient } from './conversationClient'
import { GatewaySourceBroker } from './gatewaySourceBroker'
import { GatewaySessions, readGatewaySessions } from './gatewaySessions'
import { OwnerReads, type ReadOwner } from './ownerReads'
import { gatewayChildren } from './gatewayChildren'
import { TogetherRoster } from './togetherRoster'
import { RoomPlaces } from './roomPlaces'
import { readMarkers } from './closedRoster'
import { LocalHermes, localRunning } from './localHermes'
import { hermesSidebar, type SidebarBatch } from './linkedHistory'
import { toBot } from '../src/shared/identity'
import { LinkedChats, type LinkedClient } from './linkedChat'
import { GatewayRequests } from './gatewayRequests'
import { LinkedProfiles, type ProfileSource } from './linkedProfile'
import { previewBytes } from './linkedReading'
import { readLinkedBots } from '../src/shared/linkedBots'
import {BackgroundGateways} from './backgroundGateways'
import {BackgroundAlerts,alertPreferences,type AlertPreferences} from './backgroundAlerts'
import {clawAlerts,hermesAlerts} from './alertSources'
import {safePresence,withoutWords,type GatewayPresence,type GatewaySection} from '../src/shared/gateways'
import { RosterPhotos } from './rosterPhotos'
import { normalizeGateway, signInRemote, inspectGateway } from './remoteAuth'
import { accessSignIn } from './accessSignIn'
import { setTimeout as delay } from 'node:timers/promises'
import { isNousAuthorization, NousLogin } from './nousLogin'
import { releasesUrl } from '../src/shared/addOnNotes'
import { PerformanceLog, performanceRoute } from './performanceLog'
import { logPath, logTag } from '../src/shared/logTags'
import { isStreamDelta } from '../src/shared/messages'
import { FirstRun } from './firstRun'
import { AppDiagnostics, rejectionText, systemReportsAsync } from './diagnostics'
import { SignInUpdates, signedInHttp } from './signInUpdate'
import { HermesUpdates } from './hermesUpdates'
import { AddOns } from './addOns'
import { addOnHeadline, addOnLine } from '../src/shared/addOns'
import { updateAlert, updateHeadline, updateLine } from '../src/shared/hermesUpdate'
import {InstructionJournal} from './instructions'
import {WatchBrowser} from './watch'
import {BrowserActivity} from './browserActivity'
import { cloudAgentHost, isHermesCloud } from '../src/shared/browserSetup'
import { macScreen } from '../src/shared/macScreen'
import {noticeAction} from '../src/shared/notifications'
import { publishWindowVisibility, reachesUtilities, UtilityWindows } from './utilityWindows'
import {BoardEvents} from './boardEvents'
import {pluginSocket} from './pluginSocket'
import {Shells,type ShellConsent} from './shells'
import {terminalAccess} from './terminalAccess'
import { CloudPortal, validGrant } from './cloudPortal'
import { CloudSleep } from './cloudSleep'
import { CloudManager } from './cloudManager'
import { archiveList, BotTransfer, savedGateway, targetLocked, transferOffer, unlessLocked } from './botTransfer'
import { CloudPending } from './cloudPending'
import { cloudHost } from '../src/shared/cloud'
import { CloudDesktop, gatewayDesktops } from './cloudDesktop'
import { PrivateRecord } from './privateRecord'
import { CommandHistory } from './commandHistory'
import { ComposerReferences } from './composerReferences'
import { accessMessage, approvalRequest } from '../src/shared/hermesCommands'
import { billing } from './billing'
import { discoverOpenClaw } from './openClawDiscovery'
import { inspectOpenClawCertificate } from './openClawTrust'
import { SSHSignIn } from './sshIdentity'
import { sshPreviewTarget } from '../src/shared/ssh'
import { SSHGateway } from './sshGateway'
import { remoteAttach } from './remoteTransport'
import { clientFor, hermesHomeDir, hydrateMacLoginEnv, hydrateWindowsInstall, localCommand, localInstallation } from './connection'
import {
  createProxyTlsSocket,
  installSystemCACertificates,
  installSystemNetwork,
  resolveSystemProxy,
} from './systemNetwork'
import { setNetworkProxy } from './networkProxy'
import { linuxKeyringSwitch } from './linuxKeyring'
import {
  chooseSoftwareRendering,
  gpuRecovery,
  gpuRetrySwitch,
  hardwareAccelerationEnabled,
  softwareRenderingPath,
} from './gpuFallback'
import { mkdirSync, rmSync } from 'node:fs'

declare const HQ_MAC_BETA: boolean
declare const HQ_OWN_BOTS: boolean
declare const HQ_PHONE_RELAY: string
const linux = process.platform === 'linux'
const linuxKeyring = linuxKeyringSwitch({
  env: process.env,
  hasPasswordStoreSwitch: app.commandLine.hasSwitch('password-store'),
})
if (linuxKeyring) {
  if (process.env.HQ_BOT_TEST_KEYRING) app.commandLine.removeSwitch('password-store')
  app.commandLine.appendSwitch('password-store', linuxKeyring)
}
if (linux) app.setDesktopName('com.hqbot.linux')
// Neither memory nor windows get a fixed limit here: a long chat past one would crash its window.
if (!app.commandLine.hasSwitch('disk-cache-size')) app.commandLine.appendSwitch('disk-cache-size', String(100 * 1024 * 1024))
protocol.registerSchemesAsPrivileged([{scheme:'hq-plugin',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}},{scheme:'hq-media',privileges:{standard:true,secure:true,stream:true,corsEnabled:true}}])
installSystemCACertificates()

// A packaged app inherits its product name and data directory from its manifest.
if (!app.isPackaged) {
  app.setName('HQ Bot')
  app.setPath('userData', process.env.HQ_BOT_TEST_HOME || join(app.getPath('appData'), 'HQ Bot Development'))
}

const storeFiles = process.windowsStore ? storeFolder(process.execPath, process.env.LOCALAPPDATA) : undefined

// Use a stable desktop data directory independent of the earlier local-only
// preview. macOS can run the new desktop without taking over a live old process.
const privatePreview = app.isPackaged && app.name === 'HQ 2 Preview'
if (privatePreview && !app.commandLine.hasSwitch('user-data-dir')) {
  const dir = join(storeFiles ? join(storeFiles, 'Roaming') : app.getPath('appData'), 'HQ 2 Preview Desktop')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
}
const root = app.getPath('userData')
const hardwarePath = softwareRenderingPath(root)
const startupHardware = hardwareAccelerationEnabled(root)
if (!startupHardware) app.disableHardwareAcceleration()
const diagnostics = new AppDiagnostics(join(root, 'logs'), app.getVersion(), Math.round(performance.timeOrigin))
// Saved gateways are named by their own addresses, which nothing in a report should show.
diagnostics.hosts = () => accounts.list().gateways.flatMap(row => URL.parse(row.base)?.hostname ?? [])
const logging = diagnostics.settings()
const timings = new PerformanceLog(join(root, 'logs'), 'HQ Bot Mac ' + app.getVersion(), logging.performance)
// A line about one gateway only ever goes there. The rest follow the window in front.
diagnostics.onLine = (category, message, gateway) => timings.note(gateway ?? last, category, message)
process.on('uncaughtExceptionMonitor', error => diagnostics.crash('HQ error', error?.stack ?? String(error)))
process.on('unhandledRejection', reason => diagnostics.error('unhandledRejection', rejectionText(reason)))
let gpuRestarting = false
app.on('child-process-gone', (_event, details) => {
  if (details.reason === 'clean-exit' || details.reason === 'killed') return
  diagnostics.crash(details.type + ' process ended', details.reason, details.exitCode)
  const recovery = gpuRecovery(details, {
    platform: process.platform,
    hardwareEnabled: startupHardware,
    retried: app.commandLine.hasSwitch(gpuRetrySwitch),
    uptimeMs: process.uptime() * 1000,
    handled: gpuRestarting,
  })
  if (recovery === 'none') return
  gpuRestarting = true
  if (recovery === 'software') {
    try {
      chooseSoftwareRendering(root)
    } catch {
      // Without the saved choice a restart would meet the same launch failure.
      return
    }
  }
  // Chromium aborts the process once every GPU fallback mode fails, so hand over
  // to the relauncher before this launch reaches that fatal path.
  const how = recovery === 'software' ? ' with software rendering' : ''
  diagnostics.note('launch', 'GPU process could not start · restarting' + how)
  try {
    const flag = '--' + gpuRetrySwitch
    app.relaunch({ args: [...process.argv.slice(1).filter(arg => arg !== flag), flag] })
  } catch {
    diagnostics.error('launch', 'The restart after the GPU failure did not start.')
  }
  diagnostics.closed()
  // app.exit and process.exit only ask for a shutdown, and Chromium reaches its
  // fatal abort a few milliseconds later, before that shutdown happens.
  process.kill(process.pid, 'SIGKILL')
})
app.on('web-contents-created', (_event, web) => {
  web.on('render-process-gone', (_gone, details) => {
    if (details.reason !== 'clean-exit' && details.reason !== 'killed') diagnostics.crash('Window crashed', details.reason, details.exitCode)
  })
  web.on('unresponsive', () => diagnostics.hang())
})
app.on('will-quit', () => {
  diagnostics.closed()
  timings.flushAll()
  if (!sessionEnding) windowsUpdater?.installOnQuit()
})
let firstRun: FirstRun
const accounts = new GatewayAccounts(root, safeStorage, (available) => {
  for (const window of windows.values()) window.emit({ kind: 'gatewaySwitching', available })
})
const cloudSleep = new CloudSleep((hostname, asleep) => {
  for (const gateway of accounts.list().gateways) {
    if (gateway.engine || gateway.transport === 'ssh') continue
    if (new URL(gateway.base).hostname.toLowerCase().replace(/\.$/, '') !== hostname) continue
    if (asleep) forgetReader(gateway.id)
    background.sleepChanged(gateway.id, asleep)
    sourceBroker.changed(gateway.id)
  }
  shellMachinesChanged()
})
const nousLogin = new NousLogin(join(root, 'nous-login'))
const cloud=new CloudManager(new CloudPortal(new PrivateRecord(join(root,'cloud-portal.bin'),safeStorage,validGrant),(input,init)=>fetch(input,init)),cloudSleep,
  new CloudPending(join(root,'cloud-building.json'),address=>accounts.list().gateways.some(row=>cloudHost(row.base)===cloudHost(address))))
const cloudDesktop=new CloudDesktop()
const linkBrowsers=new LinkBrowsers(url=>shell.openExternal(url))
// One list for every gateway, so an alarm still rings after its window closes.
let alarmBackup: Promise<unknown> = Promise.resolve()
const macAlarms = new MacAlarms({
  file: new PrivateRecord(join(root, 'mac-alarms.bin'), safeStorage, validAlarms),
  ring: ({ owner, ...alarm }, stopped) => ringAlarm(alarm,
    { alarm: updateText('Alarm'), timer: updateText('Time’s up'), stop: updateText('Stop') }, stopped, () => {
      const gateway = ['', ...accounts.list().gateways.map(row => row.id)].find(row => accountDigest(identityFor(row)) === owner)
      if (gateway === undefined) return
      openDesktop(gateway)
      windows.get(gateway)?.action('alarms')
    }, testing),
  backup: schedule => {
    const native = nativeMacAccess()
    if (native) alarmBackup = alarmBackup.then(() => native({ action: 'alarms', schedule, body: updateText('Set by a Bot in HQ') })).catch(() => {})
  },
  changed: () => {
    for (const window of windows.values()) {
      window.emit({ kind: 'macAccessChanged' })
      window.utilities.send({ kind: 'macAccessChanged' })
    }
  },
})
// This launch shortcut can only prefill a form. Sign-in always requires a click.
let gatewayPrefill: { address: string; name: string } | undefined
if (app.commandLine.hasSwitch('hq-connect')) {
  try {
    const address = normalizeGateway(app.commandLine.getSwitchValue('hq-connect'))
    const name = app.commandLine.getSwitchValue('hq-name').trim().slice(0, 60)
    gatewayPrefill = { address, name }
  } catch {
    // Ignore malformed launch arguments.
  }
}

// A launch link belongs to the first local window. A reload after Cancel
// must not bring the old address back into a new sign-in.
function takeGatewayPrefill() {
  const value = gatewayPrefill
  gatewayPrefill = undefined
  return value
}

// The private preview records only the latest stage. Never persist addresses,
// account names, chat data, tokens or raw errors in diagnostics.
function gatewayStage(
  stage:
    | 'form-ready'
    | 'sign-in-started'
    | 'sign-in-failed'
    | 'sign-in-cancelled'
    | 'sign-in-ok'
    | 'online'
    | 'offline'
    | 'reconnecting'
    | 'roster-ready'
    | 'chat-ready',
) {
  if (!privatePreview) return
  try {
    writeFileSync(
      join(root, 'gateway-status.json'),
      JSON.stringify({ stage, version: app.getVersion(), at: Date.now() }),
      { mode: 0o600 },
    )
  } catch {
    // An unavailable diagnostic must never interrupt a connection.
  }
}

const mac = process.platform === 'darwin'
const desktopApp = macOrWindows(process.platform)
const windowsApp = process.platform === 'win32'
// Shared by every gateway window, so two never load or download the same model.
const speechModels = new SpeechModels(join(root, 'speech'), (url, init) => net.fetch(url, { ...init, credentials: 'omit' }),
  () => app.getPreferredSystemLanguages()[0] ?? app.getLocale())
const windowsSpeech = windowsApp ? modelRecognizer(speechModels, app.isPackaged) : undefined
// The Microsoft Store's package brings its own app id, Start menu entry, hermes:// links and updates.
const storeApp = windowsApp && storeVersion
if (windowsApp && app.isPackaged && !storeApp) identifyWindowsApp(app)
const taskbarBadge = windowsApp ? new TaskbarBadge((pixels, size) => nativeImage.createFromBitmap(pixels, size)) : undefined
const clockIcon = windowsApp && app.isPackaged ? new NotificationAreaIcon({
  name: app.name,
  noteFile: join(root, 'background-notice'),
  text: key => uiText(key, interfaceLanguage(app.getPreferredSystemLanguages())),
  open: () => activate(),
  quit: () => app.quit(),
  tray: () => new Tray(join(process.resourcesPath, 'HQ.ico')),
  menu: items => Menu.buildFromTemplate(items),
}) : undefined
const dockIcon = mac ? new DockIcon(root) : undefined
const quitReminders=(()=>{
  if(!mac||!app.isPackaged)return
  try{return new ReminderGateways(require(join(process.resourcesPath,'HQReminders.node')),root,()=>accounts.list().gateways.map(row=>row.id))}
  catch{console.warn('Task reminders are available while HQ Bot is open.')}
})()
const reminderClaims=new ReminderClaims()
const menuBar=mac?new MenuBarProgress(join(root,'menu-bar-progress.json'),()=>{
  const icon=nativeImage.createFromBuffer(menuBarIcon,{scaleFactor:2})
  icon.setTemplateImage(true)
  const tray=new Tray(icon)
  return {
    setTitle:text=>tray.setTitle(text,{fontType:'monospacedDigit'}),
    setToolTip:text=>tray.setToolTip(text),
    onOpen:open=>{
      const show=()=>{const next=open();if(typeof next==='function')next();else tray.popUpContextMenu(Menu.buildFromTemplate(next))}
      tray.on('click',show)
      tray.on('right-click',show)
    },
    destroy:()=>tray.destroy(),
  }
},()=>app.quit()):undefined
const resetReminders=new ResetReminders(join(root,'usage-reminders.json'),({title,body})=>{
  if(Notification.isSupported())new Notification({title,body,groupId:'hq.usage'}).show()
},(()=>{
  if(!mac||!app.isPackaged)return
  try{return require(join(process.resourcesPath,'HQReminders.node'))}catch{/* Shown while HQ is open. */}
})())
const windows = new Map<string, ReturnType<typeof desktop>>()
const stayAwake = new KeepAwake({
  start: kind => powerSaveBlocker.start(kind),
  stop: block => powerSaveBlocker.stop(block),
})
void app.whenReady().then(() => {
  powerMonitor.on('lock-screen', () => stayAwake.locked(true))
  powerMonitor.on('unlock-screen', () => stayAwake.locked(false))
  powerMonitor.on('on-battery', () => botsAwake.powerChanged())
  powerMonitor.on('on-ac', () => botsAwake.powerChanged())
})
const botsAwake = new WorkAwake(stayAwake, 'hq-bots', () => powerMonitor.isOnBatteryPower())
let updates: ReturnType<typeof betaUpdates> | ReturnType<typeof storeUpdates> | undefined
const windowsUpdater = windowsApp && app.isPackaged && !storeApp && acceptsUpdates(app.getAppPath())
  ? new WindowsUpdater({
      folder: join(app.getPath('userData'), 'Updates'),
      exe: process.execPath,
      load: (url, init) => net.fetch(url as string, init),
      quit: () => app.quit(),
    })
  : undefined
// Windows is signing out or shutting down, which is no time to start an installer.
let sessionEnding = false
const gatewayTabs = new GatewayTabs(root, safeStorage, () => accounts.list(), (snapshot) =>
  windows.get(snapshot.id)?.emit({ kind: 'gatewayTabs', snapshot }),
)
function updateBadge(){
  const count=background.unread+[...windows.values()].flatMap(w=>w.presence().bots).reduce((sum,b)=>sum+b.unread,0)
  if(mac && app.isReady())app.setBadgeCount(Math.min(count,9999))
  if(app.isReady())taskbarBadge?.show(BrowserWindow.getAllWindows(),count)
  clockIcon?.unread(count)
}
const shortcuts = new MacShortcuts((foreground, scope) => {
  if (!windows.size) activate()
  const target = scope ? [...windows.values()].find(w => w.shortcutWindow.scope === scope)
    : windows.get(last) ?? windows.values().next().value
  if (foreground) target?.show()
  return target?.shortcutWindow
}, () => [...windows.values()].map(w => w.shortcutWindow), conversation => {
  const chat = donatedChat(conversation)
  const gateway = chat && ['', ...accounts.list().gateways.map(row => row.id)].find(other => alertScope(other).startsWith(chat.scope))
  if (!chat || gateway === undefined) return
  openDesktop(gateway)
  windows.get(gateway)?.resumeAlert({ profile: chat.profile, sid: chat.sid, category: 'replies', generation: chat.generation })
})
const widgetPlace = mac ? nativeWidgets() : undefined
const widgetDrawer = widgetPlace && tileDrawer()
const tileWidgets = widgetPlace && widgetDrawer && new TileWidgets({ folder: widgetPlace.folder, draw: widgetDrawer.draw,
  placed: async () => {
    const answer = await nativeMacAccess()?.({ action: 'placedWidgets' })
    const families = answer?.status === 'done' ? record(answer.result).families : undefined
    return Array.isArray(families) ? families.map(String) : undefined
  },
  reload: async () => { await nativeMacAccess()?.({ action: 'reloadWidgets' }).catch(() => {}) } })
const widgetGateway = (account: string) => ['', ...accounts.list().gateways.map(row => row.id)].find(other => widgetKey(identityFor(other)) === account)
const tasksWidget = widgetPlace && new TasksWidget({ folder: widgetPlace.folder,
  placed: async () => {
    const answer = await nativeMacAccess()?.({ action: 'placedWidgets' })
    const tasks = answer?.status === 'done' ? record(answer.result).tasks : undefined
    return typeof tasks === 'boolean' ? tasks : undefined
  },
  reload: async () => { await nativeMacAccess()?.({ action: 'reloadWidgets', kind: 'tasks' }).catch(() => {}) },
  known: account => widgetGateway(account) !== undefined,
  closed: (account, ticked) => {
    const id = widgetGateway(account)
    if (id === undefined || windows.has(id)) return
    const current = () => !windows.has(id) && widgetGateway(account) === id
    const writable = () => process.env.HQ_BOT_READ_ONLY !== '1' && !existsSync(join(id ? join(root, 'gateways', id) : root, 'read-only'))
    const problem = (detail: string) => widgetProblem(detail, id)
    if (!id) return localTasks && { current, writable, problem, ...localTasks }
    // A tunnel is opened for a ticked task only, never just to look.
    const tunnel = !!accounts.sshRecord(id)
    if (sleeping(id) || accounts.isOpenClaw(id) || (tunnel && !ticked)) return
    return { ...closedTasks(accounts.session(id).authenticatedFetch, current, writable), problem,
      ...(tunnel && { close: () => { if (!windows.has(id) && !directory.has(id) && !background.refreshing(id)) releaseGateway(id) } }) }
  } })
/** This Mac's Tasks once its window has read them. They need no window after that. */
let localTasks: Pick<TasksSource, 'read' | 'finish'> | undefined
function widgetProblem(detail: string, id: string) {
  const language = interfaceLanguage(app.getPreferredSystemLanguages())
  const text = (uiText('Couldn’t save the change.', language) + ' ' + uiText(detail, language)).trim()
  const open = windows.get(id)
  if (open) return void open.notify(text)
  // Its window is closed, so macOS says it. A task's name stays out of Notification Center.
  if (Notification.isSupported()) new Notification({ title: id ? accounts.name(id) : 'Local Hermes', body: text }).show()
}
const donations = new ChatDonations(() => mac ? nativeMacAccess() : undefined)
const shares = new MacShares(root, gateway => windows.get(gateway)?.emit({ kind: 'macShareReady' }),
  (gateway, ticket) => windows.get(gateway)?.emit({ kind: 'macShareSend', ticket }),
  (ticket, step) => void nativeMacAccess()?.({ action: 'shareReceipt', ticket, step }).catch(() => {}))
let last = ''
let quitConfirmed = false
let closedMenu:{id:string;state:DesktopMenu}|undefined
const systemKey='Command+Alt+Control+N'
function identityFor(id:string){
  return id ? JSON.stringify([id,accounts.base(id),accounts.identity(id)]) : JSON.stringify(['local',process.env.HERMES_HOME||homedir()])
}
function alertScope(id:string){return createHash('sha256').update(identityFor(id)).digest('hex')}
const pushNative=nativeMacPush()
const alertAccess=nativeAlerts()
const macPush=pushNative && new MacPush(root,safeStorage,pushNative,alertScope,(gateway,route)=>{
  openDesktop(gateway)
  windows.get(gateway)?.resumeAlert(route)
})
const updateViewers=new WeakSet<Electron.WebContents>()
dialogLanguage(interfaceLanguage(app.getPreferredSystemLanguages()))
const updateText=(key:string)=>uiText(key,interfaceLanguage(app.getPreferredSystemLanguages()))
const hermesUpdates=new HermesUpdates({
  http:id=>q=>{
    const open=windows.get(id)
    if(open)return open.http(q)
    if(!id)throw Error('Open Local Hermes first.')
    return signedInHttp((path,init)=>accounts.session(id).authenticatedFetch(path,init))(q)
  },
  about:id=>({name:id?accounts.name(id):'Local Hermes',address:id?new URL(accounts.base(id)).host:updateText(onThisComputer('On this Mac', process.platform))}),
  gateways:()=>[
    ...(windows.has('')?['']:[]),
    // Reading a closed SSH gateway would open a tunnel. Its own window reads it instead.
    ...accounts.list().gateways.filter(row=>!row.engine&&(windows.has(row.id)||(row.transport!=='ssh'&&!sleeping(row.id)))).map(row=>row.id),
  ],
  locked:id=>process.env.HQ_BOT_READ_ONLY==='1'||existsSync(join(id?join(root,'gateways',id):root,'read-only'))||!!windows.get(id)?.readOnly(),
  botName:(id,profile)=>windows.get(id)?.presence().bots.find(bot=>bot.profile===profile)?.name??profile.replace(/^./,c=>c.toUpperCase()),
  grant:id=>String(id?accounts.directoryGrant(id):identityFor('')),
  changed:answer=>{for(const window of windows.values())window.emit({kind:'hermesUpdates',answer})},
  ended:(run,seen)=>{
    if(!updateAlert(run,seen&&!!BrowserWindow.getFocusedWindow()))return
    const title=updateHeadline(run,updateText),detail=updateLine(run,updateText)??run.name
    const window=windows.get(run.gateway)??windows.get(last)??windows.values().next().value
    // A window sends its own alert, so the notification settings and the click work like any other.
    if(window?.tellUpdate({gateway:run.gateway,at:run.started??Date.now(),title,detail}))return
    if(!Notification.isSupported())return
    const notice=new Notification({title,body:detail})
    notice.on('click',()=>{
      activate()
      windows.get(last)?.emit({kind:'hermesUpdates',answer:hermesUpdates.answer(),show:run.gateway})
    })
    notice.show()
  },
})
const pushGateways=macPush && new MacPushGateways(root,safeStorage,macPush,{
  gateways:()=>[{id:'',name:'Local Hermes',base:''},...accounts.list().gateways.filter(g=>g.engine!=='openclaw')],
  scope:alertScope,
  connect:id=>closedGatewayHttp(connectionFor(id)('default'),
    id?(route,init)=>accounts.session(id).authenticatedFetch(route,init):undefined,()=>{
      if(!windows.has(id)&&!directory.has(id)&&!background.refreshing(id))releaseGateway(id)
    }),
  readOnly:id=>process.env.HQ_BOT_READ_ONLY==='1'||existsSync(join(id?join(root,'gateways',id):root,'read-only')),
  sleeping,
  generation:(id,profile)=>{
    const file=join(id?join(root,'gateways',id):root,'profiles',createHash('sha256').update(profile).digest('hex'))
    return existsSync(file)?readFileSync(file,'utf8'):''
  },
  changed:()=>{for(const window of windows.values())window.emit({kind:'macPushChanged'})},
})
let startupPush:unknown
const testing=!app.isPackaged&&!!process.env.HQ_BOT_TEST_HOME
const notificationRoutes=mac && (app.isPackaged||testing) ? new NotificationRoutes(root,safeStorage,
  ids=>{if(app.isPackaged)Notification.remove(ids)},
  (gateway,scope,route)=>{
    if(scope!==alertScope(gateway))return false
    openDesktop(gateway)
    windows.get(gateway)?.resumeAlert(route)
    return true
  }) : undefined
let startupNotice=''
const restoredTasks=new Map<string,Electron.Notification>()
function activateNotice(key:string){
  if(notificationRoutes?.activate(key))return true
  const gateway=quitReminders?.find(key)
  if(gateway===undefined)return false
  restoredTasks.delete(key)
  openDesktop(gateway)
  windows.get(gateway)?.resumeAlert(key)
  return true
}
async function restoreNotifications(){
  if(!mac||!app.isPackaged)return
  try{
    const entries=await Notification.getHistory()
    for(const n of entries){
      if(quitReminders?.find(n.id)!==undefined){
        restoredTasks.set(n.id,n)
        n.on('click',()=>{activateNotice(n.id)})
        n.on('close',()=>{restoredTasks.delete(n.id)})
      }else notificationRoutes?.attach(n)
    }
  }catch{/* Notification Center is unavailable. Live alerts continue. */}
}
const systemKeyPath=join(root,'system-new-chat')
let systemKeyOn=false
function setSystemKey(enabled?:boolean,restore=false){
 if(!mac)return false
 if(enabled===undefined||enabled===systemKeyOn)return systemKeyOn
 if(typeof enabled!=='boolean')throw Error('Choose whether to enable System-wide New Chat.')
 if(enabled){
    if(!testing&&!globalShortcut.register(systemKey,()=>dispatch('desk.new')))
      throw Error('This shortcut is in use. Choose a different shortcut in the other app.')
    try{if(!restore)writeFileSync(systemKeyPath,'1',{mode:0o600})}
    catch(error){if(!testing)globalShortcut.unregister(systemKey);throw error}
 }else{
    if(existsSync(systemKeyPath))unlinkSync(systemKeyPath)
    if(!testing)globalShortcut.unregister(systemKey)
 }
 return systemKeyOn=enabled
}
const attachmentLimit = new DeviceAttachmentLimit(root)
// One invitation across windows, including when Welcome opens a different gateway.
// An empty bookmark means the invitation is dismissed and no topic is in progress.
const guideFile = join(root, 'hq2-guide-topic')
const validGuideTopic = (value: string) => value === '' || guideTopics.some(({ id }) => id === value)
let guideBookmark: string | undefined
try {
  const saved = readFileSync(guideFile, 'utf8')
  if (validGuideTopic(saved)) guideBookmark = saved
} catch {
  // First launch or unavailable local storage.
}
const index = join(__dirname, '../renderer/index.html')
const entry = pathToFileURL(index).href

const combinedReads = new CombinedTaskReads()
const taskIncarnations = new WeakMap<object, string>()
function taskSources(): TaskSource[] {
  const roots = [{ id: '', name: thisComputer(process.platform), engine: undefined }, ...accounts.list().gateways]
  return roots.map(({ id, name, engine }) => {
    if (engine === 'openclaw' && !accounts.isHQ(id)) return { id, name, incarnation: 'unsupported:' + id, unsupported: true,
      current: () => accounts.list().gateways.some(row => row.id === id && row.engine === 'openclaw'),
      read: async () => { throw Error('unsupported') }, open: async () => { throw Error('unsupported') } }
    const open = windows.get(id)
    if (open) return open.taskSource(name)
    const closed = () => !id || accounts.isHQ(id) || sleeping(id)
    if (closed()) return { id, name, incarnation: 'local-closed', current: () => !windows.has(id) && closed(),
      read: async () => { throw Error('offline') }, open: async () => { throw Error('offline') } }
    const session = accounts.session(id)
    const fetch = session.authenticatedFetch
    let incarnation = taskIncarnations.get(fetch)
    if (!incarnation) { incarnation = randomUUID(); taskIncarnations.set(fetch, incarnation) }
    const current = () => {
      try { return !windows.has(id) && accounts.session(id).authenticatedFetch === fetch }
      catch { return false }
    }
    return { id, name, incarnation, current,
      read: async () => {
        if (!current()) throw Error('unavailable')
        const answer = await responseJSON(await fetch('/api/plugins/hermes-hq-push/tasks?profile=default', {
          method: 'GET', headers: { accept: 'application/json' }, redirect: 'error',
          credentials: 'omit', signal: AbortSignal.timeout(25000),
        }))
        if (!current()) throw Error('unavailable')
        if (answer.enabled === false || record(answer.settings).enabled === false)
          return { rev: 0, tasks: [], enabled: false }
        if (!Number.isSafeInteger(answer.rev) || answer.unchanged === true || !Array.isArray(answer.tasks))
          throw Error('unavailable')
        const list = normalizeTaskList({ repeats: repeatRules, ...answer })
        if (new Set(list.tasks.map(t => t.id)).size !== list.tasks.length) throw Error('unavailable')
        return list
      },
      open: async task => {
        if (!current()) throw Error('unavailable')
        openDesktop(id)
        windows.get(id)?.openTask(task, () => {
          try { return accounts.session(id).authenticatedFetch === fetch }
          catch { return false }
        })
      },
    }
  })
}

function hqReadOnly() {
  try {
    const id = accounts.hq
    return process.env.HQ_BOT_READ_ONLY === '1' || (!!id && existsSync(join(root, 'gateways', id, 'read-only')))
  } catch { return true /* Nothing starts while the saved gateways are locked. */ }
}
const ownBots = () => offersOwnBots({
  packaged: app.isPackaged, built: HQ_OWN_BOTS, setting: process.env.HQ_OWN_BOTS,
  // Their file comes first: it is still there once their gateway was removed, and while the saved gateways are locked.
  saved: () => existsSync(join(root, 'hq-host', 'host.db')) || !!accounts.hq,
})
/** The window that showed the code for a phone last. Its dialogs belong there. */
let phonesWindow: BrowserWindow | undefined
/**
 * A question of the system's own, which no page can answer. It has to hang on a window: without one macOS shows it apart,
 * holds up all of HQ and can't take it back when the code ends. So with no window the answer is no.
 */
async function askAboutPhone(message: string, detail: string, signal?: AbortSignal) {
  const owner = phonesWindow
  if (!owner || owner.isDestroyed() || signal?.aborted) return false
  if (owner.isMinimized()) owner.restore()
  const { response } = await dialog.showMessageBox(owner, {
    type: 'warning', message, detail, buttons: [say('Don’t Allow'), say('Allow')], defaultId: 0, cancelId: 0, noLink: true, signal,
  })
  return response === 1 && !signal?.aborted
}
const confirmPhone = (kind: 'iPhone' | 'iPad', number: string, signal: AbortSignal) => askAboutPhone(
  say(kind === 'iPad' ? 'Allow this iPad? It should show %@.' : 'Allow this iPhone? It should show %@.', number.replace(/^(\d{3})(\d{3})$/, '$1 $2')),
  say('It can use your Bots and allow what they ask to do on this Mac. If the number is different, don’t allow it.'), signal)
const confirmPhoneFull = (name: string, signal?: AbortSignal) => askAboutPhone(
  say('Let “%@” use Bots with full access?', name),
  say('They never ask first. Anyone holding this phone unlocked could read, change and delete anything you can on this Mac.'), signal)
async function chooseHermes(owner: BrowserWindow | null | undefined, phone?: string) {
  if (!owner || owner.isDestroyed() || !owner.isVisible()) return
  const result = await dialog.showOpenDialog(owner, {
    title: say('Choose a Hermes folder'), buttonLabel: say('Choose'),
    message: phone ? say('Allow “%@” to import a profile from this folder, including its old chats?', phone)
      : say('Choose .hermes or a folder inside .hermes/profiles.'),
    defaultPath: join(testing ? root : homedir(), '.hermes'),
    properties: ['openDirectory', 'showHiddenFiles', 'noResolveAliases'],
  })
  return result.canceled || owner.isDestroyed() ? undefined : result.filePaths[0]
}
// Bots that run in HQ itself. One host serves every window, linked chat and alert reader.
const hqBots = new HQHostService({
  root,
  // A test keeps its Bots' folders beside its other data, never in the real home folder.
  folders: join(testing ? root : homedir(), 'HQ', 'Bots'),
  home: testing ? root : homedir(),
  version: app.getVersion(),
  cipher: safeStorage,
  accounts,
  readOnly: () => hqReadOnly(),
  // A test never finds the person's own Codex or Claude Code by accident, so it cannot spend their money.
  environment: () => ({ ...(testing ? { HQ_BOT_CODEX: 'none', HQ_BOT_CLAUDE: 'none' } : {}), ...localCommand().env }),
  trash: folder => shell.trashItem(folder),
  showItemInFolder: folder => shell.showItemInFolder(folder),
  openExternal: url => shell.openExternal(url),
  confirmMcp: async ({ name, target, local, phone, requester }) => {
    // The main process captured the requester before the first await. Focus can move during setup.
    const source = /^desktop\/(\d+)$/.exec(requester ?? '')
    const owner = source ? BrowserWindow.fromId(Number(source[1])) : phone && accounts.hq
      ? BrowserWindow.getAllWindows().find(item => item.isVisible() && windows.get(accounts.hq!)?.owns(item.webContents)) : undefined
    if (!owner || owner.isDestroyed() || !owner.isVisible()) return false
    const { response } = await dialog.showMessageBox(owner, {
      ...(phone && { signal: AbortSignal.timeout(25_000) }),
      type: 'warning', message: say('Test and save “%@”?', name),
      detail: [phone && say('Requested by %@', phone), target, say(local
        ? 'HQ will run this program with your permissions to test and use its tools. Only allow programs and arguments you trust.'
        : 'HQ will send any access token you entered to this server. Only allow servers you trust.')].filter(Boolean).join('\n\n'),
      buttons: [say('Cancel'), say('Test and save')], defaultId: 0, cancelId: 0, noLink: true,
    })
    return response === 1 && !owner.isDestroyed() && owner.isVisible() && !hqReadOnly()
  },
  controls: testing ? undefined : supervisedDesktop(join(root, 'hq-host'), hqReadOnly,
    web => !!accounts.hq && !!windows.get(accounts.hq)?.owns(web)),
  macApps: testing ? undefined : nativeMacAccess(),
  macGoogle: !testing && mac && app.isPackaged ? macGoogle(homedir(), () => BrowserWindow.getFocusedWindow(), dialog) : undefined,
  // The person's own skills are not a test's business, wherever their settings say they are.
  ...(testing ? { skillEnvironment: () => ({}) } : {}),
  packaged: app.isPackaged,
  awake: working => botsAwake.working(working),
  shrink: phonePicture(app.getPath('temp')),
  events: (event, payload) => hqAlerts.receive(event, payload),
  phones: {
    confirm: confirmPhone, confirmFull: confirmPhoneFull,
    chooseHermes: name => chooseHermes(BrowserWindow.getFocusedWindow(), name),
    remoteDomain: !testing && typeof HQ_PHONE_RELAY === 'string' ? HQ_PHONE_RELAY : undefined,
    // A test never opens this Mac to its network, takes the real number or shows what this Mac is called.
    ...(testing ? { port: 0, loopback: true, interfaces: () => ({}), macName: () => 'Studio Mac', localName: () => '' } : {}),
  },
  log: (event, fields = {}) => diagnostics.note('bots', [event, ...Object.entries(fields).map(([k, v]) => k + '=' + String(v))].join(' ')),
})
const botStartup = new HQStartup({
  root, packaged: app.isPackaged,
  account: () => ownBots() ? accounts.hq : undefined,
  running: () => hqBots.running,
  readOnly: hqReadOnly,
  quitting: () => quitConfirmed || sessionEnding,
}, loginItem({
  app, packaged: app.isPackaged && !process.env.HQ_BOT_TEST_HOME && !app.commandLine.hasSwitch('user-data-dir'),
  store: storeApp, platform: process.platform, exec: process.execPath, config: app.getPath('appData'),
}))
type HQAlertContext = { preferences?: AlertPreferences; markers: Ops['gatewayPresence'][0]['markers'] }
/** What the window last said about alerts. Saved, so HQ also knows it before that window opens. */
let hqAlertContext: { id: string; value?: HQAlertContext } | undefined
const hqAlertFile = (id: string) => new SealedFile<HQAlertContext>(join(root, 'gateways', id), safeStorage, 'alert-context')
function hqAlertsOf(id: string) {
  if (hqAlertContext?.id !== id) {
    let value: HQAlertContext | undefined
    try { value = hqAlertFile(id).read() } catch { return /* Locked secure storage. Ask again next time. */ }
    hqAlertContext = { id, value }
  }
  return hqAlertContext.value
}
function saveHQAlerts(id: string, value: HQAlertContext) {
  if (JSON.stringify(hqAlertsOf(id)) === JSON.stringify(value)) return
  hqAlertContext = { id, value }
  try { hqAlertFile(id).save(value) } catch { /* Alerts work until HQ quits. */ }
}
/** Alerts of the HQ window that is closed. An open one shows and clears its own. */
let hqClosedAlerts: DesktopAlerts | undefined
const hqAccessNotices = new Set<Notification>()
const hqAlerts = new HostAlerts({
  preferences: () => accounts.hq ? hqAlertsOf(accounts.hq)?.preferences : undefined,
  mutedUntil: profile => (accounts.hq && hqAlertsOf(accounts.hq)?.markers.find(m => m.profile === profile)?.mutedUntil) || 0,
  name: profile => (accounts.hq && windows.get(accounts.hq)?.presence().bots.find(b => b.profile === profile)?.name) || hqBots.botName(profile) || profile,
  followed: (profile, sid) => !!accounts.hq && !!windows.get(accounts.hq)?.followsChat(profile, sid),
  watched: () => !!accounts.hq && background.refreshing(accounts.hq),
  send: notice => (accounts.hq && windows.get(accounts.hq)?.alerts || hqClosedAlerts)?.send(notice),
  clear: target => (accounts.hq && windows.get(accounts.hq)?.alerts || hqClosedAlerts)?.clear(target),
  tell: (title, detail) => {
    if (!Notification.isSupported()) return
    const notice = new Notification({ title, body: detail })
    // Electron drops one that nothing holds on to, and its click with it.
    hqAccessNotices.add(notice)
    notice.on('click', () => { if (accounts.hq) openDesktop(accounts.hq) })
    for (const end of ['click', 'close', 'failed'] as const) notice.on(end as 'close', () => hqAccessNotices.delete(notice))
    notice.show()
  },
})
/** Every window, list and alert reader of an agent account gets its client here. */
function agentClient(id: string, emit: (event: DesktopEvent) => void, files?: Files, current: () => void = () => {},
  consent?: ConfirmChatModel): OpenClawChat {
  return accounts.isHQ(id) ? hqBots.client(emit, files, () => { current(); if (!accounts.isHQ(id)) throw Error('Choose a saved gateway.') }, consent)
    : openClawClient(accounts, id, emit, files, current)
}
function confirmHQQuit() {
  const working = quitConfirmed || sessionEnding ? 0 : hqBots.working()
  if (!working) return true
  const owner = BrowserWindow.getFocusedWindow() ?? undefined
  const options: Electron.MessageBoxSyncOptions = {
    type: 'warning',
    message: say('Quit while Bots are working?'),
    detail: say('Their work stops here. What they have written so far is saved.'),
    buttons: [say('Keep open'), say('Quit anyway')],
    defaultId: 0, cancelId: 0, noLink: true,
  }
  return (owner ? dialog.showMessageBoxSync(owner, options) : dialog.showMessageBoxSync(options)) === 1
}

const directory=new Map<string, DirectoryReader>()
const directoryGeneration = new Map<string, string>()
const directoryMarkers = new Map<string, ReadonlyMap<string, import('../src/shared/gateways').GatewayMarker>>()
const sourceBroker = new GatewaySourceBroker(() => {
  const roots = [{id:'', name:'Local Hermes', engine:undefined, harness:undefined}, ...(accounts.canSwitchGateways ? accounts.list().gateways : [])]
  return roots.map(({id,name,engine,harness}) => {
    const open = windows.get(id)
    // HQ runs its own Bots in this process. Their chats go on whether or not a window shows them.
    const generation = JSON.stringify([id ? accounts.directoryGrant(id) : identityFor(''),
      harness === 'hq' ? 'hq' : open?.sourceGeneration() ?? 'closed'])
    const asleep = sleeping(id)
    const permissions = JSON.stringify(['directory', harness === 'hq' ? hqReadOnly() : open?.readOnly() ?? false, asleep])
    return {id,name,engine,harness,generation,permissions,
      ...(asleep ? {sleeping:true, presence: ():GatewayPresence => ({state:'offline', bots:[]})} : open ? {presence: () => open.presence()} : {}),
      read: () => {
        if (directoryGeneration.get(id) !== generation) forgetReader(id)
        let reader = directory.get(id)
        if (!reader) {
          reader = directoryFor(id, directoryMarkers.get(id))
          directory.set(id, reader)
          directoryGeneration.set(id, generation)
        }
        // profiles.list already includes current canonical sessions. Never fan
        // out inbox/history reads for every Bot just to display this directory.
        return reader.read(true)
      },
      close: () => {
        if (directoryGeneration.get(id) !== generation) return
        forgetReader(id)
        if (!windows.has(id)) releaseGateway(id)
      },
    }
  })
}, undefined, undefined, (id,value) => {
  if (!id) localHermes.report(value.state === 'online')
  background.report(id,value); together.report(id,value)
})
const localHermes = new LocalHermes(() => localInstallation() !== 'missing',
  () => localRunning(join(process.env.HERMES_HOME || hermesHomeDir(), 'gateway_state.json')))
// Gateways without a window that All Gateways Together keeps connected for its Bots list.
const together = new TogetherRoster<SidebarBatch>({
  wanted: () => sourceBroker.ids().filter(id => gatewayTabs.sharing(id) && !windows.has(id) && !sleeping(id) && (!!id || localHermes.wanted())),
  dropped: id => sourceBroker.dropped(id),
  retain: id => sourceBroker.retain(id),
  read: id => sourceBroker.read(id),
  changed: () => { for (const [id, window] of windows) if (gatewayTabs.sharing(id)) window.emit({ kind: 'gatewayRosterChanged' }) },
})
const roomPlaces = new RoomPlaces(id => new SealedFile(id ? join(root, 'gateways', id) : root, safeStorage, 'room-places'))
/** Chat titles of a closed gateway in the shared list, for the Bots its own roster shows. */
function closedOwner(id: string): ReadOwner<SidebarBatch> | undefined {
  if (!gatewayTabs.sharing(id) || windows.has(id) || !together.has(id)) return
  const section = sourceBroker.peek(id)
  if (section?.state !== 'online') return
  const mains = directory.get(id)?.mains ?? new Map<string, string | undefined>()
  const shown = section.bots.filter(b => !b.room).map(b => b.profile)
  const incarnation = JSON.stringify([directoryGeneration.get(id), shown.map(p => [p, mains.get(p)])])
  return {
    id, incarnation, permits: profile => shown.includes(profile),
    read: current => together.batch(id, incarnation, async () => {
      if (accounts.isOpenClaw(id)) {
        const chat = agentClient(id, () => {})
        try {
          await chat.roster({}, true)
          return await chat.sidebar(current)
        } finally { chat.close() }
      }
      const closed = closedGatewayHttp(connectionFor(id)('default'),
        id ? (route, init) => accounts.session(id).authenticatedFetch(route, init) : undefined,
        () => { if (!directory.has(id)) releaseGateway(id) })
      try { return await hermesSidebar(closed.http, current, profile => mains.get(profile)) }
      finally { closed.close() }
    }),
  }
}
// Closed accounts may advertise labels, never an authenticated read handle.
const ownerSessionSync = new Map<string, boolean>()
const sidebarReads: OwnerReads<SidebarBatch> = new OwnerReads(source => windows.has(source) ? windows.get(source)!.sessionOwner() : closedOwner(source), sourceBroker.budget)
accounts.onDirectoryChange = () => { sourceBroker.changed(); together.sync(false); shellMachinesChanged() }
const backgroundAlerts=new BackgroundAlerts((id,handlers)=>{
  if(!accounts.isOpenClaw(id))return hermesAlerts(connectionFor(id)('default'),handlers,profile=>connectionFor(id)(profile))
  const names=new OpenClawProfiles(join(root,'gateways',id),safeStorage)
  // HQ's own Bots say themselves who waits (hqAlerts), so nothing is told twice.
  return clawAlerts(agentClient(id,()=>{}),accounts.isHQ(id)?{...handlers,asked:()=>{},settled:()=>{}}:handlers,bots=>names.apply(bots))
},id=>sleeping(id))
const background=new BackgroundGateways(connectionFor,updateBadge,(id, markers) => {
  directoryMarkers.set(id, markers)
  const release = sourceBroker.retain(id)
  return {read: () => sourceBroker.read(id), close: () => {
    directoryMarkers.delete(id)
    release()
  }}
},backgroundAlerts)
function sleeping(id: string) {
  return !!id && !accounts.isOpenClaw(id) && !accounts.sshRecord(id) && cloudSleep.has(accounts.base(id))
}
const rosterPhotos = new RosterPhotos()
const photoGrant = (id: string) => String(id ? accounts.directoryGrant(id) : identityFor(''))
function directoryFor(id: string, markers?: ReadonlyMap<string, import('../src/shared/gateways').GatewayMarker>) {
  return new DirectoryReader(connectionFor(id), markers,
    accounts.isOpenClaw(id) ? () => {
      const chat = agentClient(id, () => {})
      const profiles = new OpenClawProfiles(join(root, 'gateways', id), safeStorage)
      return {
        roster: async (_input, words) => profiles.apply(await chat.roster({}, words ? 'words' : true)),
        photo: profile => chat.rpc(profile, 'profiles.get_asset', { name: profile, asset: 'avatar' }),
        ...(chat instanceof HQChat ? { waiting: () => chat.waiting() } : {}),
        close: () => chat.close(),
      }
    } : undefined, () => sleeping(id), {
      offline: () => sourceBroker.offline(id),
      reconnected: () => { void sourceBroker.reconnected(id).catch(() => sourceBroker.offline(id)) },
      ...(id && mac && !accounts.isOpenClaw(id) ? { listing: () => userDevices().listing(id) } : {}),
    }, (rows, load, wait) => rosterPhotos.read(id, photoGrant(id), rows, load, wait),
    { on: () => gatewayTabs.sharing(id), places: () => roomPlaces.of(id), marks: () => roomPlaces.marks(id) })
  if (!gatewayInUse(id)) accounts.release(id)
}
// Which Bots on other machines may use this Mac. One authority serves every window.
let deviceAuthority: UserDevices | undefined
const userDevices = () => deviceAuthority ??= new UserDevices(join(root, USER_DEVICE_SETTINGS_FILE), deviceId =>
  detectDeviceFacts(realDescriptorHost({
    appVersion: app.getVersion(),
    findOnPath: command => findOnPath(command, localCommand().env.PATH),
    hermesToolsDirs: [join(process.env.HERMES_HOME || join(homedir(), '.hermes'), 'tools')],
  }), deviceId))
function connectionFor(id:string, current: () => void = () => {}, userDevice?: DeviceLink['declaration']):typeof clientFor {
  return id
    ? (profile='default',_start=false,rooms=false)=>clientFor(profile,false,rooms,()=>{
        current()
        const session=accounts.session(id)
        if(session.ssh)return session.ssh.attach(profile,rooms)
        return remoteAttach(accounts.base(id),profile,session.authenticatedFetch,rooms,session.access)
      },rooms?undefined:userDevice)
    :clientFor
}
/** Goes on checking a gateway and telling about it once its window is closed. */
function watchClosed(id: string, {markers, preferences, generation, look}: HQAlertContext & {generation:(profile:string)=>string; look?: AlertLook}) {
  const scope=alertScope(id)
  const later=new DesktopAlerts(()=>openDesktop(id),event=>{
    if(event.kind==='navigate'&&event.profile)windows.get(id)?.resumeAlert({profile:event.profile,sid:event.sid,category:'replies',generation:generation(event.profile)})
  },true,notificationRoutes?.bind({gateway:id,scope,generation}),look)
  if(accounts.isHQ(id))hqClosedAlerts=later
  backgroundAlerts.remember(id,{markers,preferences,
    covered:notice=>!!macPush?.delivers({gateway:id,scope},notice),
    send:notice=>later.send(notice),clear:target=>later.clear(target),dispose:()=>later.dispose()})
}
/** HQ's own Bots work from launch, before their window opens. What the last window left says how to tell about them. */
function watchHQ() {
  const id = accounts.hq
  const saved = id && !windows.has(id) ? hqAlertsOf(id) : undefined
  if (!id || !saved) return
  const generation = (profile: string) => {
    const file = join(root, 'gateways', id, 'profiles', createHash('sha256').update(profile).digest('hex'))
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
  }
  background.option(id, true)
  // An old unread reply counts on the icon. It is not told again at every launch.
  watchClosed(id, { ...saved, markers: saved.markers.map(m => ({ ...m, unread: true })), generation, look: { scope: alertScope(id) } })
  background.closed(id, saved.markers)
}
// Terminal tabs in one window can run on another saved gateway.
function shellMachinesChanged() { for (const window of windows.values()) window.shells.machinesChanged() }
function gatewayInUse(id: string): boolean { return windows.has(id) || [...windows.values()].some(window => window.linked.uses(id) || window.otherRequests.uses(id) || window.shells.uses(id)) }
function releaseGateway(id: string) {
  if (!gatewayInUse(id)) accounts.release(id)
}
function forgetReader(id:string){
  directory.get(id)?.close()
  directory.delete(id)
  directoryGeneration.delete(id)
}
/** Closed gateways someone woke or reconnected. They stay connected, as on iPhone, until they drop or their window opens. */
const awake = new Map<string, { release: () => void; at: number }>()
function letGo(id: string) {
  const held = awake.get(id)
  awake.delete(id)
  held?.release()
}
function hold(id: string) {
  if (!awake.has(id) && !windows.has(id)) awake.set(id, { release: sourceBroker.retain(id), at: Date.now() })
}
/** `words` keeps last messages, roles and group members. Only a window that shares its Bots list may ask for them. */
async function gatewayDirectory(refresh:boolean, linkedSource?:string, words=false):Promise<GatewaySection[]>{
  if (words) {
    together.sync()
    // One owner is enough for a gateway someone woke or reconnected.
    for (const id of [...awake.keys()]) if (together.has(id)) letGo(id)
  }
  // Hermes on this Mac starts from its own window, so its row leads there and never offers to reconnect.
  const closedLocal = <T extends GatewayPresence>(s: T, id: string): T =>
    words && !id && s.state === 'offline' && !windows.has(id) ? {...s, state:'closed', bots:[]} : s
  const sections = sourceBroker.sections().filter(s => linkedSource === undefined || s.id === linkedSource)
    .map(s => closedLocal(s, s.id))
    .map(s => words ? s : withoutWords(s))
    .map(s => background.refreshing(s.id) ? {...s, background:true} : s)
  for (const [id, held] of awake) {
    if (windows.has(id) || !sections.some(s => s.id === id)) { if (linkedSource === undefined) letGo(id) }
    else if (Date.now() - held.at > 60_000) { held.at = Date.now(); void sourceBroker.read(id) }
  }
  if (!refresh) return sections.map(s => !s.sleeping && !windows.has(s.id) && !background.refreshing(s.id) && !awake.has(s.id) && !together.has(s.id)
    ? {...s, state:'closed' as const, bots:[]} : s)
  return Promise.all(sections.map(async source => {
    const read = closedLocal(await sourceBroker.read(source.id), source.id)
    return {...source, ...(words ? read : withoutWords(read))}
  }))
}
function openDesktop(id: string, refresh = false, stayInPicker = false) {
  if (refresh) for (const window of windows.values()) { window.linked.invalidate(id); window.otherRequests.invalidate(id) }
  forgetReader(id)
  // Signing in from Add Bots should leave the picker in front. Refresh an
  // existing source's credentials without opening or activating its window.
  if (stayInPicker) {
    windows.get(id)?.refresh()
    if (background.refreshing(id)) void background.refresh(id)
    return
  }
  background.opened(id)
  const prior = windows.get(id)
  if (prior) {
    prior.show()
    if (refresh) prior.refresh()
    return
  }
  const context = desktop(id)
  windows.set(id, context)
  sourceBroker.changed(id)
  context.createWindow()
}

function activate() {
  if (quitConfirmed || sessionEnding) return
  if (windows.size) {
    ;(windows.get(last) ?? [...windows.values()][0]).show()
    return
  }
  let id = ''
  try {
    const list=accounts.list()
    id=closedMenu&&(closedMenu.id===''||list.gateways.some(g=>g.id===closedMenu?.id))?closedMenu.id:list.active
    // Without Hermes on this computer, HQ's own Bots are the only thing set up.
    if(!id&&!closedMenu&&list.gateways.length===1&&list.gateways[0].harness==='hq'&&localInstallation()==='missing')id=list.gateways[0].id
  } catch {
    /* The gateway dialog reports a locked vault. */
  }
  openDesktop(id)
}

app.on('web-contents-created', (_event, web) =>
  bindFieldMenu(web, { Menu, BrowserWindow }, () => interfaceLanguage(app.getPreferredSystemLanguages()), mac))

let startupReady: Promise<void> = Promise.resolve()

// Only the live bundled picker can request names. Never put names, messages
// or file paths on DistributedNotificationCenter.
async function chooseShareChat(path: string) {
  await app.whenReady()
  const native = nativeMacAccess()
  if (!native) return
  const request = { action: 'sharePicker', path }
  try {
    if ((await native(request)).status !== 'done') return
    const candidates = [...windows].flatMap(([gateway, context]) => {
      const { state, bots } = context.presence()
      if (state !== 'online' || context.readOnly()) return []
      const gatewayName = context.shortcutWindow.name?.() || 'Local Hermes'
      return bots.slice(0, 30).flatMap(({ profile, name, pinned, lastActive: last }) => {
        const owner = context.shareOwner(profile)
        return owner ? [{ context, gateway, gatewayName, profile, name, pinned, last, owner, pins: context.sharePins(), face: () => context.shareFace(profile) }] : []
      })
    }).slice(0, 60)
    // Keep the Bot picker usable if a profile is offline or slow. Stop
    // scheduling reads before the extension's ten-second deadline.
    const deadline = Date.now() + 6000
    const rows = new Map<string, ShareChat[]>()
    const queue = [...candidates]
    const workers = Array.from({ length: 4 }, async () => {
      while (queue.length && Date.now() < deadline) {
        const item = queue.shift()!
        rows.set(shareOwnerKey(item), await item.context.shareChats(item.profile).catch(() => []))
      }
    })
    await Promise.race([Promise.all(workers), new Promise(resolve => setTimeout(resolve, 6100))])
    const current = candidates.filter(item => item.context.shareOwner(item.profile) === item.owner)
    const { choices, faces } = sheetRows(current, rows, route => shares.choices.issue(route))
    await native({ ...request, choices, faces })
  } catch { /* The picker retains Continue without a selection. */ }
}

// The share sheet's Send. HQ stays in the background, and the sheet hears how it went.
async function sendMacShare(path: string) {
  const ticket = shareSendTicket(path)
  if (!mac || !ticket) return
  await app.whenReady()
  await startupReady
  const gateway = windows.has(last) ? last : windows.keys().next().value
  try {
    if (gateway === undefined) throw Error('Open HQ Bot first.')
    await shares.receive(path, gateway, route => windows.get(route.gateway)?.shareOwner(route.profile) === route.owner)
  } catch (error) {
    // The first copy of this document answers for itself.
    if (error instanceof DuplicateShare) return
    await nativeMacAccess()?.({ action: 'shareReceipt', ticket, step: 'expired' }).catch(() => {})
  }
}
async function receiveMacShare(path: string) {
  const ticket = shareTicket(path)
  if (!mac || !ticket) return
  await app.whenReady()
  await startupReady
  activate()
  const gateway = windows.has(last) ? last : windows.keys().next().value
  if (gateway === undefined) return
  let received = false
  try {
    await shares.receive(path, gateway, route => {
      const window = windows.get(route.gateway)
      if (!window || window.shareOwner(route.profile) !== route.owner) return false
      window.show()
      return true
    })
    received = true
  } catch (error) {
    if (error instanceof DuplicateShare) {
      // The first read owns the receipt. A premature failure could cause the
      // extension to remove a document while the receiver is still copying it.
      if (error.pending) return
      received = true
    } else {
      windows.get(gateway)?.emit({ kind:'noticeError', detail:'Could not open these items. Try sharing fewer files.' })
    }
  }
  // Only the originating extension owns and removes its temporary file.
  await nativeMacAccess()?.({ action:'shareReceipt', ticket, received }).catch(() => {})
}
// A link opens a place in HQ. It never sends or installs by itself. Anything else is ignored.
function openLink(url:string){
  const address=connectAddress(url), link=address ? undefined : appLink(url)
  if(!address&&!link)return false
  activate()
  // A widget's tile or task belongs to one gateway, which may not have a window yet.
  const account=link&&'account' in link ? link.account : undefined
  const owner=account ? widgetGateway(account) : undefined
  if(owner!==undefined)openDesktop(owner)
  const window=(owner!==undefined ? windows.get(owner) : undefined) ?? windows.get(last) ?? windows.values().next().value
  if(link)window?.openLinks(link)
  else window?.reviewConnection(address!)
  return true
}
function externalEntry(args:string[]){
  const link=windowsApp ? linkArgument(args) : undefined
  if(link&&openLink(link))return
  const action=args.includes('--new-chat')?'desk.new':args.includes('--favorites')?'desk.go.quick-actions':
      args.includes('--search-sessions')?'desk.searchChats':undefined
  if(action)dispatch(action)
  else activate()
}
let updateMenus=()=>{}
function dispatch(action: string) {
  const focused=BrowserWindow.getFocusedWindow()
  if(focused){
    // Players, dashboards, widgets and separate views have no chat to close.
    const web=focused.webContents
    if(action==='desk.close'&&![...windows.values()].some(ctx=>ctx.owns(web)&&!ctx.utilities.has(web)))return focused.close()
    for(const [gateway,ctx] of windows)if(ctx.utilities.has(focused.webContents)){
      if(!action.startsWith('desk.talk')){ctx.show();last=gateway}
      break
    }
  }
  // Mute and End work while another app is frontmost.
  if(!action.startsWith('desk.talk'))activate()
  windows.get(last)?.action(action)
}

function desktop(id: string) {
  const dataRoot = id ? join(root, 'gateways', id) : root
  const lockFile=join(dataRoot,'read-only')
  const forcedReadOnly=process.env.HQ_BOT_READ_ONLY==='1'
  let readOnly=forcedReadOnly || existsSync(lockFile)
  let deviceReadOnly=false
  let writing=0
  let changingHandle=false
  function dispatchChecked(allowed:boolean,perform:()=>unknown) {
    if(allowed)return perform()
    if(readOnly || deviceReadOnly)throw Error(readOnlyMessage)
    if(changingHandle)throw Error('Wait for the Bot change to finish.')
    writing++
    try {return Promise.resolve(perform()).finally(()=>writing--)}
    catch(error){writing--;throw error}
  }
  let navigation:DesktopMenu={places:[],ready:false}
  let pendingConnect: string | undefined
  function reviewConnection(address?: string) {
    pendingConnect ??= address
    if (!navigation.ready || !pendingConnect) return
    const review = pendingConnect
    pendingConnect = undefined
    emit({ kind: 'reviewConnection', address: review })
  }
  let pendingLinks: AppLink[] = []
  /** Links that arrive before this window can act on them wait, the last four of them. */
  function openLinks(link?: AppLink) {
    if (link) pendingLinks = [...pendingLinks, link].slice(-4)
    if (navigation.ready) for (const next of pendingLinks.splice(0)) emit({ kind: 'appLink', link: next })
  }
  let launchAction: (() => void) | undefined
  // A window that is still loading shows the notice once it can.
  async function notify(detail: string) {
    for (let tries = 0; !navigation.ready && tries < 120; tries++) await delay(250)
    emit({ kind: 'noticeError', detail })
  }
  function action(action:string, profile?:string, valid?:()=>boolean){
    const deliver = () => {
      if (!valid || valid()) emit({kind:'navigate', action, profile})
    }
    if(!navigation.ready){launchAction=deliver;return}
    deliver()
  }
  const live = new Map<string, string>()
  let pending: { attempt: AbortController; kind: 'probe' | 'sshConnect' | 'other' } | undefined
  function beginAttempt(kind: 'probe' | 'sshConnect' | 'other', busy: string) {
    if (pending) {
      if (pending.kind !== 'probe') throw Error(busy)
      pending.attempt.abort()
      pending = undefined
    }
    const attempt = new AbortController()
    const current = { attempt, kind }
    pending = current
    return {
      attempt,
      isCurrent: () => pending === current,
      finish: () => {
        if (pending === current) pending = undefined
      },
    }
  }
  /** This window's Bots run in HQ itself, not on a gateway. */
  const hq = accounts.isHQ(id)
  const pairing = new OpenClawSignIn()
  const signInUpdates = new SignInUpdates(gateway => forcedReadOnly || existsSync(join(root, 'gateways', gateway, 'read-only')))
  const sshSignIn=new SSHSignIn()
  const localOnly = 'This tool requires a local Hermes installation. Switch to Local Hermes in Gateways.'
  let win: BrowserWindow | null = null
  const utilities=new UtilityWindows(()=>win,index,intent=>emit({kind:'utilityOwner',intent}), (kind,tokens)=>{
    for (const token of tokens) live.delete(token)
    if(kind === 'screen') screens.close()
    else watcher.close()
  })
  let resumeTasks: (() => void) | undefined
  let resumeBrowsers: (() => void) | undefined
  function emit(event: DesktopEvent) {
    if (event.kind === 'remoteTasks' || event.kind === 'connection' && event.profile === 'default' ||
        event.kind === 'refresh' && event.tasks) {
      for (const context of windows.values()) context.emit({ kind: 'combinedTasksChanged', source: id })
    }
    if (reachesUtilities(event)) utilities.send(event)
    if (event.kind === 'clawChange' && event.page === 'sessionGroups') sessionsChanged()
    if (event.kind === 'connection' && event.profile === 'default' && event.state === 'online') { resumeTasks?.(); resumeBrowsers?.() }
    if(event.kind==='watch' && utilities.route('watchBrowser','hq:event',event))return
    // HQ's own Bots run here, so a page they start on this computer opens like any other.
    if(id&&!hq&&event.kind==='preview'&&event.url){
      const parsed=URL.parse(event.url)
      const isLoopback=!parsed||isLoopbackHost(parsed.hostname)
      if(isLoopback&&!(accounts.sshRecord(id)&&sshPreviewTarget(event.url))){
        if(!event.close)emit({kind:'noticeError',detail:'This page runs on the gateway computer. Open a forwarded address in the browser.'})
        return
      }
    }
    if (id && event.kind === 'connection' && event.profile === 'default') gatewayStage(event.state)
    if (event.kind === 'connection' && event.profile === 'default') {
      diagnostics.connection(id, event.state)
      const online = event.state === 'online' && !!sendTimings
      timings.connect(id, online ? sendTimings : undefined, () => !readOnly && !deviceReadOnly)
      if (online) setTimeout(() => void timings.kick(id, 'signed-in'), 15_500).unref()
    }
    const delta: boolean = isStreamDelta(event)
    if (event.kind === 'chat' && !delta)
      diagnostics.trace('stream', () => (/^[\w.:-]{1,60}$/.test(event.type) ? event.type : 'event') + ' ' + logTag(event.sid), id)
    if (win && !win.isDestroyed()) win.webContents.send('hq:event', event)
  }
  function confirmReleaseTools(closing: boolean) {
    if(!live.size || !win || win.isDestroyed()) return true
    const description=[...new Set(live.values())].map(name=>say(name)).join(', ')
    const answer=dialog.showMessageBoxSync(win,{
      type:'question',message:say(closing?'End live activity and close?':'End live activity and switch gateways?'),
      detail:say('This will stop %@ in this window. Any unfinished recording will be discarded. Saved drafts stay here.',description),
      buttons:[say('Cancel'),say(closing?'End and close':'End and switch')],defaultId:0,cancelId:0,noLink:true
    })
    return answer === 1
  }
  function stopLiveTools() {
    if (!live.size) return
    live.clear()
    utilities.closeViewers()
    clawTools?.closeLive()
    screens.close();words.close();void liveVoice.close()
    boardEvents.close();watcher.close();browserActivity.close()
    emit({kind:'releaseTools'})
  }
  function releaseTools(closing=false) {
    if (!confirmReleaseTools(closing)) return false
    stopLiveTools()
    return true
  }
  const browser = new ChatBrowser(() => win, emit, id, accounts.sshRecord(id)?()=>accounts.ssh(id)!:undefined)
  const linkPreviews=new LinkPreviews()
  const productPhotos = new ProductPhotos(shrinkPicture)
  const monitor=new TileWindow(event=>{
    if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('hq:tile-window',event)
  })
  const media=new MediaWindows()
  const webVideos=new WebVideos(media)
  const uploads = new Uploads()
  const files = new Files(dataRoot, !!id, (message, file, state, percent) => emit({ kind: 'upload', message, file, state, ...(percent !== undefined && { percent }) }), attachmentLimit.read)
  files.stream=(path,mime)=>media.open(path,mime)
  const remoteRequest:import('./remoteTransport').AuthenticatedFetch|undefined=id?(route,init)=>accounts.session(id).authenticatedFetch(route,init):undefined
  const device: DeviceLink | undefined = id && mac && !accounts.isOpenClaw(id) ? userDevices().connect({
    gateway: id, target: () => identityFor(id), name: () => accounts.name(id),
    allowed: () => !readOnly && !deviceReadOnly,
    redeclare: () => hermes.offerDevice(),
    settle: gone => hermes.settleDevice(gone),
    changed: () => emit({ kind: 'userDeviceChanged' }),
    confirm: profile => {
      const row = hermes.profiles.rows.get(profile)
      return !!row && confirmDevice(askingWindow(), (owner, options) => dialog.showMessageBoxSync(owner, options),
        { profile, name: toBot(row).name, gateway: accounts.name(id) }, interfaceLanguage(app.getPreferredSystemLanguages()))
    },
  }) : undefined
  const hermes: Hermes = new Hermes(files,emit,connectionFor(id,undefined,device?.declaration),browser,remoteRequest)
  hermes.device = device
  const confirmChatModel: ConfirmChatModel = async ({ bot, model, label, detail }) => {
    const owner = utilities.focused() ?? win
    const available = () => !!owner && !owner.isDestroyed() && owner.isVisible() && !readOnly && !deviceReadOnly &&
      !hqReadOnly() && !quitConfirmed && !sessionEnding
    if (!owner || !available()) return false
    const { response } = await dialog.showMessageBox(owner, {
      type: 'warning', message: say('Use “%@” in this chat with “%@”?', model, bot),
      detail: [label, detail, say('The next reply will use this model. Changing it sends no message.')].join('\n\n'),
      buttons: [say('Cancel'), say('Agree and Use Model')], defaultId: 0, cancelId: 0, noLink: true,
    })
    return response === 1 && available()
  }
  const claw = accounts.isOpenClaw(id) ? agentClient(id,emit,files,undefined,confirmChatModel) : undefined
  const clawWindow = claw && clawHost(() => utilities.focused() ?? win, () => accounts.openClaw(id))
  const clawTools = claw && clawService(profile => claw.tools(profile), {
    // A section open in the separate Settings window saves, copies and uploads from there.
    ...clawWindow!,
    hq,
    activity(page,kind){
      if(kind)live.set(page,hq ? kind : 'the OpenClaw '+kind)
      else live.delete(page)
    },
    live(packet){
      utilities.settings('hq:claw-live',packet)
      if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('hq:claw-live',packet)
    },
    workspace: new SealedFile<Record<string,Record<string,string>>>(dataRoot, safeStorage, 'claw-workspace-view'),
    ask: new SealedFile<import('./claw/page').AskSession[]>(dataRoot, safeStorage, 'custodian-sessions'),
    chat(profile, sid) {
      if (!claw.hasProfile(profile)) throw Error(hq ? 'Choose an available Bot.' : 'Choose an available OpenClaw agent.')
      emit({kind:'navigate', action:'chat', profile, sid})
    },
    newChat(profile, model) {
      if (!claw.hasProfile(profile)) throw Error(hq ? 'Choose an available Bot.' : 'Choose an available OpenClaw agent.')
      // The chat opens in the main window, or says there why it can't.
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      emit({kind:'navigate', action:'modelChat', profile, model})
    },
  }, () => !readOnly && !deviceReadOnly)
  if (claw) claw.forks = new SealedFile<Record<string,string>>(dataRoot, safeStorage, 'claw-forks')
  const chat = claw ?? hermes
  let setupId:string|undefined
  const profiles = claw ? new OpenClawProfiles(dataRoot,safeStorage) : undefined
  let summary:GatewayPresence={state:'connecting',bots:[]}
  let sourceGeneration = randomUUID()
  let markers:Ops['gatewayPresence'][0]['markers']=[]
  let alertPrefs:AlertPreferences|undefined
  let destination:GatewaySelection|undefined
  // The choice came before the window could show it. The person may have opened something in the meantime.
  let destinationWaited=false
  let combinedTaskDestination: { id: string; valid: () => boolean } | undefined
  const deliverSelection=()=>{
    if (combinedTaskDestination && !combinedTaskDestination.valid()) combinedTaskDestination = undefined
    if (combinedTaskDestination && summary.state === 'online' && navigation.ready && (!id || taskAccess)) {
      const task = combinedTaskDestination.id
      combinedTaskDestination = undefined
      emit({ kind: 'navigate', action: 'task', profile: 'default', task })
    }
    if(!destination || summary.state!=='online' || !summary.bots.some(bot=>bot.profile===destination?.profile))return
    if (gatewayTabs.sharing(id))
      emit({kind:'gatewayTabPage',...destination})
    else if (!destination.page && destination.historyIndex === undefined)
      emit({kind:'navigate',action:'chat',...destination,...(destinationWaited&&{waited:true as const})})
    destination=undefined
  }
  // Old profiles keep their existing store keys. After a confirmed deletion
  // a reused handle is a new identity, even on the same path and gateway.
  const generations=new Map<string,string>()
  const generationFile=(profile:string)=>join(dataRoot,'profiles',createHash('sha256').update(profile).digest('hex'))
  const generation=(profile:string)=>{
    const file=generationFile(profile)
    if(!generations.has(profile))generations.set(profile,existsSync(file)?readFileSync(file,'utf8'):'')
    return generations.get(profile)!
  }
  const ownerRoot=(profile:string)=>{
    if (claw) return claw.hasProfile(profile) ? 'openclaw:'+id+':'+profile : undefined
    const row=hermes.profiles.rows.get(profile)
    if (!row) return
    const home=row.path || (id? 'gateway:'+id+':'+profile : undefined)
    const revision=home&&generation(profile)
    return revision?JSON.stringify([home,revision]):home
  }
  const localOwnerRoot=(profile:string)=>{
    if (claw) return ownerRoot(profile)
    if(!hermes.profiles.rows.has(profile))return
    // A pathless local profile still owns its encrypted history and receipts.
    const local=JSON.stringify(['local',process.env.HERMES_HOME||join(homedir(),'.hermes'),profile])
    return ownerRoot(profile)??(generation(profile)?JSON.stringify([local,generation(profile)]):local)
  }
  hermes.profiles.sections=new SectionMemory(new SealedFile(dataRoot,safeStorage,'bot-sections'))
  hermes.threadSeeds=new ThreadSeeds(dataRoot,safeStorage,ownerRoot)
  hermes.conversation=new ConversationModes(dataRoot,ownerRoot)
  hermes.commandHistory=new CommandHistory(
    profile => {
      const owner = localOwnerRoot(profile)
      return owner && JSON.stringify([identityFor(id),owner])
    },
    (profile,sid) => emit({kind:'commandHistory',profile,sid}),
    {root:dataRoot,cipher:safeStorage},
    detail => emit({kind:'noticeError',detail}),
  )
  // Earlier builds kept past messages here to suggest text while typing.
  try{rmSync(join(dataRoot,'past-prompts.bin'),{force:true})}catch{/* The next launch tries again. */}
  const requestService=gatewayHttp(hermes,remoteRequest)
  const service:typeof requestService=async q=>{
    const began=performance.now()
    const line=(outcome:string)=>{
      // The log's own delivery would only describe itself.
      if(q.path!==performanceRoute)diagnostics.trace('http',()=>(q.method??'GET')+' '+logPath(q.path)+' '+outcome+' in '+Math.round(performance.now()-began)+' ms',id)
    }
    try{
      const result=await requestService(q)
      line('ok')
      return result
    }catch(error){
      line('failed'+(error instanceof GatewayHttpError&&error.status?' ('+error.status+')':''))
      throw error
    }
  }
  if(claw)timings.exclude(id)
  const sendTimings=claw||testing&&!process.env.HQ_BOT_TEST_TIMINGS?undefined:async(body:Record<string,unknown>)=>{
    await requestService({profile:'default',path:performanceRoute,method:'POST',body,timeout:20000})
  }
  hermes.displayHistory.source=service
  const addOns = claw ? undefined : new AddOns({
    http: service,
    plugins: (profile, params) => hermes.client(profile).request('plugins.manage', params, 120000),
    bots: () => summary.bots.filter(bot => !bot.room).map(bot => ({ id: bot.profile, name: bot.name })),
    online: () => summary.state === 'online',
    writable: () => !readOnly && !deviceReadOnly,
    cloud: !!id && isHermesCloud(accounts.base(id)),
    file: join(dataRoot, 'add-ons.json'),
    emit,
    releases: async plugin => {
      if (testing) return []
      // Public release notes. The request says nothing about this Mac or its gateways.
      const answer = await fetch(releasesUrl(plugin), {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'HQ-Bot' }, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000),
      })
      if (!answer.ok) throw Error('Release notes are unavailable.')
      const text = await answer.text()
      return text.length > 4 * 1024 * 1024 ? [] : JSON.parse(text)
    },
    ended: run => {
      if (BrowserWindow.getFocusedWindow() || !Notification.isSupported()) return
      const notice = new Notification({ title: addOnHeadline(run, updateText), body: addOnLine(run, updateText) ?? '' })
      notice.on('click', () => openDesktop(id))
      notice.show()
    },
  })
  const fromHere:import('./botTransfer').TransferEnd=q=>service({...q,profile:'default',includeDefaultProfile:true,largeToolOutput:true,explain:true})
  const transfer=new BotTransfer(fromHere,undefined,archiveList(join(dataRoot,'bot-copy-cleanup.json')))
  // Every gateway has its own lock. This window's lock says nothing about another one's.
  const gatewayLocked=(source:string):boolean=>readOnly || deviceReadOnly || !!windows.get(source)?.readOnly() ||
    existsSync(join(source ? join(root, 'gateways', source) : root, 'read-only'))
  const listSessions=async (q:Ops['sessions'][0])=>{
    if (!['archived','pinned','unread'].includes(q.scope??'')) return hermes.sessions(q)
    return hermes.scopedRead(q, async () => {
      const list = await (id ? scopedHistory(service, q) : hermes.sessions(q))
      return hermes.visibleSessions(q.profile, list, q.scope === 'unread')
    })
  }
  const market=marketCatalog()
  const dashboard=new DashboardWindows(dashboardTransport(hermes,remoteRequest),()=>readOnly||deviceReadOnly,()=>win??undefined,
    request=>emit({kind:'utilityOwner',intent:{type:'pluginRestart',...request}}))
  function vaultChanged(profile?:string){
    browser.revokeLogin(profile)
    const event={kind:'vaultChanged',profile} as const
    utilities.send(event)
    emit(event)
  }
  const serviceRpc:import('./mcpAccounts').ServiceRpc=(profile,method,params,timeout=45000)=>hermes.client(profile).request(method,params,timeout)
  const composio=new Composio(new ComposioGateway(serviceRpc,service,localOwnerRoot),new ComposioApi(),
    projectFile(dataRoot,safeStorage),()=>approveDevice('reveal'),url=>shell.openExternal(url),()=>!claw&&!readOnly&&!deviceReadOnly)
  const nous=new NousAccounts(serviceRpc,profile=>endpointOwner(profile),()=>[...hermes.profiles.rows.keys()],url=>shell.openExternal(url),url=>connectorSignIn(win??undefined,url))
  const mcpAccounts=new McpAccounts(serviceRpc,service,profile=>endpointOwner(profile),url=>shell.openExternal(url))
  const connectors=new ConnectorDirectory(serviceRpc,undefined,testing&&!process.env.HQ_BOT_TEST_LOGOS?new AppLogos(async()=>undefined):undefined)
  const wallet=new LinkWallet(service,localOwnerRoot,url=>shell.openExternal(url))
  const passwords=new OnePasswordManager(service,localOwnerRoot,()=>approveDevice('vault'),vaultChanged)
  const providerAuth=new ProviderSignIns(service,localOwnerRoot,url=>shell.openExternal(url))
  const libraryOwner=(profile:string)=>hermes.profiles.rows.has(profile)?
    ownerRoot(profile)??JSON.stringify(['local',process.env.HERMES_HOME||homedir(),profile,generation(profile)]):undefined
  const videoPosters=new VideoPosters({root:join(dataRoot,'video-posters'),cipher:safeStorage,owner:libraryOwner,
    known:async ref=>{if(remoteFiles)remoteFiles.check(ref);else await files.validate(ref.path,ref.profile,ref.sid)}})
  const artifactThumbnails=new ArtifactThumbnails({
    root:join(dataRoot,'artifact-previews'),cipher:safeStorage,shrink:shrinkPicture,limit:()=>files.maxBytes(),
    owner:libraryOwner,
    open:async ref=>{
      let indexed=false
      try{library.resolve(ref);indexed=true}catch{/* A file in an open chat may not be in the index yet. */}
      if(remoteFiles){
        if(indexed)remoteFiles.allow(ref)
        const checked=remoteFiles.check(ref),info=await remoteFiles.stat(checked)
        return {size:info.size,stamp:info.stamp,read:limit=>remoteFiles.bytes(checked,limit)}
      }
      if(indexed)files.track([{id:'chosen',role:'assistant',text:'',time:0,files:[{...library.resolve(ref).file}]}],undefined,ref.profile,ref.sid)
      const path=await files.delivered(ref.path,[hermes.profiles.rows.get(ref.profile)?.path,hermes.chatDirectory(ref.profile,ref.sid)],ref.profile,ref.sid)
      if(!path)return
      const info=await stat(path)
      return info.isFile()?{size:info.size,stamp:info.size+':'+info.mtimeMs,read:()=>readFile(path)}:undefined
    },
  })
  const library=new ArtifactLibrary(dataRoot,safeStorage,libraryOwner,profile=>hermes.client(profile))
  const remoteFiles=id?new RemoteFiles(service,(url,init)=>accounts.session(id).authenticatedFetch(url,init),media,ownerRoot):undefined
  const opened=new OpenedFiles(remoteFiles)
  const transfers=new Transfers()
  const placePictures=new PlacePictures(mapPicture(app.isPackaged),windowsApp?mapTiles(app.getVersion()):undefined)
  const followed=new Set<keyof Ops>(['remotePreview','artifactPreview','tilePreview','fileExport','linkedChat'])
  files.opened=opened
  const documents=new DocumentPreviews({temp:()=>app.getPath('temp'),opened,
    firstPage:windowsApp?path=>windowsDocumentPage(path,drawDocument):documentPage,
    quickLook:(path,name)=>{
      const owner=askingWindow()
      if(!mac||!owner||owner.isDestroyed())throw Error('Reopen the file first.')
      owner.previewFile(path,name)
    }})
  const clearDocuments=()=>documents.clear()
  app.on('before-quit',clearDocuments)
  if(remoteFiles)remoteFiles.opened=opened
  // Keep the original All Bots location. Individual approvals are keyed by
  // this gateway and profile generation, never by a synced path.
  function folderSetting(profile:string){
    if(profile==='default')return join(dataRoot,'default-project-folder.json')
    const root=localOwnerRoot(profile)
    if(!root)throw Error('Choose an available Bot.')
    const key=createHash('sha256').update(JSON.stringify([profile,root])).digest('hex')
    return join(dataRoot,'project-folder-'+key+'.json')
  }
  const readDefaultFolder=(profile:string):string=>{
    const file=folderSetting(profile)
    if(!existsSync(file))return ''
    const value=JSON.parse(readFileSync(file,'utf8'))
    if(typeof value!=='string'||!folderHint(value))throw Error('Choose a default project folder again.')
    return value
  }
  async function checkDefaultFolder(profile:string,path:string){
    if(!path)return ''
    if(remoteFiles){
      const browse=new RemoteFolders(remoteFiles)
      const chosen=await browse.open(profile,undefined,path)
      await browse.list({...chosen,path:'',hidden:false})
      return chosen.root
    }
    if(await realpath(path).catch(()=>'')!==path||!(await stat(path)).isDirectory())
      throw Error('The default project folder changed. Choose it again in Typing & shortcuts.')
    return path
  }
  const foundFolders=new FoundFolders({
    profiles:()=>[...hermes.profiles.rows.keys()],
    tree:profile=>hermes.rpc(profile,'projects.tree',{preview_limit:3}),
    config:profile=>service({profile,path:'/api/config',includeDefaultProfile:true}),
    mainFolder:profile=>hermes.mainChatFolder(profile),
    knownMainFolder:profile=>string(record(hermes.profiles.rows.get(profile)?.canonical_session).cwd)||undefined,
  })
  if(!claw)hermes.foundFolder=(profile,path)=>foundFolders.check(profile,path)
  if(!claw)hermes.defaultFolder=async profile=>{
    const owner=localOwnerRoot(profile)
    const path=readDefaultFolder(profile)||(profile!=='default'?readDefaultFolder('default'):'')
    if(!path)return ''
    if(!owner)throw Error('Choose an available Bot.')
    const checked=await checkDefaultFolder(profile,path)
    if(owner!==localOwnerRoot(profile))throw Error('This Bot changed. Choose its working folder again.')
    return checked
  }
  const remoteFolders=remoteFiles?new RemoteFolders(remoteFiles):undefined
  const projectFolders=remoteFiles&&!claw?new RemoteProjectFolders(remoteFiles):undefined
  files.gatewayDirectory=path=>!!projectFolders?.isChosen(path)
  const favoriteGatewayId = id || localFavoriteGateway(dataRoot, alertScope(id))
  // The local gateway's public ID is empty. Bind persisted links to the
  // current Hermes home so changing HERMES_HOME cannot redirect a message.
  const localSource = 'local:' + alertScope('')
  const linkFile = new SealedFile<import('../src/shared/linkedBots').LinkedSource[]>(dataRoot, safeStorage, 'linked-bots-' + alertScope(id))
  const linkedClient = (source: string, notify: (event: DesktopEvent) => void, onlooker = false): LinkedClient =>
    conversationClient(sourceBroker, alertScope(source), source, (source, check) => {
      if (source) accounts.name(source) // Validate the saved account before deriving a path.
      const path = source ? join(root, 'gateways', source) : root
      const appearance = accounts.isOpenClaw(source) ? new OpenClawProfiles(path, safeStorage) : undefined
      const sourceFiles = new Files(path, !!source, undefined, attachmentLimit.read)
      const deliver = (event: DesktopEvent) => { try { check(); notify(event) } catch { /* Revoked source. */ } }
      const connect = connectionFor(source, check)
      const ownedConnection: typeof clientFor = (...args) => { check(); return connect(...args) }
      const client = appearance ? agentClient(source, deliver, sourceFiles, check, confirmChatModel)
        : new Hermes(sourceFiles, deliver, ownedConnection)
      const fetch: import('./remoteTransport').AuthenticatedFetch = (route, init) => {
        check()
        return accounts.session(source).authenticatedFetch(route, init)
      }
      const linkedHttp = source && client instanceof Hermes ? gatewayHttp(client, fetch) : undefined
      const clientHttp = client instanceof Hermes ? (linkedHttp ?? gatewayHttp(client)) : undefined
      if (linkedHttp && client instanceof Hermes) {
        client.displayHistory.source = linkedHttp
        const here = () => { try { check(); return true } catch { return false } }
        sourceFiles.stageFile = stagedUpload(linkedHttp, gatewayUpload(client, fetch), here)
        sourceFiles.drafts = new DraftUploads({
          stage: sourceFiles.stageFile, home: () => source,
          // Closing the chat ends its access before its copies are deleted. They are this window's own folders.
          // A read-only gateway changes nothing, so there they wait.
          release: releaseStaged(gatewayHttp(client, (route, init) => accounts.session(source).authenticatedFetch(route, init)), () => !gatewayLocked(source)),
          read: file => sourceFiles.bytesFor({ id: file.id, name: file.name, bytes: file.bytes } as import('../src/shared/types').Attachment),
          changed: (file, upload) => deliver({ kind: 'draftUpload', file, ...upload }),
        })
      }
      const remote = linkedHttp && client instanceof Hermes
        ? new RemoteFiles(linkedHttp, fetch, media, profile => {
            const bot = client.profiles.rows.get(profile)
            if (bot) return JSON.stringify([source, profile, bot.path])
          }) : undefined
      if (remote) sourceFiles.trackRemote = remote.track.bind(remote)
      if (linkedHttp && client instanceof Hermes)
        client.outputs = new ToolOutputs(linkedHttp, profile => client.profiles.rows.has(profile) ? JSON.stringify([source, profile]) : undefined)
      const bytesOf = async (profile: string, sid: string, file: import('../src/shared/types').Attachment) => {
        if (file.url && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(file.url)) {
          const bytes = Buffer.from(file.url.split(',')[1], 'base64')
          sourceFiles.checkSize(bytes.length)
          return bytes
        }
        if (file.path && file.id.startsWith('path:')) {
          if (remote) return remote.bytes(remote.check({profile,sid,path:file.path}), sourceFiles.maxBytes())
          if (!source) {
            const path = await sourceFiles.validate(file.path)
            sourceFiles.checkSize((await stat(path)).size)
            return readFile(path)
          }
        }
        return sourceFiles.bytesFor(file)
      }
      if (client instanceof Hermes) client.onlooker = onlooker
      return {
        hermes: client instanceof Hermes,
        ...(accounts.isHQ(source) ? { harness: 'hq' as const } : {}),
        http: clientHttp,
        readMark: client instanceof Hermes ? async (profile, sid, through, current) => {
          const enabled = () => ownerSessionSync.get(alertScope(source)) === true
          if (!enabled()) throw Error(uiText('Read sync is not enabled for this source.', interfaceLanguage(app.getPreferredSystemLanguages())))
          return gatewayReadMark(clientHttp!,
            {profile, sid, intent: {unread: false, through}}, () => client.mainSession(profile, true),
            () => { check(); return enabled() && current() })
        } : undefined,
        roster: async () => {
          const bots = await client.roster({})
          return appearance ? appearance.apply(bots) : bots
        },
        waiting: client instanceof Hermes ? () => client.waiting.read() : client instanceof HQChat ? () => client.waiting() : undefined,
        mainSession: async bot => client instanceof Hermes ? client.mainSession(bot.id, true) : bot.session,
        open: input => client.open(input, true),
        sessions: async (profile, cursor, check) => {
          if (!(client instanceof Hermes)) return client.sessions({ profile, cursor, scope: 'stored' }, true)
          // Keep excluded parents until the linked directory has reconciled
          // aliases across pages. Only stored history has a cursor.
          const stored = await client.sessions({ profile, cursor, scope: 'stored' })
          check?.()
          if (stored.next_cursor) return stored
          const live = await client.sessions({ profile, scope: 'live' }).catch(() => undefined)
          return live ? { ...stored, sessions: [...stored.sessions, ...live.sessions] } : stored
        },
        answer: input => client.answer(input),
        ...(client instanceof Hermes ? { replyRetry: (profile: string, sid: string, run: string) => client.replyRetry({profile,sid,run}) } : {}),
        stop: (profile, sid, generation) => client.rpc(profile, 'session.interrupt', {session_id: sid, execution_generation: generation}),
        model: input => client.modelChange(input),
        effort: input => client.sessionChange(input),
        controls: input => client.modelControls(input),
        start: input => client.startChat(input),
        rename: input => client.rename(input),
        models: async (profile, sid) => client.rpc(profile, 'model.options', { session_id: sid, picker_usage: false, include_unconfigured: false }),
        react: async (profile, params) => client.rpc(profile, 'message.react', params),
        commandList: async (profile, sid) => client instanceof Hermes
          ? { hermes: await client.rpc(profile, 'commands.catalog', { session_id: sid }) as import('../src/shared/hermesCommands').CommandCatalog }
          : { claw: await client.commands({ profile, sid }) },
        ...(client instanceof Hermes ? { command: (input: Ops['chatCommand'][0]) => client.commands.run(input),
          rewind: (input: Ops['sessionAction'][0]) => client.sessionAction(input), compress: (input: Ops['sessionChange'][0]) => client.sessionChange(input) } : {}),
        adopt: async ids => Promise.all(ids.map(async ticket => {
          // The person dropped or pasted these into this window. Copy them to the linked draft's own store.
          const { file } = files.grant(ticket)
          if (!file.path || file.mime === 'inode/directory') throw Error('Choose a file to attach.')
          return sourceFiles.grant((await sourceFiles.choose(file.path)).id).file
        })),
        ahead: (profile, attached) => sourceFiles.drafts?.sync(attached.filter(file => sourceFiles.canTravelAhead(file.id))
          .map(file => ({ id: file.id, profile, name: file.name, bytes: file.bytes, fingerprint: sourceFiles.grant(file.id).fingerprint })), []),
        aheadLocked: locked => locked ? sourceFiles.drafts?.lock() : sourceFiles.drafts?.online(true),
        ...(client instanceof Hermes ? {
          protectedInput: mac && nativeMacAccess() ? input => readProtected(client,source,input,true) : undefined,
          queue: (profile,operation,params) => client.rpc(profile,({
            cancel:'prompt.cancel',steer:'prompt.steer_queued',replace:'prompt.replace_queued',resume:'prompt.resume_queue',
          } as const)[operation],params),
        } : {
          side: input => client.side(input),
          supportsSide: () => client.supportsSide(),
        }),
        transcribe: client instanceof Hermes ? (profile, data) =>
          gatewayTranscript(clientHttp!, profile, data, 'audio/wav') : undefined,
        memo: (data, metadata) => sourceFiles.temporaryMemo(data, metadata),
        pick: async remaining => {
          const result = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] })
          if (result.canceled) return []
          check()
          if (result.filePaths.length > remaining) throw Error('Choose up to ' + remaining + ' more files.')
          const picked = []
          for (const path of result.filePaths) {
            const attachment = await sourceFiles.choose(path)
            if (attachment.mime === 'inode/directory') throw Error('Choose a file to attach.')
            picked.push(sourceFiles.grant(attachment.id).file)
          }
          return picked
        },
        save: async (profile, sid, file, check) => {
          await exportFile(file.name, async () => {
            check()
            const bytes = await bytesOf(profile, sid, file)
            check()
            return bytes
          })
        },
        view: async (profile, sid, file, check) => {
          const read = async () => {
            check()
            const bytes = await bytesOf(profile, sid, file)
            check()
            return bytes
          }
          const preview = await previewBytes(file.name, await read())
          check()
          return opened.linked(preview, read)
        },
        history: input => client.history(input),
        ...(client instanceof Hermes ? {
          output: input => client.outputs.read(input),
          openApproval: url => shell.openExternal(url),
        } : {}),
        send: (input, assigned, upload) => client.send(input, assigned, {
          ...upload, commit: () => { check(); upload.commit() },
        }),
        close: () => {
          sourceFiles.drafts?.close()
          client.close()
          if (source && !windows.has(source) && !directory.has(source) && !background.refreshing(source)) releaseGateway(source)
        },
      }
    })
  const linked: LinkedChats = new LinkedChats(id,
    {
      read: () => readLinkedBots(linkFile.read()).map(s => s.id === localSource ? { ...s, id: '' } : s),
      save: rows => linkFile.save(rows.map(s => s.id ? s : { ...s, id: localSource })),
    },
    // The link picker needs identities only. Keep activity and pending
    // request identifiers in the separate All Gateways directory.
    async (refresh, source) => (await gatewayDirectory(refresh, source)).map(section => ({
      ...section,
      bots: section.bots.map(({profile, name, face}) => ({profile, name, face, unread: 0, working: false})),
    })),
    linkedClient,
    gatewayLocked,
    (token, view) => emit({ kind: 'linkedChat', token, view }),
    sidebarReads,
    token => viewing?.release(token) ?? Promise.resolve(),
  )
  // Requests on the other gateways, for the Approvals card. Only while All Gateways Together is on.
  const sharedWith = (other: string): boolean => desktopApp && other !== id && gatewayTabs.sharing(id) &&
    gatewayTabs.request(id, {}).gateways.some(g => g.id === other)
  const otherRequests: GatewayRequests = new GatewayRequests({
    shares: sharedWith,
    locked: gatewayLocked,
    readOnly: () => readOnly || deviceReadOnly,
    gateways: async () => {
      if (!desktopApp || !gatewayTabs.sharing(id)) return []
      const sections = await gatewayDirectory(false)
      return gatewayTabs.request(id, {}).gateways.filter(g => g.id !== id).map(({ id: other, name }) => {
        const section = sections.find(s => s.id === other)
        return {
          id: other, name, openClaw: section?.engine === 'openclaw' && section.harness !== 'hq',
          ...(section?.harness === 'hq' && { hq: true }),
          online: section?.state === 'online' && !section.sleeping,
          waiting: (section?.bots ?? []).flatMap(b => b.attention ? [{ profile: b.profile, sid: b.attention }] : []),
        }
      })
    },
    create: (source, notify) => linkedClient(source, notify, true),
    changed: () => emit({ kind: 'gatewayRequests' }),
  })
  const linkedProfiles = new LinkedProfiles(target => linked.includes(target), gatewayLocked,
    source => sourceBroker.conversation(source, (source, check): ProfileSource => {
      if (source) accounts.name(source)
      const path = source ? join(root, 'gateways', source) : root
      const files = new Files(path, !!source, undefined, attachmentLimit.read)
      const release = () => {
        if (source && !windows.has(source) && !directory.has(source) && !background.refreshing(source)) releaseGateway(source)
      }
      if (accounts.isOpenClaw(source)) {
        const appearance = new OpenClawProfiles(path, safeStorage)
        const client = agentClient(source, () => {}, files, check)
        return {
          engine: 'openclaw',
          roster: async () => appearance.apply(await client.roster({})),
          rpc: (profile, method, params) => { check(); return client.rpc(profile, method, params) },
          wire: profile => client.tools(profile),
          managed: () => !!client.catalogs?.identity,
          edit: ({ profile, changes }) => { check(); return appearance.save(profile, changes, () => client.updateIdentity(
            profile, changes, () => !gatewayLocked(source), async () => { if (!accounts.isHQ(source)) await approveDevice('gatewayEdit') })) },
          close: () => { client.close(); release() },
        }
      }
      const connect = connectionFor(source, check)
      const client = new Hermes(files, () => {}, (...args) => { check(); return connect(...args) })
      return {
        engine: 'hermes',
        roster: () => client.roster({}),
        rpc: (profile, method, params) => { check(); return client.rpc(profile, method, params) },
        edit: q => { check(); return client.profiles.edit(q) },
        configure: q => { check(); return client.profiles.configure(q) },
        close: () => { client.close(); release() },
      }
    }),
    (target, bot) => {
      linked.remember(target, bot)
      emit({ kind: 'linkedBotsChanged' })
      const owner = windows.get(target.id)
      owner?.hermes.invalidateProfiles(target.profile)
      owner?.emit({ kind: 'rosterChanged' })
    })
  const folders = new Folders(profile => hermes.profiles.rows.get(profile)?.path ? localOwnerRoot(profile) : undefined)
  const approveRemoteFolder = async (profile: string, path: string) => {
    const owner = win
    if (!owner || owner.isDestroyed()) return false
    const clean = (v: string) => v.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, 512)
    const response = await dialog.showMessageBox(owner, {
      type: 'question', buttons: [say('Cancel'), say('Open folder')], defaultId: 0, cancelId: 0, noLink: true,
      message: say('Open this folder on %@ for @%@?', clean(accounts.name(id)), clean(profile)),
      detail: clean(path) + '\n\n' + say('Allow browsing this gateway folder in this window.'),
    })
    return response.response === 1 && !owner.isDestroyed() && win === owner
  }
  const favoriteFolders = new FavoriteFolders(folders, remoteFolders, localOwnerRoot,
    async (profile, hint) => {
      const result = await dialog.showOpenDialog(win!, {
        title: say('Choose a Favorites folder for @%@', profile),
        buttonLabel: say('Allow access'), properties: ['openDirectory'],
        defaultPath: absoluteFolder(hint) ? hint : undefined,
      })
      return result.canceled ? undefined : result.filePaths[0]
    },
    approveRemoteFolder)
  if(remoteFiles)files.trackRemote=remoteFiles.track.bind(remoteFiles)
  const references=new ComposerReferences(files, remoteFolders??folders,
    profile=>{
      const owner=!claw && localOwnerRoot(profile)
      return owner?JSON.stringify([identityFor(id),owner]):undefined
    },
    (profile,sid)=>{
      if(!hermes.hasChat(profile,sid))throw Error('Open the original conversation first.')
      return hermes.chatDirectory(profile,sid)
    },
    async (profile,sid,word)=>{
      const client=hermes.client(profile)
      const result=await client.request<import('../vendor/hermes/gateway-contract.generated').CompletionItemsResult>(
        'complete.path',{session_id:sid,word},5000)
      if(client!==hermes.client(profile))throw Error('The gateway changed. Choose the reference again.')
      return result
    },remoteFiles)
  files.references=references
  hermes.outputs=new ToolOutputs(service,ownerRoot)
  hermes.shots=new ScreenShots(service,captureDownload(hermes,id?(route,init)=>accounts.session(id).authenticatedFetch(route,init):undefined),
    profile=>hermes.profiles.rows.has(profile)?ownerRoot(profile)??JSON.stringify(['local',profile,generation(profile)]):undefined)
  const voiceHost=id?()=>{
    const session=accounts.session(id)
    return {base:accounts.base(id),authenticatedFetch:session.authenticatedFetch,access:session.access,ssh:session.ssh?.socket}
  }:undefined
  const sockets=pluginSocket(hermes,voiceHost)
  const phoneIdentity=identityFor(id)
  const visibleAgents = new Set<string>()
  function sessionOwner(): ReadOwner<SidebarBatch> | undefined {
    if (sleeping(id) || !win || win.isDestroyed() || summary.state !== 'online' || identityFor(id) !== phoneIdentity) return
    // Presence can narrow the roster, never grant access. Bind each lease to
    // this live transport, account, profile homes and current read permission.
    const grants = new Map<string, unknown>()
    const mains = new Map<string, string | undefined>()
    const connection = hermes.connectionId('default')
    for (const { profile } of summary.bots) {
      if (claw) {
        if (!visibleAgents.has(profile) || !claw.hasProfile(profile)) continue
        const wire = claw.tools(profile)
        if (wire.valid() && wire.supports('sessions.list') && wire.allows('read', 'sessions.list'))
          grants.set(profile, [wire.epoch, wire.session])
      } else {
        const row = hermes.profiles.rows.get(profile)
        if (!row || !connection) continue
        const bot = toBot(row)
        if (bot.hidden || bot.members) continue
        grants.set(profile, [localOwnerRoot(profile), bot.session])
        mains.set(profile, bot.session)
      }
    }
    return {
      id, incarnation: JSON.stringify([sourceGeneration, connection, readOnly, deviceReadOnly, [...grants]]),
      permits: profile => grants.has(profile),
      read: async current => {
        const batch = await (claw ? claw.sidebar(current) : hermesSidebar(service, current, p => mains.get(p)))
        if (!current()) throw Error('This gateway changed. Refresh and try again.')
        // Attention can rank a verified chat, never introduce one.
        for (const { profile, attention } of summary.bots) {
          if (!attention) continue
          const chat = batch.rows.get(profile)?.find(row => row.sid === attention)
          if (chat) chat.attention = true
        }
        return batch
      },
    }
  }
  function sessionsSource(pages:number) {
    const owner = sessionOwner()
    if (!owner || !gatewayTabs.sharing(id)) return
    const bots = summary.bots.filter(bot=>owner.permits(bot.profile))
    return {
      ...owner, bots, writable:!readOnly && !deviceReadOnly, claw:!!claw,
      groups: claw && bots.length ? async () => (await clawSession(new ClawPage(bots[0].profile, claw.tools(bots[0].profile), clawWindow!, () => false),
        { action:'info', profile:bots[0].profile }, row => sessionRow(row, false))).info?.groups : undefined,
      read: (current:()=>boolean) => readGatewaySessions(bots,pages,current,
        profile => claw ? claw.tools(profile).session : toBot(hermes.profiles.rows.get(profile)!).session,
        async (profile,cursor) => {
          if (claw) return claw.sessions({profile,cursor,scope:'stored'},true)
          const stored = await hermes.sessions({profile,cursor,scope:'stored'})
          if (cursor || !current()) return stored
          const live = await hermes.sessions({profile,scope:'live'}).catch(()=>undefined)
          return live ? {...stored,sessions:[...stored.sessions,...live.sessions]} : stored
        }),
    }
  }
  const gatewaySessions: GatewaySessions = new GatewaySessions(
    (source,pages)=>windows.get(source)?.sessionsSource(pages), sourceBroker.budget)
  function sessionsChanged() {
    if (gatewayTabs.sharing(id)) for (const [other,context] of windows)
      if (gatewayTabs.sharing(other)) context.emit({kind:'gatewayRosterChanged'})
  }
  const macNative = mac && !claw ? nativeMacAccess() : undefined
  let readingProtected = false
  async function readProtected(client: Hermes, source: string, q: Ops['answer'][0], linked: boolean) {
    const parent = win
    const native = linked ? nativeMacAccess() : macNative
    if (!native || !parent || parent.isDestroyed() || !parent.isFocused() || readingProtected || !/^[A-Za-z0-9_.-]{1,128}$/.test(q.profile))
      throw Error(linked ? 'Reopen the request in its original window.' : 'Reopen the vault request in its original window.')
    const prompt = client.protectedPrompt(q,linked)
    const gateway = source ? new URL(accounts.base(source)).host : 'Local Hermes'
    const handle = parent.getNativeWindowHandle()
    const windowHandle = Buffer.isBuffer(handle) && handle.length >= 8 ? handle.readBigUInt64LE(0).toString(16) : undefined
    readingProtected = true
    try {
      const result = await native({ action:'protectedPrompt', ...prompt, gateway, profile:q.profile, ...(windowHandle ? { windowHandle } : {}) })
      if (result.status === 'cancelled') return
      if (win !== parent || prompt.expires <= Date.now()) throw Error('Reopen the original request.')
      client.protectedPrompt(q,linked)
      const { identifier, value } = result
      if (result.status !== 'done' || typeof value !== 'string' || !value || value.length > 16_384 ||
          [value, identifier].some(field => typeof field === 'string' && /\x1dhermes-hq:|\\u001dhermes-hq:/i.test(field)) ||
          (prompt.field === 'save' && (typeof identifier !== 'string' || !identifier.trim() || identifier.length > 512)) ||
          (prompt.field === 'code' && (!value.trim() || value.length > 256)))
        throw Error('Could not read the response. Check the fields and try again.')
      return prompt.field === 'save' ? JSON.stringify({ identifier, password:value }) :
        prompt.field === 'code' ? value.trim() : value
    } finally { readingProtected = false }
  }
  const canWriteAccount = () => !!win && !win.isDestroyed() && !readOnly && !deviceReadOnly &&
    (!id || phoneIdentity === JSON.stringify([id,accounts.base(id),accounts.identity(id)]))
  const endpointOwner = (profile:string) => {
    const scope = !claw && localOwnerRoot(profile)
    return scope && identityFor(id) === phoneIdentity ? JSON.stringify([phoneIdentity,scope]) : undefined
  }
  const shareOwner = (profile: string) => {
    if (!canWriteAccount() || !shortcutProfiles.includes(profile) ||
        !summary.bots.some(bot => bot.profile === profile)) return
    const owner = localOwnerRoot(profile)
    return owner && JSON.stringify([phoneIdentity, profile, owner])
  }
  const shareChats = async (profile: string) => {
    const owner = shareOwner(profile)
    if (!owner || claw) return []
    const chats = await hermes.shareSessions(profile, [...pinnedChats].flatMap(key => { const [owner, sid] = JSON.parse(key); return owner === profile ? [sid] : [] }))
    if (owner !== shareOwner(profile)) throw Error('Choose the Bot again.')
    return chats
  }
  let pinnedChats: ReadonlySet<string> = new Set()
  const writableEndpointOwner = (profile:string) => canWriteAccount() ? endpointOwner(profile) : undefined
  let accessRevision = 0
  // Keep durable owners independent of connection lifetimes. Refreshing a
  // login closes the old clients, even when the account name is unchanged.
  const syncScope = (profile:string, write=true) => {
    const owner = write ? writableEndpointOwner(profile) : endpointOwner(profile)
    const primary = hermes.connectionId('default')
    const connection = hermes.connectionId(profile)
    if (owner && primary && connection)
      return JSON.stringify([owner,profile,primary,connection,accessRevision])
  }
  const pluginChanges = new Map<string,number>()
  const cardScope = (profile:string) => {
    const scope = syncScope(profile)
    return scope && JSON.stringify([scope,pluginChanges.get(profile)])
  }
  const pluginsChanged = (profile:string) => {
    pluginChanges.set(profile,(pluginChanges.get(profile)??0)+1)
    if (profile === 'default') discoverTasks(true)
  }
  const push = !claw ? pushGateways?.bind({
    gateway:id,scope:alertScope(id),http:service,writable:canWriteAccount,
    generation:profile=>hermes.profiles.rows.has(profile)?generation(profile):undefined,
    warn:detail=>emit({kind:'noticeError',detail}),
    changed:()=>{for(const window of windows.values())window.emit({kind:'macPushChanged'})},
  }) : undefined
  let shortcutProfiles: string[] = []
  const shortcutWindow: ShortcutWindow = {
    name: () => id ? accounts.name(id) : 'Local Hermes',
    scope: createHash('sha256').update(phoneIdentity).digest('hex').slice(0,32),
    generations: () => Object.fromEntries(shortcutProfiles.flatMap(profile =>
      localOwnerRoot(profile) ? [[profile, generation(profile)]] : [])),
    writable: canWriteAccount,
    tasks: () => !claw && taskAccess !== false,
    emit,
    prepare: (path, message, writable) => shares.forShortcut(path, message, { root: dataRoot, files, writable }),
  }
  let away = false, suspended = false, switchedUser = false
  const viewingActive = () => !away && !suspended && !switchedUser &&
    !!win?.isFocused() && win.isVisible() && !win.isMinimized() &&
    powerMonitor.getSystemIdleState(120) === 'active'
  const makeViewing = () => new OwnedViewing(viewingActive, {
    key: 'host', http: service, owner: profile => syncScope(profile, false),
    current: () => !claw && canWriteAccount() && !linked.hasOpen(),
  })
  let viewing = makeViewing()
  const localReminders = reminderStore(hermes.profiles)
  const macTasks = new MacTasks({
    native:macNative,
    owner:profile=>{
      if(claw||readOnly||deviceReadOnly||!win||win.isDestroyed())return
      if(id)return tasksRemote&&hermes.profiles.known(profile)?taskOwner('default'):undefined
      return localOwnerRoot(profile)?localOwnerRoot('default'):undefined
    },
    records:rows=>tasksRemote?tasksRemote.reminders(rows):localReminders(rows),privacy:()=>macPrivacy('reminders')
  })
  const macAccess = new MacAccess({
    account: phoneIdentity, alarms: mac ? macAlarms : undefined,
    file: macFile(dataRoot, phoneIdentity, safeStorage),
    native: macNative, http: service, privacy: macPrivacy,
    writable: () => !!win && !win.isDestroyed() && !claw && !readOnly && !deviceReadOnly &&
      hermes.profiles.rows.has('default') && (!id || phoneIdentity === JSON.stringify([id,accounts.base(id),accounts.identity(id)])),
    visible: () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() &&
      !away && !suspended && !switchedUser && ['active','idle'].includes(powerMonitor.getSystemIdleState(1)),
    approve: () => approveDevice('deviceAccess'),
    updated: (draft) => {
      emit({kind:'macAccessChanged',draft:draft&&{id:draft.id,kind:draft.kind,profile:draft.profile,to:draft.to,body:draft.body.slice(0,2000)}})
      utilities.send({kind:'macAccessChanged'})
    },
  })
  const phone = new Phone(
    phoneFile(dataRoot, phoneIdentity, safeStorage),
    profile => !claw && (!id || phoneIdentity === identityFor(id)) ? localOwnerRoot(profile) : undefined,
    () => approveDevice('phone'),
    () => shell.openExternal('https://portal.samplehost.invalid/'),
    () => !claw && canWriteAccount(),
    undefined,
    ({profile,sid,id:call,question}) => emit({kind:'callAsked',profile,sid,call,
      ...(question ? {question:{id:question.id,text:question.question}} : {})}),
  )
  hermes.phoneReady = profile => phone.ready(profile)
  phone.live = active => active ? stayAwake.hold('phone:'+id, 'app') : stayAwake.release('phone:'+id)
  function confirmPhoneClose(quit = false) {
    if (!win || win.isDestroyed() || !phone.leavingCall()) return true
    // Quitting from the icon near the clock must not ask behind a hidden window.
    if (windowsApp && !win.isVisible()) win.show()
    return dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: say(quit ? 'Quit while a phone call may be active?' : 'Stop checking this phone call?'),
      detail: say('The call may continue and incur charges. Keep this window open to supervise or end the call.'),
      buttons: [say('Keep open'), say(quit ? 'Quit anyway' : 'Close anyway')],
      defaultId: 0, cancelId: 0, noLink: true,
    }) === 1
  }
  // Quit asks here first. Nothing is shut down until every window agrees.
  function confirmQuit() {
    if (!win || win.isDestroyed()) return true
    return !changingHandle && utilities.canClose(win) && confirmPhoneClose(true) && confirmReleaseTools(true)
  }
  const liveVoice=new LiveVoice(service,localOwnerRoot,emit)
  const words=new LiveWords(localOwnerRoot,openRecognizer(hermes,app.isPackaged,voiceHost,windowsSpeech?.open))
  const groupControls=new RoomControls(hermes)
  const appGroups=new AppGroups(hermes,dataRoot,safeStorage,profile=>{
    const row=hermes.profiles.rows.get(profile)
    return row&&(ownerRoot(profile)??JSON.stringify(['local',process.env.HERMES_HOME||homedir(),profile,generation(profile)]))
  },()=>!readOnly&&!deviceReadOnly,()=>emit({kind:'refresh',profile:'default',rooms:true}))
  const shells:Shells=new Shells(dataRoot,safeStorage,service,sockets,emit,{
    owner:id?JSON.stringify([id,accounts.base(id),accounts.identity(id)]):
      JSON.stringify(['local',process.env.HERMES_HOME||homedir()]),
    ...terminalAccess(()=>win,()=>id?accounts.name(id):'Local Hermes',()=>readOnly||deviceReadOnly)
  },claw?undefined:shellMachines({
    self:id,root,accounts,cipher:safeStorage,hermes,identity:identityFor,
    blocked:other=>sleeping(other)||gatewayLocked(other),
    open:(other):ShellConsent|undefined=>windows.get(other)?.shells.consent,
    confirm:other=>terminalAccess(()=>win,()=>accounts.name(other),()=>gatewayLocked(other)).confirm('allow'),
    release:other=>{if(!windows.has(other)&&!directory.has(other)&&!background.refreshing(other))releaseGateway(other)},
    changed:shellMachinesChanged,
  }))
  const boardEvents=new BoardEvents(sockets,board=>emit({kind:'boardChanged',board}))
  const watcher=new WatchBrowser(service,sockets,emit,()=>readOnly||deviceReadOnly,localOwnerRoot,()=>!!id&&isHermesCloud(accounts.base(id)))
  const browserActivity=new BrowserActivity(sockets,()=>watcher.route(),rows=>emit({kind:'browserActivity',rows}))
  resumeBrowsers=()=>browserActivity.resume()
  const followingWindows=new WeakSet<Electron.WebContents>()
  function followWindow(web:Electron.WebContents){
    if(followingWindows.has(web))return
    followingWindows.add(web)
    // The window itself is still closing. Tell the others once it is gone.
    web.once('destroyed',()=>setImmediate(()=>browserActivity.watch(false,web)))
  }
  const suggestions=new Suggestions(dataRoot,safeStorage,ownerRoot,service,cardScope)
  const cards = new CardCapabilities(service, writableEndpointOwner, cardScope)
  const managePlugin = pluginManager(hermes, endpointOwner,
    new SealedFile<import('./plugins').PluginOutcomes>(dataRoot, safeStorage, 'plugin-outcomes-' + alertScope(id)))
  const recovery = new Recovery(dataRoot, safeStorage, ownerRoot,files,(id,profile)=>emit({kind:'sendSaved',id,profile}))
  const delivery=new Delivery(recovery,hermes,appGroups)
  const outbox=new Outbox(dataRoot,safeStorage,ownerRoot,files,()=>new Set(recovery.list().map(r=>r.id)))
  const memoTakes=new MemoTakes(dataRoot,safeStorage,()=>alertScope(id))
  const continuity = new Continuity(dataRoot, safeStorage, files, ownerRoot, () => identityFor(id))
  const offline = new OfflinePages(dataRoot, safeStorage, () => identityFor(id), () => summary.state === 'online')
  const pages=new BrowserHistory(dataRoot,safeStorage,localOwnerRoot)
  const tileRoot=(profile:string)=>!id&&hermes.profiles.rows.has(profile)?
    managedTileRoot(dataRoot,JSON.stringify([profile,ownerRoot(profile)??process.env.HERMES_HOME??homedir(),generation(profile)])):undefined
  const extensions = extensionOperations(hermes,tileRoot)
  const tileWork=new TileWork(()=>hermes.client('default'))
  const ownTiles=claw instanceof HQChat?hqTiles({tiles:()=>hqBots.tiles,bots:()=>claw.botIDs(),files,window:()=>win,
    ask:(profile,method,params)=>claw.tools(profile).request(method,params)}):undefined
  const imports=new HQImport(dataRoot,safeStorage,()=>id?accounts.nativeAccount(id):undefined,
    ()=>new Map([...hermes.profiles.rows.keys()].flatMap(profile=>{
      const key=ownerRoot(profile)
      return key?[[profile,key] as const]:[]
    })),async()=>{
      if(!win||win.isDestroyed())return
      const result=await dialog.showOpenDialog(win,{title:say('Choose HQ Application Support'),properties:['openDirectory']})
      return result.canceled?undefined:result.filePaths[0]
    },files)
  const desktopPrefs = new DesktopPreferences(dataRoot,safeStorage,remoteRequest ??
    preferencePath(process.env.HERMES_HOME || join(homedir(),'.hermes')))
  const synced=new PreferenceSync(dataRoot,safeStorage,()=>ownerRoot('default'),()=>hermes.client('default'),()=>syncScope('default'))
  const instructions=new InstructionJournal(dataRoot,safeStorage,profile=>{
    const row=hermes.profiles.rows.get(profile)
    return row&&(ownerRoot(profile)??JSON.stringify(['local',process.env.HERMES_HOME||homedir(),profile,generation(profile)]))
  })
  const answers=new AnswerBook(dataRoot,safeStorage,localOwnerRoot,chat)
  const faces=new AlertFaces(url=>nativeImage.createFromDataURL(url))
  const alertLook={face:(profile:string)=>faces.get(profile),scope:alertScope(id),rank:alertAccess?.rank,
    donate:(notice:import('../src/shared/notifications').Notice)=>donations.donate(notice,alertScope(id),
      summary.bots.find(b=>b.profile===notice.profile)?.name||notice.title,generation(notice.profile),faces.get(notice.profile))}
  const alerts=new DesktopAlerts(()=>show(),emit,!!claw,
    notificationRoutes?.bind({gateway:id,scope:alertScope(id),generation}),alertLook)
  let pendingAlert:RestoredAlert|string|undefined
  function deliverAlert(){
    if(!pendingAlert || !navigation.ready || summary.state!=='online')return
    if(typeof pendingAlert==='string'){
      const opened=quitReminders?.for(id).resolve(pendingAlert)
      if(!opened?.ready)return
      pendingAlert=undefined
      if(opened.task)emit({kind:'navigate',action:'task',profile:'default',task:opened.task})
      else action('desk.go.tasks')
      return
    }
    const {profile,sid,task,item,generation:revision}=pendingAlert
    const target=noticeAction(pendingAlert)??'chat'
    pendingAlert=undefined
    if(generation(profile)!==revision || !(ownTasks&&task) && !summary.bots.some(b=>b.profile===profile))return
    emit({kind:'navigate',action:target,profile,sid,task,...(item?{item}:{})})
  }
  let warned = false
  const warnRecovery = () => {
    if (!warned) emit({ kind: 'recoveryUnavailable' })
    warned = true
  }
  const screens = new Screens((packet) => {
    if(utilities.route('screen','hq:screen',packet))return
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('hq:screen', packet)
  },id?()=>({base:accounts.base(id),access:accounts.session(id).access,ssh:accounts.session(id).ssh?.socket}):undefined)
  const terminal = new HermesTerminal(
    hermes.profiles,
    (packet) => {
      utilities.settings('hq:terminal', packet)
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send('hq:terminal', packet)
    },
    (profile, sid) => hermes.hasChat(profile, sid),
  )
  const show = () => {
    if (!win) return createWindow()
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  const localAgent = agentOperations(hermes.profiles)
  const messaging=id?remoteMessaging(service,endpointOwner):{}
  const serviceBytes = id && !claw ? gatewayBytes(hermes, remoteRequest) : undefined
  const serviceUpload = id && !claw ? gatewayUpload(hermes, remoteRequest) : undefined
  if (serviceUpload) {
    // Read-only also covers the copies of files that wait in a draft.
    const here = () => !!windows.get(id) && !readOnly && !deviceReadOnly
    files.stageFile = stagedUpload(service, serviceUpload, here)
    files.drafts = new DraftUploads({
      stage: files.stageFile, release: releaseStaged(service, here), home: ownerRoot,
      read: file => files.bytesFor({ id: file.id, name: file.name, bytes: file.bytes } as import('../src/shared/types').Attachment),
      changed: (file, upload) => emit({ kind: 'draftUpload', file, ...upload }),
      file: new SealedFile(dataRoot, safeStorage, 'draft-uploads'),
    })
  }
  /** Every attached file starts its way to the gateway, and nothing stays there that no draft or message refers to. */
  function syncDraftUploads() {
    if (!files.drafts || summary.state !== 'online' || readOnly || deviceReadOnly) return
    try {
      const drafts = continuity.draftFiles()
      files.drafts.sync(drafts.filter(file => file.here && !file.profile.startsWith('room:') && files.canTravelAhead(file.id)),
        [...drafts.map(file => file.id), ...outbox.fileIds(), ...recovery.fileIds()])
    } catch { /* Secure storage is locked. The files travel with their message. */ }
  }
  const combinedTasks = combinedReads.view(() =>
    desktopApp && (!claw || ownTasks) && win && !win.isDestroyed() && phoneIdentity === identityFor(id) ? taskSources() : [])
  const taskWindowIncarnation = randomUUID()
  function taskSource(name: string): TaskSource {
    const scope = () => ownTasks ? taskOwner('default') : syncScope('default', false)
    const lease = scope()
    const incarnation = JSON.stringify([taskWindowIncarnation, lease])
    const current = () => !!lease && windows.get(id)?.hermes === hermes && summary.state === 'online' &&
      scope() === lease
    return { id, name, incarnation, current,
      read: async () => {
        if (!current()) throw Error('unavailable')
        const list = await (tasksRemote ? tasksRemote.readSnapshot() : localAgent.tasks({ profile: 'default' }))
        if (!current()) throw Error('unavailable')
        return list
      },
      open: async task => {
        if (!current()) throw Error('unavailable')
        show()
        combinedTaskDestination = { id: task, valid: current }
        deliverSelection()
      },
    }
  }
  let taskAccess: boolean | undefined
  let taskProbe: string | undefined
  const taskOwner = (profile: string) => {
    if (claw instanceof HQChat) return (profile === 'default' || claw.hasProfile(profile)) && identityFor(id) === phoneIdentity && win && !win.isDestroyed()
      ? JSON.stringify(['hq-tasks', phoneIdentity, profile, accessRevision]) : undefined
    const owner = endpointOwner(profile)
    return owner && win && !win.isDestroyed()
      ? JSON.stringify([owner, hermes.connectionId('default'), accessRevision]) : undefined
  }
  const tasksAvailable = (available: boolean) => {
    if (taskAccess === available) return
    if (!available) void forgetTaskList().catch(() => {})
    taskAccess = available
    emit({ kind: 'remoteTasks', available })
    if (available) deliverSelection()
    else combinedTaskDestination = undefined
  }
  const ownTasks = claw instanceof HQChat ? hqTasks(claw, taskOwner, tasksAvailable) : undefined
  const tasksRemote = ownTasks ?? (id && !claw ? remoteTasks(service, hermes.profiles, taskOwner, serviceBytes, tasksAvailable) : undefined)
  const taskScope = (write: boolean) => !claw && taskAccess !== false && (!write || canWriteAccount())
    ? (tasksRemote ? taskOwner('default') : localOwnerRoot('default')) : undefined
  function discoverTasks(force = false) {
    const scope = taskOwner('default')
    if (!tasksRemote || !scope || (!force && taskProbe === scope)) return
    taskProbe = scope
    void tasksRemote.probe()
  }
  const { reconnect, forgetTaskList, ...taskOps } = taskOutbox(tasksRemote?.ops ?? localAgent,
    () => (ownTasks ? taskOwner('default') : endpointOwner('default')) || undefined, canWriteAccount,
    // The list of Bots that run here is always at hand, so no copy of it is kept.
    tasksRemote && !ownTasks ? { root: dataRoot, cipher: safeStorage } : undefined, () => taskAccess !== false)
  if (tasksRemote) resumeTasks = () => {
    discoverTasks(true)
    void reconnect().then(list => {
      if (list) emit({ kind: 'refresh', profile: 'default', tasks: true })
    }).catch(() => { /* Tasks reports unavailable storage on the next read. */ })
  }
  const kanbanRemote =
    id && !claw && serviceBytes && serviceUpload
      ? remoteKanban(service, serviceBytes, serviceUpload, hermes.profiles, localOwnerRoot, () => canWriteAccount())
      : undefined
  const zeroUsage = { sessions: 0, calls: 0, input: 0, output: 0, cached: 0, reasoning: 0, estimate: 0, actual: 0 }
  const remoteUsageOp: ((q: Ops['agentUsage'][0]) => Promise<Ops['agentUsage'][1]>) | undefined =
    id && !claw
      ? async (q) => {
          if (!hermes.profiles.known(q.profile)) throw Error('Choose an existing Bot.')
          const owner = localOwnerRoot(q.profile)
          if (!owner) throw Error('Reconnect to this gateway to read usage.')
          const data = await maintenance.usage(
            service,
            q.days,
            [q.profile],
            () => localOwnerRoot(q.profile) === owner,
          )
          return {
            days: data.days,
            total: {
              ...zeroUsage,
              sessions: data.sessions ?? 0,
              input: data.input ?? 0,
              output: data.output ?? 0,
              cached: data.cacheRead ?? 0,
              estimate: data.cost ?? 0,
            },
            daily: data.daily.map((d) => ({
              ...zeroUsage,
              day: d.day,
              sessions: d.sessions ?? 0,
              input: d.input,
              output: d.output,
              estimate: d.cost ?? 0,
            })),
            models: data.models.map((m) => ({
              ...zeroUsage,
              name: m.name,
              sessions: m.sessions ?? 0,
              estimate: m.cost ?? 0,
            })),
            tasks: [],
            skills: data.skills.map((s) => ({ name: s.name, count: s.uses })),
            tools: [],
          }
        }
      : undefined
  const configRemote = id && !claw ? gatewayConfig(service, localOwnerRoot, profile => watcher.changing(profile)) : undefined
  const remoteUnlocked = new Set<string>([
    ...Object.keys(configRemote ?? {}),
    ...Object.keys(tasksRemote?.ops ?? {}),
    ...Object.keys(kanbanRemote ?? {}),
    ...(remoteUsageOp ? ['agentUsage'] : []),
  ])
  const agentKeys=id?remoteEnvironment(service,localOwnerRoot):localAgent.agentKeys
  const reveal=new EnvironmentReveal(service,localOwnerRoot,async q=>agentKeys(q),
    ()=>deviceSheet(w=>w===win||utilities.has(w.webContents)))
  const restricted = new Set<string>([
    ...Object.keys(localAgent).filter(
      key=>key!=='agentKeys'&&!Object.hasOwn(messaging,key)&&!remoteUnlocked.has(key),
    ),
    'gatewayInfo',
    'terminalOpen',
    'hermesHelp',
    'folderReveal',
  ])
  // Save and Share sheets belong to the window that asked. Read this before the first await.
  let asking:Electron.WebContents|undefined
  const askingWindow=()=>asking&&BrowserWindow.fromWebContents(asking)||win
  async function exportFile(name:string,read:()=>Promise<Uint8Array>,share=false,png=false,save?:(path:string)=>Promise<void>){
    const owner=askingWindow()
    if(!owner||owner.isDestroyed())throw Error('Reopen the file first.')
    const filename=safeName(name).replace(/^\.+/,'')||'Document'
    if(share){
      if(process.platform!=='darwin')throw Error('Save a copy before sharing it.')
      const data=await read()
      if(owner.isDestroyed())return false
      const dir=await mkdtemp(join(app.getPath('temp'),'hq-share-'))
      const path=join(dir,filename)
      const cleanup=()=>rmSync(dir,{recursive:true,force:true})
      try{
        await writeFile(path,data,{mode:0o600,flag:'wx'})
        new ShareMenu({filePaths:[path]}).popup({window:owner})
        app.once('before-quit',cleanup)
        setTimeout(()=>{
          app.off('before-quit',cleanup)
          void rm(dir,{recursive:true,force:true}).catch(()=>{})
        },30*60*1000).unref()
      }catch(e){cleanup();throw e}
      return true
    }
    const selected=await dialog.showSaveDialog(owner,{defaultPath:join(app.getPath('downloads'),filename),
      ...(png?{filters:[{name:'PNG image',extensions:['png']}]}:{}),properties:['showOverwriteConfirmation','createDirectory']})
    if(selected.canceled||!selected.filePath)return false
    if(save)await save(selected.filePath)
    else await writeFile(selected.filePath,await read(),{mode:0o600})
    return true
  }
  // A repository link names a project folder. Only a folder this Bot has saved may be linked.
  const savedProjectFolder=async({profile,project}:{profile:string;project:string})=>{
    const {projects}=await hermes.rpc(profile,'projects.list',{}) as {projects:import('../vendor/hermes/gateway-contract.generated').ProjectInfo[]}
    if(!projects.some(p=>!p.archived&&projectDirectory(p)===project))
      throw Error('This project folder changed. Review the project before continuing.')
  }
  const ops: { [K in keyof Ops]: (args: Ops[K][0]) => Ops[K][1] | Promise<Ops[K][1]> } = {
    localRoster: () => {
      if (id) return { bots: [] }
      const installation = localInstallation()
      try {
        return { installation, bots: localRoster(hermes.profiles) }
      } catch {
        // An unreadable or uninitialized profile must not hide an installed CLI.
        return { installation, bots: [] }
      }
    },
    ...localAgent,
    ...(tasksRemote?.ops ?? {}),
    ...(!tasksRemote && !claw ? { taskPage: localGoalPage(localAgent.taskPage, gatewayBytes(hermes, remoteRequest),
      profile => hermes.profiles.known(profile), () => taskScope(false)) } : {}),
    ...taskOps,
    ...(kanbanRemote ?? {}),
    ...(remoteUsageOp ? { agentUsage: remoteUsageOp } : {}),
    ...(configRemote ?? {}),
    agentBoard: async q => {
      const read = (kanbanRemote ?? localAgent).agentBoard
      if (q.manage || q.newBoard || q.create) return read(q)
      const board = await offline.page('board', q.profile, JSON.stringify([q.board ?? '', !!q.archived, q.offset ?? 0]), () => read(q))
      return board.savedAt ? { ...board, writable: false } : board
    },
    taskChatIndex: async () => {
      if ((claw || id) && !tasksRemote) return []
      // A sidebar read must never flush the Tasks outbox or open a session.
      const list = await (tasksRemote?.ops ?? localAgent).tasks({ profile: 'default' })
      return [...taskChatIndex(list)]
    },
    taskChat:taskChats({
      owner:profile=>(!claw||ownTasks)&&taskAccess!==false&&canWriteAccount()
        ? (tasksRemote ? taskOwner(profile) : localOwnerRoot(profile)) : undefined,
      list:tasksRemote?.ops.tasks??localAgent.tasks,
      ...(ownTasks && {helper:(bot:string)=>bot}),
      create:(profile,params,verify)=>ownTasks?ownTasks.createChat(profile,params,verify):createOwnedChat(hermes.client(profile),profile,params,verify),
      link:tasksRemote?.chatLink??chatLinkStore(hermes.profiles),
    }),
    goalChat:goalChats({
      owner:profile=>!claw&&taskAccess!==false&&canWriteAccount()
        ? (tasksRemote ? taskOwner(profile) : localOwnerRoot(profile)) : undefined,
      list:tasksRemote?.ops.tasks??localAgent.tasks,
      create:(profile,params,verify)=>createOwnedChat(hermes.client(profile),profile,params,verify,true),
      link:goalLinkStore(service,()=>taskScope(true),()=>tasksRemote?.invalidate()),
    }),
    ...taskIdeas(service,taskScope,()=>tasksRemote?.invalidate()),
    taskDocument:taskDocuments({
      available:(profile,write)=>(ownTasks?!!taskOwner(profile):!claw&&hermes.profiles.known(profile))&&taskAccess!==false&&(!write||canWriteAccount()),
      scope: tasksRemote ? () => taskOwner('default') : undefined,
      remotePreview: ownTasks ? q => ownTasks.preview(q, (task, item) => hqBots.taskFile(task, item), (path, folder) => files.inspectTile(path, true, folder))
        : tasksRemote && remoteFiles ? async q => {
        const ref = await tasksRemote.attachment(q)
        if (files.hasCustomLimit()) files.checkSize((await remoteFiles.stat(ref)).size)
        return remoteFiles.preview(ref)
      } : undefined,
      files,
      shared:file=>files.picked(file),
      store:tasksRemote?.documentStore??documentStore(hermes.profiles),
      pick:async()=>{
        const parent = BrowserWindow.getFocusedWindow()
        if (!parent || parent!==win && !utilities.has(parent.webContents)) throw Error('Reopen the original task.')
        const result=await dialog.showOpenDialog(parent,{title:say('Attach a file or photo to this task'),properties:['openFile']})
        if (!result.canceled && !parent.isDestroyed()) return result.filePaths[0]
      },
    }),
    ...messaging,
    agentKeys,
    environmentReveal:q=>reveal.run(q),
    artifactList:q=>library.list(q),
    artifactThumbnail:q=>artifactThumbnails.get(q),
    videoPoster:q=>videoPosters.apply(q),
    artifactPreview:async q=>{
      const item=library.resolve(q)
      if(remoteFiles){remoteFiles.allow(q);return remoteFiles.preview(q)}
      files.track([{id:'chosen',role:'assistant',text:'',time:0,files:[{...item.file}]}],undefined,q.profile,q.sid)
      return {...await files.inspect(q.path,true,q.profile,q.sid),path:q.path}
    },
    artifactGone:q=>artifactGone(q,async ref=>{
      let item
      try{item=library.resolve(ref)}catch{/* A file in an open chat may not be in the index yet. */}
      if(remoteFiles){
        if(item)remoteFiles.allow(ref)
        return remoteFiles.stat(remoteFiles.check(ref))
      }
      if(item)files.track([{id:'chosen',role:'assistant',text:'',time:0,files:[{...item.file}]}],undefined,ref.profile,ref.sid)
      return files.validate(ref.path,ref.profile,ref.sid)
    }),
    cancelTransfer:({id})=>transfers.cancel(id),
    remotePreview: async (q) => {
      if (!remoteFiles) throw Error('Select a remote Bot first.')
      const ref = remoteFiles.check(q)
      if (files.hasCustomLimit()) files.checkSize((await remoteFiles.stat(ref)).size)
      return remoteFiles.preview(ref)
    },
    hqFiles: async q => {
      if (!(claw instanceof HQChat)) throw Error('Choose an available Bot.')
      return hqFileList(q, claw.tools(q.profile))
    },
    hqUsage: async q => {
      if (!(claw instanceof HQChat)) throw Error('Choose an available Bot.')
      return hqUsage(q, claw.tools(q.profile))
    },
    hqFile: async q => {
      if (!(claw instanceof HQChat)) throw Error('Choose an available Bot.')
      return hqFile(q as HQFileRequest, { bots: hqBots, chat: claw, files, reveal: path => shell.showItemInFolder(path) })
    },
    camera: async ({ action }) => {
      const web = asking
      if (!web) throw Error('Open the camera from the message box.')
      cameraReady ??= !mac ? Promise.resolve(true) : app.isPackaged ? signature(app.getPath('exe')).then(mayUseCamera) : Promise.resolve(true)
      if (action === 'stop') cameras.stop(web.id)
      const ready = await cameraReady
      const denied = mac && ['denied', 'restricted'].includes(systemPreferences.getMediaAccessStatus('camera'))
      if (action === 'start' && ready && !denied && !web.isDestroyed()) {
        cameras.start(web.id)
        web.once('destroyed', () => cameras.stop(web.id))
      }
      return { ready, ...(denied && { denied }) }
    },
    historyThumbnail: async ({ ticket }) => {
      const url = await files.thumbnails?.resolve(ticket)
      if (url) void offline.keepPicture(files.thumbnails?.place(ticket), url)
      return url
    },
    replyImage: async (q) => {
      const read = async () => {
        if (!replyImageType(q.path)) return
        if (remoteFiles) return remoteFiles.replyImage(remoteFiles.check(q), Math.min(replyImageBytes, files.maxBytes()))
        return files.replyImage(q.path, [hermes.profiles.rows.get(q.profile)?.path, hermes.chatDirectory(q.profile, q.sid)], q.profile, q.sid)
      }
      const image = await read()
      if (image?.data) void offline.keepPicture(q.path, image.data)
      return image
    },
    tileWindow:q=>monitor.apply(q),
    tileWidget: async q => {
      if (!tileWidgets || claw) return {}
      const account = identityFor(id)
      return tileWidgets.run(account, id ? accounts.name(id) : 'Local Hermes', q, () => windows.has(id) && identityFor(id) === account)
    },
    tasksWidget: async q => {
      if (!tasksWidget || claw) return
      const account = identityFor(id)
      const source: TasksSource = {
        current: () => windows.get(id)?.hermes === hermes && identityFor(id) === account,
        writable: canWriteAccount,
        // Tasks turned off, or an add-on without it, still answers which.
        read: () => tasksRemote && taskAccess === false ? tasksRemote.readSnapshot() : taskOps.tasks({ profile: 'default' }).catch(error => {
          if (tasksRemote && taskAccess === false) return tasksRemote.readSnapshot()
          throw error
        }),
        // Never the outbox: the widget's own note waits until the gateway has answered, with or without this window.
        finish: (task, timezone) => (tasksRemote?.ops ?? localAgent).taskUpdate(finished(task, timezone)),
        changed: () => emit({ kind: 'refresh', profile: 'default', tasks: true }),
        problem: detail => widgetProblem(detail, id),
      }
      if (!id) localTasks = { read: () => localAgent.tasks({ profile: 'default' }), finish: (task, timezone) => localAgent.taskUpdate(finished(task, timezone)) }
      await tasksWidget.refresh(account, id ? accounts.name(id) : 'Local Hermes', widgetWords(q), source)
    },
    tileWork:q=>tileWork.apply(q),
    ...tileOperations(hermes,files,id?undefined:new ArtifactGrants(dataRoot,safeStorage,profile=>
      hermes.profiles.rows.has(profile) ? ownerRoot(profile)??JSON.stringify(['local',profile,generation(profile)]) : undefined
    ),()=>win,remoteFiles,tileRoot,id?service:undefined),
    ...ownTiles,
    ...jobOperations(hermes.profiles,id?service:undefined,service),
    modelSetup:modelSettings(service,ownerRoot),
    hqImport:q=>imports.request(q),
    gatewayBackup:gatewayBackup(service,ownerRoot,{
      pick:async()=>{
        if(!win||win.isDestroyed())return
        const result=await dialog.showOpenDialog(win,{title:say('Import Hermes settings'),filters:[{name:say('Hermes settings'),extensions:['json']}],properties:['openFile']})
        return result.canceled?undefined:result.filePaths[0]
      },
      save:async name=>{
        if(!win||win.isDestroyed())return
        const result=await dialog.showSaveDialog(win,{title:say('Export Hermes settings'),defaultPath:join(app.getPath('downloads'),name),
          filters:[{name:say('Hermes settings'),extensions:['json']}],properties:['showOverwriteConfirmation','createDirectory']})
        return result.canceled?undefined:result.filePath
      }
    }),
    openWorkspace: (q) =>
      q.id === 'gateway' ? emit({ kind: 'navigate', action: 'gateways' }) : openWorkspace(q),
    recentChats: ()=>continuity.recent(),
    keepChats: data=>continuity.keep(data),
    clearChats: async()=>{continuity.clear();await offline.clear()},
    offlineCopies: ({ on }) => offline.use(on === true),
    offlinePicture: ({ id }) => offline.picture(id),
    draftIndex: input=>continuity.index(input?.generation),
    draftFiles: input=>{
      continuity.remember(input)
      syncDraftUploads()
    },
    restoreFiles: async input=>{
      const restored=await continuity.restore(input)
      syncDraftUploads()
      return restored
    },
    draftUpload: ({id:file})=>files.drafts?.retry(file),
    desktopModels:async q=>{
      const scope=syncScope('default')
      const owner=writableEndpointOwner('default')
      if(!scope || !owner || claw)throw Error('Reconnect to a writable Hermes gateway.')
      const catalog=await hermes.client('default').request<import('../vendor/hermes/gateway-contract.generated').ModelOptionsResult>(
        'model.options',{picker_usage:false,include_unconfigured:false})
      return desktopPrefs.sync(owner,q,catalog.providers,()=>scope===syncScope('default') && owner===writableEndpointOwner('default'))
    },
    preferenceSync:q=>synced.perform(q),
    gatewayReadOnly:({enabled})=>{
      if (deviceReadOnly) return true
      if(typeof enabled!=='boolean' || forcedReadOnly || readOnly===enabled)return readOnly
      if(!win || win.isDestroyed())throw Error('Reopen Gateways to change read-only mode.')
      if(writing || live.size || appGroups.driver.busy)throw Error('Finish pending changes and live activity before changing access.')
      if(enabled){
        mkdirSync(dataRoot,{recursive:true,mode:0o700})
        writeFileSync(lockFile,'1',{mode:0o600})
        readOnly=true
        // Replies started by a schedule or from another window end too.
        if (hq) hqBots.halt()
        files.drafts?.lock()
        void viewing?.update()
        accessRevision++
        device?.accessChanged()
        macTasks.close()
        macAccess.pause()
        clawTools?.clear()
        reveal.clear()
        passwords.clear();wallet.clear();mcpAccounts.clear();nous.clear();composio.clear();dashboard.clear()
        providerAuth.clear()
        browser.revoke()
        utilities.closeViewers()
        boardEvents.close();watcher.close();browserActivity.close()
        shells.lock()
        alerts.clear({category:'approvals'})
        terminal.close()
        screens.close();words.close();void liveVoice.close()
      }else{
        const choice=dialog.showMessageBoxSync(win,{type:'question',message:updateText('Allow changes on this gateway?'),
          detail:updateText('You’ll be able to send messages, answer requests and change settings on %@.').replace('%@',()=>id?accounts.name(id):'Local Hermes'),
          buttons:[updateText('Keep Read-only'),updateText('Allow Changes')],defaultId:0,cancelId:0,noLink:true})
        if(choice===1){
          if(existsSync(lockFile))unlinkSync(lockFile)
          dashboard.clear()
          readOnly=false
          if (hq) hqBots.accessChanged()
          accessRevision++
          device?.accessChanged()
          macAccess.start()
          files.drafts?.online(summary.state==='online')
          syncDraftUploads()
        }
      }
      if (readOnly === enabled) {
        sourceGeneration = randomUUID()
        sourceBroker.changed(id)
        sessionsChanged()
      }
      for (const window of windows.values()) { window.linked.accessChanged(id); window.otherRequests.accessChanged() }
      shellMachinesChanged()
      hermes.invalidateReadCache()
      utilities.send({kind:'utilityAccess',readOnly:readOnly||deviceReadOnly})
      return readOnly
    },
    gatewayRename: ({id:other,name})=>{
      accounts.rename(other,name)
      windows.get(other)?.emit({kind:'gatewayRenamed',name:accounts.name(other)})
      gatewayTabs.accountsChanged()
      return accounts.list(id)
    },
    gatewayAccess: async ({ access }) => {
      if (!id) throw Error('This gateway doesn’t use Cloudflare Access.')
      if (access === undefined) return { client: accounts.access(id)?.client }
      if (access !== null && (typeof access !== 'object' || typeof access.client !== 'string' || (access.secret !== undefined && typeof access.secret !== 'string')))
        throw Error('Enter the client ID and secret from your Access administrator.')
      if (pending && pending.kind !== 'probe') throw Error('Finish or cancel the sign-in in progress.')
      if (!releaseTools()) throw Error('Gateway change cancelled.')
      await accounts.setAccess(id, access)
      gatewayTabs.accountsChanged()
      // Every open connection carries the old token. Connect again without moving the window.
      openDesktop(id, true, true)
      return { client: access?.client }
    },
    gatewayList: () => {
      const list = accounts.list(id)
      if (!id && !list.gateways.length) gatewayStage('form-ready')
      return { ...list, gateways: list.gateways.map(row => (windows.has(row.id) ? { ...row, open: true as const } : row)) }
    },
    systemChat:q=>setSystemKey(q.enabled),
    shareMenuSettings:()=>{
      if(!mac)throw Error('Share Menu is available on Mac.')
      return shell.openExternal('x-apple.systempreferences:com.apple.ExtensionsPreferences?extensionPointIdentifier=com.apple.share-services')
    },
    // Only the selection already on screen. The renderer names no text and no page.
    lookUp:()=>{if(process.platform==='darwin'&&win&&!win.isDestroyed())win.webContents.showDefinitionForSelection()},
    closeWindow:()=>{if(win&&!win.isDestroyed())win.close()},
    menuCommands: () => {
      if (!desktopApp || id !== last) return []
      const commands: import('../src/shared/menuSearch').PaletteCommand[] = []
      for (const group of Menu.getApplicationMenu()?.items ?? []) {
        for (const item of group.submenu?.items ?? []) {
          if (!item.visible || !item.enabled) continue
          const action = item.id === 'advanced-settings' ? 'agent' :
            item.id?.startsWith('hq-command:') ? item.id.slice('hq-command:'.length) : undefined
          if (action) commands.push({ action, label: item.label, accelerator: item.accelerator ?? undefined })
        }
      }
      return commands
    },
    desktopMenu:q=>{
      navigation=menuState(q)
      reviewConnection()
      openLinks()
      if(mac && win && !win.isDestroyed())win.webContents.setIgnoreMenuShortcuts(!!navigation.recordingShortcut)
      deliverAlert()
      if (combinedTaskDestination) deliverSelection()
      if(id===last)updateMenus()
      if(navigation.ready&&launchAction){
        const pending=launchAction
        launchAction=undefined
        pending()
      }
    },
    liveTool: ({token,tool,active})=>{
      const names={microphone:'dictation',voice:'voice chat',screen:'the computer session',note:'the voice note',browser:'the browser session'}
      if(!/^[0-9a-f-]{36}$/.test(token) || !Object.hasOwn(names,tool)) throw Error('Invalid activity.')
      if(active) live.set(token,names[tool])
      else live.delete(token)
      // A conversation and dictation go on while the window is hidden, so their timers cannot be slowed.
      if(win&&!win.isDestroyed())win.webContents.setBackgroundThrottling(![...live.values()].some(name=>name===names.voice||name===names.microphone))
    },
    keepAwake: q => stayAwake.request('window:'+asking!.id+':', q),
    cloud:async q=>{
      if(!desktopApp)throw Error('Finish or cancel the current sign-in first.')
      if(q.kind==='desktopSignOut'){
        await cloudDesktop.signOut(q.address,cloud.portal.account)
        return {agents:[],forms:[]}
      }
      const flight=beginAttempt('other','Finish or cancel the current sign-in first.')
      const {attempt}=flight
      try{
        const nav: Parameters<typeof cloud.command>[3] = {
          open:url=>shell.openExternal(url),
          clear:async(account,agent,address)=>{
            await cloudDesktop.close(account,agent)
            if(address)await cloudDesktop.close(gatewayDesktops,undefined,address)
          },
          desktop:(agent,account)=>cloudDesktop.open(agent,account,attempt.signal),
          connect:async(agent,account,building)=>{
            if(!releaseTools())throw Error('Gateway change cancelled.')
            accounts.prepareSignIn()
            for(let tries=0;building&&tries<6;tries++){
              if(await inspectGateway(agent.address!,attempt.signal).then(()=>true,()=>false))break
              await delay(5000,undefined,{signal:attempt.signal})
            }
            const login=await signInRemote(agent.address!,url=>shell.openExternal(url),attempt.signal)
            cloud.portal.assert(account)
            if(attempt.signal.aborted||!win||win.isDestroyed())throw Error('Sign-in cancelled.')
            const next=accounts.add(login,agent.name)
            gatewayTabs.accountsChanged()
            openDesktop(next,true)
          }
        }
        if(q.kind!=='gatewayDesktop')return await cloud.command(id,q,attempt.signal,nav)
        const address=id?accounts.base(id):undefined
        if(!isHermesCloud(address))throw Error('Choose a gateway on Hermes Cloud.')
        const hosted=await cloud.behind(id,address!,attempt.signal,nav)
        if(hosted)return await cloud.command(id,{kind:'desktop',account:hosted.account,agent:hosted.agent.id},attempt.signal,nav)
        await cloudDesktop.open({id:cloudHost(address)!,name:accounts.name(id),address,status:'unknown',diskChoices:[],env:[]},gatewayDesktops,attempt.signal)
        return {agents:[],forms:[]}
      }finally{flight.finish()}
    },
    botTransfer: async q => {
      if (q.action === 'offer' || q.action === 'start') {
        const refuse = (problem: string) => {
          if (q.action === 'start') throw Error(problem)
          return { offer: { problem, bots: [], taken: [], host: '' }, job: transfer.job }
        }
        if (claw) return refuse('OpenClaw bots cannot be copied to Hermes Cloud.')
        const origin = URL.parse(q.address)?.origin
        const saved = accounts.list().gateways.find(gateway => !gateway.engine && gateway.transport !== 'ssh'
          && URL.parse(accounts.base(gateway.id))?.origin === origin)
        if (!saved) return refuse('Connect this hosted agent to HQ first, then copy bots to it.')
        if (saved.id === id) return refuse('This window already shows this hosted agent. Open the gateway that has the bots, then copy from there.')
        if (sleeping(saved.id)) return refuse('Start this hosted agent first.')
        if (gatewayLocked(saved.id)) return refuse(targetLocked)
        const target = unlessLocked(savedGateway(accounts.session(saved.id).authenticatedFetch), () => gatewayLocked(saved.id))
        if (q.action === 'offer') return { offer: await transferOffer(fromHere, target), job: transfer.job }
        await transfer.start(q.address, target, q.bots)
      } else if (q.action === 'cancel') transfer.cancel()
      else if (q.action === 'undo') await transfer.undo()
      else if (q.action === 'clear') transfer.clear()
      return { job: transfer.job }
    },
    sshInspect:async input=>{
      if(!desktopApp || (pending && pending.kind!=='probe'))throw Error('Finish or cancel the sign-in in progress.')
      accounts.prepareSignIn()
      const flight=beginAttempt('other','Finish or cancel the sign-in in progress.')
      const {attempt}=flight
      try{
        if('existing' in input){
          const login=accounts.sshRecord(input.existing)
          if(!login)throw Error('Select an SSH gateway.')
          return await sshSignIn.inspect(login,attempt.signal,{id:input.existing,login})
        }
        return await sshSignIn.inspect(input,attempt.signal)
      }finally{flight.finish()}
    },
    sshConnect:async input=>{
      if(!desktopApp || (pending && pending.kind!=='probe'))throw Error('Finish or cancel the sign-in in progress.')
      if(!releaseTools())throw Error('Gateway change cancelled.')
      if(typeof input.name!=='string'||/[\x00-\x1f\x7f]/.test(input.name))throw Error('Check the gateway name.')
      const flight=beginAttempt('sshConnect','Finish or cancel the sign-in in progress.')
      const {attempt}=flight
      let link:SSHGateway|undefined
      const cancel=()=>link?.close()
      try{
        const {record,existing}=await sshSignIn.verify(input,attempt.signal)
        link=new SSHGateway(record.ssh)
        attempt.signal.addEventListener('abort',cancel,{once:true})
        await link.start()
        if(attempt.signal.aborted||!win||win.isDestroyed())throw Error('SSH sign-in cancelled.')
        const gateway=accounts.saveSSH(record,input.name,link,existing)
        link=undefined
        gatewayTabs.accountsChanged()
        sshSignIn.clear()
        openDesktop(gateway,true)
      }finally{
        attempt.signal.removeEventListener('abort',cancel)
        link?.close()
        flight.finish()
      }
    },
    gatewayProbe: async({address,access})=>{
      const flight=beginAttempt('probe','Finish or cancel the sign-in in progress.')
      try {
        const found = await inspectGateway(address,flight.attempt.signal,access)
        return found.browser === 'Nous' && nousLogin.separate ? { ...found, separate: true } : found
      }
      finally{flight.finish()}
    },
    gatewayAdd: async (input) => {
      const {address,name,access}=input
      const linking = input.stayInPicker === true
      if(!linking && !releaseTools()) throw Error('Gateway change cancelled.')
      if (pending && pending.kind !== 'probe') throw new Error('Finish or cancel the sign-in in progress.')
      if (typeof name !== 'string' || typeof address !== 'string')
        throw new Error('Check the gateway address and name.')
      accounts.prepareSignIn()
      const flight = beginAttempt('other', 'Finish or cancel the sign-in in progress.')
      const { attempt } = flight
      gatewayStage('sign-in-started')
      let popup: ReturnType<typeof accessSignIn>|undefined
      let nous = false
      const openSignIn = async (url: string) => {
        nous = isNousAuthorization(url)
        if (nous && !access) {
          if (typeof input.separate === 'boolean') nousLogin.choose(input.separate)
          if (nousLogin.separate && win) return (popup = accessSignIn(win, address, undefined, attempt)).open(url)
        }
        return shell.openExternal(url)
      }
      try {
        if(access && input.method!=='password' && win)popup=accessSignIn(win,address,access,attempt)
        const verified = await signInRemote(address, popup?.open ?? openSignIn, attempt.signal,input)
        if (attempt.signal.aborted || !win || win.isDestroyed()) throw new Error('Sign-in cancelled.')
        const gateway = accounts.add(verified, name, linking ? id : undefined)
        gatewayTabs.accountsChanged()
        gatewayPrefill = undefined
        gatewayStage('sign-in-ok')
        if (nous) nousLogin.finished()
        if (mac) app.focus({ steal: true })
        if (input.update === true) {
          signInUpdates.add(gateway, (path, init) => accounts.session(gateway).authenticatedFetch(path, init))
          void windows.get(gateway)?.refresh()
          return { gateway }
        }
        openDesktop(gateway, true, linking)
      } catch (error) {
        if (flight.isCurrent()) gatewayStage('sign-in-failed')
        throw error
      } finally {
        popup?.close()
        flight.finish()
      }
    },
    signInUpdate: q => signInUpdates.run(q),
    addOns: async q => {
      if (!addOns) throw Error('This action requires a Hermes gateway.')
      // Fixtures answer 404 for add-ons they don't have. Only the add-on tests ask for the offer.
      if (q.action === 'launch' && testing && !process.env.HQ_BOT_TEST_OFFERS) return addOns.state()
      return addOns.request(q)
    },
    diagnostics: async q => {
      if (q.action === 'error') {
        diagnostics.error('window', string(q.message).slice(0, 4000), id)
        return
      }
      if (q.action === 'mark') {
        if (claw || !logging.performance) throw Error('Turn on Send Performance Logs to Hermes first.')
        diagnostics.note('mark', 'slow moment marked', id)
        timings.mark(id)
        return
      }
      if (q.action === 'logging') {
        for (const key of ['detailed', 'performance'] as const) {
          const value = q[key]
          if (value === undefined || value === logging[key]) continue
          if (typeof value !== 'boolean') throw Error('Choose what HQ logs.')
          logging[key] = value
          if (key === 'performance') timings.setEnabled(value)
          diagnostics.saveSettings(logging)
          diagnostics.note('settings', (key === 'detailed' ? 'detailed logging ' : 'performance logs ') + (value ? 'on' : 'off'))
        }
      }
      const view = diagnostics.view({
        system: process.getSystemVersion(), platform: process.platform, network: net.isOnline(),
        memory: app.getAppMetrics().reduce((sum, row) => sum + row.memory.workingSetSize, 0),
        gateway: id, address: id ? new URL(accounts.base(id)).host : undefined,
        reports: mac ? await systemReportsAsync(join(homedir(), 'Library/Logs/DiagnosticReports'), app.name) : [],
      })
      if (q.action === 'read' || q.action === 'logging')
        return { ...view, logging: { detailed: logging.detailed, ...(claw ? {} : { performance: logging.performance }) } }
      if (q.action !== 'share' && q.action !== 'save') throw Error('Choose what to do with the logs.')
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')
      const text = async () => Buffer.from([view.text, ...diagnostics.files().map(path => readFileSync(path, 'utf8'))].join('\n\n'))
      const zip = async () => {
        const dir = await mkdtemp(join(app.getPath('temp'), 'hq-logs-'))
        try {
          const folder = join(dir, 'HQ Logs')
          mkdirSync(folder)
          await writeFile(join(folder, 'diagnostics.txt'), view.text)
          for (const path of diagnostics.files()) await writeFile(join(folder, basename(path)), await readFile(path))
          const out = join(dir, 'logs.zip')
          await new Promise<void>((resolve, reject) =>
            execFile('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', folder, out], error => error ? reject(error) : resolve()))
          return await readFile(out)
        } finally {
          await rm(dir, { recursive: true, force: true })
        }
      }
      await exportFile('HQ Logs ' + stamp + (mac ? '.zip' : '.txt'), mac ? zip : text, q.action === 'share')
      return
    },
    hermesUpdate: async q => {
      const viewer = asking
      if (viewer && !updateViewers.has(viewer)) {
        updateViewers.add(viewer)
        viewer.once('destroyed', () => hermesUpdates.left(viewer.id))
      }
      return { ...await hermesUpdates.request(q, viewer?.id), own: id }
    },
    gatewayWake: async ({ id: other }) => {
      if (typeof other !== 'string' || !sleeping(other)) throw Error('Choose a sleeping gateway.')
      await cloud.wake(accounts.base(other), AbortSignal.timeout(200000))
      cloudSleep.awake(accounts.base(other))
      hold(other)
      // Its dashboard can take a moment to answer once the machine is up.
      let up = false
      for (let tries = 0; tries < 8 && !up; tries++) {
        if (tries) await delay(4000)
        up = windows.has(other) || (await sourceBroker.read(other).catch(() => undefined))?.state === 'online'
      }
      if (!up) letGo(other)
      for (const window of windows.values()) window.emit({ kind: 'gatewayRosterChanged' })
      return up
    },
    gatewayReconnect: async ({ id: other }) => {
      if (!desktopApp || typeof other !== 'string' || other === id || !gatewayTabs.sharing(id) ||
          !gatewayTabs.request(id, {}).gateways.some(g => g.id === other) || sleeping(other)) throw Error('Choose an offline gateway.')
      const open = windows.get(other)
      // Its own window keeps its page, drafts and selection.
      if (open) return open.emit({ kind: 'navigate', action: 'reauthenticated' })
      forgetReader(other)
      hold(other)
      const read = await (background.refresh(other) ?? sourceBroker.read(other))
      if (read.state !== 'online') letGo(other)
      for (const window of windows.values()) window.emit({ kind: 'gatewayRosterChanged' })
      if (read.state !== 'online')
        throw Error(read.signedOut ? 'That gateway needs you to sign in again.'
          : 'HQ couldn’t reach that gateway. Check that it’s running, then try again.')
    },
    openClawFind:async()=>{
      if(!desktopApp && process.platform !== 'linux')throw Error('Finish the connection in progress first.')
      const flight=beginAttempt('probe','Finish the connection in progress first.')
      try{return await discoverOpenClaw(flight.attempt.signal)}
      finally{flight.finish()}
    },
    openClawInspect:async({address})=>{
      const flight=beginAttempt('probe','Finish the connection in progress first.')
      try{return await inspectOpenClawCertificate(address,flight.attempt.signal)}
      finally{flight.finish()}
    },
    hqHost: async q => {
      if (!ownBots()) throw Error('This version of HQ can’t run Bots by itself yet.')
      if (['installedAgent', 'setInstalledAgent', 'team', 'teamMembers', 'teamStop', 'assistance', 'changeAssistance'].includes(q.action) &&
          (!hq || id !== accounts.hq)) throw Error('Choose your HQ Bots first.')
      if ((q.action === 'directStatus' || q.action === 'directChange') && (!hq || id !== accounts.hq)) throw Error('Choose your HQ Bots first.')
      if (q.action === 'mcp' && (!hq || id !== accounts.hq)) throw Error('Choose a saved gateway.')
      if ((q.action === 'channelStatus' || q.action === 'channelChange') && (!hq || id !== accounts.hq)) throw Error('Choose a saved gateway.')
      if ((q.action === 'fallbacks' || q.action === 'saveFallbacks') && (!hq || id !== accounts.hq)) throw Error('Choose a saved gateway.')
      if (q.action === 'workflows' && (!hq || id !== accounts.hq)) throw Error('Choose a saved gateway.')
      if (q.action === 'startup') return { startup: botStartup.status(id) }
      if (q.action === 'startAtLogin') {
        const owner = askingWindow()
        return { startup: botStartup.change(id, q.on, () => !!owner && !owner.isDestroyed() && owner.isVisible() && dialog.showMessageBoxSync(owner, {
          type: 'question', message: say('Start HQ at login?'),
          detail: say('Your Bots can answer messages and run schedules in the background as soon as you sign in to this Mac.'),
          buttons: [say('Cancel'), say('Start HQ at login')], defaultId: 0, cancelId: 0, noLink: true,
        }) === 1) }
      }
      if (q.action === 'addPhone' || q.action === 'phoneFull') phonesWindow = askingWindow() ?? undefined
      // Stopping the disconnected host is asynchronous. Capture the requesting window before that first await.
      const eraseOwner = q.action === 'erase' ? askingWindow() : undefined
      const requester = askingWindow()
      const starting = q.action === 'start'
      if (starting && !hq && !releaseTools()) throw Error('Gateway change cancelled.')
      const reply = await hqBots.request(q, async () => {
        const owner = askingWindow()
        if (!owner || owner.isDestroyed()) return
        if (q.action === 'chooseHermes') return chooseHermes(requester)
        if (q.action === 'setInstalledAgent') {
          if (!owner.isVisible() || owner !== requester || id !== accounts.hq) return
          const result = await dialog.showOpenDialog(owner, {
            title: say('Choose a trusted ACP executable'), properties: ['openFile', 'showHiddenFiles'],
            buttonLabel: say('Use this program'),
          })
          if (!result.canceled && !owner.isDestroyed() && owner.isVisible() && id === accounts.hq &&
              !readOnly && !deviceReadOnly && !hqReadOnly()) return result.filePaths[0]
          return
        }
        if (q.action === 'backupBots' || q.action === 'restoreBots') {
          if (!owner.isVisible()) return
          const filters = [{ name: say('Encrypted Bot backup'), extensions: ['hqbackup'] }]
          if (q.action === 'backupBots') {
            if (!hq || id !== accounts.hq) throw Error('Choose a saved gateway.')
            const save = await dialog.showSaveDialog(owner, {
              title: say('Back up Bots'), filters, defaultPath: 'HQ-Bots-' + new Date().toISOString().slice(0, 10) + '.hqbackup',
            })
            return save.canceled || owner.isDestroyed() ? undefined : save.filePath
          }
          const open = await dialog.showOpenDialog(owner, {
            title: say('Restore Bots'), filters, properties: ['openFile'],
          })
          return open.canceled || owner.isDestroyed() ? undefined : open.filePaths[0]
        }
        const result = await dialog.showOpenDialog(owner, {
          title: say(q.action === 'chooseSkills' ? 'Choose a folder with skills' : 'Choose a folder for this Bot'), buttonLabel: say('Choose'),
          properties: ['openDirectory', 'createDirectory'],
        })
        return result.canceled ? undefined : result.filePaths[0]
      }, async (name, autoApprove) => {
        const owner = askingWindow()
        if (!owner || owner.isDestroyed()) return false
        const { response } = await dialog.showMessageBox(owner, {
          type: 'warning', message: autoApprove ? say('Auto-approve all requests for %@?', name) : say('Give “%@” full access?', name),
          detail: autoApprove
            ? say('With Full access and auto-approval, this Bot can run commands, delete files, change skills, send messages and make purchases in connected apps without asking, even during scheduled work.')
            : say('A Bot with Full access can run commands and change or delete files on your Mac without asking.'),
          buttons: [say('Cancel'), autoApprove ? say('Auto-approve all requests') : say('Give Full Access')], defaultId: 0, cancelId: 0, noLink: true,
        })
        return response === 1 && !owner.isDestroyed()
      }, async ({ folders, skills }) => {
        const owner = eraseOwner
        const allowed = () => !!owner && !owner.isDestroyed() && owner.isVisible() && !readOnly && !deviceReadOnly &&
          !accounts.hq && !hqReadOnly() && !quitConfirmed && !sessionEnding
        if (!owner || !allowed()) return false
        const { response } = await dialog.showMessageBox(owner, {
          type: 'warning', message: say('Permanently delete saved Bot data from this Mac?'),
          detail: [
            say('This deletes every local Bot, chat, schedule, task, setting, saved key and phone pairing. You can’t undo this.'),
            folders || skills
              ? say('Also move these folders to the Trash, including everything inside them. Bot folders (%@), skills (%@).', String(folders), String(skills))
              : say('All work folders and skills will stay where they are.'),
            say('Custom folders, exported backups and accounts with other services stay untouched.'),
          ].join('\n\n'),
          buttons: [say('Cancel'), say('Delete Bot Data')], defaultId: 0, cancelId: 0, noLink: true,
        })
        return response === 1 && allowed()
      }, async (bot, models) => {
        const owner = askingWindow()
        const allowed = () => !!owner && !owner.isDestroyed() && owner.isVisible() && !readOnly && !deviceReadOnly &&
          id === accounts.hq && !hqReadOnly() && !quitConfirmed && !sessionEnding
        if (!owner || !allowed()) return false
        const { response } = await dialog.showMessageBox(owner, {
          type: 'warning', message: say('Allow automatic fallback for “%@”?', bot),
          detail: [say(fallbackReview), ...models.map((model, i) => String(i + 1) + '. ' + model.id + '\n' + model.recipient +
            (model.local ? '' : ' · ' + say('Remote')))].join('\n\n'),
          buttons: [say('Cancel'), say('Agree and Save')], defaultId: 0, cancelId: 0, noLink: true,
        })
        return response === 1 && allowed()
      }, 'desktop/' + requester?.id)
      if (starting && reply.gateway) {
        gatewayTabs.accountsChanged()
        if (win && !win.isDestroyed()) openDesktop(reply.gateway)
        if (reply.profile) windows.get(reply.gateway)?.select({ profile: reply.profile })
      }
      if (q.action === 'deleteBot' && accounts.hq) windows.get(accounts.hq)?.forgetBot(q.profile)
      return reply
    },
    openClawAdd: async (input) => {
      const linking = input.stayInPicker === true
      if (linking && input.gateway) throw Error('Reconnect an existing gateway from Gateways.')
      if (!linking && !releaseTools()) throw Error('Gateway change cancelled.')
      const flight = beginAttempt('other', 'Finish or cancel the sign-in in progress.')
      const { attempt } = flight
      try {
        const consent = pairing.confirmed(input)
        if(input.management===true && !consent.already)await approveDevice('management')
        attempt.signal.throwIfAborted()
        const gateway = await pairing.connect(accounts,input,attempt.signal)
        gatewayTabs.accountsChanged()
        if (!attempt.signal.aborted && win && !win.isDestroyed()) openDesktop(gateway, true, linking)
      } catch (error) {
        if (error instanceof OpenClawError && error.code === 'PAIRING_REQUIRED') {
          if (flight.isCurrent() && input.management === true) pairing.confirmed(input).keep()
          return { pairing: error.message, request: error.requestId }
        }
        // Retrying this address after a network failure must reuse the device
        // the user just approved. Cancel and closing the dialog clear its key.
        if (flight.isCurrent() && !(error instanceof OpenClawError &&
            ['CONNECT_FAILED', 'CONNECTION_LOST', 'TIMEOUT', 'RATE_LIMITED'].includes(error.code)))
          pairing.clear()
        throw error
      } finally {
        flight.finish()
      }
    },
    gatewayCancel: () => {
      const prior = pending
      if (prior) gatewayStage('sign-in-cancelled')
      prior?.attempt.abort()
      pending = undefined
      if (prior?.kind === 'sshConnect') return
      cloud.discard(id)
      sshSignIn.clear()
      pairing.clear()
    },
    // HQ's own Bots keep working with their window closed, so their alerts keep coming too.
    gatewayBackground: ({enabled})=>background.option(id,hq ? true : enabled),
    gatewayViewing: targets => {
      if (!Array.isArray(targets) || targets.length > 2) throw Error(uiText('Choose a visible conversation.', interfaceLanguage(app.getPreferredSystemLanguages())))
      if (!targets.length) return viewing?.update([])
      if (targets.some(target => target.linked)) {
        if (targets.length !== 1) throw Error(uiText('Choose one linked conversation.', interfaceLanguage(app.getPreferredSystemLanguages())))
        return viewing?.update(targets, linked.viewing(targets[0]))
      }
      if (linked.hasOpen()) return viewing?.update([])
      return viewing?.update(targets, {key:'host',http:service,owner:profile=>syncScope(profile,false),
        current:()=>!claw&&canWriteAccount()&&!linked.hasOpen()})
    },
    gatewayPresence: state=>{
      ownerSessionSync.set(alertScope(id), state.sessionSync === true)
      const previous = summary
      summary=safePresence(state?.state === 'online' && Array.isArray(state.bots)
        ? {...state, bots:rosterPhotos.live(id, photoGrant(id), state.bots),
            ...(Array.isArray(state.hidden) ? {hidden:rosterPhotos.live(id, photoGrant(id), state.hidden)} : {})} : state, true, gatewayTabs.sharing(id))
      if (previous.state !== summary.state)
        for (const context of windows.values()) context.emit({ kind: 'combinedTasksChanged', source: id })
      if (previous.state !== summary.state) {
        sourceGeneration = randomUUID()
        files.drafts?.online(summary.state === 'online' && !readOnly && !deviceReadOnly)
        syncDraftUploads()
      }
      sourceBroker.changed(id)
      together.sync(false)
      if (windows.size > 1 && gatewayTabs.sharing(id) &&
          JSON.stringify(previous) !== JSON.stringify(summary)) {
        for (const [other, context] of windows)
          if (other !== id && gatewayTabs.sharing(other)) context.emit({kind:'gatewayRosterChanged'})
      }
      // A linked reader may have lost or gained a live owner. Send no data.
      if (windows.size > 1 && (previous.state !== summary.state || summary.state === 'online')) {
        const roster = new Map(summary.bots.map(b => [b.profile, b]))
        for (const other of windows.values())
          if (previous.state !== summary.state ? other.linked.tracks(id) : other.linked.needsRefresh(id, roster))
            other.emit({ kind: 'linkedBotsChanged' })
      }
      deliverAlert()
      if (summary.state === 'online') discoverTasks()
      const marks = readMarkers(state.markers)
      try { roomPlaces.note(id, state.groups, marks) } catch { /* Locked secure storage. Groups then stay out of this gateway's closed list. */ }
      // Alerts and background checks follow each Bot's own chat. Groups have alerts of their own.
      markers=[...marks.values()].filter(m => !m.profile.startsWith('room:')).slice(0,500)
      alertPrefs=alertPreferences(state.alerts)
      // Before its first list the window knows no marks yet.
      if(hq&&alertPrefs&&summary.state==='online')saveHQAlerts(id,{preferences:alertPrefs,markers})
      push?.presence({...safePresence(summary),markers,alerts:state.alerts})
      updateBadge()
      deliverSelection()
    },
    combinedTaskClose: () => combinedTasks.clear(),
    combinedTaskSources: () => combinedTasks.catalog(),
    combinedTaskRead: ({ token }) => combinedTasks.read(token),
    combinedTaskOpen: ({ token, id: task, rev }) => combinedTasks.open(token, task, rev),
    gatewayBrowse: q => {
      const sender = asking
      if (!sender || sender !== win?.webContents || !q || typeof q.view !== 'string' || !q.view || q.view.length > 128 ||
          !['start','refresh','stop','open'].includes(q.action) ||
          Object.keys(q).some(key => !['action','view','row'].includes(key))) throw Error('Choose an available gateway row.')
      const window = sender.id
      if (q.action === 'stop') { sourceBroker.stop(window, q.view); return {} }
      if (q.action === 'start') {
        return {sections: sourceBroker.start(window, q.view, sections => {
          if (!sender.isDestroyed()) sender.send('hq:event', {kind:'gatewayDirectoryChanged', view:q.view, sections})
        })}
      }
      if (q.action === 'refresh') return {sections: sourceBroker.refresh(window, q.view)}
      if (typeof q.row !== 'string') throw Error('Choose an available gateway row.')
      const target = sourceBroker.resolve(window, q.view, q.row, 'open')
      if (target.id === id && target.profile) return {local:{profile:target.profile, sid:target.sid}}
      // Preserve the existing owner-window navigation. Only an offered row can
      // choose its target; directory reads themselves never call openDesktop.
      ops.gatewayUse(target)
      return {}
    },
    gatewayDirectory: async ({refresh})=>{
      const words = gatewayTabs.sharing(id)
      return (await gatewayDirectory(refresh===true, undefined, words))
      .map(section => ({...section, ...safePresence(section, true, words)}))
    },
    gatewayChildren: q => {
      const listed = () => gatewayTabs.sharing(id) && gatewayTabs.request(id,{}).gateways.some(g => g.id === q.id)
      if (!desktopApp || !q || typeof q.id !== 'string' || q.id === id || !listed())
        throw Error('Open Bots with All Gateways Together enabled.')
      return gatewayChildren(sidebarReads, windows.has(q.id) ? windows.get(q.id)!.sessionOwner() : closedOwner(q.id), q.id, q.choices, listed)
    },
    linkedBots: async q => {
      const target = q.edit ?? q.info
      if (!target) return linked.list(q)
      // Only the two source-owned destinations are available. Recheck membership
      // on delivery too, since a cold window can finish launching after unlink.
      const { id: source, profile } = target
      const result = await linked.list({})
      const valid = () => windows.get(id)?.linked === linked && linked.includes(target)
      if (!valid()) throw Error('This link changed. Reopen the Bot from the list.')
      if (source) accounts.name(source)
      if (!releaseTools()) throw Error('Gateway change cancelled.')
      openDesktop(source)
      windows.get(source)?.action(q.edit ? 'editLinkedBot' : 'infoLinkedBot', profile, valid)
      return result
    },
    linkedSidebar: q => linked.sidebar(q),
    linkedChat: q => linked.request(q),
    gatewayRequests: q => {
      if (!asking || asking !== win?.webContents) throw Error('Open Favorites in this gateway’s own window.')
      return otherRequests.request(q)
    },
    linkedProfile: q => linkedProfiles.request(q),
    gatewaySessions: q => {
      if (!desktopApp || !asking || asking !== win?.webContents || !gatewayTabs.sharing(id))
        throw Error('Open Sessions with All Gateways Together enabled.')
      const writable = !readOnly && !deviceReadOnly
      if (q.action === 'close') { gatewaySessions.clear(); return }
      if (q.action === 'list')
        return gatewaySessions.list(gatewayTabs.request(id,{}).gateways.map(g=>g.id),q.pages,writable,q.botChats===true)
      const {target,edit} = gatewaySessions.take(q,writable)
      if (!edit) { ops.gatewayUse(target); return }
      const owner = windows.get(target.id)
      if (!owner || owner.readOnly()) throw Error(readOnlyMessage)
      if (target.id !== id && !releaseTools()) throw Error('Gateway change cancelled.')
      owner.show()
      owner.emit({kind:'gatewaySessionEdit',edit})
    },
    gatewayTabs: request => {
      if (!desktopApp) throw Error('Shared window tabs are not available on this computer.')
      const snapshot = gatewayTabs.request(id, request)
      if (!snapshot.enabled) {
        together.sync(false)
        for (const context of windows.values()) context.clearSessions()
      }
      return snapshot
    },
    gatewayUse: ({ id: next, profile, sid, page, historyIndex, activationId, directory: chats }) => {
      if (chats !== undefined && (chats !== true || !profile)) throw Error('Select an available conversation.')
      if (page !== undefined || historyIndex !== undefined || activationId !== undefined) {
        if (!desktopApp || !profile) throw Error('Choose an available gateway tab.')
        gatewayTabs.checkSelection(id, next, {profile,sid,page,historyIndex,activationId})
      }
      if(next!==id && !releaseTools()) throw Error('Gateway change cancelled.')
      if(profile!==undefined && (typeof profile!=='string'|| !profile || profile.length>512 ||
          (sid!==undefined && (typeof sid!=='string' || sid.length>512))))throw Error('Select an available conversation.')
      accounts.select(next)
      openDesktop(next)
      // macOS can defer focus until the screen unlocks. An explicit selection
      // still belongs to the target gateway's navigation history immediately.
      if (desktopApp && profile) gatewayTabs.focus(next)
      if(profile) windows.get(next)?.select({profile,sid,page,historyIndex,activationId,...(chats?{directory:true}:{})})
    },
    gatewayPending: ({ id: other }) => {
      if (!other || !accounts.list().gateways.some(g => g.id === other)) throw Error('Choose a saved gateway.')
      return gatewayPending(join(root,'gateways',other), safeStorage)
    },
    gatewaySignOut: async () => {
      if (!id || !win || win.isDestroyed()) throw Error('Choose a saved gateway to sign out of.')
      if (pending && pending.kind !== 'probe') throw Error('Finish or cancel the sign-in in progress.')
      const account = accounts.identity(id)
      const leaving = win
      assertPhoneIdle(phoneFile(dataRoot, JSON.stringify([id, accounts.base(id), account]), safeStorage))
      if (changingHandle || !utilities.canClose(leaving) || !confirmPhoneClose() || !releaseTools())
        throw Error('Sign-out cancelled.')
      const next = accounts.list(id).gateways.find(g => g.id !== id)?.id ?? ''
      accounts.select(next)
      openDesktop(next)
      const context = windows.get(next)!
      const closed = new Promise<void>(resolve => leaving.once('closed', () => resolve()))
      leaving.destroy()
      await closed
      try {
        await context.removeGateway(id)
        if (account.provider === 'nous') nousLogin.signedOut()
      } catch (error) {
        context.notify('HQ couldn’t remove the saved sign-in. Remove it in Gateways. ' + (error instanceof Error ? error.message : ''))
      }
    },
    gatewayRemove: async ({ id: other }) => {
      if (!other || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(other) || windows.has(other)) throw new Error('Close that gateway’s window before removing it.')
      rosterPhotos.forget(other)
      const identity=JSON.stringify([other,accounts.base(other),accounts.identity(other)])
      const hosted=isHermesCloud(accounts.base(other))?accounts.base(other):undefined
      const removed=join(root,'gateways',other)
      const donated=alertScope(other)
      const removedPhone = phoneFile(removed, identity, safeStorage)
      assertPhoneIdle(removedPhone)
      const revoked=!mac || await forgetMacAccess(macFile(removed,identity,safeStorage),
        (path,init)=>accounts.session(other).authenticatedFetch(path,init))
      const pushRemoved=!macPush || await macPush.forget(other,async ({path,method,timeout})=>{
        if(identity!==identityFor(other)||windows.has(other)||method!=='DELETE')throw Error('The gateway changed.')
        return responseJSON(await accounts.session(other).authenticatedFetch(path,{
          method,redirect:'error',credentials:'omit',signal:AbortSignal.timeout(timeout??10000),
        }))
      })
      if (windows.has(other) || identity!==JSON.stringify([other,accounts.base(other),accounts.identity(other)]))
        throw Error('The gateway changed. Close its window and try again.')
      assertPhoneIdle(removedPhone)
      const local = accounts.isHQ(other)
      // Nothing may keep working for an account that is gone. Its Bots, chats and folders stay on this computer.
      if (local) await hqBots.stop()
      accounts.remove(other)
      if (local) {
        try { botStartup.remove(other) }
        catch { notify('HQ couldn’t remove its login item. Turn it off in your system settings.') }
      }
      hermesUpdates.forget(other)
      timings.forget(other)
      userDevices().forgetGateway(other)
      for (const context of windows.values()) context.emit({ kind: 'combinedTasksChanged', source: other })
      for (const window of windows.values()) { window.linked.invalidate(other); window.otherRequests.invalidate(other) }
      removedPhone.clear()
      notificationRoutes?.forget(other)
      pushGateways?.forget(other)
      donations.forget(donated)
      ownerSessionSync.delete(donated)
      roomPlaces.forget(other)
      void tileWidgets?.forget(identity).catch(() => console.warn('Could not remove the widget pictures.'))
      void tasksWidget?.forget(identity).catch(() => console.warn('Could not remove the widget’s tasks.'))
      shares.forget(other)
      gatewayTabs.accountsChanged()
      background.forget(other)
      together.sync(false)
      if (mac) try { macAlarms.forget(accountDigest(identity)) } catch { notify('Alarms set by this gateway could not be removed from this Mac.') }
      if(hosted&&desktopApp&&!accounts.list().gateways.some(g=>cloudHost(g.base)===cloudHost(hosted)))await cloudDesktop.signOut(hosted,cloud.portal.account).catch(()=>
        notify(onThisComputer('The gateway was removed, but its Hermes Desktop sign-in could not be deleted from this Mac.', process.platform)))
      await quitReminders?.forget(other).catch(() => console.warn('Could not remove task reminders.'))
      backgroundAlerts.forget(other)
      if (local) hqAlertContext = hqClosedAlerts = undefined
      forgetReader(other)
      if (local) notify('These Bots stopped. Their chats and folders stay on this computer and return if you run Bots here again.')
      if (!revoked) notify('Sharing stopped on this Mac. The gateway could not confirm removal.')
      if (!pushRemoved) notify('The gateway could not confirm removal of this Mac. Generic push alerts may continue.')
      const {rm}=await import('node:fs/promises')
      await rm(removed,{force:true,recursive:true})
      // Typed drafts and preferences live in the window's own storage.
      await session.fromPartition('persist:hq-desktop-'+other).clearStorageData().catch(() =>
        notify('The gateway was removed, but its typed drafts could not be deleted from this device.'))
      return accounts.list(id)
    },
    ...extensions,
    pluginAction:async q=>{
      try{return await extensions.pluginAction(q)}
      finally{if(q.change)pluginsChanged(q.profile)}
    },
    connectorHealth:connectorHealth(serviceRpc,localOwnerRoot,healthFile(dataRoot,safeStorage)),
    dashboardPages:dashboardManager(service,localOwnerRoot,dashboard.open,dashboard.restyle),
    gbrain:gbrainService(service, profile => claw ? undefined : localOwnerRoot(profile),
      profile => hermes.client(profile).request('plugins.list', {}), () => readOnly || deviceReadOnly),
    marketplace:market,
    marketReadme:market.readme,
    marketPicture:market.picture,
    managePlugin:async q=>{
      try{return await managePlugin(q)}
      finally{if(q.action==='confirm')pluginsChanged(q.profile)}
    },
    checkins:checkins(service,()=>Array.from(hermes.profiles.rows.keys())),
    deck:q=>{
      if(q.action==='sync')hermes.client(q.profile)
      return suggestions.apply(q)
    },
    reviewAppUpdate: () => updates?.review(),
    guideBookmark: (topic) => {
      if (!validGuideTopic(topic) || topic === guideBookmark) return
      writeFileSync(guideFile, topic, { mode: 0o600 })
      guideBookmark = topic
      for (const window of windows.values()) window.emit({ kind: 'guideBookmark', topic })
    },
    host: () => {
      let digest: string | undefined
      let gatewayName: string | undefined
      let account: { user: string; provider: string } | undefined
      if (id) {
        try { digest = favoriteAccountDigest(accounts, id) } catch {}
        try { gatewayName = accounts.name(id) } catch { gatewayName = 'Remote gateway' }
        try { account = accounts.identity(id) } catch {}
      }
      return {
        guideBookmark,
        appUpdate: updates?.phase,
        readOnly:readOnly || deviceReadOnly,forcedReadOnly,deviceReadOnly,
        attachmentLimitMB: attachmentLimit.read(),
        hardware: hardwareAccelerationEnabled(root),
        startupHardware,
        name: process.env.HQ_BOT_NAME || userInfo().username,
        machine: hostname().replace(/\.local$/, ''),
        system: process.getSystemVersion(),
        version: app.getVersion(),
        platform: process.platform,
        quitReminders:(!claw||!!ownTasks)&&!!quitReminders,
        tileWidgets:!claw&&!!tileWidgets,
        macPush:!!push,
        protectedPrompt:!!macNative,
        nativeWorkspace: hasWorkspace(),
        gatewayId: favoriteGatewayId,
        ...(id && accounts.sshRecord(id) && { sshPages: true }),
        favoriteAccountDigest: digest,
        pluginAccountScope: alertScope(id),
        gatewayName,
        canSwitchGateways: accounts.canSwitchGateways,
        remoteTasks: taskAccess,
        account,
        engine:claw ? 'openclaw' : undefined,
        ...(hq ? {harness:'hq' as const} : {}),
        ownBots: ownBots(),
        cloudAgent: id ? cloudAgentHost(accounts.base(id)) : undefined,
        clawCatalogs: claw?.catalogs,
        ...(claw?.can ? {hqCan:claw.can} : {}),
        gatewayPrefill: id ? undefined : takeGatewayPrefill(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }
    },
    favoriteStatus: async ({profile}) => {
      const owner = localOwnerRoot(profile)
      if (!owner || claw) throw Error('Choose a Hermes Bot on this gateway.')
      const report = await favoriteStatus(profile, hermes.profiles.rows.get(profile)?.path, id ? service : undefined)
      if (localOwnerRoot(profile) !== owner) throw Error('The selected Bot changed. Refresh Favorites.')
      return report
    },
    gatewayVersion: async () => claw ? claw.version : maintenance.hermesVersion(service),
    gatewayStatus: async () => gatewayStatus(await service({ profile: 'default', path: '/api/status', timeout: 15000 })),
    gatewayLogs: q => gatewayLogs(service, q),
    gatewayInfo: async ({ profile }) => {
      const home = hermes.profiles.rows.get(profile)?.path
      if (!home) throw new Error('Profile unavailable.')
      const contents = await readFile(join(home, 'gateway_state.json'), 'utf8').catch(() => null)
      if (!contents) return { platforms: [] }
      const state = record(JSON.parse(contents))
      return {
        version: string(state.code_version),
        status: string(state.gateway_state),
        platforms: Object.entries(record(state.platforms)).map(([label, entry]) => ({
          label,
          state: string(record(entry).state),
        })),
      }
    },
    terminalOpen: (q) => terminal.start(q),
    terminalClose: ({ id }) => terminal.close(id),
    hermesHelp: (q) => terminal.help(q),
    providerKey: (q) => hermes.providerKey(q),
    sessionControl: (q) => hermes.sessionControl(q),
    chatReport: (q) => hermes.chatReport(q),
    chatCommand: (q) => {
      if (claw || !q.sid || !hermes.hasChat(q.profile,q.sid)) throw Error('Open this conversation first.')
      return hermes.commands.run(q)
    },
    chatApproval: (q) => {
      if (claw || !q.sid || !hermes.hasChat(q.profile,q.sid)) throw Error('Open this conversation first.')
      return hermes.chatApproval(q)
    },
    commandHistory: ({profile,sid}) => !claw && sid && hermes.hasChat(profile,sid)
      ? hermes.commandHistory.list(profile,sid) : [],
    toolOutput:q=>hermes.outputs.read(q),
    screenShots:q=>hermes.shots!.command(q),
    screenCheck: async ({profile}) => {
      const status = await hermes.client(profile).request<import('../vendor/hermes/gateway-contract.generated').DisplayStatus>(
        'display.status', {profile}, 8000).catch(() => undefined)
      return checkScreenSetup(service,profile,status)
    },
    screenHealth: async ({profile}) => {
      if (claw || !hermes.profiles.rows.has(profile)) throw Error('Choose an available Bot.')
      return macScreen(await screenHealth(service))
    },
    screenSetup:async()=>{
      const {sha256,data}=await screenSetupArchive(app.isPackaged ? process.resourcesPath : join(app.getAppPath(),'assets'))
      return {sha256,file:await files.stage('hermes-hq-screen-setup.zip',data)}
    },
    modelContext:async({profile})=>{
      const info=await service({profile,path:'/api/model/info',timeout:12000})
      const tokens=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:undefined
      return {automatic:tokens(info.auto_context_length),configured:tokens(info.config_context_length),
        model:typeof info.model==='string'?info.model:undefined,provider:typeof info.provider==='string'?info.provider:undefined}
    },
    modelControls:q=>chat.modelControls(q),
    modelChange:q=>chat.modelChange(q),
    createProject: async q => {
      if (claw instanceof HQChat) return claw.createProject(q)
      try {
        return await createProject(q, { profiles: [...hermes.profiles.rows.keys()], service,
          chosen: path => { try { return !!files.chosenDirectory(path) } catch { return false } },
          request: (profile, method, params) => hermes.client(profile).request(method, params, 30000) })
      } finally {
        hermes.readCache.invalidateDomain('projects-meta')
        hermes.readCache.invalidateDomain('project-sessions')
      }
    },
    projectFolder: async q=>{
      if(!projectFolders)throw Error('Choose the folder on this computer.')
      return projectFolders.run(q)
    },
    moveProjectChat: q=>claw instanceof HQChat ? claw.moveProjectChat(q) : hermes.moveProjectChat(q),
    startChat: (q) => chat.startChat(q),
    sessionChange: (q) => chat.sessionChange(q),
    watchBoard:({board,cards})=>cards ? boardEvents.watchCards(cards) : boardEvents.watch(board),
    mcpPolicies:mcpPolicies(service,serviceRpc,localOwnerRoot),
    jobExtras:jobExtras(service,localOwnerRoot),
    safetyRules:safetyRules(service,localOwnerRoot),
    userDevice: q => {
      if (!device) return { offered: false }
      if (!hermes.profiles.rows.has(q.profile)) throw Error('Choose a Bot.')
      if (q.action === 'set') device.setMode(q.profile, q.on === true)
      const mode = device.mode(q.profile)
      return { offered: hermes.deviceBridge || mode !== 'unset', mode, gateway: accounts.name(id) }
    },
    agentMachines:agentMachines(service,()=>localOwnerRoot('default')),
    composio:q=>hq?hqBots.composio(q):composio.run(q),
    nous:q=>nous.run(q),
    mcpAccounts:q=>mcpAccounts.run(q),
    connectorDirectory:q=>connectors.run(q),
    linkWallet:q=>{
      if(!paymentsAvailable())throw Error(noPayments)
      return wallet.run(q)
    },
    vault:vaultManager(serviceRpc,localOwnerRoot,vaultChanged),
    onePassword:q=>passwords.run(q),
    providerSignIn: async (q) => {
      const result = await providerAuth.run(q)
      if (
        q.action === 'sign_out' ||
        q.action === 'disconnect' ||
        ((q.action === 'poll' || q.action === 'submit') && result.message === 'Signed in. Account list refreshed.')
      ) {
        hermes.readCache.invalidateDomain('misc')
        emit({ kind: 'usageChanged', profile: q.profile, accounts: true })
      }
      return result
    },
    providerRotation: async (q) => {
      const result = await providerRotation(service, q)
      if (q.edit) {
        hermes.readCache.invalidateDomain('misc')
        emit({ kind: 'usageChanged', profile: q.profile, accounts: true })
      }
      return result
    },
    providerPool: async (q) => {
      const result = await providerPool(service, q)
      if (q.edit) {
        hermes.readCache.invalidateDomain('misc')
        emit({ kind: 'usageChanged', profile: q.profile, accounts: true })
      }
      return result
    },
    browserCloud:({edit})=>browserCloud(service,edit,base=>watcher.checkViewers(base)),
    liveVoiceChoice:liveVoiceChoice(service,localOwnerRoot),
    browserPolicy:browserPolicy(service,localOwnerRoot,profile=>watcher.changing(profile)),
    watchConfig:({profile,change,sources,review})=>{
      hermes.client(profile)
      return watcher.config(profile,change,sources,review)
    },
    shells:q=>shells.command(q),
    browserActivity:({on})=>{
      if(claw)return
      if(on===true)hermes.client('default')
      const window=asking
      browserActivity.watch(on===true,window)
      if(on===true && window && window!==win?.webContents)followWindow(window)
    },
    watchBrowser:q=>{
      if(q.action==='start')hermes.client(q.profile)
      return watcher.command(q)
    },
    browserSnapshot:q=>browser.snapshot(q),
    browserLogin:q=>browser.login(q,profile=>hermes.client(profile)),
    browser: (q) => {
      if (claw && q.action === 'share' && q.enabled) throw Error('Sharing a browser page requires a Hermes gateway.')
      return browser.command(q)
    },
    browserHistory:q=>{
      if(q.action==='restore'){
        const identity=pages.identity(q.profile)
        browser.register(q.scope,{profile:q.profile,sid:q.sid},dataRoot,identity,q.signIns)
      }
      return pages.perform(q)
    },
    linkPreview: ({url})=>!app.isPackaged&&process.env.HQ_BOT_TEST_HOME ? {} : linkPreviews.lookup(url),
    placePicture: (view) => !app.isPackaged && process.env.HQ_BOT_TEST_HOME ? undefined : placePictures.get(view),
    cardPhoto: (request) => !app.isPackaged && process.env.HQ_BOT_TEST_HOME ? {} : productPhotos.get(request),
    screenOpen: ({ profile, id }) => screens.open(hermes.client(profile), profile, id),
    screenControl: ({ id, take, force }) => screens.control(id, take, force),
    screenClose: ({ id }) => screens.close(id),
    cancelSetup:({id:request})=>{
      if(!request||request!==setupId)return
      setupId=undefined
      chat.close()
      releaseGateway(id)
    },
    roster: async (q) => {
      if (q.restart || q.start) {utilities.closeViewers();macTasks.close();macAccess.pause();screens.close();words.close();void liveVoice.close();boardEvents.close();watcher.close();browserActivity.close();shells.lock();appGroups.close()}
      setupId=q.setupId
      const result = await chat.roster(q).finally(()=>{if(setupId===q.setupId)setupId=undefined})
      if (claw) {
        const viewOnly = result.some(bot => bot.gatewayReadOnly)
        if (viewOnly !== deviceReadOnly) {
          if (viewOnly) clawTools?.clear()
          deviceReadOnly = viewOnly
          for (const window of windows.values()) { window.linked.accessChanged(id); window.otherRequests.accessChanged() }
          utilities.send({kind:'utilityAccess',readOnly:readOnly||deviceReadOnly})
        }
      }
      else if(!readOnly){
        macAccess.start()
        void composio.reconcile().catch(()=>{})
        void transfer.sweep()
      }
      if (!claw) phone.resume()
      if (id) gatewayStage('roster-ready')
      shortcutProfiles = result.filter(bot => !bot.members).map(bot => bot.id)
      if (!profiles) return result
      const agents = profiles.apply(result)
      visibleAgents.clear()
      for (const agent of agents) if (!agent.hidden && !agent.members) visibleAgents.add(agent.id)
      return agents
    },
    preview: (q) => claw ? claw.preview(q) : hermes.preview(q.profile),
    open: async (q) => {
      const result = await chat.open(q)
      if (result.subscriptionOnly) return result
      if (q.showCards && !claw && !result.readonly && !result.archived && writableEndpointOwner(q.profile)) {
        void cards.announce(q.profile).catch(() => {})
        void suggestions.announce(q.profile).catch(() => {})
      }
      if(result.sid && !result.reuseHistory)result.rows=answers.rows(q.profile,result.sid,result.rows,!!result.next)
      if (id) gatewayStage('chat-ready')
      return result
    },
    replyAudience: q=>claw ? true : hermes.replyAudience(q),
    replyRetry: q=>claw ? undefined : hermes.replyRetry(q),
    verifySession: q => claw ? false : hermes.verifySession(q),
    history: async (q) => {
      const page=claw ? await claw.history(q) : await hermes.history(q)
      if(page.rows.length){
        const end=page.rows[page.rows.length-1].time
        page.rows=answers.rows(q.profile,q.sid,page.rows,!!page.next).filter(r=>!r.id.startsWith('request:') || r.time<=end)
      }
      return page
    },
    searchMessages: (q) => {
      if(claw)throw Error('This gateway includes message results in its chat list.')
      return searchMessages(service,listSessions,q)
    },
    sessions: (q) => {
      // OpenClaw's stored listing already includes active chats.
      if (q.scope === 'history') return claw ? claw.sessions({ ...q, scope: 'stored' }) : botHistory(listSessions, q)
      const read = () => claw ? claw.sessions(q) : listSessions(q)
      // Which chats are running is only true now, so it is never kept.
      return q.query || q.scope === 'live' ? read() : offline.page('sessions', q.profile, JSON.stringify([q.scope ?? '', q.cursor ?? '']), read)
    },
    branch: async (q) => {
      if (!(claw instanceof HQChat)) return hermes.branch(q)
      const result = await claw.branch(q)
      sessionsChanged()
      return result
    },
    withdrawQueued:q=>withdrawQueued(hermes,q),
    withdrawSend:q=>withdrawSend(hermes,q),
    steerQueued:q=>steerQueued(hermes,q),
    steerReceipt:q=>steerReceipt(hermes,q),
    rename: async q => { const result = await chat.rename(q); sessionsChanged(); return result },
    reactionSetting:async({profile,sid,on})=>{
      if(typeof on!=='boolean'||!hermes.hasChat(profile,sid))throw Error('Open a chat before changing reactions.')
      await hermes.client(profile).request('config.set',{key:'display.message_reactions',value:String(on),session_id:sid})
    },
    groupControl:q=>appGroups.isApp(q.id)?appGroups.control(q):groupControls.perform(q),
    appGroup:q=>appGroups.perform(q),
    channelSetup:channelSetup(service),
    skillInfo:q=>serviceSettings.skillInfo(service,q),
    skillHub:skillHub(service),
    lockSkill:q=>serviceSettings.lockSkill(service,q),
    serverFilters:q=>serviceSettings.serverFilters(service,q),
    saveFilters:q=>serviceSettings.saveFilters(service,q),
    toolsetUsage:q=>serviceSettings.toolsetUsage(service,q),
    toolOptions:q=>serviceSettings.toolOptions(service,q),
    toolModels:q=>serviceSettings.toolModels(service,q),
    skillList:q=>serviceSettings.skillList(service,q),
    startToolSetup:q=>serviceSettings.startToolSetup(service,q),
    toolSetupStatus:q=>serviceSettings.toolSetupStatus(service,q),
    changeTool:q=>serviceSettings.changeTool(service,q),
    terminalBackends:q=>terminalBackends(service,q),
    setTerminalBackend:q=>setTerminalBackend(service,q),
    toolJob:q=>serviceSettings.toolJob(service,q),
    computerUse:q=>serviceSettings.computerUse(service,q),
    grantComputerUse:q=>serviceSettings.grantComputerUse(service,q),
    videoReady:q=>serviceSettings.videoReady(service,q),
    endpoints:q=>serviceSettings.endpoints(service,q,endpointOwner),
    editEndpoint:q=>serviceSettings.editEndpoint(service,q,writableEndpointOwner),
    changeEndpoint:q=>serviceSettings.changeEndpoint(service,q,writableEndpointOwner),
    skillContent:async({profile,name})=>{
      if(typeof name!=='string'||!name||name.length>256||/[\/\\\x00-\x1F]/.test(name)||name==='.'||name==='..')throw Error('Choose an installed skill.')
      const info=await service({profile,path:'/api/skills/content',query:{name}})
      if(typeof info.content!=='string')throw Error('Skill details are unavailable.')
      return info.content
    },
    settingsIndex: async ({ profile }) => {
      if (claw) throw Error('Choose a Hermes gateway.')
      if (id) return schemaIndex(await service({profile, path: '/api/config/schema', includeDefaultProfile: true}))
      const {fields} = await localAgent.agentConfig({profile})
      return fields.map(({key, description}) => ({key, description}))
    },
    skillReview:skillReview(service),
    learningGraph:async({profile})=>learningGraph(await service({profile,path:'/api/learning/graph'})),
    learningRecord:async({profile,id})=>{
      if(!id||typeof id!=='string'||id.length>2048)throw Error('Choose a record in Star Map.')
      const result=await service({profile,path:'/api/learning/node',query:{id}})
      if(result.id&&result.id!==id||typeof result.content!=='string')throw Error('Refresh Star Map to review this record.')
      return result.content
    },
    clawLive:q=>{
      if(!clawTools)throw Error('Choose an OpenClaw gateway.')
      return clawTools.stream(q)
    },
    clawUpdates: ({ profile }) => {
      if (!clawTools) throw Error('Choose an OpenClaw gateway.')
      return clawTools.updateNotices(profile)
    },
    clawAttention: ({ profile }) => {
      if (!clawTools) throw Error('Choose an OpenClaw gateway.')
      return clawTools.attention(profile)
    },
    clawJob:q=>{
      if(!clawTools)throw Error('Choose an OpenClaw gateway.')
      return clawTools.job(q)
    },
    clawTool:q=>{
      if(!clawTools)throw Error('Choose an OpenClaw gateway.')
      return clawTools.run(q)
    },
    clawAsk:q=>{
      if(!clawTools)throw Error('Choose an OpenClaw gateway.')
      return clawTools.ask(q)
    },
    clawFrame:q=>{
      if(!clawTools)throw Error('Choose an OpenClaw gateway.')
      return clawTools.frame(q)
    },
    clawCommands:q=>{
      if(!claw)throw Error('Choose an OpenClaw gateway.')
      return claw.commands(q)
    },
    clawSide:q=>{
      if(!claw)throw Error('Choose an OpenClaw gateway.')
      return claw.side(q)
    },
    clawSession:async q=>{
      const owner=claw
      if(!owner)throw Error('Choose an OpenClaw gateway.')
      const done=await clawSession(new ClawPage(q.profile,owner.tools(q.profile),clawWindow!,()=>!readOnly&&!deviceReadOnly),q,row=>sessionRow(row,false))
      // List a new chat before it opens, so it opens under its own title. The chat itself already exists.
      if(done.sid)await owner.sessions({profile:q.profile}).catch(()=>undefined)
      return done
    },
    clawTheme:q=>{
      if(!claw?.catalogs?.themes)throw Error('Gateway theme sync is unavailable.')
      return gatewayTheme(new ClawPage(q.profile,claw.tools(q.profile),clawWindow!,()=>!readOnly&&!deviceReadOnly),q.save)
    },
    clawRead:q=>{
      if(!claw)throw Error('Choose an OpenClaw gateway.')
      return claw.readSection(q)
    },
    clawAnalytics: q => {
      if (!claw) throw Error('Choose an OpenClaw gateway.')
      return claw.analytics.read(claw.tools(q.profile), q)
    },
    clawUsageDetail: q => {
      if (!claw) throw Error('Choose an OpenClaw gateway.')
      return claw.analytics.detail(claw.tools(q.profile), q)
    },
    clawUsage: q => {
      if (!claw) throw Error('Choose an OpenClaw gateway.')
      return claw.usageLimits(q)
    },
    shareDebugReport:q=>shareDebugReport(service,q),
    maintenanceCheck:q=>maintenance.checkUpdate(service,q.force===true,q.summary===true),
    maintenanceReceipt:()=>maintenance.lastUpdate(service),
    maintenanceStatus:q=>maintenance.operationStatus(service,q),
    maintenanceRun:async q=>{
      const run=await maintenance.runMaintenance(service,q)
      if(run.operation==='hermes-update')hermesUpdates.adopt(id,run,q.review)
      return run
    },
    maintenanceChange:q=>maintenance.changeUpdate(service,q),
    billing:q=>billing(hermes,q.profile),
    waitingChats: () => claw instanceof HQChat ? claw.waiting() : hermes.waiting.read(),
    jobAttention: q => claw ? claw.jobAttention(q.profiles) : hermesJobs(hermes, q.profiles),
    gatewayUsage:q=>{
      const roster=[...hermes.profiles.rows.keys()].map(profile=>[profile,localOwnerRoot(profile)] as const)
      return maintenance.usage(service,q.days,roster.map(([profile])=>profile),
        ()=>roster.length===hermes.profiles.rows.size && roster.every(([profile,owner])=>!!owner&&owner===localOwnerRoot(profile)))
    },
    mergedChats:q=>mergedChats(service,q),
    projectReview:q=>reviewProject(service,q),
    chatPulls:q=>chatPulls(service,q),
    foundFolders:q=>claw?[]:foundFolders.list(q.profile),
    projectRepository:q=>projectRepository(service,q),
    projectCheckout:async q=>{
      await savedProjectFolder(q)
      return projectCheckout(service,q)
    },
    codingHistory:q=>{
      hermes.client(q.profile)
      return codingHistory(service,q)
    },
    projectAutoLink:async q=>{
      await savedProjectFolder(q)
      return linkProjectFolder(service,q)
    },
    projectReviewChange:async q=>{
      if(q.kind!=='mark')await savedProjectFolder(q)
      await updateProjectReview(service,q)
    },
    readMark:q=>{
      hermes.client(q.profile)
      const scope=syncScope(q.profile,!!q.intent)
      return gatewayReadMark(service,q,()=>hermes.mainSession(q.profile),
        ()=>!!scope&&scope===syncScope(q.profile,!!q.intent))
    },
    sessionAction: async q => { const result = await chat.sessionAction(q); sessionsChanged(); return result },
    cancelUpload: (q) => uploads.cancel(q),
    sendGroup: (q) => {
      if (approvalRequest(q.text)) throw Error(accessMessage)
      return recovery.track(q, () => uploads.prepare(q, upload => {
        const client = hermes.client('default')
        if (!appGroups.isApp(q.sid)) return files.sendGroup(client, q, upload, () => files.roomMemo(client, q, service,
          gatewayUpload(hermes, remoteRequest), () => !upload?.signal.aborted && !appGroups.isApp(q.sid) && hermes.peekClient('default') === client, upload))
        const current = () => !upload?.signal.aborted && appGroups.isApp(q.sid) && hermes.peekClient('default') === client
        return appGroups.driver.send(q, () => files.roomMemo(client, q, service,
          gatewayUpload(hermes, remoteRequest), current, upload), upload)
      }), warnRecovery)
    },
    getGroupFile: (q) => files.getGroupFile(hermes.client('default'), q),
    send: (q) => {
      outbox.expect(q)
      // A page's own prompt has no bubble, so it leaves nothing to recover.
      if (q.page?.hidden) return chat.send(q)
      return recovery.track(q, assigned => {
        outbox.handoff(q)
        return uploads.prepare(q, upload => chat.send(q, assigned, upload))
      }, warnRecovery)
    },
    orderCheckout:async q=>{
      if(!canWriteAccount())throw Error('Reopen the original order.')
      if(!claw)await cards.verify(q.profile, 'order')
      const url=await orderCheckout(chat,q)
      if(!canWriteAccount())throw Error('Reopen the original order.')
      await shell.openExternal(url)
    },
    cardAccess: q => cards.report(q.profile, q.repair === true),
    // Suggestion states and card support checks belong to the Hermes add-on.
    answerCard: claw ? cardAnswers(claw, recovery, warnRecovery, undefined, canWriteAccount)
      : cardAnswers(hermes, recovery, warnRecovery, suggestions, canWriteAccount, cards),
    startSuggestion: startSuggestion(hermes, service, recovery, warnRecovery, suggestions, canWriteAccount),
    dismissQuestionCard: q => {
      if (!chat.hasChat(q.profile, q.sid)) throw Error('Reopen the original conversation first.')
      answers.dismissCard(q)
    },
    recoveryList: () => recovery.list(),
    outbox: q => {
      const items = outbox.perform(q)
      if (q.action === 'remove') syncDraftUploads()
      return items
    },
    outboxDraft: q => outbox.draft(q),
    memoTakes: q => memoTakes.perform(q),
    memoTake: q => memoTakes.open(q),
    recoveryRemove: ({ id, profile }) => { recovery.dismiss(id, profile); syncDraftUploads() },
    recoveryDraft:({profile,id})=>recovery.draft(profile,id),
    recoveryReview:q=>claw ? claw.review(recovery,q) : delivery.review(q.profile,q.sid),
    recoveryCheck:q=>claw ? claw.check(recovery,q) : delivery.check(q.profile,q.id),
    connectionCard: (q) => hermes.connectionCard(q),
    answer: async(q) => {
      if (q.dismiss && q.type !== 'clarify') throw Error('Only a question can be dismissed.')
      if (q.managerTicket) {
        if (claw || !canWriteAccount()) throw Error('Reopen the original request.')
        const value = passwords.consume(q.managerTicket,q.profile,hermes.managerPrompt(q))
        q = {...q,managerTicket:undefined,value}
      } else if (q.type==='secret' && /\x1dhermes-hq:|\\u001dhermes-hq:/i.test(q.value)) {
        throw Error('Use the reviewed password manager action.')
      }
      if (q.nativeInput) {
        if (q.nativeInput!==true || claw || !canWriteAccount()) throw Error('Reopen the original request.')
        const value = await readProtected(hermes,id,q,false)
        if (value===undefined) return {cancelled:true}
        if (!canWriteAccount()) throw Error('Reopen the original request.')
        q={...q,nativeInput:undefined,value}
      }
      if(!claw && q.profile.startsWith('room:'))return appGroups.answer(q)
      const result=await answers.answer(q)
      if(!result.remaining?.length)alerts.clear({profile:q.profile,sid:q.sid,eventId:'request:'+q.id+':'+q.generation})
      return result
    },
    saveRule:q=>hermes.saveRule(q),
    instructions:q=>instructions.perform(q),
    photo:async q=>{
      try{return await hermes.profiles.photo(q)}
      finally{hermes.invalidateProfiles(q.profile)}
    },
    changeBotHandle:async q=>{
      const {profile,next}=q
      if(live.size||writing>1||appGroups.driver.busy)
        throw Error('Finish pending changes and live activity before changing a handle.')
      phone.assertIdle(profile)
      if(!hermes.profiles.rows.has(profile))throw Error('Refresh Bots before changing this handle.')
      if(recovery.list().some(r=>r.profile===profile)||outbox.list().some(r=>r.profile===profile)||memoTakes.list().some(r=>r.profile===profile)||continuity.index().some(r=>r.profile===profile)||
         instructions.perform({action:'read',profile}))
        throw Error('Resolve unconfirmed messages, draft attachments and unsaved instructions for this Bot first.')
      changingHandle=true
      try{
        mkdirSync(join(dataRoot,'profiles'),{recursive:true,mode:0o700})
        const bot=await hermes.profiles.changeHandle(q,async request=>{
          await appGroups.assertMemberIdle(profile,true)
          return service(request)
        })
        alerts.clear({profile,includeReminders:true})
        hermes.forgetProfile(profile,next)
        foundFolders.forget(profile)
        foundFolders.forget(next)
        if (device) userDevices().forgetBot(id,profile,next)
        library.forget(profile)
        // Neither a later reuse of the old handle nor an earlier use of the
        // new one should unlock website sessions, attachments or cached tools.
        let cleanupFailed=false
        for(const handle of [profile,next]){
          const revision=randomUUID()
          utilities.closeViewers(handle)
          shortcuts.invalidateProfile(shortcutWindow, handle)
          generations.set(handle,revision)
          try{writeFileSync(generationFile(handle),revision,{mode:0o600})}
          catch{cleanupFailed=true}
        }
        try{continuity.forget(profile);await offline.forget(profile)}catch{cleanupFailed=true}
        references.forget(profile)
        try{hermes.commandHistory.forget(profile)}catch{cleanupFailed=true}
        return {bot,cleanupFailed}
      }finally{changingHandle=false}
    },
    deleteBot:async q=>{
      const {profile}=q
      if(live.size||writing>1||appGroups.driver.busy)throw Error('Finish live activity and pending changes before deleting a Bot.')
      phone.assertIdle(profile)
      changingHandle=true
      try{
        const exists=await hermes.profiles.canRemove(q)
        const identity=pages.identity(profile)
        const fresh=randomUUID()
        mkdirSync(join(dataRoot,'profiles'),{recursive:true,mode:0o700})
        const marker=generationFile(profile)
        if(exists){
          await appGroups.assertMemberIdle(profile,false)
          try{
            const result=await service({profile,path:'/api/profiles/'+encodeURIComponent(profile),method:'DELETE',purpose:'native-profile-registry',timeout:60000})
            if(result.ok===false||result.success===false)throw Error('The gateway did not remove this Bot.')
          }catch(e){
            if(!(e instanceof GatewayHttpError&&e.status===404))throw e
            if(await hermes.profiles.canRemove(q))throw Error('This gateway does not support deleting Bots.')
          }
        }
        utilities.closeViewers(profile)
        shortcuts.invalidateProfile(shortcutWindow, profile)
        generations.set(profile,fresh)
        alerts.clear({profile})
        hermes.forgetProfile(profile)
        foundFolders.forget(profile)
        if (device) userDevices().forgetBot(id,profile)
        let cleanupFailed=false
        for(const work of [
          ()=>writeFileSync(marker,fresh,{mode:0o600}),
          ()=>library.forget(profile),()=>instructions.forget(profile),()=>recovery.forget(profile),()=>outbox.forget(profile),()=>memoTakes.forget(profile),()=>continuity.forget(profile),()=>offline.forget(profile),()=>references.forget(profile),()=>hermes.commandHistory.forget(profile),()=>pages.forget(identity),
          ()=>browser.forget(profile,dataRoot,identity),
        ])try{await work()}catch{cleanupFailed=true}
        const groupsLeft=!!claw||await appGroups.forgetMember(profile)
        return {removed:true,cleanupFailed,groupsLeft}
      }finally{changingHandle=false}
    },
    create: q => hermes.createBot(q),
    edit: async (q) => {
      try{
        if(!profiles)return await hermes.profiles.edit(q)
        const agent = await profiles.save(q.profile,q.changes,()=>claw!.updateIdentity(
          q.profile,q.changes,()=>!readOnly&&!deviceReadOnly,async()=>{if(!hq)await approveDevice('gatewayEdit')}))
        if (agent.hidden || agent.members) visibleAgents.delete(agent.id)
        else visibleAgents.add(agent.id)
        return agent
      }
      finally{hermes.invalidateProfiles(q.profile)}
    },
    configure: async (q) => {
      try{return await hermes.profiles.configure(q)}
      finally{hermes.invalidateProfiles(q.profile)}
    },
    folderOpen: async ({ profile, sid, projectId, startAt, favorite }) => {
      if (favorite) {
        if (claw || sid || projectId) throw Error('Choose a Favorites folder on a Hermes gateway.')
        return favoriteFolders.request(profile, startAt, favorite)
      }
      const hint=folderHint(startAt)
      if(startAt&&!hint)throw Error('Choose an available folder.')
      if (!hermes.profiles.rows.has(profile)) throw new Error('Choose an available profile.')
      if(remoteFolders){
        if(sid&&!hermes.hasChat(profile,sid))throw Error('Open this Bot’s chat first.')
        const path=projectId?projectDirectory(await hermes.project(profile,projectId)):sid?hermes.chatDirectory(profile,sid):undefined
        if(projectId&&!path)throw Error('This project has no working folder.')
        if(!projectId&&hint&&hint!==path){
          if(!await approveRemoteFolder(profile,hint))return
          if(!hermes.profiles.rows.has(profile)||(sid&&!hermes.hasChat(profile,sid)))
            throw Error('Open this Bot’s chat first.')
          return remoteFolders.open(profile,sid,hint)
        }
        return remoteFolders.open(profile,sid,path||undefined)
      }
      const result = await dialog.showOpenDialog(win!, {
        title: say('Choose a folder to browse'),
        buttonLabel: say('Browse'),
        properties: ['openDirectory'],
        defaultPath: projectId ? projectDirectory(await hermes.project(profile,projectId)) :
            absoluteFolder(hint)?hint:sid ? hermes.chatDirectory(profile, sid) : undefined,
      })
      if (result.canceled || !result.filePaths[0]) return
      return folders.open(profile, result.filePaths[0])
    },
    referenceList: q=>references.list(q),
    referencePick: q=>references.pick(q),
    referenceReview: q=>references.review(q),
    folderClose: ({ grant }) => (remoteFolders??folders).clear(grant),
    folderPreview: async (q) => {
      if(remoteFolders)return remoteFolders.preview(q)
      const path = await folders.file(q)
      const preview = await files.inspectTile(path,true,folders.root(q))
      if (path !== (await folders.file(q))) throw new Error('Choose the file again.')
      return { ...preview, path }
    },
    folderReveal: async (q) => shell.showItemInFolder(await folders.file(q)),
    folderRead: (q) => (remoteFolders??folders).list(q),
    folderChanges: (q) => (remoteFolders??folders).changes(q),
    folderDiff: (q) => (remoteFolders??folders).diff(q),
    defaultFolder: async ({action,path,profile='default'})=>{
      if(claw)throw Error('Choose a Hermes gateway.')
      const file=folderSetting(profile)
      if(action==='read')return readDefaultFolder(profile)
      if(action==='clear'){
        await rm(file,{force:true})
        return ''
      }
      if(action!=='choose')throw Error('Choose a folder.')
      let folder=''
      const hint=folderHint(path)
      if(remoteFiles){
        if(!hint)throw Error('Enter a full gateway folder path.')
        folder=hint
      }else{
        const chosen=await dialog.showOpenDialog(win!,{properties:['openDirectory'],defaultPath:absoluteFolder(hint)?hint:undefined})
        if(chosen.canceled||!chosen.filePaths[0])return
        folder=await realpath(chosen.filePaths[0])
      }
      const checked=await checkDefaultFolder(profile,folder)
      if(!checked||!folderHint(checked)||file!==folderSetting(profile))throw Error('This folder changed. Choose it again.')
      await writeFile(file,JSON.stringify(checked),{mode:0o600})
      return checked
    },
    pick: async ({ folder, showHidden }) => {
      const result = await dialog.showOpenDialog(win!, {
        properties: folder && showHidden
          ? ['openDirectory', 'multiSelections', 'showHiddenFiles']
          : [folder ? 'openDirectory' : 'openFile', 'multiSelections'],
      })
      return Promise.all(result.filePaths.map((f) => files.choose(f)))
    },
    stage: ({ name, data }) => files.stagePicked(name, data),
    inspect: ({ path }) => files.inspect(path),
    mediaThumb:q=>files.videoThumbnail(q),
    mediaClose:q=>media.release(q.ticket),
    webVideoOpen:q=>webVideos.open(q.url),
    webVideoSave:q=>webVideos.save(q.url,async name=>{
      const owner=askingWindow()
      if(!owner||owner.isDestroyed())return
      const {filePath}=await dialog.showSaveDialog(owner,{defaultPath:join(app.getPath('downloads'),safeName(name)),
        properties:['showOverwriteConfirmation','createDirectory']})
      return filePath
    }),
    memoAudio:q=>media.memoAudio(q.ticket),
    mediaWindow:q=>media.detach(q),
    fileExport:({token,share})=>exportFile(opened.name(token),()=>opened.bytes(token),share,false,path=>opened.saveCopy(token,path)),
    filePreview:q=>documents.request(q),
    fileRelease:({token})=>{documents.close(token);opened.close(token)},
    linkedNote:({token,href})=>opened.note(token,href),
    savePhoto:async({data,name,share})=>{
      if(!(data instanceof ArrayBuffer)||data.byteLength>25*1024*1024||
        Buffer.from(data,0,Math.min(8,data.byteLength)).toString('hex')!=='89504e470d0a1a0a')
        throw Error('Use a PNG photo up to 25 MB.')
      const filename=safeName(name).replace(/(?:\.png)?$/i,'')+'.png'
      return exportFile(filename,async()=>new Uint8Array(data),share,true)
    },
    showFile: async ({ path }) => shell.showItemInFolder(await files.validate(path)),
    notices: async () => {
      const root=app.getAppPath()
      if(app.isPackaged)return readFile(join(root,'THIRD-PARTY-NOTICES.txt'),'utf8')
      const files=['THIRD_PARTY.md','src/hq/LICENSE','vendor/hermes/LICENSE','src/components/terminal/fonts/LICENSE.txt']
      return (await Promise.all(files.map(path=>readFile(join(root,path),'utf8')))).join('\n\n')
    },
    // The page itself cannot read the clipboard. A Paste button asks for its text once.
    // Fixtures start on a new Mac every time. Only the arrival's own test asks for it.
    arrival: () => (!testing || !!process.env.HQ_BOT_TEST_ARRIVAL) && firstRun.claim(),
    clipboardImage: async () => {
      const owner = askingWindow()
      if (!owner || owner.isDestroyed() || !owner.isFocused()) throw Error('Return to HQ to paste.')
      for (const item of await clipboard.read()) {
        if (!item.types.includes('image/png')) continue
        const image = await item.getType('image/png')
        return image.size && image.size <= 40 * 1024 * 1024 ? new Uint8Array(await image.arrayBuffer()) : undefined
      }
      return undefined
    },
    clipboardText: async () => {
      const owner = askingWindow()
      if (!owner || owner.isDestroyed() || !owner.isFocused()) throw Error('Return to HQ to paste.')
      return clipboard.readText()
    },
    external: async ({ url, browser }) => {
      const link = new URL(url)
      if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password)
        throw new Error('Only web links can open in your browser.')
      await linkBrowsers.open(link.href, browser)
    },
    linkBrowsers: () => linkBrowsers.list(),
    desktopTheme: async ({ gateway }) => {
      const row = gateway && accounts.list().gateways.find(item => item.id === gateway)
      if (typeof gateway !== 'string' || (gateway && (!row || row.engine))) throw Error('Choose a Hermes gateway.')
      if (hermesUpdates.locked(gateway)) throw Error(readOnlyMessage)
      if (!gateway && !windows.has('')) throw Error('Open Local Hermes first.')
      return addDesktopTheme(hermesUpdates.http(gateway), () => readFile(join(__dirname, 'hermes-hq-theme.js'), 'utf8'))
    },
    shareTable:async({rows})=>{
      if(!Array.isArray(rows)||!rows.length||!rows[0]?.length||rows.some(row=>
        !Array.isArray(row)||row.length!==rows[0].length||row.some(value=>typeof value!=='string')))
        throw Error('Open a table before sharing it.')
      const data=Buffer.from(replyCSV(rows))
      if(data.length>12*1024*1024)throw Error('This table is too large to share. Save the CSV file instead.')
      return exportFile('Table.csv',async()=>data,true)
    },
    shareText: async ({text,chooseFile})=>{
      const owner=askingWindow()
      if(process.platform!=='darwin'||!owner||owner.isDestroyed()||!owner.isVisible())throw Error('Open the app to share this text.')
      if(typeof text!=='string'||!text.trim())throw Error('There is no text to share.')
      if(Buffer.byteLength(text)>4*1024*1024)throw Error('This is too long for the system share menu. Export a file instead.')
      // The picker is the only source of a path. Never resolve a tool's file hint.
      if(chooseFile === true){
        const picked=await dialog.showOpenDialog(owner,{title:say('Choose a file to share with this draft'),properties:['openFile']})
        if(picked.canceled || !picked.filePaths.length || owner.isDestroyed() || !owner.isVisible())return
        new ShareMenu({texts:[text],filePaths:picked.filePaths}).popup({window:owner})
      } else new ShareMenu({texts:[text]}).popup({window:owner})
    },
    export: async ({ name, content }) => {
      const result = await dialog.showSaveDialog(askingWindow()!, {
        defaultPath: join(app.getPath('downloads'), safeName(name)),
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      })
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, content, { mode: 0o600 })
      return true
    },
    reminderSchedule:({rows})=>{
      if(claw&&!ownTasks||!quitReminders||!Array.isArray(rows)||rows.length>120)throw Error('Reminder scheduling is unavailable.')
      return quitReminders.for(id).refresh(rows).then(result=>{deliverAlert();return result})
    },
    liveProgress:value=>{
      if(!win||win.isDestroyed())return
      menuBar?.publish(id,readProgress(value),{
        name:id?accounts.name(id):thisComputer(process.platform),show:()=>show(),command:action=>emit({kind:'navigate',action}),
        open:row=>{
          show()
          emit({kind:'navigate',profile:row.profile,...(row.kind==='job'?{action:'need.job',item:row.job}:{action:'chat',sid:row.sid})})
        },
      })
    },
    liveProgressChoice:q=>{
      if(!menuBar)throw Error('Menu bar progress is available on Mac.')
      return menuBar.settings(q&&('on' in q||'grouped' in q)?q:undefined)
    },
    resetReminder:({q,ids})=>{
      if(!Array.isArray(ids)||ids.length>200||ids.some(v=>typeof v!=='string'||v.length>512))throw Error('Choose a reset reminder.')
      return resetReminders.run(alertScope(id),q,ids)
    },
    notificationAccess:async({action})=>{
      if(action!=='status'&&action!=='open')throw Error('Choose a notification setting.')
      if(action==='open'){
        if(!desktopApp)throw Error('Open notification settings on this computer.')
        await shell.openExternal(notificationPane(alertAccess?.app))
      }
      return {app:app.name,status:await alertAccess?.permission().catch(()=>'unavailable' as const)??'unavailable'}
    },
    macPush:({action})=>{
      if(!push||!pushGateways)throw Error('This build does not support Apple push notifications.')
      if(action==='status')return pushGateways.status(id)
      if(action==='check')return pushGateways.check(id)
      if(action!=='disable'&&action!=='enable')throw Error('Choose a notification setting.')
      return pushGateways.set(id,action==='enable')
    },
    notify: (n)=>{
      // Its own viewer already shows the page that waits.
      if(n.open==='browser'&&utilities.watching('watchBrowser',n.profile))return
      if(reminderClaims.claim(id,n)&&!push?.covers(n))alerts.send(n)
    },
    alertFaces:({faces:rows})=>faces.put(rows),
    clearNotices:(target)=>alerts.clear(target),
    attachmentLimit: ({ mb }) => {
      attachmentLimit.set(mb)
      for (const window of windows.values()) window.emit({ kind: 'attachmentLimit', mb })
    },
    hardware: async ({ enabled }) => {
      if (enabled) await import('node:fs/promises').then((fs) => fs.rm(hardwarePath, { force: true }))
      else chooseSoftwareRendering(root)
      const current = hardwareAccelerationEnabled(root)
      for (const window of windows.values()) window.emit({ kind: 'hardware', enabled: current })
    },
    relaunch: () => {
      app.relaunch({ args: process.argv.slice(1).filter(arg => arg !== loginFlag) })
      app.quit()
    },
    stageMemo:({data,wave,transcript})=>files.memo(data,memoMeta(data,wave,transcript)),
    speechClip:q=>gatewaySpeech(service,q),
    macSpeech:q=>{
      if(!mac)throw Error('This voice is available on Mac.')
      return macSpeech(q)
    },
    textLanguage:async q=>mac?textLanguage(q):undefined,
    speechLanguages:async()=>windowsApp?spokenLanguages:speechLanguages(app.isPackaged),
    elevenLabsVoices:({profile})=>elevenLabsVoices(service,profile),
    microphoneAccess:q=>microphoneAccess(q?.open),
    macShortcut: q => shortcuts.fromWindow(shortcutWindow, q),
    macShare: q => {
      if (!mac) throw Error('Use the Mac Share menu.')
      if (q.action === 'pins') {
        pinnedChats = sharePins(q.pins)
        return Promise.resolve({})
      }
      return shares.run(id, q, {
        root: dataRoot,
        files,
        writable: canWriteAccount,
        owner: shareOwner,
        chats: shareChats,
        thumbnail: async path => (await nativeImage.createThumbnailFromPath(path, { width: 144, height: 144 })).toDataURL(),
        move(other) {
          if (other === id || (other !== '' && !accounts.list(id).gateways.some(row => row.id === other)))
            throw Error('Choose a different saved gateway.')
          openDesktop(other)
        },
      })
    },
    dockIcon:q=>{
      if (!dockIcon) throw Error('Dock icons are only available on a Mac.')
      return dockIcon.run(q)
    },
    macTasks:q=>{
      if(!mac||claw)throw Error('Import reminders from Tasks on a Hermes gateway.')
      return macTasks.run(q)
    },
    macAccess:async q=>{
      if(!mac||claw)throw Error('Device Access needs a Hermes connection on Mac.')
      const view=await macAccess.run(q)
      if(q.action==='discard'||q.action==='compose')alerts.clear(clearDraft(q.id))
      return view
    },
    phone:q=>phone.run(q),
    liveVoice:q=>liveVoice.run(q),
    liveAccess:q=>liveAccess(service,q),
    geminiModels:q=>geminiModels(service,q),
    saveLiveAccess:q=>saveLiveAccess(service,q),
    speechToText:q=>speechToText(service,q),
    saveSpeechToText:q=>saveSpeechToText(service,q),
    liveWords:q=>{
      if(claw&&q.action==='start'&&q.source!=='mac')throw Error(hq ? 'These chats recognize speech on this computer only.' : 'OpenClaw chats recognize speech on this computer only.')
      return words.run(q)
    },
    languageModel:q=>windowsApp?speechModels.status(q):languageModel(app.isPackaged,q),
    talkTiming: async ({ profile }) => {
      const config = await service({ profile, path: '/api/config', includeDefaultProfile: true, timeout: 3500 })
      return {...talkTiming(record(config.voice)),barge:bargeSettings(record(config.voice)),
        ...(typeof record(config.voice).auto_tts==='boolean'?{readsReplies:record(config.voice).auto_tts as boolean}:{}),
        ...(record(config.stt).enabled===false?{speechToTextOff:true}:{})}
    },
    speechStatus:({profile})=>speechAvailability(service,profile),
    transcribe: ({ profile, data,mime='audio/webm',relay }) => {
      if (!hermes.profiles.rows.has(profile)) throw new Error('Unknown profile.')
      if(id&&!relay)throw Error('Choose gateway transcription in Voice & microphone first.')
      if(relay)return gatewayTranscript(service,profile,data,mime)
      return transcribe(profile, data,mime)
    },
  }

  // A separate Settings window can start a session. Closing it skips the page's own cleanup.
  const windowSessions = new Map<Electron.WebContents, Map<string, () => void>>()
  function endWithWindow(sender: Electron.WebContents, id: string, end: () => void) {
    if (!utilities.has(sender)) return
    let sessions = windowSessions.get(sender)
    if (!sessions) {
      sessions = new Map()
      windowSessions.set(sender, sessions)
      sender.once('destroyed', () => {
        for (const close of windowSessions.get(sender)?.values() ?? []) close()
        windowSessions.delete(sender)
      })
    }
    sessions.set(id, end)
  }
  function call(key: keyof Ops, payload: never, sender: Electron.WebContents) {
    if (key === 'gatewayViewing' && sender !== win?.webContents) throw Error('Open the conversation window.')
    const viewer = key === 'watchBrowser' ? 'watchBrowser' :
      key === 'screenOpen' || key === 'screenControl' || key === 'screenClose' ? 'screen' : undefined
    if (viewer && !utilities.ownsViewer(viewer,sender,string(record(payload).profile)))
      throw Error('Open this viewer in its own window.')
    if (!Object.hasOwn(ops, key)) throw new Error('Unknown HQ action')
    if (hq && !hqOperations.has(key)) throw Error('This action isn’t available for Bots that run in HQ.')
    if (claw && !hq && !openClawOperations.has(key)) throw Error('This action requires a Hermes gateway.')
    if (
      id &&
      (restricted.has(key) ||
        (key === 'sessionChange' && record(payload).action === 'workspace'))
    )
      throw new Error(localOnly)
    const edits=record(record(payload).changes)
    const localAppearance=!!profiles && key === 'edit' && edits.name===undefined && edits.photoData===undefined
    // Viewing is gated by the focused window and account at dispatch. Its
    // lease must not hold the edit lock while a withdrawal is in flight.
    if (key === 'gatewayViewing') return ops.gatewayViewing(payload)
    const result=dispatchChecked(localAppearance || allowsRead(key,payload),()=>{
      asking=sender
      const follow=followed.has(key)?transferId(record(payload).transfer):undefined
      try{return follow?transfers.run(follow,event=>{if(!sender.isDestroyed())sender.send('hq:event',event)},()=>ops[key](payload) as unknown):
        ops[key](payload)}finally{asking=undefined}
    })
    if (key === 'terminalOpen') {
      const { id: session } = payload as Ops['terminalOpen'][0]
      endWithWindow(sender, 'terminal', () => terminal.close(session))
    }
    if (key === 'clawLive') {
      const { page } = payload as Ops['clawLive'][0]
      endWithWindow(sender, 'live', () => clawTools?.closeLive(page))
    }
    if (key === 'keepAwake') {
      const prefix = 'window:' + sender.id + ':'
      endWithWindow(sender, 'awake', () => stayAwake.releaseAll(prefix))
    }
    if(key==='liveTool'){
      const q=payload as Ops['liveTool'][0]
      utilities.live(sender,q.token,q.active)
    }
    return result
  }
  const boundsFile = join(dataRoot, 'window.json')
  const linuxIconPath = linux
    ? (app.isPackaged ? join(process.resourcesPath, 'hq-bot.png') : join(__dirname, '../../packaging/linux/icons/hq-bot.png'))
    : undefined
  const linuxIcon = linuxIconPath && existsSync(linuxIconPath) ? linuxIconPath : undefined
  function createWindow() {
    let bounds:unknown
    try{bounds=JSON.parse(readFileSync(boundsFile,'utf8'))}catch{/* First launch */}
    const size=restoreWindow(bounds,screen.getAllDisplays().map(d=>d.workArea),screen.getPrimaryDisplay().workArea)
    const w = new BrowserWindow({
      ...size,
      // CI displays can be smaller than the desktop layouts exercised by the fixtures.
      enableLargerThanScreen: testing,
      minWidth: 520,
      minHeight: 500,
      title: app.name,
      show: false,
      ...(linuxIcon ? { icon: linuxIcon } : {}),
      ...(mac
        ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 15 } }
        : { autoHideMenuBar: true }),
      backgroundColor: mac
        ? nativeTheme.shouldUseDarkColors
          ? '#0e0e0e'
          : '#f5f5f5'
        : nativeTheme.shouldUseDarkColors
          ? '#121212'
          : '#ffffff',
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        ...(id ? { partition: 'persist:hq-desktop-' + id } : {}),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Runs the preload in frames too, where it only removes WebRTC.
        nodeIntegrationInSubFrames: true,
        webviewTag: false,
        spellcheck: true,
      },
    })
    win = w
    const presented = publishWindowVisibility(w)
    const awake=()=>{suspended=false;hermes.readCache.invalidateDomain('sessions');hermes.readCache.invalidateDomain('misc');hermes.wakeReads();emit({kind:'awake'})}
    const lockShells=()=>shells.lock()
    const withdraw = () => { void viewing?.update() }
    w.on('focus', () => emit({kind:'viewingRefresh'}))
    w.on('blur', withdraw)
    w.on('hide', withdraw)
    w.on('minimize', withdraw)
    w.webContents.on('did-start-loading', () => {
      withdraw()
      hermes.readCache.invalidateDomain('sessions')
    })
    w.webContents.on('render-process-gone', withdraw)
    w.on('blur',()=>shells.blur())
    w.on('hide',lockShells)
    w.on('minimize',lockShells)
    const stopVoice = () => {
      emit({ kind: 'audioInterrupted' })
      words.close()
      void liveVoice.close()
    }
    // Lock, suspend and user switching can overlap. Resume alone never
    // cancels a lock or a different user's active session.
    const awayFromMac = () => { away = true; withdraw(); stopVoice() }
    const backAtMac = () => { away = false; emit({kind:'viewingRefresh'}) }
    const resign = () => { switchedUser = true; withdraw(); stopVoice() }
    const activate = () => { switchedUser = false; emit({kind:'viewingRefresh'}) }
    const suspend = () => { suspended = true; withdraw(); stopVoice() }
    powerMonitor.on('lock-screen',awayFromMac)
    powerMonitor.on('unlock-screen',backAtMac)
    powerMonitor.on('user-did-resign-active',resign)
    powerMonitor.on('user-did-become-active',activate)
    powerMonitor.on('lock-screen',lockShells)
    powerMonitor.on('suspend',lockShells)
    powerMonitor.on('suspend',suspend)
    w.once('closed',()=>{
      powerMonitor.removeListener('lock-screen',awayFromMac)
      powerMonitor.removeListener('unlock-screen',backAtMac)
      powerMonitor.removeListener('user-did-resign-active',resign)
      powerMonitor.removeListener('user-did-become-active',activate)
      powerMonitor.removeListener('lock-screen',lockShells)
      powerMonitor.removeListener('suspend',lockShells)
      powerMonitor.removeListener('suspend',suspend)
    })
    powerMonitor.on('resume',awake)
    w.once('closed',()=>powerMonitor.removeListener('resume',awake))
    const focus = () => {
      const previous=windows.get(last)
      if(last!==id && previous && !previous.releaseTools()) {
        previous.show()
        return
      }
      last = id
      gatewayTabs.focus(id)
      updateMenus()
      const advanced = Menu.getApplicationMenu()?.getMenuItemById('advanced-settings')
      if (advanced) advanced.visible = !id
    }
    focus()
    w.on('focus', focus)
    w.on('focus',()=>{hermes.wakeReads();emit({kind:'viewingRefresh'})})
    media.bind(w.webContents.session)
    bindInlinePage(w.webContents, clawWindow?.serve)
    configureDesktopPermissions(w.webContents.session)
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    w.webContents.on('will-attach-webview', (e) => e.preventDefault())
    w.once('ready-to-show', () => {
      w.show()
      diagnostics.mark('Window shown')
      presented()
      w.focus()
    })
    const saveBounds = () => {
      const { x,y,width, height } = w.getNormalBounds()
      try {
        writeFileSync(boundsFile, JSON.stringify({ x,y,width, height }))
      } catch {
        /* size is optional */
      }
    }
    if (windowsApp) w.on('session-end', () => { sessionEnding = true })
    w.on('close', (event) => {
      if (hidesOnClose({ packaged: app.isPackaged, quitting: quitConfirmed || sessionEnding, windows: windows.size, tray: !!clockIcon?.shown })) {
        event.preventDefault()
        // A phone call stays supervised while hidden. The microphone and other live tools stop, as on close.
        if (changingHandle || !utilities.canClose(w) || !releaseTools(true)) return
        utilities.close()
        saveBounds()
        w.hide()
        clockIcon?.hidden()
        return
      }
      if (changingHandle || (!quitConfirmed && (!utilities.canClose(w) || !confirmPhoneClose() || !releaseTools(true)))) {
        quitConfirmed = false
        event.preventDefault()
        return
      }
      saveBounds()
    })
    const browseWindow = w.webContents.id
    const closeViews = () => {
      combinedTasks.clear()
      combinedTaskDestination = undefined
      gatewaySessions.clear()
      sourceBroker.stop(browseWindow)
      sourceGeneration = randomUUID()
      summary = {state:'connecting', bots:[]}
      if (windows.has(id)) sourceBroker.changed(id)
      withdraw()
      files.thumbnails?.clear()
      continuity.endRestore()
      linked.close()
      otherRequests.close()
      shortcuts.disconnect(shortcutWindow)
      macTasks.close()
      utilities.close()
      live.clear()
      stayAwake.releaseAll('window:'+browseWindow+':')
      reveal.clear()
      passwords.clear();wallet.clear();mcpAccounts.clear();nous.clear();composio.clear();dashboard.clear()
      providerAuth.clear()
      pending?.attempt.abort()
      cloud.discard(id)
      transfer.cancel()
      sshSignIn.clear()
      pairing.clear()
      clawTools?.clear()
      claw?.close()
      pending = undefined
      folders.clear()
      foundFolders.forget()
      references.forget()
      favoriteFolders.clear()
      remoteFolders?.clear()
      documents.clear()
      opened.clear()
      monitor.clear()
      media.clear()
      boardEvents.close();watcher.close();browserActivity.close()
      shells.lock()
      browser.close()
      screens.close();words.close();void liveVoice.close()
      terminal.close()
    }
    followPage(w, device, {navigating: () => { navigation={places:[],ready:false} }, leave: closeViews, closed: () => {
      addOns?.close()
      phone.close()
      media.dispose()
      windows.delete(id)
      app.off('before-quit',clearDocuments)
      menuBar?.forget(id)
      for (const other of windows.values()) {
        other.emit({ kind: 'combinedTasksChanged', source: id })
        if (other.linked.tracks(id)) other.emit({ kind: 'linkedBotsChanged' })
      }
      sessionsChanged()
      gatewayTabs.closed(id)
      if(!windows.size)closedMenu={id,state:{...navigation,ready:false,talk:undefined,tasks:false,terminal:false,editing:false}}
      if (last === id) {
        last = windows.keys().next().value ?? ''
        gatewayTabs.focus(last)
      }
      updateMenus()
      alerts.dispose()
      push?.dispose()
      updateBadge()
      win = null
      macAccess.close()
      closeViews()
      appGroups.close()
      files.drafts?.close()
      void Promise.all([viewing?.retire(), transfer.close()]).finally(() => {
        hermes.close()
        if (!windows.has(id) && !directory.has(id) && !background.refreshing(id)) releaseGateway(id)
      })
      if (!claw || ownTasks) void quitReminders?.for(id).suspend().catch(() => console.warn('Could not schedule task reminders.'))
      if(background.option(id,accounts.isHQ(id)||undefined))watchClosed(id,{markers,preferences:alertPrefs,generation,look:alertLook})
      try { roomPlaces.closed(id) } catch { /* Locked secure storage keeps the last saved marks. */ }
      if (!id) localHermes.report(true)
      background.closed(id,markers)
      sourceBroker.changed(id)
    }})
    void w.loadFile(index)
  }

  return {
    show,
    emit,
    createWindow,
    releaseTools,
    confirmQuit,
    prepareToQuit: () => {
      utilities.discard()
      stopLiveTools()
    },
    action,
    notify,
    /** A deleted Bot leaves nothing behind for a later one with the same name. */
    forgetBot: (profile: string) => {
      const fresh = randomUUID()
      visibleAgents.delete(profile)
      utilities.closeViewers(profile)
      shortcuts.invalidateProfile(shortcutWindow, profile)
      alerts.clear({ profile })
      for (const work of [
        () => mkdirSync(join(dataRoot, 'profiles'), { recursive: true, mode: 0o700 }),
        () => writeFileSync(generationFile(profile), fresh, { mode: 0o600 }),
        () => recovery.forget(profile), () => outbox.forget(profile), () => memoTakes.forget(profile),
        () => continuity.forget(profile), () => offline.forget(profile),
      ]) void Promise.resolve().then(work).catch(() => console.warn('Could not remove saved Bot data.'))
      generations.set(profile, fresh)
      emit({ kind: 'rosterChanged' })
    },
    removeGateway: (other: string) => ops.gatewayRemove({ id: other }),
    shortcutWindow,
    shareOwner,
    shareChats,
    sharePins: () => pinnedChats,
    shareFace: (profile: string) => faces.get(profile)?.resize({ width: 72, height: 72, quality: 'best' }).toPNG().toString('base64'),
    wakeAccess: () => macAccess.wake(),
    reviewConnection,
    openLinks,
    tellUpdate(update:{gateway:string;at:number;title:string;detail:string}){
      if(!navigation.ready)return false
      emit({kind:'updateEnded',own:update.gateway===id,...update})
      return true
    },
    resumeAlert:(route:RestoredAlert|string)=>{pendingAlert=route;deliverAlert()},
    navigation:()=>navigation,
    taskSource,
    openTask: (task: string, valid: () => boolean) => { combinedTaskDestination = { id: task, valid }; deliverSelection() },
    presence:()=>summary,
    alerts,
    /** This window has the chat and hears everything in it. */
    followsChat:(profile:string,sid:string)=>!!claw?.hasChat(profile,sid),
    http:service,
    sessionOwner, sessionsSource, clearSessions: () => gatewaySessions.clear(),
    sourceGeneration:()=>sourceGeneration,
    linked,
    otherRequests,
    shells,
    select:(chat:GatewaySelection)=>{destination=chat;destinationWaited=false;deliverSelection();destinationWaited=!!destination},
    call,
    rpc:(profile:string,method:RpcName,params:Record<string,unknown>)=>
      dispatchChecked(allowsQuery(method,params),()=>{
        const read = async () => claw ? claw.rpc(profile,method,params) : appGroups.rpc(profile,method,params)
        const kind = method === 'projects.list' ? 'projects' : method === 'cron.manage' && params.action === 'list' ? 'jobs' : undefined
        return kind ? offline.page(kind, profile, JSON.stringify(params), read) : read()
      }),
    readOnly:()=>readOnly || deviceReadOnly,
    terminal,
    screens,
    hermes,
    files,
    utilities,
    owns: (web: Electron.WebContents) => web === win?.webContents||utilities.has(web),
    refresh: async () => {
      sourceGeneration = randomUUID()
      summary = {state:'connecting', bots:[]}
      sourceBroker.changed(id)
      combinedTasks.clear()
      combinedTaskDestination = undefined
      taskProbe = undefined
      tasksRemote?.invalidate()
      addOns?.reset()
      const old = viewing
      await old?.retire()
      if (old !== viewing || !win || win.isDestroyed()) return
      continuity.endRestore()
      linked.invalidate(id)
      otherRequests.close()
      reveal.clear()
      passwords.clear();wallet.clear();mcpAccounts.clear();nous.clear();composio.clear();dashboard.clear()
      providerAuth.clear()
      utilities.close()
      shells.lock()
      appGroups.close()
      clawTools?.clear()
      claw?.close()
      foundFolders.forget()
      references.forget()
      hermes.close()
      viewing = makeViewing()
      emit({ kind: 'navigate', action: 'reauthenticated' })
    },
    retireViewing: () => Promise.all([viewing?.retire(), transfer.close()]),
    shutdown: () => {
      device?.close()
      timings.connect(id)
      combinedTasks.clear()
      combinedTaskDestination = undefined
      continuity.endRestore()
      linked.close()
      otherRequests.close()
      reveal.clear()
      passwords.clear();wallet.clear();mcpAccounts.clear();nous.clear();composio.clear();dashboard.clear()
      providerAuth.clear()
      pending?.attempt.abort()
      terminal.close()
      screens.close();words.close();void liveVoice.close()
      boardEvents.close();watcher.close();browserActivity.close()
      shells.lock()
      appGroups.close()
      clawTools?.clear()
      claw?.close()
      files.drafts?.close()
      foundFolders.forget()
      references.forget()
      hermes.close()
    },
  }
}
function trusted(e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  const context = [...windows.values()].find((w) => w.owns(e.sender))
  if (!context || !e.senderFrame || e.senderFrame !== e.sender.mainFrame || e.senderFrame.url !== entry)
    throw new Error('This request did not come from the desktop app.')
  return context
}
const cameras = new CameraGrants()
let cameraReady: Promise<boolean> | undefined
function configureDesktopPermissions(storage: Electron.Session) {
  // The local app and its utilities share this partition. Embedded pages
  // must never navigate to local files or load assets outside the bundle.
  storage.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (request, done) => {
    done({ cancel: !allowedDesktopFile(request.url, request.resourceType, index) })
  })
  const isDesktop = (web: Electron.WebContents | null) =>
    !!web && web.getURL() === entry && [...windows.values()].some((w) => w.owns(web))
  // Only the app document may copy. Embedded content and clipboard reads stay denied.
  const canCopy = (permission: string, details: { isMainFrame: boolean; requestingUrl?: string }) =>
    permission === 'clipboard-sanitized-write' && details.isMainFrame && details.requestingUrl === entry

  storage.setDevicePermissionHandler(() => false)
  storage.setDisplayMediaRequestHandler((_request, done) => done(null))
  storage.setPermissionRequestHandler((web, permission, done, details) => {
    done(
      isDesktop(web) &&
        (canCopy(permission, details) ||
          (permission === 'media' && details.isMainFrame && 'mediaTypes' in details && cameras.allows(web.id, details.mediaTypes)) ||
          (permission === 'media' && details.isMainFrame &&
            'mediaTypes' in details &&
            !!details.mediaTypes &&
            details.mediaTypes.includes('audio') &&
            !details.mediaTypes.includes('video'))),
    )
  })
  storage.setPermissionCheckHandler(
    (web, permission, _origin, details) => isDesktop(web) && (canCopy(permission, details) || (permission === 'media' && details.isMainFrame)),
  )
}
function setup() {
  ipcMain.on('hq:terminal-input', (event, packet) => {
    try {
      const desktop=trusted(event)
      if(!desktop.readOnly())desktop.terminal.input(packet)
    } catch {
      /* A closing view can drop pending input. */
    }
  })
  ipcMain.on('hq:screen-data', (event, id: string, data: ArrayBuffer) => {
    try {
      const desktop=trusted(event)
      if(!desktop.readOnly() && desktop.utilities.ownsViewer('screen',event.sender))desktop.screens.send(id, data)
    } catch {
      /* Ignore frames from a closing window. */
    }
  })
  ipcMain.handle('hq:window',(event,q)=>trusted(event).utilities.command(event.sender,q))
  // Asking the Windows CLI where it lives takes seconds, so the window doesn't wait.
  const installFound = hydrateWindowsInstall()
  // Names, results and timings only. What was asked and answered stays out of the log.
  async function logged<T>(event: Electron.IpcMainInvokeEvent, kind: string, name: unknown, run: () => Promise<T>) {
    const label = String(name).replace(/[^\w.-]/g, '').slice(0, 60)
    const gateway = [...windows].find(([, context]) => context.owns(event.sender))?.[0]
    const began = performance.now()
    const line = (outcome: string) => {
      if (label !== 'diagnostics') diagnostics.trace(kind, () => label + ' ' + outcome + ' in ' + Math.round(performance.now() - began) + ' ms', gateway)
    }
    try {
      const result = await run()
      line('ok')
      return result
    } catch (error) {
      line('failed')
      diagnostics.error(label, error, gateway)
      throw error
    }
  }
  ipcMain.handle('hq:call', (event, key: keyof Ops, payload) =>
    logged(event, 'call', key, async () => {
      await installFound
      return trusted(event).call(key, payload as never, event.sender)
    }))
  ipcMain.handle('hq:rpc', (event, profile: string, method: RpcName, params) =>
    logged(event, 'rpc', method, async () => trusted(event).rpc(profile, method, params)))
  ipcMain.handle('hq:drop', (event, path: string) => {
    const { files } = trusted(event)
    if (!path) throw new Error('Drop a local file.')
    return files.choose(path)
  })
  const item = (label: string, action: string, accelerator?: string): Electron.MenuItemConstructorOptions => ({
    id: 'hq-command:' + action,
    label,
    accelerator,
    click: () => dispatch(action),
  })
  const settings = item('Settings…', 'settings', 'CmdOrCtrl+,')
  const updateItem = (id: string) => Menu.getApplicationMenu()?.getMenuItemById(id)
  const recordFailure = (failure: UpdaterFailure) => writeUpdaterFailure(app.getPath('logs'), failure)
  const updatePhase = (phase: 'downloading' | 'ready' | undefined) => {
    for (const window of windows.values()) window.emit({ kind: 'appUpdate', phase })
  }
  if (HQ_MAC_BETA) {
    if (mac && privatePreview && (process.arch === 'arm64' || process.arch === 'x64')) {
      updates = betaUpdates(autoUpdater, macChannel(autoUpdater), dialog, app.getVersion(), updateItem, updatePhase,
        undefined, recordFailure)
    }
  }
  if (windowsUpdater) {
    windowsUpdater.tidy()
    const channel = windowsChannel(process.arch, (manifest) => void windowsUpdater.download(manifest))
    updates = betaUpdates(windowsUpdater as unknown as Electron.AutoUpdater, channel, dialog, app.getVersion(),
      updateItem, updatePhase, (url, init) => net.fetch(url as string, init), recordFailure)
  }
  if (storeVersion) updates = storeUpdates(url => shell.openExternal(url), error => diagnostics.error('store updates', error))
  let priorMenu=''
  updateMenus=()=>{
  const owner=windows.get(last)
  const id=owner?last:closedMenu?.id
  const state=owner?.navigation()??closedMenu?.state??{places:[],ready:false}
  const openClaw = !!id && accounts.isOpenClaw(id)
  const hq = openClaw && accounts.isHQ(id)
  const fingerprint=JSON.stringify([id,state])
  if(priorMenu===fingerprint)return
  priorMenu=fingerprint
  const locale = interfaceLanguage(app.getPreferredSystemLanguages())
  const menu: Electron.MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              ...(updates ? [updates.menuItem()] : []),
              settings,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          } as Electron.MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'File',
      submenu: [
        item(state.botChat?'Open Bot Chat':'New Chat','desk.new','CmdOrCtrl+N'),
        item('New Chat Here','desk.here','CmdOrCtrl+Alt+N'),
        item('New Chat With…','desk.with','CmdOrCtrl+Shift+N'),
        ...(!openClaw || hq ? [item('New Bot…','new','CmdOrCtrl+Shift+Alt+N')] : []),
        item('Gateways…','gateways','CmdOrCtrl+Alt+G'),
        item('Add files…', 'attach', 'CmdOrCtrl+O'),
        item('Export conversation…', 'export', state.talk?undefined:'CmdOrCtrl+Shift+E'),
        ...(!mac ? [settings] : []),
        { type: 'separator' },
        item('Close Chat','desk.close','CmdOrCtrl+W'),
        {role:'close',label:'Close Window',accelerator:'CmdOrCtrl+Shift+W'},
        ...(!mac ? [{ role: 'quit' as const, accelerator: 'Ctrl+Q' }] : []),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' },
        { type: 'separator' },
        item('Open Quickly…', 'search', 'CmdOrCtrl+K'),
        item('Search Sessions…','desk.searchChats','CmdOrCtrl+Shift+F'),
        item('Find Next','desk.findNext','CmdOrCtrl+G'),
        item('Find Previous','desk.findPrevious','CmdOrCtrl+Shift+G'),
        item('Find in chat…', 'find', 'CmdOrCtrl+F'),
      ],
    },
    {
      label:'Chat',
      submenu:[
        item('Go to Message Field','desk.focus','CmdOrCtrl+L'),
        item('Expand Message Field','desk.expand',mac?'Control+Command+E':'Ctrl+Alt+E'),
        ...(mac?[item('Message Actions','desk.actions','Control+Enter')]:[]),
        ...(mac && !openClaw && state.canMemo ? [item('Dictate with Hermes','desk.dictate')] : []),
        ...chatCommands(state,dispatch,key=>uiText(key,locale)),
        {type:'separator'},
        item('Archive Chat…','desk.archive',mac?'Control+Command+A':'Ctrl+Alt+A'),
        item('Delete Chat…','desk.delete',state.editing?undefined:'CmdOrCtrl+Backspace'),
      ]
    },
    {label:'Go',submenu:goCommands(state,dispatch)},
    {
      label: 'View',
      submenu: [
        item('Show or Hide Sidebar','desk.sidebar',mac?'Control+Command+S':'Ctrl+Alt+S'),
        item('Show or Hide List','desk.list','CmdOrCtrl+Shift+L'),
        ...(state.tasks?[item('Show or Hide Tasks Sidebar','desk.taskSidebar',mac?'Control+Command+L':'Ctrl+Alt+L')]:[]),
        item('Toggle compact sidebar', 'compact', 'CmdOrCtrl+B'),
        item('Conversation details', 'info', 'CmdOrCtrl+I'),
        item('Browser', 'browser', 'CmdOrCtrl+Alt+B'),
        {
          ...item('Advanced Bot settings…', 'agent', 'CmdOrCtrl+Shift+,'),
          id: 'advanced-settings',
          visible:!last,
          acceleratorWorksWhenHidden: false,
        },
        ...(!openClaw ? [item('Connect apps', 'apps', 'CmdOrCtrl+Shift+A')] : []),
        item('Refresh', 'refresh', 'CmdOrCtrl+R'),
        { type: 'separator' },
        ...(mac || process.platform === 'win32' ? [
          item('Make Text Bigger','desk.textBigger','CmdOrCtrl+Plus'),
          item('Actual Size','desk.textNormal','CmdOrCtrl+0'),
          item('Make Text Smaller','desk.textSmaller','CmdOrCtrl+-'),
        ] : [{role:'resetZoom' as const},{role:'zoomIn' as const},{role:'zoomOut' as const}]),
        { role: 'togglefullscreen' },
      ],
    },
    ...workspaceMenu(
      () => dialog.showErrorBox('HQ Workspace', say('Could not open the bundled workspace.')),
      () => dispatch('gateways'),
    ),
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        item('Keyboard shortcuts', 'shortcuts', 'CmdOrCtrl+/'),
        ...(!mac && updates ? [updates.menuItem()] : []),
      ],
    },
  ]
  function localizeMenu(items: Electron.MenuItemConstructorOptions[]) {
    for (const item of items) {
      if (item.label) item.label = uiText(item.label, locale)
      if (Array.isArray(item.submenu)) localizeMenu(item.submenu)
    }
    return items
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(localizeMenu(menu)))
  if(mac&&app.dock)app.dock.setMenu(Menu.buildFromTemplate(dockCommands(state,action=>{
    if(action.startsWith('desk.talk')){
       if(owner&&owner===windows.get(id??''))owner.action(action)
       return
    }
    if(id===undefined)return dispatch(action)
    if(windows.size&&(owner!==windows.get(id)||last!==id))return
    if(!windows.size)activate()
    const target=windows.get(id)
    if(!target)return
    target.show()
    target.action(action)
  },key => uiText(key, locale))))
  }
  updateMenus()
  if (updates) {
    setTimeout(() => updates?.check(false), 30_000).unref()
    setInterval(() => updates?.check(false), 6 * 60 * 60_000).unref()
  }
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  diagnostics.start()
  firstRun = new FirstRun(root)
  if (mac) app.once('ready',(_event,launch)=>{
    const notice=record(launch)
    if(notice.actionIdentifier==='com.apple.UNNotificationDefaultActionIdentifier'&&typeof notice.date==='number')
      startupPush={seal:record(notice.userInfo).seal,identifier:notice.identifier,at:notice.date*1000}
    if(notice.actionIdentifier!=='com.apple.UNNotificationDismissActionIdentifier')
      startupNotice=string(notice.identifier)
  })
  // Before macOS hands over the suggestion that started HQ.
  if (mac) app.once('will-finish-launching', () => void nativeMacAccess()?.({ action: 'observeChats' }).catch(() => {}))
  if (mac) app.on('open-url', (event, url) => {
    event.preventDefault()
    void app.whenReady().then(() => openLink(url))
  })
  if (mac) app.on('open-file', (event, path) => {
    if (/\/HQBot-Picker-[a-f0-9-]{36}\.hqshare$/i.test(path)) {
      event.preventDefault()
      void chooseShareChat(path)
      return
    }
    if (shareSendTicket(path)) {
      event.preventDefault()
      void sendMacShare(path)
      return
    }
    if (!shareTicket(path)) return
    event.preventDefault()
    void receiveMacShare(path)
  })
  startupReady = app.whenReady().then(async () => {
    diagnostics.mark('App ready')
    const entry = startupPush || startupNotice ? 'open' : botStartup.entry(process.argv)
    if (entry === 'skip' || quitConfirmed || sessionEnding) return app.quit()
    await hydrateMacLoginEnv({ isPackaged: app.isPackaged })
    if (process.env.HQ_DIAGNOSTIC_STORAGE === '1')
      console.log(
        'HQ secure storage: ' +
          (safeStorage.getSelectedStorageBackend?.() ?? 'unknown') +
          ' (available: ' +
          safeStorage.isEncryptionAvailable() +
          ')',
      )
    const proxySession = session.fromPartition('hq-net-proxy')
    installSystemNetwork({ app, session: proxySession, net })
    setNetworkProxy({ resolve: resolveSystemProxy, openTls: createProxyTlsSocket })
    setup()
    dockIcon?.start()
    if (windowsApp && app.isPackaged) {
      try {
        if (!storeApp) {
          ensureStartShortcut(shell, app.getPath('appData'), app.name, process.execPath)
          claimConnectLinks(app)
        }
      } catch { /* Alerts and links are unavailable. The app still opens. */ }
      try { clockIcon?.start() }
      catch { /* The app launcher can still reopen HQ. */ }
    }
    resetReminders.start()
    if (!quitConfirmed && !sessionEnding && ownBots()) hqBots.launch()
    if (mac) void shares.initialize().catch(() => {})
    powerMonitor.on('suspend',()=>hqBots.phoneSleep())
    powerMonitor.on('resume',()=>hqBots.phoneWake())
    powerMonitor.on('resume',()=>{background.wake();macPush?.refresh();void pushGateways?.reconcile();if(mac)macAlarms.check()})
    if (mac) try { macAlarms.start() } catch { /* A locked Keychain keeps the list closed until it is asked for. */ }
    if(mac&&existsSync(systemKeyPath)){
       try{setSystemKey(true,true)}catch{ /* In use by another application. Settings reports the inactive shortcut. */ }
    }
    notificationRoutes?.load()
    if (entry === 'background') {
      // If startup failed, show the problem in the Bots' own window.
      if (!hqBots.running && accounts.hq) openDesktop(accounts.hq)
    } else if (!macPush?.activate(startupPush) && (!startupNotice || !activateNotice(startupNotice))) externalEntry(process.argv)
    if (hqBots.running) watchHQ()
    startupPush=undefined
    void restoreNotifications().then(()=>{macPush?.observe();void pushGateways?.reconcile()})
    if (macPush) pushNotifications.on('received-apns-notification', (_event, info) => {
      const gateway = macPush.deviceGateway(info)
      if (gateway !== undefined) void windows.get(gateway)?.wakeAccess().catch(() => {})
    })
    if (mac) shortcuts.start(nativeMacAccess())
    void tasksWidget?.start().catch(() => console.warn('Could not follow the Tasks widget.'))
    app.on('activate', () => {
      if (!windows.size) activate()
    })
  })
  app.on('second-instance', (_event, argv) => void startupReady.then(() => {
    if (!quitConfirmed && !sessionEnding && !argv.includes(loginFlag)) externalEntry(argv)
  }))
  app.on('window-all-closed', () => {
    if (!quitConfirmed && (!mac || !app.isPackaged) && !botStartup.background()) app.quit()
  })
  let retiringViewing=false,viewingRetired=false
  let handingOff=false,handedOff=false
  let closingHQBots=false,hqBotsClosed=false
  app.on('before-quit', (event) => {
    if (!quitConfirmed) {
      if ([...windows.values()].some(desktop => !desktop.confirmQuit())) {
        event.preventDefault()
        windowsUpdater?.stay()
        return
      }
      if (!confirmHQQuit()) {
        event.preventDefault()
        windowsUpdater?.stay()
        // Elsewhere closing the last window asks to quit, which would leave nothing to look at.
        if (!windows.size) activate()
        return
      }
      quitConfirmed = true
      for (const desktop of windows.values()) desktop.prepareToQuit()
    }
    if (!viewingRetired && windows.size) {
      event.preventDefault()
      if (!retiringViewing) {
        retiringViewing = true
        void Promise.all([...windows.values()].map(desktop => desktop.retireViewing())).finally(() => {
          viewingRetired = true
          app.quit()
        })
      }
      return
    }
    if (!hqBotsClosed) {
      event.preventDefault()
      if (!closingHQBots) {
        closingHQBots = true
        // A program that will not stop must not hold up quitting for long.
        void Promise.race([hqBots.close(), new Promise(resolve => setTimeout(resolve, 8000))])
          .catch(() => console.warn('Could not stop every Bot.')).finally(() => {
            hqBotsClosed = true
            app.quit()
          })
      }
      return
    }
    if(quitReminders&&!handedOff){
      event.preventDefault()
      if(!handingOff){
        handingOff=true
        void quitReminders.quit().catch(()=>console.warn('Could not schedule task reminders.')).finally(()=>{
          handedOff=true
          app.quit()
        })
      }
      return
    }
    if(systemKeyOn&&!testing)globalShortcut.unregister(systemKey)
    clockIcon?.close()
    shortcuts.close()
    tasksWidget?.stop()
    shares.close()
    background.quit()
    menuBar?.dispose()
    accounts.close()
    cloudDesktop.close()
    macAlarms.close()
    for(const reader of directory.values()) reader.close()
    for (const desktop of windows.values()) desktop.shutdown()
    deviceAuthority?.cancelAll()
  })
  // Also reached by an exit that skips before-quit.
  app.on('quit', () => deviceAuthority?.cancelAll())
}
