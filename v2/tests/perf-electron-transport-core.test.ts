import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { WebSocketServer } from 'ws'
import { agentOperations } from '../electron/agent'
import { localCommand, resetHydratedMacLoginEnv } from '../electron/connection'
import { Files } from '../electron/files'
import { localTicket } from '../electron/gatewayHttp'
import { countSend, MeasuredSocket } from '../electron/measuredSocket'
import { resolveProxyRule, setNetworkProxy } from '../electron/networkProxy'
import { Profiles } from '../electron/profiles'
import { createRemoteSession, type RemoteCredentials } from '../electron/remoteAuth'
import { filteredSessions } from '../electron/sessionHistory'
import { installSystemNetwork, resetSystemNetwork, resolveSystemProxy } from '../electron/systemNetwork'
import { JsonRpcRequestChannel } from '../vendor/hermes/json-rpc-channel'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'

const base = 'https://studio.example.invalid/hq'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// ---------------------------------------------------------------------------
// E-6: remoteAuth.ts cookieFlight zero leaked 20s timers + ws-ticket bypass
// ---------------------------------------------------------------------------
test('E-6: cookie-auth requests clear 20s release timers on settle (0 leaked) and ws-ticket bypasses slow cookieFlight', async (t) => {
  const cookieCreds: RemoteCredentials = {
    base,
    userId: 'alex',
    provider: 'basic',
    accessToken: '',
    refreshToken: '',
    obtainedAt: Date.now() / 1000,
    expiresAt: 0,
    cookies: { hermes_session_at: 'at-1', hermes_session_rt: 'rt-1' },
  }

  const slowStarted = deferred<void>()
  const releaseSlow = deferred<void>()
  let wsTicketWhileSlow = false
  let slowPending = false

  const activeLongTimers = new Set<ReturnType<typeof setTimeout>>()
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  t.mock.method(globalThis, 'setTimeout', ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const id = origSetTimeout(() => {
      activeLongTimers.delete(id)
      fn(...args)
    }, ms)
    if (typeof ms === 'number' && ms >= 15_000) activeLongTimers.add(id)
    return id
  }) as typeof setTimeout)
  t.mock.method(globalThis, 'clearTimeout', ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) activeLongTimers.delete(id)
    return origClearTimeout(id)
  }) as typeof clearTimeout)

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = url.slice(base.length)
    if (path === '/api/analytics/usage') {
      slowPending = true
      slowStarted.resolve()
      await releaseSlow.promise
      slowPending = false
      return Response.json({ usage: [] })
    }
    if (path === '/api/auth/ws-ticket') {
      wsTicketWhileSlow = slowPending
      return Response.json({ ticket: 't-1' })
    }
    return Response.json({ ok: true })
  })

  const session = createRemoteSession(cookieCreds, async () => {})
  // 1) Fast sequential cookie requests must leak 0 uncancelled 20s timers.
  for (let i = 0; i < 12; i++) {
    await session.authenticatedFetch(`/api/sessions?p=${i}`)
  }
  await new Promise((r) => setImmediate(r))
  const leakedAfterFast = activeLongTimers.size

  // 2) Control /api/auth/ws-ticket bypasses a slow in-flight cookie request.
  const slow = session.authenticatedFetch('/api/analytics/usage')
  await slowStarted.promise
  const ticketRes = await session.authenticatedFetch('/api/auth/ws-ticket')
  assert.equal(ticketRes.ok, true)
  releaseSlow.resolve()
  await slow
  await new Promise((r) => setImmediate(r))
  const leakedAfterAll = activeLongTimers.size

  t.diagnostic(`E-6 AFTER: leakedAfterFast=${leakedAfterFast}, leakedAfterAll=${leakedAfterAll}, wsTicketWhileSlow=${wsTicketWhileSlow}`)
  assert.equal(leakedAfterFast, 0, `E-6 expected 0 leaked 20s timers after 12 fast requests, got ${leakedAfterFast}`)
  assert.equal(leakedAfterAll, 0, `E-6 expected 0 leaked 20s timers after slow request settled, got ${leakedAfterAll}`)
  assert.equal(wsTicketWhileSlow, true, 'E-6 expected /api/auth/ws-ticket to bypass slow cookieFlight')
})

