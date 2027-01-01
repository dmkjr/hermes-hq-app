import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { ConfirmFallbacks } from '../electron/hqHost/fallbacks'
import { localPrincipal } from '../electron/hqHost/wire'
import type { FallbackChange, FallbackSettings } from '../src/shared/hqFallbacks'
import type { HQProviderID } from '../src/shared/hqHost'
import { allowsRead } from '../src/shared/readOnly'
import { fakeMac, FakePhone, PhoneRefused } from './support/fake-phone'

const yes = async () => true
const profile = 'otto'
const secret = 'fictional-key-9999'
const address = 'https://orchard.example.com/v1'
const reject = (status = 429, code = 'rate_limit') => Response.json({ error: { code } }, {
  status, headers: { 'x-should-retry': 'false' },
})
const answer = () => Response.json({
  choices: [{ message: { role: 'assistant', content: 'The pears are ripe.' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1000, completion_tokens: 100 },
})

async function setup(t: TestContext, local = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-fallbacks-')))
  const sent: { model: string; body: string; origin: string }[] = []
  const script: { cloud?: boolean; respond(model: string): Response | Promise<Response> } = { respond: model => model === 'pear' ? answer() : reject() }
  const mac = await fakeMac(root, { confirm: yes, confirmFull: yes }, undefined, undefined, {
    fetch: async (url, init) => {
      const where = new URL(String(url))
      if (where.port === '11434' || where.port === '1234') throw Error('offline')
      if (where.pathname.endsWith('/models')) return Response.json({ data: ['apple', 'pear', 'plum', 'plum:cloud'].map(id => ({ id, remote: id === 'pear' && script.cloud })) })
      assert.equal(where.pathname, '/v1/chat/completions')
      const body = String(init?.body), { model } = JSON.parse(body)
      sent.push({ model, origin: where.origin, body })
      return script.respond(model)
    },
  })
  t.after(async () => { await mac.service.close(); rmSync(root, { recursive: true, force: true }) })
  const connect = async (address: string, provider: HQProviderID | 'custom' = 'custom', key = secret) =>
    (await mac.ask({ action: 'connect', provider, address, key, name: 'Orchard' })).provider!
  const provider = await connect(local ? 'http://127.0.0.1:51000/v1' : address)
  const bot = mac.host().bots.get(profile)!
  mac.host().bots.save(profile, bot.revision, { model: { provider, model: 'apple' } })
  const get = async (id = profile) => (await mac.ask({ action: 'fallbacks', profile: id })).fallbacks!
  const id = (name: string) => provider + '/' + name
  const change = (saved: FallbackSettings, ...ids: string[]): FallbackChange => ({
    revision: saved.revision, localOnly: saved.localOnly,
    choices: ids.map(id => {
      const row = saved.models.find(m => m.id === id)!
      return { id: row.id, stamp: row.stamp }
    }),
  })
  const save = async (change: FallbackChange, confirm: ConfirmFallbacks = yes) =>
    mac.service.request({ action: 'saveFallbacks', profile, change }, async () => undefined, undefined, undefined, confirm)
  let number = 0
  const run = (model?: string) => mac.host().runner.run({
    bot: profile, job: 'orchard', run: 'fruit-' + ++number, title: 'Orchard', text: 'Are the pears ripe?', main: true, model,
  })
  return { mac, get, save, run, change, sent, script, provider, id, connect }
}

test('default off, explicit approval, bounded unique order and independent stale revisions', async t => {
  const { get, save, sent, id, change, mac, run } = await setup(t)
  const initial = await get()
  assert.deepEqual(initial.order, [])
  assert.equal((await get('wren')).supported, false)
  assert.equal(initial.models.some(m => m.id === id('apple') || m.id.startsWith('codex/')), false)
  assert.ok(!JSON.stringify(initial).includes(secret))
  assert.equal(allowsRead('hqHost', { action: 'fallbacks' }), true)
  assert.equal(allowsRead('hqHost', { action: 'saveFallbacks' }), false)
  const consent = change(initial, id('pear'))
  await assert.rejects(mac.ask({ action: 'saveFallbacks', profile, change: consent }), /stayed the same/)
  await assert.rejects(save(change(initial, id('pear'), id('pear'))), /different/)
  await assert.rejects(save({ ...consent, choices: Array(4).fill(consent.choices[0]) }), /different/)
  await assert.rejects(save({ ...consent, localOnly: true }), /different/)
  for (const bad of [id('apple'), 'codex/writer', id('pear\n'), id('unknown')])
    await assert.rejects(save({ ...consent, choices: [{ ...consent.choices[0], id: bad }] }))
  assert.equal(sent.length, 0)
  assert.ok(!(await run()).ok)
  assert.deepEqual(sent.map(s => s.model), ['apple'])
  await save(consent, async (name, rows) => {
    assert.equal(name, 'Otto')
    assert.match(rows[0].recipient, /orchard\.example\.com.*9999/)
    assert.ok(!JSON.stringify(rows).includes(secret))
    return true
  })
  await assert.rejects(save(consent), /changed/)
  assert.deepEqual((await get('wren')).order, [])
  await save(change(await get()))
  assert.deepEqual((await get()).order, [])
  assert.ok(!(await run()).ok)
})

test('a single saved turn survives restart, tries in order, reports and meters the actual model and keeps overrides', async t => {
  const { get, save, run, sent, script, id, change, mac } = await setup(t)
  await save(change(await get(), id('plum'), id('pear')))
  await mac.again()
  script.respond = model => model === 'apple' ? reject() : model === 'plum' ? reject(400, 'model_not_found') : answer()
  const reply = await run()
  assert.equal(reply.ok, true, reply.error)
  assert.deepEqual(sent.map(s => s.model), ['apple', 'plum', 'pear'])
  const rows = mac.host().store.messages(reply.sid)
  assert.equal(rows.filter(r => r.role === 'user').length, 1)
  assert.equal(rows.find(r => r.usage)?.usage?.by, id('pear'))
  assert.ok(rows.some(r => r.id.startsWith('notice-') && r.text.includes(id('pear'))))
  const report = mac.host().spending.report(profile, 0)
  assert.equal(report.models.find(m => m.model === id('pear'))?.input, 1000)
  assert.equal(report.models.find(m => m.model === id('plum'))?.input, 0)
  assert.equal(mac.host().bots.get(profile)?.model?.model, 'apple')
  assert.equal(mac.host().store.getChat(reply.sid)?.model, '')
  assert.equal((await run(id('apple'))).ok, false)
  assert.ok(!sent.at(-1)?.body.includes('Fallback model'))
  await mac.host().request('sessions.patch', { key: reply.sid, model: id('apple') }, localPrincipal)
  assert.equal((await run()).ok, false)
  assert.deepEqual(sent.slice(3).map(s => s.model), ['apple', 'apple'])
})

test('provider consent expires on endpoint, credential, revision or access changes, even mid-dialog', async t => {
  const { get, save, run, sent, id, change, mac, connect } = await setup(t)
  const other = await connect('https://grove.example.com/v1')
  const backup = other + '/pear'
  const first = change(await get(), backup)
  await assert.rejects(save(first, async () => { await connect('https://new.example.com/v1', other); return true }), /changed/)
  await save(change(await get(), backup))
  await connect('https://new.example.com/v1', other, 'different-key-9999')
  assert.ok((await get()).stale)
  assert.ok(!(await run()).ok)
  await save(change(await get(), backup))
  await connect('https://new.example.com/other/v1', other)
  assert.ok(!(await run()).ok)
  assert.deepEqual(sent.map(s => s.model), ['apple', 'apple'])
  await assert.rejects(save(change(await get(), id('pear')), async () => { mac.flags.readOnly = true; return true }), /read-only/)
  mac.flags.readOnly = false
  mac.host().bots.save(profile, mac.host().bots.get(profile)!.revision, { access: 'full' })
  assert.deepEqual((await get()).order, [])
})

test('a local default cannot fall back to a cloud model or another machine', async t => {
  const { get, save, run, id, change, connect, sent, script } = await setup(t, true)
  await connect(address)
  const settings = await get()
  assert.ok(settings.localOnly && settings.requireLocal)
  assert.deepEqual(settings.models.map(m => m.id), [id('pear'), id('plum')])
  await assert.rejects(save({ ...change(settings, id('pear')), localOnly: false }), /different/)
  await save(change(settings, id('pear')))
  assert.ok((await run()).ok)
  assert.ok(sent.every(s => s.origin === 'http://127.0.0.1:51000'))
  script.cloud = true
  assert.ok(!(await run()).ok)
  assert.deepEqual(sent.map(s => s.model), ['apple', 'pear', 'apple'])
  assert.ok((await get()).stale)
})

test('never bypass a spending limit, a missing fallback price or a provider account refusal', async t => {
  const { get, save, run, sent, script, id, change, mac } = await setup(t)
  await save(change(await get(), id('pear')))
  for (const [status, code] of [[429, 'insufficient_quota'], [429, 'plan_limit'], [403, 'not_found'], [401, 'authentication_error'], [429, 'content_policy']] as const) {
    script.respond = () => reject(status, code)
    assert.ok(!(await run()).ok)
  }
  script.respond = model => model === 'apple' ? reject() : answer()
  const ledger = mac.host().spending
  const revision = () => ledger.report(profile, 0).revision
  const price = { input: 10, output: 20 }
  ledger.save(revision(), { kind: 'price', model: id('apple'), price })
  ledger.save(revision(), { kind: 'limits', agentId: profile, daily: 0.01, monthly: null })
  assert.match((await run()).error!, /prices/)
  ledger.save(revision(), { kind: 'price', model: id('pear'), price })
  assert.ok((await run()).ok)
  assert.match((await run()).error!, /daily spending/)
  assert.deepEqual(sent.map(s => s.model), [...Array(7).fill('apple'), 'pear'])
})

test('no handoff after a streamed answer or a tool, even on a later 429', async t => {
  const { get, save, run, sent, script, id, change, mac } = await setup(t)
  await save(change(await get(), id('pear')))
  script.respond = () => new Response('data: {"choices":[{"index":0,"delta":{"content":"Half"}}]}\n\ndata: {"error":{"code":429}}\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
  assert.ok(!(await run()).ok)
  assert.equal(sent.length, 1)
  script.respond = () => sent.length === 2 ? Response.json({
    choices: [{ message: { role: 'assistant', tool_calls: [{ id: 'one', type: 'function', function: { name: 'tasks_list', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
  }) : reject()
  const end = await run()
  assert.ok(!end.ok)
  assert.deepEqual(sent.map(s => s.model), ['apple', 'apple', 'apple'])
  assert.equal(mac.host().store.messages(end.sid).filter(m => m.role === 'tool').length, 1)
})

test('paired iPhone and iPad share order, require confirmation and reject stale, barred and window writes', async t => {
  const { mac, id, change, get, run } = await setup(t)
  const pair = async (family: string) => new FakePhone(family).pair((await mac.ask({ action: 'addPhone' })).phoneCode!.code)
  const phone = await pair('iPhone'), pad = await pair('iPad')
  const method = 'hq.fallbacks.save'
  const fields = { agentId: profile }
  const read = () => phone.request<FallbackSettings>('hq.fallbacks.get', fields)
  const params = { ...fields, ...change(await read(), id('pear')) }
  await assert.rejects(phone.request(method, params), (e: unknown) => e instanceof PhoneRefused && e.code === 'CONFIRM_REQUIRED')
  await phone.request(method, { ...params, confirm: true })
  await assert.rejects(pad.request(method, { ...params, confirm: true }), /changed/)
  assert.deepEqual((await pad.request<FallbackSettings>('hq.fallbacks.get', fields)).order, [id('pear')])
  assert.deepEqual((await get()).order, [id('pear')])
  assert.ok((await run()).ok)
  await assert.rejects(mac.host().request(method, { ...params, confirm: true }, localPrincipal), /unknown method/)
  mac.host().bots.save(profile, mac.host().bots.get(profile)!.revision, { access: 'full' })
  await assert.rejects(phone.request(method, { ...fields, ...change(await read(), id('pear')), confirm: true }), /Full access/)
})

test('a chat can use an approved second account on a 503 and shows the model on a paired iPad and in desktop history', async t => {
  const { mac, get, change, save, connect, script, sent } = await setup(t)
  const provider = await connect('https://grove.example.com/v1')
  const model = provider + '/pear'
  await save(change(await get(), model))
  script.respond = name => name === 'apple' ? reject(503, 'model_unavailable') : answer()
  const phone = await new FakePhone('iPad').pair((await mac.ask({ action: 'addPhone' })).phoneCode!.code)
  const desktop = mac.service.client(() => {})
  t.after(() => desktop.close())
  await desktop.roster({})
  const sid = 'agent:otto:main'
  await desktop.open({ profile, sid })
  const turn = { id: 'check-fruit', text: 'Check fruit', profile, sid, files: [] }
  await desktop.send(turn)
  const final = await phone.event('chat', event => event.state === 'final')
  assert.ok(JSON.stringify(final.message).includes(model))
  assert.deepEqual(sent.map(s => s.origin), ['https://orchard.example.com', 'https://grove.example.com'])
  assert.ok((await desktop.open({ profile, sid })).rows.some(row => row.text?.includes(model)))
  await mac.host().request('chat.send', { sessionKey: sid, idempotencyKey: turn.id, message: turn.text }, localPrincipal)
  assert.equal(sent.length, 2)
  assert.equal(mac.host().spending.report(profile, 0).unknown, 2) // 503 and an unpriced success
})

test('a key replaced during fallback spending admission blocks even the first byte of the request', async t => {
  const { mac, get, change, save, run, connect, sent } = await setup(t)
  const where = 'https://grove.example.com/v1'
  const provider = await connect(where)
  await save(change(await get(), provider + '/pear'))
  const ledger = mac.host().spending, begin = ledger.begin.bind(ledger)
  let rotated = false
  ledger.begin = async (bot, model, signal) => {
    const finish = await begin(bot, model, signal)
    if (model === provider + '/pear') {
      await connect(where, provider, 'other-account-9999')
      rotated = true
    }
    return finish
  }
  const end = await run()
  assert.ok(rotated)
  assert.match(end.error!, /changed/)
  assert.deepEqual(sent.map(s => s.model), ['apple'])
  assert.equal(ledger.report(profile, 0).unknown, 0)
})

test('turning off fallbacks during a rejection prevents another account from seeing the turn', async t => {
  const { get, save, run, sent, script, id, change } = await setup(t)
  await save(change(await get(), id('pear')))
  const off = change(await get())
  script.respond = async () => {
    await save(off)
    return reject()
  }
  assert.ok(!(await run()).ok)
  assert.deepEqual(sent.map(s => s.model), ['apple'])
})

test('Stop wins a race with a clean rate limit and never starts a fallback', async t => {
  const { mac, get, save, run, sent, script, id, change } = await setup(t)
  await save(change(await get(), id('pear')))
  let started!: () => void, finish!: (reply: Response) => void
  const waiting = new Promise<void>(done => { started = done })
  script.respond = () => new Promise<Response>(done => { finish = done; started() })
  const reply = run()
  await waiting
  await mac.host().request('chat.abort', { sessionKey: 'agent:otto:main' }, localPrincipal)
  finish(reject())
  assert.ok((await reply).stopped)
  assert.deepEqual(sent.map(s => s.model), ['apple'])
})
