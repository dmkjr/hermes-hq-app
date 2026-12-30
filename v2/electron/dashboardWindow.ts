import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, dialog, shell as system } from 'electron'
import { uiText } from '../src/shared/localization'
import { windowWords } from '../src/shared/pluginPages'
import { askText } from './askText'
import { PageGate } from './pageGate'
import { blockSessionDownloads, PartitionPool } from './tileWindow'
import {
  dashboardOrigin,
  dashboardRoot,
  dashboardRoute,
  pageLink,
  type DashboardPage,
  type PageOptions,
} from './dashboard'
import { GatewayHttpError, type dashboardTransport } from './gatewayHttp'
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')
const content = (value: BodyInit | null, type: string, status = 200) =>
  new Response(value, {
    status,
    headers: {
      'Content-Type': type,
      'Content-Security-Policy': policy,
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy':
        'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), payment=()',
    },
  })
const failure = (code = 403) =>
  content(
    JSON.stringify({
      detail: code === 403 ? 'Unavailable in this page.' : 'Check this plugin on the gateway.',
    }),
    'application/json',
    code,
  )
const file = (name: string) => readFile(join(__dirname, name), 'utf8')
type Look = { dark: boolean; css: string }
async function shell(page: DashboardPage, profile: string, { dark, css }: Look) {
  const assets = dashboardRoot(page.name, profile)
  return `<!doctype html><html lang="en" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8">
 <meta name="viewport" content="width=device-width,initial-scale=1"><title>Plugin page</title>
 <link rel="stylesheet" href="/tokens.css"><style id="hq-vars">${css}</style>
 <style type="text/tailwindcss">${await file('dashboard.css')}</style>
 <script src="/styles.js"></script>
 ${page.css ? '<link rel="stylesheet" href="' + assets + page.css + '">' : ''}
 <script defer src="/page.js"></script><script defer src="/host.js"></script>
 <script defer id="entry" src="${assets + page.entry}"></script>
 </head><body><header id="bar"></header><section id="status" aria-live="polite"></section><main id="root"></main></body></html>`
}
function mime(path: string) {
  if (/\.m?js$/.test(path)) return 'text/javascript'
  if (/\.css$/.test(path)) return 'text/css'
  const types: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    gif: 'image/gif',
    json: 'application/json',
    woff2: 'font/woff2',
    woff: 'font/woff',
  }
  const suffix = path.split('.').at(-1) ?? ''
  return Object.hasOwn(types, suffix) ? types[suffix] : 'application/octet-stream'
}
async function parseBody(r: Request) {
  if (!r.body) return
  const bytes = await r.arrayBuffer()
  if (!bytes.byteLength) return
  if (bytes.byteLength > 2 * 1024 * 1024) throw Error('Too large.')
  return JSON.parse(new TextDecoder().decode(bytes))
}
const plain = (value: unknown, limit: number) =>
  typeof value === 'string'
    ? value.replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, limit)
    : ''
