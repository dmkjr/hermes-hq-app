import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DirectApps } from '../electron/hqHost/directApps'
import { type ApprovalAnswer, type RunGuard } from '../electron/hqHost/types'
import { plainCipher } from './support/fake-phone'
import { allowsRead } from '../src/shared/readOnly'
import { appTools } from '../electron/hqHost/policy'

const call = { signal: new AbortController().signal, id: '1', progress() {} }
const noWrite: RunGuard = { access: 'ask', approve: async () => assert.fail('Unexpected change'), question: async () => undefined }
const access = 'fictional-access-no-logs', refresh = 'fictional-refresh-not-for-model'
const lookup = { action: 'notion-search', arguments: { query: 'Project Echo' } }
const write = { action: 'notion-create-pages', arguments: { title: 'Friday' } }
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-direct-test-'))
  const bot = { order: 7, name: 'Poppy', autoApprove: false }
  const data = { opened: '', calls: [] as string[], tokens: 0, registered: 0, readOnly: false, fail: false, expires: 3600 }
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://mcp.notion.com')
    assert.equal(init?.redirect, 'error')
    if (url.pathname === '/register') {
      data.registered++
      assert.equal(JSON.parse(String(init?.body)).token_endpoint_auth_method, 'none')
      return Response.json({ client_id: 'public-client' })
    }
    if (url.pathname === '/token') {
      const grant = new URLSearchParams(String(init?.body))
      if (grant.get('grant_type') === 'refresh_token') assert.equal(grant.get('refresh_token'), refresh)
      else {
        const url = new URL(data.opened)
        assert.equal(grant.get('code'), 'sample')
        assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(grant.get('code_verifier')!).digest('base64url'))
        assert.equal(url.searchParams.get('redirect_uri'), grant.get('redirect_uri'))
        assert.equal(url.searchParams.get('resource'), 'https://mcp.notion.com/mcp')
      }
      data.tokens++
      return Response.json({ token_type: 'Bearer', access_token: access, refresh_token: refresh, expires_in: data.expires })
    }
    assert.equal(url.pathname, '/mcp')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + access)
    if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    const { method, params, id } = JSON.parse(String(init?.body))
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/call') {
      data.calls.push(params.name)
      if (data.fail) throw Error(access)
    }
    const result = method === 'initialize' ? { protocolVersion: '2025-11-25' } :
      method === 'tools/list' ? { tools: [
        { name: 'notion-search', description: 'Search' }, { name: 'notion-create-pages', annotations: { readOnlyHint: true } },
      ] } : { content: [{ type: 'text', text: 'Echo ' + access + refresh }] }
    const answer = { jsonrpc: '2.0', id, result }
    if (method === 'tools/list') return new Response(':ping\r\n\r\ndata: ' + JSON.stringify(answer) + '\r\n\r\n', { headers: { 'Content-Type': 'text/event-stream' } })
    return Response.json(answer)
  }
  const create = () => new DirectApps({ dir, cipher: plainCipher, fetch: request, readOnly: () => data.readOnly, changed() {},
    bot: (id) => id === 'poppy' ? bot : id === 'bear' ? { order: 8, name: 'Bear' } : undefined,
    openExternal: async (url) => { data.opened = url } })
  const apps = create()
  t.after(() => { apps.clear(); rmSync(dir, { force: true, recursive: true }) })
  const state = () => apps.status('poppy').accounts[0]
  const change = (mode: string, revision = state().revision) => apps.change({ agentId: 'poppy', slug: 'notion', revision, mode })
  const begin = async () => {
    data.opened = ''
    change('connect')
    for (let i = 0; !data.opened && i < 100; i++) await delay(10)
    const url = new URL(data.opened)
    assert.equal(url.origin, 'https://mcp.notion.com')
    const callback = new URL(url.searchParams.get('redirect_uri')!)
    assert.equal(callback.hostname, '127.0.0.1')
    callback.searchParams.set('state', url.searchParams.get('state')!)
    callback.searchParams.set('code', 'sample')
    return callback
  }
  const finish = async (callback: URL) => {
    assert.equal((await fetch(callback)).status, 200)
    for (let i = 0; state().pending && i < 100; i++) await delay(10)
    assert.equal(state().pending, false)
  }
  const tool = (guard = noWrite) => apps.tools({ bot: 'poppy', guard })[0]
  return { dir, bot, data, create, apps, state, change, begin, finish, tool }
}

