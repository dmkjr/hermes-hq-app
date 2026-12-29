import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useShallow } from 'zustand/react/shallow'
import {openSide, get} from '../store'
import { visibleQuestions } from '../shared/questions'
import { ChatAnnouncements } from './ChatAnnouncements'
import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  Volume2,
  VolumeX,
  ArrowDown,
  ArrowLeft,
  ArrowUpToLine,
  FolderOpen,
  FilePlus2,
  GitBranch,
  Globe,
  History,
  MoreHorizontal,
  PanelRight,
  Paperclip,
  Pencil,
  SquarePen,
} from 'lucide-react'
import {
  addFiles,
  chooseFiles,
  earlier,
  findInChat,
  loadChat,
  modal,
  newChat,
  openInspectorTab,
  selectBot,
  set,
  toast,
  toggleBrowser,
  toggleInfo,
  useHQ,
} from '../store'
import type { Bot, Thread } from '../shared/types'
import { isRemote } from '../shared/availability'
import { branchChat } from '../sessionActions'
import { headerModel } from '../shared/header-model'
import {alias} from '../shared/providerMenus'
import { ActivityGroup, ChatNotices } from './ChatNotices'
import { Composer } from './Composer'
import { CommandResults } from './CommandResults'
import {threadActions,ThreadMarkers} from './Threads'
import {noMarkers, sameData, threadIndex, type Placements, type Placement} from './historyData'
import { HistoryWindow, useTranscriptScroll } from './HistoryWindow'
import {ChatTabs} from './ChatTabs'
import { ChatFind } from './ChatFind'
import { Bubble, ToolGroup } from './Message'
import { chunks, type Chunk } from '../shared/chat-steps'
import { foldVoiceTurns } from '../shared/voiceRecord'
import { viewingMenu } from './chatViewing'
import {folderActions} from './ChangedFiles'
import { ResultCards } from './ResultCards'
import { SavedJobs } from './SavedJobs'
import { cardsFor, cardRunning } from '../shared/kanbanCards'
import {WorkShelf} from './WorkShelf'
import { TypingRow } from './TypingRow'
import { GroupFace, botInfoActions, botStatusActions } from './Sidebar'
import { Button, Menu, menuGroups, anchor, Spinner, type MenuPoint } from './ui'
import { Face, faceSize } from './Face'
import { navigationIcons } from './NavigationIcon'

import {reflectReactions} from '../messageReactions'
import { keyFor } from '../shared/identity'
import { ChatStarters, FirstChat } from './ModelReadiness'
import { SessionHeading, SessionOptions } from './SessionStart'
import { ProviderMark } from './ProviderMark'
import { ReadAloudStrip } from './ReadAloudStrip'
import { readsAloud } from '../shared/voicePreferences'
import { setReadReplies } from '../replyReader'
import { PullRequestMark } from './PullRequestStatus'
import { clawParentActions, forkClawChat, useClawSessionInfo } from './ClawSessionMenu'

const stampFormats = new Map<string, Intl.DateTimeFormat>()
const dayFormats = new Map<string, Intl.DateTimeFormat>()
function stampFormatter(language: string, timeZone: string) {
  const id = `${language}|${timeZone}`
  let fmt = stampFormats.get(id)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(language || undefined, {
      timeZone: timeZone || undefined,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    stampFormats.set(id, fmt)
  }
  return fmt
}
function dayFormatter(timeZone: string) {
  let fmt = dayFormats.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined })
    dayFormats.set(timeZone, fmt)
  }
  return fmt
}

type Group = Chunk & { stamp?: string }

// A card answers against an exact live message, including inside a tool
// bundle. An identical transcript received after a replay has fresh owners.
function sameOwners(a: Group, b: Group): boolean {
  return a.source === b.source && (!a.activity || (!!b.activity && a.activity.length === b.activity.length &&
    a.activity.every((child, i) => sameOwners(child, b.activity![i]))))
}

