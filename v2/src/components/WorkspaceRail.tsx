import { computerText } from '../computerText'
import { fill } from '../shared/modelFallback'
import { thisComputer, macOrWindows } from '../shared/computer'
import { labelMatches, uiText } from '../shared/localization'
import {useGBrainDiscovery} from './brainAvailability'
import { useFirstMatch } from './useFirstMatch'
import { PageActionField, usePageQuery } from './PageActionField'
import { PageHeading } from './PageHeading'
import { ArrowRightLeft, CodeXml, Globe } from 'lucide-react'
import { SiDiscord } from 'react-icons/si'
import { hqLinks } from '../shared/desktop'
import { GatewaySwitcher, gatewayChoices } from './GatewaySwitcher'
import {ConnectorAlert} from './ConnectorHealth'
import {gatewayTools} from '../shared/gatewayTools'
import {isPluginPage,pluginPageId,pluginRows} from '../shared/pluginPages'
import {usePluginPages} from '../pluginPages'
import {usePlaceHints} from '../desktopKeys'
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { jobsBadgeKey } from '../shared/jobAttention'
import type { Bot, Thread } from '../shared/types'
import { threadMeta } from '../threadViews'
import {isMuted} from '../shared/notifications'
import { badgeText, placeBadges, unreadTaskChats } from '../shared/placeBadges'
import { sessionListMarks } from '../sessionMetadata'
import { JobsRunningIcon } from './NavigationIcon'
import { useAttention } from './BotChats'
import { attentionText, dismissFailures, failedJobs, runningText, sawJobs, useJobCount, useJobReads, useJobsRunning } from '../jobsBadge'
import { gatewayScope } from '../sessionReads'
import { useWaitingReads } from '../liveWaiting'
import { get, hasUnread, modal, openOutside, pref, returnToBots, set, settings, toast, useHQ } from '../store'
import {filesPlaces,inWindow,kanbanKey,kanbanMode,railLayout,sidebarLayout,railAvailable,moveRail,saveRail,defaultRail,visibleRail,isDivider,isWork} from '../shared/rail'
import { filesDetails } from '../filesPlaces'
import { appProviders, retiredTools, marketplaceGroup, railItem, openRail, placeOnShow } from '../rail'
import { desktopGroups as nativeGroups } from '../shared/clawSections'
import { destinations, workPages } from '../workspace'
import { engineName, isHQ, isOpenClaw } from '../shared/availability'
import { connectorAliases, nativeShortcuts, nativeTools, openNative } from '../native'
import { keyboardContext, Button, Dialog, Menu, useResource, type Action, type MenuPoint } from './ui'
import { usePluginNotices } from '../pluginUpdates'
import { MoreUpdates } from './MoreUpdates'
import { useAddOnReminder } from '../addOns'
import { MoreNeeds } from './MoreNeeds'
import { useClawNeeds, useConnectorIssues } from '../moreAlerts'
import { moreBadge } from '../shared/moreAlerts'
import { UsageLimits } from './UsageLimits'
import { navigationIcons, pinIcon } from './NavigationIcon'
import { playTabMotion } from './tabMotion'
import { warm, warmWork } from '../lazy'
import { togglePin } from '../pinUndo'
import { useMoreDetails } from '../moreDetails'
import { onShow, retap } from '../retap'
import { buildNotes } from '../buildNotes'
import { windowHidden } from '../windowVisibility'

const moreLinks = [
  { label: 'Website', icon: Globe, url: hqLinks.website },
  { label: 'GitHub', icon: CodeXml, url: hqLinks.github },
  { label: 'Discord', icon: SiDiscord, url: hqLinks.discord },
]

const waitingText = (count: number) => uiText('Chats waiting for you: %@').replace('%@', badgeText(count))
/** A chat that needs an answer is counted in orange. Replies stay a dot unless counts are on. */
function pinBadge(unread: number, waiting: number, counts: boolean) {
  if (waiting) return { 'data-updates': badgeText(waiting), 'data-waiting': true }
  if (!unread) return {}
  return counts ? { 'data-updates': badgeText(unread) } : { className: 'unread-chats' }
}

