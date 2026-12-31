import { computerWords } from '../computerText'
import { uiText } from '../shared/localization'
import {DetachButton,useUtilityEdits} from '../utilityWindows'
import {lazy,Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { threadMeta } from '../threadViews'
import {ChevronLeft,ChevronRight,FolderOpen,Download,Share,MessagesSquare} from 'lucide-react'
import type {Attachment,FilePreview,FolderRef} from '../shared/types'
import {errorText} from '../shared/identity'
import {isHQ,isOpenClaw,isRemote} from '../shared/availability'
import {blank,type PhotoEdits} from '../shared/photoMarkup'
import {addFiles,get,modal,navigate,openWebLink,selectBot,setDraft,startDraft,set,toast,update,useHQ} from '../store'
import {Button,Dialog,Feedback,Spinner,copy} from './ui'
import {formatBytes} from './Message'
import {NoteReader} from './NoteReader'
import {TablePreview,WorkbookPreview} from './TablePreview'
import {isTable} from './tableGrid'
import {PhotoMarkup} from './PhotoMarkup'
import {MediaPlayer,releasePreview} from './MediaPlayer'
import {inspectAttachment} from './inspectAttachment'
import {PinControl,HideArtifact} from './ArtifactPins'
import {usePageAsking} from './pageAsking'
import {askMessage} from '../shared/pageAsk'
import {GeneratedPage,type PagePoint} from './GeneratedPage'
import {DocumentPreview} from './DocumentPreview'
import {isPicture} from '../shared/pictures'
import {arriving,cancelTransfer,follow,newTransfer,useTransfers} from '../transfers'
import {TransferWords} from './TransferWords'
import {checkGone,markFound} from '../artifactGone'
import './fileViewer.css'

const PdfPreview=lazy(()=>import('./PdfPreview'))

type Input=Attachment & {folderRef?:FolderRef}
type Source=ReturnType<typeof get>['fileSource']
type Opened=FilePreview&{path?:string}
const edited = (photo?: PhotoEdits) => !!(photo?.marks.length || photo?.note.trim())

export function fileViewerNotice(opts: {
  isImage: boolean
  canDraft: boolean
  canAsk: boolean
  draftChanged: boolean
  readOnly?: boolean
  threadReadonly?: string
  archived?: boolean
  busy?: boolean
  roomBlocked?: boolean
  hasLink?: boolean
}): string | undefined {
  if (!opts.draftChanged) return undefined
  if (opts.isImage ? opts.canDraft : opts.canAsk) return undefined
  if (opts.readOnly || opts.threadReadonly)
    return 'This chat is read-only. Your unsaved edits haven’t been added to the draft.'
  if (opts.archived)
    return 'This chat is archived. Your unsaved edits haven’t been added to the draft.'
  if (opts.busy)
    return 'Wait for this chat to finish before adding your unsaved edits to the draft.'
  if (opts.hasLink) return 'Questions about links cannot be added to the draft.'
  if (opts.roomBlocked)
    return 'Questions about this file cannot be added to this chat’s draft.'
  return 'Return to the original chat to add your unsaved edits to its draft.'
}

function usePreview(file:Input,pin:NonNullable<Source>['pin']){
  const [tick,bump]=useState(0)
  const [result,show]=useState<{file:Input;tick:number;value?:Opened;error?:string}>()
  const held=useRef<Opened>(undefined)
  const [transfer,start]=useState('')
  const progress=useTransfers(s=>s.rows.find(row=>row.id===transfer))
  useEffect(()=>{
    let active=true
    const id=newTransfer()
    start(id)
    follow(id,id=>inspectAttachment(file,pin,undefined,id)).then(value=>{
      if(!value){if(active)show({file,tick,error:uiText('Cancelled')});return}
      if(!active)return releasePreview(value)
      held.current=value
      show({file,tick,value})
    },e=>{if(active)show({file,tick,error:errorText(e)})})
    return ()=>{active=false;cancelTransfer(id);releasePreview(held.current);held.current=undefined}
  },[file,pin,tick])
  const pending=result?.file!==file||result.tick!==tick
  return {progress:pending&&progress&&arriving(progress)?progress:undefined,loading:pending,value:pending?undefined:result.value,error:pending?undefined:result.error,reload:()=>bump(v=>v+1),
    // A newer copy of the same file, shown without closing the page first.
    replace:(value:Opened)=>{
      if(!held.current)return releasePreview(value)
      releasePreview(held.current)
      held.current=value
      show({file,tick,value})
    }}
}

export function FileViewer(){
  const first=useHQ(s=>s.preview)!
  const viewer=useHQ(s=>s.viewer)!
  const origin=useHQ(s=>s.fileSource)
  const {key,profile,photos}=viewer
  const [index,page]=useState(()=>isPicture(first)?photos.findIndex(f=>f===first||f.id===first.id):-1)
  const file:Input=photos[index]??first
  const threadInfo=useHQ(
    useShallow((s)=>{
      const t=threadMeta(s)[key]
      return {
        exists:!!t,
        profile:t?.profile,
        sid:t?.sid,
        storedId:t?.storedId,
        title:t?.title,
        readonly:t?.readonly,
        archived:!!t?.archived,
        submitting:!!t?.submitting,
        loading:!!t?.loading,
        hasPrompts:!!t?.prompts.length,
        roomFiles:!!t?.roomFiles,
        drafted:!!t?.files.some(f=>f.id===file.id&&!f.missing),
      }
    }),
  )
  const pinThread=useMemo(
    ()=>threadInfo.exists?get().threads[key]:undefined,
    [threadInfo.exists,threadInfo.storedId,threadInfo.sid,threadInfo.title,key],
  )
  const [sourceSid,chooseSource]=useState(origin?.sid)
  const [displace,chooseDisplace]=useState(false)
  const inReply=useHQ(s=>!!s.reply)
  const otherBot=useHQ(s=>s.bots.find(b=>b.id===profile&&!b.members))
  const remote=useHQ(s=>isRemote(s.host))
  const claw=useHQ(s=>isOpenClaw(s.host))
  const hq=useHQ(s=>isHQ(s.host))
  const readOnly=useHQ(s=>s.host?.readOnly)
  const own=hq&&(!!file.hqFile||file.id.startsWith('path:'))
  const gallery=index>=0&&photos.length>1
  const pin=origin?.pin
  const link=file.mime==='text/uri-list'
  const [question,write]=useState('')
  const questionForm=useRef<HTMLFormElement>(null)
  const askButton=useRef<HTMLButtonElement>(null)
  const [asking,setAsking]=useState(false)
  useLayoutEffect(()=>{
    if(asking)questionForm.current?.querySelector('input')?.focus()
  },[asking])
  function hideQuestion(){
    setAsking(false)
    askButton.current?.focus()
  }
  const [changingPage,changePage]=useState(false)
  const [point,select]=useState<PagePoint>()
  const [notes,mark]=useState<Record<number,PhotoEdits>>({})
  const [discard,askDiscard]=useState(false)
  const edits=notes[index]??blank
  const currentGallery = useRef({ index, notes })
  currentGallery.current = { index, notes }
  const draftChanged=Object.values(notes).some(edited)||!!question.trim()
  useLayoutEffect(()=>{
    // Context and revision controls can reflow when the first character is typed.
    const form=questionForm.current
    if(form?.contains(document.activeElement))form.scrollIntoView({block:'nearest'})
  },[draftChanged])
  const resource=usePreview(file,pin)
  useEffect(()=>{
    // Files keeps what is gone apart from the rest. Opening it again looks once more.
    if(!origin?.identity||pin||link||file.missing)return
    if(resource.value)markFound(origin.identity)
    else if(resource.error&&file.path)void checkGone(origin.identity,file.indexed??{profile:origin.profile,sid:origin.sid||'',path:file.path})
  },[resource.value,resource.error])
  const [linked,readNote]=useState<Opened>()
  const [exporting,save]=useState(false)
  useUtilityEdits(draftChanged||exporting)
  const apple=useHQ(s=>s.host?.platform==='darwin')
  const v=linked??resource.value
  const isNote=resource.value?.type==='text'&&/\.(?:md|markdown|mdx)$/i.test(file.name)
  async function transfer(share=false){
    const token=v?.sourceId
    if(!token||exporting)return
    save(true)
    try{
      if(await follow(newTransfer(),transfer=>window.hq.call('fileExport',{token,share,transfer}),linked?.name||file.name)&&!share)toast('Saved a copy.')
    }catch(e){toast(e)}finally{save(false)}
  }
  const path=v?.path||file.path
  const generated=v?.type==='text'&&/\.html?$/i.test(file.name)
  const canDraft=threadInfo.exists&&threadInfo.profile===profile&&threadInfo.sid===viewer.sid&&!threadInfo.readonly&&!threadInfo.archived&&!threadInfo.submitting&&
    (!threadInfo.hasPrompts||hq)&&!readOnly&&!threadInfo.loading&&!get().workEdit&&
    (!profile.startsWith('room:')||threadInfo.roomFiles)
  const newDraft=!window.hq?.utility&&threadInfo.profile!==profile&&!!otherBot&&!readOnly&&!inReply
  const canAsk=(canDraft||newDraft)&&!file.roomFile&&!profile.startsWith('room:')&&!link
  const online=useHQ(s=>s.status==='online')
  const pages=usePageAsking({file,pin,profile,chat:canDraft?key:undefined,page:generated&&!linked,shown:resource.value,replace:resource.replace})
  const canSend=canAsk&&online&&!window.hq?.utility
  const showQuestion=canAsk&&!!path&&!!v&&v.type!=='image'
  const spreadsheet=(v?.type==='workbook'&&!!v.data)||(v?.type==='text'&&isTable(file.name))
  const askLabel=otherBot?uiText('Ask %@').replace('%@',()=>otherBot.name):uiText('Ask Bot')
  const sheetAsk=showQuestion&&spreadsheet&&(
    <button type="button" className="secondary sheet-ask" ref={askButton} aria-expanded={asking}
      title={asking?uiText('Hide field'):askLabel} onClick={()=>asking?hideQuestion():setAsking(true)}>
      <MessagesSquare size={15} aria-hidden="true"/>
      <span className="ellipsis">{asking?uiText('Hide field'):askLabel}</span>
    </button>
  )
  async function sendNow(){
    const words=question.trim()
    if(!canSend||changingPage||pages.sending||!words||!path)return
    const {text,request}=askMessage({question:words,file:linked?.name||file.name,path:claw?undefined:path,page:generated,point})
    // OpenClaw has one text for the bubble and the Bot.
    if(await pages.ask(text,claw?undefined:{request})){write(old=>old.trim()===words?'':old);select(point?.version?{version:point.version}:undefined)}
  }
  function eligible(){
    const s=get(),t=s.threads[key]
    if(s.modal!=='file'||s.viewer!==viewer||!t||t.sid!==viewer.sid||t.profile!==profile||t.readonly||t.archived||t.submitting||
      t.loading||t.prompts.length&&!isHQ(s.host)||s.workEdit||s.host?.readOnly)throw Error('Return to the original chat before editing its draft.')
    return t
  }
  function finish(note:string,keepOpen=false){
    const t=eligible()
    setDraft([t.draft,note].filter(Boolean).join('\n\n'),key)
    if(!keepOpen)navigate('chat')
  }
  const drafted=(t?:{files:Attachment[]})=>!!t?.files.some(f=>f.id===file.id&&!f.missing)
  async function attach(name:string,data:ArrayBuffer,note:string){
    eligible()
    const copy=await window.hq.call('stage',{name,mime:'image/png',data})
    eligible()
    if(currentGallery.current.index!==index||currentGallery.current.notes!==notes)
      throw Error('The photo changed. Review the edits and add the copy again.')
    // A photo still in the draft is swapped in its place. Any other one keeps its original.
    const replacing=drafted(get().threads[key])
    if(replacing)update(key,old=>({...old,files:old.files.map(f=>f.id===file.id?copy:f)}))
    else await addFiles([copy],key)
    if(!get().threads[key]?.files.some(f=>f.id===copy.id))return
    // Attaching one photo must not implicitly discard or attach its neighbors.
    const next=photos.findIndex((_,i)=>i!==index&&edited(notes[i]))
    finish(gallery?JSON.stringify(copy.name)+'\n'+note:note,next>=0)
    if(next>=0){
      if(replacing)set({viewer:{...viewer,photos:photos.map(f=>f.id===file.id?copy:f)}})
      mark(old=>({...old,[index]:blank}))
      askDiscard(false)
      page(next)
      toast(replacing?uiText('Markup applied. Review the remaining edits.'):'Copy added to the draft. Review the remaining edits.')
    }
  }
  function ask(){
    if(!canAsk||changingPage||!question.trim()||!path)return
    // OpenClaw receives the attachment name and bytes, never its local path.
    const context=(generated?'Page':'File')+(claw?'':remote?' on the gateway':computerWords(' on this Mac'))
    const reference=claw?(linked?.name||file.name).split(/[\\/]/).at(-1):path
    const info=[context+' — '+JSON.stringify(reference),remote&&!claw&&(origin?.sid||viewer.sid)?'Source chat — '+JSON.stringify(origin?.sid||viewer.sid):'',point?.version?'Version '+point.version:'',
      point?.selector?'Selected element — '+JSON.stringify(point.selector):'',
      point?.text?'Page text — '+JSON.stringify(point.text):'',
      point?.position?'Point on the page — '+point.position:''].filter(Boolean).join('\n')
    const note=question.trim()+'\n\n'+info
    try{
      if(newDraft){
        if(get().reply||get().host?.readOnly||get().viewer!==viewer)throw Error('Return to this Bot before editing a draft.')
        startDraft(profile,note)
      }else finish(note)
    }catch(e){toast(e)}
  }
  useEffect(()=>{
    if(!gallery||discard)return
    const keydown=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.metaKey||event.altKey||event.ctrlKey||(event.target as Element)?.matches('input,select,textarea,canvas'))return
      if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
        event.preventDefault()
        page(i=>Math.min(photos.length-1,Math.max(0,i+(event.key==='ArrowLeft'?-1:1))))
      }
    }
    window.addEventListener('keydown',keydown)
    return ()=>window.removeEventListener('keydown',keydown)
  },[gallery,discard,photos.length])
  const blockedNotice = fileViewerNotice({
    isImage: v?.type === 'image',
    canDraft,
    canAsk,
    draftChanged,
    readOnly,
    threadReadonly: threadInfo.readonly,
    archived: threadInfo.archived,
    busy: !!(threadInfo.submitting || threadInfo.loading || (threadInfo.hasPrompts && !hq) || get().workEdit),
    roomBlocked: !!(file.roomFile || profile.startsWith('room:')),
    hasLink: link,
  })
  const leave=()=>{if(displace&&origin&&sourceSid)void selectBot(origin.profile,sourceSid);else modal()}
  return <Dialog label={linked?.name||file.name} className={"file-dialog"+(isTable(file.name)?" sheet-file":"")} header onClose={()=>{chooseDisplace(false);draftChanged?askDiscard(true):modal()}}
    footer={discard?<div className="file-tools" role="alert"><span>{uiText("Discard unsaved edits?")}</span>
      <button className="secondary" onClick={()=>askDiscard(false)}>{uiText("Keep editing")}</button>
      <button className="secondary danger" onClick={leave}>{uiText("Discard")}</button>
    </div>:path?<><span className="file-path ellipsis muted" title={path}>{path}</span>
      <button className="secondary" onClick={()=>void copy(path)}>{link?uiText("Copy link"):uiText("Copy path")}</button>
      {v&&v.size>0&&<small>{formatBytes(v.size)}</small>}
      {!linked&&!link&&(!remote||own)&&!pin&&<button className="secondary" onClick={()=>void(own?window.hq.call('hqFile',file.hqFile?{...file.hqFile,action:'reveal'}:{profile,sid:origin?.sid||viewer.sid||'',path:file.path!,action:'reveal'}):file.folderRef?window.hq.call('folderReveal',file.folderRef):window.hq.call('showFile',{path})).catch(toast)}>
        <FolderOpen size={15}/>{uiText("Show in Finder")}</button>}
    </>:undefined}>
    <div className="dialog-body">
      <div className="viewer-head">
      {!linked&&<DetachButton profile={profile} disabled={draftChanged||exporting} view={{kind:'file',preview:file,viewer,fileSource:origin}}/>}
      {gallery&&<div className="file-tools">
        <Button icon={ChevronLeft} plain label={uiText("Previous photo")} disabled={!index||discard} onClick={()=>page(index-1)}/>
        <span role="status">{index+1} of {photos.length}</span>
        <Button icon={ChevronRight} plain label={uiText("Next photo")} disabled={index+1===photos.length||discard} onClick={()=>page(index+1)}/>
      </div>}
      {v?.sourceId&&v.type!=='image'&&<div className="file-tools file-transfers">
        <Button plain label={uiText("Save a copy")} icon={Download} disabled={exporting} onClick={()=>void transfer()}/>
        {apple&&<Button plain label={uiText("Share file")} icon={Share} disabled={exporting} onClick={()=>void transfer(true)}/>}
      </div>}
      {(origin||!claw&&path&&!file.roomFile&&!file.folderRef&&!readOnly)&&<div className="file-source">
        {origin&&origin.sources&&origin.sources.length>1&&<select className="field" aria-label={uiText("Source chat")} value={sourceSid} onChange={e=>chooseSource(e.target.value)}>
          {origin.sources.map(s=><option value={s.sid} key={s.sid}>{s.title}</option>)}
        </select>}
        {origin&&sourceSid&&!file.roomFile&&<button type="button" className="secondary open-source-chat" title={uiText("Open source chat")} aria-label={uiText("Open source chat")} onClick={()=>{
          if(draftChanged){chooseDisplace(true);askDiscard(true)}
          else void selectBot(origin.profile,sourceSid)
        }}><MessagesSquare size={15}/><span>{uiText("Open source chat")}</span></button>}
        {!claw&&origin&&!linked&&<HideArtifact source={origin} dirty={draftChanged}/>}
        {!linked&&!file.taskFile&&!file.roomFile&&!file.folderRef&&!draftChanged&&<PinControl key={file.id} profile={profile} file={file} thread={pinThread} sid={origin?.sid} pin={pin}/>}
      </div>}
      </div>
      {resource.progress?<div className="progress" role="status"><Spinner/><TransferWords row={resource.progress}/>
        <button className="secondary" onClick={()=>cancelTransfer(resource.progress!.id)}>{uiText("Cancel")}</button></div>:<Feedback {...resource}/>}
      {v?.truncated&&<p className="hint">{uiText("Preview shortened. Save a copy for the complete file.")}</p>}
      {v?.type==='image'&&v.data&&<PhotoMarkup key={file.id} source={v.data} name={file.name} edits={edits}
        update={next=>mark(old=>({...old,[index]:next}))} attach={canDraft?attach:undefined} replaces={threadInfo.drafted}/>}
      {(v?.type==='video'||v?.type==='audio')&&<MediaPlayer file={file} preview={v}/>}
      {v?.type==='pdf'&&v.data&&<Suspense fallback={<Feedback loading/>}><PdfPreview data={v.data} name={file.name}/></Suspense>}
      {v?.type==='workbook'&&v.data&&<WorkbookPreview data={v.data} ask={sheetAsk}/>}
      {isNote&&resource.value&&<NoteReader root={resource.value} dirty={draftChanged} changed={readNote}
        busy={changingPage} wait={changePage}/>}
      {!isNote&&v?.type==='text'&&(generated?
        <GeneratedPage file={file} source={v.data||''} profile={profile} select={select} point={point} pin={pin}
          dirty={!!question.trim()} busy={changingPage} wait={changePage}
          fresh={pages.fresh} apply={pages.apply} talk={canSend&&!claw?pages.talk:undefined}
          reload={resource.reload} enabled={canAsk} sourceId={v.sourceId} versions={!claw&&(!remote||!!v.sourceId)&&!file.folderRef&&!file.roomFile&&!!path}/>:
        <TablePreview name={file.name} text={v.data||''} ask={sheetAsk}/>)}
      {blockedNotice && <p className="hint" role="status">{blockedNotice}</p>}
      {showQuestion&&(!spreadsheet||asking)&&<form className="file-question" ref={questionForm}
        onKeyDown={e=>{
          if(!spreadsheet||e.key!=='Escape'||e.nativeEvent.isComposing)return
          e.preventDefault()
          e.stopPropagation()
          hideQuestion()
        }}
        onSubmit={e=>{e.preventDefault();if(canSend)void sendNow();else ask()}}>
        <label>{generated?(point?.selector?uiText("Comment on selection"):uiText("Ask about this page")):uiText("Ask about this file")}
          <input className="field" disabled={changingPage} placeholder={newDraft?'Ask '+otherBot.name+' in a new draft':uiText("Add a question to the current chat")} onFocus={()=>questionForm.current?.scrollIntoView({block:'nearest'})} value={question} onChange={e=>write(e.target.value)}/>
        </label>
        <button type={canSend?'button':'submit'} className="secondary" disabled={changingPage||pages.sending||!question.trim()} onClick={canSend?ask:undefined}>{newDraft?'Add to '+otherBot.name+' draft':uiText("Add to draft")}</button>
        {canSend&&<button className="primary" disabled={changingPage||pages.sending||!question.trim()}>{uiText("Send")}</button>}
      </form>}
      {pages.note&&<p className="hint" role="status">{pages.note}</p>}
      {pages.dialog}
      {link&&path&&<button className="secondary" onClick={()=>openWebLink(path)}>{uiText("Open link")}</button>}
      {!link&&v?.type==='other'&&<DocumentPreview token={v.sourceId} name={file.name} remote={remote}/>}
    </div>
  </Dialog>
}
