import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { InlinePage } from './InlinePage'
import { fitsPage } from '../shared/inlinePage'
import { pageStyle, redraws, rootStyle, schemeStyle, stillStyle, themeLayer, themedPage } from '../shared/pageTheme'
import { usePageThemes } from '../pageTheme'
import { windowHidden } from '../windowVisibility'
import {ProtectedReport} from './ProtectedReport'
import {NativeTile,describeCard} from './NativeTile'
import {TileFeedback} from './TileFeedback'
import { EmailTile } from './EmailTile'
import {embeddedData,useTileData} from './tileData'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { legacyTileFace } from '../shared/dashboard'
import {tileIntent} from '../shared/tileIntent'
import {placeTone} from '../icons/catalog'
import {keyFor,errorText} from '../shared/identity'
import { startDraft, useHQ, get, toast,quickSend } from '../store'
import { Code2, Copy, Download, Share, FileText, Globe, Image, ImagePlus, LayoutDashboard, MoreHorizontal, RefreshCw, Search } from 'lucide-react'
import { FrameFind, SourceFind } from './FrameFind'
import { useTileTalk } from './useTileTalk'
import { clearPicture, savePicture, useTilePicture } from '../tilePictures'
import { tileName, tileOwner, tileReference, tileSource, webLink, type Tile } from '../shared/tiles'
import { Button, Feedback, Menu, Spinner, type Action, type MenuPoint } from './ui'
import { PinnedDocument } from './PinnedDocument'
import { drawnDocument } from '../shared/pictures'
import { isHQ, isRemote } from '../shared/availability'

