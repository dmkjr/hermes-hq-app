import {macOrWindows} from './shared/computer'
import {canReturnToSearch,returnToSearch} from './searchReturn'
import {useEffect,useMemo,useRef,useState} from 'react'
import {flushSync} from 'react-dom'
import {useShallow} from 'zustand/react/shallow'
import {placeNumber,stepTextSize,type DesktopMenu} from './shared/desktop'
import {isDivider,kanbanKey,visibleRail} from './shared/rail'
import {keyFor} from './shared/identity'
import {openNewChat} from './components/ChatKeys'
import {openRail,railItem} from './rail'
import {get,hasUnread,useHQ,command,modal,current,closeBrowser,closeReply,guardBotInfo,requestCloseBotInfo,toggleInfo,interrupt,set,selectBot,navigate,toast,workProfile,pref} from './store'
import {canUseMicrophone,canOpenWork} from './shared/availability'
import {readOnlyMessage} from './shared/readOnly'
import {pageCommand} from './pageCommands'
import {chatMenuAction,chatMenuState,useChatRow,watchChatRow} from './chatMenu'
import {readsAloud} from './shared/voicePreferences'
import {threadMeta} from './threadViews'

function textField(active:Element|null){
 return active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement ||
   active instanceof HTMLSelectElement || (active instanceof HTMLElement&&active.isContentEditable)
}
function typing(){
 const el=document.activeElement
 return textField(el)&&(!(el instanceof HTMLTextAreaElement||el instanceof HTMLInputElement)||!!el.value)
}
function messageField(){
 return document.getElementById(get().reply?'reply-composer':'composer') as HTMLTextAreaElement|null
}
function blocked(){
 const s=get()
 return s.modal||s.gatewayOpen||s.discardWork||document.querySelector('dialog[open],:popover-open,[role="menu"]')
}
function focus(){
 if(blocked())return
 const s=get()
 if(s.workspace||s.manage||s.browserOpen||s.sidebarOpen||s.find||s.floatInfo)return
 const el=messageField()
 if(el&&!el.disabled&&!el.closest('[inert]')){el.focus({preventScroll:true});return el}
}

function back(close:boolean){
 const s=get()
 const previous = !close && document.querySelector<HTMLButtonElement>('[data-tab-back]:enabled')
 const closeTab = close && document.querySelector<HTMLElement>('.window-tab [aria-selected="true"] .window-close')
 const popup=document.querySelector<HTMLElement>(':popover-open')
 if(popup){popup.hidePopover();return}
 const dialog=Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)
 if(dialog){
   const backButton = !close && dialog.querySelector<HTMLButtonElement>('[data-search-back]')
   if(backButton)return backButton.click()
   const restore = !close && canReturnToSearch() && document.querySelectorAll('dialog[open]').length===1
   flushSync(()=>dialog.requestClose())
   if(restore&&!get().modal&&!get().gatewayOpen&&!get().discardWork)returnToSearch()
   return
 }
 if(blocked())return
 if(!close&&canReturnToSearch()){
   if(s.workspace&&!window.dispatchEvent(new Event('hq-back',{cancelable:true})))return
   return returnToSearch()
 }
 if(s.localGuide){set({localGuide:false});return}
 if(s.workspace){
   if(!window.dispatchEvent(new Event('hq-back',{cancelable:true})))return
   if(previous)return previous.click()
   navigate('chat')
 }else if(s.sidebarOpen)set({sidebarOpen:false})
 else if(s.manage)requestCloseBotInfo()
 else if(s.browserOpen)closeBrowser()
 else if(s.reply)closeReply()
 else if(s.floatInfo)toggleInfo()
 else if(s.find)set({find:false})
 else if(s.recording)toast('Finish recording before closing this chat.')
 else if(closeTab)closeTab.click()
 else if(previous)previous.click()
 else if(!s.noChat&&s.key!==keyFor(s.active))void selectBot(s.active)
 else if(close)void window.hq.call('closeWindow',undefined).catch(toast)
}

