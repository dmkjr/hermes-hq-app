import { say } from './dialogText'
import { BrowserWindow, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { TileWindowEvent, WindowRequest } from '../src/shared/tileWindow'

export function allowedTileRequest(raw: string, rootDir: string) {
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'file:') return false
  try {
    const filePath = resolve(fileURLToPath(url))
    const root = resolve(rootDir)
    return filePath === root || filePath.startsWith(root + sep)
  } catch {
    return false
  }
}

export function allowedDesktopFile(url: string, type: string, entry: string) {
  if (type === 'mainFrame') return url === pathToFileURL(entry).href
  if (type === 'subFrame') return false
  return allowedTileRequest(url, dirname(entry))
}

type PooledSlot = {
  name: string
  session: Electron.Session
  cleaning?: Promise<void>
}

const downloadBlocked = new WeakSet<Electron.Session>()

export function blockSessionDownloads(site: Electron.Session) {
  if (downloadBlocked.has(site)) return
  downloadBlocked.add(site)
  site.on('will-download', (event) => event.preventDefault())
}

export async function scrubSession(site: Electron.Session) {
  await Promise.allSettled([
    typeof site.clearData === 'function' ? site.clearData() : Promise.resolve(),
    typeof site.clearStorageData === 'function' ? site.clearStorageData() : Promise.resolve(),
    typeof site.clearCache === 'function' ? site.clearCache() : Promise.resolve(),
    typeof site.clearAuthCache === 'function' ? site.clearAuthCache() : Promise.resolve(),
    typeof site.closeAllConnections === 'function' ? site.closeAllConnections() : Promise.resolve(),
  ])
}

/**
 * Bounded reusable non-persistent Chromium StoragePartition pool.
 * Electron has no session.destroy(), so minting a fresh UUID partition per open leaks native memory forever.
 * Slots are never shared concurrently and are scrubbed on release before reuse.
 */
export class PartitionPool {
  private free: PooledSlot[] = []
  private total = 0
  constructor(
    private prefix: string,
    private minDistinct = 1,
  ) {}

  async acquire(): Promise<{ name: string; session: Electron.Session; release: () => void }> {
    let slot: PooledSlot
    if (this.free.length > 0 && this.total >= this.minDistinct) {
      slot = this.free.shift()!
    } else {
      this.total++
      const name = this.prefix + randomUUID()
      slot = { name, session: session.fromPartition(name, { cache: false }) }
    }
    if (slot.cleaning) {
      await slot.cleaning
      slot.cleaning = undefined
    }
    let released = false
    const release = () => {
      if (released) return
      released = true
      const cleaning = scrubSession(slot.session).finally(() => {
        if (slot.cleaning === cleaning) slot.cleaning = undefined
      })
      slot.cleaning = cleaning
      this.free.push(slot)
    }
    return { name: slot.name, session: slot.session, release }
  }

  acquireSync(): { name: string; session: Electron.Session; release: () => void } {
    const idx = this.total >= this.minDistinct ? this.free.findIndex((s) => !s.cleaning) : -1
    let slot: PooledSlot
    if (idx >= 0) {
      slot = this.free.splice(idx, 1)[0]
    } else {
      this.total++
      const name = this.prefix + randomUUID()
      slot = { name, session: session.fromPartition(name, { cache: false }) }
    }
    let released = false
    const release = () => {
      if (released) return
      released = true
      const cleaning = scrubSession(slot.session).finally(() => {
        if (slot.cleaning === cleaning) slot.cleaning = undefined
      })
      slot.cleaning = cleaning
      this.free.push(slot)
    }
    return { name: slot.name, session: slot.session, release }
  }
}

const tileWindowPool = new PartitionPool('hq-tile-window-')

export class TileWindow {
  private current?: { id: string; window: BrowserWindow; generation: number; visible: boolean }
  constructor(private emit: (event: TileWindowEvent) => void) {}

  private report() {
    if (!this.current) return
    const { id, visible, generation } = this.current
    this.emit({ id, state: visible ? 'visible' : 'hidden', generation })
  }

