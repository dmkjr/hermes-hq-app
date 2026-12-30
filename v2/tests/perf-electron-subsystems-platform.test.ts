import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { AddOns } from '../electron/addOns'
import { BotTransfer, runId, type TransferEnd } from '../electron/botTransfer'
import { CloudManager } from '../electron/cloudManager'
import type { CloudPortal } from '../electron/cloudPortal'
import { GatewayHttpError, type GatewayHttp } from '../electron/gatewayHttp'
import { HermesUpdates } from '../electron/hermesUpdates'
import { LinkedChats, type LinkedClient } from '../electron/linkedChat'
import { MacAccess, macFile } from '../electron/macAccess'
import { MacPush } from '../electron/macPush'
import { MacPushGateways } from '../electron/macPushGateways'
import * as maintenance from '../electron/maintenance'
import { MenuBarProgress } from '../electron/menuBarProgress'
import type { SecureCipher } from '../electron/privateRecord'
import { TasksWidget, type TasksSource } from '../electron/tasksWidget'
import { TileWidgets, widgetTileId } from '../electron/tileWidgets'
import { DesktopPreferences, localModels, reconcileModels, type ModelView } from '../electron/uiPreferences'
import { detectDeviceFacts, realDescriptorHost } from '../electron/userDevice/descriptor'
import { wantedPush } from '../src/shared/addOns'
import type { GatewaySection, GatewaySnapshot } from '../src/shared/gateways'
import type { LinkedRequest, LinkedSource, LinkedView } from '../src/shared/linkedBots'
import { toMessages } from '../src/shared/messages'
import { normalizeTaskList } from '../src/shared/tasks'
import type { Bot, Chat, DesktopEvent, Message } from '../src/shared/types'

