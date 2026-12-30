import { say } from './dialogText'
import { BrowserWindow } from 'electron'
import { authorizationPage } from './authorizationPage'
import { accessHeaders, normalizeGateway } from './remoteAuth'
import { blockSessionDownloads, PartitionPool } from './tileWindow'
import type { AccessToken } from '../src/shared/gateways'

// Minimum 2 distinct slots so consecutive sign-in flows never reuse the immediately preceding session object.
const accessLoginPool = new PartitionPool('hq-login-', 2)

const allowedTypes = new Set(['mainFrame', 'subFrame', 'xmlHttpRequest', 'script', 'stylesheet', 'image', 'other'])

export function shouldInjectAccessHeaders(input: {
  targetOrigin: string
  baseOrigin: string
  resourceType: string
  currentURL: string
  referrer?: string
}) {
  if (input.targetOrigin !== input.baseOrigin || !allowedTypes.has(input.resourceType)) return false
  if (input.resourceType === 'mainFrame') return true
  return (
    URL.parse(input.currentURL)?.origin === input.baseOrigin &&
    URL.parse(input.referrer ?? '')?.origin === input.baseOrigin
  )
}

// Access can require a service token on every visit to the *gateway*,
// including the return from the identity provider. A one-attempt, in-memory
// session keeps those headers out of the browser, IPC, URLs and other logins.
// Without a token it is a fresh window, for a login the browser does not remember.
export function accessSignIn(parent: BrowserWindow, address: string, token: AccessToken | undefined, attempt: AbortController) {
  const signal = attempt.signal
  const base = normalizeGateway(address)
  const baseOrigin = new URL(base).origin
  const service = accessHeaders(token)
  let popup: BrowserWindow | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let done = false
  const close = () => {
    done = true
    clearTimeout(timer)
    timer = undefined
    if (popup && !popup.isDestroyed()) popup.destroy()
    signal.removeEventListener('abort', close)
  }
  signal.addEventListener('abort', close, { once: true })
  const open = async (url: string) => {
    if (signal.aborted || done || !url.startsWith(base + '/auth/native/authorize?')) throw Error('Cancelled')
    const callback = new URL(new URL(url).searchParams.get('redirect_uri')!)
    if (callback.hostname !== '127.0.0.1' || callback.protocol !== 'http:' || callback.pathname !== '/callback')
      throw Error('Invalid callback')
    const allowedURL = (raw: string, isMainFrame: boolean) => {
      if (!isMainFrame && raw === 'about:blank') return true
      const parsed = URL.parse(raw)
      if (!parsed || parsed.username || parsed.password) return false
      if (isMainFrame && parsed.origin === callback.origin && parsed.pathname === callback.pathname) return true
      if (parsed.origin === baseOrigin && (parsed.protocol === 'https:' || !token)) return true
      try {
        authorizationPage(raw)
        return true
      } catch {
        return false
      }
    }
    const { session: isolated, release } = await accessLoginPool.acquire()
    if (signal.aborted || done) {
      release()
      throw Error('Cancelled')
    }
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_web, _perm, reply) => reply(false))
    isolated.setDevicePermissionHandler(() => false)
    isolated.setDisplayMediaRequestHandler((_request, reply) => reply(null))
    blockSessionDownloads(isolated)
    isolated.webRequest.onBeforeSendHeaders((details, respond) => {
      const target = URL.parse(details.url)
      const headers = { ...details.requestHeaders }
      for (const key of Object.keys(headers)) {
        if (/^cf-access-client-(?:id|secret)$/i.test(key)) delete headers[key]
      }
      if (!target || !allowedURL(details.url, details.resourceType === 'mainFrame')) {
        respond({ cancel: true })
        return
      }
      const currentURL = popup && !popup.isDestroyed() ? popup.webContents.getURL() : ''
      if (
        shouldInjectAccessHeaders({
          targetOrigin: target.origin,
          baseOrigin,
          resourceType: details.resourceType,
          currentURL,
          referrer: details.referrer,
        })
      ) {
        Object.assign(headers, service)
      }
      respond({ requestHeaders: headers })
    })
    popup = new BrowserWindow({
      parent,
      title: say('Gateway sign-in'),
      width: 620,
      height: 760,
      minWidth: 360,
      minHeight: 420,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        devTools: false,
        disableDialogs: true,
        spellcheck: false,
      },
    })
    popup.on('page-title-updated', (e) => e.preventDefault())
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popup.webContents.on('will-attach-webview', (e) => e.preventDefault())
    popup.webContents.on('will-navigate', (e) => {
      if (!allowedURL(e.url, true)) e.preventDefault()
    })
    popup.webContents.on('will-redirect', (e) => {
      if (!allowedURL(e.url, e.isMainFrame)) e.preventDefault()
    })
    popup.webContents.on('will-frame-navigate', (e) => {
      if (!allowedURL(e.url, e.isMainFrame)) e.preventDefault()
    })
    timer = setTimeout(() => {
      if (!done) attempt.abort()
      close()
    }, 15 * 60000)
    timer.unref?.()
    popup.once('closed', () => {
      clearTimeout(timer)
      timer = undefined
      if (!done) attempt.abort()
      isolated.webRequest.onBeforeSendHeaders(null)
      release()
    })
    await popup.loadURL(url)
  }
  return { open, close }
}
