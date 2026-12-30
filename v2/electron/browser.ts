import { say } from './dialogText'
import { trimPages, trackEdits, idlePage, livePageLimit, resumeHistory, type PageActivity } from './browserBudget'
import {SSHPreview} from './sshPreview'
import {sshPreviewTarget} from '../src/shared/ssh'
import type {SSHGateway} from './sshGateway'
import {BrowserLogins} from './browserLogin'
import type {GatewayClient} from '../vendor/hermes/node/gateway-client'
import type {LoginTarget} from '../src/shared/browser'
import { randomUUID,createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import type {ServerRequest} from '../vendor/hermes/json-rpc-channel'
import {pageRequest,pageScript} from './browserPage'
import { blockSessionDownloads, PartitionPool } from './tileWindow'
import {dialog, BaseWindow, session, WebContentsView, type BrowserWindow, type Session } from 'electron'
import {join} from 'node:path'
import type { PageOwner } from '../src/shared/browser'
import { savedURL, browserBounds, browserURL, isLoopbackHost, type BrowserCommand, type BrowserEvent } from '../src/shared/browser'

export function sanitizeApprovalText(raw: string, max = 240) {
  const clean = raw.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

type Tab = PageActivity & {
  find?: { request: number; ticket: string }
  preview?: SSHPreview
  document: number
  version: number
  id: string
  scope: string
  view: WebContentsView
  detached?: BaseWindow
  failedURL?: string
  marks?: boolean
}

// Persistent sign-ins are isolated by gateway and profile. A private workspace
// gets a memory-only session. Neither has the app preload or its permissions.
const configured = new WeakSet<Session>()
const submitted = new WeakSet<Electron.WebContents>()
const navigation = new WeakMap<Electron.WebContents, { request?: number; failed: (url: string) => void }>()
function chatSession(scope: string, directory?:string) {
  const name = createHash('sha256').update(scope).digest('hex')
  const isolated = directory?session.fromPath(directory):session.fromPartition('hq-browser-' + name)
  if (!configured.has(isolated)) {
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_web, _permission, done) => done(false))
    isolated.setDevicePermissionHandler(() => false)
    isolated.setDisplayMediaRequestHandler((_request, done) => done(null))
    // Restoring a POST history as a list of GETs would change its meaning.
    const mainFrame: Electron.WebRequestFilter = { urls: ['<all_urls>'], types: ['mainFrame'] }
    isolated.webRequest.onBeforeRequest(mainFrame, (request, done) => {
      const web = request.webContents
      if (web && request.method !== 'GET') submitted.add(web)
      const load = web && navigation.get(web)
      if (load) load.request = request.id
      done({})
    })
    // A response can fail after Chromium committed its headers. Only report
    // the current main resource, never a subresource or canceled navigation.
    isolated.webRequest.onErrorOccurred(mainFrame, ({ webContents, id, error, url }) => {
      const load = webContents && navigation.get(webContents)
      if (load?.request === id && error !== 'net::ERR_ABORTED') load.failed(url)
    })
    isolated.on('will-download', (event) => event.preventDefault())
    configured.add(isolated)
  }
  return isolated
}

const sshPreviewPool = new PartitionPool('hq-browser-ssh-')
const maxSleepingTabs = 32
const maxRegisteredScopes = 256
const configuredPreview = new WeakSet<Session>()
function acquirePreviewSession() {
  const leased = sshPreviewPool.acquireSync()
  if (!configuredPreview.has(leased.session)) {
    leased.session.setPermissionCheckHandler(() => false)
    leased.session.setPermissionRequestHandler((_web, _permission, done) => done(false))
    leased.session.setDevicePermissionHandler(() => false)
    leased.session.setDisplayMediaRequestHandler((_request, done) => done(null))
    blockSessionDownloads(leased.session)
    configuredPreview.add(leased.session)
  }
  return leased
}