test('E-6 safety: non-GET 401 mutations never replay and concurrent cookie rotations merge without dropping', async (t) => {
  const cookieCreds: RemoteCredentials = {
    base,
    userId: 'alex',
    provider: 'basic',
    accessToken: '',
    refreshToken: '',
    obtainedAt: Date.now() / 1000,
    expiresAt: 0,
    cookies: { hermes_session_at: 'at-1', hermes_session_rt: 'rt-1' },
  }
  let postTasksCalls = 0
  let authMeCalls = 0
  let savedCookies: Record<string, string> = { ...cookieCreds.cookies }

  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const path = url.slice(base.length)
    if (path === '/api/tasks' && (init?.method ?? 'GET') === 'POST') {
      postTasksCalls++
      return new Response('unauthorized', { status: 401 })
    }
    if (path === '/api/auth/me') {
      authMeCalls++
      return new Response('{}', {
        status: 200,
        headers: { 'set-cookie': 'hermes_session_at=at-renewed; Path=/; HttpOnly' },
      })
    }
    if (path === '/api/rotate-a') {
      await delay(5)
      return new Response('{}', {
        status: 200,
        headers: { 'set-cookie': 'hermes_session_at=at-2; Path=/; HttpOnly' },
      })
    }
    if (path === '/api/rotate-b') {
      await delay(10)
      return new Response('{}', {
        status: 200,
        headers: { 'set-cookie': 'hermes_session_rt=rt-2; Path=/; HttpOnly' },
      })
    }
    return Response.json({ ok: true })
  })

  const session = createRemoteSession(cookieCreds, async (next) => {
    savedCookies = { ...next.cookies }
  })
  // (a) Concurrent same-epoch rotations must both merge into saved cookies.
  await Promise.all([session.authenticatedFetch('/api/rotate-a'), session.authenticatedFetch('/api/rotate-b')])
  assert.equal(savedCookies.hermes_session_at, 'at-2')
  assert.equal(savedCookies.hermes_session_rt, 'rt-2')

  // (b) A 401 on a non-GET mutation (POST /api/tasks) must never auto-replay.
  const postRes = await session.authenticatedFetch('/api/tasks', { method: 'POST', body: '{}' })
  assert.equal(postRes.status, 401)
  assert.equal(postTasksCalls, 1)
  assert.equal(authMeCalls, 0)
})

// ---------------------------------------------------------------------------
// E-7a: MeasuredSocket large chunked upload must not trip heartbeat timeout
// ---------------------------------------------------------------------------
test('E-7a: MeasuredSocket large chunked upload does not trip JsonRpcRequestChannel heartbeat timeout while draining', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  t.after(() => server.close())
  await new Promise<void>((done) => server.once('listening', done))

  server.on('connection', (sock) => {
    sock.on('message', (data) => {
      const frame = JSON.parse(data.toString())
      sock.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: frame.id,
          result: { attached: true, path: '/srv/pic.png', mime: 'image/png' },
        }),
      )
    })
  })

  const socket = new MeasuredSocket('ws://127.0.0.1:' + (server.address() as AddressInfo).port)
  await new Promise<void>((done) => socket.once('open', done))
  t.after(() => socket.terminate())

  const rawProtoSend = Object.getPrototypeOf(MeasuredSocket.prototype).send as (...a: unknown[]) => void
  let chunkWrites = 0
  t.mock.method(Object.getPrototypeOf(MeasuredSocket.prototype), 'send', function (this: unknown, ...args: unknown[]) {
    const cb = typeof args.at(-1) === 'function' ? (args.pop() as (err?: Error) => void) : undefined
    chunkWrites++
    return rawProtoSend.call(this, ...args, (err?: Error) => {
      setTimeout(() => cb?.(err), 12)
    })
  })

  let heartbeatFailures = 0
  const channel = new JsonRpcRequestChannel({
    heartbeatIntervalMs: 40,
    heartbeatDeadlineMs: 140,
    heartbeatLiveness: 'any-inbound',
    unrefTimers: true,
    onHeartbeatFailure: () => {
      heartbeatFailures++
    },
  })
  channel.attach({ send: (text) => socket.send(text) })
  socket.on('message', (data) => channel.handleFrame(data.toString()))
  t.after(() => channel.detach(Error('done')))
  channel.startHeartbeat()

  const payload = 'A'.repeat(1_200_000) + 'end-marker-7a'
  const off = countSend(payload, () => {})
  t.after(off)

  const res = await channel.request<{ attached: boolean }>('image.attach_bytes', {
    session_id: 's1',
    filename: 'big.png',
    content_base64: payload,
  })

  t.diagnostic(`E-7a AFTER: heartbeatFailures=${heartbeatFailures}, chunkWrites=${chunkWrites}`)
  assert.equal(res.attached, true)
  assert.ok(chunkWrites >= 10, `expected fragmented chunks >= 10, got ${chunkWrites}`)
  assert.equal(
    heartbeatFailures,
    0,
    `E-7a BEFORE metric: heartbeat failed ${heartbeatFailures} time(s) during active ${chunkWrites}-chunk upload`,
  )
})

