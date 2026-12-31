import { folderName } from '../shared/folderPath'
import { uiText } from '../shared/localization'
import { colors, ColorDot } from './SessionMarks'
import { ordinaryChat, sessionOrderKey } from '../shared/sessionVisibility'
import { saveChatOrder } from './chatDrag'
import { movedItem } from '../shared/chatOrder'
import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { Archive, ArchiveRestore, Copy, GitBranch, SquarePen, Mail, MailOpen, MessageSquare, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { Share } from './Details'
import { canOpenAgent, hasProjects, isHQ, isRemote } from '../shared/availability'
import {
  moveListedChat,
  branchListedChat,
  changeSession,
  type SessionRow,
  type SideAction,
} from '../sessionActions'
import { lockedSession } from '../sessionChanges'
import { record, storedId } from '../shared/identity'
import { protectedChat, reviewStamp } from '../shared/sessionReview'
import type { Bot, HostInfo } from '../shared/types'
import { get,openAgent, pref, selectBot, startDraft, toast, useHQ } from '../store'
import { foundFolder } from '../newChatProjects'
import { homeProject } from '../shared/sessionProjects'
import { anchor, copy, Menu, useResource, type Action, type MenuPoint } from './ui'
import { botMuteActions } from './BotMute'
import { favoriteAction } from './favoriteAction'
import { safeSummary } from './quick/savedSession'
import { RenameChat } from './RenameChat'
import { MoveProject } from './MoveProject'
import { useClawSessionMenu } from './ClawSessionMenu'
import { useSavedProjects } from './SavedProjects'
import { useDirectory } from './sessionDirectory'

export function sessionColorKey(profile: string, id: string, host?: HostInfo) {
  const engine = host?.engine === 'openclaw' ? 'claw' : 'hermes'
  const gateway = host?.gatewayId ?? 'local'
  return `${engine}:${gateway}:${profile}:${id}`
}
export function isLegacyColorUnambiguous(host?: HostInfo, botCount = 2) {
  return host?.engine !== 'openclaw' && botCount <= 1
}
export function resolveSessionColorKey(
  map: Record<string, unknown>,
  profile: string,
  id: string,
  host?: HostInfo,
  allowLegacy = false,
) {
  const scoped = sessionColorKey(profile, id, host)
  if (Object.hasOwn(map, scoped)) return scoped
  // Only fall back to legacy bare colors when unambiguous (single-bot Hermes).
  return allowLegacy && Object.hasOwn(map, id) ? id : scoped
}

type Target = {
  bot: Bot
  row: SessionRow
  at: MenuPoint
  trigger: HTMLElement
  shortcut: Action
  archived: boolean
  order: string[]
  // Every chat on screen, so choosing an order by hand moves nothing else.
  drawn?: string[]
  // The project a chat was dropped on. The move still asks first.
  to?: string
  main?: boolean
  // On a project page Done is the archive, and a coding chat can be marked closed.
  // `extra` holds a coding chat's history and what its Bot can be asked to do.
  project?: { done: Action; pin?: Action; mark?: Action; extra?: Action[] }
}
type PendingTarget = Pick<Target, 'at' | 'trigger' | 'project'> & { message: string }
export function useChatMenu(perform?: (row: SessionRow, action: SideAction) => Promise<boolean>, fromDirectory = false) {
  const [selection, set] = useState<Target | PendingTarget>()
  const target = selection && 'row' in selection ? selection : undefined
  const [share, review] = useState<Target>()
  const [move,chooseProject]=useState<Target>()
  const [rename, edit] = useState<Target>()
  const session = useClawSessionMenu()
  const host = useHQ((s) => s.host)
  const online = useHQ((s) => s.status === 'online')
  const recording = useHQ((s) => !!s.recording)
  // Read as the menu opens, for the project the chat is in. The lists share this answer.
  const hq = isHQ(host)
  const asks = !!target && !target.main && hasProjects(host) && online
  const saved = useSavedProjects(useDirectory().profiles, asks)
  const cwd = target && (target.row.cwd || target.row.workspace)
  const place = useResource(async () => asks && cwd && !hq ? await foundFolder(target.bot.id, cwd) : undefined, [asks, target?.bot.id, cwd])
  const gatewayKey = useHQ((s) =>
    JSON.stringify([
      s.gatewayTabs?.id,
      s.host?.gatewayId,
      s.host?.engine,
      s.host?.favoriteAccountDigest,
      s.host?.account?.provider,
      s.host?.account?.user,
    ]),
  )
  const gatewayRef = useRef(gatewayKey)
  gatewayRef.current = gatewayKey
  useLayoutEffect(() => {
    set(undefined)
    review(undefined)
    chooseProject(undefined)
    edit(undefined)
    session.clear()
  }, [gatewayKey, host?.readOnly])
  useLayoutEffect(() => {
    if (!online) {
      review(undefined)
      chooseProject(undefined)
      edit(undefined)
    }
  }, [online])
  function open(
    e: MouseEvent<HTMLElement>,
    bot: Bot,
    row: SessionRow | (() => Promise<SessionRow>),
    shortcut: Action,
    archived = false,
    lane: string[] | { keys: string[]; drawn: string[] } = [],
    project?: Target['project'],
    main = false,
  ) {
    e.preventDefault()
    e.stopPropagation()
    const at = e.type === 'contextmenu' ? { x: e.clientX, y: e.clientY } : anchor(e, false, true)
    if (at.trigger && at.trigger === selection?.trigger) return set(undefined)
    const { keys: order, drawn } = Array.isArray(lane) ? { keys: lane, drawn: undefined } : lane
    const entry = { at, bot, shortcut, archived, order, drawn, project, main, trigger: e.currentTarget }
    if (typeof row !== 'function') return set({ ...entry, row })
    // Some project trees omit the message count needed for a reviewed mutation.
    // Only the currently open menu may receive the resolved session.
    const openedGateway = gatewayRef.current
    const pending = { ...entry, message: 'Checking chat…' }
    set(pending)
    void row().then(
      (result) =>
        set((current) =>
          current === pending && gatewayRef.current === openedGateway ? { ...entry, row: result } : current,
        ),
      () =>
        set((current) =>
          current === pending && gatewayRef.current === openedGateway
            ? { ...entry, message: 'Chat unavailable. Refresh the project.' }
            : current,
        ),
    )
  }
  function actions(target: Target): Action[] {
    const { bot, shortcut, archived, order, drawn = order, project, main } = target
    // Every action below then knows that the person chose it from an archived chat.
    const row: SessionRow = archived ? { ...target.row, archived: true } : target.row
    const sid = storedId(row)!
    const disabled = !!(
      host?.readOnly ||
      !online ||
      row.running ||
      lockedSession(bot.id, sid) ||
      protectedChat(row)
    )
    const run = (action: SideAction) => () =>
      void (perform ? perform(row, action) : changeSession(bot.id, row, action).catch(toast))
    const identifiers: Action[] = [
      ...(host?.engine === 'openclaw' && !hq &&
      sid.startsWith('agent:' + bot.id + ':') &&
      canOpenAgent(host, 'system', 'sessionWorkspace/' + sid)
        ? [{
            divider: true,
            label: uiText("Session workspace…"),
            disabled: !online,
            action: () => openAgent('system', 'sessionWorkspace/' + sid, bot.id),
          }]
        : []),
      { divider: true, label: uiText("Copy chat ID"), icon: Copy, action: () => void copy(sid) },
    ]
    const colorKey = sessionColorKey(bot.id, row.id, host)
    const allowLegacy = isLegacyColorUnambiguous(host, get().bots.length)
    const color: Action = {
      label: uiText("Color"),
      sub: [...colors, 'No color'].map((label, i) => ({
        label,
        leading: <ColorDot value={i} />,
        choice: 'radio' as const,
        checked: (() => {
          const map = record(get().prefs.sessionPrefs.colors)
          const value = map[resolveSessionColorKey(map, bot.id, row.id, host, allowLegacy)]
          return (typeof value === 'number' && colors[value] ? value : colors.length) === i
        })(),
        action: () => {
          const p = get().prefs.sessionPrefs
          const next = { ...record(p.colors) }
          if (i === colors.length) {
            if (allowLegacy && Object.hasOwn(next, row.id)) next[colorKey] = colors.length
            else delete next[colorKey]
          } else next[colorKey] = i
          pref({ sessionPrefs: { ...p, colors: next } })
        },
      })),
    }
    const share: Action = {
      label: uiText("Share or export chat…"),
      disabled: !online || row.running || protectedChat(row),
      action: () => review({ ...target, row }),
    }
    // A Bot's main chat stays pinned to its Bot. It has the session actions and nothing that would move it.
    if (main) return [...session.items({ bot, row, main }, disabled), { ...share, divider: true }, ...identifiers]
    const items: Action[] = [
      ...(archived ? [{ label: uiText("Open chat"), icon: MessageSquare, action: () => void selectBot(bot.id, sid, false, row, fromDirectory).catch(toast) }] : []),
      ...(project?.extra ?? []),
      ...(project ? [{ ...project.done, disabled }] : []),
      project?.pin ?? {
        label: row.pinned ? uiText("Unpin chat") : uiText("Pin chat"),
        icon: row.pinned ? PinOff : Pin,
        disabled,
        action: run(row.pinned ? 'unpin' : 'pin'),
      },
      {
        label: row.unread ? uiText("Mark as read") : uiText("Mark as unread"),
        icon: row.unread ? MailOpen : Mail,
        disabled,
        action: run(row.unread ? 'read' : 'unread'),
      },
    ]
    items.push(...botMuteActions(bot, true))
    items.push({ label: uiText("Rename chat"), icon: Pencil, disabled, action: () => edit({ ...target, row }) })
    const title = safeSummary(row.title) || uiText('Untitled chat')
    const favorite = ordinaryChat(row)
      ? [favoriteAction({ kind: 'chat', bot: bot.id, botName: bot.name, session: sid, title })] : []
    if (host?.engine !== 'openclaw') {
      items.push(
        { label: uiText("Branch in new chat"), icon: GitBranch, disabled, action: () => void branchListedChat(bot.id, row, fromDirectory).catch(toast) },
        ...favorite,
        share,
      )
    } else items.push(
      ...(host.hqCan?.branch && ordinaryChat(row)
        ? [{ label: uiText("Branch in new chat"), icon: GitBranch, disabled, action: () => void branchListedChat(bot.id, row, fromDirectory).catch(toast) }] : []),
      ...favorite, ...session.items({ bot, row }, disabled), { ...share, divider: true })
    items.push({ ...shortcut, divider: true })
    // A chat in a folder another Bot saved is not this Bot's project, so it offers nothing.
    const own = saved.find(bot.id, row)
    const holder = saved.all.find((project) => project.key === own)?.holders.find((item) => item.profile === bot.id)
    const folder = own === homeProject ? place.value : undefined
    // The place is kept while the answer is on its way, so nothing below it moves under the pointer.
    if (!holder && !folder && cwd && !hq && (saved.loading || place.loading))
      items.push({ label: uiText('New chat in %@').replace('%@', () => folderName(cwd)), icon: SquarePen, disabled: true })
    if (folder)
      items.push({
        label: uiText('New chat in %@').replace('%@', () => folder.name),
        icon: SquarePen,
        disabled: !online || !!host?.readOnly || recording,
        action: () => startDraft(bot.id, '', folder, fromDirectory),
      })
    else if (holder)
      items.push({
        label: uiText('New chat in %@').replace('%@', () => holder.item.name),
        icon: SquarePen,
        disabled: !online || !!host?.readOnly || recording || !saved.projects.some((project) => project.key === own),
        action: () => startDraft(bot.id, '', { id: holder.item.id, name: holder.item.name, key: own }, fromDirectory),
      })
    // A scheduled run stays with its job.
    if (hq && hasProjects(host) && ordinaryChat(row))
      items.push({ label: uiText("Move to project…"), disabled, action: () => chooseProject({ ...target, row }) })
    if (host?.engine !== 'openclaw') {
      items.push({ label: uiText("Move to project…"), disabled, action: () => chooseProject({ ...target, row }) })
      if (!isRemote(host))
        items.push({
          label: uiText("Move to project folder…"),
          disabled,
          action: () => void moveListedChat(bot.id, row).catch(toast),
        })
      if (row.git_branch)
        identifiers.push({ label: uiText("Copy branch name"), icon: Copy, action: () => void copy(row.git_branch!) })
    }
    const index = order.indexOf(sessionOrderKey(bot.id, row.id))
    if (index >= 0 && order.length > 1) {
      for (const step of [-1, 1]) {
        const dest = index + step
        items.push({
          label: step < 0 ? uiText("Move up") : uiText("Move down"),
          disabled: dest < 0 || dest >= order.length,
          action: () => saveChatOrder(movedItem(order, index, dest), drawn),
        })
      }
    }
    items.push(color)
    if (project?.mark) items.push({ ...project.mark, disabled: disabled || project.mark.disabled })
    items.push(...identifiers)
    if (!project) items.push({
      divider: true,
      label: archived ? uiText("Restore chat") : uiText("Archive chat"),
      icon: archived ? ArchiveRestore : Archive,
      disabled,
      action: run(archived ? 'restore' : 'archive'),
    })
    if (host?.engine !== 'openclaw')
      items.push({
        label: uiText("Delete chat"),
        icon: Trash2,
        disabled,
        danger: true,
        divider: true,
        action: run('delete'),
      })
    else items.push(...session.remove({ bot, row }, disabled))
    return items
  }
  const id = storedId(rename?.row)
  const permissionKey = gatewayKey + ':' + String(!!host?.readOnly)
  const view =
    move && !host?.readOnly && online ? (
      <MoveProject key={permissionKey + ':' + move.bot.id + ':' + (storedId(move.row) ?? '')} bot={move.bot} row={move.row} to={move.to} close={() => chooseProject(undefined)} />
    ) : share && online ? (
      <Share key={permissionKey + ':' + share.bot.id + ':' + (storedId(share.row) ?? '')} bot={share.bot} row={share.row} close={() => review(undefined)} />
    ) : rename && id && !host?.readOnly && online ? (
      <RenameChat
        key={permissionKey + ':' + rename.bot.id + ':' + id}
        t={{ profile: rename.bot.id, sid: id, requested: id, title: rename.row.title }}
        // A project's list can leave the message count out. The gateway's own revision check still applies.
        archived={rename.row.archived}
        listed={typeof rename.row.message_count === 'number' ? reviewStamp(rename.row) : undefined}
        close={() => edit(undefined)}
      />
    ) : selection && 'message' in selection ? (
      <Menu key={permissionKey + ':checking-chat'} at={selection.at} trigger={selection.trigger} close={() => set(undefined)} items={[
        ...(selection.project ? [selection.project.done] : []),
        ...(selection.project?.pin ? [selection.project.pin] : []),
        { label: selection.message, disabled: true },
      ]}/>
    ) : (
      target && (
        <Menu key={permissionKey + ':menu'} at={target.at} items={actions(target)} trigger={target.trigger} close={() => set(undefined)} />
      )
    )
  const moveTo = (bot: Bot, row: SessionRow, to: string) => chooseProject({ bot, row, to } as Target)
  return { open, moveTo, view: session.view || view }
}
