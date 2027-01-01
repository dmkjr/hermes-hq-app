import { create } from 'zustand'
import { folderActions } from './components/ChangedFiles'
import { pinAction } from './components/Sidebar'
import { branchChat, changeSession, type SessionRow } from './sessionActions'
import { useSessionChanges } from './sessionChanges'
import { chatFileCount } from './chatFiles'
import { canUseMicrophone, isHQ, isOpenClaw } from './shared/availability'
import type { ChatCommand, ChatMenu } from './shared/chatMenu'
import { storedId } from './shared/identity'
import { protectedChat } from './shared/sessionReview'
import { readsAloud } from './shared/voicePreferences'
import { setReadReplies } from './replyReader'
import { startTalk } from './startTalk'
import { get, hasUnread, markSeen, markUnread, modal, openAgent, set, settings, toast, useHQ, type State } from './store'

/** The open side chat's list row: only it knows whether the chat is pinned or unread. */
export const useChatRow = create<{ key?: string; row?: SessionRow }>(() => ({}))

const shown = (s: State) =>
  s.noChat || s.workspace || s.manage || !s.bots.length ? undefined : s.threads[s.key]
// Behind a dialog or a call's own window the chat is not on screen, and desktopAction would drop the command.
const covered = (s: State) => !!(s.modal || s.gatewayOpen || s.discardWork)

/** What the menu bar offers for the chat on screen: the same rules as the chat's own buttons. */
export function chatMenuState(s: State, listed = useChatRow.getState()): ChatMenu | undefined {
  const t = shown(s)
  const bot = t && s.bots.find((b) => b.id === s.active)
  if (!t || !bot || covered(s)) return
  const { host, prefs, key } = s
  const online = s.status === 'online'
  const claw = isOpenClaw(host)
  const room = !!bot.members
  const readonly = !!(host?.readOnly || t.readonly)
  const ready = online && !readonly && !t.cachedAt && !t.loading && !t.error && !t.submitting && !s.recording
  const speech = ready && !room && canUseMicrophone(host, prefs) && !s.liveTalkKey
  // A side chat that is still opening has no id yet. It must never pin or mark the bot instead.
  const side = !!t.requested
  const row = side && listed.key === key ? listed.row : undefined
  const draft = key.includes('::draft-') && !claw && !room && !t.sid && !t.requested && !t.submitting
  const folder = !claw && !room && !t.cachedAt && !t.loading && !s.recording
  const rules: Record<ChatCommand, boolean> = {
    memo: speech && !t.files.some((file) => file.memo),
    talk: speech && !t.running,
    readAloud: !room,
    rename: ((side && !!t.sid) || draft) && !readonly,
    pin: side
      ? !!row && online && !readonly && !row.running && !protectedChat(row)
      : !draft && !host?.readOnly,
    unread: side ? !!row && online && !readonly && !row.running && !protectedChat(row) : !draft,
    model: !room,
    prompts: true,
    usage: (!claw || !!host?.hqCan?.usage) && !room && online,
    prices: !claw && !room && online,
    files: folder || chatFileCount(bot.id, t.sid) > 0,
    changes: folder,
    branch: (!claw || !!host?.hqCan?.branch) && !room && !!t.sid && !readonly && !t.archived && online,
  }
  return {
    name: bot.name,
    can: (Object.keys(rules) as ChatCommand[]).filter((id) => rules[id]),
    pinned: side ? !!row?.pinned : bot.pinned && !bot.hidden,
    unread: side ? !!row?.unread : hasUnread(bot, prefs),
    readAloud: readsAloud(prefs),
    tokens: isHQ(host),
  }
}

/** Follows the open side chat's row, so Pin and Unread name what they will do. */
export function watchChatRow() {
  let wanted = ''
  const follow = () => {
    const s = get()
    const t = shown(s)
    const { sid, profile } = t ?? {}
    if (!sid || !t?.requested || s.status !== 'online') {
      wanted = ''
      if (useChatRow.getState().key) useChatRow.setState({ key: undefined, row: undefined })
      return
    }
    const next = JSON.stringify([
      s.key,
      sid,
      s.host?.gatewayId,
      useSessionChanges.getState().version,
      !!t.running,
    ])
    if (next === wanted) return
    wanted = next
    const key = s.key
    void window.hq
      .call('sessions', { profile: profile!, query: sid })
      .then((list) => {
        if (wanted === next)
          useChatRow.setState({ key, row: list.sessions.find((row) => storedId(row) === sid) })
        // The menu keeps Pin and Unread dimmed; the chat list reports the connection problem.
      })
      .catch(() => {
        if (wanted === next) useChatRow.setState({ key, row: undefined })
      })
  }
  const stops = [useHQ.subscribe(follow), useSessionChanges.subscribe(follow)]
  follow()
  return () => stops.forEach((stop) => stop())
}

export function chatMenuAction(id: string) {
  const s = get()
  const menu = chatMenuState(s)
  const t = shown(s)
  const bot = s.bots.find((b) => b.id === s.active)
  if (!t || !bot || !menu?.can.includes(id as ChatCommand)) return
  const { key } = s
  const row = t.requested && useChatRow.getState().key === key ? useChatRow.getState().row : undefined
  switch (id as ChatCommand) {
    case 'memo':
      return modal('voiceMemo')
    case 'talk':
      return startTalk()
    case 'readAloud':
      return setReadReplies(!menu.readAloud)
    case 'rename':
      return modal('renameChat')
    case 'pin':
      if (row) return void changeSession(bot.id, row, row.pinned ? 'unpin' : 'pin').catch(toast)
      return pinAction(bot).action()
    case 'unread':
      if (row) return void changeSession(bot.id, row, row.unread ? 'read' : 'unread').catch(toast)
      return menu.unread ? markSeen(bot.id, Date.now(), true) : markUnread(bot.id)
    case 'model':
      return modal('model')
    case 'prompts':
      return modal('snippets')
    case 'usage':
      return isHQ(s.host) ? openAgent('system', 'gateway-usage', bot.id) : settings('Usage', bot.id)
    case 'prices':
      modal('model')
      return set({ modelPrices: true })
    case 'files':
    case 'changes':
      if (id === 'files' && isHQ(s.host)) return modal('chatFiles')
      return folderActions(key)[id === 'files' ? 0 : 1]?.action?.()
    case 'branch':
      return void branchChat(key)
  }
}
