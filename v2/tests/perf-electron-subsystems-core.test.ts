import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import Module, { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { ArtifactGrants } from '../electron/artifactGrants'
import { ArtifactLibrary } from '../electron/artifactLibrary'
import { ArtifactThumbnails } from '../electron/artifactThumbnails'
import { BrowserHistory } from '../electron/browserHistory'
import { SealedFile } from '../electron/continuity'
import { AppDiagnostics, systemReports } from '../electron/diagnostics'
import { MemoTakes } from '../electron/memoTakes'
import { OfflinePages } from '../electron/offlinePages'
import { Outbox } from '../electron/outbox'
import { PerformanceLog } from '../electron/performanceLog'
import { Phone, phoneFile } from '../electron/phone'
import { type SecureCipher } from '../electron/privateRecord'
import { Recovery } from '../electron/recovery'
import { VideoPosters } from '../electron/videoPosters'
import type { Tile } from '../src/shared/tiles'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'

// ---------- Shared Electron Harness (for E-8 and shrinkPicture) ----------

class MockSession extends EventEmitter {
  clearedStorage = 0
  clearedData = 0
  clearedCache = 0
  clearedAuth = 0
  closedConnections = 0
  beforeRequest: unknown = null
  beforeSendHeaders: unknown = null
  protocol = {
    handlers: new Map<string, (req: Request) => Response | Promise<Response>>(),
    handle: (scheme: string, fn: (req: Request) => Response | Promise<Response>) => {
      this.protocol.handlers.set(scheme, fn)
    },
    unhandle: (scheme: string) => {
      this.protocol.handlers.delete(scheme)
    },
  }
  webRequest = {
    onBeforeRequest: (a: unknown, b?: unknown) => {
      this.beforeRequest = typeof a === 'function' ? a : (b ?? null)
    },
    onBeforeSendHeaders: (a: unknown, b?: unknown) => {
      this.beforeSendHeaders = typeof a === 'function' ? a : (b ?? null)
    },
    onErrorOccurred: () => {},
  }
  setPermissionCheckHandler() {}
  setPermissionRequestHandler() {}
  setDevicePermissionHandler() {}
  setDisplayMediaRequestHandler() {}
  async clearStorageData() {
    this.clearedStorage++
  }
  async clearData() {
    this.clearedData++
  }
  async clearCache() {
    this.clearedCache++
  }
  async clearAuthCache() {
    this.clearedAuth++
  }
  async closeAllConnections() {
    this.closedConnections++
  }
}

function makeElectronHarness() {
  const partitions = new Map<string, { options: unknown; session: MockSession }>()
  const fromPartitionCalls: string[] = []
  const fromPathCalls: string[] = []
  const paths = new Map<string, MockSession>()
  const windows: MockBrowserWindow[] = []
  let nativeImageCalls = 0
  let nextWebId = 1

  class MockWebContents extends EventEmitter {
    id = nextWebId++
    destroyed = false
    currentURL = ''
    session: MockSession
    ipc = new EventEmitter()
    debugger = {
      attached: false,
      attach: () => {
        this.debugger.attached = true
      },
      sendCommand: async (method: string) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f1' } } }
        if (method === 'Runtime.evaluate') return { result: { value: true } }
        if (method === 'Page.captureScreenshot') return { data: Buffer.from('jpg').toString('base64') }
        return {}
      },
    }
    navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => [{ url: this.currentURL || 'https://example.com/', title: 'Example' }],
      getActiveIndex: () => 0,
      goBack: () => {},
      goForward: () => {},
      restore: async () => {},
    }
    constructor(session = new MockSession()) {
      super()
      this.session = session
    }
    isDestroyed() {
      return this.destroyed
    }
    isCrashed() {
      return false
    }
    isLoading() {
      return false
    }
    isLoadingMainFrame() {
      return false
    }
    isCurrentlyAudible() {
      return false
    }
    isDevToolsOpened() {
      return false
    }
    getURL() {
      return this.currentURL
    }
    getTitle() {
      return 'Example'
    }
    getZoomFactor() {
      return 1
    }
    setFrameRate() {}
    setAudioMuted() {}
    send() {}
    setWindowOpenHandler() {}
    async loadURL(url: string) {
      this.currentURL = url
    }
    async executeJavaScript(code: string) {
      if (code.includes('tile-widget')) return true
      if (code.includes('drawDocument(')) return { picture: 'data:image/png;base64,AA==' }
      return 0
    }
    async executeJavaScriptInIsolatedWorld() {
      return true
    }
    focus() {}
    reload() {}
    stop() {}
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('destroyed')
    }
  }

  class MockBrowserWindow extends EventEmitter {
    destroyed = false
    visible = true
    minimized = false
    webContents: MockWebContents
    contentView = { addChildView: () => {}, removeChildView: () => {} }
    constructor(public options: Record<string, unknown> = {}) {
      super()
      const wp = (options.webPreferences ?? {}) as { session?: MockSession }
      this.webContents = new MockWebContents(wp.session ?? new MockSession())
      windows.push(this)
    }
    isDestroyed() {
      return this.destroyed
    }
    isVisible() {
      return this.visible
    }
    isMinimized() {
      return this.minimized
    }
    getBounds() {
      return { x: 0, y: 0, width: 920, height: 730 }
    }
    getContentBounds() {
      return { x: 0, y: 0, width: 920, height: 730 }
    }
    setTitle() {}
    show() {
      this.visible = true
    }
    focus() {}
    restore() {
      this.minimized = false
    }
    async loadURL(url: string) {
      this.webContents.currentURL = url
      queueMicrotask(() => this.emit('ready-to-show'))
    }
    async loadFile(filePath: string) {
      this.webContents.currentURL = pathToFileURL(resolve(filePath)).href
      queueMicrotask(() => this.emit('ready-to-show'))
    }
    close() {
      this.destroy()
    }
    destroy() {
      if (this.destroyed) return
      this.destroyed = true
      this.webContents.destroyed = true
      this.emit('closed')
    }
  }

  class MockWebContentsView {
    webContents: MockWebContents
    bounds = { x: 0, y: 0, width: 800, height: 600 }
    constructor(public options: Record<string, unknown> = {}) {
      const wp = (options.webPreferences ?? {}) as { session?: MockSession }
      this.webContents = new MockWebContents(wp.session ?? new MockSession())
    }
    setBounds(b: { x: number; y: number; width: number; height: number }) {
      this.bounds = b
    }
    getBounds() {
      return this.bounds
    }
  }

  const electronMock = {
    BrowserWindow: MockBrowserWindow,
    BaseWindow: MockBrowserWindow,
    WebContentsView: MockWebContentsView,
    nativeImage: {
      createFromBuffer: () => {
        nativeImageCalls++
        return {
          isEmpty: () => false,
          getSize: () => ({ width: 100, height: 100 }),
          toBitmap: () => Buffer.alloc(100 * 100 * 4),
          resize: () => ({ toPNG: () => Buffer.from('png'), toJPEG: () => Buffer.from('jpg') }),
          toPNG: () => Buffer.from('png'),
          toJPEG: () => Buffer.from('jpg'),
        }
      },
      createFromBitmap: () => ({ toJPEG: () => Buffer.from('jpg') }),
    },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    shell: { openExternal: async () => {} },
    session: {
      fromPartition: (name: string, options?: unknown) => {
        fromPartitionCalls.push(name)
        let entry = partitions.get(name)
        if (!entry) {
          entry = { options, session: new MockSession() }
          partitions.set(name, entry)
        }
        return entry.session
      },
      fromPath: (p: string) => {
        fromPathCalls.push(p)
        let s = paths.get(p)
        if (!s) {
          s = new MockSession()
          paths.set(p, s)
        }
        return s
      },
    },
  }

  function loadModule<T>(specifier: string, extraClear: string[] = []): T {
    const loader = Module as unknown as {
      _load: (request: string, parent: unknown, isMain: boolean) => unknown
    }
    const req = createRequire(import.meta.url)
    for (const s of [specifier, ...extraClear]) {
      try {
        delete req.cache[req.resolve(s)]
      } catch {
        /* ignore */
      }
    }
    const original = loader._load
    loader._load = (request: string, parent: unknown, isMain: boolean) => {
      if (request === 'electron') return electronMock
      if (request === 'node:fs/promises') {
        const real = original(request, parent, isMain) as typeof import('node:fs/promises')
        return {
          ...real,
          readFile: ((filePath: unknown, ...rest: unknown[]) => {
            if (typeof filePath === 'string' && filePath.endsWith('document-page.js')) {
              return Promise.resolve('globalThis.drawDocument = () => ({ picture: "data:image/png;base64,AA==" })')
            }
            if (typeof filePath === 'string' && filePath.endsWith('dashboard-tokens.css')) {
              return Promise.resolve('')
            }
            return (readFile as (...a: unknown[]) => Promise<unknown>)(filePath, ...rest)
          }) as typeof real.readFile,
        }
      }
      return original(request, parent, isMain)
    }
    try {
      return req(specifier) as T
    } finally {
      loader._load = original
    }
  }

  return {
    partitions,
    fromPartitionCalls,
    fromPathCalls,
    paths,
    windows,
    MockBrowserWindow,
    nativeImageCalls: () => nativeImageCalls,
    loadModule,
  }
}

