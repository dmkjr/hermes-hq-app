import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HostAlerts } from '../electron/hqHost/alerts'
import { fakeMac, FakePhone, PhoneRefused, readCode } from './support/fake-phone'

// Models & keys from a paired phone, over the real connection. No provider is real.

type Fields = Record<string, any>
const secret = 'sk-made-up-key-0000007777'
const other = 'sk-made-up-key-0000008888'
const server = 'https://models.example.com/v1'
const refused = (code: string) => (error: unknown) => error instanceof PhoneRefused && error.code === code

async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-phone-providers-')))
  const told: string[] = [], heard: [string, Fields][] = [], sent: { url: string; key: string | null }[] = []
  const alerts = new HostAlerts({
    preferences: () => undefined, mutedUntil: () => Date.now() + 1e9, name: (id) => id, followed: () => true, watched: () => true,
    send: () => assert.fail('an ordinary alert'), clear: () => {}, tell: (title, detail) => void told.push(title + ': ' + detail),
  })
  // What a provider answers. `wait` holds the answer back.
  const web = { wait: undefined as Promise<void> | undefined }
  const fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input)), headers = new Headers(init?.headers)
    sent.push({ url: url.href, key: headers.get('authorization') })
    await web.wait
    if (url.host.startsWith('127.') || url.host === 'closed.example.com') throw TypeError('fetch failed')
    if (headers.get('authorization')?.endsWith('wrong-key-123456')) return Response.json({ error: { message: 'Incorrect key ' + headers.get('authorization') } }, { status: 401 })
    if (url.pathname.endsWith('/api/tags')) return Response.json({ models: [{ name: 'garden:8b', model: 'garden:8b', modified_at: '2026-01-01T00:00:00Z' }] })
    return Response.json({ data: [{ id: 'gpt-6.2-sol', created: 1 }] })
  }) as typeof globalThis.fetch
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, {
    fetch, events: (event, payload) => { heard.push([event, payload]); alerts.receive(event, payload) },
  })
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const pair = async (family = 'iPhone') => {
    const { phoneCode } = await mac.ask({ action: 'addPhone' })
    const phone = new FakePhone(family)
    const line = await phone.pair(phoneCode!.code)
    const { port, tlsFingerprint: pin } = readCode(phoneCode!.code)
    const said: unknown[] = []
    const ask = async (method: string, params: Fields = {}) => {
      try {
        const reply = await line.request<Fields>('hq.providers.' + method, params)
        said.push(reply)
        return reply
      } catch (error) {
        said.push((error as PhoneRefused).error)
        throw error
      }
    }
    return { phone, line, ask, said, to: { port, pin } }
  }
  const access = async (level: 'ask' | 'full') => {
    const { bot } = await mac.ask({ action: 'bot', profile: 'wren' })
    await mac.ask({ action: 'saveBot', profile: 'wren', revision: bot!.revision, change: { access: level } })
  }
  const listed = async () => (await mac.ask({ action: 'status' })).status!.providers
  return { mac, told, heard, sent, web, pair, access, listed }
}

