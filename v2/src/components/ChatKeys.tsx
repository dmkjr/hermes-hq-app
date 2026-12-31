import { uiText } from '../shared/localization'
import { localMainBot } from '../shared/mainBot'
import { DefaultFolder } from './DefaultFolder'
import {projectKey} from '../shared/projectChats'
import {useState} from 'react'
import {Dialog,Feedback,Row,Section,Select,Toggle,useResource} from './ui'
import {hasProjects,isHQ} from '../shared/availability'
import {current,get,guardWorkspace,modal,pref,selectBot,startDraft,toast,useHQ,workProfile,type Preferences} from '../store'
import {errorText,storedId,sessionCount,mainBotProfile} from '../shared/identity'
import {readOnlyMessage} from '../shared/readOnly'
import {changeClawSession,changeSession,hasSessionDraft} from '../sessionActions'
import {useClawSessionInfo} from './ClawSessionMenu'
import {hasQueued} from '../outbox'
import {startFiltered} from '../filteredStart'
import {foundFolder} from '../newChatProjects'
import type {Bot,Thread} from '../shared/types'

type Choice=NonNullable<Preferences['newChatKey']>

function availableBot(bot: Bot) {
  return !bot.members && !bot.hidden
}

// The synced shortcut keeps its own recipient, mode and project.
export function newChatChoice(bots: Bot[], saved?: Choice): Choice {
  const profile = mainBotProfile(bots, saved?.profile)
  return saved && saved.profile === profile && profile ? saved : { mode: saved?.mode ?? 'session', profile }
}

export function setMainBot(profile: string, gatewayId: string | undefined) {
  const { bots, prefs, host } = get()
  if (host?.gatewayId !== gatewayId || host?.readOnly) return
  if (profile && !bots.some(bot => bot.id === profile && availableBot(bot))) return toast(uiText("Choose an available Bot."))
  pref({ mainBots: { ...prefs.mainBots, [gatewayId ?? 'local']: profile } })
}

export function setNewChatBot(profile: string) {
  const { bots, prefs } = get()
  if (prefs.newChatKey?.profile === profile) return
  if (profile && !bots.some((bot) => bot.id === profile && availableBot(bot))) return toast(uiText("Choose an available Bot."))
  // Projects belong to a single Bot. Never carry one into a different profile.
  pref({ newChatKey: { profile, mode: prefs.newChatKey?.mode ?? 'session' } })
}

function botName(bot: Bot, bots: Bot[]) {
  return bots.some((other) => other.id !== bot.id && other.name === bot.name && availableBot(other))
    ? bot.name + ' · ' + bot.id
    : bot.name
}

function botNames(bots:Bot[]):[string,string][]{
 return bots.filter(availableBot).map(b=>[b.id,botName(b,bots)])
}

function ProjectRow({choice,change}:{choice:Choice;change:(c:Choice)=>void}){
 const {profile}=choice
 const claw=useHQ(s=>!hasProjects(s.host))
 const {loading,error,value,reload}=useResource(async()=>claw?undefined:window.hq.rpc(profile,'projects.list',{}),[profile])
 const projects=(value?.projects??[]).filter(p=>!p.archived)
 const matches=projects.filter(p=>choice.projectKey?projectKey(p,profile)===choice.projectKey:p.id===choice.project)
 const project=matches.length===1?matches[0].id:choice.projectKey||choice.project
 const options:[string,string][]=projects.map(p=>[p.id,p.name])
 const stale=project&&!options.some(([id])=>id===project)
 if(!project&&!options.length&&!loading&&!error)return null
 return <>
  <Row right={<Select label={uiText("Project for new chats")} value={project??''}
    options={[['',uiText("Home")],...options,...(stale?[[project,loading?'Checking…':'Choose a project'] as [string,string]]:[])]}
    change={id=>{
      const found=projects.find(p=>p.id===id)
      change({...choice,project:found?.id,projectKey:found&&projectKey(found,profile)})
    }}/>}>{uiText("Project")}</Row>
  {error&&<Feedback loading={false} error="Couldn’t load projects for this Bot." reload={reload}/>}
 </>
}

