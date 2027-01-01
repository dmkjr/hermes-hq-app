import {MessageCircle,LayoutGrid,Minus} from 'lucide-react'
import {nativeTools,openNative,type NativeTool} from './native'
import {isGatewayTool} from './shared/gatewayTools'
import {isPluginPage,pluginPageLabel} from './shared/pluginPages'
import {openPluginPlace} from './pluginPages'
import {clawPlaces,clawWorkSection} from './shared/clawSections'
import {settings,get,modal,workProfile,navigate,openAgent,returnToBots} from './store'
import {destinations, type Destination} from './workspace'
import {workRoute} from './shared/gatewayActions'
import {isDivider,isWork,railAvailable,inWindow,isSettingsPlace,settingsPlaces,workspaceEntries} from './shared/rail'
import {onShow,retap} from './retap'
import {openFilesPlace} from './filesPlaces'
import {clawLook,isHQ,isOpenClaw} from './shared/availability'
import type {HostInfo} from './shared/types'

// A bundled Workspace can also open another account's tools. More and
// ordinary search should only offer catalogs belonging to this window.
export function marketplaceGroup(host?: HostInfo) {
  if (!isOpenClaw(host)) {
    return {
      heading: 'Marketplace',
      items: [
        { id: 'connect-apps', detail: 'Email, calendars, files and more' },
        { id: 'marketplace', detail: 'Nous Research · Built into Hermes' },
      ],
    }
  }
  // HQ's own Bots have no shop to open, only apps.
  if (isHQ(host)) return { heading: 'Apps', items: [{ id: 'connect-apps', detail: 'Add connectors like Notion and Slack' }] }
  // A manager may also expose tool reports or custom pages. Only promote
  // it here when the gateway offers discovery or an installed inventory.
  const catalogs = host?.clawCatalogs
  const items = []
  if (catalogs?.skillSearch || catalogs?.skills) {
    const detail = catalogs.skillSearch ? 'ClawHub · Discover new capabilities' : 'Installed skills'
    items.push({ id: 'openclaw:skills', detail })
  }
  if (catalogs?.pluginBrowse || catalogs?.plugins) {
    const detail = catalogs.pluginBrowse ? 'OpenClaw · Extend your gateway' : 'Installed plugins'
    items.push({ id: 'openclaw:plugins', detail })
  }
  return { heading: catalogs?.skillSearch || catalogs?.pluginBrowse ? 'Marketplace' : 'Installed', items }
}

// Connect Apps picks the method for each app. Composio keeps its own page for the project key
// and Bot access. A saved Built-in Connectors pin still opens Connect Apps.
export const appProviders = ['composio'] as const
export const retiredTools = ['connectors'] as const
export function providerDetail(connected?: boolean) {
  return connected ? 'Key and Bot access · Connected' : 'Key and Bot access'
}

export function railItem(id:string){
  if(isDivider(id))return {label:'Separator',icon:Minus}
  if(id==='bots')return {label:'Chat',icon:MessageCircle}
  if(id==='sessions'||isWork(id))return {label:destinations[id].label,icon:destinations[id].icon}
  const name = isPluginPage(id) ? pluginPageLabel(id, get().host?.pluginPages) : id === 'home' ? 'Chat' : id === 'workspace-gateways' ? 'Manage gateways'
    : id === 'settings' ? 'Settings' : id === 'config:voice' ? 'Voice & microphone'
    : id === 'marketplace' ? 'Skills & Plugins'
    : id === 'connectors' ? 'Built-in Connectors'
    // OpenClaw opens plan limits here. Hermes opens token and cost history.
    : id === 'usage' && clawLook(get().host) ? 'Usage'
    : workspaceEntries.find(r=>r.id===id)?.title ?? id
  const claw = Object.hasOwn(clawPlaces,id)
  const external = claw && !isOpenClaw(get().host)
  const label = external ? 'OpenClaw · ' + name : name
  const description = external ? label + ' · Choose an account in the separate window'
    : claw || inWindow(id) ? label : label+' · HQ Workspace'
  return {label,icon:Object.hasOwn(nativeTools,id)?nativeTools[id as NativeTool]:LayoutGrid,description}
}
/** The pin for the page on show. An OpenClaw page is known by its section. */
export function placeOnShow(s = get()): string | undefined {
  const { workspace } = s
  if (workspace?.page !== 'openclaw') return workspace?.page ?? (s.sessionPanel ? 'sessions' : undefined)
  const section = clawWorkSection(workspace.section)
  if (section === 'schedules') return 'jobs'
  if (section === 'projects') return 'projects'
  return Object.keys(clawPlaces).find((id) => clawPlaces[id] === section) ?? 'openclaw'
}
export function openWorkRoute(route: NonNullable<ReturnType<typeof workRoute>>, profile?: string) {
  if ('section' in route) return openAgent('system', route.section, profile || workProfile())
  return navigate(route.page, profile)
}

export function openWork(page: Destination, profile?: string) {
  const route = workRoute(get().host, page)
  if (route) return openWorkRoute(route, profile)
}

export function openRail(id:string){
 if(isDivider(id)||!railAvailable(id,get().host))return
 if(onShow(id))return retap()
 if(isSettingsPlace(id)){
  const place=settingsPlaces[id]
  return 'tab' in place?settings(place.tab):openAgent(place.page,place.query,workProfile())
 }
 if(id==='usage')return openAgent('system',clawLook(get().host)?'usage':'gateway-usage',workProfile())
 if(id==='command-center')return openAgent('system','maintenance',workProfile())
 if(id==='workspace-gateways')return openNative('gateway')
 if(id==='artifacts')return openFilesPlace('library')
 if(id==='review')return openFilesPlace('changes')
 // Files always lands on the library, even while Changes is open.
 if(id==='files'&&get().filesView?.page==='changes')return openFilesPlace('library')
 if(id==='home')return returnToBots()
 if(id==='settings')return settings('General')
 if(id==='config:voice')return settings('Voice & microphone')
 if(id==='device-access')return settings('Device Access')
 if(isPluginPage(id))return void openPluginPlace(id,workProfile())
 if(isGatewayTool(id))return modal(id,workProfile())
 if(get().host?.engine==='openclaw'&&Object.hasOwn(clawPlaces,id))return openAgent('system',clawPlaces[id],workProfile())
 if(isWork(id))return openWork(id)
 if(id==='bots')return returnToBots()
 if(id==='sessions')return navigate(id)
 openNative(id)
}
