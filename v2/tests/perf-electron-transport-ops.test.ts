import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import WS from 'ws'
import { clawAlerts, hermesAlerts } from '../electron/alertSources'
import { BackgroundAlerts, type AlertChat, type AlertHandlers } from '../electron/backgroundAlerts'
import { BackgroundGateways } from '../electron/backgroundGateways'
import { Delivery } from '../electron/delivery'
import { DraftUploads, type DraftFile } from '../electron/draftUploads'
import { gatewayConfig } from '../electron/gatewayConfig'
import type { GatewayHttp } from '../electron/gatewayHttp'
import { GatewayRequests } from '../electron/gatewayRequests'
import { GatewaySessions, readGatewaySessions } from '../electron/gatewaySessions'
import { GatewaySourceBroker, ReadBudget, type GatewaySource } from '../electron/gatewaySourceBroker'
import { GeminiLive } from '../electron/geminiLive'
import { historyPage, type LinkedHistory } from '../electron/linkedHistory'
import { MediaStreams } from '../electron/mediaStreams'
import type { Recovery, SendEvidence } from '../electron/recovery'
import { remoteKanban } from '../electron/remoteKanban'
import { remoteTasks } from '../electron/remoteTasks'
import { ScreenShots } from '../electron/screenShots'
import { searchMessages } from '../electron/sessionSearch'
import { TogetherRoster } from '../electron/togetherRoster'
import { WebVideos } from '../electron/webVideo'
import type { Bot, Chat, Question } from '../src/shared/types'
import { parseHead } from '../src/hq/heads/head'
import type { LiveEvent } from '../src/shared/liveVoice'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'

// ---------------------------------------------------------------------------
// E-20: GatewaySourceBroker O(G^2) sources() recomputation & base64 diffing
// ---------------------------------------------------------------------------
test('E-20: GatewaySourceBroker computes sources() once per publish/changed instead of O(G^2) and skips redundant base64 resends', (t) => {
  const bigPhoto = 'data:image/png;base64,' + 'A'.repeat(80_000)
  const sampleHead = parseHead({ theme: 'robot', shape: 'blob', face: 'pill', seed: 7 })!
  const list: GatewaySource[] = Array.from({ length: 15 }, (_, i) => ({
    id: 'gw-' + i,
    name: 'Studio ' + i,
    generation: '1',
    permissions: 'list',
    presence: () => ({
      state: 'online',
      bots: [
        {
          profile: 'bot-' + i,
          name: 'Bot ' + i,
          unread: 0,
          working: false,
          created: 1_700_000_000_000 + i,
          face: { shape: 'blob', color: '#445566', head: { ...sampleHead }, image: bigPhoto },
        },
      ],
    }),
    read: async () => ({ state: 'online', bots: [] }),
    close() {},
  }))

  let sourceCalls = 0
  const broker = new GatewaySourceBroker(() => {
    sourceCalls++
    return list
  })

  let sendsA = 0
  let sendsB = 0
  broker.start(1, 'v1', () => void sendsA++)
  broker.start(2, 'v2', () => void sendsB++)

  sourceCalls = 0
  const beforeSends = sendsA + sendsB
  for (let i = 0; i < 20; i++) {
    broker.changed('gw-0')
  }
  const extraSends = sendsA + sendsB - beforeSends
  broker.stop(1, 'v1')
  broker.stop(2, 'v2')

  t.diagnostic(`E-20 AFTER: sourceCalls=${sourceCalls}, extraSends=${extraSends}`)
  assert.ok(
    sourceCalls <= 25 && extraSends === 0,
    `E-20 BEFORE metric: sources() called ${sourceCalls}x and ${extraSends} redundant view.send calls across 20 changed() calls (15 gateways × 2 views)`,
  )
})

// ---------------------------------------------------------------------------
// E-21a: BackgroundGateways try/finally clears watch.running & .unref() timer
// ---------------------------------------------------------------------------
test('E-21a: BackgroundGateways clears watch.running in try/finally on read() rejection and unrefs retry timer', async (t) => {
  let readCalls = 0
  let failNext = true
  let unrefCalled = 0
  const origSetTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', ((fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    const handle = origSetTimeout(fn, ms, ...rest)
    const origUnref = handle.unref.bind(handle)
    handle.unref = () => {
      unrefCalled++
      return origUnref()
    }
    return handle
  }) as typeof setTimeout)

  const bg = new BackgroundGateways(
    () => () => {
      throw Error('unused')
    },
    () => {},
    () => ({
      async read() {
        readCalls++
        if (failNext) {
          failNext = false
          throw Error('transient read error')
        }
        return { state: 'online' as const, bots: [] }
      },
      close() {},
    }),
  )
  bg.option('studio', true)
  bg.closed('studio', [])
  await bg.refresh('studio')?.catch(() => {})
  const recovered = await bg.refresh('studio')?.catch(() => undefined)
  bg.quit()

  t.diagnostic(`E-21a AFTER: readCalls=${readCalls}, recovered=${recovered?.state}, unrefCalled=${unrefCalled}`)
  assert.ok(
    readCalls === 2 && recovered?.state === 'online' && unrefCalled >= 1,
    `E-21a BEFORE metric: readCalls=${readCalls}, recovered=${recovered?.state}, unrefCalled=${unrefCalled}`,
  )
})