function SystemKeys(){
 const state=useResource(()=>window.hq.call('systemChat',{}),[])
 const hidden=useHQ(s=>s.prefs.hideRecentDock)
 return <>
    <Row right={<Toggle label={uiText("Recent chats in Dock")} on={!hidden} change={v=>pref({hideRecentDock:!v})}/>}>{uiText("Recent chats in Dock")}</Row>
    <Row detail={uiText("Press ⌃⌥⌘N in any app to start a chat on this Mac.")} right={<Toggle label={uiText("System-wide New Chat")}
     disabled={state.loading} on={!!state.value} change={enabled=>void window.hq.call('systemChat',{enabled}).then(state.reloadWith).catch(toast)}/>}>{uiText("System-wide New Chat")}</Row>
    {state.error&&<Feedback {...state}/>}
 </>
}

export function NewChatKeys({ bot, showShortcuts }: { bot: Bot; showShortcuts: () => void }) {
  const bots = useHQ((s) => s.bots)
  const prefs = useHQ((s) => s.prefs)
  const host = useHQ((s) => s.host)
  const mac = host?.platform === 'darwin'
  const main = useHQ(localMainBot)
  const selected = newChatChoice(bots, prefs.newChatKey)
  const list = botNames(bots)
  const change = (newChatKey: Choice) => pref({ newChatKey })
  const askProject = selected.mode === 'session' && prefs.askProjectOnShortcut
  return (
    <>
      <Section title={uiText("New chats")}>
        <Row detail={uiText("For this gateway on this device. The new chat shortcut has its own Bot.")} right={
          <Select label={uiText("Main Bot")} value={main} options={[['', uiText("Ask Every Time")], ...list]}
            disabled={host?.readOnly} change={profile => setMainBot(profile, host?.gatewayId)} />
        }>{uiText("Main Bot")}</Row>
        <Row
          right={
            <Select
              label={uiText("New chat shortcut")}
              value={selected.mode}
              options={[['session', uiText("New Chat")], ['botChat', uiText("Bot Chat")]]}
              change={(mode) => change({ ...selected, mode: mode === 'botChat' ? 'botChat' : 'session' })}
            />
          }
        >
          {mac ? '⌘N' : 'Ctrl+N'} opens
        </Row>
        <Row
          right={
            <Select
              label={uiText("Bot for new chats")}
              options={[['', uiText("Ask Every Time")], ...list]}
              value={selected.profile}
              change={setNewChatBot}
            />
          }
        >
          {uiText("Bot for new chats")}
        </Row>
        <Row
          detail={uiText("Hide saved models until the current model list is ready.")}
          right={
            <Toggle
              label={uiText("Wait for models")}
              on={prefs.appearance['hq.models.waitForCatalog'] === true}
              change={(on) => pref({ appearance: { ...prefs.appearance, 'hq.models.waitForCatalog': on } })}
            />
          }
        >
          {uiText("Wait for models")}
        </Row>
      </Section>
      {hasProjects(host) && (
        <Section title={isHQ(host) ? uiText("Projects") : uiText("Projects and files")}>
          <Row
            detail={uiText("Choose a project when starting a chat from Sessions.")}
            right={
              <Toggle
                label={uiText("Ask in Sessions")}
                on={prefs.askNewProject !== false}
                change={(askNewProject) => pref({ askNewProject })}
              />
            }
          >
            {uiText("Ask in Sessions")}
          </Row>
          {selected.mode === 'session' && (
            <Row
              detail={mac ? 'When you press ⌘N on this Mac.' : 'When you press Ctrl+N on this computer.'}
              right={
                <Toggle
                  label={uiText("Ask for a project")}
                  on={!!prefs.askProjectOnShortcut}
                  change={(askProjectOnShortcut) => pref({ askProjectOnShortcut })}
                />
              }
            >
              {uiText("Ask for a project")}
            </Row>
          )}
          {selected.profile && !askProject && (
            <ProjectRow key={selected.profile} choice={selected} change={change} />
          )}
          {!host?.readOnly && !isHQ(host) && <DefaultFolder key={'folder:' + bot.id} bot={bot} />}
        </Section>
      )}
      <Section title={mac ? uiText("Mac shortcuts") : uiText("Shortcuts")}>
        <Row label={uiText("Keyboard shortcuts")} action={showShortcuts}>{uiText("Keyboard shortcuts")}</Row>
        {mac && (
          <>
            <SystemKeys />
            <Row
              detail={uiText("Used when New Chat and voice shortcuts leave the Bot blank.")}
              right={
                <Select
                  label={uiText("Bot for Apple Shortcuts")}
                  options={[['', uiText("Ask Every Time")], ...list]}
                  value={list.find(([id]) => id === prefs.appearance['hqn.shortcutDefaultBot'])?.[0] ?? ''}
                  change={(profile) => {
                    const appearance = { ...prefs.appearance }
                    if (profile) appearance['hqn.shortcutDefaultBot'] = profile
                    else delete appearance['hqn.shortcutDefaultBot']
                    pref({ appearance })
                  }}
                />
              }
            >
              {uiText("Bot for Apple Shortcuts")}
            </Row>
            <Row label={uiText("Share Menu")} action={() => void window.hq.call('shareMenuSettings', undefined).catch(toast)}>
              {uiText("Share Menu settings…")}
            </Row>
          </>
        )}
      </Section>
    </>
  )
}

