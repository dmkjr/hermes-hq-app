import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { connect, createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { HQHostServiceDeps, PhoneOptions } from '../electron/hqHost/service'
import type { Fields } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import { fakeMac, FakePhone, PhoneLine, PhoneRefused, plainCipher, readCode } from './support/fake-phone'

const main = 'agent:otto:main'
const pause = (ms: number) => new Promise<void>((next) => setTimeout(next, ms))
const refused = (code: string) => (error: unknown) => {
  assert.ok(error instanceof PhoneRefused, String(error))
  assert.equal(error.code, code)
  return true
}
async function until(check: () => unknown, what = 'the expected state') {
  for (const end = Date.now() + 5000; Date.now() < end; await pause(5)) if (await check()) return
  assert.fail('Timed out waiting for ' + what)
}

async function setup(t: TestContext, options: Partial<PhoneOptions> = {}, pace = 5, more: Partial<HQHostServiceDeps> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-door-end-')))
  const dialogs: { signal: AbortSignal; answer(yes: boolean): void }[] = []
  const clock = { ahead: 0 }
  const cipher = { ...plainCipher }
  const mac = await fakeMac(root, {
    confirm: (_, _number, signal) => new Promise((answer) => dialogs.push({ signal, answer })),
    confirmFull: async () => true, now: () => Date.now() + clock.ahead, linger: 150, ...options,
  }, cipher, pace, more)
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
    return { phone, line, to: made.to, made, id: (await phones()).at(-1)!.id }
  }
  const phones = async () => (await mac.ask({ action: 'phones' })).phones!.phones
  const listens = () => !!mac.service['door']
  const host = (method: string, params: Fields = {}) => mac.host().request(method, params, localPrincipal) as Promise<any>
  const asked = () => mac.model.runs.map((run) => run.message.text)
  return { ...mac, mac, dialogs, clock, cipher, code, pair, phones, listens, host, asked }
}

