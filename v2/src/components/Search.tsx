import { thisComputer, macOrWindows, keysHere } from '../shared/computer'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { railAvailable } from '../shared/rail'
import { isTaskRow } from '../shared/taskChatIndex'
import { flushSync } from 'react-dom'
import { desktopAction } from '../desktopKeys'
import { searchText, startRow } from '../shared/searchText'
import { keycap, menuMatches, type PaletteCommand } from '../shared/menuSearch'
import { openSearchHit, previousSearch, returnToSearch, canReturnToSearch, clearSearch } from '../searchReturn'
import { useFieldIndex } from './agent/useFieldIndex'
import { viewingActions } from './chatViewing'
import { appProviders, retiredTools, marketplaceGroup, openRail, providerDetail, railItem } from '../rail'
import { clawPinLabels, clawPlaces, clawSearchText, type ClawSection } from '../shared/clawSections'
import {gatewayTools} from '../shared/gatewayTools'
import {pluginPageId,pluginRows} from '../shared/pluginPages'
import {usePluginPages} from '../pluginPages'
import {sessionPage} from '../sessionPage'
import {mergeHistory, ordinaryChat} from '../shared/sessionVisibility'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DIRECTORY_CONCURRENCY, collect, useGatewayScope } from './sessionDirectory'
import { queryScope } from './ChatDirectory'
import { moreChats } from '../shared/moreChats'
import { currentReadEpoch, readCached, writeCached } from '../sessionReads'
import { threadList } from '../threadViews'
import {
  ArrowLeft,
  BookOpen,
  CircleUser,
  MessageSquareText,
  MailQuestion,
  Command,
  Globe,
  MessageCircle,
  Monitor,
  Plus,
  Search as Magnifier,
  Users,
  X,
} from 'lucide-react'
import type { CanonicalSessionListRow } from '../../vendor/hermes/gateway-contract.generated'
import {
  get,
  guardBotInfo,
  guardWorkspace,
  command,
  navigate,
  hasUnread,
  modal,
  newChat,
  openAgent,
  openBotInfo,
  openInspectorTab,
  selectBot,
  loadChat,
  set,
  settings,
  showConversation,
  markSeen,
  useHQ,
  workProfile,
} from '../store'
import { noteSeen } from '../sideThreads'
import { workRoute } from '../shared/gatewayActions'
import { canOpenAgent, isHQ, isOpenClaw, isRemote } from '../shared/availability'
import { configurationResults, fieldRoute, gatewayResults, hqWork, preferenceResults } from '../settingsSearch'
import { matchWords } from '../shared/agent'
import { lastMessage, matchesBotSearch, matchesSearch } from '../shared/botSearch'
import { keyFor, storedId, millis, errorText, sessionCount } from '../shared/identity'
import { short } from '../shared/messages'
import { cleanPreviewText } from '../hq/bot-preview'
import type { Bot } from '../shared/types'
import { Button, Dialog, highlightWords, Spinner } from './ui'
import { useOtherBots } from './useOtherBots'
import { open as openElsewhere } from './GatewayRoster'
import { navigationIcons, pinIcon } from './NavigationIcon'
import { configurationIcon, preferenceIcons } from './SettingsIcons'
import { filesPlaces, inWindow } from '../shared/rail'
import { filesDetails } from '../filesPlaces'
import { connectorAliases, nativeEntries, openGateways, openNative, workspaceAliases } from '../native'
import { messageWords } from '../shared/voiceMemo'
import { workPages, destinations } from '../workspace'
import { GroupFace } from './Sidebar'
import { LinkedFace, openLinkedBot, openLinkedProfile, showLinkedBots } from './LinkedBots'

