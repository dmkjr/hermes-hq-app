import {clawPlaces,desktopGroups,desktopTools} from './clawSections'
import {isGatewayTool} from './gatewayTools'
import {workPages,defaultPins,type Destination} from '../workspace'
import {workRoute} from './gatewayActions'
import { canOpenAgent, canOpenPreference, isHQ, isOpenClaw } from './availability'
import {isPluginPage,pluginPageId} from './pluginPages'
import type {AgentPage} from './agent'
import type {SettingsTab} from '../store'
import type {AdvancedPreferences} from './sync'
import type {HostInfo} from './types'
export type RailLayout={order:string[];hidden:string[]}
type Pins={workspacePins:Destination[];nativePins:string[];railLayout?:RailLayout}
type RailPrefs=Pins&{appearance?:AdvancedPreferences}
export const kanbanKey='pages.kanbanTab.override.{account}'
export function kanbanMode(p:RailPrefs){
 const mode=p.appearance?.[kanbanKey]
 return mode==='off'||mode==='on'?mode:'auto'
}
// The shared tab preference is an overlay. Switching it back to Automatic
// restores this window's original pins, including a dormant or hidden one.
export function sidebarLayout(p:RailPrefs){
 const saved=railLayout(p)
 const mode=kanbanMode(p)
 if(mode==='auto')return saved
 const order=mode==='on'&&!saved.order.includes('board')?[...saved.order,'board']:saved.order
 const hidden=saved.hidden.filter(id=>id!=='board')
 if(mode==='off'&&order.includes('board'))hidden.push('board')
 return {order,hidden}
}
export function commitLayout(p:RailPrefs,draft:RailLayout,reset=false):RailPrefs{
 const mode=kanbanMode(p)
 if(mode==='auto')return saveRail(draft)
 const visible=draft.order.includes('board')&&!draft.hidden.includes('board')
 if(reset||visible!==(mode==='on'))return {...saveRail(draft),appearance:{...p.appearance,[kanbanKey]:'auto'}}
 const original=railLayout(p)
 // Editing other destinations must not materialize a forced pin or change
 // its saved hidden state.
 if(!original.order.includes('board'))return saveRail({order:draft.order.filter(id=>id!=='board'),hidden:draft.hidden.filter(id=>id!=='board')})
 if(draft.order.includes('board')){
  const hidden=draft.hidden.filter(id=>id!=='board')
  if(original.hidden.includes('board'))hidden.push('board')
  return saveRail({...draft,hidden})
 }
 return saveRail(draft)
}
// Both open in the Files page: the library, or a folder's Git changes.
export const filesPlaces=['artifacts','review']
// iPhone lists these in Settings and can pin each one. They open in this window's Settings too.
export const settingsPlaces:Readonly<Record<string,{page:AgentPage;query?:string}|{tab:SettingsTab}>>={
 profiles:{page:'profile'},messaging:{page:'channels',query:'catalog'},webhooks:{page:'channels',query:'webhooks'},
 capabilities:{page:'extensions'},vault:{tab:'Vault & keys'},shopping:{page:'extensions',query:'shopping'},
}
export const isSettingsPlace=(id:string)=>Object.hasOwn(settingsPlaces,id)
// A restored legacy pin must stay with the active account.
export const builtIn=['sessions','gateway','workspace-gateways','settings','config:voice','usage','home','command-center','artifacts','review']
export function inWindow(id:string){return builtIn.includes(id)||isWork(id)||isGatewayTool(id)||id==='device-access'||isSettingsPlace(id)||isPluginPage(id)}
// Connect Apps belongs to this window. Keep its pin out of the companion's URL registry.
export const workspaceEntries=[...desktopGroups.flatMap(group=>group.entries), { id: 'connect-apps', title: 'Connect Apps' }]
export const nativeIds=workspaceEntries.map(x=>x.id).filter(id=>!workPages.includes(id as Destination))
const isPin=(id:string)=>nativeIds.includes(id)||isPluginPage(id)
export const isDivider=(id:string)=>/^separator-\d{1,3}$/.test(id)
export const isWork=(id:string):id is Destination=>workPages.includes(id as Destination)
export const resetRail: Pins={workspacePins:[...defaultPins],nativePins:[],railLayout:undefined}

export function defaultRail(host?:HostInfo):Pins {
 if (!isOpenClaw(host)) return resetRail
 // The first host reply can precede the gateway handshake. Keep Jobs dormant
 // until railAvailable sees cron.list, just like a restored pin.
 return saveRail({ order: ['bots', 'sessions', 'jobs', 'gateway'], hidden: [] })
}

