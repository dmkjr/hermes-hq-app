import { uiText } from '../shared/localization'
import {useState,type MouseEvent} from 'react'
import type {ArtifactTarget} from './artifactMenu'
import {Link,Pin,PinOff} from 'lucide-react'
import {artifactID} from '../shared/artifacts'
import {hasTiles,isHQ} from '../shared/availability'
import {hqTile,hqTileFile} from '../shared/hqTile'
import {handedPath} from '../shared/folderPath'
import {attachmentOf,fileLinks} from '../shared/messages'
import {errorText} from '../shared/identity'
import {tileName,webLink,type Tile,type TileBoard} from '../shared/tiles'
import {previewURL} from '../shared/browser'
import type {Attachment,Message,Thread} from '../shared/types'
import {get,modal,navigate,pref,set,showFile,toast,useHQ} from '../store'
import {Row,Section,useResource,type Action} from './ui'

type Target={profile:string;value:string;link?:boolean;sid?:string;title?:string}
function canPin(profile:string){
  const state=get()
  return state.status==='online'&&hasTiles(state.host)&&!state.host?.readOnly&&!profile.startsWith('room:')&&
    state.bots.some(b=>b.id===profile&&!b.members)
}
function pathOf(file:Attachment){
  if(file.missing||file.cached||file.roomFile||file.mime==='inode/directory')return
  if(hqTile(file.path))return file.path
  // HQ's own Bots make tiles of pages only.
  return handedPath(file.path)&&(!isHQ(get().host)||hqTileFile(file.path))?file.path:undefined
}
function pinnableLink(value=''){
  const url=webLink(value)
  return !!url&&!!previewURL(value)&&!url.search&&!url.hash
}
const list=()=>window.hq.call('tiles',{action:'list'})
function reviewUnpin(board: TileBoard, pin: Tile) {
  return { at: board.at, expectedRevision: board.revision, id: pin.id, identity: artifactID(pin.profile, pin.value) }
}
type UnpinReview = ReturnType<typeof reviewUnpin>
const unpin = ({id,at,expectedRevision}:UnpinReview) =>
  window.hq.call('tiles',{action:'unpin',id,at,expectedRevision})
function changed(board:TileBoard){
  const keep=new Set(Object.values(board.previewKeys))
  const local=get().prefs.tilePreviews
  if(local.some(k=>!keep.has(k)))pref({tilePreviews:local.filter(k=>keep.has(k))})
  set({artifactRevision:(get().artifactRevision??0)+1})
}
async function add(target:Target,board?:TileBoard){
  const {profile,value,sid,title,link}=target
  board??=await list()
  if(!canPin(profile)) throw Error('Reconnect to this Bot before pinning.')
  if(board.pins.some(p=>p.profile===profile&&p.value===value)) return 'Already pinned to Tiles.'
  const page=board.pages.find(p=>p.id===get().prefs.tilePage)??board.pages[0]
  const saved=await window.hq.call('tiles',{action:'pin',profile,value,sessionId:sid,sessionTitle:title,
    link:!!link,page:page.id,size:'small',title:'',at:board.at,expectedRevision:board.revision})
  changed(saved)
  const identity=artifactID(profile,value)
  if(get().prefs.hiddenArtifacts.includes(identity))pref({hiddenArtifacts:get().prefs.hiddenArtifacts.filter(id=>id!==identity)})
  return 'Pinned to Tiles · '+page.name
}

