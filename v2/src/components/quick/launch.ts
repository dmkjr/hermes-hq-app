import {openBotVoice} from '../../botVoice'
import {current,get,loadMain,navigate,newDraftKey,openAgent,pref,quickSend,selectBot,set,startDraft,send} from '../../store'
import { commandInput, commandRefusal, resolveCommand } from '../../shared/hermesCommands'
import { needsReview } from '../../shared/commandPlan'
import { saveCommand } from '../../shared/transcript'
import {hasSessionDraft} from '../../sessionActions'
import {canUseMicrophone,isHQ,isRemote,isOpenClaw} from '../../shared/availability'
import {jobKey,quickPageOf,routineIssue,stepIssue,tag,verifiedLink,type QuickAction,type QuickStep} from '../../shared/quickActions'
import {openPage,pageAvailable} from './pages'
import {tilePage} from '../../shared/tiles'
import {isRoomKey,keyFor} from '../../shared/identity'
import {folderHint} from '../../shared/folderPreferences'
import {readOnlyMessage} from '../../shared/readOnly'
import {delivery,favoriteProject,gatewayIssue,reviewedText,visibleFavoriteTile,type ReviewedMessage} from './targets'
import {savedSession} from './savedSession'
import type {GatewayWorld} from './gatewayWorld'

const localOnly=new Set<string>()
const requiresWrite=new Set(['new-chat','send','prompt','slash-command','run-job','routine','memo','talk','add-task'])
const needsConnection=new Set(['new-chat','send','prompt','slash-command','routine','run-job','job-card',
 'memo','talk','add-task','proactivity','dashboard-tile','dashboard-page','search','live-peek','group-chat'])
const profiles=()=>get().bots.filter(b=>!b.members&&!b.hidden).map(b=>b.id)
export function targetRoom(key?:string){
 return key && get().bots.find(b=>b.members && !b.hidden && isRoomKey(b,key))
}
export function unavailable(a:QuickAction){
 const {host}=get()
 const scope=gatewayIssue(a,host?.gatewayId,get().quickNativeGateway)
 if(scope)return scope
 if(a.kind==='limits'&&isOpenClaw(host))return 'Limits is unavailable on this gateway.'
 if(host?.readOnly&&requiresWrite.has(a.kind))return readOnlyMessage
 if(get().status!=='online'&&(needsConnection.has(a.kind)||isRemote(host)&&a.kind==='files-folder'))
   return 'Reconnect to use this action.'
 if(a.kind==='group-chat'&&!targetRoom(a.roomKey))return 'Group unavailable.'
 if(a.kind==='chat-session'&&!a.sessionId)return 'Choose a conversation.'
 if(a.kind==='files-folder'){
   if(!profiles().includes(a.bot||'default'))return 'Choose an available Bot.'
   if(!folderHint(a.folderPath))return 'Choose a folder in Edit.'
 }
 if(a.kind==='link'&&!verifiedLink(a.url))return 'Edit this web address before opening it.'
 if((a.kind==='memo'||a.kind==='talk')&&!canUseMicrophone(host,get().prefs))return 'Enable voice input on a writable gateway first.'
 if(isRemote(host)&&localOnly.has(a.kind))return 'Requires Local Hermes.'
 if(a.kind==='routine'){
   const issue=routineIssue(a.steps||[],profiles())
   if(issue)return issue
   if(a.steps?.some(s=>isRemote(host)&&localOnly.has(s.kind)))return 'A step requires Local Hermes.'
 }
 if((a.kind==='open-page'||a.kind==='page') && !pageAvailable(a.page,host))return 'This page is unavailable here.'
 return stepIssue(a,profiles())
}
export const reviewRequired=(a:QuickAction)=>['routine','send','prompt','slash-command','run-job','link'].includes(a.kind)||a.kind==='new-chat'&&!!a.flag&&!!a.message?.trim()

function validate(who:QuickStep,isStep=false){
 const error=stepIssue(who,profiles(),isStep)
 if(error)throw Error(error)
 if(isRemote(get().host)&&localOnly.has(who.kind))throw Error('Switch to Local Hermes to run this action.')
 if(requiresWrite.has(who.kind) && (get().status!=='online'||get().host?.readOnly))throw Error('Connect to a writable gateway first.')
}

