import type { Question } from './types'

/** One request another saved gateway is waiting on, as the Approvals card shows it.
 * The ticket is the only handle this window gets. Main keeps what it stands for. */
export type GatewayRequest = {
  ticket: string
  gateway: string
  /** The gateway's name, unique in the list. */
  name: string
  profile: string
  bot: string
  sid: string
  openClaw: boolean
  /** HQ runs this Bot itself. */
  hq?: boolean
  /** Nothing can be answered here: this window, that gateway, or only that chat, is read-only. */
  blocked?: 'window' | 'gateway' | 'chat'
  /** Absent when its words are not known here, or when it must be answered in its own chat. */
  question?: Question
  /** It waits for something this card never collects, such as a password. */
  ownChat?: boolean
}
export type GatewayRequestList = {
  requests: GatewayRequest[]
  /** Gateways whose waiting chats are all accounted for above. */
  read: string[]
  /** Names of saved gateways whose first answer is still on its way. */
  checking: string[]
  /** Names of saved gateways that could not be checked. */
  unchecked: string[]
}
export type GatewayAnswer = {
  ticket: string
  value: string
  answers?: Record<string, string | null | undefined>
  include?: number[]
  reason?: string
  dismiss?: boolean
  lock?: { qid: string; answer: string | null }
}
export type GatewayRequestsCall =
  | { action: 'list' }
  | { action: 'close' }
  | ({ action: 'answer' } & GatewayAnswer)
export type GatewayRequestsReply = { list?: GatewayRequestList; remaining?: string[] }

// Main sends these words and the window translates them, so both sides share one spelling.
export const requestChanged = 'This request changed or is no longer available. Open chat to review it.'
export const requestExpired = 'This request expired.'
export const requestUnconfirmed = 'Answer sent, but not confirmed. Open chat to review its status.'
export const requestReadOnly = 'This gateway is read-only.'
export const windowReadOnly = 'This window is read-only. Open Gateways to allow changes.'
export const requestSending = 'A response is already being checked.'
