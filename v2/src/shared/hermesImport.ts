/** Only the system picker sees a path. Tickets refer to one folder on the computer that runs HQ. */
export type HermesProfile = { ticket: string; name: string; main: boolean }
export type HermesProfiles = { profiles: HermesProfile[]; skipped: boolean }
export type HermesReview = {
  ticket: string
  revision: string
  instructions: number
  notes: number
  skills: string[]
  schedules: string[]
  chats: number
  messages: number
  history: boolean
  warnings: string[]
}
export type HermesSelection = Pick<HermesReview, 'ticket' | 'revision' | 'history'> & {
  instructions: boolean
  notes: boolean
  skills: boolean
  schedules: boolean
}
export const hermesLabels = {
  instructions: 'Instructions and personality',
  notes: 'Preferences and memories for this Bot',
  skills: 'Skills · Off',
  schedules: 'Schedules · Paused',
} as const
export const hermesNotice = 'HQ leaves Hermes unchanged. Keys, accounts, permissions, scripts and attachments stay behind. Review personal text before sharing it with a model.'
export const hermesHistory = 'Include old chats'
export const hermesHistoryDetail = 'HQ copies text from state.db. You and this Bot can search it. Paired devices can read it too.'
export const hermesAccess = 'The new Bot starts with Ask first and its own folder. Review skills and schedules before turning them on.'
export const hermesSkipped = 'HQ skipped linked, unreadable or unsupported profiles.'
export const hermesEmpty = 'No compatible content selected. Choose what to copy or try another profile.'
export function hermesSelection(review: HermesReview): HermesSelection {
  const { ticket, revision, history, notes, instructions, schedules, skills } = review
  return { ticket, revision, history, notes: !!notes, instructions: !!instructions, skills: !!skills.length, schedules: !!schedules.length }
}
export function canImport(review: HermesReview, pick: HermesSelection) {
  return pick.ticket === review.ticket && pick.revision === review.revision && pick.history === review.history &&
    !!(pick.instructions && review.instructions || pick.notes && review.notes || pick.skills && review.skills.length ||
      pick.schedules && review.schedules.length || pick.history && review.chats)
}