// ---------------------------------------------------------------------------
// E-21b: BackgroundAlerts verify() concurrency <= 2 & prunes departed side chats
// ---------------------------------------------------------------------------
test('E-21b: BackgroundAlerts caps verify() concurrency <= 2 and prunes ephemeral side-chats from seen/busy', async (t) => {
  let activeVerify = 0
  let peakVerify = 0
  let verifyCount = 0
  const now = 1_800_000_000_000
  let currentChats: AlertChat[] = Array.from({ length: 10 }, (_, i) => ({
    sid: `bot-${i}-main`,
    profile: `bot-${i}`,
    main: true,
    busy: true,
    at: now,
    preview: 'Working',
  }))

  const alerts = new BackgroundAlerts(() => ({
    async read() {
      return {
        names: new Map(Array.from({ length: 10 }, (_, i) => [`bot-${i}`, `Bot ${i}`])),
        chats: currentChats,
      }
    },
    async verify() {
      activeVerify++
      verifyCount++
      peakVerify = Math.max(peakVerify, activeVerify)
      await delay(20)
      activeVerify--
      return { kind: 'reply', text: 'Done.' }
    },
    close() {},
  }))
  alerts.remember('gw', {
    markers: Array.from({ length: 10 }, (_, i) => ({ profile: `bot-${i}`, through: now, mutedUntil: 0, unread: false })),
    preferences: { notifications: true, showBody: true, disabledAlerts: [] },
    covered: () => false,
    send() {},
    clear() {},
    dispose() {},
  })
  alerts.start('gw')
  await delay(10)

  currentChats = Array.from({ length: 10 }, (_, i) => ({
    sid: `bot-${i}-main`,
    profile: `bot-${i}`,
    main: true,
    busy: false,
    at: now + 5000,
    preview: 'All done',
  }))
  await alerts.check('gw')
  await delay(150)

  for (let i = 0; i < 400; i++) {
    currentChats = [
      { sid: 'bot-0-main', profile: 'bot-0', main: true, busy: false, at: now + 5000, preview: 'All done' },
      { sid: `ephemeral-${i}`, profile: 'bot-0', main: false, busy: true, at: now + 6000 + i, preview: 'hi' },
    ]
    await alerts.check('gw')
  }
  currentChats = [{ sid: 'bot-0-main', profile: 'bot-0', main: true, busy: false, at: now + 5000, preview: 'All done' }]
  await alerts.check('gw')
  const watchInternal = (alerts as unknown as { watching: Map<string, { seen: Map<string, number>; busy: Set<string> }> })
    .watching.get('gw')!
  const seenSize = watchInternal.seen.size
  const busySize = watchInternal.busy.size
  alerts.stop('gw')

  t.diagnostic(`E-21b AFTER: peakVerify=${peakVerify}, seenSize=${seenSize}, busySize=${busySize}`)
  assert.equal(verifyCount, 10)
  assert.ok(
    peakVerify <= 2 && seenSize <= 20 && busySize <= 5,
    `E-21b BEFORE metric: peakVerify=${peakVerify}, seenSize=${seenSize}, busySize=${busySize}`,
  )
})

// ---------------------------------------------------------------------------
// E-21c: alertSources transport reuse, tips pruning & clawAlerts roster skip
// ---------------------------------------------------------------------------
test('E-21c: alertSources shares concurrent verify() transport, prunes tips, and skips redundant clawAlerts roster({}) on sessions.changed', async (t) => {
  const now = 1_800_000_000_000
  let profilesList = [
    { name: 'otto', display_name: 'Otto', canonical_session: { id: 'root-1', resolved_id: 'tip-1', last_active: now / 1000, preview: 'Hi' } },
  ]
  class Wire extends EventEmitter {
    killed = false
    start() {}
    drain() {}
    kill() {
      this.killed = true
    }
    async request(method: string, params: Record<string, unknown> = {}) {
      if (method === 'profiles.list') return { profiles: profilesList }
      if (method === 'session.active_list') return { sessions: [] }
      await delay(20)
      return {
        session_id: params.session_id,
        rows: [
          { role: 'user', text: 'Q', row_id: 1 },
          { role: 'assistant', text: 'A', row_id: 2 },
        ],
      }
    }
  }
  let connectSpawns = 0
  const wire = new Wire()
  const hermesSrc = hermesAlerts(
    wire as unknown as GatewayClient,
    { changed() {}, asked() {}, settled() {} },
    () => {
      connectSpawns++
      return new Wire() as unknown as GatewayClient
    },
  )
  await hermesSrc.read()
  await Promise.all([
    hermesSrc.verify!({ sid: 'side-a', profile: 'otto', main: false, busy: false, at: now, preview: 'a' }),
    hermesSrc.verify!({ sid: 'side-b', profile: 'otto', main: false, busy: false, at: now, preview: 'b' }),
  ])
  // Simulate bot main chat rotating 300 times -> stale tips should not accumulate.
  for (let i = 0; i < 300; i++) {
    profilesList = [
      { name: 'otto', display_name: 'Otto', canonical_session: { id: 'root-' + i, resolved_id: 'tip-' + i, last_active: now / 1000 + i, preview: 'Hi' } },
    ]
    hermesSrc.stale!()
    await hermesSrc.read()
  }
  hermesSrc.close()

  let clawRosterCalls = 0
  let clawListener!: (name: string, payload: Record<string, unknown>) => void
  const clawSrc = clawAlerts(
    {
      roster: async () => {
        clawRosterCalls++
        return [{ id: 'otto', name: 'Otto', session: 'agent:otto:main' } as Bot]
      },
      activity: async () => [],
      tools: () => ({
        listen: (fn) => {
          clawListener = fn
          return () => {}
        },
      }),
      close() {},
    },
    { changed() {}, asked() {}, settled() {} } as AlertHandlers,
  )
  await clawSrc.read()
  for (let i = 0; i < 5; i++) {
    clawListener('sessions.changed', {})
    await clawSrc.read()
  }
  clawSrc.close()

  t.diagnostic(`E-21c AFTER: connectSpawns=${connectSpawns}, clawRosterCalls=${clawRosterCalls}`)
  assert.ok(
    connectSpawns === 1 && clawRosterCalls === 1,
    `E-21c BEFORE metric: connectSpawns=${connectSpawns} (expected 1), clawRosterCalls=${clawRosterCalls} (expected 1)`,
  )
})