const threadLookupCache = new WeakMap<Record<string, Thread>, Map<string, Thread>>()
function threadIndexForMeta(meta: Record<string, Thread>) {
  let index = threadLookupCache.get(meta)
  if (!index) {
    index = new Map()
    for (const thread of Object.values(meta)) {
      if (thread.requested) index.set(`${thread.profile}\0${thread.requested}`, thread)
      if (thread.storedId) index.set(`${thread.profile}\0${thread.storedId}`, thread)
      if (thread.sid) index.set(`${thread.profile}\0${thread.sid}`, thread)
    }
    threadLookupCache.set(meta, index)
  }
  return index
}
const jobOwnersCache = new WeakMap<Bot[], string>()
function cachedJobOwners(bots: Bot[]) {
  let owners = jobOwnersCache.get(bots)
  if (owners === undefined) {
    owners = bots.filter((b) => !b.members && !b.hidden).map((b) => b.id).sort().join('\n')
    jobOwnersCache.set(bots, owners)
  }
  return owners
}
const multiNamesCache = new WeakMap<Bot[], Bot[] | undefined>()
function cachedMultiNames(bots: Bot[]) {
  if (!multiNamesCache.has(bots)) {
    let count = 0
    for (const b of bots) {
      if (!b.hidden && !b.members && ++count > 1) break
    }
    multiNamesCache.set(bots, count > 1 ? bots : undefined)
  }
  return multiNamesCache.get(bots)
}

