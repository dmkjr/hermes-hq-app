import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { connect as plainConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { connect as tlsConnect } from 'node:tls'
import { makeCertificate, pinOf } from '../electron/hqHost/certificate'
import type { PhoneOptions } from '../electron/hqHost/service'
import type { Fields } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import { fakeMac, FakePhone, PhoneLine, PhoneRefused, plainCipher, readCode, secure, type Dial } from './support/fake-phone'

const main = 'agent:otto:main'
const pause = (ms: number) => new Promise<void>((next) => setTimeout(next, ms))
const refused = (code: string) => (error: unknown) => {
  assert.ok(error instanceof PhoneRefused, String(error))
  assert.equal(error.code, code)
  return true
}

async function setup(t: TestContext, options: Partial<PhoneOptions> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-door-safe-')))
  const dialogs: { number: string; signal: AbortSignal; answer(yes: boolean): void }[] = []
  const clock = { ahead: 0 }
  const cipher = { ...plainCipher }
  const mac = await fakeMac(root, {
    confirm: (_, number, signal) => new Promise((answer) => dialogs.push({ number, signal, answer })),
    confirmFull: async () => true, now: () => Date.now() + clock.ahead, ...options,
  }, cipher, 5)
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const code = async () => {
    const made = (await mac.ask({ action: 'addPhone' })).phoneCode!
    const { port, tlsFingerprint: pin, bootstrapToken } = readCode(made.code)
    return { ...made, to: { port, pin }, bootstrapToken }
  }
  const pair = async (phone = new FakePhone()) => {
    const made = await code()
    const before = dialogs.length
    const line = await phone.pair(made.code, () => dialogs[before]?.answer(true))
    return { phone, line, to: made.to, made }
  }
  const state = async (id: string) => (await mac.ask({ action: 'phoneCode', id })).phoneCodeState!.state
  const phones = async () => (await mac.ask({ action: 'phones' })).phones!.phones
  return { ...mac, mac, dialogs, clock, cipher, code, pair, state, phones }
}

/** Everything a raw socket gets back before it is closed. */
const raw = (to: Dial, write: string | Buffer, options = {}) =>
  new Promise<string>((done) => {
    let got = ''
    const socket = tlsConnect({ host: '127.0.0.1', port: to.port, rejectUnauthorized: false, ...options }, () => socket.write(write))
    socket.on('data', (data) => (got += data.toString('latin1')))
    socket.on('error', () => {})
    socket.on('close', () => done(got))
  })

test('Without encryption, or with an older kind, nobody gets a word', async (t) => {
  const { to } = await (await setup(t)).code()
  const plain = await new Promise<string>((done) => {
    let got = ''
    const socket = plainConnect(to.port, '127.0.0.1', () => socket.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'))
    socket.on('data', (data) => (got += data.toString('latin1')))
    socket.on('error', () => {})
    socket.on('close', () => done(got))
  })
  assert.ok(!plain.includes('HTTP') && !plain.includes('challenge'))
  assert.equal(await raw(to, 'GET / HTTP/1.1\r\n\r\n', { maxVersion: 'TLSv1.2' }), '')
  assert.equal(await raw(to, 'GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n'), '')
  const socket = await secure(to)
  assert.equal(socket.getProtocol(), 'TLSv1.3')
  socket.destroy()
})

test('A phone never talks to another certificate with the same name', async (t) => {
  const s = await setup(t)
  const { phone, to } = await s.pair()
  const file = join(s.data, 'hq-host', 'mac-certificate')
  const other = makeCertificate(['studio.local'], Date.now())
  await s.mac.again(() => writeFileSync(file, s.cipher.encryptString(JSON.stringify({ ...JSON.parse(s.cipher.decryptString(readFileSync(file))), ...other }))))
  while (!s.mac.service['door']) await pause(5)
  const { port } = s.mac.service['door']!
  await assert.rejects(phone.back({ port, pin: to.pin }), /not the Mac/)
  await phone.back({ port, pin: pinOf(other.cert) })
})

test('A damaged or locked certificate is never replaced by a new one', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  const file = join(s.data, 'hq-host', 'mac-certificate')
  const saved = readFileSync(file)
  await s.mac.again(() => writeFileSync(file, 'nothing'))
  await line.until(() => line.closed !== undefined)
  while (!s.mac.service['doorProblem']) await pause(5)
  assert.match((await s.ask({ action: 'phones' })).phones!.problem!, /couldn’t open/)
  await assert.rejects(s.ask({ action: 'addPhone' }), /couldn’t open/)
  assert.equal(readFileSync(file, 'utf8'), 'nothing')
  await s.mac.again(() => { writeFileSync(file, saved); s.cipher.locked = true }).catch(() => {})
  assert.equal(s.mac.service['door'], undefined)
})

test('A page in a browser, another path and an unasked compression are refused', async (t) => {
  const { to } = await (await setup(t)).code()
  await assert.rejects(PhoneLine.open({ ...to, origin: 'https://example.com' }))
  await assert.rejects(PhoneLine.open({ ...to, origin: 'null' }))
  await assert.rejects(PhoneLine.open({ ...to, path: '/other' }))
  const line = await PhoneLine.open(to)
  assert.equal(line.ws.extensions, '')
  line.close()
})

test('A code is for one phone: another one cancels it, and the dialog closes', async (t) => {
  const s = await setup(t)
  const made = await s.code()
  const auth = { bootstrapToken: made.bootstrapToken }
  const [mine, stranger] = [new FakePhone(), new FakePhone()]
  await assert.rejects(mine.signIn(made.to, auth), refused('PAIRING_REQUIRED'))
  await assert.rejects(stranger.signIn(made.to, auth), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
  assert.equal(await s.state(made.id), 'used')
  assert.equal(s.dialogs[0].signal.aborted, true)
  // An answer that comes too late lets nobody in.
  s.dialogs[0].answer(true)
  await pause(10)
  for (const phone of [mine, stranger]) await assert.rejects(phone.signIn(made.to, auth), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
  assert.deepEqual(await s.phones(), [])
})

test('A code ends with its time, its sheet, the next code and a crashed window', async (t) => {
  const s = await setup(t)
  const phone = new FakePhone()
  const dead = async (made: Awaited<ReturnType<typeof s.code>>) => {
    await assert.rejects(phone.signIn(made.to, { bootstrapToken: made.bootstrapToken }), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
    assert.equal(await s.state(made.id), 'expired')
  }
  const cancelled = await s.code()
  await assert.rejects(phone.signIn(cancelled.to, { bootstrapToken: cancelled.bootstrapToken }), refused('PAIRING_REQUIRED'))
  await s.ask({ action: 'cancelPhoneCode', id: cancelled.id })
  s.dialogs[0].answer(true)
  await dead(cancelled)
  const first = await s.code()
  const second = await s.code()
  await dead(first)
  s.clock.ahead += 91_000
  await dead(second)
  const third = await s.code()
  for (let i = 0; i < 10; i++) {
    s.clock.ahead += 60_000
    if (i < 9) assert.equal(await s.state(third.id), 'waiting')
  }
  await dead(third)
  assert.deepEqual(await s.phones(), [])
})

test('Don’t Allow stops a phone, and a window can’t answer for the person', async (t) => {
  const s = await setup(t)
  const made = await s.code()
  const phone = new FakePhone()
  const auth = { bootstrapToken: made.bootstrapToken }
  await assert.rejects(phone.signIn(made.to, auth), refused('PAIRING_REQUIRED'))
  // Whatever a window sends along, only the system's dialog counts.
  for (const more of [{ state: 'added' }, { allow: true }, { confirm: true }]) await s.ask({ action: 'phoneCode', id: made.id, ...more } as never)
  await assert.rejects(phone.signIn(made.to, auth), refused('PAIRING_REQUIRED'))
  s.dialogs[0].answer(false)
  await pause(5)
  await assert.rejects(phone.signIn(made.to, auth), refused('HQ_PAIRING_REFUSED'))
  assert.equal(await s.state(made.id), 'refused')
  assert.deepEqual(await s.phones(), [])
  const broken = await setup(t, { confirm: async () => { throw Error('no dialog') } })
  const next = await broken.code()
  await assert.rejects(phone.signIn(next.to, { bootstrapToken: next.bootstrapToken }), refused('PAIRING_REQUIRED'))
  await pause(5)
  await assert.rejects(phone.signIn(next.to, { bootstrapToken: next.bootstrapToken }), refused('HQ_PAIRING_REFUSED'))
})

test('An allowed phone may fetch its token again, and closing the sheet doesn’t stop it', async (t) => {
  const s = await setup(t)
  const made = await s.code()
  const phone = new FakePhone()
  const auth = { bootstrapToken: made.bootstrapToken }
  await assert.rejects(phone.signIn(made.to, auth), refused('PAIRING_REQUIRED'))
  s.dialogs[0].answer(true)
  await pause(5)
  assert.equal(await s.state(made.id), 'added')
  await s.ask({ action: 'cancelPhoneCode', id: made.id })
  await phone.signIn(made.to, auth)
  const lost = phone.token
  await phone.signIn(made.to, auth)
  assert.notEqual(phone.token, lost)
  await phone.back(made.to)
  await assert.rejects(phone.signIn(made.to, { deviceToken: lost }), refused('AUTH_DEVICE_TOKEN_MISMATCH'))
  assert.equal((await s.phones()).length, 1)
  // Removing it ends its code as well.
  await s.ask({ action: 'removePhone', id: (await s.phones())[0].id })
  await assert.rejects(phone.signIn(made.to, auth), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
})

test('A phone that was allowed but never came back is not kept', async (t) => {
  const s = await setup(t)
  const made = await s.code()
  await assert.rejects(new FakePhone().signIn(made.to, { bootstrapToken: made.bootstrapToken }), refused('PAIRING_REQUIRED'))
  s.dialogs[0].answer(true)
  await pause(5)
  assert.equal((await s.phones()).length, 1)
  s.clock.ahead += 11 * 60_000
  await s.state(made.id)
  assert.deepEqual(await s.phones(), [])
})

test('A stolen token, a recorded sign-in and a changed one are worth nothing', async (t) => {
  const s = await setup(t)
  const { phone, to } = await s.pair()
  const thief = new FakePhone()
  await assert.rejects(thief.signIn(to, { deviceToken: phone.token }), refused('HQ_PHONE_REMOVED'))
  const first = await PhoneLine.open(to)
  const said = phone.params(first.challenge!, { deviceToken: phone.token })
  await first.request('connect', said)
  const attempt = async (change: (challenge: { nonce: string; ts: number }) => Fields) => {
    const line = await PhoneLine.open(to)
    await line.request('connect', change(line.challenge!))
  }
  await assert.rejects(attempt(() => said), refused('DEVICE_AUTH_NONCE_MISMATCH'))
  await assert.rejects(attempt((now) => ({ ...said, device: { ...(said.device as Fields), nonce: now.nonce, signedAt: now.ts } })), refused('DEVICE_AUTH_SIGNATURE_INVALID'))
  await assert.rejects(attempt((now) => phone.params({ ...now, ts: now.ts - 1 }, { deviceToken: phone.token })), refused('DEVICE_AUTH_SIGNATURE_EXPIRED'))
  // Another key under the name of the phone.
  await assert.rejects(attempt((now) => ({ ...thief.params(now, { deviceToken: phone.token }), device: { ...(thief.params(now, {}).device as Fields), id: phone.device } })), refused('DEVICE_AUTH_DEVICE_ID_MISMATCH'))
  await assert.rejects(attempt((now) => ({ ...phone.params(now, { deviceToken: phone.token }), scopes: ['operator.admin'] })), refused('DEVICE_AUTH_SIGNATURE_INVALID'))
  await assert.rejects(attempt((now) => ({ ...phone.params(now, { deviceToken: phone.token }), auth: { deviceToken: phone.token, bootstrapToken: 'x' } })), refused('AUTH_REQUIRED'))
  await assert.rejects(attempt((now) => phone.params(now, {})), refused('AUTH_REQUIRED'))
  // Nothing works before signing in.
  const early = await PhoneLine.open(to)
  await assert.rejects(early.request('agents.list'), /closed/)
})

test('An older app hears that it needs an update and uses up no code', async (t) => {
  const s = await setup(t)
  const made = await s.code()
  const old = new FakePhone('mobile', ['approvals'])
  await assert.rejects(old.signIn(made.to, { bootstrapToken: made.bootstrapToken }), (error) => {
    refused('HQ_UPDATE_REQUIRED')(error)
    return (error as Error).message === 'Update HQ on this iPhone.'
  })
  assert.equal(await s.state(made.id), 'waiting')
  assert.equal(s.dialogs.length, 0)
})

test('Someone who guesses is slowed down, and neither a paired nor a waiting phone is', async (t) => {
  const s = await setup(t)
  const { phone, to } = await s.pair()
  const made = await s.code()
  const waiting = new FakePhone()
  const stranger = new FakePhone()
  for (let i = 0; i < 10; i++) await assert.rejects(stranger.signIn(to, { bootstrapToken: 'guess' + i }), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
  await assert.rejects(stranger.signIn(to, { bootstrapToken: 'guess' }), (error) => {
    refused('AUTH_RATE_LIMITED')(error)
    const { retryAfterMs, details } = (error as PhoneRefused).error as { retryAfterMs: number; details: Fields }
    return retryAfterMs > 50_000 && retryAfterMs <= 60_000 && details.retryAfterMs === retryAfterMs
  })
  await phone.back(to)
  const line = await waiting.pair(made.code, () => s.dialogs[1]?.answer(true))
  await line.request('agents.list')
  s.clock.ahead += 61_000
  await assert.rejects(stranger.signIn(to, { bootstrapToken: 'guess' }), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
})

test('A hundred open callers can’t keep a phone out, and are cut off themselves', async (t) => {
  const s = await setup(t, { limits: { signInMs: 300 } })
  const { phone, to } = await s.pair()
  const sockets = Array.from({ length: 100 }, () => plainConnect(to.port, '127.0.0.1').on('error', () => {}))
  await pause(50)
  assert.ok(s.mac.service['door']!['callers'].size <= 4)
  await (await phone.back(to)).request('agents.list')
  // Encrypted and silent is no better.
  const quiet = await PhoneLine.open(to)
  await quiet.until(() => quiet.closed !== undefined, 1000)
  await Promise.all(sockets.map((socket) => socket.destroyed || new Promise((done) => socket.once('close', done))))
})

test('Before signing in, 64 KB is all anyone may send', async (t) => {
  const { to } = await (await setup(t)).code()
  const line = await PhoneLine.open(to)
  line.ws.send('x'.repeat(200 * 1024))
  await line.until(() => line.closed !== undefined)
  // In pieces that never make a whole message, too.
  const slow = await PhoneLine.open(to)
  for (let i = 0; i < 40 && slow.closed === undefined; i++) {
    slow.ws.send('y'.repeat(4096), { fin: false })
    await pause(1)
  }
  await slow.until(() => slow.closed !== undefined)
  const binary = await PhoneLine.open(to)
  binary.ws.send(Buffer.from('{}'))
  await binary.until(() => binary.closed !== undefined)
})

test('A fifth connection closes the oldest one of that phone only', async (t) => {
  const s = await setup(t)
  const { phone, line, to } = await s.pair()
  const other = await s.pair()
  const lines = [line]
  for (let i = 0; i < 4; i++) lines.push(await phone.back(to))
  await line.until(() => line.closed !== undefined)
  for (const one of [...lines.slice(1), other.line]) await one.request('agents.list')
})

test('Too many calls get an answer and never a closed connection', async (t) => {
  const s = await setup(t, { limits: { callsPerMinute: 30 } })
  const { line } = await s.pair()
  const send = (i: number) => line.request('chat.send', { sessionKey: 'agent:wren:main', message: 'Note ' + i, idempotencyKey: 'n' + i })
  for (let i = 0; i < 20; i++) await send(i)
  await assert.rejects(send(20), (error) => {
    refused('RATE_LIMITED')(error)
    const { retryable, retryAfterMs, code } = (error as PhoneRefused).error
    return retryable === true && Number(retryAfterMs) > 0 && code === 'RATE_LIMITED'
  })
  for (let i = 0; i < 10; i++) await line.request('agents.list')
  await assert.rejects(line.request('agents.list'), refused('RATE_LIMITED'))
  s.clock.ahead += 61_000
  await line.request('agents.list')
  assert.equal(line.closed, undefined)
})

test('Copies of a chat count as sends, since each copies every file', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  await line.request('chat.send', { sessionKey: 'agent:wren:main', message: 'Note', idempotencyKey: 'n' })
  const copy = (i: number) =>
    line.request('sessions.branch', { key: 'agent:wren:main', newKey: 'agent:wren:hq-00000000-0000-4000-8000-' + String(i).padStart(12, '0') })
  for (let i = 0; i < 19; i++) await copy(i).catch((error) => assert.notEqual(error.error?.code, 'RATE_LIMITED'))
  await assert.rejects(copy(19), refused('RATE_LIMITED'))
  await line.request('agents.list')
})

test('A phone that stops reading is let go before it fills the memory', async (t) => {
  const s = await setup(t, { limits: { unread: 256 * 1024 } })
  const { line } = await s.pair()
  line.socket.pause()
  const door = s.mac.service['door']!
  const [caller] = [...door['callers']]
  for (let i = 0; i < 200 && !caller.gone; i++) {
    door['event'](caller, 'chat', { text: 'z'.repeat(64 * 1024) })
    await pause(1)
  }
  assert.equal(caller.gone, true)
})

test('A phone that vanished is noticed, and one that is there hears a tick', async (t) => {
  const s = await setup(t, { limits: { pingMs: 40, tickMs: 50 } })
  const { line } = await s.pair()
  assert.equal(typeof (await line.event('tick')).ts, 'number')
  await pause(200)
  assert.equal(line.closed, undefined)
  const gone = new FakePhone()
  const made = await s.code()
  const dead = await gone.pair(made.code, () => s.dialogs[1]?.answer(true))
  dead.socket.pause()
  const { id } = (await s.phones())[1]
  while (s.mac.service['door']!.here(id)) await pause(10)
  assert.equal((await s.phones())[0].here, true)
})

test('A removed phone is out at once, also in the middle of a reply and of a request', async (t) => {
  const s = await setup(t)
  const { phone, line, to } = await s.pair()
  const other = await phone.back(to)
  await line.request('chat.send', { sessionKey: main, message: 'run it', idempotencyKey: 'a' })
  const asked = await line.event('exec.approval.requested')
  const answer = (name: string) => line.request('approval.resolve', { id: asked.id, revision: asked.revision, decision: name })
  await answer('allow-session')
  await line.event('chat', (p) => p.state === 'final')
  await line.request('chat.send', { sessionKey: main, message: 'slow please', idempotencyKey: 'b' })
  const late = line.request('chat.history', { sessionKey: main })
  late.catch(() => {})
  const [{ id }] = await s.phones()
  await s.ask({ action: 'removePhone', id })
  await Promise.all([line, other].map((one) => one.until(() => one.closed !== undefined)))
  await assert.rejects(late, /closed/)
  assert.equal(line.closed, 4001)
  await assert.rejects(phone.back(to), refused('HQ_PHONE_REMOVED'))
  assert.deepEqual(await s.phones(), [])
  // What it allowed for the chat is asked about again.
  const host = s.host()
  let again = false
  host.listen((event) => void (again ||= event === 'exec.approval.requested'))
  await host.request('chat.abort', { sessionKey: main }, localPrincipal)
  await host.request('chat.send', { sessionKey: main, message: 'run it', idempotencyKey: 'c' }, localPrincipal)
  for (let i = 0; i < 200 && !again; i++) await pause(5)
  assert.equal(again, true)
})

test('A phone is shut out even when the Keychain is locked', async (t) => {
  const s = await setup(t)
  const { phone, line, to } = await s.pair()
  const [{ id }] = await s.phones()
  s.cipher.locked = true
  await assert.rejects(s.ask({ action: 'removePhone', id }), /couldn’t save your phones/)
  await line.until(() => line.closed !== undefined)
  await assert.rejects(phone.back(to), refused('HQ_PHONE_REMOVED'))
})

test('A phone nobody used for 90 days has to be added again', async (t) => {
  const s = await setup(t)
  const { phone, line, to } = await s.pair()
  line.close()
  await pause(20)
  s.clock.ahead += 89 * 86_400_000
  ;(await phone.back(to)).close()
  await pause(20)
  s.clock.ahead += 91 * 86_400_000
  await assert.rejects(phone.back(to), refused('HQ_PHONE_REMOVED'))
  assert.deepEqual(await s.phones(), [])
})

test('A Bot with Full access can’t be used until the person allows it for this phone', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  const { bot } = await s.ask({ action: 'bot', profile: 'otto' })
  await s.ask({ action: 'saveBot', profile: 'otto', revision: bot!.revision, change: { access: 'full' } })
  const send = (id: string) => line.request('chat.send', { sessionKey: main, message: 'Hello', idempotencyKey: id })
  await assert.rejects(send('a'), refused('FULL_ACCESS'))
  const [{ id }] = await s.phones()
  await s.ask({ action: 'phoneFull', id, full: true })
  await send('b')
  await s.ask({ action: 'phoneFull', id, full: false })
  await assert.rejects(send('c'), refused('FULL_ACCESS'))
})

test('A connected app is asked about every time, whatever a phone sends', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  await line.request('chat.send', { sessionKey: main, message: 'send it', idempotencyKey: 'a' })
  const asked = await line.event('exec.approval.requested')
  assert.equal((asked.request as Fields).always, true)
  await assert.rejects(line.request('approval.resolve', { id: asked.id, revision: asked.revision, decision: 'allow-session' }))
  await line.request('approval.resolve', { id: asked.id, revision: asked.revision, decision: 'allow-once' })
  await assert.rejects(line.request('approval.resolve', { id: asked.id, revision: asked.revision, decision: 'deny' }), (error) => {
    refused('ALREADY_ANSWERED')(error)
    const { details } = error as PhoneRefused
    return details.decision === 'allow-once' && (details.by as Fields).kind === 'phone'
  })
})

test('Codes, tokens, keys and chat text stay out of the log and out of what others hear', async (t) => {
  const s = await setup(t)
  const { phone, line, to, made } = await s.pair()
  await line.request('chat.send', { sessionKey: main, message: 'A very private sentence', idempotencyKey: 'a' })
  await line.event('chat', (p) => p.state === 'final')
  await assert.rejects(new FakePhone().signIn(to, { bootstrapToken: 'wrong-secret' }))
  await assert.rejects(line.request('agents.files.set', { agentId: 'otto', name: 'SOUL.md', content: 'x' }), refused('FORBIDDEN'))
  await assert.rejects(line.request('no.such.method'), refused('FORBIDDEN'))
  const key = (JSON.parse(s.cipher.decryptString(readFileSync(join(s.data, 'hq-host', 'mac-certificate')))) as { key: string }).key
  const secrets = [phone.token!, made.bootstrapToken, phone.device, phone.publicKey, 'wrong-secret', 'private sentence', key.split('\n')[1], s.dialogs[0].number]
  const told = JSON.stringify(await s.ask({ action: 'phones' })) + s.logs.join('\n')
  for (const secret of secrets) assert.ok(!told.includes(secret))
  const heard = JSON.stringify([line.events, phone.hello, await line.request('agents.list'), await line.request('hq.phone.info')])
  assert.ok(!heard.includes(key.split('\n')[1]) && !heard.includes(s.data) && !heard.includes(join(s.data, '..', 'home')))
})