test('a phone adds a key, and nothing ever brings it back', async (t) => {
  const s = await setup(t)
  const one = await s.pair(), two = await s.pair('iPad')
  const before = await one.ask('list')
  assert.equal(before.storage && before.canChange, true)
  assert.deepEqual(before.providers.map((p: Fields) => [p.id, p.state, p.saved]), [
    ['anthropic', 'off', false], ['openai', 'off', false], ['openrouter', 'off', false], ['codex', 'ready', false], ['ollama', 'off', false], ['lmstudio', 'off', false],
  ])
  await assert.rejects(one.ask('connect', { provider: 'openai', key: 'wrong-key-123456' }), refused('SIGN_IN'))
  assert.equal((await s.listed()).find((p) => p.id === 'openai')!.state, 'off')

  const { provider } = await one.ask('connect', { provider: 'openai', key: secret })
  assert.deepEqual(provider, { id: 'openai', name: 'OpenAI', kind: 'key', hint: '7777', state: 'ready', saved: true })
  // The other phone and the Mac hear of it.
  assert.deepEqual(await two.line.event('hq.providers.changed'), {})
  await two.line.event('agents.changed', (p) => p.action === 'updated')
  assert.deepEqual(s.told, ['Models & keys: iPhone added OpenAI.'])
  assert.ok(![...one.line.events, ...two.line.events].some(({ event }) => event === 'hq.access.changed'))

  // A new key over a saved one, and taking it away.
  await assert.rejects(one.ask('connect', { provider: 'openai', key: other }), refused('CONFIRM_REQUIRED'))
  assert.equal((await one.ask('connect', { provider: 'openai', key: other, confirm: true })).provider.hint, '8888')
  await assert.rejects(one.ask('disconnect', { provider: 'openai' }), refused('CONFIRM_REQUIRED'))
  const { providers } = await one.ask('disconnect', { provider: 'openai', confirm: true })
  assert.deepEqual(providers.filter((p: Fields) => p.saved), [])
  // Nothing was saved, so nothing happens.
  await one.ask('disconnect', { provider: 'anthropic' })
  assert.deepEqual(s.told.slice(1), ['Models & keys: iPhone changed OpenAI.', 'Models & keys: iPhone removed OpenAI.'])

  const everything = JSON.stringify([one.said, one.line.events, two.line.events, s.heard, s.told, s.mac.logs])
  for (const key of [secret, other, 'wrong-key-123456']) assert.ok(!everything.includes(key))
})

test('Codex and Claude Code are listed, and signing in stays on the Mac', async (t) => {
  const s = await setup(t)
  const { ask, said } = await s.pair()
  for (const provider of ['codex', 'claude-code']) {
    await assert.rejects(ask('connect', { provider, key: secret, confirm: true }), refused('INVALID_REQUEST'))
    await assert.rejects(ask('rename', { provider, name: 'Mine', confirm: true }), refused('INVALID_REQUEST'))
    await assert.rejects(ask('disconnect', { provider, confirm: true }), refused('INVALID_REQUEST'))
  }
  await ask('list', { refresh: true })
  for (const wrong of [{}, { provider: 7 }, { provider: '__proto__' }, { provider: 'custom-zz' }, { provider: 'openai', key: { a: 1 } }, { provider: 'openai', confirm: 'yes' }, { provider: 'openai', key: 'x'.repeat(9000) }])
    await assert.rejects(ask('connect', wrong), refused('INVALID_REQUEST'), JSON.stringify(wrong).slice(0, 60))
  await assert.rejects(ask('connect', { provider: 'custom', address: 'http://example.com', confirm: true }), refused('INVALID_REQUEST'))
  // “This Mac” would be the wrong device on a phone.
  assert.ok(JSON.stringify(said).includes('your Mac') && !JSON.stringify(said).includes('this Mac'))
  assert.deepEqual([s.told, s.sent.filter((one) => !one.url.includes('127.0.0.1'))], [[], []])
})

test('a server of the person’s own: confirmed, named with its address, and renamed without ending a reply', async (t) => {
  const s = await setup(t)
  const { ask } = await s.pair()
  for (const [method, params] of [['connect', { provider: 'custom', address: server }], ['connect', { provider: 'ollama', address: 'https://models.example.com' }]] as const)
    await assert.rejects(ask(method, params), refused('CONFIRM_REQUIRED'))
  const { provider } = await ask('connect', { provider: 'custom', address: server, key: secret, name: 'OpenAI', confirm: true })
  assert.deepEqual([provider.kind, provider.address, provider.hint, provider.saved], ['custom', server, '7777', true])
  // A name can say anything, so the Mac also says where it is.
  assert.deepEqual(s.told, ['Models & keys: iPhone added OpenAI (models.example.com).'])
  await ask('connect', { provider: 'ollama', address: server, confirm: true })
  assert.equal(s.told.pop(), 'Models & keys: iPhone added Ollama (models.example.com).')
  const { id } = provider
  const driver = s.mac.service['sources']!.get(id)
  await assert.rejects(ask('rename', { provider: id, name: 'Garden' }), refused('CONFIRM_REQUIRED'))
  await assert.rejects(ask('rename', { provider: id, name: ' \u200b ', confirm: true }), refused('INVALID_REQUEST'))
  assert.equal((await ask('rename', { provider: id, name: 'Garden', confirm: true })).provider.name, 'Garden')
  assert.equal(s.told.at(-1), 'Models & keys: iPhone renamed OpenAI (models.example.com) “Garden”.')
  assert.equal(s.mac.service['sources']!.get(id), driver, 'a rename keeps what is running')
  assert.equal((await s.listed()).find((p) => p.id === id)!.hint, '7777')

  // The key never follows to another address.
  s.sent.length = 0
  await ask('connect', { provider: id, address: 'https://other.example.com/v1', confirm: true })
  assert.deepEqual(s.sent.filter((one) => one.url.includes('example.com')).map((one) => one.key), [null])
  await ask('disconnect', { provider: id, confirm: true })
  await assert.rejects(ask('rename', { provider: id, name: 'Back', confirm: true }), refused('INVALID_REQUEST'))
})

