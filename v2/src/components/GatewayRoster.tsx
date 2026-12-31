import { uiText } from '../shared/localization'
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, EyeOff, Info, KeyRound, MessageCircle, MoreHorizontal, Pencil, RefreshCw, Server, Settings2, Shapes, Zap } from 'lucide-react'
import { pref, set, toast, useHQ } from '../store'
import { startVisibleInterval } from '../useVisibleInterval'
import { windowHidden, onVisibilityChange, offVisibilityChange } from '../windowVisibility'
import { Button, anchor, keyboardContext, Menu, useResource, type Action, type MenuPoint } from './ui'
import { LinkedFace, openLinkedBot, openLinkedProfile } from './LinkedBots'
import { navigationIcons } from './NavigationIcon'
import { BotChatRows } from './BotChats'
import { BotTime } from './BotTime'
import { placement } from '../shared/chatPlacement'
import { linkedRows } from '../shared/linkedBots'
import {
  remoteKey,
  remoteName,
  remoteRoster,
  type RemoteBot,
  type RemoteRoster,
  type RemoteView,
} from '../shared/gatewayRoster'
import type { GatewayChildren, GatewaySection } from '../shared/gateways'
import type { Bot } from '../shared/types'
import { errorText } from '../shared/identity'
import { moveGateway } from '../shared/rosterView'

export const GATEWAY_ROSTER_STARTUP_DELAY_MS = 1200
const GATEWAY_ROSTER_FOCUS_COOLDOWN_MS = 15_000
const GATEWAY_ROSTER_FOCUS_DEBOUNCE_MS = 1200

// The shared strip owns the opt-in and the gateway labels. Rows only navigate
// to the owning window. Messages, editors and permissions stay there.
export function useOtherGateways() {
  const shared = useHQ((s) => (s.gatewayTabs?.enabled ? s.gatewayTabs : undefined))
  const names = shared?.gateways.filter((g) => g.id !== shared.id) ?? []
  const enabled = !!names.length
  const own = shared?.gateways.find((g) => g.id === shared.id)?.name ?? ''
  const ids = JSON.stringify(names.map((g) => g.id))
  const started = useRef(false)
  const startupPending = useRef(true)
  const lastReload = useRef(0)
  const { value, error, reload } = useResource(
    async (signal) => {
      if (!enabled || windowHidden()) return []
      if (!started.current) {
        started.current = true
        startupPending.current = true
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, GATEWAY_ROSTER_STARTUP_DELAY_MS)
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              resolve()
            },
            { once: true },
          )
        })
        if (signal.aborted || windowHidden()) return []
      }
      startupPending.current = false
      lastReload.current = Date.now()
      return window.hq.call('gatewayDirectory', { refresh: false })
    },
    [ids],
    true,
  )
  useEffect(() => {
    if (!enabled) {
      started.current = false
      startupPending.current = true
      return
    }
    let pendingFocus: ReturnType<typeof setTimeout> | undefined
    const clearPendingFocus = () => {
      clearTimeout(pendingFocus)
      pendingFocus = undefined
    }
    const refresh = () => {
      clearPendingFocus()
      if (!windowHidden() && document.hasFocus()) {
        startupPending.current = false
        lastReload.current = Date.now()
        reload()
      }
    }
    const onFocus = () => {
      if (windowHidden()) {
        clearPendingFocus()
        return
      }
      if (!document.hasFocus() || startupPending.current) return
      if (Date.now() - lastReload.current < GATEWAY_ROSTER_FOCUS_COOLDOWN_MS) {
        clearPendingFocus()
        pendingFocus = setTimeout(refresh, GATEWAY_ROSTER_FOCUS_DEBOUNCE_MS)
        return
      }
      refresh()
    }
    const stopPoll = startVisibleInterval(refresh, 25_000, { runOnVisible: false })
    const stop = window.hq.listen((event) => {
      if (event.kind === 'gatewayRosterChanged' && !windowHidden()) {
        clearPendingFocus()
        startupPending.current = false
        lastReload.current = Date.now()
        reload()
      }
    })
    window.addEventListener('focus', onFocus)
    onVisibilityChange(onFocus)
    return () => {
      clearPendingFocus()
      stop()
      stopPoll()
      window.removeEventListener('focus', onFocus)
      offVisibilityChange(onFocus)
    }
  }, [enabled, reload])
  return { enabled, own, names, sections: value, error, reload }
}
export type OtherGateways = ReturnType<typeof useOtherGateways>