const makeDir = (t: TestContext, prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function countingCipher() {
  let encrypts = 0
  let decrypts = 0
  const cipher: SecureCipher = {
    isEncryptionAvailable: () => true,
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
  }
}

// =========================================================================
// E-23: LinkedChats & linkedReading O(N^2) CPU + unbounded Maps
// =========================================================================

test('E-23: LinkedChats memoizes streaming projection (avoiding O(N^2) card scans) and prunes presentation/fileDrafts/travelling/unsure', async (t) => {
  const rows: Message[] = []
  for (let i = 0; i < 400; i++) {
    if (i % 10 === 0) {
      rows.push(
        toMessages([
          {
            role: 'tool',
            name: 'ask_to_act',
            timestamp: 1000 + i,
            args: { question: `Choice #${i}?`, choices: ['Option A', 'Option B'] },
            tool_call_id: 'ask-' + i,
            text: '{"ok":true}',
          },
        ] as never)[0],
      )
    } else {
      rows.push({
        id: 'row:' + i,
        role: i % 2 === 0 ? 'user' : 'assistant',
        text: `Message number ${i} with normal prose.`,
        time: 1000 + i,
      })
    }
  }
  const directory: GatewaySection[] = [
    { id: '', name: 'Home', state: 'online', bots: [] },
    {
      id: 'shop',
      name: 'Studio',
      state: 'online',
      bots: [{ profile: 'juno', name: 'Juno', unread: 0, working: false }],
    } as unknown as GatewaySection,
  ]
  let saved: LinkedSource[] | undefined
  let emitEvent!: (event: DesktopEvent) => void
  const published: LinkedView[] = []
  let activeSid = 'sid-main'
  const sessions = Array.from({ length: 50 }, (_, i) => ({
    session_id: 'sid-' + i,
    title: 'Session ' + i,
    last_active_at: 1000 + i,
  }))
  const links = new LinkedChats(
    '',
    {
      read: () => saved,
      save: (next) => {
        saved = next
      },
    },
    async () => directory,
    (_id, emit) => {
      emitEvent = emit
      return {
        hermes: true,
        roster: async () => [{ id: 'juno', name: 'Juno' } as Bot],
        mainSession: async () => 'sid-main',
        sessions: async () => ({ scope: 'stored', sessions, next_cursor: null }) as never,
        open: async ({ sid }) =>
          ({
            sid: sid ?? 'sid-main',
            running: true,
            generation: 1,
            prompts: [],
            queued: [],
            rows: sid && sid !== 'sid-main' ? [{ id: 'r-' + sid, role: 'assistant', text: 'hi ' + sid, time: 1 }] : rows,
          }) as unknown as Chat,
        adopt: async (ids) => ids.map((id) => ({ id, name: id + '.txt', mime: 'text/plain', bytes: 4 })),
        send: async () => ({ sid: activeSid, run: 'r1', status: 'started' }),
        close: () => {},
      } as LinkedClient
    },
    () => false,
    (_, view) => published.push(view),
  )
  await links.list({ refresh: true })
  t.after(() => links.close())
  await links.list({ change: { id: 'shop', profile: 'juno', enabled: true } })
  let view = (await links.request({
    action: 'open',
    token: 'tab',
    id: 'shop',
    profile: 'juno',
    reading: { thoughts: false },
  }))!

  // Measure 25 streaming ticks calling state() via message.delta
  const linkObj = (links as unknown as { link: Record<string, unknown> }).link
  const callState = () => (links as unknown as { state: (l: unknown) => LinkedView }).state(linkObj)

  // Warm first state
  callState()
  const t0 = performance.now()
  for (let tick = 0; tick < 25; tick++) {
    emitEvent({
      kind: 'chat',
      profile: 'juno',
      sid: 'sid-main',
      type: 'message.delta',
      payload: { delta: ' token' + tick },
    } as unknown as DesktopEvent)
    callState()
  }
  const streamMs = performance.now() - t0
  // On main (O(N^2) x 25 ticks on 400 rows w/ 40 cards + 400 SHA-256/tick), this takes ~150-500ms;
  // with WeakMap memoization & settled-card decision cache it should take < 35ms!
  assert.ok(streamMs < 35, `25 streaming state() ticks on 400-row/40-card thread took ${streamMs.toFixed(1)}ms (expected < 35ms)`)

  // Switch sessions 45x with attached files and draftUpload events -> verify maps stay bounded!
  view = (await links.request({
    token: 'tab',
    scope: view.scope,
    owner: view.owner,
    action: 'sessions',
  } as LinkedRequest))!

  for (let i = 0; i < 45; i++) {
    activeSid = 'sid-' + i
    view = (await links.request({
      token: 'tab',
      scope: view.scope,
      owner: view.owner,
      action: 'attach',
      files: ['file-' + i],
    } as LinkedRequest))!
    emitEvent({ kind: 'draftUpload', file: 'file-' + i, state: 'uploading', percent: 50 })
    view = (await links.request({
      token: 'tab',
      scope: view.scope,
      owner: view.owner,
      action: 'select',
      session: 'sid-' + i,
    } as LinkedRequest))!
  }
  const presentation = (linkObj.presentation as Map<string, string> | undefined)?.size ?? 0
  const fileDrafts = (linkObj.fileDrafts as Map<string, unknown>).size
  const travelling = (linkObj.travelling as Map<string, unknown>).size
  assert.ok(presentation < 50, `link.presentation leaked across 45 session switches: size=${presentation}`)
  assert.ok(fileDrafts <= 16, `link.fileDrafts grew unbounded across 45 switches: size=${fileDrafts}`)
  assert.ok(travelling <= 16, `link.travelling grew unbounded across 45 switches: size=${travelling}`)
  links.close()
})

// =========================================================================
// E-27: HermesUpdates + maintenance, AddOns, MacAccess, MacPushGateways, TasksWidget, TileWidgets
// =========================================================================

test('E-27a: HermesUpdates diffs identical polls, slows cadence when sheet closed, and maintenance uses single-pass masking', async () => {
  const lines2000 = [
    '=== hermes-update started now',
    ...Array.from({ length: 1998 }, (_, i) => `step ${i} ok`),
    'token=fictional_secret_12345',
  ]
  const waits: number[] = []
  let pollCount = 0
  let broadcasts = 0
  const http: GatewayHttp = async (q) => {
    if (q.path === '/api/actions/hermes-update/status') {
      pollCount++
      if (pollCount <= 10) {
        return {
          action_id: 'update-0001',
          running: true,
          lines: lines2000,
        }
      }
      return { action_id: 'update-0001', running: false, exit_code: 0, lines: lines2000 }
    }
    if (q.path === '/api/hermes/update/receipt') return { summary: { outcome: 'success', post_version: '1.1' } }
    return { version: '1.1' }
  }
  let ended = false
  const updates = new HermesUpdates({
    http: () => http,
    about: () => ({ name: 'Studio', address: 'studio.example.com' }),
    gateways: () => ['studio'],
    locked: () => false,
    botName: (_, p) => p,
    changed: () => {
      broadcasts++
    },
    ended: () => {
      ended = true
    },
    wait: async (ms) => {
      waits.push(ms)
      await new Promise(setImmediate)
    },
  })
  // Adopt with no open viewer (live.shown.size === 0)
  updates.adopt('studio', { profile: 'default', operation: 'hermes-update', actionId: 'update-0001' })
  for (let i = 0; i < 500 && !ended; i++) await new Promise(setImmediate)
  assert.equal(ended, true)
  // On main: 1 adopt + 11 poll patches + 1 confirm + 1 end = 14 broadcasts!
  // With diffing: 1 adopt + 1 first poll change + 1 confirm + 1 end = <= 5 broadcasts!
  assert.ok(broadcasts <= 5, `HermesUpdates broadcast ${broadcasts} times on 10 identical polls (expected <= 5)`)
  // Sheet closed -> poll wait must slow to >= 10_000ms (main uses 2_000ms!)
  assert.ok(
    waits.slice(0, 10).every((ms) => ms >= 10_000),
    `HermesUpdates polled at ${waits.slice(0, 5).join(',')}ms while sheet was closed (expected >= 10000ms)`,
  )

  // Verify maintenance.updateStatus redacts secrets cleanly in single pass
  const st = await maintenance.updateStatus(http, { actionId: 'update-0001' })
  assert.equal(st.status.lines.at(-1), 'token=[redacted]')
  // Verify maintenance.ts does not double-map maskSecrets (`clean`) after maskSecrets(joined)
  const maintSrc = readFileSync(join(import.meta.dirname, '../electron/maintenance.ts'), 'utf8')
  assert.doesNotMatch(
    maintSrc,
    /maskSecrets\([\s\S]{0,120}\.join\('\\n'\)\)[\s\S]{0,120}\.map\(clean\)/,
    'maintenance.ts still double-runs maskSecrets via .map(clean) after masking joined lines',
  )
})

test('E-27b: AddOns bounds botsWithout concurrency (3-4) and eliminates 500ms busy-poll in follow()', async (t) => {
  const dir = makeDir(t, 'hq-addons-perf-')
  let active = 0
  let peak = 0
  let now = 1_800_000_000_000
  const waitCalls: number[] = []
  let online = true
  const bots = [
    { id: 'default', name: 'Hermes' },
    ...Array.from({ length: 12 }, (_, i) => ({ id: 'bot' + i, name: 'Bot ' + i })),
  ]
  const addOns = new AddOns({
    cloud: false,
    file: join(dir, 'add-ons.json'),
    writable: () => true,
    online: () => online,
    now: () => now,
    bots: () => bots,
    http: async ({ path }) => {
      if (path.endsWith('/status')) return { pluginVersion: wantedPush }
      throw new GatewayHttpError(404)
    },
    plugins: async (_profile, q) => {
      if (q.action === 'list') {
        active++
        peak = Math.max(peak, active)
        await new Promise((r) => setTimeout(r, 25))
        active--
        return { plugins: [] } as never
      }
      return { ok: true }
    },
    emit: () => {},
    wait: async (ms) => {
      waitCalls.push(ms)
      now += ms
      await new Promise(setImmediate)
    },
  })

  // 1. botsWithout() concurrency 3-4 instead of serial 1
  const t0 = performance.now()
  await addOns.request({ action: 'launch' })
  const elapsed = performance.now() - t0
  assert.ok(peak >= 2 && peak <= 4, `AddOns.botsWithout peak concurrency was ${peak} (expected 2..4)`)
  assert.ok(elapsed < 220, `AddOns.botsWithout took ${elapsed.toFixed(0)}ms for 12 bots (expected < 220ms)`)

  // 2. follow(..., true) over 10 minutes must NOT busy-poll wait(500) 1,200 times
  await addOns.request({ action: 'byHand', on: true })
  waitCalls.length = 0
  const startNow = now
  await addOns.request({ action: 'install' })
  for (let i = 0; i < 5000 && now - startNow < 10 * 60_000; i++) await new Promise(setImmediate)
  addOns.close()
  const halfSecPolls = waitCalls.filter((ms) => ms <= 500).length
  assert.equal(halfSecPolls, 0, `AddOns.follow() executed ${halfSecPolls} busy-poll wait(500) calls over 10m`)
})

test('E-27c: MacAccess coalesces completion writes (preserving pre-effect mutation receipts) and MacPushGateways caps concurrency <= 3', async (t) => {
  const dir = makeDir(t, 'hq-mac-perf-')
  const { cipher, counts, reset } = countingCipher()
  const file = macFile(dir, 'acct-1', cipher)
  // 15 read-only requests + 5 mutating requests in one batch (populated after initial grant setup)
  let requests: unknown[] = []
  const batchRequests = [
    ...Array.from({ length: 15 }, (_, i) => ({
      op: 'contacts.search',
      id: (i + 1).toString(16).padStart(32, '0'),
      profile: 'otto',
      created: Date.now() / 1000,
      args: { query: 'test', fields: ['email'] },
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      op: 'calendar.create',
      id: (i + 101).toString(16).padStart(32, '0'),
      profile: 'otto',
      created: Date.now() / 1000,
      args: { title: 'Meet ' + i, start: '2028-05-02' },
    })),
  ]
  let mutBeforeWriteVerified = true
  const mac = new MacAccess({
    account: 'acct-1',
    file,
    native: async (q) => {
      if (q.action === 'status' || q.action === 'authorize') {
        return { contacts: 'allowed', calendar: 'allowed', permission: 'allowed' }
      }
      if (q.action === 'perform' && q.op === 'calendar.create') {
        // Invariant: pre-effect durable reservation MUST already be on disk before mutation runs!
        const persisted = file.read()
        if (!persisted?.writes.length) mutBeforeWriteVerified = false
        return { status: 'done', result: { event: { id: 'ev' } } }
      }
      return { status: 'done', result: { count: 0, contacts: [] } }
    },
    http: async (req) => {
      if (req.method === 'PUT') return { ok: true, access: (req.body as { access: unknown }).access }
      if (req.path.endsWith('/pending')) return { requests }
      return { ok: true, accepted: true }
    },
    writable: () => true,
    visible: () => true,
    approve: async () => {},
    privacy: async () => {},
  })
  const st = await mac.run({ action: 'status' })
  t.after(() => mac.close())
  await mac.run({ action: 'save', grants: ['contacts.email', 'calendar.write'], revision: st.revision })
  requests = batchRequests
  reset()
  await mac.run({ action: 'sync' })
  const { encrypts } = counts()
  assert.equal(mutBeforeWriteVerified, true, 'mutating op must persist pre-effect reservation before executing')
  // On main: 20 requests x 2 saves x 2 encrypts (probe+payload) = 80 encryptString calls!
  // After fix: 5 pre-effect mutation reservations + 1 coalesced batch completion write = <= 8 encryptString calls!
  assert.ok(encrypts <= 8, `MacAccess 20-request batch ran ${encrypts} encryptString calls (expected <= 8)`)
  mac.close()

  // Regression check: MacAccess must NOT flush dirty read-only updates in finally after close()/pause()
  let postCloseWrites = 0
  let closeDuringResult!: () => void
  const mac2 = new MacAccess({
    account: 'acct-close',
    file: {
      read: () => ({
        device: '00000000-0000-4000-8000-000000000001',
        revision: 'rev-1',
        grants: ['contacts.email'],
        since: 1,
        registered: true,
        recent: [],
        drafts: [],
        writes: [],
      }),
      write: () => {
        postCloseWrites++
      },
    },
    native: async () => ({ contacts: 'allowed', status: 'done', result: { count: 0, contacts: [] } }),
    http: async (req) => {
      if (req.method === 'PUT') return { ok: true, access: (req.body as { access: unknown }).access }
      if (req.path.endsWith('/pending'))
        return {
          requests: [
            {
              op: 'contacts.search',
              id: 'b'.repeat(32),
              profile: 'otto',
              created: Date.now() / 1000,
              args: { query: 'test', fields: ['email'] },
            },
          ],
        }
      closeDuringResult()
      return { ok: true, accepted: true }
    },
    writable: () => true,
    visible: () => true,
    approve: async () => {},
    privacy: async () => {},
  })
  closeDuringResult = () => mac2.close()
  await mac2.run({ action: 'sync' }).catch(() => {})
  assert.equal(postCloseWrites, 0, 'MacAccess finally must not write after close()/pause()')

  // MacPushGateways concurrency cap <= 3 across 12 closed gateways
  const pushDir = join(dir, 'push')
  const topic = 'com.hqbot.preview2.mac'
  const scope = (id: string) => createHash('sha256').update('s:' + id).digest('hex')
  const gateways = Array.from({ length: 12 }, (_, i) => ({
    id: 'gw-' + i,
    name: 'GW ' + i,
    base: `https://gw${i}.example.com`,
  }))
  const push = new MacPush(
    pushDir,
    cipher,
    {
      pushTopic: () => topic,
      pushPermission: async () => 'allowed',
      observePush() {},
      localPush: () => false,
      register: async () => 'b'.repeat(64),
      unregister() {},
    },
    scope,
    () => {},
  )
  let activeConnects = 0
  let peakConnects = 0
  const pg = new MacPushGateways(pushDir, cipher, push, {
    gateways: () => gateways,
    scope,
    connect: () => {
      activeConnects++
      peakConnects = Math.max(peakConnects, activeConnects)
      return {
        http: async (q) => {
          await new Promise((r) => setTimeout(r, 20))
          return q.method ? { ok: true } : { ok: true, seal: true, macPushTopics: [topic] }
        },
        close: () => {
          activeConnects--
        },
      }
    },
    readOnly: () => false,
    sleeping: () => false,
    generation: () => '',
    changed() {},
  })
  const snap: GatewaySnapshot = {
    state: 'online',
    bots: [],
    markers: [{ profile: 'otto', mutedUntil: 0, through: 1, unread: false }],
    alerts: { notifications: true, disabledAlerts: [] },
  }
  for (const gw of gateways) {
    const b = pg.bind({
      gateway: gw.id,
      scope: scope(gw.id),
      http: async () => ({ ok: true }),
      writable: () => true,
      generation: () => '',
      warn() {},
    })
    b.presence(snap)
    b.dispose()
  }
  // Turn on via one open gateway, then dispose and reconcile all 12 closed
  const b0 = pg.bind({
    gateway: gateways[0].id,
    scope: scope(gateways[0].id),
    http: async () => ({ ok: true, seal: true, macPushTopics: [topic] }),
    writable: () => true,
    generation: () => '',
    warn() {},
  })
  b0.presence(snap)
  await pg.set(gateways[0].id, true)
  b0.dispose()

  peakConnects = 0
  // Force check() across all 12 closed gateways
  const bCheck = pg.bind({
    gateway: 'open-helper',
    scope: scope('open-helper'),
    http: async () => ({ ok: true, seal: true, macPushTopics: [topic] }),
    writable: () => true,
    generation: () => '',
    warn() {},
  })
  await pg.check('open-helper')
  assert.ok(peakConnects <= 3, `MacPushGateways.check() hit peak concurrency ${peakConnects} across 12 gateways (expected <= 3)`)
  bCheck.dispose()

  // Also test reconcile() peak concurrency <= 3 by setting switch off while gateways fail then reconciling
  peakConnects = 0
  await pg.set(gateways[0].id, false).catch(() => {})
  // Trigger reconcile with 12 closed gateways needing removal/sync
  const bRe = pg.bind({
    gateway: gateways[0].id,
    scope: scope(gateways[0].id),
    http: async () => ({ ok: true, seal: true, macPushTopics: [topic] }),
    writable: () => true,
    generation: () => '',
    warn() {},
  })
  bRe.presence(snap)
  // Register gw-1..gw-11 again via applyAll and check peak
  peakConnects = 0
  await pg.set(gateways[0].id, true)
  assert.ok(peakConnects <= 3, `MacPushGateways.applyAll() hit peak concurrency ${peakConnects} (expected <= 3)`)
  bRe.dispose()
})

test('E-27d: TasksWidget coalesces rapid refreshes, prunes settled work, clears stop() timers; TileWidgets caches plan()', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hq-widgets-perf-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  // 1. TasksWidget rapid refresh coalescing & settled work cleanup
  const tasksDir = join(dir, 'tasks-w')
  const tw = new TasksWidget({ folder: tasksDir, reload: async () => {}, now: () => 1_800_000_000_000 })
  t.after(() => tw.stop())
  await tw.start()
  let reads = 0
  let releaseFirst!: () => void
  const firstRead = new Promise<void>((r) => {
    releaseFirst = r
  })
  const emptyList = normalizeTaskList({ rev: 1, tasks: [], sections: [], settings: { enabled: true, sort: 'smart' } })
  const source: TasksSource = {
    current: () => true,
    writable: () => true,
    read: async () => {
      if (++reads === 1) await firstRead
      return emptyList
    },
    finish: async (task) => task,
  }
  const words = { language: 'en' as const, dates: 'en-US', timezone: 'UTC', bots: [] }
  const calls = Array.from({ length: 10 }, () => tw.refresh('studio', 'Studio', words, source))
  await new Promise((r) => setTimeout(r, 15))
  releaseFirst()
  await Promise.all(calls)
  assert.ok(reads <= 2, `TasksWidget 10 rapid refreshes triggered ${reads} gateway reads (expected <= 2)`)
  const workMapSize = (tw as unknown as { work: Map<string, unknown> }).work.size
  assert.equal(workMapSize, 0, `TasksWidget.work retained ${workMapSize} settled promises`)

  // Verify stop() cancels pending 60ms fs-watch timer (0 post-stop drain() calls)
  let postStopDrains = 0
  const origDrain = (tw as unknown as { drain: () => Promise<void> }).drain.bind(tw)
  ;(tw as unknown as { drain: () => Promise<void> }).drain = async () => {
    postStopDrains++
    return origDrain()
  }
  await writeFile(join(tasksDir, 'ticks', 'probe.tmp'), '{}')
  await new Promise((r) => setTimeout(r, 10))
  tw.stop()
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(postStopDrains, 0, `TasksWidget fired ${postStopDrains} drain() calls after stop()`)

  // 2. TileWidgets short-TTL plan() cache across 10 draws
  const tileDir = join(dir, 'tile-w')
  await mkdir(join(tileDir, 'wants'), { recursive: true })
  await writeFile(
    join(tileDir, 'wants', 'small.default.json'),
    JSON.stringify({ family: 'small', width: 180, height: 180, at: 1_800_000_000 }),
  )
  let placedCalls = 0
  const tileWidgets = new TileWidgets({
    folder: tileDir,
    now: () => 1_800_000_000_000,
    reload: async () => {},
    placed: async () => {
      placedCalls++
      return ['small']
    },
    draw: async () => Buffer.from('jpg'),
  })
  const pins = Array.from({ length: 10 }, (_, i) => ({
    pin: 'p' + i,
    name: 'Tile ' + i,
    bot: 'Otto',
    page: 'main' as const,
    pageName: 'Main',
    shown: true,
  }))
  await tileWidgets.run('studio', 'Studio', { action: 'tiles', tiles: pins })
  placedCalls = 0
  for (let i = 0; i < 10; i++) {
    await tileWidgets.run('studio', 'Studio', {
      action: 'draw',
      pin: 'p' + i,
      item: { html: `<div>${i}</div>` },
    })
  }
  assert.ok(placedCalls <= 1, `TileWidgets.placed() ran ${placedCalls} times across 10 draws (expected <= 1)`)
  // Sanity: widgetTileId still usable
  assert.ok(widgetTileId('studio', 'p0').includes('.'))
})

