import { composerMessage } from '../src/shared/backgroundText'
import {createHash} from 'node:crypto'
import {SealedFile,type VaultCipher} from './continuity'
import type {SeedRow} from '../src/shared/threads'
import type {Message,Ops} from '../src/shared/types'
import type * as W from '../vendor/hermes/gateway-contract.generated'
import type {Hermes} from './gateway'
import {isAnchor,threadSeed,canQueueToThread} from '../src/shared/threads'
import {keyFor} from '../src/shared/identity'
import {readTranscriptPage} from './transcriptPage'
import {toMessages} from '../src/shared/messages'

const changed='This chat changed. Check the original message before starting a thread.'
const unconfirmed='Couldn’t verify that the queued message was withdrawn. Check the main chat before sending again.'

const MAX_MEMORY_SEEDS = 128

// Only pending first turns need a seed. Never persist their content as plain
// text, and never restore it to another account or a recreated profile.
export class ThreadSeeds {
 private memory=new Map<string,SeedRow[]>()
 constructor(private root?:string,private cipher?:VaultCipher,private identity?:(profile:string)=>string|undefined){}
 private key(profile:string,sid:string){
    const owner=this.identity?.(profile)
    if(this.identity&&!owner)throw Error(changed)
    return createHash('sha256').update(JSON.stringify([profile,sid,owner])).digest('hex')
 }
 private file(key:string){
   if(this.root&&this.cipher)return new SealedFile<SeedRow[]>(this.root,this.cipher,'pending-thread-'+key)
 }
 save(profile:string,sid:string,seed:SeedRow[]){
   const k=this.key(profile,sid)
   this.memory.delete(k)
   this.memory.set(k,seed)
   while(this.memory.size>MAX_MEMORY_SEEDS)this.memory.delete(this.memory.keys().next().value!)
   try{this.file(k)?.save(seed)}catch{/* The live owner can still send in this window. */}
 }
 take(profile:string,sid:string){
   const k=this.key(profile,sid)
   const cached=this.memory.get(k)
   if(cached){
     this.memory.delete(k)
     this.memory.set(k,cached)
     return cached
   }
   return this.file(k)?.read()
 }
 clear(profile:string,sid:string){
   const k=this.key(profile,sid)
   this.memory.delete(k)
   try{this.file(k)?.clear()}catch{}
 }
 forget(){
   this.memory.clear()
 }
}
export async function startSideThread(hermes:Hermes,seeds:ThreadSeeds,q:Ops['branch'][0],snapshot:W.CanonicalSnapshot){
 const {profile,parent,row,id}=q
 if(q.kind==='chat'||!row||snapshot.info.archived||snapshot.session_id!==parent||
  snapshot.info.profile_name&&snapshot.info.profile_name!==profile||!hermes.hasChat(profile,parent))throw Error(changed)
 const client=hermes.client(profile)
 const rows:Message[]=[]
 const seen=new Set<string>()
 let cursor:string|undefined
 // Read past the currently displayed page if this is an older anchor. Only
 // collect enough rows to build the bounded history for this particular turn.
 for(let n=0;n<50;n++){
   const page=await readTranscriptPage(client,parent,128,cursor)
   if(page.reset||page.available===false||page.session_id&&page.session_id!==parent||hermes.client(profile)!==client)throw Error(changed)
   const items=toMessages(page.rows)
   const index=items.findLastIndex(m=>m.id==='row:'+row&&isAnchor(m))
   if(index>=0||rows.length)rows.unshift(...(index>=0?items.slice(0,index+1):items))
   if(rows.length>=50||!page.next_cursor||seen.has(page.next_cursor))break
   cursor=page.next_cursor;seen.add(cursor)
 }
 const end=rows.at(-1)
 if(!end||end.id!=='row:'+row||q.expected!==undefined&&q.expected!==end.text)throw Error(changed)
 const seed=threadSeed(rows,row,snapshot.running,q.fromQueue)
 const created=await client.request<W.CanonicalSnapshot>('session.create',{request_id:id,...(snapshot.info.cwd?{cwd:snapshot.info.cwd}:{})})
 const sid=created.stored_session_id||created.session_id
 if(!sid||sid===parent||sid!==created.session_id||hermes.client(profile)!==client||
   created.info.profile_name&&created.info.profile_name!==profile||created.running||created.pending?.length||created.message_count>0)
   throw Error('Couldn’t confirm an empty side thread. Review the draft before sending.')
 seeds.save(profile,sid,seed)
 return {sid,seeded:true}
}

const transfers=new Set<string>()
export async function withdrawQueued(hermes:Hermes,q:Ops['withdrawQueued'][0]){
 const {profile,sid,admission,text,generation}=q
 if(!sid||!admission||!hermes.hasChat(profile,sid)||!canQueueToThread(text))throw Error(changed)
 const key=keyFor(profile,sid)
 if(transfers.has(key))throw Error('Wait for the other transfer to finish.')
 transfers.add(key)
 try{
   const client=hermes.client(profile)
   const snapshot=await client.request<W.CanonicalSnapshot>('session.resume',{session_id:sid,omit_messages:true})
   const row=snapshot.pending?.find(r=>r.admission_id===admission)
   if(hermes.client(profile)!==client||snapshot.session_id!==sid||snapshot.execution_generation!==generation||
     !snapshot.running||snapshot.info.profile_name&&snapshot.info.profile_name!==profile||
     row?.status!=='queued'||row.ref?.session_id!==sid||row.steering||!composerMessage(row)||row.text!==text)throw Error(changed)
   const receipt=await client.request<W.AdmissionStatus>('prompt.cancel',{session_id:sid,admission_id:admission}).catch(()=>undefined)
   if(receipt?.ref?.session_id!==sid||receipt.admission_id!==admission||receipt.status!=='terminal'||
     !['cancelled','canceled'].includes(receipt.outcome??'')||hermes.client(profile)!==client)throw Error(unconfirmed)
   return true
 }finally{transfers.delete(key)}
}