export class ChatBrowser {
  private scopes=new Map<string,{owner:PageOwner;folder?:string;savedFolder:string}>()
  private instantiated=new Map<string,Set<Session>>()
  register(scope:string,owner:PageOwner,root:string,identity:string,signIns:boolean){
    if(!scope||scope.length>100||this.scopes.has(scope))throw Error('Choose a new browser workspace.')
    const savedFolder=join(root,'browser-data',identity)
    this.scopes.set(scope,{owner,savedFolder,folder:signIns?savedFolder:undefined})
    this.pruneScopes()
  }
  private pruneScopes() {
    if (this.scopes.size <= maxRegisteredScopes) return
    const activeScopes = new Set<string>()
    for (const tab of this.tabs.values()) activeScopes.add(tab.scope)
    for (const tab of this.sleeping.values()) activeScopes.add(tab.scope)
    for (const key of this.scopes.keys()) {
      if (this.scopes.size <= maxRegisteredScopes) break
      if (activeScopes.has(key)) continue
      this.scopes.delete(key)
      this.instantiated.delete(key)
    }
  }
  private tabs = new Map<string, Tab>()
  private active?: Tab
  private sleeping = new Map<string, {
    scope: string
    document: number
    history: NonNullable<ReturnType<typeof resumeHistory>>
  }>()
  private trimTimer?: ReturnType<typeof setTimeout>
  private trimming = false
  private trimAgain = false

  private scheduleTrim() {
    if (this.tabs.size <= 4 || this.trimTimer) return
    if (this.trimming) { this.trimAgain = true; return }
    this.trimTimer = setTimeout(() => {
      this.trimTimer = undefined
      void this.trim()
    }, 500)
  }

  private idle(tab: Tab) {
    if (this.active === tab || this.busy.has(tab)) return false
    const web = tab.view.webContents
    return !submitted.has(web) && !web.isDestroyed() && !web.isCrashed() &&
      !web.isLoading() && !web.isCurrentlyAudible() && !web.isDevToolsOpened()
  }

  private async trim() {
    if (this.trimming) return
    this.trimming = true
    try {
      const limit = livePageLimit(process.getSystemMemoryInfo())
      // Showing a tab moves it to the end of the map.
      await trimPages(this.tabs, limit, (tab) => this.idle(tab),
        (tab) => tab.view.webContents.executeJavaScriptInIsolatedWorld(4803, [{ code: idlePage }]),
        ({ id, scope, document, view }) => {
          const web = view.webContents
          const nav = web.navigationHistory
          const history = resumeHistory(nav.getAllEntries(), nav.getActiveIndex(), web.getURL())
          if (!history || (this.ssh && history.entries.some(({ url }) => sshPreviewTarget(url)))) return
          this.sleeping.delete(id)
          this.sleeping.set(id, { scope, document, history })
          while (this.sleeping.size > maxSleepingTabs) {
            const oldest = this.sleeping.keys().next().value
            if (oldest !== undefined) this.sleeping.delete(oldest)
          }
          this.tabs.delete(id)
          web.close()
        })
    } finally {
      this.trimming = false
      if (this.trimAgain) { this.trimAgain = false; this.scheduleTrim() }
    }
  }

  constructor(
    private getWindow: () => BrowserWindow | null,
    private emit: (event: BrowserEvent) => void,
    private account = '',
    private ssh?:()=>SSHGateway,
  ) {}

