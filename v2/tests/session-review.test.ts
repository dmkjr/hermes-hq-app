import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkListed,checkSnapshot,reviewStamp} from '../src/shared/sessionReview'
import {hermesSidebar} from '../electron/linkedHistory'
import {scopedHistory} from '../electron/scopedHistory'
import {actionPayload} from '../electron/sessionHistory'
import type {CanonicalSnapshot,CanonicalSessionListRow} from '../vendor/hermes/gateway-contract.generated'

const visible:CanonicalSessionListRow={session_id:'side',id:'side',title:'Review',source:'gui',message_count:1,running:false,last_active_at:144,started_at:100}
const listed=reviewStamp(visible)
const snap={session_id:'side',stored_session_id:'side',info:{source:'gui',title:'Review',profile_name:'studio'},running:false,revision:2,execution_generation:4,message_count:1} as CanonicalSnapshot

test('the fresh list row and the snapshot must still allow what was shown before marking or staging destructive changes',()=>{
 checkListed(listed,visible)
 checkSnapshot(listed,snap)
 for(const change of [{message_count:2},{last_active_at:151},{title:'Another'},{source:'task_chat'},{hidden:true},{running:true}]){
   assert.throws(()=>checkListed(listed,{...visible,...change}))
 }
 for(const change of [{task_id:'changed'},{source:'kanban'},{read_only:true},{profile_name:'other'}]){
   for (const action of ['archive','read','prepareDelete'] as const)
     assert.throws(()=>actionPayload({action,sid:'side',profile:'studio',listed},{...snap,info:{...snap.info,...change}}))
 }
 for(const action of ['archive','prepareDelete'] as const){
  assert.throws(()=>actionPayload({action,sid:'side',profile:'studio',listed},{...snap,info:{...snap.info,last_active_at:170}}))
  assert.throws(()=>actionPayload({action,sid:'side',profile:'studio',listed},{...snap,message_count:2}))
 }
 assert.throws(()=>actionPayload({action:'delete',sid:'side',profile:'studio',revision:1,generation:4},snap))
 assert.throws(()=>actionPayload({action:'archive',sid:'side',profile:'studio'},snap,visible))
 assert.deepEqual(actionPayload({action:'archive',sid:'side',profile:'studio',listed},snap),{operation:'archive',payload:{archived:true}})
})

test('remote pin, unread and archive scopes page by raw offset, suppress foreign and hidden rows, and expose no private payloads',async()=>{
 const all=Array.from({length:148},(_,i)=>({id:'s'+i,_lineage_root_id:i===6?'original':null,profile:i===2?'other':'studio',archived:i===3,hidden:i===4,pinned:i%2===0,unread:i!==0,last_read_at:i===6?0:100,title:'Meeting '+i,source:'gui',last_active:200+i,message_count:1,system_prompt:'hidden sentinel'}))
 const offsets:number[]=[]
 const read=(scope:'pinned'|'unread'|'archived',cursor?:string,query?:string)=>scopedHistory(async q=>{
  assert.equal(q.profile,'studio')
  assert.equal(q.path,'/api/sessions')
  assert.equal(q.query?.order,'recent')
  const offset=Number(q.query?.offset)
  offsets.push(offset)
  return {sessions:all.slice(offset,offset+100),offset,total:all.length}
 },{profile:'studio',scope,cursor,query})
 const receipts=await scopedHistory(async()=>({sessions:[
  {id:'old',profile:'ivy',unread:false,last_read_at:123},
  {id:'manual',profile:'ivy',unread:false,last_read_at:0},
  {id:'foreign',profile:'otto',unread:false,last_read_at:123},
  {id:'hidden',profile:'ivy',hidden:true,unread:false,last_read_at:123}
 ]}),{profile:'ivy',scope:'unread'})
 assert.deepEqual(receipts.readReceipts,[{sid:'old',at:123}])
 assert.deepEqual(receipts.sessions,[])
 const a=await read('pinned')
 assert.equal(a.sessions.length,50)
 const b=await read('pinned',a.next_cursor!)
 const ids=[...a.sessions,...b.sessions].map(r=>r.session_id)
 assert.equal(new Set(ids).size,72)
 assert.deepEqual(offsets,[0,100,103])
 assert.equal(a.sessions.find(r=>r.session_id==='s6')?.id,'original')
 assert.equal(Reflect.get(a.sessions.find(r=>r.session_id==='s6')!, 'last_read_at'),0)
 assert.equal(Reflect.get(a.sessions[0], 'last_read_at'),100)
 assert.ok(!JSON.stringify(a).includes('sentinel'))
 assert.equal((await read('unread',undefined,'Meeting 0')).sessions.length,0)
 assert.deepEqual((await read('archived')).sessions.map(r=>r.id),['s3'])
 await assert.rejects(read('pinned','not-a-cursor'))
 await assert.rejects(scopedHistory(async()=>({sessions:[],storage:{studio:'corrupt'}}),{scope:'unread',profile:'studio'}))
})

test('slash commands recheck complete saved text and fences before cutting history', () => {
  const request = { action: 'rewind' as const, profile: 'studio', sid: 'side', revision: 2, generation: 4,
    row: 3, replay: { count: 1, text: 'Choose blue' } }
  const chat = { ...snap, messages: [{ role: 'user', row_id: 3, content: 'Choose blue' }] }
  assert.deepEqual(actionPayload(request, chat), { operation: 'rewind', payload: { target_message_id: 3 } })
  const blocks = [{ type: 'input_text', text: 'Choose ' }, 'blue']
  const typed = { ...chat, messages: [{ ...chat.messages[0], content: blocks }] }
  assert.deepEqual(actionPayload(request, typed), { operation: 'rewind', payload: { target_message_id: 3 } })
  blocks.push({ type: 'image', text: '' })
  assert.throws(() => actionPayload(request, typed))
  for (const patch of [{ running: true }, { messages_omitted: true }, { messages_truncated: true },
    { pagination: { has_more: true } }, { message_count: 3 }, { revision: 3 },
    { messages: [{ role: 'user', row_id: 3, content: 'Choose green' }] }])
    assert.throws(() => actionPayload(request, { ...chat, ...patch }))
})

test('filtered pins and linked sidebar open the same local root and retain segment search',async()=>{
 const sessions=[{profile:'studio',id:'segment',_lineage_root_id:'local-project',pinned:true,title:'Notes',source:'gui'}]
 const pins=await scopedHistory(async()=>({sessions}),{profile:'studio',scope:'pinned',query:'segment'})
 assert.equal(pins.sessions[0].session_id,'local-project')
 assert.equal(pins.sessions[0].resolved_id,'local-project')
 const sidebar=await hermesSidebar(async()=>({recents:{sessions}}),()=>true,()=>undefined)
 assert.equal(sidebar.rows.get('studio')?.[0].sid,'local-project')
})
