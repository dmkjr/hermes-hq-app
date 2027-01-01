import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect, Server, type ListenOptions, type Socket } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { provision, serviceRoot, type Machine } from '../electron/hqHost/dedicated'
import { control, serve } from '../electron/hqHost/dedicatedControl'
import { dedicatedUnit } from '../electron/hqHost/dedicatedUnit'
import { preferenceResults } from '../src/settingsSearch'
import type { HostInfo } from '../src/shared/types'
import { dedicatedAddress, dedicatedCaller, type Interfaces } from '../electron/hqHost/phones'
import { FakePhone, PhoneLine, readCode } from './support/fake-phone'

const serviceAccount = { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'Requires an unprivileged POSIX account' }
const address = '100.74.80.9'
const row = (address: string) => ({ address, family: 'IPv4' as const, internal: false, netmask: '255.255.255.255' })
const linux = { tailscale0: [row(address)], eth0: [row('203.0.113.4')] }
const mac = { utun7: [row(address)], en0: [row('192.168.1.2')] }
const plan = { action: 'init', provider: 'anthropic', model: 'claude-opus-9', key: 'sk-ant-fictional-0027', name: 'Otto' } as const
const password = 'a fictional spring garden'
const sessionKey = 'agent:otto:main'

function fixture(t: TestContext, platform: NodeJS.Platform = 'linux') {
  // Stay below the Unix socket path limit even on macOS.
  const home = mkdtempSync(join(process.cwd(), '.dedicated-'))
  let network: Interfaces = {}
  const messages: string[] = []
  const machine: Machine = {
    home, platform, version: '2.1.0', interfaces: () => network,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname
      if (path === '/v1/models') return Response.json({ data: [{ id: plan.model }], has_more: false })
      if (path !== '/v1/messages') throw Error('Offline')
      messages.push(String(init?.body))
      const events = [
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Garden ready' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
        { type: 'message_stop' },
      ]
      return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } })
    },
  }
  const root = serviceRoot(home)
  const data = join(root, 'hq-host')
  let runner: Awaited<ReturnType<typeof serve>> | undefined
  const stop = async () => { await runner?.close(); runner = undefined }
  t.after(async () => { await stop(); rmSync(home, { recursive: true, force: true }) })
  return {
    home, root, data, machine, messages, stop, network: (next: Interfaces) => { network = next },
    start: async () => { runner = await serve(machine) },
    status: async () => (await control(home, { action: 'status' })).status!,
  }
}

test('dedicated binds require one Tailscale interface and a peer on the private network', () => {
  assert.equal(dedicatedAddress(linux, 'linux'), address)
  assert.equal(dedicatedAddress(mac, 'darwin'), address)
  for (const interfaces of [mac, { eth0: [row(address)] }, { tailscale0: [row('10.0.1.1')] }, { tailscale0: [row('100.074.80.9')] }, { tailscale0: [row(address), row('100.64.0.9')] }])
    assert.equal(dedicatedAddress(interfaces, 'linux'), undefined)
  assert.equal(dedicatedAddress(linux, 'win32'), undefined)
  for (const from of ['127.0.0.1', '10.1.1.1', '192.168.1.1', '203.0.113.4', '100.128.0.1'])
    assert.equal(dedicatedCaller(from, address, address, linux, 'linux'), false)
  assert.equal(dedicatedCaller('100.64.1.1', address, address, linux, 'linux'), true)
  assert.equal(dedicatedCaller('100.64.1.1', address, address, {}, 'linux'), false)
})