const HistoryGroup = memo(function HistoryGroup({
  group: g, chatKey, focus, markers, nested, count, expanded, toggle,
}: {
  group: Group
  chatKey: string
  focus: boolean
  markers?: Placement[]
  nested: Placements
  count?: number
  expanded: boolean
  toggle: (id: string) => void
}) {
  if (g.activity) return <ThreadMarkers.Provider value={nested}>
    <ActivityGroup group={g} chatKey={chatKey} />
  </ThreadMarkers.Provider>
  const saved = g.saved && <SavedJobs jobs={g.saved} chatKey={chatKey} />
  if (g.cards && g.source) return <><ResultCards chatKey={chatKey} source={g.source} cards={g.cards} />{saved}</>
  if (g.tools) return <><ToolGroup rows={g.tools} notes={g.notes} />{saved}</>
  return <>
    {g.stamp && <time className="time-break">{g.stamp}</time>}
    <Bubble m={g.message!} join={!g.stamp && g.join} focus={focus} markers={markers}
      fold={count ? { count, expanded, toggle: () => toggle(g.id) } : undefined} />
    {saved}
  </>
}, (a,b) => a.chatKey === b.chatKey && a.focus === b.focus && a.markers === b.markers &&
  a.nested === b.nested && a.count === b.count && a.expanded === b.expanded &&
  a.toggle === b.toggle && sameOwners(a.group, b.group) && sameData(a.group, b.group))

function cachedFormat(format: Intl.DateTimeFormat) {
  const cache = new Map<number, string>()
  return (time: number) => {
    const prior = cache.get(time)
    if (prior !== undefined) return prior
    const text = format.format(time)
    cache.set(time, text)
    return text
  }
}

