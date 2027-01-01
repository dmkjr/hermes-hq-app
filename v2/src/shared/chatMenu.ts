import { record } from './identity'

/** What the Mac's Chat menu can do to the chat on screen. Everything else is dimmed. */
export const chatCommandIds = [
  'memo',
  'talk',
  'readAloud',
  'rename',
  'pin',
  'unread',
  'model',
  'prompts',
  'usage',
  'prices',
  'files',
  'changes',
  'branch',
] as const
export type ChatCommand = (typeof chatCommandIds)[number]
export type ChatMenu = {
  /** Who Talk talks to. */
  name: string
  can: ChatCommand[]
  pinned?: boolean
  unread?: boolean
  readAloud?: boolean
  /** Usage opens a count of tokens. There are no plan limits. */
  tokens?: boolean
}

export function chatMenu(value: unknown): ChatMenu | undefined {
  const v = record(value)
  if (typeof v.name !== 'string' || !Array.isArray(v.can)) return
  const can = v.can as unknown[]
  return {
    name: /[\x00-\x1f]/.test(v.name) ? '' : v.name.slice(0, 70),
    can: chatCommandIds.filter((id) => can.includes(id)),
    pinned: v.pinned === true,
    unread: v.unread === true,
    readAloud: v.readAloud === true,
    tokens: v.tokens === true,
  }
}

export type ChatCommandItem = {
  label: string
  action: string
  accelerator?: string
  enabled: boolean
  checked?: boolean
}

/** The Chat menu's commands in iPhone's order, one array for each group. */
export function chatMenuItems(
  chat: ChatMenu | undefined,
  talk: 'live' | 'muted' | undefined,
  text: (key: string) => string = (key) => key,
): ChatCommandItem[][] {
  const row = (label: string, id: ChatCommand, accelerator?: string): ChatCommandItem => ({
    label: text(label),
    action: 'desk.chat.' + id,
    accelerator,
    enabled: !!chat?.can.includes(id),
  })
  const name = chat?.can.includes('talk') && chat.name
  const talking = row('Talk', 'talk', 'CmdOrCtrl+Shift+T')
  if (name) talking.label = text('Talk to %@').replace('%@', () => name)
  return [
    [row('Record Voice Memo', 'memo', 'CmdOrCtrl+Shift+R'), talking],
    [
      {
        label: text(talk === 'muted' ? 'Unmute Talk' : 'Mute Talk'),
        action: 'desk.talkMute',
        accelerator: 'CmdOrCtrl+Shift+M',
        enabled: !!talk,
      },
      // Export keeps this key until a call is live.
      {
        label: text('End Talk'),
        action: 'desk.talkEnd',
        accelerator: talk && 'CmdOrCtrl+Shift+E',
        enabled: !!talk,
      },
      { ...row('Read Replies Aloud', 'readAloud'), checked: chat?.readAloud === true },
    ],
    [
      row('Rename…', 'rename'),
      row(chat?.pinned ? 'Unpin' : 'Pin', 'pin', 'CmdOrCtrl+Shift+P'),
      row(chat?.unread ? 'Mark as Read' : 'Mark as Unread', 'unread', 'CmdOrCtrl+Shift+U'),
    ],
    [
      row('Choose Model…', 'model', 'Control+Command+M'),
      row('Prompts…', 'prompts'),
      row(chat?.tokens ? 'Token Usage' : 'Usage & Limits', 'usage'),
      row('Model Prices', 'prices'),
    ],
    [row('Chat Files', 'files'), row('Chat Changes', 'changes'), row('Branch in New Chat', 'branch')],
  ]
}