// A template's document is inert. Keep styles and static markup, strip active
// content and URLs before putting it into an isolated, scriptless frame.
// `links` keeps web links and page anchors aside for a viewer that opens them itself.
export function staticPage(source: string, links = false) {
  const template = document.createElement('template')
  template.innerHTML = source
  const root = template.content
  if(root.querySelector('[data-hq-field]')&&!root.querySelector('script#hq-tile'))embeddedData(root,'Tile')
  const seconds = Number(root.querySelector('meta[name="hq-tile-refresh"]')?.getAttribute('content'))
  const scripted = Array.from(root.querySelectorAll('script')).some(
    (script) =>
      /^(?:module|(?:text|application)\/(?:java|ecma)script)?$/i.test(script.type.trim()) &&
      !script.src && script.textContent?.trim(),
  )
  const hasContent = root.querySelector('img,svg > *,video,button,input,select,textarea,[data-hermes-send]')
  const controls = root.querySelector('button,input,select,textarea,[role=button],canvas,svg')
  const handlers = root.querySelector('[onclick],[oninput],[onchange],[onpointerdown],[onkeydown]')
  const botControls = root.querySelector('[data-hermes-send],[onclick*="hermes." i]')
  const remove =
    'script,iframe,frame,object,embed,link,meta,base,template,form,input,textarea,video,audio,source,foreignObject,animate,animateMotion,animateTransform,set'
  root.querySelectorAll(remove).forEach((el) => el.remove())
  let needsRun = false
  if (scripted && !hasContent) {
    const visible = root.cloneNode(true) as DocumentFragment
    visible.querySelectorAll('style,title,[hidden]').forEach((el) => el.remove())
    needsRun = !!root.querySelector('canvas,svg:empty') || /^(?:loading(?:\s+(?:tile|data))?[. …]*)?$/i.test(visible.textContent?.trim() || '')
  }
  const actions:{label:string;text:string;refresh?:boolean}[]=[]
  for(const el of root.querySelectorAll('[data-hq-control]'))el.removeAttribute('data-hq-control')
  for(const el of root.querySelectorAll('button,a,[role=button],[data-hermes-send]')){
    if(actions.length>=20||el.hasAttribute('disabled')||el.getAttribute('aria-disabled')==='true')continue
    const intent=tileIntent(el.getAttribute('data-hermes-send'),el.getAttribute('onclick'))
    if(!intent)continue
    el.setAttribute('data-hq-control',String(actions.length))
    actions.push({...intent,label:(el.getAttribute('aria-label')||el.textContent?.trim()||'Tile action').slice(0,60)})
  }
  for (const el of root.querySelectorAll('*')) {
    for (const attr of el.getAttributeNames()) {
      const value = el.getAttribute(attr) || ''
      if (links && attr === 'href' && el.localName === 'a' && /^(?:https?:\/\/|#)/i.test(value))
        el.setAttribute('data-hq-link', value)
      if (
        /^on|^(?:srcset|ping|action|formaction|target|autofocus|contenteditable|tabindex|poster|background)$/i.test(
          attr,
        ) ||
        (/^(?:src|href|xlink:href)$/i.test(attr) &&
          !(el.matches('img,image') && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value)))
      ) {
        el.removeAttribute(attr)
      }
    }
    if (el.matches('button,select')) el.setAttribute('disabled', '')
  }
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
  const text =
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '">' +
    '<style>@layer ' + themeLayer + '{:where(html){color-scheme:light dark}}body{margin:0;font:14px system-ui;overflow-wrap:anywhere}*{animation:none!important;transition:none!important}</style>' +
    template.innerHTML
  return {
    text,
    actions,
    needsRun,
    interactive: !botControls && !actions.length && (needsRun || !!handlers || (scripted && !!controls)),
    seconds: Number.isFinite(seconds) && seconds > 0 ? Math.max(30, Math.min(86400, seconds)) : 0,
  }
}

/** A tile's page without its scripts, with what its own html, body and color-scheme tags say, which doesn't survive the reading. */
export function tileDocument(source: string) {
  const page = staticPage(source),
    root = schemeStyle(source) + rootStyle(source)
  return root ? { ...page, text: page.text + '<style>' + root + '</style>' } : page
}

export type TileReading={checked?:number;error?:string;summary?:string;live?:boolean;asOf?:string;seconds?:number}
export function TilePreview({ pin, full = false,protect,reportState,menu }: { pin: Tile; full?: boolean;protect?:(kind?:string)=>void;reportState?:(s:TileReading)=>void
  /** The tile's own menu, for the opened tile. */
  menu?:(e:MouseEvent<HTMLButtonElement>)=>{at:MenuPoint;items:Action[]}|void }) {
  const [options,showMenu]=useState<{at:MenuPoint;items:Action[]}>()
  const [finding,find]=useState(false)
  const [loaded,drew]=useState(0)
  const [sourceView,viewSource]=useState(false)
  const stillFrame=useRef<HTMLIFrameElement>(null)
  const sourceText=useRef<HTMLPreElement>(null)
  const runner=useRef<HTMLDivElement>(null)
  const {talk,dialog}=useTileTalk(pin)
  const [feedback,ask]=useState(false)
  const [commenting,block]=useState(false)
  const [mailSection, activateMail] = useState<number>()
  const selectingMail = mailSection !== undefined
  const editing = commenting || selectingMail
  useLayoutEffect(() => {
    if (!selectingMail || !protect) return
    protect('email selection')
    return () => protect()
  }, [selectingMail, protect])
  const [target,select]=useState('')
  const area = useRef<HTMLDivElement>(null)
  const bot = useHQ((s) => full && s.bots.find((b) => b.id === pin.profile && !b.members))
  const [issue, fail] = useState('')
  const [enabled,enable]=useState(false)
  const [candidate,review]=useState<{index:number;content:string}>()
  const [sending,send]=useState(false)
  const [sent,track]=useState<{sid:string;key:string}>()
  const [receipt,report]=useState('')
  const submitLock=useRef(false)
  const pending=useRef(false)
  const apple=useHQ(s=>s.host?.platform==='darwin')
  const writable=useHQ(s=>s.status==='online'&&!s.host?.readOnly)
  const gateway = useHQ(s => s.host?.gatewayId)
  const running=useHQ(s=>{
    const t=s.threads[keyFor(pin.profile)]
    return !!t&&(t.running||!!t.submitting||!!t.prompts.length||!!t.readonly)
  })
  const result = useTileData(pin)
  const data=result.data
  const preview = result.value
  const page = useMemo(
    () =>
      !data && preview?.type === 'text' && preview.data && /\.html?$/i.test(preview.name)
        ? tileDocument(preview.data)
        : undefined,
    [preview,data],
  )
  // The theme chosen in the app, for every page that leaves its colors to it.
  const { now: theme, sides } = usePageThemes()
  const file = page ? preview?.data : undefined
  const look = useMemo(
    () =>
      file
        ? { style: pageStyle(file, theme, page!.needsRun), dark: theme.dark, card: theme.colors.card }
        : undefined,
    [file, page, theme],
  )
  const still = useMemo(() => (page ? themedPage(page.text, stillStyle(page.text, sides)) : undefined), [page, sides])
  const raw = full && preview?.type === 'text' && /\.html?$/i.test(preview.name) ? preview.data : undefined
  const picture = useTilePicture(pin.id, page && preview?.data ? preview.data : undefined)
  const face = useMemo(() => !full && page?.needsRun && preview?.data && fitsPage(preview.data)
    ? legacyTileFace(preview.data, tileName(pin)) : undefined, [full, page, preview, pin])
  // Opening the tile starts only its first document. Stop, a failed read or a
  // replacement file leaves it stopped until the user runs it or reopens it.
  const [runningSource, run] = useState<string | null>()
  const source = full && page && !result.error && preview?.data && fitsPage(preview.data) ? preview.data : undefined
  if (full && runningSource === undefined && (preview || result.error))
    run(page?.interactive && source ? source : null)
  const interactive = !!source && runningSource === source
  if (runningSource && !interactive) run(null)
  const seconds=data?.seconds??(page?.seconds|| (pin.jobId||result.error ? 30:0))
  useEffect(()=>{
    reportState?.({checked:result.checked,error:result.error,live:!!data?.live,summary:data&&describeCard(data),asOf:data?.asOf,seconds})
  },[result.checked,result.error,data,seconds,reportState])
  useEffect(()=>{
    if(!seconds||candidate||sending||sent||editing||result.loading)return
    const timer=setInterval(()=>{
      if(!windowHidden())result.reload()
    },Math.max(seconds,Math.min(seconds*2**result.failures,3600))*1000)
    return ()=>clearInterval(timer)
  },[seconds,candidate,sending,sent,editing,result.loading,result.failures])
  useEffect(()=>{
    if(sent&&!running){
      track(undefined)
      if(get().threads[sent.key]?.sid===sent.sid){
        result.reload()
        report('Reply received. Preview refreshed.')
        document.dispatchEvent(new CustomEvent('hq-tile-refresh',{detail:pin.id}))
      }
    }
  },[sent,running])
  const held=useRef(false), late=useRef(false)
  const holding=full&&(editing||feedback||!!candidate||sending||!!sent)
  useLayoutEffect(()=>{
    held.current=holding
    if(holding||!late.current)return
    late.current=false
    result.reload()
  },[holding])
  // A running tile keeps its state. It is read again once its Bot has answered it.
  useEffect(()=>{
    function reload(e:Event){
      if((e as CustomEvent).detail!==pin.id)return
      // A comment, a chosen email or a request under review keeps the copy it was made on.
      if(held.current)late.current=true
      else result.reload()
    }
    document.addEventListener('hq-tile-refresh',reload)
    return ()=>document.removeEventListener('hq-tile-refresh',reload)
  },[pin.id])
  const active=enabled&&full&&bot&&writable&&!result.error&&!feedback
  const action=candidate&&page?.actions[candidate.index]
  const locked=sending||running||!!sent||result.loading||!writable
  function interact(el:HTMLIFrameElement){
    const doc=el.contentDocument
    if(!active||!doc||!page||!preview?.data)return
    for(const control of doc.querySelectorAll<HTMLElement>('[data-hq-control]')){
      const index=Number(control.dataset.hqControl)
      if(!page.actions[index])continue
      control.removeAttribute('disabled')
      control.setAttribute('role','button')
      control.tabIndex=0
      control.style.cursor='pointer'
      const request=(event:Event)=>{
        event.preventDefault()
        event.stopPropagation()
        if(!event.isTrusted||submitLock.current||pending.current)return
        if(page.actions[index].refresh){result.reload();return}
        pending.current=true
        report('')
        fail('')
        review({index,content:preview.data!})
      }
      control.addEventListener('click',request)
      if(!control.matches('button'))control.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' ')request(e)})
    }
  }
  function clear(){
    pending.current=false
    review(undefined)
  }
  async function submit(){
    if(!candidate||!action||locked||!bot||submitLock.current)return
    submitLock.current=true
    send(true)
    fail('')
    try{
      const board=await window.hq.call('tiles',{action:'list'})
      const same=board.pins.find(p=>p.id===pin.id&&p.profile===pin.profile&&p.value===pin.value&&p.pinnedAt===pin.pinnedAt)
      if(!same)throw Error('This tile changed. Reopen it before sending.')
      const latest=await window.hq.call('tilePreview',{id:pin.id,profile:pin.profile})
      if(latest.data!==candidate.content||latest.type!=='text')throw Error('The file changed. Refresh the preview before sending.')
      if(!area.current||!pending.current||get().workspace?.page!=='tiles')return
      const receipt=await quickSend(pin.profile,action.text)
      track(receipt)
      report('Updating with '+bot.name+'…')
    }catch(e){fail(errorText(e))}finally{clear();submitLock.current=false;send(false)}
  }
  async function reviewMail(draft: string, signal: AbortSignal) {
    if (!protect || !preview || !area.current) return
    const board = await window.hq.call('tiles', { action: 'list' })
    const approved = () => {
      const state = get()
      return (
        !signal.aborted && area.current && state.workspace?.page === 'tiles' &&
        state.host?.gatewayId === gateway && !state.host?.readOnly &&
        state.status === 'online' && !state.discardWork &&
        !state.prefs.hiddenArtifacts.includes(JSON.stringify([pin.profile, pin.value])) &&
        state.prefs.tilePreviews.includes(board.previewKeys[pin.id]) &&
        tileOwner(state.bots, pin.profile, board)
      )
    }
    const source = tileSource(pin)
    if (!approved() || !board.pins.some((p) => tileSource(p) === source))
      throw Error('This tile is unavailable. Reopen it to check the source.')
    const latest = await window.hq.call('tilePreview', tileReference(pin))
    if (!approved() || latest.type !== 'text' || latest.data !== preview.data)
      throw Error('The tile changed. Clear your selection and refresh before trying again.')
    protect()
    startDraft(pin.profile, draft)
    if (get().workspace?.page === 'tiles') {
      protect('email selection')
      throw Error(get().notice || 'Finish your current draft first.')
    }
  }
  async function keepPicture(){
    if(!runner.current||!source)return
    const frame=runner.current.querySelector('iframe')
    if(!frame)return
    const {x,y,width,height}=frame.getBoundingClientRect()
    try{
      const image=await window.hq.call('tileSnapshot',{profile:pin.profile,id:pin.id,x,y,width,height,exportImage:true})
      if(!image)throw Error('Open the entire preview first.')
      await savePicture(pin.id,source,new Blob([new Uint8Array(image)],{type:'image/png'}))
      fail('')
      run(null)
      toast(uiText('This is now the tile’s picture.'))
    }catch(e){fail(errorText(e))}
  }
  async function snapshot(mode:'copy'|'save'|'share'){
    if(!area.current)return
    const {x,y,width,height}=area.current.getBoundingClientRect()
    try{
      const data=await window.hq.call('tileSnapshot',{profile:pin.profile,id:pin.id,x,y,width,height,exportImage:mode!=='copy'})
      fail('')
      if(mode==='copy'){toast('Copied the tile image.');return}
      if(!data)throw Error('Open the entire preview first.')
      const ok=await window.hq.call('savePhoto',{data:new Uint8Array(data).buffer,name:tileName(pin)+'.png',share:mode==='share'})
      if(ok&&mode==='save')toast('Saved the tile image.')
    }catch(e){fail(errorText(e))}
  }
  // Kept in the menu, so the whole tile still fits a small window for its picture.
  const reading:Action[]=raw&&!interactive&&!feedback&&!active?[
    ...(sourceView||(page&&!page.needsRun)?[{label:uiText('Find on page'),icon:Search,action:()=>find(true)}]:[]),
    {label:sourceView?uiText('Show preview'):uiText('Show source'),icon:Code2,action:()=>{viewSource(!sourceView);find(false)}},
  ]:[]
  let view
  if (result.error && !preview) view = full ? <Feedback {...result} /> : <small>{uiText("Preview unavailable")}</small>
  else if (!preview) view = <Spinner />
  else if (sourceView && raw) view = <pre className="tile-source" ref={sourceText} tabIndex={0}>{raw}</pre>
  else if (data) view = (
    <NativeTile
      data={data}
      full={full}
      comment={full && bot && writable && protect && !selectingMail ? name => { ask(true); select(name) } : undefined}
      email={
        full && bot && !bot.hidden && protect && writable && !feedback && !result.error
          ? (card, index) => (
              <EmailTile
                key={JSON.stringify([gateway, tileSource(pin), card])}
                card={card}
                index={index}
                bot={bot.name}
                activate={activateMail}
                review={reviewMail}
                disabled={result.loading || (selectingMail && mailSection !== index)}
              />
            )
          : undefined
      }
    />
  )
  else if (interactive) view = <div className="tile-runner" ref={runner}><InlinePage source={source} look={look} name={tileName(pin)} talk={writable && bot && protect ? talk : undefined} dismissParentOnEscape /></div>
  else if (!full && picture) view = <img className="tile-picture" draggable={false} src={picture} alt={tileName(pin)} />
  else if (page?.needsRun && preview.data && fitsPage(preview.data))
    view = full ? <small>{uiText("Interactive tile stopped.")}</small> : (
      <InlinePage key={redraws(preview.data) ? preview.data + look?.style : preview.data} source={preview.data} look={look} name={tileName(pin)}
        previewFallback={face ? <NativeTile data={{ cards: [face], seconds: 0 }} full={false} /> :
          <small>{tileName(pin)} · Open to run</small>} />
    )
  else if (page)
    view = (
      <iframe
        ref={stillFrame}
        key={feedback?'comment':active?'interactive':finding?'find':'static'}
        sandbox={active||feedback||finding?'allow-same-origin':''}
        referrerPolicy="no-referrer"
        onLoad={e=>{
          if(finding)drew(n=>n+1)
          if(active)interact(e.currentTarget)
          if(feedback)e.currentTarget.contentDocument?.addEventListener('click',event=>{
            event.preventDefault()
            if(!event.isTrusted)return
            const el=event.target as HTMLElement
            const name=(el.getAttribute('aria-label')||el.innerText||el.textContent||'').trim().slice(0,160)
            if(name)select(name)
          })
        }}
        tabIndex={active?0:-1}
        title={tileName(pin)}
        srcDoc={still}
      />
    )
  else if (full && preview.type === 'other' && (/\.pdf$/i.test(preview.name) || drawnDocument(preview.name)))
    view = <PinnedDocument pin={pin} remote={isRemote(get().host)} />
  else if (preview.type === 'image') view = <img draggable={false} src={preview.data} alt={tileName(pin)} />
  else if (preview.type === 'text') view = <pre>{full ? preview.data : preview.data?.slice(0, 1000)}</pre>
  else if (full && preview.type === 'video') view = <video controls src={preview.data} />
  else if (full && preview.type === 'audio') view = <audio controls src={preview.data} />
  else view = <small>{uiText("No preview for this file")}</small>
  if (!full) return <>{view}{result.error&&preview&&<small className="tile-stale">{uiText("Last available preview")}</small>}</>
  return (
    <>
      {finding&&sourceView&&<SourceFind text={sourceText} close={()=>find(false)}/>}
      {finding&&page&&!interactive&&!sourceView&&<FrameFind loaded={loaded} frame={stillFrame} close={()=>find(false)}/>}
      <div className="tile-document" ref={area}>
        {view}
      </div>
      {result.error&&preview&&<p role="alert">Showing the last available preview. {errorWords(result.error)}</p>}
      {issue && (
        <p className="error" role="alert">
          {issue}
        </p>
      )}
      {receipt&&<p role="status">{receipt}</p>}
      {candidate&&action&&bot&&<div className="tile-confirm" role="group" aria-label={uiText("Review tile request")}>
        <strong>{tileName(pin)} · {bot.name}</strong>
        <p>{action.text}</p>
        <div className="tile-actions">
          <button className="secondary" disabled={sending} onClick={clear} autoFocus>{uiText("Cancel")}</button>
          <button className="primary" disabled={locked} onClick={()=>void submit()}>Send to {bot.name}</button>
        </div>
        {running&&<small>{uiText("Finish the current turn first.")}</small>}
      </div>}
      {source && !feedback && !candidate && !sent && !sending && (
        <div className="tile-actions">
          <small>{uiText("Runs offline. You review any message to its Bot.")}</small>
          <button className="secondary" aria-pressed={interactive} disabled={result.loading && !interactive}
            onClick={() => { enable(false); find(false); viewSource(false); run(interactive ? null : source) }}>
            {interactive ? 'Stop interactive tile' : 'Run interactive tile'}
          </button>
          {interactive&&<button className="secondary" onClick={()=>void keepPicture()}><ImagePlus size={15}/>{uiText('Use as preview')}</button>}
          {!interactive&&picture&&<button className="secondary" onClick={()=>void clearPicture(pin.id).catch(toast)}>{uiText('Remove saved preview')}</button>}
        </div>
      )}
      {!interactive && bot && writable && !feedback && !result.error && !candidate && !!page?.actions.length && (
        <div className="tile-actions">
          <small>{active?'Choose a control in the tile and review the request here.':'Review a request for '+bot.name+' in chat before sending'}</small>
          <button className="secondary" aria-pressed={!!active} disabled={sending} onClick={()=>enable(!enabled)}>{active?'Disable tile controls':'Use tile controls'}</button>
          {!active&&page.actions.map((v, i) => (
            <button
              className="secondary ellipsis"
              key={i}
              title={v.text}
              onClick={() => {
                if(v.refresh){result.reload();return}
                startDraft(pin.profile, v.text)
                if (get().workspace?.page === 'tiles')
                  fail(get().notice || 'Finish this Bot’s unsent chat first.')
              }}
            >
              {v.label}
            </button>
          ))}
        </div>
      )}
      <div className="tile-meta">
        <small>
          {data?(data.live?'Live · ':'Native · '):interactive ? 'Interactive · ' : page ? (active?'Controls enabled · ':'Static preview · ') : ''}
          {isHQ(get().host)&&pin.kind!=='link'?tileName(pin):pin.value}
        </small>
         {!interactive&&bot&&protect&&writable&&!candidate&&!sending&&!sent&&(data||page)&&
          <button className="secondary" aria-pressed={feedback} disabled={editing} onClick={()=>{ask(!feedback);find(false);viewSource(false);select('')}}>{feedback?'Close comments':uiText("Ask Bot")}</button>}
        {preview&&!result.error&&!selectingMail&&<>
          {data&&<ProtectedReport area={area}/>}
          <Button icon={Copy} plain label={uiText("Copy tile as image")} disabled={result.loading} onClick={()=>void snapshot('copy')}/>
          <Button icon={Download} plain label={uiText("Save tile as PNG")} disabled={result.loading} onClick={()=>void snapshot('save')}/>
          {apple&&<Button icon={Share} plain label={uiText("Share tile image")} disabled={result.loading} onClick={()=>void snapshot('share')}/>}
        </>}
        <Button
          icon={RefreshCw}
          plain
          label={uiText("Refresh preview")}
          disabled={result.loading||sending||editing}
          onClick={()=>{clear();report('');result.reload()}}
        />
        {menu&&<Button icon={MoreHorizontal} plain label={uiText("Tile actions")} aria-haspopup="menu" aria-expanded={!!options}
          onClick={e=>{
            const own=options?undefined:menu(e)
            showMenu(!own?undefined:{...own,items:[...reading,...own.items.map((item,i)=>!i&&reading.length?{...item,divider:true}:item)]})
          }}/>}
        {options&&<Menu {...options} close={()=>showMenu(undefined)}/>}
      </div>
      {dialog}
      {feedback&&bot&&protect&&<TileFeedback pin={pin} bot={bot.name} target={target} select={select} protect={protect} block={block}/>}
    </>
  )
}

export function TileFace({ pin, show, reportState }: { pin: Tile; show: boolean;reportState?:(s:TileReading)=>void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, view] = useState(false)
  useEffect(() => {
    if (!show) return
    const watch = new IntersectionObserver(([entry]) => view(entry.isIntersecting))
    watch.observe(ref.current!)
    return () => watch.disconnect()
  }, [show])
  const link = pin.kind === 'link'
  const [Icon, place] = link
    ? [Globe, 'browser'] as const
    : pin.kind === 'image'
      ? [Image, 'artifacts'] as const
      : /\.(?:html?|tile\.json)$/i.test(pin.value)
        ? [LayoutDashboard, 'tiles'] as const
        : [FileText, 'files'] as const
  return (
    <div className="tile-face" aria-hidden="true" inert ref={ref}>
      {!link && show && visible ? (
        <TilePreview pin={pin} reportState={reportState} />
      ) : (
        <>
          <Icon size={32} data-hq-tone={placeTone(place)} />
          <small className="ellipsis">{link ? webLink(pin.value)?.hostname || 'Web link' : pin.label}</small>
        </>
      )}
    </div>
  )
}
