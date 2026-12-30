import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WebSocketServer, type WebSocket } from 'ws'
import { OpenClawChat, sessionRow } from '../electron/openClawChat'
import { OpenClawProfiles } from '../electron/openClawProfiles'
import { createOpenClawCredentials, OpenClawTransport } from '../electron/openClawTransport'
import { reply, StreamingReply } from '../electron/openClawText'
import { ClawSideChats } from '../electron/clawSide'
import { clawService } from '../electron/claw'
import { runRow } from '../electron/claw/cronRuns'
import { Page, type ClawWire, type HostOps } from '../electron/claw/page'
import { clawSession } from '../electron/claw/rowActions'
import { ToolFeed } from '../electron/claw/toolFeed'
import type { Data } from '../electron/claw/fields'
import type { ClawSessionRequest } from '../src/shared/clawSession'
import type { DesktopEvent } from '../src/shared/types'
import { toBot } from '../src/shared/identity'
import { mediaWords } from '../src/shared/mediaText'
import type { VaultCipher } from '../electron/continuity'
import { workbench, type MockRPC } from './support/claw-tools'

type Fields = Record<string, unknown>
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// Reusable OpenClawChat fixture with controllable mock RPCs & event emitter.
function chatFixture(options: {
  bots?: Fields[]
  methods?: string[]
  scopes?: string[]
  mock?: Record<string, (p: Fields) => unknown>
} = {}) {
  const profile = 'juniper'
  const sid = 'agent:juniper:main'
  const events: DesktopEvent[] = []
  const calls: { method: string; params: Fields }[] = []
  const sockets: Array<{
    onClose: () => void
    onEvent: (name: string, payload: unknown, seq?: number) => void
    onGap: () => void
  }> = []
  const mock: Record<string, (p: Fields) => unknown> = {
    'agents.list': () => ({
      defaultId: profile,
      mainKey: 'main',
      agents: options.bots ?? [
        { id: profile, identity: { name: 'Juniper' } },
        { id: 'maple', identity: { name: 'Maple' } },
      ],
    }),
    'sessions.list': () => ({
      sessions: [{ key: sid, agentId: profile, sessionId: 'main-1', updatedAt: Date.now() }],
    }),
    'chat.history': ({ sessionKey }) => ({
      sessionKey,
      sessionId: 'backing-' + String(sessionKey),
      messages: [
        { id: 'm1', role: 'assistant', content: 'Ready for review.' },
      ],
      sessionInfo: { key: sessionKey, agentId: String(sessionKey).split(':')[1] || profile },
    }),
    'chat.send': (p) => ({ status: 'started', runId: p.idempotencyKey }),
    'chat.abort': () => ({ aborted: true }),
    'sessions.patch': ({ key }) => ({ key, ok: true }),
    ...options.mock,
  }
  const methods = options.methods ?? Object.keys(mock)
  let ready = true
  const chat = new OpenClawChat(
    (callbacks) => {
      sockets.push(callbacks)
      return {
        get ready() {
          return ready
        },
        close() {
          ready = false
        },
        connect: async () => {
          ready = true
          return {
            protocol: 4,
            features: { methods },
            policy: { maxPayload: 25 << 20 },
            auth: { role: 'operator', scopes: options.scopes },
          }
        },
        async request(method, params = {}) {
          calls.push({ method, params: structuredClone(params) })
          if (!Object.hasOwn(mock, method)) throw Error('Unexpected method ' + method)
          return mock[method](params)
        },
      }
    },
    (ev) => events.push(ev),
  )
  return {
    profile,
    sid,
    chat,
    mock,
    calls,
    events,
    sockets,
    event: (name: string, payload: Fields) => sockets.at(-1)?.onEvent(name, payload),
    gap: () => sockets.at(-1)?.onGap(),
    drop: () => sockets.at(-1)?.onClose(),
  }
}

// ============================================================================
// E-7a: OpenClawTransport priority lanes & background concurrency cap
// ============================================================================
test('E-7a: OpenClawTransport prioritizes interactive chat.send ahead of queued background scans and caps background concurrency <= 4', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  t.after(async () => {
    for (const ws of server.clients) ws.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const receivedOrder: string[] = []
  let activeBg = 0
  let peakBg = 0
  const releaseBg: Array<() => void> = []
  server.on('connection', (ws: WebSocket) => {
    ws.send(JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'n1', ts: Date.now() } }))
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as { id: string; method: string; params: Fields }
      if (frame.method === 'connect') {
        ws.send(
          JSON.stringify({
            type: 'res',
            id: frame.id,
            ok: true,
            payload: {
              type: 'hello-ok',
              protocol: 4,
              auth: { role: 'operator', deviceToken: 'tok-1', scopes: ['operator.read', 'operator.write'] },
              features: { methods: ['sessions.list', 'sessions.usage', 'chat.send'] },
              policy: { tickIntervalMs: 60000 },
            },
          }),
        )
        return
      }
      receivedOrder.push(frame.method)
      if (frame.method === 'chat.send') {
        ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: true, payload: { runId: 'r1', status: 'started' } }))
        return
      }
      activeBg++
      peakBg = Math.max(peakBg, activeBg)
      releaseBg.push(() => {
        activeBg--
        ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: true, payload: { sessions: [] } }))
      })
    })
  })

  const transport = new OpenClawTransport('ws://127.0.0.1:' + addr.port, createOpenClawCredentials({ token: 't' }))
  t.after(() => transport.close())
  await transport.connect()

  // Queue 10 slow background RPCs, then immediately send an interactive chat.send.
  const bgPromises: Promise<unknown>[] = []
  for (let i = 0; i < 10; i++) {
    const p = transport.request(i % 2 === 0 ? 'sessions.list' : 'sessions.usage', { offset: i })
    p.catch(() => {})
    bgPromises.push(p)
  }
  const sendPromise = transport.request('chat.send', { sessionKey: 'agent:main:main', message: 'Hi', idempotencyKey: 'k1' })
  await sendPromise

  // Interactive chat.send must have arrived ahead of queued background requests #5..#10,
  // and peak background in-flight concurrency must be capped <= 4.
  const sendIndex = receivedOrder.indexOf('chat.send')
  assert.ok(sendIndex >= 0, 'chat.send must be dispatched')
  assert.ok(
    peakBg <= 4,
    `Expected peak background concurrency <= 4, got ${peakBg} (receivedOrder=${receivedOrder.join(',')})`,
  )
  assert.ok(
    sendIndex <= 4,
    `Expected interactive chat.send dispatched before queued background RPCs (index <= 4), got index ${sendIndex}`,
  )

  // Drain all remaining background requests cleanly.
  while (receivedOrder.length < 11 || releaseBg.length > 0) {
    while (releaseBg.length > 0) releaseBg.shift()!()
    await sleep(5)
  }
  await Promise.all(bgPromises)
})