// ---------------------------------------------------------------------------
// E-22a: linkedHistory O(N) incremental merge & GatewaySessions offers LRU cap
// ---------------------------------------------------------------------------
test('E-22a: linkedHistory merges pages incrementally in O(N) and GatewaySessions caps offers LRU', async (t) => {
  // Verify exact O(N) scaling by counting row property reads on previous.rows if re-iterated vs incremental.
  let priorRevisits = 0
  let acc: LinkedHistory | undefined
  for (let p = 0; p < 20; p++) {
    const sessions = Array.from({ length: 40 }, (_, i) => ({
      id: `chat-${p}-${i}`,
      session_id: `chat-${p}-${i}`,
      title: `Chat ${p}-${i}`,
      source: 'gui',
      started_at: 1000 + p * 40 + i,
      last_active_at: 2000 + p * 40 + i,
      message_count: 2,
      running: false,
    }))
    if (acc && acc.rows.length > 0) {
      // Instrument the first row in previous.rows to count if the next historyPage() re-scans it!
      const target = acc.rows[0]
      if (!Object.getOwnPropertyDescriptor(target, 'id')?.get) {
        const origId = target.id
        Object.defineProperty(target, 'id', {
          enumerable: true,
          configurable: true,
          get() {
            priorRevisits++
            return origId
          },
        })
      }
    }
    acc = historyPage(
      { scope: 'stored', sessions, next_cursor: p < 19 ? `c-${p + 1}` : undefined },
      'juno',
      undefined,
      acc,
    )
  }
  assert.equal(acc!.items.length, 800)

  const manyRows = Array.from({ length: 2600 }, (_, i) => ({
    id: 'row-' + i,
    session_id: 'row-' + i,
    title: 'Row ' + i,
    source: 'gui',
    started_at: i,
    last_active_at: i,
    message_count: 2,
    running: false,
  }))
  const sessionsMgr = new GatewaySessions(
    (id) => ({
      id,
      name: id,
      incarnation: '1',
      bots: [{ profile: 'main', name: 'Main', working: false, unread: 0 }],
      writable: true,
      claw: false,
      permits: () => true,
      read: (current) =>
        readGatewaySessions(
          [{ profile: 'main', name: 'Main', working: false, unread: 0 }],
          1,
          current,
          () => undefined,
          async () => ({ scope: 'stored', sessions: manyRows }),
        ),
    }),
    new ReadBudget(),
  )
  await sessionsMgr.list(['g1'], 1, true)
  const offersSize = (sessionsMgr as unknown as { offers: Map<string, unknown> }).offers.size

  t.diagnostic(`E-22a AFTER: priorRevisits=${priorRevisits}, offersSize=${offersSize}`)
  assert.ok(
    priorRevisits === 0 && offersSize <= 2000,
    `E-22a BEFORE metric: historyPage re-scanned row[0] ${priorRevisits}x across 20 pages (O(P^2*R)) and offersSize=${offersSize} (expected <= 2000)`,
  )
})

// ---------------------------------------------------------------------------
// E-22b: GatewayRequests global open cap <= 3, held.arrived dedupe/cap, unref timer
// ---------------------------------------------------------------------------
test('E-22b: GatewayRequests bounds global open concurrency <= 3 across 5 gateways, caps/dedupes held.arrived, and unrefs timer', async (t) => {
  let activeOpens = 0
  let peakOpens = 0
  let heldTimerUnrefs = 0
  const origSetTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', ((fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    const handle = origSetTimeout(fn, ms, ...rest)
    const origUnref = handle.unref.bind(handle)
    handle.unref = () => {
      if (ms && ms >= 400 && ms <= 5000) heldTimerUnrefs++
      return origUnref()
    }
    return handle
  }) as typeof setTimeout)

  const emitters = new Map<string, (ev: unknown) => void>()
  const gateways = Array.from({ length: 5 }, (_, g) => ({
    id: 'gw-' + g,
    name: 'GW ' + g,
    openClaw: false,
    online: true,
    waiting: Array.from({ length: 4 }, (_, c) => ({ profile: 'juno', sid: `chat-${g}-${c}` })),
  }))
  const reqs = new GatewayRequests({
    shares: () => true,
    locked: () => false,
    readOnly: () => false,
    gateways: async () => gateways,
    changed() {},
    create: (id, notify) => {
      emitters.set(id, notify as (ev: unknown) => void)
      return {
        roster: async () => [{ id: 'juno', name: 'Juno' } as Bot],
        waiting: async () => ({
          busy: true,
          chats: gateways.find((g) => g.id === id)!.waiting.map((w) => ({ ...w, main: false })),
        }),
        open: async ({ profile, sid }) => {
          activeOpens++
          peakOpens = Math.max(peakOpens, activeOpens)
          await delay(20)
          activeOpens--
          return { profile, sid, prompts: [], source: 'gui' } as unknown as Chat
        },
        close() {},
      }
    },
  })
  await reqs.request({ action: 'list' })
  await delay(200)

  const emit0 = emitters.get('gw-0')!
  for (let i = 0; i < 500; i++) {
    emit0({
      kind: 'request',
      profile: 'juno',
      sid: 'chat-0-0',
      request: { id: 'r-' + i, frame: 'f-' + (i % 300), type: 'approval', generation: 1, title: 'ok' } as Question,
    })
  }
  const held0 = (reqs as unknown as { held: Map<string, { arrived: unknown[] }> }).held.get('gw-0')!
  const arrivedSize = held0.arrived.length
  reqs.close()

  t.diagnostic(`E-22b AFTER: peakOpens=${peakOpens}, arrivedSize=${arrivedSize}, heldTimerUnrefs=${heldTimerUnrefs}`)
  assert.ok(
    peakOpens <= 3 && arrivedSize <= 200 && heldTimerUnrefs >= 1,
    `E-22b BEFORE metric: peakOpens=${peakOpens} (expected <= 3), arrivedSize=${arrivedSize} (expected <= 200), heldTimerUnrefs=${heldTimerUnrefs}`,
  )
})