// =========================================================================
// E-29: MenuBarProgress, BotTransfer, CloudManager
// =========================================================================

test('E-29a: MenuBarProgress diffs Tray title/tooltip and pauses timer on lock-screen/suspend', (t) => {
  const now = 1_800_000_000_000
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now })
  const dir = makeDir(t, 'hq-menubar-perf-')
  let titleSets = 0
  let tipSets = 0
  const power = new EventEmitter()
  const bar = new (MenuBarProgress as unknown as new (
    file: string,
    create: () => unknown,
    quit: () => void,
    power?: EventEmitter,
  ) => MenuBarProgress)(
    join(dir, 'choice.json'),
    () => ({
      setTitle: () => {
        titleSets++
      },
      setToolTip: () => {
        tipSets++
      },
      onOpen: () => {},
      destroy: () => {},
    }),
    () => {},
    power,
  )
  t.after(() => bar.dispose())
  // 2 running rows in grouped mode -> title stays constant "2" every second!
  bar.publish(
    '',
    {
      rows: [
        { id: 'a', kind: 'chat', profile: 'otto', name: 'Otto', sid: 'a', state: 'running', since: now },
        { id: 'b', kind: 'chat', profile: 'ivy', name: 'Ivy', sid: 'b', state: 'running', since: now },
      ],
    },
    { name: 'This Mac', open: () => {}, command: () => {}, show: () => {} },
  )
  titleSets = 0
  tipSets = 0
  t.mock.timers.tick(10_000)
  assert.equal(titleSets, 0, `MenuBarProgress called setTitle ${titleSets} times when title "2" never changed`)

  // Lock screen -> 0 ticks over 30s!
  power.emit('lock-screen')
  const tipsWhileLockedBefore = tipSets
  t.mock.timers.tick(30_000)
  assert.equal(
    tipSets,
    tipsWhileLockedBefore,
    `MenuBarProgress kept ticking while screen locked (${tipSets - tipsWhileLockedBefore} tip updates)`,
  )
  // Unlock screen -> resumes ticking!
  power.emit('unlock-screen')
  assert.ok(tipSets > tipsWhileLockedBefore, 'MenuBarProgress should refresh immediately on unlock-screen')
})

