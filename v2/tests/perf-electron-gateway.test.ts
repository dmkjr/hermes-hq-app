import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ComposerReferences } from '../electron/composerReferences'
import { ConnectionCards } from '../electron/connectionCards'
import { Files } from '../electron/files'
import { Folders } from '../electron/folders'
import { FoundFolders } from '../electron/foundFolders'
import { Hermes } from '../electron/gateway'
import { remoteProfileTarget } from '../electron/gatewayReachability'
import * as gatewayReachability from '../electron/gatewayReachability'
import { hermesJobs } from '../electron/jobAttention'
import { WaitingReader } from '../electron/liveChats'
import { ReadCache } from '../electron/readCache'
import { ReplyGate } from '../electron/replyGate'
import { scopedHistory } from '../electron/scopedHistory'
import { ThreadSeeds } from '../electron/threadSessions'
import type { DesktopEvent } from '../src/shared/types'
import { promptReview } from '../src/shared/questions'
import type { CanonicalListResult, CanonicalProfileRow } from '../vendor/hermes/gateway-contract.generated'
import { DashboardSessions } from '../vendor/hermes/node/dashboard-sessions'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'
import { deferred } from './support/perf-fixture'

type Params = Record<string, unknown>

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

function makeHermes(
  t: TestContext,
  handler: (profile: string, method: string, params: Params) => unknown | Promise<unknown>,
  options: {
    profiles?: string[]
    remote?: (route: string, init?: RequestInit) => Promise<Response>
  } = {},
) {
  const names = options.profiles ?? ['default', 'jasper', 'atlas', 'otto']
  const clients: StubClient[] = []
  const byProfile = new Map<string, StubClient>()
  const events: DesktopEvent[] = []
  const service = new Hermes(
    new Files(tmpdir()),
    (ev) => events.push(ev),
    (profile = 'default') => {
      const stub = new StubClient(profile, handler)
      clients.push(stub)
      byProfile.set(profile, stub)
      return stub as unknown as GatewayClient
    },
    undefined,
    options.remote,
  )
  t.after(() => service.close())
  for (const name of names) {
    service.profiles.rows.set(name, { name, path: '/profiles/' + name })
  }
  const count = (method: string, profile?: string) =>
    clients
      .filter((c) => !profile || c.profile === profile)
      .flatMap((c) => c.calls)
      .filter((c) => c.method === method).length
  const latest = (profile: string) => byProfile.get(profile)!
  return { service, clients, events, count, latest }
}

function idleSnapshot(profile: string, sid: string, extra: Params = {}) {
  return {
    session_id: sid,
    stored_session_id: sid,
    subscription_id: 'sub-' + sid,
    authority_epoch: 1,
    replay_epoch: 'epoch-1',
    last_sequence: 1,
    revision: 1,
    execution_generation: 1,
    running: false,
    message_count: 2,
    prompts: [],
    pending: [],
    info: { profile_name: profile, source: 'gui', title: 'Side chat', archived: false },
    ...extra,
  }
}

test('E-1a: visibleSessions bounds transcript pages (<=3), coalesces singleflight, caches LRU across every unread chat, and preserves unverified unread dots', async (t) => {
  const pagesPerSid = new Map<string, number>()
  const gate = deferred()
  const { service, count, latest } = makeHermes(t, async (_profile, method, params) => {
    assert.equal(method, 'session.transcript')
    const sid = String(params.session_id)
    const idx = params.cursor ? Number(params.cursor) : 0
    pagesPerSid.set(sid, (pagesPerSid.get(sid) ?? 0) + 1)
    if (idx === 0) await gate.promise
    if (sid === 'quiet-1') {
      return {
        session_id: sid,
        rows: [
          { row_id: 1, role: 'user', timestamp: 10, text: 'Check garden' },
          { row_id: 2, role: 'assistant', timestamp: 20, text: 'All set' },
          { row_id: 3, role: 'assistant', timestamp: 40, text: '[SILENT]' },
        ],
        next_cursor: null,
        reset: false,
      }
    }
    // 15 pages of assistant/tool rows before any user message <= last_read_at
    if (idx < 14) {
      return {
        session_id: sid,
        rows: [{ row_id: 100 - idx, role: 'assistant', timestamp: 500 - idx, text: 'Working step ' + idx }],
        next_cursor: String(idx + 1),
        reset: false,
      }
    }
    return {
      session_id: sid,
      rows: [{ row_id: 1, role: 'user', timestamp: 10, text: 'Trigger' }],
      next_cursor: null,
      reset: false,
    }
  })

  const sessions = Array.from({ length: 25 }, (_, i) => ({
    id: `deep-${i}`,
    session_id: `deep-${i}`,
    title: `Brief ${i}`,
    source: 'gui',
    started_at: 10,
    last_active_at: 500,
    message_count: 30,
    running: false,
    unread: true,
    last_read_at: 20,
    preview: `Step ${i}`,
  })) as unknown as CanonicalListResult['sessions']

  const list: CanonicalListResult = { scope: 'stored', sessions, next_cursor: null }
  const p1 = service.visibleSessions('jasper', list, true)
  const p2 = service.visibleSessions('jasper', list, true)
  await delay(10)
  gate.resolve()
  const [r1, r2] = await Promise.all([p1, p2])

  const totalRpcBurst = count('session.transcript', 'jasper')
  const maxPagesAnySid = Math.max(0, ...pagesPerSid.values())
  assert.ok(maxPagesAnySid <= 3, `expected <=3 pages per session (no off-by-one), got ${maxPagesAnySid}`)
  // Every unread chat is checked once (main contract) and singleflighted across both concurrent calls (25 * 3 = 75, not 150 or 750).
  assert.ok(totalRpcBurst <= 75, `expected <=75 transcript RPCs across 2 concurrent calls, got ${totalRpcBurst}`)
  // Unverified/deep sessions must keep their unread dot conservatively.
  assert.equal(r1.sessions.length, 25)
  assert.equal(r2.sessions.length, 25)

  // Second sequential call on all 25 already-checked rows hits LRU cache (0 RPCs).
  const beforeSeq = count('session.transcript', 'jasper')
  const r3 = await service.visibleSessions('jasper', list, true)
  const seqDelta = count('session.transcript', 'jasper') - beforeSeq
  assert.equal(seqDelta, 0, `expected 0 RPCs on cached 2nd call, got ${seqDelta}`)
  assert.equal(r3.sessions.length, 25)

  // Invalidating on sessions.changed clears cache and verifies newly quiet rows cleanly.
  latest('jasper').emit('event', { type: 'sessions.changed', session_id: 'quiet-1', payload: {} })
  const quietList: CanonicalListResult = {
    scope: 'stored',
    sessions: [
      {
        id: 'quiet-1',
        session_id: 'quiet-1',
        title: 'Garden',
        source: 'gui',
        started_at: 10,
        last_active_at: 40,
        message_count: 3,
        running: false,
        unread: true,
        last_read_at: 20,
      } as never,
    ],
    next_cursor: null,
  }
  const afterQuiet = await service.visibleSessions('jasper', quietList, true)
  assert.equal(afterQuiet.sessions.length, 0, 'verified quiet chat should be cleared from unread list')
})