// ---------------------------------------------------------------------------
// E-7b: JsonRpcRequestChannel interactive vs background priority lane & cap
// ---------------------------------------------------------------------------
test('E-7b: JsonRpcRequestChannel caps background RPC concurrency <= 3 and dispatches interactive RPC ahead of queued background reads', async (t) => {
  const sentOrder: { id: string; method: string }[] = []
  let activeBg = 0
  let peakBg = 0
  const pendingReplies = new Map<string, () => void>()

  const channel = new JsonRpcRequestChannel({ unrefTimers: true })
  channel.attach({
    send(text: string) {
      const frame = JSON.parse(text) as { id: string; method: string }
      sentOrder.push({ id: frame.id, method: frame.method })
      if (frame.method === 'session.transcript') {
        activeBg++
        peakBg = Math.max(peakBg, activeBg)
      }
      pendingReplies.set(frame.id, () => {
        if (frame.method === 'session.transcript') activeBg--
        channel.handleFrame(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { ok: true } }))
      })
    },
  })

  const bgPromises = Array.from({ length: 10 }, (_, i) =>
    channel.request('session.transcript', { session_id: 's-' + i }),
  )
  const interactivePromise = channel.request('prompt.submit', { session_id: 's-live', text: 'hello' })

  const promptIndex = sentOrder.findIndex((f) => f.method === 'prompt.submit')
  const bgSentBeforePrompt = sentOrder.filter((f, idx) => f.method === 'session.transcript' && idx < promptIndex).length

  while (pendingReplies.size) {
    const batch = [...pendingReplies.entries()]
    pendingReplies.clear()
    for (const [, reply] of batch) reply()
    await Promise.resolve()
  }
  await Promise.all([...bgPromises, interactivePromise])
  channel.detach(Error('done'))

  t.diagnostic(`E-7b AFTER: peakBg=${peakBg}, bgSentBeforePrompt=${bgSentBeforePrompt}, promptIndex=${promptIndex}`)
  assert.ok(
    peakBg <= 3,
    `E-7b BEFORE metric: background RPCs uncapped (peakBg=${peakBg}, bgSentBeforePrompt=${bgSentBeforePrompt}, promptIndex=${promptIndex})`,
  )
  assert.ok(
    promptIndex >= 0 && promptIndex <= 3,
    `E-7b BEFORE metric: interactive prompt.submit stuck behind ${bgSentBeforePrompt} background RPCs (promptIndex=${promptIndex})`,
  )
})

// ---------------------------------------------------------------------------
// E-7c: Files prefers HTTP staged upload for large remote images & clips
// ---------------------------------------------------------------------------
test('E-7c: Files stages large remote images and clips via HTTP stageFile instead of WS attach_bytes', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hq-perf-files-stage-')))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const imgPath = join(dir, 'large-photo.png')
  const pngBytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(400 * 1024, 0x42)])
  await writeFile(imgPath, pngBytes)

  const clipPath = join(dir, 'large-clip.mp4')
  await writeFile(clipPath, Buffer.alloc(400 * 1024, 0x33))

  const files = new Files(dir, true)
  const stagedNames: string[] = []
  let releases = 0
  files.stageFile = async ({ name, progress }) => {
    stagedNames.push(name)
    progress(100, 100)
    return {
      path: '/srv/.dispatch-attachments/u/' + name,
      release: () => {
        releases++
      },
    }
  }

  const rpcCalls: { method: string; hasBase64: boolean; path?: string }[] = []
  const client = {
    request: async (method: string, params: Record<string, unknown>) => {
      rpcCalls.push({
        method,
        hasBase64: typeof params.content_base64 === 'string' || typeof params.data_url === 'string',
        path: typeof params.path === 'string' ? params.path : undefined,
      })
      if (method === 'image.attach' || method === 'image.attach_bytes') {
        return { attached: true, path: '/srv/cache/large-photo.png', mime: 'image/png' }
      }
      if (method === 'media.attach' || method === 'media.attach_bytes') {
        return { attached: true, path: '/srv/cache/large-clip.mp4', mime: 'video/mp4' }
      }
      return { attached: true, uploaded: true, ref_text: '@file:x' }
    },
  } as unknown as GatewayClient

  const photo = await files.pick(imgPath)
  const clip = await files.pick(clipPath)
  const attached = await files.attach(client, 'sid-1', [photo, clip], 'msg-1', 'juno')

  t.diagnostic(`E-7c AFTER: stageFile=${JSON.stringify(stagedNames)}, wsBase64=${rpcCalls.some((c) => c.hasBase64)}, releases=${releases}`)
  assert.equal(attached.images.length, 2)
  assert.deepEqual(
    stagedNames,
    ['large-photo.png', 'large-clip.mp4'],
    `E-7c BEFORE metric: stageFile called for [${stagedNames.join(', ')}] instead of both large image & clip; rpcCalls=${JSON.stringify(rpcCalls)}`,
  )
  assert.equal(rpcCalls.some((c) => c.hasBase64), false)
  assert.equal(releases, 2)
})

