import { macOrWindows } from '../shared/computer'
import { absoluteFolder } from '../shared/folderPath'
import { fileSpring } from '../fileSpring'
import { clawList, hasProjects } from '../shared/availability'
import { uiText } from '../shared/localization'
import { useBotTasks } from './useTaskChats'
import { isTaskRow } from '../shared/taskChatIndex'
import { chatWorking } from '../shared/kanbanCards'
import { threadMeta } from '../threadViews'
import { searchText } from '../shared/searchText'
import { draftInList, listDraftTitle } from '../sessionMetadata'
import { useUndelivered } from '../undelivered'
import { MutedBot } from './BotMute'
import { placeTone } from '../icons/catalog'
import {orderedGroups,useSessionFilters,sessionFolder,sessionOrder,statusOf,details,metrics} from './SessionView'
import {isLegacyColorUnambiguous,resolveSessionColorKey,useChatMenu} from './SessionMenu'
import { ChatColor } from './SessionMarks'
import { listedSource, waitsInSnoozed } from '../shared/clawSessionList'
import { clawFrom, ClawSections, useClawLine, useClawSections } from './ClawSessionSections'
import { forkParents } from '../clawParents'
import {archivedPage,sessionIndex} from '../sessionPage'
import { useFreshWaiting } from '../liveWaiting'
import {canReorder,useChatDrag} from './chatDrag'
import {manualGroup} from '../shared/chatOrder'
import {homeProject} from '../shared/sessionProjects'
import {botSection,botSections} from '../shared/sessionDates'
import {stringList} from '../shared/sync'
import {projectInRecent} from '../shared/projectChats'
import {primaryChat,outsideChat,mergeSession,runKind,sessionOrderKey} from '../shared/sessionVisibility'
import {protectedChat,reversibleChange} from '../shared/sessionReview'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArchiveRestore,
  Ellipsis,
  History,
  Mail,
  MessageCircle,
  Pin,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { cleanPreviewText } from '../hq/bot-preview'
import { record, errorText, keyFor, millis, storedId, sessionCount } from '../shared/identity'
import { short } from '../shared/messages'
import type { Bot, Thread } from '../shared/types'
import { get, selectBot, startDraft, toast, useHQ } from '../store'
import {
  changeSession,
  currentNavigationGeneration,
  markAllRead,
  nextNavigationGeneration,
  sessionListMarks,
  type SessionRow,
  type SideAction,
} from '../sessionActions'
import { useSessionChanges } from '../sessionChanges'
import { Button, Feedback, Row, Section, Select, useResource } from './ui'
import {shortcutAction,useAttention} from './BotChats'
import { groupSummary, ProjectGroupTitle, useSessionProjects } from './SavedProjects'
import {AllChats,ChatProjects,NotDelivered,useProjectSelection,SessionWorking,sessionDetail,useDayKey} from './ChatDirectory'
import {fetchSessionsPage,useGatewayScope} from './sessionDirectory'
import {gatewayScope,pairKey} from '../sessionReads'
import {PlatformMark} from './PlatformMark'
import {useOpenFirst} from './openFirst'
import {chatOriginApp} from '../shared/chatSource'
import {liveLine} from '../liveLine'
import './sessions.css'

const names = new Set(['Recent', 'Needs you', 'Working', 'Unread', 'Draft', 'Idle', ...botSections] as string[])
const filters = {
  all: 'All chats',
  attention: 'Needs you',
  pinned: 'Pinned',
  unread: 'Unread',
  running: 'Running',
  drafts: 'Drafts',
  external: 'Other apps',
  runs: 'Runs',
  scheduled: 'Scheduled runs',
  oneOff: 'One-off runs',
  background: 'Background runs',
  recent: 'Last 7 days',
  older: 'Earlier',
  archived: 'Archived',
}
type Filter = keyof typeof filters
type PageRequest = { query: string; filter: Filter; cursor?: string; previous: SessionRow[] }

function sourceLabel(source: string | null) {
  if (!source) return ''
  if (source === 'gui') return 'Desktop'
  if (source === 'cli' || source === 'tui') return 'Terminal'
  return source.charAt(0).toUpperCase() + source.slice(1)
}