/** The other gateways' share of the Bots list: pins, sections, hidden rows and matches. */
export function useRemoteRoster(other: OtherGateways, bots: Bot[], view: RemoteView, slots: number) {
  const links = useHQ((s) => s.linkedBots)
  const linked = new Set(
    linkedRows(links ?? [], true).map(({ source, bot }) => JSON.stringify([source.id, bot.profile])),
  )
  return remoteRoster(other.sections ?? [], other.names, bots, view, slots, linked)
}

export async function open(id: string, profile?: string, sid?: string, directory?: true) {
  try {
    await window.hq.call('gatewayUse', { id, profile, sid, directory })
  } catch (error) {
    if (!errorText(error).includes('Gateway change cancelled')) toast(error)
  }
}

type Children = Map<string, GatewayChildren>
// One request per gateway that is drawn. Titles stay in memory and follow the roster.
function useRemoteChildren(rows: RemoteBot[], sections: GatewaySection[] | undefined): Children {
  const mode = useHQ((s) => s.prefs.chatsUnder)
  const botChats = useHQ((s) => s.prefs.botChats)
  const groups = new Map<string, { profile: string; mode: string }[]>()
  for (const row of rows) {
    const choice = placement(botChats[remoteKey(row)] ?? mode)
    if (choice === 'off' || row.bot.room || row.hidden) continue
    groups.set(row.gateway, [...(groups.get(row.gateway) ?? []), { profile: row.bot.profile, mode: choice }])
  }
  const query = JSON.stringify([...groups])
  const [found, update] = useState<{ query: string; rows: Children }>({ query: '', rows: new Map() })
  useEffect(() => {
    const wanted = JSON.parse(query) as [string, { profile: string; mode: string }[]][]
    if (!wanted.length || windowHidden()) return
    let live = true
    // A gateway that closes or changes in between has no chats to show until its next update.
    void Promise.all(
      wanted.map(async ([id, choices]) =>
        (await window.hq.call('gatewayChildren', { id, choices }).catch(() => [])).map(
          (group) => [JSON.stringify([id, group.profile]), group] as const,
        ),
      ),
    ).then((all) => {
      if (live) update({ query, rows: new Map(all.flat()) })
    })
    return () => {
      live = false
    }
  }, [query, sections])
  return found.query === query ? found.rows : new Map()
}

/** A group shows its photo or two of its members, as a group of this window does. */
function RemoteFace({ bot, faces, size }: { bot: RemoteBot['bot']; faces?: RemoteBot['faces']; size: number }) {
  if (bot.face?.image || !faces || faces.length < 2) return <LinkedFace bot={bot} size={size} />
  return (
    <span className="group-face" style={{ width: size, height: size }}>
      {faces.map((member) => <LinkedFace key={member.profile} bot={member} size={size * 0.7} />)}
    </span>
  )
}