function countingCipher(initialUnlocked = true) {
  let unlocked = initialUnlocked
  let encrypts = 0
  let decrypts = 0
  const cipher: SecureCipher = {
    isEncryptionAvailable: () => unlocked,
    encryptString: (plain: string) => {
      encrypts++
      return Buffer.from(Buffer.from(plain).map((b) => b ^ 0x5a))
    },
    decryptString: (sealed: Buffer) => {
      decrypts++
      return Buffer.from(sealed.map((b) => b ^ 0x5a)).toString()
    },
  }
  return {
    cipher,
    counts: () => ({ encrypts, decrypts }),
    reset: () => {
      encrypts = 0
      decrypts = 0
    },
    setUnlocked: (v: boolean) => {
      unlocked = v
    },
  }
}

const makeDir = (t: TestContext, prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// =========================================================================
// E-8: Permanent Chromium session.fromPartition() native leaks & timers
// =========================================================================

test('E-8a: tileWidgetDraw bounds partitions across idle+redraw cycles and clears 15s timer', async () => {
  const harness = makeElectronHarness()
  const { tileDrawer } = harness.loadModule<typeof import('../electron/tileWidgetDraw')>(
    '../electron/tileWidgetDraw',
    ['../electron/tileWindow'],
  )
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const activeTimers = new Set<unknown>()
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const id = originalSetTimeout(
      (...a: unknown[]) => {
        activeTimers.delete(id)
        fn(...a)
      },
      ms,
      ...args,
    )
    if (ms === 15_000) activeTimers.add(id)
    return id
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id: NodeJS.Timeout | undefined) => {
    activeTimers.delete(id)
    return originalClearTimeout(id)
  }) as typeof clearTimeout
  try {
    const drawer = tileDrawer()
    for (let i = 0; i < 8; i++) {
      const out = await drawer.draw({ data: { cards: [] } as never }, 'Tile ' + i, {
        width: 180,
        height: 180,
        dark: false,
      })
      assert.ok(out)
      assert.equal(activeTimers.size, 0, `dangling 15s draw timers after draw #${i + 1}: ${activeTimers.size}`)
      drawer.close()
      await new Promise((r) => setImmediate(r))
    }
    const unique = harness.partitions.size
    assert.ok(unique <= 2, `tileWidgetDraw leaked ${unique} unique Chromium partitions across 8 redraw cycles`)
  } finally {
    for (const id of activeTimers) originalClearTimeout(id as NodeJS.Timeout)
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  }
})