export function escapeChat(){
 const s=get()
 const field=messageField()
 if(!s.noChat&&!s.workspace&&!s.manage&&!s.sidebarOpen&&!s.find&&!s.browserOpen&&!s.floatInfo){
   const selection=window.getSelection()
   const pane=document.querySelector(s.reply?'.reply-pane':'.chat')
   if(selection&&!selection.isCollapsed&&pane?.contains(selection.anchorNode)&&pane.contains(selection.focusNode)){
     selection.removeAllRanges()
     return true
   }
   if(field?.closest('.composer.expanded')){field.dispatchEvent(new Event('hq-expand'));return true}
   const key=s.reply?.key??s.key
   const t=s.threads[key]
   if(t?.running&&!t.prompts.length&&!s.host?.readOnly){void interrupt(key);return true}
 }
 return false
}
function move(selector:string,selected:string,next:boolean,wrap:boolean){
 const items=Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).filter(i=>!i.disabled)
 const i=items.findIndex(x=>x.matches(selected))
 if(!items.length)return
 let j=i<0?(next?0:items.length-1):i+(next?1:-1)
 if(wrap)j=(j+items.length)%items.length
 const target=items[j]
 if(!target)return
 target.click()
 target.scrollIntoView({block:'nearest',inline:'nearest'})
}
export function desktopAction(action:string){
 const s=get()
 if(['desk.textBigger','desk.textNormal','desk.textSmaller'].includes(action)){
    const step=action==='desk.textBigger'?1:action==='desk.textSmaller'?-1:0
    if(document.activeElement?.closest('.shell-screen:not([hidden])')){
      window.dispatchEvent(new CustomEvent('hq.terminal.text',{detail:step}))
      return
    }
    const style=s.prefs.interfaceStyle
    const scale=stepTextSize(style?.scale,step)
    if(scale!==(style?.scale??'standard'))pref({interfaceStyle:{...style,scale}})
    return
 }
 if(action==='desk.close'||action==='desk.back')return back(action==='desk.close')
 const click=(selector:string)=>document.querySelector<HTMLButtonElement>(selector)?.click()
 if(s.modal==='voice' || (s.liveTalkKey && (action==='desk.talkMute'||action==='desk.talkEnd'))){
   if(action==='desk.talkMute')click('.call-controls [data-mute]')
   if(action==='desk.talkEnd')click('.call-controls :is(.hang-up,[data-end])')
   return
 }
 if(blocked()||!s.bots.length)return
 if(action.startsWith('desk.recent.')||action.startsWith('desk.memo.')){
    const memo=action.startsWith('desk.memo.')
    const profile=action.slice(memo?'desk.memo.'.length:'desk.recent.'.length)
    const bot=s.bots.find(b=>!b.hidden&&b.id===profile&&(!memo||!b.members))
    if(!bot||s.prefs.hideRecentDock)return toast('Choose an available chat first.')
    if(s.recording)return toast('Finish recording before switching chats.')
    if(memo&&s.host?.readOnly)return toast(readOnlyMessage)
    if(memo&&!canUseMicrophone(s.host,s.prefs))return toast('Enable gateway transcription in Read aloud settings first.')
    void selectBot(bot.id).then(()=>{
      const now=get()
      if(memo&&now.key===keyFor(profile)&&!now.modal&&!now.gatewayOpen&&!now.workspace&&!now.manage&&
        !now.recording&&!now.host?.readOnly&&now.status==='online')modal('voiceMemo')
    })
    return
 }
 if(action.startsWith('desk.chat.'))return chatMenuAction(action.slice('desk.chat.'.length))
 if(action.startsWith('desk.go.'))return openRail(action.slice('desk.go.'.length))
 switch(action){
 case 'desk.dictate':return void window.dispatchEvent(new Event('hq-dictate'))
 case 'desk.forward':return click('[data-tab-forward]:enabled')
 case 'desk.new':case 'desk.here':return openNewChat(action==='desk.here')
 case 'desk.with':return s.host?.readOnly?toast(readOnlyMessage):modal('newChatWith')
 case 'desk.pins':return modal('pins')
 case 'desk.sidebar':set({railHidden:!s.railHidden});return
 case 'desk.list':if(s.workspace)navigate('chat');else command('compact');return
 case 'desk.taskSidebar':if(s.workspace?.page==='tasks')set({taskSidebar:!s.taskSidebar});return
 case 'desk.searchChats':{
    if(s.workspace?.page==='sessions'||(!s.workspace&&s.sessionPanel)){
      if(!s.workspace)flushSync(()=>navigate('sessions',workProfile()))
      // The hidden Projects field must not receive the next keystroke.
      flushSync(()=>click('[data-session-list][aria-pressed="false"]'))
      return pageCommand('find',get())
    }
    const profile=workProfile()
    const target=s.bots.find(b=>b.id===profile&&!b.members&&!b.hidden)??s.bots.find(b=>!b.members&&!b.hidden)
    if(!target)return command('search')
    return navigate('sessions',target.id)
 }
 case 'desk.findNext':case 'desk.findPrevious':
    if(pageCommand(action==='desk.findNext'?'next':'previous',s))return
    if(!s.find)return command('find')
    return click(action==='desk.findNext'?'.find-bar [aria-label="Next match"]':'.find-bar [aria-label="Previous match"]')
 case 'desk.nextChat':case 'desk.previousChat':
   if(!s.workspace&&!s.recording&&!typing()){
     const selector=s.sessionPanel
       ? '#session-list .sessions-page > div:not([hidden]) :is(.session-conversation:not([data-archived]), .project-conversation)'
       : '.bot-entry .bot-button:not([data-hidden])'
     move(selector,'[aria-current]',action==='desk.nextChat',false)
   }
   return
 case 'desk.nextTab':case 'desk.previousTab':
   if(s.workspace?.page==='terminal')move('.shell-tabs button','[aria-pressed="true"]',action==='desk.nextTab',true)
   else if(macOrWindows(s.host?.platform)&&!s.recording)move('.window-tabs [role="tab"]','[aria-selected="true"]',action==='desk.nextTab',true)
   else if(!s.workspace&&!s.recording)move('.chat-tabs [data-chat]','[aria-current="true"]',action==='desk.nextTab',true)
   return
 case 'desk.newTab':if(s.workspace?.page==='terminal')click('.shell-head [data-new-shell]');return
 case 'desk.focus':case 'desk.expand':{
    if(action==='desk.focus'&&s.browserOpen&&!s.workspace&&!s.manage){
      const address=document.querySelector<HTMLInputElement>('#browser-address')
      if(address){address.select();return}
    }
    if(s.workspace)navigate('chat')
    if(get().workspace)return
    void guardBotInfo(()=>{
      flushSync(()=>set({manage:false,browserOpen:false,find:false,sidebarOpen:false,floatInfo:false}))
      const field=focus()
      if(action==='desk.expand')field?.dispatchEvent(new Event('hq-expand'))
    })
    return
 }
 case 'desk.actions':{
    if(s.noChat||s.workspace||s.manage||s.browserOpen||s.sidebarOpen)return
    const pane=document.querySelector(s.reply?'.reply-pane':'.chat')
    if(!pane||pane.closest('[inert]'))return
    const row=(node?:Node|null)=>(node instanceof Element?node:node?.parentElement)?.closest<HTMLElement>('.message[data-mid]')
    const selection=window.getSelection()
    const selected=selection&&!selection.isCollapsed?row(selection.anchorNode):undefined
    if(selected&&(selected!==row(selection?.focusNode)||!pane.contains(selected)))return
    const target=selected??row(document.activeElement)
    const selector='.message-actions [data-message-menu]'
    const item=target?target.querySelector<HTMLButtonElement>(selector):Array.from(pane.querySelectorAll<HTMLButtonElement>(selector)).at(-1)
    if(!item||!pane.contains(item)||item.closest('[inert]'))return
    item.closest('.message')?.scrollIntoView({block:'nearest'})
    if(selected&&!selected.contains(document.activeElement))selected.querySelector<HTMLElement>('.bubble')?.focus({preventScroll:true})
    item.click()
    return
 }
 case 'desk.delete':case 'desk.archive':{
    if(s.noChat||s.workspace||s.manage||s.browserOpen||s.reply||s.recording||typing())return
    if(s.host?.readOnly)return toast(readOnlyMessage)
    if(!current()?.requested||!current()?.sid||s.key===keyFor(s.active))return toast('Choose a side chat in Sessions first.')
    return modal(action==='desk.delete'?'deleteCurrent':'archiveCurrent')
 }
 }
}

