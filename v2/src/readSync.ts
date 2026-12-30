import { windowHidden, onVisibilityChange, offVisibilityChange } from './windowVisibility'
import type {State,Preferences} from './store'
import type {DesktopEvent} from './shared/types'
import {syncConnectionChanged} from './sync'
import {keyFor} from './shared/identity'
import {isForeground} from './shared/notifications'
import {readChoice,type LocalRead} from './shared/readMark'
import {isRemote} from './shared/availability'
// Reading a remote Bot's existing receipt is independent of permission to publish local changes.
const sharing=(s:State)=>s.prefs.synced.includes('sessions')&&!!s.host&&s.host.engine!=='openclaw'&&!s.host.readOnly
const enabled=(s:State)=>sharing(s)||(isRemote(s.host)&&s.host?.engine!=='openclaw')
export function localMark(state:State,profile:string,unread:boolean,force=false):Partial<Preferences>{
 if(!enabled(state))return {}
 const bot=state.bots.find(b=>b.id===profile)
 if(!bot?.session||bot.members)return {}
 const old=state.prefs.readMarks[profile]
 const previous=old?.sid===bot.session?old:undefined
 const top=state.threads[keyFor(profile)]
 const through=Math.max(bot.lastActive,top?.sid===bot.session?top.rows.at(-1)?.time??0:0)
 if(!sharing(state)){
   // A local choice wins over repeat polls of the same gateway receipt.
   return {readMarks:{...state.prefs.readMarks,[profile]:{sid:bot.session,watermark:previous?.watermark,local:{through,unread}}}}
 }
 if(!unread&&(!through||!force&&(previous?.watermark??0)>=through&&!previous?.owed))return {}
 if(previous?.owed?.through===through&&previous.owed.unread===unread)return {}
 return {readMarks:{...state.prefs.readMarks,[profile]:{...previous,sid:bot.session,owed:{through,unread}}}}
}