type Hit = {
  key?: string
  section: string
  name: string
  detail?: string
  fieldKey?: string
  pinLabel?: string
  icon: ReactNode
  action: () => void
  unread?: boolean
  keys?: string
  /** Named exactly by the words typed, in any of the ways this list knows it. */
  exact?: boolean
}
type Found = { profile: string; row: CanonicalSessionListRow }
// Keep the local palette above both the history updates and the keyboard
// cursor. The store subscriptions here invalidate only the local ranking.
export const Search = memo(function Search({ profile }: { profile?: Bot }) {
  const host = useHQ((s) => s.host)
  const native = host?.nativeWorkspace
  const remote = isRemote(host)
  const openClaw = isOpenClaw(host)
  const hq = isHQ(host)
  const active = useHQ((s) => s.bots.find((b) => b.id === s.active))
  const bots = useHQ((s) => s.bots),
    prefs = useHQ((s) => s.prefs)
  const owner = useGatewayScope()
  const [query, type] = useState(() => profile ? get().sessionQuery || '' : previousSearch(owner)?.query ?? '')
  usePluginPages(!profile && !!query.trim())
  const [menu, setMenu] = useState<PaletteCommand[]>([])
  useEffect(() => {
    if (profile || !macOrWindows(host?.platform)) return
    let current = true
    void window.hq.call('menuCommands', undefined).then(rows => {
      if (current) setMenu(rows)
    }).catch(() => {})
    return () => { current = false }
  }, [profile, owner, host?.platform])
  const composioConnected = useHQ((s) => s.composioConnected)
  const workspace = useHQ((s) => s.workspace)
  const noChat = useHQ((s) => s.noChat)
  // Watch the permission that viewingActions reads from the store.
  useHQ((s) => s.status)
  const q = searchText(query.trim())
  const wire = query.trim().toLowerCase()
  const profileId = profile?.id
  const ids = profile ? [profile.id] : bots.filter(b => !b.members && !b.hidden).map(b => b.id)
  const roster = JSON.stringify(ids)
  const search = useMemo(() => ({ owner, q, wire, profileId, ids }), [owner, q, wire, profileId, roster])
  const sideUnread = useHQ(s => s.sideUnread)
  const linkedBots = useHQ(s => s.linkedBots)
  const others = useOtherBots(!profile)
  const hits: Hit[] = []
  const target = workProfile()
  const fields = useFieldIndex(target, !profile && !openClaw && q.length > 1)
  const botName = bots.find((b) => b.id === target)?.name || '@' + target
  const botSettings = 'Settings · ' + botName
  if (!profile) {
    // A word in a Bot’s last message finds it too, below everything found by name.
    const recent: Hit[] = []
    for (const b of bots) {
      if (b.hidden && !q) continue
      if (!matchesSearch([b.name, b.members ? '' : b.id, b.description, b.section], q)) {
        const last = q.length > 1 && matchesBotSearch(b, q, b.section) ? lastMessage(b) : ''
        // An open chat lists the same words under Messages.
        if (last && !(get().threads[keyFor(b.id)]?.rows.length && searchText(last).includes(q))) recent.push({
          key: JSON.stringify(['last', b.id]),
          section: 'Last messages',
          icon: <GroupFace bot={b} size={28} />,
          name: b.name,
          detail: short(last, 120),
          unread: hasUnread(b, prefs) || sideUnread.has(b.id),
          action: () => void selectBot(b.id),
        })
        continue
      }
      hits.push({
        section: 'Bots',
        icon: <GroupFace bot={b} size={28} />,
        name: b.name,
        unread: hasUnread(b, prefs) || sideUnread.has(b.id),
        action: () => void selectBot(b.id),
      })
    }
    const linkedActions: Hit[] = []
    for (const source of linkedBots ?? []) {
      for (const bot of source.bots) {
        const identity = [bot.name, '@' + bot.profile, source.name].join(' ')
        if (!q || matchWords(identity, q)) hits.push({
          key: JSON.stringify(['linked', source.id, bot.profile]),
          section: 'Linked Bots',
          name: bot.name,
          detail: source.name + ' · @' + bot.profile,
          icon: <LinkedFace bot={bot} size={28} />,
          action: () => void openLinkedBot(source.id, bot.profile),
        })
        if (q && /\b(chats?|history|sessions?)\b/.test(q) &&
          matchWords('Chats with Chat history sessions ' + identity, q)) hits.push({
          key: JSON.stringify(['linked-history', source.id, bot.profile]),
          section: 'Linked Bots',
          name: 'Chats with ' + bot.name,
          detail: source.name + ' · @' + bot.profile,
          icon: <navigationIcons.history size={20} />,
          action: () => openLinkedBot(source.id, bot.profile, true),
        })
        if (q && /\b(edit|face|avatar|photo|rename|info|manage|instructions|model|profile)\b/.test(q)) {
          for (const [action, label, terms] of [
            ['edit', 'Edit Bot', 'name face avatar photo rename'],
            ['info', 'Bot Info', 'manage profile instructions model'],
          ] as const) {
            // Leave generic model and profile searches scoped to the current gateway.
            if (matchWords(label + ' ' + terms, q) ||
              !matchWords([label, terms, 'linked', identity].join(' '), q)) continue
            linkedActions.push({
              key: JSON.stringify(['linked', action, source.id, bot.profile]),
              section: 'Linked Bots',
              name: label + ' · ' + bot.name,
              detail: source.name + ' · @' + bot.profile,
              icon: <LinkedFace bot={bot} size={28} />,
              action: () => openLinkedProfile({ id: source.id, profile: bot.profile }, action),
            })
          }
        }
      }
    }
    // Bots of other gateways that this window already hears from. Their chats stay in their own window.
    if (q) for (const section of others) {
      const links = new Set(linkedBots?.find(source => source.id === section.id)?.bots.map(bot => bot.profile))
      for (const bot of section.bots) {
        if (links.has(bot.profile)) continue
        if (q.length > 1 && bot.preview && !matchWords([bot.name, '@' + bot.profile, section.name].join(' '), q) &&
            matchesSearch([bot.preview], q)) {
          hits.push({
            key: JSON.stringify(['last-elsewhere', section.id, bot.profile]),
            section: 'Last messages',
            icon: <LinkedFace bot={bot} size={28} />,
            name: bot.name + ' · ' + section.name,
            detail: short(bot.preview, 120),
            unread: !!bot.attention || bot.unread > 0,
            action: () => { modal(); void openElsewhere(section.id, bot.profile, bot.attention) },
          })
          continue
        }
        if (!matchWords([bot.name, bot.room ? '' : '@' + bot.profile, section.name].join(' '), q)) continue
        hits.push({
          key: JSON.stringify(['elsewhere', section.id, bot.profile]),
          section: 'Other gateways',
          name: bot.name,
          detail: section.name + (bot.room ? '' : ' · @' + bot.profile),
          icon: <LinkedFace bot={bot} size={28} />,
          unread: !!bot.attention || bot.unread > 0,
          action: () => { modal(); void openElsewhere(section.id, bot.profile, bot.attention) },
        })
      }
    }
    if (q) {
      if(active&&!active.members&&!workspace&&!openClaw){
        for (const [tab, name, terms, Icon] of [
          ['tools', 'Chat steps', 'tool calls', navigationIcons.workspace],
          ['library', 'Chat files', 'library attachments', navigationIcons.files],
          ['helpers', 'Chat helpers', 'subagents', navigationIcons.activity],
        ] as const) {
          if (matchWords(name + ' inspector ' + terms, q)) hits.push({
            section: 'Inspector · ' + active.name, name, icon: <Icon size={20} />,
            action: () => { modal(); openInspectorTab(tab) },
          })
        }
      }
      if (matchWords('My profile local account photo display name avatar', q))
        hits.push({
          section: 'Actions',
          name: 'My profile',
          detail: thisComputer(host?.platform),
          icon: <CircleUser size={21} />,
          action: () => modal('profile'),
        })
      if (active && !active.members) {
        if (matchWords('Edit Face Change face avatar photo ' + active.name + ' ' + active.id, q) &&
          /\b(face|avatar|photo)\b/.test(q))
          hits.push({
            section: 'Actions', name: 'Edit Face', detail: active.name,
            icon: <GroupFace bot={active} size={28} />,
            action: () => modal('editFace', active.id),
          })
        if (hq && matchWords('Check-ins & learning proactive reminders quiet hours automatic skill suggestions ' + uiText('Check-ins & learning'), q))
          hits.push({
            section: 'Actions', name: uiText('Check-ins & learning'), detail: active.name,
            icon: <GroupFace bot={active} size={28} />, action: () => modal('hqAssistance', active.id),
          })
        if (matchWords('Bot Info manage Bot profile', q))
          hits.push({
            section: 'Actions',
            name: 'Bot Info',
            detail: active.name,
            icon: <GroupFace bot={active} size={28} />,
            action: () => guardWorkspace(() => openBotInfo(active.id)),
          })
        if (!openClaw && matchWords('Compare Bots profiles handles skills folders',q))
          hits.push({
            section:'Actions', name:'Compare Bots', detail:active.name+' · Profiles on this gateway',
            icon:<Users size={21}/>, action:()=>modal('compareBots',active.id),
          })
      }
      if (matchWords('Sessions other chats ' + uiText('Sessions'), q))
        hits.push({
          section: 'Workspace',
          name: destinations.sessions.label,
          detail: destinations.sessions.detail,
          icon: <navigationIcons.sessions size={21} />,
          action: () => navigate('sessions'),
        })
      if (active && matchWords('Library saved messages files links', q))
        hits.push({
          section: 'Actions',
          name: 'Library',
          detail: 'Saved messages, files and links in this chat',
          icon: <BookOpen size={21} />,
          action: () => modal('library'),
        })
      if (!openClaw && matchWords('Bot’s computer desktop screen', q.replace("'", '’')))
        hits.push({
          section: 'Actions',
          name: 'Bot’s computer',
          detail: botName,
          icon: <Monitor size={21} />,
          action: () => modal('computer', target),
        })
      if (matchWords('Prompt library saved prompts favorite commands snippets', q))
        hits.push({
          section: 'Actions',
          name: 'Prompt library',
          icon: <MessageSquareText size={21} />,
          action: () => modal('snippets'),
        })
      if (matchWords('Unconfirmed messages delivery recovery outbox', q))
        hits.push({
          section: 'Actions',
          name: 'Unconfirmed messages',
          icon: <MailQuestion size={21} />,
          action: () => modal('recovery'),
        })
      if (matchWords('In-app Browser web page', q))
        hits.push({
          section: 'Actions',
          name: 'Browser',
          detail: 'Browse beside this chat',
          icon: <Globe size={21} />,
          action: () => {
            modal()
            if (!get().browserOpen) command('browser')
            else {
              navigate('chat')
              document.querySelector<HTMLInputElement>('#browser-address')?.select()
            }
          },
        })
      if (active && !workspace && !noChat) {
        for (const { label, icon: Icon, action } of viewingActions(active)) {
          if (matchWords(label + ' ' + uiText(label), q))
            hits.push({ section: 'Actions', name: label, detail: active.name, icon: <Icon size={21} />, action })
        }
      }
      if(matchWords('Edit pins sidebar layout order tabs separators pinned destinations ' + uiText('Edit pins'),q))hits.push({
        section:'Workspace',name:'Edit pins',detail:'Show, hide or reorder destinations for this gateway',icon:<navigationIcons.pin size={20}/>,action:()=>modal('pins')
      })
      if ((!openClaw || hq && railAvailable('usage', host)) && matchWords('Usage gateway history tokens sessions cost analytics ' + uiText('Token Usage'), q)) {
        const Icon = railItem('usage').icon
        hits.push({ section: 'Workspace', name: 'Token Usage', detail: hq ? uiText('Tokens your Bots used') : 'Gateway usage history',
          icon: <Icon size={20}/>, action: () => openRail('usage') })
      }
      for (const id of workPages) {
        if (!workRoute(host, id)) continue
        const { label, icon } = destinations[id]
        const Icon = pinIcon(id, icon)
        const own = hq && (id === 'files' || id === 'memory' || id === 'skills' || id === 'tiles') ? hqWork[id] : undefined
        const detail = hq && id === 'jobs' ? uiText('Schedules and workflows')
          : own ? own.detail : openClaw && id === 'projects' ? 'Project repositories'
          : remote && id === 'files' ? 'Chat attachments' : destinations[id].detail
        // Specific OpenClaw queries such as “Scheduled jobs” still open their
        // named quick view. “Jobs” opens the shared workspace destination.
        if (matchWords(uiText(label) + ' ' + (hq ? label + ' ' + detail + ' ' + (own?.aliases ?? (id === 'jobs' ? 'workflows cron webhook routines' : '')) : openClaw ? 'OpenClaw Open Claw ' + label : 'Hermes ' + label + ' ' + detail), q))
          hits.push({
            section: 'Workspace',
            name: label,
            detail,
            icon: <Icon size={20} />,
            action: () => openRail(id),
          })
      }
      for (const id of filesPlaces) {
        if (!railAvailable(id, host)) continue
        const { label, icon } = railItem(id)
        const Icon = pinIcon(id, icon)
        if (matchWords([label, uiText(label), id, filesDetails[id]].join(' '), q))
          hits.push({ section: 'Workspace', name: label, detail: filesDetails[id],
            icon: <Icon size={20} />, action: () => openRail(id) })
      }
      const { heading, items: markets } = marketplaceGroup(host)
      // A query that names a place's own description goes there first, so “Nous Research” still
      // opens Skills & Plugins while “Nous Research connectors” opens Connect Apps.
      const described = ({ detail }: (typeof markets)[number]) => Number(matchWords(detail, q))
      for (const { id, detail } of [...markets].sort((a, b) => described(b) - described(a))) {
        const { label, icon } = railItem(id)
        const section = clawPlaces[id]
        const aliases = section ? clawSearchText(section, host?.clawCatalogs?.skillSearch)
          : id === 'connect-apps' && isHQ(host) ? [connectorAliases, 'MCP servers stdio Streamable HTTP', uiText('MCP servers')].join(' ') : workspaceAliases[id]
        const action = id === 'connect-apps' ? uiText('Add connector') : ''
        if (!matchWords([label, uiText(label), 'Marketplace', heading, aliases, action].join(' '), q)) continue
        const Icon = pinIcon(id, icon)
        hits.push({
          section: heading,
          name: label,
          detail,
          icon: <Icon size={20} />,
          action: () => openRail(id),
        })
      }
      if (!openClaw || isHQ(host)) {
        for (const id of appProviders) {
          const { label } = railItem(id)
          if (!matchWords([label, uiText(label), workspaceAliases[id]].join(' '), q)) continue
          const Icon = navigationIcons[id]
          hits.push({
            section: 'Connect Apps',
            name: label,
            detail: providerDetail(composioConnected),
            icon: <Icon size={20} />,
            action: () => openRail(id),
          })
        }
      }
      for (const { tab, name, focus, bot, open } of preferenceResults(q, prefs, host)) {
        // These actions already open the editor directly from the palette.
        if (name === 'Keyboard shortcuts' || name === 'My profile' || (open && hits.some(hit => hit.name === name))) continue
        const Icon = preferenceIcons[tab]
        hits.push({
          section: bot ? botSettings : 'Settings · ' + thisComputer(host?.platform),
          name: name === 'Usage' && hits.some(h => h.name === 'Token Usage') ? 'Bot usage & billing' : name,
          detail: name !== tab ? tab : undefined,
          icon: <Icon className="setting-mark" size={22} />,
          action: () => open ? modal(open, target) : settings(tab, target, focus),
        })
      }
      if (/bot|link|add open|main chat/.test(q) &&
        matchWords('Add Bots from another gateway other gateways linked individual OpenClaw Hermes main chat', q))
        hits.push({
          section: 'Gateways',
          name: 'Add Bots from gateways',
          icon: <navigationIcons.gateway size={20} />,
          action: showLinkedBots,
        })
      for (const { section, route, name, detail, fieldKey, edit, work } of configurationResults(q, host, fields)) {
        // Already listed with the other pages of More.
        if (work) continue
        if (route.page==='system' && route.query==='gateway-usage' && hits.some(h => h.name==='Token Usage')) continue
        if (openClaw && markets.some(({ id }) => clawPlaces[id] === route.query)) continue
        // Keep richer gateway search terms. Don't duplicate a common work result.
        if (openClaw && (route.query === 'schedules' || route.query === 'jobs' || route.query === 'projects')) {
          const label = destinations[route.query === 'projects' ? 'projects' : 'jobs'].label
          if (hits.some((hit) => hit.section === 'Workspace' && hit.name === label)) continue
        }
        const chat = section === 'Chat'
        if (chat && (!active || active.members || noChat)) continue
        if (chat && route.query) {
          const thread = get().threads[get().key]
          if (!thread?.sid || thread.readonly || thread.error || thread.profile !== active?.id) continue
          if (route.query === 'approvals' && !thread.approvalMode) continue
        }
        const Icon = configurationIcon(route)
        hits.push({
          fieldKey,
          key: JSON.stringify(['config', section, route.page, route.query, name]),
          section: section + ' · ' + (chat ? active?.name : botName),
          name,
          pinLabel: openClaw ? clawPinLabels[route.query as ClawSection] : undefined,
          detail,
          icon: <Icon className={chat ? undefined : 'setting-mark'} size={22} />,
          action: () => (edit ? modal('edit', target) : openAgent(route.page, route.query, chat ? active?.id : target)),
        })
      }
      const actions: (Hit & { aliases?: string })[] = [
        {
          section: 'Actions',
          name: 'HQ 2 guide',
          detail: 'Moving from HQ 1 to HQ 2',
          aliases: 'v1 to v2 HQ 1 migration walkthrough tour upgrade',
          icon: <BookOpen size={21} />,
          action: () => modal('hq2Guide'),
        },
        openClaw && !hq
          ? { section: 'Actions', name: 'New Agent', pinLabel: 'New Bot', aliases: 'New Bot create agent add bot profile', icon: <Plus />,
              action: () => { openAgent('system', 'agentManager', target); set({ startForm: 'agent' }) } }
          : { section: 'Actions', name: 'New Bot', aliases: 'New Agent create bot profile', icon: <Plus />, action: () => modal('new') },
        ...(hq && !host?.readOnly ? [{ section: 'Actions', name: 'Import from Hermes', aliases: 'migrate profile transfer bot ' + uiText('Import from Hermes'), icon: <Plus />, action: () => modal('importHermes') }] : []),
        ...(!host?.readOnly && railAvailable('board', host) ? [{
          section: 'Actions', name: 'New Kanban Task', aliases: 'new kanban card add task', icon: <Plus />,
          action: () => guardWorkspace(() => {
            navigate('board')
            // Refused, for example while recording. The form must not wait for a later visit.
            if (get().workspace?.page === 'board') set({ startForm: 'card' })
          }),
        }] : []),
        { section: 'Actions', name: 'New chat', icon: <MessageCircle />, action: newChat },
        {
          section: 'Actions',
          name: 'New group chat',
          aliases: 'Create group chat',
          icon: <Users />,
          action: () => modal('group'),
        },
        {
          section: 'Actions',
          name: 'Keyboard shortcuts',
          aliases: 'hotkeys commands',
          icon: <Command />,
          action: () => modal('shortcuts'),
        },
        {
          section: 'Actions',
          name: 'Chat history',
          detail: botName,
          icon: <navigationIcons.history size={20} />,
          action: () => modal('sessions', target),
        },
      ]
      hits.push(
        ...actions.filter((a) => (!openClaw || a.name !== 'New group chat' && (a.name !== 'New Agent' || !host?.readOnly && canOpenAgent(host, 'system', 'agentManager'))) &&
          (searchText(a.name).includes(q) || searchText(a.aliases ?? '').includes(q))),
      )
      if(!openClaw)for(const id of gatewayTools){
        if (!railAvailable(id, host)) continue
        if (markets.some(item => item.id === id) || [...appProviders, ...retiredTools].some(tool => tool === id)) continue
        const {label,icon}=railItem(id)
        const name=id==='import-sessions'?'Import coding chats':label
        const Icon=pinIcon(id,icon)
        if(matchWords([name,label,uiText(label),id,workspaceAliases[id]].join(' '),q))hits.push({
          section:'Gateway tools',name,detail:'Open in this window',icon:<Icon size={20}/>,action:()=>openRail(id)})
      }
      if (!openClaw) for (const page of pluginRows(host?.pluginPages)) {
        const id = pluginPageId(page.name), Icon = pinIcon(id, railItem(id).icon)
        if (matchWords([page.label, page.name, 'plugin page'].join(' '), q)) hits.push({
          section: 'Plugin Pages', name: page.label,
          detail: page.profiles.map(id => bots.find(b => b.id === id)?.name ?? id).join(', '), icon: <Icon size={20} />,
          // The page opens in a window of its own, so the palette closes itself.
          action: () => { modal(); openRail(id) } })
      }
      for (const item of menuMatches(menu, q, {
        chat: !noChat && !workspace, readOnly: !!host?.readOnly, side: !!get().threads[get().key]?.requested,
      })) {
        const name = item.label.replace(/…$/, '')
        const keys = keysHere(keycap(item.accelerator), get().host?.platform)
        const existing = hits.find(hit => !hit.fieldKey && !['Bots', 'Linked Bots', 'Last messages'].includes(hit.section)
          && (searchText(hit.name) === searchText(name) || searchText(uiText(hit.name)) === searchText(name)))
        const run = () => {
          flushSync(() => modal())
          if (item.action.startsWith('desk.')) desktopAction(item.action)
          else command(item.action)
        }
        if (existing) {
          existing.keys ||= keys
          if (item.action === 'desk.new') existing.action = run
        } else hits.push({
          key: 'menu:' + item.action, name, section: 'Commands', keys,
          icon: <Command size={20} />, action: run,
        })
      }
      // Exact local destinations outrank keywords (Tasks vs Kanban) and separate-window matches.
      // Unqualified visible pin labels own their route. A qualified
      // “OpenClaw …” query can still select the identically named quick view.
      const pinHit = openClaw ? hits.findIndex(hit => !!hit.pinLabel && searchText(hit.pinLabel) === q) : -1
      let exact = pinHit >= 0 ? pinHit : hits.findIndex((hit) =>
        q === 'settings' || q === uiText('Settings')
          ? hit.name === 'General' && hit.section !== 'Bots'
          : searchText(hit.name) === q || (isInterfaceHit(hit) && (searchText(uiText(hit.name)) === q || searchText(hit.name).replaceAll(' ', '') === q)) || searchText(hit.fieldKey ?? '') === q,
      )
      if (exact < 0 && openClaw) {
        const label = q.replace(/^open ?claw\s+/, '')
        exact = hits.findIndex((hit) =>
          hit.section.startsWith('OpenClaw · ') && searchText(hit.name) === label)
        if (exact < 0) exact = hits.findIndex((hit) => searchText(hit.pinLabel ?? '') === label)
      }
      if (exact > 0) hits.unshift(...hits.splice(exact, 1))
      if (exact >= 0) hits[0] = { ...hits[0], exact: true }
      for (const { name, entry, detail } of gatewayResults(q, host)) {
        const connection: Hit = {
          section: entry ? 'Gateways' : 'Workspace',
          name,
          detail,
          icon: <navigationIcons.gateway size={20} />,
          action: () => {
            modal()
            openGateways(entry)
          },
        }
        // A direct gateway request beats incidental settings keywords, but not an exact Bot name.
        if (exact < 0 && (/^(?:gateways?|open ?claw)$/.test(q) || /^(?:add|new|change|switch) .*gateway/.test(q)))
          hits.unshift(connection)
        else hits.push(connection)
      }
      if (native) {
        for (const { id, title } of nativeEntries) {
          if (inWindow(id)) continue
          const claw = id.startsWith('openclaw:')
          if(openClaw&&claw&&!q.includes('hq workspace')&&!q.includes('separate window'))continue
          if (openClaw && !claw && !q.includes('hq workspace')) continue
          if (!openClaw && claw && !q.includes('openclaw') && !q.includes('open claw')) continue
          const Icon = pinIcon(id, Globe)
          const alias = claw ? 'OpenClaw Open Claw' : workspaceAliases[id] ?? ''
          if (matchWords([title, id, alias, 'HQ Workspace'].join(' '), q))
            hits.push({
              section: 'HQ Workspace · separate window',
              name: claw ? 'OpenClaw · ' + title : title,
              detail: claw ? 'Choose an OpenClaw account in HQ Workspace' : 'Choose an account in HQ Workspace',
              icon: <Icon size={20} />,
              action: () => {
                modal()
                openNative(id)
              },
            })
        }
      }
    }
    hits.push(...recent, ...linkedActions)
  }
  return <SearchMatches local={hits} {...{ search, profile, query, type, bots, botSettings, remote, openClaw }} />
})