function handleKey(e:KeyboardEvent){
 const s=get()
 if(s.recordingShortcut || (e.target instanceof Element && e.target.hasAttribute('data-recording-shortcut')))return
 if(!e.isComposing&&!e.defaultPrevented&&!e.altKey&&
    (s.host?.platform==='darwin'?e.metaKey&&!e.ctrlKey:s.host?.platform==='win32'&&e.ctrlKey&&!e.metaKey)&&
    ['+','=','-','0'].includes(e.key)){
   e.preventDefault()
   desktopAction(e.key==='0'?'desk.textNormal':e.key==='-'?'desk.textSmaller':'desk.textBigger')
   return
 }
 if(e.isComposing||e.defaultPrevented||blocked()||s.manage||s.browserOpen||s.find||s.sidebarOpen)return
 if(e.key==='Tab'&&e.ctrlKey&&!e.altKey&&!e.metaKey&&(!s.workspace||macOrWindows(s.host?.platform))){
   e.preventDefault();desktopAction(e.shiftKey?'desk.previousTab':'desk.nextTab');return
 }
 if(s.noChat||s.workspace)return
 // Home alone goes to the top of what is loaded. With the command key it goes on to the first message.
 if(e.key==='Home'&&!e.shiftKey&&!e.altKey&&(s.host?.platform==='darwin'?e.metaKey&&!e.ctrlKey:e.ctrlKey&&!e.metaKey&&!typing())){
    e.preventDefault();window.dispatchEvent(new Event('hq-first-message'));return
 }
 if(e.key==='Enter'&&e.ctrlKey&&!e.shiftKey&&!e.altKey&&!e.metaKey&&s.host?.platform==='darwin'&&
   (!textField(document.activeElement)||document.activeElement===messageField())){
    e.preventDefault();e.stopPropagation();desktopAction('desk.actions');return
 }
 // Keep normal keyboard operation on buttons, links, listboxes, selected text and editors.
 if(e.key.length!==1||e.key===' '||e.ctrlKey||e.metaKey||e.altKey||e.repeat||
     document.activeElement!==document.body||!window.getSelection()?.isCollapsed||s.recording)return
 const field=focus()
 if(!field||field.readOnly)return
 // Focus moved during keydown. Chromium inserts the character into the new target.
}

