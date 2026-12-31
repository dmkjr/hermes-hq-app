import type { MemoClip } from '../voice'

/** The chat a recording belongs to. A linked chat has no Bot of this gateway. */
export type TakeRef = { key: string; profile?: string }
/** An unsent recording kept on this Mac. Its audio stays encrypted in the main process until it is reviewed. */
export type MemoTake = TakeRef & {
  sid?: string
  seconds: number
  time: number
  transcript?: string
  rate?: number
}
export type MemoTakeRequest =
  | { action: 'list' }
  /** `clip` is left out when only the transcript or speed changed. */
  | ({ action: 'save'; sid?: string; clip?: MemoClip; transcript?: string; rate?: number } & TakeRef)
  | ({ action: 'remove' } & TakeRef)
  | { action: 'move'; profile: string; key: string; to: string }
export type MemoTakeOps = {
  memoTakes: [MemoTakeRequest, MemoTake[]]
  memoTake: [TakeRef, MemoClip | null]
}
/** What waits on this Mac for a gateway, and goes with it. */
export type GatewayPending = { unsent: number; recordings: number }

/** The keys of a linked chat: before its owner is known, and after. */
export const linkedDraftPrefixes = ['hq.linkedDraft:', 'hq.ownerDraft:']
export const takeSlot = ({ key, profile }: TakeRef) => JSON.stringify([profile ?? null, key])
