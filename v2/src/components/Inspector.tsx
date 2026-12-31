import { macOrWindows } from '../shared/computer'
import { uiText } from '../shared/localization'
import { suggestsBetterVoice, usualVoice } from '../shared/localVoices'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Bookmark,
  ChevronDown,
  File,
  FileImage,
  FolderGit2,
  FolderOpen,
  Grid2X2Plus,
  Link2,
  Maximize2,
  Monitor,
  Play,
  RefreshCw,
  Search,
  Server,
  Settings,
  SquarePen,
  Users,
  Volume2,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  chooseInfo,
  earlier,
  editBot,
  get,
  libraryKey,
  modal,
  newChat,
  openAgent,
  pref,
  selectBot,
  set,
  showFile,
  toast,
  useHQ, openOutside } from '../store'
import { openWork } from '../rail'
import { ClawRoomRow, useClawRoom } from './ClawRoom'
import type { ClawSection } from '../shared/clawSections'
import { workRoute } from '../shared/gatewayActions'
import { canOpenAgent, isHQ, isOpenClaw, isRemote } from '../shared/availability'
import { BrowserProfileRow } from './BrowserProfileRow'
import {DisplayHistory} from './DisplayHistory'
import { CloudScreen } from './CloudScreen'
import {SavedProgress} from './WorkShelf'
import { libraryItems } from './utilityIndex'
import { useUtilityIndex } from './useUtilityIndex'
import { short } from '../shared/messages'
import type { Bot, Message, Thread } from '../shared/types'
import { voiceProfile, speak } from '../voice'
import { gatewayVoiceEnabled } from '../shared/voicePreferences'
import { Button, Feedback, Row, Section, Select, Spinner, useResource } from './ui'
import { GroupFace } from './Sidebar'
import { navigationIcons } from './NavigationIcon'
import { Face, faceSize } from './Face'
import { formatBytes } from './Message'
import { OtherSessions } from './OtherSessions'
import {Helpers} from './Helpers'
import { BotVoiceRow } from './LiveVoicePicker'
import { ToolCalls } from './ToolCalls'