// What HQ's own Bots have today. Everything else stays out of More, pins and search.
const hqPlaces=['bots','sessions','gateway','workspace-gateways','settings','config:voice','home','connect-apps','composio']
export function railAvailable(id:string,host?:HostInfo){
 if(isHQ(host))return hqPlaces.includes(id)||id==='usage'&&canOpenAgent(host,'system','gateway-usage')||isDivider(id)||isWork(id)&&['jobs','files','memory','skills','tiles','tasks'].includes(id)&&!!workRoute(host,id)
 if(id==='plugin-page.hermes-hq-gbrain')return !isOpenClaw(host)&&!!host?.gbrainProfile&&host.gbrainInstalled?.[host.gbrainProfile]===true
 if(isPluginPage(id))return !isOpenClaw(host)&&!!host?.pluginPages?.some(page=>pluginPageId(page.name)===id)
 if(isSettingsPlace(id)){
  const place=settingsPlaces[id]
  return !isOpenClaw(host)&&('tab' in place?canOpenPreference(host,place.tab):canOpenAgent(host,place.page,place.query))
 }
 if(id==='command-center')return !isOpenClaw(host)
 if(filesPlaces.includes(id))return !isOpenClaw(host)&&!!workRoute(host,'files')
 if(id==='device-access')return host?.platform==='darwin'&&!isOpenClaw(host)
 if(!isOpenClaw(host)&&Object.hasOwn(desktopTools,id))return false
 if(isGatewayTool(id))return !isOpenClaw(host)
 if(isOpenClaw(host)&&Object.hasOwn(clawPlaces,id))return canOpenAgent(host,'system',clawPlaces[id])
 return isWork(id)?!!workRoute(host,id):id==='bots'||isDivider(id)||builtIn.includes(id)||!!host?.nativeWorkspace&&nativeIds.includes(id)&&(!isOpenClaw(host)||id.startsWith('openclaw:')||id==='workspace-gateways')
}
export function railLayout(prefs:Pins):RailLayout{
 const {workspacePins,nativePins,railLayout:saved}=prefs
 const selected=new Set(['bots',...workspacePins.filter(isWork),...nativePins.filter(isPin)])
 const order:string[]=[]
 if(Array.isArray(saved?.order))for(const id of saved.order.slice(0,100)){
    if(typeof id==='string'&&!order.includes(id)&&(selected.has(id)||isDivider(id)))order.push(id)
 }
 if(!order.includes('bots'))order.unshift('bots')
 for(const id of selected)if(!order.includes(id))order.push(id)
 const hidden=order.filter(id=>!isDivider(id)&&Array.isArray(saved?.hidden)&&saved.hidden.includes(id))
 if(hidden.includes('bots')&&(!order.includes('sessions')||hidden.includes('sessions')))hidden.splice(hidden.indexOf('bots'),1)
 return {order,hidden}
}
export function visibleRail(prefs:RailPrefs,host?:HostInfo){
 const {order,hidden}=sidebarLayout(prefs)
 const pins=order.filter(id=>!hidden.includes(id)&&railAvailable(id,host))
 return pins.filter((id,i)=>!isDivider(id)||i>0&&!isDivider(pins[i-1])&&pins.slice(i+1).some(id=>!isDivider(id)))
}
export function saveRail(next:RailLayout): Pins {
 const workspacePins=next.order.filter(isWork)
 const nativePins=next.order.filter(isPin)
 const layout=railLayout({workspacePins,nativePins,railLayout:next})
 return {workspacePins,nativePins,railLayout:layout}
}
export function pinChange(prefs:RailPrefs,id:string):RailPrefs{
 const {order,hidden}=id==='board'?sidebarLayout(prefs):railLayout(prefs)
 const visible=order.includes(id)&&!hidden.includes(id)
 const shuffled=visible&&id!=='bots'?order.filter(k=>k!==id):[...new Set([...order,id])]
 const next={order:shuffled,hidden:visible&&id==='bots'?[...hidden,id]:hidden.filter(k=>k!==id)}
 return id==='board'?commitLayout(prefs,next):saveRail(next)
}
/** Everything that decides which pins show and where, for an exact Undo. */
export type PinState={pins:Pins;kanban:unknown}
export const pinState=(p:RailPrefs):PinState=>({pins:{workspacePins:p.workspacePins,nativePins:p.nativePins,railLayout:p.railLayout},kanban:p.appearance?.[kanbanKey]})
export function restorePins(p:RailPrefs,{pins,kanban}:PinState):RailPrefs{
 if(p.appearance?.[kanbanKey]===kanban)return {...pins}
 const appearance={...p.appearance}
 if(kanban===undefined)delete appearance[kanbanKey]
 else appearance[kanbanKey]=kanban as AdvancedPreferences[string]
 return {...pins,appearance}
}
export function moveRail(layout:RailLayout,from:number,to:number){
 const order=[...layout.order]
 if(from>=0&&to>=0&&to<order.length&&from<order.length)order.splice(to,0,...order.splice(from,1))
 return {...layout,order}
}
