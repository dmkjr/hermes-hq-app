import { absoluteFolder, wholeDisk } from '../shared/folderPath'
import { uiText } from '../shared/localization'
import { clawList, hasProjects, isHQ } from '../shared/availability'
import { madeUpFolder, shownFolder } from '../shared/hqProjects'
import { errorWords } from '../shared/errorWords'
import type {SessionOffer,SessionCommand} from '../shared/gatewaySessions'
import {LinkedFace} from './LinkedBots'
import {Menu,useResource,type MenuPoint} from './ui'
import {BotChatsButton,BotChatsSection,useBotChatsMode} from './BotChatsInSessions'
import {botChatRow,splitBotChats} from '../shared/botChats'
import { isTaskRow } from '../shared/taskChatIndex'
import { PageActionField } from './PageActionField'
import { MarkAllFeedback } from './MarkAllFeedback'
import { groupSummary, ProjectGroupTitle, projectTarget, useProjectGroupActions, useSessionProjects } from './SavedProjects'
import { folderKeys, homeProject, placedProjects, projectCount, projectFinder, savedProjects, type ProjectRowStatus, type SavedProject } from '../shared/sessionProjects'
import { useProjectSearch } from './projectSearch'
import { matchesInProject } from '../shared/projectMatches'
import { openProjectChats } from '../shared/openProjectChats'
import { chatWorking } from '../shared/kanbanCards'
import { threadMeta } from '../threadViews'
import { MutedBot } from './BotMute'
import { draftInList, listDraftTitle } from '../sessionMetadata'
import { useUndelivered } from '../undelivered'
import {ProjectReview} from './ProjectReview'
import {CodingNote,ProjectBotFilter,ProjectChats,ProjectStatusBar,ProjectSwitcher,isCoding,sectionLabel,useProjectPageMenu} from './ProjectPage'
import {pullLine} from './PullMark'
import {folderNote,usePullMarks,usePullReads,usePulls,recheckPulls} from '../pullRequests'
import {drawsPullMark,type PullStatus} from '../shared/pullStatus'
import {mergeTitle,pullRequestWords} from '../shared/projectRequests'
import {confirmRequest} from '../chatRequest'
import {useCodingHistory} from './CodingHistory'
import {ProjectFolder} from './ProjectFolder'
import {HomeSettings} from './ProjectOptions'
import {homeConversations} from '../shared/homeChats'
import {PlatformMark} from './PlatformMark'
import {OtherAppsPage,OtherAppsRow} from './OtherApps'
import {EmptyChats} from './EmptyChats'
import {useOpenFirst} from './openFirst'
import {chatOriginApp,inOtherApps,otherApps} from '../shared/chatSource'
import {dateSection,firstWeekday,listDay,recentSection} from '../shared/sessionDates'
import {liveLine} from '../liveLine'
import {codingHealth,failingChecks,readyToMerge} from '../shared/codingPipeline'
import {projectPage,projectSort,type ProjectFilter} from '../shared/projectPage'
import { ProjectIconButton } from './ProjectIconPicker'
import {orderedGroups,useSessionFilters,sessionFolder,sessionOrder,statusOf,details,metrics} from './SessionView'
import {useChatMenu,isLegacyColorUnambiguous,resolveSessionColorKey} from './SessionMenu'
import { ChatColor, ProjectLook } from './SessionMarks'
import { clawGrouping, clawSections, listedSource, snoozedUntil, waitsInSnoozed } from '../shared/clawSessionList'
import { clawFrom, ClawSections, useClawLine, useClawSections, useWake } from './ClawSessionSections'
import { forkParents } from '../clawParents'
import {archivedPage,projectDetailUnreads,projectPage as loadProjectPage,sessionIndex,sessionPage} from '../sessionPage'
import { useFreshWaiting } from '../liveWaiting'
import {canReorder,useChatDrag} from './chatDrag'
import {useFilteredStart} from '../filteredStart'
import {manualGroup} from '../shared/chatOrder'
import {searchRank,sessionMatchesText} from '../shared/sessionSearch'
import {emptyGuiSession,listedChatTitle,primaryChat,mergeSession,ordinaryChat,sessionOrderKey} from '../shared/sessionVisibility'
import {Fragment,memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Activity,House,GitMerge,History,Wrench,LoaderCircle,Archive,ArrowUpDown,CircleX,RotateCcw,BellOff,Ellipsis,Pin,PinOff,Check,Undo2,ChevronLeft,ChevronDown,MessageSquare,Plus,RefreshCw,Search,Star} from 'lucide-react'
import type {ProjectInfo} from '../../vendor/hermes/gateway-contract.generated'
import {record,string,keyFor,storedId,millis} from '../shared/identity'
import {cleanPreviewText} from '../hq/bot-preview'
import {short} from '../shared/messages'
import {projectWorking,projectAutoDone,projectConversations,projectInRecent,projectKey,projectListRow,savedDone,treeChats,withoutSavedDone} from '../shared/projectChats'
import {searchText} from '../shared/searchText'
import {stringList, type AdvancedPreferences} from '../shared/sync'
import type {Bot, HostInfo} from '../shared/types'
import {get,hasUnread,newChatFor,openSessionDraft,modal,openAgent,pref,selectBot,set,startDraft,toast,toggle,useHQ} from '../store'
import {hasSessionDraft,sessionListMarks,changeSession,currentNavigationGeneration,nextNavigationGeneration,type SessionRow} from '../sessionActions'
import {useSessionChanges} from '../sessionChanges'
import {currentReadEpoch,isCacheEpochValid,gatewayScope,pairKey,shallowEqualRecords,collect,fetchShared,readCached} from '../sessionReads'
import { useVisibleInterval } from '../useVisibleInterval'
import { windowHidden } from '../windowVisibility'
import { SavedCopy, savedSince } from './SavedCopy'
import {anchor,keyboardContext,Button,Feedback,highlightMatch,Row,Section,Select} from './ui'
import {Face,faceSize} from './Face'
import {shortcutAction,useAttention} from './BotChats'
import {fileSpring} from '../fileSpring'
import {
  PROJECTS_TTL_MS,
  PROJECT_SWITCH_MS,
  SESSIONS_TTL_MS,
  fetchArchivedSessions,
  fetchProjectsList,
  fetchSessionsPage,
  projectBotChoice,
  readProjectsSwr,
  projectSnapshots,
  saveProjectSnapshot,
  useDirectory,
  useProfileActivity,
  useProfileResults,
  useProjectStatus,
  writeProjectsSwr,
} from './sessionDirectory'
function Query({q,change,refresh,hint,submit}:{q:string;change:(s:string)=>void;refresh:()=>void;hint:string;submit?:()=>void}){
 return <div className="library-search"><label className="search-field">
  <Search size={16}/><input type="search" placeholder={hint} aria-label={hint} value={q} maxLength={200} onChange={e=>change(e.target.value)}
    onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&submit){e.preventDefault();submit()}}}/>
 </label><Button plain icon={RefreshCw} data-page-refresh label={uiText("Refresh list")} size={16} onClick={refresh}/></div>
}
function useSessionDates(){
 const language=useHQ(s=>s.prefs.language)
 const timezone=useHQ(s=>s.prefs.timezone)
 return useMemo(() => {
   const format = (options: Intl.DateTimeFormatOptions) =>
     new Intl.DateTimeFormat(language || undefined, {timeZone: timezone || undefined, ...options})
   return {
     day: new Intl.DateTimeFormat('sv-SE', { timeZone: timezone || undefined }),
     clock: format({timeStyle:'short'}),
     date: format({month:'short', day:'numeric'}),
   }
 }, [language, timezone])
}
function sessionPreview(row: Pick<SessionRow, 'preview' | 'last_reply'>) {
  return short(cleanPreviewText(row.last_reply) || cleanPreviewText(row.preview))
}
export function SessionWorking({label = 'Working'}: {label?: 'Running' | 'Working'}) {
  return <span className="session-working"><LoaderCircle className="spin" size={12} aria-hidden="true"/>{uiText(label)}</span>
}

export function NotDelivered() {
  return <span className="session-lost">{uiText('Not delivered')}</span>
}

export function sessionDetail(row: Pick<SessionRow, 'preview' | 'last_reply'>, title: string, metadata: React.ReactNode) {
  const preview = sessionPreview(row)
  if (!preview || preview === title) return metadata
  return <><span className="session-preview ellipsis">{preview}</span>{metadata}</>
}