test('while a Bot has Full access only a phone with that right changes what is saved', async (t) => {
  const s = await setup(t)
  const { ask, line } = await s.pair()
  await ask('connect', { provider: 'openai', key: secret })
  await s.access('full')
  assert.equal((await ask('list')).canChange, false)
  for (const [method, params] of [
    ['connect', { provider: 'openai', key: other }], ['connect', { provider: 'custom', address: server }], ['disconnect', { provider: 'openai' }],
    ['connect', { provider: 'ollama', address: 'https://models.example.com' }], ['rename', { provider: 'custom-00000000', name: 'x' }],
  ] as const)
    await assert.rejects(ask(method, { ...params, confirm: true }), refused('FULL_ACCESS'), method)
  // One that is new takes nothing from that Bot.
  assert.equal((await ask('connect', { provider: 'anthropic', key: 'sk-ant-made-up-0000009999' }).catch((e) => e)).code, undefined)
  await line.request('hq.phone.full', { on: true, confirm: true })
  assert.equal((await ask('list')).canChange, true)
  await ask('disconnect', { provider: 'openai', confirm: true })
})

test('a phone that was removed, a read-only Mac or a change on the Mac during the check saves nothing', async (t) => {
  const s = await setup(t)
  const first = await s.pair()
  const during = async (phone: typeof first, params: Fields, act: () => unknown) => {
    let go = () => {}
    s.web.wait = new Promise((done) => (go = done))
    const before = s.sent.length
    const asked = phone.ask('connect', params).then(() => 'saved', (error) => error.code ?? error.message)
    while (s.sent.length === before) await new Promise((next) => setTimeout(next, 2))
    await act()
    go()
    s.web.wait = undefined
    return asked
  }
  assert.equal(await during(first, { provider: 'openai', key: secret }, () => (s.mac.flags.readOnly = true)), 'READ_ONLY')
  await assert.rejects(first.ask('connect', { provider: 'openai', key: secret }), refused('READ_ONLY'))
  assert.equal((await first.ask('list')).providers.length, 6)
  s.mac.flags.readOnly = false
  // Another access while a server is checked.
  assert.equal(await during(first, { provider: 'custom', address: server, confirm: true }, () => s.access('full')), 'FULL_ACCESS')
  await s.access('ask')
  const kept = s.mac.service['sources']!
  assert.equal(await during(first, { provider: 'openai', key: secret }, () => kept['write']({ version: 1, providers: { openai: { key: other } } })), 'CONFLICT')
  assert.equal((await s.listed()).find((p) => p.id === 'openai')!.hint, '8888')
  const [{ id }] = (await s.mac.ask({ action: 'phones' })).phones!.phones
  assert.notEqual(await during(first, { provider: 'openrouter', key: secret }, () => s.mac.ask({ action: 'removePhone', id })), 'saved')
  await new Promise((next) => setTimeout(next, 50))
  assert.equal((await s.listed()).find((p) => p.id === 'openrouter')!.state, 'off')
  assert.deepEqual(s.told, [])
})

test('a change on the Mac reaches the phones too', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  await s.mac.ask({ action: 'connect', provider: 'openai', key: secret })
  await line.event('hq.providers.changed')
  line.events.length = 0
  await s.mac.ask({ action: 'disconnect', provider: 'openai' })
  await line.event('hq.providers.changed')
  assert.deepEqual(s.told, [])
})