export function ChatPane({ bot, t, showInfo, covered }: { bot: Bot; t: Thread; showInfo: boolean; covered: boolean }) {
  const prefs = useHQ(
    useShallow((s) => ({
      replyLinks: s.prefs.replyLinks,
      sessionPrefs: s.prefs.sessionPrefs,
      timezone: s.prefs.timezone,
      language: s.prefs.language,
      showSteps: s.prefs.showSteps,
      toolLayout: s.prefs.toolLayout,
      richCards: s.prefs.richCards,
      fileChanges: s.prefs.fileChanges,
      providerPrefs: s.prefs.providerPrefs,
      hideChatIntro: s.prefs.hideChatIntro,
      hideChatTips: s.prefs.hideChatTips,
      reactionTouched: s.prefs.appearance['hqn.reactions.touched'] === true,
      reactionEnabled: s.prefs.appearance['hqn.reactions'] === true,
      fileBrowser: s.prefs.appearance['hqn.fileBrowser'] === true,
      sessionStrip: s.prefs.appearance['hqn.sessionStrip'] !== false,
    })),
  )
  const key = useHQ((s) => s.key)
  const find = useHQ((s) => s.find),
    focusMessage = useHQ((s) => s.focusMessage)
  const claw=useHQ(s=>s.host?.engine==='openclaw')
  const online=useHQ(s=>s.status==='online')
  const readOnly=useHQ(s=>s.host?.readOnly)
  const canDraft=online&&!readOnly
  const canConnect=useHQ(s=>s.host?.engine!=='openclaw'&&s.status==='online'&&!s.host?.readOnly)
  const { reactionTouched, reactionEnabled } = prefs
  useEffect(()=>{
    if(reactionTouched&&canConnect&&t.sid&&!t.profile.startsWith('room:')&&!t.cachedAt&&!t.loading&&!t.error&&!t.readonly)
      reflectReactions(t.profile,t.sid,reactionEnabled)
  },[reactionTouched,reactionEnabled,canConnect,t.sid,t.profile,t.cachedAt,t.loading,t.error,t.readonly])
  const [at, menu] = useState<MenuPoint>()
  const clawCan=useClawSessionInfo(undefined,claw&&!!at)?.can
  const reads=useHQ(s=>readsAloud(s.prefs))
  const [readMenu, showReadMenu] = useState<MenuPoint>()
  const hasFolder=!!(t.cwd||t.draftProject||t.projectId)
  const filesButton=hasFolder&&prefs.fileBrowser
  const botActions = at && botInfoActions(bot)
  const folders = (at||filesButton) && !claw && !bot.members ? folderActions(key) : []
  const scroller = useRef<HTMLDivElement>(null),
    content = useRef<HTMLDivElement>(null)
  const { scroll, jump } = useTranscriptScroll(key, t.sid)
  const older = useRef(false)
  const [paging, loading] = useState(false)
  const [over, dropOver] = useState(false)
  const dragTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    const clear = () => {
      clearTimeout(dragTimeout.current)
      dropOver(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('.chat .drop-overlay')) {
        event.preventDefault()
        event.stopPropagation()
      }
      clear()
    }
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    window.addEventListener('blur', clear)
    window.addEventListener('keydown', escape, true)
    return () => {
      clear()
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
      window.removeEventListener('blur', clear)
      window.removeEventListener('keydown', escape, true)
    }
  }, [key])
  const target = find ? undefined : focusMessage
  const browserOpen = useHQ((s) => s.browserOpen)
  const remote = useHQ((s) => isRemote(s.host))
  const replyOpen = useHQ((s) => !!s.reply)
  const previousMarkers = useRef(noMarkers)
  const markers = useMemo(() => threadIndex(prefs, t, previousMarkers.current),
    [prefs.replyLinks, prefs.sessionPrefs, t.sid, t.rows, t.profile])
  useLayoutEffect(() => { previousMarkers.current = markers }, [markers])
  const day = useMemo(() => cachedFormat(dayFormatter(prefs.timezone || '')), [prefs.timezone])
  const stampText = useMemo(() => cachedFormat(stampFormatter(prefs.language || '', prefs.timezone || '')),
    [prefs.language, prefs.timezone])
  const activeRun = t.running ? t.turn?.id : undefined
  const [expandedVoice, expandVoice] = useState(() => new Set<string>())
  const toggleVoice = useCallback((id: string) => expandVoice(previous => {
    const next = new Set(previous)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  }), [])
  const { grouped, live, voiceCounts } = useMemo(() => {
    let prior = 0
    const excluded = new Set(markers.keys())
    if (target) excluded.add(target)
    const { rows, counts } = foldVoiceTurns(t.rows, excluded, expandedVoice)
    const { groups, live } = chunks(visibleQuestions(rows,t.prompts), prefs.showSteps, activeRun, {
      layout: prefs.toolLayout,
      showCards: prefs.richCards,
      changes: prefs.fileChanges,
      busy: t.running,
      reveal: !!target,
      day,
    })
    const grouped = groups.map((g) => {
      const at = g.message?.time
      const stamp =
        at && prior && (at - prior >= 15 * 60 * 1000 || day(prior) !== day(at))
          ? stampText(at)
          : undefined
      if (at) prior = at
      return { ...g, stamp }
    })
    return { grouped, live, voiceCounts: counts }
  }, [
    markers,
    expandedVoice,
    t.rows,
    t.prompts,
    t.running,
    activeRun,
    prefs.showSteps,
    prefs.toolLayout,
    prefs.richCards,
    prefs.fileChanges,
    stampText,
    day,
    target,
  ])
  const earlierControl = useCallback((button: HTMLButtonElement) => () => {
    if (document.activeElement === button) scroller.current?.focus({ preventScroll: true })
  }, [])
  async function more() {
    const el = scroller.current
    if (older.current || !el || !t.next || t.loading || t.submitting) return
    older.current = true
    loading(true)
    try {
      await earlier(key)
    } catch (e) {
      toast(e)
    } finally {
      older.current = false
      loading(false)
    }
  }
  // When opening mid-turn on a tool-heavy run, the latest 90 raw rows can be
  // all collapsed tool steps. Backfill up to 2 earlier pages so the triggering
  // prompt is visible without requiring manual clicks.
  const midTurnBackfill = useRef({ session: '', attempts: 0 })
  useEffect(() => {
    const session = key + '\0' + (t.sid ?? '')
    if (midTurnBackfill.current.session !== session) {
      midTurnBackfill.current = { session, attempts: 0 }
    }
    if (t.loading || t.submitting || t.error || paging || !t.next || !t.rows.length) return
    const hasConversation = t.rows.some(
      (r) => r.role === 'user' || (r.role === 'assistant' && !!r.text.trim()),
    )
    if (hasConversation || midTurnBackfill.current.attempts >= 2) return
    midTurnBackfill.current.attempts++
    void more()
  }, [key, t.sid, t.loading, t.submitting, t.error, paging, t.next, t.rows])
  // Loads older pages until the chat's own start, as tapping the top of the screen does on iPhone.
  // Scrolling, a click or another chat takes over at once.
  async function toStart() {
    const pane = scroller.current
    if (older.current || !pane || !t.rows.length || t.loading || t.submitting) return
    const { sid } = t
    let stopped = false
    // Holding the shortcut that started this repeats its own key.
    const stop = (e: Event) => { if (!(e instanceof KeyboardEvent && (e.repeat || e.key === 'Home' || e.key === 'Meta' || e.key === 'Control'))) stopped = true }
    const events = ['wheel', 'pointerdown', 'keydown'] as const
    for (const name of events) window.addEventListener(name, stop, { passive: true, capture: true })
    const shown = () => {
      const { key: open, threads, find } = get()
      return open === key && threads[key]?.sid === sid && !find && !stopped && pane.isConnected
    }
    older.current = true
    loading(true)
    try {
      for (;;) {
        const next = get().threads[key]?.next
        if (!next || !shown()) break
        await earlier(key)
        if (get().threads[key]?.next === next) break
      }
    } catch (e) {
      toast(e)
    } finally {
      older.current = false
      loading(false)
      for (const name of events) window.removeEventListener(name, stop, { capture: true })
    }
    // Rows are measured as they appear, so the top can move once or twice before it settles.
    for (let i = 0; i < 6 && shown(); i++) {
      scroll.pause(pane)
      pane.scrollTop = 0
      await new Promise(requestAnimationFrame)
    }
    if (shown()) pane.focus({ preventScroll: true })
  }
  const goToStart = useEffectEvent(() => void toStart())
  useEffect(() => {
    window.addEventListener('hq-first-message', goToStart)
    return () => window.removeEventListener('hq-first-message', goToStart)
  }, [])
  const targetLoaded = !!target && t.rows.some((row) => row.id === target)
  useLayoutEffect(() => {
    const pane = scroller.current
    if (!target || !pane) return
    const node = Array.from(content.current?.querySelectorAll<HTMLElement>('[data-mid]') ?? []).find(
      (el) => el.dataset.mid === target,
    )
    if (!node) return
    scroll.center(pane, node)
    const timeout = setTimeout(() => set({ focusMessage: undefined }), 2000)
    return () => clearTimeout(timeout)
  }, [target, scroll, targetLoaded])
  async function dropFiles(e: DragEvent) {
    e.preventDefault()
    dropOver(false)
    if (!e.dataTransfer.files.length) return
    if (get().host?.readOnly || get().threads[key]?.readonly) return
    if (bot.members && !t.roomFiles) return toast(uiText("This group does not support attachments."))
    try {
      const files = await Promise.all([...e.dataTransfer.files].map((f) => window.hq.dropped(f)))
      await addFiles(files, key)
    } catch (e) {
      toast(e)
    }
  }
  const draft = key.includes('::draft-')
  const inSessions = useHQ(s => !!s.sessionPanel)
  const starting = inSessions && draft && !bot.members && !t.sid && !t.requested && !t.rows.length &&
    !t.loading && !t.error && !t.readonly && !readOnly && !find
  const canNameDraft = draft && !claw && !bot.members && !t.sid && !t.requested && !t.submitting
  const side = !!t.requested || draft
  const title = side ? t.title || uiText('Chat with %@').replace('%@', () => bot.name) : bot.name
  const owner = side && t.title && t.title !== bot.name ? bot.name : undefined
  const model = useMemo(
    () => headerModel(bot, t),
    [bot.members, bot.model, bot.provider, t.modelOverride, t.model, t.provider],
  )
  const index = useHQ((s) => s.chatCards)
  const cards = useMemo(
    () => (!bot.members && t.sid && !t.loading ? cardsFor(index, t) : []),
    [bot.members, t.sid, t.loading, index, t.storedId, t.requested, t.profile],
  )
  const busy = t.running || cards.some(cardRunning)
  const working = !bot.members && busy && !model
  const pinned = live.length > 0 && !replyOpen && t.running && !t.streamId && !t.prompts.length
  const inHeader = pinned && prefs.toolLayout === 'header'
  const atBottom = pinned && prefs.toolLayout === 'bottom'
  const indicator = (
    <TypingRow
      bot={bot}
      t={t}
      calls={live}
      onOpen={replyOpen ? undefined : () => openInspectorTab('tools')}
    />
  )
  const jumpButton = jump && (
    <Button
      className="jump"
      icon={ArrowDown}
      label={uiText("Scroll to bottom")}
      size={16}
      onClick={() => scroller.current && scroll.bottom(scroller.current)}
    />
  )
  const detail = model && 'Model · ' + model.id
  return (
    <main
      className={starting ? 'chat session-start' : 'chat'}
      data-draft={draft || undefined}
      inert={covered}
      aria-label={uiText('Chat with %@').replace('%@', () => bot.name)}
      onDrop={dropFiles}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          if (readOnly || t.readonly) return
          dropOver(true)
          // Finder can consume Escape without a dragleave or key event in
          // Chromium. An active desktop drag keeps dispatching dragover.
          clearTimeout(dragTimeout.current)
          dragTimeout.current = setTimeout(() => dropOver(false), 1200)
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) dropOver(false)
      }}
    >
      <ChatAnnouncements thread={t} quietConnection={replyOpen} />
      <header className="chat-header window-drag">
        {side && !starting && (
          <Button
            className="head-left"
            icon={ArrowLeft}
            label={'Back to ' + bot.name}
            onClick={() => void selectBot(bot.id)}
          />
        )}
        {(!starting || t.draftTitle) && <button
          className="chat-title"
          aria-description={detail}
          title={detail}
          aria-expanded={showInfo}
          onContextMenu={(e) => {
            e.preventDefault()
            menu(anchor(e))
          }}
          onClick={toggleInfo}
        >
          {bot.members ? <GroupFace bot={bot} size={faceSize.header} /> : <Face bot={bot} size={faceSize.header} working={busy} thread={t} />}
          <span className="chat-labels">
            <span className="chat-name ellipsis">{title}</span>
            {(owner || working || model) && (
              <small className="chat-subtitle">
                {owner && <span className="chat-owner ellipsis">{owner}</span>}
                {owner && (working || model) && <span>·</span>}
                {working ? (
                  <span className="ellipsis">{uiText("Working…")}</span>
                ) : (
                  model && (
                    <>
                      <ProviderMark brand={model.brand} />
                      <span className="chat-model ellipsis">{alias(prefs.providerPrefs,t.modelOverride?.provider||t.provider||bot.provider,model.id)||model.name}</span>
                    </>
                  )
                )}
              </small>
            )}
          </span>
          <span className="sr-only">{uiText("View conversation details")}</span>
        </button>}
        {model && !bot.members && !starting && (
          <button className="header-model-action" aria-label={uiText('Model and controls for %@').replace('%@', () => bot.name)}
            title={'Model and controls · '+model.id} aria-haspopup="dialog"
            onClick={()=>modal('model')}/>
        )}
        <div className="head-right" role="group" aria-label={uiText("Chat controls")}>
          {reads&&!bot.members&&!starting&&<Button plain icon={Volume2} label={uiText("Read Replies Aloud is on")} title={uiText("Replies are read aloud")}
            aria-haspopup="menu" aria-expanded={!!readMenu} onClick={e=>showReadMenu(readMenu?undefined:anchor(e,false,true))}/>}
          {!starting && !bot.members && <PullRequestMark thread={t} />}
          {filesButton&&folders[0]&&<Button plain icon={FolderOpen} label={uiText("Chat files")}
            title={uiText("Browse working folder")} onClick={()=>folders[0].action?.()}/>}
          {starting ? <SessionOptions bot={bot} thread={t} /> : <Button
            plain
            icon={MoreHorizontal}
            label={uiText("Chat actions")}
            aria-haspopup="menu"
            aria-expanded={!!at}
            onClick={(e) => menu(at ? undefined : anchor(e, false, true))}
          />}
          {!starting && <Button
            plain
            icon={Globe}
            label={uiText("Browser")}
            id="browser-toggle"
            title={browserOpen ? uiText("Hide browser") : uiText("Show browser")}
            aria-expanded={browserOpen}
            onClick={toggleBrowser}
          />}
          {!starting && <Button
            plain
            icon={PanelRight}
            label={uiText("Inspector")}
            title={showInfo ? uiText("Hide inspector") : uiText("Show inspector")}
            aria-expanded={showInfo}
            onClick={toggleInfo}
          />}
        </div>
        {inHeader && <div className="header-activity">{indicator}</div>}
      </header>
      {!starting&&!bot.members&&prefs.sessionStrip&&!find&&<ChatTabs bot={bot} sid={t.sid}/>}
      {readMenu && <Menu at={readMenu} close={()=>showReadMenu(undefined)}
        items={[{label:uiText("Stop Reading Replies Aloud"),icon:VolumeX,action:()=>setReadReplies(false)}]}/>}
      {at && botActions && (
        <Menu
          at={at}
          quickActions={[
            { label: uiText("Share"), icon: navigationIcons.share, action: () => modal('share') },
            { label: uiText("Find in chat"), icon: navigationIcons.search, hint: '⌘ F', action: () => findInChat() },
            botActions[0],
          ]}
          items={menuGroups([
            ...botActions.slice(1),
            ...(t.next || t.rows.length > 30 ? [{ label: uiText("Go to first message"), icon: ArrowUpToLine, hint: '⌘ Home', disabled: !!t.next && !online, action: () => void toStart() }] : []),
            ...(claw && t.sid ? [{ label: uiText("Side Chat"), hint: '/btw', disabled: !online, action: () => openSide(key) }] : []),
            ...(claw ? clawParentActions(t) : []),
            ...(claw && t.requested && t.sid && !readOnly && !t.readonly && !t.archived && clawCan?.fork
              ? [{ label: uiText("Fork chat"), icon: GitBranch, disabled: !online || t.running, action: () => void forkClawChat(t) }] : []),
            ...(!bot.members ? [{ label: uiText("New chat"), icon: SquarePen, hint: '⌥ ⌘ N', action: newChat }] : []),
            ...(!claw && !bot.members && t.sid && !t.readonly && !t.archived
              ? [{ label: uiText("Branch chat"), icon: GitBranch, action: () => void branchChat(key) }]
              : []),
            ...(((t.requested && t.sid) || canNameDraft) && !readOnly && !t.readonly
              ? [{ label: canNameDraft && !t.draftTitle ? 'Name chat' : uiText("Rename chat"), icon: Pencil, action: () => modal('renameChat') }]
              : []),
            ...(!claw ? threadActions(t, get().prefs) : []),
            ...(!bot.members ? [{ label: uiText("Read Replies Aloud"), icon: Volume2, choice: 'checkbox' as const, checked: reads, action: () => setReadReplies(!reads) }] : []),
            ...(folders.length ? [{ label: uiText("Files"), icon: FolderOpen, sub: folders }] : []),
          ], viewingMenu(bot), botStatusActions(bot, true))}
          close={() => menu(undefined)}
        />
      )}
      {find && (
        <ChatFind
          request={find}
          scroll={scroll}
          earlier={t.next ? more : undefined}
          paging={paging}
        />
      )}
      <div
        className="transcript"
        tabIndex={0}
        ref={scroller}
        role="log"
        aria-label={uiText("Messages")}
        aria-live="off"
        onFocusCapture={(e) => {
          // Opening a review expands the selected card. Don't let the next
          // ResizeObserver update pull its controls back below the viewport.
          if (e.target.closest('.result-choice form')) scroll.pause(e.currentTarget)
        }}
      >
        <div className="transcript-inner" ref={content}>
          {t.next && (
            <button className="earlier" ref={earlierControl} aria-label={uiText("Load earlier messages")}
              aria-busy={paging} aria-disabled={paging} onClick={() => void more()}>
              {paging ? <Spinner /> : uiText("Load earlier messages")}
            </button>
          )}
          {!!t.cachedAt && <div className="cached-chat" role="status">
            {uiText("Last saved")} {new Date(t.cachedAt).toLocaleString()} · {t.loading?uiText("Updating…"):uiText("Reconnect to send")}
          </div>}
          {!t.rows.length && t.loading && t.openingRows?.map((row, i) => (
            <div key={i} className={'message ' + row.role} aria-busy="true">
              <div className="bubble-line"><div className="bubble">
                <div className="user-content">{row.text}</div>
              </div></div>
            </div>
          ))}
          {!t.rows.length && t.loading && !t.openingRows?.length && (
            <div className="empty-state">
              <Spinner size={22} />
            </div>
          )}
          {t.error && t.locked === undefined && (
            <div className="empty-state">
              <Face bot={bot} size={72} />
              <h2>{uiText("Couldn’t open this chat")}</h2>
              <p>{errorWords(t.error)}</p>
              <div className="intro-actions">
                <button
                  className="secondary"
                  onClick={() => void loadChat(key, false, bot.members ? undefined : 'retry')}
                >
                  {uiText("Try again")}
                </button>
                {!remote &&
                  !bot.members &&
                  /gateway|connection|Hermes Agent|socket|offline/i.test(t.error) && (
                    <button className="primary" onClick={() => void loadChat(key, false, 'start')}>
                      {uiText("Start Hermes")}
                    </button>
                  )}
              </div>
            </div>
          )}
          {!starting && !t.rows.length && !t.loading && !t.error && !prefs.hideChatIntro && (
            <div className="empty-state intro">
              <GroupFace bot={bot} size={84} />
              <h1>{bot.name}</h1>
              <p>{bot.description || uiText("What can I help you with?")}</p>
              {canDraft && !bot.members && !t.readonly && !t.cachedAt &&
                (canConnect && !t.sid && !t.requested && !t.modelOverride && key === keyFor(bot.id)
                  ? <FirstChat key={key} bot={bot} thread={t} />
                  : <ChatStarters bot={bot} thread={t} first={claw && key === keyFor(bot.id)} />)}
              {!bot.members && !prefs.hideChatTips && (
                <div className="intro-actions">
                  <button className="pill small" disabled={readOnly || !!t.readonly} onClick={() => void chooseFiles()}>
                    <Paperclip size={14} />
                    {uiText("Add files")}
                  </button>
                  <button className="pill small" onClick={() => modal('sessions')}>
                    <History size={14} />
                    {uiText("Chat history")}
                  </button>
                </div>
              )}
            </div>
          )}
          <HistoryWindow groups={grouped} find={!!find} target={target} scroll={scroll} onEarlier={more}>
            {i => {
              const g = grouped[i]
              return <HistoryGroup group={g} chatKey={key} focus={g.id === target}
                markers={markers.get(g.id)} nested={g.activity ? markers : noMarkers}
                count={voiceCounts.get(g.id)} expanded={expandedVoice.has(g.id)} toggle={toggleVoice} />
            }}
          </HistoryWindow>
          {!bot.members && t.sid && !t.error && !t.cachedAt && !t.loading && !claw &&
            <CommandResults key={JSON.stringify([key,t.sid])} profile={bot.id} sid={t.sid} />}
          {!inHeader && !atBottom && indicator}
        </div>
      </div>
      <ChatNotices thread={t} chatKey={key}/>
      {atBottom && <div className="bottom-activity">{indicator}</div>}
      <div className="composer-dock">
        {!bot.members && t.sid && !t.profile.startsWith('room:') && !t.loading
          ? <WorkShelf key={'work:'+JSON.stringify([key,t.profile,t.sid])} t={t} sid={t.sid} chatKey={key} cards={cards} claw={claw}><ReadAloudStrip/>{jumpButton}</WorkShelf>
          : <div className="dock-float"><ReadAloudStrip/>{jumpButton}</div>}
        {starting && <SessionHeading bot={bot} />}
        <Composer t={t} bot={bot} starting={starting} />
        {starting && canDraft && !prefs.hideChatIntro && !prefs.hideChatTips && (
          <div className="session-starters">
            <ChatStarters bot={bot} thread={t} session />
          </div>
        )}
      </div>
      {over && (
        <div className="drop-overlay">
          <FilePlus2 size={38} />
          <h2>{uiText("Add files to")} {bot.name}</h2>
        </div>
      )}
    </main>
  )
}