// ============================================================================
// E-7b: OpenClawChat approval/question list singleflight + epoch-fenced cache
// ============================================================================
test('E-7b: OpenClawChat caches gateway-wide approval/question lists across chat opens and invalidates immediately on push events/gap/reconnect', async () => {
  const listMethods = [
    'exec.approval.list',
    'plugin.approval.list',
    'openclaw.approval.list',
    'question.list',
    'question.resolve',
    'chat.history',
    'agents.list',
    'sessions.list',
  ]
  const f = chatFixture({
    methods: listMethods,
    scopes: ['operator.read', 'operator.write', 'operator.approvals', 'operator.questions'],
    mock: {
      'exec.approval.list': () => ({ pending: [] }),
      'plugin.approval.list': () => ({ pending: [] }),
      'openclaw.approval.list': () => ({ pending: [] }),
      'question.list': () => ({ questions: [] }),
    },
  })
  await f.chat.roster()
  f.calls.length = 0

  // Open 3 distinct chats sequentially.
  for (const key of ['agent:juniper:one', 'agent:juniper:two', 'agent:juniper:three']) {
    await f.chat.open({ profile: f.profile, sid: key })
  }
  await sleep(10)

  const listCount = f.calls.filter(
    (c) => c.method.endsWith('.approval.list') || c.method === 'question.list',
  ).length
  assert.ok(
    listCount <= 4,
    `Expected <= 4 gateway-wide approval/question list RPCs across 3 opens, got ${listCount}`,
  )

  // Push event must immediately invalidate cache so next open fetches fresh.
  const beforePush = f.calls.filter((c) => c.method === 'question.list').length
  f.event('question.requested', {
    id: 'q-live',
    sessionKey: 'agent:juniper:one',
    questions: [{ questionId: 'a', question: 'Confirm?' }],
  })
  await f.chat.open({ profile: f.profile, sid: 'agent:juniper:two' })
  await sleep(10)
  const afterPush = f.calls.filter((c) => c.method === 'question.list').length
  assert.equal(afterPush, beforePush + 1, 'question.requested must invalidate question.list cache immediately')

  // Gap must invalidate all approval/question caches immediately.
  const beforeGap = f.calls.filter((c) => c.method === 'exec.approval.list').length
  f.gap()
  await f.chat.open({ profile: f.profile, sid: 'agent:juniper:three' })
  await sleep(10)
  const afterGap = f.calls.filter((c) => c.method === 'exec.approval.list').length
  assert.equal(afterGap, beforeGap + 1, 'connection gap must invalidate approval list cache immediately')
  f.chat.close()
})

// ============================================================================
// E-7c: OpenClawChat caches session.reactions.list across history() scroll pages
// ============================================================================
test('E-7c: OpenClawChat caches session.reactions.list across history() scroll pages instead of refetching on every scroll', async () => {
  const f = chatFixture({
    methods: ['agents.list', 'sessions.list', 'chat.history', 'session.reactions.list', 'message.react'],
    scopes: ['operator.read', 'operator.write'],
    mock: {
      'session.reactions.list': ({ sessionKey }) => ({
        sessionKey,
        sessionId: 'backing-' + String(sessionKey),
        reactions: [{ messageId: 'm1', author: 'user', emoji: '👍' }],
      }),
      'message.react': () => ({ ok: true, reactions: [{ author: 'user', emoji: '❤️' }], row_id: 1 }),
    },
  })
  await f.chat.roster()
  f.calls.length = 0

  await f.chat.open({ profile: f.profile, sid: f.sid })
  for (let page = 1; page <= 4; page++) {
    const res = await f.chat.history({ profile: f.profile, sid: f.sid, cursor: String(page * 90) })
    assert.equal(res.rows[0].reactions?.[0].emoji, '👍')
  }
  const reactionCalls = f.calls.filter((c) => c.method === 'session.reactions.list').length
  assert.equal(
    reactionCalls,
    1,
    `Expected 1 session.reactions.list call for open + 4 scroll pages, got ${reactionCalls}`,
  )
  f.chat.close()
})

// ============================================================================
// E-8 & E-29 (widgetWindow): No permanent session.fromPartition UUID leak & 0 setInterval
// ============================================================================
test('E-8 & E-29: ClawWindows headless fetches and windows + widgetWindow bound session partitions and use 0 setInterval timers', async (t) => {
  const partitions = new Set<string>()
  const activeWindows: Array<{ destroyed: boolean; emitClosed: () => void }> = []
  let intervalsCreated = 0
  const origSetInterval = globalThis.setInterval
  const origClearInterval = globalThis.clearInterval
  ;(globalThis as unknown as Record<string, unknown>).setInterval = ((...args: Parameters<typeof setInterval>) => {
    intervalsCreated++
    return origSetInterval(...args)
  }) as typeof setInterval
  t.after(() => {
    globalThis.setInterval = origSetInterval
    globalThis.clearInterval = origClearInterval
  })

  let failProtocolHandle = false
  const makeFakeSite = () => ({
    setCertificateVerifyProc() {},
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {} },
    protocol: {
      handle() {
        if (failProtocolHandle) throw Error('setup failed')
      },
      unhandle() {},
    },
    async fetch() {
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    },
    async clearData() {},
    async closeAllConnections() {},
  })

  const stubKey = '__hqPerfElectronStub'
  const g = globalThis as Record<string, unknown>
  g[stubKey] = {
    BrowserWindow: class {
      private destroyed = false
      private onceMap = new Map<string, Array<() => void>>()
      webContents = {
        setWebRTCIPHandlingPolicy() {},
        setWindowOpenHandler() {},
        on() {},
      }
      constructor() {
        activeWindows.push({
          get destroyed() {
            return false
          },
          emitClosed: () => this.destroy(),
        })
      }
      isDestroyed() {
        return this.destroyed
      }
      isFocused() {
        return true
      }
      setContentProtection() {}
      on() {}
      once(ev: string, fn: () => void) {
        const list = this.onceMap.get(ev) ?? []
        list.push(fn)
        this.onceMap.set(ev, list)
      }
      async loadURL() {}
      show() {}
      destroy() {
        if (this.destroyed) return
        this.destroyed = true
        for (const fn of this.onceMap.get('closed') ?? []) fn()
        this.onceMap.delete('closed')
      }
    },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    session: {
      fromPartition(name: string) {
        partitions.add(name)
        return makeFakeSite()
      },
    },
  }
  t.after(() => {
    delete g[stubKey]
  })

  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'electron') return { url: 'hq-perf://electron', shortCircuit: true }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'hq-perf://electron') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `const s = globalThis.${stubKey}; export const BrowserWindow = s.BrowserWindow; export const dialog = s.dialog; export const session = s.session;`,
        }
      }
      return nextLoad(url, context)
    },
  })
  let ClawWindows: typeof import('../electron/claw/windows').ClawWindows
  let widgetWindow: typeof import('../electron/claw/widgetWindow').widgetWindow
  let PartitionPool: typeof import('../electron/claw/partitionPool').PartitionPool
  try {
    ;({ ClawWindows } = await import('../electron/claw/windows'))
    ;({ widgetWindow } = await import('../electron/claw/widgetWindow'))
    ;({ PartitionPool } = await import('../electron/claw/partitionPool'))
  } finally {
    hooks.deregister()
  }

  const wins = new ClawWindows(() => ({
    base: 'http://127.0.0.1:18789',
    device: { privateKey: 'mock-key', token: 'mock-tok' },
  }))

  // 1) 20 sequential headless fetches across download, media, nostr, frame (content).
  const ac = new AbortController()
  for (let i = 0; i < 20; i++) {
    await wins.download('/file-' + i, ac.signal)
    await wins.media('/shot-' + i + '.png', ac.signal)
    await wins.nostr('acct-' + i, undefined, ac.signal)
    await wins.frame(
      {
        title: 'W',
        url: '/widget-' + i,
        valid: () => true,
        close() {},
        signal: ac.signal,
        invoke: async () => ({}),
      },
      'id-' + i,
    )
    wins.unframe('id-' + i)
  }
  const fetchPartitions = partitions.size
  assert.ok(
    fetchPartitions <= 2,
    `Expected bounded headless fetch partitions (<= 2 across 80 sequential fetches), got ${fetchPartitions}`,
  )

  // 2) 20 sequential open() windows (closed one by one).
  partitions.clear()
  for (let i = 0; i < 20; i++) {
    const w = await wins.open('', 'Sheet ' + i, '<p>Hello ' + i + '</p>')
    w.destroy()
  }
  const openPartitions = partitions.size
  assert.ok(
    openPartitions <= 2,
    `Expected bounded window partitions (<= 2 across 20 sequential open() calls), got ${openPartitions}`,
  )

  // 3) 10 sequential widgetWindow() openings: bounded partitions + 0 setInterval + immediate close on invalidation.
  partitions.clear()
  intervalsCreated = 0
  const set = new Set<Electron.BrowserWindow>()
  let invalidCb: (() => void) | undefined
  let isValid = true
  for (let i = 0; i < 10; i++) {
    isValid = true
    const winAc = new AbortController()
    await widgetWindow(
      {
        title: 'Card ' + i,
        url: 'http://127.0.0.1:18789/w',
        valid: () => isValid,
        close() {},
        signal: winAc.signal,
        onInvalid: (fn) => {
          invalidCb = fn
          return () => {
            if (invalidCb === fn) invalidCb = undefined
          }
        },
        invoke: async () => ({}),
      } as Parameters<typeof widgetWindow>[0],
      '<p>Card</p>',
      '',
      set,
    )
    assert.equal(set.size, 1)
    isValid = false
    if (invalidCb) invalidCb()
    else winAc.abort()
    // On fixed code, widget closes immediately upon invalidation/abort without waiting for 1.5s interval.
    assert.equal(set.size, 0, 'Widget window must close immediately when connection closes / view invalidates')
  }
  assert.equal(intervalsCreated, 0, `Expected 0 setInterval timers in widgetWindow, got ${intervalsCreated}`)
  assert.ok(
    partitions.size <= 2,
    `Expected bounded widgetWindow partitions (<= 2 across 10 sequential windows), got ${partitions.size}`,
  )

  // 4) Setup throw in open() or widgetWindow() must release partition slots (no deadlock after > 16 failures).
  failProtocolHandle = true
  for (let i = 0; i < 20; i++) {
    await assert.rejects(wins.open('', 'Broken ' + i, '<p>Fail</p>'), /setup failed/)
    const brokenAc = new AbortController()
    await assert.rejects(
      widgetWindow(
        {
          title: 'Broken card ' + i,
          url: 'http://127.0.0.1:18789/w',
          valid: () => true,
          close() {},
          signal: brokenAc.signal,
          invoke: async () => ({}),
        },
        '<p>Card</p>',
        '',
        set,
      ),
      /setup failed/,
    )
  }
  assert.equal(set.size, 0, 'Failed widgetWindow setup must not retain window in active set')
  failProtocolHandle = false
  const recovered = await wins.open('', 'Recovered', '<p>OK</p>')
  recovered.destroy()

  // 5) PartitionPool.acquire(signal) must reject promptly on abort while waiting on a saturated pool.
  const tinyPool = new PartitionPool('hq-test-abort', 2)
  const l1 = await tinyPool.acquire()
  const l2 = await tinyPool.acquire()
  const waitAc = new AbortController()
  const queued = tinyPool.acquire(waitAc.signal)
  waitAc.abort(Error('caller cancelled'))
  await assert.rejects(queued, /caller cancelled/)
  await l1.release()
  const l3 = await tinyPool.acquire()
  assert.equal(l3.name, l1.name)
  await l2.release()
  await l3.release()
})