export const WorkspaceRail = memo(function WorkspaceRail({ compact }: { compact: boolean }) {
  useGBrainDiscovery()
  const { badgeCount: plugins, groups, addOns } = usePluginNotices()
  const reminder = useAddOnReminder()
  // One for the add-ons together, as on iPhone. Hiding plugin updates never hides it.
  const needsAddOn = (reminder ? reminder.badge : addOns.length) ? 1 : 0
  const count = plugins + needsAddOn
  const updates = [
    needsAddOn && uiText(reminder?.state.need?.push === 'missing' ? 'Add-on needed' : 'Add-on update available'),
    plugins && fill(plugins === 1 ? '%@ plugin update available' : '%@ plugin updates available', String(plugins)),
  ].filter(Boolean).join(' · ') || undefined
  const drawer = useHQ((s) => s.sidebarOpen)
  const attention = useAttention()
  const badgeCache = useRef<{ inputs: unknown[]; value: string }>({ inputs: [], value: '0,0,0,0' })
  const badgesText = useHQ((s) => {
    const meta = threadMeta(s)
    const inputs = [
      s.bots,
      s.taskChats,
      s.sideUnread,
      meta,
      s.workspace,
      s.sessionPanel,
      compact,
      s.host,
      attention,
      s.prefs.pinCounts,
      s.prefs.unread,
      s.prefs.seen,
      s.prefs.muted,
      s.prefs.muteUntil,
      s.prefs.workspacePins,
      s.prefs.nativePins,
      s.prefs.railLayout,
      s.prefs.appearance[kanbanKey],
    ]
    const prev = badgeCache.current
    if (prev.inputs.length === inputs.length && inputs.every((v, i) => Object.is(v, prev.inputs[i]))) {
      return prev.value
    }
    const bots = new Map(s.bots.map((b) => [b.id, b]))
    const bySession = threadIndexForMeta(meta)
    const taskUnread = unreadTaskChats(s.taskChats, (profile, sid) => {
      const thread = bySession.get(`${profile}\0${sid}`)
      return !!s.sideUnread.get(profile)?.has(sid) || (thread ? !!thread.unread : !!sessionListMarks(profile)[sid]?.unread)
    })
    const { chat, sessions, tasks } = placeBadges({
      bots: s.bots,
      threads: meta,
      sideUnread: s.sideUnread,
      taskUnread,
      attention,
      sessionsPinned: visibleRail(s.prefs, s.host).includes('sessions'),
      unread: (id) => hasUnread(bots.get(id)!, s.prefs),
      muted: (id) => isMuted(s.prefs, id),
    })
    // The Bot list beside the chat already marks each unread row. A task's chat has no row of its own there.
    const listed = !s.workspace && !s.sessionPanel && !compact && !s.prefs.pinCounts
    const next = [listed ? tasks : chat.unread, chat.waiting, sessions.unread, sessions.waiting].join()
    badgeCache.current = { inputs, value: next }
    return next
  })
  const badges = useMemo(() => badgesText.split(',').map(Number), [badgesText])
  const host = useHQ((s) => s.host)
  const native = host?.nativeWorkspace
  const claw = isOpenClaw(host)
  const { heading, items: markets } = marketplaceGroup(host)
  const availableWork = workPages.filter((id) => railAvailable(id, host))
  const resetRail = defaultRail(host)
  const clawWork = claw ? nativeGroups.find(group => group.group === 'OpenClaw · Work')?.entries.filter(({id})=>railAvailable(id,host)) ?? [] : []
  const shortcuts = nativeShortcuts.filter(entry=>!inWindow(entry.id))
  const prefs = useHQ(
    useShallow((s) => ({
      pinCounts: s.prefs.pinCounts,
      railUsage: s.prefs.railUsage,
      workspacePins: s.prefs.workspacePins,
      nativePins: s.prefs.nativePins,
      railLayout: s.prefs.railLayout,
      kanban: s.prefs.appearance[kanbanKey],
      jobsBadge: s.prefs.appearance[jobsBadgeKey],
    })),
  )
  const railPrefs = useMemo(
    () => ({
      workspacePins: prefs.workspacePins,
      nativePins: prefs.nativePins,
      railLayout: prefs.railLayout,
      appearance: prefs.kanban === undefined ? undefined : { [kanbanKey]: prefs.kanban },
    }),
    [prefs.workspacePins, prefs.nativePins, prefs.railLayout, prefs.kanban],
  )
  const jobAppearance = useMemo(
    () => (prefs.jobsBadge === undefined ? {} : { [jobsBadgeKey]: prefs.jobsBadge }),
    [prefs.jobsBadge],
  )
  const pins = useMemo(() => visibleRail(railPrefs, host), [railPrefs, host])
  const mac = host?.platform === 'darwin'
  const hint=usePlaceHints(pins,mac)
  const jobOwners = useHQ((s) => cachedJobOwners(s.bots))
  const jobProfiles = useMemo(() => jobOwners ? jobOwners.split('\n') : [], [jobOwners])
  const online = useHQ((s) => s.status === 'online')
  useJobReads(jobProfiles, online && pins.includes('jobs'), gatewayScope(host))
  useWaitingReads(online && (!claw || isHQ(host)), gatewayScope(host))
  const jobIssues = useJobCount(jobProfiles, jobAppearance)
  const jobsOut = useJobsRunning(jobProfiles)
  const toggle=togglePin
  const [context,show]=useState<{at:MenuPoint;id:string;trigger:HTMLElement}>()
  const gateways=useResource(async()=>compact&&context?window.hq.call('gatewayList',undefined):undefined,[compact,context])
  const moving=useRef('')
  function move(id:string,target:string){
    const layout=id==='board'||target==='board'?sidebarLayout(get().prefs):railLayout(get().prefs)
    if(id===target||!pins.includes(id)||!pins.includes(target))return
    pref(saveRail(moveRail(layout,layout.order.indexOf(id),layout.order.indexOf(target))))
  }
  function actions(id:string){
    const items:Action[]=[]
    const list=gateways.value
    if(compact&&list?.gateways.length){
      items.push({label:uiText("Switch gateway"),sub:gatewayChoices(list, host?.platform)})
    }
    const at=pins.indexOf(id)
    if(at>=0&&!isDivider(id)){
      items.push({label:uiText("Move up"),disabled:at===0,action:()=>move(id,pins[at-1])},
        {label:uiText("Move down"),disabled:at===pins.length-1,action:()=>move(id,pins[at+1])},
        {label:uiText("Unpin from sidebar"),disabled:(id==='bots'||id==='sessions')&&!(pins.includes('sessions')&&pins.includes('bots')),action:()=>toggle(id)})
    }
    const failures = id === 'jobs' ? failedJobs(jobProfiles) : []
    if (failures.length) items.push({ label: failures.length === 1 ? uiText("Dismiss Failure") : uiText("Dismiss %@ Failures").replace('%@', String(failures.length)),
      action: () => toast(computerText(dismissFailures(failures) ? 'New failures and overdue runs still appear.' : 'This dismissal could not be saved on this Mac.')) })
    if(at<0&&id!=='more'&&railAvailable(id,host)){
      items.push({label:uiText("Pin to sidebar"),action:()=>toggle(id)})
    }
    const added=new Set(pins)
    function group(label:string,ids:string[]){
      const sub:Action[]=[]
      for(const key of ids){
        if(added.has(key)||!railAvailable(key,host))continue
        added.add(key)
        const item = railItem(key)
        sub.push({label:uiText(item.label),icon:pinIcon(key,item.icon),action:()=>toggle(key)})
      }
      if(sub.length)items.push({label,sub})
    }
    group('Add to sidebar',['bots','sessions','gateway',...markets.map(({id}) => id),...appProviders,...workPages])
    for(const g of nativeGroups)group('Add from '+g.group,g.entries.map(entry=>entry.id))
    group('Add from '+uiText('Plugin Pages'),pluginPages.map(page=>pluginPageId(page.name)))
    items.push({label:uiText("Sidebar settings…"),icon:navigationIcons.sidebar,divider:true,action:()=>modal('pins')},
      {label:uiText("Appearance…"),leading:<navigationIcons.appearance className="setting-mark" size={18}/>,action:()=>settings('Appearance')},
      {label:uiText("Gateways…"),icon:navigationIcons.gateway,action:()=>set({gatewayOpen:true})})
    return items
  }
  const page = useHQ((s) => s.modal === 'skills' ? 'skills' : placeOnShow(s))
  // OpenClaw's own Jobs page lists every agent's jobs.
  useEffect(() => { if (claw && page === 'jobs' && jobIssues && !windowHidden()) sawJobs(jobProfiles) }, [claw, page, jobIssues, jobProfiles])
  const changes = useHQ((s) => s.filesView?.page === 'changes')
  const here = (id: string) => page === 'files' && filesPlaces.includes(id)
    ? changes === (id === 'review') && (id === 'review' || !pins.includes('files')) : page === id && !(id === 'files' && changes)
  const more = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [expanded, expand] = useState(false)
  usePluginPages(expanded || !!prefs.nativePins?.some(isPluginPage))
  const names = useHQ((s) => cachedMultiNames(s.bots))
  const connectorIssues = useConnectorIssues(expanded)
  const needs = useClawNeeds(expanded)
  const [query, search] = usePageQuery('more')
  const openFirst = useFirstMatch(popup, query, '.place-option > button:first-child')
  const details = useMoreDetails(expanded)
  const matches = (label: string) => labelMatches(label, query)
  const hidden = page && !pins.includes(page) ? page : undefined
  const browse = compact && !page
  const close = () => {
    popup.current?.hidePopover()
    more.current?.focus({ preventScroll: true })
    return more.current
  }
  function placeMenu(id:string){
    return {onKeyDown:keyboardContext,onContextMenu:(e:React.MouseEvent<HTMLElement>)=>{
      e.preventDefault()
      e.stopPropagation()
      close()
      show({at:{x:e.clientX,y:e.clientY},id,trigger:more.current!})
    }}
  }
  const beside = (text?: string) => text && <small className="place-detail" aria-hidden="true">{text}</small>
  function toolRow(id: string, detail?: string, words = details[id]) {
    if (!railAvailable(id, host)) return null
    const { label, icon } = railItem(id)
    const connectorMatch = id === 'connect-apps' && (matches('Add connector') || matches(connectorAliases) ||
      (isHQ(host) && (matches('MCP servers stdio Streamable HTTP') || matches(uiText('MCP servers')))))
    if (!matches(label) && !connectorMatch) return null
    const Icon = pinIcon(id, icon)
    const pinned = pins.includes(id)
    return (
      <div className="place-option" key={id} {...placeMenu(id)}>
        <button
          aria-current={filesPlaces.includes(id) && here(id) ? 'page' : undefined}
          title={detail && uiText(detail)}
          aria-description={words}
          onClick={() => {
            close()
            openRail(id)
          }}
        >
          <Icon size={17} />
          {isPluginPage(id) ? <span className="ellipsis">{label}</span> : uiText(label)}
          {beside(words)}
        </button>
        <Button
          plain
          icon={navigationIcons.pin}
          aria-pressed={pinned}
          className="place-pin"
          size={15}
          label={uiText(pinned ? 'Unpin' : 'Pin') + ' ' + uiText(label)}
          onClick={() => toggle(id)}
        />
      </div>
    )
  }
  // Whose page it is: the Bot's name when only one has it, else how many do.
  const pluginPages = claw ? [] : pluginRows(host?.pluginPages)
  const owners = (profiles: string[]) => !names ? undefined : profiles.length === 1
    ? names.find(b => b.id === profiles[0])?.name : uiText('%@ Bots').replace('%@', String(profiles.length))
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return
    }
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.place-option, .more-links')]
    const at = rows.findIndex((el) => el.contains(e.target as Node))
    if (at < 0) return
    const row = [...rows[at].querySelectorAll('button')]
    const index = row.findIndex((button) => button.contains(e.target as Node))
    const col = (e.target as HTMLElement).closest('.place-pin') ? 1 : 0
    const target = {
      ArrowUp: [(at - 1 + rows.length) % rows.length, col],
      ArrowDown: [(at + 1) % rows.length, col],
      ArrowRight: [at, Math.min(index + 1, row.length - 1)],
      ArrowLeft: [at, Math.max(index - 1, 0)],
      Home: [0, col],
      End: [rows.length - 1, col],
    }[e.key]
    if (!target) return
    e.preventDefault()
    const buttons=rows[target[0]].querySelectorAll('button')
    ;(buttons[target[1]]??buttons[0]).focus()
  }
  return (
    <nav className="workspace-rail" aria-label={uiText("Workspace")}
      onContextMenu={e=>{
        if(e.defaultPrevented||(e.target as HTMLElement).closest('button,[popover]'))return
        e.preventDefault()
        show({at:{x:e.clientX,y:e.clientY},id:'more',trigger:more.current!})
      }}>
      {context&&<Menu at={context.at} trigger={context.trigger} items={actions(context.id)} close={()=>show(undefined)}/>}
      {!mac && prefs.railUsage && <UsageLimits />}
      <div className="place-bar" onClick={playTabMotion}
        onContextMenu={e=>{
          e.preventDefault()
          const trigger=(e.target as HTMLElement).closest<HTMLElement>('[data-place]')??more.current!
          show({at:{x:e.clientX,y:e.clientY},id:trigger.dataset.place??'',trigger})
        }}
        onKeyDown={e=>{
          if(e.key!=='ContextMenu'&&!(e.shiftKey&&e.key==='F10'))return
          e.preventDefault()
          const trigger=e.target as HTMLElement,r=trigger.getBoundingClientRect()
          show({at:{x:r.right,y:r.top},id:trigger.dataset.place??'',trigger})
        }}
        onDragStart={e=>{
          const id=(e.target as HTMLElement).closest<HTMLElement>('[data-place]')?.dataset.place
          if(!id||!pins.includes(id))return e.preventDefault()
          moving.current=id
          e.dataTransfer.setData('application/x-hq-place',id)
          e.dataTransfer.effectAllowed='move'
        }}
        onDragOver={e=>{if(moving.current)e.preventDefault()}}
        onDragEnd={()=>{moving.current=''}}
        onDrop={e=>{
          const id=(e.target as HTMLElement).closest<HTMLElement>('[data-place]')?.dataset.place
          if(!moving.current||!id)return
          e.preventDefault()
          move(moving.current,id)
          moving.current=''
        }}>
        <div className={pins.length>12||pins.some(id=>isDivider(id)||id!=='bots'&&!isWork(id))?'scroll-pins':'rail-pins'}>
          {pins.map(id=>{
            if(isDivider(id))return <hr key={id} className="pin-separator"/>
            if(id==='bots')return <Button key={id} draggable data-place={id} {...hint(id)}
             icon={navigationIcons.bots} size={20} label={uiText("Chat")}
             title={browse?(drawer?uiText("Close Bot list"):uiText("Show all Bots")):uiText("Chat")}
             {...pinBadge(badges[0], badges[1], prefs.pinCounts)}
             aria-controls={browse?'bot-list':undefined}
             aria-expanded={browse?drawer:undefined}
             aria-description={badges[1] ? waitingText(badges[1]) : badges[0] ? (prefs.pinCounts ? uiText('Bots with unread chats: %@').replace('%@', String(badges[0])) : uiText("Unread messages")) :browse&&!drawer?uiText("Show all Bots"):undefined}
             aria-current={!page?'page':undefined}
             onClick={()=>browse?set({sidebarOpen:!drawer,floatInfo:false}):onShow('bots')?retap():returnToBots()}/>
            const {icon,label,description}=railItem(id)
            const [count, waiting] = id === 'sessions' ? badges.slice(2) : id === 'jobs' ? [jobIssues, 0] : [0, 0]
            return <Button key={id} draggable data-place={id} {...hint(id)} {...pinBadge(count, waiting, id === 'jobs' || prefs.pinCounts)}
              aria-description={id === 'jobs' ? [jobsOut ? runningText(jobsOut) : '', count ? attentionText(count) : ''].filter(Boolean).join(', ') || undefined : waiting ? waitingText(waiting) : count ? (prefs.pinCounts ? uiText('Unread chats: %@').replace('%@', badgeText(count)) : uiText("Unread messages")) : undefined}
              icon={id === 'jobs' && jobsOut ? JobsRunningIcon : pinIcon(id, icon)} size={20} label={uiText(label)} title={uiText(description||label)} aria-current={here(id)?'page':undefined} onPointerEnter={()=>warmWork(id)} onFocus={()=>warmWork(id)} onClick={()=>openRail(id)}/>
          })}
        </div>
        <button
          type="button"
          className="icon-button more-places"
          {...moreBadge(connectorIssues.length, needs)}
          data-place="more"
          ref={more}
          title={hidden ? uiText('More') + ' · ' + uiText(hidden === 'openclaw' ? engineName(host) : railItem(hidden).label) : uiText("More")}
          aria-label={uiText("More")}
          aria-expanded={expanded}
          aria-controls="workspace-more"
          aria-current={hidden ? 'page' : undefined}
          popoverTarget="workspace-more"
          onPointerEnter={() => warm('workPage', 'gatewayTools')}
          onFocus={() => warm('workPage', 'gatewayTools')}
        >
          <navigationIcons.more size={20} />
        </button>
      </div>
      {macOrWindows(host?.platform) && compact && host?.canSwitchGateways && (
        <GatewaySwitcher className="icon-button rail-gateway" label={'Switch gateway, ' + (host.gatewayName || thisComputer(host.platform))} above>
          <ArrowRightLeft size={19} />
        </GatewaySwitcher>
      )}
      {mac && prefs.railUsage && <UsageLimits />}
      {compact && <Button icon={navigationIcons.search} label={uiText("Search")} size={20} onClick={() => modal('search')} />}
      <Button icon={navigationIcons.settings} label={uiText("Settings")} size={20}
        title={updates ? 'Settings · ' + updates : uiText("Settings")} aria-description={updates}
        data-updates={count ? (count > 99 ? '99+' : count) : undefined}
        onPointerEnter={() => warm('agentHub')} onFocus={() => warm('agentHub')} onClick={() => settings()} />
      <div
        id="workspace-more"
        aria-label={uiText("More destinations")}
        role="group"
        popover="auto"
        ref={popup}
        onKeyDown={keys}
        onToggle={(e) => {
          const open = e.newState === 'open'
          expand(open)
          // Native toggle events are queued. A user can already have moved
          // focus to a different destination before this callback runs.
          if (open && e.currentTarget.matches(':popover-open') && !e.currentTarget.contains(document.activeElement)) {
            e.currentTarget.scrollTop = 0
            e.currentTarget.querySelector<HTMLButtonElement>('.place-option button')?.focus({ preventScroll: true })
          }
        }}
        onBlur={(e) => {
          if (
            e.relatedTarget &&
            !e.currentTarget.contains(e.relatedTarget) &&
            e.relatedTarget !== more.current
          )
            popup.current?.hidePopover()
        }}
      >
        <header>
          <PageHeading title={uiText("More")} onOpen={close} />
          <button onClick={()=>{close();modal('pins')}}>{uiText("Edit pins")}</button>
          <button
            disabled={kanbanMode(railPrefs)==='auto' && JSON.stringify(railLayout(railPrefs))===JSON.stringify(railLayout(resetRail))}
            onClick={() => pref(kanbanMode(railPrefs)==='auto'?resetRail:{...resetRail,appearance:{...get().prefs.appearance,[kanbanKey]:'auto'}})}
          >
            {uiText("Reset pins")}
          </button>
        </header>
        {expanded && <MoreNeeds needs={needs} close={close} />}
        <MoreUpdates open={expanded} close={close} groups={groups} addOns={addOns} />
        {markets.length > 0 && (
          <section className="more-marketplace" aria-labelledby="more-marketplace-title">
            <h3 id="more-marketplace-title">{uiText(heading)}</h3>
            <div className="inset-group">{markets.map(({ id, detail }) => toolRow(id, detail, isHQ(host) ? uiText(detail) : undefined))}</div>
          </section>
        )}
        {!claw&&expanded&&<ConnectorAlert count={connectorIssues.length} close={close}/>}
        {(availableWork.length > 0 || clawWork.length > 0) && (
          <section aria-labelledby="more-work">
            <h3 id="more-work">{uiText("Workspace")}</h3>
            <div className="inset-group">
              {availableWork.filter(id => matches(destinations[id].label)).map((id) => {
                const { label, icon } = destinations[id]
                const Icon = pinIcon(id, icon)
                const pinned = pins.includes(id)
                return (
                  <div className="place-option" key={id} {...placeMenu(id)}>
                    <button
                      aria-current={here(id) ? 'page' : undefined}
                      aria-description={details[id]}
                      onPointerEnter={() => !claw && warmWork(id)}
                      onFocus={() => !claw && warmWork(id)}
                      onClick={() => {
                        close()
                        openRail(id)
                      }}
                    >
                      <Icon size={17} />
                      {uiText(label)}
                      {beside(details[id])}
                    </button>
                    <Button
                      plain
                      icon={navigationIcons.pin}
                      aria-pressed={pinned}
                      className="place-pin"
                      size={15}
                      label={uiText(pinned ? 'Unpin' : 'Pin') + ' ' + uiText(label)}
                      onClick={() => toggle(id)}
                    />
                  </div>
                )
              })}
              {!claw && filesPlaces.map((id) => toolRow(id, filesDetails[id]))}
              {clawWork.map(({ id, title }) => toolRow(id, title))}
            </div>
          </section>
        )}
        {pluginPages.some(page => matches(page.label)) && (
          <section aria-labelledby="more-plugin-pages">
            <h3 id="more-plugin-pages">{uiText("Plugin Pages")}</h3>
            <div className="inset-group">{pluginPages.map(page => toolRow(pluginPageId(page.name), undefined, owners(page.profiles)))}</div>
          </section>
        )}
        {(!isHQ(host) || railAvailable('usage', host)) && <section aria-labelledby="more-insights">
          <h3 id="more-insights">{uiText("Insights")}</h3>
          <div className="inset-group">
            {toolRow('usage')}
            {!prefs.railUsage && expanded && <UsageLimits />}
          </div>
        </section>}
        <section aria-labelledby="more-chats">
          <h3 id="more-chats">{uiText("Chats")}</h3>
          <div className="inset-group">
            {matches('Chat')&&!pins.includes('bots')&&<div className="place-option" {...placeMenu('bots')}>
              <button onClick={()=>{close();returnToBots()}}><navigationIcons.bots size={17}/>{uiText("Chat")}</button>
              <Button plain icon={navigationIcons.pin} size={15} className="place-pin" aria-pressed={false} label={uiText("Pin Chat")} onClick={()=>toggle('bots')}/>
            </div>}
            {matches('Sessions') && <div className="place-option" {...placeMenu('sessions')}>
              <button aria-current={page==='sessions'?'page':undefined} onClick={()=>{close();openRail('sessions')}}><navigationIcons.sessions size={17}/>{uiText("Sessions")}</button>
              <Button plain icon={navigationIcons.pin} size={15} className="place-pin" aria-pressed={pins.includes('sessions')} label={pins.includes('sessions')?uiText("Unpin Sessions"):uiText("Pin Sessions")} onClick={()=>toggle('sessions')}/>
            </div>}
          </div>
        </section>
        <section aria-labelledby="more-services">
          <h3 id="more-services">{uiText("Services & support")}</h3>
          <div className="inset-group">
            {claw && toolRow('openclaw:status', 'Health, what needs you, next jobs and plan limits')}
            {matches('Gateways') && <div className="place-option" {...placeMenu('gateway')}>
              <button
                onClick={() => {
                  close()
                  openNative('gateway')
                }}
              >
                <navigationIcons.gateway size={17} />
                {uiText("Gateways")}
              </button>
              <Button
                plain
                icon={navigationIcons.pin}
                size={15}
                className="place-pin"
                aria-pressed={pins.includes('gateway')}
                label={pins.includes('gateway') ? uiText("Unpin Gateways") : uiText("Pin Gateways")}
                onClick={() => toggle('gateway')}
              />
            </div>}
            {!claw && gatewayTools.filter(id => ![...appProviders, ...retiredTools].some(tool => tool === id) && !markets.some(item => item.id === id)).map(id => toolRow(id))}
            {matches('HQ 2 guide') && <div className="place-option">
              <button onClick={() => { close(); modal('hq2Guide') }}><navigationIcons.knowledge size={17} />{uiText("HQ 2 guide")}</button>
            </div>}
            {buildNotes.length > 0 && matches('What Changed') && <div className="place-option">
              <button onClick={() => { close(); modal('buildNotes') }}><navigationIcons.history size={17} />{uiText("What Changed")}</button>
            </div>}
            {matches('Help and community') && <div className="place-option">
              <button onClick={()=>{close();settings('About HQ Bot')}}><navigationIcons.about size={17}/>{uiText("Help and community")}</button>
            </div>}
          </div>
        </section>
        {native && !claw && shortcuts.length > 0 && (
          <section aria-labelledby="more-native">
            <h3 className="native-places-heading" id="more-native">{uiText("HQ Workspace · separate window")}</h3>
            <div className="inset-group">
              {shortcuts.filter(item => matches(item.title))
                .map(({ id, title }) => {
                  const Icon = pinIcon(id, nativeTools[id as keyof typeof nativeTools])
                  const pinned = pins.includes(id)
                  return (
                    <div className="place-option" key={id} {...placeMenu(id)}>
                      <button
                        title={title + ' in HQ Workspace'}
                        onClick={() => {
                          close()
                          openRail(id)
                        }}
                      >
                        <Icon size={17} />
                        {uiText(title)}
                      </button>
                      <Button
                        plain
                        icon={navigationIcons.pin}
                        size={15}
                        className="place-pin"
                        aria-pressed={pinned}
                        label={uiText(pinned ? 'Unpin' : 'Pin') + ' ' + uiText(title)}
                        onClick={() => toggle(id)}
                      />
                    </div>
                  )
                })}
            </div>
          </section>
        )}
        <footer className="more-links" role="group" aria-label={uiText("HQ links")}>
          {moreLinks.map(({ label, icon: Icon, url }) => (
            <button
              key={label}
              type="button"
              className="secondary"
              title={url}
              onClick={() => {
                close()
                openOutside(url)
              }}
            >
              <Icon size={14} aria-hidden="true" />
              {uiText(label)}
            </button>
          ))}
        </footer>
        {expanded && <PageActionField page="more" query={query} search={search} close={close} first={openFirst} />}
      </div>
    </nav>
  )
})

export function ConfirmWorkspaceExit() {
  const action = useHQ((s) => s.discardWork)
  const kind = useHQ((s) => s.workEdit)
  if (!action || !kind) return null
  const keep = () => set({ discardWork: undefined })
  return (
    <Dialog
      header
      label={uiText("Unsaved changes")}
      className="work-discard"
      onClose={keep}
      footer={
        <>
          <button className="secondary" data-focus onClick={keep}>
            {uiText("Keep editing")}
          </button>
          <button
            className="primary"
            onClick={() => {
              if (get().discardWork !== action) return
              set({ discardWork: undefined, workEdit: undefined })
              action()
            }}
          >
            {uiText("Discard changes")}
          </button>
        </>
      }
    >
      <div className="dialog-body">{uiText(`Your unsaved ${kind} will be lost if you leave.`)}</div>
    </Dialog>
  )
}