// Sessions searches every bot's chats, so the same words carry on there with nothing left out.
function openSessions(text: string) {
  const { host, gatewayTabs } = get()
  set({ directoryQuery: { gateway: queryScope(host, gatewayTabs?.id), text } })
  navigate('sessions', workProfile())
}

type SearchRequest = { owner: string; q: string; wire: string; profileId?: string; ids: string[] }
type Palette = {
  local: Hit[]
  search: SearchRequest
  profile?: Bot
  query: string
  type: (text: string) => void
  bots: Bot[]
  botSettings: string
  remote: boolean
  openClaw: boolean
}

function SearchMatches(props: Palette) {
  const { local, search, bots, profile } = props
  const { q } = search
  const threads = useHQ(s => !profile && q ? threadList(s) : undefined)
  const matches = useMemo(() => {
    if (!threads) return local
    const hits = [...local]
    for (const [key, t] of Object.entries(threads)) {
      const bot = bots.find((b) => b.id === t.profile)
      if (!bot) continue
      let remaining = 4
      for (let i = t.rows.length - 1; i >= 0 && remaining; i--) {
        const m = t.rows[i]
        if (m.role !== 'assistant' && m.role !== 'user') continue
        const text = messageWords(m)
        if (!searchText(text).includes(q)) continue
        remaining--
        hits.push({
          key: JSON.stringify(['message', key, m.id]),
          name: short(text, 120),
          icon: <GroupFace bot={bot} size={28} />,
          section: 'Messages',
          detail: bot.name,
          action: () =>
            guardWorkspace(() =>
              guardBotInfo(() =>
                showConversation(() => {
                  set({
                    workspace: undefined,
                    active: bot.id,
                    noChat: false,
                    key,
                    modal: undefined,
                    browserOpen: false,
                    reply: undefined,
                    find: false,
                    focusMessage: m.id,
                    manage: false,
                    sidebarOpen: false,
                    floatInfo: false,
                  })
                  markSeen(bot.id)
                  noteSeen(key)
                  if (get().threads[key]?.cachedAt && get().status === 'online') void loadChat(key)
                }),
              ),
            ),
        })
      }
    }
    return hits
  }, [local, threads, bots, q])
  return <SearchHistory {...props} local={matches} />
}