// ---------------------------------------------------------------------------
// E-22c: sessionSearch singleflight + superseding AbortSignal
// ---------------------------------------------------------------------------
test('E-22c: searchMessages singleflights identical queries and aborts superseded search via AbortSignal', async (t) => {
  let searchEndpoints = 0
  let firstMsgFetches = 0
  const searchService: GatewayHttp = async (call) => {
    if (call.path === '/api/sessions/search') {
      searchEndpoints++
      await delay(20)
      return { results: Array.from({ length: 12 }, (_, i) => ({ session_id: `${call.query?.q}-s-${i}` })) }
    }
    if (call.path.includes('/haz-s-')) firstMsgFetches++
    await delay(30)
    const id = decodeURIComponent(call.path.split('/')[3])
    return { profile: call.profile, session_id: id, messages: [{ role: 'assistant', content: 'Match ' + id }] }
  }
  const listFn = async () => ({
    scope: 'stored' as const,
    sessions: [
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `haz-s-${i}`,
        session_id: `haz-s-${i}`,
        title: 'Chat',
        source: 'gui',
        started_at: 1,
        message_count: 1,
        running: false,
      })),
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `hazel-s-${i}`,
        session_id: `hazel-s-${i}`,
        title: 'Chat',
        source: 'gui',
        started_at: 1,
        message_count: 1,
        running: false,
      })),
    ],
  })

  await Promise.all([
    searchMessages(searchService, listFn, { profile: 'juno', query: 'same' }),
    searchMessages(searchService, listFn, { profile: 'juno', query: 'same' }),
  ])
  const sameCalls = searchEndpoints

  firstMsgFetches = 0
  const firstSearch = searchMessages(searchService, listFn, { profile: 'juno', query: 'haz' }).catch(() => null)
  await delay(25)
  const secondSearch = await searchMessages(searchService, listFn, { profile: 'juno', query: 'hazel' })
  await firstSearch
  assert.ok(secondSearch.matches.length >= 1)

  // Shared singleflight: aborting Caller A's externalSignal must not abort Caller B.
  const ctrlA = new AbortController()
  const sharedA = searchMessages(searchService, listFn, { profile: 'juno', query: 'shared' }, ctrlA.signal)
  const sharedB = searchMessages(searchService, listFn, { profile: 'juno', query: 'shared' })
  ctrlA.abort()
  await assert.rejects(sharedA, { name: 'AbortError' })
  const sharedRes = await sharedB
  assert.ok(sharedRes.matches.length >= 0)

  t.diagnostic(`E-22c AFTER: sameCalls=${sameCalls}, supersededFirstMsgFetches=${firstMsgFetches}/12`)
  assert.ok(
    sameCalls === 1 && firstMsgFetches < 12,
    `E-22c BEFORE metric: identical search calls=${sameCalls} (expected 1), superseded firstMsgFetches=${firstMsgFetches}/12 (expected < 12)`,
  )
})

// ---------------------------------------------------------------------------
// E-24: remoteKanban concurrent reads, parallel sub-reads, agentChatCards singleflight+TTL+epoch
// ---------------------------------------------------------------------------
test('E-24: remoteKanban runs reads concurrently with parallel sub-reads and singleflight+TTL on agentChatCards invalidated by writes', async (t) => {
  let activeHttp = 0
  let peakHttp = 0
  let chatCardBoardReads = 0

  const http: GatewayHttp = async (req) => {
    activeHttp++
    peakHttp = Math.max(peakHttp, activeHttp)
    const p = req.path.replace('/api/plugins/kanban', '')
    const m = req.method ?? 'GET'
    await delay(40)
    activeHttp--
    if (p === '/boards') {
      return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] }
    }
    if (p === '/board') {
      chatCardBoardReads++
      return {
        latest_event_id: 1,
        columns: [
          {
            name: 'ready',
            tasks: [{ id: 'c1', title: 'Card 1', status: 'ready', priority: 1, assignee: 'jasper', session_id: 's1', created_at: 10 }],
          },
        ],
      }
    }
    if (p === '/orchestration') return { default_assignee: 'jasper' }
    if (p === '/tasks/c1' && m === 'GET') {
      return {
        task: { id: 'c1', title: 'Card 1', body: 'Body', status: 'ready', priority: 1, assignee: 'jasper', created_at: 10 },
        comments: [],
        events: [{ id: 1, kind: 'created', created_at: 10 }],
        attachments: [],
        runs: [],
        link_tasks: [],
        links: { parents: [], children: [] },
      }
    }
    if (p === '/tasks/c1/log') return { content: 'log line' }
    if (p === '/tasks/c1/comments' && m === 'POST') return { ok: true }
    return { ok: true }
  }

  const ops = remoteKanban(
    http,
    async () => Buffer.alloc(0),
    async () => ({ ok: true }),
    { known: () => true },
    () => 'owner-1',
    () => true,
  )

  const t0 = performance.now()
  const [board, detail, cards1, cards2] = await Promise.all([
    ops.agentBoard({ profile: 'default', board: 'default' }),
    ops.agentTask({ profile: 'default', board: 'default', id: 'c1' }),
    ops.agentChatCards({ profile: 'default' }),
    ops.agentChatCards({ profile: 'default' }),
  ])
  const elapsed = performance.now() - t0
  assert.equal(board.tasks.length, 1)
  assert.equal(detail.id, 'c1')
  assert.equal(cards1.length, 1)
  assert.equal(cards2.length, 1)

  const beforeCached = chatCardBoardReads
  await ops.agentChatCards({ profile: 'default' })
  const ttlExtra = chatCardBoardReads - beforeCached

  await ops.agentTask({
    profile: 'default',
    board: 'default',
    id: 'c1',
    change: { action: 'comment', text: 'Updated', revision: detail.revision },
  })
  const beforeAfterWrite = chatCardBoardReads
  await ops.agentChatCards({ profile: 'default' })
  const postWriteFetches = chatCardBoardReads - beforeAfterWrite

  // Explicit refresh: true bypasses the 5s TTL cache and fetches fresh cards.
  const beforeRefresh = chatCardBoardReads
  await ops.agentChatCards({ profile: 'default', refresh: true })
  const refreshFetches = chatCardBoardReads - beforeRefresh
  assert.equal(refreshFetches, 1)

  t.diagnostic(`E-24 AFTER: peakHttp=${peakHttp}, elapsed=${elapsed.toFixed(0)}ms, ttlExtra=${ttlExtra}, postWriteFetches=${postWriteFetches}`)
  assert.ok(
    peakHttp >= 4 && elapsed < 180 && ttlExtra === 0 && postWriteFetches === 1,
    `E-24 BEFORE metric: peakHttp=${peakHttp}, elapsed=${elapsed.toFixed(0)}ms, ttlExtra=${ttlExtra}, postWriteFetches=${postWriteFetches}`,
  )
})

