import {record,string} from './identity'
import {tileSizes,type TileBoard,type TileSize} from './tiles'
import {nativeFormats,tileInstructions,type NativeFormat} from './dashboard'
import {handedPath} from './folderPath'
import {fileLinks} from './messages'
import {hqTile} from './hqTile'
import {hqMakerWords} from './hqTileMaking'
import type {Message,Page} from './types'

export type TileWorkItem={
  id:string;profile:string;kind:'new'|'change'|'duplicate';page:string;size:TileSize;sid?:string;at:number;sourceKey?:string
}
export type TileWorkState={open:TileWorkItem[];closed:{id:string;at:number}[]}
export type TileWorkChange={action:'list'}|{action:'add';item:TileWorkItem}|{action:'remove';id:string}
export const changeLead=' in place. Apply these changes: '
export const copyLead='. Keep the original untouched. For the new copy: '
export const newLead='Create a dashboard tile for '
const formatWords='. Keep the current document format'
// The words the Bot is sent when it makes, changes or pins a tile by itself, as in tileMaking.ts.
const makerWords={
  new:/^Make me a live tile for my Hermes HQ Dashboard showing: ([\s\S]*?)\n\nUse the hermes-hq-push:/,
  change:/^Change my Hermes HQ Dashboard tile .+?\.html?: ([\s\S]*?)\n\nUse the hermes-hq-push:/i,
  duplicate:/^Make me a new live tile for my Hermes HQ Dashboard based on my existing tile .+?, but changed to show: ([\s\S]*?)\n\nUse the hermes-hq-push:/,
}
// What was asked, read back from the sent message. The words are never stored with the request.
export function askedWords(kind:TileWorkItem['kind'],text:string){
  const made=makerWords[kind].exec(text)??hqMakerWords[kind].exec(text)
  if(made)return made[1].trim().slice(0,600)||undefined
  const lead=kind==='change'?changeLead:kind==='duplicate'?copyLead:newLead
  const start=text.indexOf(lead)
  if(start<0)return
  const rest=text.slice(start+lead.length)
  const ends=[rest.lastIndexOf('\n\nTile request '),...kind==='new'
    ?Object.keys(nativeFormats).map(f=>rest.lastIndexOf('. '+tileInstructions(f as NativeFormat)))
    :[rest.lastIndexOf(formatWords)]].filter(i=>i>0)
  return rest.slice(0,ends.length?Math.min(...ends):undefined).trim().slice(0,600)||undefined
}
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const reference=(value:unknown,max=256)=>typeof value==='string'&&!!value.trim()&&value.length<=max&&!/[\x00-\x1f]/.test(value)
export function workItem(raw:unknown,draft=false):TileWorkItem|undefined{
  const {id,profile,kind,page,size,sid,at,sourceKey}=record(raw)
  if(!idPattern.test(string(id))||!reference(profile,160)||string(profile).startsWith('room:')||!reference(page)||
    !['new','change','duplicate'].includes(string(kind))||!Object.hasOwn(tileSizes,string(size))||
    (draft&&sid===undefined?false:!reference(sid))||(sourceKey!=null&&!/^[a-f0-9]{64}$/.test(string(sourceKey))))return
  const time=typeof at==='number'&&Number.isSafeInteger(at)&&at>0?at:draft?Date.now():0
  if(!time)return
  return {id,profile,kind,page,size,sid,at:time,sourceKey} as TileWorkItem
}
export function workState(raw:unknown,now=Date.now()):TileWorkState{
  const {open,closed}=record(raw)
  const valid=(at:number)=>at>now-86400000&&at<=now+300000
  const removed=new Map<string,number>()
  if(Array.isArray(closed))for(const item of closed.slice(0,96)){
    if(idPattern.test(string(item?.id))&&Number.isSafeInteger(item?.at)&&valid(item.at))removed.set(item.id,item.at)
  }
  const items=new Map<string,TileWorkItem>()
  if(Array.isArray(open))for(const raw of open.slice(0,24)){
    const item=workItem(raw)
    if(item&&valid(item.at)&&!removed.has(item.id))items.set(item.id,item)
  }
  return {open:[...items.values()],closed:[...removed].map(([id,at])=>({id,at}))}
}
export function adjustWork(state:TileWorkState,change:TileWorkChange,now=Date.now()):TileWorkState{
  if(change.action==='list')return state
  if(change.action==='remove'){
    if(!idPattern.test(change.id))throw Error('Unknown tile request.')
    return {open:state.open.filter(t=>t.id!==change.id),
      closed:[{id:change.id,at:now},...state.closed.filter(t=>t.id!==change.id)].slice(0,96)}
  }
  const item=workItem(change.item)
  if(!item||change.action!=='add')throw Error('Submit this request from the original chat.')
  const existing=state.open.find(v=>v.id===item.id)
  if(existing){
    if(existing.profile!==item.profile||existing.sid!==item.sid)throw Error('This request already belongs to another chat.')
    return state
  }
  if(state.closed.some(v=>v.id===item.id))return state
  if(state.open.length>=24)throw Error('Dismiss a completed tile request to share another.')
  return {open:[{...item,at:now},...state.open],closed:state.closed}
}
export function requestLine(text:string,id:string){
  return text.split(/\r?\n/).some(line=>line.trim()==='Tile request '+id)
}
// A reset during pagination starts a different view of the chat. Joining
// its request to files from the previous view could pin the wrong reply.
export async function tileRequestRows(id:string, read:(cursor:string)=>Promise<Page>) {
  const rows:Message[]=[]
  const seen=new Set<string>()
  let cursor=''
  for(let i=0;i<6;i++){
    const page=await read(cursor)
    if(page.reset)throw Error('The chat changed. Check the tile request again.')
    rows.unshift(...page.rows)
    if(page.rows.some(m=>m.role==='user'&&requestLine(m.text,id))||!page.next)break
    if(seen.has(page.next))throw Error('The tile request history is incomplete.')
    cursor=page.next
    seen.add(cursor)
  }
  return rows
}
export function tileResult(req:TileWorkItem,rows:Message[],board:TileBoard){
  const original=board.pins.find(pin=>pin.profile===req.profile&&board.previewKeys[pin.id]===req.sourceKey&&!!req.sourceKey)
  const initial=rows.findIndex(m=>m.role==='user'&&!m.delivery&&requestLine(m.text,req.id))
  const start=rows[initial]
  let responded=false,stopped=false,failed=false,mismatch=false
  const files=new Map<string,string>()
  if(start)for(const m of rows.slice(initial+1)){
    if(m.role==='user'||start.run&&m.run&&m.run!==start.run)break
    if(m.stopped){stopped=true;break}
    if(m.role==='error'){failed=true;break}
    if(m.role!=='assistant'||m.update||m.author||m.delivery||m.pending||m.commentary||m.protectedTurn)continue
    responded=true
    for(const f of [...m.files??[],...fileLinks(m.text)]){
      if(!f.path||f.roomFile||f.missing||f.cached||!(hqTile(f.path)||handedPath(f.path))||!/(?:\.html?|\.tile\.json)$/i.test(f.path))continue
      if(req.kind!=='new'&&(!original||(req.kind==='duplicate')===(original.value===f.path))){mismatch=true;continue}
      files.set(f.path,f.name)
    }
  }
  if(failed||stopped)files.clear()
  return {responded,stopped,failed,mismatch,original,found:initial>=0,files:[...files].map(([path,name])=>({path,name}))}
}
