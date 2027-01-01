import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { phoneMethods } from '../electron/hqHost/phoneRules'
import { fakeMac, FakePhone, PhoneRefused, readCode } from './support/fake-phone'

// Bots, skills, schedules and files from a phone that may be in the wrong hands, over the real connection.

const main = 'agent:otto:main'
type Fields = Record<string, any>
const refused = (code: string) => (error: unknown) => error instanceof PhoneRefused && error.code === code

async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-phone-secure-')))
  const heard: [string, Fields][] = []
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, { events: (event, payload) => void heard.push([event, payload]) })
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const pair = async (family = 'iPhone') => {
    const { phoneCode } = await mac.ask({ action: 'addPhone' })
    const phone = new FakePhone(family)
    const line = await phone.pair(phoneCode!.code)
    const { port, tlsFingerprint: pin } = readCode(phoneCode!.code)
    return { phone, line, to: { port, pin } }
  }
  const phones = async () => (await mac.ask({ action: 'phones' })).phones!.phones
  const access = async (level: 'ask' | 'folder' | 'full', profile = 'otto') => {
    const { bot } = await mac.ask({ action: 'bot', profile })
    await mac.ask({ action: 'saveBot', profile, revision: bot!.revision, change: { access: level } })
  }
  return { root, mac, heard, pair, phones, access, host: mac.host() }
}
/** A chat that holds a file its Bot made and one it only named. */
function withFiles({ root, host }: Awaited<ReturnType<typeof setup>>) {
  const { folder } = host.bots.get('otto')!
  mkdirSync(join(root, 'home', 'Documents'), { recursive: true })
  const letter = join(root, 'home', 'Documents', 'letter.txt')
  writeFileSync(letter, 'Dear Ivy')
  writeFileSync(join(folder, 'plan.md'), '# Plan')
  host.store.addMessage(main, { id: 'm-a', role: 'assistant', at: 1, run: 'r', text: '', calls: [{ id: 'c1', name: 'write_file', input: { path: 'plan.md' } }, { id: 'c2', name: 'Write', input: { file_path: letter } }] })
  for (const [i, name] of [['c1', 'write_file'], ['c2', 'Write']]) host.store.addMessage(main, { id: 'm-' + i, role: 'tool', at: 2, run: 'r', text: 'done', call: { id: i, name } } as never)
  return { folder, letter }
}

test('no answer, event or error tells a phone where anything is on this Mac', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  withFiles(s)
  await s.mac.service['core']!.skills.create({ name: 'watering', description: 'Water plants', instructions: 'Slowly.', bots: ['otto'] })
  const said: unknown[] = []
  const ask = async (method: string, params: Fields = {}) => {
    try {
      const reply = await line.request<Fields>(method, params)
      said.push(reply)
      return reply
    } catch (error) {
      assert.ok(error instanceof PhoneRefused, method)
      said.push(error.error)
      return {} as Fields
    }
  }
  const { revision } = await ask('hq.bot.get', { agentId: 'otto' })
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision, name: 'Otto', workspace: s.root, folder: s.root })
  await ask('agents.create', { name: 'Juno', workspace: s.root })
  await ask('agents.duplicate', { agentId: 'otto' })
  await ask('agents.list')
  const { files } = await ask('hq.files.list', { sessionKey: main })
  assert.equal(files.length, 2)
  for (const file of files) {
    assert.ok(!('path' in file))
    await ask('hq.files.read', { sessionKey: main, id: file.id })
    await ask('hq.files.read', { sessionKey: main, id: file.id, small: true })
    await ask('hq.files.read', { sessionKey: main, id: file.id, offset: 3 })
  }
  rmSync(join(s.host.bots.get('otto')!.folder, 'plan.md'))
  for (const file of files) await ask('hq.files.read', { sessionKey: main, id: file.id })
  await ask('hq.files.list', { agentId: 'otto' })
  await ask('hq.skills.list', { agentId: 'otto' })
  await ask('hq.skills.set', { agentId: 'otto', name: 'watering', on: false, revision: 'x' })
  await ask('hq.notes.get', { agentId: 'otto' })
  await ask('hq.about.get')
  await ask('cron.add', { agentId: 'otto', name: 'Morning', schedule: { kind: 'every', everyMs: 3_600_000 }, payload: { kind: 'agentTurn', message: 'Go' } })
  await ask('agents.delete', { agentId: 'juno' })
  // Every method with nothing at all, and with a place where a name belongs.
  for (const method of Object.keys(phoneMethods).filter((name) => name !== 'hq.phone.full'))
    for (const value of [undefined, '/Users/me/.ssh/id_ed25519', '../../data/hq-host/host.db'])
      await ask(method, value === undefined ? {} : { agentId: value, sessionKey: value, key: value, id: value, path: value, name: value })
  const all = JSON.stringify([said, line.events])
  // A person's own words come back in a chat, but nothing here was said in one.
  for (const place of [s.root, s.mac.data, 'HQ/Bots', 'HQ/Skills']) assert.ok(!all.includes(place), place)
})