// ---------------------------------------------------------------------------
// E-30a: gatewayConfig schema & defaults cache per gateway/version
// ---------------------------------------------------------------------------
test('E-30a: gatewayConfig caches /api/config/schema and /defaults per gateway/version across opens and saves', async (t) => {
  let schemaCalls = 0
  let defaultsCalls = 0
  const savedCfg: Record<string, unknown> = { agent: { max_turns: 8 } }
  const cfgOps = gatewayConfig(
    async (q) => {
      if (q.method === 'PUT') {
        Object.assign(savedCfg.agent as Record<string, unknown>, (q.body as { config: { agent: Record<string, unknown> } }).config.agent)
        return { ok: true }
      }
      if (q.path === '/api/config/schema') {
        schemaCalls++
        return { fields: { 'agent.max_turns': { type: 'number' } } }
      }
      if (q.path === '/api/config/defaults') {
        defaultsCalls++
        return { agent: { max_turns: 8 } }
      }
      if (q.path === '/api/config/issues') return { issues: [] }
      return structuredClone(savedCfg)
    },
    () => 'gw-owner-v1',
  )
  const firstCfg = await cfgOps.agentConfig({ profile: 'jasper' })
  await cfgOps.agentConfig({ profile: 'jasper' })
  await cfgOps.agentUpdate({ profile: 'jasper', revision: firstCfg.revision, changes: { 'agent.max_turns': 12 } })
  t.diagnostic(`E-30a AFTER: schemaCalls=${schemaCalls}, defaultsCalls=${defaultsCalls}`)
  assert.ok(
    schemaCalls === 1 && defaultsCalls === 1,
    `E-30a BEFORE metric: schemaCalls=${schemaCalls}, defaultsCalls=${defaultsCalls} across 2 opens + 1 save (expected 1, 1)`,
  )
})

// ---------------------------------------------------------------------------
// E-30b: remoteTasks bounded batch/reminders concurrency <= 4
// ---------------------------------------------------------------------------
test('E-30b: remoteTasks runs batch delete and reminders import with bounded concurrency (2..4)', async (t) => {
  let activeTaskMut = 0
  let peakBatchMut = 0
  let peakReminderMut = 0
  const taskItems = Array.from({ length: 12 }, (_, i) => ({
    id: 't' + i,
    title: 'Task ' + i,
    status: 'open',
    who: 'me',
    rev: 1,
    created_at: '2026-01-01T00:00:00Z',
  }))
  const tasksApi = remoteTasks(
    async (req) => {
      const p = req.path.replace('/api/plugins/hermes-hq-push', '')
      if ((req.method ?? 'GET') === 'GET' && p === '/tasks') {
        return { enabled: true, rev: 1, tasks: taskItems, goals: [], sections: [] }
      }
      if (req.method === 'DELETE' && p.startsWith('/tasks/')) {
        activeTaskMut++
        peakBatchMut = Math.max(peakBatchMut, activeTaskMut)
        await delay(15)
        activeTaskMut--
        return { ok: true }
      }
      if (req.method === 'POST' && p === '/tasks') {
        activeTaskMut++
        peakReminderMut = Math.max(peakReminderMut, activeTaskMut)
        await delay(15)
        activeTaskMut--
        return { id: 'rem', title: 'R', status: 'open', rev: 2 }
      }
      return { ok: true }
    },
    { known: () => true },
    () => 'owner-tasks',
  )
  await tasksApi.ops.taskChange({
    profile: 'default',
    change: { kind: 'delete', items: taskItems.map((t) => ({ id: t.id, rev: 1 })) },
  })
  await tasksApi.reminders(
    Array.from({ length: 10 }, (_, i) => ({ id: 'rem-' + i, fields: { title: 'Reminder ' + i } })),
  )
  t.diagnostic(`E-30b AFTER: peakBatchMut=${peakBatchMut}, peakReminderMut=${peakReminderMut}`)
  assert.ok(
    peakBatchMut >= 2 && peakBatchMut <= 4 && peakReminderMut >= 2 && peakReminderMut <= 4,
    `E-30b BEFORE metric: peakBatchMut=${peakBatchMut}, peakReminderMut=${peakReminderMut} (expected 2..4)`,
  )
})