test('E-1b: scopedHistory bounds initial cursor=0 page walk to <=3 HTTP pages', async () => {
  let httpPages = 0
  const result = await scopedHistory(
    async (q) => {
      httpPages++
      const offset = Number(q.query?.offset ?? 0)
      return {
        offset,
        total: 800,
        sessions: Array.from({ length: 100 }, (_, i) => ({
          id: `s-${offset + i}`,
          profile: 'jasper',
          archived: false,
          unread: false,
          pinned: false,
          title: 'Older chat',
          source: 'gui',
        })),
      }
    },
    { profile: 'jasper', scope: 'unread' },
  )
  assert.ok(httpPages <= 3, `expected <=3 initial HTTP pages on cursor=0, got ${httpPages}`)
  assert.equal(result.next_cursor, String(httpPages * 100))
})

test('E-2: remote sessions with >=200 total rows stays on per-profile HTTP with 0 cold WS spawns and short-TTL reuse', async (t) => {
  const names = Array.from({ length: 12 }, (_, i) => `bot${i}`)
  const allRows = names.flatMap((profile) =>
    Array.from({ length: 20 }, (_, j) => ({
      id: `${profile}-s-${j}`,
      session_id: `${profile}-s-${j}`,
      profile,
      profile_name: profile,
      title: `Brief ${j}`,
      source: 'gui',
      message_count: 2,
      running: false,
    })),
  )
  let httpBatchCalls = 0
  let httpProfileCalls = 0
  const { service, clients } = makeHermes(
    t,
    () => {
      throw new Error('Cold WS must not be spawned when per-profile HTTP succeeds')
    },
    {
      profiles: names,
      remote: async (route) => {
        if (route.startsWith('/api/profiles/sessions')) {
          httpBatchCalls++
          return Response.json({ sessions: allRows.slice(0, 200), total: allRows.length, has_more: true })
        }
        if (route.startsWith('/api/sessions?')) {
          httpProfileCalls++
          const url = new URL(route, 'https://gw.example')
          const p = url.searchParams.get('profile')!
          const own = allRows.filter((r) => r.profile === p)
          // Include a foreign row to verify strict profile filtering on per-profile HTTP too.
          return Response.json({
            sessions: [...own, { id: 'foreign-leak', profile: 'stranger', title: 'Foreign', source: 'gui' }],
            total: own.length + 1,
            has_more: false,
          })
        }
        return new Response(null, { status: 404 })
      },
    },
  )

  const wave1 = await Promise.all(names.map((profile) => service.sessions({ profile })))
  assert.equal(clients.length, 0, `expected 0 cold WS spawns, got ${clients.length}`)
  assert.equal(httpBatchCalls, 1)
  assert.equal(httpProfileCalls, 12)
  for (let i = 0; i < names.length; i++) {
    assert.equal(wave1[i].sessions.length, 20)
    assert.ok(wave1[i].sessions.every((r) => r.id.startsWith(names[i] + '-')))
  }

  // Staggered 2nd wave within short TTL reuses HTTP cache with 0 extra calls and 0 WS spawns.
  await delay(5)
  const wave2 = await Promise.all(names.map((profile) => service.sessions({ profile })))
  assert.equal(clients.length, 0)
  assert.equal(httpProfileCalls, 12, `expected short-TTL reuse on wave2, got ${httpProfileCalls} calls`)
  assert.equal(wave2[0].sessions.length, 20)
})

test('E-2b: remoteProfileSessions refuses unscoped/foreign legacy /api/sessions replies for non-default profiles and revalidates with ETag/304', async (t) => {
  // 1. Legacy gateway returning 404 on /api/profiles/sessions and unscoped default rows on /api/sessions?profile=jasper
  const { service: legacyUnscoped, count: countUnscoped } = makeHermes(
    t,
    (profile, method) => {
      if (method === 'session.list')
        return { sessions: [{ id: `${profile}-ws-1`, title: 'WS chat', source: 'gui', message_count: 1, running: false }] }
      throw new Error('Unexpected ' + method)
    },
    {
      profiles: ['default', 'jasper'],
      remote: async (route) => {
        if (route.startsWith('/api/profiles/sessions')) return new Response(null, { status: 404 })
        if (route.startsWith('/api/sessions?')) {
          return Response.json({
            sessions: [{ id: 'def-bleed-1', title: 'Default chat', source: 'gui', message_count: 1 }],
            total: 1,
            has_more: false,
          })
        }
        return new Response(null, { status: 404 })
      },
    },
  )
  const jasperUnscoped = await legacyUnscoped.sessions({ profile: 'jasper' })
  assert.equal(countUnscoped('session.list', 'jasper'), 1, 'unscoped legacy /api/sessions must fall back to WS session.list')
  assert.deepEqual(jasperUnscoped.sessions.map((s) => s.id), ['jasper-ws-1'])
  // Default profile may still consume unscoped /api/sessions cleanly with 0 WS calls.
  const defaultUnscoped = await legacyUnscoped.sessions({ profile: 'default' })
  assert.equal(countUnscoped('session.list', 'default'), 0)
  assert.deepEqual(defaultUnscoped.sessions.map((s) => s.id), ['def-bleed-1'])

  // 2. Legacy gateway ignoring ?profile=jasper and returning rows tagged profile:'default'
  const { service: legacyForeign, count: countForeign } = makeHermes(
    t,
    (profile, method) => {
      if (method === 'session.list')
        return { sessions: [{ id: `${profile}-ws-2`, title: 'WS chat', source: 'gui', message_count: 1, running: false }] }
      throw new Error('Unexpected ' + method)
    },
    {
      profiles: ['default', 'jasper'],
      remote: async (route) => {
        if (route.startsWith('/api/profiles/sessions')) return new Response(null, { status: 404 })
        if (route.startsWith('/api/sessions?')) {
          return Response.json({
            sessions: [{ id: 'def-1', profile: 'default', title: 'Default chat', source: 'gui', message_count: 1 }],
            total: 1,
            has_more: false,
          })
        }
        return new Response(null, { status: 404 })
      },
    },
  )
  const jasperForeign = await legacyForeign.sessions({ profile: 'jasper' })
  assert.equal(countForeign('session.list', 'jasper'), 1, 'foreign-only /api/sessions must fall back to WS session.list')
  assert.deepEqual(jasperForeign.sessions.map((s) => s.id), ['jasper-ws-2'])

  // 3. ETag / 304 revalidation on /api/sessions?profile=jasper
  const seenIfNoneMatch: (string | null)[] = []
  const { service: revalService, clients: revalClients } = makeHermes(
    t,
    () => {
      throw new Error('WS must not be opened when ETag/304 succeeds')
    },
    {
      profiles: ['default', 'jasper'],
      remote: async (route, init) => {
        if (route.startsWith('/api/profiles/sessions')) return new Response(null, { status: 404 })
        if (route.startsWith('/api/sessions?')) {
          const inm = new Headers(init?.headers).get('if-none-match')
          seenIfNoneMatch.push(inm)
          if (inm === '"sess-v1"') return new Response(null, { status: 304 })
          return Response.json(
            {
              profile: 'jasper',
              sessions: [{ id: 'jasper-etag-1', profile: 'jasper', title: 'ETag chat', source: 'gui', message_count: 1 }],
              total: 1,
              has_more: false,
            },
            { headers: { etag: '"sess-v1"' } },
          )
        }
        return new Response(null, { status: 404 })
      },
    },
  )
  const first = await revalService.sessions({ profile: 'jasper' })
  assert.deepEqual(first.sessions.map((s) => s.id), ['jasper-etag-1'])
  revalService.readCache.invalidateDomain('sessions', 'jasper')
  const second = await revalService.sessions({ profile: 'jasper' })
  assert.deepEqual(second.sessions.map((s) => s.id), ['jasper-etag-1'])
  assert.deepEqual(seenIfNoneMatch, [null, '"sess-v1"'])
  assert.equal(revalClients.length, 0)
})