test('a phone adds and reads a tile, and never hears or saves where it is', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  const { folder } = withFiles(s)
  const save = s.mac.service.tiles.tools({ bot: 'otto' }).find((tool) => tool.name === 'save_tile')!
  const { text } = await save.run({ name: 'Garden', content: '<!doctype html><title>Garden</title>Peas' }, { id: 'c', signal: new AbortController().signal, progress() {} })
  const value = text.split('MEDIA:')[1]
  const pin = (place: string) => ({ id: 'otto\u001f' + place, profile: 'otto', value: place, label: 'Garden', kind: 'file', sessionId: main, sessionTitle: '', pinnedAt: 1 })
  const save_ = (place: string, expectedRevision = 0) =>
    line.request<Fields>('hq.sync.save', { name: 'pins', expectedRevision, value: { v: 1, at: 1, by: 'HQ', data: { pins: [pin(place)], pages: [{ id: 'main', name: 'Main' }] } } })
  await assert.rejects(save_(join(folder, 'tiles', 'garden.html')), refused('INVALID_REQUEST'))
  assert.deepEqual(await save_(value), { revision: 1 })
  assert.deepEqual(await line.event('hq.tiles.changed'), { name: 'pins', revision: 1 })
  await assert.rejects(save_(value), refused('CONFLICT'))
  const tile = await line.request<Fields>('hq.tiles.read', { id: value.split(/[:/]/)[1] })
  assert.match(Buffer.from(tile.data, 'base64').toString(), /Peas/)
  for (const id of [join(folder, 'tiles', 'garden.html'), '../tiles/garden.html', 't-' + '0'.repeat(32)]) await assert.rejects(line.request('hq.tiles.read', { id }), refused('NOT_FOUND'), id)
  const all = JSON.stringify([tile, await line.request('hq.sync.get', { name: 'pins' }), line.events, text])
  for (const place of [s.root, s.mac.data, 'HQ/Bots']) assert.ok(!all.includes(place), place)
})

test('a phone can’t name a place to read', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  const { letter, folder } = withFiles(s)
  const secret = join(folder, 'secret.txt')
  writeFileSync(secret, 'Nobody named this')
  for (const id of [secret, letter, 'secret.txt', '../wren/x', 'file://' + secret])
    await assert.rejects(line.request('hq.files.read', { sessionKey: main, id }), refused('NOT_FOUND'), id)
  const { files } = await line.request<Fields>('hq.files.list', { sessionKey: main, path: secret, folder: s.root })
  assert.deepEqual(files.map((file: Fields) => file.name).sort(), ['letter.txt', 'plan.md'])
  const [file] = files
  const reply = await line.request<Fields>('hq.files.read', { sessionKey: main, id: file.id, path: secret, file: secret })
  assert.equal(reply.name, file.name)
  await assert.rejects(line.request('hq.files.read', { sessionKey: 'agent:wren:main', id: file.id }), refused('NOT_FOUND'))
  for (const method of ['agents.files.list', 'agents.files.get', 'agents.files.set']) await assert.rejects(line.request(method, { agentId: 'otto', name: 'SOUL.md' }), refused('FORBIDDEN'))
})

test('Full access over the connection: the phone hears of its own right at once, and others never', async (t) => {
  const s = await setup(t)
  const one = await s.pair()
  const two = await s.pair('iPad')
  assert.equal((one.phone.hello!.phone as Fields).full, false)
  await assert.rejects(one.line.request('hq.phone.full', { on: true }), refused('CONFIRM_REQUIRED'))
  await assert.rejects(one.line.request('agents.create', { name: 'Juno', access: 'full', confirmFullAccess: true }), refused('FULL_ACCESS'))
  assert.deepEqual(await one.line.request('hq.phone.full', { on: true, confirm: true }), { full: true })
  assert.equal((await one.line.event('hq.phone.info')).full, true)
  assert.equal((await one.line.request('hq.phone.info')).full, true)
  assert.equal((await two.line.request('hq.phone.info')).full, false)
  assert.ok(!two.line.events.some(({ event }) => event === 'hq.phone.info'))
  await assert.rejects(one.line.request('agents.create', { name: 'Juno', access: 'full' }), refused('CONFIRM_REQUIRED'))
  await one.line.request('agents.create', { name: 'Juno', access: 'full', confirmFullAccess: true })
  await two.line.event('agents.changed', (p) => p.action === 'created')
  assert.deepEqual(s.heard.filter(([event]) => event === 'hq.access.changed').map(([, p]) => p.kind), ['phone', 'bot'])
  assert.ok(![...one.line.events, ...two.line.events].some(({ event }) => event === 'hq.access.changed'))
  assert.ok(!(one.phone.hello!.features as Fields).events.includes('hq.access.changed'))

  // The Bot stays limited for every other phone.
  await assert.rejects(two.line.request('chat.send', { sessionKey: 'agent:juno:main', message: 'Hi', idempotencyKey: 'a' }), refused('FULL_ACCESS'))
  assert.equal((await two.line.request<Fields>('hq.bot.get', { agentId: 'juno' })).phone, 'read')

  // The switch on the Mac reaches the phone it is about.
  const [{ id }] = (await s.phones()).filter((phone) => phone.full)
  one.line.events.length = 0
  await s.mac.ask({ action: 'phoneFull', id, full: false })
  assert.equal((await one.line.event('hq.phone.info')).full, false)
  await assert.rejects(one.line.request('chat.send', { sessionKey: 'agent:juno:main', message: 'Hi', idempotencyKey: 'b' }), refused('FULL_ACCESS'))
  one.line.close()
  assert.equal(((await one.phone.back(one.to), one.phone.hello!.phone) as Fields).full, false)
})