test('setup refuses existing or unsafe state, and provider failure leaves no secret or account', serviceAccount, async t => {
  const f = fixture(t)
  await assert.rejects(serve(f.machine), /Set up/)
  await assert.rejects(f.status(), /not responding/)
  assert.equal(existsSync(f.root), false)
  await assert.rejects(provision(f.machine, { ...plan, model: 'missing' }), /model ID/)
  assert.equal(existsSync(f.data), false)
  await provision(f.machine, plan)
  assert.deepEqual(f.messages, [])
  await assert.rejects(provision(f.machine, plan), /already has/)
  assert.equal(existsSync(join(f.root, 'control')), false)
  for (const file of ['keys.bin', 'gateways.bin', 'device.key', 'host.db']) {
    assert.equal(statSync(join(f.data, file)).mode & 0o077, 0)
    assert.equal(readFileSync(join(f.data, file)).includes(plan.key), false)
  }
  const key = join(f.data, 'device.key')
  chmodSync(key, 0o644)
  await assert.rejects(f.start(), /permissions/)
  chmodSync(key, 0o600)
  writeFileSync(key, Buffer.alloc(32))
  await assert.rejects(f.start())
  assert.deepEqual(readFileSync(key), Buffer.alloc(32))
  const g = fixture(t)
  symlinkSync(f.root, g.root)
  await assert.rejects(g.start(), /permissions/)
})

test('one scheduler, private controls, no network by default and no fallback without Tailscale', serviceAccount, async t => {
  const f = fixture(t, 'darwin')
  await provision(f.machine, plan)
  await f.start()
  const info = await f.status()
  assert.equal(info.access, 'off')
  assert.equal(info.network, 'unavailable')
  assert.equal(info.needsProvider, 0)
  assert.equal(info.schedules.enabled, true)
  assert.equal(existsSync(join(f.data, 'phones')), false)
  assert.equal(statSync(join(f.root, 'control')).mode & 0o077, 0)
  await assert.rejects(serve(f.machine), /already running/)
  const stranger = connect(join(f.root, 'control'))
  let answer = ''
  stranger.on('data', chunk => { answer += chunk })
  stranger.write(JSON.stringify({ token: '0'.repeat(64), command: { action: 'status' } }) + '\n')
  await once(stranger, 'close')
  assert.equal(answer, '')
  await assert.rejects(control(f.home, { action: 'phones-on' }), /Pair a phone/)
  await assert.rejects(control(f.home, { action: 'pair' }), /Tailscale/)
  assert.equal((await f.status()).access, 'off')
  assert.equal(existsSync(join(f.data, 'mac-certificate')), false)
  await f.stop()
  await assert.rejects(f.status(), /not responding/)
  await f.start()
  assert.equal((await f.status()).bots, 1)
})

// Only the test's TCP transport is fictional. The service still chooses its real bind target,
// checks both addresses, does TLS, verifies signatures and asks a separate local terminal.
function privateNetwork(t: TestContext) {
  const original = Server.prototype.listen
  let port = 0
  t.mock.method(Server.prototype, 'listen', function(this: Server, options: ListenOptions | string, ready: () => void) {
    if (typeof options === 'string') return original.call(this, options as never, ready)
    assert.equal(options.host, address)
    assert.equal(options.port, 18931)
    this.prependListener('connection', (socket: Socket) => {
      Object.defineProperties(socket, { localAddress: { value: address }, remoteAddress: { value: '100.73.2.3' } })
    })
    return Reflect.apply(original, this, [{ ...options, host: '127.0.0.1', port: 0 }, () => {
      port = (this.address() as { port: number }).port
      ready()
    }])
  })
  return () => port
}

function pending() {
  let resolve!: (value: string) => void
  const promise = new Promise<string>(done => { resolve = done })
  return { resolve, promise }
}

async function until(ok: () => boolean | Promise<boolean>) {
  for (let index = 0; index < 200; index++) {
    if (await ok()) return
    await wait(20)
  }
  assert.fail('Timed out')
}