test('E-29b: BotTransfer.follow() stops on close() and terminates at deadline without infinite polling', async (t) => {
  let stopAll = false
  t.after(() => {
    stopAll = true
  })
  const size = 1024
  const upload = 'a1'.repeat(12)
  const makePair = (onStatus: () => void) => {
    let run = ''
    const here: TransferEnd = async (q) => {
      if (q.path === '/api/ops/transfer/profiles') return { names: ['ivy'], host: 'desk' }
      if (q.path === '/api/profiles') return { profiles: [{ name: 'ivy' }] }
      if (q.path === '/api/ops/transfer/pack') return { archive: '/tmp/a.tar', size, profiles: [{ name: 'ivy', sign_ins: [] }] }
      if (q.path === '/api/ops/transfer/pack/discard') return { ok: true }
      if (q.path === '/api/ops/backup/chunk') return { data: Buffer.alloc(size, 1).toString('base64'), offset: 0, size, done: true }
      throw new GatewayHttpError(404)
    }
    const there: TransferEnd = async (q) => {
      if (q.path === '/api/status') return { profile_import: 1, config_file_tooling: true }
      if (q.path === '/api/ops/transfer/chunk') return { upload_id: upload, received: size }
      if (q.path === '/api/ops/transfer/profiles') {
        if (q.method !== 'POST') return { names: ['default'] }
        run = runId((q.body as { request_key: string }).request_key)
        return { ok: true, action_id: run }
      }
      if (q.path === '/api/ops/transfer/profiles/status') {
        onStatus()
        return { running: !stopAll }
      }
      throw new GatewayHttpError(404)
    }
    return { here, there }
  }

  // 1. close() stops follow() during 'adding'
  let polls1 = 0
  let reachedAdding!: () => void
  const addingP = new Promise<void>((r) => {
    reachedAdding = r
  })
  const pair1 = makePair(() => {
    if (++polls1 === 1) reachedAdding()
  })
  const copy1 = new BotTransfer(pair1.here, {
    sleep: (ms) =>
      new Promise((r) => {
        const t = setTimeout(r, Math.min(ms, 10))
        t.unref?.()
      }),
  })
  await copy1.start('https://gw.example.com', pair1.there, [{ id: 'ivy', name: 'ivy' }])
  await addingP
  assert.equal(copy1.job?.phase, 'adding')
  await copy1.close()
  const pollsAtClose = polls1
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(polls1, pollsAtClose, `BotTransfer.follow() kept polling after close() (${polls1 - pollsAtClose} extra polls)`)

  // 2. Deadline terminates follow() cleanly with undo: 'ready'
  let polls2 = 0
  let fakeNow = 1_800_000_000_000
  const pair2 = makePair(() => {
    polls2++
  })
  const copy2 = new BotTransfer(pair2.here, {
    sleep: async (ms: number) => {
      fakeNow += ms
      if (polls2 > 5000) throw Error('INFINITE_LOOP_SENTINEL')
      await new Promise(setImmediate)
    },
    now: () => fakeNow,
  })
  await copy2.start('https://gw.example.com', pair2.there, [{ id: 'ivy', name: 'ivy' }])
  for (let i = 0; i < 6000 && copy2.job?.phase !== 'failed'; i++) await new Promise(setImmediate)
  assert.equal(copy2.job?.phase, 'failed', 'BotTransfer.follow() must stop on deadline')
  assert.equal(copy2.job?.undo, 'ready', 'Timed-out transfer should offer Undo')
  assert.ok(polls2 < 2500, `BotTransfer.follow() ran ${polls2} polls before stopping`)
})

