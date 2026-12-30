import { BrowserWindow } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { blockSessionDownloads, PartitionPool } from './tileWindow'

const documentPool = new PartitionPool('hq-document-')

const largest = 40 * 1024 * 1024
const sealedPage = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;background:#fff;overflow:hidden}</style><body></body>`
type Drawn = { picture?: string; width?: number; height?: number; slow?: boolean } | undefined
const still = `Promise.all([...document.querySelectorAll('canvas')].map((canvas) => {
  const image = new Image()
  image.src = canvas.toDataURL()
  image.style.cssText = canvas.style.cssText
  canvas.replaceWith(image)
  return image.decode().catch(() => {})
})).then(() => 0)`
let script: Promise<string> | undefined

/**
 * The first page of a Word, Excel, PowerPoint, Pages, Numbers, Keynote or OpenDocument file, for a computer without
 * Quick Look. The file is unpacked and laid out in a hidden page that has no network, preload, storage or permissions,
 * and that closes as soon as its picture is taken.
 */
export async function drawDocument(path: string): Promise<string | undefined> {
  if ((await stat(path)).size > largest) return
  const kind = extname(path).slice(1).toLowerCase()
  script ??= readFile(join(__dirname, 'document-page.js'), 'utf8')
  const [code, data] = await Promise.all([script, readFile(path, 'base64')])
  const { session: sealed, release } = await documentPool.acquire()
  sealed.setPermissionCheckHandler(() => false)
  sealed.setPermissionRequestHandler((_web, _permission, reply) => reply(false))
  blockSessionDownloads(sealed)
  sealed.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(?:data|blob):/.test(details.url) }))
  const window = new BrowserWindow({
    show: false, width: 820, height: 1160, frame: false, skipTaskbar: true,
    webPreferences: {
      session: sealed, offscreen: { deviceScaleFactor: 2 }, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, disableDialogs: true, spellcheck: false, backgroundThrottling: false,
    },
  })
  const web = window.webContents
  web.setWindowOpenHandler(() => ({ action: 'deny' }))
  web.on('will-frame-navigate', (event) => event.preventDefault())
  let timer: NodeJS.Timeout | undefined
  const work = async () => {
    await window.loadURL('about:blank')
    web.debugger.attach('1.3')
    const send = (method: string, params: object = {}) => web.debugger.sendCommand(method, params)
    const { frameTree } = (await send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }
    await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html: sealedPage })
    await web.executeJavaScript(code + '\n;0')
    const drawn = (await web.executeJavaScript(
      `drawDocument(${JSON.stringify(data)}, ${JSON.stringify(kind)})`,
    )) as Drawn
    if (drawn?.picture) return drawn.picture
    if (!drawn?.width || !drawn.height) return
    const width = Math.min(1600, Math.ceil(drawn.width)), height = Math.min(2400, Math.ceil(drawn.height))
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false })
    await web.executeJavaScript('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(0))))')
    if (drawn.slow) {
      // Charts draw themselves over a moment, and a hidden window's picture leaves out what is on a canvas.
      await new Promise((done) => setTimeout(done, 1200))
      await web.executeJavaScript(still)
    }
    const shot = (await send('Page.captureScreenshot', {
      format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 },
    })) as { data: string }
    return 'data:image/png;base64,' + shot.data
  }
  try {
    return await Promise.race([
      work(),
      new Promise<undefined>((_, reject) => { timer = setTimeout(() => reject(Error('The page took too long.')), 15_000) }),
      new Promise<undefined>((_, reject) => web.once('render-process-gone', () => reject(Error('The page stopped.')))),
    ])
  } finally {
    clearTimeout(timer)
    sealed.webRequest.onBeforeRequest(null)
    if (!window.isDestroyed()) window.destroy()
    release()
  }
}