test('an iPad needs the matching number, chats, schedules across a restart, backs up and loses access on removal', serviceAccount, async t => {
  const port = privateNetwork(t)
  const f = fixture(t)
  f.network(linux)
  await provision(f.machine, plan)
  await f.start()
  assert.equal(port(), 0)
  const phone = new FakePhone('iPad')
  const pair = async (accept: boolean) => {
    const code = pending()
    const digits = pending()
    const terminal = control(f.home, { action: 'pair' }, {
      code: code.resolve, number: async kind => {
        assert.equal(kind, 'iPad')
        return accept ? await digits.promise : 'bad'
      },
    })
    const encoded = await code.promise
    const setup = readCode(encoded)
    assert.deepEqual(setup.routes, [address + ':' + port()])
    const pin = setup.tlsFingerprint
    const guest = await PhoneLine.open({ pin, port: port() })
    await assert.rejects(guest.request('agents.list'))
    const scan = phone.pair(encoded, digits.resolve)
    if (!accept) {
      await Promise.all([assert.rejects(terminal, /Pairing ended/), assert.rejects(scan, /wasn’t allowed/)])
      return
    }
    const [result, line] = await Promise.all([terminal, scan])
    assert.equal(result.paired, (await f.status()).phones[0].id)
    return { line, pin }
  }
  await pair(false)
  assert.deepEqual((await f.status()).phones, [])
  const { line, pin } = (await pair(true))!
  assert.equal((await line.request('hq.phone.info')).dedicated, 'linux')
  await assert.rejects(line.request('hq.phone.full', { on: true, confirm: true }))
  assert.equal((await line.request('hq.bot.get', { agentId: 'otto' })).access, 'ask')
  await line.request('chat.send', { sessionKey, message: 'Plant basil', idempotencyKey: 'garden' })
  await line.event('chat', body => body.state === 'final')
  assert.match(JSON.stringify(await line.request('chat.history', { sessionKey })), /Garden ready/)
  assert.match(f.messages[0], /Shell commands and other folders are unavailable/)
  assert.doesNotMatch(f.messages[0], /"name":"run_command"/)
  await line.request('cron.add', { agentId: 'otto', name: 'Morning', schedule: { kind: 'every', everyMs: 3_600_000 },
    payload: { kind: 'agentTurn', message: 'Water basil' } })
  assert.equal((await f.status()).schedules.active, 1)
  await f.stop()
  const db = new DatabaseSync(join(f.data, 'host.db'))
  db.exec('UPDATE hq_jobs SET next = 1')
  db.close()
  await f.start()
  await until(() => f.messages.length === 2)
  await until(async () => (await f.status()).replying === 0)
  assert.match(f.messages[1], /Water basil/)
  const back = () => phone.back({ port: port(), pin })
  const reconnected = await back()
  const info = await f.status()
  assert.equal(info.phones[0].here, true)
  assert.doesNotMatch(JSON.stringify(info), /basil|fictional|Otto|Garden|100\.74\./)
  const file = join(f.home, 'garden.hqbots')
  const exportInfo = await control(f.home, { action: 'backup', file, password })
  assert.ok(exportInfo.backup)
  await control(f.home, { action: 'phones-off' })
  await reconnected.until(() => reconnected.closed)
  assert.equal((await f.status()).access, 'off')
  await control(f.home, { action: 'phones-on' })
  const again = await back()
  await control(f.home, { action: 'remove', id: info.phones[0].id })
  await again.until(() => again.closed)
  assert.deepEqual((await f.status()).phones, [])
  await assert.rejects(back())
  await f.stop()
  const g = fixture(t, 'darwin')
  await assert.rejects(provision(g.machine, { action: 'restore', file, password: password + 'bad' }))
  assert.equal(existsSync(g.data), false)
  const restored = await provision(g.machine, { action: 'restore', file, password })
  assert.equal(restored?.schedules, 1)
  for (const file of ['phones', 'mac-certificate', 'keys.bin']) assert.equal(existsSync(join(g.data, file)), false)
  await g.start()
  const fresh = await g.status()
  assert.equal(fresh.needsProvider, 1)
  assert.equal(fresh.schedules.active, 0)
  assert.equal(fresh.access, 'off')
  assert.deepEqual(fresh.phones, [])
  assert.equal(f.messages.length, 2)
})