test('E-8b/c/d/e/f: DashboardWindows, TileWindow, documentDraw, askText, accessSignIn, connectorSignIn use bounded scrubbed partition pools', async (t) => {
  const harness = makeElectronHarness()
  const parent = new harness.MockBrowserWindow()

  // 1. DashboardWindows open + bot switch cycles
  const { DashboardWindows } = harness.loadModule<typeof import('../electron/dashboardWindow')>(
    '../electron/dashboardWindow',
    ['../electron/askText'],
  )
  const dash = new DashboardWindows(
    (async () => ({ status: 200, type: 'application/json', data: Buffer.from('{}') })) as never,
    () => false,
    () => parent as never,
  )
  const beforeDash = harness.partitions.size
  for (let i = 0; i < 8; i++) {
    await dash.open(
      'otto-' + i,
      { name: 'plugin', label: 'Plugin', entry: 'index.js', revision: 'rev-' + i } as never,
      false,
      () => true,
      { css: '', locale: 'en', canAsk: false, bots: [], show: async () => {} } as never,
    )
    const w = harness.windows.at(-1)!
    w.destroy()
    await new Promise((r) => setImmediate(r))
  }
  const dashUnique = harness.partitions.size - beforeDash
  assert.ok(dashUnique <= 2, `DashboardWindows leaked ${dashUnique} unique partitions across 8 open/close cycles`)

  // 2. TileWindow open/clear cycles
  const { TileWindow } = harness.loadModule<typeof import('../electron/tileWindow')>('../electron/tileWindow')
  const tw = new TileWindow(() => {})
  const beforeTw = harness.partitions.size
  for (let i = 0; i < 8; i++) {
    assert.equal(await tw.apply({ action: 'open', id: 'board-' + i }), true)
    tw.clear()
    await new Promise((r) => setImmediate(r))
  }
  const twUnique = harness.partitions.size - beforeTw
  assert.ok(twUnique <= 2, `TileWindow leaked ${twUnique} unique partitions across 8 open/clear cycles`)

  // 3. documentDraw cycles
  const { drawDocument } = harness.loadModule<typeof import('../electron/documentDraw')>(
    '../electron/documentDraw',
  )
  const dir = makeDir(t, 'hq-doc-perf-')
  const docPath = join(dir, 'sample.docx')
  writeFileSync(docPath, 'fictional-doc')
  const beforeDoc = harness.partitions.size
  for (let i = 0; i < 6; i++) {
    const pic = await drawDocument(docPath)
    assert.ok(pic)
    await new Promise((r) => setImmediate(r))
  }
  const docUnique = harness.partitions.size - beforeDoc
  assert.ok(docUnique <= 2, `documentDraw leaked ${docUnique} unique partitions across 6 draws`)

  // 4. askText cycles
  const { askText } = harness.loadModule<typeof import('../electron/askText')>('../electron/askText')
  const beforeAsk = harness.partitions.size
  for (let i = 0; i < 6; i++) {
    const p = askText(parent as never, {
      title: 'Ask',
      message: 'Name?',
      value: '',
      cancel: 'Cancel',
      ok: 'OK',
      dark: false,
      css: '',
    })
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))
    harness.windows.at(-1)!.destroy()
    await p
    await new Promise((r) => setImmediate(r))
  }
  const askUnique = harness.partitions.size - beforeAsk
  assert.ok(askUnique <= 2, `askText leaked ${askUnique} unique partitions across 6 prompts`)

  // 5. accessSignIn & connectorSignIn cycles
  const { accessSignIn } = harness.loadModule<typeof import('../electron/accessSignIn')>(
    '../electron/accessSignIn',
  )
  const { connectorSignIn } = harness.loadModule<typeof import('../electron/connectorSignIn')>(
    '../electron/connectorSignIn',
  )
  const beforeAccess = harness.partitions.size
  const cb = encodeURIComponent('http://127.0.0.1:43210/callback')
  for (let i = 0; i < 6; i++) {
    const flow = accessSignIn(parent as never, 'https://gw.example.com', undefined, new AbortController())
    await flow.open(`https://gw.example.com/auth/native/authorize?redirect_uri=${cb}`)
    flow.close()
    await new Promise((r) => setImmediate(r))
  }
  const accessUnique = harness.partitions.size - beforeAccess
  assert.ok(accessUnique <= 2, `accessSignIn leaked ${accessUnique} unique partitions across 6 sign-ins`)

  const beforeConn = harness.partitions.size
  for (let i = 0; i < 6; i++) {
    const stop = await connectorSignIn(parent as never, 'https://auth.example.com/start')
    stop()
    await new Promise((r) => setImmediate(r))
  }
  const connUnique = harness.partitions.size - beforeConn
  assert.ok(connUnique <= 2, `connectorSignIn leaked ${connUnique} unique partitions across 6 sign-ins`)

  // Verify scrub calls occurred on released sessions
  const totalScrubs = [...harness.partitions.values()].reduce(
    (sum, { session }) => sum + session.clearedStorage + session.clearedData + session.closedConnections,
    0,
  )
  assert.ok(totalScrubs > 0, 'released partitions must clear storage/data and close connections')
})

