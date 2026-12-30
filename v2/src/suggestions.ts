import { windowHidden } from './windowVisibility'
import { startVisibleInterval } from './useVisibleInterval'
import {useEffect,useSyncExternalStore} from 'react'
import {get,useHQ,toast} from './store'
import type {DeckSnapshot} from './shared/checkins'

type State={snapshot?:DeckSnapshot;undo?:{id:string;until:number};error?:string}
type Store={
  state:State
  listeners:Set<()=>void>
  subscribe:(fn:()=>void)=>()=>void
  snapshot:()=>State
  task?:Promise<void>
  last:number
}
function createStore():Store{
  const listeners=new Set<()=>void>()
  const s:Store={
    state:{},
    listeners,
    subscribe(fn){
      listeners.add(fn)
      return ()=>{listeners.delete(fn)}
    },
    snapshot(){
      return s.state
    },
    last:0,
  }
  return s
}
const profiles=new Map<string,Store>()
const inactive:Store=createStore()
function store(profile:string){
 if(!profile)return inactive
 if(!profiles.has(profile))profiles.set(profile,createStore())
 return profiles.get(profile)!
}
function patch(s:Store,next:Partial<State>){
 s.state={...s.state,...next}
 s.listeners.forEach(f=>f())
}
export function refreshDeck(profile:string,force=false){
 if(!profile)return
 const s=store(profile)
 if(s.task)return s.task
 if(!force&&Date.now()-s.last<30000)return
 s.last=Date.now()
 const online=get().status==='online'&&!get().host?.readOnly
 s.task=window.hq.call('deck',{profile,action:online?'sync':'read'}).then(snapshot=>{
   patch(s,{snapshot,error:undefined})
 }).catch(()=>{
   patch(s,{error:'Couldn’t refresh suggestions. Check the connection and try again.'})
 }).finally(()=>{s.task=undefined})
 return s.task
}
export function useSuggestions(profile:string){
 const online=useHQ(s=>s.status==='online'&&!s.host?.readOnly)
 const readOnly=useHQ(s=>s.host?.readOnly)
 const s=store(profile)
 const state=useSyncExternalStore(s.subscribe,s.snapshot)
 useEffect(()=>{
   if(!profile)return
   void refreshDeck(profile,true)
   function refresh(){if(document.hasFocus()&&!windowHidden())void refreshDeck(profile)}
   window.addEventListener('focus',refresh)
   const stop=startVisibleInterval(refresh,60000,{runOnVisible:false})
   return ()=>{stop();window.removeEventListener('focus',refresh)}
 },[profile,online])
 async function choose(id:string,action:'hide'|'undo'){
   if(!id||!profile||readOnly)return
   if(s.task)await s.task
   try{
    const snapshot=await window.hq.call('deck',{profile,id,action})
    const undo=action==='hide'&&snapshot.states[id]==='hidden'&&snapshot.canUndo?{id,until:Date.now()+5000}:undefined
    patch(s,{snapshot,undo,error:undefined})
    if(undo)window.setTimeout(()=>{
     if(s.state.undo===undo)patch(s,{undo:undefined})
     if(get().status==='online')void refreshDeck(profile,true)
    },5100)
    else void refreshDeck(profile,true)
    return action==='hide'?snapshot.states[id]==='hidden':!snapshot.states[id]
   }catch(e){toast(e)}
 }
 return {...state,choose,readOnly}
}