type History = { search: SearchRequest; rows: Found[]; busy: boolean; cursor?: string; error?: string; all?: string }

function SearchHistory(props: Palette) {
  const { search, bots, profile, local, remote, openClaw, botSettings, query } = props
  const { q, wire, profileId } = search
  const tasks = useHQ(s => s.taskChats)
  const unread = useHQ(s => s.sideUnread)
  const [page, show] = useState<History>()
  const controller = useRef<AbortController | null>(null)
  const moreController = useRef<AbortController | null>(null)
  const current = page?.search === search ? page : undefined
  useEffect(() => () => {
    moreController.current?.abort()
    moreController.current = null
  }, [search])
  useLayoutEffect(() => {
    moreController.current?.abort()
    moreController.current = null
    if (!profileId && q.length < 2) {
      show(undefined)
      return
    }
    const cacheKey = 'search.history:' + JSON.stringify([profileId ?? '', wire, search.ids])
    const cached = readCached<{ rows: Found[]; cursor?: string; all?: string }>(search.owner, cacheKey, {
      maxAgeMs: 10_000,
      profile: profileId,
      domain: 'search',
    })
    if (cached) {
      show({ search, rows: cached.value.rows, cursor: cached.value.cursor, all: cached.value.all, busy: cached.stale })
      if (!cached.stale) return
    }
    const read = new AbortController()
    controller.current = read
    const { signal } = read
    const timer = setTimeout(() => {
      if (!cached) show({ search, rows: [], busy: true })
      const startedEpoch = currentReadEpoch()
      let error = ''
      void collect(search.ids, async (id) => {
        try {
          const data = await sessionPage({
            profile: id, scope: profileId ? 'history' : undefined, query: wire || undefined,
          }, !!q, signal)
          const rows = q ? data.sessions : data.sessions.filter(ordinaryChat)
          return {
            matches: (profileId ? rows : rows.slice(0, 5)).map(row => ({ row, profile: id })),
            total: rows.length,
            cursor: data.next_cursor || undefined,
          }
        } catch (e) {
          if (profileId) error = errorText(e)
          throw e
        }
      }, signal, ({ results, failures }, done) => {
        const rows = [...results.values()].flatMap(r => r.matches)
        const cursor = profileId ? results.get(profileId)?.cursor : undefined
        const all = profileId ? undefined : moreChats(rows.length, [...results.values()])
        if (done && !failures.length && !error) {
          writeCached(search.owner, cacheKey, { rows, cursor, all }, { profile: profileId, domain: 'search', startedEpoch })
        }
        show({
          search, busy: !done, rows, cursor, all,
          error: !profileId && failures.length ? 'Some Bots couldn’t load their history.' : error,
        })
      }, { concurrency: DIRECTORY_CONCURRENCY, prioritize: get().active })
    }, profileId && !q ? 0 : 220)
    return () => {
      clearTimeout(timer)
      read.abort()
      controller.current = null
      moreController.current?.abort()
      moreController.current = null
    }
  }, [search])

  async function more() {
    if (!profileId || !current?.cursor || current.busy) return
    moreController.current?.abort()
    const read = new AbortController()
    moreController.current = read
    const { signal } = read
    const cacheKey = 'search.history:' + JSON.stringify([profileId, wire, search.ids])
    const startedEpoch = currentReadEpoch()
    show({ ...current, busy: true, error: undefined })
    try {
      const data = await sessionPage({
        profile: profileId, scope: 'history', query: wire || undefined, cursor: current.cursor,
      }, !!q, signal)
      if (signal.aborted) return
      // A live continuation may resolve to a scheduled parent on a later page.
      const previous = new Map(current.rows.map(found => [found.row, found]))
      const rows = mergeHistory([...previous.keys(), ...data.sessions])
        .filter(row => q || ordinaryChat(row))
        .map(row => previous.get(row) ?? { row, profile: profileId })
      const cursor = data.next_cursor || undefined
      writeCached(search.owner, cacheKey, { rows, cursor }, { profile: profileId, domain: 'search', startedEpoch })
      show({ search, rows, cursor, busy: false })
    } catch (e) {
      if (!signal.aborted) show({ ...current, error: errorText(e), busy: false })
    } finally {
      if (moreController.current === read) moreController.current = null
    }
  }
  // A frame can add several profiles. Format each returned row once per
  // roster and query, including when another page is appended.
  const chatHit = useMemo(() => {
    const roster = new Map(bots.map(bot => [bot.id, bot]))
    const formatted = new WeakMap<Found, Hit>()
    return (found: Found) => {
      const cached = formatted.get(found)
      if (cached) return cached
      const { row, profile: id } = found
      const bot = roster.get(id)
      const sid = storedId(row)
      if (!bot || !sid) return
      const time = millis(row.last_active_at || row.started_at)
      const date = time
        ? new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        : ''
      const hit: Hit = {
        key: JSON.stringify(['chat', id, sid]),
        name: row.title || short(cleanPreviewText(row.preview || row.last_reply)) || 'Untitled chat',
        section: 'Chats',
        unread: unread.get(id)?.has(sid),
        detail: [!profileId ? bot.name : '', !isTaskRow(row) && row.source, !isTaskRow(row) && sessionCount(row, openClaw), date,
          openClaw&&q&&row.preview&&row.preview!==row.title?short(cleanPreviewText(row.preview),120):'']
          .filter(Boolean)
          .join(' · '),
        icon: <GroupFace bot={bot} size={28} />,
        action: () => void selectBot(id, sid === bot.session ? undefined : sid, false, row),
      }
      formatted.set(found, hit)
      return hit
    }
  }, [bots, search, openClaw, unread])
  const hits = [...local]
  const linked = new Set<string>()
  if (profileId || q.length >= 2) for (const id of search.ids) {
    for (const row of tasks.get(id) ?? []) {
      if (q && !searchText(row.title).includes(q)) continue
      const hit = chatHit({ profile: id, row })
      if (!hit?.key || linked.has(hit.key)) continue
      linked.add(hit.key)
      hits.push(hit)
    }
  }
  for (const found of current?.rows ?? []) {
    const hit = chatHit(found)
    if (hit && (!hit.key || !linked.has(hit.key))) hits.push(hit)
  }
  if (current?.all && !profile) hits.push({
    key: 'all-chats',
    section: 'Chats',
    name: uiText('Show All %@').replace('%@', () => current.all!),
    icon: <navigationIcons.history size={20} />,
    action: () => openSessions(query.trim()),
  })
  const route = fieldRoute(query.trim())
  if (!profile && !openClaw && q.length > 1 && (hits.length || /[._]/.test(q)))
    hits.push({
      key: 'settings-search',
      section: botSettings,
      name: remote ? 'Search gateway settings' : 'Search Hermes settings for “' + query.trim() + '”',
      icon: <Magnifier size={20} />,
      action: () => openAgent(route.page, route.query),
    })
  return <SearchDialog {...props} hits={hits} page={current} more={more} />
}