function RemoteRow({ row, tile, chats, hidden }: { row: RemoteBot; tile?: boolean; chats?: GatewayChildren; hidden?: boolean }) {
  const { bot, gateway, gatewayName, engine, harness, tag, faces } = row
  const secret = hidden || row.hidden
  const status = bot.attention
    ? uiText('Needs you')
    : bot.working
      ? uiText('Working')
      : bot.unread
        ? uiText('%@ unread').replace('%@', String(bot.unread))
        : ''
  const [menu, show] = useState<MenuPoint>()
  const linked = useHQ((s) => !!s.linkedBots?.find((source) => source.id === gateway)?.bots.some((b) => b.profile === bot.profile))
  const target = { id: gateway, profile: bot.profile }
  const openChat = () => (linked ? openLinkedBot(gateway, bot.profile) : void open(gateway, bot.profile, bot.attention))
  // The last message, as this window's own rows show it. Without one, what the Bot does.
  const nothing = !bot.lastActive && !bot.room ? uiText('No messages yet') : ''
  const quiet = bot.room ? uiText('Group chat') : tag ? '@' + bot.profile : harness === 'hq' ? uiText('On this Mac') : engine === 'openclaw' ? 'OpenClaw' : gatewayName
  const line = bot.attention || bot.working ? status : bot.preview || status || bot.role || nothing || quiet
  return (
    <>
      <div className={'bot-entry' + (tile ? ' tile' : '') + (bot.unread ? ' unread' : '')}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          show({ x: e.clientX, y: e.clientY, trigger: e.currentTarget.querySelector('button') ?? undefined })
        }}
      >
        <button
          className="bot-button"
          data-gateway={gateway}
          data-hidden={secret || undefined}
          aria-description={tile ? undefined : bot.preview}
          title={bot.name + ' · ' + gatewayName}
          onClick={openChat}
          onKeyDown={keyboardContext}
          aria-keyshortcuts="Shift+F10"
          aria-label={[
            bot.name,
            gatewayName,
            bot.attention ? uiText('Needs you') : '',
            bot.unread ? uiText('%@ unread').replace('%@', String(bot.unread)) : '',
            bot.working ? uiText('Working') : '',
            row.hidden ? uiText('Hidden') : '',
          ]
            .filter(Boolean)
            .join(', ')}
        >
          <span className="bot-portrait">
            <RemoteFace bot={bot} faces={faces} size={tile ? 60 : 40} />
            {tile && (bot.unread > 0 || bot.working) && (
              <span aria-hidden="true" className={'badge' + (bot.working ? ' busy' : '')} />
            )}
          </span>
          <span className="bot-text">
            <span className="bot-name">
              {tile ? bot.name : remoteName(row)}
              {row.hidden && <EyeOff size={12} />}
            </span>
            <small className={!tile && bot.attention ? 'attention' : undefined}>{tile ? gatewayName : line}</small>
            {!tile && <BotTime at={bot.lastActive} />}
          </span>
          {!tile && bot.unread > 0 && <span aria-hidden="true" className="unread-dot" />}
        </button>
        {menu && (
          <Menu
            at={menu}
            close={() => show(undefined)}
            items={[
              { label: uiText('Open Chat'), icon: MessageCircle, action: openChat },
              ...(!bot.room && !secret
                ? [{ label: uiText('View Chats'), icon: navigationIcons.history,
                    action: () => (linked ? openLinkedBot(gateway, bot.profile, true) : void open(gateway, bot.profile, undefined, true)) }]
                : []),
              ...(linked
                ? [
                    { label: uiText('Bot Info'), icon: Info, action: () => openLinkedProfile(target, 'info') },
                    { label: uiText('Edit Bot'), icon: Pencil, action: () => openLinkedProfile(target, 'edit') },
                    { label: uiText('Change Face'), icon: Shapes, action: () => openLinkedProfile(target, 'face') },
                  ]
                : []),
            ]}
          />
        )}
      </div>
      {!tile && chats && (
        <BotChatRows
          label={bot.name + ' · ' + gatewayName}
          face={bot.face}
          shown={chats.shown}
          more={chats.more}
          partial={chats.partial}
          open={(sid) => void open(gateway, bot.profile, sid)}
          history={() => void open(gateway, bot.profile)}
        />
      )}
    </>
  )
}

export function RemoteRows({
  rows,
  tile,
  sections,
  hidden,
}: {
  rows: RemoteBot[]
  tile?: boolean
  hidden?: boolean
  sections?: GatewaySection[]
}) {
  const chats = useRemoteChildren(tile ? none : rows, sections)
  return rows.map((row) => (
    <RemoteRow key={remoteKey(row)} row={row} tile={tile} hidden={hidden} chats={chats.get(remoteKey(row))} />
  ))
}

/** Pins that did not fit beside the faces at the top: this window's own as `children`, then other gateways'. */
export function PinnedRows({ rows, sections, children, onDragOver, onDrop }: {
  rows: RemoteBot[]
  sections?: GatewaySection[]
  children?: ReactNode
  onDragOver?: (e: DragEvent) => void
  onDrop?: (e: DragEvent) => void
}) {
  const [folded, fold] = useState(false)
  return (
    <section className="bot-group" aria-label={uiText('Pinned')} onDragOver={onDragOver} onDrop={onDrop}>
      <div className="group-title">
        <button aria-expanded={!folded} onClick={() => fold(!folded)}>
          {uiText('Pinned')}
          {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} className="on-hover" />}
        </button>
      </div>
      {!folded && children}
      {!folded && <RemoteRows rows={rows} sections={sections} />}
    </section>
  )
}

