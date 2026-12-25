import { uiText } from '../shared/localization'
import { useBotTasks } from './useTaskChats'
import { isTaskRow } from '../shared/taskChatIndex'
import { chatWorking } from '../shared/kanbanCards'
import { threadMeta } from '../threadViews'
import {useBotDirectory} from './botDirectory'
import {ordinaryChat,primaryChat} from '../shared/sessionVisibility'
import {memo,useLayoutEffect,useRef,useState,type KeyboardEvent,type MouseEvent} from 'react'
import {Archive,ArrowRight,Bot as BotMark,Mail,MailOpen,MinusCircle,Pin,PinOff,Plus} from 'lucide-react'
import {navigate,hasUnread,newChat,openInspectorTab,selectBot,set,toast,useHQ} from '../store'
import {keyFor,millis,storedId} from '../shared/identity'
import {short} from '../shared/messages'
import {cleanPreviewText} from '../hq/bot-preview'
import {lastShownMessage} from '../shared/chatPreview'
import type {Bot,Thread} from '../shared/types'
import {dismissTab,rememberTabs,selectTabs,tabOrder,type ChatTab,type TabOrder} from '../shared/chatTabs'
import {changeSession,sessionListMarks,type SessionRow,type SideAction} from '../sessionActions'
import {useSessionChanges} from '../sessionChanges'
import {fileSpring} from '../fileSpring'
import {anchor,Menu,type Action,type MenuPoint} from './ui'
import './ChatTabs.css'

const orders=new Map<string,TabOrder>()
const openTabs=(profile:string)=>{
 if(!orders.has(profile))orders.set(profile,tabOrder())
 return orders.get(profile)!
}
function sortTime(r:SessionRow){return millis(r.last_active_at??r.started_at)}
function preview(text:string|undefined){return short(cleanPreviewText(text),120)}
// The tabs rerender on keystrokes and network changes. Reuse the settled
// preview until that chat receives a new row array.
const tabPreviews=new WeakMap<Thread['rows'],string>()
function tabPreview(rows:Thread['rows']){
 const saved=tabPreviews.get(rows)
 if(saved!==undefined)return saved
 const detail=preview(lastShownMessage(rows,true)?.text)
 tabPreviews.set(rows,detail)
 return detail
}
function tabTitle(tab:ChatTab){
 return [tab.title,tab.needs?'Needs you':tab.working?'Working…':tab.unread?'Unread':'',tab.detail].filter(Boolean).join('\n')
}
function Dot({tab}:{tab:ChatTab}){
 const state=tab.needs?'Needs you':tab.working?'Working':tab.unread?'Unread':''
 if(!state)return null
 return <span className={'chat-tab-dot '+(tab.needs?'needs':tab.working?'working':'unread')} role="img" aria-label={state}/>
}
function move(e:KeyboardEvent<HTMLElement>){
 if(e.altKey||e.metaKey||e.ctrlKey||e.shiftKey)return
 const rows=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-chat]'))
 const i=rows.indexOf(e.target as HTMLButtonElement)
 if(i<0)return
 const n=rows.length
 const map:Record<string,number>={Home:0,End:n-1,ArrowLeft:(i+n-1)%n,ArrowRight:(i+1)%n}
 if(!Object.hasOwn(map,e.key))return
 e.preventDefault()
 e.stopPropagation()
 rows[map[e.key]].focus()
}