test('E-8g: ChatBrowser pools SSH preview partitions, does not instantiate unused scopes on clearData, and bounds sleeping/scopes', async (t) => {
  const harness = makeElectronHarness()
  const { ChatBrowser } = harness.loadModule<typeof import('../electron/browser')>('../electron/browser')
  const win = new harness.MockBrowserWindow()
  const dir = makeDir(t, 'hq-browser-perf-')
  const fakeSsh = {
    preview: (raw: string) => ({
      target: new URL(raw),
      connect: async () => {},
      release: () => {},
      close: () => {},
    }),
  }
  const browser = new ChatBrowser(
    () => win as never,
    () => {},
    'acct-1',
    () => fakeSsh as never,
  )
  t.after(() => browser.close())
  // Register 40 scopes for otto, but only ever open a tab in scope-0
  for (let i = 0; i < 40; i++) {
    browser.register('scope-' + i, { profile: 'otto', sid: 'sid-' + i }, dir, 'id-1', false)
  }
  browser.command({ action: 'go', id: 'tab-0', scope: 'scope-0', url: 'https://example.com/' })
  const partitionsBeforeClear = harness.partitions.size
  assert.equal(partitionsBeforeClear, 1)

  // clearData() must NOT instantiate the 39 unused scopes!
  await browser.command({ action: 'clearData', id: 'scope-0' })
  const partitionsAfterClear = harness.partitions.size
  assert.ok(
    partitionsAfterClear <= 2,
    `ChatBrowser.clearData() instantiated ${partitionsAfterClear - partitionsBeforeClear} unused scope partitions`,
  )

  // Open and close 8 SSH preview tabs sequentially -> must pool partitions
  const beforeSsh = harness.partitions.size
  for (let i = 0; i < 8; i++) {
    await browser.command({ action: 'go', id: 'ssh-' + i, scope: 'scope-0', url: 'http://127.0.0.1:3000/' })
    browser.command({ action: 'close', id: 'ssh-' + i })
    await new Promise((r) => setImmediate(r))
  }
  const sshUnique = harness.partitions.size - beforeSsh
  assert.ok(sshUnique <= 2, `ChatBrowser leaked ${sshUnique} SSH preview partitions across 8 tabs`)
  browser.close()
})

// =========================================================================
// E-9: Phone & PrivateRecord uncached sync Keychain + redundant probe
// =========================================================================

test('E-9: Phone.ready() & leavingCall() + PrivateRecord avoid repeated Keychain decrypt/probe and fail closed when locked', async (t) => {
  const dir = makeDir(t, 'hq-phone-perf-')
  const { cipher, counts, reset, setUnlocked } = countingCipher(true)
  const file = phoneFile(dir, 'studio-acct', cipher)
  file.write({
    account: {
      key: 'KEY_FICTIONAL_123456',
      setup: {
        from: '+15550100',
        numberId: 'n1',
        connectionId: 'c1',
        assistantId: 'a1',
        label: 'Assistant',
        recording: false,
      },
    } as never,
    records: [],
  })
  reset()

  const phone = new Phone(
    file,
    (p) => (p === 'otto' ? '/Users/me/otto' : undefined),
    async () => {},
    async () => {},
    () => true,
  )

  for (let i = 0; i < 10; i++) assert.equal(phone.ready('otto'), true)
  for (let i = 0; i < 3; i++) assert.equal(phone.leavingCall(), false)

  const after = counts()
  assert.ok(
    after.decrypts <= 1 && after.encrypts === 0,
    `Expected <=1 decryptString and 0 encryptString across 13 hot calls; got decrypts=${after.decrypts}, encrypts=${after.encrypts}`,
  )

  // Locked Keychain invariant: must fail closed immediately even after cached read!
  setUnlocked(false)
  assert.equal(phone.ready('otto'), false, 'locked Keychain must make ready() === false')
  assert.equal(phone.leavingCall(), true, 'locked Keychain must make leavingCall() === true')
  setUnlocked(true)
  assert.equal(phone.ready('otto'), true, 'unlocked Keychain recovers cleanly')

  // PrivateRecord write-through invalidation across two instances sharing a path
  const file2 = phoneFile(dir, 'studio-acct', cipher)
  file2.write({ records: [] })
  assert.equal(phone.ready('otto'), false, 'cross-instance write must invalidate cached state')
})