export function OtherSessions({bot,t}:{bot:Bot;t:Thread}){
  const claw = useHQ(s=>!hasProjects(s.host))
  const hidden=useHQ(s=>s.prefs.hideSessionProjects)
  const owner = useGatewayScope()
  const [choice,pick]=useState('bot')
  const scope=choice==='projects'&&(claw||hidden)?'bot':choice
  const selection = useProjectSelection(scope === 'projects')
  const heading=<div className="session-scope segment-strip" role="group" aria-label={uiText("Session list")}>
    {([['bot',bot.name],['all','All Bots'],['projects','Projects']] as const).filter(([id])=>(!claw&&!hidden)||id!=='projects').map(([id,label])=><button
      key={id} className="ellipsis" aria-pressed={scope===id} onClick={()=>{
        if (id === 'projects' && scope === id) selection.setProject('')
        pick(id)
      }}>{label}</button>)}
  </div>
  return <>{heading}{scope==='bot'?<SingleBot key={owner+':'+bot.id} bot={bot} t={t}/>:scope==='projects'?<ChatProjects bot={bot} {...selection}/>:<AllChats/>}</>
}
function SingleBot({ bot, t }: { bot: Bot; t: Thread }) {
  const host = useHQ((s) => s.host)
  const allowLegacyColor = useHQ((s) => isLegacyColorUnambiguous(s.host, s.bots.length))
  const claw = host?.engine==='openclaw'
  // HQ's own Bots use the Hermes arrangement.
  const sectioned = clawList(host)
  const mac = host?.platform === 'darwin'
  const docked = macOrWindows(host?.platform)
  const online = useHQ((s) => s.status === 'online')
  const p=useHQ(s=>s.prefs.sessionPrefs)
  const colorMap = record(p.colors)
  const sources=useHQ(s=>s.prefs.sessionSources)
  const flat=useHQ(s=>s.prefs.flatSessions)
  const membership=useHQ(s=>s.prefs.projectMembership)
  const includeProjects=useHQ(s=>s.prefs.projectsInRecent!==false)
  const show=details(p)
  const groupId = useId()
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const [query, type] = useState('')
  const [page, load] = useState<PageRequest>({ query: '', previous: [], filter: 'all' })
  const [failure, fail] = useState<string>()
  const [refused, hold] = useState<{ row: SessionRow; action: SideAction }>()
  const [marking, mark] = useState(false)
  const { pending, busy: edits, version, localRevision } = useSessionChanges()
  const readOnly = useHQ((s)=>s.host?.readOnly)
  const main = useHQ((s) => s.key === keyFor(bot.id))
  const owner = useGatewayScope()
  const threads = useHQ(threadMeta)
  const lostWords = useUndelivered(true, threads, version)
  const tasks = useBotTasks(bot.id)
  const unread = useHQ(s=>s.sideUnread.get(bot.id))
  const cards = useHQ((s) => s.chatCards)
  const only = useMemo(() => [bot], [bot])
  const needs=useAttention(bot.id)
  useFreshWaiting(true)
  const saved=useSessionProjects<{sid:string;row:SessionRow;time:number;isMain:boolean;draft:boolean;lost?:string;attention:boolean;fromArchive:boolean;live?:string}>(only,{visible:true,workspace:false,picked:bot.id})
  const byProject=saved.active
  const activeKey = useHQ((s) => s.key)
  const pendingSet = useMemo(() => new Set(pending.map((x) => pairKey(x.profile, x.sid))), [pending])
  const orderCompare = useMemo(() => (p.sortBy ? sessionOrder(p, bot.id) : undefined), [p, bot.id])
  const language = useHQ((s) => s.prefs.language)
  const timezone = useHQ((s) => s.prefs.timezone)
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(language || undefined, {
        timeZone: timezone || undefined,
        dateStyle: 'medium',
      }),
    [language, timezone],
  )
  const dayStamp = useDayKey(date)
  const day = useMemo(() => new Intl.DateTimeFormat('sv-SE', { timeZone: timezone || undefined }), [timezone])
  const calendarDay = useDayKey(day)
  const q = query.trim()
  const filter = page.filter
  const unsent = keyFor(bot.id, 'draft-new')
  const showDraft =
    filter === 'drafts' && activeKey !== unsent && !q && draftInList(unsent, threads[unsent])
  const archived = filter === 'archived'
  const includeArchive=filter==='all'&&!!sources?.archive
  const [archiveLimit,setArchiveLimit]=useState(1)
  const extra=useResource(async()=>{
    if(!includeArchive)return
    const rows:SessionRow[]=[]
    let cursor:string|undefined
    for(let i=0;i<archiveLimit;i++){
      const response=await archivedPage(bot.id,page.query,cursor,sources?.runs)
      if(response.partial)return {...response,rows:response.sessions,query:page.query,cursor:undefined}
      rows.push(...response.sessions)
      cursor=response.next_cursor||undefined
      if(!cursor)break
    }
    return {rows,cursor,query:page.query,partial:false}
  },[owner,bot.id,includeArchive,archiveLimit,page.query,version,sources?.runs])
  const extraRows=includeArchive&&extra.value?.query===page.query?extra.value?.rows:undefined
  const searching = q !== page.query
  useEffect(() => {
    if (!searching) return
    const timer = setTimeout(() => load({ query: q, previous: [], filter }), q ? 220 : 0)
    return () => clearTimeout(timer)
  }, [q, searching, filter])
  // Offsets and cursors may no longer describe the same rows after a write.
  useEffect(() => {
    load((p) => (p.cursor ? { ...p, previous: [], cursor: undefined } : p))
  }, [version])

  // Keep the docked list in place while refreshing it for the adjacent chat.
  // Active-row filtering is derived in render from t.sid/t.requested/main; never re-fetch on activeKey changes.
  const live = useResource(
    async () => (archived ? undefined : fetchSessionsPage(owner, bot.id, 'live')),
    [owner, bot.id, archived, version],
    docked,
  )
  const stored = useResource(async (signal) => {
    const scope = filter === 'archived' || filter === 'unread' || filter === 'pinned' ? filter : undefined
    const includeRuns = filter === 'all' ? sources?.runs : ['runs', 'scheduled', 'oneOff', 'background'].includes(filter)
    const result =
      !scope && !page.query && !page.cursor
        ? { ...(await fetchSessionsPage(owner, bot.id, 'stored', { includeRuns, signal })), partial: false }
        : await sessionIndex({
            profile: bot.id,
            scope,
            query: page.query || undefined,
            cursor: page.cursor,
          }, includeRuns, signal)
    return { ...result, page }
  }, [owner, bot.id, page, version, sources?.runs], docked)
  const result = stored.value?.page === page ? stored.value : undefined
  const cursor = result?.next_cursor
  const busy = live.loading || stored.loading || searching || marking
  const sourceRows = useMemo(() => {
    const match = searchText(q)
    const history: SessionRow[] = searching ? [] : [...page.previous, ...(result?.sessions ?? [])]
    const byId = new Map(history.map((row) => [storedId(row), row]))
    const open = (archived ? [] : (live.value?.sessions ?? [])).filter(
      (row) =>
        !match ||
        [row.title, row.root_title, row.id, row.session_id, row.resolved_id].some((s) =>
          s && searchText(s).includes(match),
        ),
    )
    // A compressed chat can appear under both its original ID and its current continuation.
    const seen = new Set([t.sid, t.requested, main ? bot.session : undefined])
    const marks = sessionListMarks(bot.id)
    const week = Date.now() - 7 * 24 * 60 * 60 * 1000
    const linked = archived ? [] : tasks?.filter(row => !match || searchText(row.title).includes(match)) ?? []
    return [...linked, ...open, ...history, ...(!searching&&extraRows||[])]
      .flatMap((source) => {
        const sid = storedId(source)
        const ids = [source.id, source.session_id, sid]
        const duplicate = ids.some((id) => id && seen.has(id))
        for (const id of ids) seen.add(id)
        if (!sid || duplicate || ids.some((id) => id && pendingSet.has(pairKey(bot.id, id)))) return []
        const fromArchive=archived||!!extraRows?.includes(source)
        const storedRow = byId.get(sid)
        const row: SessionRow = {...mergeSession<SessionRow>(storedRow,source)}
        const isMain = primaryChat(row, bot.session, threads[keyFor(bot.id)]?.sid)
        const threadKey = keyFor(bot.id, isMain ? undefined : sid)
        const thread = threads[threadKey]
        const attention = needs.has(threadKey)
        const lost = lostWords(bot.id, sid, thread)
        const draft = lost !== undefined || draftInList(threadKey, thread)
        const run = runKind(row)??runKind({id:sid,source:thread?.source||marks[sid]?.source})
        if(filter==='all'){
          if(!listedSource(run&&!runKind(row)?{id:sid,source:thread?.source||marks[sid]?.source}:row,sources,claw&&!q))return []
        }else if(filter==='runs'?!run:run!==(['scheduled','oneOff','background'].includes(filter)?filter:undefined))return []
        if(!isMain&&waitsInSnoozed(row,filter,q))return []
        const external=outsideChat(row)
        row.running = !!(row.running || thread?.running || thread?.submitting || chatWorking(cards, thread, ...ids))
        row.unread = !!(unread?.has(sid) || thread?.unread || (storedRow?.unread ?? row.unread ?? marks[sid]?.unread))
        row.pinned = row.pinned ?? marks[sid]?.pinned
        if(!q&&!byProject&&!isMain&&!draft&&!attention&&!row.running&&['all','recent','older'].includes(filter)&&
          !projectInRecent(row,record(p.projectKeep),includeProjects,membership?.[JSON.stringify([bot.id,sid])]))return []
        const time = millis(row.last_active_at || row.started_at)
        if (
          (filter === 'attention' && !attention) ||
          (filter === 'drafts' && !draft) ||
          (filter === 'external' && !external) ||
          (filter === 'running' && !row.running) ||
          (filter === 'unread' && !row.unread) ||
          (filter === 'pinned' && !row.pinned) ||
          (filter === 'recent' && time < week) ||
          (filter === 'older' && time >= week)
        )
          return []
        return [{ sid, row, time, isMain, draft, lost, attention, fromArchive, live: lost === undefined ? liveLine(thread, attention, row.running) : undefined }]
      })
      .sort(orderCompare ?? ((a, b) => Number(!!b.row.pinned) - Number(!!a.row.pinned) || b.time - a.time))
  }, [
    q,
    tasks, unread,
    p,
    orderCompare,
    includeProjects,membership,byProject,
    sources,extraRows,
    live.value,
    searching,
    page.previous,
    result,
    t.sid,
    t.requested,
    main,
    bot.session,
    bot.id,
    archived,
    filter, claw,
    pendingSet, localRevision,
    threads,
    cards,
    needs,
    dayStamp,
    lostWords,
  ])
  const currentRows=useMemo(()=>q||archived?sourceRows:saved.current(sourceRows),[sourceRows,q,archived,saved.current])
  const {filtered:sessions,control,count}=useSessionFilters(currentRows,busy,{projects:saved.filters})
  const {today, ordered} = useMemo(() => {
    const map = new Map<string, typeof sessions>()
    const dated = !flat && canReorder(p.sortBy) && (!p.groupBy || p.groupBy === 'date')
    for (const entry of sessions) {
      const label = flat?'':!canReorder(p.sortBy)&&(!p.groupBy||p.groupBy==='date')?'Recent':p.groupBy==='status'?statusOf(entry):p.groupBy==='project'?sectioned?sessionFolder(entry.row):'':
        p.groupBy==='bot'?bot.id:botSection({waiting:entry.attention,working:!!entry.row.running,unread:!!entry.row.unread,pinned:!!entry.row.pinned,time:entry.time},
          calendarDay,at=>day.format(at))
      let bucket = map.get(label)
      if (!bucket) { bucket = []; map.set(label, bucket) }
      bucket.push(entry)
    }
    // At work first, then what was not read yet.
    map.get('Active')?.sort((a, b) => Number(b.attention) - Number(a.attention) || Number(b.row.running) - Number(a.row.running))
    const ordered = orderedGroups(map, p)
    const place = (id: string) => (botSections as readonly string[]).indexOf(id)
    return { today: dayStamp, ordered: dated ? ordered.sort((a, b) => place(a.id) - place(b.id)) : ordered }
  }, [sessions, flat, p, bot.id, day, calendarDay, dayStamp, sectioned])
  const updated = (time: number) => date.format(time) === today ? uiText('Today') : date.format(time)
  const grouped = saved.grouping && saved.ready ? saved.groups(sessions, !q && !count && filter === 'all') : undefined
  const orderKey = (entry: { row: SessionRow }) => sessionOrderKey(bot.id, entry.row.id)
  const manual = p.sortBy === 'manual' && !q ? stringList(p.chatOrder, 5000) : undefined
  const placed = <E extends { row: SessionRow; time: number }>(rows: E[]) => manual ? manualGroup(rows, orderKey, manual) : rows
  const sections: { id: string; title?: React.ReactNode; entries: typeof sessions; action?: React.ReactNode }[] = (grouped
    ? grouped.map(group => ({ id: group.key, entries: group.entries, action: saved.action(group, grouped),
        title: <ProjectGroupTitle group={group} summary={groupSummary(group.entries, group.project?.suffix, updated)} /> }))
    : ordered.map(group => ({ ...group, title: ordered.length > 1 ? names.has(group.id) ? uiText(group.id) : group.id : undefined }))).map(group => ({ ...group, entries: placed(group.entries) }))
  const clawEntries = useMemo(
    () => sessions.map((entry) => ({
      ...entry, bot, main: entry.isMain, pinned: entry.row.pinned, waiting: entry.attention, archived: entry.fromArchive,
    })),
    [sessions, bot],
  )
  const own = useClawSections(clawEntries, sectioned && filter === 'all' && !q, p)
  const clawGroups = own.sections?.map(section => ({ ...section, entries: placed(section.entries) }))
  const clawLine = useClawLine()
  const parents = useMemo(
    () => ({
      titles: new Map(claw ? sessions.map((e) => [e.sid, e.isMain ? 'Main chat' : e.row.title || '']) : []),
      forks: claw ? forkParents() : {},
    }),
    [claw, sessions],
  )
  const eligible = sessions.filter((s) => !s.isMain && !s.row.running).map((s) => s.row)
  const clearUnread = async () => {
    mark(true)
    fail(undefined)
    try {
      await markAllRead(bot.id, eligible, cursor)
    } catch (e) {
      fail(errorText(e))
    } finally {
      mark(false)
    }
  }
  const run = async (row: SessionRow, action: SideAction) => {
    fail(undefined)
    hold(undefined)
    try {
      await changeSession(bot.id, row, action)
      return true
    } catch (e) {
      fail(errorText(e))
      if (reversibleChange(action)) hold({ row, action })
      return false
    }
  }
  const menu=useChatMenu(run)
  const reorders = !q && canReorder(p.sortBy)
  const lanes = reorders ? (clawGroups ?? sections).map(({ id, entries }) => ({ id, keys: entries.map(orderKey) })) : []
  const drag = useChatDrag(reorders, lanes, saved.grouping && !readOnly ? (chat, project) => {
    const entry = sessions.find(item => orderKey(item) === chat)
    if (!entry || entry.isMain || entry.row.running || isTaskRow(entry.row) || project === homeProject || saved.keyOf(entry) === project) return undefined
    const target = saved.projects.find(item => item.key === project)
    // A Bot can be given a project only by its folder.
    if (!target || !absoluteFolder(project) && !target.holders.some(holder => holder.profile === bot.id)) return undefined
    return () => menu.moveTo(bot, entry.fromArchive ? { ...entry.row, archived: true } : entry.row, project)
  } : undefined)
  const lane = (entries: { row: SessionRow }[]) => reorders ? { keys: entries.map(orderKey), drawn: lanes.flatMap(item => item.keys) } : []
  const refresh = () => {
    fail(undefined)
    live.reload()
    extra.reload()
    load({ query: q, previous: [], filter })
  }
  // Try again repeats a failed pin or read mark against the row as it is now.
  // Archive and delete only reload the list, so the person reviews it first.
  const retry = async () => {
    refresh()
    if (!refused) return
    const sid = storedId(refused.row)!
    try {
      const page = await window.hq.call('sessions', { profile: bot.id, query: sid })
      const fresh = page.sessions.find(row => storedId(row) === sid)
      if (mountedRef.current) await run(fresh ? { ...refused.row, ...fresh } : refused.row, refused.action)
    } catch (e) {
      fail(errorText(e))
    }
  }
  const sessionLine = ({ sid, row, time, isMain, draft, lost, attention, fromArchive, live }: (typeof sessions)[number], entries: (typeof sessions)[number][]) => {
    const title =
      row.title ||
      row.root_title ||
      short(cleanPreviewText(row.preview || row.last_reply)) ||
      'Untitled chat'
    const metadata = [
      fromArchive && 'Archived',
      attention && 'Needs you',
      draft && lost === undefined && 'Draft',
      row.unread && 'Unread',
      row.pinned && 'Pinned',
      isMain ? 'Main chat' : !row.running && sourceLabel(row.source),
      !isTaskRow(row) && sessionCount(row, claw),
      clawLine(row),
      claw && !isMain && clawFrom(row, sid, parents.titles, parents.forks),
      metrics(row,p),
      !show.includes('updated')?'':time && date.format(time) === today
        ? 'Today'
        : time
          ? date.format(time).replaceAll(' ', '\u00a0')
          : '',
    ]
      .filter(Boolean)
      .join(' · ')
    const detail = lost !== undefined ? <><NotDelivered/> · {metadata}</> : row.running && !attention && !fromArchive ? <><SessionWorking label="Running"/> · {metadata}</> : metadata
    const editing = edits.includes(keyFor(bot.id, sid))
    const visit = async () => {
      const nav = nextNavigationGeneration()
      const startKey = get().key
      const scope = gatewayScope(get().host, get().gatewayTabs?.id)
      if (!readOnly && !fromArchive && !isMain && !isTaskRow(row) && row.unread && !row.running)
        await changeSession(bot.id, row, 'read', { scope, navigation: nav }).catch(toast)
      if (
        !mountedRef.current ||
        currentNavigationGeneration() !== nav ||
        get().key !== startKey ||
        gatewayScope(get().host, get().gatewayTabs?.id) !== scope
      )
        return
      // The chosen chat is excluded from the list. Leave the rest of the Bot's chats in reach.
      if (docked) type('')
      await selectBot(bot.id, isMain ? undefined : sid, false, row)
    }
    const app = chatOriginApp(row)
    const label = groupId + '-session-' + encodeURIComponent(sid)
    return (
      <div className="session-pair" key={sid} data-drag-chat={reorders ? orderKey({ row }) : undefined}
        draggable={reorders && (entries.length > 1 || saved.grouping) || undefined}>
        <Row
          drop={fromArchive||isTaskRow(row)?undefined:fileSpring({profile:bot.id,sid:isMain?undefined:sid},visit)}
          onContextMenu={(isMain&&!sectioned)||isTaskRow(row)?undefined:e=>menu.open(e,bot,row,shortcutAction(bot,sid),fromArchive,lane(entries),undefined,isMain)}
          icon={row.pinned ? Pin : row.unread ? Mail : MessageCircle}
          detail={live?<><span className="session-preview ellipsis">{live}</span>{detail}</>:show.includes('preview')?sessionDetail(lost ? { preview: lost } : row, title, detail):detail}
          action={() => {
            if (!editing) void visit()
          }}
          right={isMain ? undefined : <></>}
        >
          <span className="ellipsis" title={title} id={label}>
            <MutedBot profile={bot.id}/><ChatColor id={resolveSessionColorKey(colorMap, bot.id, row.id, host, allowLegacyColor)}/>{app&&<PlatformMark source={app} named/>}{title}
          </span>
        </Row>
        {!isMain && !isTaskRow(row) &&
          (fromArchive ? (
            <Button
              icon={ArchiveRestore}
              plain
              label={uiText("Restore chat")}
              aria-describedby={label}
              disabled={readOnly || !online || editing || row.running || protectedChat(row)}
              onClick={() => void run(row, 'restore')}
            />
          ) : (
            <Button
              icon={Ellipsis}
              plain
              label={uiText("Session actions")}
              aria-describedby={label}
              aria-haspopup="menu"
              disabled={readOnly || editing || row.running}
              onClick={(e) => menu.open(e,bot,row,shortcutAction(bot,sid),false,lane(entries))}
            />
          ))}
      </div>
    )
  }
  const root = useRef<HTMLDivElement>(null)
  const openFirst = useOpenFirst(root, q, '.session-pair > .row', !sessions.length && (searching || stored.loading) ? 'searching' : 'done')
  return (
    <div className="library other-sessions" ref={root} {...drag}>
      <div className="library-search">
        <label className="search-field">
          <Search size={16} />
          <input
            type="search"
            data-focus={window.matchMedia('(pointer: fine)').matches ? true : undefined}
            aria-label={uiText("Search sessions")}
            placeholder={uiText("Search sessions")}
            maxLength={200}
            value={query}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); openFirst() } }}
          />
          {query && <Button label={uiText("Clear search")} icon={X} plain size={15} onClick={() => type('')} />}
        </label>
        <Button data-page-refresh label={uiText("Refresh sessions")} icon={RefreshCw} size={16} plain disabled={busy} onClick={refresh} />
      </div>
      <div className="session-filters">
        {!readOnly && !count && filter === 'unread' && !q && eligible.length ? (
          <button className="secondary" disabled={busy || !!edits.length} onClick={() => void clearUnread()}>
            {uiText("Mark all read")}
          </button>
        ) : (
          <span>{archived ? uiText("Archive") : uiText("Other sessions")}</span>
        )}
        {control}
        <Select
          label={uiText("Filter sessions")}
          value={filter}
          options={Object.entries(filters)}
          change={(value) => {
            fail(undefined)
            load({ query: q, previous: [], filter: value as Filter })
          }}
        />
      </div>
      {(result?.partial||includeArchive&&extra.value?.partial) && (
        <div className="session-index-note" role="status">
          The full index is unavailable. Showing changes saved on this {mac ? 'Mac' : 'computer'}.
        </div>
      )}
      {failure && <Feedback loading={false} error={failure} reload={() => void retry()} />}
      {showDraft && (
        <Section>
          <Row icon={MessageCircle} detail={uiText("Draft")} action={() => startDraft(bot.id)}>
            {listDraftTitle(unsent) || uiText("New chat")}
          </Row>
        </Section>
      )}
      {saved.active && <Feedback loading={saved.loading} reload={saved.reload}
        error={saved.failures.length ? uiText('Some Bots couldn’t load projects.') : undefined} />}
      {own.sections ? (
        <ClawSections sections={clawGroups!} bots={[bot]} canCreate={own.canCreate}
          render={(entry, section) => sessionLine(entry, section.entries)} />
      ) : sections.map(({id:group,entries,action,title}) => (
        <Section key={group} action={action} title={title}>
          {entries.map((entry) => sessionLine(entry, entries))}
        </Section>
      ))}
      {includeArchive&&<Feedback {...extra}/>}
      {includeArchive&&extra.value?.cursor&&<button className="earlier" onClick={()=>setArchiveLimit(n=>n+1)}>{uiText("Load more archived chats")}</button>}
      {live.error && (
        <Feedback loading={false} error={'Live sessions unavailable. ' + live.error} reload={live.reload} />
      )}
      <Feedback
        loading={busy}
        error={stored.error && 'Saved sessions unavailable. ' + stored.error}
        reload={stored.reload}
      />
      {!busy && !live.error && !stored.error && !sessions.length && !grouped?.length && !(byProject && saved.loading) && !cursor && !showDraft && (
        <div className="library-empty" role="status">
          <History size={28} data-hq-tone={placeTone('sessions')} />
          <h3>
            {q ? uiText("No matching sessions") : filter === 'all' ? uiText("No other sessions") : uiText("No chats in this view")}
          </h3>
          <p>
            {q
              ? uiText("Try a different title or session ID.")
              : filter === 'all'
                ? uiText("Choose + → New chat to start another conversation.")
                : uiText("Choose All chats to see other sessions.")}
          </p>
        </div>
      )}
      {cursor && !searching && (
        <button
          className="earlier"
          disabled={stored.loading}
          onClick={() => load({ query: q, filter, cursor, previous: [...page.previous, ...result.sessions] })}
        >
          {uiText("Load more sessions")}
        </button>
      )}
      {menu.view}{saved.view}
    </div>
  )
}
