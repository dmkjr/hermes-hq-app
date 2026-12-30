import { BrowserWindow } from 'electron'
import { authorizationPage } from './authorizationPage'
import { blockSessionDownloads, PartitionPool } from './tileWindow'

const connectorPool = new PartitionPool('connector-')

// A fresh, unprivileged session for each account switch. No HQ cookies, preload or opener.
export async function connectorSignIn(parent: BrowserWindow | undefined, url: string) {
  if (!parent || parent.isDestroyed()) throw Error('Reopen the connector.')
  const page = authorizationPage(url)
  const { session: isolated, release } = await connectorPool.acquire()
  if (parent.isDestroyed()) {
    release()
    throw Error('Reopen the connector.')
  }
  isolated.setPermissionRequestHandler((_wc, _permission, reply) => reply(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.setDevicePermissionHandler(() => false)
  isolated.setDisplayMediaRequestHandler((_request, reply) => reply(null))
  blockSessionDownloads(isolated)
  isolated.webRequest.onBeforeRequest((details, done) => {
    try {
      authorizationPage(details.url)
      done({})
    } catch { done({ cancel: true }) }
  })
  const allowed = (raw: string, isMainFrame: boolean) => {
    if (!isMainFrame && raw === 'about:blank') return true
    try {
      authorizationPage(raw)
      return true
    } catch {
      return false
    }
  }
  const win = new BrowserWindow({ parent, width: 560, height: 740, title: page.host,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, devTools: false, disableDialogs: true, spellcheck: false } })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-attach-webview', event => event.preventDefault())
  win.webContents.on('will-navigate', event => { if (!allowed(event.url, true)) event.preventDefault() })
  win.webContents.on('will-redirect', event => { if (!allowed(event.url, event.isMainFrame)) event.preventDefault() })
  win.webContents.on('will-frame-navigate', event => { if (!allowed(event.url, event.isMainFrame)) event.preventDefault() })
  win.on('page-title-updated', event => event.preventDefault())
  win.webContents.on('did-navigate', (_event, address) => {
    try { win.setTitle('Private sign-in · ' + authorizationPage(address).host) } catch { win.destroy() }
  })
  const close = () => { clearTimeout(timer); if (!win.isDestroyed()) win.destroy() }
  const timer = setTimeout(close, 15 * 60000)
  timer.unref?.()
  win.once('closed', () => {
    clearTimeout(timer)
    isolated.webRequest.onBeforeRequest(null)
    release()
  })
  void win.loadURL(page.url).catch(() => { if (!win.isDestroyed() && !win.webContents.getURL()) close() })
  return close
}
