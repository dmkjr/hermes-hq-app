import assert from 'node:assert/strict'
import { createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { PhonePush, type PhoneRegistration, type PhoneRelay } from '../electron/hqHost/phonePush'
import { localPrincipal } from '../electron/hqHost/wire'
import { fakeMac, FakePhone } from './support/fake-phone'

const sessionKey = 'agent:otto:hq-123'
const device: PhoneRegistration = {
  token: 'ab'.repeat(32), secret: randomBytes(32).toString('base64'), environment: 'production', account: 'fa'.repeat(32),
  kinds: ['turnDone', 'turnError', 'approval', 'input', 'backgroundDone'], language: 'en', renewed: Date.now(),
}
const final = { sessionKey, state: 'final', runId: 'run-1', message: { content: [{ text: 'Private result' }] } }
type Envelope = Parameters<PhoneRelay>[0]
function open(envelope: Envelope) {
  const key = Buffer.from(device.secret, 'base64')
  const seal = envelope.payload.seal
  assert.equal(seal.kid, createHash('sha256').update(key).digest('hex').slice(0, 16))
  const box = Buffer.from(seal.box, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, box.subarray(0, 12))
  decipher.setAAD(Buffer.from('dispatch-push seal v1'))
  decipher.setAuthTag(box.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(box.subarray(12, -16)), decipher.final()]).toString())
}

async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-mac-alerts-')))
  const sent: Envelope[] = []
  let status = 200
  const mac = await fakeMac(root, {
    confirm: async () => true, confirmFull: async () => true, relay: async (payload) => { sent.push(payload); return status },
  })
  t.after(async () => { await mac.service.close(); rmSync(root, { recursive: true, force: true }) })
  const pair = async () => new FakePhone().pair((await mac.ask({ action: 'addPhone' })).phoneCode!.code)
  const reply = () => mac.host().runner.emit('chat', final)
  return { mac, pair, reply, sent, gone: () => { status = 410 } }
}

test('only a paired phone can opt in, the key never leaves the Mac, and closing a phone or restarting HQ keeps delivery', async (t) => {
  const { pair, mac, reply, sent } = await setup(t)
  const phone = await pair()
  reply()
  assert.equal(sent.length, 0)
  const method = 'hq.phone.push'
  const registration = { on: true, ...device }
  await assert.rejects(mac.host().request(method, registration, localPrincipal), { code: 'UNKNOWN_METHOD' })
  for (const wrong of [{ on: 'yes' }, { token: 'secret' }, { environment: 'url' }, { secret: '' }, { account: '../' }, { kinds: ['made-up'] }])
    await assert.rejects(phone.request(method, { ...registration, ...wrong }), { code: 'INVALID_REQUEST' })
  assert.deepEqual(await phone.request(method, registration), { on: true })
  const list = await mac.ask({ action: 'phones' })
  const info = await phone.request('hq.phone.info')
  const outputs = JSON.stringify([list, info, mac.logs])
  assert.ok(!outputs.includes(device.token) && !outputs.includes(device.secret))
  phone.close()
  reply()
  assert.equal(sent.length, 1)
  await mac.again()
  reply()
  assert.equal(sent.length, 2)
  await mac.ask({ action: 'removePhone', id: list.phones!.phones[0].id })
  reply()
  assert.equal(sent.length, 2)
})

test('registration belongs to its caller, respects categories and opt-out, and APNs retirement stops delivery', async (t) => {
  const { pair, reply, sent, gone } = await setup(t)
  const one = await pair(), two = await pair()
  const method = 'hq.phone.push'
  const enabled = { on: true, ...device }
  await one.request(method, { ...enabled, kinds: ['approval'] })
  reply()
  assert.equal(sent.length, 0)
  await one.request(method, enabled)
  await two.request(method, { on: false })
  reply()
  assert.equal(sent.length, 1)
  await one.request(method, { on: false })
  reply()
  assert.equal(sent.length, 1)
  await one.request(method, enabled)
  gone()
  reply()
  await new Promise<void>((done) => setImmediate(done))
  reply()
  assert.equal(sent.length, 2)
  one.close()
  two.close()
})

test('sealed alerts route all five kinds, settle requests and never contain content or an approval capability', () => {
  const sent: Envelope[] = []
  const push = new PhonePush({
    targets: () => [{ id: 'phone', push: device }], gone: () => assert.fail('No expired token'),
    job: (id) => id === 'scheduled', send: async (envelope) => { sent.push(envelope); return 200 },
  })
  push.receive('chat', final)
  push.receive('chat', { ...final, state: 'error', errorMessage: 'Private result' })
  push.receive('chat', { ...final, state: 'aborted' })
  push.receive('chat', { ...final, state: 'delta' })
  push.receive('chat', { ...final, runId: 'scheduled' })
  push.receive('cron.changed', { action: 'finished', sessionKey, status: 'ok', runId: 'scheduled', summary: 'Private result' })
  push.receive('cron.changed', { action: 'finished', sessionKey, status: 'error', runId: 'failed' })
  push.receive('cron.changed', { action: 'finished', sessionKey, stopped: true, runId: 'stopped' })
  const ask = { id: 'a1', request: { sessionKey, command: 'Private command' }, expiresAtMs: Date.now() + 60000 }
  push.receive('exec.approval.requested', ask)
  push.receive('exec.approval.requested', ask)
  push.receive('exec.approval.resolved', { id: 'a1' })
  push.receive('question.requested', { id: 'q1', sessionKey, questions: [{ question: 'Private question' }], expiresAtMs: Date.now() + 60000 })
  push.receive('question.resolved', { id: 'q1' })
  assert.deepEqual(sent.map((item) => open(item).dispatch.kind), ['turnDone', 'turnError', 'backgroundDone', 'turnError', 'approval', 'approval', 'input', 'input'])
  assert.deepEqual(sent.filter((one) => one.pushType === 'background').map((one) => one.collapseId), [sent[4].collapseId, sent[6].collapseId])
  for (const item of sent) {
    assert.equal(item.token, device.token)
    assert.ok(!JSON.stringify(item).includes('otto') && !JSON.stringify(item).includes(device.secret))
    const inner = open(item)
    assert.equal(inner.dispatch.account, device.account)
    assert.equal(inner.dispatch.session, sessionKey)
    assert.equal(inner.dispatch.profile, 'otto')
    assert.equal(inner.dispatch.hqMac, true)
    assert.equal(inner.dispatch.token, undefined)
    assert.equal(inner.aps.category, undefined)
    assert.ok(!JSON.stringify(inner).includes('Private'))
  }
})