// What this gateway is known not to have. A list that has not been read counts as having everything.
const usesBot=new Set(['new-chat','memo','talk','send','open-chat','bot-card','prompt','slash-command','quick-ask','inline-ask'])
export function missingHere(a:QuickAction,world:GatewayWorld={}){
 const {bots,host}=get()
 if(!bots.length)return false
 const gone=(id?:string)=>!!id&&!bots.some(b=>b.id===id&&!b.members)
 if(usesBot.has(a.kind))return !a.bot||gone(a.bot)
 switch(a.kind){
  case 'add-task':case 'proactivity':return gone(a.bot)
  case 'run-job':case 'job-card':{
    if(!a.job)return a.kind==='run-job'
    const job=jobKey(a),known=job&&world.jobs?.[job.profile]
    return !job||gone(job.profile)||!!known&&!known.includes(job.id)
  }
  case 'tasks':return world.tasks===false||!!world.lists&&!!a.taskView?.startsWith('list:')&&!world.lists.includes(a.taskView.slice(5))
  case 'kanban':{
    const known=world.boards?.[a.bot||'default']
    return !!a.boardSlug&&!!known&&!known.includes(a.boardSlug)
  }
  case 'dashboard-page':return !!a.dashboardPageId&&a.dashboardPageId!=='main'&&!!world.tilePages&&!world.tilePages.includes(a.dashboardPageId)
  case 'page':return !pageAvailable(a.page,host)
  case 'group-chat':return !targetRoom(a.roomKey)
  case 'chat-session':return !a.sessionId||gone(a.bot)
  case 'dashboard-tile':return !a.pin||!!world.pins&&!world.pins.includes(a.pin)
  case 'goal':return !a.goalId||world.tasks===false||!!world.goals&&!world.goals.includes(a.goalId)
  case 'files-folder':return !a.folderPath?.trim()
 }
 return false
}

// Cards of other pages that a search shows on this one.
let found=new Set<string>()
export const showFound=(ids:string[])=>{found=new Set(ids)}
export function verifyFavorite(action:QuickAction){
 const state=get()
 const {quickBoard,quickPage}=state.prefs
 const page=quickBoard.pages.find(p=>p.id===quickPage)??quickBoard.pages[0]
 const original=quickBoard.tiles.find(t=>t.id===action.id)
 if(state.workspace?.page!=='quick-actions'||!original||quickPageOf(quickBoard,original)!==page.id&&!found.has(action.id)||
   JSON.stringify(original)!==JSON.stringify(action))
   throw Error('This action changed. Review the latest version.')
 const issue=unavailable(action)
 if(issue)throw Error(issue)
}
export function verifyDelivery(profile:string){
 const chat=get().threads[keyFor(profile)]
 if(chat?.rows.some(m=>m.delivery==='unknown'))throw Error('Delivery unconfirmed. Check the original chat before sending again.')
 if(!isHQ(get().host)&&(chat?.held||chat?.queued.length))throw Error('Finish the pending turn in this chat before sending.')
}