test('E-3: cache TTLs, projects-meta isolation from sessions.changed, scoped writeTitle, project() cache, provider.auth.changed, and projects:true refresh', async (t) => {
  let authVer = 1
  let title = 'Side chat'
  const { service, count, latest, events } = makeHermes(t, (profile, method, params) => {
    if (method === 'projects.list')
      return { projects: [{ id: 'book', name: 'Book', slug: 'book', created_at: 1, primary_path: '/studio/book' }] }
    if (method === 'projects.tree') return { projects: [{ id: 'book', sessionIds: [profile + '-s1'] }] }
    if (method === 'projects.project_sessions') return { project: { id: 'book', repos: [] } }
    if (method === 'model.options') return { providers: [{ slug: 'fixture', ver: authVer }] }
    if (method === 'provider.auth.status') return { providers: [{ provider: 'nous', status: 'healthy', ver: authVer }] }
    if (method === 'inbox.list') return { unread_count: 0, items: [] }
    if (method === 'session.list') {
      if (params.title) return { sessions: [{ id: profile + '-main', title: 'Bot Chat', message_count: 1 }] }
      return { sessions: [{ id: profile + '-side', title, source: 'gui', message_count: 1, running: false }] }
    }
    if (method === 'session.transcript')
      return { session_id: profile + '-main', rows: [{ row_id: 1, role: 'assistant', text: 'Ready', timestamp: 10 }] }
    if (method === 'session.resume')
      return idleSnapshot(profile, String(params.session_id), {
        message_count: 1,
        info: { profile_name: profile, source: 'gui', title },
      })
    if (method === 'session.mutate') {
      title = String((params.payload as Params).title)
      return { operation: 'rename', session_id: params.session_id, revision: 2, execution_generation: 1, title }
    }
    throw new Error('Unexpected ' + method)
  })

  // Sequential reads 5ms apart hit short-TTL ReadCache for hot RPCs, while inbox.list & picker_usage stay ttl=0.
  await service.rpc('jasper', 'projects.list', {})
  await service.rpc('jasper', 'projects.tree', { preview_limit: 1 })
  await service.rpc('jasper', 'projects.project_sessions', { project_id: 'book' })
  await service.rpc('jasper', 'model.options', { picker_usage: false })
  await service.rpc('jasper', 'model.options', { picker_usage: true })
  await service.rpc('jasper', 'provider.auth.status', {})
  await service.rpc('jasper', 'inbox.list', { limit: 50 })
  await service.sessions({ profile: 'jasper' })
  await service.preview('jasper')
  await delay(5)
  await service.rpc('jasper', 'projects.list', {})
  await service.rpc('jasper', 'projects.tree', { preview_limit: 1 })
  await service.rpc('jasper', 'projects.project_sessions', { project_id: 'book' })
  await service.rpc('jasper', 'model.options', { picker_usage: false })
  await service.rpc('jasper', 'model.options', { picker_usage: true })
  await service.rpc('jasper', 'provider.auth.status', {})
  await service.rpc('jasper', 'inbox.list', { limit: 50 })
  await service.sessions({ profile: 'jasper' })
  await service.preview('jasper')

  assert.equal(count('projects.list', 'jasper'), 1, 'projects.list should hit TTL cache')
  assert.equal(count('projects.tree', 'jasper'), 1, 'projects.tree should hit TTL cache')
  assert.equal(count('projects.project_sessions', 'jasper'), 1, 'projects.project_sessions should hit TTL cache')
  assert.equal(count('model.options', 'jasper'), 3, 'catalog model.options cached (1), picker_usage uncached (2)')
  assert.equal(count('provider.auth.status', 'jasper'), 1, 'provider.auth.status should hit TTL cache')
  assert.equal(count('inbox.list', 'jasper'), 2, 'inbox.list MUST stay ttl=0 for cross-device read receipts')

  // A chat started on another device shows the next time its list is read, even with no event from the gateway.
  title = 'Started elsewhere'
  assert.equal((await service.sessions({ profile: 'jasper' })).sessions[0].title, 'Started elsewhere')
  title = 'Side chat'

  // hermes.project() routes through ReadCache instead of raw client.request.
  await service.project('jasper', 'book')
  await service.project('jasper', 'book')
  assert.equal(count('projects.list', 'jasper'), 1, 'hermes.project() must reuse ReadCache projects.list')

  // sessions.changed invalidates sessions & project-sessions synchronously, NOT projects.list!
  latest('jasper').emit('event', { type: 'sessions.changed', session_id: 'jasper-side', payload: {} })
  await service.rpc('jasper', 'projects.list', {})
  assert.equal(count('projects.list', 'jasper'), 1, 'sessions.changed must NOT wipe projects.list')
  await service.rpc('jasper', 'projects.project_sessions', { project_id: 'book' })
  assert.equal(count('projects.project_sessions', 'jasper'), 2, 'sessions.changed must invalidate project_sessions immediately')

  // projects.changed invalidates projects.list AND emits { kind: 'refresh', profile, projects: true }.
  events.length = 0
  latest('jasper').emit('event', { type: 'projects.changed', payload: {} })
  await service.rpc('jasper', 'projects.list', {})
  assert.equal(count('projects.list', 'jasper'), 2, 'projects.changed must invalidate projects.list')
  assert.ok(
    events.some((ev) => ev.kind === 'refresh' && ev.profile === 'jasper' && ev.projects === true),
    'projects.changed must emit refresh event with projects: true',
  )

  // rename on jasper must NOT wipe atlas's sessions or projects.list caches.
  await service.preview('atlas')
  await service.rpc('atlas', 'projects.list', {})
  const atlasSessionsBefore = count('session.transcript', 'atlas')
  assert.ok(atlasSessionsBefore)
  const atlasProjectsBefore = count('projects.list', 'atlas')
  await service.rename({
    profile: 'jasper',
    sid: 'jasper-side',
    title: 'Updated brief',
    listed: { title: 'Side chat', source: 'gui', count: 1 },
  })
  await service.preview('atlas')
  await service.rpc('atlas', 'projects.list', {})
  assert.equal(count('session.transcript', 'atlas'), atlasSessionsBefore, 'writeTitle must NOT wipe atlas sessions')
  assert.equal(count('projects.list', 'atlas'), atlasProjectsBefore, 'writeTitle must NOT wipe atlas projects')

  // provider.auth.changed must immediately invalidate 'misc' (provider.auth.status & model.options).
  authVer = 2
  latest('jasper').emit('event', {
    type: 'provider.auth.changed',
    payload: { provider: 'nous', status: 'stale', checked_at: 2 },
  })
  const authAfter = (await service.rpc('jasper', 'provider.auth.status', {})) as { providers: { ver: number }[] }
  assert.equal(authAfter.providers[0].ver, 2, 'provider.auth.changed must invalidate provider.auth.status')
  const modelsAfter = (await service.rpc('jasper', 'model.options', { picker_usage: false })) as {
    providers: { ver: number }[]
  }
  assert.equal(modelsAfter.providers[0].ver, 2, 'provider.auth.changed must invalidate model.options')
})