type Restart = { profile: string; plugin: string; label: string }
const dashboardPool = new PartitionPool('dashboard-')
export class DashboardWindows {
  private windows = new Map<string, BrowserWindow>()
  private styles = new Map<BrowserWindow, (look: Look) => void>()
  private bounds?: Electron.Rectangle
  constructor(
    private request: ReturnType<typeof dashboardTransport>,
    private readOnly: () => boolean,
    private parent: () => BrowserWindow | undefined,
    private restart: (request: Restart) => void = () => {},
  ) {}
  clear() {
    for (const w of this.windows.values()) if (!w.isDestroyed()) w.destroy()
    this.windows.clear()
  }
  restyle = (dark: boolean, css: string) => {
    for (const style of this.styles.values()) style({ dark, css })
  }
  open = async (
    profile: string,
    page: DashboardPage,
    dark: boolean,
    current: () => boolean,
    options: PageOptions,
  ) => {
    const locked = this.readOnly()
    const bounds = this.bounds
    this.bounds = undefined
    let look: Look = { dark, css: options.css }
    const say = (key: string) => uiText(key, options.locale)
    const existing = this.windows.get(page.revision)
    if (existing && !existing.isDestroyed()) {
      this.styles.get(existing)?.(look)
      existing.show()
      existing.focus()
      return
    }
    const parent = this.parent()
    if (!parent || parent.isDestroyed() || !current()) throw Error('Reopen this plugin from its Bot.')
    const { session: isolated, release } = await dashboardPool.acquire()
    if (parent.isDestroyed() || !current()) {
      release()
      throw Error('Reopen this plugin from its Bot.')
    }
    isolated.setPermissionRequestHandler((_c, _p, done) => done(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.setDevicePermissionHandler(() => false)
    isolated.setDisplayMediaRequestHandler((_r, done) => done(null))
    blockSessionDownloads(isolated)
    isolated.webRequest.onBeforeRequest((d, done) =>
      done({ cancel: !d.url.startsWith(dashboardOrigin + '/') || d.resourceType === 'subFrame' }),
    )
    const title = page.label + ' · @' + profile + (locked ? ' · Read-only' : '') + ' · HQ Bot'
    const w = new BrowserWindow({
      parent,
      show: false,
      title,
      width: 920,
      height: 730,
      minWidth: 420,
      minHeight: 390,
      ...bounds,
      backgroundColor: dark ? '#121212' : '#ffffff',
      webPreferences: {
        session: isolated,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
        webviewTag: false,
        devTools: false,
        disableDialogs: true,
        spellcheck: false,
      },
    })
    this.windows.set(page.revision, w)
    const valid = () => !w.isDestroyed() && this.readOnly() === locked && current()
    const tell = (name: string, ...values: unknown[]) => {
      if (w.isDestroyed()) return
      void w.webContents
        .executeJavaScript(
          'window.__HQ_HOST__&&window.__HQ_HOST__.' +
            name +
            '(' +
            values.map((v) => JSON.stringify(v) ?? 'undefined').join(',') +
            ')',
        )
        .catch(() => {})
    }
    this.styles.set(w, (next) => {
      look = next
      tell('theme', next.css, next.dark)
    })
    let missing = false,
      asking = false
    const gate = new PageGate()
    const reload = () =>
      setImmediate(() => {
        if (!valid()) return
        gate.restarted()
        w.webContents.reload()
      })
    const openLink = async (raw: string) => {
      const url = pageLink(raw)
      if (!url || asking || !valid() || !w.isVisible() || !gate.use()) return
      asking = true
      try {
        const { response } = await dialog.showMessageBox(w, {
          type: 'question',
          message: say('Open this link?'),
          detail: url,
          buttons: [say('Cancel'), say('Open')],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
        if (response === 1 && valid()) await system.openExternal(url)
      } finally {
        asking = false
      }
    }
    /** The page's alert, confirm and prompt, as this app's own. Refused while one is up or after the person has had enough. */
    const ask = async (q: Record<string, unknown>) => {
      const kind = q.kind,
        message = plain(q.message, 2000)
      if (kind !== 'alert' && kind !== 'confirm' && kind !== 'prompt') throw Error('Unknown question.')
      const refused = kind === 'confirm' ? false : null
      if (asking || gate.quiet || !valid()) return refused
      // A page may ask while it is still loading.
      if (!w.isVisible()) w.show()
      asking = true
      let stop = false
      const more = gate.repeated ? say('Don’t show more from this page') : undefined
      try {
        if (kind === 'prompt') {
          const answer = await askText(w, {
            title: page.label,
            message,
            value: plain(q.value, 10_000),
            cancel: say('Cancel'),
            ok: say('OK'),
            more,
            ...look,
          })
          stop = answer.stop
          return answer.value
        }
        const answer = await dialog.showMessageBox(w, {
          type: 'none',
          message: page.label,
          detail: message,
          buttons: kind === 'confirm' ? [say('Cancel'), say('OK')] : [say('OK')],
          defaultId: kind === 'confirm' ? 1 : 0,
          cancelId: 0,
          noLink: true,
          ...(more ? { checkboxLabel: more } : {}),
        })
        stop = answer.checkboxChecked
        return kind === 'confirm' ? answer.response === 1 : null
      } finally {
        asking = false
        gate.answered(stop)
      }
    }
    const control = async (action: string, q: Record<string, unknown>) => {
      switch (action) {
        case 'reload':
          if (!gate.use()) return failure()
          reload()
          break
        case 'link':
          void openLink(plain(q.url, 8192)).catch(() => {})
          break
        case 'bot': {
          if (typeof q.profile !== 'string' || q.profile === profile) return failure(400)
          // Choosing from an open menu can take a while.
          if (!gate.use(60_000)) return failure()
          this.bounds = w.getBounds()
          try {
            await options.show(q.profile, look)
          } catch (e) {
            return content(
              JSON.stringify({ detail: say(e instanceof Error ? e.message : 'Try again.') }),
              'application/json',
              409,
            )
          } finally {
            this.bounds = undefined
          }
          setImmediate(() => {
            if (!w.isDestroyed()) w.close()
          })
          break
        }
        case 'restart': {
          // A file or route of the plugin has to be missing, and the person has to press the button, each time. The
          // main window then shows the request and sends it only when the person chooses Send there.
          if (!missing || !options.canAsk || locked || !gate.use()) return failure()
          const owner = this.parent()
          if (owner?.isMinimized()) owner.restore()
          owner?.show()
          owner?.focus()
          this.restart({ profile, plugin: page.name, label: page.label })
          break
        }
        case 'dialog':
          return content(JSON.stringify({ value: await ask(q) }), 'application/json')
        default:
          return failure()
      }
      return content(null, 'text/plain', 204)
    }
    isolated.protocol.handle('hq-plugin', async (r) => {
      try {
        if (!valid()) return failure()
        const url = new URL(r.url)
        if (url.host !== 'page' || url.protocol !== 'hq-plugin:') return failure()
        if (r.method === 'GET') {
          switch (url.pathname) {
            case '/':
              missing = false
              return content(await shell(page, profile, look), 'text/html; charset=utf-8')
            case '/tokens.css':
              return content(await file('dashboard-tokens.css'), 'text/css')
            case '/host.js':
              return content(await file('dashboard.js'), 'text/javascript')
            case '/styles.js':
              return content(await file('dashboard-styles.js'), 'text/javascript')
            case '/page.js':
              return content(
                'window.__HQ_PAGE__=' +
                  JSON.stringify({
                    name: page.name,
                    label: page.label,
                    profile,
                    readOnly: locked,
                    canAsk: options.canAsk && !locked,
                    bot: options.bots.find((bot) => bot.profile === profile)?.name ?? '@' + profile,
                    bots: options.bots,
                    words: Object.fromEntries(windowWords.map((key) => [key, say(key)])),
                  }) +
                  ';',
                'text/javascript',
              )
          }
        }
        if (url.pathname.startsWith('/__hq/')) {
          if (r.method !== 'POST') return failure()
          const body = await parseBody(r)
          if (!valid()) return failure()
          return await control(url.pathname.slice(6), body && typeof body === 'object' ? body : {})
        }
        const q = dashboardRoute(url, r.method, page, profile, locked, await parseBody(r))
        if (!q || !valid()) return failure()
        const result = await this.request(q).catch((e) => {
          const status = e instanceof GatewayHttpError ? e.status : 0
          if (
            status === 404 &&
            (q.kind === 'asset'
              ? q.request.path.endsWith('/' + page.entry)
              : (e as { routeMissing?: boolean }).routeMissing)
          ) {
            missing = true
            if (q.kind === 'api') tell('needsRestart')
          } else if (q.kind === 'api' && (!status || status >= 500 || status === 408 || status === 429))
            tell(
              'trouble',
              say(status ? 'Hermes had trouble answering this page.' : 'HQ couldn’t reach Hermes.'),
            )
          throw e
        })
        if (!valid()) return failure()
        if (q.kind === 'api') tell('trouble', '')
        const type =
          q.kind === 'asset'
            ? mime(q.request.path)
            : /^image\/(png|jpeg|webp|gif)$/.test(result.type)
              ? result.type
              : 'application/json'
        return content(result.status === 204 ? null : new Uint8Array(result.data), type, result.status)
      } catch (e) {
        return failure(
          e instanceof GatewayHttpError && [400, 401, 403, 404, 409, 422, 429].includes(e.status)
            ? e.status
            : 502,
        )
      }
    })
    w.webContents.setWindowOpenHandler(({ url }) => {
      void openLink(url).catch(() => {})
      return { action: 'deny' }
    })
    w.webContents.on('will-navigate', (e) => {
      e.preventDefault()
      void openLink(e.url).catch(() => {})
    })
    w.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    w.webContents.on('input-event', (_e, input) => gate.input(input.type))
    w.webContents.on('before-input-event', (e, input) => {
      if (
        input.type !== 'keyDown' ||
        input.key.toLowerCase() !== 'r' ||
        input.alt ||
        input.shift ||
        !(process.platform === 'darwin' ? input.meta : input.control)
      )
        return
      e.preventDefault()
      reload()
    })
    let crashed = 0
    w.webContents.on('render-process-gone', () => {
      if (w.isDestroyed()) return
      const again = Date.now() - crashed < 10_000
      crashed = Date.now()
      if (!again) return reload()
      void dialog
        .showMessageBox(w, {
          type: 'warning',
          message: say('%@ Stopped').replace('%@', () => page.label),
          buttons: [say('Close'), say('Try Again')],
          defaultId: 1,
          cancelId: 0,
          noLink: true,
        })
        .then(({ response }) => {
          if (response === 1) reload()
          else if (!w.isDestroyed()) w.destroy()
        })
        .catch(() => {})
    })
    w.webContents.on('will-redirect', (e) => e.preventDefault())
    w.webContents.on('will-attach-webview', (e) => e.preventDefault())
    w.on('page-title-updated', (e) => e.preventDefault())
    w.once('closed', () => {
      if (this.windows.get(page.revision) === w) this.windows.delete(page.revision)
      this.styles.delete(w)
      isolated.protocol.unhandle('hq-plugin')
      isolated.webRequest.onBeforeRequest(null)
      release()
    })
    // The bar and "Opening…" show while the plugin's own files are still on their way.
    let shown = false
    const show = () => {
      if (!valid() || shown) return
      shown = true
      w.show()
    }
    w.once('ready-to-show', show)
    try {
      await w.loadURL(dashboardOrigin + '/')
      if (!valid()) throw Error()
      show()
    } catch {
      if (shown && w.isDestroyed()) return
      if (!w.isDestroyed()) w.destroy()
      throw Error('Could not open the plugin window. Check the Bot and retry.')
    }
  }
}
