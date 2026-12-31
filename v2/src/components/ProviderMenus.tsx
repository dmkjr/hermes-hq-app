import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import {useState} from 'react'
import {Trash2} from 'lucide-react'
import {get,pref,toast,useHQ} from '../store'
import {alias,editExtra,extras,hiddenKeys,hideModels,menuKey,menuModels,nameChange,safeName,validModelId} from '../shared/providerMenus'
import {isHQ} from '../shared/availability'
import {sameValue} from '../shared/sync'
import type {ModelOptionProvider} from '../../vendor/hermes/gateway-contract.generated'
import {Button,Select,Toggle,Row} from './ui'

export function ProviderMenus({providers,current,onDone,catalogOnly}:{catalogOnly?:boolean;providers:ModelOptionProvider[];current?:string;onDone:()=>void}){
 const prefs=useHQ(s=>s.prefs.providerPrefs)
 const hq=useHQ(s=>isHQ(s.host))
 const [base]=useState(prefs)
 const [draft,set]=useState(prefs)
 const [provider,choose]=useState(current)
 const [labels,setLabels]=useState<Record<string,string>>({})
 const [model,enter]=useState('')
 const [query,search]=useState('')
 const [error,fail]=useState('')
 const p=providers.find(p=>p.slug===provider)??providers[0]
 if(!p)return <p className="hint">{uiText("Connect a provider to customize its menu.")}</p>
 const slug=p.slug
 const off=hiddenKeys(draft)
 const extra=extras(draft,slug)
 const all=menuModels(draft,p).filter(id=>!catalogOnly||p.models?.includes(id))
 const shown=all.filter(id=>[id,alias(draft,slug,id)].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
 const disabled=off.has(menuKey(slug,'*'))
 function labelProps(id?:string){
   const key=menuKey(slug,id??'*')
   return {value:labels[key]??alias(draft,slug,id),onChange:(e:React.ChangeEvent<HTMLInputElement>)=>{
     const value=e.target.value
     setLabels({...labels,[key]:value})
     set(nameChange(draft,slug,value,id))
     fail('')
   }}
 }
 function save(){
   if(Object.values(labels).some(v=>v.trim()&&!safeName(v)))return fail('Remove addresses, keys or control characters from your labels.')
   if(!sameValue(base,get().prefs.providerPrefs))return fail('Menus changed in another window. Reopen Menus and review your edits.')
   pref({providerPrefs:draft})
   toast('Model menus saved')
   onDone()
 }
 function add(){
   const id=model.trim()
   if(!validModelId(slug,id)||all.includes(id))return fail('Enter a new model ID without spaces, a URL or a key.')
   set(editExtra(draft,slug,id))
   enter('');search('');fail('')
 }
 return <form id="provider-menu-form" className="dialog-body provider-menus" onSubmit={e=>{e.preventDefault();save()}}>
   <div className="provider-options">
     <Select label={uiText("Provider to customize")} value={slug} options={providers.map(p=>[p.slug,p.name||p.slug])}
        change={id=>{choose(id);enter('');search('');fail('')}}/>
   </div>
   <small>{hq?uiText('These names and choices only change what HQ shows. The current model stays visible.'):'Labels and visibility apply to this gateway. The gateway still receives the original IDs. The current model stays visible.'}</small>
   <Row detail={hq?undefined:slug} right={<Toggle label={uiText("Show provider")} on={!disabled} change={v=>set(hideModels(draft,slug,['*'],!v))}/>}>{uiText("Show provider")}</Row>
   <input className="field" aria-label={uiText("Provider label")} maxLength={100} placeholder={p.name||slug}
     {...labelProps()}/>
   {!disabled&&<>
     <div className="provider-options">
       <input type="search" className="field" aria-label={uiText("Filter model IDs")} placeholder={uiText("Filter model IDs")} value={query} onChange={e=>search(e.target.value)}/>
       <button type="button" className="link" onClick={()=>set(hideModels(draft,slug,shown,false))}>{uiText("Show all")}</button>
       <button type="button" className="link" onClick={()=>set(hideModels(draft,slug,shown,true))}>{uiText("Hide all")}</button>
     </div>
     {shown.map(id=><div className="model-name-edit" key={id}>
       <label>{id}<input className="field" aria-label={'Label for '+id} placeholder={uiText("Default name")} maxLength={100}
         {...labelProps(id)}/></label>
       <Toggle label={'Show '+id} on={!off.has(menuKey(slug,id))} change={v=>set(hideModels(draft,slug,[id],!v))}/>
       {extra.includes(id)&&<Button plain icon={Trash2} label={'Remove '+id+' from menu'} onClick={()=>{
         const next={...labels}
         delete next[menuKey(slug,id)]
         setLabels(next)
         set(editExtra(draft,slug,id,true))
       }}/>}
     </div>)}
     {!catalogOnly&&<div className="provider-options">
       <input className="field" aria-label={uiText("Additional model ID")} placeholder={uiText("Additional model ID")} value={model} maxLength={256}
        onChange={e=>enter(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();add()}}}/>
       <button type="button" className="secondary" disabled={!model.trim()} onClick={add}>{uiText("Add to menu")}</button>
     </div>}
   </>}
   {error&&<div role="alert" className="error">{errorWords(error)}</div>}
 </form>
}