  private create(id: string, scope: string, initial: string, generation = 0) {
    const privateApp=this.ssh&&sshPreviewTarget(initial)
    let error:string|undefined
    let url=initial
    const preview=privateApp&&this.ssh?new SSHPreview(this.ssh(),initial,()=>{
      if(this.tabs.get(id)!==tab)return
      error='This private preview closed. Enter the address again after reconnecting to SSH.'
      this.hide(tab)
      update()
    }):undefined
    const previewLease = preview ? acquirePreviewSession() : undefined
    const siteSession = previewLease
      ? previewLease.session
      : chatSession(JSON.stringify([this.account, scope]), this.scopes.get(scope)?.folder)
    if (!previewLease) {
      let set = this.instantiated.get(scope)
      if (!set) this.instantiated.set(scope, (set = new Set()))
      set.add(siteSession)
    }
    const view = new WebContentsView({
      webPreferences: {
        session: siteSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        disableDialogs: true,
      },
    })
    const tab:Tab = { preview,document:generation,version:0, id, scope, view }
    this.tabs.set(id, tab)
    const web = view.webContents
    if(preview)preview.bind(web.session,web.id)
    const displayURL=(raw:string)=>preview?preview.original(raw):browserURL(raw)
    web.setAudioMuted(true)
    web.on('media-started-playing', () => { tab.playing = true })
    web.on('media-paused', () => {
      tab.playing = false
      this.scheduleTrim()
    })
    web.on('will-attach-webview', (event) => event.preventDefault())
    web.on('will-frame-navigate', (event) => {
      if (event.isMainFrame && !displayURL(event.url)) event.preventDefault()
    })
    web.on('will-redirect', (event) => {
      if (event.isMainFrame && !displayURL(event.url)) event.preventDefault()
    })
    web.on('will-prevent-unload', (event) => event.preventDefault())

    // Allow one link per recent user gesture, only in the visible tab. Never
    // create an independent native window or forward a form submission as a GET.
    let gesture = 0
    web.on('input-event', (_event, input) => {
      if (['mouseUp', 'gestureTap', 'keyDown', 'rawKeyDown'].includes(input.type)) gesture = Date.now()
      // Covers keyboard edits in custom editors and closed shadow roots.
      if (['keyDown', 'rawKeyDown', 'char'].includes(input.type)) tab.edited = true
    })
    web.setWindowOpenHandler((request) => {
      const open = displayURL(request.url)
      if (open && !request.postBody && this.active === tab && Date.now() - gesture < 1000) {
        gesture = 0
        this.emit({ kind: 'browser', id, open })
      }
      return { action: 'deny' }
    })
    web.on('before-input-event', (event, key) => {
      if (this.active !== tab || key.type !== 'keyDown' || key.isComposing || key.alt) return
      const name = key.key.toLowerCase()
      const primary = process.platform === 'darwin' ? key.meta && !key.control : key.control && !key.meta
      if (primary && (name === 'g' || (!key.shift && (name === 'f' || name === 'r')))) {
        event.preventDefault()
        if (name !== 'r') this.getWindow()?.webContents.focus()
        this.emit({
          kind: 'browser', id,
          shortcut: name === 'f' ? 'find' : name === 'r' ? 'refresh' : key.shift ? 'previous' : 'next',
        })
        return
      }
      if (key.shift) return
      const address = (key.meta || key.control) && name === 'l'
      if (!address && (key.key !== 'Escape' || key.meta || key.control)) return
      event.preventDefault()
      this.getWindow()?.webContents.focus()
      this.emit(address ? { kind: 'browser', id, address: true } : { kind: 'browser', id, escape: true })
    })

    web.on('found-in-page', (_event, result) => {
      if (!result.finalUpdate || !tab.find || tab.find.request !== result.requestId ||
          this.tabs.get(id) !== tab || tab.detached) return
      this.emit({ kind: 'browser', id, match: {
        ticket: tab.find.ticket, ordinal: result.activeMatchOrdinal, count: result.matches,
      } })
    })

    const update = () => {
      if (this.tabs.get(id) !== tab || web.isDestroyed()) return
      const history = web.navigationHistory
      this.emit({
        kind: 'browser',
        id,
        state: {
          url,
          ...(preview?{privateApp:true}:{privateApp:false}),
          title: error ? '' : web.getTitle(),
          detached:!!tab.detached,
          sharing:!!tab.sharing,
          marks:!!tab.marks,
          document:tab.token?tab.document:undefined,
          loading: !error && web.isLoadingMainFrame(),
          back: history.canGoBack(),
          forward: history.canGoForward(),
          error,
        },
      })
    }
    web.on('did-start-navigation', (event) => {
      if (!event.isMainFrame) return
      tab.version++
      tab.document++
      tab.find=undefined
      tab.token=undefined
      this.share(tab,false)
      error = undefined
      tab.failedURL = undefined
      update()
    })
    const committed = () => {
      url = displayURL(web.getURL()) ?? url
      update()
    }
    const markDocument=()=>{
      const token=randomUUID(),version=tab.document
      const code = trackEdits + '\nglobalThis.hqLoginDocument=' + JSON.stringify(token)
      void web.executeJavaScriptInIsolatedWorld(4803,[{code}]).then(()=>{
        if(tab.document===version&&!web.isDestroyed()&&!error){
          tab.token=token
          update()
          this.scheduleTrim()
        }
      }).catch(()=>{})
    }
    web.on('dom-ready',markDocument)
    web.on('did-navigate-in-page',(_e,_url,main)=>{if(main)markDocument()})
    web.on('did-navigate', () => { tab.marks = false; committed() })
    web.on('did-navigate-in-page', committed)
    web.on('page-title-updated', update)
    web.on('did-stop-loading', () => { update(); this.scheduleTrim() })
    const failed = (message: string) => {
      if (this.tabs.get(id) !== tab || error) return
      tab.version++
      tab.document++
      tab.token = undefined
      tab.find = undefined
      this.share(tab, false)
      error = message
      tab.failedURL = url
      tab.detached?.close()
      this.hide(tab)
      update()
    }
    const loadFailed = (target: string) => {
      url = displayURL(target) ?? url
      failed('Couldn’t load this page. Check the address and try again.')
    }
    if (!preview) navigation.set(web, { failed: loadFailed })
    web.on('did-fail-load', (_event, code, _message, target, main) => {
      if (main && code !== -3) loadFailed(target)
    })
    web.on('render-process-gone', () => {
      failed('This tab stopped responding. Reload the page to try again.')
    })
    web.once('destroyed', () => {
      preview?.close()
      if (previewLease) {
        previewLease.session.webRequest.onBeforeRequest(null)
        previewLease.session.webRequest.onBeforeSendHeaders(null)
        previewLease.release()
      }
      if (this.tabs.get(id) === tab) this.tabs.delete(id)
      if (this.active === tab) this.active = undefined
    })
    return { tab, failed }
  }

