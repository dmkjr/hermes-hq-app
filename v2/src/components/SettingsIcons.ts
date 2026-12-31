import { Keyboard, Smartphone, WandSparkles, type LucideIcon } from 'lucide-react'
import type { AgentPage, AgentRoute } from '../shared/agent'
import type { SettingsTab } from '../store'
import { navigationIcons as art, pinIcon } from './NavigationIcon'

// A search result uses the icon of the page it opens, including individual controls.
export const preferenceIcons: Record<SettingsTab, LucideIcon> = {
  General: art.settings,
  Appearance: art.appearance,
  'Chat & browser': art.chat,
  'Typing & shortcuts': Keyboard,
  Notifications: art.notifications,
  'Voice & microphone': art.voice,
  'Device Access': art.access,
  Phones: Smartphone,
  'Backup & recovery': art.backup,
  'About HQ Bot': art.about,
  'Tools & permissions': art.capabilities,
  'Check-ins': art.proactive,
  'Tile Model': art.tiles,
  'Vault & keys': art.vault,
  Usage: art.usage,
}

const agentIcons: Record<AgentPage, LucideIcon> = {
  settings: art.advanced,
  profile: art.profiles,
  model: art.providers,
  memory: art.memory,
  projects: art.projects,
  board: art.board,
  session: art.sessions,
  inbox: art.inbox,
  activity: art.activity,
  slash: art.terminal,
  setup: WandSparkles,
  keys: art.keys,
  extensions: art.plugins,
  channels: art.channels,
  system: art.status,
  console: art.terminal,
}

export function configurationIcon({ page, query }: AgentRoute) {
  if (page === 'system' && query) return pinIcon('openclaw-' + query, agentIcons.system)
  if (page === 'settings' && query === '#models') return art.models
  if (page === 'settings' && query === '#memory') return art.memory
  return agentIcons[page]
}