// The open chat streams many times a second. Only its identity matters here.
export const ChatTabs=memo(function ChatTabs({bot,sid}:{bot:Bot;sid?:string}){
 const profile=bot.id
 const key=useHQ(s=>s.key)
 const online=useHQ(s=>s.status==='online')
 const readonly=useHQ(s=>!!s.host?.readOnly)
 const threads=useHQ(threadMeta)
 const cards=useHQ(s=>s.chatCards)
 const tasks=useBotTasks(profile)
 const sideUnread=useHQ(s=>s.sideUnread.get(profile))
 const unread=useHQ(s=>hasUnread(bot,s.prefs))
 const {pending,busy}=useSessionChanges()
 const [menu,open]=useState<{id:string;at:MenuPoint}>()
 const [,refresh]=useState(0)
 const track=useRef<HTMLDivElement>(null)
 const current=key===keyFor(profile)?undefined:sid
 const order=openTabs(profile)
 const directory=useBotDirectory(profile,online,bot.lastActive)
 const marks=sessionListMarks(profile)
 const listed=new Map<string,SessionRow>()
 const main=threads[keyFor(profile)]
 const blocked=new Set(pending.filter(p=>p.profile===profile).map(p=>p.sid))
 const ignore=(r:SessionRow)=>!ordinaryChat(r)||r.source==='bot_room'||primaryChat(r,bot.session,main?.sid)
 for(const row of directory?.rows??[]){
   const id=storedId(row)
   if(id&&!ordinaryChat(row))blocked.add(id)
   if(!id||id===main?.sid||id===bot.session||ignore(row)||blocked.has(id))continue
   listed.set(id,{...listed.get(id),...row})
 }
 for(const row of tasks??[]){
   if(!ignore(row)&&!blocked.has(row.id))listed.set(row.id,row)
 }
 const all=new Map<string,ChatTab>()
 for(const [id,row] of listed){
   const local=threads[keyFor(profile,id)]
   if(blocked.has(id)||local?.archived||!ordinaryChat({id,source:local?.source||marks[id]?.source}))continue
   all.set(id,{id,title:isTaskRow(row)?row.title:local?.title||row.title||'Untitled chat',working:(!!local?.running||row.running)||chatWorking(cards,local,id,row.id,row.session_id),
    needs:!!local?.prompts.length,unread:current!==id&&!!(sideUnread?.has(id)||local?.unread||(row.unread??marks[id]?.unread)),
    pinned:!!(row.pinned??marks[id]?.pinned),at:(isTaskRow(row)&&local?.rows.at(-1)?.time)||sortTime(row),
    detail:local?.rows.length?tabPreview(local.rows):preview(row.last_reply??row.preview??undefined)})
 }
 // The loaded chat may be older than the picker page, or created just now.
 for(const local of Object.values(threads)){
   const id=local.sid
   if(!id||!ordinaryChat({id,source:local.source||marks[id]?.source})||!local.requested||local.profile!==profile||local.archived||blocked.has(id)||all.has(id)||
     (id!==current&&!local.running&&!chatWorking(cards,local)&&!local.unread&&!order.kept.has(id)))continue
   all.set(id,{id,title:local.title||'New chat',working:local.running||chatWorking(cards,local),needs:!!local.prompts.length,
    unread:current!==id&&!!(local.unread||sideUnread?.has(id)),pinned:!!marks[id]?.pinned,at:local.rows.at(-1)?.time??0,detail:tabPreview(local.rows)})
 }
 const selection=selectTabs([...all.values()],current,order)
 const {tabs}=selection
 const position=JSON.stringify(tabs.map(tab=>tab.id))
 useLayoutEffect(()=>{
   if(directory||!online)rememberTabs(order,selection)
 })
 useLayoutEffect(()=>{
   track.current?.querySelector('[aria-current="true"]')?.scrollIntoView({inline:'nearest',block:'nearest'})
 },[position,current])
 if(!all.size&&!current)return null
 const mainTab:ChatTab={id:'',title:bot.name,working:!!main?.running||chatWorking(cards,main,bot.session),needs:!!main?.prompts.length,
   unread:key!==keyFor(profile)&&unread,pinned:true,at:bot.lastActive,detail:preview(bot.preview)}
 const onMain=key===keyFor(profile)
 const switchTo=(id?:string)=>{
   if(id?id===current:onMain)return
   void selectBot(profile,id)
 }
 const context=(e:MouseEvent<HTMLElement>,id:string)=>{
   e.preventDefault()
   open({id,at:anchor(e)})
 }
 function actions(id:string):Action[]{
   const row=listed.get(id),tab=all.get(id)
   if(!tab)return []
   const canChange=!!row&&!isTaskRow(row)&&online&&!readonly&&!busy.includes(keyFor(profile,id))
   const change=(type:SideAction)=>{if(row)void changeSession(profile,row,type).then(()=>{
     const thread=keyFor(profile,id)
     if(type==='read'||type==='unread')set(s=>s.threads[thread]?{threads:{...s.threads,[thread]:{...s.threads[thread],unread:type==='unread'}}}:{})
   }).catch(toast)}
   if(row&&isTaskRow(row))return [
     {label:uiText("Open task"),icon:BotMark,action:()=>navigate('tasks',profile,row.task_id)},
     {label:uiText("Remove from tabs"),icon:MinusCircle,disabled:tab.working||tab.needs||tab.unread||current===id,
       action:()=>{dismissTab(order,id);refresh(n=>n+1)}}
   ]
   return [
    {label:tab.pinned?uiText("Unpin chat"):uiText("Pin chat"),icon:tab.pinned?PinOff:Pin,disabled:!canChange||tab.working||tab.needs,action:()=>change(tab.pinned?'unpin':'pin')},
    {label:tab.unread?uiText("Mark as read"):uiText("Mark as unread"),icon:tab.unread?MailOpen:Mail,disabled:!canChange||tab.working||tab.needs,action:()=>change(tab.unread?'read':'unread')},
    {label:uiText("Archive chat"),divider:true,icon:Archive,disabled:!canChange||tab.working||tab.needs,action:()=>change('archive')},
    {label:uiText("Remove from tabs"),icon:MinusCircle,divider:true,disabled:tab.working||tab.needs||tab.pinned||tab.unread||current===id,
      action:()=>{dismissTab(order,id);refresh(n=>n+1)}}
   ]
 }
 return <div className="chat-tabs" role="group" aria-label={'Chat tabs for '+bot.name} onKeyDown={move}>
    <button className="chat-tab main-tab" data-chat="" title={tabTitle(mainTab)} {...fileSpring({profile},()=>selectBot(profile))} aria-current={onMain} onClick={()=>switchTo()}>
      <BotMark size={15}/><Dot tab={mainTab}/><span className="ellipsis">{uiText("Bot Chat")}</span>
    </button>
    <div className="chat-track" ref={track} onWheel={e=>{
      const el=e.currentTarget
      if(!e.deltaX&&el.scrollWidth>el.clientWidth)el.scrollLeft+=e.deltaY
    }}>
      {tabs.map(tab=><button key={tab.id} data-chat={tab.id} {...fileSpring({profile,sid:tab.id},()=>selectBot(profile,tab.id))} className="chat-tab" title={tabTitle(tab)}
        aria-haspopup="menu" aria-expanded={menu?.id===tab.id} aria-current={current===tab.id}
        onContextMenu={e=>context(e,tab.id)}
        onKeyDown={e=>{if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){
           e.preventDefault()
           const r=e.currentTarget.getBoundingClientRect()
           open({id:tab.id,at:{x:r.left,y:r.bottom+6}})
        }}}
        onClick={()=>switchTo(tab.id)}><Dot tab={tab}/><span className="ellipsis">{tab.title}</span></button>)}
    </div>
    <button className="chat-tabs-all" onClick={()=>openInspectorTab('sessions')} title={uiText("Show all chats in the inspector")}>{uiText("All")} {all.size}{directory?.more?'+':''}<ArrowRight size={13}/></button>
    {!readonly&&<button className="chat-tabs-new" onClick={newChat} aria-label={uiText("Start a new chat")} title={uiText("New chat")}><Plus size={16}/></button>}
    {menu&&all.has(menu.id)&&<Menu at={menu.at} items={actions(menu.id)} close={()=>open(undefined)}/>}
 </div>
})