test('E-3b: explicit refresh forwards refresh:true on model.options, strips refresh on projects.list/provider.auth.status/profiles.get_asset, and bypasses profiles.get_asset 300s cache', async (t) => {
  let modelRev = 1
  let projectRev = 1
  let authRev = 1
  let avatarRev = 1
  const { service, clients, latest } = makeHermes(t, (_profile, method, params) => {
    if (method === 'model.options') return { providers: [{ slug: 'fixture', rev: modelRev, refreshed: params.refresh === true }] }
    if (method === 'projects.list') return { projects: [{ id: `p-${projectRev}`, name: 'Book' }] }
    if (method === 'provider.auth.status') return { providers: [{ provider: 'nous', rev: authRev }] }
    if (method === 'profiles.get_asset') return { name: params.name, asset: params.asset, rev: avatarRev }
    throw new Error('Unexpected ' + method)
  })

  // 1. model.options({ picker_usage: false, refresh: true }) bypasses cache AND preserves refresh: true on the wire
  await service.rpc('jasper', 'model.options', { picker_usage: false })
  modelRev = 2
  const refreshedModel = (await service.rpc('jasper', 'model.options', {
    picker_usage: false,
    refresh: true,
  })) as { providers: { rev: number; refreshed: boolean }[] }
  assert.equal(refreshedModel.providers[0].rev, 2)
  assert.equal(refreshedModel.providers[0].refreshed, true, 'model.options must forward refresh: true to Hermes')
  const modelCalls = latest('jasper').calls.filter((c) => c.method === 'model.options')
  assert.deepEqual(modelCalls.at(-1)?.params, { picker_usage: false, refresh: true })

  // 2. projects.list({ refresh: true }) and provider.auth.status({ refresh: true }) bypass cache AND strip refresh
  await service.rpc('jasper', 'projects.list', {})
  await service.rpc('jasper', 'provider.auth.status', {})
  projectRev = 2
  authRev = 2
  const refreshedProjects = (await service.rpc('jasper', 'projects.list', { refresh: true })) as {
    projects: { id: string }[]
  }
  const refreshedAuth = (await service.rpc('jasper', 'provider.auth.status', { refresh: true })) as {
    providers: { rev: number }[]
  }
  assert.equal(refreshedProjects.projects[0].id, 'p-2')
  assert.equal(refreshedAuth.providers[0].rev, 2)
  assert.deepEqual(
    latest('jasper').calls.filter((c) => c.method === 'projects.list').at(-1)?.params,
    {},
    'projects.list must strip refresh before calling Hermes',
  )
  assert.deepEqual(
    latest('jasper').calls.filter((c) => c.method === 'provider.auth.status').at(-1)?.params,
    {},
    'provider.auth.status must strip refresh before calling Hermes',
  )

  // 3. profiles.get_asset({ refresh: true }) bypasses 300s cache, invalidates only that profile, and strips refresh
  const a1 = (await service.rpc('jasper', 'profiles.get_asset', { name: 'jasper', asset: 'avatar' })) as { rev: number }
  const atlas1 = (await service.rpc('atlas', 'profiles.get_asset', { name: 'atlas', asset: 'avatar' })) as { rev: number }
  assert.equal(a1.rev, 1)
  assert.equal(atlas1.rev, 1)
  avatarRev = 2
  const a2 = (await service.rpc('jasper', 'profiles.get_asset', {
    name: 'jasper',
    asset: 'avatar',
    refresh: true,
  })) as { rev: number }
  assert.equal(a2.rev, 2, 'profiles.get_asset({ refresh: true }) must bypass 300s cache')
  const atlas2 = (await service.rpc('atlas', 'profiles.get_asset', { name: 'atlas', asset: 'avatar' })) as { rev: number }
  assert.equal(atlas2.rev, 1, 'refreshing jasper avatar must NOT wipe atlas avatar cache')
  const assetCalls = clients.flatMap((c) => c.calls).filter((c) => c.method === 'profiles.get_asset')
  assert.deepEqual(
    assetCalls.map((c) => c.params),
    [
      { name: 'jasper', asset: 'avatar' },
      { name: 'atlas', asset: 'avatar' },
      { name: 'jasper', asset: 'avatar' },
    ],
    'profiles.get_asset must strip refresh on the wire',
  )
})

