import { macOrWindows } from '../shared/computer'
import { uiText } from '../shared/localization'
import {inspectListedChat,type SessionRow} from '../sessionActions'
import {shareText} from '../store'
import { dictationShortcut } from '../shared/dictationShortcut'
import { sameListedChat,transcript,transcriptFilename,wholeChat,transcriptFormats, defaultTranscript, type TranscriptFormat } from '../shared/transcript'
import { useEffect, useRef, useState } from 'react'
import { squareAvatar } from '../avatar'
import { Copy, Download, FileText, Image as Photo, Share as ShareIcon } from 'lucide-react'
import type { Bot } from '../shared/types'
import { canOpenAgent, isHQ, isOpenClaw } from '../shared/availability'
import {
  exportChat,
  get,
  modal,
  pref,
  toast,
  useHQ,
} from '../store'
import { Dialog, Row, Section, Select, Spinner, Toggle, copy } from './ui'
import { UserFace } from './Face'
import { GroupFace } from './Sidebar'

export function Share({ bot, row, close }: { bot: Bot; row?:SessionRow; close?:()=>void }) {
  const active = useHQ((s) => s.active)
  const [busy, wait] = useState(false)
  const nativeShare=useHQ(s=>s.host?.platform==='darwin'||typeof navigator.share==='function')
  const request=useHQ(s=>s.shareRequest?.key===s.key ? s.shareRequest : undefined)
  const [options,change]=useState(row?defaultTranscript:request?.options??defaultTranscript)
  const open=useRef(true)
  useEffect(()=>{ open.current=true; return ()=>{open.current=false} },[])
  const saved=async(target:SessionRow,share:boolean)=>{
    const chat=await inspectListedChat(bot.id,target)
    const rows=await wholeChat(chat,cursor=>window.hq.call('history',{profile:bot.id,sid:chat.sid,cursor}),()=>open.current)
    const end=await inspectListedChat(bot.id,target)
    if(!open.current)return
    if(!sameListedChat(chat,end,isOpenClaw(get().host)))
      throw Error('The chat changed. Review it again before sharing.')
    const content=transcript(rows,bot.name,options,share)
    if(share)return shareText(content)
    const name=transcriptFilename(options.redact?'Conversation':bot.name+' conversation',options.format)
    if(await window.hq.call('export',{name,content}))toast(uiText("Conversation exported"))
  }
  const send=(share:boolean)=>{
    wait(true)
    void (row?saved(row,share):exportChat(options,share,()=>open.current)).catch(toast).finally(()=>wait(false))
  }
  const exportProfile = async () => {
    const { name, shape, color, description } = bot
    wait(true)
    try {
      const content = JSON.stringify(
        { format: 'hq-bot-identity', version: 1, name, shape, color, description },
        null,
        2,
      )
      if (await window.hq.call('export', { name: name + '.json', content })) toast(uiText("Bot card exported"))
    } catch (e) {
      toast(e)
    } finally {
      wait(false)
    }
  }
  return (
    <Dialog label={uiText("Share")} onClose={close} header className="share-dialog">
      <div className="dialog-body">
        <div className="share-head">
          <GroupFace bot={bot} size={64} />
          <h2>{bot.name}</h2>
          <p>{uiText("Choose what to share or save on this device.")}</p>
        </div>
        {!row&&!bot.members && (
          <Section title={uiText("Bot card")}>
            <Row icon={Copy} action={() => void copy('@' + bot.id)}>
              {uiText("Copy bot handle")}
            </Row>
            <Row
              icon={Download}
              action={busy ? undefined : () => void exportProfile()}
              detail={uiText("Name, description and avatar style only")}
            >
              {uiText("Export Bot card")}
            </Row>
          </Section>
        )}
        {(row||bot.id === active) && (
          <Section title={row?row.title||uiText("Saved chat"):uiText("Current chat")}>
            <Row right={<Select label={uiText("File format")} value={options.format}
              options={Object.entries(transcriptFormats)}
              change={value=>change({...options,format:value as TranscriptFormat})}/>}>{uiText("File format")}</Row>
            <Row detail={uiText("Hide likely keys, email addresses, phone numbers and filenames. Review the result before sharing.")}
              right={<Toggle label={uiText("Redact sensitive details")} disabled={busy} on={options.redact}
                change={redact=>change({...options,redact})}/>}>{uiText("Redact sensitive details")}</Row>
            <Row icon={FileText} detail={'Save all messages as '+transcriptFormats[options.format]}
              action={busy?undefined:()=>send(false)} right={busy?<Spinner/>:undefined}>{uiText("Export conversation")}</Row>
            <Row icon={nativeShare?ShareIcon:Copy} detail={uiText("Readable text and attachment names only")}
              action={busy?undefined:()=>send(true)}>{nativeShare?uiText("Share conversation…"):uiText("Copy conversation")}</Row>
          </Section>
        )}
      </div>
    </Dialog>
  )
}