test('E-29c: CloudManager caches tools/list per account during wake() and parallelizes 3 detail reads', async () => {
  let toolsListCalls = 0
  let activeDetail = 0
  let peakDetail = 0
  let polls = 0
  const agent = {
    id: 'a1',
    name: 'Otto',
    status: 'stopped',
    dashboardUrl: 'https://otto.agents.nousresearch.com',
  }
  const portal = {
    account: 'acct-1',
    assert: () => {},
    rpc: async (_acct: string, method: string, params: { name?: string; arguments?: { action?: string } }) => {
      if (method === 'tools/list') {
        toolsListCalls++
        return {
          tools: [
            { name: 'agent', inputSchema: { properties: { action: { enum: ['start'] }, id: { type: 'string' } } } },
            {
              name: 'agents',
              inputSchema: { properties: { action: { enum: ['list', 'status', 'cost_estimate'] }, id: { type: 'string' } } },
            },
            { name: 'team_gateway', inputSchema: { properties: { action: { enum: ['status'] }, id: { type: 'string' } } } },
          ],
        }
      }
      const action = params.arguments?.action
      if (params.name === 'agent' && action === 'start') {
        agent.status = 'starting'
        return { structuredContent: {} }
      }
      if (params.name === 'agents' && action === 'list') {
        if (agent.status === 'starting' && ++polls >= 5) agent.status = 'running'
        return { structuredContent: { agents: [agent] } }
      }
      // 3 detail reads: status, cost_estimate, team_gateway.status
      activeDetail++
      peakDetail = Math.max(peakDetail, activeDetail)
      await new Promise((r) => setTimeout(r, 25))
      activeDetail--
      if (params.name === 'agents' && action === 'status') return { structuredContent: { agents: [agent] } }
      if (params.name === 'agents' && action === 'cost_estimate') return { structuredContent: { hourlyUsd: 0.05 } }
      return { structuredContent: { team_gateway: { enabled: true } } }
    },
  } as unknown as CloudPortal

  const cloud = new CloudManager(portal)
  const nav = { open: async () => {}, desktop: async () => {}, connect: async () => {}, clear: () => {} }
  await cloud.wake('https://otto.agents.nousresearch.com', new AbortController().signal, async () => {})
  await cloud.command('mac', { kind: 'detail', account: 'acct-1', agent: 'a1' }, new AbortController().signal, nav)

  assert.equal(toolsListCalls, 1, `CloudManager called tools/list ${toolsListCalls} times across wake() + detail (expected 1)`)
  assert.ok(peakDetail >= 2, `CloudManager serialized detail reads (peak concurrency=${peakDetail}, expected >= 2)`)
})

