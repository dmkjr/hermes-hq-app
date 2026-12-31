import { keysHere } from '../shared/computer'
import { uiText } from '../shared/localization'
import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  Pin,
  PinOff,
  Plus,
  X,
} from 'lucide-react'
import { localTabKey, moveWindowTab, pinWindowTab, sessionTab, trimWindowTabs, windowTabGroup, windowTabKey } from '../shared/windowTabs'
import { useSessionChanges } from '../sessionChanges'
import { command, get, hasUnread, modal, pref, set, useHQ } from '../store'
import { editWindowBook, emptyDetail, remoteTab, tabIsBusy, visibleWindowTabs } from '../windowTabSync'
import { fileSpring } from '../fileSpring'
import { activate, leaveDetail, updateTabLabels, useWindowNavigation } from './useWindowNavigation'
import { useWindowTabStrip } from './useWindowTabStrip'
import { openNewChat } from './ChatKeys'
import { navigationIcons } from './NavigationIcon'
import { anchor, Button, Menu, type Action, type MenuPoint } from './ui'
import './WindowTabs.css'

type MenuState = { at: MenuPoint; key?: string }
type CloseMode = 'one' | 'others' | 'right' | 'all' | 'inactive'

export function EmptyChat({ docked }: { docked: boolean }) {
  const Bots = navigationIcons.bots
  return (
    <div className="empty-state">
      <Bots size={36} />
      <h2>{uiText("Select a Bot")}</h2>
      <button className="secondary" onClick={() => (docked ? modal('search') : command('compact'))}>
        {docked ? uiText("Search Bots") : 'Show Bots'}
      </button>
    </div>
  )
}