// ---------------------------------------------------------------------------
// E-28 (files.ts): Files bounds picks, stamps, groupDownloads & clears in forget()
// ---------------------------------------------------------------------------
test('E-28 (files.ts): Files bounds picks/stamps/groupDownloads under churn and clears them on forget()', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hq-perf-files-mem-')))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const files = new Files(dir, true)
  const sampleFile = join(dir, 'tiny.txt')
  await writeFile(sampleFile, 'hello')
  for (let i = 0; i < 700; i++) {
    await files.pick(sampleFile)
  }
  const sha = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
  const dlClient = {
    request: async (_m: string, p: { attachment_id: string }) => ({
      attachment_id: p.attachment_id,
      name: 'tiny.txt',
      size: 5,
      sha256: sha,
      data_base64: Buffer.from('hello').toString('base64'),
    }),
  } as unknown as GatewayClient
  for (let i = 0; i < 200; i++) {
    await files.getGroupFile(dlClient, { room_id: 'r1', event_id: 'e' + i, attachment_id: 'a' + i })
  }

  const internal = files as unknown as {
    picks: Map<string, unknown>
    stamps: Map<string, unknown>
    groupDownloads: Map<string, unknown>
  }
  const picksBefore = internal.picks.size
  const stampsBefore = internal.stamps.size
  const downloadsBefore = internal.groupDownloads.size

  t.diagnostic(`E-28 AFTER: picks=${picksBefore}, stamps=${stampsBefore}, groupDownloads=${downloadsBefore}, afterForget=0/0/0`)
  assert.ok(
    picksBefore <= 512 && stampsBefore <= 512 && downloadsBefore <= 128,
    `E-28 BEFORE metric: Files maps unbounded (picks=${picksBefore}, stamps=${stampsBefore}, groupDownloads=${downloadsBefore})`,
  )

  files.forget()
  assert.equal(internal.picks.size, 0)
  assert.equal(internal.stamps.size, 0)
  assert.equal(internal.groupDownloads.size, 0)
})