// =========================================================================
// E-31: userDevice/descriptor (0 execFileSync) & uiPreferences (async fs + O(N) prefix Set)
// =========================================================================

test('E-31a: userDevice/descriptor avoids execFileSync via process.getSystemVersion() and provides async fs detection', async () => {
  const src = readFileSync(join(import.meta.dirname, '../electron/userDevice/descriptor.ts'), 'utf8')
  assert.ok(!src.includes('execFileSync'), 'descriptor.ts must not use execFileSync')

  const proc = process as unknown as { getSystemVersion?: () => string }
  const hadGetSysVer = 'getSystemVersion' in proc
  const origGetSysVer = proc.getSystemVersion
  proc.getSystemVersion = () => '26.4.1'
  try {
    const facts = detectDeviceFacts(
      realDescriptorHost({ appVersion: '2.0.0', findOnPath: () => '/bin/bash', hermesToolsDirs: [] }),
      'dev-1',
    )
    assert.equal(facts.descriptor.os_version, 'macOS 26.4.1')
  } finally {
    if (hadGetSysVer) proc.getSystemVersion = origGetSysVer
    else delete proc.getSystemVersion
  }

  const mod = (await import('../electron/userDevice/descriptor')) as Record<string, unknown>
  assert.equal(typeof mod.detectDeviceFactsAsync, 'function', 'detectDeviceFactsAsync must be exported')
})