export const WindowTabs = memo(function WindowTabs() {
  const key = useHQ((s) => s.key)
  const local = useHQ((s) => s.windowTabs)
  const platform = useHQ((s) => s.host?.platform)
  const withKeys = (text: string) => keysHere(text, platform)
  const shared = useHQ((s) => s.gatewayTabs)
  const threadSignature = useHQ((s) => {
    const list = visibleWindowTabs(s.windowTabs, s.gatewayTabs)
    let out = ''
    for (const tab of list) {
      if (remoteTab(tab, s.gatewayTabs)) continue
      const t = s.threads[localTabKey(tab)]
      out += t
        ? `|1:${t.title ?? ''}:${t.running ? 1 : 0}:${t.unread ? 1 : 0}:${t.archived ? 1 : 0}:${t.prompts.length}:${t.groupActions?.length ?? 0}`
        : '|0'
    }
    return out
  })
  const threads = get().threads
  const bots = useHQ((s) => s.bots)
  const prefs = useHQ((s) => s.prefs)
  const sideUnread = useHQ(s => s.sideUnread)
  const recording = useHQ((s) => s.recording)
  const readOnly = useHQ((s) => s.host?.readOnly)
  const pending = useSessionChanges((s) => s.pending)
  const bar = useRef<HTMLDivElement>(null)
  const { back, forward, selectedId } = useWindowNavigation(bar)
  const returnFocus = useRef<string | undefined>(undefined)
  const [menu, showMenu] = useState<MenuState>()
  const tabs = visibleWindowTabs(local, shared)
  const visible = tabs.flatMap((tab) => {
    const id = windowTabKey(tab)
    const remote = remoteTab(tab, shared)
    const localKey = localTabKey(tab)
    const bot = remote ? undefined : bots.find((b) => b.id === tab.profile)
    const thread = remote ? undefined : threads[localKey]
    if (
      !remote &&
      (!bot || (localKey !== key && (bot.hidden || thread?.archived || (tab.draftKey && !thread))))
    )
      return []
    if (!remote && pending.some((p) => p.profile === tab.profile && p.sid === tab.sid)) return []
    const side = sessionTab(tab)
    const name = (side ? thread?.title : bot?.name) || tab.title || (side ? 'New chat' : tab.profile)
    const gateway = shared?.enabled
      ? shared.gateways.find((g) => g.id === (tab.gateway ?? shared.id))?.name
      : undefined
    const owner = [side && (bot?.name || tab.profile), gateway].filter(Boolean).join(' · ')
    const status =
      thread?.prompts.length || thread?.groupActions?.length
        ? 'Needs you'
        : remote
          ? tab.busy
            ? 'Working'
            : tab.unread
              ? 'Unread'
              : ''
          : thread?.running
            ? 'Working'
            : (side ? thread?.unread || (tab.sid && sideUnread.get(tab.profile)?.has(tab.sid)) : bot && hasUnread(bot, prefs))
              ? 'Unread'
              : ''
    return [{ tab, id, side, group: windowTabGroup(tab), name, owner, gateway, status }]
  })
  const items = visible.map((item) =>
    item.gateway &&
    visible.some((t) => t.gateway !== item.gateway && t.name.toLowerCase() === item.name.toLowerCase())
      ? { ...item, name: item.name + ' · ' + item.gateway }
      : item,
  )
  const selected = items.findIndex((item) => item.id === selectedId)
  const { track, hiddenCount, trackProps, tabProps } = useWindowTabStrip(items, selected, move)
  function focusTab(index: number) {
    track.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus()
  }
  useLayoutEffect(() => {
    if (!returnFocus.current) return
    focusTab(items.findIndex((item) => item.id === returnFocus.current))
    returnFocus.current = undefined
  }, [local, shared])
  useLayoutEffect(() => updateTabLabels(tabs), [bots, threadSignature, local, shared, prefs, recording, sideUnread])

  function close(index: number, mode: CloseMode = 'one') {
    const anchor = items[index]
    const keep = mode === 'inactive' ? trimWindowTabs(tabs, 0, selectedId, tabIsBusy) : undefined
    const removed = new Set(
      (mode === 'all'
        ? tabs
        : keep
          ? tabs.filter((t) => !keep.includes(t))
          : items
              .filter((_, i) => (mode === 'one' ? i === index : mode === 'others' ? i !== index : i > index))
              .map((t) => t.tab)
      ).map(windowTabKey),
    )
    if (!removed.size) return
    const activeClosed = selectedId !== undefined && removed.has(selectedId)
    const adjacent = items[index + 1] ?? items[index - 1]
    const target =
      mode === 'others' || (mode === 'right' && activeClosed)
        ? anchor
        : mode === 'one' && activeClosed
          ? adjacent
          : undefined
    const remove = () => {
      const s = get()
      const hidden = tabs.some(
        (t) => !remoteTab(t, shared) && localTabKey(t) === s.key && removed.has(windowTabKey(t)),
      )
      if (hidden) {
        set(emptyDetail)
        if (s.prefs.openDraft) pref({ openDraft: undefined })
      }
      void editWindowBook((book) => ({
        ...book,
        tabs: book.tabs.filter((t) => !removed.has(windowTabKey(t))),
      }))
    }
    // An unsent project draft belongs to its Bot. Keep the existing shortcut
    // that returns there without discarding the draft or changing projects.
    if (mode === 'one' && activeClosed && anchor.tab.draftKey && adjacent)
      return activate({ profile: anchor.tab.profile }, remove)
    if (target && target.id !== selectedId) return activate(target.tab, remove)
    if (activeClosed) return leaveDetail(remove)
    if (mode === 'one' && (menu || track.current?.contains(document.activeElement)))
      returnFocus.current = adjacent?.id
    remove()
  }

  function move(from: number, to: number) {
    const source = items[from],
      target = items[to]
    if (!source || !target || source.group !== target.group) return
    if (menu) returnFocus.current = source.id
    void editWindowBook((book) => ({ ...book, tabs: moveWindowTab(book.tabs, source.id, target.id) }))
  }
  const closeAll: Action = {
    label: uiText("Close all tabs"),
    icon: X,
    divider: true,
    danger: true,
    action: () => close(-1, 'all'),
  }
  function actions(index: number): Action[] {
    const { tab, id, group } = items[index]
    return [
      {
        label: tab.pinned ? 'Unpin tab' : 'Pin tab',
        icon: tab.pinned ? PinOff : Pin,
        action: () => {
          returnFocus.current = id
          void editWindowBook((book) => ({ ...book, tabs: pinWindowTab(book.tabs, id, !tab.pinned) }))
        },
      },
      {
        label: uiText("Move tab left"),
        icon: ArrowLeft,
        disabled: items[index - 1]?.group !== group,
        action: () => move(index, index - 1),
      },
      {
        label: uiText("Move tab right"),
        icon: ArrowRight,
        disabled: items[index + 1]?.group !== group,
        action: () => move(index, index + 1),
      },
      { label: uiText("Close tab"), icon: X, divider: true, action: () => close(index) },
      ...(items.length > 1 ? [{ label: uiText("Close other tabs"), divider: true, action: () => close(index, 'others') }] : []),
      ...(index < items.length - 1
        ? [{ label: uiText("Close tabs to the right"), action: () => close(index, 'right') }]
        : []),
      ...(items.length > 1 ? [{ ...closeAll, divider: false }] : []),
    ]
  }
  function keys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = items.length
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      const r = event.currentTarget.getBoundingClientRect()
      showMenu({ key: items[index].id, at: { x: r.left, y: r.bottom + 6 } })
    } else if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    else if (event.key === 'Delete' || event.key === 'Backspace') close(index)
    else {
      const next = {
        ArrowLeft: (index + count - 1) % count,
        ArrowRight: (index + 1) % count,
        Home: 0,
        End: count - 1,
      }[event.key]
      if (next === undefined) return
      focusTab(next)
    }
    event.preventDefault()
    event.stopPropagation()
  }

  const menuIndex = items.findIndex((item) => item.id === menu?.key)
  return (
    <div ref={bar} className="window-bar window-drag">
      <Button
        plain
        icon={ChevronLeft}
        label={uiText("Go back")}
        title={withKeys(uiText("Go back (⌘[)"))}
        data-tab-back
        disabled={!back}
        onClick={back}
      />
      <Button
        plain
        icon={ChevronRight}
        label={uiText("Go forward")}
        title={withKeys(uiText("Go forward (⌘])"))}
        data-tab-forward
        disabled={!forward}
        onClick={forward}
      />
      <div ref={track} className="window-tabs" role="tablist" aria-label={uiText("Open chats")} {...trackProps}>
        {items.map(({ tab, id, side, name, owner, status }, index) => {
          const active = selected === index
          const Icon = tab.pinned ? Pin : side ? MessageCircle : navigationIcons.bots
          const description = [side ? owner : uiText('Bot Chat'), !side && owner, status && uiText(status), tab.pinned && uiText('Pinned')]
            .filter(Boolean)
            .join(' · ')
          return (
            <div
              key={id}
              className="window-tab"
              role="presentation"
              {...tabProps(index)}
              {...(!remoteTab(tab, shared) && fileSpring({ profile: tab.profile, sid: tab.sid, draftKey: tab.draftKey }, () => activate(tab)))}
              onContextMenu={(e) => {
                e.preventDefault()
                showMenu({ key: id, at: anchor(e) })
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={name}
                aria-description={description}
                aria-keyshortcuts="Delete"
                title={name + ' · ' + description}
                tabIndex={index === Math.max(0, selected) ? 0 : -1}
                onClick={() => activate(tab)}
                onKeyDown={(e) => keys(e, index)}
              >
                <Icon size={14} />
                <span
                  className="window-close"
                  aria-hidden="true"
                  title={uiText('Close tab for %@').replace('%@', () => name)}
                  onClick={(e) => {
                    e.stopPropagation()
                    close(index)
                  }}
                >
                  <X size={13} />
                </span>
                <span className="ellipsis">{name}</span>
                {status && <span aria-hidden="true" className="window-status" data-state={status} />}
              </button>
            </div>
          )
        })}
      </div>
      {!readOnly && (
        <Button
          icon={Plus}
          plain
          label={uiText("Start chat in a tab")}
          title={withKeys(uiText("New chat (⌘N)"))}
          onClick={() => openNewChat()}
        />
      )}
      {items.length > 0 && (
        <button
          type="button"
          className="icon-button plain window-overflow"
          aria-label={uiText("All open tabs")}
          aria-description={hiddenCount ? hiddenCount + ' more tabs' : undefined}
          title={hiddenCount ? 'All open tabs · ' + hiddenCount + ' more' : uiText("All open tabs")}
          aria-haspopup="menu"
          aria-expanded={!!menu && !menu.key}
          onClick={(e) => showMenu(menu && !menu.key ? undefined : { at: anchor(e, false, true) })}
        >
          {hiddenCount > 0 && <span>+{hiddenCount}</span>}
          <ChevronDown size={16} />
        </button>
      )}
      {menu && (!menu.key || menuIndex >= 0) && (
        <Menu
          at={menu.at}
          close={() => showMenu(undefined)}
          items={
            menu.key
              ? actions(menuIndex)
              : [
                  ...items.map(({ name, owner, side, group, tab, status }, index) => ({
                    label: name,
                    detail: side ? owner : undefined,
                    checked: index === selected,
                    icon: tab.pinned ? Pin : side ? MessageCircle : navigationIcons.bots,
                    hint: status ? uiText(status) : undefined,
                    divider: index > 0 && items[index - 1].group !== group,
                    action: () => activate(tab),
                  })),
                  ...(items.length > 1
                    ? [{ label: uiText("Close inactive tabs"), divider: true, action: () => close(-1, 'inactive') }]
                    : []),
                  closeAll,
                ]
          }
        />
      )}
    </div>
  )
})