export function startReadSync(get:()=>State,save:(p:Partial<Preferences>)=>void,
 subscribe:(f:(s:State,old:State)=>void)=>()=>void){
 let stop=false,active=false,retry=false,generation=0
 let timer:ReturnType<typeof setTimeout>|undefined
 // Support can differ across profile gateways. A missing field on one
 // session says nothing about a neighbor, or about a replacement socket.
 type Probe={sid:string;at:number;due:number;owed?:LocalRead['owed'];unsupported?:boolean;pending:boolean}
 const last=new Map<string,Probe>()
 const offline=new Set<string>()
 const ok=()=>!stop&&enabled(get())&&get().status==='online'&&!offline.has('default')
 function schedule(after=450){
  clearTimeout(timer)
  if(!ok())return
  if(active){retry=true;return}
  if(Number.isFinite(after))timer=setTimeout(()=>void run(),Math.max(0,after))
 }
 async function run(){
  if(!ok())return
  active=true
  const started=generation,round=Date.now()
  let next=Infinity
  const q=get().bots.filter(b=>b.session&&!b.members&&!b.hidden)
   .sort((a,b)=>Number(!!get().prefs.readMarks[b.id]?.owed)-Number(!!get().prefs.readMarks[a.id]?.owed))
  const present=new Set(q.map(b=>b.id))
  for(const profile of last.keys())if(!present.has(profile))last.delete(profile)
  async function work(){
   while(q.length&&ok()&&started===generation&&!retry){
    const bot=q.shift()!
    const profile=bot.id,sid=bot.session!
    if(offline.has(profile))continue
    const before=get().prefs.readMarks[profile]
    const old=before?.sid===sid?before:undefined
    const intent=sharing(get())?old?.owed:undefined
    if(!intent&&windowHidden())continue
    const previous=last.get(profile)
    const at=Date.now()
    if(previous?.sid===sid&&(!intent||previous.owed===intent)&&previous.due>at){
     next=Math.min(next,previous.due)
     continue
    }
    const latest=get().bots.find(b=>b.id===profile)
    if(latest?.session!==sid||latest.hidden||latest.members)continue
    const probe:Probe={sid,at,due:round+60000,owed:intent,pending:true}
    last.set(profile,probe)
    try{
     const result=await window.hq.call('readMark',{profile,sid,intent})
     const s=get()
     const fresh=s.bots.find(b=>b.id===profile)
     if(!ok()||last.get(profile)!==probe||fresh?.session!==sid||fresh.hidden||fresh.members)continue
     if(s.prefs.readMarks[profile]!==before){retry=true;continue}
     // Preserve both the local decision and the last confirmed watermark.
     // A new decision, manual sync or reconnect bypasses the cooldown.
     if(result.unsupported){
       probe.unsupported=true
       probe.due=round+300000
       continue
     }
     // Only a chat the person can actually see overrides an older remote read mark.
     const inFront = isForeground(keyFor(profile), s, !windowHidden() && document.hasFocus())
     const local=!sharing(s)&&old?.local
     const preserve=local && (old?.watermark===undefined||old.watermark===result.watermark)
       && Math.max(fresh.lastActive,result.activity)<=local.through
     const action=preserve?undefined:readChoice(result,fresh.lastActive,inFront,old?.watermark,fresh.unreadAt)
     const item:LocalRead={sid,watermark:result.watermark,...(preserve&&local?{local}:{})}
     const change:Partial<Preferences>={}
     if(action==='read'){
       if(s.prefs.unread.includes(profile))change.unread=s.prefs.unread.filter(v=>v!==profile)
       const time=Math.max(fresh.lastActive,result.activity)
       if(time>(s.prefs.seen[profile]??0))change.seen={...s.prefs.seen,[profile]:time}
     }
     // Newer activity does not make the chat in front unread: its reply shows
     // there, and tool or helper work often moves the gateway's time alone.
     // The gateway keeps its own mark, so nothing unseen is reported as read.
     if((result.moved&&!inFront||action==='unread')&&!s.prefs.unread.includes(profile))change.unread=[...s.prefs.unread,profile]
     if(!old||old.owed||old.local!==item.local||item.watermark!==old.watermark)change.readMarks={...s.prefs.readMarks,[profile]:item}
     if(Object.keys(change).length)save(change)
    }catch{ /* Keep this account's pending mark for reconnect. */ }
    finally{
      probe.pending=false
      if(!windowHidden()||get().prefs.readMarks[profile]?.owed)next=Math.min(next,probe.due)
    }
   }
  }
  try{await Promise.all([work(),work()])}finally{
   active=false
   schedule(retry?450:Math.max(450,next-Date.now()))
   retry=false
  }
 }
 let events=enabled(get())?window.hq.listen(onEvent):undefined
 const off=subscribe((s,prev)=>{
   if(enabled(s)!==enabled(prev)){
     events?.()
     events=enabled(s)?window.hq.listen(onEvent):undefined
   }
   if(syncConnectionChanged(s,prev)||enabled(s)!==enabled(prev)||sharing(s)!==sharing(prev)){
     generation++
     last.clear()
     offline.clear()
     schedule()
   }
   if(s.prefs.synced!==prev.prefs.synced&&!s.prefs.synced.includes('sessions')&&Object.keys(s.prefs.readMarks).length){
     save({readMarks:{}});return
   }
   if(!ok())return
   if(s.bots!==prev.bots&&(prev.bots.length!==s.bots.length||s.bots.some((b,i)=>{
     const old=prev.bots[i]
     return b!==old&&(b.id!==old.id||b.session!==old.session||b.hidden!==old.hidden||!!b.members!==!!old.members)
   }))||
     s.prefs.readMarks!==prev.prefs.readMarks&&Object.entries(s.prefs.readMarks).some(([k,v])=>v?.owed&&prev.prefs.readMarks[k]!==v))schedule()
 })
 function onEvent(event:DesktopEvent){
   if(event.kind==='connection'){
     if(event.state!=='online'){
       offline.add(event.profile)
       if(event.profile==='default'){generation++;last.clear()}
       else last.delete(event.profile)
     }else{
       const disconnected=offline.delete(event.profile)
       // A fresh sign-in can replace a closed client without an offline
       // event. Keep a first probe that is itself opening a cold socket.
       if(event.profile==='default'){generation++;last.clear();schedule()}
       else if(disconnected||last.has(event.profile)&&!last.get(event.profile)?.pending){
         last.delete(event.profile)
         schedule()
       }
     }
   }else if(event.kind==='refresh'&&!event.jobs&&!event.rooms&&!event.tasks&&!event.projects&&!windowHidden()){
     // A sessions change is a positive hint only. A quiet transcript
     // cannot prove another device hasn't changed its read watermark.
     const probe=last.get(event.profile)
     if(probe?.due&&!probe.pending&&!probe.unsupported&&Date.now()-probe.at>=15000){probe.due=0;schedule()}
   }
 }
 const reload=()=>{last.clear();schedule()}
 const visibility=()=>schedule()
 window.addEventListener('hq.request.sync',reload)
 onVisibilityChange(visibility)
 schedule()
 return ()=>{
  stop=true;clearTimeout(timer);off();events?.()
  window.removeEventListener('hq.request.sync',reload)
  offVisibilityChange(visibility)
 }
}