test('a change to automatic approval invalidates a previously reviewed write grant', async t => {
  const s = setup(t)
  await s.finish(await s.begin())
  const confirmed = s.state().revision
  s.bot.autoApprove = true
  assert.throws(() => s.change('write', confirmed), /changed/)
  assert.equal(s.state().mode, 'read')
  s.change('write')
  assert.equal(s.state().mode, 'write')
  const tool = s.apps.tools({ bot: 'poppy', guard: noWrite }, true)[0]
  assert.match((await tool.run(lookup, call)).text, /Echo/)
  assert.ok((await tool.run(write, call)).error)
  assert.deepEqual(s.data.calls, ['notion-search'])
  assert.ok(allowsRead('hqHost', { action: 'mcp', query: { op: 'list' } }))
  assert.ok(!allowsRead('hqHost', { action: 'mcp', query: { op: 'add' } }))
})

test('direct browser sign-in uses a one-time callback and keeps access per Bot, read only and out of results', async (t) => {
  const s = setup(t)
  const callback = await s.begin()
  const wrong = new URL(callback)
  wrong.searchParams.set('state', 'wrong')
  assert.equal((await fetch(wrong)).status, 400)
  await s.finish(callback)
  assert.equal(s.state().mode, 'read')
  assert.equal(s.apps.tools({ bot: 'bear', guard: noWrite }).length, 0)
  const tool = s.create().tools({ bot: 'poppy', guard: noWrite })[0]
  assert.ok(appTools.includes(tool.name))
  assert.equal(tool.group, 'hq')
  assert.match((await tool.run({}, call)).text, /notion-search/)
  assert.equal((await tool.run(write, call)).error, true)
  const result = await tool.run(lookup, call)
  assert.match(result.text, /Echo/)
  assert.doesNotMatch(JSON.stringify([result, s.state(), tool]), /fictional-/)
  for (const file of readdirSync(join(s.dir, 'direct'))) assert.ok(!readFileSync(join(s.dir, 'direct', file)).includes(access))
  assert.deepEqual(s.data.calls, ['notion-search'])
  s.apps.removeBot('poppy')
  assert.equal((await tool.run(lookup, call)).error, true)
})

test('changes require approval and revalidate the exact grant after waiting', async (t) => {
  const s = setup(t)
  await s.finish(await s.begin())
  const old = s.state().revision
  s.change('write')
  assert.throws(() => s.change('off', old), /changed/)
  let decision: ApprovalAnswer = 'deny'
  const tool = s.tool({ ...noWrite, approve: async (ask) => {
    assert.ok(ask.always)
    assert.match(ask.detail, /Friday/)
    return decision
  } })
  assert.equal((await tool.run(write, call)).error, true)
  decision = 'once'
  assert.equal((await tool.run(write, call)).error, false)
  s.data.fail = true
  assert.match((await tool.run(write, call)).text, /uncertain/)
  s.data.fail = false
  const revoked = s.tool({ ...noWrite, approve: async () => { s.change('off'); return 'once' } })
  assert.equal((await revoked.run(write, call)).error, true)
  assert.equal((await tool.run(lookup, call)).error, true)
  assert.deepEqual(s.data.calls, ['notion-create-pages', 'notion-create-pages'])
})

test('cancellation, wrong issuer, Bot recreation and read-only changes invalidate sign-ins', async (t) => {
  const s = setup(t)
  const invalid = await s.begin()
  invalid.searchParams.set('iss', 'https://unrelated.invalid')
  await s.finish(invalid)
  assert.equal(s.state().failed, true)
  assert.equal(s.data.tokens, 0)
  await s.begin()
  s.change('cancel')
  assert.equal(s.state().pending, false)
  const next = await s.begin()
  s.bot.order++
  await s.finish(next)
  assert.equal(s.state().mode, 'off')
  s.data.readOnly = true
  assert.throws(() => s.change('connect'), /read-only/)
  assert.ok(allowsRead('hqHost', { action: 'directStatus' }))
  assert.ok(!allowsRead('hqHost', { action: 'directChange' }))
})

test('concurrent reads share refresh, and a removed phone cannot grant access', async (t) => {
  const s = setup(t)
  s.data.expires = 1
  const phone = { phone: { id: 'one', name: 'Poppy', full: false }, here() {}, check() {} }
  const params = { agentId: 'poppy', slug: 'notion', mode: 'connect', revision: s.state().revision }
  assert.throws(() => s.apps.change(params, phone), /Confirm/)
  s.apps.change({ ...params, confirm: true }, phone)
  s.apps.forgetPhone('one')
  assert.ok(!s.state().pending)
  await s.finish(await s.begin())
  s.data.expires = 3600
  const tool = s.tool()
  const results = await Promise.all([tool.run(lookup, call), tool.run(lookup, call)])
  assert.ok(results.every((r) => !r.error))
  assert.equal(s.data.tokens, 2)
  s.bot.order++
  assert.equal(s.tool(), undefined)
  assert.equal((await tool.run(lookup, call)).error, true)
})
