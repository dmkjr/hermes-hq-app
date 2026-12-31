import type {GatewayClient} from '../vendor/hermes/node/gateway-client'
import type {InboxListResult} from '../vendor/hermes/gateway-contract.generated'
import type { Bot, WaitingChats } from '../src/shared/types'
import { quietPreview } from '../src/shared/chatPreview'
import { closedPreview, closedRooms, extraTime, mainActivity, roomCache, savedOrder, type RoomPlace } from './closedRoster'
import {Profiles} from './profiles'
import { errorText } from '../src/shared/identity'
import { gatewayBotFacts } from '../src/shared/gatewayRoster'
import { inboxPage } from '../src/shared/inbox'
import {needsReauth,safePresence,type GatewayPresence,type GatewayMarker} from '../src/shared/gateways'

/** The combined directory receives display labels, Bot photos, counts, placement, last active
 * times and a chat identifier.
 * No account tokens, prompt contents or file grants travel with it. Last messages, roles and
 * group chats join it only while All Gateways Together is on, and are never saved or logged. */
type AgentDirectory = { roster(input: {}, words?: boolean): Promise<Bot[]>; photo?(profile: string): Promise<unknown>
  /** Chats that wait for the person, where the Bots' own list does not say. */
  waiting?(): Promise<WaitingChats>; close(): void }
export type Together = { on(): boolean; places(): ReadonlyMap<string, RoomPlace> | undefined
  /** What this device last read there, from the gateway's own window. */
  marks?(): ReadonlyMap<string, GatewayMarker> | undefined }