export function Editable({
  bot,
  field = 'name',
  children,
  placeholder,
}: {
  bot: Bot
  field?: 'name' | 'description'
  children?: ReactNode
  placeholder?: string
}) {
  const [editing, edit] = useState(false)
  const sharedName = useHQ(s=>isOpenClaw(s.host) && field === 'name')
  const hq = useHQ(s=>isHQ(s.host))
  const readOnly = useHQ(s=>isOpenClaw(s.host)
    ? sharedName && (!!s.host?.readOnly || !s.host?.clawCatalogs?.identity)
    : !!s.host?.readOnly)
  const [text, type] = useState(bot[field])
  const [busy, saving] = useState(false)
  async function commit() {
    if (!editing || busy) return
    edit(false)
    if (text.trim() === bot[field] || (field === 'name' && !text.trim())) return
    saving(true)
    try {
      await editBot(bot.id, { [field]: text.trim() })
    } catch (e) {
      toast(e)
    } finally {
      saving(false)
    }
  }
  const label = uiText(bot.members ? 'Rename group' : sharedName && !hq ? 'Rename Bot on OpenClaw' : field === 'name' ? 'Rename Bot' : 'Change description')
  if (!editing || readOnly)
    return (
      <button
        className={'editable ' + field}
        aria-label={(bot[field] || placeholder || '') + ', ' + label}
        title={label}
        disabled={busy || readOnly}
        onClick={() => {
          type(bot[field])
          edit(true)
        }}
      >
        {busy ? <Spinner /> : (children ?? (bot[field] || placeholder))}
      </button>
    )
  return (
    <input
      ref={(el) => {
        if (el && !document.activeElement?.isSameNode(el)) {
          el.focus()
          el.select()
        }
      }}
      className={'editable ' + field}
      value={text}
      aria-label={label}
      maxLength={field === 'name' ? 80 : 1000}
      onChange={(e) => type(e.target.value)}
      placeholder={placeholder}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          edit(false)
        }
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
      }}
    />
  )
}
export function useVoices() {
  const [voices, fill] = useState<SpeechSynthesisVoice[]>([])
  useEffect(() => {
    if (!window.speechSynthesis) return
    const load = () => fill(speechSynthesis.getVoices().filter((v) => v.localService))
    load()
    speechSynthesis.addEventListener('voiceschanged', load)
    return () => speechSynthesis.removeEventListener('voiceschanged', load)
  }, [])
  return voices
}
/** `hint` says where macOS keeps better voices, while only its plain ones are installed. */
export function VoiceSelector({ profile, hint }: { profile: string; hint?: boolean }) {
  const voices = useVoices()
  const prefs = useHQ((s) => s.prefs)
  const gatewaySpeech = useHQ((s) => !isOpenClaw(s.host) && !s.host?.readOnly && gatewayVoiceEnabled(s.prefs))
  const mac = useHQ((s) => s.host?.platform === 'darwin')
  const [expanded, expand] = useState(false)
  const setting = voiceProfile(profile)
  const current = voices.find((v) => v.voiceURI === setting.voice) || usualVoice(voices, navigator.languages)
  const save = (changes: Partial<typeof setting>) =>
    pref({ voices: { ...prefs.voices, [profile]: { ...setting, ...changes } } })
  return (
    <>
      <Row
        right={
          <button
            className="select"
            title={uiText("Voice and speed")}
            aria-description={uiText("Voice and speed")}
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            <span className="ellipsis">{gatewaySpeech?uiText("Gateway"):current?.name || uiText("System")}</span>
            <small>{setting.speed.toFixed(1)}x</small>
            <ChevronDown size={13} />
          </button>
        }
      >
        {uiText("Voice")}
      </Row>
      {hint && mac && suggestsBetterVoice(voices, navigator.languages) && (
        <p className="settings-note">{uiText("For a more natural voice, choose or download one in System Settings › Accessibility › Spoken Content › System Voice.")}</p>
      )}
      {expanded && (
        <>
          {!gatewaySpeech&&<Row
            right={
              <Select
                label={uiText("Speaking voice")}
                value={setting.voice}
                change={(voice) => save({ voice })}
                options={[
                  ['', uiText("System")],
                  ...voices.map((v): [string, string] => [v.voiceURI, v.name + ' · ' + v.lang]),
                ]}
              />
            }
          >
            {uiText("Voice")}
          </Row>}
          <Row
            right={
              <Select
                label={uiText("Speaking speed")}
                value={String(setting.speed)}
                change={(value) => save({ speed: Number(value) })}
                options={[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => [String(v), v + '×'])}
              />
            }
          >
            {uiText("Speed")}
          </Row>
          <Row
            icon={Volume2}
            action={() => void speak('Hi, this is how I sound.', profile).catch(toast)}
            right={<Play size={13} />}
          >
            {uiText("Preview voice")}
          </Row>
        </>
      )}
    </>
  )
}
export function Computer({ bot, full = false }: { bot: Bot; full?: boolean }) {
  const profile = bot.id
  const local = useHQ((s) => !!s.host && !isRemote(s.host))
  const resource = useResource(async () => {
    const status = await window.hq.rpc(profile, 'display.status', {})
    const thumbnail =
      status.running && !!status.display?.startsWith(':') && status.lease?.holder !== 'human'
        ? (await window.hq.rpc(profile, 'display.thumbnail', {}).catch(() => null))?.data_url
        : null
    return { status, thumbnail }
  }, [profile])
  const [busy, setBusy] = useState(false)
  const [confirm, request] = useState(false)
  const { status, thumbnail } = resource.value || {}
  // Hermes Cloud includes Screen on its larger agents. There is nothing to install on a smaller one.
  const small = useHQ((s) => !!s.host?.cloudAgent) && status?.installed === false
  const onMac = status?.display === 'This Mac'
  const label = status?.running
    ? onMac
      ? local
        ? 'This Mac'
        : 'Gateway Mac'
      : status.lease?.holder === 'human'
        ? 'In use'
        : 'Awake'
    : status?.supported === false
      ? 'Unavailable'
      : status?.installed === false
        ? small ? 'Screen Isn’t Included' : 'Setup required'
        : resource.error
          ? 'Offline'
          : resource.loading
            ? 'Checking…'
            : 'Asleep'
  async function change() {
    if (!status) return
    if (status.running && !confirm) {
      request(true)
      return
    }
    setBusy(true)
    try {
      if (status.running) await window.hq.rpc(profile, 'display.stop', {})
      else await window.hq.rpc(profile, 'display.start', {})
      request(false)
      resource.reload()
    } catch (e) {
      toast(e)
    } finally {
      setBusy(false)
    }
  }
  const preview = thumbnail ? (
    <img alt={uiText("Computer preview")} src={thumbnail} />
  ) : (
    <div className="sleep-face">
      <Face still bot={bot} size={full ? 84 : 25} />
      {!status?.running && (
        <span>
          z<sup>z</sup>
        </span>
      )}
    </div>
  )
  if (!full)
    return (
      <button className="computer-card" onClick={() => modal('computer', profile)}>
        <span>
          {uiText("Bot’s computer")}<small>{uiText(label)}</small>
        </span>
        <span className="computer-thumbnail">{preview}</span>
      </button>
    )
  return (
    <div className="computer-details">
      <div className="computer-screen">
        {preview}
        {status?.running && (
          <button className="pill view-screen" onClick={() => modal('screen', profile)}>
            <Maximize2 size={15} />
            {uiText("View screen")}
          </button>
        )}
      </div>
      {small && <div className="cloud-screen"><CloudScreen name={bot.name} /></div>}
      <DisplayHistory key={bot.id} bot={bot} managed={small} setup={!small && !!(resource.error||status?.supported===false||status?.installed===false)} command={status?.install_command}/>
      <Feedback {...resource} />
      {status && (
        <Section
          title={bot.name + '’s computer'}
          action={
            <Button icon={RefreshCw} data-page-refresh label={uiText("Refresh computer")} size={15} plain onClick={resource.reload} />
          }
        >
          <Row
            icon={Monitor}
            detail={
              status.running
                ? onMac
                  ? local
                    ? uiText("Opens a live view of this Mac. You can take control separately.")
                    : uiText("Opens a live view of the gateway Mac. You can take control separately.")
                  : [status.geometry?.replace(/^(\d+)x(\d+)$/, '$1×$2'), status.browser]
                      .filter(Boolean)
                      .join(' · ')
                : status.blocker || undefined
            }
            right={
              !onMac && status.supported && status.installed && status.lease?.holder !== 'human' ? (
                <button className="secondary" disabled={busy} onClick={() => void change()}>
                  {busy ? <Spinner /> : status.running ? confirm ? uiText("Confirm stop") : uiText("Stop") : uiText("Wake up")}
                </button>
              ) : null
            }
          >
            {label}
          </Row>
          {confirm && (
            <Row
              right={
                <button className="link" onClick={() => request(false)}>
                  {uiText("Cancel")}
                </button>
              }
            >
              {uiText("Stopping the display can interrupt active work.")}
            </Row>
          )}
          {!status.installed && !small && status.install_command && (
            <Row detail={<code>{status.install_command}</code>}>{uiText("Set up in Terminal")}</Row>
          )}
        </Section>
      )}
    </div>
  )
}
const clawBotPlaces: [ClawSection, string, LucideIcon][] = [
  ['agentFiles', 'Agent files', BookOpen],
  ['skillManager', 'Skills', navigationIcons.skills],
  ['memorySettings', 'Memory', navigationIcons.memory],
  ['channelManager', 'Channels', Grid2X2Plus],
]
const clawComputerPlaces: typeof clawBotPlaces = [
  ['liveWorkspace', 'Browser, terminal and desktop', Monitor],
  ['systems', 'Computers', Server],
]
function Activity({ bot, t }: { bot: Bot; t: Thread }) {
  const remote = useHQ((s) => isRemote(s.host))
  const claw = useHQ(s=>s.host?.engine==='openclaw')
  const hasJobs = useHQ((s) => !!workRoute(s.host, 'jobs'))
  const canGroup=useHQ(s=>s.status==='online'&&!s.host?.readOnly)
  const groups=useHQ(s=>s.bots).filter(b=>b.members?.includes(bot.id)&&!b.hidden)
  const host = useHQ(s=>s.host)
  const ownHQ = isHQ(host)
  // OpenClaw keeps these on the gateway. A connection lists only what it may open.
  const places = (list: typeof clawBotPlaces) => !claw ? [] : list
    .filter(([section]) => canOpenAgent(host, 'system', section))
    .map(([section, name, icon]) => <Row key={section} icon={icon} action={() => openAgent('system', section, bot.id)}>{uiText(name)}</Row>)
  const computer = places(clawComputerPlaces)
  const session = claw && t.sid?.startsWith('agent:' + bot.id + ':') ? 'sessionWorkspace/' + t.sid : undefined
  const workspace = session && canOpenAgent(host, 'system', session) ? session : undefined
  const room = useClawRoom(bot.id, t, claw)
  const { recent, tools, files } = useMemo(() => {
    const recent: Message[] = []
    let tools = false
    let files = false
    if (!bot.members)
      for (let i = t.rows.length - 1; i >= 0; i--) {
        const row = t.rows[i]
        if (row.files?.length) files = true
        if (row.role === 'tool') {
          tools = true
          if (row.pending && recent.length < 4) recent.unshift(row)
        }
        if (files && tools && (!t.running || recent.length === 4)) break
      }
    return { recent, tools, files }
  }, [t.rows, t.running, bot.members])
  if (bot.members)
    return (
      <Section
        title={uiText("Group members")}
        action={bot.localRoom ? <button onClick={() => modal('members', bot.id)}>{uiText("Edit")}</button> : undefined}
      >
        {bot.members.map((id) => (
          <Member key={id} id={id} room={bot} />
        ))}
      </Section>
    )
  return (
    <>
      {t.running && (
        <Section title={uiText("In progress")}>
          {recent.length && !(ownHQ && t.prompts.length) ? (
            recent.map((m) => (
              <Row key={m.id} right={<Spinner size={14} />}>
                {m.text}
              </Row>
            ))
          ) : (
            <Row right={<Spinner size={14} />}>
              {t.prompts.length ? uiText("Waiting for your reply") : t.activity || uiText("Thinking…")}
            </Row>
          )}
        </Section>
      )}
      <SavedProgress t={t}/>
      {(!!t.helpers?.length||files||tools||workspace||room.value)&&<Section title={uiText("In this chat")}>
        {tools&&<Row icon={navigationIcons.workspace} action={()=>chooseInfo('tools')}>{uiText("Steps")}</Row>}
        {files&&<Row icon={navigationIcons.files} action={()=>chooseInfo('library')}>{uiText("Files")}</Row>}
        {!!t.helpers?.length&&<Row icon={navigationIcons.activity} action={()=>chooseInfo('helpers')}>{uiText("Helpers")}</Row>}
        {workspace&&<Row icon={FolderGit2} detail={uiText("Its files, changes and history")} action={()=>openAgent('system',workspace,bot.id)}>{uiText("Session workspace")}</Row>}
        {room.value&&<ClawRoomRow room={room.value} bot={bot} t={t} reload={room.reload}/>}
      </Section>}
      <Section title={uiText("Bot")}>
        {hasJobs && (
          <Row icon={navigationIcons.jobs} action={() => openWork('jobs', bot.id)}>
            {uiText("Jobs")}
          </Row>
        )}
        <Row icon={navigationIcons.history} action={() => modal('sessions', bot.id)}>
          {uiText("Chat history")}
        </Row>
        {places(clawBotPlaces)}
      </Section>
      {computer.length>0&&<Section title={uiText("Computer")}>{computer}</Section>}
      {(groups.length>0||!claw)&&<Section title={uiText("Group chats")}>{groups.map(room=>
        <Row key={room.id} action={()=>modal('roomInfo',room.id)}><span className="member"><GroupFace bot={room} size={28}/>{room.name}</span></Row>)}
        {!claw&&<Row icon={Users} action={canGroup?()=>modal('addToGroup',bot.id):undefined}>{uiText("Add to Group Chat…")}</Row>}</Section>}
      {!claw && <Section title={uiText("Computer")}><Computer bot={bot} /><BrowserProfileRow key={bot.id} profile={bot.id}/></Section>}
      <Section title={remote ? uiText("Read aloud") : uiText("Voice chat")}>
        <VoiceSelector profile={bot.id} />
        <BotVoiceRow bot={bot} />
      </Section>
    </>
  )
}
function Member({ id, room }: { id: string; room: Bot }) {
  const bot = useHQ((s) => s.bots.find((b) => b.id === id && !b.members))
  const name = id.startsWith('linked:') ? room.linkedMembers?.[id] : undefined
  const alias = room.handles?.[id]
  if (name) return <Row>{name}{alias && ' (@' + alias + ')'}</Row>
  return bot ? (
    <Row action={() => void selectBot(id)}>
      <span className="member">
        <Face bot={bot} size={28} />
        {bot.name}
      </span>
    </Row>
  ) : (
    <Row>@{alias || id} · Unavailable</Row>
  )
}
export function Library({ t, expanded = false }: { t: Thread; expanded?: boolean }) {
  const [query, type] = useState('')
  const [busy, loading] = useState(false)
  const claw = useHQ((s) => isOpenClaw(s.host))
  const favorites = useHQ((s) => s.prefs.favorites[libraryKey(s)])
  const room = t.profile.startsWith('room:') ? t.profile : undefined
  const pages = useMemo(() => [t.rows], [t.rows])
  const { hits, loading: indexing } = useUtilityIndex(claw || room ? 'links' : 'library', pages)
  const catalog = useMemo(() => libraryItems(hits[0], room), [hits, room])
  const q = query.trim().toLocaleLowerCase()
  const { files, links, saved } = useMemo(() => {
    const filter = (text: string) => text.toLocaleLowerCase().includes(q)
    return {
      files: q ? catalog.files.filter((f) => filter(f.name)) : catalog.files,
      links: q ? catalog.links.filter(([url]) => filter(url)) : catalog.links,
      saved: (q ? favorites?.filter((m) => filter(m.text)) : favorites) ?? [],
    }
  }, [catalog, q, favorites])
  const resources = useMemo(
    () => (
      <>
        {files.length > 0 && (
          <Section title={uiText("Files")}>
            {files.map((f) => (
              <Row
                key={f.id}
                icon={f.mime.startsWith('image/') ? FileImage : File}
                detail={
                  f.cached || f.missing
                    ? uiText("Preview unavailable")
                    : f.bytes > 0
                      ? formatBytes(f.bytes)
                      : undefined
                }
                action={f.cached || f.missing ? undefined : () => showFile(f)}
              >
                {f.name}
              </Row>
            ))}
          </Section>
        )}
        {links.length > 0 && (
          <Section title={uiText("Links")}>
            {links.map(([url, host]) => (
              <Row
                key={url}
                icon={Link2}
                right={<ArrowUpRight size={14} />}
                detail={<span className="ellipsis">{url}</span>}
                action={() => openOutside(url)}
              >
                {host}
              </Row>
            ))}
          </Section>
        )}
      </>
    ),
    [files, links],
  )
  const more = async () => {
    loading(true)
    try {
      await earlier(get().key)
    } catch (e) {
      toast(e)
    } finally {
      loading(false)
    }
  }
  function jump(m: Message) {
    if (t.rows.some((r) => r.id === m.id)) {
      set({ modal: undefined, focusMessage: m.id, find: false, floatInfo: false })
    } else {
      const text = m.text || m.files?.map((f) => f.name).join('\n') || 'Preview unavailable'
      showFile({ id: m.id, name: 'Saved message', bytes: text.length, mime: 'text/plain', url: text })
    }
  }
  return (
    <div className="library">
      <div className="library-search">
        <label className="search-field">
          <Search size={16} />
          <input
            type="search"
            aria-label={uiText("Search library")}
            placeholder={uiText("Search")}
            value={query}
            onChange={(e) => type(e.target.value)}
          />
          {query && <Button label={uiText("Clear search")} icon={X} plain size={15} onClick={() => type('')} />}
        </label>
        {!expanded && (
          <Button label={uiText("Expand library")} icon={Maximize2} size={16} plain onClick={() => modal('library')} />
        )}
      </div>
      {saved.length > 0 && (
        <Section title={uiText("Saved messages")}>
          {saved.map((m) => (
            <Row key={m.id} icon={Bookmark} action={() => jump(m)}>
              {short(m.text, 105) || uiText("Attachment")}
            </Row>
          ))}
        </Section>
      )}
      {resources}
      {indexing && <div role="status" className="progress"><Spinner /> Checking messages…</div>}
      {!indexing && !saved.length && !files.length && !links.length && (
        <div className="library-empty">
          <FolderOpen size={28} />
          <h3>{query ? uiText("No results") : uiText("Your library")}</h3>
          <p>
            {query
              ? uiText("Try a different search.")
              : uiText("Files, links and saved messages from this chat appear here.")}
          </p>
        </div>
      )}
      {t.next && (
        <button className="earlier" disabled={busy} onClick={() => void more()}>
          {busy ? <Spinner /> : uiText("Load earlier messages")}
        </button>
      )}
    </div>
  )
}
const sharedTabs = [
  ['activity', 'Activity'],
  ['library', 'Library'],
] as const
const botTabs = [...sharedTabs, ['tools', 'Tool calls'], ['sessions', 'Sessions']] as const