function SearchDialog({ search, profile, query, type, remote, openClaw, hits, page, more }: Palette & {
  hits: Hit[]
  page?: History
  more: () => Promise<void>
}) {
  const { q } = search
  const { busy = !!search.profileId || q.length >= 2, error, cursor } = page ?? {}
  const list = useRef<HTMLDivElement>(null)
  const [selection, focus] = useState<{ search: SearchRequest; key: string } | undefined>(() => {
    const saved = !profile && previousSearch(search.owner)
    return saved ? { search, key: saved.key } : undefined
  })
  useLayoutEffect(() => {
    if (!profile && previousSearch(search.owner))
      list.current?.closest('dialog')?.querySelector('input')?.select()
  }, [])
  function edit(value: string) {
    if (!profile) clearSearch()
    type(value)
  }
  // History grows before the final Settings action. Keep an explicit keyboard
  // selection on its destination, including when that action moves.
  const keys = useMemo(() => {
    const counts = new Map<string, number>()
    return hits.map(hit => {
      const id = hit.key ?? JSON.stringify([hit.section, hit.name, hit.detail])
      const count = counts.get(id) ?? 0
      counts.set(id, count + 1)
      return count ? id + ':' + count : id
    })
  }, [hits])
  const choose = useCallback((index: number) => {
    const hit = hits[index]
    if (!hit) return
    if (profile) return hit.action()
    openSearchHit({ owner: search.owner, query, key: keys[index] }, hit.action, hit.section !== 'Commands')
  }, [hits, keys, profile, query, search.owner])
  const chosen = selection?.search === search
  const start = useMemo(() => startRow(hits, q), [hits, q])
  const selected = chosen ? Math.max(0, keys.indexOf(selection.key)) : start
  // Return can come before the chats do. It waits for them, then opens the first result.
  const [held, hold] = useState<SearchRequest>()
  const waiting = held === search && busy
  useEffect(() => {
    if (held !== search || busy) return
    hold(undefined)
    choose(selected)
  }, [held, search, busy, choose, selected])
  function submit() {
    // A Bot or a message here with all of those words is what was meant. Anything looser waits for the chats.
    const first = hits[start]
    const certain = chosen || waiting || first?.exact || !!first && (['Bots', 'Linked Bots', 'Messages'].includes(first.section)
      ? searchText(first.name).includes(q) : searchText(first.name) === q)
    if (busy && !certain) return hold(search)
    hold(undefined)
    choose(selected)
  }
  useEffect(() => {
    list.current?.querySelector('.highlighted')?.scrollIntoView({ block: 'nearest' })
  }, [selected, search])
  const terms = useMemo(() => (q ? [...new Set(query.trim().split(/\s+/))] : []), [q, query])
  const placeholder = profile ? uiText('Search chats with %@').replace('%@', () => profile.name) : uiText('Search Bots, chats, settings...')
  return (
    <Dialog label={profile ? uiText("Chat history") : uiText("Search")} className="search-dialog">
      <div className="search-top">
        {profile ? (
          <Button plain icon={ArrowLeft} label={canReturnToSearch() ? uiText("Back to search") : uiText("Back to chat")}
            onClick={() => canReturnToSearch() ? returnToSearch() : modal()} />
        ) : (
          <Magnifier size={24} />
        )}
        <input
          type="search"
          data-focus
          value={query}
          aria-label={placeholder}
          placeholder={placeholder}
          role="combobox"
          aria-controls="result-list"
          aria-expanded="true"
          aria-activedescendant={hits.length ? 'hit-' + selected : undefined}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              submit()
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              hold(undefined)
              if (!hits.length) return
              const next = (selected + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length
              focus({ search, key: keys[next] })
            }
          }}
        />
        {busy && <Spinner />}
        {query && <Button plain icon={X} label={uiText("Clear search")} onClick={() => edit('')} />}
      </div>
      <div className="search-body" ref={list}>
        <span className="sr-only" role="status">{waiting ? uiText('Opens the first result when the search is done.') : ''}</span>
        <div id="result-list" role="listbox" aria-label={uiText("Search results")}>
          {hits.map((hit, i) => (
            <SearchRow key={keys[i]} hit={hit} choose={choose} i={i} terms={terms} selected={selected === i} heading={hits[i - 1]?.section !== hit.section} />
          ))}
        </div>
        {!busy && !hits.length && !error && (
          <div className="search-empty">
            <Magnifier size={26} />
            {query ? 'No results found' : uiText("No chats yet")}
            {!profile && !openClaw && q.length > 1 && (
              <button className="secondary" onClick={() => {
                const route = fieldRoute(query.trim())
                openSearchHit({ owner: search.owner, query, key: 'settings-search' }, () => openAgent(route.page, route.query))
              }}>
                {remote ? uiText("Search gateway settings") : uiText("Search Hermes settings")}
              </button>
            )}
          </div>
        )}
        {error && <p className="error">{errorWords(error)}</p>}
        {cursor && (
          <button className="earlier" disabled={busy} onClick={() => void more()}>
            {uiText("Load more chats")}
          </button>
        )}
      </div>
    </Dialog>
  )
}

