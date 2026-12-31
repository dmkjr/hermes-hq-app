import type { SettingsRoute, State } from '../store'
import type { Bot } from './types'
import type { SharedPage, Workspace } from '../workspace'

export type ViewerKind = 'screen' | 'watchBrowser'
export function isViewer(kind?: string): kind is ViewerKind {
  return kind === 'screen' || kind === 'watchBrowser'
}
export type WindowView =
  | { kind: ViewerKind; sid?: string; chatOnly: boolean }
  | { kind: 'settings'; route: SettingsRoute }
  | { kind: 'tasks'; task?: string; taskView?: Workspace['taskView'] }
  | ({ kind: 'file' } & Required<Pick<State, 'preview' | 'viewer'>> & Pick<State, 'fileSource'>)
export type UtilityLaunch = WindowView & { profile: string; bots: Bot[] }
export type GatewayEntry = 'add' | 'ssh' | 'cloud' | 'cloud-agent' | 'openclaw' | 'hq'
export type UtilityIntent =
  | { type: 'chat'; profile: string; sid?: string; note?: string }
  | { type: 'computer'; profile:string; setup?: boolean }
  | { type: 'phone'; profile: string; sid: string; call: string }
  | { type: 'draft'; profile: string; text: string }
  /** A plugin page whose routes need the web server restarted. */
  | { type: 'pluginRestart'; profile: string; plugin: string; label: string }
  | { type: 'work'; page: SharedPage | 'chat'; profile?: string }
  | { type: 'tasksChanged' }
  | { type: 'planTaken'; offer: string }
  | { type: 'goalUpdate'; goal: string }
  | { type: 'watchBrowser'; profile: string; sid?: string }
  | { type: 'gateways'; entry?: GatewayEntry }
  | { type: 'preferences'; changes: Partial<State['prefs']> }
export type UtilityCommand =
  | { action: 'titleDoubleClick' }
  | { action: 'open'; view: UtilityLaunch }
  | { action: 'ready' }
  | { action: 'protect'; dirty: boolean }
  | { action: 'focusOwner'; intent: UtilityIntent }
  | { action: 'close' }