// `sections` follows the combined gateway list's days, which change at 4 AM.
export function useDayKey(format: Intl.DateTimeFormat, sections = false) {
  const read = () => sections ? listDay(Date.now(), time => format.format(time)) : format.format(Date.now())
  const [day, setDay] = useState(read)
  const update = useCallback(() => setDay(read()), [format, sections])
  useVisibleInterval(update, 60_000, { runOnVisible: true, runImmediately: true })
  useEffect(() => {
    const onFocus = () => {
      if (!windowHidden()) update()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [update])
  return day
}

export const queryScope = (host?: HostInfo, tab?: string) =>
  host
    ? JSON.stringify([
        tab,
        host.gatewayId,
        host.engine,
        host.favoriteAccountDigest,
        host.account?.provider,
        host.account?.user,
      ])
    : undefined

const ownerKey = (item:SessionOffer) => JSON.stringify([item.gateway,item.bot.profile])

export function WorkspaceChats({visible,onUnread}:{visible:boolean;onUnread?:(count:number)=>void}) {
  const shared = useHQ(s=>s.gatewayTabs?.enabled)
  return shared ? <SharedChats visible={visible}/> : <AllChats workspace visible={visible} onUnread={onUnread}/>
}

// An OpenClaw gateway keeps its own list with its groups and row actions, as on the iPhone, where only Hermes gateways
// share one. Here the same menu leads to every gateway's chats and back.
function SharedChats({visible}:{visible:boolean}) {
  const own = useHQ(s=>clawList(s.host) ? s.gatewayTabs!.id : undefined)
  const gateways = useHQ(s=>s.gatewayTabs!.gateways)
  const [picked,scope] = useState<string>()
  const gateway = picked==='*' || gateways.some(g=>g.id===picked) ? picked! : own ?? '*'
  const picker = <Select label={uiText("Filter chats by gateway")} value={gateway} change={scope}
    options={[['*',uiText('All Gateways')],...gateways.map(g=>[g.id,g.name] as [string,string])]}/>
  return own!==undefined && gateway===own ? <AllChats key={own} workspace visible={visible} gateways={picker}/>
    : <MergedSessions visible={visible} selected={gateway} picker={picker}/>
}

const clawRow = (item:SessionOffer) => ({id:item.sid,session_id:item.sid,source:null,claw:item.claw}) as unknown as SessionRow
const byTime = (a:SessionOffer, b:SessionOffer) => b.time-a.time
function MergedSessions({visible,selected,picker}:{visible:boolean; selected:string; picker:React.ReactNode}) {
  const tabs = useHQ(s=>s.gatewayTabs)!
  const readOnly = useHQ(s=>s.host?.readOnly)
  const faces = useHQ(s=>s.prefs.sessionFaces!==false)
  const p = useHQ(s=>s.prefs.sessionPrefs)
  const flat = useHQ(s=>s.prefs.flatSessions)
  const shown = details(p,flat)
  const searchScope = useHQ(s=>queryScope(s.host,s.gatewayTabs?.id))
  const q = useHQ(s=>searchScope && s.directoryQuery?.gateway===searchScope ? s.directoryQuery.text : '')
  const write = (text:string)=>set({directoryQuery:{gateway:searchScope,text}})
  const timezone = useHQ(s=>s.prefs.timezone)
  const botChats = useBotChatsMode()
  const [bot,filter] = useState('*')
  const [pages,more] = useState(1)
  const [menu,show] = useState<{item:SessionOffer;at:MenuPoint}>()
  const dates = useSessionDates()
  const labels = new Map(tabs.gateways.map(g=>[g.id,g.name]))
  const sectionDay = useDayKey(dates.day, true)
  const today = useDayKey(dates.day)
  const weekStarts = useMemo(() => firstWeekday(), [])
  const result = useResource(async()=>visible ? window.hq.call('gatewaySessions',{action:'list',pages,...(botChats!=='off'&&{botChats:true})}) : undefined,
    [visible,pages,botChats!=='off',JSON.stringify(tabs.gateways),readOnly,searchScope])
  useEffect(()=>{
    if (!visible) return
    const off = window.hq.listen(event=>{
      if (event.kind==='gatewayRosterChanged') { show(undefined); result.reload() }
    })
    return ()=>{
      off()
      void window.hq.call('gatewaySessions',{action:'close'}).catch(()=>{})
    }
  },[visible,result.reload])
  const names = new Map<string,string>()
  const groups = new Map<string,SessionOffer[]>()
  const ownSection:SessionOffer[] = []
  const query = q.trim().toLocaleLowerCase()
  const root = useRef<HTMLDivElement>(null)
  const openFirst = useOpenFirst(root,query,'.directory-list .session-conversation',!groups.size&&!ownSection.length&&result.loading?'searching':'done')
  const groupNames = selected!=='*' && !query ? result.value?.claw?.[selected] : undefined
  const clawLine = useClawLine()
  const listed:SessionOffer[] = []
  // Mixed among the chats, a Bot's main chat says what it is. Under its own heading the Bot's name is enough.
  const titleOf = (item:SessionOffer) => item.main && botChats==='mixed' ? item.bot.name+' · '+uiText('Bot chat') : item.title
  for (const item of result.value?.rows ?? []) {
    if (selected!=='*' && item.gateway!==selected) continue
    const name = item.bot.name+' · '+labels.get(item.gateway)
    names.set(ownerKey(item),name)
    if (bot!=='*' && bot!==ownerKey(item)) continue
    const preview = cleanPreviewText(item.preview)
    if (item.main && botChats==='off') continue
    if (query && ![titleOf(item),preview,name,item.bot.profile].some(text=>text.toLocaleLowerCase().includes(query))) continue
    if (item.main && botChats==='section') { ownSection.push(item); continue }
    listed.push(item)
    const group = item.running ? 'Active' : item.pinned ? 'Pinned' : dateSection(item.time, sectionDay, at => dates.day.format(at), weekStarts)
    const rows = groups.get(group) ?? []
    rows.push(item)
    groups.set(group,rows)
  }
  useEffect(()=>{
    if (result.value && !names.has(bot)) filter('*')
  },[result.value,bot,selected])
  // One OpenClaw gateway reads as its own list does: its groups, then chats by kind.
  const wakes = useWake(groupNames ? listed.map(clawRow) : [])
  const sections = useMemo(()=>{
    if (!groupNames) return
    const days = new Intl.DateTimeFormat('sv-SE',{timeZone:timezone||undefined})
    return clawSections([...listed].sort(byTime).map(item=>({item,row:clawRow(item),time:item.time,pinned:item.pinned,waiting:item.waiting,
      bot:{id:ownerKey(item),name:item.bot.name}})),
      {grouping:flat ? 'flat' : clawGrouping(p.openClawGrouping),groups:groupNames,day:time=>days.format(time)})
  },[groupNames,result.value,bot,flat,p.openClawGrouping,timezone,wakes])
  const line = (item:SessionOffer) => <button key={JSON.stringify([ownerKey(item),item.sid])} className="session-conversation" data-unread={item.unread||undefined}
    onKeyDown={keyboardContext} onClick={()=>run(item,'open')} onContextMenu={e=>{
      e.preventDefault()
      show({item,at:{x:e.clientX,y:e.clientY,trigger:e.currentTarget}})
    }}>
    {faces && <LinkedFace bot={item.bot} size={faceSize.inline}/>}
    <span className="session-copy">
      <span className="session-subject ellipsis">{item.running && <SessionWorking/>}{highlightMatch(titleOf(item),q)}</span>
      {!!item.time && shown.includes('updated') && <time>{(dates.day.format(item.time)===today ? dates.clock : dates.date).format(item.time)}</time>}
      <SessionSubtitle title={titleOf(item)} detail={[item.main ? labels.get(item.gateway) : names.get(ownerKey(item)),item.unread && uiText('Unread'),item.claw && clawLine(clawRow(item))].filter(Boolean).join(' · ')}
        fallback={shown.includes('preview') || q ? short(cleanPreviewText(item.preview)) : ''} word={q}/>
    </span>
  </button>
  function run(item:SessionOffer, action:'open'|SessionCommand) {
    void window.hq.call('gatewaySessions',{action,ticket:item.ticket}).catch(error=>{toast(error);result.reload()})
  }
  return <div className="library other-sessions" ref={root}>
    <div className="sessions-tools">
      <Query q={q} change={write} submit={openFirst} refresh={result.reload} hint={uiText("Search all chats")}/>
      <div className="session-filters">
        {picker}
        <Select label={uiText("Filter chats by Bot")} value={bot} change={filter}
          options={[['*',uiText("All Bots")],...names.entries()]}/>
        <BotChatsButton/>
      </div>
    </div>
    <div className="directory-list">
      <Feedback {...result}/>
      {!!result.value?.unavailable.length && <p className="session-index-note" role="status">
        Open and connect {result.value.unavailable.map(id=>labels.get(id)).join(', ')} to include their chats.
      </p>}
      {sections ? <ClawSections sections={sections} bots={[]} canCreate={false} render={({item})=>line(item)}/> : ['Active','Pinned','Bot chats',...[...groups.keys()].filter(name=>name!=='Active'&&name!=='Pinned')].map(group=>{
        if (group==='Bot chats') return !!ownSection.length && <BotChatsSection key={group} count={ownSection.length} unread={ownSection.some(item=>item.unread)} held={!!query}>
          {ownSection.map(line)}
        </BotChatsSection>
        const rows = groups.get(group)
        return rows && <Section key={group} title={uiText(group)} action={<small>{rows.length}</small>}>
          {rows.map(line)}
        </Section>
      })}
      {result.value && !groups.size && !ownSection.length && <p className="session-index-note">{uiText("No matching chats.")}</p>}
      {result.value?.partial && pages<50 && <button className="secondary" onClick={()=>more(p=>p+1)}>{uiText("Load older chats")}</button>}
    </div>
    {menu && <Menu at={menu.at} close={()=>show(undefined)} items={[
      {label:uiText("Open chat"),action:()=>run(menu.item,'open')},
      ...(menu.item.writable && !readOnly ? [
        {label:menu.item.pinned?uiText("Unpin chat"):uiText("Pin chat"),action:()=>run(menu.item,menu.item.pinned?'unpin':'pin')},
        {label:uiText("Rename chat"),action:()=>run(menu.item,'rename')},
        {label:uiText("Archive chat"),action:()=>run(menu.item,'archive')},
        ...(menu.item.deletable?[{label:uiText("Delete chat"),danger:true,action:()=>run(menu.item,'delete')}]:[]),
      ]:[]),
    ]}/>}
    <PageActionField page="sessions" query={q} search={write} submit={openFirst} hasSearch/>
  </div>
}

// `wide` widens a project's own search to every chat. The project keeps the
// search field, and saved list filters do not hide a match.
export function AllChats({workspace = false, visible = true, wide, enter = 0, onUnread, gateways}: {gateways?: React.ReactNode; workspace?: boolean; visible?: boolean; wide?: string; enter?: number; onUnread?: (count: number) => void} = {}){
 const selected=useHQ(s=>workspace&&!s.noChat?s.key:undefined)
 const menu=useChatMenu(undefined,workspace)
 const roster=useDirectory()
 const {owner}=roster
 const [chosenBot,pickBot]=useState('*')
 const [everywhere,widen]=useState(false)
 const totalBots=useHQ(s=>s.bots.length)
 const [localQuery,writeLocal]=useState('')
 const host=useHQ(s=>s.host)
 const mac=host?.platform==='darwin'
 const saved=useHQ(s=>{
   if(!workspace||!s.directoryQuery?.gateway)return undefined
   const current=queryScope(s.host,s.gatewayTabs?.id)
   return current!==undefined&&s.directoryQuery.gateway===current?s.directoryQuery.text:undefined
 })
 const q=wide??(workspace?saved??'':localQuery)
 const text=q.trim()
 const root=useRef<HTMLDivElement>(null)
 const claw=host?.engine==='openclaw'
 // HQ's own Bots answer in OpenClaw's language, but their list is arranged like the Hermes one.
 const sectioned=clawList(host)
 const write=(next:string)=>workspace?set({directoryQuery:{gateway:queryScope(get().host,get().gatewayTabs?.id),text:next}}):writeLocal(next)
 const [search,find]=useState(q.trim())
 const [chosenFilter,choose]=useState('all')
 // Search every chat without losing the filters. They return with the scope.
 const ignore=wide!==undefined||(everywhere&&!!text)
 const picked=roster.bots.find(bot=>bot.id===chosenBot)
 const only=ignore?undefined:picked
 const filter=ignore?'all':chosenFilter
 const bots=useMemo(()=>only?[only]:roster.bots,[only,roster.bots])
 const profiles=useMemo(()=>bots.map(bot=>bot.id),[bots])
 const signature=useMemo(()=>JSON.stringify([owner,profiles]),[owner,profiles])
 const [limit,more]=useState(1)
 const {version,pending,localRevision}=useSessionChanges()
 const needs=useAttention(undefined,visible)
 const savedBotChats=useBotChatsMode()
 // OpenClaw already lists its main chats, and the inspector's own list always has.
 const botChats=workspace&&!sectioned?savedBotChats:'off'
 useFreshWaiting(visible)
 const saveds=useSessionProjects<AllChatEntry>(bots,{visible,workspace,picked:only?.id})
 const byProject=saveds.active&&!ignore
 const tasks=useHQ(s=>s.taskChats)
 const sideUnread=useHQ(s=>s.sideUnread)
 const threads=useHQ(threadMeta)
 const cards=useHQ(s=>s.chatCards)
 const p=useHQ(s=>s.prefs.sessionPrefs)
 const sources=useHQ(s=>s.prefs.sessionSources)
 const flatSessions=useHQ(s=>s.prefs.flatSessions)
 const sessionFaces=useHQ(s=>s.prefs.sessionFaces!==false)
 // Updated and Created keep the dated sections. The iPhone always saves one of them, so a saved sort is not a choice against them.
 const byDate=!p.sortBy||p.sortBy==='updated'||p.sortBy==='created'
 // Only a list ranked by tokens or cost is one run. An order chosen by hand still puts what waits, works or is pinned first.
 const lifts=byDate||workspace&&!flatSessions&&canReorder(p.sortBy)&&(!p.groupBy||p.groupBy==='date')
 const projectsInRecent=useHQ(s=>s.prefs.projectsInRecent!==false)
 const projectMembership=useHQ(s=>s.prefs.projectMembership)
 const unreadList=useHQ(s=>s.prefs.unread)
 const seen=useHQ(s=>s.prefs.seen)
 const readOnly=useHQ(s=>s.host?.readOnly)
 const submit=()=>{if(text!==search){find(text);more(1)}}
 useEffect(()=>{
   if(text===search)return
   const timer=setTimeout(submit,180)
   return ()=>clearTimeout(timer)
 },[text,search])
 // Local filters share a page. Refetching it would replace the available folder
 // choices with draft-only rows while a keyboard user opens the next submenu.
 const scope=filter==='pinned'||filter==='unread'||filter==='archived'?filter:'stored'
 const includeRuns=filter==='all'&&!!sources?.runs
 const includeArchive=filter==='all'&&!!sources?.archive
 // The directory filters local titles as the user types. Keep a focused
 // match mounted when the debounced request catches up. OpenClaw returns
 // query-specific snippets in the list itself.
 const queryKey=search
 const listScope=useMemo(
   ()=>[signature,scope,includeArchive,includeRuns,...(!workspace||claw?[queryKey]:[])],
   [signature,scope,includeArchive,includeRuns,workspace,claw,queryKey],
 )
 const activity=useProfileActivity(profiles,signature,visible)
 const loadChats=useCallback(async (profile:string,signal:AbortSignal,force:boolean)=>{
  const rows:SessionRow[]=[]
  let cursor:string|undefined
  let partial=false
  let savedAt:number|undefined
  // Keep successful pages even if another session source fails.
  const unavailable:string[]=[]
  const archivedIds=new Set<string>()

  const readStored=async()=>{
    try{
      if(scope==='stored'&&!search){
        const first=await fetchSessionsPage(owner,profile,'stored',{includeRuns,force,signal})
        rows.push(...first.sessions)
        savedAt=first.savedAt
        cursor=first.next_cursor||undefined
        let pages=1
        while(cursor&&pages<limit){
          const reply=await sessionIndex({profile,scope,cursor},includeRuns,signal)
          if(reply.partial)partial=true
          rows.push(...reply.sessions)
          if(cursor===reply.next_cursor)throw Error('The session list changed.')
          cursor=reply.next_cursor||undefined
          pages++
        }
      }else{
        let pages=0
        do{
          const reply=await sessionIndex({profile,scope,query:search||undefined,cursor},includeRuns,signal)
          if(reply.partial)partial=true
          rows.push(...reply.sessions)
          if(cursor&&cursor===reply.next_cursor)throw Error('The session list changed.')
          cursor=reply.next_cursor||undefined
        }while(cursor&&++pages<limit)
      }
    }catch{
      unavailable.push(cursor?'Older chats':'Saved chats')
      cursor=undefined
    }
  }
  let live=true
  const readLive=scope==='stored'
    ? fetchSessionsPage(owner,profile,'live',{force,signal}).then(
        live=>live.sessions,
        ()=>{live=false;return [] as SessionRow[]},
      )
    : Promise.resolve([] as SessionRow[])
  const [,liveRows]=await Promise.all([readStored(),readLive])
  signal.throwIfAborted()
  // A saved copy says so itself. It never claims to know what runs now.
  if(!live&&!savedAt)unavailable.push('Live chats')
  rows.push(...liveRows)
  return {rows,cursor,archivedIds,partial,unavailable,savedAt}
 },[owner,scope,search,includeRuns,limit])
 const loadAllArchived=useCallback(async (profile:string,signal:AbortSignal)=>{
  const collected:SessionRow[]=[]
  let archiveCursor:string|undefined
  let partial=false
  let failed=false
  try{
    for(let i=0;i<limit;i++){
      const page=await archivedPage(profile,search,archiveCursor,includeRuns,signal)
      if(page.partial)partial=true
      collected.push(...page.sessions)
      archiveCursor=page.next_cursor||undefined
      if(!archiveCursor)break
    }
  }catch{
    failed=true
    archiveCursor=undefined
  }
  return {rows:collected,cursor:archiveCursor,partial,failed}
 },[search,includeRuns,limit])
 const retainKey=JSON.stringify([signature,scope,includeArchive,includeRuns])
 const list=useProfileResults(
   profiles,
   loadChats,
   listScope,
   [search,limit,version],
   visible&&text===search,
   {
     id:'allchats:'+scope+':'+Number(includeRuns)+':'+queryKey,
     domain:'sessions',
     ttlMs:SESSIONS_TTL_MS,
     dirty:activity,
     retainKey,
     deferActivity:true,
   },
 )
 const archivedList=useProfileResults(
   profiles,
   loadAllArchived,
   [signature,scope,includeRuns,...(!workspace||claw?[queryKey]:[])],
   [search,limit,version],
   visible&&includeArchive&&text===search,
   {
     id:'allchats.archived:'+scope+':'+Number(includeRuns)+':'+queryKey,
     domain:'sessions',
     ttlMs:SESSIONS_TTL_MS,
     dirty:activity,
     deferActivity:true,
   },
 )
 // Only loading older chats holds its button. A background refresh leaves it alone.
 const loadedLimit=useRef(limit)
 useEffect(()=>{if(!list.pending)loadedLimit.current=limit},[list.pending,limit])
 const allowLegacyColor=isLegacyColorUnambiguous(host,totalBots)
 const mountedRef=useRef(true)
 useEffect(()=>{
   mountedRef.current=true
   return ()=>{mountedRef.current=false}
 },[])
 // Keep local matches usable while a Bot is still searching message text.
 // OpenClaw includes snippets in its own sessions request.
 const term=!claw&&text===search?search:''
 // Native All Chats search can surface archived results, which open for
 // reading. Respect an explicit choice to exclude that source.
 const includeArchived=filter==='all'&&sources?.archive!==false
 const fullText=useProfileResults(profiles,
   profile=>window.hq.call('searchMessages',{profile,query:term,scope,includeArchived}),
   [signature,term,scope,includeArchived],[version],visible&&!!term,
   {id:'allchats.search:'+scope+':'+Number(includeArchived)+':'+term,domain:'search',ttlMs:SESSIONS_TTL_MS,dirty:activity,deferActivity:true})
 const hits=fullText.value
 const rawResults=list.value?.results
 const archivedResults=archivedList.value?.results
 const results=useMemo(()=>{
   if(!rawResults&&!(includeArchive&&archivedResults))return rawResults
   if(!includeArchive||!archivedResults?.size)return rawResults
   const merged=new Map(rawResults??[])
   for(const [profile,arch] of archivedResults){
     const base=merged.get(profile)
     if(!base)continue
     const rows=[...base.rows]
     const archivedIds=new Set(base.archivedIds)
     const present=new Set(rows.map(storedId))
     for(const row of arch.rows){
       const id=storedId(row)
       if(id&&!present.has(id)){archivedIds.add(id);rows.push(row)}
     }
     const unavailable=arch.failed&&!base.unavailable.includes('Archived chats')?[...base.unavailable,'Archived chats']:base.unavailable
     merged.set(profile,{...base,rows,archivedIds,cursor:base.cursor||arch.cursor,partial:base.partial||arch.partial,unavailable})
   }
   return merged
 },[rawResults,archivedResults,includeArchive])
 const warnings=useMemo(()=>{
   const map=new Map<string,string[]>()
   for(const [profile,result] of results??[]){
     for(const source of result.unavailable){
       if(!map.has(source))map.set(source,[])
       map.get(source)!.push('@'+profile)
     }
   }
   return map
 },[results])
 const show=useMemo(()=>details(p,flatSessions),[p,flatSessions])
 const pendingSet=useMemo(()=>new Set(pending.map(item=>pairKey(item.profile,item.sid))),[pending])
 const lostWords=useUndelivered(visible,threads,version)
 const dates = useSessionDates()
 const dayStamp = useDayKey(dates.day)
 const colorMap = useMemo(() => record(p.colors), [p.colors])
 const {rows:sourceRows,waits}=useMemo(()=>{
  const compare=sessionOrder(p)
  const keepMap=record(p.projectKeep)
  const now=Date.now()
  const threadsByProfile=new Map<string,[string,typeof threads[string]][]>()
  if(filter!=='archived'){
    for(const entry of Object.entries(threads)){
      const prof=entry[1].profile
      let arr=threadsByProfile.get(prof)
      if(!arr){arr=[];threadsByProfile.set(prof,arr)}
      arr.push(entry)
    }
  }
  const hasPrefUnread={unread:unreadList,seen}
  const waits=new Map<string,number>()
  const rows=bots.flatMap((bot):AllChatEntry[]=>{
   const counted=new Set<string>()
   const profile=bot.id,marks=sessionListMarks(profile)
   const rows=new Map<string,SessionRow>()
   const profileResult=results?.get(profile)
   for(const row of profileResult?.rows??[]){
     const sid=storedId(row)
     if(sid&&!pendingSet.has(pairKey(profile,sid)))rows.set(sid,mergeSession(rows.get(sid),row))
   }
   const archivedIds=new Set(profileResult?.archivedIds)
   const profileRetained=list.retainedProfiles.has(profile)
   const suppressProfileSnippet=!!(claw&&(text!==search||profileRetained))
   const excerpts=new Map<string,{excerpt:string; rank:number}>()
   if(!profileRetained && term===text)
     hits?.results.get(profile)?.matches.forEach(({row,excerpt,archived},index)=>{
       const sid=storedId(row)
       if(!sid||pendingSet.has(pairKey(profile,sid)))return
       if(archived&&filter!=='archived'){
         if(rows.has(sid)&&!archivedIds.has(sid))return
         archivedIds.add(sid)
       }
       if(!rows.has(sid))rows.set(sid,row)
       if(excerpt)excerpts.set(sid,{excerpt,rank:searchRank(term,excerpt,index)})
     })
   const mainThreadSid=threads[keyFor(profile)]?.sid
   if(filter!=='archived'){
    for(const task of tasks.get(profile)??[]){
     if(task.id!==bot.session&&task.id!==mainThreadSid&&!pendingSet.has(pairKey(profile,task.id)))rows.set(task.id,task)
    }
    for(const [key,t] of threadsByProfile.get(profile)??[]){
     if(t.branch||t.archived||t.readonly||t.error&&!t.rows.some(m=>m.delivery))continue
     const sid=t.sid??(key===keyFor(profile)?bot.session:key.endsWith('::draft-new')?'draft-new':undefined)
     if(!sid||rows.has(sid)||pendingSet.has(pairKey(profile,sid)))continue
     if(!t.running&&!chatWorking(cards,t)&&!t.prompts.length&&!draftInList(key,t)&&!needs.has(key))continue
     rows.set(sid,{id:sid,session_id:sid,title:(sid==='draft-new'&&listDraftTitle(key))||t.title||'New chat',started_at:t.rows.at(-1)?.time??0,source:t.source||marks[sid]?.source||'gui',message_count:t.rows.length,running:t.running})
    }
    const key=keyFor(profile,'draft-new')
    if(draftInList(key,threads[key])&&!rows.has('draft-new'))rows.set('draft-new',{id:'draft-new',session_id:'draft-new',title:listDraftTitle(key)||'New chat',started_at:null,source:'gui',message_count:0,running:false})
   }
   const botUnread=hasUnread(bot,hasPrefUnread as never)
   let mainRow:SessionRow|undefined,mainHit:{excerpt:string;rank:number}|undefined
   const listed=[...rows].flatMap(([sid,row]):AllChatEntry[]=>{
    const localSource=threads[keyFor(profile,sid)]?.source||marks[sid]?.source
    const origin=ordinaryChat({id:sid,source:localSource})?row:{id:sid,source:localSource}
    if(filter==='all'?!listedSource(origin,sources,!!claw&&!text):!ordinaryChat(origin))return []
    const archived=filter==='archived'||archivedIds.has(sid)
    const main=primaryChat(row,bot.session,mainThreadSid)
    // Native Sessions excludes Hermes Bot Chats. The Bot row and chat drawer
    // remain their home; OpenClaw's primary sessions are ordinary listed chats.
    // The Bot chats setting lists them below, from the roster.
    if(workspace&&!sectioned&&main){mainRow=row;mainHit??=excerpts.get(sid);return []}
    const key=keyFor(profile,main?undefined:sid),t=threads[key]
    const snippetTitle=suppressProfileSnippet && ((row as {snippetTitle?:boolean}).snippetTitle || (!!row.title && !!row.preview && row.title===row.preview))
    const cleanTitle=snippetTitle?undefined:row.title
    const name=main?'Main chat':listedChatTitle(row,t?.title,snippetTitle)
    const unread=main?botUnread:!!(sideUnread.get(profile)?.has(sid)||t?.unread||(row.unread??marks[sid]?.unread))
    const pinned=row.pinned??marks[sid]?.pinned
    const waiting=needs.has(key)
    const busy=row.running||!!t?.running||chatWorking(cards,t,sid,row.id,row.session_id)
    const lost=lostWords(profile,sid,t)
    const draft=lost!==undefined||draftInList(key,t)
    if(!sectioned&&!main&&!archived&&emptyGuiSession(row,!!(busy||waiting||draft||unread||pinned||t?.prompts.length||t?.rows.length)))return []
    if((waiting||unread)&&!archived&&(pinned||!inOtherApps(row))&&ordinaryChat(origin)&&(waiting||!waitsInSnoozed(row,'unread','')))counted.add(key)
    // Asking for projects means their chats, even when Recent leaves them out.
    if(!search&&!byProject&&!main&&!waiting&&!draft&&!busy&&['all','week','older'].includes(filter)&&
       !projectInRecent(row,keepMap,projectsInRecent,projectMembership?.[JSON.stringify([profile,sid])]))return []
    if(!main&&waitsInSnoozed(row,filter,text))return []
    const time=millis(row.last_active_at||row.started_at)
    const age=now-time
    const hit=suppressProfileSnippet?undefined:excerpts.get(sid)
    const matchRow:SessionRow=suppressProfileSnippet?{...row,title:cleanTitle??'',preview:null,last_reply:null}:row
    const local=!text||sessionMatchesText(matchRow,text,bot.name)||searchText(name).includes(searchText(text))
    if(!local&&!hit)return []
    if(filter==='attention'&&!waiting||filter==='running'&&!busy||filter==='unread'&&!unread||filter==='pinned'&&!pinned||
      filter==='drafts'&&!draft||filter==='week'&&age>7*86400000||filter==='older'&&age<=7*86400000)return []
    return [{name,bot,sid,row,key,main,time,live:lost===undefined?liveLine(t,waiting,busy):undefined,app:chatOriginApp(row),pinned,unread,waiting,busy,draft,lost,archived,
      excerpt:hit?.excerpt,rank:local?-1:hit!.rank,suppressSnippet:suppressProfileSnippet}]
   })
   if(botChats!=='off'&&filter!=='archived'){
    // From the roster, so a chat with no messages, or older than the pages read so far, is there too. The Bots
    // tab counts its unread and waiting chats, so none of this adds to the count on the Chats tab.
    const key=keyFor(profile),t=threads[key],sid=bot.session||mainThreadSid||'bot-chat'
    const waiting=needs.has(key),busy=!!mainRow?.running||!!t?.running||chatWorking(cards,t)
    const lost=lostWords(profile,sid,t),draft=lost!==undefined||draftInList(key,t)
    const time=bot.lastActive||0,age=now-time
    const name=botChats==='mixed'?bot.name+' · '+uiText('Bot chat'):bot.name
    const local=!text||[name,bot.name+' '+uiText('Bot chat'),profile,cleanPreviewText(bot.preview)].some(words=>searchText(words).includes(searchText(text)))
    const shown=(local||!!mainHit)&&!(filter==='attention'&&!waiting||filter==='running'&&!busy||filter==='unread'&&!botUnread||
      filter==='pinned'||filter==='drafts'&&!draft||filter==='week'&&age>7*86400000||filter==='older'&&age<=7*86400000)
    if(shown)listed.push({name,bot,sid,row:botChatRow(sid,busy),key,main:true,botChat:true,time,live:lost===undefined?liveLine(t,waiting,busy):undefined,app:undefined,
      pinned:false,unread:botUnread,waiting,busy,draft,lost,archived:false,excerpt:mainHit?.excerpt,rank:local?-1:mainHit!.rank,suppressSnippet:false})
   }
   // The Unread view leaves out a chat that was read but still waits.
   if(scope==='unread')for(const key of needs)if(key.startsWith(profile+'::')&&key!==keyFor(profile))counted.add(key)
   waits.set(profile,counted.size)
   return listed
  }).sort((a,b)=>a.rank-b.rank||(!lifts?compare(a,b):Number(b.waiting)-Number(a.waiting)||Number(b.busy)-Number(a.busy)||Number(!!b.pinned)-Number(!!a.pinned)||compare(a,b)))
  return {rows,waits}
 },[bots,results,pendingSet,hits,term,list.retainedProfiles,claw,sectioned,filter,threads,tasks,sideUnread,cards,needs,sources,search,text,p,projectsInRecent,projectMembership,unreadList,seen,localRevision,dayStamp,workspace,byProject,lifts,lostWords,botChats])
 const currentRows=useMemo(()=>text||ignore||chosenFilter==='archived'?sourceRows:saveds.current(sourceRows),[sourceRows,text,ignore,chosenFilter,saveds.current])
 const {filtered:entries,control,count}=useSessionFilters(currentRows,list.loading,{projects:saveds.filters,bots,ignore,botChats:workspace})
 const narrowed=!!picked||count>0||chosenFilter!=='all'
 useEffect(()=>widen(false),[chosenBot,chosenFilter,!text])
 // The tab counts each Bot’s whole list. A search or another view shows only part of it, so the last count stays.
 const tally=useRef<{owner:string;counts:Map<string,number>}>(undefined)
 const whole=visible&&!text&&!search&&scope!=='pinned'&&scope!=='archived'&&!!results
 useEffect(()=>{
   if(!whole||!onUnread)return
   if(tally.current?.owner!==owner)tally.current={owner,counts:new Map()}
   const {counts}=tally.current
   for(const [profile,count] of waits)if(results?.has(profile))counts.set(profile,count)
   onUnread(roster.bots.reduce((sum,bot)=>sum+(counts.get(bot.id)??0),0))
 },[whole,waits,onUnread,owner,results,roster.bots])
 const today=dayStamp
 // Chats from other apps share one row, and a page of their own.
 const gathers=workspace&&!sectioned&&filter==='all'&&!text&&!saveds.filters?.chosen.length
 const {chats:sideEntries,botChats:botEntries}=useMemo(()=>splitBotChats(entries,botChats),[entries,botChats])
 // HQ's own Bots can put a chat to sleep. It waits in a fold at the foot of the list, as on iPhone.
 const folds=!!claw&&!sectioned&&filter==='all'&&!text
 const wakes=useWake(folds?sideEntries.map(c=>c.row):[])
 const {awake,asleep}=useMemo(()=>{
   if(!folds)return {awake:sideEntries,asleep:[]}
   const asleep=sideEntries.filter(c=>!c.waiting&&!c.archived&&!!snoozedUntil(c.row))
   return {awake:asleep.length?sideEntries.filter(c=>!asleep.includes(c)):sideEntries,asleep}
 },[folds,sideEntries,wakes])
 const {rest,apps}=useMemo(()=>gathers?otherApps(awake):{rest:awake,apps:undefined},[gathers,awake])
 const [inApps,showApps]=useState(false)
 const appsOpen=inApps&&gathers
 const leaveApps=useCallback(()=>{
   showApps(false)
   requestAnimationFrame(()=>root.current?.querySelector<HTMLElement>('.other-apps-row')?.focus())
 },[])
 const ordered=useMemo(()=>{
   const dateGroup = (time: number) => recentSection(time, dayStamp, at => dates.day.format(at))
   const groups = new Map<string, typeof entries>()
   for (const chat of rest) {
     const group = flatSessions || (!lifts && (!p.groupBy || p.groupBy === 'date')) ? ''
       : p.groupBy === 'bot' ? chat.bot.id
       : p.groupBy === 'project' ? sectioned ? sessionFolder(chat.row) : ''
       : p.groupBy === 'status' ? statusOf(chat)
       : !workspace ? ''
       : filter === 'archived' ? 'Archived'
       : chat.waiting ? 'Needs you'
       : chat.busy ? 'Working'
       : chat.pinned ? 'Pinned'
       : !byDate ? 'Recent'
       : dateGroup(p.sortBy === 'created' ? millis(chat.row.started_at) || chat.time : chat.time)
     let bucket=groups.get(group)
     if(!bucket){bucket=[];groups.set(group,bucket)}
     bucket.push(chat)
   }
   return orderedGroups(groups,p)
 },[rest,flatSessions,p,workspace,filter,dates,dayStamp,sectioned])
 const updated=(time:number)=>(dates.day.format(time)===today?dates.clock:dates.date).format(time)
 const grouped=saveds.grouping&&saveds.ready?saveds.groups(rest,!text&&!count&&chosenFilter==='all'):undefined
 // An order chosen by hand holds inside each group. Search keeps its best matches first.
 const placedByHand=useMemo(()=>{
   if(p.sortBy!=='manual'||text)return (chats:AllChatEntry[])=>chats
   const order=stringList(p.chatOrder,5000),placed=new WeakMap<AllChatEntry[],AllChatEntry[]>()
   return (chats:AllChatEntry[])=>{
     if(!placed.has(chats))placed.set(chats,manualGroup(chats,orderKey,order))
     return placed.get(chats)!
   }
 },[p.sortBy,p.chatOrder,text])
 const sections:{id:string;title:React.ReactNode;entries:AllChatEntry[];action?:React.ReactNode}[]=(grouped
   ? grouped.map(group=>({id:group.key,entries:group.entries,action:saveds.action(group,grouped),
       title:<ProjectGroupTitle group={group} summary={groupSummary(group.entries,group.project?.suffix,updated)}/>}))
   : ordered.map(group=>({...group,title:group.id&&p.groupBy==='bot'?group.entries[0].bot.name:p.groupBy==='project'?group.id:uiText(group.id)}))).map(group=>({...group,entries:placedByHand(group.entries)}))
 // OpenClaw keeps its own sections for the whole list. A search or a filter stays one plain list.
 const own=useClawSections(entries,sectioned&&visible&&filter==='all'&&!text,p,activity.revision)
 // A match already on screen opens at once. An empty list waits for the Bots’ answers.
 const openFirst=useOpenFirst(root,text,'.directory-list .session-conversation, .directory-list .section .row',
   entries.length?'done':text!==search||list.pending||fullText.pending?'searching':'done')
 const enterSearch=()=>{submit();openFirst()}
 const entered=useRef(enter)
 useEffect(()=>{if(entered.current!==enter){entered.current=enter;enterSearch()}},[enter])
 // A list narrowed to one project starts its new chats there, as on iPhone.
 const filteredProject=saveds.filters?.chosen.length===1?saveds.projects.find(project=>project.key===saveds.filters!.chosen[0]):undefined
 const startHere=(profile?:string)=>{if(!filteredProject)return false;saveds.startChat(filteredProject,profile??picked?.id);return true}
 useFilteredStart(workspace&&visible&&wide===undefined&&!readOnly&&!!filteredProject,startHere)
 const compose=readOnly?undefined:()=>startHere()?undefined:only?startDraft(only.id,'',undefined,workspace):workspace?openSessionDraft():newChatFor(get().active)
 const hasMore=!!results&&[...results.values()].some(p=>p.cursor)
 const showUpdated=show.includes('updated')
 const showPreview=show.includes('preview')
 const selectedThread=selected?threads[selected]:undefined
 const openMenu=menu.open
 // Every chat read so far can name a parent, also one the current filter hides.
 const parents=useMemo(()=>{
   if(!claw)return
   const titles=new Map<string,string>()
   for(const bot of bots)for(const row of results?.get(bot.id)?.rows??[]){
     const sid=storedId(row)
     if(sid)titles.set(sid,primaryChat(row,bot.session)?'Main chat':row.title||'')
   }
   return {titles,forks:forkParents()}
 },[claw,bots,results])
 const clawGroups=own.sections?.map(section=>({...section,entries:placedByHand(section.entries)}))
 const reorders=!text&&canReorder(p.sortBy)&&!appsOpen
 const lanes=reorders?(clawGroups??sections).map(({id,entries})=>({id,keys:entries.filter(movable).map(orderKey)})):[]
 const drag=useChatDrag(reorders,lanes,saveds.grouping&&!readOnly?(chat,project)=>{
   const entry=entries.find(item=>orderKey(item)===chat)
   if(!entry||entry.main||entry.busy||isTaskRow(entry.row)||project===homeProject||saveds.keyOf(entry)===project)return undefined
   const target=saveds.projects.find(item=>item.key===project)
   // A Bot can be given a project only by its folder.
   if(!target||!absoluteFolder(project)&&!target.holders.some(holder=>holder.profile===entry.bot.id))return undefined
   return ()=>menu.moveTo(entry.bot,entry.archived?{...entry.row,archived:true}:entry.row,project)
 }:undefined)
 const drawn=useRef<string[]>([])
 drawn.current=lanes.flatMap(lane=>lane.keys)
 const chatRow=(c:AllChatEntry,group:string,chats:AllChatEntry[])=>{
   const active=!!selected && (selected===c.key || (selectedThread?.profile===c.bot.id && selectedThread?.sid===c.sid))
   return <AllChatRow key={c.key} c={c} from={parents&&!c.main?clawFrom(c.row,c.sid,parents.titles,parents.forks):''} group={group} workspace={workspace} active={active}
     readOnly={readOnly} host={host} colorMap={colorMap} allowLegacyColor={allowLegacyColor} sessionFaces={sessionFaces} showUpdated={showUpdated} showPreview={showPreview&&!c.suppressSnippet}
     p={p} text={text} dates={dates} today={today} openMenu={openMenu} chats={chats} drawn={drawn} reorders={reorders} drags={reorders&&!c.botChat&&(chats.length>1||saveds.grouping)} mountedRef={mountedRef}/>
 }
 const section=({id:group,entries:chats,action,title}:typeof sections[number])=><Section key={group} action={action} title={title}>{chats.map(c=>chatRow(c,group,chats))}</Section>
 // Under what needs attention, runs or is pinned. After the projects when they come first.
 const lead=grouped?sections.length:!flatSessions&&lifts&&(!p.groupBy||p.groupBy==='date')?sections.filter(s=>['Needs you','Working','Pinned'].includes(s.id)).length:0
 // Below Pinned. A list grouped another way has no Pinned, so there it comes first.
 const botsAt=grouped?0:lead
 const botSection=!!botEntries.length&&<BotChatsSection count={botEntries.length} unread={botEntries.some(c=>c.unread)} held={!!text}>
  {botEntries.map(c=>chatRow(c,'Bot chats',botEntries))}
 </BotChatsSection>
 return <div className="library other-sessions" ref={root}>
  {menu.view}{saveds.view}
  {wide===undefined&&<div className={workspace ? 'sessions-tools' : undefined}>
   <Query q={q} change={write} submit={enterSearch} refresh={()=>{list.reload();if(includeArchive)archivedList.reload();fullText.reload();if(saveds.active)saveds.reload()}} hint={picked?uiText("Search")+' '+picked.name:uiText("Search all chats")}/>
   {narrowed&&!!text&&<SearchScope label={picked&&!count&&chosenFilter==='all'?picked.name:uiText("Filtered chats")} wide={everywhere} change={widen}/>}
   <div className="session-filters">
    {!workspace && <span>{entries.length} {uiText("chats")}</span>}
    {gateways}
    {control}
    {roster.bots.length>1&&<Select label={uiText("Filter chats by Bot")} value={picked?.id??'*'} change={id=>{pickBot(id);more(1)}}
     options={[['*',uiText("All Bots")],...roster.bots.map(bot=>[bot.id,bot.name] as [string,string])]}/>}
    <Select label={uiText("Filter all chats")} value={chosenFilter} change={v=>{choose(v);more(1)}} options={[
     ['all',uiText("All chats")],['attention',uiText("Needs you")],['drafts',uiText("Drafts")],['running',uiText("Running")],['pinned',uiText("Pinned")],['unread',uiText("Unread")],
     ['week',uiText("Last 7 days")],['older',uiText("Earlier")],['archived',uiText("Archived")]
    ]}/>
   </div>
  </div>}
  <div className="directory-list" {...drag}>
   {wide===undefined&&<MarkAllFeedback/>}
   <Feedback {...list}/>
   <SavedCopy at={savedSince(results?.values())} reload={list.reload}/>
   {saveds.active&&!ignore&&<Feedback loading={saveds.loading} error={saveds.failures.length?uiText("Some Bots couldn’t load projects.")+' '+saveds.failures.map(id=>'@'+id).join(', '):undefined} reload={saveds.reload}/>}
   {!!term&&fullText.pending&&<p role="status" className="session-index-note">{uiText("Searching messages…")}</p>}
   {hits&&(hits.failures.length>0||[...hits.results.values()].some(r=>r.partial))&&<p role="status" className="session-index-note">{uiText("Some Bots couldn’t search message text. You can still search chat titles.")}</p>}
   {results&&[...results.values()].some(v=>v.partial)&&<p role="status" className="session-index-note">Some Bots only show changes saved on this {mac ? 'Mac' : 'computer'} for this filter.</p>}
   {[...warnings].map(([source,names])=><p key={source} className="session-index-note" role="status">{source} unavailable for {names.join(', ')}. Refresh to try again.</p>)}
   {!!list.value?.failures.length&&<p className="session-index-note">{uiText("Couldn’t load")} {list.value.failures.map(id=>'@'+id).join(', ')}. Refresh to try again.</p>}
   {own.sections
     ? <ClawSections sections={clawGroups!} bots={bots} canCreate={own.canCreate} render={(c,section)=>chatRow(c,section.title,section.entries)}/>
     : appsOpen ? <OtherAppsPage apps={apps} back={leaveApps} render={chatRow}/>
     : <>{sections.slice(0,botsAt).map(section)}{botSection}{sections.slice(botsAt,lead).map(section)}{!!apps?.total&&<Section><OtherAppsRow apps={apps} stamp={showUpdated&&apps.newest>0?updated(apps.newest):''} open={()=>showApps(true)}/></Section>}{sections.slice(lead).map(section)}
       {asleep.length>0&&<ClawSections sections={[{id:'snoozed',title:'Snoozed',entries:placedByHand(asleep),closed:true}]} bots={[]} canCreate={false} render={(c,section)=>chatRow(c,section.title,section.entries)}/>}</>}
   {results&&!list.pending&&!warnings.size&&!list.value?.failures.length&&!entries.length&&!grouped?.length&&!(byProject&&saveds.loading)&&text===search&&!fullText.pending&&!appsOpen&&(hasMore&&!text&&!count&&!narrowed
     ?<p className="session-index-note" role="status">{uiText("No matching chats.")}</p>
     :<EmptyChats list={{text,failed:!!hits?.failures.length,view:filter,filters:ignore?0:count,bot:only?.name}} compose={compose}
       showAll={()=>{choose('all');more(1)}} clear={()=>{pref({sessionFilters:undefined});pickBot('*')}}/>)}
   {results&&[...results.values()].some(p=>p.cursor)&&<button className="secondary" disabled={(list.pending&&loadedLimit.current!==limit)||text!==search} onClick={()=>more(n=>n+1)}>{uiText("Load older chats")}</button>}
  </div>
  {workspace && wide===undefined && <PageActionField page="sessions" query={q} search={write} submit={enterSearch} hasSearch />}
 </div>
}

// Two choices for the words already typed: this list, or every chat.
function SearchScope({label,wide,change}:{label:string;wide:boolean;change:(wide:boolean)=>void}){
 return <div className="search-scope segment-strip" role="group" aria-label={uiText("Search in")}>
  <button className="ellipsis" aria-pressed={!wide} onClick={()=>change(false)}>{label}</button>
  <button aria-pressed={wide} onClick={()=>change(true)}>{uiText("All chats")}</button>
 </div>
}

type AllChatEntry = {
  name: string; bot: Bot; sid: string; row: SessionRow; key: string; main: boolean;
  // A Bot's main chat, listed by the Bot chats setting.
  botChat?: boolean;
  time: number; pinned?: boolean; unread?: boolean; waiting: boolean; busy: boolean;
  // The step a chat is on, or what it waits for, and the app it came from.
  live?: string; app?: string;
  draft: boolean; lost?: string; archived: boolean; excerpt?: string; rank: number; suppressSnippet: boolean;
}
const orderKey = (c: Pick<AllChatEntry, 'bot' | 'row'>) => sessionOrderKey(c.bot.id, c.row.id)
// A new draft has no place of its own yet, and a Bot's main chat keeps none.
const movable = (c: Pick<AllChatEntry, 'sid' | 'botChat'>) => c.sid !== 'draft-new' && !c.botChat
const AllChatRow = memo(function AllChatRow({c, from, group, workspace, active, readOnly, host, colorMap, allowLegacyColor, sessionFaces, showUpdated, showPreview, p, text, dates, today, openMenu, chats, drawn, reorders, drags, mountedRef}:{
  c: AllChatEntry; from: string; group: string; workspace: boolean; active: boolean; readOnly?: boolean; host?: HostInfo; colorMap: Record<string, unknown>; allowLegacyColor: boolean;
  sessionFaces: boolean; showUpdated: boolean; showPreview: boolean; p: AdvancedPreferences;
  text: string; dates: ReturnType<typeof useSessionDates>; today: string;
  openMenu: ReturnType<typeof useChatMenu>['open']; chats: AllChatEntry[]; drawn: React.RefObject<string[]>; reorders: boolean; drags: boolean; mountedRef: React.RefObject<boolean>;
}){
  const colorId = resolveSessionColorKey(colorMap, c.bot.id, c.row.id, host, allowLegacyColor)
  const visit=async()=>{
    if(c.sid==='draft-new'){startDraft(c.bot.id,'',undefined,workspace);return}
    const nav=nextNavigationGeneration()
    const startKey=get().key
    const scope=gatewayScope(get().host,get().gatewayTabs?.id)
    // Open an archived chat to read it. Restoring is a separate choice.
    if(c.unread&&!c.archived&&!c.main&&!readOnly&&!c.busy&&!isTaskRow(c.row))
      await changeSession(c.bot.id,c.row,'read',{scope,navigation:nav}).catch(toast)
    if(!mountedRef.current||currentNavigationGeneration()!==nav||get().key!==startKey||gatewayScope(get().host,get().gatewayTabs?.id)!==scope)return
    await selectBot(c.bot.id, c.main ? undefined : c.sid, false, c.row, workspace)
  }
  const files=c.archived||c.sid==='draft-new'||isTaskRow(c.row)?undefined:fileSpring({profile:c.bot.id,sid:c.main?undefined:c.sid},visit)
  const clawLine=useClawLine()
  const place=clawLine(c.row)
  const context=(c.main&&!clawList(host))||isTaskRow(c.row)||c.sid==='draft-new'?undefined:(e:React.MouseEvent<HTMLButtonElement>)=>openMenu(e,c.bot,{...c.row,pinned:c.pinned,unread:c.unread,running:c.busy},shortcutAction(c.bot,c.sid),c.archived,reorders?{keys:chats.filter(movable).map(orderKey),drawn:drawn.current}:[],undefined,c.main)
  const word=c.excerpt&&text.split(/\s+/).find(part=>searchText(c.excerpt!).includes(searchText(part)))
  const lost=c.lost!==undefined
  const working=c.busy&&!c.waiting&&!c.archived&&!lost
  if (workspace) {
    const title = c.main && !c.botChat ? c.bot.name : c.name
    const preview = c.excerpt || (lost && short(cleanPreviewText(c.lost))) || short(sessionPreview(c.row) ||
      (c.main ? cleanPreviewText(c.bot.preview) : ''))
    const subtitle = [c.waiting && group !== 'Needs you' && uiText('Needs you'), !c.main && c.bot.name, c.archived && group !== 'Archived' && uiText('Archived'), c.draft && !lost && 'Draft', c.pinned && group !== 'Pinned' && 'Pinned',
      c.unread && 'Unread', place, from, metrics(c.row,p)].filter(Boolean).join(' · ')
    const stamp = showUpdated && c.time && Number.isFinite(new Date(c.time).getTime())
      ? (dates.day.format(c.time) === today ? dates.clock : dates.date).format(c.time) : ''
    return <button {...files} aria-current={active||undefined} data-archived={c.archived||undefined} draggable={drags&&c.sid!=='draft-new'||undefined} data-drag-chat={drags?orderKey(c):undefined} onKeyDown={context?keyboardContext:undefined} onContextMenu={context} className="session-conversation" data-unread={c.unread || undefined}
      onClick={() => void visit().catch(toast)}>
      {sessionFaces && <Face bot={c.bot} size={faceSize.inline} still />}
      <span className="session-copy">
        <span className="session-subject ellipsis"><MutedBot profile={c.bot.id}/><ChatColor id={colorId}/>{lost&&<><NotDelivered/> · </>}{working&&<><SessionWorking/> · </>}{c.app&&<PlatformMark source={c.app} named/>}{title}</span>
        {stamp && <time dateTime={new Date(c.time).toISOString()}>{stamp}</time>}
        <SessionSubtitle chatKey={showPreview && !c.excerpt && !c.live && c.draft && !lost ? c.key : undefined}
          title={title} detail={subtitle} fallback={c.excerpt || c.live || (showPreview ? preview : '')} word={word || ''}/>
      </span>
    </button>
  }
  const metadata=[c.waiting&&uiText('Needs you'),c.archived&&uiText('Archived'),c.bot.name,c.draft&&!lost&&'Draft',c.unread&&'Unread',c.pinned&&'Pinned',place,from,metrics(c.row,p),showUpdated&&c.time?dates.date.format(c.time):''].filter(Boolean).join(' · ')
  const detail=lost?<><NotDelivered/> · {metadata}</>:working?<><SessionWorking/> · {metadata}</>:metadata
  return <Row drop={files} onContextMenu={context} action={()=>void visit().catch(toast)} detail={c.live&&!c.excerpt?<><span className="session-preview ellipsis">{c.live}</span>{detail}</>:showPreview?c.excerpt?<><span className="session-preview ellipsis">{highlightMatch(c.excerpt,word||'')}</span>{detail}</>:sessionDetail(lost?{preview:c.lost}:c.row,c.name,detail):detail}
    right={sessionFaces?<Face bot={c.bot} size={faceSize.inline}/>:<></>}><MutedBot profile={c.bot.id}/><ChatColor id={colorId}/>{c.app&&<PlatformMark source={c.app} named/>}{c.name}</Row>
})

// Only the draft's own subtitle needs the live text as the user types.
function SessionSubtitle({ chatKey, title, detail, fallback, word }: {
  chatKey?: string; title: string; detail: string; fallback: string; word: string
}) {
  const draft = useHQ(s => chatKey ? s.threads[chatKey]?.draft : undefined)
  const preview = draft ? short(cleanPreviewText(draft)) || fallback : fallback
  const subtitle = [detail, preview !== title && preview].filter(Boolean).join(' · ')
  return subtitle ? <span className="session-summary ellipsis">{highlightMatch(subtitle, word)}</span> : null
}

type Holder={profile:string;item:ProjectInfo}
const noHolders:Holder[]=[]
const ProjectRow = memo(function ProjectRow({project, favorite, archived, status, updated, muted, onOpen, onStar, onMenu}:{
  project: SavedProject; favorite: boolean; archived: boolean; status?: ProjectRowStatus; updated: (time: number) => string; muted: boolean;
  onOpen: (id: string) => void; onStar: (id: string) => void; onMenu: (e: React.MouseEvent<HTMLElement>, id: string) => void;
}){
  const {key: id, holders, name, suffix} = project
  const {waiting, working, unread = 0, time = 0} = status ?? {}
  const quiet = !waiting && !working && !unread
  // A project without a folder is only known from its own page.
  const empty = status?.complete && !status.count && absoluteFolder(id)
  const notes = [
    archived && uiText('Archived'),
    waiting && <span className="needs-you">{uiText('Waiting for you')}</span>,
    unread > 0 && <span className="project-unread">{unread} {uiText("Unread")}</span>,
    working && <SessionWorking/>,
    suffix,
    quiet && (empty ? uiText('No chats yet') : time > 0 && uiText('Updated') + ' ' + updated(time)),
    // Every Bot of HQ's own has every project, so their names say nothing.
    !madeUpFolder(id) && holders.map(h => '@' + h.profile).join(', '),
  ].filter(Boolean)
  const count = status ? projectCount(status) : ''
  return <div className="session-pair" data-project={id}>
    <Row
      leading={id === homeProject ? <House size={20} className="muted"/> : <ProjectLook id={id}/>}
      action={() => onOpen(id)}
      onContextMenu={e => onMenu(e, id)}
      detail={notes.map((note, index) => <Fragment key={index}>{index > 0 && ' · '}{note}</Fragment>)}
      right={muted || count ? <>
        {muted && <BellOff size={15} role="img" aria-label={uiText("Project muted")}/>}
        {count && <small className="project-count" title={count + ' ' + uiText('chats')}>{count}</small>}
      </> : undefined}
    >{name}</Row>
    {id !== homeProject && <Button plain icon={Star} size={15} className="command-star" aria-pressed={favorite}
      label={(favorite ? 'Unfavorite ' : 'Favorite ') + name}
      onClick={() => onStar(id)}/>}
  </div>
})

export function useProjectSelection(enabled: boolean) {
 const [project, setProject] = useState('')
 useEffect(() => { if (!enabled) setProject('') }, [enabled])
 return { project, setProject }
}

export function ChatProjects({bot, project: key, setProject: pick, workspace = false, visible = true}:{
 bot: Bot; workspace?: boolean; visible?: boolean
} & ReturnType<typeof useProjectSelection>){
 const active=useHQ(s=>workspace&&!s.noChat?threadMeta(s)[s.key]:undefined)
 const faces = useHQ(s => workspace && s.prefs.sessionFaces !== false)
 const threads = useHQ(threadMeta)
 const sideUnread = useHQ(s=>s.sideUnread)
 const cards=useHQ(s=>s.chatCards)
 const claw = useHQ(s=>!hasProjects(s.host))
 const hq = useHQ(s=>isHQ(s.host))
 const {version,pending,localRevision,projects:projectRevision} = useSessionChanges()
 const {bots,profiles,signature,owner}=useDirectory()
 const needs = useAttention(undefined, visible)
 useFreshWaiting(visible)
 const totalBots=useHQ(s=>s.bots.length)
 const botMap=useMemo(()=>new Map(bots.map(b=>[b.id,b])),[bots])
 const pendingSet=useMemo(()=>new Set(pending.map(item=>pairKey(item.profile,item.sid))),[pending])
 const [q,write]=useState('')
 const directory=useRef<HTMLDivElement>(null)
 const previous=useRef<{id:string;top:number}|null>(null)
 useLayoutEffect(()=>{
   if(key||!directory.current||!previous.current)return
   const {id,top}=previous.current
   previous.current=null
   directory.current.scrollTop=top
   const row=directory.current.querySelector<HTMLButtonElement>('[data-project="'+CSS.escape(id)+'"] > .row')
   row?.focus({preventScroll:true})
   row?.scrollIntoView({block:'nearest'})
 },[key])
 const [find,writeFind]=useState('')
 const [everywhere,widen]=useState(false)
 const [scoped,scopeTo]=useState<{key:string;bot:string}>()
 const [searched,submitFind]=useState('')
 const findText=find.trim()
 useEffect(()=>{writeFind('');widen(false);scopeTo(undefined)},[key])
 useEffect(()=>{
   if(findText===searched)return
   const timer=setTimeout(()=>submitFind(findText),180)
   return ()=>clearTimeout(timer)
 },[findText,searched])
 const [choosing,ask]=useState(false)
 const [failure,fail]=useState('')
 const dates=useSessionDates()
 const recording=useHQ(s=>!!s.recording)
 const host=useHQ(s=>s.host)
 const readOnly=host?.readOnly
 const p=useHQ(s=>s.prefs.sessionPrefs)
 const colorMap=useMemo(()=>record(p.colors),[p.colors])
 const favorites=useMemo(()=>stringList(p.favoriteProjects),[p.favoriteProjects])
 const favoriteSet=useMemo(()=>new Set(favorites),[favorites])
 const hydratedProjectsRef=useRef<{owner:string;profiles:Set<string>}>({owner:'',profiles:new Set()})
 const loadProjects=useCallback(
   async (profile:string,_signal:AbortSignal,force:boolean)=>{
     if(hydratedProjectsRef.current.owner!==owner){
       hydratedProjectsRef.current={owner,profiles:new Set()}
     }
     const revalidate=force||!hydratedProjectsRef.current.profiles.has(profile)
     const res=await fetchProjectsList(owner,profile,revalidate)
     if(hydratedProjectsRef.current.owner===owner)hydratedProjectsRef.current.profiles.add(profile)
     writeProjectsSwr(owner,profile,res,profiles)
     return res
   },
   [owner,profiles],
 )
 const list=useProfileResults(
   profiles,
   loadProjects,
   [signature],
   [projectRevision??0],
   visible,
   {id:'projects.list',domain:'projects',ttlMs:PROJECTS_TTL_MS},
 )
 const swrProjects=useMemo(()=>readProjectsSwr(owner),[owner])
 const effectiveProjectResults=useMemo(()=>{
   const map=new Map<string,ProjectInfo[]>()
   for(const profile of profiles){
     const authoritative=list.value?.results.get(profile)
     if(authoritative){
       map.set(profile,authoritative.projects)
     }else if(swrProjects&&Object.hasOwn(swrProjects,profile)){
       // SWR placeholder ONLY before authoritative projects.list resolves for this profile.
       map.set(profile,swrProjects[profile].projects)
     }
   }
   return map
 },[list.value,profiles,swrProjects])
 useEffect(()=>{
   if(!list.value)return
   const existing=get().prefs.projectRoots
   const projectRoots={...existing}
   for(const [profile,data] of list.value.results){
     for(const id of Object.keys(projectRoots))if(id.startsWith('id:'+profile+'/'))delete projectRoots[id]
     for(const item of data.projects)if(!item.archived)projectRoots['id:'+profile+'/'+item.id]=projectKey(item,profile)
   }
   if(!shallowEqualRecords(projectRoots,existing))pref({projectRoots})
 },[list.value])
 const saved=useMemo(()=>savedProjects(profiles,effectiveProjectResults),[effectiveProjectResults,profiles])
 const projects=useMemo(()=>new Map<string,Holder[]>(saved.map(project=>[project.key,project.holders])),[saved])
 // Chats in no project have a page of their own. It is no folder and no Bot's project.
 // A Bot's own panel lists projects alone, like the drawer on iPhone.
 const home=key===homeProject&&!claw&&workspace
 const group=home?noHolders:projects.get(key)
 const selected=home?{profile:bot.id,item:{id:homeProject,name:uiText('Home'),slug:homeProject,created_at:0} as ProjectInfo}:group?.find(r=>r.profile===bot.id)??group?.[0]
 const {status:liveStatus,ready:liveReady,reload:reloadOwners}=useProjectStatus(bots,signature,projects,threads,needs,visible&&!selected&&(!!projects.size||workspace&&!claw&&!!list.value),workspace&&!claw)
 // A project's own page keeps the order the list last had.
 const listStatus=useRef(liveStatus)
 if(!selected&&liveReady)listStatus.current=liveStatus
 const rowStatus=selected?listStatus.current:liveStatus,statusReady=!!selected||liveReady
 const archivedProjects=useMemo(()=>new Set(stringList(p.archivedProjects)),[p.archivedProjects])
 const activeProjects=useMemo(()=>saved.filter(project=>!archivedProjects.has(project.key)),[saved,archivedProjects])
 const actions=useProjectGroupActions(bots,workspace,activeProjects,id=>{if(id===key)pick('')},()=>list.value?.failures??[])
 // Rows keep their first order until every Bot has answered, then move once.
 const homeRow=useMemo<SavedProject>(()=>({key:homeProject,name:uiText('Home'),holders:[]}),[])
 const homeShown=!claw&&workspace&&(home||statusReady&&!!list.value&&!!(rowStatus.get(homeProject)?.count||rowStatus.get(homeProject)?.waiting))
 const activeFirst = p.projectActiveFirst === true
 const toggleActiveFirst = () => {
   pref({sessionPrefs:{...get().prefs.sessionPrefs,projectActiveFirst:!activeFirst}})
 }
 const placed=useMemo(()=>placedProjects((homeShown?[...saved,homeRow]:saved).map(project=>({key:project.key,project,favorite:favoriteSet.has(project.key),
   waiting:statusReady&&!!rowStatus.get(project.key)?.waiting,working:statusReady&&!!rowStatus.get(project.key)?.working,time:statusReady?rowStatus.get(project.key)?.time??0:0})),
   stringList(p.projectOrder),favorites,{activeFirst}),[saved,homeShown,homeRow,favoriteSet,favorites,rowStatus,statusReady,p.projectOrder,activeFirst])
 const current=useMemo(()=>placed.filter(item=>!archivedProjects.has(item.key)),[placed,archivedProjects])
 const defaultBot=string(record(p.projectBots)[key])
 const term = q.trim().toLowerCase()
 const {starred,others,filtered}=useMemo(()=>{
   // Search is how an archived project is found again.
   const all=(term?placed:current).filter(({key:k,project}) =>
     !term || [madeUpFolder(k) ? '' : k, project.name, ...project.holders.flatMap(h => [h.item.name, h.item.description, h.profile])].some(t => t?.toLowerCase().includes(term)),
   )
   return {filtered:all,starred:all.filter(item=>item.favorite),others:all.filter(item=>!item.favorite)}
 },[placed,current,term])
 const [limit,more]=useState(32)
 const chatProfiles=useMemo(()=>{
   if(!selected||!group)return []
   const base=absoluteFolder(key)||home?home?profiles.filter(profile=>list.value?.results.has(profile)):profiles:[...new Set(group.map(h=>h.profile))]
   if(home||!group.length)return base
   // The project's own Bots answer first.
   const owners=new Set(group.map(h=>h.profile))
   return [...base.filter(p=>owners.has(p)),...base.filter(p=>!owners.has(p))]
 },[selected?.profile,group,key,profiles,home,list.value])
 const chatProfilesSignature=useMemo(()=>JSON.stringify([owner,chatProfiles]),[owner,chatProfiles])
 const activity=useProfileActivity(chatProfiles,chatProfilesSignature,visible&&!!selected)
 const {roots:projectRootsList,own:projectFolders}=useMemo(()=>{
   const folders=folderKeys(projects)
   return {roots:[...folders.keys()],own:new Set([...folders].flatMap(([folder,owner])=>owner===key?[folder]:[]))}
 },[projects,key])
 // A project without a folder is saved under its own key.
 const inProject=useCallback((saved?:string)=>saved===key||projectFolders.has(saved??''),[key,projectFolders])
 const membership=useHQ(s=>s.prefs.projectMembership)
 const finder=useMemo(()=>projectFinder(saved,membership),[saved,membership])
 const findProject=useRef(finder)
 findProject.current=finder
 const loadProfileTree=useCallback(async (profile:string,signal:AbortSignal,force:boolean)=>{
   const profileHolders=(group??[]).filter(h=>h.profile===profile)
   if(!profileHolders.length)return {chats:[] as ReturnType<typeof treeChats>,more:false,failed:false,holderIds:[] as string[]}
   const out=await collect(
     profileHolders.map(h=>h.item.id),
     async (id)=>{
       try{
         const {chats,more}=await fetchShared(
           owner,
           JSON.stringify(['project.tree',profile,id,limit]),
           async ()=>{
             const epoch=currentReadEpoch()
             const page=await loadProjectPage(profile,id,limit,undefined,force)
             if(isCacheEpochValid(owner,epoch,profile,'sessions')&&isCacheEpochValid(owner,epoch,profile,'projects'))
               saveProjectSnapshot(owner,profile,id,page.chats,true)
             return page
           },
           {ttlMs:PROJECT_SWITCH_MS,profile,domain:'sessions',force},
         )
         signal.throwIfAborted()
         return {chats,more,failed:false}
       }catch{
         return {chats:[] as ReturnType<typeof treeChats>,more:false,failed:true}
       }
     },
     signal,
     undefined,
     {concurrency:3},
   )
   signal.throwIfAborted()
   const chats: ReturnType<typeof treeChats> = []
   let hasMore=false, failed=out.failures.length>0
   for(const res of out.results.values()){
     chats.push(...res.chats)
     hasMore||=res.more
     failed||=res.failed
   }
   return {chats,more:hasMore,failed,holderIds:profileHolders.map(h=>h.item.id)}
 },[group,limit,owner])
 // Phase 1 (fast provisional paint): projects.project_sessions + cached working.sessions seed,
 // never blocked on archived, stored pagination, or unread scans.
 const loadProjectPreview=useCallback(async (profile:string,signal:AbortSignal,force:boolean)=>{
   const treeRes=await loadProfileTree(profile,signal,force)
   signal.throwIfAborted()
   const cachedWorking=readCached<{rows:[string,SessionRow][]}>(owner,'working.sessions\0'+profile,{profile,domain:'sessions'})
   const seededListed=cachedWorking?.value.rows.map(([,row])=>row)??[]
   const marks=sessionListMarks(profile)
   const rows=home
     ? homeConversations(seededListed,[],marks,row=>findProject.current(profile,row))
     : projectConversations(profile,key,projectRootsList,seededListed,treeRes.chats,marks,projectFolders,undefined,treeRes.holderIds)
   return {rows,more:treeRes.more,partial:treeRes.failed,owner:key,limit,provisional:true as const}
 },[loadProfileTree,owner,home,key,projectRootsList,projectFolders])
 // Phase 2 (authoritative active chats): tree + stored + live + bounded unread reconciliation.
 const loadProjectChats=useCallback(async (profile:string,signal:AbortSignal,force:boolean)=>{
   const readAt=Date.now()
   const listed: SessionRow[] = []
   let hasMore = false, partial = false
   const treeTask=loadProfileTree(profile,signal,force)
   const storedTask=absoluteFolder(key)||home
     ? (async()=>{
         const rows:SessionRow[]=[]
         let moreRows=false,failed=false
         try {
           const first=await fetchSessionsPage(owner,profile,'stored',{force,signal,reuseMs:PROJECT_SWITCH_MS})
           rows.push(...first.sessions)
           let cursor=first.next_cursor||undefined
           const seen=new Set<string>()
           const maxPages=Math.ceil(limit/50)
           while(cursor&&seen.size+1<maxPages){
             signal.throwIfAborted()
             if(seen.has(cursor))throw Error('Repeated session page')
             seen.add(cursor)
             const page=await sessionPage({profile,scope:'stored',cursor},false,signal)
             rows.push(...page.sessions)
             cursor=page.next_cursor||undefined
           }
           moreRows=!!cursor
         } catch { failed=true }
         return {rows,moreRows,failed}
       })()
     : Promise.resolve(undefined)
   const liveTask=absoluteFolder(key)||home
     ? fetchSessionsPage(owner,profile,'live',{force,reuseMs:PROJECT_SWITCH_MS}).then(
         res=>({rows:res.sessions,failed:false}),
         ()=>({rows:[] as SessionRow[],failed:true}),
       )
     : Promise.resolve(undefined)
   const [treeRes,storedRes,liveRes]=await Promise.all([treeTask,storedTask,liveTask])
   signal.throwIfAborted()
   hasMore||=treeRes.more
   partial||=treeRes.failed
   if(storedRes){
     listed.push(...storedRes.rows)
     hasMore||=storedRes.moreRows
     partial||=storedRes.failed
   }
   if(liveRes){
     listed.push(...liveRes.rows)
     partial||=liveRes.failed
   }
   const marks=sessionListMarks(profile)
   const members=home?homeConversations(listed,[],marks,row=>findProject.current(profile,row)):projectConversations(profile,key,projectRootsList,listed,treeRes.chats,marks,projectFolders,
     undefined,treeRes.holderIds)
   const rows=claw||hq?members:await projectDetailUnreads(profile,members,signal)
   return {rows,listed,tree:treeRes.chats,holderIds:treeRes.holderIds,more:hasMore,partial,owner:key,limit,marks,readAt,provisional:false as const}
 },[loadProfileTree,key,home,limit,owner,projectRootsList,projectFolders,claw,hq])
 // Phase 2b (non-blocking archive wave): Done list hydrates independently without delaying primary paint.
 const loadProjectArchived=useCallback(async (profile:string,signal:AbortSignal,force:boolean)=>{
   const {rows,more,failed,readAt}=await fetchArchivedSessions(owner,profile,limit,{force,signal})
   return {rows,more,failed,readAt,owner:key,limit}
 },[owner,key,limit])
 // Scope holder & chatProfiles updates per-profile so arriving projects.list profiles
 // (including Home bots with 0 projects) load cleanly without aborting other bots,
 // and remain idempotent under React StrictMode double-invocation.
 const holderTracker=useRef<{
   scopeKey:string
   snapshotSig:string
   byProfile:Map<string,string>
   lastActivityRev:number
   rev:number
   result:{revision:number;profiles:ReadonlySet<string>}
 }>({scopeKey:'',snapshotSig:'',byProfile:new Map(),lastActivityRev:-1,rev:0,result:{revision:0,profiles:new Set()}})
 const chatsDirty=useMemo(()=>{
   const tr=holderTracker.current
   const scopeKey=key+'|'+owner+'|'+(home?'home':'proj')
   const nextByProfile=new Map<string,string>()
   for(const p of chatProfiles)nextByProfile.set(p,'')
   for(const h of group??[]){
     nextByProfile.set(h.profile,(nextByProfile.get(h.profile)??'')+'|'+h.item.id)
   }
   const entries=[...nextByProfile.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0)
   const snapshotSig=JSON.stringify([entries,activity.revision])
   if(tr.scopeKey===scopeKey&&tr.snapshotSig===snapshotSig)return tr.result
   if(tr.scopeKey!==scopeKey){
     tr.scopeKey=scopeKey
     tr.snapshotSig=snapshotSig
     tr.byProfile=nextByProfile
     tr.lastActivityRev=activity.revision
     tr.rev=0
     tr.result=activity
     return tr.result
   }
   const changed=new Set<string>()
   if(tr.byProfile.size>0){
     for(const [profile,sig] of nextByProfile){
       if(tr.byProfile.get(profile)!==sig)changed.add(profile)
     }
     for(const profile of tr.byProfile.keys()){
       if(!nextByProfile.has(profile))changed.add(profile)
     }
   }
   const activityChanged=activity.revision!==tr.lastActivityRev
   tr.byProfile=nextByProfile
   tr.lastActivityRev=activity.revision
   tr.snapshotSig=snapshotSig
   if(changed.size)tr.rev++
   const nextDirty=new Set<string>()
   if(changed.size)for(const p of changed)nextDirty.add(p)
   if(activityChanged)for(const p of activity.profiles)nextDirty.add(p)
   if(!nextDirty.size){
     if(tr.rev===0&&activity.profiles.size===0)tr.result=activity
     return tr.result
   }
   tr.result={revision:activity.revision+tr.rev*100_000,profiles:nextDirty}
   return tr.result
 },[chatProfiles,group,key,owner,home,activity])
 const previewProfiles=useMemo(()=>!selected||!group?[]:home?chatProfiles:[...new Set(group.map(h=>h.profile))],[selected?.profile,group,home,chatProfiles])
 const previewChats=useProfileResults(
   previewProfiles,
   loadProjectPreview,
   [signature,key],
   [limit,version],
   visible&&!!selected&&!!group&&!home&&previewProfiles.length>0,
   {id:'project.preview:'+key+':'+limit,domain:'sessions',ttlMs:SESSIONS_TTL_MS,dirty:chatsDirty,deferActivity:true},
 )
 const chats=useProfileResults(
   chatProfiles,
   loadProjectChats,
   [signature,key],
   [limit,version,home&&saved.map(project=>project.key).join('|')],
   visible&&!!selected&&!!group&&chatProfiles.length>0,
   {id:'project.chats:'+key+':'+limit,domain:'sessions',ttlMs:SESSIONS_TTL_MS,dirty:chatsDirty,deferActivity:true},
 )
 const archivedChats=useProfileResults(
   chatProfiles,
   loadProjectArchived,
   [signature,key],
   [limit,version],
   visible&&!!selected&&!!group&&chatProfiles.length>0,
   {id:'project.archived:'+key+':'+limit,domain:'sessions',ttlMs:SESSIONS_TTL_MS,dirty:chatsDirty,deferActivity:true},
 )
 const holders=useMemo(()=>new Set(group?.map(r=>r.profile)),[group])
 const choice=projectBotChoice(defaultBot,holders,selected?.profile??'ask')
 useEffect(()=>{
   // CRITICAL INVARIANT: Never persist projectMembership from provisional/preview rows.
   // HQ's own Bots say on each chat which project it is in. A note kept here could only go out of date.
   if(!chats.value||home||hq)return
   const existing=get().prefs.projectMembership
   const mapping={...existing}
   for(const [profile,result] of chats.value.results){
     if(result.owner!==key||result.provisional)continue
     const arch=archivedChats.value?.results.get(profile)
     // A chat just marked done has left the open list before the older done list has it. It still belongs here.
     const archiveAuthoritative=arch?.owner===key&&!arch.failed&&!arch.more&&arch.readAt>=result.readAt
     if(!result.more&&!result.partial&&archiveAuthoritative)for(const id of Object.keys(mapping)){
       if(mapping[id]===result.owner&&id.startsWith('['+JSON.stringify(profile)+','))delete mapping[id]
     }
     for(const row of result.rows)mapping[JSON.stringify([profile,row.id])]=result.owner
     if(arch?.owner===key){
       const known=existing
       const archivedMembers=projectConversations(profile,key,projectRootsList,[],[],result.marks,projectFolders,
         {rows:arch.rows,member:id=>inProject(known?.[JSON.stringify([profile,id])])||result.tree.some(chat=>chat.id===id)},result.holderIds)
       for(const row of archivedMembers)mapping[JSON.stringify([profile,row.id])]=result.owner
     }
   }
   const projectMembership=Object.fromEntries(Object.entries(mapping).slice(-3000))
   if(!shallowEqualRecords(projectMembership,existing))pref({projectMembership})
 },[chats.value,archivedChats.value,key,home,hq,projectRootsList,projectFolders,inProject])
 const start=(profile:string)=>{
  const next=group?.find(h=>h.profile===profile)
  if(!next){
    if(defaultBot!=='ask'&&profiles.includes(defaultBot)&&!holders.has(defaultBot))
      fail('@'+defaultBot+' has no project here. Choose a Bot with this project to start a chat.')
    ask(true)
    return
  }
  startDraft(profile,'',{id:next.item.id,name:next.item.name,key},workspace)
 }
 const save=(change:typeof p)=>pref({sessionPrefs:{...get().prefs.sessionPrefs,...change}})
 const done=useHQ(s=>s.prefs.projectDone)
 const days=Number(string(record(p.projectAutoDone)[key]).split('+')[0])
 const onMerge=string(record(p.projectAutoDone)[key]).split('+').includes('merged')
 const coding=!!key&&!claw&&!hq&&!home&&isCoding(p,key)
 const pulls=usePullMarks(owner,coding)
 const snapshots=useMemo(()=>key&&!home?projectSnapshots(owner):[],[owner,key,home])
 const {loadedRows,provisionalProfiles}=useMemo(()=>{
   const map=new Map<string,ReturnType<typeof projectConversations>>()
   const provisional=new Set<string>()
   const known=membership
   for(const profile of chatProfiles){
     const auth=chats.value?.results.get(profile)
     if(auth&&auth.owner===key){
       const arch=archivedChats.value?.results.get(profile)
       const baseRows=auth.rows
       if(arch&&arch.owner===key&&arch.rows.length){
         const activeIds=new Set(baseRows.map(r=>r.id))
         const archMembers=home
           ? homeConversations([],arch.rows,auth.marks,row=>findProject.current(profile,row))
           : projectConversations(profile,key,projectRootsList,[],[],auth.marks,projectFolders,
               {rows:arch.rows,member:id=>inProject(known?.[JSON.stringify([profile,id])])||auth.tree.some(chat=>chat.id===id)},auth.holderIds)
         const extra=archMembers.filter(r=>!activeIds.has(r.id))
         map.set(profile,[...baseRows,...extra].filter(r=>!pendingSet.has(pairKey(profile,r.id))))
       }else{
         map.set(profile,baseRows.filter(r=>!pendingSet.has(pairKey(profile,r.id))))
       }
       continue
     }
     // Provisional progressive paint from fast preview or cached working.sessions.
     const prev=previewChats.value?.results.get(profile)
     if(prev&&prev.owner===key){
       provisional.add(profile)
       map.set(profile,prev.rows.filter(r=>!pendingSet.has(pairKey(profile,r.id))))
       continue
     }
     const cachedWorking=readCached<{rows:[string,SessionRow][]}>(owner,'working.sessions\0'+profile,{profile,domain:'sessions'})
     const holderIds=(group??[]).filter(h=>h.profile===profile).map(h=>h.item.id)
     const cachedTree=snapshots.filter(s=>s.profile===profile&&holderIds.includes(s.id)).flatMap(s=>s.rows)
     if(cachedWorking?.value.rows.length||cachedTree.length){
       const seeded=cachedWorking?.value.rows.map(([,r])=>r)??[]
       const marks=sessionListMarks(profile)
       const seedRows=home
         ? homeConversations(seeded,[],marks,row=>findProject.current(profile,row))
         : projectConversations(profile,key,projectRootsList,seeded,cachedTree,marks,projectFolders,undefined,holderIds)
       if(seedRows.length){
         provisional.add(profile)
         map.set(profile,seedRows.filter(r=>!pendingSet.has(pairKey(profile,r.id))))
       }
     }
   }
   return {loadedRows:map,provisionalProfiles:provisional}
 },[snapshots,chatProfiles,chats.value,archivedChats.value,previewChats.value,key,home,pendingSet,membership,projectRootsList,projectFolders,inProject,owner,group])
 // A chat started or written in here shows at once, not only when the gateway next lists the project.
 // Nothing to add keeps the same rows, so other chats' activity doesn't rebuild the page.
 const {rowsByProfile,provisionalOpenIds}=useMemo(()=>{
   const openIds=new Set<string>()
   if(!selected||!group)return {rowsByProfile:loadedRows,provisionalOpenIds:openIds}
   const open=openProjectChats(threads,{
     profiles:chatProfiles,
     listed:profile=>loadedRows.get(profile),
     readAt:profile=>{const page=chats.value?.results.get(profile);return page?.owner===key?page.readAt:undefined},
     active:(chat,t)=>!!t.running||!!t.prompts.length||needs.has(chat)||chatWorking(cards,t)||draftInList(chat,t),
     marks:sessionListMarks,
   })
   let rows=loadedRows
   for(const [profile,found] of open){
     const listed=found.filter(row=>!pendingSet.has(pairKey(profile,row.session_id)))
     const marks=sessionListMarks(profile)
     const mine=home
       ? homeConversations(listed,[],marks,row=>finder(profile,row))
       : projectConversations(profile,key,projectRootsList,listed,[],marks,projectFolders,undefined,
           group.filter(h=>h.profile===profile).map(h=>h.item.id))
     if(!mine.length)continue
     for(const row of mine)openIds.add(pairKey(profile,row.id))
     if(rows===loadedRows)rows=new Map(loadedRows)
     rows.set(profile,[...mine,...(loadedRows.get(profile)??[])])
   }
   return {rowsByProfile:rows,provisionalOpenIds:openIds}
 },[loadedRows,selected,group,chatProfiles,threads,cards,needs,chats.value,home,finder,key,projectRootsList,projectFolders,pendingSet])
 const mergedProfiles=useMemo(()=>[...rowsByProfile.keys()],[rowsByProfile])
 const mergedTracker=useRef<{
   key:string
   snapshotSig:string
   byProfile:Map<string,string>
   rev:number
   result:{revision:number;profiles:ReadonlySet<string>}
 }>({key:'',snapshotSig:'',byProfile:new Map(),rev:0,result:{revision:0,profiles:new Set()}})
 const mergedDirty=useMemo(()=>{
   const tr=mergedTracker.current
   const scopeKey=key+'|'+owner
   const nextByProfile=new Map<string,string>()
   for(const [id,rows] of rowsByProfile){
     nextByProfile.set(id,rows.filter(ordinaryChat).map(r=>r.id).join('\0'))
   }
   const snapshotSig=JSON.stringify([...nextByProfile.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0))
   if(tr.key===scopeKey&&tr.snapshotSig===snapshotSig)return tr.result
   if(tr.key!==scopeKey){
     tr.key=scopeKey
     tr.snapshotSig=snapshotSig
     tr.byProfile=nextByProfile
     tr.rev=0
     tr.result={revision:0,profiles:new Set()}
     return tr.result
   }
   const changed=new Set<string>()
   for(const [id,sig] of nextByProfile){
     if(tr.byProfile.get(id)!==sig)changed.add(id)
   }
   tr.byProfile=nextByProfile
   tr.snapshotSig=snapshotSig
   if(changed.size){
     tr.rev++
     tr.result={revision:tr.rev,profiles:changed}
   }
   return tr.result
 },[rowsByProfile,key,owner])
 const merged=useProfileResults(mergedProfiles,async (profile,signal)=>{
   const ids=(rowsByProfile.get(profile)??[]).filter(ordinaryChat).map(r=>r.id)
   const result=new Set<string>()
   for(let i=0;i<ids.length&&!signal.aborted;i+=32){
     for(const id of await window.hq.call('mergedChats',{profile,ids:ids.slice(i,i+32)}))result.add(id)
   }
   return result
 },[signature,key,onMerge],[version],visible&&onMerge&&!hq&&!coding&&!!rowsByProfile.size,
 {id:'project.merged:'+key,domain:'sessions',ttlMs:SESSIONS_TTL_MS,dirty:mergedDirty,deferActivity:true})
 const branch=!hq&&record(p.projectBranchRows)[key]===true
 const localPins=record(p.projectPinsLocal)[key]===true
 const pins=useMemo(()=>stringList(record(p.projectPins)[key]),[p.projectPins,key])
 const pinSet=useMemo(()=>new Set(pins),[pins])
 const knownHere=useCallback((profile:string,sid:string,folder?:string)=>
   // A saved membership can be older than the chat's folder.
   !!rowsByProfile.get(profile)?.some(row=>row.id===sid)||!folder&&membership?.[JSON.stringify([profile,sid])]===key,[rowsByProfile,membership,key])
 const search=useProjectSearch({text:searched,projectKey:key,profiles:chatProfiles,signature,version,roots:projectRootsList,own:projectFolders,holders:group??[],
   known:knownHere,home:home?(profile,row)=>finder(profile,row)===homeProject&&!inOtherApps(row):undefined,visible:visible&&!!selected&&!everywhere})
 // Titles on the page match while the user types. Saved messages, older and
 // archived chats arrive from each Bot.
 const matches=findText===searched?search.results:undefined
 const listed=useMemo(()=>{
   if(!findText)return rowsByProfile
   return new Map(chatProfiles.map(profile=>{
     const name=botMap.get(profile)?.name??''
     const found=matches?.get(profile)?.matches
     const rows=(rowsByProfile.get(profile)??[]).filter(row=>found?.has(row.id)||matchesInProject(row as never,findText,name))
     const shown=new Set(rows.map(row=>row.id))
     const others=[...found??[]].filter(([sid])=>!shown.has(sid)&&!pendingSet.has(pairKey(profile,sid)))
       .map(([sid,{row}])=>({...row,id:sid,last_active:row.last_active_at??row.started_at}) as (typeof rows)[number])
     return [profile,[...rows,...others]] as const
   }))
 },[findText,rowsByProfile,chatProfiles,botMap,matches,pendingSet])
 // A chat read while this page is open keeps its place until the page is left.
 const [held,hold]=useState<ReadonlySet<string>>(()=>new Set())
 useEffect(()=>{hold(old=>old.size?new Set():old)},[key,visible])
 const scope=scoped?.key===key?botMap.get(scoped.bot):undefined
 const projectProfiles=useMemo(()=>[...listed].flatMap(([profile,rows])=>{
   const owner=botMap.get(profile),mainSid=threads[keyFor(profile)]?.sid
   return owner&&rows.some(row=>!workspace||claw||!primaryChat(row,owner.session,mainSid))?[owner]:[]
 }),[listed,botMap,threads,workspace,claw])
 const entries=useMemo(()=>{
   return Array.from(listed).filter(([profile])=>!scope||scope.id===profile).flatMap(([profile,rows])=>{
     const found=matches?.get(profile)?.matches
     const markMap=sessionListMarks(profile)
     const botRow=botMap.get(profile)
     const mainSid=threads[keyFor(profile)]?.sid
     const profileMerged=merged.value?.results.get(profile)
     return rows.filter(row=>!workspace||claw||!primaryChat(row,botRow?.session,mainSid)).flatMap(row=>{
       const id=JSON.stringify([key,profile,row.id])
       const pinKey=sessionOrderKey(profile,row.id)
       const mark=markMap[row.id]
       const pinnedAll=!!(row.pinned??mark?.pinned), pinnedHere=pinSet.has(pinKey)
       const pinned=pinnedAll||pinnedHere
       const main=primaryChat(row,botRow?.session,mainSid)
       const chat=keyFor(profile,main?undefined:row.id)
       const thread=threads[chat]
       const cardActive=chatWorking(cards,thread,row.id)
       const unread=!!((!main&&sideUnread.get(profile)?.has(row.id))||thread?.unread||(row.unread??mark?.unread))
       const waiting=needs.has(chat)
       const busy=thread?.running||projectWorking(row)||cardActive
       if(!claw&&emptyGuiSession(row,!!(busy||waiting||unread||pinned||mark?.pinned||row.pinned||
         row.status==='needs_input'||thread?.prompts.length||thread?.rows.length||draftInList(chat,thread))))return []
       const pull=pulls[pairKey(profile,row.id)]
       const automatic=projectAutoDone(row,{
         days, pinned,
         merged:!!(onMerge&&(coding?pull?.state==='merged':profileMerged?.has(row.id))),
         attention:!!(needs.has(chat)||unread||thread?.running||cardActive||held.has(id)),
       })
       const match=found?.get(row.id)
       const archived=!!(row.archived||match?.archived||mark?.archived||savedDone(done,key,profile,row.id))
       // An archived chat with work or an unread reply is back among the active ones until it is quiet.
       return {live:liveLine(thread,waiting,!!busy),profile,provisional:provisionalProfiles.has(profile)||provisionalOpenIds.has(pairKey(profile,row.id)),row:match?.archived?{...row,archived:true}:row,id,pinKey,pinned,pinnedAll,pinnedHere,waiting,busy:!!busy,unread:!!unread,archived,excerpt:match?.excerpt,pull,main,
         time:millis(row.last_active??row.started_at),started:millis(row.started_at),
         tokens:Number(row.input_tokens??0)+Number(row.output_tokens??0),cost:Number(row.actual_cost_usd??row.estimated_cost_usd??0)||0,
         completed:archived?!waiting&&!busy&&!unread:automatic}
     })
   })
 },[listed,matches,key,botMap,threads,sideUnread,merged.value,pinSet,cards,days,onMerge,needs,done,localRevision,workspace,claw,coding,pulls,held,scope,provisionalProfiles,provisionalOpenIds])
 useEffect(()=>{
   const fresh=entries.filter(e=>(e.waiting||e.unread)&&!held.has(e.id)).map(e=>e.id)
   if(visible&&fresh.length)hold(old=>new Set([...old,...fresh]))
 },[entries,held,visible])
 const [picked,pickFilter]=useState<{key:string;filter:ProjectFilter}>()
 const filter=picked?.key===key?picked.filter:undefined
 const [doneOpen,openDone]=useState(false)
 useEffect(()=>{pickFilter(undefined);openDone(false)},[key,coding])
 const sort=projectSort(record(p.projectSorts)[key])
 const {counts,sections}=useMemo(()=>projectPage(entries,{sort,sortBy:p.sortBy,coding,filter,held}),[entries,sort,p.sortBy,coding,filter,held])
 // Pinning or finishing a chat moves its row to another section. The focus goes with it.
 const pageRoot=useRef<HTMLDivElement>(null)
 const keepFocus=useRef<{id:string;act:string}>(null)
 useLayoutEffect(()=>{
   const wanted=keepFocus.current
   const focused=document.activeElement
   if(!wanted)return
   if(focused&&focused!==document.body){
     // Still on that row, so it has yet to move. Anywhere else, the person has moved on.
     if(focused.closest('[data-chat]')?.getAttribute('data-chat')!==wanted.id)keepFocus.current=null
     return
   }
   keepFocus.current=null
   pageRoot.current?.querySelector<HTMLElement>('[data-chat="'+CSS.escape(wanted.id)+'"] [data-act="'+wanted.act+'"]')?.focus({preventScroll:true})
 },[sections])
 const pullRows=useMemo(()=>entries.map(e=>({profile:e.profile,id:e.row.id,busy:e.busy})),[entries])
 const online=useHQ(s=>s.status==='online')
 const refreshPulls=usePullReads(owner,pullRows,coding&&visible&&online&&!!selected,active&&active.sid?{profile:active.profile,id:active.sid}:undefined)
 const pullRevision=usePulls(s=>s.revision)
 const folderFailed=usePulls(s=>s.notRepository.includes(folderNote(owner,key)))
 const repository=useResource(async()=>{
   if(!coding||!selected)return undefined
   const answer=await window.hq.call('projectRepository',{profile:selected.profile,project:key})
   return {project:key,...(answer.supported?{state:'loaded' as const,linked:answer.linked}:{state:'unsupported' as const})}
 },[coding&&visible&&online,key,selected?.profile,owner,pullRevision],true)
 // The last answer stays during a refresh, but never for another project.
 const repo=repository.value?.project===key?repository.value:repository.error?{state:'failed' as const}:undefined
 // Without a folder there is nothing to link, so only a missing or unreachable add-on is worth saying.
 const linkable=absoluteFolder(key)&&!wholeDisk(key)
 const found=coding&&online&&chats.value&&!findText?codingHealth(entries.map(e=>e.pull),repo,folderFailed):undefined
 const health=found&&(linkable||found.kind==='unsupported'||found.kind==='unavailable')?found:undefined
 const menu=useChatMenu(undefined,workspace)
 const [homeSettings,showHomeSettings]=useState(false)
 useEffect(()=>showHomeSettings(false),[key])
 const pageMenu=useProjectPageMenu(selected?saved.find(project=>project.key===key):undefined,bots,repo?.state==='loaded'||repo?.state==='failed',home?()=>showHomeSettings(true):undefined)
 const history=useCodingHistory(workspace)
 const refreshAll=()=>{list.reload();previewChats.reload();chats.reload();archivedChats.reload();if(searched)search.reload();if(coding){refreshPulls();repository.reload()}}
 // The label is HQ’s own. Nothing changes on GitHub.
 const closeWork=(profile:string,id:string,pull?:PullStatus)=>{
   if(!coding||repo?.state!=='loaded'||!pull)return undefined
   const closable=pull.items?['draft','open','none','unknown']:['draft','none','unknown']
   if(!pull.manual&&!closable.includes(pull.state))return undefined
   return {label:uiText(pull.manual?"Reopen":"Mark as closed"),icon:pull.manual?RotateCcw:CircleX,action:()=>{
     void window.hq.call('projectReviewChange',{kind:'mark',profile,id,closed:!pull.manual}).then(()=>recheckPulls({profile,id}),toast)
   }}
 }
 const flat=useHQ(s=>s.prefs.flatSessions)
 const onMac=useHQ(s=>s.host?.platform==='darwin')
 const show=useMemo(()=>details(p,flat),[p,flat])
 const singleBot=useMemo(()=>new Set(entries.map(entry=>entry.profile)).size===1,[entries])
 const today=useDayKey(dates.day)
 const render=({live,profile,row:r,id,archived,pinKey,pinned,pinnedAll,pinnedHere,waiting,busy,unread,excerpt,pull,main}:typeof entries[number])=>{
   const bot=botMap.get(profile)
   const ownerBot=faces&&bot
   const facts={waiting,busy,unread,archived,pull}
   const failing=coding&&failingChecks(facts),ready=coding&&readyToMerge(facts)
   // A chat pinned everywhere unpins everywhere. Otherwise the project's own pin applies when it is on.
   const pinHere=pinnedHere||!pinnedAll&&localPins?()=>save({projectPins:{...record(get().prefs.sessionPrefs.projectPins),
     [key]:toggle(stringList(record(get().prefs.sessionPrefs.projectPins)[key]),pinKey)}}):undefined
   // The same words the review sends, offered on the row itself when the checks settled.
   const wanted=!readOnly&&online&&!archived&&(ready||failing)&&pull?pullRequestWords(pull):{}
   const request=ready&&wanted.merge?{words:wanted.merge,icon:GitMerge,label:'Ask %@ to merge',title:mergeTitle({state:'open',number:pull?.number,failed:false},bot?.name||profile,busy,uiText)}
     :failing&&wanted.fix?{words:wanted.fix,icon:Wrench,label:'Ask %@ to fix checks',title:uiText('Ask %@ to fix checks').replace('%@',()=>bot?.name||profile)}:undefined
   const askBot=request&&(()=>confirmRequest({profile,id:r.id,title:request.title,words:request.words,row:projectListRow(r)}))
   const askLabel=request&&uiText(request.label).replace('%@',()=>bot?.name||profile)
   const past=coding&&bot&&!main?()=>history.open({bot,project:key,row:{id:r.id,title:r.title??'',started_at:r.started_at??null,git_branch:r.git_branch},pull,working:busy}):undefined
   const context=!bot||main||isTaskRow(projectListRow(r))?undefined:(e:React.MouseEvent<HTMLButtonElement>)=>menu.open(e,bot,
     {...projectListRow(r),pinned:pinnedAll,unread,running:busy},shortcutAction(bot,r.id),archived,[],{
       done:{label:uiText(archived?"Mark as not done":"Mark as done"),icon:archived?Undo2:Check,action:()=>void markDone(profile,r,!archived).catch(toast)},
       pin:pinHere&&{label:uiText(pinnedHere?"Unpin from project":"Pin in project"),icon:pinnedHere?PinOff:Pin,action:pinHere},
       mark:closeWork(profile,r.id,pull),
       extra:[...(askBot?[{label:askLabel+'…',icon:request.icon,action:askBot}]:[]),...(past?[{label:uiText('Session history'),icon:History,action:past}]:[])],
     })
   const marked=coding&&drawsPullMark(pull)
   const title=listedChatTitle(r,threads[keyFor(profile,r.id)]?.title)
   const app=chatOriginApp(r)
   const snippet=excerpt||live||show.includes('preview')&&sessionPreview(r)
   const word=findText.split(/\s+/).find(part=>searchText(excerpt||title).includes(searchText(part)))??''
   const preview=snippet!==title&&snippet
   const working=busy&&!waiting
   const summary=[waiting&&'Needs you',unread&&'Unread',!!findText&&archived&&uiText('Archived'),pinned&&'Pinned',!singleBot&&'@'+profile,branch&&r.git_branch,coding&&!waiting&&!working&&pullLine(pull,failing)].filter(Boolean).join(' · ')
   const time=millis(r.last_active??r.started_at)
   const stamp=show.includes('updated')&&time&&Number.isFinite(new Date(time).getTime())
     ? (dates.day.format(time)===today?dates.clock:dates.date).format(time):''
   return <div className="session-pair project-chat" key={id} data-chat={id}>
     <button {...(archived?undefined:fileSpring({profile,sid:r.id},()=>selectBot(profile,r.id,false,undefined,workspace)))} className="session-conversation project-conversation" aria-current={active?.profile===profile&&active.sid===r.id||undefined}
       aria-description={singleBot?'@'+profile:undefined} data-unread={unread||undefined} onClick={()=>void selectBot(profile,r.id,false,undefined,workspace)}
       onContextMenu={context} onKeyDown={context?keyboardContext:undefined}>
       {ownerBot?<Face bot={ownerBot} size={faceSize.inline} still />:!workspace&&<MessageSquare size={17} className="muted"/>}
       <span className="session-copy">
         <span className="session-subject ellipsis"><MutedBot profile={profile}/><ChatColor id={resolveSessionColorKey(colorMap, profile, r.id, host, isLegacyColorUnambiguous(host, totalBots))}/>{app&&<PlatformMark source={app} named/>}{highlightMatch(title,word)}</span>
         {stamp&&<time dateTime={new Date(time).toISOString()}>{stamp}</time>}
         {(working||summary||preview)&&<span className="session-summary ellipsis">
           {working&&<><SessionWorking/>{(summary||preview)&&' · '}</>}
           {summary}{preview&&<>{summary&&' · '}<span className="session-preview">{highlightMatch(preview,word)}</span></>}
         </span>}
       </span>
     </button>
     {marked&&<ProjectReview project={key} profile={profile} chat={r} pull={pull} ready={ready} failing={failing} working={busy}/>}
     <div className="project-actions">
       {askBot&&<Button plain icon={request.icon} size={15} label={askLabel+': '+title} onClick={askBot}/>}
       {past&&<Button plain icon={History} size={15} label={uiText('Session history')+': '+title} onClick={past}/>}
       {!marked&&(branch||r.git_branch||shownFolder(key))&&<ProjectReview project={key} profile={profile} chat={r} working={busy}/>}
       {pinHere&&<Button plain icon={pinnedHere?PinOff:Pin} size={15} label={(pinnedHere?'Unpin from project: ':'Pin in project: ')+title} data-act="pin"
         onClick={()=>{keepFocus.current={id,act:'pin'};pinHere()}}/>}
       {!readOnly&&<Button plain icon={archived?Undo2:Check} size={15} label={(archived?'Mark not done: ':'Mark done: ')+title} data-act="done"
         onClick={()=>{keepFocus.current={id,act:'done'};void markDone(profile,r,!archived).catch(toast)}}/>}
     </div>
   </div>
 }
 const markDone=async(profile:string,row:typeof entries[number]['row'],archive:boolean)=>{
   // A note this Mac kept on its own has nothing to restore on the gateway.
   // A chat archived a moment ago may not be in the archive list yet.
   if(archive||row.archived||sessionListMarks(profile)[row.id]?.archived){
     // The done list alone doesn't say which project a chat was in, and this one may not have been saved yet.
     if(archive&&!home&&!hq)pref({projectMembership:{...get().prefs.projectMembership,[JSON.stringify([profile,row.id])]:key}})
     if(!await changeSession(profile,projectListRow(row),archive?'archive':'restore',{done:archive}))return
     if(!archive)toast(uiText('Back in Active'))
   }
   const id=JSON.stringify([key,profile,row.id])
   if(id in (get().prefs.projectDone??{}))pref({projectDone:withoutSavedDone(get().prefs.projectDone,[id])})
 }
 // Older versions kept Done on this Mac alone. Archive those chats once, so every device agrees.
 const moving=useRef(false)
 const [round,again]=useState(0)
 const tried=useRef(new Set<string>())
 useEffect(()=>{
   if(!done||readOnly||moving.current)return
   // CRITICAL INVARIANT: Never auto-archive or prune projectDone until BOTH authoritative
   // active+unread data AND archive data for that profile have resolved.
   const authoritative=(profile:string)=>
     chats.value?.results.get(profile)?.owner===key&&
     !chats.value.results.get(profile)?.provisional&&
     archivedChats.value?.results.get(profile)?.owner===key
   const seen=entries.filter(e=>!e.provisional&&authoritative(e.profile)&&e.id in done)
   const settled=seen.filter(e=>!done[e.id]||e.row.archived).map(e=>e.id)
   if(settled.length)return pref({projectDone:withoutSavedDone(done,settled)})
   const next=seen.find(e=>!e.waiting&&!e.busy&&!e.unread&&!tried.current.has(e.id)&&
     !(active?.profile===e.profile&&active.sid===e.row.id)&&!hasSessionDraft(keyFor(e.profile,e.row.id),threads[keyFor(e.profile,e.row.id)]))
   if(!next)return
   moving.current=true
   tried.current.add(next.id)
   // The open chat, or one with a draft, keeps its note and is tried again on the next visit.
   void markDone(next.profile,next.row,true).catch(()=>{}).finally(()=>{moving.current=false;again(n=>n+1)})
 },[entries,done,readOnly,round,chats.value,archivedChats.value,key])
 const pages=Array.from(chats.value?.results.values()??[])
 const archivePages=Array.from(archivedChats.value?.results.values()??[])
 const partial=!!chats.value?.failures.length||pages.some(r=>r.partial)
 const canLoad=limit<500&&(pages.some(r=>r.more)||archivePages.some(r=>r.more))
 const older=useRef<HTMLButtonElement>(null)
 const loadingMore=pages.some(r=>r.limit!==limit)
 // Return opens the first project, or the first chat of an open one.
 const openProjectMatch=useOpenFirst(pageRoot,term,'.project-directory .row:is(button)',!filtered.length&&list.pending?'searching':'done')
 const openChatMatch=useOpenFirst(pageRoot,findText,'.project-conversation',entries.length?'done':findText!==searched||search.pending?'searching':'done')
 const [enter,sendEnter]=useState(0)
 const submitChat=()=>{submitFind(findText);if(everywhere)sendEnter(n=>n+1);else openChatMatch()}
 const nextPage=()=>more(Math.min(limit+50,500))
 useEffect(()=>{
   const button=older.current
   if(!button||findText||partial||loadingMore||!canLoad)return
   // A folder can have more history but no more matching chats. Only auto-load
   // on entry from below the viewport, never repeatedly on a short list.
   let below=false
   const observer=new IntersectionObserver(([entry])=>{
     if(entry.isIntersecting&&below){
       observer.disconnect()
       nextPage()
     }
     below=!entry.isIntersecting&&entry.boundingClientRect.height>0
   })
   observer.observe(button)
   return ()=>observer.disconnect()
 },[key,canLoad,limit,partial,loadingMore,findText])
 const star = useCallback((id: string) => {
   const current = stringList(get().prefs.sessionPrefs.favoriteProjects)
   pref({sessionPrefs:{...get().prefs.sessionPrefs,favoriteProjects:toggle(current,id)}})
 }, [])
 const openProject = useCallback((id: string) => {
   previous.current={id,top:directory.current?.scrollTop??0}
   pick(id); more(32); fail(''); ask(false)
 }, [pick])
 const switchProject = (id: string) => { pick(id); more(32); fail(''); ask(false) }
 const mutedProjects = record(p.projectNotify)
 const updated = useCallback((time: number) => (dates.day.format(time) === today ? dates.clock : dates.date).format(time), [dates, today])
 const showMenu = useRef<(e: React.MouseEvent<HTMLElement>, id: string) => void>(() => {})
 showMenu.current = (e, id) => {
   const item = placed.find(item => item.key === id)
   if (!item) return
   e.preventDefault()
   actions.show({trigger: e.currentTarget, x: e.clientX, y: e.clientY}, projectTarget(item.key===homeProject?{...item,project:undefined}:item, current))
 }
 const onMenu = useCallback((e: React.MouseEvent<HTMLElement>, id: string) => showMenu.current(e, id), [])
 const projectRow = ({key: id, project}: {key: string; project: SavedProject}) => (
   <ProjectRow
     key={id}
     project={project}
     favorite={favoriteSet.has(id)}
     archived={archivedProjects.has(id)}
     status={rowStatus.get(id)}
     updated={updated}
     muted={mutedProjects[id] === 'mute'}
     onOpen={openProject}
     onStar={star}
     onMenu={onMenu}
   />
 )
 const reorder = () => actions.reorder(new Map(current.map(item => [item.key, item.time])))
 const page = placed.find(item => item.key === key)
 // A project of HQ's own Bots can be deleted on another device while it is open here.
 const wasOpen = useRef('')
 useEffect(() => {
   if (page) { wasOpen.current = key; return }
   if (!hq || !key || home || wasOpen.current !== key || !list.value || list.pending || list.value.failures.length) return
   wasOpen.current = ''
   pick('')
   toast(uiText('This project was deleted.'))
 }, [hq, key, home, page, list.value, list.pending])
 const [showArchived,toggleArchived]=useState(false)
 const archivedRows=useMemo(()=>showArchived&&!term?placed.filter(item=>archivedProjects.has(item.key)):[],[showArchived,term,placed,archivedProjects])
 // Earlier versions archived with Hermes’ own switch. Those projects open in Projects, where they can be restored.
 const olderArchived=useMemo(()=>{
   const known=new Set(saved.map(project=>project.key))
   return [...new Map([...(list.value?.results??[])].flatMap(([profile,value])=>value.projects
     .filter(item=>item.archived&&!known.has(projectKey(item,profile))).map(item=>[projectKey(item,profile),{profile,item}] as const))).values()]
 },[list.value,saved])
 const olderShown=olderArchived.filter(({item,profile})=>term
   ?[projectKey(item,profile),item.name,item.description,profile].some(text=>text?.toLowerCase().includes(term)):showArchived)
 const anyArchived=olderArchived.length>0||saved.some(project=>archivedProjects.has(project.key))
 const createProject = <Button icon={Plus} plain label={uiText("New project")} disabled={readOnly}
   onClick={() => hq ? modal('newProject') : openAgent('projects', 'new', bot.id)}/>
 const listActions = <span className="project-list-actions">
   <Button icon={Activity} plain size={16} label={uiText(activeFirst ? "Active projects pinned to top" : "Keep active projects at top")} aria-pressed={activeFirst} onClick={toggleActiveFirst}/>
   {current.length > 1 && <Button icon={ArrowUpDown} plain size={16} label={uiText("Reorder projects…")} onClick={reorder}/>}
   {anyArchived && <Button icon={Archive} plain size={16} label={uiText(showArchived ? "Hide archived projects" : "Show archived projects")} aria-pressed={showArchived} onClick={() => toggleArchived(on => !on)}/>}
   {createProject}
 </span>
 return <div className="library other-sessions project-chats" ref={pageRoot}>
  {actions.view}{menu.view}{pageMenu.view}{history.view}
  {homeSettings&&home&&<HomeSettings id={homeProject} close={()=>showHomeSettings(false)}/>}
  <Feedback {...list} loading={list.loading && !saved.length}/>
  <SavedCopy at={savedSince(list.value?.results.values() as Iterable<{savedAt?:number}>|undefined)} reload={list.reload}/>
  {key&&list.value&&!selected&&!list.pending&&<p className="session-index-note" role="status">{uiText("Project unavailable. Choose another project or refresh the list.")}</p>}
  {!!list.value?.failures.length&&<p className="session-index-note">Couldn’t load projects for {list.value.failures.map(v=>'@'+v).join(', ')}.</p>}
  {!selected?<><Query q={q} change={write} submit={openProjectMatch} hint={uiText("Search projects")} refresh={()=>{list.reload();reloadOwners()}}/>
   <div className="directory-list" ref={directory}>
    {starred.length > 0 && <Section className="project-directory" title={uiText("Favorites")} action={listActions}>
      {starred.map(projectRow)}
    </Section>}
    {(!starred.length || others.length > 0) && <Section className="project-directory" title={uiText("Projects")} action={!starred.length && listActions}>
      {others.map(projectRow)}
      {list.value && !list.pending && !filtered.length && !olderShown.length && <Row>{uiText(term ? "No matching projects."
        : saved.length ? hq ? "No active projects. Search for an archived project by name to restore it." : "No active projects. Search for an archived project by name or folder to restore it."
        : hq ? "No projects yet. Create one to keep related chats together."
        : "No projects yet. Create one to keep related chats and files together.")}</Row>}
    </Section>}
    {archivedRows.length + olderShown.length > 0 && <Section className="project-directory" title={uiText("Archived")}>
      {archivedRows.map(projectRow)}
      {olderShown.map(({profile,item}) => <Row key={projectKey(item,profile)} leading={<ProjectLook id={projectKey(item,profile)}/>}
        detail={uiText('Archived') + ' · @' + profile} action={() => openAgent('projects','view:'+item.id,profile)}>{item.name}</Row>)}
    </Section>}
   </div>
  </>:<>
   <div className="project-heading">
     <Button autoFocus plain data-page-back label={uiText("Back to projects")} icon={ChevronLeft} onClick={()=>pick('')}/>
     {home?<House size={20} className="muted" aria-hidden="true"/>:<ProjectIconButton key={key} id={key} name={selected.item.name}/>}
     <span role="heading" aria-level={3} className="project-switch"><ProjectSwitcher current={page?.project??{key,name:selected.item.name,holders:[]}} projects={current.map(item=>item.project)} open={switchProject}/></span>
     {onMerge&&!hq&&!coding&&<Button label={uiText("Refresh merge status")} plain icon={RefreshCw} size={15} disabled={merged.pending} onClick={merged.reload}/>}
     {!readOnly&&<button className="project-new" aria-label={'New chat in '+selected.item.name} title={'New chat in '+selected.item.name}
       disabled={recording||archivedProjects.has(key)} onClick={()=>home?scope?startDraft(scope.id,'',undefined,workspace):workspace?openSessionDraft():startDraft(bot.id):workspace&&page?actions.startChat(page.project,scope?.id):start(scope?.id??choice)}><Plus size={15}/>{uiText("New chat")}</button>}
     {page&&<Button plain size={16} icon={Ellipsis} aria-haspopup="menu" label={uiText("Project actions")}
       onClick={e=>actions.show(anchor(e,false,true),projectTarget(home?{...page,project:undefined}:page,current),pageMenu.actions())}/>}
   </div>
   {home&&<p className="project-status">{uiText('No project')}</p>}
   {page&&!home&&!hq&&<ProjectFolder project={page.project} coding={coding} visible={visible} bots={bots} linked={repo?.state==='loaded'?repo.linked:undefined}
     refresh={()=>{refreshPulls();repository.reload()}}/>}
   <Query q={find} change={writeFind} submit={submitChat} hint={uiText("Search this project")}
     refresh={refreshAll}/>
   {!!findText&&<SearchScope label={uiText("This project")} wide={everywhere} change={widen}/>}
   {everywhere&&findText?<AllChats workspace={workspace} visible={visible} wide={find} enter={enter}/>:<>
   {!!chats.value&&<div className="project-filters"><ProjectBotFilter bots={projectProfiles} chosen={scope} pick={id=>scopeTo(id?{key,bot:id}:undefined)}/>
    <ProjectStatusBar coding={coding} counts={counts} filter={filter} pick={next=>pickFilter(next&&{key,filter:next})}/></div>}
   {health&&<CodingNote health={health} readOnly={!!readOnly} retry={()=>{refreshPulls();repository.reload()}} repository={pageMenu.openRepository}/>}
   {failure&&<p role="alert">{errorWords(failure)}</p>}
   {choosing&&<Section title={uiText("Choose a Bot")}>{[...holders].map(profile=><Row key={profile} action={()=>start(profile)}>Start with @{profile}</Row>)}</Section>}
   {search.pending&&<p role="status" className="session-index-note">{uiText("Searching messages…")}</p>}
   {search.partial&&<p role="status" className="session-index-note">{uiText("Some Bots couldn’t search every chat. Refresh to try again.")}</p>}
   {sections.map(({id,title,entries:rows},_,all)=><ProjectChats key={key+id} count={rows.length} folds={coding&&(id==='shipped'||id==='done')&&!filter&&!findText} open={doneOpen} show={openDone}
     title={title&&(coding||all.length>1||id!=='active'&&id!=='pinned')?sectionLabel(title):''}>{rows.map(render)}</ProjectChats>)}
   {!!filter&&!!entries.length&&!sections.length&&<p className="session-index-note" role="status">{uiText("No matching chats.")}</p>}
   {/* An older Hermes has no archive list. This Mac still knows what was archived from here. */}
   {archivePages.some(r=>r.failed)&&<p role="status" className="session-index-note">{uiText(onMac?"Done only shows chats archived on this Mac.":"Done only shows chats archived on this computer.")}</p>}
   <Feedback {...chats} loading={chats.loading && !rowsByProfile.size} error={partial?'Some project chats could not be loaded.':undefined}/>
   {findText?!entries.length&&!search.pending&&findText===searched&&<p className="session-index-note" role="status">{uiText("No matching chats in this project.")}</p>
     :chats.value&&!chats.pending&&!partial&&!entries.length&&!canLoad&&<p className="session-index-note" role="status">{uiText("No chats in this project yet.")}</p>}
   {!!merged.value?.failures.length&&<p className="session-index-note">Merge status unavailable for {merged.value.failures.map(v=>'@'+v).join(', ')}.</p>}
   {canLoad&&!findText&&<button ref={older} className="project-older" disabled={loadingMore} onClick={nextPage}>
     {loadingMore?'Loading older chats…':'Older chats'}<ChevronDown size={14}/>
   </button>}
   </>}
  </>}
 </div>
}
