import { uiText } from '../shared/localization'
import { WhatsNew } from './WhatsNew'
import { BuildNotes } from './BuildNotes'
import {storedId} from '../shared/identity'
import {reviewStamp} from '../shared/sessionReview'
import {RenameChat} from './RenameChat'
import type { Bot } from '../shared/types'
import { lazy, memo, Suspense, useRef } from 'react'
import { get, modal, stableGatewayScope, useHQ } from '../store'
import { canUseMicrophone, isHQ } from '../shared/availability'
import { HQBotEditor, HQDeleteBot, HQSetup } from './HQSetup'
import { HQSkills } from './HQKnowledge'
import { HQAssistanceDialog } from './HQAssistance'
import {RoomInfo} from './RoomInfo'
import { AddToGroup } from './AddToGroup'
import { Profile, Routines, Share, Shortcuts } from './Details'
import { Computer, Library } from './Inspector'
import { Model } from './Model'
import { LinkedChat } from './LinkedChat'
import { Search } from './Search'
import { Arrival } from './Arrival'
import { TalkIntro } from './VoiceHelp'
import { HQ2Guide } from './HQ2Guide'
import { ReportReply } from './ReportReply'
import {ChatChoice,RemoveChat} from './ChatKeys'
import { ChatFiles } from './ChatFiles'
import { NewHQProject } from './NewHQProject'
import { PinEditor } from './PinEditor'
import { RecoveryView, Snippets } from './Writing'
import { Dialog, Spinner } from './ui'
import { load } from '../lazy'

const GatewayTools = lazy(load.gatewayTools)
export const AgentHub = lazy(load.agentHub)
const BotEditor = lazy(() => load.botEditor().then((m) => ({ default: m.BotEditor })))
const ChangeBotHandle = lazy(() => load.botEditor().then((m) => ({ default: m.ChangeBotHandle })))
const DeleteBot = lazy(() => load.botEditor().then((m) => ({ default: m.DeleteBot })))
const GroupEditor = lazy(() => load.botEditor().then((m) => ({ default: m.GroupEditor })))
const SectionEditor = lazy(() => load.botEditor().then((m) => ({ default: m.SectionEditor })))
const CompareBots = lazy(() => load.compareBots().then((m) => ({ default: m.CompareBots })))
const FileViewer = lazy(() => load.fileViewer().then((m) => ({ default: m.FileViewer })))
const Skills = lazy(() => load.skills().then((m) => ({ default: m.Skills })))
const ConnectApps = lazy(() => load.connectApps().then((m) => ({ default: m.ConnectApps })))
const Screen = lazy(() => load.screen().then((m) => ({ default: m.Screen })))
const WatchBrowser = lazy(() => load.watchBrowser().then((m) => ({ default: m.WatchBrowser })))
const BrowserProfile = lazy(() => load.watchBrowser().then((m) => ({ default: m.BrowserProfile })))
const Voice = lazy(() => load.voice().then((m) => ({ default: m.Voice })))
const VoiceMemo = lazy(() => load.voiceMemo().then((m) => ({ default: m.VoiceMemo })))
const PhoneDialog = lazy(() => load.phoneCall().then((m) => ({ default: m.PhoneDialog })))
const SideChat = lazy(() => load.sideChat().then((m) => ({ default: m.SideChat })))

const promoted = (key?: string) => !!key?.includes('::draft-') && !get().threads[key]
export const Modals = memo(function Modals({ bot }: { bot: Bot }) {
  const view = useHQ((s) => s.modal)
  // Live calls stay mounted above navigation. Resolve the original conversation
  // on every update, never substitute the destination of a later click.
  const call = useHQ(s => s.liveTalkKey)
  const chat = useHQ(s => s.liveTalkKey ?? (s.modal === 'voice' ? s.key : undefined))
  const thread = useHQ(s => chat ? s.threads[chat] : undefined)
  // A new chat changes its key with the first message. The call must not start over.
  const seen = useRef({ chat, identity: chat })
  if (seen.current.chat !== chat)
    seen.current = { chat, identity: call && promoted(seen.current.chat) ? seen.current.identity : chat }
  const owner = useHQ(s => s.bots.find(b => b.id === thread?.profile))
  const allowed = useHQ(s => canUseMicrophone(s.host, s.prefs))
  const voice = (call || view === 'voice') && allowed && thread && !thread.readonly && owner && !owner.members && !owner.hidden
  return <>
    {voice && <Suspense fallback={null}><Voice key={seen.current.identity} bot={owner} t={thread} /></Suspense>}
    {view && !(view === 'voice' && voice) && <ActiveModal view={view} bot={bot} />}
  </>
})

const fileKeys = new WeakMap<object, number>()
let nextFileKey = 0
function fileKey(value: object | undefined) {
  if (!value) return 'none'
  let id = fileKeys.get(value)
  if (id === undefined) fileKeys.set(value, (id = ++nextFileKey))
  return String(id)
}