// ============================================================================
// E-13: OpenClawChat stream() coalescing + linear scaling + mediaWords fast path
// ============================================================================
test('E-13: OpenClawChat stream() coalesces deltas (<= 15 IPCs for 1,500 deltas), scales linearly, and preserves exact final text', async () => {
  const f = chatFixture()
  await f.chat.roster()
  await f.chat.open({ profile: f.profile, sid: f.sid })
  await f.chat.send({ profile: f.profile, sid: f.sid, id: 'run-perf', text: 'Write code', files: [] })

  const line = 'const value: Array<Record<string, number>> = read("/path/to/file.ts")\n'
  const totalDeltas = 1500
  const started = performance.now()
  let seq = 0
  let expectedRaw = ''
  // Emit 1,500 deltas across 5 batches (~100ms total) simulating 15,000 deltas/sec bursts.
  for (let batch = 0; batch < 5; batch++) {
    for (let i = 0; i < totalDeltas / 5; i++) {
      const piece = line.slice(0, 20) + line.slice(20)
      const chunk = i % 2 === 0 ? piece.slice(0, 35) : piece.slice(35)
      expectedRaw += chunk
      f.event('chat', {
        runId: 'run-perf',
        sessionKey: f.sid,
        state: 'delta',
        seq: ++seq,
        deltaText: chunk,
      })
    }
    await sleep(22)
  }
  const elapsedMs = performance.now() - started
  f.event('chat', { runId: 'run-perf', sessionKey: f.sid, state: 'final' })

  const deltaEvents = f.events.filter((e) => e.kind === 'chat' && e.type === 'message.delta')
  const completeEvent = f.events.find((e) => e.kind === 'chat' && e.type === 'message.complete')
  assert.ok(completeEvent && completeEvent.kind === 'chat')
  assert.equal(completeEvent.payload.text, reply(expectedRaw), 'Final text must match full reply() exactly')
  assert.ok(
    deltaEvents.length <= 15,
    `Expected <= 15 coalesced message.delta IPC emits for ${totalDeltas} deltas, got ${deltaEvents.length}`,
  )
  assert.ok(
    elapsedMs < 600,
    `Expected fast streaming under 600ms (100ms simulated + CPU), took ${elapsedMs.toFixed(1)}ms`,
  )

  // Verify mediaWords skips placeFiles & handles 40KB TypeScript/paths fast without quadratic scaling.
  const big1 = line.repeat(300)
  const big2 = line.repeat(600)
  const t1Start = performance.now()
  for (let i = 0; i < 20; i++) mediaWords(big1, true)
  const t1 = performance.now() - t1Start
  const t2Start = performance.now()
  for (let i = 0; i < 20; i++) mediaWords(big2, true)
  const t2 = performance.now() - t2Start
  assert.equal(mediaWords(big1, true), big1)
  assert.ok(t2 < 100, `Expected 20x 40KB mediaWords() < 100ms, got ${t2.toFixed(1)}ms (half=${t1.toFixed(1)}ms)`)

  // Verify StreamingReply matches reply(raw, true) character-for-character on multi-line
  // replies containing silent-marker lines (SILENT, NO_REPLY, HEARTBEAT_OK, etc.) & thinking blocks.
  const tricky = [
    'Opening line explaining the protocol markers:',
    'SILENT',
    'NO_REPLY',
    'HEARTBEAT_OK',
    '[Nothing further to report]',
    'Sure',
    'No problem at all.',
    '<think>private reasoning</think>',
    '```ts',
    'const marker = "SILENT"',
    '```',
    'Done.',
  ].join('\n')
  const streamCleaner = new StreamingReply()
  for (let end = 1; end <= tricky.length; end += 2) {
    const prefix = tricky.slice(0, end)
    assert.equal(
      streamCleaner.update(prefix),
      reply(prefix, true),
      `StreamingReply diverged from reply() at offset ${end}`,
    )
  }
  assert.equal(streamCleaner.update(tricky), reply(tricky, true))
  f.chat.close()
})