test('E-4: streaming deltas on sid-A do not bust historyToken for sid-B or previewCache for main chat', async (t) => {
  const transcriptGate = deferred()
  const previewGate = deferred()
  const { service, count, latest } = makeHermes(t, async (profile, method, params) => {
    if (method === 'session.list')
      return { sessions: [{ id: profile + '-main', title: 'Bot Chat', message_count: 1, last_active_at: 10 }] }
    if (method === 'session.resume') return idleSnapshot(profile, String(params.session_id))
    if (method === 'session.transcript') {
      if (params.session_id === 'sid-B') await transcriptGate.promise
      if (params.session_id === 'jasper-main') await previewGate.promise
      return {
        session_id: params.session_id,
        rows: [{ row_id: 1, role: 'assistant', text: 'Answer for ' + params.session_id, timestamp: 10 }],
      }
    }
    throw new Error('Unexpected ' + method)
  })

  // Open sid-B while sid-A streams deltas on the same profile.
  const openingB = service.open({ profile: 'jasper', sid: 'sid-B' })
  await delay(10)
  for (let i = 0; i < 5; i++) {
    latest('jasper').emit('event', { type: 'message.delta', session_id: 'sid-A', payload: { text: 'tok' + i } })
  }
  transcriptGate.resolve()
  const chatB = await openingB
  assert.ok(chatB.historyToken, 'streaming on sid-A must NOT strip historyToken from idle sid-B')

  // Reopen sid-B with its historyToken -> reuses history with 0 transcript calls.
  const callsBeforeReopen = count('session.transcript', 'jasper')
  const reopenedB = await service.open({ profile: 'jasper', sid: 'sid-B', historyToken: chatB.historyToken })
  assert.equal(reopenedB.reuseHistory, true)
  assert.equal(count('session.transcript', 'jasper'), callsBeforeReopen)

  // preview('jasper') populates previewCache even while sid-A streams deltas mid-flight.
  const previewing = service.preview('jasper')
  await delay(10)
  latest('jasper').emit('event', { type: 'thinking.delta', session_id: 'sid-A', payload: { text: 'hmm' } })
  previewGate.resolve()
  await previewing
  const callsBeforePreview2 = count('session.transcript', 'jasper')
  // Invalidate short ReadCache TTL by calling preview after sessions? No, test previewCache directly by advancing beyond ReadCache TTL via invalidate? Wait: ReadCache TTL also caches preview, so test via different stamp check: call preview after readCache.invalidateDomain would wipe previewCache? No, readCache.invalidateDomain('sessions') does NOT wipe previewCache!
  service.readCache.invalidateDomain('sessions', 'jasper')
  await service.preview('jasper')
  assert.equal(
    count('session.transcript', 'jasper'),
    callsBeforePreview2,
    'previewCache must be populated despite sid-A streaming',
  )

  // Invariant: an event on sid-B ITSELF during open still fences historyToken!
  const selfGate = deferred()
  const { service: s2, latest: latest2 } = makeHermes(t, async (profile, method, params) => {
    if (method === 'session.resume') return idleSnapshot(profile, String(params.session_id))
    if (method === 'session.transcript') {
      await selfGate.promise
      return { session_id: params.session_id, rows: [{ row_id: 1, role: 'user', text: 'Hi', timestamp: 10 }] }
    }
    throw new Error('Unexpected ' + method)
  })
  const openSelf = s2.open({ profile: 'jasper', sid: 'sid-B' })
  await delay(10)
  latest2('jasper').emit('event', { type: 'message.delta', session_id: 'sid-B', payload: { text: 'live' } })
  selfGate.resolve()
  const resSelf = await openSelf
  assert.equal(resSelf.historyToken, undefined, 'event on SAME (profile, sid) must still deny historyToken')
})

test('E-5: FoundFolders bounds concurrency (<=3), singleflights list(), backs off failing profiles, skips fan-out in check(), and clears on forget()', async (t) => {
  const profiles = Array.from({ length: 20 }, (_, i) => `bot${i}`)
  const tree = { projects: [{ id: 'auto:/studio/work', label: 'work', path: '/studio/work', isAuto: true }] }
  let active = 0
  let peak = 0
  let treeCalls = 0
  let configCalls = 0
  let brokenCalls = 0
  const folders = new FoundFolders({
    profiles: () => profiles,
    tree: async () => {
      treeCalls++
      await delay(5)
      return tree
    },
    config: async (profile) => {
      configCalls++
      active++
      peak = Math.max(peak, active)
      try {
        await delay(8)
        if (profile === 'bot19') {
          brokenCalls++
          throw new Error('offline')
        }
        return { terminal: { cwd: `/home/${profile}` } }
      } finally {
        active--
      }
    },
    mainFolder: async () => undefined,
  })

  // Two concurrent list() calls deduplicate via singleflight and cap learn() concurrency <= 3.
  const [a, b] = await Promise.all([folders.list('bot0'), folders.list('bot0')])
  assert.equal(a.length, 1)
  assert.equal(b.length, 1)
  assert.equal(treeCalls, 1, `expected singleflight treeCalls=1, got ${treeCalls}`)
  assert.ok(peak <= 3, `expected peak concurrency <=3, got ${peak}`)
  assert.equal(brokenCalls, 1)

  // Immediate sequential list() does not re-hammer the failing profile during backoff window.
  await folders.list('bot0')
  assert.equal(brokenCalls, 1, `expected failure backoff (brokenCalls=1), got ${brokenCalls}`)

  // check() verifies folder membership without triggering cross-profile config/mainFolder fan-out.
  const beforeCheckConfig = configCalls
  assert.equal(await folders.check('bot0', '/studio/work'), '/studio/work')
  assert.equal(configCalls, beforeCheckConfig)

  // forget() clears cached state so profiles are re-read after gateway reconnect/profile change.
  assert.equal(typeof (folders as { forget?: (p?: string) => void }).forget, 'function', 'FoundFolders must expose forget()')
  ;(folders as { forget: (p?: string) => void }).forget('bot19')
  await folders.list('bot0')
  assert.equal(brokenCalls, 2, 'forget(profile) must clear backoff/cache for that profile')

  // Hermes.mainChatFolder reads canonical_session.cwd without spawning a cold per-profile WS.
  const { service, clients } = makeHermes(t, () => {
    throw new Error('must not open cold WS when canonical_session.cwd is present')
  })
  service.profiles.rows.set('jasper', {
    name: 'jasper',
    path: '/profiles/jasper',
    canonical_session: { id: 'j-main', resolved_id: 'j-main', cwd: '/studio/jasper-home' } as never,
  })
  assert.equal(await service.mainChatFolder('jasper'), '/studio/jasper-home')
  assert.equal(clients.length, 0)
})

test('E-15: openOnce() fetches session.transcript once (no double-fetch when transcript is faster than resume)', async (t) => {
  let resumed = false
  let transcriptCalls = 0
  const { service } = makeHermes(t, async (profile, method, params) => {
    if (method === 'session.resume') {
      await delay(25)
      resumed = true
      return idleSnapshot(profile, String(params.session_id), { message_count: 1 })
    }
    if (method === 'session.transcript') {
      transcriptCalls++
      await delay(2)
      return {
        session_id: params.session_id,
        rows: [{ row_id: 1, role: 'user', text: resumed ? 'Authoritative' : 'Stale', timestamp: 10 }],
      }
    }
    throw new Error('Unexpected ' + method)
  })

  const chat = await service.open({ profile: 'jasper', sid: 'side-1' })
  assert.equal(transcriptCalls, 1, `expected 1 session.transcript call, got ${transcriptCalls}`)
  assert.equal(chat.rows[0].text, 'Authoritative', 'transcript must be read behind the replay fence')
  assert.ok(chat.historyToken)
})

