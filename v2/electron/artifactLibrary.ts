import {createHash} from 'node:crypto'
import {isAbsolute,posix,win32} from 'node:path'
import {SealedFile,type VaultCipher} from './continuity'
import {validProfile} from './connection'
import type {GatewayClient} from '../vendor/hermes/node/gateway-client'
import type {CanonicalListResult,CanonicalSessionListRow as Session} from '../vendor/hermes/gateway-contract.generated'
import {artifactKey,collectArtifacts,safeArtifactPath,type ArtifactQuery,type ArtifactRecord,type ArtifactRef,type ArtifactResult} from '../src/shared/artifacts'
import {millis,record,storedId,string} from '../src/shared/identity'
import {maskSecrets} from '../src/shared/maskSecrets'
import {readTranscriptPage} from './transcriptPage'
import {toMessages} from '../src/shared/messages'

type Entry={sid:string;stamp?:string;items:ArtifactRecord[]}
type MemEntry=Entry&{liveStamp?:string}
type Index={owner:string;version:number;entries:Entry[]}
type Task={session:Session;sid:string;stamp?:string;liveStamp?:string}
const version=1
const MAX_LATEST=8
const MAX_SESSION_PAGES=20
const MAX_TRANSCRIPT_PAGES=50
const MAX_PAGE_BYTES=32_000_000

const stamp=(s:Session)=>s.running||!s.last_active_at||!Number.isSafeInteger(s.message_count)?undefined:
  JSON.stringify([s.last_active_at,s.message_count,s.cwd,s.workspace,s.title])
const liveStamp=(s:Session)=>!s.running||!s.last_active_at||!Number.isSafeInteger(s.message_count)?undefined:
  JSON.stringify([s.last_active_at,s.message_count,record(s).last_sequence??null,s.cwd,s.workspace,s.title])
const invalid='The Bot or gateway changed. Reopen Files.'
const abortError=()=>{const e=Error('File index cancelled.');e.name='AbortError';return e}
const pathFor=(s:Session,path:string)=>{
  if(isAbsolute(path)||path.startsWith('~/')||win32.isAbsolute(path))return path
  const cwd=s.cwd||s.workspace
  if(!cwd||!safeArtifactPath(cwd))return
  if(posix.isAbsolute(cwd))return posix.resolve(cwd,path)
  if(win32.isAbsolute(cwd))return win32.resolve(cwd,path)
}
function ownership(row:unknown,profile:string){
  const r=record(row)
  if(r.profile!=null&&r.profile!==profile||r.profile_name!=null&&r.profile_name!==profile)throw Error(invalid)
}
function estimateBytes(value:unknown,limit:number):number{
  let total=0
  const stack:unknown[]=[value]
  while(stack.length>0){
    const item=stack.pop()
    if(item===null||item===undefined)total+=4
    else if(typeof item==='string')total+=item.length*2+2
    else if(typeof item==='number'||typeof item==='boolean')total+=8
    else if(Array.isArray(item)){
      total+=2+item.length
      for(let i=0;i<item.length;i++)stack.push(item[i])
    }else if(typeof item==='object'){
      total+=2
      for(const [k,v] of Object.entries(item as Record<string,unknown>)){
        total+=k.length+4
        stack.push(v)
      }
    }
    if(total>limit)return total
  }
  return total
}

async function sessionFiles(client:GatewayClient,profile:string,task:Task,check:()=>void):Promise<MemEntry>{
  const {session,sid,stamp,liveStamp}=task
  const title=maskSecrets(string(session.title)||string(session.root_title)||'Untitled chat').slice(0,256)
  const source={profile,sid,title,time:millis(session.last_active_at)||millis(session.started_at)}
  const map=new Map<string,ArtifactRecord>()
  const seen=new Set<string>()
  let cursor:string|undefined
  let pages=0
  do{
    check()
    const page=await readTranscriptPage(client,sid,100,cursor)
    check()
    ownership(page,profile)
    if(page.session_id&&page.session_id!==sid||page.reset||page.available===false||!Array.isArray(page.rows)||
        page.rows.length>1000||estimateBytes(page.rows,MAX_PAGE_BYTES)>MAX_PAGE_BYTES)
      throw Error('This chat changed during indexing.')
    const found=collectArtifacts(source,toMessages(page.rows),path=>pathFor(session,path))
    for(const item of found){
      const key=item.file.path!
      const newer=map.get(key)
      if(newer)newer.count+=item.count
      else map.set(key,item)
    }
    cursor=page.next_cursor??undefined
    pages++
    if(cursor){
      if(seen.has(cursor)||!page.rows.length)throw Error('Could not read the entire chat.')
      if(pages>=MAX_TRANSCRIPT_PAGES)break
      seen.add(cursor)
    }
  }while(cursor)
  return {sid,stamp,liveStamp,items:[...map.values()]}
}

