import {createHash} from 'node:crypto'
import type {CanonicalSnapshot} from '../vendor/hermes/gateway-contract.generated'
import {taskChatTarget, taskWatcher, type HQTask, type TaskChatRequest, type TaskList} from '../src/shared/tasks'

export type StoreChatLink = TaskChatRequest & { session_id:string }
type Services = {
  owner:(profile:string)=>string|undefined
  /** Who helps with a personal task nobody else watches. Usually the main Bot. */
  helper?:(bot:string)=>string
  list:(request:{profile:string})=>Promise<TaskList>
  create:(profile:string, request:{title:string;hidden:true;follow_profile_config:true;request_id:string},verify:()=>void)=>Promise<CanonicalSnapshot>
  link:(request:StoreChatLink)=>Promise<HQTask>
}

const changed = 'This task or its Bot changed. Refresh Tasks and review it again.'

// Only a conversation created here may be written back to the shared task.
// The window can name a task, but cannot supply the session, title or prompt.
export function taskChats(services:Services) {
  const pending = new Set<string>()
  return async (request:TaskChatRequest) => {
    const {profile,id,rev,bot} = request
    if (typeof profile !== 'string' || typeof bot !== 'string' || typeof id !== 'string' ||
        !id || id.length>128 || !Number.isSafeInteger(rev) || rev<0) throw Error(changed)
    const owner = services.owner(bot)
    const local = services.owner(profile)
    if (!owner || !local) throw Error('Open Tasks on its gateway with the assigned Bot available.')
    const verify=()=>{
      if (services.owner(bot)!==owner || services.owner(profile)!==local) throw Error(changed)
    }
    if (pending.has(id)) throw Error('This task chat is already opening.')
    pending.add(id)
    try {
      const list=await services.list({profile})
      verify()
      const matches=list.tasks.filter(t=>t.id===id)
      const task=matches[0]
      if (list.enabled===false || matches.length!==1 || !task || task.rev!==rev ||
          taskChatTarget(task,id=>!!services.owner(id),list.sections,services.helper?.(bot))!==bot || task.status==='done') throw Error(changed)
      if (task.chat) {
        if (task.chat.profile!==bot) throw Error(changed)
        return task
      }
      // A list can change watchers without changing the task's own revision.
      const watcher = taskWatcher(task, list.sections)
      if (request.watcher !== watcher) throw Error(changed)
      const name = Array.from(task.title.trim().replace(/\s+/gu,' '))
      const title='Task: '+(name.length>70?name.slice(0,69).join('')+'…':name.join(''))+' · '+id.slice(0,6)
      // Repeating a failed bind on the same revision reuses the same empty
      // session on gateways supporting idempotent creation.
      const request_id=createHash('sha256').update(JSON.stringify(['hq-task',owner,id,task.created_at,rev])).digest('hex').slice(0,32)
      const fresh=await services.create(bot,{title,hidden:true,follow_profile_config:true,request_id},verify)
      verify()
      const sid=fresh.stored_session_id || fresh.session_id
      if (!sid || sid.length>200 || /[\s\u0000-\u001f]/.test(sid) ||
          (fresh.info?.profile_name && fresh.info.profile_name!==bot) ||
          (fresh.info?.title && fresh.info.title!==title) ||
          fresh.message_count!==0 || fresh.running || fresh.pending?.length || fresh.prompts?.length ||
          fresh.messages?.length || fresh.open_requests?.length || fresh.info?.archived)
        throw Error('Could not confirm an empty task chat. No request was sent.')
      const saved=await services.link({profile,id,rev,bot,watcher,session_id:sid})
      verify()
      if (saved.id!==id || (saved.who!=='me' && saved.bot!==bot) || saved.chat?.profile!==bot || saved.chat.session_id!==sid)
        throw Error(changed)
      return saved
    } finally {
      pending.delete(id)
    }
  }
}