let request=0
export function openNewChat(here=false){
 const t=current()
 // A folder nobody saved is not a project of the Bot, but the chat there starts another one in it.
 const folder=here&&t&&!t.projectId?t.draftProject?.folder?t.draftProject.key:t.draftProject?undefined:t.cwd:undefined
 const choice=here&&t?{profile:t.profile,mode:'session' as const,project:t.draftProject?.folder?undefined:t.draftProject?.id||t.projectId}:newChatChoice(get().bots,get().prefs.newChatKey)
 // HQ's own Bots: a chat can change its project anywhere, so where it is now is asked for.
 if(here&&t?.sid&&isHQ(get().host)&&hasProjects(get().host))return void besideOwnChat(choice,t).catch(toast)
 void begin(choice,!here&&!!get().prefs.askProjectOnShortcut,!here,folder).catch(toast)
}

async function besideOwnChat(choice:Choice,{profile,sid}:Thread){
 const {key}=get(),token=++request
 const {projects}=await window.hq.rpc(profile,'projects.tree',{preview_limit:0})
 if(token!==request||get().key!==key)return
 await begin({...choice,project:projects.find(p=>p.sessionIds?.includes(sid!))?.id})
}

async function begin(choice:Choice,ask=false,filtered=false,folder?:string){
 const token=++request
 const state=get()
 const {profile,project,mode}=choice
 if(state.recording)return toast(uiText("Finish recording before switching chats."))
 if(mode==='session'&&state.host?.readOnly)return toast(readOnlyMessage)
 const known=state.bots.some(b=>b.id===profile&&!b.members)
 // A list narrowed to one project answers first, as on iPhone.
 if(mode==='session'&&filtered&&!project&&!choice.projectKey&&startFiltered(known?profile:undefined))return
 if(!known)return modal(mode==='session'?'newChatWith':'newBotChatWith')
 if(state.workEdit)return guardWorkspace(()=>void begin(choice,ask,filtered,folder).catch(toast))
 if(mode==='botChat')return selectBot(profile)
 if(ask&&hasProjects(state.host))return modal('newChatWith',profile)
 const sessions=state.workspace?.page==='sessions'
 const stillHere=()=>token===request&&get().key===state.key&&get().workspace===state.workspace&&
    get().prefs.newChatKey===state.prefs.newChatKey&&get().sidebarOpen===state.sidebarOpen&&
    get().modal===state.modal&&!get().recording&&!get().gatewayOpen&&!get().host?.readOnly&&get().manage===state.manage
 if(!project&&!choice.projectKey){
   const found=folder&&state.host?.engine!=='openclaw'?await foundFolder(profile,folder):undefined
   if(found&&!stillHere())return
   return startDraft(profile,'',found,sessions)
 }
 try{
   const result=await window.hq.rpc(profile,'projects.list',{refresh:true})
   if(!stillHere())return
   const matches=result.projects.filter(p=>!p.archived&&(choice.projectKey?projectKey(p,profile)===choice.projectKey:p.id===project))
   const found=matches.length===1?matches[0]:undefined
   if(found)return startDraft(profile,'',{id:found.id,name:found.name,key:projectKey(found,profile)},sessions)
 }catch(e){if(!stillHere())return;throw e}
 modal('newChatWith',profile)
 toast(uiText("This project is unavailable. Choose where to start the chat."))
}