// No subscriptions, resuming a session, loading previews or opening a local
// file during indexing. Only validated reference metadata survives this scan.
export class ArtifactLibrary{
  private active=new Map<string,{work:Promise<ArtifactResult>;controller:AbortController;profile:string}>()
  private grants=new Map<string,{owner:string;items:Map<string,ArtifactRecord>}>()
  private running=0
  private waiting:Array<{run:()=>void;reject:(err:Error)=>void;signal?:AbortSignal;onAbort?:()=>void}>=[]
  constructor(private root:string,private cipher:VaultCipher,private owner:(p:string)=>string|undefined,
    private client:(p:string)=>GatewayClient){}
  private async read<T>(work:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
    if(signal?.aborted)throw abortError()
    if(this.running>=3){
      await new Promise<void>((resolve,reject)=>{
        const entry:{run:()=>void;reject:(err:Error)=>void;signal?:AbortSignal;onAbort?:()=>void}={
          run:()=>{
            if(entry.onAbort)signal?.removeEventListener('abort',entry.onAbort)
            resolve()
          },
          reject,
          signal,
        }
        if(signal){
          entry.onAbort=()=>{
            const idx=this.waiting.indexOf(entry)
            if(idx>=0)this.waiting.splice(idx,1)
            reject(abortError())
          }
          signal.addEventListener('abort',entry.onAbort,{once:true})
        }
        this.waiting.push(entry)
      })
    }else this.running++
    try{
      if(signal?.aborted)throw abortError()
      return await work()
    }finally{
      let next=this.waiting.shift()
      while(next&&next.signal?.aborted)next=this.waiting.shift()
      if(next)next.run()
      else this.running--
    }
  }
  resolve(ref:ArtifactRef){
    const grant=this.grants.get(ref.profile)
    const item=grant?.items.get(artifactKey(ref))
    if(!grant||grant.owner!==this.owner(ref.profile)||!item||item.link||!safeArtifactPath(ref.path))
      throw Error('Select the file from this Bot’s library again.')
    return item
  }
  // The last full list, also when secure storage can't keep one (LRU-capped).
  private latest=new Map<string,{owner:string;entries:MemEntry[]}>()
  private setLatest(profile:string,value:{owner:string;entries:MemEntry[]}){
    this.latest.delete(profile)
    this.latest.set(profile,value)
    while(this.latest.size>MAX_LATEST){
      const oldest=this.latest.keys().next().value
      if(oldest!==undefined)this.latest.delete(oldest)
      else break
    }
  }
  forget(profile:string){
    for(const [k,active] of this.active){
      if(active.profile===profile){
        active.controller.abort()
        this.active.delete(k)
      }
    }
    this.grants.delete(profile)
    this.latest.delete(profile)
  }
  async list(q:ArtifactQuery,signal?:AbortSignal):Promise<ArtifactResult>{
    const {profile}=q
    const owner=this.owner(profile)
    if(!owner||!validProfile(profile))throw Error(invalid)
    if(signal?.aborted)throw abortError()
    const key=JSON.stringify([profile,owner])
    if(!q.cacheOnly){
      const existing=this.active.get(key)
      if(existing){
        if(!q.force&&!signal)return existing.work
        existing.controller.abort()
        this.active.delete(key)
      }
    }
    const controller=new AbortController()
    const onAbort=()=>controller.abort()
    signal?.addEventListener('abort',onAbort,{once:true})
    const work=this.index(q,owner,controller.signal)
    const entry={work,controller,profile}
    if(!q.cacheOnly)this.active.set(key,entry)
    try{return await work}
    finally{
      signal?.removeEventListener('abort',onAbort)
      if(this.active.get(key)===entry)this.active.delete(key)
    }
  }
  private async index({profile,force,cacheOnly}:ArtifactQuery,owner:string,signal:AbortSignal):Promise<ArtifactResult>{
    const file='artifacts-'+createHash('sha256').update(profile).digest('hex')
    const vault=new SealedFile<Index>(this.root,this.cipher,file)
    const cached=new Map<string,MemEntry>()
    let warning:string|undefined
    try{
      const data=vault.read()
      if(data?.owner===owner&&data.version===version)for(const entry of data.entries)cached.set(entry.sid,entry)
    }catch{warning='Unlock secure storage to use the offline file index.'}
    const latest=this.latest.get(profile)
    if(latest?.owner===owner){
      this.latest.delete(profile)
      this.latest.set(profile,latest)
      for(const entry of latest.entries){
        const disk=cached.get(entry.sid)
        if(!disk||entry.liveStamp)cached.set(entry.sid,entry)
      }
    }
    const check=()=>{
      if(signal.aborted)throw abortError()
      if(this.owner(profile)!==owner)throw Error(invalid)
    }
    const publish=(entries:Entry[],failed:number,offline:boolean)=>{
      check()
      const items=entries.flatMap(row=>row.items).filter(item=>!!item.file.path&&item.profile===profile)
      const grants=new Map<string,ArtifactRecord>()
      for(const item of items)grants.set(artifactKey({profile,sid:item.sid,path:item.file.path!}),item)
      this.grants.set(profile,{owner,items:grants})
      return {profile,items,scanned:entries.length,failed,cached:offline,warning}
    }
    if(cacheOnly)return publish(latest?.owner===owner?latest.entries:[...cached.values()],0,true)
    const client=this.client(profile)
    const tasks:Task[]=[]
    const known=new Set<string>()
    const seen=new Set<string>()
    let cursor:string|undefined
    let sessionPages=0
    try{
      do{
        check()
        const list:CanonicalListResult=await this.read(()=>client.request<CanonicalListResult>('session.list',
          {scope:'stored',picker:true,limit:100,...(cursor?{cursor}:{})}),signal)
        check()
        ownership(list,profile)
        if(!Array.isArray(list.sessions)||list.scope&&list.scope!=='stored')throw Error(invalid)
        for(const session of list.sessions){
          ownership(session,profile)
          const sid=storedId(session)
          const meta=record(session)
          if(!sid||sid==='draft-new'||sid.length>256||/[\x00-\x1f]/.test(sid)||known.has(sid)||
            meta.hidden===true||meta.archived===true||meta.parent_session_id&&meta.source==='subagent')continue
          known.add(sid)
          tasks.push({session,sid,stamp:stamp(session),liveStamp:liveStamp(session)})
        }
        cursor=list.next_cursor??undefined
        sessionPages++
        if(cursor){
          if(seen.has(cursor)||!list.sessions.length)throw Error(invalid)
          if(sessionPages>=MAX_SESSION_PAGES)break
          seen.add(cursor)
        }
      }while(cursor)
    }catch(e){
      if(signal.aborted)throw e
      if(!cached.size)throw e
      warning='Showing the last saved index. Refresh when this Bot reconnects.'
      return publish([...cached.values()],0,true)
    }
    let failed=0,offset=0
    const entries:MemEntry[]=[]
    const next=async()=>{
      while(offset<tasks.length){
        check()
        const task=tasks[offset++]
        const entry=cached.get(task.sid)
        if(!force&&entry&&(entry.stamp&&entry.stamp===task.stamp||entry.liveStamp&&task.liveStamp&&entry.liveStamp===task.liveStamp)){
          entries.push(entry)
          continue
        }
        try{
          const current=await this.read(()=>sessionFiles(client,profile,task,check),signal)
          entries.push(current)
        }catch(e){
          if(signal.aborted)throw e
          check()
          failed++
          if(entry)entries.push({...entry,stamp:undefined,liveStamp:undefined})
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(3,tasks.length)},next))
    check()
    entries.sort((a,b)=>(b.items[0]?.time||0)-(a.items[0]?.time||0))
    this.setLatest(profile,{owner,entries})
    // Cap the offline copy, not the visible library. An uncached session is
    // looked up on the next visit. Never truncate a session and keep its stamp.
    let budget=4*1024*1024
    const keep:Entry[]=[]
    for(const entry of entries){
      const diskEntry:Entry={sid:entry.sid,...(entry.stamp?{stamp:entry.stamp}:{}),items:entry.items}
      const bytes=estimateBytes(diskEntry,budget)+1
      if(bytes>budget)continue
      budget-=bytes
      keep.push(diskEntry)
    }
    try{await vault.saveAsync({version,owner,entries:keep})}
    catch{warning='Files are available now. Unlock secure storage to keep the index offline.'}
    return publish(entries,failed,false)
  }
}
