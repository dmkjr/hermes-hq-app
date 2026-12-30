import './storeVersion'
import { macOrWindows } from './shared/computer'
import { language, uiText } from './shared/localization'
import { useWallpapers } from './wallpaper'
import { useShallow } from 'zustand/react/shallow'
import { isRemote } from './shared/availability'
import { needsReauth } from './shared/gateways'
import { conversationFrame, threadMeta } from './threadViews'
import { chatLayout, narrowQuery, overlayQuery } from './shared/notifications'
import { startReplyReader } from './replyReader'
import { followGatewayVoice } from './gatewayVoiceSettings'
import { messageColors, presentation } from './shared/macTheme'
import {usePluginUpdateChecks} from './pluginUpdates'
import {useProviderAuthEvents} from './providerAuth'
import {startUtility} from './utilityWindows'
import {useDesktopKeys,escapeChat} from './desktopKeys'
import { useTaskChats } from './components/useTaskChats'
import { useTaskReminders } from './components/TaskReminders'
import { ReconnectCountdown } from './components/ReconnectCountdown'
import { useGatewayTheme } from './components/GatewayTheme'
import { ReplyPeek } from './components/ReplyPeek'
import { PresencePeek } from './components/PresencePeek'
import { SessionUndo } from './components/SessionUndo'
import { ChatRequestDialog } from './components/ChatRequest'
import { AutoTip } from './components/AutoTip'
import { TransferBar } from './components/TransferBar'
import { SectionDelete } from './components/SectionDelete'
import { BotHideUndo } from './components/BotHideUndo'
import { PinUndo } from './components/PinUndo'
import { Welcome } from './components/Welcome'
import { Gateways } from './components/Gateways'
import { HermesUpdateHost } from './components/HermesUpdate'
import { ArrivalHost } from './components/Arrival'
import { AddOnHost } from './components/AddOnSheet'
import { useRefreshLinkedBots } from './components/LinkedBots'
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { CloudOff } from 'lucide-react'
import {
  closeBrowser,
  closeReply,
  focusConversation,
  get,
  loadRoster,
  navigate,
  returnToBots,
  openOtherChats,
  pref,
  readVisibleChats,
  requestCloseBotInfo,
  set,
  showConversation,
  start,
  toggleInfo,
  useHQ,
  type State,
} from './store'
import type { Bot } from './shared/types'
import { useKanbanCards } from './components/KanbanCards'
import { workspaceLabel } from './workspaceLabel'
import { WorkspaceRail, ConfirmWorkspaceExit } from './components/WorkspaceRail'
import { WindowTabs, EmptyChat } from './components/WindowTabs'
import { BrowserPane } from './components/BrowserPane'
import { ChatPane } from './components/Chat'
import { ChooseSessionBot } from './components/SessionStart'
import { Inspector } from './components/Inspector'
import { SessionDrawer, SessionEdge } from './components/SessionDrawer'
import { ReplyPane } from './components/ReplyPane'
import { Manage } from './components/Manage'
import { Sidebar, SidebarToggle } from './components/Sidebar'
import { startMacShortcuts } from './macShortcuts'
import { startNeedAlerts } from './needAlerts'
import { startAlertFaces } from './alertFaces'
import { startLiveProgress } from './liveProgress'
import { AppLinkDialog, startAppLinks } from './appLinks'
import { startTasksWidget } from './tasksWidget'
import { startShareSends } from './shareSends'
import { IncomingShare } from './components/IncomingShare'
import { Modals } from './components/Modals'
import { Spinner, useMedia } from './components/ui'
import { load, warmIdle } from './lazy'
import { bindWindowVisibility } from './windowVisibility'
import type { HeadColor } from './hq/heads/head'
import { INK, TONES } from './hq/heads/robot'
import './tokens.css'
import './base.css'
import './shell.css'
import './chat.css'
import './inspector.css'
import './browser.css'
import './dialogs.css'
import './settings.css'
import './workspace.css'

