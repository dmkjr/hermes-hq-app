import { say } from './dialogText'
import { onThisComputer } from '../src/shared/computer'
import {ManagedTiles} from './managedTiles'
import {liveSources,liveTileSource} from '../src/shared/dashboard'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  CanonicalProfilesResult,
  ProfilesConfigureResult,
} from '../vendor/hermes/gateway-contract.generated'
import { record, string } from '../src/shared/identity'
import { safeArtifactPath } from '../src/shared/artifacts'
import {
  tileSizes,
  validPin,
  tilePage,
  sameTile,
  tileSource,
  tileSymbols,
  type TileSnapshot,
  type VersionRequest,
  type VersionResult,
  webLink,
  type Tile,
  type TileBoard,
  type TileChange,
  type TileRequest,
} from '../src/shared/tiles'
import type {RemoteFiles} from './remoteFiles'
import type { ArtifactGrants } from './artifactGrants'
import { versionFiles } from './tile-versions'
import {gatewayVersions} from './remoteVersions'
import type { Files } from './files'
import type { Hermes } from './gateway'

const key = 'hermes-hq-sync.pins'
type Dashboard = Pick<TileBoard, 'pins' | 'pages' | 'at'>
const conflict = 'Tiles changed on another device. Refresh Tiles before trying again.'

// Reject unrecognized data before editing. Preserve fields added by other HQ
// clients, including the job, model, versions and source chat of each tile.
function decode(raw: unknown): Dashboard {
  const envelope = record(raw)
  const data = record(envelope.data)
  const { pages, pins } = data
  if (raw == null) return { at: 0, pins: [], pages: [{ id: 'main', name: 'Main' }] }
  if (
    envelope.v !== 1 ||
    typeof envelope.at !== 'number' ||
    !Number.isFinite(envelope.at) ||
    !Array.isArray(pins) ||
    !pins.every(validPin) ||
    new Set(pins.map((p) => p.id)).size !== pins.length ||
    !Array.isArray(pages) ||
    !pages.every((p) => p && string(p.id) && string(p.name)) ||
    new Set(pages.map((p) => p.id)).size !== pages.length
  ) {
    throw new Error('This HQ dashboard format is unavailable. Your tiles have been left unchanged.')
  }
  const main = pages.find((p) => p.id === 'main') ?? { id: 'main', name: 'Main' }
  return { at: envelope.at, pins, pages: [main, ...pages.filter((p) => p.id !== 'main')] }
}

