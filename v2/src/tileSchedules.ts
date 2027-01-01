import type {CronJobRow} from '../vendor/hermes/gateway-contract.generated'
import {isHQ} from './shared/availability'
import {get,pref} from './store'
import {errorText} from './shared/identity'
import {tileOwner,tileSource,type Tile} from './shared/tiles'
import type {JobModel} from './shared/jobs'
import {sameValue} from './shared/sync'
import {
  modelDecision,modelPick,savedModel,samePick,tileChoices,tileJobKey,writeTileChoices,
  type ScheduledTile,type TileChoices,type TileDecision
} from './shared/tileModels'

export async function latestPin(expected:Tile){
  const board=await window.hq.call('tiles',{action:'list'})
  const pin=board.pins.find(p=>p.id===expected.id)
  if(!tileOwner(get().bots,expected.profile,board))throw Error('The tile’s Bot is unavailable.')
  if(!pin||tileSource(pin)!==tileSource(expected)||pin.jobId!==expected.jobId||pin.page!==expected.page)
    throw Error('The tile or its linked job changed. Reopen Tiles to review it.')
}
export async function tileJobs(profile: string) {
  // The schedules of HQ's own Bots are on their own page and are not tied to a tile.
  if (isHQ(get().host)) return []
  const result = await window.hq.rpc(profile, 'cron.manage', { action: 'list', include_disabled: true })
  if (result.error || result.success === false)
    throw new Error(result.error || 'Cannot read this Bot’s jobs.')
  return result.jobs ?? []
}
export async function tileSchedules(tiles:Tile[],single=false){
  const options:CronJobRow[]=[]
  const linked=new Map<string,ScheduledTile>()
  const missing:string[]=[]
  const bots=get().bots
  for(const profile of new Set(tiles.map(t=>t.profile))){
    const bot=tileOwner(bots,profile)
    if(!bot){missing.push(profile);continue}
    let jobs:CronJobRow[]
    try{jobs=await tileJobs(profile)}
    catch(e){missing.push(bot.name+' · '+errorText(e));continue}
    if(single)options.push(...jobs)
    for(const pin of tiles){
      if(pin.profile!==profile||!pin.jobId)continue
      const matches=jobs.filter(row=>row.job_id===pin.jobId)
      if(matches.length===1)linked.set(tileJobKey(profile,pin.jobId),{pin,job:matches[0]})
      else missing.push(bot.name+' · '+(pin.title||pin.label))
    }
  }
  return {options,linked:[...linked.values()],missing}
}
export type TilePlan=TileDecision&{key:string;pin:Tile;revision?:string;error?:string;before:TileChoices}
export const choiceFor=(key='')=>tileChoices(get().prefs.appearance,key)
export function saveTilePrefs(values:Partial<TileChoices>,key=''){
  pref({appearance:writeTileChoices(get().prefs.appearance,values,key)})
}
const read=(pin:Tile)=>window.hq.call('jobDetails',{profile:pin.profile,id:pin.jobId!,action:'get'})
const changed='Tile settings changed. Review your choices again.'

export async function reviewModels(rows:ScheduledTile[],changes:Partial<TileChoices>){
  const results:TilePlan[]=[]
  const pending=[...rows]
  async function check(){
    let row:ScheduledTile|undefined
    while((row=pending.shift())){
      const {pin,job}=row
      const key=tileJobKey(pin.profile,job.job_id)
      const before=choiceFor(key)
      try{
        if(job.state==='completed'||job.no_agent){
          results.push({pin,key,before,message:job.no_agent?'Script only':'Completed'})
          continue
        }
        const details=await read(pin)
        if(!details.job||!details.revision||details.id!==job.job_id)throw Error('The schedule is no longer available.')
        results.push({pin,key,before,revision:details.revision,...modelDecision(details,{...before,...changes})})
      }catch(e){results.push({pin,key,before,message:'Unavailable',error:errorText(e)})}
    }
  }
  await Promise.all(Array.from({length:Math.min(rows.length,3)},check))
  return results.sort((a,b)=>a.key.localeCompare(b.key))
}

export async function applyModels(items:TilePlan[],before:TileChoices,changes:Partial<TileChoices>,key:string){
  if(!sameValue(choiceFor(key),before)||items.some(row=>!sameValue(choiceFor(row.key),row.before)))throw Error(changed)
  if(get().host?.readOnly)throw Error('This gateway is read-only.')
  const failures:string[]=[]
  let updated=0
  for(const item of items){
    const {pin,key:id,revision,change}=item
    if(item.error)failures.push(pin.profile+' · '+item.error)
    if(!change||!revision)continue
    try{
      await latestPin(pin)
      if(!sameValue(choiceFor(id),item.before))throw Error(changed)
      await window.hq.call('jobDetails',{profile:pin.profile,action:'update',id:pin.jobId!,expected:revision,
        fields:change.model,fallback:change.fallback})
      if(!savedModel(await read(pin),change))throw Error('Hermes did not confirm the requested model. Refresh to check the job.')
      if(!sameValue(choiceFor(id),item.before))throw Error(changed)
      saveTilePrefs({applied:change.applied},id)
      updated++
    }catch(error){failures.push(pin.profile+' · '+(pin.title||pin.label)+' · '+errorText(error))}
  }
  // A failed override must not quietly become the user's saved choice.
  // A gateway default still applies to future tiles after a partial update.
  if(!key||!failures.length){
    const current=choiceFor(key)
    if(!sameValue({...current,applied:undefined},{...before,applied:undefined}))throw Error(changed)
    saveTilePrefs(changes,key)
  }
  return {updated,failures}
}

// A newly created job already carries the model shown in its editor. Verify
// that pin before recording ownership or setting the advertised fallback.
export async function rememberTileModel(pin:Tile,selection?:JobModel){
  const key=tileJobKey(pin.profile,pin.jobId!)
  const pick=modelPick(selection)
  if(!pick)return
  const before=choiceFor(key)
  const details=await read(pin)
  if(!details.job||!samePick(modelPick(details.job),pick)||details.scriptOnly||!details.revision)
    throw Error('The new schedule is linked. Verify its model in Manage updates.')
  const override=samePick(pick,before.primary)?undefined:pick
  await latestPin(pin)
  if(!sameValue(before,choiceFor(key)))throw Error(changed)
  saveTilePrefs({applied:pick,override},key)
  const {change,unsupported}=modelDecision(details,choiceFor(key))
  if(change?.fallback){
    await window.hq.call('jobDetails',{profile:pin.profile,action:'update',id:pin.jobId!,expected:details.revision,
      fields:{},fallback:change.fallback})
    if(!savedModel(await read(pin),change))throw Error('Check the fallback in Manage updates.')
    saveTilePrefs({applied:change.applied},key)
  }
  if(unsupported)throw Error('Schedule linked. This scheduler cannot set a separate fallback.')
}
