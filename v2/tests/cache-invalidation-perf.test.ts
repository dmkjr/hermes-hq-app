import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Files } from '../electron/files'
import { Hermes } from '../electron/gateway'
import { DirectoryReader } from '../electron/gatewayDirectory'
import { collect } from '../src/sessionReads'
import type { DesktopEvent } from '../src/shared/types'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'
import { JsonRpcGatewayError } from '../vendor/hermes/json-rpc-channel'
import { deferred } from './support/perf-fixture'

type Params = Record<string, unknown>

const profiles24 = [
  'default', 'jasper', 'atlas', 'otto', 'herald', 'ivy', 'wren', 'juno',
  'scout', 'tulip', 'orbit', 'cove', 'sage', 'toast', 'frank', 'milo',
  'nova', 'bram', 'pip', 'luma', 'reed', 'cleo', 'finn', 'tess',
]

class StubClient extends EventEmitter {
  closed = false
  calls: { method: string; params: Params }[] = []
  constructor(
    readonly profile: string,
    private handler: (profile: string, method: string, params: Params) => unknown | Promise<unknown>,
  ) {
    super()
  }
  start() {}
  drain() {}
  holdAttach() {}
  settleAttach() {}
  kill() {
    this.closed = true
  }
  async request(method: string, params: Params = {}) {
    this.calls.push({ method, params })
    return this.handler(this.profile, method, params)
  }
}

function createService(
  t: TestContext,
  handler: (profile: string, method: string, params: Params) => unknown | Promise<unknown>,
  names = ['default', 'jasper', 'atlas', 'otto'],
) {
  const clients: StubClient[] = []
  const byProfile = new Map<string, StubClient>()
  const events: DesktopEvent[] = []
  const service = new Hermes(
    new Files(tmpdir()),
    (event) => events.push(event),
    (profile = 'default') => {
      const stub = new StubClient(profile, handler)
      clients.push(stub)
      byProfile.set(profile, stub)
      return stub as unknown as GatewayClient
    },
  )
  t.after(() => service.close())
  for (const name of names) {
    service.profiles.rows.set(name, { name, path: '/profiles/' + name })
  }
  const count = (method: string, profile?: string) =>
    clients
      .filter((c) => !profile || c.profile === profile)
      .flatMap((c) => c.calls)
      .filter((call) => call.method === method).length
  const latestClient = (profile: string) => byProfile.get(profile)!
  return { service, clients, events, count, latestClient }
}

function snapshot(profile: string, sid: string, revision = 1, generation = 1, archived = false) {
  return {
    session_id: sid,
    stored_session_id: sid,
    subscription_id: 'sub-' + sid,
    authority_epoch: 1,
    replay_epoch: 'epoch',
    last_sequence: 0,
    revision,
    execution_generation: generation,
    running: false,
    message_count: 1,
    prompts: [],
    pending: [],
    info: { profile_name: profile, source: 'gui', title: sid === profile + '-main' ? 'Bot Chat' : 'Side chat', archived },
  }
}