export function messagePins(m:Message,key:string):Action[]{
  const t=get().threads[key]
  if(!t||!canPin(t.profile)||m.pending||m.delivery||m.protectedTurn||m.role!=='assistant')return []
  const targets=new Map<string,{label:string;link?:boolean}>()
  for(const file of [...m.files??[],...fileLinks(m.text)]){
    const value=pathOf(file)
    if(value)targets.set(value,{label:file.name})
  }
  for(const match of m.text.matchAll(/https?:\/\/[^\s<>"\x60)\]]+/gi)){
    const value=match[0].replace(/[.!?,;:]+$/,'')
    const url=webLink(value)
    if(url&&previewURL(value)&&!url.search&&!url.hash)targets.set(value,{link:true,label:url.host+url.pathname})
    if(targets.size>=40)break
  }
  const options=[...targets].map(([value,{label,link}])=>({
    label,detail:hqTile(value)?undefined:value,action:()=>void add({profile:t.profile,value,sid:t.storedId||t.sid,title:t.title,link}).then(toast).catch(toast)
  }))
  return !options.length?[]:[{icon:Pin,label:'Pin to Tiles',...(options.length===1?{action:options[0].action}:{sub:options})}]
}

// One link or path from a message, for its own menu.
export function pinAction(key:string,value:string,link=false):Action[]{
  const t=get().threads[key]
  if(!t||!canPin(t.profile))return []
  if(link){if(!pinnableLink(value))return []}
  else if(!pathOf(attachmentOf(value)))return []
  return [{icon:Pin,label:uiText('Pin to Tiles'),action:()=>void add({profile:t.profile,value,link,
    sid:t.storedId||t.sid,title:t.title}).then(toast).catch(toast)}]
}

// The Files menu acts on the board as it is now, not as it was when the page loaded.
export const canPinArtifact=(file:Attachment,profile:string)=>canPin(profile)&&(file.mime==='text/uri-list'?
  !!pinnableLink(file.path):!!pathOf(file))
export const pinArtifact=(target:Target)=>add(target)
export const pinnedArtifact=async(identity:string)=>{
  const [profile]=JSON.parse(identity) as [string,string]
  if(profile.startsWith('room:')||!hasTiles(get().host)||get().status!=='online')return
  return (await list()).pins.find(p=>artifactID(p.profile,p.value)===identity)
}
export async function unpinArtifact(pin:Tile){
  const board=await list()
  const current=board.pins.find(p=>p.id===pin.id&&p.profile===pin.profile&&p.value===pin.value)
  if(current)changed(await unpin(reviewUnpin(board,current)))
}

export function usePins(profile:string){
  const revision=useHQ(s=>s.artifactRevision)
  const enabled=useHQ(s=>s.status==='online'&&hasTiles(s.host)&&!profile.startsWith('room:'))
  return useResource(async()=>enabled?list():undefined,[profile,revision,enabled])
}

export function PinControl({file,profile,thread,sid,pin}:{file:Attachment;profile:string;thread?:Thread;sid?:string;pin?:Tile}){
  const result=usePins(profile)
  const readOnly=useHQ(s=>s.host?.readOnly)
  const [busy,save]=useState(false)
  const [confirm,check]=useState<UnpinReview>()
  const [issue,fail]=useState('')
  const board=result.value
  const link=file.mime==='text/uri-list'
  const value=pin?.value??(link?file.path:pathOf(file))
  if(!value||readOnly||!canPin(profile))return null
  const item=board?.pins.find(p=>p.profile===profile&&p.value===value)
  const review=confirm?.id===item?.id&&confirm?.identity===artifactID(profile,value) ? confirm : undefined
  async function apply(){
    if(!board||busy||!value)return
    save(true)
    fail('')
    try {
      if(item){
        if (!review) return
        const saved=await unpin(review)
        changed(saved)
        check(undefined)
        if(pin)modal()
        toast('Unpinned. The original file is unchanged.')
      }else{
        toast(await add({profile,value,link,sid:sid||thread?.storedId||thread?.sid,title:!sid||sid===thread?.sid?thread?.title:undefined},board))
      }
    }catch(e){fail(errorText(e));check(undefined);result.reload()}finally{save(false)}
  }
  if(result.error)return <button className="secondary" title={result.error} onClick={result.reload}>{uiText("Reload pins")}</button>
  return <>
    {review&&item?<><span>{uiText("Remove from Tiles? The original stays in place.")}</span>
      <button className="secondary" disabled={busy} onClick={()=>check(undefined)}>{uiText("Cancel")}</button>
      <button className="secondary danger" disabled={busy} onClick={()=>void apply()}>{uiText("Unpin")}</button>
    </>:<button className="secondary" disabled={!board||busy||!!pin&&!item} onClick={()=>item&&board?check(reviewUnpin(board,item)):void apply()}>
      {item?<><PinOff size={15}/>{uiText("Unpin from Tiles")}</>:<><Pin size={15}/>{uiText("Pin to Tiles")}</>}
    </button>}
    {issue&&<span role="alert">{issue}</span>}
  </>
}

export function HideArtifact({source,dirty}:{source:NonNullable<ReturnType<typeof get>['fileSource']>;dirty:boolean}){
  const hidden=useHQ(s=>s.prefs.hiddenArtifacts.includes(source.identity))
  const readOnly=useHQ(s=>s.host?.readOnly)
  const [busy,setBusy]=useState(false)
  const [issue,fail]=useState('')
  const [review,confirm]=useState<UnpinReview>()
  const check=review?.identity===source.identity?review:undefined
  async function change(){
    if(busy||dirty||get().fileSource!==source)return
    setBusy(true)
    fail('')
    try{
      if(!hidden&&!source.profile.startsWith('room:')){
        if(check){
          if(readOnly)throw Error('Turn off read-only mode before removing a shared pin.')
          const updated=await unpin(check)
          changed(updated)
        }else{
          const board=await list()
          const pin=board.pins.find(p=>artifactID(p.profile,p.value)===source.identity)
          if(pin){
            if(readOnly)throw Error('Turn off read-only mode before removing a shared pin.')
            confirm(reviewUnpin(board,pin))
            return
          }
        }
      }
      const rest=get().prefs.hiddenArtifacts.filter(id=>id!==source.identity)
      pref({hiddenArtifacts:hidden?rest:[...rest,source.identity].slice(-5000)})
      if(get().fileSource===source&&get().modal==='file')modal()
    }catch(e){fail(errorText(e));confirm(undefined)}
    finally{setBusy(false)}
  }
  return <>
    {check&&<><span>{uiText("This also removes the shared tile for this Bot. The original file stays in place.")}</span>
      <button className="secondary" disabled={busy} onClick={()=>confirm(undefined)}>{uiText("Cancel")}</button></>}
    <button className={check?'secondary danger':'secondary'} disabled={busy||dirty} onClick={()=>void change()}>
      {hidden?'Restore in Files':check?'Hide and unpin':'Hide from Files'}</button>
    {issue&&<span role="alert">{issue}</span>}
  </>
}

export function openPin(pin:Tile){
  const {profile}=pin
  if(pin.kind==='link'){set({quickTile:pin.id});navigate('tiles',profile);return}
  showFile(attachmentOf(pin.value),{profile,sid:pin.sessionId,identity:JSON.stringify([profile,pin.value]),pin})
}
export function pinTarget(pin:Tile):ArtifactTarget{
  const {profile,value}=pin,sid=pin.sessionId||''
  const file:Attachment=pin.kind==='link'?{id:'link:'+value,name:tileName(pin),mime:'text/uri-list',bytes:0,path:value}:attachmentOf(value)
  return {file,profile,sid,title:pin.sessionTitle,identity:artifactID(profile,value),
    sources:sid?[{profile,sid,title:pin.sessionTitle||tileName(pin),time:0}]:[],open:()=>openPin(pin),resolve:async()=>file}
}
export function PinnedFiles({profile,query,type,kind,menu}:{profile:string;query:string;type:string;kind:(file:Attachment)=>string;
  menu:(event:MouseEvent<HTMLElement>,target:ArtifactTarget)=>void}){
  const result=usePins(profile)
  const hidden=useHQ(s=>s.prefs.hiddenArtifacts)
  const pins=result.value?.pins.filter(pin=>pin.profile===profile&&!hidden.includes(artifactID(profile,pin.value))&&
    (type==='all'||type===(pin.kind==='link'?'Links':kind(attachmentOf(pin.value)))) &&
    (!query||[pin.label,tileName(pin),pin.sessionTitle,pin.value].some(v=>v.toLocaleLowerCase().includes(query))))
  if(!pins?.length)return null
  return <Section title={uiText("Pinned to Tiles")} action={<button onClick={()=>navigate('tiles',profile)}>{uiText("Show Tiles")}</button>}>
    {pins.map(pin=><Row key={pin.id} icon={pin.kind==='link'?Link:Pin}
      detail={hqTile(pin.value)?undefined:<span className="ellipsis" title={pin.value}>{pin.value}</span>}
      onContextMenu={event=>menu(event,pinTarget(pin))}
      action={()=>openPin(pin)}>
      <span className="ellipsis">{tileName(pin)}</span>
    </Row>)}
  </Section>
}
