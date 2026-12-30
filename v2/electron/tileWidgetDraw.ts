import { BrowserWindow, nativeImage } from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { allowedTileRequest, blockSessionDownloads, PartitionPool } from './tileWindow'
import type { DrawTile } from './tileWidgets'
import { pageSide, pageStyle, themedPage } from '../src/shared/pageTheme'
import type { ReportPage } from '../src/shared/tileWindow'

const tileWidgetPool = new PartitionPool('hq-tile-widget-')
const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    t.unref?.()
  })
// Runs in HQ's own card page, which holds no page of a Bot's.
const settled = `(async () => {
  await document.fonts.ready
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  return !!document.querySelector('.tile-widget')
})()`
type Kind = 'card' | 'page' | 'run'
// What the grid's page runner allows, and nothing that reaches past the page.
const sealedPage = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data: blob:; base-uri 'none'; form-action 'none'">
<script>for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'open']) Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false })</script>`
const somethingShown = `!!document.querySelector('canvas,svg > *,img,video') || !/^(?:loading(?: (?:tile|data))?[. …]*)?$/i.test(document.body?.innerText.trim() ?? '')`

/** The page's picture laid on a plain color. Chromium would put its own grey behind a dark page. */
function onColor(png: string, hex: string) {
  const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64')),
    pixels = image.toBitmap()
  const [r, g, b] = (hex.length === 4 ? [...hex.slice(1)].map((c) => c + c) : hex.slice(1).match(/../g)!).map(
    (c) => parseInt(c, 16),
  )
  // Four bytes a pixel: blue, green, red and how solid it is, already multiplied in.
  const under = [b, g, r, 255]
  for (let at = 0; at < pixels.length; at += 4) {
    const clear = 255 - pixels[at + 3]
    if (clear)
      for (let i = 0; i < 4; i++)
        pixels[at + i] = Math.min(255, pixels[at + i] + Math.round((under[i] * clear) / 255))
  }
  return nativeImage.createFromBitmap(pixels, image.getSize()).toJPEG(85)
}

/**
 * Draws one tile off screen. HQ's own cards use the dashboard window's page. A Bot's page is drawn alone in a window
 * without scripts, a preload or any network, so it follows light and dark by itself. A page that draws itself with
 * scripts gets a window that runs them and nothing else. All close when idle.
 */
export function tileDrawer() {
  const open = new Map<Kind, Promise<BrowserWindow>>()
  let idle: NodeJS.Timeout | undefined
  const close = () => {
    clearTimeout(idle)
    for (const made of open.values())
      void made.then(
        (window) => {
          if (!window.isDestroyed()) window.destroy()
        },
        () => {},
      )
    open.clear()
  }
  async function create(kind: Kind) {
    const rendererDir = resolve(__dirname, '../renderer'),
      entry = join(rendererDir, 'tiles.html')
    const { session: sealed, release } = await tileWidgetPool.acquire()
    sealed.setPermissionCheckHandler(() => false)
    sealed.setPermissionRequestHandler((_web, _permission, reply) => reply(false))
    blockSessionDownloads(sealed)
    sealed.webRequest.onBeforeRequest((details, done) =>
      done({
        cancel:
          kind === 'card'
            ? !allowedTileRequest(details.url, rendererDir)
            : !/^(?:data|blob):/.test(details.url),
      }),
    )
    const window = new BrowserWindow({
      show: false,
      width: 364,
      height: 382,
      frame: false,
      skipTaskbar: true,
      webPreferences: {
        session: sealed,
        offscreen: { deviceScaleFactor: 2 },
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        disableDialogs: true,
        spellcheck: false,
        backgroundThrottling: false,
        ...(kind === 'card' ? { preload: join(__dirname, 'tile-feed.cjs') } : { javascript: kind === 'run' }),
      },
    })
    const web = window.webContents,
      address = kind === 'card' ? pathToFileURL(entry).href : 'about:blank'
    web.setFrameRate(10)
    web.setWindowOpenHandler(() => ({ action: 'deny' }))
    web.on('will-frame-navigate', (event) => {
      if (event.url !== address) event.preventDefault()
    })
    web.on('render-process-gone', close)
    window.once('closed', () => {
      sealed.webRequest.onBeforeRequest(null)
      release()
    })
    try {
      await (kind === 'card' ? window.loadFile(entry) : window.loadURL(address))
      web.debugger.attach('1.3')
      return window
    } catch (error) {
      window.destroy()
      throw error
    }
  }
  const draw: DrawTile = async (item, name, { width, height, dark: desktop }) => {
    clearTimeout(idle)
    const theme = item.themes?.[desktop ? 1 : 0]
    // A theme that is always dark stays dark on a light desktop, as it does in the app.
    const dark = theme?.dark ?? desktop
    const work = async (kind: Kind): Promise<Buffer | undefined> => {
      let made = open.get(kind)
      if (!made) open.set(kind, (made = create(kind)))
      const web = (await made).webContents
      let card: string | undefined
      const send = (method: string, params: object = {}) => web.debugger.sendCommand(method, params)
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false })
      await send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      })
      if (kind === 'card') {
        const page: ReportPage = {
          name,
          dark,
          contrast: theme?.contrast ?? false,
          tokens: theme?.tokens,
          widget: true,
          items: [{ title: name, owner: '', data: item.data }],
        }
        web.send('hq:tile-page', null)
        web.send('hq:tile-page', page)
        if (!(await web.executeJavaScript(settled))) return
      } else {
        const html = item.html ?? ''
        // A page that paints no background stands on the theme's card, as it does in Tiles.
        if (theme && (pageSide(html, theme, kind === 'run') === 'dark') === theme.dark)
          card = theme.colors.card
        await send(
          'Emulation.setDefaultBackgroundColorOverride',
          card ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {},
        )
        // A new document. The last page's scripts left their names behind, and a second run would trip over them.
        if (kind === 'run') await web.loadURL('about:blank')
        const { frameTree } = (await send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }
        await send('Page.setDocumentContent', {
          frameId: frameTree.frame.id,
          html:
            (kind === 'run' ? sealedPage : '') +
            (theme ? themedPage(html, pageStyle(html, theme, kind === 'run')) : html),
        })
        // Pictures inside the page are part of its text, and still need a moment to decode. Scripts need longer.
        await wait(kind === 'run' ? 900 : 250)
        if (kind === 'run') {
          const { result } = (await send('Runtime.evaluate', {
            expression: somethingShown,
            returnByValue: true,
          })) as { result: { value?: unknown } }
          if (result.value !== true) return item.data ? work('card') : undefined
        }
      }
      const { data } = (await send('Page.captureScreenshot', {
        ...(card ? { format: 'png' } : { format: 'jpeg', quality: 85 }),
        clip: { x: 0, y: 0, width, height, scale: 1 },
      })) as { data: string }
      return card ? onColor(data, card) : Buffer.from(data, 'base64')
    }
    let timeout: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        work(item.run && item.html ? 'run' : item.data ? 'card' : 'page'),
        new Promise<undefined>((_, reject) => {
          timeout = setTimeout(() => reject(Error('The tile took too long to draw.')), 15_000)
          timeout.unref?.()
        }),
      ])
    } catch {
      close() // The widget keeps its last picture, and the next pass starts with a new page.
      return
    } finally {
      clearTimeout(timeout)
      idle = setTimeout(close, 20_000)
      idle.unref()
    }
  }
  return { draw, close }
}