function installRaf(t: TestContext) {
  let id = 0
  const pending = new Map<number, FrameRequestCallback>()
  const origReq = globalThis.requestAnimationFrame
  const origCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = (cb) => {
    pending.set(++id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (handle) => {
    pending.delete(handle)
  }
  t.after(() => {
    globalThis.requestAnimationFrame = origReq
    globalThis.cancelAnimationFrame = origCancel
  })
  return () => {
    const callbacks = [...pending.values()]
    pending.clear()
    for (const cb of callbacks) cb(0)
    return callbacks.length
  }
}

test('sidebar discovery opt-out falls back once per legacy connection and leaves full trees alone', async t => {
  const params = { preview_limit: 1, include_discovered: false }
  let legacy = true
  const { service, latestClient } = createService(t, (profile, method, args) => {
    assert.equal(method, 'projects.tree')
    if (profile === 'otto') throw new JsonRpcGatewayError('busy', { code: -32603 })
    if (profile === 'jasper' && legacy && 'include_discovered' in args)
      throw new JsonRpcGatewayError('invalid_params', { code: 4000 })
    return { projects: [{ id: 'book' }] }
  })
  const read = (profile: string) => service.rpc(profile, 'projects.tree', params)
  const requests = (profile: string) => latestClient(profile).calls.map(c => c.params)
  await Promise.all([read('jasper'), read('jasper')])
  // Immediate follow-up hits short-TTL project-sessions ReadCache with zero extra RPCs.
  await read('jasper')
  assert.deepEqual(requests('jasper'), [params, { preview_limit: 1 }])
  // After invalidation, legacy fallback still remembers the rejected param for this connection.
  latestClient('jasper').emit('event', { type: 'sessions.changed', session_id: 's1', payload: {} })
  await read('jasper')
  assert.deepEqual(requests('jasper'), [params, { preview_limit: 1 }, { preview_limit: 1 }])
  await read('atlas')
  await service.rpc('atlas', 'projects.tree', {})
  assert.deepEqual(requests('atlas'), [params, {}])
  await assert.rejects(read('otto'), /busy/)
  assert.deepEqual(requests('otto'), [params])
  legacy = false
  latestClient('jasper').emit('event', { type: 'gateway.reconnecting', payload: {} })
  latestClient('jasper').emit('event', { type: 'gateway.ready', payload: {} })
  await read('jasper')
  assert.deepEqual(requests('jasper').at(-1), params)
})

test('main-process singleflight coalesces concurrent sessions, projects, preview and directory reads', async (t) => {
  const gate = deferred()
  const { service, count } = createService(t, async (profile, method, params) => {
    await gate.promise
    if (method === 'session.list') {
      if (params.title) return { sessions: [{ id: profile + '-main', title: 'Bot Chat', message_count: 1 }] }
      if (params.scope === 'live') return { sessions: [{ id: profile + '-live', title: 'Live' }] }
      return { sessions: [{ id: profile + '-side', title: 'Side' }] }
    }
    if (method === 'session.transcript') {
      return { session_id: profile + '-main', rows: [{ row_id: 1, role: 'assistant', text: 'Ready', timestamp: 10 }] }
    }
    if (method === 'projects.list') return { projects: [{ id: 'book', name: 'Book', slug: 'book', created_at: 1 }] }
    if (method === 'projects.tree') return { projects: [{ id: 'book', sessionIds: [profile + '-side'] }] }
    if (method === 'profiles.describe') return { name: params.name, model: { default: 'studio' } }
    if (method === 'inbox.list') return { unread_count: 0, items: [] }
    throw new Error('Unexpected ' + method)
  })

  const batch = Promise.all([
    ...Array.from({ length: 10 }, () => service.sessions({ profile: 'jasper' })),
    ...Array.from({ length: 10 }, () => service.sessions({ profile: 'jasper', scope: 'live' })),
    ...Array.from({ length: 10 }, () => service.rpc('jasper', 'projects.list', {})),
    ...Array.from({ length: 10 }, () => service.rpc('jasper', 'projects.tree', {})),
    ...Array.from({ length: 10 }, () => service.preview('jasper')),
    ...Array.from({ length: 10 }, () => service.rpc('jasper', 'profiles.describe', { name: 'jasper' })),
    ...Array.from({ length: 10 }, () => service.rpc('jasper', 'inbox.list', { limit: 200 })),
  ])
  await delay(10)
  gate.resolve()
  const settled = await batch
  assert.equal(settled.length, 70)
  assert.equal(count('session.list', 'jasper'), 3, 'stored, live, and preview title lookup should each fire once')
  assert.equal(count('projects.list', 'jasper'), 1)
  assert.equal(count('projects.tree', 'jasper'), 1)
  assert.equal(count('session.transcript', 'jasper'), 1)
  assert.equal(count('profiles.describe', 'default'), 1)
  assert.equal(count('inbox.list', 'jasper'), 1)

  // DirectoryReader coalesces concurrent full reads across 24 profiles.
  const dirGate = deferred()
  let rosterCalls = 0
  const inboxCalls = new Map<string, number>()
  const reader = new DirectoryReader((profile) => {
    const stub = new StubClient(profile, async (p, method) => {
      await dirGate.promise
      if (method === 'profiles.list') {
        rosterCalls++
        return { profiles: profiles24.map((name) => ({ name, ui_meta: { 'hermes-bots': { title: name } } })) }
      }
      if (method === 'inbox.list') {
        inboxCalls.set(p, (inboxCalls.get(p) ?? 0) + 1)
        return { unread_count: 0, items: [] }
      }
      return {}
    })
    return stub as unknown as GatewayClient
  })
  t.after(() => reader.close())
  const reads = Promise.all(Array.from({ length: 5 }, () => reader.read()))
  await delay(10)
  dirGate.resolve()
  const results = await reads
  assert.equal(results.length, 5)
  assert.equal(rosterCalls, 1)
  for (const name of profiles24) {
    assert.equal(inboxCalls.get(name), 1, `expected 1 inbox.list for ${name}`)
  }
})

test('read caches invalidate strictly on events, reconnect, mutations, forgetProfile, rename and close while ignoring deltas', async (t) => {
  let version = 1
  let archived = false
  let revision = 1
  let generation = 1
  let title = 'Side chat'

  const { service, count, latestClient } = createService(t, (profile, method, params) => {
    const sid = String(params.session_id ?? profile + '-side')
    if (method === 'session.list') {
      if (params.title) {
        return { sessions: [{ id: profile + '-main', title: 'Bot Chat', message_count: version }] }
      }
      if (params.query === profile + '-side') {
        return archived ? { sessions: [] } : { sessions: [{ id: profile + '-side', title, source: 'gui', message_count: 1, running: false }] }
      }
      return {
        sessions: [
          {
            id: profile + '-side',
            title: `${title} v${version}`,
            source: 'gui',
            message_count: version,
            running: false,
          },
        ],
      }
    }
    if (method === 'session.transcript') {
      return {
        session_id: profile + '-main',
        rows: [{ row_id: version, role: 'assistant', text: `Reply v${version}`, timestamp: 100 + version }],
      }
    }
    if (method === 'projects.list') {
      return { projects: [{ id: 'proj-' + version, name: `Project v${version}`, slug: 'p', created_at: 1 }] }
    }
    if (method === 'profiles.describe') {
      return { name: profile, model: { default: 'studio', provider: 'fixture' }, version }
    }
    if (method === 'profiles.get_asset') {
      return { data: 'avatar-v' + version, mime: 'image/png' }
    }
    if (method === 'session.resume') return snapshot(profile, sid, revision, generation, archived)
    if (method === 'session.mutate') {
      if (params.operation === 'archive') archived = Boolean((params.payload as Params).archived)
      if (params.operation === 'rename') title = String((params.payload as Params).title)
      revision++
      return {
        operation: params.operation,
        session_id: sid,
        revision,
        execution_generation: generation,
        ...(params.operation === 'rename' ? { title } : {}),
      }
    }
    if (method === 'session.create') return snapshot(profile, 'jasper-created', 1, 1, false)
    if (method === 'prompt.submit') return { status: 'started', ref: { session_id: sid }, admission_id: params.input_id }
    throw new Error('Unexpected ' + method)
  })

  const warmBoth = async () => {
    await service.sessions({ profile: 'jasper' })
    await service.rpc('jasper', 'projects.list', {})
    await service.preview('jasper')
    await service.sessions({ profile: 'atlas' })
    await service.rpc('atlas', 'projects.list', {})
    await service.rpc('atlas', 'profiles.get_asset', { name: 'atlas', asset: 'avatar' })
    await service.preview('atlas')
  }
  await warmBoth()
  const jasperSessionsBefore = count('session.list', 'jasper')
  const jasperProjectsBefore = count('projects.list', 'jasper')
  const jasperTranscriptBefore = count('session.transcript', 'jasper')
  const atlasAssetBefore = count('profiles.get_asset', 'default')
  assert.equal(atlasAssetBefore, 1)

  // Unrelated message.delta must NOT wipe previewCache.
  latestClient('jasper').emit('event', {
    type: 'message.delta',
    session_id: 'jasper-main',
    payload: { text: 'streaming' },
  })
  const previewWhileStreaming = await service.preview('jasper')
  assert.equal(previewWhileStreaming.preview, 'Reply v1')
  assert.equal(count('session.transcript', 'jasper'), jasperTranscriptBefore)
  // atlas cached profile asset stays untouched (other reads are singleflight-only).
  await service.rpc('atlas', 'profiles.get_asset', { name: 'atlas', asset: 'avatar' })
  assert.equal(count('profiles.get_asset', 'default'), atlasAssetBefore)

  // sessions.changed invalidates jasper sessions + preview.
  version = 2
  latestClient('jasper').emit('event', { type: 'sessions.changed', session_id: 'jasper-side', payload: {} })
  const sessionsAfterChanged = await service.sessions({ profile: 'jasper' })
  assert.match(String(sessionsAfterChanged.sessions[0].title), /v2$/)
  assert.ok(count('session.list', 'jasper') > jasperSessionsBefore)
  assert.equal((await service.preview('jasper')).preview, 'Reply v2')
  await service.rpc('atlas', 'profiles.get_asset', { name: 'atlas', asset: 'avatar' })
  assert.equal(count('profiles.get_asset', 'default'), atlasAssetBefore)

  // session.replay_gap invalidates jasper caches.
  version = 3
  latestClient('jasper').emit('event', { type: 'session.replay_gap', session_id: 'jasper-side', payload: {} })
  assert.equal((await service.preview('jasper')).preview, 'Reply v3')

  // projects.changed invalidates jasper projects.list.
  latestClient('jasper').emit('event', { type: 'projects.changed', payload: {} })
  const projectsAfterChanged = (await service.rpc('jasper', 'projects.list', {})) as { projects: { id: string }[] }
  assert.equal(projectsAfterChanged.projects[0].id, 'proj-3')
  assert.ok(count('projects.list', 'jasper') > jasperProjectsBefore)

  // Reconnect invalidates jasper caches.
  version = 4
  latestClient('jasper').emit('event', { type: 'gateway.reconnecting', payload: {} })
  latestClient('jasper').emit('event', { type: 'gateway.ready', payload: { session_authority: true } })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /v4$/)
  assert.equal(
    ((await service.rpc('jasper', 'projects.list', {})) as { projects: { id: string }[] }).projects[0].id,
    'proj-4',
  )
  assert.equal((await service.preview('jasper')).preview, 'Reply v4')

  // Mutations invalidate jasper caches (rename, pin, unread, archive, restore, send, delete).
  version = 5
  await service.rename({
    profile: 'jasper',
    sid: 'jasper-side',
    title: 'Renamed brief',
    listed: { title, source: 'gui', count: 1 },
  })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /Renamed brief v5$/)

  version = 6
  await service.sessionAction({
    profile: 'jasper',
    sid: 'jasper-side',
    action: 'pin',
    listed: { title, source: 'gui', count: 1 },
  })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /v6$/)

  version = 7
  await service.sessionAction({
    profile: 'jasper',
    sid: 'jasper-side',
    action: 'unread',
    listed: { title, source: 'gui', count: 1 },
  })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /v7$/)

  version = 8
  await service.sessionAction({
    profile: 'jasper',
    sid: 'jasper-side',
    action: 'archive',
    listed: { title, source: 'gui', count: 1 },
  })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /v8$/)

  version = 9
  await service.sessionAction({ profile: 'jasper', sid: 'jasper-side', action: 'restore' })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /v9$/)

  version = 10
  await service.send({ id: 'send-1', profile: 'jasper', sid: 'jasper-side', text: 'Update', files: [] })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /v10$/)

  version = 11
  await service.sessionAction({
    profile: 'jasper',
    sid: 'jasper-side',
    action: 'delete',
    revision,
    generation,
    listed: { title, source: 'gui', count: 1 },
  })
  assert.match(String((await service.sessions({ profile: 'jasper' })).sessions[0].title), /v11$/)

  // Profile rename: forgetProfile(old, next) clears both old and new entries.
  version = 12
  service.forgetProfile('jasper', 'otto')
  assert.equal(
    ((await service.rpc('otto', 'projects.list', {})) as { projects: { id: string }[] }).projects[0].id,
    'proj-12',
  )

  // Gateway/account switch / logout via close() clears everything.
  version = 13
  service.close()
  assert.equal(
    ((await service.rpc('atlas', 'projects.list', {})) as { projects: { id: string }[] }).projects[0].id,
    'proj-13',
  )
  assert.deepEqual(
    await service.rpc('atlas', 'profiles.get_asset', { name: 'atlas', asset: 'avatar' }),
    { data: 'avatar-v13', mime: 'image/png' },
  )
  assert.equal(count('profiles.get_asset', 'default'), 2)
})

