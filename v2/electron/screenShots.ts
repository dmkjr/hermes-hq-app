import {randomUUID,createHash} from 'node:crypto'
import {record,string} from '../src/shared/identity'
import {screenCaption} from '../src/shared/screenActions'
import {hiddenBody} from '../src/shared/displayContent'
import {GatewayHttpError,type GatewayHttp} from './gatewayHttp'
import type {Capture,CaptureRequest,CaptureResult} from '../src/shared/screenShots'

type Entry=Capture&{owner:string;profile:string;sid:string;source:string;fingerprint:string}
type Download=(profile:string,sid:string,path:string)=>Promise<Buffer>
const maxInline=4<<20
const missing='This screenshot is no longer available. Open the chat again to check for a newer copy.'

function fields(raw:unknown){
 if(typeof raw==='string'&&raw.length<=maxInline+65536&&/^\s*[{[]/.test(raw)){
   try{return JSON.parse(raw) as unknown}catch{}
 }
 return raw
}
function file(value:unknown){
 const path=string(value)
 if(path.length>4096||! /^(?:\/(?!\/)|~\/|[a-z]:[\\/])/i.test(path)||!/\.(?:png|jpe?g|webp)$/i.test(path)||
    /[\x00-\x1f]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path))return
 return path
}
function summaryPath(value:unknown){
 return file(/screenshot (?:saved to|path:)\s*(\S{1,4080}\.(?:png|jpe?g|webp))\b/i.exec(string(value))?.[1])
}
// Parse only the output of a recognized screen tool. Never accept a URL
// from chat, arbitrary tool arguments or a file path supplied by the UI.
export function captureSource(row:Record<string,unknown>){
 const name=string(row.name)||string(row.tool_name)
 if(!/^(?:computer_use|browser_)/.test(name)||row.is_error||hiddenBody(row))return
 let inline=''
 for(const raw of Object.hasOwn(row,'display_content') ? [row.display_content] : [row.result,row.content,row.result_text,row.text,row.summary,row]){
   const value=fields(raw)
   const obj=record(value)
   const candidate=file(record(obj.meta).screenshot_path)||file(obj.screenshot_path)||summaryPath(value)
   if(candidate)return candidate
   for(const field of [obj.text_summary,obj.text,obj.summary,obj.message,obj.result]){
      const match=summaryPath(field)
      if(match)return match
   }
   const parts=Array.isArray(value)?value:Array.isArray(obj.content)?obj.content:[]
   for(const part of parts){
      const data=record(part)
      const path=summaryPath(typeof part==='string'?part:data.text)
      if(path)return path
      const image=string(data.image_url)||string(record(data.image_url).url)
      if(!inline&&image.length<=maxInline&&/^data:image\/(?:png|jpe?g|webp);base64,[\da-z+/]+=*$/i.test(image))inline=image
   }
 }
 return inline||undefined
}
function caption(name:string,value:unknown){
 const params=record(fields(value))
 if(name==='browser_navigate'){
   try{
     const u=new URL(string(params.url))
     if(/^https?:$/.test(u.protocol))return 'Opened '+u.host.slice(0,120)
   }catch{}
   return 'Opened a page'
 }
 if(name.startsWith('browser_'))return ({browser_click:'Clicked on a page',browser_type:'Typed on a page',browser_scroll:'Scrolled a page',
   browser_vision:'Looked at a page',browser_screenshot:'Captured a page'} as Record<string,string>)[name]||'Used the browser'
 return screenCaption(params)
}
function imageType(bytes:Buffer){
 return bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':
  bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'jpeg':
  bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'?'webp':''
}
function imageData(bytes:Buffer){
 const type=imageType(bytes)
 if(!type||bytes.length>8<<20)throw Error('This screenshot couldn’t be displayed.')
 return 'data:image/'+type+';base64,'+bytes.toString('base64')
}
function inlineImageData(source:string){
 const comma=source.indexOf(',')
 if(comma<0)throw Error('This screenshot couldn’t be displayed.')
 const payload=source.slice(comma+1)
 const pad=payload.endsWith('==')?2:payload.endsWith('=')?1:0
 const decoded=Math.floor((payload.length*3)/4)-pad
 if(!payload.length||decoded>8<<20)throw Error('This screenshot couldn’t be displayed.')
 const type=imageType(Buffer.from(payload.slice(0,16),'base64'))
 if(!type)throw Error('This screenshot couldn’t be displayed.')
 const prefix='data:image/'+type+';base64,'
 return source.startsWith(prefix)?source:prefix+payload
}
export class ScreenShots {
 private entries=new Map<string,Entry>()
 private latest=new Map<string,string>()
 private refreshing=new Map<string,{profile:string;promise:Promise<void>}>()
 private size=0
 constructor(private service:GatewayHttp,private download:Download,private identity:(profile:string)=>string|undefined){}
 private drop(e:Entry){this.entries.delete(e.token);this.size-=e.source.length}
 forget(profile?:string,sid?:string){
   if(profile)this.latest.delete(profile)
   else this.latest.clear()
   if(!sid){
     if(profile){
       for(const [k,v] of this.refreshing)if(v.profile===profile)this.refreshing.delete(k)
     }else this.refreshing.clear()
   }
   for(const row of this.entries.values())if((!profile||row.profile===profile)&&(!sid||row.sid===sid))this.drop(row)
 }
 capture(profile:string,sid:string,raw:unknown){
   const row=record(raw)
   const source=captureSource(row)
   if(!source||!sid)return
   const owner=this.identity(profile)
   if(!owner)return
   const time=Number(row.timestamp)
   const at=Number.isFinite(time)&&time>0?Math.min(Date.now(),time<1e12?time*1000:time):Date.now()
   const call=string(row.tool_call_id)||string(row.tool_id)||row.row_id||row.timestamp||''
   const fingerprint=createHash('sha256').update(JSON.stringify([profile,owner,sid,call])).update(source).digest('hex')
   for(const e of this.entries.values())if(e.fingerprint===fingerprint)return e.token
   const token=randomUUID()
   const item={token,profile,owner,sid,at,source,fingerprint,caption:caption(string(row.name)||string(row.tool_name),row.args)}
   this.entries.set(token,item)
   this.size+=source.length
   while(this.entries.size>400||this.size>16<<20)this.drop(this.entries.values().next().value!)
   return token
 }
 private refresh(profile:string,owner:string){
   const key=JSON.stringify([profile,owner])
   const existing=this.refreshing.get(key)
   if(existing)return existing.promise
   const promise=this.refreshOnce(profile,owner).finally(()=>{
     if(this.refreshing.get(key)?.promise===promise)this.refreshing.delete(key)
   })
   this.refreshing.set(key,{profile,promise})
   return promise
 }
 private async refreshOnce(profile:string,owner:string){
   const index=await this.service({profile,path:'/api/profiles/sessions',query:{limit:'3',offset:'0',min_messages:'1',archived:'exclude',order:'recent'},includeDefaultProfile:true})
   if(!Array.isArray(index.sessions))throw Error(missing)
   const recent=index.sessions.map(record).filter(row=>!row.profile||row.profile===profile)
    .sort((a,b)=>Number(b.last_active)-Number(a.last_active))[0]
   if(!recent){this.latest.delete(profile);return}
   const sid=string(recent.id)
   if(!sid||sid.length>512||/^\.{1,2}$|[\x00-\x1f]/.test(sid))throw Error(missing)
   const mark=JSON.stringify([owner,sid,recent.last_active,recent.message_count])
   if(recent.last_active&&this.latest.get(profile)===mark)return
   const page=await this.service({profile,path:'/api/sessions/'+encodeURIComponent(sid)+'/messages',query:{limit:'40',order:'latest'},largeToolOutput:true,includeDefaultProfile:true})
   if(this.identity(profile)!==owner||page.session_id&&page.session_id!==sid||!Array.isArray(page.messages))throw Error(missing)
   const args=new Map<string,unknown>()
   for(const raw of page.messages){
     const row=record(raw)
     if(Array.isArray(row.tool_calls))for(const entry of row.tool_calls){
       const call=record(entry)
       if(call.id)args.set(string(call.id),record(call.function).arguments)
     }
     if(row.role==='tool')this.capture(profile,sid,{...row,args:row.args??args.get(string(row.tool_call_id))})
   }
   this.latest.set(profile,mark)
 }
 async command(q:CaptureRequest):Promise<CaptureResult>{
   if(q.action==='list'){
     const {profile}=q,owner=this.identity(profile)
     if(!owner)throw Error(missing)
     let unavailable=false
     try{await this.refresh(profile,owner)}
     catch{unavailable=true}
     if(owner!==this.identity(profile))throw Error(missing)
     const items=[...this.entries.values()].filter(row=>row.owner===owner&&row.profile===profile)
       .reverse().sort((a,b)=>b.at-a.at).slice(0,20).map(({token,at,caption})=>({token,at,caption}))
     return {items,unavailable}
   }
   if(q.action!=='read')throw Error(missing)
   const entry=this.entries.get(q.token)
   if(!entry||entry.owner!==this.identity(entry.profile))throw Error(missing)
   const {source,profile,sid}=entry
   try{
     if(source.startsWith('data:')){
       if(this.entries.get(q.token)!==entry||entry.owner!==this.identity(profile))throw Error(missing)
       return {data:inlineImageData(source)}
     }
     const bytes=await this.download(profile,sid,source)
     if(this.entries.get(q.token)!==entry||entry.owner!==this.identity(profile))throw Error(missing)
     return {data:imageData(bytes)}
   }catch(e){
     if(e instanceof GatewayHttpError&&[404,410].includes(e.status))return {expired:true}
     throw Error('Couldn’t load the screenshot. Check the connection and try again.')
   }
 }
}