// ---------------------------------------------------------------------------
// E-30c: draftUploads bounded sweep concurrency <= 4
// ---------------------------------------------------------------------------
test('E-30c: draftUploads.sweep() bounds orphan release concurrency <= 4', async (t) => {
  let activeReleases = 0
  let peakReleases = 0
  const orphans = Array.from({ length: 12 }, (_, i) => ({
    id: 'o-' + i,
    profile: 'juno',
    name: `f${i}.pdf`,
    fingerprint: 'fp-' + i,
    home: 'home-1',
    folder: `/srv/.dispatch-attachments/f-${i}`,
  }))
  const drafts = new DraftUploads({
    stage: async () => undefined,
    release: async () => {
      activeReleases++
      peakReleases = Math.max(peakReleases, activeReleases)
      await delay(15)
      activeReleases--
    },
    read: async () => Buffer.alloc(0),
    changed() {},
    home: () => 'home-1',
    file: { read: () => orphans, save() {}, clear() {} },
  })
  drafts.sync([] as DraftFile[], [])
  await delay(120)
  drafts.close()
  t.diagnostic(`E-30c AFTER: peakReleases=${peakReleases}`)
  assert.ok(
    peakReleases <= 4 && peakReleases >= 1,
    `E-30c BEFORE metric: draftUploads.sweep() peakReleases=${peakReleases} (expected <= 4)`,
  )
})

// ---------------------------------------------------------------------------
// E-30d: togetherRoster sync() concurrency cap <= 3 & batch() singleflight
// ---------------------------------------------------------------------------
test('E-30d: TogetherRoster caps sync() concurrency <= 3 and singleflights batch()', async (t) => {
  let activeRoster = 0
  let peakRoster = 0
  let batchCalls = 0
  const together = new TogetherRoster<{ ok: boolean }>({
    wanted: () => Array.from({ length: 8 }, (_, i) => 'gw-' + i),
    dropped: () => false,
    retain: () => () => {},
    read: async () => {
      activeRoster++
      peakRoster = Math.max(peakRoster, activeRoster)
      await delay(15)
      activeRoster--
      return { state: 'online', bots: [] }
    },
    changed() {},
  })
  together.sync(true)
  await delay(120)
  await Promise.all([
    together.batch('gw-0', 'k1', async () => {
      batchCalls++
      await delay(20)
      return { ok: true }
    }),
    together.batch('gw-0', 'k1', async () => {
      batchCalls++
      await delay(20)
      return { ok: true }
    }),
  ])
  t.diagnostic(`E-30d AFTER: peakRoster=${peakRoster}, batchCalls=${batchCalls}`)
  assert.ok(
    peakRoster <= 3 && batchCalls === 1,
    `E-30d BEFORE metric: peakRoster=${peakRoster} (expected <= 3), batchCalls=${batchCalls} (expected 1)`,
  )
})

// ---------------------------------------------------------------------------
// E-30e: screenShots refresh() singleflight & inline base64 zero re-encode
// ---------------------------------------------------------------------------
test('E-30e: ScreenShots singleflights refresh() and avoids full inline base64 decode/re-encode on read()', async (t) => {
  let shotRefreshCalls = 0
  const pngPrefix = Buffer.from('89504e470d0a1a0a', 'hex')
  const bigInline = 'data:image/png;base64,' + Buffer.concat([pngPrefix, Buffer.alloc(600_000, 0x11)]).toString('base64')
  const shots = new ScreenShots(
    async (q) => {
      if (q.path.endsWith('/sessions')) {
        shotRefreshCalls++
        await delay(20)
        return { sessions: [{ id: 'c1', profile: 'juno', last_active: 10, message_count: 1 }] }
      }
      return {
        session_id: 'c1',
        messages: [
          {
            role: 'tool',
            name: 'computer_use',
            tool_call_id: 'tc-1',
            timestamp: 1000,
            result: { content: [{ image_url: { url: bigInline } }] },
          },
        ],
      }
    },
    async () => Buffer.alloc(0),
    () => 'owner-shot',
  )
  const [listA, listB] = await Promise.all([
    shots.command({ action: 'list', profile: 'juno' }),
    shots.command({ action: 'list', profile: 'juno' }),
  ])
  assert.ok('items' in listA && 'items' in listB && listA.items.length === 1)

  let maxDecodedChars = 0
  const origFrom = Buffer.from
  const origFromRef = Buffer.from.bind(Buffer)
  Buffer.from = ((...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[1] === 'base64') {
      maxDecodedChars = Math.max(maxDecodedChars, args[0].length)
    }
    return (origFromRef as (...a: unknown[]) => Buffer)(...args)
  }) as typeof Buffer.from
  try {
    const readRes = await shots.command({ action: 'read', token: listA.items[0].token })
    assert.ok('data' in readRes && readRes.data === bigInline)
  } finally {
    Buffer.from = origFrom
  }

  t.diagnostic(`E-30e AFTER: shotRefreshCalls=${shotRefreshCalls}, maxDecodedChars=${maxDecodedChars}`)
  assert.ok(
    shotRefreshCalls === 1 && maxDecodedChars <= 64,
    `E-30e BEFORE metric: shotRefreshCalls=${shotRefreshCalls} (expected 1), maxDecodedChars=${maxDecodedChars} (expected <= 64)`,
  )
})

