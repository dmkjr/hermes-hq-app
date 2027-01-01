import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { HostMcp, type McpOptions, type McpProvider } from '../electron/hqHost/mcp'
import type { ApprovalAnswer, ApprovalAsk, Fields, ToolCall } from '../electron/hqHost/types'
import type { HQMcpDraft, HQMcpStatus } from '../src/shared/hqMcp'
import { fakeMac, FakePhone, PhoneRefused, plainCipher } from './support/fake-phone'

const token = 'fake-secret-for-testing-only'
const folder = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-mcp-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const call = (): ToolCall => ({ id: 'tool', signal: new AbortController().signal, progress() {} })
const remote = { transport: 'http', name: 'Garden', url: 'https://example.test/private-route', token } as const
const water = { name: 'water', description: 'Water flowers', inputSchema: { type: 'object', properties: { bed: { type: 'string' } } } }
const hello = { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
const sent = { content: [{ type: 'text', text: 'Done' }], structuredContent: { watered: 1 } }

function demo() {
  const seen: { headers: Headers; method: string; params: Fields }[] = []
  const mock = { echo: false, bad: false, wait: undefined as (() => void) | undefined }
  const fetcher: typeof fetch = async (_, init) => {
    const { id, method, params } = JSON.parse(String(init?.body))
    seen.push({ headers: new Headers(init?.headers), method, params })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (mock.bad) return Response.json({ jsonrpc: '2.0', id, error: { message: token } })
    if (method === 'tools/call' && mock.wait) {
      mock.wait()
      return new Promise((_, fail) => init!.signal!.addEventListener('abort', () => fail(Error('cancelled'))))
    }
    const result = method === 'initialize' ? hello : method === 'tools/list' ? { tools: [water] }
      : mock.echo ? { content: [{ type: 'text', text: token }] } : sent
    return Response.json({ jsonrpc: '2.0', id, result })
  }
  return { mock, fetcher, seen }
}
function setup(t: TestContext, options: McpOptions & { fetch?: typeof fetch } = {}) {
  const dir = folder(t)
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE documents(name TEXT PRIMARY KEY, revision INTEGER, value TEXT, updated INTEGER)')
  t.after(() => db.close())
  const state = { order: 1, locked: false, confirm: true, approvals: [] as ApprovalAsk[], answer: 'once' as ApprovalAnswer }
  const service = () => new HostMcp({
    db, dir, cipher: { ...plainCipher }, home: dir, environment: () => ({ PATH: process.env.PATH, HQ_MCP_TEST_KEY: token }),
    bots: () => [{ id: 'otto', name: 'Otto', order: state.order }, { id: 'wren', name: 'Wren', order: 2 }],
    readOnly: () => state.locked, changed() {}, confirmMcp: async () => state.confirm,
    fetch: async () => { throw Error('offline') }, ...options,
  })
  const mcp = service()
  const list = () => mcp.request({ op: 'list' })
  const add = async (server: HQMcpDraft) => mcp.request({ op: 'add', revision: (await list()).revision, server })
  const access = async (id: string, on: boolean) =>
    mcp.request({ op: 'access', id, agentId: 'otto', on, revision: (await list()).revision })
  const tools = (bot = 'otto') => mcp.tools({ bot, guard: {
    access: 'full', question: async () => undefined,
    approve: async (ask) => { state.approvals.push(ask); return state.answer },
  } })
  return { mcp, service, state, dir, db, add, list, access, tools }
}
const input = (server: string) => ({ server, tool: 'water', arguments: { bed: 'tulips' } })

test('Streamable HTTP negotiates, paginates over an open SSE stream, calls once and ends the session', async (t) => {
  const requests: string[] = []
  const http = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk }).on('end', () => {
      assert.equal(req.headers.authorization, 'Bearer ' + token)
      assert.match(req.headers.accept!, /text\/event-stream/)
      if (req.method === 'DELETE') {
        requests.push('DELETE')
        res.writeHead(204).end()
        return
      }
      const { id, method, params } = JSON.parse(body)
      requests.push(method)
      if (method === 'initialize') {
        res.setHeader('Mcp-Session-Id', 'secret-session')
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: hello }))
        return
      }
      assert.equal(req.headers['mcp-session-id'], 'secret-session')
      assert.equal(req.headers['mcp-protocol-version'], hello.protocolVersion)
      if (method === 'notifications/initialized') return res.writeHead(202).end()
      const result = method === 'tools/list' ? params.cursor === 'more'
        ? { tools: [water] } : { tools: [], nextCursor: 'more' } : sent
      if (method === 'tools/call') assert.deepEqual(params, { name: 'water', arguments: { bed: 'tulips' } })
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(': keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n')
      res.write('data: ' + JSON.stringify({ jsonrpc: '2.0', id, result }) + '\r\n\r\n')
    })
  })
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done))
  t.after(() => { http.closeAllConnections(); http.close() })
  const s = setup(t, { fetch })
  const status = await s.add({ ...remote, url: 'http://127.0.0.1:' + (http.address() as AddressInfo).port + '/mcp' })
  const id = status.servers[0].id
  assert.deepEqual(status.tested?.tools, ['water'])
  assert.deepEqual(s.tools(), [])
  await s.access(id, true)
  assert.deepEqual(s.tools('wren'), [])
  const [find, use] = s.tools()
  assert.match((await find.run({ server: id, tool: 'water' }, call())).text, /inputSchema/)
  const result = await use.run(input(id), call())
  assert.match(result.text, /untrusted[\s\S]*Done[\s\S]*watered/)
  assert.deepEqual(requests.slice(-6), ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'tools/call', 'DELETE'])
  assert.equal(requests.filter((s) => s === 'tools/call').length, 1)
})