  clear() {
    const child = this.current
    this.current = undefined
    if (child && !child.window.isDestroyed()) child.window.destroy()
  }
  async apply(request: WindowRequest) {
    if (request.action === 'open') {
      this.clear()
      const rendererDir = resolve(__dirname, '../renderer')
      const entryFile = join(rendererDir, 'tiles.html')
      const entryURL = pathToFileURL(entryFile).href
      const { session: isolated, release } = await tileWindowPool.acquire()
      isolated.setPermissionCheckHandler(() => false)
      isolated.setPermissionRequestHandler((_web, _permission, reply) => reply(false))
      isolated.setDevicePermissionHandler(() => false)
      isolated.setDisplayMediaRequestHandler((_request, reply) => reply(null))
      blockSessionDownloads(isolated)
      isolated.webRequest.onBeforeRequest((details, done) => {
        done({ cancel: !allowedTileRequest(details.url, rendererDir) })
      })
      const window = new BrowserWindow({
        title: say('Tiles'),
        width: 960,
        height: 720,
        minWidth: 380,
        minHeight: 360,
        show: false,
        autoHideMenuBar: true,
        webPreferences: {
          session: isolated,
          preload: join(__dirname, 'tile-feed.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          webviewTag: false,
          disableDialogs: true,
          devTools: false,
          spellcheck: false,
        },
      })
      const child = { id: request.id, window, generation: 0, visible: false }
      this.current = child
      // The owner can be minimized on another display. Only the presentation
      // window and its own sandboxed preload know whether anyone can see it.
      let occluded = false
      let shown = false
      let minimized = false
      const sync = () => {
        if (this.current !== child || window.isDestroyed()) return
        const visible = shown && !minimized && !occluded
        if (child.visible === visible) return
        child.visible = visible
        child.generation++
        if (!visible && !window.webContents.isDestroyed()) window.webContents.send('hq:tile-page', null)
        this.report()
      }
      // On macOS hide can fire before isVisible() changes. Use the event
      // itself for native state, separately from renderer occlusion.
      window.on('show', () => { shown = true; sync() })
      window.on('hide', () => { shown = false; sync() })
      window.on('minimize', () => { minimized = true; sync() })
      window.on('restore', () => { minimized = false; shown = true; sync() })
      // macOS can order a window out without delivering either hide or a
      // visibilitychange to the page. Reconcile locally, without polling the
      // report or its gateway. Only the detached dashboard owns this timer.
      const visibilityCheck = setInterval(() => {
        if (this.current !== child || window.isDestroyed()) return
        shown = window.isVisible()
        minimized = window.isMinimized()
        sync()
      }, 2500)
      visibilityCheck.unref()
      window.webContents.ipc.on('hq:tile-visible', (_event, visible) => {
        occluded = visible !== true
        sync()
      })
      window.webContents.on('render-process-gone', () => {
        if (!window.isDestroyed()) window.destroy()
      })
      window.on('page-title-updated', (e) => e.preventDefault())
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-attach-webview', (e) => e.preventDefault())
      window.webContents.on('will-navigate', (e) => e.preventDefault())
      window.webContents.on('will-redirect', (e) => e.preventDefault())
      window.webContents.on('will-frame-navigate', (e) => {
        if (e.isMainFrame) {
          if (e.url !== entryURL) e.preventDefault()
        } else if (e.url !== 'about:srcdoc' && e.url !== 'about:blank') {
          e.preventDefault()
        }
      })
      window.once('closed', () => {
        clearInterval(visibilityCheck)
        isolated.webRequest.onBeforeRequest(null)
        release()
        if (this.current === child) this.current = undefined
        this.emit({ id: child.id, state: 'closed', generation: child.generation })
      })
      try {
        await window.loadFile(entryFile)
        if (window.isDestroyed()) return false
        window.show()
        shown = window.isVisible()
        sync()
        return true
      } catch {
        if (!window.isDestroyed()) window.destroy()
        throw Error('Could not open the dashboard window.')
      }
    }
    if (!this.current || this.current.id !== request.id) return false
    if (request.action === 'close') {
      this.clear()
      return false
    }
    if (request.action !== 'show') {
      this.report()
      return true
    }
    // A delayed response from before minimize must never repaint on restore.
    if (!this.current.visible || request.generation !== this.current.generation) return true
    if (!this.current.window.isVisible() || this.current.window.isMinimized()) return true
    this.current.window.webContents.send('hq:tile-page', request.page)
    return true
  }
}
