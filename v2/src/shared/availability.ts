import { paymentsAvailable } from './payments'
import { macOrWindows } from './computer'
import { wordsMode } from './liveWords'
import { clawSections, desktopTools, sessionWorkspaceKey } from './clawSections'
import { isSetupArea } from './modelSetup'
import type { AgentPage } from './agent'
import type { HostInfo } from './types'
import type { Destination } from '../workspace'

// Each window stays attached to one gateway. Electron enforces local-only
// operations independently, including when a stale shortcut is used.
export function isRemote(host?: HostInfo) {
  return host?.gatewayName !== undefined
}

export function isOpenClaw(host?: HostInfo) {
  return host?.engine === 'openclaw'
}

/** HQ runs these Bots itself. It speaks the same language as OpenClaw, so `isOpenClaw` is true as well. */
export function isHQ(host?: HostInfo) {
  return host?.harness === 'hq'
}

/** The product behind this window, for sentences that name it. */
export function engineName(host?: HostInfo): 'HQ' | 'OpenClaw' | 'Hermes' {
  return isHQ(host) ? 'HQ' : isOpenClaw(host) ? 'OpenClaw' : 'Hermes'
}

/** OpenClaw brings its own themes and desktop look. HQ's own Bots wear HQ's. */
export function clawLook(host?: HostInfo) {
  return isOpenClaw(host) && !isHQ(host)
}

/** OpenClaw arranges chats its own way: Pinned, Needs you, Snoozed, Recent. HQ's own Bots use the Hermes list. */
export const clawList = clawLook

/** Projects hold chats of several Bots. OpenClaw has none, and an older HQ on the Mac does not have them yet. */
export function hasProjects(host?: HostInfo) {
  return !clawList(host) && (!isHQ(host) || !!host?.hqCan?.projects)
}

export function canOpenPreference(host: HostInfo | undefined, tab: string) {
  if (tab === 'Device Access') return host?.platform === 'darwin' && !isOpenClaw(host)
  // An iPhone or iPad uses the Bots that HQ runs on a Mac.
  if (tab === 'Phones') return host?.platform === 'darwin' && isHQ(host)
  return (
    !isOpenClaw(host) ||
    [
      'General',
      'Appearance',
      'Chat & browser',
      'Typing & shortcuts',
      'Notifications',
      'Voice & microphone',
      'Backup & recovery',
      'About HQ Bot',
    ].includes(tab)
  )
}

type VoicePreferences = Parameters<typeof wordsMode>[0]
// OpenClaw has no transcription service for apps. Its chats always use speech
// recognition on this computer, whatever is chosen for a Hermes gateway.
export function voiceWords(host: HostInfo | undefined, prefs: VoicePreferences) {
  if (isOpenClaw(host)) return macOrWindows(host?.platform) ? ('mac' as const) : ('clip' as const)
  return wordsMode(prefs, macOrWindows(host?.platform), host?.platform === 'darwin')
}
export function transcribesOnGateway(host: HostInfo | undefined, prefs: VoicePreferences) {
  return !isOpenClaw(host) && !!prefs.gatewayTranscription
}
export function canUseMicrophone(host: HostInfo | undefined, prefs: VoicePreferences) {
  return canRecord(host, prefs.gatewayTranscription, voiceWords(host, prefs))
}

export function canRecord(host: HostInfo | undefined, gatewayTranscription?: boolean, recognition?: string) {
  if (isOpenClaw(host)) return !host!.readOnly && macOrWindows(host!.platform) && recognition === 'mac'
  return (
    !!host &&
    !host.readOnly &&
    (!isRemote(host) ||
      gatewayTranscription === true ||
      (macOrWindows(host.platform) && recognition === 'mac'))
  )
}

export function canOpenAgent(host: HostInfo | undefined, page: AgentPage, query?: string) {
  // Listed by name, so a page stays closed until HQ's own Bots have it, also before the first catalog arrives.
  if (isHQ(host)) {
    if (page === 'model') return !query
    if (page === 'system' && query === 'gateway-usage') return !!host?.hqCan?.usage
    return page === 'system' && query === 'schedules' && host?.clawCatalogs?.jobs === true
  }
  if (isOpenClaw(host)) {
    if (page !== 'system') return false
    const catalogs = host?.clawCatalogs
    const workspaceKey = sessionWorkspaceKey(query)
    const target = workspaceKey ? 'sessionWorkspace' : query
    if (catalogs) {
      if (
        target &&
        catalogs.tools &&
        Object.values(desktopTools).some((tool) => tool === target) &&
        !catalogs.tools.includes(target)
      )
        return false
      if (query === 'jobs' || query === 'schedules') return catalogs.jobs !== false
      if (query === 'projects') return catalogs.projects !== false
      if (query === 'skills') return catalogs.skills
      if (query === 'plugins') return catalogs.plugins
      if (query === 'skillManager') return catalogs.skills || catalogs.skillSearch || catalogs.skillTools
      if (query === 'pluginManager') return catalogs.plugins || catalogs.pluginBrowse || catalogs.pluginPages
    }
    return !query || Object.hasOwn(clawSections, query) || !!workspaceKey
  }
  if (page === 'extensions' && query === 'shopping' && !paymentsAvailable()) return false
  if (!isRemote(host)) return true
  if (query?.startsWith('field/')) return false
  switch (page) {
    case 'settings':
      return true
    case 'memory':
      return query === 'learning'
    case 'system':
      return (
        !query ||
        query.startsWith('schema/') ||
        ['maintenance', 'gateway-usage', 'logs', 'safety', 'machines'].includes(query)
      )
    case 'model':
      return !query || query === 'provider-accounts' || query === 'custom-endpoints' || isSetupArea(query)
    case 'channels':
      return (
        !query || ['catalog', 'webhooks', 'pairing'].includes(query) || /^[A-Z_][A-Z0-9_]{0,159}$/.test(query)
      )
    case 'keys':
    case 'profile':
    case 'extensions':
    case 'session':
    case 'slash':
    case 'projects':
    case 'activity':
    case 'inbox':
      return true
    default:
      return false
  }
}

/** The Tiles page. HQ's own Bots have it when this HQ keeps their board. */
export const hasTiles = (host?: HostInfo) => !isOpenClaw(host) || (isHQ(host) && !!host?.hqCan?.tiles)

export function canOpenWork(host: HostInfo | undefined, page: Destination | 'sessions') {
  if (page === 'sessions') return true
  if (page === 'tiles') return hasTiles(host)
  if (isHQ(host)) return page === 'memory' || page === 'skills' || (page === 'files' && !!host?.hqCan?.files) || (page === 'tasks' && !!host?.hqCan?.tasks && host.remoteTasks !== false)
  if (isOpenClaw(host)) return false
  if (page === 'tasks' && isRemote(host)) return host?.remoteTasks !== false
  return !isRemote(host) || page !== 'memory'
}