  private hide(tab: Tab) {
    if (this.active !== tab) return
    const win = this.getWindow()
    if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view)
    tab.view.webContents.setAudioMuted(true)
    this.active = undefined
    this.scheduleTrim()
  }

  private logins=new BrowserLogins()
  async snapshot(target: {id: string; scope: string; document: number; url: string}) {
    const tab = this.tabs.get(target.id)
    const win = this.getWindow()
    if (!tab || !win) throw Error('Open the page in this chat first.')
    const web = tab.view.webContents
    const check = () => {
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || this.active !== tab ||
          tab.scope !== target.scope || tab.document !== target.document || !tab.token ||
          tab.preview || tab.detached || this.busy.has(tab) || web.isDestroyed() ||
          web.isLoadingMainFrame() || web.getURL() !== target.url || !browserURL(target.url))
        throw Error('The page changed. Review it and try again.')
    }
    check()
    const image = await web.capturePage()
    check()
    if (image.isEmpty()) throw Error('No screenshot available. Try again after the page loads.')
    return Uint8Array.from(image.toPNG()).buffer
  }
  async login(target:LoginTarget&{handle:string},connect:(profile:string)=>GatewayClient){
    const tab=this.tabs.get(target.id)
    const owner=tab&&this.scopes.get(tab.scope)?.owner
    if(!tab||!owner||owner.profile.startsWith('room:')||!tab.token||this.busy.has(tab))throw Error('Open this page again before choosing a login.')
    const token=tab.token,web=tab.view.webContents
    const win=this.getWindow()
    const valid=()=>!!win&&!win.isDestroyed()&&win.isVisible()&&!win.isMinimized()&&tab===this.active&&!tab.detached&&!tab.sharing&&
      !web.isDestroyed()&&!web.isLoadingMainFrame()&&tab.token===token&&tab.document===target.document&&
      web.getURL().startsWith('https://')&&new URL(web.getURL()).origin===target.origin
    this.busy.add(tab)
    try{
      tab.edited = true
      return await this.logins.fill(connect(owner.profile),{profile:owner.profile,valid,execute:code=>{
        if(!valid())throw Error()
        const check='globalThis.hqLoginDocument==='+JSON.stringify(token)+'&&location.origin==='+JSON.stringify(target.origin)
        return web.executeJavaScriptInIsolatedWorld(4803,[{code:'('+check+')?('+code+'):null'}])
      }},target.origin,target.handle)
    }finally{this.busy.delete(tab)}
  }
  private busy = new Set<Tab>()
  private share(tab:Tab,enabled:boolean){
    if(!!tab.sharing===enabled)return
    tab.sharing=enabled
    tab.version++
    this.emit({kind:'browser',id:tab.id,sharing:enabled})
  }
  private mark(tab:Tab,marks:boolean){
    if(!!tab.marks===marks)return
    tab.marks=marks
    this.emit({kind:'browser',id:tab.id,marks})
  }
  // The outlines a Bot left on a shared page. Taking them away needs no sharing.
  private async clearMarks(tab:Tab){
    const web=tab.view.webContents,code=pageScript({action:'unpin'},web.getURL())
    const result=await web.executeJavaScriptInIsolatedWorld(4802,[{code}]) as {success?:boolean}|undefined
    if(!result?.success)throw Error('Couldn’t clear the highlights. Reload the page to remove them.')
    if(this.tabs.get(tab.id)===tab)this.mark(tab,false)
  }
  revokeLogin(profile?:string){this.logins.revoke(profile)}
  revoke(profile?:string){
    this.logins.revoke(profile)
    for(const tab of this.tabs.values()){
      if(!profile||this.scopes.get(tab.scope)?.owner.profile===profile)this.share(tab,false)
    }
  }
  async preview(profile:string,frame:ServerRequest){
    if(frame.method==='preview.act'&&frame.params.action==='vault')return this.logins.handle(profile,frame)
    const tab=this.active
    const owner=tab&&this.scopes.get(tab.scope)?.owner
    const session=frame.params.session_id
    if(!tab||!session||owner?.sid!==session||owner.profile!==profile){
      const msg='This window does not show a page in that chat.'
      if(frame.decline)frame.decline(msg)
      else frame.fail(-32601,msg)
      return
    }
    const respond=(value:unknown)=>frame.respond({value:JSON.stringify(value)})
    const fail=(error:string)=>respond({success:false,error})
    const action=pageRequest(frame.method,frame.params)
    const web=tab.view.webContents,win=this.getWindow()
    if(!action||frame.replayed){fail('Choose a supported action on the current page.');return}
    if(!win||!tab.sharing||this.busy.has(tab)||web.isDestroyed()){fail('Ask the user to share the visible page first.');return}
    const version=tab.version,document=tab.document
    const url=web.getURL()
    const live=()=>this.active===tab&&tab.sharing&&tab.version===version&&
      this.getWindow()===win&&!win.isDestroyed()&&win.isVisible()&&!win.isMinimized()&&
      !web.isDestroyed()&&!web.isLoadingMainFrame()&&web.getURL()===url&&!!savedURL(url)
    if(!live()){fail('This page is unavailable.');return}
    const q=action
    this.busy.add(tab)
    try{
      if(['click','type','press','hover','back','forward','reload'].includes(q.action)){
        const start=Date.now()
        const target=sanitizeApprovalText(q.ref||q.selector||'')
        const text=sanitizeApprovalText(q.text||'')
        const key=sanitizeApprovalText(q.key||'',64)
        const host=sanitizeApprovalText(new URL(url).host)
        const step={click:'Click',type:q.submit?'Type “%@” and submit':'Type “%@”',press:'Press %@',hover:'Hover',back:'Go back',forward:'Go forward',reload:'Reload'}[q.action as 'click']
        const detail=say(step,q.action==='type'?text:key)+(target?' · '+target:'')
        const {response}=await dialog.showMessageBox(win,{type:'question',defaultId:0,cancelId:0,buttons:[say('Cancel'),say('Allow once')],
          message:say('Allow this Bot to interact with %@?',host),detail:detail+'\n\n'+say('This may change the page or send information to this site.'),noLink:true})
        if(response!==1||Date.now()-start>40000||!live()){fail('The action was canceled or expired.');return}
      }
      if(q.action==='back'||q.action==='forward'||q.action==='reload'){
        const nav=web.navigationHistory
        if(q.action==='back'&&nav.canGoBack())nav.goBack()
        else if(q.action==='forward'&&nav.canGoForward())nav.goForward()
        else if(q.action==='reload')web.reload()
        else {fail('There is no page in that direction.');return}
        this.share(tab,false)
        respond({success:true,acted:q.action})
        return
      }
      if(q.action==='type'||q.action==='press')tab.edited=true
      const value=await web.executeJavaScriptInIsolatedWorld(4802,[{code:pageScript(q,url)}])
      if((q.action==='pin'||q.action==='hold'||q.action==='unpin')&&(value as {success?:boolean}|undefined)?.success&&tab.document===document)
        this.mark(tab,q.action!=='unpin')
      if(!live()){fail('The visible page changed.');return}
      respond(value)
    }catch{fail('Unable to complete this action on the current page.')}
    finally{this.busy.delete(tab)}
  }

  async forget(profile:string,root:string,identity:string){
    const id=randomUUID()
    this.register(id,{profile},root,identity,true)
    try{await this.clearData(id)}
    finally{
      for(const [key,s] of this.scopes)
        if(s.owner.profile===profile){
          this.scopes.delete(key)
          this.instantiated.delete(key)
        }
    }
  }
  private async clearData(scope:string){
    const root=this.scopes.get(scope)
    if(!root)return
    const sessions=new Set<Session>()
    for(const [key,settings] of this.scopes){
      if(settings.owner.profile!==root.owner.profile)continue
      for(const existing of this.instantiated.get(key) ?? []) sessions.add(existing)
      for(const tab of this.tabs.values())if(tab.scope===key)this.command({action:'close',id:tab.id})
      for(const [id,tab] of this.sleeping)if(tab.scope===key)this.sleeping.delete(id)
    }
    if (existsSync(root.savedFolder)) sessions.add(chatSession('',root.savedFolder))
    const queue = [...sessions]
    const worker = async () => {
      while (queue.length) {
        const site = queue.shift()!
        await site.clearData()
        await site.clearCache()
        await site.clearAuthCache()
        await site.closeAllConnections()
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  }

  command(q: BrowserCommand):void|Promise<void> {
    const { id } = q
    let tab = this.tabs.get(id)
    const sleeping = this.sleeping.get(id)
    if (sleeping && q.action === 'close') {
      this.sleeping.delete(id)
      return
    }
    if (sleeping && q.action === 'show') {
      const win = this.getWindow()
      if (!win || win.isDestroyed() || !browserBounds(q.bounds, win.webContents.getZoomFactor(), win.getContentBounds())) return
      const { scope, document, history } = sleeping
      const restored = this.create(id, scope, history.entries[history.index].url, document + 1)
      tab = restored.tab
      this.sleeping.delete(id)
      void Promise.resolve().then(() => {
        if (this.tabs.get(id) === restored.tab && restored.tab.document === document + 1)
          return restored.tab.view.webContents.navigationHistory.restore(history)
      }).catch((error) => {
        if (error?.code !== 'ERR_ABORTED' && !restored.tab.token && !restored.tab.view.webContents.isDestroyed() &&
            !restored.tab.view.webContents.isLoadingMainFrame())
          restored.failed('Couldn’t restore this page. Check the address and try again.')
      })
    }
    if(q.action==='clearData')return this.clearData(id)
    if(q.action==='bind'){
      const owner=this.scopes.get(id)?.owner
      if(owner&&!owner.sid&&q.sid&&typeof q.sid==='string')owner.sid=q.sid
      return
    }
    if (q.action === 'go') {
      const url = browserURL(q.url)
      if (!url) throw new Error('Enter an HTTP or HTTPS address without a username or password.')
      if (!q.scope || (tab && tab.scope !== q.scope) || (sleeping && sleeping.scope !== q.scope)) throw new Error('This tab belongs to another chat.')
      const local=isLoopbackHost(new URL(url).hostname)
      const targetOrigin=this.ssh&&sshPreviewTarget(url)?.origin
      if(this.ssh&&local&&!targetOrigin)throw Error('Use an HTTP development URL with an explicit port.')
      let reuse=tab
      let bounds
      if(tab&&(tab.preview?.origin!==targetOrigin||tab.preview?.closed)){
        if(tab.detached)throw Error('Return this page to the chat first.')
        if(this.active===tab)bounds=tab.view.getBounds()
        this.command({action:'close',id})
        reuse=undefined
      }
      const target = reuse ?? this.create(id, q.scope, url, sleeping?.document).tab
      this.sleeping.delete(id)
      if(bounds){
        const owner=this.getWindow()
        if(owner&&!owner.isDestroyed()){
          target.view.setBounds(bounds)
          owner.contentView.addChildView(target.view)
          target.view.webContents.setAudioMuted(false)
          this.active=target
        }
      }
      if(target.preview)return target.preview.address(url).then(address=>{
        if(this.tabs.get(id)===target&&!target.preview?.closed)void target.view.webContents.loadURL(address).catch(()=>{})
      })
      // did-fail-load reports load failures, including in-page links and redirects.
      void target.view.webContents.loadURL(url).catch(() => {})
      return
    }
    if (!tab) {
      if (q.action === 'share' && q.enabled) throw Error('Reopen this page before sharing it.')
      return
    }
    const web = tab.view.webContents
    switch (q.action) {
      case 'find': {
        if (tab.detached || !tab.token || tab.document !== q.document || this.active !== tab ||
            typeof q.query !== 'string' || !q.query || q.query.length > 1024 ||
            typeof q.ticket !== 'string' || !q.ticket || q.ticket.length > 64) return
        const request = web.findInPage(q.query, {
          forward: q.step !== 'previous',
          findNext: !q.step || !tab.find,
        })
        tab.find = { request, ticket: q.ticket }
        break
      }
      case 'stopFind':
        if (tab.find && tab.find.ticket === q.ticket) {
          tab.find = undefined
          web.stopFindInPage('clearSelection')
        }
        break
      case 'share':{
        const owner=this.scopes.get(tab.scope)?.owner
        if(q.enabled&&(!tab.token||web.isCrashed()||tab.preview||!owner?.sid||tab.detached||web.isLoadingMainFrame()||web.getURL()!==q.url||!savedURL(q.url)||
           typeof q.document!=='number'||!Number.isFinite(q.document)||tab.document!==q.document||
           this.active&&this.active!==tab))throw Error('Choose the current page of an open chat to share.')
        this.share(tab,q.enabled===true)
        break
      }
      case 'show': {
        const win = this.getWindow()
        if (!win || win.isDestroyed() || tab.detached) return
        const bounds = browserBounds(q.bounds, win.webContents.getZoomFactor(), win.getContentBounds())
        if (this.active && this.active !== tab) this.hide(this.active)
        if (!bounds) return this.hide(tab)
        tab.view.setBounds(bounds)
        if (this.active !== tab) {
          win.contentView.addChildView(tab.view)
          this.active = tab
          this.tabs.delete(id)
          this.tabs.set(id, tab)
          tab.version++
          web.setAudioMuted(false)
        }
        break
      }
      case 'detach': {
        const parent=this.getWindow()
        if(tab.detached||!parent||parent.isDestroyed()||this.active&&this.active!==tab)return
        this.share(tab,false)
        this.hide(tab)
        const display=new BaseWindow({width:1000,height:760,minWidth:380,minHeight:260,title:'Browser · '+(tab.preview?new URL(tab.preview.origin).host:browserURL(web.getURL())?new URL(web.getURL()).host:'HQ Bot')})
        tab.detached=display
        display.contentView.addChildView(tab.view)
        const fit=()=>{const {width,height}=display.getContentBounds();tab.view.setBounds({x:0,y:0,width,height})}
        fit()
        display.on('resize',fit)
        web.setAudioMuted(false)
        const title=()=>{if(!display.isDestroyed())display.setTitle('Browser · '+(tab.preview?new URL(tab.preview.origin).host:browserURL(web.getURL())?new URL(web.getURL()).host:'HQ Bot'))}
        web.on('did-navigate',title)
        display.on('close',()=>{
          display.contentView.removeChildView(tab.view)
          tab.detached=undefined
          if(!web.isDestroyed()){web.off('did-navigate',title);web.setAudioMuted(true)}
          this.emit({kind:'browser',id,detached:false})
          this.scheduleTrim()
        })
        this.emit({kind:'browser',id,detached:true})
        break
      }
      case 'return':tab.detached?.close();break
      case 'clearMarks':return this.clearMarks(tab)
      case 'hide':
        this.hide(tab)
        break
      case 'close':
        tab.preview?.close()
        tab.detached?.close()
        this.hide(tab)
        this.tabs.delete(id)
        web.close()
        break
      case 'focus':
        if (this.active === tab) web.focus()
        break
      case 'back':
        if (web.navigationHistory.canGoBack()) web.navigationHistory.goBack()
        break
      case 'forward':
        if (web.navigationHistory.canGoForward()) web.navigationHistory.goForward()
        break
      case 'reload':
        // Match the error view’s explicit Try again action. Never resubmit
        // the body of a failed form or reuse a previous sharing grant.
        if (tab.failedURL) return this.command({ action: 'go', id, scope: tab.scope, url: tab.failedURL })
        web.reload()
        break
      case 'stop':
        web.stop()
        break
    }
  }

  close() {
    this.logins.revoke()
    this.scopes.clear()
    this.instantiated.clear()
    this.sleeping.clear()
    for (const id of this.tabs.keys()) this.command({ action: 'close', id })
    clearTimeout(this.trimTimer)
    this.trimTimer = undefined
  }
}
