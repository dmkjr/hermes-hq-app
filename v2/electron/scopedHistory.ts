import type {Ops} from '../src/shared/types'
import type {CanonicalSessionListRow} from '../vendor/hermes/gateway-contract.generated'
import {hermesSessionId,record,string} from '../src/shared/identity'
import {cleanPreviewText} from '../src/hq/bot-preview'
import type {GatewayHttp} from './gatewayHttp'
import {ReadCache} from './readCache'

const flights=new WeakMap<GatewayHttp,ReadCache>()
function flightFor(service:GatewayHttp){
 let cache=flights.get(service)
 if(!cache){cache=new ReadCache();flights.set(service,cache)}
 return cache
}

// HTTP session summaries include lineage, pin and read state. Map only visible
// fields. A cached action or a response for another profile is never authority.
export async function scopedHistory(service:GatewayHttp,{profile,query,scope,cursor}:Ops['sessions'][0]):Promise<Ops['sessions'][1]>{
 if(!scope||!['archived','pinned','unread'].includes(scope)||!/^\d{1,10}$/.test(cursor??'0')||
   (query!=null&&(typeof query!=='string'||query.length>200)))throw Error('Refresh the list and try again.')
 const key=JSON.stringify([scope,cursor??'0',query??''])
 return flightFor(service).get('scoped',profile,key,0,async()=>{
  const text=query?.trim().toLowerCase(),seen=new Set<string>()
  const readReceipts: {sid:string;at:number}[]=[]
  const receipts=()=>readReceipts.length?{readReceipts}:{}
  const sessions:(CanonicalSessionListRow&{unread?:boolean; last_read_at?:number})[]=[]
  let offset=Number(cursor??0)
  const maxPages=scope==='unread'&&!text?2:6
  for(let page=0;page<maxPages;page++){
   const res=await service({profile,path:'/api/sessions',includeDefaultProfile:true,
     query:{order:'recent',archived:scope==='archived'?'only':'exclude',limit:'100',offset:String(offset)}})
   const rows=res.sessions
   if(!Array.isArray(rows)||record(res.storage)[profile]==='corrupt'||res.offset!==undefined&&res.offset!==offset)
     throw Error('Could not confirm this Bot’s history. Refresh and try again.')
   const total=Number.isSafeInteger(res.total)?Number(res.total):Infinity
   for(const raw of rows){
     ++offset
     const r=record(raw),tip=string(r.id)||string(r.session_id),root=string(r._lineage_root_id)||tip
     const id=hermesSessionId(tip,root)
     if(!tip||tip.length>200||r.hidden||r.profile&&r.profile!==profile||r.profile_name&&r.profile_name!==profile||
       !!r.archived!==(scope==='archived')||seen.has(id))continue
     if(scope==='unread'&&r.unread===undefined)throw Error('This gateway does not include unread state.')
     if(scope==='unread'&&!text&&r.unread===false&&typeof r.last_read_at==='number'&&r.last_read_at>0)
       readReceipts.push({sid:id,at:r.last_read_at})
     if(scope!=='archived'&&!r[scope])continue
     const title=string(r.title),preview=cleanPreviewText(string(r.preview)).slice(0,180)
     if(text&&![title,tip,root,preview].some(v=>v.toLowerCase().includes(text)))continue
     const active=Number(r.last_active??r.last_active_at)
     seen.add(id)
     sessions.push({session_id:id,id:root,resolved_id:id,title,preview,source:string(r.source)||null,
       started_at:Number(r.started_at)||null,last_active_at:Number.isFinite(active)?active:null,
       ...(string(r.cwd)?{cwd:string(r.cwd)}:{}),...(string(r.git_branch)?{git_branch:string(r.git_branch)}:{}),
       ...(typeof r.last_read_at==='number'?{last_read_at:r.last_read_at}:{}),
       ...(string(r.cwd)?{cwd:string(r.cwd)}:{}),...(string(r.git_branch)?{git_branch:string(r.git_branch)}:{}),
       ...(string(r.handoff_platform)?{handoff_platform:string(r.handoff_platform),handoff_state:string(r.handoff_state)}:{}),
       pinned:!!r.pinned,unread:!!r.unread,message_count:Number(r.message_count)||0,running:r.running===true})
     if(sessions.length===50)return {scope:'stored',sessions,...receipts(),next_cursor:offset<total?String(offset):null}
   }
   if(!rows.length||offset>=total||(!Number.isFinite(total)&&rows.length<100))
      return {scope:'stored',sessions,...receipts(),next_cursor:null}
  }
  return {scope:'stored',sessions,...receipts(),next_cursor:String(offset)}
 })
}