export function GatewayRoster({
  other,
  groups,
  filtered,
}: {
  other: OtherGateways
  groups: RemoteRoster['groups']
  filtered: boolean
}) {
  const [folded, fold] = useState<string[]>([])
  const [menu, show] = useState<{ id: string; at: MenuPoint }>()
  const [waking, wake] = useState<string[]>([])
  const [connecting, connect] = useState<string[]>([])
  const locked = useHQ((s) => !!s.host?.readOnly)
  async function reconnect(id: string) {
    connect((ids) => [...ids, id])
    try {
      await window.hq.call('gatewayReconnect', { id })
    } catch (error) {
      toast(uiText(errorText(error)))
    } finally {
      other.reload()
      connect((ids) => ids.filter((v) => v !== id))
    }
  }
  async function wakeGateway(id: string) {
    wake((ids) => [...ids, id])
    try {
      const up = await window.hq.call('gatewayWake', { id })
      if (up === false) toast(uiText('Couldn’t reach %@. Try again in a moment.').replace('%@', () => other.names.find((g) => g.id === id)?.name ?? ''))
    } catch (error) {
      toast(uiText(errorText(error)))
    } finally {
      other.reload()
      wake((ids) => ids.filter((v) => v !== id))
    }
  }
  const order = useHQ((s) => (Array.isArray(s.prefs.gatewayOrder) ? s.prefs.gatewayOrder : empty))
  const names = [...other.names]
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length)
  names.sort((a, b) => rank(a.id) - rank(b.id))
  const move = (i: number, by: number) => {
    pref({ gatewayOrder: moveGateway(order, names.map((g) => g.id), i, i + by) })
  }
  return (
    <>
      {names.map(({ id, name }, i) => {
        const group = other.sections?.find((g) => g.id === id)
        const collapsed = folded.includes(id)
        const busy = waking.includes(id) || connecting.includes(id)
        const status = waking.includes(id)
          ? 'Waking…'
          : connecting.includes(id)
          ? 'Connecting…'
          : group?.sleeping
          ? 'Sleeping'
          : group?.signedOut
          ? 'Signed out'
          : group?.state === 'offline' || other.error
            ? 'Offline'
            : group?.state === 'connecting' || !group
              ? 'Connecting…'
              : ''
        // A filter leaves out gateways it emptied, never one that could not be read.
        if (filtered && !status && !groups.get(id)?.length) return null
        const focus = () => (group?.sleeping ? set({ gatewayOpen: 'cloud' }) : void open(id))
        // What this gateway needs before its Bots can show, first in the menu and on its empty row.
        const recover: Action | undefined = busy ? undefined
          : status === 'Signed out' && id ? { label: uiText('Sign In Again…'), icon: KeyRound, action: () => set({ gatewayOpen: { id, error: '' } }) }
          : status === 'Sleeping' ? { label: uiText('Wake Gateway'), icon: Zap, disabled: locked, action: () => void wakeGateway(id) }
          : status === 'Offline' ? { label: uiText('Reconnect'), icon: RefreshCw, action: () => void reconnect(id) }
          : undefined
        const offer = recover?.disabled ? undefined : recover
        return (
          <section key={id} className="bot-group" aria-label={name + ' Bots'}>
            <div className="group-title">
              <button
                aria-expanded={!collapsed}
                onClick={() => fold(collapsed ? folded.filter((v) => v !== id) : [...folded, id])}
              >
                <span className="ellipsis">{name}</span>
                {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} className="on-hover" />}
              </button>
              <Button
                plain
                icon={MoreHorizontal}
                label={name + ' gateway actions'}
                aria-haspopup="menu"
                className="on-hover"
                onClick={(e) => show({ id, at: anchor(e) })}
              />
            </div>
            {menu?.id === id && (
              <Menu
                at={menu.at}
                close={() => show(undefined)}
                items={[
                  ...(recover ? [recover] : []),
                  { label: uiText('Focus gateway'), icon: Server, disabled: group?.sleeping, action: focus },
                  { label: uiText("Refresh gateways"), action: other.reload },
                  { label: uiText("Move up"), icon: ArrowUp, disabled: i === 0, action: () => move(i, -1) },
                  {
                    label: uiText("Move down"),
                    icon: ArrowDown,
                    disabled: i === names.length - 1,
                    action: () => move(i, 1),
                  },
                  ...(group?.sleeping
                    ? [{ label: uiText('Manage in Hermes Cloud'), icon: Server, divider: true, action: () => set({ gatewayOpen: 'cloud' }) }]
                    : []),
                  { label: uiText('Manage Gateways…'), icon: Settings2, divider: !group?.sleeping, action: () => set({ gatewayOpen: true }) },
                ]}
              />
            )}
            {!collapsed &&
              (status || !(group?.bots.length || group?.hidden?.length) ? (
                <button className="side-create" disabled={busy} onClick={offer?.action ?? focus}>
                  {uiText(status || 'Open gateway')}
                  {offer && ' · ' + offer.label}
                </button>
              ) : (
                <RemoteRows rows={groups.get(id) ?? none} sections={other.sections} />
              ))}
          </section>
        )
      })}
    </>
  )
}

const empty: string[] = []
const none: RemoteBot[] = []