async function runCommand(profile:string,command:string,check:()=>void,final:boolean) {
 const parsed=commandInput(command)
 if(!parsed)throw Error('Choose a command from this Bot’s list.')
 const chat=await loadMain(profile)
 const {sid}=chat
 const host=get().host?.gatewayId
 const key=keyFor(profile)
 const validate=()=>{
   check()
   const current=get().threads[key]
   if(!current||current.sid!==sid||current.readonly||current.archived||current.error||current.submitting||
      current.cachedAt||current.loading||host!==get().host?.gatewayId)
     throw Error('The conversation changed. Check this Bot and review the command again.')
 }
 validate()
 const catalog=await window.hq.rpc(profile,'commands.catalog',{session_id:sid})
 validate()
 const match=resolveCommand(catalog,parsed.word)
 const reason=commandRefusal(catalog,match,parsed.arg)
 if(reason)throw Error(reason)
 if(match.kind==='skill'||match.kind==='prompt'){
   await quickSend(profile,command,true,undefined,undefined,()=>{validate();verifyDelivery(profile)})
   return 'Submitted to @'+profile
 }
 const report=match.kind==='report' && !needsReview(match.name,parsed.arg) ||
   match.name==='tools'||match.name==='reasoning'&&!parsed.arg
 if(report) {
   if(!sid)throw Error('Start a conversation with this Bot before requesting a report.')
   const reply=await window.hq.call('chatCommand',{profile,sid,command,name:match.name})
   if(reply.kind!=='output') throw Error('Review the result of this command in chat.')
   if(!final)return 'Report saved in @'+profile
   validate()
 } else if(!final)throw Error('Place commands that need a review at the end of a routine.')
 const options=match.name==='save'?saveCommand(parsed.arg):undefined
 await selectBot(profile)
 if(get().key!==key||get().host?.gatewayId!==host||get().threads[key]?.sid!==sid||get().workspace)
   throw Error('Check the selected chat before continuing.')
 if(report)return 'Report saved in @'+profile
 if(options)set({modal:'share',target:profile,shareRequest:{key,command:'',options}})
 else openAgent('slash',command,profile)
 return 'Opened for review in @'+profile
}

export async function runStep(action:QuickStep,currentProfile:string,isStep=false,verify:()=>void=()=>{},final=true) {
 const check=()=>{verify();validate(action,isStep)}
 check()
 const profile=action.bot||currentProfile
 switch(action.kind){
  case 'open-chat':
    await selectBot(profile)
    return 'Opened chat'
  case 'slash-command':
    return runCommand(profile,action.command!,check,final)
  case 'send':
    await quickSend(profile,action.message!,false,undefined,undefined,
      ()=>{check();verifyDelivery(profile)})
    return 'Submitted to @'+profile
  case 'run-job':{
    const {profile:owner,id}=jobKey(action)!
    const list=await window.hq.rpc(owner,'cron.manage',{action:'list',include_disabled:true})
    check()
    const found=list.jobs?.filter(j=>j.job_id===id)??[]
    const changed='This job changed or is unavailable. Review it in Jobs.'
    if(list.error||list.success===false||found.length!==1||action.jobName && action.jobName!==(found[0].name||id))throw Error(changed)
    if(found[0].state==='running')throw Error('This job is already running.')
    const catalog=await window.hq.call('jobDetails',{profile:owner,action:'choices'})
    check()
    const selected=catalog.choices?.filter(j=>j.id===id)??[]
    if(selected.length!==1||!selected[0].revision||selected[0].name!==(found[0].name||id))throw Error(changed)
    const result=await window.hq.call('jobDetails',{profile:owner,action:'run',id,expected:selected[0].revision})
    return result.dispatch==='claimed'?'Run accepted':'Run queued'
  }
  case 'page':
  case 'open-page':{
    openPage(action.page,profile)
    return 'Opened page'
  }
  case 'open-tile':
  case 'dashboard-tile':{
    const board=await window.hq.call('tiles',{action:'list'})
    check()
    const pin=board.pins.find(pin=>pin.id===action.pin)
    if(!pin||!visibleFavoriteTile(pin,get().bots,get().prefs.hiddenArtifacts))throw Error('The tile or its Bot is unavailable.')
    pref({tilePage:tilePage(board.pages,pin)})
    set({quickTile:pin.id})
    navigate('tiles',pin.profile)
    return 'Opened tile'
  }
  default:throw Error('This step is unavailable.')
 }
}

function openDraft(profile:string,message:string,project?:ReturnType<typeof favoriteProject>){
 const key=newDraftKey(profile,project?.id)
 const old=get().threads[key]
 if(hasSessionDraft(key,old)||old?.rows.length||old?.sid||old?.submitting||old?.branch||old?.running)
   throw Error('Finish this Bot’s existing new chat draft first. It has been kept.')
 startDraft(profile,message,project)
 return get().key===key&&!get().workspace&&current()?.profile===profile&&!current()?.sid&&
   current()?.draftProject?.id===project?.id&&current()?.draft===message
}