async function change(board: Dashboard, req: TileChange, profiles: Set<string>, files: Files,remote?:RemoteFiles) {
  const { pages, pins } = board
  const page = (id: string) => {
    const result = pages.find((p) => p.id === id)
    if (!result) throw new Error('Choose an existing page.')
    return result
  }
  const index = (id: string) => {
    const position = pins.findIndex((p) => p.id === id)
    if (position < 0) throw new Error('This tile is no longer available.')
    return position
  }
  switch (req.action) {
    case 'page': {
      const name = string(req.name).trim()
      if (!name || name.length > 60) throw new Error('Choose a page name up to 60 characters.')
      const current = req.id ? page(req.id) : { id: randomUUID(), name, symbol: undefined }
      current.name = name
      if (req.symbol !== undefined && req.symbol !== current.symbol) {
        if (req.symbol === '') delete current.symbol
        else if (typeof req.symbol === 'string' && Object.hasOwn(tileSymbols, req.symbol))
          current.symbol = req.symbol
        else throw new Error('Choose an available page icon.')
      }
      if (!req.id) pages.push(current)
      break
    }
    case 'movePage': {
      if (req.id === 'main' || req.target === 'main') throw new Error('Main is the permanent first page.')
      const from = pages.indexOf(page(req.id)),
        to = pages.indexOf(page(req.target))
      pages.splice(to, 0, ...pages.splice(from, 1))
      break
    }
    case 'job': {
      const pin = pins[index(req.id)]
      if (!profiles.has(pin.profile)) throw new Error('Choose an available Bot.')
      if (req.jobId === undefined) delete pin.jobId
      else if (
        typeof req.jobId === 'string' &&
        /^[\w.-]{1,150}$/.test(req.jobId) &&
        !['.', '..'].includes(req.jobId)
      )
        pin.jobId = req.jobId
      else throw new Error('Choose an existing schedule.')
      break
    }
    case 'version':
    case 'chat': {
      const pin = pins[index(req.id)]
      if (!profiles.has(pin.profile) || pin.kind !== 'file' || tileSource(pin) !== req.expectedSource)
        throw new Error(conflict)
      if (req.action === 'version') {
        if (!Number.isSafeInteger(req.version) || req.version <= 0 || req.version >= 1e8)
          throw new Error('Choose a saved version.')
        pin.version = req.version
      } else {
        if (!string(req.sessionId).trim() || req.sessionId.length > 256 || /[\x00-\x1f]/.test(req.sessionId))
          throw new Error('Open the original tile request.')
        pin.sessionId = req.sessionId
        pin.sessionTitle = string(req.sessionTitle).trim().slice(0, 256)
        pin.chatAt = Date.now() / 1000
      }
      break
    }
    case 'removePage': {
      if (req.id === 'main') throw new Error('Main is the permanent first page.')
      pages.splice(pages.indexOf(page(req.id)), 1)
      for (const pin of pins) if (pin.page === req.id) delete pin.page
      break
    }
    case 'move': {
      const from = index(req.id),
        to = index(req.target)
      pins.splice(to, 0, ...pins.splice(from, 1))
      break
    }
    case 'unpin':
      pins.splice(index(req.id), 1)
      break
    case 'pin':
    case 'edit': {
      if (!Object.hasOwn(tileSizes, req.size)) throw new Error('Choose a tile size.')
      const title = string(req.title).trim()
      if (title.length > 120) throw new Error('Choose a shorter tile name.')
      const target = page(req.page)
      let pin: Tile
      if (req.action === 'edit') {
        const from = index(req.id)
        pin = pins[from]
        if (req.restoreIndex !== undefined) {
          if (!Number.isInteger(req.restoreIndex) || req.restoreIndex < 0 || req.restoreIndex >= pins.length)
            throw new Error(conflict)
          pins.splice(req.restoreIndex, 0, ...pins.splice(from, 1))
        } else if (tilePage(pages, pin) !== target.id) {
          // Native appends to the destination page. Preserve every other page's order.
          const last = pins.findLast((p) => tilePage(pages, p) === target.id)
          if (last) {
            pins.splice(from, 1)
            pins.splice(pins.indexOf(last) + 1, 0, pin)
          }
        }
      } else {
        if (!profiles.has(req.profile)) throw new Error('Choose an available Bot.')
        if (pins.length >= 120) throw new Error('Remove a tile before adding another. HQ supports 120 tiles.')
        const value = string(req.value).trim()
        if (!value || value.length > 4096 || /[\u0000-\u001f]/.test(value))
          throw new Error('Choose a file or a valid web link.')
        const id = req.profile + '\u001f' + value
        if (pins.some((p) => p.id === id)) throw new Error('This Bot already has a tile for this item.')
        const link = webLink(value)
        if (req.link) {
          if (!link) throw new Error('Use an http or https link without a username or password.')
        } else if(remote){
          const ref=remote.check({profile:req.profile,path:value,sid:string(req.sessionId)})
          await remote.stat(ref)
        } else {
          const path = await files.validate(value, req.profile, string(req.sessionId) || undefined)
          if (!safeArtifactPath(path) || !(await stat(path)).isFile()) throw new Error('Choose a regular file.')
        }
        pin = {
          id,
          profile: req.profile,
          value,
          label: link?.hostname ?? basename(value),
          kind: req.link ? 'link' : /\.(png|gif|jpe?g|webp)$/i.test(value) ? 'image' : 'file',
          sessionId: string(req.sessionId),
          sessionTitle: string(req.sessionTitle),
          pinnedAt: Date.now() / 1000,
        }
        pins.unshift(pin)
      }
      pin.size = req.size
      if (title) pin.title = title
      else delete pin.title
      if (target.id === 'main') delete pin.page
      else pin.page = target.id
      break
    }
    default:
      throw new Error('Unknown Tiles action.')
  }
}

