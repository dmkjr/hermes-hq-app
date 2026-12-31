import { canOpenAgent, canOpenWork, isHQ, isOpenClaw } from './availability'
import type { ClawSection } from './clawSections'
import type { HostInfo } from './types'
import type { Destination } from '../workspace'

type Route = { page: Destination } | { section: ClawSection }
type BotActions = {
  defaultModel: 'profile' | 'agent' | 'readOnly'
  instructions: 'profile' | 'files' | 'preview' | 'unavailable' | 'hq'
  advanced: boolean
  skills?: Route
  memory?: Route
  permissions?: 'settings' | 'approvals'
  connections: 'apps' | 'gateway' | 'hq'
  channels?: boolean
  mcp?: boolean
  providers?: boolean
}

// Work pages backed by Hermes RPCs stay closed on OpenClaw. A shared
// destination can instead resolve to a supported tool in this same window.
export function workRoute(host: HostInfo | undefined, page: Destination): Route | undefined {
  if (canOpenWork(host, page)) return { page }
  if (!isOpenClaw(host)) return
  const access = host?.clawCatalogs
  if (page === 'jobs' && access?.jobs) return { section: 'schedules' }
  if (page === 'projects' && access?.projects) return { section: 'projects' }
}

function hermesActions(host?: HostInfo): BotActions {
  return {
    defaultModel: host?.readOnly ? 'readOnly' : 'profile',
    instructions: 'profile',
    advanced: canOpenAgent(host, 'settings'),
    skills: workRoute(host, 'skills'),
    memory: workRoute(host, 'memory'),
    permissions: 'settings',
    connections: 'apps',
  }
}

function openClawActions(host?: HostInfo): BotActions {
  const access = host?.clawCatalogs
  return {
    defaultModel: !host?.readOnly && access?.botModel ? 'agent' : 'readOnly',
    instructions: access?.agentFileContents ? 'preview' : access?.agentFiles ? 'files' : 'unavailable',
    advanced: false,
    skills: access && canOpenAgent(host, 'system', 'skillManager') ? { section: 'skillManager' } : undefined,
    memory: access?.memory ? { section: 'memorySettings' } : undefined,
    permissions: access?.approvals ? 'approvals' : undefined,
    connections: 'gateway',
    channels: access?.channels,
    mcp: access?.mcp,
    providers: access?.providers,
  }
}

function hqActions(host?: HostInfo): BotActions {
  return {
    defaultModel: host?.readOnly ? 'readOnly' : 'agent',
    instructions: 'hq',
    advanced: false,
    skills: workRoute(host, 'skills'),
    memory: workRoute(host, 'memory'),
    connections: 'hq',
  }
}

export function botActions(host?: HostInfo) {
  if (isHQ(host)) return hqActions(host)
  return isOpenClaw(host) ? openClawActions(host) : hermesActions(host)
}
