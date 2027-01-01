import { uiText } from '../shared/localization'
import { memo, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import {
  Columns2,
  CopyPlus,
  Boxes,
  SquareTerminal,
  Brain,
  Clock3,
  Cpu,
  Bell,
  BellOff,
  Pencil,
  MessageCircle,
  Share,
  ChevronDown,
  ChevronRight,
  Grid2X2Plus,
  Import,
  LibraryBig,
  Moon,
  Settings2,
  SlidersHorizontal,
  Trash2,
  BookOpen,
  FolderKanban,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react'
import type { Bot, Inspection } from '../shared/types'
import { openNative } from '../native'
import { botActions, workRoute } from '../shared/gatewayActions'
import { canOpenAgent, isHQ, isOpenClaw } from '../shared/availability'
import { HQBotRows, HQInstructions } from './HQSetup'
import { HQKnowledgeRows } from './HQKnowledge'
import { openWork, openWorkRoute } from '../rail'
import { botStatus } from '../hq/bot-status'
import { liveStep, presenceOf, usePresence } from '../botPresence'
import { useBrowserFollow } from './useBrowserFollow'
import { useShallow } from 'zustand/react/shallow'
import { isMuted } from '../shared/notifications'
import { get, modal, openAgent, pref, requestCloseBotInfo, selectBot, set, setDraft, settings, toast, useHQ, muteBot } from '../store'
import { Editable } from './Inspector'
import { Face } from './Face'
import { botVoiceActions } from '../botVoice'
import { viewingActions, viewingMenu } from './chatViewing'
import { BotInfoChats, BotInfoGroups } from './BotInfoChats'
import { chatWorking } from '../shared/kanbanCards'
import { keyFor } from '../shared/identity'
import { useLiveWaiting, waitingKeys } from '../liveWaiting'
import { BotVoiceRow } from './LiveVoicePicker'
import { Button, Dialog, Feedback, Row, Section, useResource } from './ui'
import { BotInstructions, useBotInstructions } from './BotInstructions'
import { BotArtifacts } from './BotArtifacts'
import { deleteBotAction, pinAction } from './Sidebar'
import { BotPlacement, useMuteValue } from './BotPlacement'
import { headerModel } from '../shared/header-model'
import { ProviderMark } from './ProviderMark'

const sections = ['Brain', 'Instructions', 'Activity', 'Artifacts', 'Profile & connections'] as const
const tabId = (tab: (typeof sections)[number]) => 'manage-' + sections.indexOf(tab)

function Profile({ bot }: { bot: Bot }) {
  const quiet = useHQ((s) => isMuted(s.prefs, bot.id))
  const until = useMuteValue(bot.id)
  const pin = pinAction(bot)
  const readOnly = useHQ((s) => !!s.host?.readOnly && s.host.engine !== 'openclaw')
  // Watch what the voice and viewing actions read from the store.
  useHQ(useShallow((s) => [s.status, s.host, s.prefs, s.recording]))
  const thread = useHQ((s) =>
    !s.noChat && s.threads[s.key]?.profile === bot.id ? s.threads[s.key] : undefined,
  )
  // The Bot's own chat speaks for it, whichever chat is open.
  const main = useHQ((s) => s.threads[keyFor(bot.id)])
  const live = [thread, main].find((t) => t?.running) ?? main
  const working = useHQ((s) => !!live?.running || chatWorking(s.chatCards, main, bot.session))
  const elsewhere = useLiveWaiting((s) => waitingKeys(s.chats, main ? { [keyFor(bot.id)]: main } : {}).has(keyFor(bot.id)))
  const prompt = (thread?.prompts[0] ?? main?.prompts[0])?.type
  useBrowserFollow()
  const presence = usePresence(useShallow((s) => presenceOf(s, bot, main)))
  const status = botStatus(
    {
      ...presence,
      lastActive: bot.lastActive,
      working: working ? 'thinking' : null,
      approval: prompt === 'approval' ? {} : undefined,
      awaitingReply: !!prompt || elsewhere,
    },
    'info',
  )
  const watch = viewingActions(bot).find((action) => action.label === 'View screen')
  return (
    <div className="manage-profile">
      <button className="avatar" aria-label={uiText("Edit Bot")} title={uiText("Edit Bot")} onClick={() => modal('edit', bot.id)}>
        <Face bot={bot} size={96} working={working} thread={thread} front />
        <span>
          <Pencil size={13} />
        </span>
      </button>
      <div className="manage-identity">
        <Editable bot={bot} />
        <div className="manage-status">
          <span>@{bot.id}</span>
          {status.text && <span className={status.tone === 'orange' ? 'attention' : ''}>
            {status.key === 'working' ? liveStep(live) || uiText(status.text) : uiText(status.text)}</span>}
          {status.key === 'computer' && watch && (
            <button className="link" title={uiText('Shows what it is doing on its computer.')} onClick={watch.action}>{uiText('Watch')}</button>
          )}
          {!readOnly && <button className="link" onClick={() => modal('editFace', bot.id)}>{uiText("Edit Face")}</button>}
        </div>
        <Editable bot={bot} field="description" placeholder={uiText("Add description")}>
          {bot.description || <span className="muted">{uiText("Add description")}</span>}
        </Editable>
      </div>
      <div className="manage-actions">
        <button className="primary" onClick={thread ? requestCloseBotInfo : () => void selectBot(bot.id)}>
          <MessageCircle size={16} />
          {uiText("Chat")}
        </button>
        {[...botVoiceActions(bot), ...viewingMenu(bot)].map(({ label, icon, disabled, action }) => (
          <Button key={label} icon={icon} label={label} disabled={disabled} onClick={action} />
        ))}
        <Button icon={pin.icon} label={pin.label} onClick={pin.action} disabled={readOnly} />
        <Button
          icon={quiet ? BellOff : Bell}
          label={quiet ? uiText("Unmute") : uiText("Mute")}
          title={quiet ? uiText("Unmute") + ' · ' + until : undefined}
          onClick={() => muteBot(bot.id)}
        />
        <Button icon={Share} label={uiText("Share")} onClick={() => modal('share', bot.id)} />
      </div>
    </div>
  )
}

function ServerAccess({ servers }: { servers: NonNullable<Inspection['mcp_servers']> }) {
  if (!servers.length)
    return (
      <Row icon={Boxes} detail={uiText("No servers configured")}>
        {uiText("MCP servers")}
      </Row>
    )
  const enabled = servers.filter((s) => s.enabled !== false)
  const disabled = servers.filter((s) => s.enabled === false)
  return (
    <details className="manage-servers">
      <summary className="row">
        <Boxes size={17} />
        <span className="row-body">
          <span>{uiText("MCP servers")}</span>
          <small>
            {enabled.length} of {servers.length} enabled
          </small>
        </span>
        <ChevronDown size={16} />
      </summary>
      <div className="server-list">
        {enabled.concat(disabled).map((server) => (
          <div key={server.name} className="server-line">
            <span>{server.name}</span>
            <small className={server.enabled === false ? 'muted' : 'available'}>
              {server.enabled === false ? uiText("Disabled") : uiText("Enabled")}
            </small>
          </div>
        ))}
      </div>
    </details>
  )
}

type InfoSection = (typeof sections)[number]

export const Manage = memo(function Manage({ bot }: { bot: Bot }) {
  const editableProfile = useHQ((s) => botActions(s.host).instructions === 'profile')
  return editableProfile ? <ProfileEditor key={bot.id} bot={bot} /> : <BotPanels key={bot.id} bot={bot} />
})

function InfoLayout({
  bot,
  dirty,
  children,
}: {
  bot: Bot
  dirty?: boolean
  children: (view: InfoSection) => ReactNode
}) {
  const [view, choose] = useState<InfoSection>('Brain')
  const linked = useHQ((s) => typeof s.manage === 'object')
  // OpenClaw keeps no list of what its agents made. HQ's own Bots have a Files page.
  const files = useHQ((s) => !bot.members && !isOpenClaw(s.host) && !!workRoute(s.host, 'files'))
  const tabs = files ? sections : sections.filter((tab) => tab !== 'Artifacts')
  return (
    <main className="manage" aria-label={uiText("Bot Info")}>
      <header className="manage-toolbar window-drag">
        <h2>{uiText("Bot Info")}</h2>
        <Button icon={X} label={uiText("Close Bot Info")} onClick={requestCloseBotInfo} />
      </header>
      <div className="manage-body">
        <Profile bot={bot} />
        <div className="manage-content">
          <div role="tablist" className="manage-tabs" aria-label={uiText("Bot Info")}>
            {tabs.map((tab, i) => (
              <button
                autoFocus={linked && tab === 'Brain'}
                aria-selected={view === tab}
                role="tab"
                key={tab}
                id={tabId(tab)}
                aria-controls="manage-panel"
                tabIndex={view === tab ? 0 : -1}
                onKeyDown={(e) => {
                  const n = tabs.length
                  const offsets: Record<string, number> = {
                    Home: 0,
                    End: n - 1,
                    ArrowLeft: (n + i - 1) % n,
                    ArrowRight: (i + 1) % n,
                  }
                  const next = tabs[offsets[e.key]]
                  if (!next) return
                  e.preventDefault()
                  choose(next)
                  document.getElementById(tabId(next))?.focus()
                }}
                onClick={() => choose(tab)}
              >
                {uiText(tab)}
                {dirty && tab === 'Instructions' ? ' •' : ''}
              </button>
            ))}
          </div>
          <div id="manage-panel" key={view} role="tabpanel" aria-labelledby={tabId(view)}>
            {children(view)}
          </div>
        </div>
      </div>
    </main>
  )
}

// The rest of this agent’s own pages, as its page on the phone lists them.
const agentPlaces = [
  ['skillManager', 'Skills', Wrench],
  ['dreaming', 'Dreaming', Moon],
  ['wiki', 'Memory Wiki', LibraryBig],
  ['memorySettings', 'Memory settings and search', Brain],
  ['memoryImport', 'Memory Import', Import],
] as const
function OpenClawInstructions({
  profile,
  access,
}: {
  profile: string
  access: ReturnType<typeof botActions>['instructions']
}) {
  const files = access !== 'unavailable'
  const readable = access === 'preview'
  const managing = useHQ((s) => s.modal === 'agent')
  const host = useHQ((s) => s.host)
  const preview = useResource(async () => {
    if (!readable || managing) return
    const request = { profile, section: 'files' } as const
    const entries = await window.hq.call('clawRead', request)
    const query = entries.find((entry) => entry.file?.toUpperCase() === 'SOUL.MD')?.file
    if (!query) return
    // The quick view redacts sensitive values. Never save its text back to the gateway.
    return (await window.hq.call('clawRead', { ...request, query }))[0]
  }, [profile, readable, managing])
  return (
    <Section
      title={uiText("Bot instructions")}
      action={preview.value && <small>{preview.value.name} · Read only</small>}
    >
      <Feedback {...preview} />
      {preview.value && (
        <textarea aria-label={uiText("Bot instructions")} className="soul" readOnly value={preview.value.detail} />
      )}
      {files ? (
        <Row
          icon={BookOpen}
          detail={uiText("Manage this Bot’s instructions and workspace files.")}
          action={() => openAgent('system', 'agentFiles', profile)}
        >
          {uiText("Agent files")}
        </Row>
      ) : (
        <Row>{uiText("Agent files are unavailable on this connection.")}</Row>
      )}
      {agentPlaces.filter(([section]) => canOpenAgent(host, 'system', section)).map(([section, name, icon]) => (
        <Row key={section} icon={icon} action={() => openAgent('system', section, profile)}>
          {uiText(name)}
        </Row>
      ))}
    </Section>
  )
}

function CardAccess({ profile }: { profile: string }) {
  const enabled = useHQ(s => s.prefs.richCards)
  const [attempt, retry] = useState(0)
  const [checking, busy] = useState(false)
  const [report, show] = useState<{ title: string; state: string }[]>([])
  const [error, fail] = useState('')
  useEffect(() => {
    if (!enabled) return
    let current = true
    busy(true)
    fail('')
    void window.hq.call('cardAccess', { profile, repair: attempt > 0 }).then(rows => {
      if (current) show(rows)
    }).catch(() => {
      if (current) fail('Reconnect to the bot and check that the HQ add-on is installed.')
    }).finally(() => { if (current) busy(false) })
    return () => { current = false }
  }, [profile, enabled, attempt])
  const needsRepair = report.some(row => row.state === 'Needs repair')
  const canDraft = enabled && !error && !checking && ['Working', 'Restored'].includes(report[0]?.state)
  const detail = !enabled ? 'Result cards are off on this device.' : checking ? 'Checking card support…' :
    error || (needsRepair ? 'Some card types need repair.' : 'Type /cards in chat to check again.')
  function requestDraft() {
    const state = get()
    const current = state.threads[state.key]
    if (!current || current.profile !== profile || state.noChat || current.draft || current.files.length ||
        current.links?.length || current.quoted || current.readonly || current.archived)
      return toast('Open an empty message in this bot’s chat first.')
    setDraft('Show the previous message as a draft card with the same destination and file. Don’t send anything.', state.key)
    requestCloseBotInfo()
  }
  return (
    <Section title="What this bot can do">
      <Row icon={MessageCircle} detail={<span role="status">{detail}</span>}
        right={(!enabled || error || needsRepair) && <button className="secondary" disabled={checking} onClick={() => {
          if (!enabled) pref({ richCards: true })
          retry(n => n + 1)
        }}>{!enabled ? 'Show cards' : error ? 'Check again' : 'Fix cards'}</button>}>
        Rich cards
      </Row>
      {enabled && !error && report.length > 0 && <details open={needsRepair || attempt > 0}>
        <summary className="row">Card types</summary>
        {report.map(row => <Row key={row.title} right={<small>{row.state}</small>}>{row.title}</Row>)}
      </details>}
      {canDraft && <Row action={requestDraft} detail="Review the request in chat. Nothing is sent automatically.">
        Prepare a draft request
      </Row>}
    </Section>
  )
}

function BotPanels({ bot, editor }: { bot: Bot; editor?: ReturnType<typeof useBotInstructions> }) {
  const host = useHQ((s) => s.host)
  const online = useHQ((s) => s.status === 'online')
  const chat = useHQ((s) => (s.noChat ? undefined : s.threads[s.key]))
  const actions = botActions(host)
  const result = editor?.data
  const profile = result?.value
  const model = headerModel(
    {
      model: bot.model || profile?.model?.default || '',
      provider: bot.provider || profile?.model?.provider || '',
    },
    {},
  )
  const { memory, skills, connections, permissions } = actions
  const permissionsRow = permissions && (
    <Row
      icon={ShieldCheck}
      action={() =>
        permissions === 'settings'
          ? settings('Tools & permissions', bot.id)
          : openAgent('system', 'approvals', bot.id)
      }
    >
      {uiText("Tools & permissions")}
    </Row>
  )
  const work = (id: 'projects' | 'jobs' | 'terminal', icon: typeof Clock3, label: string) =>
    workRoute(host, id) && (
      <Row icon={icon} action={() => openWork(id, bot.id)}>
        {label}
      </Row>
    )
  return (
    <InfoLayout bot={bot} dirty={!!editor?.draft}>
      {(view) => (
        <>
          {view === 'Brain' && (
            <>
              {!isOpenClaw(host) && !host?.readOnly && !bot.members && <CardAccess key={bot.id} profile={bot.id} />}
              <Section title={uiText("Model & reasoning")}>
                <button
                  className="row profile-model"
                  disabled={actions.defaultModel === 'readOnly'}
                  onClick={() => modal(connections === 'hq' ? 'edit' : 'model', bot.id)}
                >
                  <span className="manage-mark">
                    {model ? <ProviderMark brand={model.brand} size={21} /> : <Cpu size={21} />}
                  </span>
                  <span className="row-body">
                    <small>{uiText("Default model")}{actions.defaultModel === 'readOnly' && ' · Read only'}</small>
                    <span title={model?.id}>
                      {model?.name || (editor ? 'Use Hermes defaults' : isHQ(host) ? uiText('No model yet') : 'Use gateway defaults')}
                    </span>
                  </span>
                  {actions.defaultModel !== 'readOnly' && <ChevronRight className="muted" size={16} />}
                </button>
                {chat?.profile === bot.id && (
                  <Row
                    icon={MessageCircle}
                    detail={headerModel(bot, chat)?.name}
                    action={() => modal('model')}
                  >
                    Model &amp; effort · This chat
                  </Row>
                )}
                {actions.advanced && (
                  <Row
                    icon={Brain}
                    detail={uiText("Service tier, context window and fallback models")}
                    action={() => openAgent('settings', '#models', bot.id)}
                  >
                    {uiText("Reasoning effort")}
                  </Row>
                )}
              </Section>
              {isHQ(host) && !bot.members && <HQBotRows key={bot.id} bot={bot} />}
              {(memory || skills || permissionsRow) && (
                <Section title={uiText("Knowledge and tools")}>
                  {isHQ(host) && (
                    <HQKnowledgeRows key={bot.id} bot={bot} memory={memory && (() => openWorkRoute(memory, bot.id))}
                      skills={skills && (() => openWorkRoute(skills, bot.id))} />
                  )}
                  {memory && !isHQ(host) && (
                    <Row icon={BookOpen} action={() => openWorkRoute(memory, bot.id)}>
                      {uiText("Memory")}
                    </Row>
                  )}
                  {skills && !isHQ(host) && (
                    <Row
                      icon={Settings2}
                      action={() => openWorkRoute(skills, bot.id)}
                      right={
                        profile?.skills && (
                          <>
                            <small>{profile.skills.filter((s) => s.enabled !== false).length} enabled</small>
                            <ChevronRight size={16} />
                          </>
                        )
                      }
                    >
                      {uiText("Skills")}
                    </Row>
                  )}
                  {permissionsRow}
                </Section>
              )}
            </>
          )}
          {view === 'Instructions' &&
            (editor ? (
              <BotInstructions editor={editor} />
            ) : actions.instructions === 'hq' ? (
              <HQInstructions key={bot.id} bot={bot} />
            ) : (
              <OpenClawInstructions key={bot.id} profile={bot.id} access={actions.instructions} />
            ))}
          {view === 'Activity' && (
            <>
              <BotInfoChats bot={bot} />
              <BotInfoGroups bot={bot} />
              {['projects', 'jobs', 'terminal'].some((id) => workRoute(host, id as 'projects')) && <Section title={uiText("Activity")}>
                {work('projects', FolderKanban, 'Projects')}
                {work('jobs', Clock3, 'Jobs')}
                {work('terminal', SquareTerminal, 'Terminal')}
              </Section>}
            </>
          )}
          {view === 'Artifacts' && <BotArtifacts key={bot.id} bot={bot} />}
          {view === 'Profile & connections' && (
            <>
              <Section title={uiText("Profile")}>
                <Row
                  icon={Pencil}
                  detail={connections !== 'apps' ? uiText(host?.platform === 'darwin' ? "On this Mac" : "On this computer") : undefined}
                  action={() => modal('edit', bot.id)}
                >
                  Name and face
                </Row>
                <BotVoiceRow bot={bot} standard />
                {connections === 'apps' && (
                  <Row icon={Columns2} action={() => modal('compareBots', bot.id)}>
                    {uiText("Compare Bots")}
                  </Row>
                )}
                {connections === 'apps' && !host?.readOnly && (
                  <Row icon={CopyPlus} action={online ? () => modal('duplicateBot', bot.id) : undefined}>
                    {uiText("Duplicate Bot")}
                  </Row>
                )}
                {actions.advanced && (
                  <Row
                    icon={SlidersHorizontal}
                    action={() => openAgent('settings', undefined, bot.id)}
                    detail={'Shared by Hermes clients using @' + bot.id}
                  >
                    {uiText("Advanced settings")}
                  </Row>
                )}
                {deleteBotAction(bot).map(({ label, disabled, action }) => (
                  <Row key={label} icon={Trash2} className="danger" action={disabled ? undefined : action}>
                    {label}
                  </Row>
                ))}
              </Section>
              <BotPlacement bot={bot} />
              <Section title={uiText("Connections")}>
                {connections === 'apps' ? (
                  <Row icon={Grid2X2Plus} action={() => modal('apps', bot.id)}>
                    {uiText("Connect apps")}
                  </Row>
                ) : connections === 'hq' ? (<>
                  <Row icon={Grid2X2Plus} action={() => modal('apps', bot.id)}>
                    {uiText("Connect apps")}
                  </Row>
                  <Row icon={Settings2} detail={uiText('What runs your Bots')} action={() => openAgent('model', undefined, bot.id)}>
                    {uiText('Models & keys')}
                  </Row>
                </>) : (
                  <Row icon={Settings2} detail={host?.gatewayName} action={() => openNative('gateway')}>
                    OpenClaw gateway
                  </Row>
                )}
                {actions.providers && (
                  <Row
                    icon={Brain}
                    detail={uiText("Gateway defaults and provider access")}
                    action={() => openAgent('system', 'providers', bot.id)}
                  >
                    Model providers
                  </Row>
                )}
                {actions.channels && (
                  <Row icon={Grid2X2Plus} action={() => openAgent('system', 'channelManager', bot.id)}>
                    {uiText("Channels")}
                  </Row>
                )}
                {actions.mcp && (
                  <Row icon={Boxes} action={() => openAgent('system', 'mcp', bot.id)}>
                    {uiText("MCP servers")}
                  </Row>
                )}
                {profile && <ServerAccess servers={profile.mcp_servers ?? []} />}
                {!profile && result?.loading && <Feedback {...result} />}
                {permissionsRow}
              </Section>
            </>
          )}
          {view !== 'Instructions' && result?.error && <Feedback {...result} />}
        </>
      )}
    </InfoLayout>
  )
}

// Keep the revision guard and draft alive across every tab. Connections that
// only expose files must never create a Hermes draft or save redacted text.
function ProfileEditor({ bot }: { bot: Bot }) {
  const [revision, refresh] = useState(0)
  useEffect(
    () =>
      useHQ.subscribe((state, last) => {
        if (!state.modal && last.modal && ['skills', 'agent', 'apps'].includes(last.modal))
          refresh((n) => n + 1)
      }),
    [],
  )
  const editor = useBotInstructions(bot.id, revision)
  const [confirmClose, ask] = useState<(discard: boolean) => void>()
  const dirty = !!editor.draft
  const busy = editor.busy
  useLayoutEffect(() => {
    if (!dirty) return
    set({
      guardBotInfoClose: () => {
        if (busy) return Promise.resolve(false)
        set({ modal: undefined, sidebarOpen: false })
        return new Promise<boolean>((resolve) => ask(() => resolve))
      },
    })
    return () => set({ guardBotInfoClose: undefined })
  }, [dirty, busy])
  function decide(discard: boolean) {
    if (discard) {
      editor.discard()
      // The requested action can itself open another Bot before this component unmounts.
      set({ guardBotInfoClose: undefined })
    }
    confirmClose?.(discard)
    ask(undefined)
  }
  return (
    <>
      <BotPanels bot={bot} editor={editor} />
      {confirmClose && (
        <Dialog
          header
          label={'Discard changes to ' + bot.name + '?'}
          onClose={() => decide(false)}
          footer={
            <>
              <button className="secondary" data-focus onClick={() => decide(false)}>
                {uiText("Keep editing")}
              </button>
              <button className="primary" onClick={() => decide(true)}>
                {uiText("Discard changes")}
              </button>
            </>
          }
        >
          <div className="dialog-body">{uiText("Your unsaved instructions will be lost.")}</div>
        </Dialog>
      )}
    </>
  )
}
