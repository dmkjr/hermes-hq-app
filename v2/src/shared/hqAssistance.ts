/** Public view only. Source chats, file fingerprints and learning evidence stay on this computer. */
export type HQAssistance = {
  agentId: string
  revision: string
  checkIns: boolean
  daily: number
  quietStart: number
  quietEnd: number
  learning: 'off' | 'review' | 'auto'
  pending: { id: string; title: string; due: number; watching: boolean }[]
  suggestions: { id: string; name: string; description: string; instructions: string; count: number }[]
}
export type AssistanceChange =
  | { field: 'checkIns'; value: boolean }
  | { field: 'daily' | 'quietStart' | 'quietEnd'; value: number }
  | { field: 'learning'; value: HQAssistance['learning'] }
  | { field: 'cancel' | 'dismiss' | 'save'; value: string }
