import type { Ops, RpcName } from './types'
import { record } from './identity'
import { readsLinkedProfile } from './linkedProfile'

export const readOnlyMessage = 'Read-only gateway. Open Gateways to allow changes.'
// A newly introduced IPC or RPC is never allowed implicitly. A read that
// supports an edit payload is tested with the actual arguments at dispatch.
const reads = new Set<keyof Ops>([
  'combinedTaskClose',
  'combinedTaskSources',
  'combinedTaskRead',
  'combinedTaskOpen',
  'historyThumbnail',
  'verifySession',
  'replyAudience',
  'replyRetry',
  'settingsIndex',
  'menuCommands',
  'commandHistory',
  'referenceList',
  'referenceReview',
  'cancelUpload',
  'reviewAppUpdate',
  'clawUpdates',
  'clawAttention',
  'guideBookmark',
  'dockIcon',
  'speechStatus',
  'elevenLabsVoices',
  'macSpeech',
  'textLanguage',
  'speechLanguages',
  'microphoneAccess',
  'systemChat',
  'shareMenuSettings',
  'notificationAccess',
  'desktopMenu',
  'closeWindow',
  'lookUp',
  'host',
  'gatewayInfo',
  'localRoster',
  'preview',
  'history',
  'sessions',
  'searchMessages',
  'taskChatIndex',
  'taskReminders',
  'taskIdeas',
  'reminderSchedule',
  'resetReminder',
  'liveProgress',
  'liveProgressChoice',
  'taskPage',
  'tasks',
  'jobAttention',
  'waitingChats',
  'connectorHealth',
  'marketplace',
  'marketReadme',
  'marketPicture',
  'skillInfo',
  'serverFilters',
  'toolOptions',
  'toolModels',
  'skillList',
  'toolSetupStatus',
  'terminalBackends',
  'toolsetUsage',
  'endpoints',
  'skillContent',
  'learningGraph',
  'learningRecord',
  'clawCommands',
  'clawRead',
  'clawAnalytics',
  'clawUsageDetail',
  'clawUsage',
  'maintenanceCheck',
  'maintenanceReceipt',
  'maintenanceStatus',
  'billing',
  'gatewayUsage',
  'mergedChats',
  'chatPulls',
  'projectRepository',
  'projectCheckout',
  'foundFolders',
  'codingHistory',
  'projectReview',
  'agentUsage',
  'agentLogs',
  'agentConfig',
  'agentCommands',
  'agentCardEvidence',
  'artifactList',
  'remotePreview',
  'hqFile',
  'hqFiles',
  'hqUsage',
  'replyImage',
  'artifactPreview',
  'tilePreview',
  'tileWindow',
  'tileWidget',
  'tasksWidget',
  'getGroupFile',
  'artifactThumbnail',
  'artifactGone',
  'videoPoster',
  'toolOutput',
  'modelContext',
  'modelControls',
  'recentChats',
  'keepChats',
  'clearChats',
  'offlineCopies',
  'offlinePicture',
  'camera',
  'draftIndex',
  'draftFiles',
  'restoreFiles',
  'recoveryList',
  'recoveryRemove',
  'recoveryCheck',
  'recoveryReview',
  'recoveryDraft',
  'outboxDraft',
  'memoTake',
  'memoTakes',
  'gatewayPending',
  'gatewayRename',
  'gatewayList',
  'gatewayAccess',
  'clipboardImage',
  'arrival',
  'sshInspect',
  'sshConnect',
  'cancelSetup',
  'gatewayProbe',
  'gatewayAdd',
  'openClawFind',
  'openClawInspect',
  'openClawAdd',
  'gatewayCancel',
  'gatewayUse',
  'gatewayReconnect',
  'gatewayTabs',
  'gatewayPresence',
  'gatewayBackground',
  'gatewayDirectory',
  'gatewayBrowse',
  'gatewayRemove',
  'gatewayReadOnly',
  'gatewayChildren',
  'browserActivity',
  'signInUpdate',
  'hermesUpdate',
  'gatewayStatus',
  'gatewayVersion',
  'gatewayLogs',
  'diagnostics',
  'gatewaySignOut',
  'attachmentLimit',
  'hardware',
  'relaunch',
  'notify',
  'clearNotices',
  'alertFaces',
  'liveTool',
  'keepAwake',
  'notices',
  'external',
  'linkBrowsers',
  'openWorkspace',
  'browser',
  'browserHistory',
  'terminalClose',
  'screenCheck',
  'screenHealth',
  'screenShots',
  'screenClose',
  'folderOpen',
  'folderClose',
  'folderRead',
  'folderChanges',
  'folderDiff',
  'folderPreview',
  'folderReveal',
  'projectFolder',
  'pick',
  'stage',
  'inspect',
  'showFile',
  'mediaClose',
  'memoAudio',
  'mediaWindow',
  'mediaThumb',
  'fileRelease',
  'fileExport',
  'cancelTransfer',
  'filePreview',
  'linkedNote',
  'savePhoto',
  'export',
  'shareText',
  'shareTable',
  'linkPreview',
  'cardPhoto',
  'placePicture',
  'hermesHelp',
  'liveAccess',
  'geminiModels',
  'speechToText',
  'toolJob',
  'computerUse',
  'videoReady',
  'webVideoOpen',
  'webVideoSave',
])
const queries = new Set<RpcName>([
  'complete.slash',
  'profiles.describe',
  'profiles.get_asset',
  'projects.list',
  'projects.tree',
  'projects.project_sessions',
  'session.context_breakdown',
  'session.control.read',
  'rollback.list',
  'rollback.diff',
  'inbox.list',
  'subagent.tail',
  'learning.frames',
  'insights.get',
  'bot_delivery.list',
  'delegation.status',
  'session.active_list',
  'session.foreign.list',
  'session.foreign.preview',
  'subagent.list',
  'process.list',
  'plugins.list',
  'mcp.servers.status',
  'commands.catalog',
  'setup.status',
  'setup.runtime_check',
  'mcp.catalog',
  'model.options',
  'session.stats',
  'session.account_usage',
  'usage.bars',
  'connectors.catalog',
  'connectors.list',
  'connectors.operation.status',
  'provider.auth.status',
  'connectors.tools',
  'vault.list',
  'vault.sources',
  'display.status',
  'display.thumbnail',
  'groups.list',
  'groups.log',
  'groups.state',
  'groups.capabilities',
])
export function allowsRead(key: keyof Ops, payload: unknown) {
  const q = record(payload)
  switch (key) {
    case 'hqHost':
      if (q.action === 'mcp') return record(q.query).op === 'list'
      if (q.action === 'workflows') return q.operation === 'list' || q.operation === 'get'
      // A lost phone can always be shut out, and startup can always be revoked.
      if (q.action === 'startAtLogin') return q.on === false
      return ['installedAgent', 'directStatus', 'channelStatus', 'team', 'teamStop', 'startup', 'status', 'models', 'fallbacks', 'bot', 'notes', 'about', 'assistance', 'skills', 'skill', 'findSkills', 'phones', 'phoneCode', 'cancelPhoneCode', 'removePhone']
        .includes(String(q.action)) || ((q.action === 'phonesOn' || q.action === 'remoteAccess') && q.on === false) || (q.action === 'phoneFull' && q.full === false)
    case 'gatewaySessions':
      return q.action === 'list' || q.action === 'open' || q.action === 'close'
    case 'gatewayRequests':
      return q.action === 'list' || q.action === 'close'
    case 'linkedSidebar':
    case 'linkedBots':
      return true
    case 'linkedProfile':
      return readsLinkedProfile(q.action)
    case 'linkedChat':
      return (
        (q.action === 'side' && record(q.request).action === 'history') ||
        [
          'open',
          'close',
          'read',
          'earlier',
          'models',
          'commands',
          'viewFile',
          'output',
          'transcript',
          'sessions',
          'saveFile',
          'remove',
        ].includes(String(q.action)) ||
        (q.action === 'select' && !q.fresh)
      )
    case 'favoriteStatus':
      return true
    case 'addOns':
      return (
        q.action === 'state' ||
        q.action === 'installed' ||
        q.action === 'launch' ||
        q.action === 'dismiss' ||
        q.action === 'asked'
      )
    // Queued messages stay on this Mac. Reading or cancelling one never reaches the gateway.
    case 'outbox':
      return q.action === 'list' || q.action === 'remove' || q.action === 'pause'
    case 'skillHub':
      return q.action === 'installed' || q.action === 'updates'
    case 'skillReview':
      return q.action === 'preview' || q.action === 'scan' || q.action === 'withdrawn'
    case 'chatApproval':
      return q.action === 'status'
    // A local, already authorized call can always be stopped, including after a mode switch.
    case 'macShortcut':
      return q.action === 'ready' || q.action === 'reply'
    case 'macPush':
      return q.action === 'status' || q.action === 'check' || q.action === 'disable'
    case 'macShare':
      return (
        q.action === 'thumbnail' ||
        q.action === 'pins' ||
        q.action === 'peek' ||
        q.action === 'finish' ||
        q.action === 'move' ||
        q.action === 'report'
      )
    case 'taskDocument':
      return q.action === 'preview'
    case 'macTasks':
      return q.action === 'discard' || q.action === 'privacy'
    case 'macAccess':
      return ['status', 'stop', 'privacy', 'clear', 'discard', 'alarmStop', 'alarmCancel'].includes(
        String(q.action),
      )
    case 'phone':
      return (
        q.action === 'history' ||
        q.action === 'recent' ||
        q.action === 'status' ||
        q.action === 'check' ||
        q.action === 'cancel' ||
        q.action === 'hangup'
      )
    case 'clawTheme':
      return q.save === undefined
    case 'liveVoiceChoice':
      return q.voice === undefined
    case 'clawTool':
      return (
        q.action === 'page' ||
        q.action === 'ping' ||
        q.action === 'controlUi' ||
        q.action === 'visit' ||
        q.action === 'back' ||
        q.action === 'refresh' ||
        q.action === 'close' ||
        q.action === 'cancel' ||
        q.action === 'stop'
      )
    case 'clawFrame':
      return q.action !== 'ask' || q.method === 'data.read' || q.method === 'host.open'
    case 'clawAsk':
      return q.action === 'read'
    case 'clawJob':
      return q.action === 'choices' || q.action === 'runs'
    case 'clawSide':
      return q.action === 'history'
    case 'clawSession':
      return q.action === 'info' || q.action === 'room'
    case 'composio':
      return q.action === 'status' || q.action === 'catalog' || q.action === 'detail' || q.action === 'cancel' || q.action === 'macApps'
    case 'connectorDirectory':
      return q.action === 'search' || q.action === 'installed' || q.action === 'logo'
    case 'nous':
      return q.action === 'list' || q.action === 'labels' || q.action === 'impact'
    case 'dashboardPages':
      return q.action === 'list' || q.action === 'open' || q.action === 'theme'
    case 'gbrain':
      return (
        q.action === 'status' ||
        q.action === 'pages' ||
        q.action === 'page' ||
        q.action === 'facts' ||
        q.action === 'ask'
      )
    case 'groupControl':
      return q.action === 'policy' && q.value === undefined
    case 'readMark':
      return q.intent === undefined
    case 'instructions':
      return q.action === 'read' || q.action === 'forget'
    case 'environmentReveal':
      return q.action === 'hide'
    case 'providerSignIn':
      return q.action === 'list' || q.action === 'accounts' || q.action === 'cancel'
    case 'providerRotation':
    case 'mcpAccounts':
      return (
        q.action === 'list' || q.action === 'cancel' || q.action === 'configuration' || q.action === 'logs'
      )
    case 'linkWallet':
      return q.action === 'status' || q.action === 'close'
    case 'onePassword':
      return q.action === 'status' || q.action === 'close'
    case 'vault':
    case 'providerPool':
    case 'browserPolicy':
    case 'browserCloud':
      return !q.edit
    case 'watchConfig':
      return !q.change
    case 'shells':
      return q.action === 'inspect' || q.action === 'close' || q.action === 'forget'
    case 'watchBrowser':
      return (
        q.action === 'visibility' ||
        q.action === 'start' ||
        q.action === 'join' ||
        q.action === 'close' ||
        (q.action === 'send' &&
          ['view', 'follow', 'tab', 'ack', 'give'].includes(String(record(q.input).type)))
      )
    case 'browser':
      return q.action !== 'share' || q.enabled === false
    case 'managePlugin':
      return q.action === 'summary' || q.action === 'updates' || q.action === 'cancel'
    case 'checkins':
      return q.action === 'overview'
    case 'deck':
      return q.action === 'read'
    case 'agentChatCards':
    case 'watchBoard':
      return true
    case 'agentBoard':
      return !q.manage && !q.newBoard && !q.create
    case 'agentTask':
    case 'pluginAction':
      return !q.change
    case 'agentPairing':
    case 'agentKeys':
    case 'agentWebhooks':
    case 'agentAdvanced':
    case 'agentChannels':
    case 'agentMemory':
      return !q.edit
    case 'hqImport':
      return q.action !== 'recover'
    case 'gatewayBackup':
      return q.action === 'export' || q.action === 'discard'
    case 'modelSetup':
      return q.action === 'load'
    case 'jobDetails':
      return (
        ['catalog', 'builtins', 'choices', 'working', 'get', 'runs', 'output'].includes(String(q.action)) &&
        typeof q.action === 'string'
      )
    case 'safetyRules':
      return q.action === 'read'
    case 'userDevice':
      return q.action === 'status'
    // Testing a machine is a change: Hermes starts its own server there and leaves the tunnel open.
    case 'agentMachines':
      return q.action === 'list'
    case 'jobExtras':
      return q.action === 'support' || q.action === 'exists'
    case 'tileWork':
    case 'tiles':
      return q.action === 'list'
    case 'pageVersions':
    case 'tileVersions':
      return q.action === 'list' || q.action === 'preview'
    case 'cloud':
      return ['login', 'logout', 'list', 'detail', 'connect', 'discard', 'desktopSignOut'].includes(
        String(q.kind),
      )
    case 'roster':
      return !q.start
    case 'open':
      return q.connect !== 'start'
    default:
      return reads.has(key)
  }
}
export function allowsQuery(method: RpcName, params: unknown) {
  if (method === 'skills.manage')
    return ['browse', 'search', 'inspect'].includes(String(record(params).action))
  if (method === 'cron.manage') return record(params).action === 'list'
  return queries.has(method)
}