// ---------------------------------------------------------------------------
// E-32a: webVideo destroys/aborts upstream 200-OK body once at > end or cancel
// ---------------------------------------------------------------------------
test('E-32a: WebVideos destroys/aborts upstream 200-OK stream as soon as byte range completes', async (t) => {
  const totalBytes = 10 * 1024 * 1024
  const chunkSize = 16 * 1024
  let upstreamBytesPushed = 0
  let upstreamDestroyed = false
  let upstreamAborted = false
  let callIndex = 0
  const streams = new MediaStreams()
  const videos = new WebVideos(streams, async (_url, _range, signal) => {
    callIndex++
    if (callIndex === 1) {
      return {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': String(totalBytes) },
        body: Readable.from([]),
      }
    }
    signal.addEventListener('abort', () => {
      upstreamAborted = true
    })
    let sent = 0
    const body = new Readable({
      read() {
        if (sent >= totalBytes) {
          this.push(null)
          return
        }
        const n = Math.min(chunkSize, totalBytes - sent)
        sent += n
        upstreamBytesPushed += n
        this.push(Buffer.alloc(n, 0x61))
      },
      destroy(err, cb) {
        upstreamDestroyed = true
        cb(err)
      },
    })
    return {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': String(totalBytes) },
      body,
    }
  })

  const preview = await videos.open('https://media.example.org/files/large.mp4')
  const part = await streams.serve(new Request(preview.data!, { headers: { Range: 'bytes=0-1023' } }))
  const got = Buffer.from(await part.arrayBuffer())
  await delay(20)
  assert.equal(got.length, 1024)
  t.diagnostic(`E-32a AFTER: destroyed=${upstreamDestroyed}, aborted=${upstreamAborted}, drained=${upstreamBytesPushed} bytes`)
  assert.ok(
    (upstreamDestroyed || upstreamAborted) && upstreamBytesPushed <= 64 * 1024,
    `E-32a BEFORE metric: destroyed=${upstreamDestroyed}, aborted=${upstreamAborted}, drained=${upstreamBytesPushed} bytes (expected <= 65536)`,
  )
})

// ---------------------------------------------------------------------------
// E-32b: geminiLive throttles speech:on IPC & skips <= 96 KB PCM base64 re-chunking
// ---------------------------------------------------------------------------
test('E-32b: GeminiLive throttles speech:on IPC during sustained speech and skips base64 decode/re-encode for <= 96 KB PCM', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 })
  class FakeSocket extends EventEmitter {
    readyState: number = WS.OPEN
    bufferedAmount = 0
    send() {}
    terminate() {
      this.readyState = WS.CLOSED
    }
  }
  const sock = new FakeSocket()
  const events: LiveEvent[] = []
  const grant = {
    ok: true,
    ws_url:
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained',
    token: 'tok-1',
    model: 'gemini-3.8-live',
    voice: 'Kore',
    expires_at: '2999-01-01T00:00:00Z',
  }
  const live = new GeminiLive({
    mint: async () => grant,
    connect: () => sock as unknown as WS,
    emit: (e) => events.push(e),
  })
  const startPromise = live.start(grant, [], '')
  sock.emit('open')
  sock.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })), true)
  await startPromise

  const loudBuf = new Int16Array(800).fill(3000).buffer
  for (let i = 0; i < 20; i++) {
    live.mic(loudBuf)
    t.mock.timers.tick(50)
  }
  const speechOnCount = events.filter((e) => e.kind === 'speech' && e.is === 'on').length

  const smallPcmB64 = Buffer.alloc(24_000, 7).toString('base64')
  let base64Decodes = 0
  const origBufFrom = Buffer.from
  const origBufFromRef = Buffer.from.bind(Buffer)
  Buffer.from = ((...args: unknown[]) => {
    if (args[0] === smallPcmB64 && args[1] === 'base64') base64Decodes++
    return (origBufFromRef as (...a: unknown[]) => Buffer)(...args)
  }) as typeof Buffer.from
  try {
    sock.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: smallPcmB64 } }] },
          },
        }),
      ),
      true,
    )
  } finally {
    Buffer.from = origBufFrom
  }
  live.close()
  t.mock.timers.reset()

  t.diagnostic(`E-32b AFTER: speechOnCount=${speechOnCount}, base64Decodes=${base64Decodes}`)
  assert.ok(
    speechOnCount <= 5 && base64Decodes === 0,
    `E-32b BEFORE metric: speechOnCount=${speechOnCount} (expected <= 5), base64Decodes=${base64Decodes} (expected 0)`,
  )
})

