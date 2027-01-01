/** A team belongs to a single HQ conversation. Its lead is always the Bot that owns the chat. */
export const maxSpecialists = 4

/** Channel conversations and scheduled runs have a separate audience and authorization. */
export const canHaveTeam = (sid: string) => !!sid && !sid.includes(':cron:') && !sid.includes(':channel:')

export type HQTeamBot = {
  id: string
  name: string
  model: string
  available: boolean
}
export type HQAssignment = {
  id: string
  bot: string
  name: string
  goal: string
  status: 'review' | 'working' | 'done' | 'stopped' | 'failed' | 'declined'
  result?: string
}
export type HQTeam = {
  revision: string
  lead: string
  members: string[]
  bots: HQTeamBot[]
  tasks: HQAssignment[]
  editable: boolean
}
export type HQTeamRequest =
  | { action: 'team'; sessionKey: string }
  | { action: 'teamMembers'; sessionKey: string; revision: string; members: string[] }
  | { action: 'teamStop'; sessionKey: string; id: string }