// ---------------------------------------------------------------------------
// E-11a: systemNetwork resolveSystemProxy singleflight + TTL cache + online flip
// ---------------------------------------------------------------------------
test('E-11a: resolveSystemProxy coalesces & caches per origin+path, strips query/hash, and clears on online flip/reset', async (t) => {
  const savedFetch = globalThis.fetch
  let resolveProxyCalls = 0
  const seenProxyUrls: string[] = []
  let onlineState = true

  globalThis.fetch = (async () => Response.json({ ok: true })) as typeof fetch
  t.after(() => {
    resetSystemNetwork()
    globalThis.fetch = savedFetch
  })

  installSystemNetwork({
    app: { isReady: () => true },
    session: {
      resolveProxy: async (url) => {
        resolveProxyCalls++
        seenProxyUrls.push(url)
        await delay(10)
        return 'DIRECT'
      },
      fetch: (async () => Response.json({ ok: true })) as typeof fetch,
    },
    net: Object.defineProperty({ request: () => { throw Error('unused') } }, 'online', {
      get: () => onlineState,
      enumerable: true,
    }),
  })

  await Promise.all(
    Array.from({ length: 10 }, (_, i) => fetch(`https://gw.example.invalid/api/ping?token=sec${i}#h${i}`)),
  )
  for (let i = 0; i < 10; i++) {
    await fetch(`https://gw.example.invalid/api/ping?token=seq${i}`)
  }

  assert.equal(
    resolveProxyCalls,
    1,
    `E-11a BEFORE metric: resolveProxy called ${resolveProxyCalls}x for 20 requests to same origin+path`,
  )
  assert.deepEqual(seenProxyUrls, ['https://gw.example.invalid/api/ping'])

  onlineState = false
  await resolveSystemProxy('https://gw.example.invalid/api/ping?a=1')
  // Loopback hosts short-circuit directly without invoking session.resolveProxy.
  assert.equal(await resolveSystemProxy('https://127.0.0.1:8080/api/ping'), 'DIRECT')
  assert.equal(await resolveSystemProxy('wss://localhost:8080/api/ws'), 'DIRECT')
  assert.equal(await resolveSystemProxy('https://[::1]:8080/api/ping'), 'DIRECT')
  t.diagnostic(`E-11a AFTER: resolveProxyCalls=${resolveProxyCalls - 1} (for 20 requests), afterOnlineFlip=${resolveProxyCalls}`)
  assert.equal(resolveProxyCalls, 2, 'E-11a expected cache invalidation on net.online flip and loopback bypass')
})

// ---------------------------------------------------------------------------
// E-11b: networkProxy resolveProxyRule caching + systemNetwork netRequestManual backpressure
// ---------------------------------------------------------------------------
test('E-11b: networkProxy resolveProxyRule singleflights/caches and netRequestManual pauses/resumes on backpressure', async (t) => {
  const savedFetch = globalThis.fetch
  let pauseCalls = 0
  let resumeCalls = 0

  globalThis.fetch = (async () => Response.json({ ok: true })) as typeof fetch
  t.after(() => {
    resetSystemNetwork()
    setNetworkProxy(null)
    globalThis.fetch = savedFetch
  })

  const powerEvents = new EventEmitter()
  installSystemNetwork({
    app: { isReady: () => true },
    session: {
      resolveProxy: async () => 'PROXY 127.0.0.1:8888',
      fetch: (async () => Response.json({ ok: true })) as typeof fetch,
    },
    powerMonitor: {
      on: (event, listener) => powerEvents.on(event, listener),
      off: (event, listener) => powerEvents.off(event, listener),
    },
    net: {
      request() {
        const req = new EventEmitter() as EventEmitter & {
          setHeader: () => void
          write: () => void
          end: () => void
          abort: () => void
        }
        req.setHeader = () => {}
        req.write = () => {}
        req.abort = () => {}
        req.end = () => {
          queueMicrotask(() => {
            const res = new EventEmitter() as EventEmitter & {
              statusCode: number
              headers: Record<string, string | string[]>
              pause: () => void
              resume: () => void
            }
            res.statusCode = 200
            res.headers = { 'content-type': 'application/octet-stream' }
            let isPaused = false
            let chunkIndex = 0
            const pumpChunks = () => {
              while (!isPaused && chunkIndex < 8) {
                res.emit('data', Buffer.alloc(16384, chunkIndex++))
              }
              if (!isPaused && chunkIndex >= 8) {
                res.emit('end')
              }
            }
            res.pause = () => {
              pauseCalls++
              isPaused = true
            }
            res.resume = () => {
              resumeCalls++
              isPaused = false
              queueMicrotask(pumpChunks)
            }
            req.emit('response', res)
            pumpChunks()
          })
        }
        return req
      },
    },
  })

  let hookCalls = 0
  setNetworkProxy({
    resolve: async (url) => {
      hookCalls++
      assert.equal(url.includes('?') || url.includes('#'), false)
      await delay(10)
      return 'PROXY 127.0.0.1:9999'
    },
    openTls: async () => {
      throw Error('unused')
    },
  })
  const rules = await Promise.all(
    Array.from({ length: 6 }, (_, i) => resolveProxyRule(`wss://ws.example.invalid/api/ws?ticket=t${i}#f`)),
  )
  assert.ok(rules.every((r) => r === 'PROXY 127.0.0.1:9999'))
  const hooksBeforeResume = hookCalls
  powerEvents.emit('resume')
  assert.equal(await resolveProxyRule('wss://ws.example.invalid/api/ws?ticket=after-wake'), 'PROXY 127.0.0.1:9999')
  const hooksAfterResume = hookCalls

  const proxiedRes = await fetch('https://proxied.example.invalid/api/stream', { redirect: 'manual' })
  await delay(10)
  const reader = proxiedRes.body!.getReader()
  while (!(await reader.read()).done) {
    /* drain */
  }

  t.diagnostic(`E-11b AFTER: hookCalls=${hooksBeforeResume}, afterResume=${hooksAfterResume}, pauseCalls=${pauseCalls}, resumeCalls=${resumeCalls}`)
  assert.equal(
    hooksBeforeResume,
    1,
    `E-11b BEFORE metric: resolveProxyRule called hook ${hooksBeforeResume}x, netRequestManual pauseCalls=${pauseCalls}, resumeCalls=${resumeCalls}`,
  )
  assert.equal(hooksAfterResume, 2, 'E-11b expected powerMonitor resume to clear resolveProxyRule cache')
  assert.ok(pauseCalls > 0 && resumeCalls > 0, `E-11b BEFORE metric: netRequestManual backpressure missing (pause=${pauseCalls}, resume=${resumeCalls})`)
})