export function ChatChoice({main}:{main:boolean}){
 const list=botNames(useHQ(s=>s.bots))
 const [choice,change]=useState<Choice>(()=>({mode:main?'botChat':'session',profile:get().target??workProfile()}))
 const available=list.some(([id])=>id===choice.profile)
 const [busy,wait]=useState(false)
 const title=main?'Open Bot Chat':'New Chat With…'
 return <Dialog header label={title} footer={<>
   <button className="secondary" onClick={()=>{request++;modal()}}>{uiText("Cancel")}</button>
   <button className="primary" disabled={busy||!available}
    onClick={()=>{wait(true);void begin(choice).catch(toast).finally(()=>wait(false))}}>{main?uiText("Open"):uiText("New Chat")}</button>
 </>}>
 <div className="dialog-body">
  <Section>
   <Row right={<Select label={uiText("Choose a Bot")} value={available?choice.profile:''} options={available?list:[['','Choose a Bot'],...list]} change={profile=>{request++;change({profile,mode:choice.mode})}}/>}>{uiText("Bot")}</Row>
   {!main&&available&&<ProjectRow key={choice.profile} choice={choice} change={next=>{request++;change(next)}}/>}
  </Section>
 </div>
 </Dialog>
}

export function RemoveChat({t,deleting}:{t:Thread;deleting:boolean}){
 const profile=t.profile,sid=t.sid
 const action=deleting?'Delete':'Archive'
 const claw=useHQ(s=>s.host?.engine==='openclaw')
 const access=useClawSessionInfo(undefined,claw&&deleting)
 // The gateway decides who may delete a chat. Wait for its answer.
 const denied=claw&&deleting&&!!access&&!access.can.delete
 const checking=claw&&deleting&&!access
 const [busy,wait]=useState(false)
 const result=useResource(async()=>{
   if(!sid||!t.requested||t.archived||get().bots.find(b=>b.id===profile)?.session===sid)throw Error('Choose an open side chat.')
   const list=await window.hq.call('sessions',{profile,query:sid})
   const row=list.sessions.find(r=>storedId(r)===sid)
   if(!row||row.running||row.source==='bot_room')throw Error('Open this chat in Sessions and check its status first.')
   return row
 },[profile,sid])
 const blocked=t.running||t.submitting||t.queued.length>0||t.prompts.length>0||t.held||t.loading||!!t.readonly||!!t.error||
   t.rows.some(m=>m.delivery)||!!sid&&hasQueued(profile,sid)||
   // An OpenClaw delete has no Undo, so a draft would be lost with the chat.
   claw&&deleting&&hasSessionDraft(get().key,t)
 async function confirm(){
   const row=result.value
   if(busy||!row||blocked||denied||checking||current()!==t||get().host?.readOnly)return
   wait(true)
   try{
     if(claw&&deleting){
       if(await changeClawSession(profile,row,{action:'delete'}))toast(uiText('Chat deleted'))
       if(get().modal==='deleteCurrent')modal()
     }else{
       modal()
       await changeSession(profile,row,deleting?'delete':'archive')
     }
   }catch(e){toast(errorText(e))}finally{wait(false)}
 }
 return <Dialog header label={action+' chat?'} onClose={()=>{if(!busy)modal()}} footer={<>
  <button className="secondary" data-focus disabled={busy} onClick={()=>modal()}>{uiText("Cancel")}</button>
  <button className={deleting?'danger':'primary'} disabled={busy||!!blocked||denied||checking||!result.value} onClick={()=>void confirm()}>{action} chat</button>
 </>}>
  <div className="dialog-body">
    <Feedback {...result}/>
    {result.value&&<p>{[result.value.title||t.title||'Untitled chat',sessionCount(result.value,claw)].filter(Boolean).join(' · ')}</p>}
    {denied?<p role="alert">{uiText("This connection can’t delete chats.")}</p>:
     blocked?<p role="alert">{uiText("Finish pending work and check for unsent messages first.")}</p>:
     claw&&deleting?<p>{uiText(isHQ(get().host)?"This removes the chat and its history from this Mac. You can’t undo this.":"This removes the chat and its history from your OpenClaw gateway. You can’t undo this.")}</p>:
      <p>{deleting?uiText("The chat will be deleted after eight seconds. You can undo during that time."):uiText("You can restore this chat from Archived in Sessions.")}</p>}
  </div>
 </Dialog>
}