test('E-15b: interactive opening main chat runs session.transcript in parallel with delayed resume, emits openingHistory, and skips redundant refetch when idle count matches', async (t) => {
  let releaseResume!: () => void
  const resumeGate = new Promise<void>((r) => {
    releaseResume = r
  })
  let transcriptCalls = 0
  const { service, events } = makeHermes(t, async (profile, method, params) => {
    if (method === 'session.list') {
      return { sessions: [{ id: 'jasper-main', title: 'Bot Chat', message_count: 2 }] }
    }
    if (method === 'session.resume') {
      await resumeGate
      return idleSnapshot(profile, String(params.session_id), { message_count: 2 })
    }
    if (method === 'session.transcript') {
      transcriptCalls++
      return {
        session_id: params.session_id,
        rows: [
          { row_id: 1, role: 'user', text: 'Hello', timestamp: 10 },
          { row_id: 2, role: 'assistant', text: 'Hi there', timestamp: 11 },
        ],
      }
    }
    throw new Error('Unexpected ' + method)
  })

  const pending = service.open({ profile: 'jasper', opening: 'op-1' })
  // While resume is still blocked, transcript must run immediately and paint openingHistory after 100ms.
  await delay(140)
  assert.equal(transcriptCalls, 1, 'session.transcript must run in parallel during delayed resume on opening main chat')
  assert.ok(
    events.some((ev) => ev.kind === 'openingHistory' && ev.id === 'op-1' && ev.rows.length === 2),
    'openingHistory must emit inert preview rows while session.resume is delayed',
  )
  releaseResume()
  const chat = await pending
  assert.equal(transcriptCalls, 1, 'steady idle single-page open must not double-fetch session.transcript')
  assert.equal(chat.rows.length, 2)
})

test('E-16: sessionAction & rename parallelize independent reads and support delete-after-detach via epoch-fenced preparedDeletes token', async (t) => {
  let detached = false
  let revision = 5
  let inFlightList = 0
  let peakList = 0
  const { service, latest } = makeHermes(t, async (profile, method, params) => {
    if (method === 'session.list') {
      inFlightList++
      peakList = Math.max(peakList, inFlightList)
      await delay(20)
      inFlightList--
      if (params.title) return { sessions: [{ id: profile + '-main', title: 'Bot Chat', message_count: 1 }] }
      if (detached) return { sessions: [] }
      return { sessions: [{ id: 'ephemeral-1', title: 'Temp', source: 'gui', message_count: 1, running: false }] }
    }
    if (method === 'session.resume') {
      return idleSnapshot(profile, String(params.session_id), {
        revision,
        execution_generation: 3,
        message_count: 1,
        info: { profile_name: profile, source: 'gui', title: 'Temp', archived: false },
      })
    }
    if (method === 'session.mutate') {
      revision++
      return { operation: params.operation, session_id: params.session_id, revision, execution_generation: 3 }
    }
    throw new Error('Unexpected ' + method)
  })

  const listed = { title: 'Temp', source: 'gui', count: 1 }
  // prepareDelete runs registry + readSessions in parallel (peakList >= 2) and records preparedDeletes token.
  const prepared = await service.sessionAction({
    profile: 'jasper',
    sid: 'ephemeral-1',
    action: 'prepareDelete',
    listed,
  })
  assert.ok(peakList >= 2, `expected registry & readSessions to run in parallel (peakList>=2), got ${peakList}`)
  assert.deepEqual(prepared, { revision: 5, generation: 3 })

  // Simulate leaveChat detaching the live session so both query and live list omit it.
  detached = true
  // Delete with matching revision/generation succeeds via preparedDeletes token.
  const deleted = await service.sessionAction({
    profile: 'jasper',
    sid: 'ephemeral-1',
    action: 'delete',
    revision: 5,
    generation: 3,
  })
  assert.equal(deleted.revision, 6)

  // Invariant: direct delete of an unlisted/detached chat WITHOUT prepareDelete MUST still fail.
  await assert.rejects(
    service.sessionAction({
      profile: 'jasper',
      sid: 'hidden-task-1',
      action: 'delete',
      revision: 5,
      generation: 3,
    }),
    /hidden or no longer available/,
  )

  // Invariant: reconnect/offline clears preparedDeletes token so stale pre-reconnect tokens cannot authorize delete.
  detached = false
  await service.sessionAction({ profile: 'jasper', sid: 'ephemeral-1', action: 'prepareDelete', listed })
  detached = true
  latest('jasper').emit('event', { type: 'gateway.reconnecting', payload: {} })
  await assert.rejects(
    service.sessionAction({
      profile: 'jasper',
      sid: 'ephemeral-1',
      action: 'delete',
      revision,
      generation: 3,
    }),
    /hidden or no longer available/,
  )
})

