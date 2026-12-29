import {record} from './identity'
import {defaultPage,keepFavoriteExtensions} from './quickActions'
import {favoriteKey,modelKey,modelKeys} from './modelPreferences'
import {mergeTeammateDismissals,teammateDismissalsKey} from './teammateDismissals'

export const syncLabels={
  bots:'Bot and section order',
  hidden:'Files hidden from the library',
  sessions:'Session order, read state and projects',
  settings:'Appearance and chat preferences',
  favorites:'Favorites and pages',
  library:'Saved prompts and word corrections',
  providers:'Model and provider lists',
} as const
export type SyncName=keyof typeof syncLabels
export type SyncItem={id:string;[key:string]:unknown}
export type SyncValue=Record<string,unknown>|string[]
export type SyncData=Partial<Record<SyncName,SyncValue>>
export type SyncStatus={busy?:boolean;message?:string;at?:number}
export type SyncRequest={data:SyncData;readOnly?:boolean}
export type SyncAnswer={data:SyncData;at:number;notWritten?:boolean}
export const syncPrefix='hermes-hq-sync.'
export const syncNames=Object.keys(syncLabels) as SyncName[]
export const sameValue=(a:unknown,b:unknown)=>a===b || JSON.stringify(a)===JSON.stringify(b)
export function mergeList<T>(base:T[],local:T[],remote:T[],key:(item:T)=>string=String,preferLocalOrder=false):T[]{
  const index=(items:T[])=>new Map(items.map(item=>[key(item),item]))
  const prior=index(base),mine=index(local),theirs=index(remote)
  const all=[...new Set(preferLocalOrder?[...mine.keys(),...theirs.keys()]:[...theirs.keys(),...mine.keys()])]
  const result:T[]=[]
  for(const id of all){
    const before=prior.get(id),left=mine.get(id),right=theirs.get(id)
    if(before!==undefined && (left===undefined || right===undefined))continue
    const v=left===undefined?right:right===undefined||!sameValue(left,before)?left:right
    if(v!==undefined)result.push(v)
  }
  return result
}
const ordered=(a:unknown):unknown[]=>Array.isArray(a)?a:[]
function chatIdentity(key:string,value:unknown){
  const row=record(value),id=key==='botThreads'?row.storedId:row.id
  return typeof row.profile==='string' && typeof id==='string'?JSON.stringify([row.profile,id]):itemID(value)
}
const itemID=(value:unknown)=>typeof value==='string'?value:String(record(value).id??JSON.stringify(value))
function modelIdentity(value:unknown) {
  if(typeof value==='string')return favoriteKey(value)
  const {provider,id}=record(value)
  return typeof provider==='string'&&typeof id==='string'?favoriteKey(modelKey(provider,id)):itemID(value)
}
function orderChanged(base:unknown[],mine:unknown[],itemID:(value:unknown)=>string){
  const old=new Set(base.map(itemID)),local=new Set(mine.map(itemID))
  return !sameValue(base.map(itemID).filter(id=>local.has(id)),mine.map(itemID).filter(id=>old.has(id)))
}
// No mutation of the input, including on a retry. Apply only properties
// edited on this device. A removed entry stays removed across a rebase.
export function mergeDocument(name:SyncName,baseline:SyncValue|undefined,local:SyncValue,remote:SyncValue|undefined):SyncValue{
  if(remote===undefined)return local
  if(sameValue(local,baseline))return remote
  if(sameValue(remote,baseline))return local
  if(name==='hidden')return mergeList((baseline??[]) as string[],local as string[],remote as string[]).slice(-400)
  const base=record(baseline),mine=record(local),other=record(remote)
  const out={...other}
  for(const k of new Set([...Object.keys(base),...Object.keys(mine)])){
    const was=base[k],left=mine[k],right=other[k]
    if(sameValue(left,was))continue
    if(name==='settings'&&k===teammateDismissalsKey){out[k]=mergeTeammateDismissals(left,right);continue}
    if(Array.isArray(left) && Array.isArray(right)){
      // On first sync a synthesized Home page is not a local edit. Keep
      // the native page's name, symbol and ordering exactly as received.
      if(name==='favorites'&&k==='pages'&&baseline===undefined&&sameValue(left,[defaultPage])&&right.some(p=>p.id==='main'))continue
      const before=ordered(was)
      const recent=name==='settings'&&k===modelKeys.recent
      const identity=name==='sessions' && (k==='botThreads'||k==='botChatShortcuts')?
        (row:unknown)=>chatIdentity(k,row):recent||(name==='settings'&&k===modelKeys.stars)?modelIdentity:itemID
      // Recent models are keyed by provider + case-sensitive model ID.
      // A newly picked local model goes first, even if it had no previous rank.
      const localFirst=baseline!==undefined&&(recent||orderChanged(before,left,identity))
      const combined=mergeList(before,left,right,identity,localFirst)
      if(name==='favorites'&&(k==='tiles'||k==='pages')){
        const old=new Map(before.map(row=>[identity(row),row]))
        const latest=new Map(right.map(row=>[identity(row),row]))
        out[k]=combined.map(row=>keepFavoriteExtensions(row,latest.get(identity(row)),old.get(identity(row))))
      }else if(name==='sessions'&&k==='questionDismissals')out[k]=combined.slice(-256)
      else out[k]=recent?combined.slice(0,3):combined
    }else if(baseline===undefined && right!==undefined)continue
    else if(left!==null && typeof left==='object' && !Array.isArray(left) && right && typeof right==='object' && !Array.isArray(right)){
      const merged={...record(right)},before=record(was),now=record(left)
      for(const id of new Set([...Object.keys(before),...Object.keys(now)])){
        if(sameValue(before[id],now[id]))continue
        if(Object.hasOwn(now,id))merged[id]=now[id]
        else delete merged[id]
      }
      out[k]=merged
    }else if(left===undefined)delete out[k]
    else out[k]=left
  }
  return out
}
export function stringList(value:unknown,limit=500):string[]{
  return Array.isArray(value)?[...new Set(value.filter((id):id is string=>typeof id==='string'&&!!id&&id.length<=2048&&!id.includes('\0')))].slice(0,limit):[]
}
export function hiddenHQ(key:string){
  try{
    const a=JSON.parse(key)
    if(Array.isArray(a)&&a.length===2&&a.every(s=>typeof s==='string' && !!s && !s.includes('\x1f')))return a.join('\x1f')
  }catch{/* not a file reference */}
}
export function hiddenLocal(key:string){
  const at=key.indexOf('\x1f')
  if(at>0 && key.length>at+1)return JSON.stringify([key.slice(0,at),key.slice(at+1)])
}
// Round-trip hqn.composerStyle for older clients without applying it to the message bar.
export const hqSettingKeys=new Set((
  'hqn.appearance hqn.theme.skin hqn.theme.openClawSkin hqn.theme.chosen hqn.theme.desktopLook hqn.theme.skinBeforeLook '+
  'hqn.theme.highContrast hqn.theme.bubbleCorners hqn.theme.bubbleStyle hqn.theme.glassBubbles hqn.theme.topEdge '+
  'hqn.theme.desktopCorners hqn.theme.desktopRadius hqn.theme.desktopComposer hqn.theme.messageColour '+
  'hqn.theme.plainReplies hqn.workingRing hqn.usageBars hqn.head.style hqn.inAppTips hqn.introSplash hqn.fileBrowser '+
  'hqn.reactions hqn.reactions.touched hq.chat.toolCallStyle hq.chat.toolCallsAfterReply hq.chat.showFileChanges hq.chat.fileChanges '+
  'hqn.thinkingDrive hqn.newChatKeyBot hqn.newChatKeyMode hqn.newChatKeyProject hqn.shortcutDefaultBot hqn.newChatAsksProject '+
  'hqn.sendWhileBusy hqn.suggestNextMessage hqn.composerStyle hq.models.waitForCatalog hqn.completionSoundOn hqn.completionSoundVariant hq.voice.sendOnRelease '+
  'hq.voice.micButtonMode hq.voice.readRepliesAloud hq.voice.engine hq.voice.replyVoice hq.voice.memoSpeed hq.voice.liveWords '+
  'hq.artifactPins.view hq.artifactPins.gridNames pages.more.starmap.view capabilities.tools.sort '+teammateDismissalsKey
).split(' '))
export const accountKeys=['hq.favorite-commands|','hermes.desktop.favorite-models|','hermes.desktop.model-presets|','dispatch.chat.recentModels|',
  'hq.models.folded-providers|','pages.kanbanTab.override.','hqn.defaultProjectFolder.','pages.filesRoot.','hqn.botMessageColour.','hq.tileModels.']
export const sessionKeys=new Set(('chatOrder projectOrder botGroupOrder favoriteProjects archivedProjects projectActiveFirst projectBots codingProjects projectPinsLocal projectPins botChatShortcuts botThreads questionDismissals projectSorts projectKeep projectAutoDone projectNotify projectNewChat projectLooks projectBranchRows colors sortBy groupBy rowDetail recentPreview').split(' '))
export function allowedSetting(key:string) {
  return hqSettingKeys.has(key) || (key.length<=512 && accountKeys.some(k=>key.startsWith(k)) && key.includes('{account}') &&
    !/token|secret|passw|api[_-]?key|bearer|cookie|credential|session[_-]?key|private[_-]?key/i.test(key))
}
export type LocalSetting=string|boolean|number|string[]|Record<string,unknown>|Record<string,unknown>[]
export type AdvancedPreferences=Record<string,LocalSetting>
export const libraryKeys=new Set(['hq.prompts.library','hq.voice.wordFixes'])

