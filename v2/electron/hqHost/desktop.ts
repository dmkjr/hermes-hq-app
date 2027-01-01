import { BaseWindow, WebContentsView, dialog, session, type Session, type WebPreferences } from 'electron'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { say } from '../dialogText'
import { browserProfile, controlTools, type BrowserPage, type DesktopControls } from './controls'
import { controlScript } from './controlPage'
import { browserTunnel, site } from './controlNetwork'
import { nativeWindows } from './nativeWindows'
import { visible } from './policy'

const isolated: WebPreferences = {
  sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false, webSecurity: true, webviewTag: false, devTools: false,
  disableDialogs: true, spellcheck: false, navigateOnDragDrop: false, allowRunningInsecureContent: false,
}
const configured = new WeakSet<Session>()
function protect(storage: Session) {
  if (configured.has(storage)) return
  configured.add(storage)
  storage.setPermissionCheckHandler(() => false)
  storage.setPermissionRequestHandler((_web, _permission, done) => done(false))
  storage.setDevicePermissionHandler(() => false)
  storage.setDisplayMediaRequestHandler((_request, done) => done(null))
  storage.on('will-download', event => event.preventDefault())
  storage.webRequest.onHeadersReceived((details, done) => {
    const headers = details.responseHeaders ?? {}
    const key = Object.keys(headers).find(k => k.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy'
    // Keep the site's own policy too. No background worker may outlive the guarded page.
    done({ responseHeaders: { ...headers, [key]: [...(headers[key] ?? []),
      "worker-src 'none'; object-src 'none'; frame-src https:; form-action https:; base-uri 'self'; connect-src https:"] } })
  })
}

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
/** The bar lives in a separate, scriptless view. Its links are intercepted on that view only. */
function barPage(origin: string, shared: boolean, token: string, status: string) {
  const button = (action: string, title: string) =>
    '<a href="https://controls.invalid/' + token + '/' + action + '">' + escape(say(title)) + '</a>'
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'">' +
    '<style>:root{color-scheme:light dark;font:14px system-ui}body{margin:8px 12px}nav{display:flex;align-items:center;gap:8px}' +
    'a{color:ButtonText;background:ButtonFace;padding:6px 12px;border:1px solid ButtonBorder;border-radius:16px;text-decoration:none;white-space:nowrap}' +
    'a:focus-visible{outline:2px solid Highlight}strong{flex:1;min-width:0;overflow-wrap:anywhere;max-height:40px;overflow:auto}p{margin:6px 0}</style>' +
    '<nav><strong dir="ltr">' + escape(origin) + '</strong>' +
    (shared ? button('pause', 'Take over') : origin ? button('share', 'Share controls') : '') +
    button('forget', 'Clear sign-ins') + button('stop', 'Stop') + '</nav><p role="status">' + escape(say(status)) + '</p>'
}

function profilePath(root: string, profile: string, create: boolean) {
  const base = realpathSync.native(root)
  for (const folder of [join(base, 'browser'), join(base, 'browser', profile)]) {
    if (!existsSync(folder)) {
      if (!create) return
      mkdirSync(folder, { mode: 0o700 })
    }
    if (realpathSync.native(folder) !== folder) throw Error()
  }
  return join(base, 'browser', profile)
}

export function supervisedDesktop(root: string, readOnly: () => boolean, owns: (web: Electron.WebContents) => boolean) {
  // One visible browser per desktop. No other run can adopt its window, partition or references.
  let occupied = false
  const open: DesktopControls['open'] = async (profile, name, url, signal, stop) => {
    if (occupied || signal.aborted || readOnly()) throw Error()
    occupied = true
    try {
      const path = profilePath(root, profile, true)
      if (!path) throw Error()
      return await openWindow(path, name, url, signal, stop, readOnly, () => { occupied = false })
    } catch {
      stop()
      occupied = false
      throw Error()
    }
  }
  return {
    tools: controlTools({ open, readOnly, windows: nativeWindows(process.platform, readOnly, owns) }),
    forget(bot: string, sid: string, sessionId: string) {
      const path = profilePath(root, browserProfile(bot, sid, sessionId), false)
      if (!path) return
      const storage = session.fromPath(path, { cache: false })
      storage.webRequest.onBeforeRequest((_details, done) => done({ cancel: true }))
      void storage.clearData().catch(() => {})
    },
  }
}

async function openWindow(path: string, name: string, url: string, signal: AbortSignal, stop: () => void,
  readOnly: () => boolean, release: () => void) {
  const proxy = await browserTunnel(signal)
  signal.throwIfAborted()
  const storage = session.fromPath(path, { cache: false })
  protect(storage)
  storage.webRequest.onBeforeRequest((_details, done) => done({ cancel: true }))
  await storage.setProxy({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:' + proxy.port, proxyBypassRules: '<-loopback>' })
  signal.throwIfAborted()
  if (readOnly()) throw Error()
  const win = new BaseWindow({
    title: say('Bot browser · %@', visible(name)), width: 1040, height: 800, minWidth: 500, minHeight: 380,
    show: false, fullscreenable: false, autoHideMenuBar: true,
  })
  const close = () => { if (!win.isDestroyed()) win.destroy() }
  signal.addEventListener('abort', close, { once: true })
  const bar = new WebContentsView({ webPreferences: { ...isolated, partition: 'hq-controls-' + randomUUID(), javascript: false } })
  const view = new WebContentsView({ webPreferences: { ...isolated, session: storage } })
  const web = view.webContents, toolbar = bar.webContents
  const current = () => !signal.aborted && !win.isDestroyed() && !web.isDestroyed() && !readOnly()
  const showing = () => current() && win.isVisible() && !win.isMinimized()
  const origin = () => current() && !web.isLoadingMainFrame() ? site(web.getURL()) : undefined
  let page: BrowserPage | undefined
  let epoch = new AbortController()
  let token = ''
  let wake: (() => void) | undefined
  let failed = false
  let clearing = false
  const draw = () => {
    if (!current() || toolbar.isDestroyed()) return
    token = randomUUID()
    const status = clearing ? 'Clearing sign-ins…' : failed ? 'Couldn’t open this page. Stop and try another address.' :
      page ? 'Sharing controls. Take over at any time by clicking or typing on the page.' :
      'You have control. Sign in here, then share when ready.'
    const html = barPage(clearing || failed ? '' : origin() ?? '', !!page, token, status)
    void toolbar.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {})
  }
  const takeOver = () => {
    page = undefined
    epoch.abort()
    epoch = new AbortController()
    draw()
  }
  const share = () => {
    const from = origin()
    if (!from || !showing() || page || clearing || failed) return
    const live = epoch.signal
    const id = randomUUID()
    const run = async (step: Parameters<typeof controlScript>[0]) => {
      if (live.aborted || !showing() || origin() !== from) throw Error()
      const picker = step.action === 'act' && step.move.action === 'upload'
      if (picker) win.focus()
      return web.executeJavaScriptInIsolatedWorld(4871, [{ code: controlScript(step, from, id) }], picker)
    }
    page = {
      site: from, signal: live,
      inspect: () => run({ action: 'inspect', prefix: 'c' + randomBytes(4).toString('hex') }),
      preview: move => run({ action: 'preview', move }),
      act: move => run({ action: 'act', move }),
      scroll: down => run({ action: 'scroll', down }),
    }
    live.addEventListener('abort', () => {
      if (current() && !web.isLoadingMainFrame()) {
        void web.executeJavaScriptInIsolatedWorld(4871, [{ code: controlScript({ action: 'clear' }, from, id) }]).catch(() => {})
      }
    }, { once: true })
    draw()
    wake?.()
  }

  win.once('closed', () => {
    stop()
    epoch.abort()
    for (const contents of [web, toolbar]) if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
    storage.webRequest.onBeforeRequest((_details, done) => done({ cancel: true }))
    storage.flushStorageData()
    void storage.closeAllConnections().catch(() => {})
    release()
  })
  win.contentView.addChildView(bar)
  win.contentView.addChildView(view)
  const layout = () => {
    const { width, height } = win.getContentBounds()
    const top = width < 700 ? 116 : 88
    bar.setBounds({ x: 0, y: 0, width, height: top })
    view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) })
  }
  layout()
  win.on('resize', layout)
  win.on('hide', takeOver)
  win.on('minimize', takeOver)
  for (const contents of [web, toolbar]) {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.on('will-prevent-unload', event => event.preventDefault())
    contents.on('render-process-gone', stop)
  }
  toolbar.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !details.url.startsWith('data:text/html') }))
  toolbar.on('will-navigate', event => {
    event.preventDefault()
    const prefix = 'https://controls.invalid/' + token + '/'
    if (!event.url.startsWith(prefix) || !showing() || !win.isFocused()) return
    switch (event.url.slice(prefix.length)) {
      case 'share': share(); break
      case 'pause': takeOver(); break
      case 'stop': stop(); break
      case 'forget': {
        if (clearing) return
        takeOver()
        clearing = true
        draw()
        void dialog.showMessageBox(win, {
          type: 'warning', message: say('Clear saved sign-ins for this chat?'),
          buttons: [say('Cancel'), say('Clear sign-ins')], defaultId: 0, cancelId: 0, signal,
        }).then(async ({ response }) => {
          if (!current()) return
          if (response !== 1) { clearing = false; draw(); return }
          web.close({ waitForBeforeUnload: false })
          await storage.clearData()
          stop()
        }).catch(async () => {
          if (!signal.aborted && !win.isDestroyed()) {
            await dialog.showMessageBox(win, {
              type: 'error', message: say('Couldn’t clear sign-ins. Open the site again and sign out.'), signal,
            }).catch(() => {})
          }
          stop()
        })
        break
      }
    }
  })

  web.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  web.on('login', (event, _details, auth, reply) => {
    event.preventDefault()
    if (current() && auth.isProxy && auth.host === '127.0.0.1' && auth.port === proxy.port && auth.realm === 'HQ') reply('hq', proxy.secret)
    else reply()
  })
  web.on('select-client-certificate', (event, _url, _certificates, reply) => {
    event.preventDefault()
    // Electron accepts an empty callback to decline a client certificate.
    ;(reply as (certificate?: Electron.Certificate) => void)()
  })
  // Only this window may use the partition, even if a worker or an extension makes its own request.
  storage.webRequest.onBeforeRequest((details, done) => {
    done({ cancel: !current() || details.webContentsId !== web.id || !site(details.url) })
  })
  const guard = (event: Electron.Event & { url: string; isMainFrame: boolean }) => {
    const next = site(event.url)
    if (!next || (event.isMainFrame && page && next !== page.site)) event.preventDefault()
  }
  web.on('will-frame-navigate', guard)
  web.on('will-redirect', guard)
  web.on('did-start-navigation', event => {
    if (!event.isMainFrame) return
    failed = false
    takeOver()
  })
  web.on('did-fail-load', (_event, code, _message, _url, main) => {
    if (main && code !== -3) { failed = true; takeOver() }
  })
  web.on('did-finish-load', draw)
  web.on('did-stop-loading', draw)
  web.on('did-navigate-in-page', draw)
  web.on('input-event', (_event, input) => {
    if (page && ['mouseDown', 'mouseWheel', 'gestureTap', 'touchStart', 'rawKeyDown', 'keyDown', 'char'].includes(input.type)) takeOver()
  })
  win.show()
  draw()
  void web.loadURL(url).catch(() => { if (current() && !origin()) { failed = true; takeOver() } })
  return {
    takeOver,
    async shared(wait: AbortSignal) {
      if (!page) {
        const until = AbortSignal.any([wait, signal, AbortSignal.timeout(10 * 60_000)])
        until.throwIfAborted()
        await new Promise<void>((resolve, reject) => {
          const cancel = () => { stop(); reject(Error()) }
          wake = () => { until.removeEventListener('abort', cancel); resolve() }
          until.addEventListener('abort', cancel, { once: true })
        }).finally(() => { wake = undefined })
      }
      if (!page || !showing() || page.signal.aborted) throw Error()
      return page
    },
  }
}