test('stale in-flight read completed after invalidation never poisons the cache', async (t) => {
  const held = deferred()
  let callNum = 0
  const { service, latestClient } = createService(t, async (_profile, method) => {
    if (method === 'projects.list') {
      const n = ++callNum
      if (n === 1) {
        await held.promise
        return { projects: [{ id: 'stale', name: 'STALE', slug: 's', created_at: 1 }] }
      }
      return { projects: [{ id: 'fresh', name: 'FRESH', slug: 'f', created_at: 2 }] }
    }
    return { sessions: [] }
  })

  const first = service.rpc('jasper', 'projects.list', {})
  await delay(10)
  latestClient('jasper').emit('event', { type: 'projects.changed', payload: {} })
  held.resolve()
  await first

  const second = (await service.rpc('jasper', 'projects.list', {})) as { projects: { id: string }[] }
  assert.equal(second.projects[0].id, 'fresh', 'stale pre-invalidation response must never populate cache')
})

test('24-profile collect streams 22 healthy profiles around 1 failing and 1 stalled profile with concurrency capped at 6', async (t) => {
  const flush = installRaf(t)
  const stalled = deferred<string>()
  let active = 0
  let peak = 0
  const partials: { count: number; failures: string[]; done: boolean }[] = []

  const controller = new AbortController()
  const work = collect(
    profiles24,
    async (profile) => {
      peak = Math.max(peak, ++active)
      try {
        if (profile === 'wren') throw new Error('offline')
        if (profile === 'juno') return await stalled.promise
        await delay(5)
        return `ok:${profile}`
      } finally {
        active--
      }
    },
    controller.signal,
    (batch, done) => {
      partials.push({ count: batch.results.size, failures: [...batch.failures], done })
    },
  )

  const startedAt = Date.now()
  while (Date.now() - startedAt < 500) {
    await delay(10)
    flush()
    if (partials.at(-1)?.count === 22) break
  }
  const latest = partials.at(-1)
  assert.ok(latest, 'expected progressive partial updates before stalled profile finishes')
  assert.equal(latest.count, 22, 'all 22 healthy profiles must stream before stalled juno resolves')
  assert.deepEqual(latest.failures, ['wren'])
  assert.equal(latest.done, false)
  assert.ok(peak <= 6, `expected collect concurrency <= 6, got ${peak}`)
  assert.ok(peak > 1, `expected parallel collect workers, got ${peak}`)

  // Aborting prevents any post-abort publication when the stalled profile resolves.
  const countBeforeAbort = partials.length
  controller.abort()
  stalled.resolve('late-juno')
  await work
  flush()
  assert.equal(partials.length, countBeforeAbort)
})
