import type { GatewayEntry } from './shared/utilityWindows'
import {
  Archive,
  ChartNoAxesCombined,
  FileDiff,
  Globe,
  ListTree,
  Map,
  Network,
  PanelRightOpen,
  Server,
  Store,
  SquareTerminal,
} from 'lucide-react'
import { nativeGroups } from './shared/native'
import { set, toast } from './store'

export const nativeTools = {
  home: PanelRightOpen,
  gateway: Server,
  sessions: ListTree,
  artifacts: Archive,
  review: FileDiff,
  terminal: SquareTerminal,
  usage: ChartNoAxesCombined,
  'star-map': Map,
  'command-center': Network,
  marketplace: Store,
  composio: Network,
  'plugin-page.hermes-hq-gbrain': Globe,
}
export type NativeTool = keyof typeof nativeTools
export const connectorAliases = 'Apps & Integrations apps and integrations built-in connectors add connectors Notion Slack Gmail calendar Telegram Discord WhatsApp messaging'
// Search for actions by their names in Workspace. The only value passed to
// the helper is the owning destination, never a command or the search text.
export const workspaceAliases: Readonly<Partial<Record<string, string>>> = {
  'workspace-gateways': 'remote gateways Open Claw pair tunnel forwarding provisioning',
  'quick-actions': 'favorites routines',
  'plugin-page.hermes-hq-gbrain': 'knowledge base wiki saved facts recall',
  'config:voice': 'live realtime real time voice model speech to text phone calls beta setup',
  'import-sessions': 'Claude Code Codex conversations',
  marketplace: 'Hermes skills and plugins Nous Research Noose Research',
  'connect-apps': connectorAliases + ' Nous Research Noose Research native',
  connectors: 'Nous Research Noose Research native connectors',
  composio: 'Composio project connected accounts',
  'command-center': 'Hermes update diagnostics logs',
  appearance: 'high contrast theme bubble style corners background wallpaper app icon dock icon thinking bar working ring activity indicators',
  'device-access': 'calendar location contacts reminders photos permissions',
  'config:browser': 'profile Chrome',
  vault: '1Password sources credentials',
  shopping: 'Stripe Link Shop Pay checkout',
}
export const nativeEntries = nativeGroups.flatMap(({ entries }) => entries)
export const nativeShortcuts = nativeEntries.filter((entry): entry is { id: NativeTool; title: string } =>
  Object.hasOwn(nativeTools, entry.id),
)
export function openGateways(entry?: GatewayEntry) {
  if (window.hq?.utility)
    return void window.hq.windowAction({ action: 'focusOwner', intent: { type: 'gateways', entry } }).catch(toast)
  set({ gatewayOpen: entry ?? true })
}
export function openNative(id: string) {
  if (id === 'gateway') return openGateways()
  void window.hq.call('openWorkspace', { id }).catch(toast)
}