function isInterfaceHit(hit: Hit) {
  return !['Bots', 'Linked Bots', 'Other gateways', 'Plugin Pages', 'Last messages', 'Chats', 'Messages'].includes(hit.section) && !hit.fieldKey
}

const SearchRow = memo(function SearchRow({ hit, i, selected, heading, choose, terms }: {
  hit: Hit; terms: string[]; i: number; selected: boolean; heading: boolean; choose: (i: number) => void
}) {
  return (
    <div role="presentation">
      {heading && <div className="result-title">{uiText(hit.section)}</div>}
      <button
        id={'hit-' + i}
        role="option"
        aria-selected={selected}
        tabIndex={-1}
        className={'result ' + (selected ? 'highlighted' : '')}
        onClick={() => choose(i)}
      >
        {hit.icon}
        <span>
          <strong className="ellipsis">{highlightWords(isInterfaceHit(hit) ? uiText(hit.name) : hit.name, terms)}</strong>
          {hit.detail && <small className="ellipsis">{highlightWords(hit.section === 'Workspace' || hit.section.startsWith('Settings · ') ? uiText(hit.detail) : hit.detail, terms)}</small>}
        </span>
        {hit.keys && <kbd>{hit.keys}</kbd>}
        {hit.unread && <span className="result-dot" />}
      </button>
    </div>
  )
})