// =========================================================================
// E-10: AppDiagnostics & PerformanceLog host caching, single wash, async I/O
// =========================================================================

test('E-10a: AppDiagnostics caches sanitized hosts, washes note() once when shared===message, and flushes async on hot path', async (t) => {
  const dir = makeDir(t, 'hq-diag-perf-')
  let now = 1_800_000_000_000
  const diag = new AppDiagnostics(dir, '2.0', now, () => now)
  let hostCalls = 0
  diag.hosts = () => {
    hostCalls++
    return ['studio.example.com', 'press.example.com']
  }
  const sharedLines: string[] = []
  diag.onLine = (_cat, msg) => sharedLines.push(msg)
  diag.start()
  hostCalls = 0

  // 500 trace() calls + 50 note() calls (> 16 KB total)
  for (let i = 0; i < 500; i++) {
    diag.trace('http', () => `GET /api/sessions/${i} studio.example.com ok in 4 ms`)
  }
  for (let i = 0; i < 50; i++) {
    diag.note('net', `event ${i} studio.example.com`)
  }

  assert.ok(hostCalls <= 2, `AppDiagnostics.hosts() called ${hostCalls} times for 550 log lines (expected <= 2)`)
  // Redaction invariant preserved
  assert.ok(sharedLines.at(-1)?.includes('[address]'))
  assert.ok(!sharedLines.at(-1)?.includes('studio.example.com'))

  // Verify hot-path note() did NOT synchronously write to disk on a brand-new log file
  const dir2 = makeDir(t, 'hq-diag-async-')
  const diag2 = new AppDiagnostics(dir2, '2.0', now, () => now)
  diag2.start()
  rmSync(diag2.log, { force: true })
  diag2.note('net', 'async check')
  const existedSync = existsSync(diag2.log)
  assert.equal(existedSync, false, 'note() should flush asynchronously via fs/promises instead of sync appendFileSync')
  // Wait for async flush to complete and verify durability
  for (let i = 0; i < 50 && !existsSync(diag2.log); i++) await new Promise((r) => setTimeout(r, 10))
  assert.equal(existsSync(diag2.log), true, 'async flush should persist app.log promptly')
  assert.match(readFileSync(diag2.log, 'utf8'), /async check/)
  // Regression check: stale queued async errors.json write must NOT overwrite newer sync flush in closed()
  diag2.error('first', 'error one')
  await Promise.resolve()
  diag2.error('second', 'error two')
  diag2.closed()
  await (diag2 as unknown as { errorsQueue: Promise<void> }).errorsQueue
  const savedErrors = JSON.parse(readFileSync(join(dir2, 'errors.json'), 'utf8')) as { message: string }[]
  assert.equal(savedErrors.length, 2, 'stale async errors.json write must not overwrite newer sync flush')
  diag.closed()
})

test('E-10b: diagnostics systemReportsAsync reads 3x4MB .ips reports asynchronously without blocking event loop, and PerformanceLog flushes async', async (t) => {
  const dir = makeDir(t, 'hq-ips-perf-')
  const filler = 'x'.repeat(1024)
  const bigBody = JSON.stringify({
    exception: { type: 'EXC_BAD_ACCESS', signal: 'SIGSEGV' },
    usedImages: [{ name: 'Electron Framework' }],
    threads: [
      { triggered: true, frames: [{ imageIndex: 0, imageOffset: 12 }] },
      ...Array.from({ length: 3500 }, (_, i) => ({ id: i, pad: filler })),
    ],
  })
  const ipsContent = JSON.stringify({ app_version: '2.0' }) + '\n' + bigBody
  for (let i = 0; i < 3; i++) {
    await writeFile(join(dir, `HQ Bot-2026-12-0${i + 1}.ips`), ipsContent)
  }

  // Verify systemReportsAsync exists and yields so timers don't starve, plus systemReports caches repeat reads
  const diagMod = (await import('../electron/diagnostics')) as typeof import('../electron/diagnostics') & {
    systemReportsAsync?: (dir: string, app: string, limit?: number) => Promise<unknown[]>
  }
  assert.equal(typeof diagMod.systemReportsAsync, 'function', 'systemReportsAsync must be exported')
  const asyncReports = await diagMod.systemReportsAsync!(dir, 'HQ Bot', 3)
  assert.equal(asyncReports.length, 3)

  // Repeat sync systemReports calls should hit cache (fast)
  const firstStart = performance.now()
  const r1 = systemReports(dir, 'HQ Bot', 3)
  const firstMs = performance.now() - firstStart
  const secondStart = performance.now()
  const r2 = systemReports(dir, 'HQ Bot', 3)
  const secondMs = performance.now() - secondStart
  assert.equal(r1.length, 3)
  assert.equal(r2.length, 3)
  assert.ok(secondMs < Math.max(5, firstMs * 0.25), `repeat systemReports was not cached: first=${firstMs.toFixed(1)}ms, second=${secondMs.toFixed(1)}ms`)

  // PerformanceLog: >16KB record() flushes asynchronously (not sync appendFileSync)
  const perfDir = join(makeDir(t, 'hq-perflog-async-'), 'logs')
  let perfNow = 1_800_000_000_000
  const log = new PerformanceLog(perfDir, 'HQ Bot', true, () => perfNow)
  for (let i = 0; i < 200; i++) log.record('gw1', 'http', { m: 'path-' + i + '-' + 'a'.repeat(100) })
  // If record() flushed synchronously on hitting 16 KB, the logs dir already exists before microtasks/IO
  const outboxExistsSync = existsSync(perfDir)
  assert.equal(outboxExistsSync, false, 'PerformanceLog.record() should flush outbox asynchronously, not synchronously')
  for (let i = 0; i < 50 && !existsSync(perfDir); i++) await new Promise((r) => setTimeout(r, 10))
  assert.equal(existsSync(perfDir), true, 'PerformanceLog async flush should persist outbox promptly')
  log.flushAll()

  // Regression check: kick() on an empty outbox must NOT wedge state.flying = true
  const uploaded: unknown[] = []
  log.connect('gw-empty', async (body) => {
    uploaded.push(body)
  })
  perfNow += 20_000
  await log.kick('gw-empty', 'empty-check')
  log.record('gw-empty', 'http', { m: 'after-empty-kick' })
  await log.kick('gw-empty', 'after-empty')
  assert.equal(uploaded.length, 1, 'kick() after an empty kick() must still upload cleanly')
})