function ActiveModal({
  view,
  bot,
}: {
  view: NonNullable<ReturnType<typeof useHQ.getState>['modal']>
  bot: Bot
}) {
  const t = useHQ((s) => s.threads[s.key])
  const scope = useHQ((s) => stableGatewayScope(s.host, s.gatewayTabs?.id))
  const viewer = useHQ((s) => s.viewer)
  const preview = useHQ((s) => s.preview)
  const target = useHQ((s) => s.bots.find((b) => b.id === s.target)) || bot
  const main = useHQ((s) => s.bots.find((b) => b.id === 'default'))
  const profile = target.members ? main || target : target
  const recordingAllowed=useHQ(s=>canUseMicrophone(s.host,s.prefs))
  if (!t) return null
  if ((view==='voice'||view==='voiceMemo')&&(!recordingAllowed||t.readonly||(view==='voice'&&bot.members)))
    return (
      <Dialog header label={uiText("Voice input")}>
        <div className="dialog-body">{uiText("Open a writable Bot chat. For a remote gateway, enable gateway transcription in Read aloud settings.")}</div>
      </Dialog>
    )
  const content = (() => {
  switch (view) {
    case 'arrival':
      return <Arrival />
    case 'reportReply':
      return <ReportReply />
    case 'hq2Guide':
      return <HQ2Guide />
    case 'composio':case 'plugin-page.hermes-hq-gbrain':case 'marketplace':case 'spawn-tree':case 'star-map':case 'import-sessions':
      return <GatewayTools key={view+profile.id} tool={view} bot={profile}/>
    case 'newChatWith':case 'newBotChatWith':return <ChatChoice main={view==='newBotChatWith'}/>
    case 'archiveCurrent':case 'deleteCurrent':return <RemoveChat t={t} deleting={view==='deleteCurrent'}/>
    case 'newProject':return <NewHQProject bot={profile}/>
    case 'chatFiles':return <ChatFiles key={profile.id} bot={profile} t={t}/>
    case 'pins':return <PinEditor/>
    case 'snippets':
      return <Snippets />
    case 'recovery':
      return <RecoveryView />
    case 'importHermes':
      return isHQ(get().host) ? <HQSetup create importing cancel={() => modal()} close={() => modal()} /> : null
    case 'new':
      return isHQ(get().host) ? <HQSetup create cancel={() => modal()} close={() => modal()} /> : <BotEditor />
    case 'buildNotes':
      return <BuildNotes />
    case 'whatsNew':
      return <WhatsNew />
    case 'editFace':
      return <BotEditor key={'face-' + profile.id} bot={profile} faceOnly />
    case 'edit':
      return isHQ(get().host) ? <HQBotEditor key={profile.id} bot={profile} /> : <BotEditor key={profile.id} bot={profile} />
    case 'compareBots':
      return <CompareBots key={target.id} owner={target}/>
    case 'duplicateBot':
      return <BotEditor key={'copy-'+profile.id} source={profile}/>
    case 'changeBotHandle':
      return <ChangeBotHandle key={profile.id} bot={profile}/>
    case 'deleteBot':
      return isHQ(get().host) ? <HQDeleteBot key={profile.id} bot={profile} /> : <DeleteBot key={profile.id} bot={profile}/>
    case 'section':
      return <SectionEditor />
    case 'renameGatewayChat':
      return <GatewayRename />
    case 'renameChat':
      return <RenameChat t={t} />
    case 'group':
      return <GroupEditor />
    case 'addToGroup':
      return <AddToGroup key={profile.id} bot={profile} />
    case 'roomInfo':
      return <RoomInfo key={target.id} bot={target}/>
    case 'members':
      return <GroupEditor existing={target} />
    case 'linkedChat':
      return <LinkedChat />
    case 'search':
      return <Search />
    case 'sessions':
      return <Search key={profile.id} profile={profile} />
    case 'share':
      return <Share bot={target} />
    case 'profile':
      return <Profile />
    case 'routines':
      return <Routines bot={profile} />
    case 'shortcuts':
      return <Shortcuts />
    case 'file':
      return <FileViewer key={scope + ':' + fileKey(viewer) + ':' + fileKey(preview)} />
    case 'agent':
      return (
        <Suspense
          fallback={
            <Dialog label={uiText("Settings")} className="agent-dialog settings-dialog">
              <div className="progress">
                <Spinner />
              </div>
            </Dialog>
          }
        >
          <AgentHub key={profile.id} bot={profile} t={t} />
        </Suspense>
      )
    // A saved Built-in Connectors pin opens the same list. HQ picks the method for each app.
    case 'connectors':
    case 'connect-apps':
    case 'apps':
      return <ConnectApps key={profile.id} bot={profile} />
    case 'hqAssistance':
      return isHQ(get().host) && profile.id === get().target && !profile.members
        ? <HQAssistanceDialog key={scope + ':' + profile.id} bot={profile} /> : null
    case 'skills':
      return isHQ(get().host) ? <HQSkills key={profile.id} bot={profile} /> : <Skills key={profile.id} bot={profile} />
    case 'quickThinking':
    case 'model':
      return <Model bot={profile} t={t} />
    case 'sideChat':return <SideChat t={t} key={scope+':'+t.profile+':'+t.sid}/>
    case 'phone':return <PhoneDialog t={t} key={t.profile+':'+t.sid}/>
    case 'voiceMemo':return <VoiceMemo key={t.profile} profile={t.profile}/>
    case 'voice':
      return null
    case 'talkIntro':
      return <TalkIntro name={bot.name} />
    case 'watchBrowser':
      return <WatchBrowser bot={profile} t={t}/>
    case 'browserProfile':
      return <BrowserProfile key={profile.id} bot={profile} />
    case 'screen':
      return <Screen bot={profile} />
    case 'computer':
      return (
        <Dialog header label={uiText("Bot’s computer")} className="computer-dialog">
          <div className="dialog-body">
            <Computer bot={profile} full />
          </div>
        </Dialog>
      )
    case 'library':
      return (
        <Dialog header label={uiText("Library")} className="library-dialog">
          <div className="dialog-body">
            <Library t={t} expanded />
          </div>
        </Dialog>
      )
    default:
      return null
  }
  })()
  return <Suspense fallback={null}>{content}</Suspense>
}

function GatewayRename() {
  const edit = useHQ(s=>s.gatewayRename)
  if (!edit) return null
  const {row,profile} = edit
  const sid = storedId(row)
  return <RenameChat t={{profile,sid,requested:sid,title:row.title}} listed={reviewStamp(row)}/>
}