export function tileOperations(
  hermes: Pick<Hermes, 'client'>,
  files: Files,
  grants?: ArtifactGrants,
  owner?: () => import('electron').BrowserWindow | null,
  remote?: RemoteFiles,
  tileRoot?: (profile: string) => string | undefined,
  remoteService?: import('./gatewayHttp').GatewayHttp,
  confirmSynced?: (pin: Tile, path: string) => Promise<boolean>,
) {
  // The renderer may only request a pin from the last dashboard we read.
  // These paths are never added to the global chat attachment allowlist.
  let available = new Map<string, Tile>()
  async function tiles(request: TileRequest) {
    const client = hermes.client('default')
    const { profiles } = await client.request<CanonicalProfilesResult>('profiles.list', {
      include_sessions: false,
    })
    const owner = profiles.find((p) => p.name === 'default') ?? profiles.find((p) => p.is_default)
    if (!owner) throw new Error('Connect to the default Hermes profile to load Tiles.')
    const raw = owner.ui_meta?.[key]
    const board = decode(raw)
    let revision = owner.ui_meta_revisions ? owner.ui_meta_revisions[key] ?? 0 : undefined
    const owners = new Set(
      profiles.filter((p) => p.name === 'default' || record(p.ui_meta?.['hermes-bots']).hidden !== true)
        .map((p) => p.name),
    )
    if (request.action !== 'list') {
      // Two clients can write the same wall-clock timestamp. Check the
      // revision the editor saw as well as the precondition on the write.
      if (board.at !== request.at ||
        (request.expectedRevision !== undefined && request.expectedRevision !== revision))
        throw new Error(conflict)
      const remember:(()=>void)[]=[]
      if(request.action==='live'){
        const {source,profile,title,page,size}=request
        const root=tileRoot?.(profile)
        if((!root&&!remoteService)||!owners.has(profile)||!Object.hasOwn(liveSources,source)||!Object.hasOwn(tileSizes,size)||
          !board.pages.some(p=>p.id===page)||typeof title!=='string'||title.length>120||board.pins.length>=120)
          throw Error('Choose a Bot, an available data source and a page with room for a tile.')
        const label=liveSources[source]
        const path='hq-live://'+source+'/'+randomUUID()+'.tile.json'
        board.pins.unshift({profile,id:profile+'\u001f'+path,value:path,kind:'file',title:title.trim()||label,label,
          size,page,sessionId:'',sessionTitle:'',pinnedAt:Date.now()/1000})
      }else{
        if(request.action==='batch'&&(!Array.isArray(request.values)||request.values.length<1||request.values.length>12||
          !request.sessionId||request.values.some(v=>typeof v!=='string'||!/(?:\.html?|\.tile\.json)$/i.test(v))))throw Error('Choose up to 12 dashboard files from the same chat.')
        const changes:TileChange[]=request.action==='batch'?[...request.values].reverse().map(value=>({
          action:'pin',value,link:false,profile:request.profile,page:request.page,size:request.size,title:'',
          sessionId:request.sessionId,sessionTitle:request.sessionTitle
        })):[request]
        for(const op of changes){
          await change(board,op,owners,files,remote)
          if(op.action==='pin'&&!op.link&&grants){
            const pin=board.pins[0]
            const path=await files.validate(pin.value,pin.profile,pin.sessionId||undefined)
            const root=tileRoot?.(pin.profile)
            if(root&&dirname(path)===root&&!pin.title&&path.endsWith('.html')){
              const doc=await new ManagedTiles(root).get(basename(path,'.html')).catch(()=>undefined)
              if(doc?.title)pin.pageTitle=doc.title
            }
            const commit=await grants.prepare(pin,path)
            if(commit)remember.push(commit)
          }
        }
      }
      board.at = Math.max(Date.now(), board.at + 1)
      const data = { ...record(record(raw).data), pins: board.pins, pages: board.pages }
      const saved = { ...record(raw), v: 1, at: board.at, by: 'HQ Bot', data }
      if (Buffer.byteLength(JSON.stringify(saved)) > 60000)
        throw new Error('This dashboard is too large for HQ sync. Remove a tile or shorten its name.')
      const result = await client.request<ProfilesConfigureResult>('profiles.configure', {
        name: owner.name,
        ui_meta: { [key]: saved },
        ...(revision !== undefined ? { ui_meta_expected_revisions: { [key]: revision } } : {}),
      })
      if (result.applied?.ui_meta_conflicts?.[key]) throw new Error(conflict)
      if (!result.ok || !result.applied?.ui_meta) throw new Error('Hermes did not save your tile changes.')
      revision = result.applied.ui_meta_revisions?.[key]
      // A revoked or locked local store must never roll back an acknowledged sync.
      for(const commit of remember)commit()
      if(request.action==='unpin')grants?.forget(request.id)
    }
    available = new Map(board.pins.filter((p) => owners.has(p.profile)).map((p) => [p.id, p]))
    // A synced ID alone is not proof of which Bot/file was approved. Return
    // local opaque keys separately so they never enter the shared document.
    const previewKeys = Object.fromEntries(
      board.pins.map((pin) => [
        pin.id,
        createHash('sha256')
          .update(JSON.stringify(remote && !/^(?:\/|~\/|[a-z][\w+.-]*:)/i.test(pin.value)
            ? [pin.profile, pin.value, pin.sessionId ?? ''] : [pin.profile, pin.value]))
          .digest('hex'),
      ]),
    )
    return { ...board, previewKeys, ownerIds: [...owners], revision }
  }
  function source({ profile, id, expectedSource }: { profile: string; id: string; expectedSource?: string }) {
    const pin = available.get(id)
    if (!pin || pin.profile !== profile || pin.kind === 'link') throw new Error('Select a saved file tile.')
    if (expectedSource !== undefined && expectedSource !== tileSource(pin))
      throw new Error('This tile changed. Refresh Tiles before opening the file.')
    return pin
  }
  function filePath(pin: Tile) {
    const value = pin.value
    if(remote){
      remote.identity({profile:pin.profile,sid:pin.sessionId||'',path:value})
      return value
    }
    const local = value.startsWith('file://')
      ? fileURLToPath(value)
      : value.startsWith('~/')
        ? resolve(homedir(), value.slice(2))
        : value
    if (!isAbsolute(local)) throw new Error('Open this tile’s chat and pin a file with a full path.')
    return local
  }
  async function authorizeLocalTile(pin: Tile, local: string, ref: { profile: string; id: string; expectedSource?: string; quiet?: boolean }, ask = true) {
    if (!safeArtifactPath(local)) throw new Error('This file cannot be opened as a tile.')
    const real = await realpath(local)
    if (real !== local || !safeArtifactPath(real) || !(await stat(real)).isFile())
      throw new Error('Choose a regular local tile file.')
    const granted = await grants?.resolve(pin, local)
    if (granted) return granted
    const validated = await files.validate(local, pin.profile, pin.sessionId || undefined).catch(() => undefined)
    if (validated && validated === real) return validated
    if (!ask) return
    // A read nobody asked for just now never opens a question.
    if (ref.quiet) throw new Error('Open this tile in Tiles first.')
    // A synced pin arriving from another device confers no automatic read
    // permission on this Mac. Require an explicit native confirmation and bind
    // the approved file's identity into ArtifactGrants.
    const approve = confirmSynced ?? (async (target: Tile, filePath: string) => {
      const window = owner?.()
      if (!window || window.isDestroyed()) return false
      const { dialog } = require('electron') as typeof import('electron')
      const clean = (v: string) => v.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, 512)
      const response = await dialog.showMessageBox(window, {
        type: 'question',
        buttons: [say('Cancel'), say('Allow tile')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        message: say('Allow this synced tile for @%@ to read this file?', clean(target.profile)),
        detail: clean(filePath) + '\n\n' + say(onThisComputer('This tile was pinned on another device and has not been approved on this Mac yet.', process.platform)),
      })
      return response.response === 1 && !window.isDestroyed()
    })
    if (!(await approve(pin, real)))
      throw new Error('Select the file from a conversation or the file picker first.')
    const current = source(ref)
    if (tileSource(current) !== tileSource(pin)) throw new Error(conflict)
    if ((await realpath(local)) !== real || !(await stat(real)).isFile() || !safeArtifactPath(real))
      throw new Error('Choose a regular local tile file.')
    const commit = await grants?.prepare(pin, real)
    commit?.()
    return real
  }
  async function tilePreview(ref: { profile: string; id: string; media?:boolean; expectedSource?: string; quiet?: boolean }) {
    const pin=source(ref)
    const live=pin.kind==='file'&&liveTileSource(pin.value)
    if(live){
      const data=JSON.stringify({live,seconds:30})
      const preview={type:'text' as const,name:live+'.tile.json',managedTile:true,data,size:data.length}
      if(live==='usage'&&remote){
        if(!remoteService)throw Error('Connect to the selected gateway.')
        const reply=await remoteService({profile:ref.profile,path:'/api/analytics/usage',query:{days:'7'},includeDefaultProfile:true})
        const totals=record(reply.totals)
        if(!reply.totals&&!Array.isArray(reply.daily))throw Error('Usage data is unavailable.')
        const count=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:0
        const daily=Array.isArray(reply.daily)?reply.daily.slice(-8).map(row=>({
          input:count(record(row).input_tokens),output:count(record(row).output_tokens)
        })):[]
        return {...preview,usage:{days:7,daily,total:{input:count(totals.total_input),output:count(totals.total_output),sessions:count(totals.total_sessions)}}}
      }
      return preview
    }
    const local = filePath(pin)
    if(remote){
      return remote.preview({profile:pin.profile,sid:pin.sessionId||'',path:local},!!ref.media)
    }
    const path = (await authorizeLocalTile(pin, local, ref))!
    if (files.hasCustomLimit()) files.checkSize((await stat(path)).size)
    const preview=await files.inspectTile(path,!!ref.media)
    // Only local documents in the selected Bot's managed directory may
    // request Hermes usage or job data. A shared file cannot opt itself in.
    if(dirname(path)===tileRoot?.(ref.profile))return {...preview,managedTile:true}
    return preview
  }
  // Hermes saves a page by moving a new file into place, which ends the tile's own approval. The page can still be
  // copied beside itself on the word of this Bot's chats, as pageVersions does. Its preview stays closed.
  async function rewritten(pin: Tile, local: string, error: unknown) {
    const seen = error instanceof Error && error.message.startsWith('This file changed.') &&
      await files.validate(local, pin.profile).catch(() => undefined)
    if (seen !== local) throw error
    return seen
  }
  // One keep at a time for each tile, so the copy made before a change lands before the one made after it.
  const keeping = new Map<string, Promise<unknown>>()
  function keepVersion(req: Extract<VersionRequest, { action: 'keep' }>) {
    const work = (keeping.get(req.id) ?? Promise.resolve()).then(() => keepNow(req))
    const settled = work.then(() => {}, () => {}).finally(() => {
      if (keeping.get(req.id) === settled) keeping.delete(req.id)
    })
    keeping.set(req.id, settled)
    return work
  }
  async function keepNow(req: Extract<VersionRequest, { action: 'keep' }>): Promise<VersionResult> {
    // Its new chat can take the tile over while the page is copied. It is still the same page.
    const held = available.get(req.id)
    const pin = source(held && sameTile(tileSource(held), req.expectedSource) ? { ...req, expectedSource: undefined } : req)
    const original = tileSource(pin)
    const same = (now?: Tile) => !!now && sameTile(tileSource(now), original)
    const path = filePath(pin)
    const unused = async () => false
    const attempt = async () => {
      if (remote)
        return gatewayVersions(remote, { profile: req.profile, path, sid: pin.sessionId || '' }, req, unused,
          () => same(available.get(req.id)))
      // A background save never asks for access. A tile not yet allowed on this Mac is left alone.
      const authorized = await authorizeLocalTile(pin, path, req, false).catch((error) => rewritten(pin, path, error))
      return authorized ? versionFiles(authorized, req, unused)
        : { current: 0, versions: [], revision: '', changed: true, cancelled: true }
    }
    let result: VersionResult
    for (let i = 0; ; i++) {
      try {
        result = await attempt()
        break
      } catch (error) {
        // The file or its history moved while it was read. Look again.
        if (i >= 2 || !(error instanceof Error && error.message.includes('its history changed'))) throw error
        await new Promise((done) => setTimeout(done, 250))
      }
    }
    if (result.current > 0) {
      // The version that shows is also on the synced pin. A lost race is corrected by the next look.
      for (let i = 0; i < 2; i++) {
        const board = await tiles({ action: 'list' })
        const now = board.pins.find((p) => p.id === req.id)
        if (!now || now.version === result.current || !same(now)) break
        try {
          await tiles({ action: 'version', id: req.id, expectedSource: tileSource(now), version: result.current,
            at: board.at, expectedRevision: board.revision })
          break
        } catch (error) {
          if (!(error instanceof Error && error.message === conflict)) throw error
        }
      }
    }
    return result
  }
  async function tileVersions(req: VersionRequest) {
    if (req.action === 'keep') return keepVersion(req)
    const pin = source(req)
    const path = filePath(pin)
    const original = tileSource(pin)
    const confirm = async (file: string, number?: number) => {
      if (!await confirmation(req)(file, number)) return false
      // A second client can unpin, replace or disable the source during review.
      await tiles({ action: 'list' })
      if (tileSource(source(req)) !== original) throw new Error(conflict)
      return true
    }
    if(remote){
      const sid=pin.sessionId||''
      const ref={profile:req.profile,path,sid}
      return gatewayVersions(remote,ref,req,confirm,()=>tileSource(source(req))===original)
    }
    const authorized = (await authorizeLocalTile(pin, path, req))!
    if (req.action !== 'restore') return versionFiles(authorized, req, confirm)
    const granted = await grants?.resolve(pin, path)
    const result = await versionFiles(authorized, req, confirm)
    // A restore puts a new file in place, which ends the tile's approval. It passes on to the very copy the person
    // confirmed: the file is identified first, then its words are checked, so nothing written since can inherit it.
    if (granted && !result.cancelled && tileSource(source(req)) === original) {
      const approve = await grants?.prepare(pin, path)
      if (createHash('sha256').update(await readFile(path, 'utf8')).digest('hex') === req.digest) approve?.()
    }
    return result
  }
  async function pageVersions(req:VersionRequest){
    if(req.action==='keep')throw Error('Select a saved file tile.')
    // An unpinned page must already have been chosen or opened in chat.
    // Its version directory never becomes a general folder grant.
    if(remote){
      const current=()=>remote.opened?.page(req.sourceId||'',req.profile,req.id)
      const ref=current()
      if(!ref)throw Error('Open a gateway page first.')
      return gatewayVersions(remote,ref,req,confirmation(req),()=>current()===ref)
    }
    const path=await files.validate(req.id,req.profile)
    if(!safeArtifactPath(path)||!/\.html?$/i.test(req.id)||!/\.html?$/i.test(path))throw Error('Select an HTML page.')
    return versionFiles(path,req,confirmation(req))
  }
  function confirmation(req:VersionRequest){
    return async(path:string,number?:number)=>{
      const { dialog } = require('electron') as typeof import('electron')
      const window=owner?.()
      if(!window||window.isDestroyed())throw Error('Reopen the page first.')
      const response = await dialog.showMessageBox(window,{
        type: 'question',
        buttons: [say('Cancel'), say(number ? 'Restore version' : 'Save version')],
        defaultId: 0,
        cancelId: 0,
        message: number ? say('Replace this file with version %@?', String(number)) : say('Save a version of this tile?'),
        detail:
          (remote?say('On the gateway · %@',req.profile)+'\n':'')+path +
          '\n\n' +
          (number ? say('Restoring also replaces live data with the saved data.') + ' ' : '') +
          say('History is stored in a .versions folder next to this file.'),
      })
      return response.response === 1 && !window.isDestroyed()
    }
  }
  async function tileSnapshot(req: TileSnapshot) {
    filePath(source(req))
    const { clipboard, ClipboardItem } = require('electron') as typeof import('electron')
    // Only capture the window whose main frame owns this call. A different
    // account (or a detached player) may now be in front.
    const window = owner?.()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) throw new Error('Open a tile first.')
    const scale = window.webContents.getZoomFactor()
    const [x, y, width, height] = [req.x, req.y, req.width, req.height].map((n) => Math.round(n * scale))
    const bounds = window.getContentBounds()
    if (
      ![x, y, width, height].every(Number.isFinite) ||
      x < 0 ||
      y < 0 ||
      width < 1 ||
      height < 1 ||
      x + width > bounds.width + 1 ||
      y + height > bounds.height + 1
    )
      throw new Error('Show the entire preview before copying.')
    const image = await window.webContents.capturePage({ x, y, width, height })
    if (image.isEmpty()) throw new Error('This tile could not be copied.')
    if(req.exportImage)return new Uint8Array(image.toPNG())
    const png = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': png })])
  }
  return { tiles, tilePreview, tileVersions, pageVersions, tileSnapshot }
}
