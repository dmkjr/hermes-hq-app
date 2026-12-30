import type { GroupsLogResult, GroupsStateResult, PromptReceiptResult, StoredTranscriptRow } from '../vendor/hermes/gateway-contract.generated'
import { readTranscriptPage } from './transcriptPage'
import { millis,record,string } from '../src/shared/identity'
import type { DeliveryReview } from '../src/shared/types'
import type { AppGroups } from './appGroups'
import type { Hermes } from './gateway'
import { type Recovery, type SendEvidence, sendDigest } from './recovery'

function sameAdmission(entry:SendEvidence,receipt:PromptReceiptResult){
  return !!entry.admission && receipt?.admission_id===entry.admission &&
    receipt.ref?.session_id===entry.sid && (!receipt.ref.profile_id || receipt.ref.profile_id===entry.profile)
}
function uncertainSteer(receipt: PromptReceiptResult) {
  return receipt.status === 'terminal' && receipt.outcome === 'interrupted' &&
    receipt.steer_evidence != null && receipt.steer_evidence !== 'consumed'
}
/** A cancelled request is not evidence that the Bot processed the message. */
export function acknowledged(entry:SendEvidence,receipt:PromptReceiptResult){
  return sameAdmission(entry,receipt) && !uncertainSteer(receipt) &&
    (receipt.status==='queued'||receipt.status==='started'||(receipt.status==='terminal' &&
      !['cancelled','canceled','rejected','expired','superseded','replaced'].includes(receipt.outcome??'')))
}

// The same short message may occur many times. Ignore copied rows from
// compaction and never retire two recovery entries based on a single echo.
export function delivered(entries:SendEvidence[],rows:StoredTranscriptRow[],doubtful=new Set<string>()){
  const accepted=new Set<string>()
  const candidates=new Map<number,SendEvidence[]>()
  for(const row of rows){
    const at=millis(row.timestamp)
    const n=row.row_id
    if(row.role!=='user'||row.display_kind==='hidden'||row.display_kind==='internal'||
      row.row_kind==='compaction'||row.truncated||row.archived||record(row.display_metadata).model_only||
      !Number.isSafeInteger(n)||n==null||n<=0)continue
    // The gateway may store a send's ID on the row or in its display metadata,
    // and one row holds several IDs when it joined queued sends into one turn.
    const meta=record(row.display_metadata)
    const inputs=[row.input_id,row.submission_id,meta.submission_id,meta.input_id,
      ...(Array.isArray(meta.submission_ids)?meta.submission_ids:[])].map(string).filter(Boolean)
    const admission=string(row.admission_id)
    const body=string(row.text)||string(row.content)
    const digest=body&&sendDigest(body)
    for(const entry of entries){
      if(inputs.length||admission){
        if (inputs.length && !inputs.includes(entry.id)) continue
        if (admission && entry.admission && admission !== entry.admission) continue
        if (inputs.length || admission === entry.admission) accepted.add(entry.id)
        continue
      }
      if(!digest||n<=(entry.after??0))continue
      // Current prompt.submit records have a digest of the submitted text and
      // a stable input ID. The same words on another device prove nothing.
      if (entry.submitted || entry.admission) {
        if (digest === (entry.submitted ?? sendDigest(entry.text))) doubtful.add(entry.id)
        continue
      }
      if (!at) continue
      // Compare gateway times when possible. Older recovery entries only have the device clock.
      if(entry.afterAt!==undefined ? at<=entry.afterAt : at<entry.time-(entry.after===undefined?0:60000))continue
      // Older journals don't have an exact digest for files or private cards.
      if(entry.cardSource||entry.files.length)continue
      if(digest!==sendDigest(entry.text))continue
      candidates.set(n,[...candidates.get(n)??[],entry])
    }
  }
  for(const possible of candidates.values()){
    if(possible.length===1)accepted.add(possible[0].id)
    else for (const entry of possible) doubtful.add(entry.id)
  }
  return accepted
}

class IncompleteHistory extends Error {}