const TileMonitor = lazy(load.tileMonitor)
const WorkPage = lazy(load.workPage)
const LinkedProfile = lazy(load.linkedProfile)

class Boundary extends Component<{ children: ReactNode }, { error: boolean }> {
  state = { error: false }
  static getDerivedStateFromError() {
    return { error: true }
  }
  render() {
    if (this.state.error)
      return (
        <div className="splash">
          <h2>{uiText("HQ Bot couldn’t display this view")}</h2>
          <p>{uiText("Reopen the desktop window to reconnect to your conversations.")}</p>
          <button className="primary" onClick={() => location.reload()}>
            {uiText("Reload")}
          </button>
        </div>
      )
    return this.props.children
  }
}
function Notification() {
  const notice = useHQ((s) => s.notice)
  const action = useHQ((s) => s.noticeAction)
  const view = useHQ((s) => s.modal)
  const [root, place] = useState<Element>(document.body)
  useLayoutEffect(() => {
    place(document.querySelector('dialog[open]') || document.body)
  }, [view, notice])
  return notice
    ? createPortal(
        <div role="status" className={action ? 'toast with-action' : 'toast'} onClick={() => set({ notice: undefined })}>
          {notice}
          {action && <button className="link" onClick={action.run}>{action.label}</button>}
        </div>,
        root,
      )
    : null
}
function Resizer({ right = false, browser = false }: { right?: boolean; browser?: boolean }) {
  const key = browser ? 'browserWidth' : right ? 'infoWidth' : 'sidebarWidth'
  const defaultWidth = browser ? 520 : right ? 320 : 280
  const width = useHQ((s) => s.prefs[key])
  const min = browser ? 360 : right ? 284 : 240,
    max = browser ? 960 : right ? 450 : 400
  const clamp = (w: number) => Math.max(min, Math.min(max, w))
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.preventDefault()
    const target = e.currentTarget,
      start = e.clientX,
      shell = target.closest<HTMLElement>('.shell')!
    const property = browser ? '--browser-width' : right ? '--info-width' : '--rail-width'
    target.setPointerCapture(e.pointerId)
    shell.classList.add('resizing')
    const initial = browser ? (target.nextElementSibling?.getBoundingClientRect().width ?? width) : width
    let next = initial
    let frame = 0
    const commit = () => {
      frame = 0
      shell.style.setProperty(property, next + 'px')
    }
    target.onpointermove = (ev) => {
      const value = clamp(initial + (ev.clientX - start) * (right ? -1 : 1))
      if (value === next) return
      next = value
      if (!frame) frame = requestAnimationFrame(commit)
    }
    target.onlostpointercapture = () => {
      if (frame) {
        cancelAnimationFrame(frame)
        commit()
      }
      shell.classList.remove('resizing')
      target.onpointermove = null
      pref({ [key]: next })
    }
  }
  return (
    <div
      className={'resizer ' + (right ? 'info-resizer' : '')}
      tabIndex={0}
      role="separator"
      aria-orientation="vertical"
      aria-label={browser ? uiText("Resize browser") : right ? uiText("Resize details") : uiText("Resize sidebar")}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      onPointerDown={drag}
      onDoubleClick={() => pref({ [key]: defaultWidth })}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault()
          // Repeat keys accumulate against the target, even during a width transition.
          const limit = browser ? Math.max(min, e.currentTarget.parentElement!.clientWidth - 400) : max
          const step = (e.key === 'ArrowRight' ? 10 : -10) * (right ? -1 : 1)
          pref({ [key]: clamp(Math.min(limit, Math.min(width, limit) + step)) })
        }
      }}
    />
  )
}
let colorCtx: CanvasRenderingContext2D | undefined
const rgbCache = new Map<string, number[]>()
function readRgb(color: string) {
  const key = color.trim()
  const cached = rgbCache.get(key)
  if (cached) return cached
  colorCtx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  colorCtx.fillStyle = key
  colorCtx.fillRect(0, 0, 1, 1)
  const channels = Array.from(colorCtx.getImageData(0, 0, 1, 1).data.slice(0, 3))
  if (rgbCache.size > 256) rgbCache.clear()
  rgbCache.set(key, channels)
  return channels
}
function applyColors(value: string, dark: boolean, face?: HeadColor) {
  const root = document.documentElement
  const mode = dark ? 'dark' : 'light'
  if (root.dataset.theme !== mode) root.dataset.theme = mode
  const rgb = readRgb
  const linear = (c: number) => (c / 255 <= 0.04045 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4)
  const luminance = (channels: number[]) => {
    const [r, g, b] = channels.map(linear)
    return r * 0.2126 + g * 0.7152 + b * 0.0722
  }
  const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  const palette = getComputedStyle(root)
  const text = rgb(palette.getPropertyValue('--text'))
  const source = rgb(face === 'ink' ? INK : face ? TONES[face].accent : value)
  // Match native ThemeResolver.paintMessage. Keep readable face colors exact. Start
  // other accents at their existing theme shade and deepen the fill under white text.
  let shade = face ? source : source.map((c) => Math.round(c * (dark ? 0.875 : 0.94)))
  if (face === 'paper') {
    const pane = rgb(palette.getPropertyValue('--pane'))
    shade = pane.map((c, i) => Math.round(c + (text[i] - c) * (dark ? 0.22 : 0.17)))
  } else if (dark && luminance(source) < 0.0113) {
    // Keep ink visible against the dark chat pane.
    shade = rgb(palette.getPropertyValue('--ink-bubble'))
  } else if (!face || contrast(luminance(source), 1) < 4.5) {
    const start = shade
    for (let keep = 99; keep >= 0 && contrast(luminance(shade), 1) < 4.7; keep--) {
      shade = start.map((c) => Math.round((c * keep) / 100))
    }
  }
  // Icons and outlines need their own contrast against each surface.
  const backgrounds = ['--pane', '--rail', '--surface'].map((name) =>
    luminance(rgb(palette.getPropertyValue(name))),
  )
  let ink = shade
  for (let step = 1; step <= 10; step++) {
    const light = luminance(ink)
    if (backgrounds.every((bg) => contrast(light, bg) >= 4.5)) break
    ink = shade.map((c, i) => Math.round(c + ((text[i] - c) * step) / 10))
  }
  const setVar = (name: string, next: string) => {
    if (root.style.getPropertyValue(name) !== next) root.style.setProperty(name, next)
  }
  setVar('--accent', 'rgb(' + shade.join(',') + ')')
  setVar('--accent-ink', 'rgb(' + ink.join(',') + ')')
  setVar('--on-accent', face === 'paper' ? 'var(--text)' : 'var(--on-solid)')
  setVar('--bot-color', value)
}
function ActiveChatPane({
  chatKey,
  bot,
  showInfo,
  covered,
}: {
  chatKey: string
  bot: Bot
  showInfo: boolean
  covered: boolean
}) {
  const t = useHQ((s) => conversationFrame(s.threads[chatKey]))
  if (!t) return null
  return <ChatPane t={t} bot={bot} showInfo={showInfo} covered={covered} />
}
function ActiveInspector({ chatKey, bot, close }: { chatKey: string; bot: Bot; close: () => void }) {
  const t = useHQ((s) => conversationFrame(s.threads[chatKey]))
  if (!t) return null
  return <Inspector bot={bot} t={t} close={close} />
}
function ActiveSessionDrawer({ chatKey, bot }: { chatKey: string; bot: Bot }) {
  const t = useHQ((s) => threadMeta(s)[chatKey])
  if (!t) return null
  return <SessionDrawer bot={bot} t={t} />
}
function ActiveWorkPage({
  route,
  active,
  showSearch,
  panel,
}: {
  route: NonNullable<State['workspace']>
  active: Bot
  showSearch: boolean
  panel?: boolean
}) {
  const t = useHQ((s) =>
    route.page === 'activity' ? conversationFrame(s.threads[s.key]) : threadMeta(s)[s.key],
  )
  if (!t) return null
  return <WorkPage route={route} active={active} t={t} showSearch={showSearch} panel={panel} />
}
function App() {
  useGatewayTheme()
  useWallpapers()
  useTaskReminders()
  useTaskChats()
  useKanbanCards()
  useRefreshLinkedBots()
  const linkedInfo=useHQ(s=>!!s.linkedProfile)
  const monitor=useHQ(s=>s.tileMonitor)
  const noChat=useHQ(s=>s.noChat)
  const host = useHQ((s) => s.host)
  const error = useHQ((s) => s.error)
  const gatewayOpen = useHQ((s) => s.gatewayOpen)
  const gatewayName = host?.gatewayName
  const prefs = useHQ(
    useShallow((s) => ({
      compact: s.prefs.compact,
      theme: s.prefs.theme,
      accent: s.prefs.accent,
      appearance: s.prefs.appearance,
      chatStyle: s.prefs.chatStyle,
      interfaceStyle: s.prefs.interfaceStyle,
      inspector: s.prefs.inspector,
      sidebarWidth: s.prefs.sidebarWidth,
      infoWidth: s.prefs.infoWidth,
      browserWidth: s.prefs.browserWidth,
    })),
  )
  const key = useHQ((s) => s.key),
    hasThread = useHQ((s) => !!threadMeta(s)[s.key]),
    browserScope = useHQ((s) => threadMeta(s)[s.key]?.browserScope),
    bot = useHQ((s) => s.bots.find((b) => b.id === s.active))
  const manage = useHQ((s) => s.manage),
    sidebarOpen = useHQ((s) => s.sidebarOpen),
    floatInfo = useHQ((s) => s.floatInfo)
  const linkedProfile = useHQ((s) => {
    const target = s.manage
    if (typeof target === 'object')
      return s.bots.find((b) => b.id === target.profile && !b.hidden && !b.members)
  })
  const managed = manage === true && !noChat && !bot?.members ? bot : linkedProfile
  const workspace = useHQ((s) => s.workspace)
  const sessionPanel = useHQ((s) => s.sessionPanel)
  const sessionOrigin = useHQ((s) => s.sessionOrigin)
  const sessionsPage = workspace?.page === 'sessions'
  const offline = useHQ((s) => s.status === 'offline' || (s.status==='connecting' && !!threadMeta(s)[s.key]?.cachedAt))
  // The expanded request already offers Refresh chat in the same space.
  const promptReconnect = useHQ((s) => {
    if (s.host?.engine !== 'openclaw' || s.workspace) return false
    const meta = threadMeta(s)[s.key]
    return !!(meta?.promptDisconnected && meta.prompts[0] && !meta.prompts[0].minimized)
  })
  const reconnecting=useHQ(s=>s.status==='connecting')
  const offlineError = !reconnecting && error && !/^Reconnecting to /.test(error) ? error : undefined
  const offlineReauth = !!offlineError && isRemote(host) && needsReauth(offlineError)
  const systemContrast = useMedia('(prefers-contrast: more)')
  const systemDark = useMedia('(prefers-color-scheme: dark)')
  const narrow = useMedia(narrowQuery),
    overlay = useMedia(overlayQuery)
  const claw = useHQ(s=>s.host?.engine==='openclaw')
  const preferDark = prefs.theme === 'system' ? systemDark : prefs.theme === 'dark'
  const contrast = systemContrast || (prefs.appearance['hqn.theme.highContrast'] ?? prefs.chatStyle?.contrast)===true
  const theme = useMemo(()=>presentation(prefs.appearance,claw,preferDark,contrast),[prefs.appearance,claw,preferDark,contrast])
  const {dark,colors}=theme
  const accent = prefs.accent === 'bot' ? bot?.color || '#8f59f9' : prefs.accent==='theme'?colors?.accent||'#1476dd':prefs.accent
  const faceColor = prefs.accent === 'bot' ? bot?.head?.color : undefined
  const reply = useHQ((s) => s.reply)
  const browserOpen = useHQ((s) => s.browserOpen)
  const showInfo = !browserOpen && !reply && (overlay ? floatInfo : sessionOrigin ? !!sessionOrigin.inspector : prefs.inspector)
  const sessionsOpen = useHQ((s) => showInfo && s.info === 'sessions')
  const modal = useHQ(s => !!s.modal)
  const { docked, drawer, covered, mainVisible, replyVisible } = chatLayout({
    prefs, sessionPanel, sidebarOpen, workspace, browserOpen, reply, floatInfo, modal, gatewayOpen, manage, noChat,
  }, narrow, overlay)
  const previous = useRef({ mainVisible, replyVisible })
  useLayoutEffect(() => {
    const prior = previous.current
    previous.current = { mainVisible, replyVisible }
    if (window.hq?.utility) return
    readVisibleChats(mainVisible && !prior.mainVisible, replyVisible && !prior.replyVisible)
  }, [mainVisible, replyVisible])
  useLayoutEffect(() => {
    if (!covered || drawer || workspace || manage) return
    const pane = document.querySelector('.conversation-panes .inspector')
    if (!pane || pane.contains(document.activeElement)) return
    focusConversation()
  }, [covered, drawer, workspace, manage, browserOpen, reply, showInfo])
  useLayoutEffect(() => {
    const element = document.documentElement
    const root = element.dataset
    const setAttr = (name: string, value: string) => {
      if (root[name] !== value) root[name] = value
    }
    setAttr('theme', dark ? 'dark' : 'light')
    setAttr('desktopLook', theme.desktop ? 'on' : 'off')
    setAttr('bubbleFinish', theme.finish)
    setAttr('plainReplies', theme.plain ? 'on' : 'off')
    setAttr('desktopComposer', theme.composer)
    setAttr('skin', theme.colors ? 'on' : 'off')
    setAttr('workingRing', prefs.appearance['hqn.workingRing'] === true ? 'on' : 'off')
    setAttr('uiFont', prefs.interfaceStyle?.font || 'standard')
    setAttr('uiScale', prefs.interfaceStyle?.scale || 'standard')
    setAttr('uiDensity', prefs.interfaceStyle?.density || 'standard')
    setAttr('uiCorners', prefs.interfaceStyle?.corners || 'standard')
    setAttr('uiLook', prefs.interfaceStyle?.look || 'standard')
    const style = prefs.chatStyle
    setAttr('bubble', style?.bubble ?? 'rounded')
    setAttr('chatSize', style?.size ?? 'standard')
    setAttr('chatDensity', style?.density ?? 'standard')
    setAttr('composer', style?.composer ?? 'rounded')
    setAttr('contrast', contrast ? 'high' : 'standard')
    const entries = Object.entries(theme.overrides)
    for (const [key, value] of entries) element.style.setProperty(key, value)
    return () => {
      for (const [key] of entries) element.style.removeProperty(key)
    }
  }, [prefs.chatStyle, prefs.interfaceStyle, prefs.appearance, contrast, theme, dark])
  useLayoutEffect(() => {
    const element = document.documentElement
    const face = bot?.head?.color
    const outgoing = messageColors(
      prefs.appearance,
      bot?.id,
      dark,
      face === 'ink' ? INK : face ? TONES[face].accent : bot?.color || '#8f59f9',
      theme.colors,
    )
    const setOrRestore = (prop: '--message-fill' | '--message-text', value?: string) => {
      const next = value ?? theme.overrides[prop]
      if (next != null) {
        if (element.style.getPropertyValue(prop) !== next) element.style.setProperty(prop, next)
      } else if (element.style.getPropertyValue(prop)) {
        element.style.removeProperty(prop)
      }
    }
    setOrRestore('--message-fill', outgoing?.background)
    setOrRestore('--message-text', outgoing?.foreground)
    applyColors(accent, dark, faceColor)
  }, [prefs.appearance, theme, dark, accent, faceColor, bot?.id, bot?.color, bot?.head?.color])
  useEffect(window.hq?.utility ? startUtility : start, [])
  useEffect(() => { if (!window.hq?.utility) return warmIdle() }, [])
  useEffect(()=>{if(!window.hq?.utility)return startReplyReader()},[])
  useEffect(()=>{if(!window.hq?.utility)return followGatewayVoice()},[])
  useEffect(() => { if (!window.hq?.utility) return startMacShortcuts() }, [])
  useEffect(() => { if (window.hq && !window.hq.utility) return startNeedAlerts() }, [])
  useEffect(() => { if (window.hq && !window.hq.utility) return startAlertFaces() }, [])
  const platform = useHQ((s) => s.host?.platform)
  const mac = platform === 'darwin'
  const tabbed = macOrWindows(platform)
  useEffect(() => { if (window.hq && !window.hq.utility && mac) return startLiveProgress() }, [mac])
  useEffect(() => { if (window.hq && !window.hq.utility) return startAppLinks() }, [])
  useEffect(() => { if (window.hq && !window.hq.utility) return startShareSends() }, [])
  const widgets = useHQ((s) => !!s.host?.tileWidgets)
  useEffect(() => {
    if (!widgets || window.hq.utility) return
    let stop: (() => void) | undefined, gone = false
    // Only a build with the desktop widget loads the tile renderer for it.
    void import('./tileWidgets').then((module) => { if (!gone) stop = module.startTileWidgets() }).catch(() => {})
    const stopTasks = startTasksWidget()
    return () => { gone = true; stop?.(); stopTasks() }
  }, [widgets])
  usePluginUpdateChecks()
  useProviderAuthEvents()
  useDesktopKeys()
  const railHidden=useHQ(s=>s.railHidden)
  useEffect(() => {
    if (!overlay) set({ floatInfo: false })
    if (docked || workspace) set({ sidebarOpen: false })
  }, [docked, overlay, workspace])
  useLayoutEffect(() => {
    if (!drawer) return
    const list = document.getElementById(sessionPanel ? 'session-list' : 'bot-list')
    const trigger =
      document.activeElement?.closest<HTMLElement>('button[aria-controls="' + list?.id + '"]') ??
      document.querySelector<HTMLElement>('.compact-toggle')
    const selected = list?.querySelector<HTMLElement>(
      sessionPanel ? '.sessions-page > div:not([hidden]) [aria-current="true"]' : '[aria-current]',
    )
    ;(selected || list?.querySelector('button'))?.focus()
    return () => {
      if (list?.contains(document.activeElement)) trigger?.focus({ preventScroll: true })
    }
  }, [drawer, sessionPanel])
  useEffect(() => {
    const name = workspace ? workspaceLabel(workspace) : noChat ? undefined : bot?.name
    document.title = [name, gatewayName, 'HQ Bot'].filter(Boolean).join(' · ')
  }, [bot?.name, workspace, gatewayName, noChat])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if(window.hq?.utility)return
      const s = get()
      if (
        e.defaultPrevented ||
        e.isComposing ||
        s.modal ||
        s.discardWork ||
        document.querySelector(':popover-open, dialog[open]')
      )
        return
      if (e.key === 'Escape') {
        if (e.repeat) return
        if (s.localGuide) { e.preventDefault(); set({localGuide: false}); return }
        if (!s.bots.length) return
        if (!s.workspace && document.activeElement?.closest('#session-list')) {
          e.preventDefault()
          showConversation(() => set({ sidebarOpen: false }))
          return
        }
        if (document.activeElement?.closest('.sessions-inspector')) {
          e.preventDefault()
          toggleInfo()
          return
        }
        if(escapeChat()){e.preventDefault();return}
        if (s.workspace) {
          if (window.dispatchEvent(new Event('hq-back', { cancelable: true }))) {
            if (s.workspace.page === 'sessions') returnToBots()
            else navigate('chat')
          }
        } else if (s.sidebarOpen) set({ sidebarOpen: false })
        else if (s.manage) {
          e.preventDefault()
          requestCloseBotInfo()
        } else if (s.browserOpen) closeBrowser()
        else if (s.reply) closeReply()
        else if (s.floatInfo) toggleInfo()
        else if (s.find) set({ find: false })
        else if (s.sessionOrigin?.inspector) toggleInfo()
        else if (s.sessionOrigin) returnToBots()
        else if (!s.noChat && s.prefs.inspector && innerWidth >= 1050) pref({ inspector: false })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  if(window.hq?.utility)return <div className="utility-shell">
    {bot&&hasThread?<>{workspace&&<Suspense fallback={<div className="work-page"><div className="work-header window-drag" /><div className="work-canvas empty-state"><Spinner/></div></div>}><ActiveWorkPage route={workspace} active={bot} showSearch={false}/></Suspense>}
      <ConfirmWorkspaceExit/>
      <Modals bot={bot}/>
    </>:<div className="empty-state"><Spinner/></div>}
    <Notification/>
    <TransferBar/>
  </div>
  const style = {
    '--rail-width': (docked ? prefs.sidebarWidth : 0) + 'px',
    '--info-width': prefs.infoWidth + 'px',
    '--browser-width': prefs.browserWidth + 'px',
  } as CSSProperties
  return (
    <div
      className={'shell' + (tabbed && bot && hasThread ? ' tab-shell' + (mac ? ' mac-shell' : '') : '') + (railHidden?' rail-hidden':'')+ (!docked ? ' bots-overlay' : '') + (drawer ? ' drawer-visible' : '')}
      style={style}
    >
      {bot && hasThread ? (
        <>
          <WorkspaceRail compact={!docked} />
          {tabbed && <WindowTabs />}
          {tabbed && !workspace && <SidebarToggle narrow={narrow} expanded={narrow ? drawer : docked} />}
          <div className={'chat-layout' + (sessionsPage ? ' sessions-full' : '')} inert={!!workspace && !sessionsPage}>
            {!tabbed && !sessionsPage && <SidebarToggle narrow={narrow} expanded={narrow ? drawer : docked} />}
            {drawer && (
              <button
                aria-label={uiText("Hide sidebar")}
                className="drawer-backdrop"
                tabIndex={-1}
                onClick={() => set({ sidebarOpen: false })}
              />
            )}
            {/* Keep one directory mounted across the full page, split view and narrow drawer. */}
            {(sessionsPage || sessionPanel) && (
              <Suspense fallback={<div className={(sessionsPage ? 'work-page' : 'sidebar') + ' sessions-surface empty-state'}><Spinner /></div>}>
                <ActiveWorkPage
                  route={sessionsPage ? workspace : { page: 'sessions', profile: bot.members ? 'default' : bot.id }}
                  active={bot} showSearch={docked} panel={!sessionsPage}
                />
              </Suspense>
            )}
            {!sessionPanel && <Sidebar narrow={narrow} />}
            {docked && !sessionsPage && <Resizer />}
            <div className="conversation-panes" inert={drawer || sessionsPage}>
              {managed ? (
                <Manage key={managed.id} bot={managed} />
              ) : noChat ? sessionOrigin ? <ChooseSessionBot /> : <EmptyChat docked={docked} /> : (
                <>
                  <ActiveChatPane key={key} chatKey={key} bot={bot} showInfo={showInfo} covered={covered} />
                  {!bot.members && !reply && !drawer && !workspace && !browserOpen && (macOrWindows(platform) ? (
                    <SessionEdge
                      key={'edge-' + key}
                      bot={bot}
                      inspectorOpen={sessionsOpen}
                      show={openOtherChats}
                      hide={toggleInfo}
                    />
                  ) : (
                    <ActiveSessionDrawer key={'edge-' + key} chatKey={key} bot={bot} />
                  ))}
                  {browserOpen && browserScope ? (
                    <>
                      {overlay ? (
                        <button
                          className="drawer-backdrop"
                          aria-label={uiText("Dismiss browser")}
                          onClick={closeBrowser}
                        />
                      ) : (
                        <Resizer right browser />
                      )}
                      <BrowserPane key={browserScope} bot={bot} scope={browserScope} overlay={overlay} />
                    </>
                  ) : reply ? (
                    <>
                      {overlay ? (
                        <button
                          className="drawer-backdrop"
                          aria-label={uiText("Dismiss thread")}
                          onClick={closeReply}
                        />
                      ) : (
                        <Resizer right />
                      )}
                      <ReplyPane key={reply.key} bot={bot} reply={reply} />
                    </>
                  ) : (
                    showInfo && (
                      <>
                        {overlay ? (
                          <button
                            aria-label={uiText("Dismiss details")}
                            className="drawer-backdrop"
                            onClick={toggleInfo}
                          />
                        ) : (
                          <Resizer right />
                        )}
                        <ActiveInspector key={bot.id} chatKey={key} bot={bot} close={toggleInfo} />
                      </>
                    )
                  )}
                </>
              )}
            </div>
          </div>
          {workspace && !sessionsPage && (
            <Suspense
              fallback={
                <div className="work-page">
                  <div className="work-header window-drag">
                    <div className="page-heading">
                      <h2>{workspaceLabel(workspace)}</h2>
                    </div>
                  </div>
                  <div className="work-canvas empty-state">
                    <Spinner />
                  </div>
                </div>
              }
            >
              <ActiveWorkPage route={workspace} active={bot} showSearch={docked} />
            </Suspense>
          )}
          {monitor&&<Suspense fallback={null}><TileMonitor key={monitor.id} {...monitor}/></Suspense>}
          <ConfirmWorkspaceExit />
          {linkedInfo && <Suspense fallback={null}><LinkedProfile /></Suspense>}
          <AppLinkDialog />
          {offline && !promptReconnect && (
            <div className="offline-bar">
              {offlineError && (
                <span className="offline-error" role="status" title={offlineError}>
                  {offlineError}
                </span>
              )}
              <div className="offline-actions">
                <ReconnectCountdown />
                <button className="offline-toast pill" disabled={reconnecting} onClick={() => void loadRoster('retry')}>
                  <CloudOff size={15} />
                  {reconnecting ? uiText("Connecting…") : uiText("Offline · Reconnect")}
                </button>
                {offlineReauth && (
                  <button className="pill offline-reauth" onClick={() => set({ gatewayOpen: 'reauth' })}>
                    {uiText("Sign in again")}
                  </button>
                )}
              </div>
            </div>
          )}
          <Modals bot={bot} />
        </>
      ) : (
        <Welcome />
      )}
      {mac && <IncomingShare />}
      {gatewayOpen && (
        <Gateways
          entry={gatewayOpen === true ? undefined : gatewayOpen}
          close={() => set(({ host }) => ({
            gatewayOpen: false,
            host: host?.gatewayPrefill ? { ...host, gatewayPrefill: undefined } : host,
          }))}
        />
      )}
      <HermesUpdateHost />
      <AddOnHost />
      <ArrivalHost />
      <ReplyPeek />
      <PresencePeek />
      <Notification />
      <TransferBar />
      <SessionUndo />
      <ChatRequestDialog />
      <AutoTip />
      <SectionDelete />
      <BotHideUndo />
      <PinUndo />
    </div>
  )
}
bindWindowVisibility()
// A problem in this window goes to HQ's own log on this Mac, for Settings → About HQ Bot → Diagnostics.
const report = (error: unknown) =>
  void window.hq?.call('diagnostics', { action: 'error', message: error instanceof Error ? error.stack || error.message : String(error) }).catch(() => {})
window.addEventListener('error', (event) => report(event.error ?? event.message))
window.addEventListener('unhandledrejection', (event) => report(event.reason))
document.documentElement.lang = language

createRoot(document.getElementById('root')!).render(
  <Boundary>
    <App />
  </Boundary>,
)