// ============================================================================
// E-14: sessionCatalog.current() + rowActions -> sessionEdits duplicate scan
// ============================================================================
test('E-14: sessionCatalog avoids repeated 5-page linear scans on room and eliminates duplicate scan on rowActions -> sessionEdits', async () => {
  const targetSid = 'agent:main:item-1450'
  const pages: Data[][] = Array.from({ length: 5 }, (_, p) =>
    Array.from({ length: 300 }, (_, i) => {
      const idx = p * 300 + i
      return {
        key: 'agent:main:item-' + idx,
        agentId: 'main',
        sessionId: 'sid-' + idx,
        lifecycleRevision: 'rev-1',
        label: 'Session ' + idx,
        updatedAt: 1_700_000_000_000 + idx,
        totalTokens: idx === 1450 ? 40_000 : 1000,
        contextTokens: 200_000,
      }
    }),
  )
  const calls: { method: string; params: Data }[] = []
  const listeners = new Set<(name: string, payload: Data) => void>()
  const methods: MockRPC = {
    'sessions.list': (params) => {
      const offset = Number(params.offset || 0)
      const idx = Math.floor(offset / 300)
      const items = pages[idx] ?? []
      return { sessions: items, hasMore: idx < pages.length - 1, nextOffset: (idx + 1) * 300 }
    },
    'sessions.patch': ({ key }) => ({ key, ok: true }),
  }
  const wire: ClawWire = {
    epoch: 'e-cat-1',
    session: 'agent:main:main',
    valid: () => true,
    listen: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    supports: (m) => Object.hasOwn(methods, m),
    allows: () => true,
    request: async (method, params) => {
      calls.push({ method, params: structuredClone(params) })
      return structuredClone(await methods[method](params))
    },
  }
  const host: HostOps = { approve: async () => {}, open: async () => {} }
  const runRow = (q: ClawSessionRequest) =>
    clawSession(
      new Page('main', wire, host, () => true),
      q,
      (r) => sessionRow(r, false),
    )

  // First room lookup populates index + offset hint.
  const firstRoom = await runRow({ action: 'room', profile: 'main', sid: targetSid })
  assert.equal(firstRoom.room?.used, 40_000)
  const afterFirstRoom = calls.filter((c) => c.method === 'sessions.list').length

  // Second room lookup (same epoch, no sessions.changed) must hit epoch-fenced index -> 0 RPCs!
  const secondRoom = await runRow({ action: 'room', profile: 'main', sid: targetSid })
  assert.equal(secondRoom.room?.used, 40_000)
  const secondRoomCalls = calls.filter((c) => c.method === 'sessions.list').length - afterFirstRoom
  assert.equal(secondRoomCalls, 0, `Expected 0 sessions.list RPCs on cached room lookup, got ${secondRoomCalls}`)

  // Terminal chat event ('final') must immediately invalidate cached room row so post-turn tokens aren't stale!
  pages[4][250].totalTokens = 55_000
  for (const fn of listeners) fn('chat', { state: 'final', sessionKey: targetSid })
  const beforePostTurn = calls.filter((c) => c.method === 'sessions.list').length
  const postTurnRoom = await runRow({ action: 'room', profile: 'main', sid: targetSid })
  assert.equal(postTurnRoom.room?.used, 55_000, 'room after chat final must reflect updated post-turn tokens')
  const postTurnCalls = calls.filter((c) => c.method === 'sessions.list').length - beforePostTurn
  assert.equal(postTurnCalls, 1, `Expected 1 offset-hinted sessions.list RPC after chat final, got ${postTurnCalls}`)

  // Snooze (non-sensitive mutation): must use offset hint (1 RPC) and NOT double-scan in sessionEdits!
  const beforeSnooze = calls.filter((c) => c.method === 'sessions.list').length
  await runRow({ action: 'snooze', profile: 'main', sid: targetSid, until: Date.now() + 3_600_000 })
  const snoozeListCalls = calls.filter((c) => c.method === 'sessions.list').length - beforeSnooze
  assert.ok(
    snoozeListCalls <= 1,
    `Expected <= 1 sessions.list RPC for snooze (offset hint + no duplicate sessionEdits scan), got ${snoozeListCalls}`,
  )

  // Targeted sessions.get when advertised by gateway -> 0 sessions.list calls even on cold lookup!
  const getCalls: string[] = []
  methods['sessions.get'] = (p) => {
    getCalls.push(String(p.key || p.sessionKey))
    return { session: pages[4][250] }
  }
  const coldWire: ClawWire = { ...wire, epoch: 'e-cat-2', supports: (m) => Object.hasOwn(methods, m) }
  calls.length = 0
  await clawSession(
    new Page('main', coldWire, host, () => true),
    { action: 'room', profile: 'main', sid: targetSid },
    (r) => sessionRow(r, false),
  )
  assert.equal(
    calls.filter((c) => c.method === 'sessions.list').length,
    0,
    'When sessions.get is supported, room must not scan sessions.list',
  )
  assert.equal(getCalls.length, 1, 'Expected 1 targeted sessions.get call')
})