test('E-31b: uiPreferences uses async fs/promises in localModels/DesktopPreferences.sync and O(N) prefix lookup in reconcileModels', async (t) => {
  const src = readFileSync(join(import.meta.dirname, '../electron/uiPreferences.ts'), 'utf8')
  assert.ok(!src.includes('readFileSync') && !src.includes('writeFileSync'), 'uiPreferences.ts must use async fs/promises')
  assert.ok(!src.includes('[...existing].some('), 'reconcileModels must use O(1) prefix Set instead of [...existing].some()')

  const dir = makeDir(t, 'hq-uiprefs-perf-')
  const prefsPath = join(dir, 'ui-preferences.json')
  // Create a 3 MB fictional ui-preferences.json + 30 providers x 100 models
  const catalog = Array.from({ length: 30 }, (_, p) => ({
    slug: 'provider' + p,
    models: Array.from({ length: 100 }, (_, m) => `model-${m}`),
  }))
  const visible = catalog.flatMap((c) => c.models.map((m) => `${c.slug}::${m}`))
  writeFileSync(
    prefsPath,
    JSON.stringify({
      version: 1,
      generation: 'g1',
      revision: 1,
      values: {
        'hermes.desktop.visible-models': JSON.stringify(visible),
        'hermes.desktop.known-models': JSON.stringify(visible),
        padding: 'x'.repeat(1_500_000),
      },
    }),
  )

  const t0 = performance.now()
  const blank: ModelView = { stars: [], folded: [], presets: {}, hidden: [] }
  const rec = reconcileModels(
    blank,
    { values: { 'hermes.desktop.visible-models': JSON.stringify(visible) } },
    catalog,
  )
  const recMs = performance.now() - t0
  assert.ok(rec.view.hidden.length === 0)
  assert.ok(recMs < 150, `reconcileModels with 30x100 models took ${recMs.toFixed(1)}ms`)

  // Verify localModels returns a Promise (async)
  const lmResult = localModels(prefsPath, (store) => reconcileModels(blank, store, catalog))
  assert.ok(
    lmResult && typeof (lmResult as unknown as Promise<unknown>).then === 'function',
    'localModels must be async (return a Promise using fs/promises)',
  )
  await lmResult

  const { cipher } = countingCipher()
  const dp = new DesktopPreferences(dir, cipher, prefsPath)
  const synced = await dp.sync('owner-1', { ...blank, stars: ['provider0::model-0'] }, catalog, () => true)
  assert.deepEqual(synced.stars, ['provider0::model-0'])
})