test('E-10b integration: main.ts diagnostics IPC handler awaits systemReportsAsync instead of sync systemReports', () => {
  const mainSource = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  assert.match(mainSource, /\bawait\s+systemReportsAsync\(/, 'electron/main.ts must await systemReportsAsync(...)')
  assert.doesNotMatch(mainSource, /\bsystemReports\(/, 'electron/main.ts must not call synchronous systemReports(...)')
})

// =========================================================================
// E-12: ArtifactLibrary cancellation, running cache, LRU latest, no JSON.stringify
// =========================================================================

test('E-12: ArtifactLibrary supports AbortSignal cancellation, avoids rescanning unchanged running sessions, caps latest LRU & avoids JSON.stringify on rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hq-artlib-perf-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { cipher } = countingCipher(true)

  let transcriptCalls = 0
  let stringifyPageRowsCalls = 0
  const origStringify = JSON.stringify

  const sessions = Array.from({ length: 20 }, (_, i) => ({
    session_id: 's' + i,
    title: 'Chat ' + i,
    cwd: '/studio',
    running: i < 10,
    last_active_at: 1000 + i,
    message_count: 5,
    last_sequence: 5,
  }))

  const client = {
    request: async (method: string, q: Record<string, string>) => {
      if (method === 'session.list') {
        return { scope: 'stored', sessions, next_cursor: null }
      }
      transcriptCalls++
      await new Promise((r) => setTimeout(r, 5))
      const pageNum = q.cursor ? Number(q.cursor) : 1
      const rows = [
        {
          row_id: pageNum,
          role: 'assistant',
          text: `[Spec](/studio/${q.session_id}-p${pageNum}.md)`,
          __perfMarker: 'page-row-sentinel',
        },
      ]
      return {
        session_id: q.session_id,
        reset: false,
        rows,
        next_cursor: pageNum < 3 ? String(pageNum + 1) : null,
      }
    },
  } as unknown as GatewayClient

  const lib = new ArtifactLibrary(dir, cipher, () => 'owner-1', () => client)

  // 1. Cancellation mid-scan stops remaining RPCs
  const ac = new AbortController()
  const abortedCall = (lib.list as (q: { profile: string }, signal?: AbortSignal) => Promise<unknown>)(
    { profile: 'otto' },
    ac.signal,
  )
  await new Promise((r) => setTimeout(r, 15))
  ac.abort()
  await abortedCall.catch(() => {})
  await new Promise((r) => setTimeout(r, 40))
  const callsAfterAbort = transcriptCalls
  assert.ok(
    callsAfterAbort < 25,
    `Cancelled ArtifactLibrary.list() kept scanning to completion (${callsAfterAbort} transcript RPCs)`,
  )

  // 2. Full scan then second scan: running sessions with unchanged (last_active_at, message_count) must NOT re-scan all pages
  transcriptCalls = 0
  JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
    if (
      Array.isArray(value) &&
      value.length > 0 &&
      typeof value[0] === 'object' &&
      value[0] !== null &&
      '__perfMarker' in value[0]
    ) {
      stringifyPageRowsCalls++
    }
    return (origStringify as (...a: unknown[]) => string)(value, ...rest)
  }) as typeof JSON.stringify
  try {
    await lib.list({ profile: 'otto' })
    assert.equal(
      stringifyPageRowsCalls,
      0,
      `sessionFiles called JSON.stringify(page.rows) ${stringifyPageRowsCalls} times for size estimation`,
    )
    const afterFirst = transcriptCalls
    assert.equal(afterFirst, 60)

    transcriptCalls = 0
    await lib.list({ profile: 'otto' })
    assert.equal(
      transcriptCalls,
      0,
      `Second list() re-scanned running sessions (${transcriptCalls} transcript RPCs instead of 0)`,
    )

    // Regression check: running: true -> false transition with unchanged metadata MUST rescan once and persist stamp!
    for (let i = 0; i < 10; i++) sessions[i].running = false
    transcriptCalls = 0
    await lib.list({ profile: 'otto' })
    assert.equal(
      transcriptCalls,
      30,
      `running->settled transition must perform one final scan for the 10 settled sessions (got ${transcriptCalls} RPCs)`,
    )
    // Fresh ArtifactLibrary instance loading from disk should now see persisted stamps (0 RPCs!)
    const coldLib = new ArtifactLibrary(dir, cipher, () => 'owner-1', () => client)
    transcriptCalls = 0
    await coldLib.list({ profile: 'otto' })
    assert.equal(
      transcriptCalls,
      0,
      `Fresh ArtifactLibrary after settled persistence must hit disk stamps with 0 RPCs (got ${transcriptCalls})`,
    )
  } finally {
    JSON.stringify = origStringify
  }

  // 3. LRU cap on this.latest across 15 profiles
  const smallClient = {
    request: async (method: string) =>
      method === 'session.list' ? { scope: 'stored', sessions: [], next_cursor: null } : { rows: [] },
  } as unknown as GatewayClient
  const lib2 = new ArtifactLibrary(dir, cipher, () => 'owner-1', () => smallClient)
  for (let i = 0; i < 15; i++) {
    await lib2.list({ profile: 'bot' + i })
  }
  const latestSize = (lib2 as unknown as { latest: Map<string, unknown> }).latest.size
  assert.ok(latestSize <= 8, `ArtifactLibrary.latest grew unbounded to ${latestSize} profiles (expected <= 8)`)
})