// ============================================================================
// E-19: OpenClawChat short-circuit claw-forks + SealedFile caching in OpenClaw modules
// ============================================================================
test('E-19: OpenClawChat short-circuits forks.read() when parentSessionKey present, and OpenClawProfiles/sessionWorkspace/custodian cache reads', async (t) => {
  // 1) OpenClawChat forks.read() short-circuit, cache, and locked-Keychain fail-closed
  const f = chatFixture()
  let forkReads = 0
  let forksUnlocked = true
  const forkMap: Record<string, string> = { 'agent:juniper:no-parent-0': 'agent:juniper:main' }
  f.chat.forks = {
    assertUnlocked: () => {
      if (!forksUnlocked) throw Error('Unlock secure storage to save offline data.')
    },
    read: () => {
      if (!forksUnlocked) throw Error('Unlock secure storage to save offline data.')
      forkReads++
      return { ...forkMap }
    },
    save: (next) => {
      if (!forksUnlocked) throw Error('Unlock secure storage to save offline data.')
      Object.assign(forkMap, next)
    },
  }
  await f.chat.roster()

  // 10 chats WITH gateway parentSessionKey -> 0 forks.read() calls!
  for (let i = 0; i < 10; i++) {
    const sid = 'agent:juniper:has-parent-' + i
    f.mock['chat.history'] = () => ({
      sessionKey: sid,
      sessionId: 'sp-' + i,
      messages: [],
      sessionInfo: { key: sid, agentId: f.profile, parentSessionKey: 'agent:juniper:main' },
    })
    const opened = await f.chat.open({ profile: f.profile, sid })
    assert.equal(opened.parent?.sid, 'agent:juniper:main')
  }
  assert.equal(forkReads, 0, `Expected 0 forks.read() when gateway supplies parentSessionKey, got ${forkReads}`)

  // 10 chats WITHOUT gateway parentSessionKey -> <= 1 cached forks.read() call!
  for (let i = 0; i < 10; i++) {
    const sid = 'agent:juniper:no-parent-' + i
    f.mock['chat.history'] = () => ({
      sessionKey: sid,
      sessionId: 'np-' + i,
      messages: [],
      sessionInfo: { key: sid, agentId: f.profile },
    })
    const opened = await f.chat.open({ profile: f.profile, sid })
    if (i === 0) assert.equal(opened.parent?.sid, 'agent:juniper:main')
  }
  assert.ok(forkReads <= 1, `Expected <= 1 cached forks.read() across 10 non-main opens without parent, got ${forkReads}`)
  // Locked Keychain must fail closed even on cached forks!
  forksUnlocked = false
  f.mock['chat.history'] = () => ({
    sessionKey: 'agent:juniper:no-parent-0',
    sessionId: 'np-locked',
    messages: [],
    sessionInfo: { key: 'agent:juniper:no-parent-0', agentId: f.profile },
  })
  const lockedForkOpen = await f.chat.open({ profile: f.profile, sid: 'agent:juniper:no-parent-0' })
  assert.equal(lockedForkOpen.parent, undefined, 'Cached forks must fail closed when Keychain locks')
  forksUnlocked = true
  f.chat.close()

  // 2) OpenClawProfiles caches bot-appearance reads across apply() calls
  const root = mkdtempSync(join(tmpdir(), 'hq-perf-profiles-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let decrypts = 0
  let unlocked = true
  const cipher: VaultCipher = {
    isEncryptionAvailable: () => unlocked,
    encryptString: (plain) => Buffer.from(plain, 'utf8'),
    decryptString: (buf) => {
      decrypts++
      return buf.toString('utf8')
    },
  }
  const bot = toBot({ name: 'maple', path: '', display_name: 'Maple' })
  const profiles = new OpenClawProfiles(root, cipher)
  profiles.apply([bot])
  profiles.edit(bot.id, { description: 'Press notes', pinned: true })
  decrypts = 0
  for (let i = 0; i < 10; i++) {
    const [applied] = profiles.apply([bot])
    assert.equal(applied.description, 'Press notes')
  }
  assert.ok(decrypts <= 1, `Expected <= 1 decryptString across 10 OpenClawProfiles.apply() calls, got ${decrypts}`)
  // Still fails closed when Keychain locks!
  unlocked = false
  assert.equal(profiles.apply([bot])[0].description, bot.description)
  unlocked = true

  // 3) sessionWorkspace & custodian cache host.workspace / host.ask reads and fail closed when Keychain locks
  let wsReads = 0
  let askReads = 0
  let storeUnlocked = true
  let wsData: Record<string, Record<string, string>> = { main: { status: 'archived', query: 'secret-filter' } }
  let askData: Array<{ id: string; label: string; started: number }> = [
    { id: 'hq-custodian-12345678', label: 'Private custodian check', started: Date.now() },
  ]
  const checkUnlocked = () => {
    if (!storeUnlocked) throw Error('Unlock secure storage to save offline data.')
  }
  const w = workbench(
    {
      'sessions.list': () => ({ sessions: [{ key: 'agent:main:main', agentId: 'main' }] }),
      'openclaw.chat': () => ({ reply: 'Hello' }),
    },
    {
      workspace: {
        assertUnlocked: checkUnlocked,
        read: () => {
          checkUnlocked()
          wsReads++
          return structuredClone(wsData)
        },
        save: (next) => {
          checkUnlocked()
          wsData = structuredClone(next)
        },
      },
      ask: {
        assertUnlocked: checkUnlocked,
        read: () => {
          checkUnlocked()
          askReads++
          return structuredClone(askData)
        },
        save: (next) => {
          checkUnlocked()
          askData = structuredClone(next)
        },
      },
    },
  )
  let wsPage = await w.open('sessionWorkspace')
  assert.match(JSON.stringify(wsPage), /secret-filter/)
  for (let i = 0; i < 9; i++) {
    wsPage = (await w.service.run({ profile: 'main', action: 'refresh', page: wsPage.id })).panel!
  }
  assert.ok(wsReads <= 1, `Expected <= 1 host.workspace.read() across 10 sessionWorkspace refreshes, got ${wsReads}`)

  for (let i = 0; i < 5; i++) {
    const cust = await w.open('custodian')
    assert.match(JSON.stringify(cust), /Private custodian check/)
  }
  assert.ok(askReads <= 1, `Expected <= 1 host.ask.read() across 5 custodian opens, got ${askReads}`)

  // Locking Keychain must immediately fail closed for both cached workspace and cached ask stores!
  storeUnlocked = false
  const lockedWs = JSON.stringify(await w.open('sessionWorkspace'))
  assert.doesNotMatch(
    lockedWs,
    /secret-filter/,
    'Cached workspace preferences must fail closed when Keychain locks',
  )
  assert.match(lockedWs, /Unlock secure storage/)
  const lockedCust = JSON.stringify(await w.open('custodian'))
  assert.doesNotMatch(
    lockedCust,
    /Private custodian check/,
    'Cached custodian ask sessions must fail closed when Keychain locks',
  )
  assert.match(lockedCust, /Unlock secure storage/)
  storeUnlocked = true
  w.service.clear()
})

// ============================================================================
// E-25: roster() singleflight+avatar cache, progressCard/usageChanged/patchMany coalescing,
//       jobList()/needs() singleflight, page.observe() filter, dashboards dedupe+cap
// ============================================================================
test('E-25: roster singleflight & avatar cache, coalesced progressCard/usageChanged/patchMany, jobList/needs singleflight, scoped dashboards & concurrency cap', async () => {
  // 1) 3 concurrent roster() calls share 1 in-flight request + 2 sequential calls cache agent.identity.get
  const manyBots = Array.from({ length: 10 }, (_, i) => ({
    id: i === 0 ? 'juniper' : 'bot' + i,
    identity: { name: 'Bot ' + i, avatarUrl: '/avatar-' + i + '.png' },
  }))
  const f = chatFixture({
    bots: manyBots,
    methods: ['agents.list', 'sessions.list', 'agent.identity.get', 'chat.history', 'progressCard.get'],
    mock: {
      'agents.list': async () => {
        await sleep(15)
        return { defaultId: 'juniper', mainKey: 'main', agents: manyBots }
      },
      'agent.identity.get': ({ agentId }) => ({
        agentId,
        avatar: 'data:image/png;base64,cGhvdG8=',
      }),
      'progressCard.get': async ({ sessionKey }) => {
        await sleep(10)
        return { sessionKey, card: { revision: 1, steps: [{ step: 'Work', status: 'in_progress' }] } }
      },
    },
  })
  const [r1, r2, r3] = await Promise.all([f.chat.roster({}), f.chat.roster({}), f.chat.roster({})])
  assert.equal(r1.length, 10)
  assert.equal(r2.length, 10)
  assert.equal(r3.length, 10)
  assert.equal(
    f.calls.filter((c) => c.method === 'agents.list').length,
    1,
    'Expected 1 agents.list RPC for 3 concurrent roster() calls',
  )
  const firstIdentityCalls = f.calls.filter((c) => c.method === 'agent.identity.get').length
  assert.equal(firstIdentityCalls, 10)

  // Second sequential roster() with unchanged bots must reuse cached resolved avatars -> 0 extra agent.identity.get!
  await f.chat.roster({})
  const secondIdentityCalls = f.calls.filter((c) => c.method === 'agent.identity.get').length - firstIdentityCalls
  assert.equal(
    secondIdentityCalls,
    0,
    `Expected 0 extra agent.identity.get RPCs on unchanged second roster(), got ${secondIdentityCalls}`,
  )

  // 2) 10 rapid progressCard.changed events coalesce to <= 2 progressCard.get RPCs
  await f.chat.open({ profile: 'juniper', sid: f.sid })
  await sleep(25)
  const beforeProg = f.calls.filter((c) => c.method === 'progressCard.get').length
  for (let i = 0; i < 10; i++) f.event('progressCard.changed', { sessionKey: f.sid })
  await sleep(45)
  const progBurst = f.calls.filter((c) => c.method === 'progressCard.get').length - beforeProg
  assert.ok(progBurst <= 2, `Expected <= 2 coalesced progressCard.get RPCs for 10 burst events, got ${progBurst}`)

  // 3) 1 accounts.changed with 10 bots (1 opened) emits <= 1 usageChanged (not 10!)
  f.events.length = 0
  f.event('accounts.changed', {})
  const usageEmits = f.events.filter((e) => e.kind === 'usageChanged').length
  assert.ok(usageEmits <= 1, `Expected <= 1 usageChanged emit for 1 opened bot among 10 bots, got ${usageEmits}`)

  // 4) 50-session patchMany emits 1 refresh IPC per profile (not 50!)
  const bulkTargets = Array.from({ length: 50 }, (_, i) => ({
    key: 'agent:juniper:bulk-' + i,
    agentId: 'juniper',
    sessionId: 'b-' + i,
    label: 'Bulk ' + i,
  }))
  f.mock['sessions.list'] = () => ({ sessions: bulkTargets })
  f.mock['sessions.patchMany'] = ({ targets }) => ({
    outcomes: (targets as Array<{ key: string }>).map((t) => ({ key: t.key, ok: true })),
  })
  const svc = clawService(
    (p) => f.chat.tools(p),
    { approve: async () => {}, open: async () => {} },
    () => true,
  )
  // Need sessions.patchMany advertised on f.chat
  const fBulk = chatFixture({
    methods: ['agents.list', 'sessions.list', 'sessions.patchMany'],
    mock: {
      'sessions.list': () => ({ sessions: bulkTargets }),
      'sessions.patchMany': ({ targets }) => ({
        outcomes: (targets as Array<{ key: string }>).map((t) => ({ key: t.key, ok: true })),
      }),
    },
  })
  await fBulk.chat.roster()
  const svcBulk = clawService(
    (p) => fBulk.chat.tools(p),
    { approve: async () => {}, open: async () => {} },
    () => true,
  )
  const wsPanel = (await svcBulk.run({ profile: 'juniper', action: 'page', section: 'sessionWorkspace' })).panel!
  const archiveBtn = wsPanel.groups
    .flatMap((g) => g.rows)
    .flatMap((r) => r.actions ?? [])
    .find((a) => a.label === 'Archive sessions')!
  const allIndices = JSON.stringify(Array.from({ length: 50 }, (_, i) => i))
  const rev = (
    await svcBulk.run({
      profile: 'juniper',
      action: 'review',
      page: wsPanel.id,
      id: archiveBtn.id,
      values: { sessions: allIndices },
    })
  ).review!
  fBulk.events.length = 0
  await svcBulk.run({ profile: 'juniper', action: 'confirm', page: wsPanel.id, token: rev.token })
  const bulkRefreshes = fBulk.events.filter((e) => e.kind === 'refresh').length
  assert.equal(bulkRefreshes, 1, `Expected 1 batched refresh IPC after 50-session patchMany, got ${bulkRefreshes}`)
  svcBulk.clear()
  fBulk.chat.close()
  svc.clear()
  f.chat.close()

  // 5) jobList() & needs() singleflight deduplication
  let cronCalls = 0
  let questionCalls = 0
  const wb = workbench({
    'cron.list': async () => {
      cronCalls++
      await sleep(15)
      return { jobs: [{ id: 'j1', agentId: 'main', name: 'Job 1', state: { nextRunAtMs: Date.now() + 60000 } }] }
    },
    'question.list': async () => {
      questionCalls++
      await sleep(15)
      return { questions: [] }
    },
    'channels.status': async () => ({ statusIssues: [] }),
  })
  const [n1, n2, n3] = await Promise.all([
    wb.service.attention('main'),
    wb.service.attention('main'),
    wb.service.attention('main'),
  ])
  assert.deepEqual([n1.length, n2.length, n3.length], [0, 0, 0])
  assert.equal(questionCalls, 1, `Expected 1 question.list RPC for 3 concurrent needs() calls, got ${questionCalls}`)

  const p1 = new Page('main', wb.service['wire']('main'), { approve: async () => {}, open: async () => {} }, () => true)
  const p2 = new Page('main', wb.service['wire']('main'), { approve: async () => {}, open: async () => {} }, () => true)
  const p3 = new Page('main', wb.service['wire']('main'), { approve: async () => {}, open: async () => {} }, () => true)
  // Pass same scope via ClawService (through open('schedules') or job('choices'))
  await Promise.all([
    wb.service.job({ action: 'choices', profile: 'main' }),
    wb.service.job({ action: 'choices', profile: 'main' }),
    wb.service.job({ action: 'choices', profile: 'main' }),
  ])
  assert.equal(cronCalls, 1, `Expected 1 cron.list RPC for 3 concurrent jobList() calls, got ${cronCalls}`)
  // Silence unused vars
  p1.dispose()
  p2.dispose()
  p3.dispose()
  wb.service.clear()

  // 6) dashboards: scoped progressCard.changed observer + concurrency cap <= 4 + deduped b.ref
  const invalidations: string[] = []
  let activeProg = 0
  let peakProg = 0
  const progTargets: string[] = []
  const sessionA = 'agent:main:dash-a'
  const sessionB = 'agent:main:dash-b'
  const widgets = [
    { name: 'self-progress', pluginKind: 'session:progress' },
    ...Array.from({ length: 11 }, (_, i) => ({
      name: 'linked-' + i,
      pluginKind: 'session:progress',
      props: { sessionKey: 'agent:main:other-' + i },
    })),
  ]
  const dashListeners = new Set<(name: string, payload: Data) => void>()
  const dashMethods: MockRPC = {
    'sessions.list': () => ({ sessions: [{ key: sessionA, title: 'Dash A', hasBoard: true }] }),
    'board.get': () => ({ sessionKey: sessionA, revision: 1, tabs: [{ tabId: 't1', title: 'Main' }], widgets }),
    'progressCard.get': async (params) => {
      activeProg++
      peakProg = Math.max(peakProg, activeProg)
      progTargets.push(String(params.sessionKey))
      await sleep(15)
      activeProg--
      return { card: { sessionKey: params.sessionKey, revision: 1, steps: [] } }
    },
  }
  const dashSvc = clawService(
    () => ({
      epoch: 'dash-1',
      valid: () => true,
      supports: (m) => Object.hasOwn(dashMethods, m),
      allows: () => true,
      invalidate: (page) => invalidations.push(page),
      listen: (fn) => {
        dashListeners.add(fn)
        return () => dashListeners.delete(fn)
      },
      request: async (m, params) => structuredClone(await dashMethods[m](params)),
    }),
    { approve: async () => {}, open: async () => {} },
    () => true,
  )
  const gallery = (await dashSvc.run({ profile: 'main', action: 'page', section: 'dashboards' })).panel!
  const openBtn = gallery.groups
    .flatMap((g) => g.rows)
    .flatMap((r) => r.actions ?? [])
    .find((a) => a.label === 'Open dashboard')!
  const boardPanel = (await dashSvc.run({ profile: 'main', action: 'visit', page: gallery.id, id: openBtn.id, values: {} })).panel!

  assert.ok(peakProg <= 4, `Expected dashboard widget progressCard.get concurrency <= 4, got ${peakProg}`)
  const selfFetches = progTargets.filter((k) => k === sessionA).length
  assert.equal(selfFetches, 1, `Expected b.ref (${sessionA}) fetched once (deduped), got ${selfFetches}`)

  // Unrelated sessionB progressCard.changed must NOT invalidate Dashboard A!
  invalidations.length = 0
  for (const fn of dashListeners) fn('progressCard.changed', { sessionKey: sessionB, agentId: 'main' })
  assert.equal(
    invalidations.length,
    0,
    `Expected 0 invalidations for Dashboard A on unrelated session B event, got ${invalidations.length}`,
  )
  // Matching sessionA progressCard.changed MUST invalidate Dashboard A!
  for (const fn of dashListeners) fn('progressCard.changed', { sessionKey: sessionA, agentId: 'main' })
  assert.equal(invalidations.length, 1, 'Expected Dashboard A to invalidate on matching session A event')
  assert.equal(invalidations[0], boardPanel.id)
  dashSvc.clear()
})

// ============================================================================
// E-26: ClawService.prune() timer & payload clear, ToolFeed cleanup, logs.ts IPC size,
//       manualCall copy cap, OpenClawChat LRU opened/entries, earlyBytes, recentEvents
// ============================================================================
test('E-26a: ClawService.prune() stops scheduling timers after all pages expire and clears expired payloads while Refresh still works', async (t) => {
  let scheduledAfterExpiry = 0
  const wb = workbench({
    health: () => ({ ok: true }),
    status: () => ({ version: '1.0' }),
  })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.after(() => {
    wb.service.clear()
    t.mock.timers.reset()
  })

  const panel = await wb.open('diagnostics')
  const openPage = (wb.service as unknown as { pages: Map<string, { page: Page }> }).pages.get(panel.id)!
  assert.ok(openPage.page.groups.length > 0)

  // Advance past 30 min pageLife so prune() disposes the page.
  t.mock.timers.tick(31 * 60 * 1000)
  assert.equal(openPage.page.signal.aborted, true)
  assert.equal(openPage.page.groups.length, 0, 'Expired page groups must be released on prune()')

  // Spy on subsequent timer ticks over 5 minutes — must be 0!
  const mockedSetTimeout = globalThis.setTimeout
  ;(globalThis as unknown as Record<string, unknown>).setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    scheduledAfterExpiry++
    return mockedSetTimeout(...args)
  }) as typeof setTimeout
  try {
    t.mock.timers.tick(5 * 60 * 1000)
  } finally {
    globalThis.setTimeout = mockedSetTimeout
  }
  assert.equal(
    scheduledAfterExpiry,
    0,
    `Expected 0 prune() timers scheduled after all pages expired, got ${scheduledAfterExpiry}`,
  )

  // Refresh on expired page must still redraw cleanly!
  const refreshed = (await wb.service.run({ profile: 'main', action: 'refresh', page: panel.id })).panel
  assert.ok(refreshed && refreshed.groups.length > 0)
})