test('the Mac listens only while a code works or a phone is in the list', async (t) => {
  const s = await setup(t)
  // Cancelled before anyone used it: at once.
  const made = await s.code()
  assert.equal(s.listens(), true)
  await s.ask({ action: 'cancelPhoneCode', id: made.id })
  await pause(20)
  assert.equal(s.listens(), false)
  await assert.rejects(PhoneLine.open(made.to))

  // Someone had tried it, so they may hear why. Then it ends too.
  const tried = await s.code()
  const phone = new FakePhone()
  await assert.rejects(phone.signIn(tried.to, { bootstrapToken: tried.bootstrapToken }), refused('PAIRING_REQUIRED'))
  await s.ask({ action: 'cancelPhoneCode', id: tried.id })
  await assert.rejects(phone.signIn(tried.to, { bootstrapToken: tried.bootstrapToken }), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
  await until(() => !s.listens())

  // Time runs out, also when the window is gone and nobody asks.
  const late = await s.code()
  s.clock.ahead += 11 * 60_000
  s.mac.service['phones']!['check'](s.mac.service['phones']!['codes'].at(-1)!)
  await pause(20)
  assert.equal(s.listens(), false)
  await assert.rejects(PhoneLine.open(late.to))

  // Don't Allow, and a sheet that stopped asking.
  const no = await s.code()
  await assert.rejects(phone.signIn(no.to, { bootstrapToken: no.bootstrapToken }), refused('PAIRING_REQUIRED'))
  s.dialogs.at(-1)!.answer(false)
  await pause(5)
  await assert.rejects(phone.signIn(no.to, { bootstrapToken: no.bootstrapToken }), refused('HQ_PAIRING_REFUSED'))
  s.clock.ahead += 91_000
  s.mac.service['phones']!['check'](s.mac.service['phones']!['codes'].at(-1)!)
  await until(() => !s.listens())

  // With a phone in the list it stays, whatever becomes of codes.
  const { line, id, to, phone: mine } = await s.pair()
  const spare = await s.code()
  await s.ask({ action: 'cancelPhoneCode', id: spare.id })
  await pause(200)
  assert.equal(s.listens(), true)
  await s.mac.again()
  await until(() => s.listens(), 'the door after a restart')

  // The last one leaves: it hears why, and that is the end.
  const back = { ...to, port: s.mac.service['door']!.port }
  await until(() => line.closed !== undefined)
  const again = await mine.back(back)
  await s.ask({ action: 'removePhone', id })
  await again.until(() => again.closed !== undefined)
  await assert.rejects(mine.back(back), refused('HQ_PHONE_REMOVED'))
  await until(() => !s.listens())
  await assert.rejects(PhoneLine.open(back))
  await s.mac.again()
  await pause(50)
  assert.equal(s.listens(), false)
  // Switched on without a phone it has nobody to wait for.
  await s.ask({ action: 'phonesOn', on: true })
  await pause(20)
  assert.equal(s.listens(), false)
})

test('the last phone was away when it was removed: the Mac stops at once', async (t) => {
  const s = await setup(t, { linger: 60_000 })
  const { line, id, to } = await s.pair()
  // Its code ended when it was used up long ago.
  s.mac.service['phones']!.cancelCodes(true)
  assert.equal((await s.phones()).length, 1)
  line.close()
  await until(async () => !(await s.phones())[0].here)
  clearTimeout(s.mac.service['doorEnd']?.timer)
  s.mac.service['doorEnd'] = undefined
  await s.ask({ action: 'removePhone', id })
  await pause(20)
  assert.equal(s.listens(), false)
  await assert.rejects(PhoneLine.open(to))
})

test('a Mac that became read-only lets nobody in, whatever was open', async (t) => {
  const s = await setup(t)
  const phone = new FakePhone()
  const asked = await s.code()
  const auth = { bootstrapToken: asked.bootstrapToken }
  await assert.rejects(phone.signIn(asked.to, auth), refused('PAIRING_REQUIRED'))
  s.flags.readOnly = true
  s.mac.service.halt()
  assert.equal(s.dialogs[0].signal.aborted, true, 'the question closes')
  s.dialogs[0].answer(true)
  await pause(10)
  await assert.rejects(phone.signIn(asked.to, auth), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
  assert.deepEqual(await s.phones(), [])
  s.flags.readOnly = false
  await assert.rejects(phone.signIn(asked.to, auth), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))

  // The yes itself is checked too, before anyone told HQ.
  const early = await s.code()
  await assert.rejects(phone.signIn(early.to, { bootstrapToken: early.bootstrapToken }), refused('PAIRING_REQUIRED'))
  s.flags.readOnly = true
  s.dialogs.at(-1)!.answer(true)
  await pause(10)
  s.flags.readOnly = false
  await assert.rejects(phone.signIn(early.to, { bootstrapToken: early.bootstrapToken }), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
  assert.deepEqual(await s.phones(), [])

  // A code nobody has used yet.
  const fresh = await s.code()
  s.flags.readOnly = true
  const dialogs = s.dialogs.length
  await assert.rejects(phone.signIn(fresh.to, { bootstrapToken: fresh.bootstrapToken }), refused('AUTH_BOOTSTRAP_TOKEN_INVALID'))
  assert.equal(s.dialogs.length, dialogs)
})

for (const locked of [false, true])
  test('what a removed phone sent is not answered, also after a restart' + (locked ? ' with a list that couldn’t be saved' : ''), async (t) => {
    const s = await setup(t, {}, 40)
    const { line, id } = await s.pair()
    await s.host('chat.send', { sessionKey: main, message: 'slow from the Mac', idempotencyKey: 'mac' })
    await until(() => s.asked().length === 1)
    for (const n of [1, 2]) await line.request('chat.send', { sessionKey: main, message: 'thief ' + n, idempotencyKey: 'thief-' + n })
    s.cipher.locked = locked
    if (locked) await assert.rejects(s.ask({ action: 'removePhone', id }), /couldn’t save/)
    else await s.ask({ action: 'removePhone', id })
    // The reply is the Mac's own and goes on.
    assert.equal(s.mac.host().busy(), 1)
    for (const n of [1, 2]) assert.equal(s.mac.host().store.getRun('thief-' + n)!.code, 'phoneRemoved', 'kept with the message, whatever the list says')
    await s.mac.again(() => (s.cipher.locked = false))
    assert.equal((await s.phones()).length, locked ? 1 : 0)
    await until(() => !s.mac.host().busy() && !s.mac.host().store.runsIn(['waiting']).length)
    assert.equal(s.asked().some((text) => /thief/.test(text)), false)
    const rows = (await s.host('chat.history', { sessionKey: main })).messages as any[]
    assert.equal(rows.filter((row) => /phone that sent this was removed/.test(row.errorMessage ?? '')).length, 2)
  })

test('turning phones off cancels nothing', async (t) => {
  const s = await setup(t, {}, 5)
  const { line } = await s.pair()
  await line.request('chat.send', { sessionKey: main, message: 'slow please', idempotencyKey: 'a' })
  await line.request('chat.send', { sessionKey: main, message: 'and this', idempotencyKey: 'b' })
  await s.ask({ action: 'phonesOn', on: false })
  await until(() => s.asked().includes('and this') && !s.mac.host().busy())
  assert.equal(s.mac.host().store.getRun('a')!.state, 'done')
})

test('Add a Phone while phones are off lets in only the new phone, and Cancel leaves them off', async (t) => {
  const s = await setup(t)
  const { phone: old, line } = await s.pair()
  const on = async () => (await s.ask({ action: 'phones' })).phones!.on
  await s.ask({ action: 'phonesOn', on: false })
  await line.until(() => line.closed !== undefined)
  assert.equal(s.listens(), false)

  const made = await s.code()
  assert.equal(s.listens(), true)
  assert.equal(await on(), false, 'nobody turned phones on')
  await assert.rejects(old.back(made.to), refused('UNAVAILABLE'))
  await s.ask({ action: 'cancelPhoneCode', id: made.id })
  await until(() => !s.listens())
  assert.equal(await on(), false)

  // Also when the code just ends, and after HQ was opened again.
  await s.code()
  s.clock.ahead += 11 * 60_000
  s.mac.service['phones']!['check'](s.mac.service['phones']!['codes'].at(-1)!)
  await until(() => !s.listens())
  await s.mac.again()
  await pause(50)
  assert.deepEqual([s.listens(), await on()], [false, false])

  // Let in, but its first sign-in never came: still off, and the other phone stays out.
  const left = await s.code()
  const lost = new FakePhone('iPad')
  await assert.rejects(lost.signIn(left.to, { bootstrapToken: left.bootstrapToken }), refused('PAIRING_REQUIRED'))
  s.dialogs.at(-1)!.answer(true)
  await pause(5)
  await assert.rejects(old.back(left.to), refused('UNAVAILABLE'))
  s.clock.ahead += 11 * 60_000
  s.mac.service['phones']!['check'](s.mac.service['phones']!['codes'].at(-1)!)
  await until(() => !s.listens())
  assert.deepEqual([(await s.phones()).length, await on()], [1, false])

  // The new phone is in, so phones are on for both, with the old one's own token.
  const added = await s.pair(new FakePhone('iPad'))
  assert.equal(await on(), true)
  assert.equal((await old.back(added.to)).closed, undefined)
  await s.mac.again()
  await until(() => s.listens(), 'the door after a restart')
})

test('a phone hears at once that it may use Bots with full access, or no longer', async (t) => {
  const s = await setup(t)
  const { line, id } = await s.pair()
  const wren = (await s.ask({ action: 'bot', profile: 'wren' })).bot!
  await s.ask({ action: 'saveBot', profile: 'wren', revision: wren.revision, change: { access: 'full' } })
  const state = async () => ((await line.request('agents.list')).agents as Fields[]).find((bot) => bot.id === 'wren')!.phone
  for (const [full, expected] of [[true, undefined], [false, 'read']] as const) {
    await pause(20)
    line.events.length = 0
    await s.ask({ action: 'phoneFull', id, full })
    await line.event('agents.changed')
    assert.equal(await state(), expected)
  }
})

test('a chat full of pictures reaches a phone on a slow connection, the newest first', async (t) => {
  let made = 0
  const s = await setup(t, {}, 5, { shrink: async (_, edge) => {
    made++
    assert.equal(edge, 1600)
    return { data: Buffer.alloc(600_000, 1), mime: 'image/jpeg' }
  } })
  const { line } = await s.pair()
  const door = s.mac.service['door']!
  const image = (n: number) => ({ type: 'image', mimeType: 'image/png', fileName: `picture ${n}.png`, content: Buffer.alloc(2_700_000, n).toString('base64') })
  for (let n = 1; n <= 7; n++) {
    await s.host('chat.send', { sessionKey: main, message: 'number ' + n, idempotencyKey: 'p' + n, attachments: [image(n)] })
    await until(() => !s.mac.host().busy())
  }
  await pause(20)
  // It reads nothing for a while, as a phone far from the router does. The system takes in part of what is written, at a
  // pace of its own, so the next event comes in the very moment when the whole answer still waits.
  const [caller] = [...door['callers']]
  const pictures = (rows: any[]) => rows.flatMap((row) => row.content.filter((part: any) => /^picture/.test(part.fileName ?? part.name ?? '')))
  line.socket.pause()
  const socket = caller.socket!
  const send = socket.send.bind(socket) as (text: string) => void
  let waits = 0
  socket.send = ((text: string) => {
    send(text)
    if (waits || text.length < 1024 * 1024) return
    waits = socket.bufferedAmount
    door['event'](caller, 'tick', {})
  }) as never
  const loading = line.request('chat.history', { sessionKey: main })
  loading.catch(() => {})
  await until(() => waits, 'the answer to be under way')
  assert.ok(waits > 1.5 * 1024 * 1024 && waits < 3 * 1024 * 1024, String(waits))
  await s.host('chat.send', { sessionKey: main, message: 'one more', idempotencyKey: 'more' })
  await until(() => !s.mac.host().busy())
  assert.equal(caller.gone, undefined, 'it is not cut off')
  line.socket.resume()
  const phone = pictures((await loading).messages as any[])
  assert.equal(phone.length, 7, 'one that was left out is still a file')
  assert.deepEqual(phone.map((part) => !!part.data), [false, false, false, false, false, true, true])
  assert.deepEqual([phone[6].mimeType, phone[6].fileName, phone[6].sizeBytes, phone[0].mimeType], ['image/jpeg', 'picture 7.png', 2_700_000, 'image/png'])
  await line.request('chat.history', { sessionKey: main })
  assert.equal(made, 3, 'each is made smaller once, and older ones not at all')
  // Nothing changes on the Mac.
  const whole = pictures((await s.host('chat.history', { sessionKey: main })).messages)
  assert.equal(whole.length, 7)
  assert.ok(whole.every((part) => part.mimeType === 'image/png' && part.data.length === 3_600_000))

  // Three in one message, as the event brings them.
  line.events.length = 0
  await s.host('chat.send', { sessionKey: main, message: 'three', idempotencyKey: 'three', attachments: [image(8), image(9), image(10)] })
  const event = await line.event('agent', (payload) => payload.stream === 'user')
  const sent = pictures([(event.data as Fields).message])
  assert.deepEqual(sent.map((part) => !!part.data), [false, true, true])
})

test('six large photos reach a phone at 100 KB a second in under 20 seconds', { timeout: 60_000 }, async (t) => {
  const s = await setup(t, {}, 5, { shrink: async () => ({ data: randomBytes(550_000), mime: 'image/jpeg' }) })
  const { phone, to, line: near } = await s.pair()
  near.close()
  for (let n = 1; n <= 6; n++) {
    await s.host('chat.send', { sessionKey: main, message: 'photo ' + n, idempotencyKey: 'photo-' + n, attachments: [{ type: 'image', mimeType: 'image/jpeg', fileName: n + '.jpg', content: randomBytes(4_000_000).toString('base64') }] })
    await until(() => !s.mac.host().busy())
  }
  let slow = false
  const proxy = createServer((phoneSide) => {
    const mac = connect(to.port, '127.0.0.1')
    phoneSide.pipe(mac)
    for (const socket of [phoneSide, mac]) socket.on('error', () => {})
    phoneSide.on('close', () => mac.destroy())
    mac.on('close', () => phoneSide.destroy())
    mac.on('data', (chunk) => {
      phoneSide.write(chunk)
      if (!slow) return
      mac.pause()
      setTimeout(() => mac.resume(), chunk.length / 100)
    })
  })
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
  const line = await phone.back({ ...to, port: (proxy.address() as AddressInfo).port })
  t.after(() => {
    line.close()
    proxy.close()
  })
  slow = true
  const at = Date.now()
  const { messages } = await line.request<{ messages: any[] }>('chat.history', { sessionKey: main })
  const took = Date.now() - at
  const photos = messages.flatMap((row) => row.content.filter((part: any) => part.type === 'image'))
  assert.deepEqual(photos.map((part) => !!part.data), [false, false, false, false, true, true])
  assert.ok(took > 5000 && took < 20_000, took + ' ms')
})

test('a Bot’s large picture is small in a phone’s list, and whole on the Mac', async (t) => {
  let made = 0
  const s = await setup(t, {}, 5, { shrink: async (picture, edge) => {
    made++
    assert.equal(edge, 256)
    return picture.data![0] === 1 ? { data: Buffer.alloc(9000, 7), mime: 'image/jpeg' } : undefined
  } })
  const face = (n: number, size: number) => 'data:image/png;base64,' + Buffer.alloc(size, n).toString('base64')
  const set = (id: string, avatar: string) => s.host('agents.update', { agentId: id, avatar })
  await set('otto', face(1, 1_500_000))
  await set('wren', face(2, 1_500_000))
  await s.ask({ action: 'createBot', bot: { name: 'Ivy', model: { provider: 'codex', model: 'writer' } } })
  await set('ivy', face(1, 9000))
  const { line } = await s.pair()
  const faces = async (from: Promise<any>) => Object.fromEntries((await from).agents.map((bot: any) => [bot.id, bot.identity.avatar]))
  const phone = await faces(line.request('agents.list'))
  assert.equal(phone.otto, 'data:image/jpeg;base64,' + Buffer.alloc(9000, 7).toString('base64'))
  assert.equal(phone.wren, '', 'one that can’t be made smaller is left out')
  assert.equal(phone.ivy, face(1, 9000))
  assert.equal((await line.request('agent.identity.get', { agentId: 'otto' })).avatar, phone.otto)
  await line.request('agents.list')
  assert.equal(made, 2, 'each is made once')
  assert.equal((await faces(s.host('agents.list'))).wren, face(2, 1_500_000))
})
