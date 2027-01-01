import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { makeCertificate, pinOf } from '../electron/hqHost/certificate'
import { addressesOf, mayCall, type Interfaces } from '../electron/hqHost/phones'
import type { PhoneOptions } from '../electron/hqHost/service'
import { fakeMac, FakePhone, plainCipher, readCode } from './support/fake-phone'

const main = 'agent:otto:main'

async function setup(t: TestContext, options: Partial<PhoneOptions> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-door-')))
  const dialogs: { kind: string; number: string; signal: AbortSignal; answer(yes: boolean): void }[] = []
  const mac = await fakeMac(root, {
    confirm: (kind, number, signal) => new Promise((answer) => dialogs.push({ kind, number, signal, answer })),
    confirmFull: async () => true, ...options,
  }, { ...plainCipher }, 5)
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const code = async () => (await mac.ask({ action: 'addPhone' })).phoneCode!
  /** Scans a new code and is allowed. */
  const pair = async (phone = new FakePhone()) => {
    const made = await code()
    const before = dialogs.length
    const line = await phone.pair(made.code, () => dialogs[before]?.answer(true))
    const { port, tlsFingerprint: pin, macId } = readCode(made.code)
    return { phone, line, to: { port, pin }, macId, code: made }
  }
  const phones = async () => (await mac.ask({ action: 'phones' })).phones!
  return { ...mac, mac, dialogs, code, pair, phones }
}

test('The certificate is one that iOS and Node read, for a server only', () => {
  const at = Date.parse('2026-12-29T10:00:00Z')
  const made = makeCertificate(['studio.local', 'hq-1234abcd.local'], at)
  const cert = new X509Certificate(made.cert)
  assert.equal(cert.subjectAltName, 'DNS:studio.local, DNS:hq-1234abcd.local')
  assert.deepEqual(cert.keyUsage, ['1.3.6.1.5.5.7.3.1'])
  assert.equal(cert.ca, false)
  assert.equal(cert.verify(cert.publicKey), true)
  assert.equal(cert.publicKey.asymmetricKeyDetails?.namedCurve, 'prime256v1')
  assert.equal(cert.checkHost('studio.local'), 'studio.local')
  assert.equal(Date.parse(cert.validFrom), at - 86_400_000)
  assert.equal(new Date(cert.validTo).getUTCFullYear(), 2036)
  assert.match(pinOf(made.cert), /^[0-9a-f]{64}$/)
  assert.equal(pinOf(made.cert), cert.fingerprint256.replaceAll(':', '').toLowerCase())
  // Past 2049 the dates are written another way.
  assert.equal(new Date(new X509Certificate(makeCertificate(['a.local'], Date.parse('2045-01-01')).cert).validTo).getUTCFullYear(), 2055)
  for (let i = 0; i < 40; i++) new X509Certificate(makeCertificate(['a.local'], at).cert)
})