test('on a read-only Mac a phone can only give up its right', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  await line.request('hq.phone.full', { on: true, confirm: true })
  const { revision } = await line.request<Fields>('hq.bot.get', { agentId: 'otto' })
  s.mac.flags.readOnly = true
  const before = JSON.stringify(s.host.bots.list())
  for (const [method, params] of Object.entries({
    'agents.create': { name: 'Juno' }, 'agents.update': { agentId: 'otto', expectedRevision: revision, name: 'x' }, 'agents.duplicate': { agentId: 'otto' }, 'agents.delete': { agentId: 'otto' },
    'hq.notes.save': { agentId: 'otto', revision: '', text: 'x' }, 'hq.about.save': { revision: '', text: 'x' }, 'hq.skills.set': { agentId: 'otto', name: 'x', on: true, revision: '' },
    'cron.add': { agentId: 'otto' }, 'cron.remove': { id: 'x', expectedConfigRevision: '1' }, 'hq.phone.full': { on: true, confirm: true },
  })) await assert.rejects(line.request(method, params), refused('READ_ONLY'), method)
  assert.equal(JSON.stringify(s.host.bots.list()), before)
  await line.request('hq.bot.get', { agentId: 'otto' })
  await line.request('hq.files.list', { sessionKey: main })
  assert.deepEqual(await line.request('hq.phone.full', { on: false }), { full: false })
  assert.equal((await s.phones())[0].full, false)
  await assert.rejects(line.request('hq.phone.full', { on: true, confirm: true }), refused('READ_ONLY'))
})

test('a phone that is removed while it asks changes nothing', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  const [{ id }] = await s.phones()
  const { host } = s
  const principal = { scopes: new Set<string>(), phone: s.mac.service['phones']!.asHost(id) }
  const { skills } = s.mac.service['core']!
  await skills.create({ name: 'watering', description: 'Water plants', instructions: 'Slowly.', bots: [] })
  const [{ revision }] = await skills.list()
  withFiles(s)
  const { files } = await line.request<Fields>('hq.files.list', { sessionKey: main })
  await s.mac.ask({ action: 'createBot', bot: { name: 'Herald', model: { provider: 'codex', model: 'writer' } } })
  const before = JSON.stringify(host.bots.list())
  // Each of these waits for something first, and the phone is gone before that is there.
  const waits = [
    host.request('hq.skills.set', { agentId: 'otto', name: 'watering', on: true, revision }, principal),
    host.request('agents.delete', { agentId: 'herald' }, principal),
    host.request('hq.files.read', { sessionKey: main, id: files.find((file: Fields) => file.name === 'plan.md').id }, principal),
    host.request('hq.bot.get', { agentId: 'otto' }, principal),
  ]
  const ended = Promise.allSettled(waits)
  await s.mac.ask({ action: 'removePhone', id })
  assert.deepEqual((await ended).map((one) => (one.status === 'rejected' ? one.reason.code : 'answered')), Array(4).fill('HQ_PHONE_REMOVED'))
  assert.deepEqual((await skills.list())[0].bots, [])
  // Whatever still holds its name, too.
  for (const [method, params] of Object.entries({ 'agents.create': { name: 'Juno' }, 'hq.phone.full': { on: true, confirm: true }, 'hq.phone.info': {}, 'agents.list': {}, 'cron.add': { agentId: 'otto' } }))
    await assert.rejects(host.request(method, params, principal), (error) => (error as Fields).code === 'HQ_PHONE_REMOVED', method)
  assert.equal(JSON.stringify(host.bots.list()), before)
  await line.until(() => line.closed !== undefined)
})