// AppKit handles the native drag strip. Only fill gaps that deliver DOM
// clicks, such as the empty area alongside the tabs, never a tab or control.
function titleDoubleClick(event:MouseEvent) {
 const element=event.target
 if(get().host?.platform!=='darwin'||event.defaultPrevented||event.button!==0||event.ctrlKey||
    !(element instanceof Element)||!element.closest('.window-drag:not(.splash)')||
    element.closest('button,a,input,select,textarea,summary,[role="button"],[role="tab"],[role="menuitem"],[contenteditable],.window-tab,[draggable=true],dialog'))return
 event.preventDefault()
 void window.hq.windowAction({action:'titleDoubleClick'}).catch(toast)
}

export function useDesktopKeys(){
 const prefs=useHQ(useShallow(s=>({
   hideRecentDock:s.prefs.hideRecentDock,
   newChatMode:s.prefs.newChatKey?.mode,
   workspacePins:s.prefs.workspacePins,
   nativePins:s.prefs.nativePins,
   railLayout:s.prefs.railLayout,
   kanban:s.prefs.appearance[kanbanKey],
   canMemo:canUseMicrophone(s.host,s.prefs),
 })))
 const host=useHQ(s=>s.host)
 const page=useHQ(s=>s.workspace?.page)
 const bots=useHQ(s=>s.bots)
 const talk=useHQ(s=>s.modal==='voice'||s.liveTalkKey?s.talkMuted?'muted':'live':undefined)
 const ready=useHQ(s=>s.status!=='connecting'||s.bots.length>0)
 const [editing,mark]=useState(false)
 const row=useChatRow()
 // Memoize inputs against threadMeta so streaming deltas & draft keystrokes
 // never re-run chatMenuState() or JSON.stringify().
 const chatCache=useRef<{inputs:unknown[];json:string|undefined}>({inputs:[],json:undefined})
 const chat=useHQ(s=>{
   const meta=s.noChat||s.workspace||s.manage||!s.bots.length?undefined:threadMeta(s)[s.key]
   const covered=!!(s.modal||s.gatewayOpen||s.discardWork)
   const bot=meta&&!covered?s.bots.find(b=>b.id===s.active):undefined
   const inputs=[
     meta,
     bot,
     covered,
     s.key,
     s.host,
     s.status,
     s.recording,
     s.liveTalkKey,
     row.key,
     row.row,
     canUseMicrophone(s.host,s.prefs),
     bot?hasUnread(bot,s.prefs):false,
     readsAloud(s.prefs),
   ]
   const prev=chatCache.current
   if(prev.inputs.length===inputs.length&&inputs.every((v,i)=>Object.is(v,prev.inputs[i]))){
     return prev.json
   }
   const next=meta&&bot&&!covered?JSON.stringify(chatMenuState(s,row)):undefined
   chatCache.current={inputs,json:next}
   return next
 })
 const chatMenu=useMemo(()=>chat?JSON.parse(chat) as DesktopMenu['chat']:undefined,[chat])
 const recordingShortcut=useHQ(s=>s.recordingShortcut)
 useEffect(()=>{
    if(!window.hq||window.hq.utility)return
    const end=window.hq.listen(event=>{
      if(event.kind==='navigate'&&event.action.startsWith('desk.'))desktopAction(event.action)
    })
    const check=()=>mark(typing())
    const unwatch=watchChatRow()
    window.addEventListener('focusin',check)
    window.addEventListener('focusout',check)
    window.addEventListener('input',check)
    window.addEventListener('keydown',handleKey,true)
    window.addEventListener('dblclick',titleDoubleClick)
    return ()=>{
       end()
       unwatch()
       window.removeEventListener('focusin',check)
       window.removeEventListener('focusout',check)
       window.removeEventListener('input',check)
       window.removeEventListener('keydown',handleKey,true)
       window.removeEventListener('dblclick',titleDoubleClick)
    }
 },[])
 const railPrefs=useMemo(()=>({
   workspacePins:prefs.workspacePins,
   nativePins:prefs.nativePins,
   railLayout:prefs.railLayout,
   appearance:prefs.kanban===undefined?undefined:{[kanbanKey]:prefs.kanban},
 }),[prefs.workspacePins,prefs.nativePins,prefs.railLayout,prefs.kanban])
 const recent=prefs.hideRecentDock?[]:bots.filter(b=>!b.hidden).sort((a,b)=>b.lastActive-a.lastActive)
 const entries=recent.slice(0,2)
 const firstBot=recent.find(b=>!b.members)
 if(firstBot&&!entries.includes(firstBot))entries.push(firstBot)
 const menu:DesktopMenu={ready,editing,recordingShortcut,recent:entries.map(b=>({id:b.id,label:b.name,room:!!b.members})),talk,chat:chatMenu,tasks:page==='tasks',terminal:page==='terminal',
    canUseTasks:canOpenWork(host,'tasks'),canUseFavorites:canOpenWork(host,'quick-actions'),
    canMemo:prefs.canMemo,
    botChat:prefs.newChatMode==='botChat',
    places:visibleRail(railPrefs,host).filter(id=>!isDivider(id)).map(id=>({id,label:railItem(id).label}))}
 const signature=JSON.stringify(menu)
 useEffect(()=>{if(window.hq&&!window.hq.utility)void window.hq.call('desktopMenu',menu).catch(toast)},[signature])
}

export function usePlaceHints(pins:string[],mac:boolean){
 const [show,change]=useState(false)
 useEffect(()=>{
  let timer:number|undefined
  const clear=()=>{window.clearTimeout(timer);timer=undefined;change(false)}
  const pressed=(event:KeyboardEvent)=>{
    if(event.key!==(mac?'Meta':'Control'))return clear()
    if(timer===undefined)timer=window.setTimeout(()=>change(!blocked()),350)
  }
  window.addEventListener('keydown',pressed)
  window.addEventListener('keyup',clear)
  window.addEventListener('blur',clear)
  return ()=>{clear();window.removeEventListener('keydown',pressed);window.removeEventListener('keyup',clear);window.removeEventListener('blur',clear)}
 },[mac])
 const places=pins.filter(id=>!isDivider(id))
 return (id:string)=>{
    const num=placeNumber(places.indexOf(id),places.length)
    return {'aria-keyshortcuts':num?(mac?'Meta+':'Control+')+num:undefined,'data-place-key':show?num:undefined}
 }
}