/** The broker gives a whole list 7.5 seconds. Everything beside the Bots ends before that. */
const rosterTime = 6500, photoTime = 3000
export class DirectoryReader{
  private rooms = roomCache()
  private clients=new Map<string,GatewayClient>()
  private roster?: Promise<GatewayPresence>
  private flight?: Promise<GatewayPresence>
  private idle?:ReturnType<typeof setTimeout>
  private disposed=false
  constructor(private create:(profile:string)=>GatewayClient,
    private markers?: ReadonlyMap<string, GatewayMarker>,
    private openClaw?: () => AgentDirectory,
    private sleeping: () => boolean = () => false,
    private changes?: {offline():void; reconnected():void; listing?():(names:string[])=>void},
    private photos?: (rows: Bot[], load: (profile: string) => Promise<unknown>, wait: number) => Promise<Map<string, string>>,
    private together?: Together) {}
  private client(profile:string){
    if(this.disposed || this.sleeping())throw Error('Gateway changed.')
    const old=this.clients.get(profile)
    if(old)return old
    const c=this.create(profile)
    this.clients.set(profile,c)
    let lost = false
    c.on?.('exit', () => {
      if (this.disposed || this.clients.get(profile) !== c) return
      lost = true
      this.changes?.offline()
    })
    c.on?.('event', event => {
      if (lost && !this.disposed && this.clients.get(profile) === c && event.type === 'gateway.ready') {
        lost = false
        this.changes?.reconnected()
      }
    })
    c.start()
    c.drain()
    return c
  }
  private async rows():Promise<GatewayPresence>{
    const profiles=new Profiles(()=>this.client('default'),undefined,()=>this.changes?.listing?.())
    // A directory read has no UI owner for incoming chat events or approvals.
    const claw = this.openClaw?.()
    this.current = claw
    const words = !!this.together?.on()
    const began = Date.now()
    let rows: Bot[], pictures: Map<string, string> | undefined
    let order: string[] | undefined
    let live: Awaited<ReturnType<typeof mainActivity>> | undefined
    try {
      rows = claw ? await claw.roster({}, words) : await profiles.list()
      if (!claw) this.mains = new Map(rows.map(b => [b.id, b.session]))
      // Photos, groups and activity share what is left. The Bots never wait for them longer.
      const ends = Math.min(Date.now() + extraTime, began + rosterTime)
      const left = () => ends - Date.now()
      const known = rows
      // The Bots in the list come before the hidden ones.
      const first = [...known.filter(b => !b.hidden), ...known.filter(b => b.hidden)]
      const photos = this.photos?.(first.filter(b => !b.members), async profile => claw ? claw.photo?.(profile)
        : this.client('default').request('profiles.get_asset', {name:profile, asset:'avatar'}), Math.min(photoTime, left()))
      photos?.catch(() => {})
      if (words && !claw) {
        let places: ReadonlyMap<string, RoomPlace> | undefined
        try { places = this.together!.places() } catch { /* Locked secure storage. */ }
        const request = <T>(method: string, params: Record<string, unknown>) => this.client('default').request<T>(method, params)
        const [rooms, activity] = await Promise.all([
          // Without its saved place a hidden group could show, so then no group does. That is so until
          // the gateway's own window has reported once, or while secure storage is locked.
          places ? closedRooms(request, [...profiles.rows.values()], new Map(known.map(b => [b.id, b.name])), this.rooms, left).catch(() => []) : [],
          mainActivity(request, profiles.rows, left()).catch(() => undefined),
        ])
        order = savedOrder(profiles.rows)
        live = new Map([...activity ?? [], ...this.rooms.busy])
        rows = [
          ...known.map(b => ({...b, preview: closedPreview(profiles.rows.get(b.id))})),
          ...rooms.map(b => ({...b, hidden: !!places?.get(b.id)?.hidden, pinned: !!places?.get(b.id)?.pinned})),
        ]
      } else this.rooms = roomCache()
      if (claw?.waiting) live = new Map((await claw.waiting().catch(() => undefined))?.chats.map(({ profile, sid }) => [profile, { attention: sid }]))
      pictures = await photos
    } finally {
      claw?.close()
      if (claw && this.current === claw) this.current = undefined
    }
    const facts = (b:Bot) => ({profile:b.id,name:b.name,working:false,unread:0,
      face:{...b,image:pictures?.get(b.id) ?? (b.members ? b.image : undefined)},...gatewayBotFacts(b,order,words)})
    let marks: ReadonlyMap<string, GatewayMarker> | undefined
    if (words) try { marks = this.together!.marks?.() } catch { /* Locked secure storage. */ }
    const bots=rows.filter(b=>!b.hidden).map(b=>{
      const mark=this.markers?.get(b.id) ?? marks?.get(b.id)
      const preview = profiles.rows.get(b.id)?.canonical_session?.preview
      const unread=mark && mark.mutedUntil<=Date.now() &&
        (mark.unread || (b.unreadAt ?? b.lastActive)>mark.through+1000 && !(preview && quietPreview(preview)))
      return {...facts(b),...live?.get(b.id),unread:unread?1:0}
    })
    return safePresence({state:'online',bots,hidden:rows.filter(b=>b.hidden).map(facts)},true,words)
  }
  private async withInbox(roster:GatewayPresence):Promise<GatewayPresence>{
    if(roster.state!=='online')return roster
    const bots=roster.bots.map(bot=>({...bot}))
    const queue=[...bots]
    await Promise.all([0,1,2].map(async()=>{
      while(queue.length && !this.disposed) {
        const bot=queue.shift()!
        try {
          const result=await this.client(bot.profile).request<InboxListResult>('inbox.list',{limit:40})
          const inbox = inboxPage(result,bot.profile)
          bot.unread=inbox.unread_count
          bot.working=inbox.items.some(item=>item.running)
        } catch { /* A legacy gateway can have a roster without an Inbox. */ }
      }
    }))
    return safePresence({...roster,bots})
  }
  read(rosterOnly=false):Promise<GatewayPresence>{
    if(this.disposed || this.sleeping()){
      this.reset()
      return Promise.resolve({state:'offline' as const,bots:[]})
    }
    clearTimeout(this.idle)
    // A broker owns the lifetime explicitly. Legacy standalone readers retain
    // their idle cap; a broker connection must keep reporting transport loss.
    if (!this.changes) this.idle=setTimeout(()=>this.reset(),90000)
    if(!rosterOnly && this.flight)return this.flight
    // All Gateways can share the roster with the picker. Only All Gateways
    // needs to wait for per-profile inboxes, and it enriches its own copy.
    this.roster??=this.rows().catch((error):GatewayPresence=>{
      this.reset()
      return {state:'offline',bots:[],...(needsReauth(errorText(error)) ? {signedOut:true} : {})}
    }).finally(()=>{this.roster=undefined})
    if(rosterOnly || this.markers || this.openClaw)return this.roster
    this.flight=this.roster.then(rows=>this.withInbox(rows))
      .finally(()=>{this.flight=undefined})
    return this.flight
  }
  /** Each Bot's main chat in the last answer, so that a list of its other chats can leave it out. */
  mains: ReadonlyMap<string, string | undefined> = new Map()
  private current?: AgentDirectory
  private reset(){
    this.current?.close()
    this.current=undefined
    this.clients.forEach(c=>c.kill())
    this.clients.clear()
  }
  close(){
    this.disposed=true
    clearTimeout(this.idle)
    this.reset()
  }
}