// ---------------------------------------------------------------------------
// E-17a: localCommand() short-TTL caching avoids repeated sync FS scans
// ---------------------------------------------------------------------------
test('E-17a: localCommand() caches FS executable scan across repeated calls with identical env', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hq-perf-localcmd-')))
  const savedEnv = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    HQ_BOT_HERMES: process.env.HQ_BOT_HERMES,
    HERMES_HOME: process.env.HERMES_HOME,
  }
  t.after(async () => {
    resetHydratedMacLoginEnv()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await rm(dir, { recursive: true, force: true })
  })

  const binDir = join(dir, '.local/bin')
  await mkdir(binDir, { recursive: true })
  const fakeCli = join(binDir, 'hermes')
  await writeFile(fakeCli, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

  delete process.env.HQ_BOT_HERMES
  delete process.env.HERMES_HOME
  process.env.HOME = dir
  process.env.PATH = `${binDir}:/usr/bin:/bin`
  resetHydratedMacLoginEnv()

  let accessSyncCalls = 0
  const origAccess = fs.accessSync
  const mockAccess = t.mock.method(fs, 'accessSync', (...args: Parameters<typeof fs.accessSync>) => {
    accessSyncCalls++
    return origAccess(...args)
  })
  syncBuiltinESMExports()
  try {
    const first = localCommand()
    assert.equal(first.bin, fakeCli)
    const afterFirst = accessSyncCalls
    for (let i = 0; i < 20; i++) {
      assert.equal(localCommand().bin, fakeCli)
    }
    const extraCalls = accessSyncCalls - afterFirst
    t.diagnostic(`E-17a AFTER: extraAccessSyncCalls=${extraCalls} (across 20 repeated calls)`)
    assert.equal(
      extraCalls,
      0,
      `E-17a BEFORE metric: localCommand() ran ${extraCalls} extra accessSync calls across 20 repeated invocations`,
    )
  } finally {
    mockAccess.mock.restore()
    syncBuiltinESMExports()
  }
})

