import type {SessionStats} from '../../vendor/hermes/gateway-contract.generated'
import type {Thread} from './types'
import {fill,parseFallback,restoredTitle,type ModelFallback} from './modelFallback'
import {promptCache,warmUntil} from './promptCache'
import {scrubCredentials} from './transcript'

const bare=(model:string)=>model.trim().toLowerCase().replace(/\[[^[\]]*\]$/,'').split('/').at(-1)
/** The model that stood in for the chat's own, until the first one is back or the model is changed. */
export function answeredBy(chat:Pick<Thread,'rows'|'model'|'modelOverride'>):ModelFallback|undefined{
  for(const row of (chat.rows??[]).toReversed()){
    if(row.role==='note'&&restoredTitle(row.text))return
    const found=(row.role==='note'?parseFallback(row.text):undefined)??row.fallback?.notice
    if(!found)continue
    const live=chat.modelOverride?.model||chat.model
    return !live||[found.primary,found.fallback].some(id=>bare(id)===bare(live))?found:undefined
  }
}

export function sessionFacts(chat:Thread,stats?:SessionStats,gateway?:string,now=Date.now(),clock=(ms:number)=>new Date(ms).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}),
  /** Names for HQ's own Bots, whose ids say nothing to a person. */
  names?:Record<string,string|undefined>){
  const stood=answeredBy(chat)
  const u=chat.usage
  const number=(v?:number|null)=>v!=null&&Number.isFinite(v)&&v>=0?v.toLocaleString():undefined
  const spend=u?.cost_usd
  const entries:[string,string|undefined][]=[
    ['Gateway',gateway],['Bot',chat.profile],['Chat',chat.sid],['Stored chat',chat.storedId],
    ['Status',chat.cachedAt?'Offline copy':chat.readonly?'Read only':chat.archived?'Archived':chat.prompts.length?'Needs input':chat.running?'Working':'Idle'],
    ['Source',chat.source],['Project',chat.projectName],['Folder',chat.cwd],['Branch',chat.repoBranch],
    ['Answered by',stood&&stood.fallback+' · '+fill('%@ is unavailable on the gateway',stood.primary)+(stood.reason?' ('+stood.reason+')':'')],
    ['Model',chat.modelOverride?.model||chat.model||stats?.model],['Provider',chat.modelOverride?.provider||chat.provider||stats?.provider],
    ['Reasoning effort',chat.reasoning],['Service tier',chat.tier],
    ['Context used',number(stats?.context_tokens??u?.context_used)],['Context window',number(stats?.context_length??u?.context_max??chat.contextLength)],
    ['Input tokens',number(stats?.input_tokens??u?.input)],['Output tokens',number(stats?.output_tokens??u?.output)],
    ['Total tokens',number(stats?.total_tokens??u?.total)],['API calls',number(stats?.api_calls??u?.calls)],
    ['Prompt cache',promptCache(warmUntil(u?.cache_warm_until,stats?.prompt_cache_warm_until),now,clock)],
    ['Messages',chat.messageCount?number(chat.messageCount):undefined],
    ['Compressions',number(stats?.compression_count??u?.compressions)],
    ['Reported cost',spend!=null&&Number.isFinite(spend)&&spend>=0?Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6}).format(spend):undefined]
  ]
  const shown=names?entries.filter(([label])=>!['Gateway','Chat','Stored chat','Source'].includes(label))
    .map(([label,value]):[string,string|undefined]=>[label,label in names?names[label]:value]):entries
  return shown.flatMap(([label,value])=>typeof value==='string'&&value.trim()?
    [[label,scrubCredentials(value).replace(/[\u0000-\u001f]/g,' ').slice(0,2048)] as const]:[])
}
