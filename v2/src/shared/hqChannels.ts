/** Standalone HQ messaging. A saved secret never travels back to a client. */
export const channelNames = { slack: 'Slack', telegram: 'Telegram', discord: 'Discord', whatsapp: 'WhatsApp' } as const
export type Channel = keyof typeof channelNames
export type ChannelStatus = {
  revision: string
  bots: { id: string; name: string; eligible: boolean }[]
  routes: {
    provider: Channel
    agentId: string
    senders: string[]
    room: string
    state: 'starting' | 'listening' | 'retrying' | 'paused'
    failed: boolean
  }[]
}
type Change = { agentId: string; revision: string; confirm: true }
export type ChannelChange = Change & (
  | { action: 'remove'; provider: Channel }
  | { action: 'install'; provider: 'slack'; clientId: string; redirect: string; room: string; senders: string }
  | { action: 'enable'; provider: Channel; senders: string; room: string; token?: string; appToken?: string
      callback?: string; clientSecret?: string; phoneId?: string; appSecret?: string; verifyToken?: string }
)
export type ChannelReply = ChannelStatus & { url?: string }