const mac: Interfaces = {
  lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
  en0: [{ address: 'fe80::1', netmask: 'ffff::', family: 'IPv6', internal: false }, { address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  en5: [{ address: '203.0.113.9', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  en6: [{ address: '100.64.1.5', netmask: '255.192.0.0', family: 'IPv4', internal: false }],
  en7: [{ address: '169.254.3.3', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
  bridge100: [{ address: '192.168.64.1', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  utun4: [{ address: '100.101.102.103', netmask: '255.255.255.255', family: 'IPv4', internal: false }],
}
test('Only home and Tailscale addresses go into a code', () => {
  assert.deepEqual(addressesOf('studio', mac), [
    { address: 'studio.local', kind: 'name' }, { address: '192.168.1.20', kind: 'home' }, { address: '100.101.102.103', kind: 'tailscale' },
  ])
  assert.deepEqual(addressesOf('', { lo0: mac.lo0 }), [])
  assert.deepEqual(addressesOf('', {}, true), [{ address: '127.0.0.1', kind: 'home' }])
})
test('A caller from outside is not let near', () => {
  const home = '192.168.1.20'
  for (const from of ['192.168.1.30', '10.2.3.4', '172.16.0.1', '172.31.9.9', '169.254.8.8', '127.0.0.1']) assert.equal(mayCall(from, home, mac), true, from)
  for (const from of ['8.8.8.8', '172.32.0.1', '192.169.1.1', '100.100.1.1', '::1', '2001:db8::1', '', undefined, '1.2.3', '300.1.1.1'])
    assert.equal(mayCall(from, home, mac), false, String(from))
  assert.equal(mayCall('100.100.1.1', '100.101.102.103', mac), true)
  // Some providers use Tailscale's numbers for everyone.
  assert.equal(mayCall('100.64.1.6', '100.64.1.5', mac), false)
  assert.equal(mayCall('203.0.113.50', '203.0.113.9', mac), true)
  assert.equal(mayCall('203.0.114.50', '203.0.113.9', mac), false)
  assert.equal(mayCall('8.8.8.8', home, { en0: [{ address: home, netmask: '0.0.0.0', family: 'IPv4', internal: false }] }), false)
})

test('Phones are off, and nothing is made, until the person adds one', async (t) => {
  const s = await setup(t)
  assert.deepEqual(await s.phones(), { supported: true, on: false, mac: 'Studio Mac', addresses: [{ address: '127.0.0.1', kind: 'home' }], phones: [] })
  assert.deepEqual(readdirSync(join(s.data, 'hq-host')).filter((name) => /phone|certificate/.test(name)), [])
  assert.equal(s.mac.service['door'], undefined)
})

test('A phone pairs with the number the Mac asks about, then chats and comes back', async (t) => {
  const s = await setup(t)
  const made = await s.code()
  const setupCode = readCode(made.code)
  assert.deepEqual(Object.keys(setupCode).sort(), ['bootstrapToken', 'expiresAtMs', 'host', 'macId', 'macName', 'port', 'product', 'routes', 'tls', 'tlsFingerprint', 'url'])
  assert.equal(setupCode.url, `wss://127.0.0.1:${setupCode.port}`)
  assert.deepEqual(setupCode.routes, [`127.0.0.1:${setupCode.port}`])
  assert.equal(setupCode.bootstrapToken.length, 43)
  assert.equal(setupCode.expiresAtMs, made.expires)
  const state = async () => (await s.ask({ action: 'phoneCode', id: made.id })).phoneCodeState!
  assert.equal((await state()).state, 'waiting')

  const phone = new FakePhone('iPad')
  const to = { port: setupCode.port, pin: setupCode.tlsFingerprint }
  const numbers = new Set<string>()
  const pairing = phone.pair(made.code, (number) => numbers.add(number))
  while (!s.dialogs.length || !numbers.size) await new Promise((next) => setTimeout(next, 5))
  assert.equal((await state()).state, 'asking')
  // Far more tries than a stranger gets, because this phone is only waiting.
  await new Promise((next) => setTimeout(next, 400))
  assert.deepEqual([...numbers], [s.dialogs[0].number])
  assert.match(s.dialogs[0].number, /^\d{6}$/)
  assert.equal(s.dialogs[0].kind, 'iPad')
  assert.equal(s.dialogs.length, 1)
  s.dialogs[0].answer(true)
  const line = await pairing
  assert.equal((await state()).state, 'added')
  assert.equal((await state()).phone?.name, 'iPad')

  const hello = phone.hello as { type: string; server: { product: string }; features: { methods: string[]; events: string[] }; phone: object; auth: Record<string, unknown> }
  assert.equal(hello.type, 'hello-ok')
  assert.equal(hello.server.product, 'hq')
  assert.deepEqual(hello.phone, { macId: setupCode.macId, macName: 'Studio Mac', routes: setupCode.routes, readOnly: false, full: false })
  assert.ok(hello.features.methods.includes('hq.phone.info') && hello.features.methods.includes('agents.create') && !hello.features.methods.includes('agents.files.set'))
  assert.ok(hello.features.events.includes('tick'))
  assert.equal(hello.auth.role, 'operator')
  assert.ok(!(hello.auth.scopes as string[]).includes('operator.admin'))
  assert.equal(phone.token?.length, 43)

  assert.deepEqual((await line.request<{ agents: { id: string }[] }>('agents.list')).agents.map((bot) => bot.id), ['otto', 'wren'])
  assert.deepEqual(await line.request('hq.phone.info'), hello.phone)
  await line.request('chat.send', { sessionKey: main, message: 'Good morning', idempotencyKey: 'one' })
  await line.event('chat', (p) => p.state === 'final')
  assert.match(JSON.stringify(await line.request('chat.history', { sessionKey: main })), /You said: Good morning/)

  const [row] = (await s.phones()).phones
  assert.deepEqual([row.here, row.full, row.kind], [true, false, 'iPad'])
  line.close()
  const again = await phone.back(to)
  assert.equal((phone.hello?.auth as Record<string, unknown>).deviceToken, undefined)
  await again.request('agents.list')
})

test('A closed HQ comes back with the same certificate, and lets the phone in again', async (t) => {
  const s = await setup(t)
  const { phone, line, to } = await s.pair()
  await s.mac.again()
  await line.until(() => line.closed !== undefined)
  while (!s.mac.service['door']) await new Promise((next) => setTimeout(next, 5))
  const list = await s.phones()
  assert.equal(list.on, true)
  assert.equal(list.phones.length, 1)
  await (await phone.back({ port: s.mac.service['door']!.port, pin: to.pin })).request('agents.list')
  // A sealed file of its own, for this person only.
  assert.equal(statSync(join(s.data, 'hq-host', 'mac-certificate')).mode & 0o777, 0o600)
  assert.ok(!readFileSync(join(s.data, 'hq-host', 'phones'), 'utf8').includes(phone.token!))
})

test('Turning phones off closes every connection and keeps the list', async (t) => {
  const s = await setup(t)
  const { phone, line, to } = await s.pair()
  assert.equal((await s.ask({ action: 'phonesOn', on: false })).phones?.on, false)
  await line.until(() => line.closed !== undefined)
  await assert.rejects(phone.back(to))
  const { phones } = await s.ask({ action: 'phonesOn', on: true })
  assert.deepEqual([phones?.on, phones?.problem, phones?.phones.length], [true, undefined, 1])
  await phone.back({ port: s.mac.service['door']!.port, pin: to.pin })
})

test('A phone hears of a new address, a new name and read-only, once each', async (t) => {
  const now = { interfaces: {} as Interfaces, name: 'Studio Mac' }
  const s = await setup(t, { interfaces: () => now.interfaces, macName: () => now.name })
  const { line, to } = await s.pair()
  now.interfaces = { en0: mac.en0 }
  now.name = 'Studio\u202e Mac 2'
  await s.phones()
  await s.phones()
  const told = await line.event('hq.phone.info')
  assert.deepEqual([told.macName, told.routes], ['Studio Mac 2', [`192.168.1.20:${to.port}`, `127.0.0.1:${to.port}`]])
  s.flags.readOnly = true
  s.mac.service.halt()
  assert.equal((await line.event('hq.phone.info', (p) => p.readOnly === true)).macName, 'Studio Mac 2')
  assert.equal(line.events.filter((one) => one.event === 'hq.phone.info').length, 2)
  await assert.rejects(line.request('chat.send', { sessionKey: main, message: 'Hello', idempotencyKey: 'x' }), { code: 'READ_ONLY' })
  await line.request('chat.history', { sessionKey: main })
  await assert.rejects(s.ask({ action: 'addPhone' }), /read-only/)
  const [{ id }] = (await s.phones()).phones
  await assert.rejects(s.ask({ action: 'phoneFull', id, full: true }), /read-only/)
  assert.deepEqual((await s.ask({ action: 'removePhone', id })).phones?.phones, [])
})

test('Another app in the way is said plainly, and HQ never moves', async (t) => {
  const other = createServer()
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
  t.after(() => other.close())
  const s = await setup(t, { port: (other.address() as AddressInfo).port })
  await assert.rejects(s.ask({ action: 'addPhone' }), /Another app on this Mac/)
  // Nobody could call yet, so HQ doesn't keep trying.
  await new Promise((next) => setTimeout(next, 5))
  assert.equal((await s.phones()).problem, undefined)
  assert.equal(s.mac.service['doorAgain']?.hasRef(), false)
  s.mac.service['phones']!['save']({ phones: [{ id: 'one', device: 'a'.repeat(64), token: 'b'.repeat(64), name: 'iPhone', kind: 'iPhone', added: Date.now(), full: false }] })
  await s.ask({ action: 'phonesOn', on: true })
  const { on, problem } = await s.phones()
  assert.equal(on, true)
  assert.match(problem!, /Quit it/)
  await new Promise((done) => other.close(done))
  assert.equal((await s.ask({ action: 'phonesOn', on: true })).phones?.problem, undefined)
  assert.ok(s.mac.service['door'])
})

test('Renaming keeps hidden characters out, and full access needs the person', async (t) => {
  let yes = false
  const names: string[] = []
  const s = await setup(t, { confirmFull: async (name) => (names.push(name), yes) })
  await s.pair()
  const [{ id }] = (await s.phones()).phones
  assert.equal((await s.ask({ action: 'renamePhone', id, name: ' Otto’s\u202e  phone\n' })).phones?.phones[0].name, 'Otto’s phone')
  await assert.rejects(s.ask({ action: 'renamePhone', id, name: '\u200b ' }), /Name this phone/)
  await assert.rejects(s.ask({ action: 'phoneFull', id, full: true }), /Nothing changed/)
  assert.equal((await s.phones()).phones[0].full, false)
  yes = true
  assert.equal((await s.ask({ action: 'phoneFull', id, full: true })).phones?.phones[0].full, true)
  assert.deepEqual(names, ['Otto’s phone', 'Otto’s phone'])
  assert.equal((await s.ask({ action: 'phoneFull', id, full: false })).phones?.phones[0].full, false)
  await assert.rejects(s.ask({ action: 'phoneFull', id: 'nobody', full: true }), /no longer/)
})

test('a paired phone cannot promote itself, and revocation beats a late Mac approval', async (t) => {
  function ask() {
    let resolve!: (answer: (allowed: boolean) => void) => void
    const promise = new Promise<(allowed: boolean) => void>((ready) => { resolve = ready })
    return { resolve, promise }
  }
  let decision = ask()
  const s = await setup(t, { confirmFull: () => new Promise((resolve) => decision.resolve(resolve)) })
  const { line } = await s.pair()
  const [{ id }] = (await s.phones()).phones
  const request = () => line.request('hq.phone.full', { on: true, confirm: true })
  const refused = assert.rejects(request(), /Settings/)
  const deny = await decision.promise
  deny(false)
  await refused
  assert.equal((await s.phones()).phones[0].full, false)
  decision = ask()
  const late = assert.rejects(request(), /Settings/)
  const allow = await decision.promise
  await s.ask({ action: 'phoneFull', id, full: false })
  allow(true)
  await late
  assert.equal((await s.phones()).phones[0].full, false)
})

test('A Mac that wakes makes its phones dial again, and a reply it was in goes on', async (t) => {
  const s = await setup(t)
  const { phone, line, to } = await s.pair()
  await line.request('chat.send', { sessionKey: main, message: 'slow please', idempotencyKey: 'nap' })
  await line.event('chat', (p) => p.state === 'delta')
  s.mac.service.phoneSleep()
  s.mac.service.phoneWake()
  await line.until(() => line.closed !== undefined)
  const back = await phone.back(to)
  assert.equal((await back.event('chat', (p) => p.state === 'final')).runId, 'nap')
  assert.equal(s.model.runs.length, 1)
})

test('Phones are not offered where they aren’t supported', async (t) => {
  const s = await setup(t)
  const other = new (Object.getPrototypeOf(s.mac.service).constructor)({ ...s.mac.service['deps'], platform: 'linux' }) as typeof s.mac.service
  const ask = (q: Parameters<typeof other.request>[0]) => other.request(q, async () => undefined)
  assert.equal((await ask({ action: 'phones' })).phones?.supported, false)
  await assert.rejects(ask({ action: 'removePhone', id: 'x' }), /aren’t supported/)
  assert.equal(existsSync(join(s.data, 'hq-host', 'phones')), false)
})
