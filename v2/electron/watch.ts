import WS from 'ws'
import { WatchFrames } from './watchFrames'
import {createHmac,randomBytes} from 'node:crypto'
import {record,string} from '../src/shared/identity'
import {browserChoice,browserSessions,oldWatchBase,profileSources,watchBase,watchState,watchFrame,watchWire,
    type BrowserConfig,type BrowserChange,type WatchEvent,type WatchRequest,type WatchState} from '../src/shared/watch'
import {GatewayHttpError,type GatewayHttp} from './gatewayHttp'
import {browserHealth} from '../src/shared/browserSetup'
import type {ConnectPlugin} from './pluginSocket'
import {validProfile} from './connection'

type Active={
  id:string;profile:string;base:string;sessions:Set<string>;viewer:string;activity?:WS;stream?:WS;selected?:string
  state?:WatchState;pendingCopy?:number;frames:WatchFrames;opening?:boolean
}
const ended='This browser session ended. Reconnect to see what’s running.'
const old='Update the browser plugin on this gateway and try again.'

export class WatchBrowser{
  private active?:Active
  private configuring=new Set<string>()
  private viewers=new Map<string,string>()
  private reviewKey=randomBytes(32)
  private pluginBackoffUntil=0
  private pluginBackoffError?:Error
  constructor(private request:GatewayHttp,private dial:ConnectPlugin,private emit:(event:WatchEvent)=>void,
    private readOnly:()=>boolean,private owner:(profile:string)=>string|undefined,private cloudHost:()=>boolean=()=>false){}
  changing(profile:string){return this.configuring.has(profile)||this.active?.profile===profile&&!!this.active.stream}
  // The activity feed is the plugin's cross-device source of truth. Read
  // a fresh list, including sessions outside the currently selected chat.
  async checkViewers(base: string, profile?: string) {
    const socket = await this.dial(base + '/activity', 256000)
    const unavailable = 'Couldn’t verify browser activity. Reconnect before changing the browser.'
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(unavailable), 8000)
        function finish(error?: string) {
          clearTimeout(timer)
          if (error) reject(Error(error))
          else resolve()
        }
        socket.once('close', () => finish(unavailable))
        socket.once('error', () => finish(unavailable))
        socket.on('message', raw => {
          try {
            const packet = record(JSON.parse(raw.toString()))
            if (packet.type === 'ping') return
            if (packet.schema !== 'dispatch-browser.list.v3' || !Array.isArray(packet.browsers))
              return finish(unavailable)
            const held = packet.browsers.map(record).some(row =>
              (!profile || row.profile === profile) &&
              (row.control === 'person' || row.control === 'waiting' ||
                (typeof row.viewers === 'number' && row.viewers > 0)))
            finish(held ? 'Close the browser viewer on the other device before changing this profile.' : undefined)
          } catch { finish(unavailable) }
        })
      })
    } finally {
      socket.terminate()
    }
  }
  /** The add-on's route when this gateway has a version HQ can read. */
  async route(){const found=await this.plugin();return found?.health.setup==='ready'?found.base:undefined}
  private async plugin(){
    if(Date.now()<this.pluginBackoffUntil&&this.pluginBackoffError)throw this.pluginBackoffError
    for(const base of [watchBase,oldWatchBase]){
      try{
        const health=await this.request({profile:'default',path:base+'/health',timeout:8000})
        this.pluginBackoffUntil=0
        this.pluginBackoffError=undefined
        const features=record(health.features)
        return {base,version:string(health.version).slice(0,40),features,health:browserHealth(health)}
      }catch(e){
        if(e instanceof GatewayHttpError&&e.status===404)continue
        if(e instanceof GatewayHttpError&&(e.status===502||e.status===503||e.status===504)){
          this.pluginBackoffUntil=Date.now()+30_000
          this.pluginBackoffError=e
        }
        throw e
      }
    }
  }
  async config(profile:string,change?:BrowserChange,sources=false,review?:string):Promise<BrowserConfig>{
    if(!validProfile(profile))throw Error('Choose an available Bot.')
    if(this.configuring.has(profile))throw Error('Wait for the browser update to finish.')
    const owner=this.owner(profile)
    if(change)this.configuring.add(profile)
    try{
      const found=await this.plugin()
      if(!found||found.health.setup==='missing')return {setup:'missing',cloudHost:this.cloudHost()}
      const {features,base,version}=found
      if(found.health.setup!=='ready')return {version,...found.health}
      const result:BrowserConfig={setup:'ready',version,cloud:features.cloud===true}
      if(features.choice!==true&&features.cloud!==true){
        if(change)throw Error(old)
        return result
      }
      const route={path:base+'/choice',profile,includeDefaultProfile:true}
      let choice
      try{
        choice=browserChoice(profile,await this.request(route))
      }catch(e){
        if(!change&&!sources&&e instanceof GatewayHttpError)return result
        throw e
      }
      if(!choice){
        if(!change&&!sources)return result
        throw Error(old)
      }
      result.choice=choice
      // A profile directory name can be reused for a different signed-in
      // person. Confirm the exact account shown on this Bot and gateway.
      const stamp=(current:typeof choice,source?:unknown)=>createHmac('sha256',this.reviewKey)
        .update(JSON.stringify([owner,profile,base,version,result.cloud,current,source])).digest('hex')
      result.review=stamp(choice)
      if(sources||change?.mode==='copy'||change?.mode==='refresh'){
        if(!choice.changeable||choice.hosted)throw Error('Browser profiles aren’t available on this computer.')
        const profiles=await this.request({profile:'default',path:base+'/chrome-profiles'})
        result.sources=profiles.supported?profileSources(profiles).map(s=>({...s,review:stamp(choice,s)})):[]
        result.reason=string(profiles.reason).slice(0,120)
        // The program that needs Full Disk Access when macOS refuses Chrome's folder.
        result.program=string(profiles.program).replace(/[\x00-\x1f\x7f]/g,'').slice(0,1024)||undefined
      }
      if(!change)return result
      if(this.active?.profile===profile&&this.active.stream)throw Error('Close the browser session before changing its profile.')
      if(this.readOnly()||!choice.changeable&&change.mode!=='takeover')throw Error('This browser is managed elsewhere.')
      const selected=change.mode==='copy'?result.sources?.find(s=>s.id===change.source):undefined
      const stale='The browser profile changed. Review the current profile before trying again.'
      if(!owner||owner!==this.owner(profile)||!review||
         review!==(change.mode==='copy'?selected?.review:result.review))throw Error(stale)
      if(change.mode==='refresh' && !result.sources?.some(s=>
        s.id===choice.source?.id && s.name===choice.source.name && s.account===choice.source.account))throw Error(stale)
      const body:Record<string,unknown>={profile}
      if(change.mode==='copy'&&selected){
        body.mode='copy';body.source=change.source
      }else if(change.mode==='refresh'&&choice.source)body.refresh=true
      else if(change.mode==='takeover'&&choice.takeover)body.take_over=true
      else if(change.mode==='own')body.mode='own'
      else if(change.mode==='cloud'&&result.cloud)body.mode='cloud'
      else if(change.mode==='window'&&!choice.hosted&&typeof change.normal==='boolean')body.window=change.normal?'normal':'hidden'
      else throw Error('This choice is no longer available. Refresh the browser settings.')
      await this.checkViewers(base, profile)
      if (this.readOnly() || this.owner(profile) !== owner || this.active?.profile === profile &&
          (this.active.stream || this.active.opening)) throw Error(stale)
      const next=browserChoice(profile,await this.request({...route,method:'POST',body,timeout:600000}))
      if(!next||this.owner(profile)!==owner||
         (change.mode==='copy' && (next.source?.id!==selected?.id || next.source?.account!==selected?.account))||
         (change.mode==='refresh' && (next.source?.id!==choice.source?.id || next.source?.account!==choice.source?.account)))
        throw Error('Check the current browser before trying again.')
      return {...result,choice:next,review:stamp(next),sources:undefined}
    }finally{if(change)this.configuring.delete(profile)}
  }

  async command(q:WatchRequest){
    if(q.action==='start'){
      if(!validProfile(q.profile)||!/^[a-f0-9-]{36}$/.test(q.id))throw Error('Choose an available Bot.')
      this.close()
      const viewer=this.viewers.get(q.profile)??randomBytes(16).toString('hex')
      this.viewers.set(q.profile,viewer)
      const active:Active={id:q.id,profile:q.profile,base:'',sessions:new Set(),viewer,
        frames:new WatchFrames(packet=>this.send(active,packet))}
      this.active=active
      try{
        const plugin=await this.plugin()
        if(this.active!==active)return
        if(plugin?.health.setup!=='ready')throw Error(old)
        active.base=plugin.base
        const channel=await this.dial(plugin.base+'/activity',256000)
        if(this.active!==active){channel.terminate();return}
        active.activity=channel
        this.monitor(active,channel,packet=>{
          const all=browserSessions(packet,q.profile)
          if(!all)return
          const matched=q.chatOnly&&q.sid?browserSessions(packet,q.profile,q.sid)??[]:[]
          const sessions=matched.length?matched:all
          active.sessions=new Set(sessions.map(s=>s.id))
          if(active.selected&&!active.sessions.has(active.selected))return this.finish(active,ended)
          this.emit({kind:'watch',id:q.id,sessions})
        })
      }catch{this.finish(active,'Couldn’t connect to the browser plugin. Check the gateway and try again.')}
      return
    }
    const active=this.active
    if(!active||active.id!==q.id)return
    if(q.action==='close'){this.close();return}
    if(q.action==='visibility'){
      if(typeof q.visible==='boolean')active.frames.visibility(q.visible)
      return
    }
    if(q.action==='join'){
      if(this.configuring.has(active.profile)||active.opening||active.stream||!active.sessions.has(q.session))return
      active.selected=q.session
      active.opening=true
      try{
        const socket=await this.dial(active.base+'/sessions/'+q.session+'/watch',4198400)
        if(this.active!==active){socket.terminate();return}
        active.stream=socket
        this.monitor(active,socket,p=>this.message(active,p))
        const hello=()=>this.send(active,{type:'hello',viewer:active.viewer})
        if(socket.readyState===WS.OPEN)hello()
        else socket.once('open',hello)
      }catch{this.finish(active,ended)}
      finally{active.opening=false}
      return
    }
    if(q.action!=='send'||active.stream?.readyState!==WS.OPEN)return
    const packet=watchWire(q,active.state,this.readOnly())
    if(!packet)return
    if(q.input.type==='ack')return active.frames.decoded(q.input.seq)
    if(packet.type==='view')return active.frames.resize(packet)
    if(q.input.type==='copy')active.pendingCopy=Date.now()+3000
    this.send(active,packet)
    if(q.input.type==='give')active.state=undefined
  }

  private send(active:Active,data:unknown){
    const socket=active.stream
    if(this.active!==active||socket?.readyState!==WS.OPEN)return
    if(socket.bufferedAmount>1024*1024)return this.finish(active,ended)
    socket.send(JSON.stringify(data))
  }
  private monitor(active:Active,socket:WS,handle:(p:Record<string,unknown>)=>void){
    const watchdog=setTimeout(()=>this.finish(active,'The browser stopped responding. Reconnect to try again.'),45000)
    socket.on('message',raw=>{
      if(this.active!==active)return
      watchdog.refresh()
      try{
        const p=record(JSON.parse(raw.toString()))
        if(p.type==='ping'){if(socket.readyState===WS.OPEN)socket.send('{"type":"pong"}');return}
        handle(p)
      }catch{this.finish(active,'This browser sent an unreadable message.')}
    })
    socket.on('close',()=>{clearTimeout(watchdog);this.finish(active,ended)})
  }
  private message(active:Active,p:Record<string,unknown>){
    const id=active.id
    if(p.type==='ended')return this.finish(active,ended)
    if(p.type==='error')return this.emit({kind:'watch',id,warning:'The browser couldn’t perform that action.'})
    if(p.type==='copied'&&active.pendingCopy&&active.pendingCopy>Date.now()&&active.state?.mine){
      active.pendingCopy=undefined
      return this.emit({kind:'watch',id,copied:string(p.text).slice(0,65536)})
    }
    if(p.type==='state'){
      const state=watchState(p)
      if(!state)return
      if(!state.mine||state.owner!=='person'||state.epoch!==active.state?.epoch)active.pendingCopy=undefined
      if(state.tab!==active.state?.tab||state.epoch!==active.state?.epoch)active.frames.release()
      active.state=state
      this.emit({kind:'watch',id,state})
    }else if(p.type==='frame'){
      const frame=watchFrame(p)
      if(!frame)return this.finish(active,'The browser sent an invalid image. Reconnect to try again.')
      const s=active.state
      if(!s||frame.tab&&frame.tab!==s.tab||frame.epoch!==undefined&&s.epoch!==undefined&&frame.epoch!==s.epoch){
        this.send(active,{type:'ack',seq:frame.seq})
        return
      }
      if(active.frames.receive(frame))this.emit({kind:'watch',id,frame})
    }
  }
  private finish(active:Active,message:string){
    if(this.active!==active)return
    this.close()
    this.emit({kind:'watch',id:active.id,ended:message})
  }
  close(){
    const active=this.active
    this.active=undefined
    if(!active)return
    active.frames.close()
    active.activity?.close()
    const stream=active.stream
    if(!stream)return
    if(stream.readyState===WS.OPEN&&active.state?.mine){
      const limit=setTimeout(()=>stream.terminate(),2000)
      stream.send('{"type":"give"}',()=>{clearTimeout(limit);stream.close()})
    }else stream.close()
  }
}