test('E-26b: ToolFeed cleans latest on stop(), bounds names LRU, and caps waiting map', () => {
  const feed = new ToolFeed()
  const listeners = new Set<(name: string, payload: Data) => void>()
  const page = new Page(
    'main',
    {
      epoch: 'tf-1',
      valid: () => true,
      supports: () => true,
      allows: () => true,
      request: async () => ({}),
      listen: (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
    { approve: async () => {}, open: async () => {} },
    () => true,
  )
  feed.attach(page)
  feed.name(Array.from({ length: 800 }, (_, i) => ['agent:main:s-' + i, 'Chat ' + i] as const))
  const internals = feed as unknown as {
    names: Map<string, string>
    latest?: Page
    waiting: Map<string, unknown> | unknown[]
  }
  assert.ok(internals.names.size <= 500, `Expected ToolFeed.names bounded <= 500, got ${internals.names.size}`)

  for (let i = 0; i < 500; i++) {
    for (const fn of listeners) {
      fn('agent', {
        runId: 'r1',
        stream: 'tool',
        sessionKey: 'agent:main:s-1',
        data: { phase: 'start', toolCallId: 'call-' + i, name: 'read' },
      })
    }
  }
  const waitingCount = Array.isArray(internals.waiting) ? internals.waiting.length : internals.waiting.size
  assert.ok(waitingCount <= 120, `Expected ToolFeed.waiting bounded <= 120, got ${waitingCount}`)

  for (const fn of listeners) fn('connection.closed', {})
  assert.equal(internals.latest, undefined, 'ToolFeed.stop() must clear latest Page reference')
  page.dispose()
})

test('E-26c: gatewayLog avoids multi-MB IPC clones on unchanged refreshes and manualCall caps copy.text IPC payload', async () => {
  // 1) gatewayLog unchanged refresh IPC bytes
  const bigLine = JSON.stringify({ level: 'info', msg: 'x'.repeat(3000), detail: 'y'.repeat(5000) })
  let calls = 0
  const wb = workbench({
    health: () => ({ ok: true }),
    'logs.tail': () => {
      calls++
      if (calls === 1) return { file: 'gw.log', cursor: 2000, lines: Array.from({ length: 2000 }, () => bigLine) }
      return { file: 'gw.log', cursor: 2000, lines: [] }
    },
  })
  const live = await wb.visit(await wb.open('diagnostics'), 'Follow logs')
  let totalUnchangedBytes = 0
  let pageId = live.id
  for (let i = 0; i < 5; i++) {
    const res = await wb.service.run({ profile: 'main', action: 'refresh', page: pageId })
    totalUnchangedBytes += Buffer.byteLength(JSON.stringify(res))
    if (res.panel) pageId = res.panel.id
  }
  assert.ok(
    totalUnchangedBytes < 4096,
    `Expected < 4 KB total IPC payload across 5 unchanged gatewayLog refreshes, got ${(totalUnchangedBytes / 1024 / 1024).toFixed(2)} MB`,
  )

  // 2) manualCall 5 MB response -> bounded IPC payload < 512 KB
  const bigPayload = { data: 'a'.repeat(5 * 1024 * 1024) }
  let copied = ''
  const wbCall = workbench(
    {
      health: () => ({ ok: true }),
      'press.big': () => bigPayload,
    },
    {
      copy: async (value) => {
        copied = value
      },
    },
  )
  const diag = await wbCall.open('diagnostics')
  const resp = await wbCall.apply(diag, 'Call a method', { method: 'press.big', params: '{}' })
  const ipcBytes = Buffer.byteLength(JSON.stringify(resp))
  assert.ok(
    ipcBytes < 512 * 1024,
    `Expected manualCall 5 MB response IPC payload < 512 KB, got ${(ipcBytes / 1024).toFixed(1)} KB`,
  )
  // Full copy via main-process action must still work!
  const copyAction = wbCall.actions(resp).find((a) => a.label === 'Copy response')
  if (copyAction) {
    await wbCall.apply(resp, 'Copy response')
    assert.ok(copied.length > 5 * 1024 * 1024, 'Main-process Copy response action must copy full scrubbed response')
  }
  wb.service.clear()
  wbCall.service.clear()
})

test('E-26d: OpenClawChat bounds opened/entries LRU, decrements earlyBytes on replay/prune, and compacts recentEvents', async () => {
  const f = chatFixture()
  await f.chat.roster()

  // 1) Open 100 synthetic chats -> inactive opened must be LRU capped <= 64.
  for (let i = 0; i < 100; i++) {
    const sid = 'agent:juniper:chat-' + i
    await f.chat.open({ profile: f.profile, sid })
  }
  const internals = f.chat as unknown as {
    opened: Map<string, unknown>
    entries: Map<string, unknown>
    recentEvents: unknown[]
  }
  assert.ok(
    internals.opened.size <= 64,
    `Expected OpenClawChat.opened LRU capped <= 64 after 100 inactive opens, got ${internals.opened.size}`,
  )

  // 2) earlyBytes must decrement on replay so chat #2 recovers after chat #1 replays 600KB!
  const fRec = chatFixture()
  await fRec.chat.roster()
  const c1 = 'agent:juniper:rec-1'
  const c2 = 'agent:juniper:rec-2'
  await fRec.chat.open({ profile: fRec.profile, sid: c1 })
  await fRec.chat.open({ profile: fRec.profile, sid: c2 })
  fRec.drop()
  await fRec.chat.roster()

  // Stage 600 KB of recovery frames for c1
  const chunk30k = 'x'.repeat(30_000)
  for (let i = 0; i < 20; i++) {
    fRec.event('chat', { runId: 'r-c1', sessionKey: c1, state: 'delta', seq: i + 1, deltaText: chunk30k })
  }
  // Open c1 -> replays & removes c1's 600 KB from earlyBytes!
  await fRec.chat.open({ profile: fRec.profile, sid: c1 })

  // Now stage 600 KB of recovery frames for c2 — if earlyBytes was not decremented, 600KB+600KB > 1MB trips endRecovery()!
  for (let i = 0; i < 20; i++) {
    fRec.event('chat', { runId: 'r-c2', sessionKey: c2, state: 'delta', seq: i + 1, deltaText: chunk30k })
  }
  fRec.events.length = 0
  await fRec.chat.open({ profile: fRec.profile, sid: c2 })
  const c2Replayed = fRec.events.some((e) => e.kind === 'chat' && e.sid === c2 && e.type === 'message.start')
  assert.equal(
    c2Replayed,
    true,
    'Chat #2 recovery must succeed after chat #1 freed its 600KB from earlyBytes',
  )

  // 3) 200 x 100KB delta events -> recentEvents compacted well below raw 15MB
  const huge100k = 'z'.repeat(100_000)
  for (let i = 0; i < 200; i++) {
    fRec.event('chat', { runId: 'r-big', sessionKey: c2, state: 'delta', seq: i + 100, deltaText: huge100k })
  }
  const retainedBytes = Buffer.byteLength(JSON.stringify(fRec.chat.tools(fRec.profile).recentEvents?.() ?? []))
  assert.ok(
    retainedBytes < 3 * 1024 * 1024,
    `Expected compacted recentEvents < 3 MB after 200x100KB deltas, got ${(retainedBytes / 1024 / 1024).toFixed(2)} MB`,
  )
  fRec.chat.close()
  f.chat.close()
})

// ============================================================================
// E-29: Parallel RPCs + cached gateway.identity.get across status/systems/approvals/pairing/profiles/diagnostics/speech/worktrees
// ============================================================================
test('E-29: status caches gateway.identity.get per epoch and status/systems/approvals/pairing/profiles/diagnostics/speech/worktrees parallelize independent RPCs', async () => {
  const rtt = 35
  const delayed = <T,>(value: T) => async () => {
    await sleep(rtt)
    return value
  }
  let identityCalls = 0
  const wb = workbench({
    health: delayed({ ok: true, version: '2.0', agents: [] }),
    status: delayed({ runtimeVersion: '2.0' }),
    'system.info': delayed({ hostname: 'studio', osLabel: 'macOS' }),
    'diagnostics.lanes': delayed({ activeTasks: 1, totalQueued: 0 }),
    'gateway.identity.get': async () => {
      identityCalls++
      await sleep(rtt)
      return { deviceId: 'gw-1' }
    },
    'environments.list': delayed({ environments: [] }),
    'node.list': delayed({ nodes: [] }),
    'exec.approval.list': delayed({ pending: [] }),
    'plugin.approval.list': delayed({ pending: [] }),
    'openclaw.approval.list': delayed({ pending: [] }),
    'exec.approval.grants.list': delayed({ grants: [] }),
    'device.pair.list': delayed({ pending: [], paired: [] }),
    'node.pair.list': delayed({ pending: [] }),
    'system-presence': delayed({ items: [] }),
    'users.self': delayed({ id: 'u1', displayName: 'Ada' }),
    'users.prefs.get': delayed({ entries: {} }),
    'users.personalFile.get': delayed({ content: 'Notes', hash: 'h1' }),
    'users.listModelAccounts': delayed({ accounts: [] }),
    'users.github.status': delayed({ personal: {} }),
    'tools.github.status': delayed({ effective: {} }),
    'config.get': delayed({ config: {}, hash: 'cfg-1' }),
    'tts.status': delayed({ provider: 'sample', auto: 'off' }),
    'talk.catalog': delayed({ realtime: { providers: [] } }),
    'talk.config': delayed({ config: {} }),
    'talk.voice.get': delayed({ voice: 'default' }),
    'voicewake.get': delayed({ triggers: ['hey'] }),
    'voicewake.routing.get': delayed({ config: {} }),
    'worktrees.list': delayed({ worktrees: [] }),
    'projects.list': delayed({ projects: [] }),
  })

  // 1) status: 1 parallel RTT (not 4x sequential = 140ms+) & gateway.identity.get cached per epoch!
  const tStatus = performance.now()
  const st1 = await wb.open('status')
  const statusMs = performance.now() - tStatus
  assert.ok(statusMs < rtt * 2.5, `Expected parallel status < ${rtt * 2.5}ms, took ${statusMs.toFixed(1)}ms`)
  assert.equal(identityCalls, 1)
  await wb.service.run({ profile: 'main', action: 'refresh', page: st1.id })
  assert.equal(identityCalls, 1, `Expected gateway.identity.get cached per epoch (1 call), got ${identityCalls}`)
  wb.state.epoch = 'second'
  await wb.open('status')
  assert.equal(identityCalls, 2, 'Expected gateway.identity.get re-fetched after epoch change')

  // 2) Parallelize systems, decisions, pairing, profile, diagnostics, speech, worktrees
  const cases: Array<[Parameters<typeof wb.open>[0], number]> = [
    ['systems', 2.5],
    ['decisions', 2.5],
    ['pairing', 2.5],
    ['profile', 2.8],
    ['diagnostics', 2.5],
    ['speech', 2.8],
    ['worktrees', 2.5],
  ]
  for (const [section, maxRtts] of cases) {
    const start = performance.now()
    await wb.open(section)
    const ms = performance.now() - start
    assert.ok(
      ms < rtt * maxRtts,
      `Expected parallel ${section} < ${(rtt * maxRtts).toFixed(0)}ms, took ${ms.toFixed(1)}ms`,
    )
  }
  wb.service.clear()
})

// ============================================================================
// E-31: ClawSideChats slice -24 before maskSecrets + single parse on retry + no 64KB JSON.stringify
//       + cronRuns.ts hoisted Intl.NumberFormat
// ============================================================================
test('E-31: ClawSideChats parses only bounded tail (<= 24) once on ask/retry without 64KB JSON.stringify and cronRuns hoists Intl.NumberFormat', async (t) => {
  // 1) ClawSideChats: 200 exchanges of 20KB each; spy on getter accesses on older exchanges [0..175]
  //    AND spy on JSON.stringify for > 10KB strings during ask/retry!
  let olderReadCount = 0
  let tailReadCount = 0
  let bigStringifyCalls = 0
  const bigBody = 'A'.repeat(20_000)
  const makeExchanges = () =>
    Array.from({ length: 200 }, (_, i) => {
      const obj: Record<string, unknown> = { ts: 1_700_000_000_000 + i * 1000 }
      Object.defineProperty(obj, 'question', {
        enumerable: true,
        get() {
          if (i < 176) olderReadCount++
          else tailReadCount++
          return i === 199 ? 'Latest question?' : 'Question ' + i
        },
      })
      Object.defineProperty(obj, 'answer', {
        enumerable: true,
        get() {
          return bigBody
        },
      })
      return obj
    })

  const origStringify = JSON.stringify
  const stringifySpy = t.mock.method(JSON, 'stringify', ((...args: Parameters<typeof JSON.stringify>) => {
    const out = origStringify(...args)
    if (typeof out === 'string' && out.length > 10_000) bigStringifyCalls++
    return out
  }) as typeof JSON.stringify)
  t.after(() => stringifySpy.mock.restore())

  const side = new ClawSideChats()
  const scope = { profile: 'main', sid: 'agent:main:side-perf' }
  let failOnce = true
  const wire = {
    supports: () => true,
    current: () => true,
    read: true,
    write: true,
    request: async (method: string) => {
      if (method === 'sessions.companion.state') return { exchanges: makeExchanges() }
      if (failOnce) {
        failOnce = false
        throw Object.assign(Error('timeout'), { code: 'TIMEOUT' })
      }
      return { answer: 'Confirmed answer.', ts: 1_700_001_000_000 }
    },
  }
  const timedOut = await side.run({ ...scope, action: 'ask', question: 'Latest question?' }, wire)
  // Refresh so retry is allowed, then retry!
  await side.run({ ...scope, action: 'history' }, wire)
  const retryBefore = tailReadCount
  await side.run({ ...scope, action: 'retry', id: timedOut.turns.at(-1)!.id }, wire)
  const retryTailReads = tailReadCount - retryBefore

  assert.equal(olderReadCount, 0, `Expected 0 reads of older exchanges [0..175] outside -24 tail, got ${olderReadCount}`)
  assert.ok(retryTailReads <= 24, `Expected <= 24 tail exchange parses on retry (single pass), got ${retryTailReads}`)
  assert.equal(bigStringifyCalls, 0, `Expected 0 >10KB JSON.stringify calls in ClawSideChats, got ${bigStringifyCalls}`)

  // 2) cronRuns.ts hoists Intl.NumberFormat instead of constructing per row
  const origNF = Intl.NumberFormat
  let nfConstructed = 0
  ;(Intl as unknown as Record<string, unknown>).NumberFormat = function (...args: ConstructorParameters<typeof Intl.NumberFormat>) {
    nfConstructed++
    return new origNF(...args)
  }
  t.after(() => {
    ;(Intl as unknown as Record<string, unknown>).NumberFormat = origNF
  })
  const p = new Page(
    'main',
    { epoch: 'cr', valid: () => true, supports: () => false, allows: () => false, request: async () => ({}) },
    { approve: async () => {}, open: async () => {} },
    () => false,
  )
  for (let i = 0; i < 50; i++) {
    runRow(
      p,
      { status: 'ok', durationMs: 1200, usage: { total_tokens: 12_500 + i } },
      { id: 'j1', name: 'Job 1' },
      'main',
    )
  }
  assert.equal(nfConstructed, 0, `Expected 0 Intl.NumberFormat allocations across 50 runRow() calls, got ${nfConstructed}`)
  p.dispose()
})