test('E-18a: WaitingReader singleflights concurrent reads, skips non-ordinary waiting chats, and generation-fences forget() against stale cache poisoning', async (t) => {
  let activeCalls = 0
  let listCalls = 0
  let phase: 'stale' | 'fresh' = 'stale'
  const gate = deferred()
  const rows = new Map(
    Array.from({ length: 8 }, (_, i) => [
      `bot${i}`,
      { name: `bot${i}`, canonical_session: { id: `bot${i}-main`, resolved_id: `bot${i}-main` } },
    ]),
  ) as unknown as Map<string, CanonicalProfileRow>

  const reader = new WaitingReader({
    client: () => ({
      request: (async () => {
        const myPhase = phase
        activeCalls++
        if (myPhase === 'stale') await gate.promise
        return {
          sessions:
            myPhase === 'stale'
              ? [
                  { session_key: 'cron_nightly', status: 'waiting', source: 'cron', last_active: 1, preview: '' },
                  { session_key: 'bot0-main', status: 'waiting', source: 'gui', last_active: 1, preview: '' },
                ]
              : [{ session_key: 'bot1-main', status: 'waiting', source: 'gui', last_active: 2, preview: '' }],
        }
      }) as never,
    }),
    rows: () => rows,
    list: async () => {
      listCalls++
      return { scope: 'live', sessions: [] } as CanonicalListResult
    },
    ...({ cacheMs: 2500 } as object),
  })

  // 3 concurrent calls coalesce into 1 session.active_list RPC and 0 list(profile) calls for cron chat.
  const p1 = reader.read()
  const p2 = reader.read()
  const p3 = reader.read()
  await delay(10)
  assert.equal(activeCalls, 1, `expected singleflight activeCalls=1, got ${activeCalls}`)
  gate.resolve()
  const [r1, r2, r3] = await Promise.all([p1, p2, p3])
  assert.equal(r1.chats.length, 1)
  assert.equal(r2.chats.length, 1)
  assert.equal(r3.chats.length, 1)
  assert.equal(listCalls, 0, `cron waiting chat must not fan out list(profile), got ${listCalls}`)

  // Sequential call within 2.5s TTL hits cache (0 extra RPCs).
  await reader.read()
  assert.equal(activeCalls, 1, `expected TTL cache hit (activeCalls=1), got ${activeCalls}`)

  // Generation fence (#11 pitfall 1): forget() while an old read is in-flight prevents stale cache poisoning!
  reader.forget()
  const gate2 = deferred()
  let calls2 = 0
  let staleReturned = false
  const fenced = new WaitingReader({
    client: () => ({
      request: (async () => {
        const n = ++calls2
        if (n === 1) {
          await gate2.promise
          staleReturned = true
          return { sessions: [{ session_key: 'bot0-main', status: 'waiting', source: 'gui', last_active: 1, preview: '' }] }
        }
        return { sessions: [{ session_key: 'bot1-main', status: 'waiting', source: 'gui', last_active: 2, preview: '' }] }
      }) as never,
    }),
    rows: () => rows,
    list: async () => ({ scope: 'live', sessions: [] }) as CanonicalListResult,
    ...({ cacheMs: 2500 } as object),
  })
  const inFlightOld = fenced.read()
  await delay(5)
  fenced.forget()
  gate2.resolve()
  await inFlightOld
  assert.equal(staleReturned, true)
  const freshResult = await fenced.read()
  assert.deepEqual(
    freshResult.chats,
    [{ profile: 'bot1', sid: 'bot1-main', main: true }],
    'stale pre-forget in-flight read must NEVER poison cache',
  )

  // Local answer() immediately invalidates Hermes.waiting 2.5s cache before settled events arrive.
  let waitingNow = true
  const prompt = {
    prompt_id: 'clarify-1',
    kind: 'clarify' as const,
    execution_generation: 1,
    question: 'Choose a route',
    choices: ['North', 'South'],
  }
  const { service: answerService } = makeHermes(
    t,
    (profile, method, params) => {
      if (method === 'session.active_list') {
        return {
          sessions: waitingNow
            ? [{ session_key: 'jasper-main', status: 'waiting', source: 'gui', last_active: 1, preview: '' }]
            : [],
        }
      }
      if (method === 'session.resume') {
        return idleSnapshot(profile, String(params.session_id), {
          prompts: waitingNow ? [prompt] : [],
        })
      }
      if (method === 'session.transcript') return { session_id: params.session_id, rows: [] }
      if (method === 'clarify.respond') {
        waitingNow = false
        return { status: 'resolved', prompt_id: params.prompt_id }
      }
      throw new Error('Unexpected ' + method)
    },
    { profiles: ['default', 'jasper'] },
  )
  answerService.profiles.rows.set('jasper', {
    name: 'jasper',
    path: '/profiles/jasper',
    canonical_session: { id: 'jasper-main', resolved_id: 'jasper-main' } as never,
  })
  const beforeAnswer = await answerService.waiting.read()
  assert.equal(beforeAnswer.chats.length, 1)
  const opened = await answerService.open({ profile: 'jasper', sid: 'jasper-main' })
  const q = opened.prompts[0]
  assert.ok(q, 'expected pending clarify question')
  await answerService.answer({
    profile: 'jasper',
    sid: 'jasper-main',
    id: q.id,
    type: q.type,
    value: 'North',
    generation: q.generation,
    review: promptReview(q),
    frame: q.frame,
  })
  const afterAnswer = await answerService.waiting.read()
  assert.equal(afterAnswer.chats.length, 0, 'answer() must invalidate WaitingReader cache immediately')
})

test('E-18b: hermesJobs singleflights concurrent calls, probes legacy gateway once, and uses concurrency 2-3 without stalling healthy profiles', async () => {
  const ids = ['default', ...Array.from({ length: 10 }, (_, i) => `bot${i}`)]
  let defaultCalls = 0
  let perBotCalls = 0
  let active = 0
  let peak = 0
  const gate = deferred()
  const profiles = { rows: new Map(ids.map((id) => [id, {}])) }
  const hermes = {
    profiles,
    client: (socket: string) => ({
      async request() {
        if (socket === 'default') {
          defaultCalls++
          await gate.promise
        } else {
          perBotCalls++
          active++
          peak = Math.max(peak, active)
          await delay(10)
          active--
        }
        return { success: true, jobs: [{ job_id: `job-${socket}`, last_status: 'ok' }] }
      },
    }),
  }

  const b1 = hermesJobs(hermes as never, ids)
  const b2 = hermesJobs(hermes as never, ids)
  await delay(10)
  gate.resolve()
  const [res1, res2] = await Promise.all([b1, b2])
  assert.equal(res1.length, 11)
  assert.equal(res2.length, 11)
  assert.ok(defaultCalls <= 2, `expected <=2 default calls (1 default + 1 legacy probe), got ${defaultCalls}`)
  assert.equal(perBotCalls, 10, `expected singleflight 10 per-bot calls across 2 concurrent calls, got ${perBotCalls}`)
  assert.ok(peak >= 2 && peak <= 3, `expected concurrency in [2,3] (never 1!), got ${peak}`)
})

