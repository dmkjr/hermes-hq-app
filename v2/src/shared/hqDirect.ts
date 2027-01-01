/** A separate browser grant for each Bot. The renderer never sees credentials or a callback URL. */
export const directApps = { notion: 'Notion', linear: 'Linear' } as const
export type DirectApp = keyof typeof directApps
export type DirectMode = 'off' | 'read' | 'write'
export type DirectAccount = {
  slug: DirectApp
  mode: DirectMode
  revision: string
  pending?: boolean
  failed?: boolean
}
export type DirectStatus = { agentId: string; accounts: DirectAccount[]; autoApprove: boolean }
export type DirectChange = { agentId: string; slug: DirectApp; mode: DirectMode | 'connect' | 'cancel'; revision: string }