// ---------------------------------------------------------------------------
// E-32c: delivery stops early on timestamp cutoff while keeping 25-page deep-turn preservation
// ---------------------------------------------------------------------------
test('E-32c: Delivery stops early once every timestamped row on a page is older than cutoff, keeps same-second/out-of-order safety, and preserves 25-page limit', async (t) => {
  const sentAt = 1_800_000_000_000
  let pagesOldHistory = 0
  let pagesDeepTurn = 0
  let pagesManualAfterAt = 0
  let pagesSameSecond = 0
  const dismissed: string[] = []

  const autoEvidence: SendEvidence = {
    id: 'send-1',
    profile: 'otto',
    sid: 's-1',
    text: 'Check in',
    time: sentAt,
    after: 1,
    files: [],
  }
  const afterAtEvidence: SendEvidence = {
    id: 'send-2',
    profile: 'otto',
    sid: 's-2',
    text: 'Check in 2',
    time: sentAt,
    after: 1,
    afterAt: sentAt - 30_000,
    files: [],
  }
  const sameSecondEvidence: SendEvidence = {
    id: 'send-same-sec',
    profile: 'otto',
    sid: 's-3',
    text: 'Same second send',
    time: sentAt,
    after: 1,
    afterAt: sentAt,
    files: [],
  }

  let currentEvidence: SendEvidence = autoEvidence
  const fakeJournal = {
    evidence: () => [currentEvidence],
    list: () => [{ id: currentEvidence.id, profile: 'otto', sid: currentEvidence.sid, time: currentEvidence.time, text: currentEvidence.text, files: [] }],
    dismiss(id: string) {
      dismissed.push(id)
    },
    draft: async () => ({ id: currentEvidence.id, profile: 'otto', sid: currentEvidence.sid, text: currentEvidence.text, files: [] }),
  } as unknown as Recovery

  let scenario: 'old-history' | 'deep-turn' | 'manual-afterAt' | 'same-second' = 'old-history'
  const mockClient = {
    request: async (_method: string, params: { cursor?: string; session_id: string }) => {
      const pageNum = params.cursor ? Number(params.cursor.slice(1)) : 1
      if (scenario === 'old-history') {
        pagesOldHistory++
        // Page 1 has one backdated row AND one in-window row -> must NOT stop on page 1!
        // Page 2 has all rows >5 minutes older than sentAt -> must stop on page 2!
        const rows =
          pageNum === 1
            ? [
                { row_id: 9900, role: 'assistant', text: 'Backdated row', timestamp: (sentAt - 20 * 60_000) / 1000 },
                { row_id: 9901, role: 'assistant', text: 'Recent row', timestamp: (sentAt - 10_000) / 1000 },
              ]
            : [{ row_id: 10_000 - pageNum * 120, role: 'assistant', text: 'Earlier turn', timestamp: (sentAt - 10 * 60_000) / 1000 }]
        return {
          session_id: params.session_id,
          available: true,
          rows,
          next_cursor: pageNum < 30 ? 'c' + (pageNum + 1) : undefined,
        }
      }
      if (scenario === 'manual-afterAt') {
        pagesManualAfterAt++
        // Gateway timestamp (afterAt - 5s grace) cutoff works safely for manual check() too.
        const tsSec = (pageNum === 1 ? sentAt : sentAt - 60_000) / 1000
        return {
          session_id: params.session_id,
          available: true,
          rows: [{ row_id: 10_000 - pageNum * 120, role: 'assistant', text: 'Earlier turn', timestamp: tsSec }],
          next_cursor: pageNum < 30 ? 'c' + (pageNum + 1) : undefined,
        }
      }
      if (scenario === 'same-second') {
        pagesSameSecond++
        // Page 1: >120 fast tool rows at timestamp === afterAt (same second) -> must NOT stop on page 1!
        // Page 2: the delivered user row matching input_id at timestamp === afterAt -> check() MUST return 'accepted'.
        if (pageNum === 1) {
          return {
            session_id: params.session_id,
            available: true,
            rows: [{ row_id: 200, role: 'assistant', text: 'Fast tool step', timestamp: sentAt / 1000 }],
            next_cursor: 'c2',
          }
        }
        return {
          session_id: params.session_id,
          available: true,
          rows: [{ row_id: 50, role: 'user', input_id: 'send-same-sec', text: 'Same second send', timestamp: sentAt / 1000 }],
          next_cursor: undefined,
        }
      }
      pagesDeepTurn++
      // Deep tool-heavy turn still within sentAt window -> preserves full 25-page ceiling.
      return {
        session_id: params.session_id,
        available: true,
        rows: [{ row_id: 10_000 - pageNum * 120, role: 'assistant', text: 'Tool step', timestamp: (sentAt + 1000) / 1000 }],
        next_cursor: pageNum < 30 ? 'c' + (pageNum + 1) : undefined,
      }
    },
  } as unknown as GatewayClient
  const delivery = new Delivery(
    fakeJournal,
    { client: () => mockClient },
    { rpc: async () => ({}) },
  )

  scenario = 'old-history'
  currentEvidence = autoEvidence
  await delivery.review('otto', 's-1')

  scenario = 'manual-afterAt'
  currentEvidence = afterAtEvidence
  await delivery.check('otto', 'send-2')

  scenario = 'same-second'
  currentEvidence = sameSecondEvidence
  const sameSecondOutcome = await delivery.check('otto', 'send-same-sec')

  scenario = 'deep-turn'
  currentEvidence = autoEvidence
  await delivery.review('otto', 's-1')

  t.diagnostic(`E-32c AFTER: pagesOldHistory=${pagesOldHistory}, pagesManualAfterAt=${pagesManualAfterAt}, pagesSameSecond=${pagesSameSecond}, sameSecondOutcome=${sameSecondOutcome}, pagesDeepTurn=${pagesDeepTurn}`)
  assert.equal(pagesOldHistory, 2, `expected auto review to ignore single backdated row on page 1 and stop on page 2, got ${pagesOldHistory}`)
  assert.equal(pagesManualAfterAt, 2, `expected manual check with afterAt to stop on page 2, got ${pagesManualAfterAt}`)
  assert.equal(sameSecondOutcome, 'accepted', `expected same-second input_id send on page 2 to return 'accepted', got ${sameSecondOutcome}`)
  assert.equal(pagesSameSecond, 2, `expected same-second check to scan page 2, got ${pagesSameSecond}`)
  assert.deepEqual(dismissed, ['send-same-sec'])
  assert.equal(pagesDeepTurn, 25, `expected deep in-window turn to preserve 25-page ceiling, got ${pagesDeepTurn}`)
})