export const Inspector = memo(function Inspector({ bot, t, close }: { bot: Bot; t: Thread; close: () => void }) {
  const info = useHQ((s) => s.info)
  const chatKey = useHQ((s) => s.key)
  const docks = useHQ((s) => macOrWindows(s.host?.platform))
  const sessionsVisit = useHQ((s) => s.sessionsVisit)
  const recording = useHQ((s) => !!s.recording)
  const readOnly = useHQ((s) => s.host?.readOnly)
  const scroll = useRef<HTMLDivElement>(null)
  const tabs = bot.members ? sharedTabs : botTabs
  const active = tabs.find(([id]) => id === info)?.[0] ?? 'activity'
  const sessions = docks && active === 'sessions'
  const identity = (
    <div className="info-identity">
      {bot.members ? (
        <GroupFace bot={bot} size={faceSize.header} />
      ) : (
        <button aria-label={uiText("Edit Bot")} onClick={() => modal('edit')}>
          <Face bot={bot} size={faceSize.header} working={t.running} />
        </button>
      )}
      <div className="info-title">
        <Editable bot={bot} />
        {t.title && t.title !== bot.name && <small className="ellipsis">{t.title}</small>}
      </div>
    </div>
  )
  // Keep the docked page and scroll position while the adjacent chat changes.
  const scrollKey = sessions ? sessionsVisit : chatKey
  const panels = {
    activity: info==='helpers'&&!bot.members?<div className="inspector-helpers">
      <Row action={()=>chooseInfo('activity')}>{uiText("Back to activity")}</Row>
      {t.sid&&t.helpers?.length?<Helpers key={chatKey} threadKey={chatKey} t={t} sid={t.sid}/>:<p>{uiText("No helpers in this chat.")}</p>}
    </div>:<Activity bot={bot} t={t} />,
    library: <Library key={chatKey} t={t} />,
    tools: <ToolCalls key={chatKey} t={t} />,
    sessions: <OtherSessions key={scrollKey} bot={bot} t={t} />,
  }
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [active, scrollKey])
  return (
    <aside className={sessions ? 'inspector sessions-inspector' : 'inspector'} aria-label={uiText("Conversation details")}>
      <header className="info-header window-drag">
        {identity}
        {!bot.members ? (
          <Button
            icon={Settings}
            plain
            label={uiText("Manage Bot")}
            onClick={() => {
              closeOverlay()
              set({ manage: true })
            }}
          />
        ) : (
          <Button icon={Settings} label={uiText("Group info")} onClick={()=>modal('roomInfo',bot.id)}/>
        )}
        {sessions && !readOnly && (
          <Button plain label={uiText("New chat")} icon={SquarePen} disabled={recording} onClick={newChat} />
        )}
        <Button plain icon={X} label={uiText("Close details")} onClick={close} />
      </header>
      <div className="segment-strip info-tabs" role="tablist" aria-label={uiText("Conversation information")}>
        {tabs.map(([id, label], index) => (
          <button
            key={id}
            id={'info-tab-' + id}
            role="tab"
            aria-selected={active === id}
            aria-controls={'info-panel-' + id}
            tabIndex={active === id ? 0 : -1}
            onClick={() => chooseInfo(id)}
            onKeyDown={(e) => {
              const count = tabs.length
              const positions: Record<string, number> = {
                ArrowLeft: (index + count - 1) % count,
                ArrowRight: (index + 1) % count,
                Home: 0,
                End: count - 1,
              }
              const next = tabs[positions[e.key]]
              if (!next) return
              e.preventDefault()
              chooseInfo(next[0])
              document.getElementById('info-tab-' + next[0])?.focus()
            }}
          >
            {uiText(label)}
          </button>
        ))}
      </div>
      <div className="info-scroll" ref={scroll}>
        {tabs.map(([id]) => (
          <div
            key={id}
            role="tabpanel"
            id={'info-panel-' + id}
            aria-labelledby={'info-tab-' + id}
            hidden={active !== id}
          >
            {active === id && panels[id]}
          </div>
        ))}
      </div>
    </aside>
  )
})
function closeOverlay() {
  set({ floatInfo: false })
}
