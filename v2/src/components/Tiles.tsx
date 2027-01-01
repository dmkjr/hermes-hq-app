import { keysHere } from '../shared/computer'
import { computerWords } from '../computerText'
import { uiText } from '../shared/localization'
import { onReturn, useFirstMatch } from './useFirstMatch'
import { PageActionField } from './PageActionField'
import { placeTone } from '../icons/catalog'
import {useEffect,useEffectEvent,useLayoutEffect,useRef,useState, type MouseEvent} from 'react'
import {
  ArrowLeft,
  Undo2,
  PanelsTopLeft,
  Briefcase,
  ChartColumn,
  Calendar,
  House,
  Heart,
  Star,
  Zap,
  Globe,
  Inbox,
  Code,
  CircleDollarSign,
  Copy,
  FolderOpen,
  Link,
  Share,
  History,
  Sparkles,
  type LucideIcon,
  ArrowRight,
  CalendarClock,
  Eye,
  EyeOff,
  LayoutDashboard,
  MessageCircle,
  Monitor,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { errorText } from '../shared/identity'
import { tileName, tileOwner, tilePage, tileSource, webLink, type Tile, type TileBoard, type TileChange, type TilePage } from '../shared/tiles'
import type { Bot } from '../shared/types'
import { canOpenWork, isHQ } from '../shared/availability'
import { hqTile } from '../shared/hqTile'
import {get,set,guardWorkspace, navigate, pref, selectBot, toast, useHQ, openOutside } from '../store'
import {openTileWindow} from './TileMonitor'
import {TileGrid,positionChange} from './TileGrid'
import { Button, Dialog, Feedback, Menu, ViewMenu, anchor, keyboardContext, type Action, type MenuPoint } from './ui'
import { useTileBoard } from './tileData'
import { favoriteAction } from './favoriteAction'
import { TileEditor, type TileForm } from './TileEditor'
import { TilePreview } from './TilePreview'
import { useTileMakers } from '../tileMakers'
import { TileRequests } from './TileRequests'
import { workingOn } from './TileMaking'
import { TileUpdates, type UpdateTarget } from './TileUpdates'
import { AddToDesktop } from './AddToDesktop'
import { prepareWidget } from '../tileWidgets'
import { TileVersions } from './TileVersions'
import { keptEvent } from '../tileVersions'
import { openPin } from './ArtifactPins'
import { shareAttachment } from './linkMenu'
import { handedPath } from '../shared/folderPath'
import { attachmentOf } from '../shared/messages'
import { followVersion } from '../tileMakers'
import { copy } from './ui'
import './tiles.css'
const icons: Record<string, LucideIcon> = {
  'rectangle.3.group': LayoutDashboard,
  'chart.bar.fill': ChartColumn,
  'briefcase.fill': Briefcase,
  'house.fill': House,
  calendar: Calendar,
  'dollarsign.circle.fill': CircleDollarSign,
  'chevron.left.forwardslash.chevron.right': Code,
  'heart.fill': Heart,
  'bolt.fill': Zap,
  'star.fill': Star,
  globe: Globe,
  'tray.full.fill': Inbox,
}
function PageIcon({ symbol }: { symbol?: string }) {
  if (!symbol) return null
  const Icon = Object.hasOwn(icons, symbol) ? icons[symbol] : LayoutDashboard
  return <Icon size={15} aria-hidden="true" />
}

type Props = { bot: Bot; protect: (kind?: string) => void }
/** Only a dashboard page has a tile view of its own. Every other file opens in the full viewer. */
const isPage = (pin: Tile) => /\.(?:html?|tile\.json)$/i.test(pin.value)

type Options = { at: MenuPoint; button: HTMLButtonElement; items: Action[] }

export function Tiles({ bot, protect }: Props) {
  const bots = useHQ((s) => s.bots)
  const { board, store, ...resource } = useTileBoard()
  const readOnly=useHQ(s=>s.host?.readOnly)
  // HQ's own Bots keep no versions, and update their tiles from their schedules.
  const hq=useHQ(s=>isHQ(s.host))
  const favorites=useHQ(s=>canOpenWork(s.host,'quick-actions'))
  const [undo,remember]=useState<TileChange>()
  const draggedPage = useRef<string>(undefined)
  const current = useHQ((s) => s.prefs.tilePage)
  const appearance=useHQ(s=>s.prefs.appearance)
  const layout=appearance['hq.artifactPins.view']
  const view=layout==='cards'||layout==='list'?layout:'grid'
  const names=appearance['hq.artifactPins.gridNames']!==false
  const [query, search] = useState('')
  const [scope, onlyBot] = useState('')
  const [finding, setFinding] = useState(false)
  const [description, describe] = useState('')
  const searching = readOnly || finding
  const workspace = useRef<HTMLDivElement>(null)
  const openFirst = useFirstMatch(workspace, query, '.tile-open')
  const [editing, setEditing] = useState(false)
  const [panel, open] = useState<TileForm>()
  const [versions, history] = useState<Tile>()
  const [placing, place] = useState<Tile>()
  const widgets = useHQ(s => !!s.host?.tileWidgets)
  const [updates, schedule] = useState<UpdateTarget>()
  const [revision, bump] = useState(0)
  const [preview, inspect] = useState<Tile>()
  const [options, menu] = useState<Options>()
  const [writing, saving] = useState(false)
  const busy = writing || resource.loading
  const [error, fail] = useState('')
  const hidden=useHQ(s=>s.prefs.hiddenArtifacts)
  const visiblePin=(p:Tile)=>!hidden.includes(JSON.stringify([p.profile,p.value]))
  const approved = useHQ((s) => s.prefs.tilePreviews)
  const shown = new Set(approved)

  // The editor takes over draft protection when the description moves into it.
  const pendingDescription = !!description.trim() && !panel && !preview && !updates
  useLayoutEffect(() => {
    if (!pendingDescription) return
    protect('tile')
    return () => protect()
  }, [pendingDescription, protect])

  useEffect(() => {
    if (resource.value) bump((r) => r + 1)
  }, [resource.value])
  useEffect(() => {
    // Keeping a version updates the pin's number, so the next edit needs the new board.
    document.addEventListener(keptEvent, resource.reload)
    return () => document.removeEventListener(keptEvent, resource.reload)
  }, [resource.reload])
  // A Bot pinned or changed a tile by itself while this page is open.
  const drawn = useTileMakers(s => s.drawn)
  useEffect(() => { if (drawn) resource.reload() }, [drawn])
  const pages = board?.pages ?? []
  const owner = (pin: Tile) => tileOwner(bots, pin.profile, board)
  const quickTile=useHQ(s=>s.quickTile)
  useEffect(()=>{
    if(!quickTile || !board && !resource.error)return
    set({quickTile:undefined})
    const tile=board?.pins.find(p=>p.id===quickTile&&visiblePin(p))
    if(!tile||!owner(tile))return toast('Tile unavailable.')
    if(tile.kind!=='link' && !isPage(tile))showTile(tile)
    else if(tile.kind==='link' || approved.includes(board!.previewKeys[tile.id]))inspect(tile)
    else toast('Enable the preview in Tiles to view this file.')
  },[board,quickTile,resource.error])
  useEffect(() => { if (readOnly) setEditing(false) }, [readOnly])
  const page = pages.find((p) => p.id === current) ?? pages[0]
  const pageRail = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const rail = pageRail.current
    const selected = rail?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!rail || !selected) return
    const reveal = () => {
      const { left, right } = rail.getBoundingClientRect()
      const tab = selected.getBoundingClientRect()
      if (tab.left < left) rail.scrollLeft += tab.left - left
      else if (tab.right > right) rail.scrollLeft += tab.right - right
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(rail)
    observer.observe(selected)
    return () => observer.disconnect()
  }, [page?.id, !!query.trim()])
  const kept = board?.pins.filter(visiblePin) ?? []
  // Only Bots with tiles here are worth choosing. A Bot whose last tile is gone lets go of the filter.
  const scopes = [...new Map(kept.map((pin) => [pin.profile, owner(pin)?.name ?? pin.profile]))].sort((a, b) => a[1].localeCompare(b[1]))
  const chosen = scopes.find(([profile]) => profile === scope)
  const all = chosen ? kept.filter((pin) => pin.profile === scope) : kept
  const q = query.trim().toLocaleLowerCase()
  const pins = all.filter((pin) =>
    q
      ? [tileName(pin), pin.label, owner(pin)?.name, pin.sessionTitle]
          .join(' ')
          .toLocaleLowerCase()
          .includes(q)
      : tilePage(pages, pin) === page.id,
  )
  const files = pins.filter((p) => p.kind !== 'link' && owner(p))
  const visible = files.length > 0 && files.every((p) => shown.has(board!.previewKeys[p.id]))

  function display(items: Tile[], allow: boolean, dashboard: TileBoard) {
    const keep = new Set(approved)
    for (const pin of items) {
      const key = dashboard.previewKeys[pin.id]
      if (allow) keep.add(key)
      else keep.delete(key)
    }
    const active = new Set(Object.values(dashboard.previewKeys))
    pref({ tilePreviews: [...keep].filter((key) => active.has(key)) })
  }

  function addTile() {
    if (busy || readOnly) return
    open({ kind: 'new', description: description.trim() })
    describe('')
  }
  function endSearch() {
    search('')
    setFinding(false)
  }
  function go(id: string) {
    pref({ tilePage: id })
    endSearch()
    fail('')
  }
  function refresh() {
    remember(undefined)
    fail('')
    resource.reload()
  }
  function close() {
    if (!busy)
      guardWorkspace(() => {
        open(undefined)
        schedule(undefined)
        fail('')
      })
  }
  async function save(change: TileChange) {
    if (!board || busy || readOnly) return false
    saving(true)
    fail('')
    try {
      const next = await window.hq.call('tiles', { ...change, at: board.at, expectedRevision: board.revision })
      store(next)
      set(s=>({artifactRevision:(s.artifactRevision??0)+1}))
      let inverse:TileChange|undefined
      if(change!==undo&&(change.action==='edit'||change.action==='move')){
        const before=board.pins.findIndex(p=>p.id===change.id)
        const old=board.pins[before]
        if (old) inverse = change.action === 'move'
          ? { action: 'move', id: old.id, target: next.pins[before].id }
          : { ...positionChange(old, tilePage(pages, old)), restoreIndex: before }
      }
      remember(inverse)
      if(change.action==='pin'||change.action==='batch'||change.action==='live'){
        const added=next.pins.slice(0,change.action==='batch'?change.values.length:1)
        const keys=new Set(added.map(p=>JSON.stringify([p.profile,p.value])))
        if(hidden.some(k=>keys.has(k)))pref({hiddenArtifacts:hidden.filter(k=>!keys.has(k))})
        display(added.filter(p=>p.kind!=='link'),true,next)
        if (change.profile !== scope) onlyBot('')
        go(change.page)
      }
      if(change.action==='unpin')display([],false,next)
      if(change.action==='edit')go(change.page)
      if (change.action === 'page' && !change.id) go(next.pages.at(-1)!.id)
      if (change.action === 'removePage' && change.id === page.id)
        go(next.pages[pages.indexOf(page) - 1]?.id ?? 'main')
      open(undefined)
      schedule(undefined)
      return true
    } catch (e) {
      fail(errorText(e))
      return false
    } finally {
      saving(false)
    }
  }
  function showTile(pin: Tile) {
    if (!owner(pin)) return toast('Bot unavailable.')
    if (pin.kind === 'link') {
      const url = webLink(pin.value)
      if (!url) return toast('This web link cannot be opened.')
      openOutside(url.href)
    } else {
      display([pin], true, board!)
      if (isPage(pin)) inspect(pin)
      else openPin(pin)
    }
  }
  function addToDesktop(pin: Tile) {
    // Choosing this shows the tile here too. Its page is read either way.
    display([pin], true, board!)
    place(pin)
    void prepareWidget(pin).catch(toast)
  }
  async function versionSaved(pin: Tile, version: number, restored?: number) {
    if (restored) void followVersion(pin.id, restored)
    const current = board?.pins.find(p => p.id === pin.id)
    if (current?.version !== version &&
      await save({ action: 'version', id: pin.id, version, expectedSource: tileSource(pin) })) return
    // Restoring the current design can still replace its data.
    document.dispatchEvent(new CustomEvent('hq-tile-refresh', { detail: pin.id }))
    if (current?.version !== version)
      throw Error('The file was saved, but the pin could not be updated. Refresh Tiles to check it.')
  }
  function pageOptions(e: MouseEvent<HTMLButtonElement>, target: TilePage) {
    e.preventDefault()
    if (busy) return
    const button = e.currentTarget
    if (options?.button === button) return menu(undefined)
    const position = pages.indexOf(target)
    const linked = hq ? [] : kept.filter((p) => p.jobId && owner(p) && tilePage(pages, p) === target.id)
    const items: Action[] = [
      { label: uiText("Open dashboard window"), icon: PanelsTopLeft, action: () => void openTileWindow(target.id) },
    ]
    if (!readOnly) {
      items.unshift({ label: uiText("New page"), icon: Plus, action: () => open({ kind: 'page' }) })
      if (linked.length) items.push({
        label: uiText("Page updates"),
        icon: CalendarClock,
        action: () => schedule({ page: target.name, pins: linked }),
      })
      items.push(
        {
          label: uiText("Rename page"), icon: Pencil, divider: true,
          action: () => open({ kind: 'page', page: target }),
        },
        {
          label: uiText("Move page earlier"), icon: ArrowLeft, disabled: position <= 1,
          action: () => void save({ action: 'movePage', id: target.id, target: pages[position - 1].id }),
        },
        {
          label: uiText("Move page later"), icon: ArrowRight, disabled: position <= 0 || position >= pages.length - 1,
          action: () => void save({ action: 'movePage', id: target.id, target: pages[position + 1].id }),
        },
        {
          label: uiText("Remove page"), icon: Trash2, divider: true, danger: true, disabled: target.id === 'main',
          action: () => open({ kind: 'removePage', page: target }),
        },
      )
    }
    menu({ at: anchor(e), button, items })
  }
  function changing(id: string): Action | undefined {
    const req = workingOn(id)
    if (req) return { label: uiText("Changing…"), icon: Sparkles, disabled: !req.sid,
      action: () => void selectBot(req.profile, req.sid) }
  }
  function actions(pin: Tile, index: number): Action[] {
    const html = pin.kind === 'file' && /\.html?$/i.test(pin.value)
    const changeable = html || !!hqTile(pin.value)
    const items:Action[]=[
      ...(pin.kind !== 'link' && board && shown.has(board.previewKeys[pin.id]) ? [
        { label: uiText("Hide preview"), icon: EyeOff, action: () => display([pin], false, board) },
      ] : []),
      ...(widgets && pin.kind === 'file' && /(?:\.html?|\.tile\.json)$/i.test(pin.value) && owner(pin)
        ? [{ label: uiText('Add to Desktop…'), icon: Monitor, action: () => addToDesktop(pin) }] : []),
      { label: uiText("Edit tile"), icon: Pencil, action: () => open({ kind: 'edit', pin }) },
      ...(changeable && owner(pin)
        ? [
            // A second change would race the first, so the menu opens the chat that is working on it.
            changing(pin.id) ?? { label: uiText("Change with Bot"), icon: Sparkles, action: () => open({ kind: 'change', pin }) },
            { label: uiText("Duplicate with Bot"), icon: Copy, action: () => open({ kind: 'duplicate', pin }) },
          ]
        : []),
      ...(html && !hq && owner(pin) ? [{ label: uiText("Versions"), icon: History, action: () => history(pin) }] : []),
      ...((html || pin.jobId) && !hq && owner(pin)
        ? [
            {
              label: pin.jobId ? 'Manage updates' : 'Schedule updates',
              icon: CalendarClock,
              action: () => schedule({ pin }),
            },
          ]
        : []),
      ...(pin.sessionId && owner(pin)
        ? [
            {
              label: uiText("Show in chat"),
              icon: MessageCircle,
              action: () => void selectBot(pin.profile, pin.sessionId),
            },
          ]
        : []),
      ...(pin.kind === 'link'
        ? [{ label: uiText('Copy link'), icon: Link, action: () => void copy(pin.value) }]
        : hqTile(pin.value)
          ? owner(pin) ? [{ label: uiText('Share file…'), icon: Share, action: () => void shareAttachment(attachmentOf(pin.value), pin).catch(toast) }] : []
        : handedPath(pin.value)
          ? [
              ...(owner(pin) ? [{ label: uiText('Share file…'), icon: Share, action: () => void shareAttachment(attachmentOf(pin.value), pin).catch(toast) }] : []),
              { label: uiText('Copy path'), icon: Copy, action: () => void copy(pin.value) },
            ]
          : []),
      ...(pin.jobId && !hq && owner(pin)
        ? [{ label: uiText("Manage jobs"), icon: CalendarClock, action: () => navigate('jobs', pin.profile) }]
        : []),
      {
        label: uiText("Move earlier"), divider: true,
        icon: ArrowLeft,
        disabled: index === 0 || !!q,
        action: () => void save({ action: 'move', id: pin.id, target: pins[index - 1].id }),
      },
      {
        label: uiText("Move later"),
        icon: ArrowRight,
        disabled: index === pins.length - 1 || !!q,
        action: () => void save({ action: 'move', id: pin.id, target: pins[index + 1].id }),
      },
      {
        label: uiText("Remove tile"),
        icon: Trash2,
        danger: true,
        divider: true,
        action: () => open({ kind: 'unpin', pin }),
      },
    ]
    // Favorites belong to this person, so a read-only gateway keeps the choice.
    const favorite=favorites?[favoriteAction({kind:'tile',pin:pin.id,name:tileName(pin)})]:[]
    const kept = ['Versions', 'Show in chat', 'Manage jobs', 'Hide preview', 'Add to Desktop…', 'Copy link', 'Share file…', 'Copy path'].map(label => uiText(label))
    if(readOnly)return [...items.filter(a=>kept.includes(a.label)),...favorite]
    const edit=items.findIndex(a=>a.label===uiText("Edit tile"))
    return items.toSpliced(edit+1,0,...favorite)
  }

  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || !e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || (e.metaKey && e.ctrlKey)) return
    if (panel || preview || versions || updates || options || document.querySelector('dialog[open],[role="menu"]')) return
    if (e.code === 'KeyT') {
      if (busy || readOnly) return
      e.preventDefault()
      return addTile()
    }
    const at = /^Digit([1-9])$/.exec(e.code)
    const target = at && pages[Number(at[1]) - 1]
    if (!target) return
    e.preventDefault()
    go(target.id)
  })
  useEffect(() => {
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  if (!board || !page) return <Feedback {...resource} />
  return (
    <div
      className="tiles-workspace"
      ref={workspace}
      onKeyDown={(e) => {
        // Let the innermost dialog handle Escape before the workspace shortcut.
        if (e.key !== 'Escape') return
        if (panel || preview || placing || versions || updates || options) e.stopPropagation()
        else if (editing) {
          e.stopPropagation()
          setEditing(false)
        } else if (finding) {
          e.stopPropagation()
          endSearch()
        }
      }}
    >
      <div className="tiles-tools">
        {!editing && !searching && (
          <>
            <label className="search-field">
              <Sparkles size={16} />
              <input
                aria-label={uiText("Describe a new tile")}
                placeholder={uiText("Describe a new tile")}
                value={description}
                onChange={(e) => describe(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && description.trim()) {
                    e.preventDefault()
                    addTile()
                  }
                }}
              />
            </label>
            <Button icon={Search} label={uiText("Search all tiles")} onClick={() => setFinding(true)} />
          </>
        )}
        {!editing && searching && <label className="search-field">
          <Search size={16} />
          <input
            type="search"
            autoFocus={finding}
            value={query}
            placeholder={uiText("Search all tiles")}
            aria-label={uiText("Search all tiles")}
            onChange={(e) => search(e.target.value)}
            onKeyDown={onReturn(openFirst)}
          />
          {(finding || query) && <Button label={query ? uiText("Clear search") : 'Close search'} icon={X} plain size={15} onClick={endSearch} />}
        </label>}
        {editing && <span className="tile-edit-help">{uiText("Drag to move or resize. Select a tile to edit it.")}</span>}
        {!editing && view!=='list' && files.length > 0 && (
          <button
            className="pill small"
            aria-pressed={visible}
            title={visible ? computerWords('Hide these previews on this Mac') : computerWords('Remember these previews on this Mac')}
            onClick={() => display(files, !visible, board)}
          >
            {visible ? <EyeOff size={16} /> : <Eye size={16} />}
            {visible ? 'Hide previews' : 'Show previews'}
          </button>
        )}
        {undo&&<Button icon={Undo2} label={uiText("Undo tile change")} disabled={busy||readOnly} onClick={()=>void save(undo)}/>}
        {!editing && <Button icon={RefreshCw} data-page-refresh label={uiText("Refresh tiles")} disabled={busy} onClick={refresh} />}
        {!readOnly && !q && (editing || pins.length > 0) && (
          <button className={editing ? 'primary' : 'secondary'} onClick={() => setEditing(!editing)}>
            {editing ? uiText("Done") : uiText("Edit")}
          </button>
        )}
        {!editing && (
          <button className="primary" title={keysHere('⌥ ⌘ T', get().host?.platform)} disabled={busy || readOnly} onClick={addTile}>
            <Plus size={16} />
            Add Tile
          </button>
        )}
      </div>
      <div role="group" className="tiles-pages" aria-label={uiText("Tile pages")}>
        <div className="tile-page-rail" ref={pageRail}>
          {pages.map((p) => (
            <button
              key={p.id}
              data-tile-page={p.id}
              className="tile-tab"
              title={p.name + (pages.indexOf(p) < 9 && pages.length > 1 ? ' · ' + keysHere('⌥ ⌘ ' + (pages.indexOf(p) + 1), get().host?.platform) : '')}
              aria-pressed={!q && p.id === page.id}
              onClick={() => go(p.id)}
              onContextMenu={(e) => pageOptions(e, p)}
              onKeyDown={keyboardContext}
              draggable={!busy && !readOnly && p.id !== 'main'}
              onDragStart={(e) => {
                draggedPage.current = p.id
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (draggedPage.current) e.preventDefault()
              }}
              onDragEnd={() => { draggedPage.current = undefined }}
              onDrop={(e) => {
                const id = draggedPage.current
                draggedPage.current = undefined
                if (!id || id === 'main') return
                e.preventDefault()
                const target = p.id === 'main' ? pages[1] : p
                if (target && id !== target.id) void save({ action: 'movePage', id, target: target.id })
              }}
            >
              <PageIcon symbol={p.symbol} />
              <span className="ellipsis">{p.name}</span>
            </button>
          ))}
        </div>
        {!editing && (
          <ViewMenu
            as="span"
            label={uiText("Tiles view")}
            title={(view === 'grid' ? uiText("Grid") : view === 'cards' ? uiText("Cards") : uiText("List")) + (chosen ? ' · ' + chosen[1] : '')}
            items={[
              ...['Grid', 'Cards', 'List'].map((label): Action => ({
                label,
                choice: 'radio',
                checked: view === label.toLowerCase(),
                action: () => pref({ appearance: { ...appearance, 'hq.artifactPins.view': label.toLowerCase() } }),
              })),
              ...(view === 'grid' ? [{
                label: uiText("Show tile names"),
                choice: 'checkbox' as const,
                checked: names,
                divider: true,
                action: () => pref({ appearance: { ...appearance, 'hq.artifactPins.gridNames': !names } }),
              }] : []),
              ...(scopes.length > 1 ? [{
                label: uiText('Bots'),
                detail: chosen?.[1] ?? uiText('All Bots'),
                divider: true,
                sub: [['', uiText('All Bots')], ...scopes].map(([profile, name]): Action => ({
                  label: name, choice: 'radio', checked: (chosen?.[0] ?? '') === profile, action: () => onlyBot(profile),
                })),
              }] : []),
            ]}
          />
        )}
        {!q && (
          <Button
            icon={MoreHorizontal}
            label={uiText("Page options")}
            plain
            disabled={busy && !panel && !updates}
            onClick={(e) => pageOptions(e, page)}
          />
        )}
      </div>
      <TileRequests board={board} busy={busy} save={save} refresh={refresh} revision={revision}/>
      {resource.error && <Feedback loading={false} error={resource.error} reload={refresh} />}
      {!panel && !updates && error && <Feedback loading={false} error={error} reload={refresh} />}
      {pins.length > 0 ? (
        <TileGrid view={editing?'grid':view} names={editing||names} pins={pins} pages={pages} owner={owner} show={p=>shown.has(board.previewKeys[p.id])} filter={!!q}
          revision={revision} editing={editing && !readOnly}
          approve={pin => display([pin], true, board)} remove={pin => open({kind: 'unpin', pin})}
          open={editing && !readOnly ? pin => open({kind: 'edit', pin}) : showTile} save={save} busy={busy} readOnly={readOnly} schedule={pin=>schedule({pin})}
          options={(pin,index,e)=>menu(options?.button === e.currentTarget ? undefined : {at:anchor(e,false,true),button:e.currentTarget,items:actions(pin,index)})}/>
      ) : (
        <div role="status" className="library-empty">
          <LayoutDashboard size={30} data-hq-tone={placeTone('tiles')} />
          <h3>{q ? 'No matching tiles' : chosen && kept.some((p) => tilePage(pages, p) === page.id)
            ? uiText('No tiles for %@').replace('%@', () => chosen[1])
            : all.length ? uiText('This page is empty') : 'No tiles yet'}</h3>
          <p>
            {q
              ? 'Try a different name or Bot.'
              : readOnly ? uiText(hq ? 'HQ is read-only on this Mac. Allow changes in Gateways first.' : 'This gateway is read-only.') : hq ? uiText('Add live data or ask a Bot to make one.') : 'Add live data, ask a Bot or choose a file.'}
          </p>
          {!q && !chosen && !readOnly && !hq && (
            <button className="secondary" onClick={() => navigate('files', bot.id)}>
              <FolderOpen size={15} />{uiText('Choose from Files')}
            </button>
          )}
          {!q && chosen && <button className="secondary" onClick={() => onlyBot('')}>{uiText('Show all Bots')}</button>}
          {q && (
            <button className="secondary" onClick={() => search('')}>
              {uiText("Clear search")}
            </button>
          )}
        </div>
      )}
      {options && (
        <Menu
          {...options}
          close={() => {
            menu(undefined)
            options.button.focus({ preventScroll: true })
          }}
        />
      )}
      {placing && <AddToDesktop name={tileName(placing)} close={() => place(undefined)} />}
      {versions && (
        <TileVersions pin={versions} close={() => history(undefined)} refresh={versionSaved} />
      )}
      {updates && (
        <TileUpdates target={updates} close={close} protect={protect} save={save} busy={busy} error={error} />
      )}
      {!editing && !panel && <PageActionField page="tiles" query={query}
        search={text => { search(text); setFinding(!!text) }} first={openFirst}
        create={{ label: 'Describe a new tile', text: description, write: describe, limit: 4000, review: addTile }} />}
      {preview && (
        <Dialog label={tileName(preview)} className="tile-preview" header onClose={() => guardWorkspace(()=>inspect(undefined))}
          footer={widgets && /(?:\.html?|\.tile\.json)$/i.test(preview.value) && preview.kind === 'file' ? <button className="secondary" onClick={() => guardWorkspace(() => { inspect(undefined); addToDesktop(preview) })}>{uiText('Add to Desktop…')}</button> : undefined}>
          <div className="dialog-body">
            <TilePreview key={tileSource(preview)} pin={preview} full protect={protect} menu={(e) => {
              const pin = board.pins.find((p) => p.id === preview.id)
              if (!pin) return toast(uiText('Tile unavailable.'))
              const at = anchor(e, false, true)
              const own = [uiText('Edit tile'), uiText('Remove tile'), uiText('Move earlier'), uiText('Move later')]
              // The page's own places come after the opened tile, so it closes first.
              return { at, items: actions(pin, 0).filter((a) => !own.includes(a.label)).map((a) => ({
                ...a, action: a.action && (() => [uiText('Copy link'), uiText('Copy path'), uiText('Share file…')].includes(a.label)
                  ? a.action!() : guardWorkspace(() => { inspect(undefined); a.action!() })),
              })) }
            }} />
          </div>
        </Dialog>
      )}
      {panel && (
        <TileEditor
          form={panel}
          sourceKey={'pin' in panel?board.previewKeys[panel.pin.id]:undefined}
          initialBot={bot.id}
          initialPage={'pin' in panel ? tilePage(pages, panel.pin) : page.id}
          pages={pages}
          ownerIds={board.ownerIds}
          busy={busy}
          error={error}
          save={save}
          protect={protect}
          close={close}
        />
      )}
    </div>
  )
}
