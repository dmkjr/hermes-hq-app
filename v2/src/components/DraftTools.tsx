import { uiText } from '../shared/localization'
import {useLayoutEffect,useRef,useState,type RefObject} from 'react'
import {Link2,X} from 'lucide-react'
import {Button,Dialog} from './ui'
import {isHQ} from '../shared/availability'
import {addLink,canEditDraft,get,openWebLink,toast,useHQ} from '../store'
import {draftURL,shortLink,splitLinks} from '../shared/draftLinks'
import {UserMarkdown} from './UserMarkdown'

/** `add` keeps the link in a draft this window's chats do not own. It throws when the link can't be added. */
export function AddLink({chatKey,close,add}:{chatKey:string;close:()=>void;add?:(url:string)=>void}){
 const [text,write]=useState('')
 const locked=useHQ(s=>!add&&!canEditDraft(s.host,s.threads[chatKey]))
 const url=draftURL(text)
 const invalid=text.trim()&&!url
 return <Dialog header label={uiText("Add link")} onClose={close}
   footer={<><button className="secondary" onClick={close}>{uiText("Cancel")}</button>
   <button className="primary" form="draft-link" type="submit" disabled={!url||locked}>{uiText("Attach")}</button></>}>
  <form id="draft-link" className="dialog-body link-form" onSubmit={e=>{
     e.preventDefault()
     if(add){
       if(url)try{add(url);close()}catch(error){toast(error)}
       return
     }
     const state=get(), thread=state.threads[chatKey]
     if(!url||!thread)return
     if(!canEditDraft(state.host,thread))return toast(uiText("This chat is read-only."))
     if(thread.submitting&&!isHQ(state.host))return toast(uiText("Wait for this message to finish sending."))
     try {if(addLink(url,chatKey))close()}catch(error){toast(error)}
   }}>
   <input className="field" data-focus inputMode="url" aria-label={uiText("Web address")} placeholder="https://example.com/post" spellCheck={false}
     maxLength={8192} autoComplete="off" value={text} disabled={locked} onChange={e=>write(e.target.value)}
     aria-invalid={!!invalid} aria-describedby="link-explanation"/>
   <p className="hint" id="link-explanation">{locked?uiText("This chat is read-only."):invalid?uiText("Use an http or https address without a username or password."):uiText("The link will be included in your next message.")}</p>
  </form>
 </Dialog>
}

export function DraftLink({url,remove}:{url:string;remove:()=>void}){
 return <div className="file-chip draft-link" title={url}><Link2 size={16}/><strong>{shortLink(url)}</strong>
 <Button plain icon={X} size={14} label={'Remove '+shortLink(url)} onClick={remove}/></div>
}
export function UserText({text}:{text:string}){
 const lifted=splitLinks(text)
 return <>{lifted.links.map(url=><button className="sent-link" data-link={url} key={url} title={url} onClick={()=>openWebLink(url)}>
   <Link2 size={14}/><span className="ellipsis">{shortLink(url)}</span></button>)}<UserMarkdown text={lifted.text}/></>
}

const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n))
export function useDraftSize(input:RefObject<HTMLTextAreaElement|null>,key:string,text:string,listening:boolean){
 const [opened,expand]=useState<string>()
 const [offer,show]=useState(false)
 const [height,resize]=useState<number>()
 const [bounds,measure]=useState({min:140,max:500,normal:320})
 const drag=useRef<{y:number;height:number}|undefined>(undefined)
 const saved=useRef<{start:number;end:number;direction:'forward'|'backward'|'none';scroll:number}|undefined>(undefined)
 const expanded=opened===key && !listening
 const current=clamp(height??bounds.normal,bounds.min,bounds.max)
 useLayoutEffect(()=>{
   const el=input.current
   if(!el||listening)return
   const dock=el.closest<HTMLElement>('.composer-dock')
   const pane=dock?.parentElement
   if(!pane||!dock)return
   function fit(){
     if(!el||!dock||!pane)return
     if(!expanded){
       if(el.style.height)el.style.removeProperty('height')
       // Chromium field-sizing: content sizes the textarea without collapsing to 20px.
       show(el.value.length>0 && el.offsetHeight>=76 && el.scrollHeight>=80)
       return
     }
     const available=pane.clientHeight-(dock.offsetHeight-el.offsetHeight)
     const max=Math.max(80,Math.floor(available-112))
     const min=Math.min(max,200)
     const normal=clamp(Math.round(Math.min(available*.62,available-160)),min,max)
     measure(b=>b.max===max&&b.min===min&&b.normal===normal?b:{min,max,normal})
   }
   fit()
   const observer=new ResizeObserver(fit)
   observer.observe(pane)
   observer.observe(expanded?dock:el)
   return ()=>observer.disconnect()
 },[expanded,input,key,listening])
 useLayoutEffect(()=>{if(!listening&&!expanded&&!text)show(false)},[expanded,listening,text])
 useLayoutEffect(()=>{
   const el=input.current
   if(!el)return
   if(expanded)el.style.height=current+'px'
   const pos=saved.current
   if(pos){
     el.focus({preventScroll:true})
     el.setSelectionRange(pos.start,pos.end,pos.direction)
     el.scrollTop=pos.scroll
     saved.current=undefined
   }
 },[expanded,current,input])
 useLayoutEffect(()=>{if(!text.trim())expand(undefined)},[text,key])
 function toggle(){
   const el=input.current
   if(el)saved.current={start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,scroll:el.scrollTop}
   expand(expanded?undefined:key)
 }
 useLayoutEffect(()=>{
   const field=input.current
   if(!field||listening)return
   field.addEventListener('hq-expand',toggle)
   return ()=>field.removeEventListener('hq-expand',toggle)
 },[input,expanded,listening,key])
 const grip=<div className="draft-grip" role="separator" aria-orientation="horizontal" aria-label={uiText("Draft height")}
   aria-valuemin={bounds.min} aria-valuemax={bounds.max} aria-valuenow={current} tabIndex={0}
   onDoubleClick={()=>resize(undefined)}
   onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current={y:e.clientY,height:current}}}
   onLostPointerCapture={()=>drag.current=undefined}
   onPointerMove={e=>{if(drag.current && e.currentTarget.hasPointerCapture(e.pointerId)){
     resize(clamp(Math.round(drag.current.height+drag.current.y-e.clientY),bounds.min,bounds.max))
   }}}
   onKeyDown={e=>{
     if(e.key==='Escape'){e.stopPropagation();e.preventDefault();toggle();return}
     const values:Record<string,number>={ArrowUp:current+20,ArrowDown:current-20,Home:bounds.min,End:bounds.max}
     if(Object.hasOwn(values,e.key)){e.preventDefault();resize(clamp(values[e.key],bounds.min,bounds.max))}
   }}/>
 return {grip,toggle,expanded,offer:expanded||offer}
}