export class Delivery{
  constructor(private journal:Recovery,private hermes:Pick<Hermes,'client'>,private rooms:Pick<AppGroups,'rpc'>){}
  private async matches(profile:string,sid:string,entries:SendEvidence[],only?:string){
    const manual = !!only
    const result=new Set<string>()
    if(profile.startsWith('room:')){
      if(profile!=='room:'+sid)throw Error('Choose the original group.')
      const state=await this.rooms.rpc('default','groups.state',{room_id:sid}) as GroupsStateResult
      if(state.room?.room_id!==sid||state.room.disbanded_at)throw Error('This group is no longer available.')
      let until=state.room.latest_seq??0
      for(let i=0;i<(manual?25:1);i++){
        const since_seq=Math.max(0,until-180)
        const log=await this.rooms.rpc('default','groups.log',{room_id:sid,since_seq,limit:180}) as GroupsLogResult
        for(const e of log.events){
          if((!e.room_id||e.room_id===sid)&&e.actor?.kind==='user'&&['message.user','message'].includes(e.kind)&&
            entries.some(r=>r.id===e.event_id))result.add(e.event_id)
        }
        if(!since_seq||result.size===entries.length||only&&result.has(only))return result
        until=since_seq
      }
      if (manual) throw new IncompleteHistory()
      return result
    }
    const client=this.hermes.client(profile)
    const uncertain = new Set<string>()
    for(const item of entries){
      if(!item.admission)continue
      try{
        const ack=await client.request<PromptReceiptResult>('prompt.receipt',{session_id:sid,admission_id:item.admission})
        if(acknowledged(item,ack))result.add(item.id)
        else if(sameAdmission(item,ack) && uncertainSteer(ack))uncertain.add(item.id)
      }catch{/* An expired receipt can still have a stored turn. */}
    }
    if(this.hermes.client(profile)!==client)throw Error('The connection changed. Check delivery again.')
    // A stored input can precede an interrupted steer. Its echo cannot prove consumption.
    if(only && uncertain.has(only))throw new IncompleteHistory()
    if(uncertain.size)entries=entries.filter(item=>!uncertain.has(item.id))
    if(result.size===entries.length||only&&result.has(only))return result
    const cursors=new Set<string>()
    let cursor:string|undefined
    let complete = false
    const doubtful = new Set<string>()
    // A long reply can push the original prompt off the first page before
    // reconnect. Walk up to 25 pages, stopping early at rows already visible
    // or once every timestamped row on a page is safely older than every entry.
    const DELIVERY_TIME_GRACE_MS = 5 * 60_000
    const AFTER_AT_GRACE_MS = 5_000
    for(let i=0;i<25;i++){
      const history=await readTranscriptPage(client,sid,120,cursor)
      if(history.session_id!==sid)throw Error('The returned conversation changed. Check the original chat.')
      if(history.reset||history.available===false)break
      for(const id of delivered(entries,history.rows,doubtful))result.add(id)
      const oldest = history.rows.reduce((min, { row_id }) =>
        row_id != null && row_id > 0 ? Math.min(min, row_id) : min, Infinity)
      const newestTime = history.rows.reduce((max, { row_id, timestamp }) => {
        if (row_id == null || row_id <= 0) return max
        const at = millis(timestamp)
        return at > 0 ? Math.max(max, at) : max
      }, 0)
      complete = !history.next_cursor || entries.every(e =>
        (only && e.id !== only) ||
        result.has(e.id) ||
        (e.after !== undefined && oldest <= e.after) ||
        (newestTime > 0 && (
          e.afterAt !== undefined
            ? newestTime < e.afterAt - AFTER_AT_GRACE_MS
            : !manual && e.time > 0 && newestTime < e.time - DELIVERY_TIME_GRACE_MS
        )))
      if (complete || !history.next_cursor || cursors.has(history.next_cursor)) break
      cursor=history.next_cursor
      cursors.add(cursor)
    }
    if(this.hermes.client(profile)!==client) throw Error('The connection changed. Check delivery again.')
    if (only && (!complete || (doubtful.has(only) && !result.has(only)))) throw new IncompleteHistory()
    return result
  }
  async review(profile:string,sid:string,only?:string):Promise<DeliveryReview>{
    const review:DeliveryReview={accepted:[],waiting:[]}
    if(!sid)return review
    const entries=this.journal.evidence(profile,sid)
    if(!entries.length)return review
    const matched=await this.matches(profile,sid,entries,only).catch((error)=>{
      if(only)throw error
      return new Set<string>()
    })
    const now=this.journal.evidence(profile,sid)
    for(const entry of entries){
      const {id,time,admission,cardSource}=entry
      if(only&&id!==only)continue
      if(!now.some(item=>item.id===id&&item.time===time&&item.admission===admission&&item.submitted===entry.submitted))continue
      if(matched.has(id)){
        this.journal.dismiss(id,profile)
        review.accepted.push(id)
      }else if(!cardSource&&!only){
        const payload=await this.journal.draft(profile,id)
        review.waiting.push({payload,time,admission})
      }
    }
    return review
  }
  async check(profile:string,id:string):Promise<'accepted'|'unconfirmed'|'uncertain'> {
    const item=this.journal.list().find(row=>row.profile===profile&&row.id===id)
    if(!item?.sid)return 'uncertain'
    try {
      const result=await this.review(profile,item.sid,id)
      if(result.accepted.includes(id))return 'accepted'
      return this.journal.evidence(profile,item.sid).some(e => e.id === id && e.time === item.time)
        ? 'unconfirmed' : 'uncertain'
    } catch (error) {
      if (error instanceof IncompleteHistory) return 'uncertain'
      throw error
    }
  }
}