type LaunchOptions={
 original:QuickAction
 message?:ReviewedMessage
 completed:string[]
 signal:AbortSignal
}
export function recordRoutine(action:QuickAction,lines:string[],result?:string,finished=false){
 const state={action,lines:[...lines],result,finished,running:!result}
 set(s=>({quickRoutines:{...s.quickRoutines,[action.id]:state}}))
}
export async function launchAction(a:QuickAction,main:string,progress:(lines:string[])=>void,options:LaunchOptions){
 const profile=a.bot||main
 const {workspace,host,prefs}=get()
 const check=()=>{
   if(options.signal.aborted||get().workspace!==workspace||get().prefs.quickPage!==prefs.quickPage||
      get().host?.gatewayId!==host?.gatewayId)throw Error('The page changed or you stopped this action.')
   verifyFavorite(options.original)
   validate(a)
 }
 check()
 switch(a.kind){
  case 'routine':{
    const steps=a.steps||[]
    const done=[...options.completed]
    for(let index=done.length;index<steps.length;index++){
      const step=steps[index]
      try{
        const info=await runStep(step,profile,true,check,index===steps.length-1)
        done.push((index+1)+' · '+tag(step)+' · '+info)
        progress([...done])
      }catch(e){throw Error('Stopped at step '+(index+1)+' · '+(e instanceof Error?e.message:'Unavailable'))}
    }
    return 'Routine completed'
  }
  case 'slash-command':case 'run-job':case 'page':case 'open-chat':case 'dashboard-tile':
    return runStep(a,profile,false,check)
  case 'send':case 'prompt':{
    const reviewed=()=>reviewedText(a,get().prefs.snippets,options.message)
    const text=reviewed()
    if(delivery(a)==='draft'){openDraft(profile,text);return}
    const receipt=await quickSend(profile,text,false,undefined,undefined,()=>{check();verifyDelivery(profile);reviewed()})
    if(delivery(a)==='open'&&!options.signal.aborted&&get().workspace===workspace){
      check()
      await selectBot(profile,receipt.sid)
    }
    return 'Submitted to @'+profile
  }
  case 'new-chat':{
    const project=a.project||a.projectId?favoriteProject(a,(await window.hq.rpc(profile,'projects.list',{refresh:true})).projects):undefined
    check()
    const text=a.message?.trim()?a.message:''
    if(openDraft(profile,text,project)&&a.flag&&text)await send()
    return
  }
  case 'bot-card':await selectBot(profile);return
  case 'talk':case 'memo':
    await openBotVoice(profile,a.kind)
    return
  case 'group-chat':{
    const room=targetRoom(a.roomKey)
    const {rooms}=await window.hq.rpc('default','groups.list',{})
    check()
    if(!room||!rooms.some(r=>'room:'+r.room_id===room.id&&!r.disbanded_at))throw Error('Group unavailable. Choose another in Edit.')
    await selectBot(room.id)
    return
  }
  case 'chat-session':{
    if(get().status!=='online')throw Error('Reconnect to verify this conversation.')
    const row=await savedSession(profile,a.sessionId!)
    check()
    if(!row||get().status!=='online')throw Error('This conversation is unavailable. Choose another in Edit.')
    await selectBot(profile,a.sessionId,false,row)
    return
  }
  case 'dashboard-page':{
    const board=await window.hq.call('tiles',{action:'list'})
    check()
    const page=a.dashboardPageId||'main'
    if(!board.pages.some(p=>p.id===page))throw Error('This page has been removed.')
    pref({tilePage:page})
    navigate('tiles',profile);return
  }
  case 'files-folder':{
    const owner=a.bot||'default'
    const folder=await window.hq.call('folderOpen',{profile:owner,startAt:a.folderPath,favorite:{id:a.id,action:'open'}})
    if(!folder)return
    try{
      check()
      if(owner!==folder.profile||!!folder.remote!==isRemote(get().host))throw Error('Choose this folder again for its Bot.')
      set({quickFolder:folder})
      navigate('files',owner)
    }catch(e){await window.hq.call('folderClose',{grant:folder.grant});throw e}
    return
  }
  case 'link':await window.hq.call('external',{url:verifiedLink(a.url)!,browser:get().prefs.linkBrowser});return 'Opened in your browser'
 }
}