test('a dedicated Mac starts offline and the same signed iPhone reconnects when Tailscale returns', serviceAccount, async t => {
  const port = privateNetwork(t)
  const f = fixture(t, 'darwin')
  f.network(mac)
  await provision(f.machine, plan)
  await f.start()
  const phone = new FakePhone('iPhone')
  const code = pending(), digits = pending()
  const terminal = control(f.home, { action: 'pair' }, {
    code: code.resolve, number: async kind => {
      assert.equal(kind, 'iPhone')
      return digits.promise
    },
  })
  const encoded = await code.promise
  const pin = readCode(encoded).tlsFingerprint
  const [paired, line] = await Promise.all([terminal, phone.pair(encoded, digits.resolve)])
  assert.equal((await line.request('hq.phone.info')).dedicated, 'darwin')
  await f.stop()
  const offline = () => { throw Error('Network is changing') }
  const interfaces = f.machine.interfaces
  f.machine.interfaces = offline
  await f.start()
  await until(async () => (await f.status()).access === 'retrying')
  const status = await f.status()
  assert.equal(status.network, 'unavailable')
  assert.equal(status.schedules.enabled, true)
  assert.equal(status.phones[0].id, paired.paired)
  assert.equal(status.phones[0].here, false)
  await control(f.home, { action: 'phones-off' })
  await f.stop()
  f.machine.interfaces = interfaces
  await f.start()
  assert.equal((await f.status()).access, 'off')
  await control(f.home, { action: 'phones-on' })
  const back = await phone.back({ port: port(), pin })
  assert.equal((await back.request('hq.phone.info')).dedicated, 'darwin')
  assert.equal((await f.status()).phones[0].here, true)
})

test('a stale ordinary file at the control path is never removed', serviceAccount, async t => {
  const f = fixture(t)
  await provision(f.machine, plan)
  mkdirSync(join(f.root, 'control'))
  await assert.rejects(f.start(), /permissions/)
  assert.equal(statSync(join(f.root, 'control')).isDirectory(), true)
})

test('print-only user units run the same foreground service without a shell or injected options', () => {
  const unit = dedicatedUnit('linux', '/usr/bin/node', '/home/garden/HQ App/v2')
  assert.match(unit, /ExecStart="\/usr\/bin\/node" "--import" "tsx" "scripts\/hq-service.ts" "serve"/)
  assert.match(unit, /Restart=on-failure/)
  assert.match(unit, /UMask=0077/)
  const plist = dedicatedUnit('darwin', '/opt/bin/node', '/Users/fixture/HQ & Bots/v2')
  assert.match(plist, /HQ &amp; Bots/)
  assert.match(plist, /<string>serve<\/string>/)
  assert.match(plist, /<key>SuccessfulExit<\/key><false\/>/)
  for (const path of ['relative', '/tmp/one\nExecStart=other', '/tmp/%u', '/tmp/$HOME'])
    assert.throws(() => dedicatedUnit('linux', '/usr/bin/node', path))
  assert.throws(() => dedicatedUnit('win32', '/bin/node', '/opt/source'))
})

test('dedicated setup uses General search only for standalone Bots on all desktop platforms', () => {
  const prefs = { appearance: {} } as Parameters<typeof preferenceResults>[1]
  for (const platform of ['darwin', 'linux', 'win32']) {
    const host = { engine: 'openclaw', harness: 'hq', ownBots: true, platform } as HostInfo
    for (const query of ['always on', 'VPS', 'dedicated', 'headless']) {
      const hits = (target: HostInfo) => preferenceResults(query, prefs, target).filter(row => row.focus === 'Run Bots while you’re away')
      assert.deepEqual(hits(host).map(row => row.tab), ['General'])
      assert.deepEqual(hits({ ...host, harness: undefined }), [])
    }
  }
})
