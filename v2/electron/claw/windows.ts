import { BrowserWindow } from 'electron'
import { X509Certificate } from 'node:crypto'
import { clawFetchPool, clawWindowPool } from './partitionPool'
import { widgetDocument, widgetWindow } from './widgetWindow'
import { clawFrameURL } from '../inlinePage'
import type { WidgetView } from './widget'
import { authorizationPage } from '../authorizationPage'
import { resolveFrame, resolvePortal, webBase } from './frames'
import { safe, type Data } from './fields'
import { record } from '../../src/shared/identity'
import { responseBytes } from '../gatewayHttp'
import { accessHeaders } from '../remoteAuth'
import type { AccessToken } from '../../src/shared/gateways'
import type { OpenClawCredentials } from '../openClawTransport'
import { externalDownload, hardenFrameHtml, isolatedHeaders } from './isolation'
import type { CodeWindow } from './page'

const hostName = (value: string) => value.replace(/^\[|\]$/g, '').toLowerCase()
// A portal on another host may have its own certificate. Let Chromium check that one as usual.
function verify(site: Electron.Session, url: URL, pin?: string, other = false) {
  if (pin)
    site.setCertificateVerifyProc((request, reply) => {
      let verified = false
      try {
        verified =
          hostName(request.hostname) === hostName(url.hostname) &&
          new X509Certificate(request.certificate.data).fingerprint256 === pin
      } catch {}
      reply(verified ? 0 : other ? -3 : -2)
    })
  else site.setCertificateVerifyProc(null)
}
// A separate memory-only session per gateway surface. No preload, Node API,
// saved cookies, automatic downloads or reuse of the WebSocket device token.
export class ClawWindows {
  private windows = new Set<BrowserWindow>()
  constructor(private account: () => { base: string; device: OpenClawCredentials; access?: AccessToken }) {}
  clear() {
    for (const win of this.windows) if (!win.isDestroyed()) win.destroy()
    this.windows.clear()
    this.frames.clear()
  }
  private frames = new Map<string, { view: WidgetView; html: string; policy: string }>()
  // The frame's address holds only this id. The gateway's address and ticket stay here.
  async frame(view: WidgetView, id: string) {
    const { html, policy } = await this.content(view)
    this.frames.set(id, { view, html, policy })
    return clawFrameURL + id
  }
  unframe(id: string) {
    this.frames.delete(id)
  }
  serve(url: string) {
    const entry = url.startsWith(clawFrameURL) && this.frames.get(url.slice(clawFrameURL.length))
    if (entry && entry.view.valid()) return widgetDocument(entry.html, entry.policy)
  }
  private async content(view: WidgetView) {
    const { base, device, access } = this.account()
    const url = resolveFrame(base, view.url)
    if (!url || !view.valid()) throw Error('Refresh the dashboard before opening a widget.')
    const fetchSignal = AbortSignal.any([view.signal, AbortSignal.timeout(20000)])
    let lease
    try {
      lease = await clawFetchPool.acquire(fetchSignal)
    } catch {
      throw Error('The widget is unavailable or its ticket expired. Refresh the dashboard to try again.')
    }
    const { site } = lease
    try {
      verify(site, url, device.tlsFingerprint)
      const result = await site.fetch(url.href, {
        signal: fetchSignal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        headers: accessHeaders(access),
      })
      const data = await responseBytes(result, 4 * 1024 * 1024)
      if (!data.length || !view.valid() || view.signal.aborted) throw Error()
      return {
        html: data.toString('utf8'),
        policy: result.headers.get('Content-Security-Policy') ?? '',
      }
    } catch {
      throw Error('The widget is unavailable or its ticket expired. Refresh the dashboard to try again.')
    } finally {
      await lease.release()
    }
  }
  async widget(view: WidgetView) {
    const { html, policy } = await this.content(view)
    await widgetWindow(view, html, policy, this.windows)
  }
  async download(raw: string, signal: AbortSignal) {
    const { base, device, access } = this.account()
    const same = resolveFrame(base, raw)
    const url = same || new URL(authorizationPage(raw).url)
    if (!same) {
      try {
        return await externalDownload(url, signal, 32 * 1024 * 1024)
      } catch {
        throw Error('The file could not be downloaded. Check its size and access on the gateway.')
      }
    }
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    let lease
    try {
      lease = await clawFetchPool.acquire(fetchSignal)
    } catch {
      throw Error('The file could not be downloaded. Check its size and access on the gateway.')
    }
    const { site } = lease
    try {
      verify(site, url, device.tlsFingerprint)
      const result = await site.fetch(url.href, {
        signal: fetchSignal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        headers: accessHeaders(access),
      })
      return await responseBytes(result, 32 * 1024 * 1024)
    } catch {
      throw Error('The file could not be downloaded. Check its size and access on the gateway.')
    } finally {
      await lease.release()
    }
  }
  // Browser screenshots are saved on the gateway and returned as a path. Read
  // one from its media route, with this device's access in the request only.
  async media(path: string, signal: AbortSignal) {
    const { base, device, access } = this.account()
    const address = webBase(base).replace(/\/$/, '') + '/__openclaw__/assistant-media'
    const url = resolveFrame(base, address + '?' + new URLSearchParams({ source: path }))
    if (!url) throw Error('Check the gateway address.')
    const grant = device.deviceToken || device.token || device.password
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    const lease = await clawFetchPool.acquire(fetchSignal)
    const { site } = lease
    try {
      verify(site, url, device.tlsFingerprint)
      const result = await site.fetch(url.href, {
        signal: fetchSignal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        headers: { ...accessHeaders(access), ...(grant ? { Authorization: 'Bearer ' + grant } : {}) },
      })
      return await responseBytes(result, 8 * 1024 * 1024)
    } finally {
      await lease.release()
    }
  }
  async nostr(accountId: string, fields: Data | undefined, signal: AbortSignal) {
    if (!accountId || /^[.]+$|[\\/\x00-\x1f]/.test(accountId)) throw Error('Choose a valid Nostr account.')
    const { base, device, access } = this.account()
    const url = resolveFrame(
      base,
      '/api/channels/nostr/' + encodeURIComponent(accountId) + '/profile' + (fields ? '' : '/import'),
    )
    if (!url) throw Error('Check the gateway address.')
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    let lease
    try {
      lease = await clawFetchPool.acquire(fetchSignal)
    } catch {
      throw Error('The gateway did not confirm this Nostr profile request. Check access and try again.')
    }
    const { site } = lease
    try {
      verify(site, url, device.tlsFingerprint)
      const result = await site.fetch(url.href, {
        method: fields ? 'PUT' : 'POST',
        body: JSON.stringify(fields ?? { autoMerge: true }),
        signal: fetchSignal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        headers: { ...accessHeaders(access), 'Content-Type': 'application/json' },
      })
      const data = await responseBytes(result, 2 * 1024 * 1024)
      const response = data.length ? record(JSON.parse(data.toString('utf8'))) : {}
      if (response.ok === false) throw Error()
      return response
    } catch {
      throw Error('The gateway did not confirm this Nostr profile request. Check access and try again.')
    } finally {
      await lease.release()
    }
  }
  async qr(title: string, source: string): Promise<CodeWindow> {
    if (!/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(source) || source.length > 1000000)
      throw Error('The gateway returned an invalid QR image.')
    const html =
      '<!doctype html><html lang="en"><meta charset="utf-8"><style>body{display:grid;place-items:center;height:100vh;margin:0;background:white}img{image-rendering:pixelated;width:min(80vmin,540px)}</style><img alt="Pairing QR code" src="' +
      source +
      '"></html>'
    const win = await this.open('', title, html, true)
    return {
      closed: new Promise((resolve) => win.once('closed', () => resolve())),
      dismiss: () => {
        if (!win.isDestroyed()) win.destroy()
      },
    }
  }
  async open(raw: string, label: string, inline?: string, privateCode = false, portal = false) {
    const { base, device, access } = this.account()
    if (inline !== undefined && (!inline.trim() || Buffer.byteLength(inline) > 4 * 1024 * 1024))
      throw Error('The app did not return a supported page.')
    const url = inline
      ? new URL('hq-plugin://inline/')
      : portal
        ? resolvePortal(base, raw)
        : resolveFrame(base, raw)
    if (!url) throw Error('Choose a page on this gateway.')
    const lease = await clawWindowPool.acquire()
    const { site } = lease
    const onDownload = (e: Electron.Event) => e.preventDefault()
    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      if (inline) {
        try {
          site.protocol.unhandle('hq-plugin')
        } catch {}
      }
      try {
        site.webRequest.onBeforeRequest(null)
        site.webRequest.onBeforeSendHeaders(null)
        site.off?.('will-download', onDownload)
      } catch {}
      void lease.release()
    }
    let win: BrowserWindow | undefined
    try {
      site.setPermissionCheckHandler(() => false)
      site.setPermissionRequestHandler((_web, _perm, done) => done(false))
      site.setDevicePermissionHandler(() => false)
      site.setDisplayMediaRequestHandler((_req, done) => done(null))
      site.on('will-download', onDownload)
      if (inline)
        site.protocol.handle('hq-plugin', (request) => {
          if (request.method !== 'GET' || request.url !== url.href) return new Response(null, { status: 403 })
          return new Response(hardenFrameHtml(inline), {
            headers: isolatedHeaders(
              "default-src 'none'; sandbox allow-scripts; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'",
            ),
          })
        })
      const pin = !inline && device.tlsFingerprint
      verify(site, url, pin || undefined, portal && hostName(url.hostname) !== hostName(new URL(webBase(base)).hostname))
      const same = (raw: string, socket = false) => {
        if (inline) return raw === url.href
        const u = URL.parse(socket ? raw.replace(/^ws(s?):/, 'http$1:') : raw)
        return !!u && !u.username && !u.password && u.protocol === url.protocol && u.origin === url.origin
      }
      site.webRequest.onBeforeRequest((req, done) => {
        const embedded = ['image', 'font', 'media'].includes(req.resourceType) && /^(data:|blob:)/.test(req.url)
        done({ cancel: !embedded && !same(req.url, req.resourceType === 'webSocket') })
      })
      // The service token goes to the gateway itself, never to a portal on another address.
      const home = new URL(webBase(base)).origin
      if (access && !inline)
        site.webRequest.onBeforeSendHeaders((req, done) => {
          const own = URL.parse(req.url.replace(/^ws(s?):/, 'http$1:'))?.origin === home
          done({ requestHeaders: own ? { ...req.requestHeaders, ...accessHeaders(access) } : req.requestHeaders })
        })
      else site.webRequest.onBeforeSendHeaders(null)
      win = new BrowserWindow({
        title: safe(label, 90) + ' · ' + (inline ? 'OpenClaw' : url.host),
        width: privateCode ? 500 : 1130,
        height: privateCode ? 520 : 800,
        minWidth: 440,
        minHeight: 420,
        show: false,
        webPreferences: {
          session: site,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: false,
          disableDialogs: true,
          devTools: false,
        },
      })
      if (privateCode) win.setContentProtection(true)
      this.windows.add(win)
      win.on('page-title-updated', (event) => event.preventDefault())
      const web = win.webContents
      web.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      web.setWindowOpenHandler(() => ({ action: 'deny' }))
      web.on('will-attach-webview', (e) => e.preventDefault())
      web.on('will-navigate', (event) => {
        if (!same(event.url)) event.preventDefault()
      })
      web.on('will-redirect', (event) => {
        if (!same(event.url)) event.preventDefault()
      })
      web.on('will-frame-navigate', (event) => {
        if (!event.isMainFrame && !same(event.url)) event.preventDefault()
      })
      const ownedWin = win
      win.once('closed', () => {
        this.windows.delete(ownedWin)
        cleanup()
      })
    } catch (error) {
      if (win) {
        this.windows.delete(win)
        if (!win.isDestroyed()) win.destroy()
      }
      cleanup()
      throw error
    }
    const timer = setTimeout(() => {
      if (!win.isDestroyed()) win.destroy()
    }, 30000)
    try {
      await win.loadURL(url.href)
      if (win.isDestroyed()) throw Error()
      win.show()
      return win
    } catch {
      if (!win.isDestroyed()) win.destroy()
      cleanup()
      throw Error('Could not open the page on this gateway. Check the connection and certificate.')
    } finally {
      clearTimeout(timer)
    }
  }
}