export function Profile() {
  const hostName = useHQ((s) => s.host?.name)
  const [name, type] = useState(() => get().prefs.displayName || hostName || '')
  const [avatar, choose] = useState(() => get().prefs.avatar)
  const input = useRef<HTMLInputElement>(null)
  async function pick(file?: globalThis.File) {
    if (!file || !file.type.startsWith('image/')) return
    try {
      choose(await squareAvatar(file, 192))
    } catch (e) {
      toast(e)
    }
  }
  const finish = () => {
    pref({ displayName: name.trim(), avatar })
    modal()
  }
  return (
    <Dialog
      label={uiText("Profile")}
      header
      className="profile-editor"
      footer={
        <>
          <button className="secondary" onClick={() => modal()}>
            {uiText("Cancel")}
          </button>
          <button className="primary" onClick={finish}>
            {uiText("Save")}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        <div className="account-image">
          <UserFace size={80} src={avatar} />
          <div>
            <button className="secondary" onClick={() => input.current?.click()}>
              <Photo size={15} />
              {uiText("Change photo")}
            </button>
            {avatar && (
              <button onClick={() => choose('')} className="link">
                {uiText("Remove")}
              </button>
            )}
          </div>
          <input
            type="file"
            hidden
            ref={input}
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
        </div>
        <label htmlFor="account-name" className="field-label">
          {uiText("Display name")}
        </label>
        <input
          id="account-name"
          className="field"
          data-focus
          placeholder={hostName}
          maxLength={64}
          value={name}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) finish()
          }}
        />
        <p className="hint">{uiText("Your name and photo stay in HQ Bot on this Mac.")}</p>
      </div>
    </Dialog>
  )
}
export function Shortcuts() {
  const claw = useHQ((s) => s.host?.engine === 'openclaw')
  const hq = useHQ((s) => isHQ(s.host))
  const mac = useHQ((s) => s.host?.platform === 'darwin')
  const desktop = useHQ((s) => macOrWindows(s.host?.platform))
  const advanced = useHQ((s) => canOpenAgent(s.host, 'settings'))
  const send = useHQ((s) => s.prefs.commandSend)
  const dictationKey=dictationShortcut(useHQ(s=>s.prefs.dictationKey),mac)
  const botChat=useHQ(s=>s.prefs.newChatKey?.mode==='botChat')
  return (
    <Dialog label={uiText("Keyboard shortcuts")} header className="shortcut-dialog">
      <div className="dialog-body">
        {Object.entries({
          Navigate: [
            ['Open Quickly', '⌘ K'],
            ['Search Sessions','⇧ ⌘ F'],
            ['Favorites','⇧ ⌘ K'],
            ['Add to Favorites, on that page','⌘ D'],
            ['Search Favorites, on that page','⌥ ⌘ F'],
            ['First nine Favorites on that page','⌥ ⌘ 1–9'],
            ['Pinned destinations','⌘ 1–9'],
            ...(!claw ? [['New tile, on Tiles','⌥ ⌘ T'],['Show a page of Tiles','⌥ ⌘ 1–9']] : []),
            ['Previous and next chat','⌘ ↑ / ↓'],
            ['Back','⌘ ['],
            ...(desktop ? [['Forward','⌘ ]']] : []),
            ['Show or hide sidebar',mac?'⌃ ⌘ S':'Alt Ctrl S'],
            ['Show or hide list','⇧ ⌘ L'],
            ...(!claw ? [['Tasks sidebar',mac?'⌃ ⌘ L':'Alt Ctrl L']] : []),
            ['Find next','⌘ G'],
            ['Find previous','⇧ ⌘ G'],
            ['Find in chat, lists or a web page', '⌘ F'],
            ['Go to the first message', '⌘ Home'],
            ['Toggle compact sidebar', '⌘ B'],
            ...(desktop ? [['Bigger, smaller or reset text in HQ or Terminal','⌘ + / − / 0']] : []),
            ['Conversation details', '⌘ I'],
            ['Browser', '⌥ ⌘ B'],
            ['Gateways', '⌥ ⌘ G'],
            ['Settings', '⌘ ,'],
            ...(advanced ? [['Advanced Bot settings', '⇧ ⌘ ,']] : []),
            ['Keyboard shortcuts', '⌘ /'],
          ],
          Chats: [
            [botChat?'Open Bot Chat':'New Chat','⌘ N'],
            ['New Chat Here','⌥ ⌘ N'],
            ['New Chat With…','⇧ ⌘ N'],
            ...(!claw || hq ? [['New Bot','⌥ ⇧ ⌘ N']] : []),
            ['Close Chat','⌘ W'],
            ['Close Window','⇧ ⌘ W'],
            ['Archive chat',mac?'⌃ ⌘ A':'Alt Ctrl A'],
            ['Delete chat','⌘ Delete'],
            ['Go to message field','⌘ L'],
            ['Expand message field',mac?'⌃ ⌘ E':'Alt Ctrl E'],
            ...(mac?[['Message actions','⌃ Return']]:[]),
            ['Stop reply or go back','Esc'],
            ['Add files', '⌘ O'],
            ...(!claw&&dictationKey?[['Start or finish dictation',dictationKey.display]]:[]),
            ['Choose model',mac?'⌃ ⌘ M':'Alt Ctrl M'],
            ['Pin or unpin chat','⇧ ⌘ P'],
            ['Mark as read or unread','⇧ ⌘ U'],
            ...(!claw ? [['Record voice memo','⇧ ⌘ R'],['Talk','⇧ ⌘ T'],['Mute Talk','⇧ ⌘ M'],['End Talk','⇧ ⌘ E']] : []),
            ['Send message', send ? '⌘ Return' : 'Return'],
            ['New line', '⇧ Return'],
            ['Export conversation', '⇧ ⌘ E'],
          ],
          Window: [
            ['Previous and next tab','⇧ ⌘ [ / ]'],
            ...(mac ? [['Cycle tabs', '⌃ Tab / ⌃ ⇧ Tab']] : []),
            ...(!claw ? [['New terminal tab','⌘ T']] : []),
            ['Larger and smaller text','⌘ + / −'],
            ['Actual size','⌘ 0'],
          ],
          [hq ? 'HQ' : claw ? 'OpenClaw' : 'Hermes']: [
            ...(!claw ? [['Connect apps', '⇧ ⌘ A']] : []),
            ['Refresh current page', '⌘ R'],
          ],
        }).map(([section, items]) => (
          <Section title={section} key={section}>
            {items.map(([text, keys]) => (
              <Row
                key={text}
                right={
                  <kbd>
                    {mac ? keys : keys.replace('⌘', 'Ctrl').replace('⇧', 'Shift').replace('⌥', 'Alt').replace('Delete', 'Backspace').replace('Return', 'Enter')}
                  </kbd>
                }
              >
                {uiText(text)}
              </Row>
            ))}
          </Section>
        ))}
      </div>
    </Dialog>
  )
}

export { Routines } from './Jobs'
