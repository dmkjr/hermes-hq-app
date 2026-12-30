import { randomUUID } from 'node:crypto'
import type {SessionDispatch, SessionList, SessionOffer, OfferedSessionRequest} from '../src/shared/gatewaySessions'
import type {GatewayBot} from '../src/shared/gateways'
import type {Ops} from '../src/shared/types'
import {storedId} from '../src/shared/identity'
import {protectedChat} from '../src/shared/sessionReview'
import {clawFacts, type ClawGroupName} from '../src/shared/clawSessionList'
import {createHistoryAccumulator, type LinkedHistory} from './linkedHistory'
import {OwnerReads, type ReadOwner} from './ownerReads'
import type {ReadBudget} from './gatewaySourceBroker'

type Row = SessionDispatch['row']
type Batch = {items: {bot: GatewayBot; row: Row; chat: LinkedHistory['items'][number]}[]; partial:boolean}
type Source = ReadOwner<Batch> & {bots: GatewayBot[]; writable:boolean; claw:boolean; groups?:()=>Promise<ClawGroupName[]|undefined>}
const changed = 'This gateway changed. Refresh Sessions and try again.'
const maxOffers = 2000

// A page cursor never leaves its adapter or gets reused on another gateway.
export async function readGatewaySessions(bots: GatewayBot[], pages:number, current:()=>boolean,
  main:(profile:string)=>string|undefined, load:(profile:string,cursor?:string)=>Promise<Ops['sessions'][1]>) {
  const batch: Batch = {items:[], partial:false}
  for (const bot of bots) {
    const profile = bot.profile
    const rows = new Map<string,Row>()
    const acc = createHistoryAccumulator(profile, main(profile))
    for (let i=0;i<pages;i++) {
      if (!current()) throw Error(changed)
      const page = await load(profile, acc.next)
      if (!current()) throw Error(changed)
      const next = acc.add(page)
      for (const row of page.sessions) { const sid = storedId(row); if (sid) rows.set(sid,row) }
      if (!next) break
    }
    if (acc.next) batch.partial = true
    for (const chat of acc.items()) {
      const row = rows.get(chat.id)
      if (row && !protectedChat(row)) batch.items.push({bot,row,chat})
    }
  }
  return batch
}

type Offer = {item:SessionOffer; row?:Row; current:()=>boolean}
// Each requesting window has its own set of offers. Only display metadata
// crosses windows. The owner keeps its own draft checks, review and Undo.
export class GatewaySessions {
  private offers = new Map<string,Offer>()
  private revision = 0
  constructor(private resolve:(id:string,pages:number)=>Source|undefined, private budget:ReadBudget) {}
  clear() { this.revision++; this.offers.clear() }
  async list(ids:string[], pages:number, writable:boolean, botChats = false):Promise<SessionList> {
    if (!Number.isInteger(pages) || pages < 1 || pages > 50) throw Error(changed)
    this.clear()
    const revision = this.revision
    const reader = new OwnerReads<Batch>(id=>this.resolve(id,pages),this.budget,'sessions:'+pages)
    const batches = await Promise.all(ids.map(async (id):Promise<{source:Source; value:Batch; current:()=>boolean; groups?:ClawGroupName[]}|undefined>=>{
      const source = this.resolve(id,pages)
      if (!source) return
      if (!source.bots.length) return {source, value:{items:[],partial:false} as Batch,current:()=>true,groups:undefined}
      try {
        // Without its groups the list still shows the chats by kind.
        const [read, groups] = await Promise.all([reader.read(id, source.bots.map(b=>b.profile)),
          source.groups?.().catch(()=>undefined)])
        return {source, ...read, groups}
      } catch { return }
    }))
    if (revision !== this.revision) throw Error(changed)
    const result:SessionList = {rows:[],unavailable:[],partial:false}
    const staged: Offer[] = []
    batches.forEach((batch,index)=>{
      if (!batch?.current()) { result.unavailable.push(ids[index]); return }
      const {source,value,current} = batch
      result.partial ||= value.partial
      if (source.claw) result.claw = {...result.claw, [source.id]: (batch.groups ?? []).slice(0,1000)}
      for (const {bot,chat,row} of value.items) {
        const preview = [row.last_reply, row.preview].find(text => typeof text === 'string' && text.trim())?.slice(0, 600)
        const item:SessionOffer = {
          ticket:randomUUID(), gateway:source.id,
          bot:{profile:bot.profile,name:bot.name,face:bot.face}, sid:chat.id, title:chat.title,
          ...(preview && {preview}),
          time:chat.updated ?? 0, pinned:!!chat.pinned, running:!!chat.running,
          writable:writable && source.writable && !chat.running, deletable:!source.claw,
          ...(source.claw && {claw:clawFacts(row)}), ...(bot.attention===chat.id && {waiting:true}),
        }
        staged.push({item,row,current})
        result.rows.push(item)
      }
      if (botChats && !source.claw) for (const bot of source.bots) {
        if (bot.room) continue
        const item:SessionOffer = {
          ticket:randomUUID(), gateway:source.id,
          bot:{profile:bot.profile,name:bot.name,face:bot.face}, sid:'', title:bot.name, main:true,
          ...(bot.preview && {preview:bot.preview}),
          time:bot.lastActive ?? 0, pinned:false, running:!!bot.chatWorking,
          ...(bot.chatUnread && {unread:true}), writable:false, deletable:false,
        }
        staged.push({item,current})
        result.rows.push(item)
      }
    })
    result.rows.sort((a,b)=>b.time-a.time)
    staged.sort((a,b)=>b.item.time-a.item.time)
    for (const entry of staged.slice(0, maxOffers)) {
      this.offers.set(entry.item.ticket, entry)
    }
    return result
  }
  take({action,ticket}:OfferedSessionRequest, writable:boolean) {
    const offer = this.offers.get(ticket)
    if (!offer || !offer.current()) throw Error(changed)
    const {item,row} = offer
    const profile = item.bot.profile
    // Without a chat ID the owner opens the Bot's main chat.
    const target = {id:item.gateway,profile,...(!item.main && {sid:item.sid})}
    if (action === 'open') {
      this.offers.delete(ticket)
      this.offers.set(ticket, offer)
      return {target}
    }
    if (!row || !writable || !item.writable || !this.resolve(item.gateway,1)?.writable ||
        !['pin','unpin','rename','archive','delete'].includes(action) ||
        (action === 'delete' && !item.deletable)) throw Error(changed)
    this.offers.delete(ticket)
    return {target, edit:{action,profile,row}}
  }
}