test('E-28: long-session Maps/Sets stay bounded and clean up on reset/forgetProfile/offline/invalidateAll', async (t) => {
  // 1. ReplyGate: words, failed bounded + reset clears failed
  const rg = new ReplyGate(() => {}, async () => { throw new Error('offline') }, [0], 5)
  rg.pending('jasper', 's1', [{ input_id: 'bot:1', admission_id: 'r1' }])
  for (let i = 0; i < 600; i++) {
    rg.pass({ kind: 'chat', profile: 'jasper', sid: 's1', run: 'r1', type: 'message.delta', payload: { text: 'x' } })
  }
  const wordsMap = (rg as unknown as { words: Map<string, unknown[]> }).words
  assert.ok((wordsMap.get(JSON.stringify(['jasper', 's1']))?.length ?? 0) <= 256, 'ReplyGate words per chat must be bounded')
  for (let i = 0; i < 200; i++) {
    rg.pass({
      kind: 'chat',
      profile: 'jasper',
      sid: `s-fail-${i}`,
      run: `run-${i}`,
      type: 'message.complete',
      payload: { text: 'Answer', content: 'Answer', persisted_turn: { submission_id: 'bot:1' } },
    })
  }
  await delay(30)
  const failedMap = (rg as unknown as { failed: Map<string, unknown> }).failed
  assert.ok(failedMap.size <= 64, `ReplyGate failed map must be bounded <=64, got ${failedMap.size}`)
  rg.reset('jasper')
  assert.equal(failedMap.size, 0, 'ReplyGate.reset(profile) must clear failed entries for profile')

  // 2. ComposerReferences: grants bounded
  const refs = new ComposerReferences(
    new Files(tmpdir()),
    new Folders(() => 'owner-1'),
    () => 'owner-1',
    () => '/studio',
    async () => ({ items: [] }),
  )
  const ownerHash = (refs as unknown as { scope: (q: { profile: string }) => { owner: string } }).scope({ profile: 'jasper' }).owner
  for (let i = 0; i < 400; i++) {
    refs.restore({
      file: { id: `ref-${i}`, mime: 'text/plain', name: `f${i}.ts`, bytes: 10 },
      fingerprint: `fp-${i}`,
      reference: { profile: 'jasper', owner: ownerHash, root: '/studio', choice: { kind: 'diff' }, listed: false },
    })
  }
  const grantsMap = (refs as unknown as { grants: Map<string, unknown> }).grants
  assert.ok(grantsMap.size <= 256, `ComposerReferences.grants must be bounded <=256, got ${grantsMap.size}`)

  // 3. ThreadSeeds: memory bounded
  const seeds = new ThreadSeeds()
  for (let i = 0; i < 300; i++) {
    seeds.save('jasper', `sid-${i}`, [{ role: 'user', text: 'seed' }] as never)
  }
  const seedsMap = (seeds as unknown as { memory: Map<string, unknown> }).memory
  assert.ok(seedsMap.size <= 128, `ThreadSeeds.memory must be bounded <=128, got ${seedsMap.size}`)

  // 4. ConnectionCards: expired pruned & bounded
  const cards = new ConnectionCards()
  for (let i = 0; i < 300; i++) {
    cards.open('jasper', `sid-${i}`, {
      op_id: `op-${i}`,
      seq: 1,
      deadline_at: i < 100 ? 1 : Date.now() / 1000 + 600,
      targets: [{ name: 'gmail', kind: 'connector', action: 'connect', state: 'pending' }],
    })
  }
  const cardsMap = (cards as unknown as { cards: Map<string, unknown> }).cards
  assert.ok(cardsMap.size <= 128, `ConnectionCards.cards must be bounded <=128, got ${cardsMap.size}`)
  assert.equal(cards.get('jasper', 'sid-0', 'op-0'), undefined, 'expired ConnectionCards must be pruned')

  // 5. DashboardSessions: live & stored bounded
  const dash = new DashboardSessions('jasper')
  for (let i = 0; i < 400; i++) {
    await dash.request(
      'session.resume',
      { session_id: `stored-${i}` },
      async () =>
        ({
          session_id: `runtime-${i}`,
          stored_session_id: `stored-${i}`,
          info: { profile_name: 'jasper' },
          running: false,
        }) as never,
    )
  }
  const liveMap = (dash as unknown as { live: Map<string, string> }).live
  const storedMap = (dash as unknown as { stored: Map<string, string> }).stored
  assert.ok(liveMap.size <= 256, `DashboardSessions.live must be bounded <=256, got ${liveMap.size}`)
  assert.equal(storedMap.size, liveMap.size, 'DashboardSessions live & stored maps must remain in sync')

  // 6. ReadCache: domainEpochs pruned on invalidateAll / invalidateProfile
  const rc = new ReadCache()
  for (let i = 0; i < 400; i++) {
    await rc.get('sessions', `bot-${i}`, 'k', 1000, async () => i)
    rc.invalidateDomain('sessions', `bot-${i}`)
  }
  rc.invalidateAll()
  const domainEpochs = (rc as unknown as { domainEpochs: Map<string, number> }).domainEpochs
  assert.equal(domainEpochs.size, 0, `ReadCache.domainEpochs must clear on invalidateAll, got ${domainEpochs.size}`)

  // 7. gatewayReachability: remoteProfileTarget bounded & forgetRemoteProfile cleans up
  const owner = {}
  for (let i = 0; i < 400; i++) remoteProfileTarget(owner, `bot-${i}`)
  assert.equal(
    typeof (gatewayReachability as { forgetRemoteProfile?: (o: object, p?: string) => void }).forgetRemoteProfile,
    'function',
    'gatewayReachability must export forgetRemoteProfile',
  )
  const firstTarget = remoteProfileTarget(owner, 'bot-399')
  ;(gatewayReachability as { forgetRemoteProfile: (o: object, p?: string) => void }).forgetRemoteProfile(owner, 'bot-399')
  assert.notEqual(remoteProfileTarget(owner, 'bot-399'), firstTarget, 'forgetRemoteProfile must delete target')

  // 8. Hermes: subscriptions/workspaces/approvalFrames/sentApprovals/promptDeadlines bounded & cleared on forgetProfile/offline
  const { service, latest } = makeHermes(t, (profile, method, params) => {
    if (method === 'session.resume') return idleSnapshot(profile, String(params.session_id))
    if (method === 'session.transcript') return { session_id: params.session_id, rows: [] }
    throw new Error('Unexpected ' + method)
  })
  for (let i = 0; i < 320; i++) {
    await service.open({ profile: 'jasper', sid: `chat-${i}` })
    latest('jasper').emit('event', {
      type: 'approval.request',
      session_id: `chat-${i}`,
      payload: { prompt_id: `p-${i}`, timeout_seconds: 60 },
    })
  }
  const subs = (service as unknown as { subscriptions: Map<string, string> }).subscriptions
  const frames = (service as unknown as { approvalFrames: Map<string, string> }).approvalFrames
  const deadlines = (service as unknown as { promptDeadlines: Map<string, number> }).promptDeadlines
  assert.ok(subs.size <= 256, `Hermes.subscriptions must be bounded <=256, got ${subs.size}`)
  assert.ok(frames.size <= 512, `Hermes.approvalFrames must be bounded <=512, got ${frames.size}`)
  latest('jasper').emit('exit')
  assert.equal(frames.size, 0, 'Hermes.offline must clear approvalFrames for profile')
  assert.equal(deadlines.size, 0, 'Hermes.offline must clear promptDeadlines for profile')
})

test('E-9 (gateway.ts:3427): phoneReady is evaluated lazily only when outgoing text mentions calling', async (t) => {
  let phoneChecks = 0
  const { service } = makeHermes(t, (profile, method, params) => {
    if (method === 'session.resume') return idleSnapshot(profile, String(params.session_id))
    if (method === 'prompt.submit')
      return { status: 'started', ref: { session_id: params.session_id }, admission_id: params.input_id }
    throw new Error('Unexpected ' + method)
  })
  service.phoneReady = () => {
    phoneChecks++
    return true
  }
  await service.send({ id: 'msg-1', profile: 'jasper', sid: 'side-1', text: 'Summarize the quarterly ledger.', files: [] })
  assert.equal(phoneChecks, 0, `ordinary message must not invoke phoneReady(), got ${phoneChecks}`)
  await service.send({ id: 'msg-2', profile: 'jasper', sid: 'side-1', text: 'Please call the florist about roses.', files: [] })
  assert.equal(phoneChecks, 1, `message mentioning calling should invoke phoneReady() once, got ${phoneChecks}`)
})