// ---------------------------------------------------------------------------
// E-17b: localTicket, agent.ts reads, and filteredSessions bound subprocess forks & singleflight
// ---------------------------------------------------------------------------
test('E-17b: localTicket caps concurrency <= 4, agent.ts reads and filteredSessions singleflight & cap <= 4, writes never coalesce', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hq-perf-localfork-')))
  const savedEnv = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    HQ_BOT_HERMES: process.env.HQ_BOT_HERMES,
    HERMES_HOME: process.env.HERMES_HOME,
  }
  t.after(async () => {
    resetHydratedMacLoginEnv()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await rm(dir, { recursive: true, force: true })
  })

  const home = join(dir, '.hermes')
  const binDir = join(dir, '.local/bin')
  await mkdir(binDir, { recursive: true })
  await writeFile(join(binDir, 'hermes'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await mkdir(join(home, 'hermes-agent/ui-tui/scripts'), { recursive: true })
  await writeFile(join(home, 'hermes-agent/ui-tui/scripts/gateway_bootstrap.py'), '# fixture\n')
  await mkdir(join(home, '.venv/bin'), { recursive: true })
  await writeFile(join(home, '.venv/bin/python3'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await writeFile(join(home, 'config.yaml'), 'agent:\n  max_turns: 4\n')

  delete process.env.HQ_BOT_HERMES
  process.env.HOME = dir
  process.env.HERMES_HOME = home
  process.env.PATH = `${binDir}:/usr/bin:/bin`
  resetHydratedMacLoginEnv()

  const owner = { origin: 'http://127.0.0.1:7654', profile_id: 'default', instance_id: 'inst-1' }
  const hello = JSON.stringify({
    type: 'hello',
    protocol: 1,
    endpoint: { api_origin: owner.origin, profile_id: owner.profile_id, instance_id: owner.instance_id },
  })

  let activeTickets = 0
  let peakTickets = 0
  let activePy = 0
  let peakPy = 0
  let totalTasksCalls = 0
  let totalFilteredCalls = 0
  let totalWriteCalls = 0

  const execImpl = (
    _bin: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    if (args.includes('tickets')) {
      activeTickets++
      peakTickets = Math.max(peakTickets, activeTickets)
      setTimeout(() => {
        activeTickets--
        cb(null, `${hello}\n${JSON.stringify({ id: 1, ok: true, ticket: 't-ok' })}\n`, '')
      }, 20)
      return { stdin: { once() {}, on() {}, end() {} } }
    }
    activePy++
    peakPy = Math.max(peakPy, activePy)
    const isFiltered = args.includes('archived') || args.includes('unread') || args.includes('pinned')
    const op = args.at(-1)
    if (isFiltered) totalFilteredCalls++
    else if (op === 'tasks') totalTasksCalls++
    else if (op === 'taskCreate') totalWriteCalls++
    setTimeout(() => {
      activePy--
      if (isFiltered) {
        cb(null, JSON.stringify({ sessions: [], readReceipts: [], scope: 'stored', next_cursor: null }), '')
      } else if (op === 'tasks') {
        cb(null, JSON.stringify({ ok: true, value: { rev: 1, tasks: [] } }), '')
      } else if (op === 'taskCreate') {
        cb(null, JSON.stringify({ ok: true, value: { id: 't-new', title: 'Write', status: 'open', rev: 2 } }), '')
      } else {
        cb(null, JSON.stringify({ ok: true, value: {} }), '')
      }
    }, 25)
    return { stdin: { once() {}, on() {}, end() {} } }
  }
  Object.defineProperty(execImpl, promisify.custom, {
    value: (bin: string, args: string[], opts: unknown) => {
      let childRef: unknown
      const p = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        childRef = execImpl(bin, args, opts, (err, stdout, stderr) => {
          if (err) reject(err)
          else resolve({ stdout, stderr })
        })
      })
      ;(p as unknown as { child: unknown }).child = childRef
      return p
    },
  })
  const origExecFile = childProcess.execFile
  ;(childProcess as unknown as Record<string, unknown>).execFile = execImpl
  syncBuiltinESMExports()
  try {
    await Promise.all(Array.from({ length: 10 }, () => localTicket('default', owner, 'native-http')))

    const profiles = new Profiles(() => {
      throw Error('unused')
    })
    profiles.rows.set('default', { name: 'default', path: home })
    const ops = agentOperations(profiles)

    await Promise.all([
      ...Array.from({ length: 5 }, () => ops.tasks({ profile: 'default' })),
      ...Array.from({ length: 5 }, () => filteredSessions(profiles, { profile: 'default', scope: 'archived' })),
      ...Array.from({ length: 6 }, (_, i) => ops.agentUsage({ profile: 'default', days: i + 1 })),
    ])

    await Promise.all([
      ops.taskCreate({ profile: 'default', fields: { title: 'One' } }),
      ops.taskCreate({ profile: 'default', fields: { title: 'Two' } }),
    ])

    t.diagnostic(`E-17b AFTER: peakTickets=${peakTickets}, totalTasksCalls=${totalTasksCalls}, totalFilteredCalls=${totalFilteredCalls}, peakPy=${peakPy}, totalWriteCalls=${totalWriteCalls}`)
    assert.ok(
      peakTickets <= 4 && totalTasksCalls === 1 && totalFilteredCalls === 1 && peakPy <= 4,
      `E-17b BEFORE metric: peakTickets=${peakTickets}, totalTasksCalls=${totalTasksCalls}, totalFilteredCalls=${totalFilteredCalls}, peakPy=${peakPy}`,
    )
    assert.equal(totalWriteCalls, 2)
  } finally {
    ;(childProcess as unknown as Record<string, unknown>).execFile = origExecFile
    syncBuiltinESMExports()
  }
})
