import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, connect, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WebSocket } from 'ws'
import { relayDomain } from '../electron/hqHost/remote'
import { makeRelay } from '../relay/server.mjs'
import { fakeMac, FakePhone, readCode } from './support/fake-phone'

const loopback = '127.0.0.1'
async function listen(server: Server) {
  server.listen(0, loopback)
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

// Same header as HAProxy's send-proxy-v2 with the public routing name in TLV 0xee.
function header(name: string) {
  const value = Buffer.from(name)
  const info = Buffer.alloc(31)
  Buffer.from('0d0a0d0a000d0a515549540a2111', 'hex').copy(info)
  info.writeUInt16BE(value.length + 15, 14)
  info[28] = 0xee
  info.writeUInt16BE(value.length, 29)
  return Buffer.concat([info, value])
}

test('public phone route needs a configured relay, local pairing and a pinned certificate', { timeout: 15_000 }, async (t) => {
  for (const name of ['house.local', 'relay.ts.net', 'ts.net', 'a@relay.test', '127.0.0.1', 'relay.test/path', 'relay.test:123', '']) assert.equal(relayDomain(name), '')
  const root = mkdtempSync(join(tmpdir(), 'hq-remote-'))
  const domain = relayDomain('relay.example.com')
  const { api, phones } = makeRelay(domain)
  const control = await listen(api)
  const data = await listen(phones)
  let route = ''
  const edge = createServer((phone) => {
    const socket = connect(data, loopback)
    socket.on('error', () => phone.destroy())
    phone.on('error', () => socket.destroy())
    socket.on('close', () => phone.destroy())
    phone.on('close', () => socket.destroy())
    socket.write(header(route))
    phone.pipe(socket).pipe(phone)
  })
  const port = await listen(edge)
  const mac = await fakeMac(root, {
    confirm: async () => true, confirmFull: async () => true, remoteDomain: domain,
    relayDial(url, secret) {
      const { hostname, pathname } = new URL(url)
      assert.equal(hostname, 'control.' + domain)
      return new WebSocket('ws://' + loopback + ':' + control + pathname, { headers: { Authorization: 'Bearer ' + secret } })
    },
  })
  t.after(async () => {
    await mac.service.close()
    for (const server of [api, phones, edge]) server.close()
    rmSync(root, { force: true, recursive: true })
  })
  await assert.rejects(mac.ask({ action: 'remoteAccess', on: true }), /Connect a phone/)
  const code = (await mac.ask({ action: 'addPhone' })).phoneCode!
  const phone = new FakePhone()
  const local = await phone.pair(code.code)
  const pin = readCode(code.code).tlsFingerprint
  await mac.ask({ action: 'remoteAccess', on: true })
  const info = await local.event('hq.phone.info', (p) => !!p.remote)
  route = String(info.remote).split(':')[0]
  assert.match(route, /^hq-[a-f0-9]{32}\.relay\.example\.com$/)
  for (let i = 0; i < 100 && (await mac.ask({ action: 'phones' })).phones?.remote !== 'online'; i++)
    await new Promise((done) => setTimeout(done, 20))
  assert.equal((await mac.ask({ action: 'phones' })).phones?.remote, 'online')
  const to = { port, pin }
  const away = await phone.back(to)
  assert.equal((await away.request('hq.phone.info')).remote, info.remote)
  const another = readCode((await mac.ask({ action: 'addPhone' })).phoneCode!.code)
  assert.ok(!JSON.stringify(another).includes(route))
  await assert.rejects(new FakePhone().signIn(to, { bootstrapToken: another.bootstrapToken }), /Connect a phone/)
  await mac.ask({ action: 'remoteAccess', on: false })
  await away.until(() => away.closed !== undefined)
  assert.equal((await local.request('hq.phone.info')).remote, undefined)
  const enabled = (await mac.ask({ action: 'remoteAccess', on: true })).phones!
  assert.equal(enabled.phones.length, 1)
  await local.event('hq.phone.info', (p) => !!p.remote && p.remote !== info.remote)
  const removed = (await mac.ask({ action: 'removePhone', id: enabled.phones[0].id })).phones!
  assert.equal(removed.remote, 'off')
  await mac.ask({ action: 'addPhone' })
  assert.equal((await mac.ask({ action: 'phones' })).phones?.remote, 'off')
  assert.ok(!mac.logs.some((line) => line.includes(route)))
})