test('stdio launches only the confirmed executable with literal arguments and an isolated environment', async (t) => {
  const s = setup(t)
  const args = [join(import.meta.dirname, 'support', 'fake-mcp.mjs'), 'a b $HOME']
  const server = { name: 'Local garden', transport: 'stdio', executable: process.execPath, args } as const
  await assert.rejects(s.add({ ...server, executable: 'node' }), /full path/)
  s.state.confirm = false
  await assert.rejects(s.add(server), /cancelled/)
  s.state.confirm = true
  const status = await s.add(server)
  assert.deepEqual(status.tested?.tools, ['water'])
  assert.ok(!JSON.stringify(status).includes(process.execPath))
  const id = status.servers[0].id
  await s.access(id, true)
  const reply = await s.tools()[1].run(input(id), call())
  assert.match(reply.text, /"inherited":false/)
  assert.ok(reply.text.includes('a b $HOME'))
})

test('sealed credentials stay out of summaries, grant records, errors, tool results and prompts', async (t) => {
  const { fetcher, seen, mock } = demo()
  const s = setup(t, { fetch: fetcher })
  for (const url of ['http://unsafe.test', 'https://user:pass@example.test', 'https://example.test/?api_key=s', 'file:///x', 'https://example.test/#s'])
    await assert.rejects(s.add({ ...remote, url }))
  await assert.rejects(s.add({ ...remote, token: token + '\nextra' }))
  assert.deepEqual(seen, [])
  mock.bad = true
  await assert.rejects(s.add(remote), (e: Error) => !e.message.includes(token) && e.message.includes('list MCP tools'))
  assert.equal((await s.list()).servers.length, 0)
  mock.bad = false
  const added = await s.add(remote)
  const id = added.servers[0].id
  const granted = await s.access(id, true)
  assert.deepEqual(await s.service().request({ op: 'list' }), granted)
  assert.ok(!readFileSync(join(s.dir, 'mcp.bin')).includes(token))
  assert.ok(!JSON.stringify(s.db.prepare('SELECT * FROM documents').all()).includes(token))
  mock.echo = true
  const reply = await s.tools()[1].run(input(id), call())
  assert.ok(reply.error)
  assert.doesNotMatch(JSON.stringify([added, granted, s.state.approvals, reply]), /fake-secret|private-route/)
  await assert.rejects(s.mcp.request({ op: 'remove', id, revision: added.revision }), /changed/)
  await s.mcp.request({ op: 'remove', id, revision: granted.revision })
  assert.deepEqual((await s.service().request({ op: 'list' })).servers, [])
})

test('deny, revoked and regranted access, read-only and deleted Bots all fail closed', async (t) => {
  const { fetcher, seen } = demo()
  const s = setup(t, { fetch: fetcher })
  const id = (await s.add(remote)).servers[0].id
  await s.access(id, true)
  const [, use] = s.tools()
  s.state.answer = 'deny'
  assert.match((await use.run(input(id), call())).text, /declined/)
  s.state.answer = 'once'
  await s.access(id, false)
  await s.access(id, true)
  assert.ok((await use.run(input(id), call())).error)
  const [, next] = s.tools()
  s.state.locked = true
  assert.ok((await next.run(input(id), call())).error)
  s.state.locked = false
  s.state.order = 3
  assert.deepEqual(s.tools(), [])
  assert.deepEqual((await s.list()).servers[0].bots, [])
  assert.ok((await next.run(input(id), call())).error)
  await s.access(id, true)
  s.mcp.removeBot('otto')
  assert.deepEqual(s.tools(), [])
  assert.ok((await next.run(input(id), call())).error)
  assert.equal(seen.filter((one) => one.method === 'tools/call').length, 0)
})

test('revocation interrupts a tool already waiting for a server and never replays it', async (t) => {
  const { fetcher, mock, seen } = demo()
  const s = setup(t, { fetch: fetcher })
  const id = (await s.add(remote)).servers[0].id
  await s.access(id, true)
  const started = new Promise<void>((resolve) => { mock.wait = resolve })
  const result = s.tools()[1].run(input(id), call())
  await started
  await s.access(id, false)
  assert.match((await result).text, /may have run/)
  assert.equal(seen.filter((one) => one.method === 'tools/call').length, 1)
})