// =========================================================================
// E-19: SealedFile cache, ArtifactThumbnails LRU, ArtifactGrants LRU, VideoPosters prune, OfflinePages, shrinkPicture
// =========================================================================

test('E-19a: SealedFile caches reads across Recovery, Outbox, MemoTakes, BrowserHistory, invalidates cross-instance and fails closed when locked', async (t) => {
  const dir = makeDir(t, 'hq-sealed-perf-')
  const { cipher, counts, reset, setUnlocked } = countingCipher(true)

  // Recovery
  const recovery = new Recovery(dir, cipher, (p) => '/Users/me/' + p)
  new SealedFile(dir, cipher, 'unconfirmed').save([])
  reset()
  for (let i = 0; i < 10; i++) recovery.list()
  assert.ok(counts().decrypts <= 1, `Recovery.list() x10 ran ${counts().decrypts} decryptString calls`)

  // Outbox
  const outbox = new Outbox(dir, cipher, (p) => '/Users/me/' + p, {
    draftGrant: () => ({ file: { id: 'f', name: 'a.txt', mime: 'text/plain', bytes: 1 }, fingerprint: 'fp' }),
    recover: async (g) => g.file,
  })
  outbox.perform({ action: 'add', id: 'm1', text: 'hello', profile: 'otto', key: 'otto::', files: [] })
  reset()
  for (let i = 0; i < 10; i++) outbox.list()
  assert.ok(counts().decrypts <= 1, `Outbox.list() x10 ran ${counts().decrypts} decryptString calls`)

  // BrowserHistory
  const bh = new BrowserHistory(dir, cipher, (p) => '/Users/me/' + p)
  bh.perform({ action: 'pin', profile: 'otto', sid: 's1', url: 'https://example.com', enabled: true })
  reset()
  for (let i = 0; i < 10; i++)
    bh.perform({ action: 'restore', profile: 'otto', sid: 's1', scope: '', remember: true, signIns: false })
  assert.ok(counts().decrypts <= 1, `BrowserHistory restore x10 ran ${counts().decrypts} decryptString calls`)

  // MemoTakes
  const takes = new MemoTakes(dir, cipher, () => 'owner-1')
  new SealedFile(dir, cipher, 'memo-takes').save([])
  reset()
  for (let i = 0; i < 10; i++) takes.list()
  assert.ok(counts().decrypts <= 1, `MemoTakes.list() x10 ran ${counts().decrypts} decryptString calls`)

  // Cross-instance invalidation + fail closed on locked Keychain
  const a = new SealedFile<{ v: number }>(dir, cipher, 'shared-test')
  const b = new SealedFile<{ v: number }>(dir, cipher, 'shared-test')
  a.save({ v: 1 })
  assert.equal(b.read()?.v, 1)
  a.save({ v: 2 })
  assert.equal(b.read()?.v, 2, 'cross-instance save must invalidate cache')
  setUnlocked(false)
  assert.throws(() => b.read(), /Unlock secure storage/)
  setUnlocked(true)
  a.clear()
  assert.equal(b.read(), undefined, 'cross-instance clear must invalidate cache')

  // Regression check: saveAsync() write failure must propagate to caller without emitting unhandledRejection
  const blockingFile = join(dir, 'not-a-dir')
  writeFileSync(blockingFile, 'x')
  const failing = new SealedFile<{ v: number }>(blockingFile, cipher, 'fail-write')
  let unhandled = 0
  const onUnhandled = () => {
    unhandled++
  }
  process.on('unhandledRejection', onUnhandled)
  try {
    await assert.rejects(failing.saveAsync({ v: 1 }), /encrypted offline copy/)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(unhandled, 0, 'saveAsync() failure must not emit unhandledRejection')
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('E-19b/c/d/e/f: ArtifactThumbnails LRU, ArtifactGrants LRU, VideoPosters amortized prune, OfflinePages cached secret, shrinkPicture fast-path', async (t) => {
  const dir = makeDir(t, 'hq-media-perf-')
  const { cipher, counts, reset, setUnlocked } = countingCipher(true)

  // 1. ArtifactThumbnails: 20 cached thumbs requested twice
  const thumbDir = join(dir, 'thumbs')
  const thumbs = new ArtifactThumbnails({
    root: thumbDir,
    cipher,
    owner: () => 'home',
    limit: () => 50 * 1024 * 1024,
    shrink: (data) => ({ data, mime: 'image/png' }),
    open: async (ref) => ({
      size: 4,
      stamp: 'st-' + ref.path,
      read: async () => Buffer.from('img!'),
    }),
  })
  for (let i = 0; i < 20; i++) await thumbs.get({ profile: 'otto', sid: 's1', path: `/a/p${i}.png` })
  reset()
  for (let i = 0; i < 20; i++) await thumbs.get({ profile: 'otto', sid: 's1', path: `/a/p${i}.png` })
  assert.equal(
    counts().decrypts,
    0,
    `ArtifactThumbnails 2nd pass over 20 thumbs ran ${counts().decrypts} decryptString calls (expected 0 via LRU)`,
  )

  // 2. ArtifactGrants: resolve 20 local tile grants
  const grantDir = join(dir, 'grants')
  const localFile = join(dir, 'report.html')
  writeFileSync(localFile, '<h1>ok</h1>')
  const grants = new ArtifactGrants(grantDir, cipher, () => 'home')
  const tiles: Tile[] = []
  for (let i = 0; i < 20; i++) {
    const tile = {
      id: 'pin-' + i,
      profile: 'otto',
      value: localFile,
      pinnedAt: 1000 + i,
    } as Tile
    tiles.push(tile)
    const commit = await grants.prepare(tile, localFile)
    commit?.()
  }
  reset()
  const freshGrants = new ArtifactGrants(grantDir, cipher, () => 'home')
  for (const tile of tiles) {
    assert.equal(await freshGrants.resolve(tile, localFile), localFile)
  }
  assert.ok(
    counts().decrypts <= 1,
    `ArtifactGrants.resolve() x20 ran ${counts().decrypts} decryptString calls (expected <= 1)`,
  )
  setUnlocked(false)
  assert.equal(await freshGrants.resolve(tiles[0], localFile), undefined, 'locked Keychain must fail closed')
  setUnlocked(true)

  // 3. VideoPosters: amortized prune() across 10 saves
  const posterDir = join(dir, 'posters')
  const posters = new VideoPosters({ root: posterDir, cipher, owner: () => 'home', known: () => {} })
  let pruneCalls = 0
  const origPrune = (posters as unknown as { prune: () => Promise<void> }).prune.bind(posters)
  ;(posters as unknown as { prune: () => Promise<void> }).prune = async () => {
    pruneCalls++
    return origPrune()
  }
  for (let i = 0; i < 10; i++) {
    await posters.apply({
      ref: { profile: 'otto', sid: 's1', path: `/Users/me/v${i}.mp4` },
      save: { duration: 10 },
    })
  }
  assert.ok(pruneCalls <= 2, `VideoPosters.prune() ran ${pruneCalls} times across 10 saves (expected <= 2)`)

  // 4. OfflinePages: cached picture secret across 10 keepPicture + 10 picture calls
  const offDir = join(dir, 'offline')
  const off = new OfflinePages(offDir, cipher, () => 'acct-1', () => true)
  await off.use(true)
  const samplePng = 'data:image/png;base64,' + Buffer.from('sample-picture-data').toString('base64')
  await off.keepPicture('/studio/seed.png', samplePng)
  reset()
  for (let i = 0; i < 10; i++) {
    await off.keepPicture(`/studio/p${i}.png`, samplePng)
    assert.equal(await off.picture(`cached:path:/studio/p${i}.png`), samplePng)
  }
  assert.equal(
    counts().decrypts,
    0,
    `OfflinePages secret() ran ${counts().decrypts} decryptString calls across 20 picture ops (expected 0)`,
  )

  // 5. shrinkPicture: fast-path small PNG without nativeImage decode & reject huge PNG bomb
  const harness = makeElectronHarness()
  const { shrinkPicture } = harness.loadModule<typeof import('../electron/shrinkPicture')>(
    '../electron/shrinkPicture',
  )
  const smallPng = Buffer.alloc(32)
  smallPng.write('\x89PNG\r\n\x1a\n', 0, 'latin1')
  smallPng.writeUInt32BE(200, 16)
  smallPng.writeUInt32BE(150, 20)
  const fast = shrinkPicture(smallPng, 'image/png', 480)
  assert.equal(fast?.data, smallPng)
  assert.equal(
    harness.nativeImageCalls(),
    0,
    `shrinkPicture called nativeImage.createFromBuffer ${harness.nativeImageCalls()} times for small 200x150 PNG`,
  )
  const bombPng = Buffer.alloc(32)
  bombPng.write('\x89PNG\r\n\x1a\n', 0, 'latin1')
  bombPng.writeUInt32BE(20000, 16)
  bombPng.writeUInt32BE(20000, 20)
  assert.equal(shrinkPicture(bombPng, 'image/png', 480), undefined, 'shrinkPicture must reject >64M pixel bomb')
  assert.equal(harness.nativeImageCalls(), 0, 'decompression bomb must be rejected before nativeImage decode')
})