test('OAuth provider refreshes its own token without binding it to a user-supplied address or a new account', async (t) => {
  const { fetcher, seen } = demo()
  let key = 'fictional-token-one'
  const provider: McpProvider = { id: 'notes', name: 'Notes', account: 'auth-1', url: 'https://notes.example/mcp', token: async () => key }
  const s = setup(t, { fetch: fetcher, mcpProviders: () => [provider] })
  const id = (await s.list()).servers[0].id
  await s.access(id, true)
  const [find, use] = s.tools()
  await find.run({ server: id }, call())
  assert.equal(seen.at(-1)?.headers.get('Authorization'), 'Bearer ' + key)
  key = 'fictional-token-two'
  assert.ok(!(await use.run(input(id), call())).error)
  assert.equal(seen.at(-1)?.headers.get('Authorization'), 'Bearer ' + key)
  provider.account = 'auth-2'
  assert.deepEqual(s.tools(), [])
  assert.ok((await use.run(input(id), call())).error)
  assert.equal(seen.filter((one) => one.method === 'tools/call').length, 1)
})

for (const family of ['iPhone', 'iPad']) test(family + ' confirms each HTTPS change and respects Full access', async (t) => {
  const { fetcher } = demo()
  const mac = await fakeMac(folder(t), { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, {
    fetch: fetcher, confirmMcp: async (p) => !!p.phone && !p.local,
  })
  t.after(() => mac.service.close())
  const { phoneCode } = await mac.ask({ action: 'addPhone' })
  const line = await new FakePhone(family).pair(phoneCode!.code)
  const list = () => line.request<HQMcpStatus>('hq.mcp.list')
  const change = (params: Fields) => line.request<HQMcpStatus>('hq.mcp.change', params)
  const first = await list()
  const add = { op: 'add', name: 'Garden', url: remote.url, token, revision: first.revision }
  await assert.rejects(change(add), /Confirm/)
  await assert.rejects(change({ ...add, confirm: true, url: 'http://127.0.0.1:8080' }))
  await assert.rejects(change({ op: 'add', confirm: true, name: 'Bad', executable: '/bin/sh', args: [], revision: first.revision }))
  const saved = await change({ ...add, confirm: true })
  const id = saved.servers[0].id
  assert.doesNotMatch(JSON.stringify([saved, mac.logs, line.events]), /fake-secret|private-route/)
  const access = { op: 'access', id, agentId: 'otto', on: true, confirm: true, revision: saved.revision }
  const tested = await change({ op: 'test', id, revision: saved.revision, confirm: true })
  assert.deepEqual(tested.tested?.tools, ['water'])
  const granted = await change(access)
  assert.deepEqual(granted.servers[0].bots, ['otto'])
  await assert.rejects(change(access), /changed/)
  const { bot } = await mac.ask({ action: 'bot', profile: 'otto' })
  await mac.ask({ action: 'saveBot', profile: 'otto', revision: bot!.revision, change: { access: 'full' } })
  const barred = await list()
  assert.ok(barred.bots.find((b) => b.id === 'otto')?.barred)
  await assert.rejects(change({ ...access, revision: barred.revision }), /Full access/)
  await assert.rejects(change({ op: 'remove', id, revision: barred.revision, confirm: true }), /Full access/)
  mac.flags.readOnly = true
  await assert.rejects(change({ ...access, revision: barred.revision, agentId: 'wren' }), (e) => e instanceof PhoneRefused && e.code === 'READ_ONLY')
  mac.flags.readOnly = false
  await mac.ask({ action: 'saveBot', profile: 'otto', revision: (await mac.ask({ action: 'bot', profile: 'otto' })).bot!.revision, change: { access: 'ask' } })
  const revoked = await change({ ...access, revision: (await list()).revision, on: false })
  assert.deepEqual(revoked.servers[0].bots, [])
  const removed = await change({ op: 'remove', id, confirm: true, revision: revoked.revision })
  assert.deepEqual(removed.servers, [])
})

test('redirects never carry credentials or repeat a request, even on the same origin', async (t) => {
  const paths: string[] = []
  const http = createServer((req, res) => {
    paths.push(req.url!)
    res.writeHead(307, { Location: '/other' }).end()
  })
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done))
  t.after(() => { http.closeAllConnections(); http.close() })
  const s = setup(t, { fetch })
  await assert.rejects(s.add({ ...remote, url: 'http://127.0.0.1:' + (http.address() as AddressInfo).port + '/mcp' }), /list MCP tools/)
  assert.deepEqual(paths, ['/mcp'])
  assert.deepEqual((await s.list()).servers, [])
})

test('removing a provider during token refresh prevents dispatch, even if the old token arrives later', async (t) => {
  const { fetcher, seen } = demo()
  let finish!: (token: string) => void, start!: () => void
  const ready = new Promise<string>((resolve) => { finish = resolve })
  const started = new Promise<void>((resolve) => { start = resolve })
  const providers: McpProvider[] = [{ id: 'notes', name: 'Notes', account: 'auth-1', url: 'https://notes.example/mcp',
    token: async () => { start(); return ready } }]
  const s = setup(t, { fetch: fetcher, mcpProviders: () => providers })
  const id = (await s.list()).servers[0].id
  await s.access(id, true)
  const result = s.tools()[1].run(input(id), call())
  await started
  providers.pop()
  s.mcp.clear()
  finish(token)
  assert.ok((await result).error)
  assert.deepEqual(seen, [])
})
