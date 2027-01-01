import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { phoneEvents } from '../electron/hqHost/phoneRules'
import { HostError, type Fields, type HostPhone } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import { HostAlerts } from '../electron/hqHost/alerts'
import { fakeMac } from './support/fake-phone'

type Reply = Record<string, any>
const code = (expected: string) => (error: unknown) => error instanceof HostError && error.code === expected
const face = 'data:image/png;base64,iVBORw0KGgo='

/** A whole Mac, asked as a paired phone would ask, but without the network. */
async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-phone-bots-')))
  const told: string[] = []
  const alerts = new HostAlerts({
    // Everything is off, and it is a quiet hour.
    preferences: () => ({ notifications: false, showBody: false, disabledAlerts: ['work', 'errors', 'approvals', 'questions'], projectNotify: [] }) as never,
    mutedUntil: () => Date.now() + 1e9, name: (id) => id, followed: () => true, watched: () => true, send: () => assert.fail('an ordinary alert'), clear: () => {},
    tell: (title, detail) => void told.push(title + ': ' + detail),
  })
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, { events: (event, payload) => alerts.receive(event, payload) })
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const host = mac.host()
  // Phones as the list keeps them.
  const phones = mac.service['phones']!
  const list = new Map([['p1', { name: 'Wren’s iPhone', full: false }], ['p2', { name: 'Ivy’s iPad', full: false }]])
  Object.assign(phones, {
    has: (id: string) => list.has(id),
    asHost: (id: string): HostPhone => ({ id, get name() { return list.get(id)?.name ?? '' }, get full() { return list.get(id)?.full ?? false } }),
    setFull: (id: string, full: boolean) => void (list.get(id)!.full = full),
  })
  const events: [string, Reply][] = []
  host.listen((event, payload) => events.push([event, payload]))
  const ask = (method: string, params: Fields = {}, id = 'p1') => host.request(method, params, { scopes: new Set(), phone: phones.asHost(id) }) as Promise<Reply>
  const window = (method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<Reply>
  const access = (level: 'ask' | 'folder' | 'full', bot = 'otto') => host.bots.save(bot, host.bots.get(bot)!.revision, { access: level })
  const revision = (bot = 'otto') => host.bots.get(bot)!.revision
  const given = () => events.filter(([event]) => event === 'hq.access.changed').map(([, payload]) => payload)
  return { root, mac, host, list, events, ask, window, access, revision, given, told, phones }
}

test('a phone makes a Bot whole, and hears no folder', async (t) => {
  const { root, ask, host, events } = await setup(t)
  const made = await ask('agents.create', { name: 'Juno', model: 'codex/thinker', thinkingLevel: 'high', emoji: '🌿', avatar: face, instructions: 'Be brief.', access: 'folder', workspace: '/Users/me/private' })
  assert.deepEqual(made, { ok: true, agentId: 'juno', name: 'Juno', revision: 1 })
  assert.deepEqual(await ask('hq.bot.get', { agentId: 'juno' }), {
    agentId: 'juno', name: 'Juno', description: '', emoji: '🌿', avatar: face, model: 'codex/thinker', thinkingLevel: 'high',
    instructions: 'Be brief.', instructionsLimit: 100_000, access: 'folder', autoApprove: false, revision: 1,
  })
  assert.equal(host.bots.get('juno')!.folder, join(root, 'home', 'HQ', 'Bots', 'juno'))
  assert.deepEqual((await ask('agents.list')).agents.at(-1).revision, 1)
  // With only a name it is as careful as any new Bot.
  await ask('agents.create', { name: 'Herald' })
  const herald = await ask('hq.bot.get', { agentId: 'herald' })
  assert.deepEqual([herald.access, herald.model, herald.thinkingLevel], ['ask', 'codex/writer', null])

  // Anything wrong leaves no half-made Bot.
  const before = host.bots.list().length
  events.length = 0
  for (const wrong of [
    { name: '' }, { name: 'x'.repeat(81) }, { name: 7 }, { model: 'nobody/else' }, { model: 'writer' }, { thinkingLevel: 'HIGH' }, { thinkingLevel: 3 }, { access: 'all' }, { avatar: 'https://example.com/a.png' },
    { avatar: '/Users/me/a.png' }, { avatar: 'data:image/png;base64,' + 'A'.repeat(3 * 1024 * 1024) }, { instructions: 'x'.repeat(100_001) }, { instructions: ['x'] }, { confirmFullAccess: 'yes' },
  ])
    await assert.rejects(ask('agents.create', { name: 'Ivy', ...wrong }), code('INVALID_REQUEST'), JSON.stringify(wrong).slice(0, 60))
  assert.equal(host.bots.list().length, before)
  assert.ok(!existsSync(join(root, 'home', 'HQ', 'Bots', 'ivy')) && !events.length)
})

test('a change is one save over the version that was read', async (t) => {
  const { ask, window, revision, events, host } = await setup(t)
  events.length = 0
  const at = revision()
  const saved = await ask('agents.update', { agentId: 'otto', expectedRevision: at, name: 'Otto the Great', emoji: '🐢', avatar: face, model: 'codex/thinker', thinkingLevel: 'off', instructions: 'Sing.', access: 'folder' })
  assert.deepEqual(saved, { ok: true, agentId: 'otto', revision: at + 1 })
  assert.deepEqual(events, [['agents.changed', { action: 'updated', agentId: 'otto' }]])
  const bot = await ask('hq.bot.get', { agentId: 'otto' })
  assert.deepEqual([bot.name, bot.emoji, bot.avatar, bot.model, bot.thinkingLevel, bot.instructions, bot.access], ['Otto the Great', '🐢', face, 'codex/thinker', 'off', 'Sing.', 'folder'])

  await assert.rejects(ask('agents.update', { agentId: 'otto', expectedRevision: at, name: 'Late' }), (error) => code('CONFLICT')(error) && /changed elsewhere/.test((error as Error).message))
  for (const expectedRevision of [undefined, null, String(at + 1), 1.5])
    await assert.rejects(ask('agents.update', { agentId: 'otto', expectedRevision, name: 'x' }), code('INVALID_REQUEST'))
  await assert.rejects(ask('agents.update', { agentId: 'otto', expectedRevision: revision() }), code('INVALID_REQUEST'))

  // A level goes with its model, unless it is the same one.
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), model: 'codex/thinker' })
  assert.equal((await ask('hq.bot.get', { agentId: 'otto' })).thinkingLevel, 'off')
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), model: 'codex/writer', avatar: null })
  const next = await ask('hq.bot.get', { agentId: 'otto' })
  assert.deepEqual([next.thinkingLevel, next.avatar], [null, ''])
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), thinkingLevel: 'low' })
  assert.equal(host.bots.get('otto')!.model!.effort, 'low')
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), thinkingLevel: null })
  assert.equal(host.bots.get('otto')!.model!.effort, undefined)

  // Windows go on as before, and may say which version they saw.
  assert.deepEqual(await window('agents.update', { agentId: 'otto', name: 'Otto' }), { ok: true, agentId: 'otto' })
  await assert.rejects(window('agents.update', { agentId: 'otto', name: 'x', expectedRevision: 1 }), code('CONFLICT'))
})

test('Full access from a phone: its own right first, then the yes of the person, and the Mac tells', async (t) => {
  const { ask, access, revision, given, told, host, list } = await setup(t)
  const make = (more: Fields) => ask('agents.create', { name: 'Juno', access: 'full', ...more })
  const raise = (more: Fields) => ask('agents.update', { agentId: 'otto', expectedRevision: revision(), access: 'full', ...more })
  for (const more of [{}, { confirmFullAccess: true }]) {
    await assert.rejects(make(more), code('FULL_ACCESS'))
    await assert.rejects(raise(more), code('FULL_ACCESS'))
  }
  await assert.rejects(ask('hq.phone.full', { on: true }), (error) => code('CONFIRM_REQUIRED')(error) && (error as HostError).details?.code === 'CONFIRM_REQUIRED' && (error as Error).message === 'Confirm that it is you first.')
  await assert.rejects(ask('hq.phone.full', { on: true, confirm: false }), code('CONFIRM_REQUIRED'))
  for (const wrong of [{}, { on: 'yes', confirm: true }, { on: true, confirm: 1 }]) await assert.rejects(ask('hq.phone.full', wrong), code('INVALID_REQUEST'))
  assert.deepEqual([given().length, list.get('p1')!.full], [0, false])

  // Only ever the phone that asks, whatever it says.
  assert.deepEqual(await ask('hq.phone.full', { on: true, confirm: true, id: 'p2', phone: 'p2' }), { full: true })
  assert.deepEqual([...list.values()].map((phone) => phone.full), [true, false])
  assert.deepEqual(await ask('hq.phone.full', { on: true, confirm: true }), { full: true })
  await assert.rejects(make({}), code('CONFIRM_REQUIRED'))
  await assert.rejects(raise({ confirmFullAccess: false }), code('CONFIRM_REQUIRED'))
  assert.deepEqual([host.bots.list().length, host.bots.get('otto')!.access], [2, 'ask'])
  await make({ confirmFullAccess: true })
  await raise({ confirmFullAccess: true })
  assert.deepEqual(given().map(({ at, ...one }) => (assert.equal(typeof at, 'number'), one)), [
    { kind: 'phone', phone: { id: 'p1', name: 'Wren’s iPhone' } },
    { kind: 'bot', phone: { id: 'p1', name: 'Wren’s iPhone' }, agentId: 'juno', name: 'Juno' },
    { kind: 'bot', phone: { id: 'p1', name: 'Wren’s iPhone' }, agentId: 'otto', name: 'Otto' },
  ])
  // Past every switch and quiet hour.
  assert.deepEqual(told, ['Full access: Wren’s iPhone can now use Bots with Full access.', 'Full access: Wren’s iPhone gave Juno Full access.', 'Full access: Wren’s iPhone gave Otto Full access.'])
  assert.ok(!phoneEvents.has('hq.access.changed'))

  // Keeping it, taking it away and changes on this Mac tell nothing.
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), access: 'full', name: 'Otto' })
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), access: 'folder' })
  assert.deepEqual(await ask('hq.phone.full', { on: false }), { full: false })
  access('full')
  assert.equal(told.length, 3)
})

test('Full access with a new name: the Mac names the Bot the person knows', async (t) => {
  const { ask, revision, given, told } = await setup(t)
  await ask('hq.phone.full', { on: true, confirm: true })
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), access: 'full', confirmFullAccess: true, name: 'Weather' })
  assert.deepEqual([given().at(-1)!.name, given().at(-1)!.renamed], ['Otto', 'Weather'])
  assert.equal(told.at(-1), 'Full access: Wren’s iPhone gave Otto Full access and renamed it “Weather”.')
})

test('a Bot has a name that can be seen', async (t) => {
  const { ask, revision, host } = await setup(t)
  for (const name of ['\u200b\u2060', '\u3164', '\u2800', '\u00ad\ufe0f', '\u200d \u115f'])
    for (const change of [() => ask('agents.create', { name, access: 'ask' }), () => ask('agents.update', { agentId: 'otto', expectedRevision: revision(), name })])
      await assert.rejects(change(), (error) => code('INVALID_REQUEST')(error) && (error as Error).message === 'Choose a name of up to 80 characters.')
  for (const name of ['오토', '🐙', '奥托', 'أوتو', '7']) {
    await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), name })
    assert.equal(host.bots.get('otto')!.name, name)
  }
})

test('a phone that may only read a Bot can hold it back, and change nothing else', async (t) => {
  const { ask, access, revision, host } = await setup(t)
  access('full')
  assert.equal((await ask('hq.bot.get', { agentId: 'otto' })).phone, 'read')
  const update = (more: Fields) => ask('agents.update', { agentId: 'otto', expectedRevision: revision(), ...more })
  for (const more of [{ name: 'x' }, { access: 'full' }, { access: 'ask', name: 'x' }, { access: 'folder', instructions: 'x' }, { access: 'full', confirmFullAccess: true }])
    await assert.rejects(update(more), code('FULL_ACCESS'), JSON.stringify(more))
  await assert.rejects(ask('agents.delete', { agentId: 'otto' }), code('FULL_ACCESS'))
  await assert.rejects(ask('agents.duplicate', { agentId: 'otto' }), code('FULL_ACCESS'))
  await assert.rejects(ask('hq.notes.save', { agentId: 'otto', revision: (await ask('hq.notes.get', { agentId: 'otto' })).revision, text: 'x' }), code('FULL_ACCESS'))
  await assert.rejects(ask('hq.skills.set', { agentId: 'otto', name: 'x', on: true, revision: '' }), code('FULL_ACCESS'))
  await update({ access: 'folder' })
  assert.equal(host.bots.get('otto')!.access, 'folder')
  // From ask to folder asks for nothing more.
  await update({ access: 'ask' })
  await update({ access: 'folder' })
})

test('a window can’t give Full access here', async (t) => {
  const { window, host } = await setup(t)
  for (const more of [{ access: 'full' }, { access: 'full', confirmFullAccess: true }, { access: 'ask' }, { instructions: 'x' }, { confirmFullAccess: true }])
    await assert.rejects(window('agents.update', { agentId: 'otto', ...more }), (error) => code('INVALID_REQUEST')(error) && (error as Error).message === 'Change this on the Bot’s page in HQ.')
  await window('agents.create', { name: 'Juno', access: 'full', confirmFullAccess: true })
  assert.equal(host.bots.get('juno')!.access, 'ask')
  for (const name of ['hq.bot.get', 'hq.phone.full', 'hq.notes.get', 'hq.about.save', 'hq.skills.set']) await assert.rejects(window(name, { agentId: 'otto', on: true, confirm: true }), code('UNKNOWN_METHOD'))
})

test('a copy has the settings and skills of the original, and never Full access', async (t) => {
  const { ask, window, mac, host, list, revision, access } = await setup(t)
  const { skills } = mac.service['core']!
  await skills.create({ name: 'watering', description: 'Water plants', instructions: 'Slowly.', bots: ['otto'] })
  await skills.create({ name: 'reading', description: 'Read', instructions: 'Aloud.', bots: 'all' })
  await skills.create({ name: 'singing', description: 'Sing', instructions: 'Loudly.', bots: ['wren'] })
  await ask('agents.update', { agentId: 'otto', expectedRevision: revision(), emoji: '🐢', avatar: face, model: 'codex/thinker', thinkingLevel: 'high', instructions: 'Sing.', access: 'folder' })
  const copy = await ask('agents.duplicate', { agentId: 'otto' })
  assert.deepEqual(copy, { ok: true, agentId: 'otto-2', name: 'Otto 2', revision: 1, access: 'folder' })
  const { agentId: _a, name: _b, revision: _c, ...one } = await ask('hq.bot.get', { agentId: 'otto' })
  const { agentId: _d, name: _e, revision: _f, ...two } = await ask('hq.bot.get', { agentId: 'otto-2' })
  assert.deepEqual(two, one)
  assert.notEqual(host.bots.get('otto-2')!.folder, host.bots.get('otto')!.folder)
  const on = async (agentId: string) => (await ask('hq.skills.list', { agentId })).skills.filter((skill: Reply) => skill.on).map((skill: Reply) => skill.name)
  assert.deepEqual([await on('otto-2'), await on('otto')], [['reading', 'watering'], ['reading', 'watering']])

  access('full')
  list.get('p1')!.full = true
  assert.equal((await ask('agents.duplicate', { agentId: 'otto', name: 'Twin' })).access, 'ask')
  assert.equal((await window('agents.duplicate', { agentId: 'otto' })).name, 'Otto 3')
  assert.ok(host.bots.list().filter((bot) => bot.access === 'full').length === 1)
  const long = await ask('agents.create', { name: 'x'.repeat(80) })
  assert.equal((await ask('agents.duplicate', { agentId: long.agentId })).name, 'x'.repeat(78) + ' 2')
})

test('a Bot deleted from a phone leaves its files, and the last one stays', async (t) => {
  const { ask, host } = await setup(t)
  const { folder } = host.bots.get('otto')!
  writeFileSync(join(folder, 'poem.txt'), 'Peas')
  assert.deepEqual(await ask('agents.delete', { agentId: 'otto', deleteFiles: true }), { ok: true, agentId: 'otto' })
  assert.ok(existsSync(join(folder, 'poem.txt')))
  await assert.rejects(ask('agents.delete', { agentId: 'otto' }), code('NOT_FOUND'))
  await assert.rejects(ask('agents.delete', { agentId: 'wren' }), code('LAST_BOT'))
})

test('notes, and what the person says about themselves', async (t) => {
  const { ask, access, list } = await setup(t)
  const notes = await ask('hq.notes.get', { agentId: 'otto' })
  assert.deepEqual([notes.text, notes.limit, notes.agentId], ['', 12_000, 'otto'])
  const saved = await ask('hq.notes.save', { agentId: 'otto', revision: notes.revision, text: 'Likes tea' })
  assert.deepEqual([saved.text, saved.agentId], ['Likes tea', 'otto'])
  await assert.rejects(ask('hq.notes.save', { agentId: 'otto', revision: notes.revision, text: 'Stale' }), code('CONFLICT'))
  await ask('hq.notes.save', { agentId: 'otto', revision: saved.revision, text: '' })
  for (const wrong of [{ text: 'x' }, { revision: 'x' }, { revision: 'x', text: null }, { revision: 1, text: 'x' }]) {
    await assert.rejects(ask('hq.notes.save', { agentId: 'otto', ...wrong }), code('INVALID_REQUEST'))
    await assert.rejects(ask('hq.about.save', wrong), code('INVALID_REQUEST'))
  }
  const about = await ask('hq.about.get')
  assert.deepEqual([about.text, about.limit, about.canSave], ['', 4000, true])
  const mine = await ask('hq.about.save', { revision: about.revision, text: 'I have a cat' })
  assert.deepEqual([mine.text, mine.canSave], ['I have a cat', true])
  // Every Bot reads it, so one with Full access closes it for a phone that may not use that Bot.
  access('full', 'wren')
  assert.deepEqual(await ask('hq.about.get'), { ...mine, canSave: false })
  await assert.rejects(ask('hq.about.save', { revision: mine.revision, text: 'x' }), code('FULL_ACCESS'))
  list.get('p1')!.full = true
  await ask('hq.about.save', { revision: mine.revision, text: 'x' })
})

test('skills are turned on and off for one Bot, over the version that was read', async (t) => {
  const { ask, mac, root, events } = await setup(t)
  const { skills } = mac.service['core']!
  await skills.create({ name: 'reading', description: 'Read', instructions: 'Aloud.', bots: 'all' })
  await skills.create({ name: 'watering', description: 'Water plants', instructions: 'Slowly.', bots: [] })
  mkdirSync(join(root, 'home', 'HQ', 'Skills', 'broken'))
  const list = async (agentId = 'otto') => (await ask('hq.skills.list', { agentId })).skills as Reply[]
  const [broken, reading, watering] = await list()
  assert.deepEqual(Object.keys(watering).sort(), ['description', 'everyone', 'name', 'on', 'revision', 'scripts'])
  assert.deepEqual([broken.on, !!broken.problem, reading.on, reading.everyone, watering.on, watering.everyone], [false, true, true, true, false, false])
  const set = (skill: Reply, on: unknown, agentId = 'otto', more: Fields = {}) => ask('hq.skills.set', { agentId, name: skill.name, on, revision: skill.revision, ...more })
  events.length = 0
  assert.deepEqual((await set(watering, true)).skill, { ...watering, on: true })
  assert.deepEqual(events, [['agents.changed', { action: 'updated', agentId: 'otto' }]])
  // Two at once both count.
  await Promise.all([set(watering, false), set(watering, true, 'wren')])
  assert.deepEqual([(await list())[2].on, (await list('wren'))[2].on], [false, true])
  // One for everyone is then on for all the others there are now.
  assert.deepEqual((await set(reading, false)).skill, { ...reading, on: false, everyone: false })
  assert.equal((await list('wren'))[1].on, true)
  await ask('agents.create', { name: 'Juno' })
  assert.equal((await list('juno'))[1].on, false)
  await assert.rejects(set(broken, true), code('INVALID_REQUEST'))
  await set(broken, false)
  await assert.rejects(set(watering, true, 'otto', { revision: 'old' }), code('CONFLICT'))
  await assert.rejects(set(watering, 'yes'), code('INVALID_REQUEST'))
  await assert.rejects(set({ name: '../../data', revision: '' }, true), code('NOT_FOUND'))
  await assert.rejects(ask('hq.skills.list', { agentId: 'nobody' }), code('NOT_FOUND'))
})

test('schedules: made, moved and deleted only for Bots this phone may use', async (t) => {
  const { ask, access, list, window } = await setup(t)
  const plan = { schedule: { kind: 'every', everyMs: 3_600_000, folder: '/Users/me' }, payload: { kind: 'agentTurn', message: 'Water the plants', cwd: '/Users/me' }, sessionTarget: 'isolated', wakeMode: 'now', delivery: { mode: 'none' } }
  const job = await ask('cron.add', { agentId: 'otto', name: 'Morning', ...plan, workspace: '/Users/me' })
  assert.ok(!JSON.stringify(job).includes('/Users/me'))
  assert.deepEqual([job.agentId, job.enabled, job.job.id], ['otto', true, job.id])
  await assert.rejects(ask('cron.add', { agentId: 'otto', name: 'x', ...plan, delivery: { mode: 'webhook', to: 'https://example.com' } }), code('INVALID_REQUEST'))
  await assert.rejects(ask('cron.add', { agentId: 'otto', name: 'x', ...plan, enabled: 'yes' }), code('INVALID_REQUEST'))
  const update = (patch: Fields, revision?: unknown) => ask('cron.update', { id: job.id, patch, ...(revision ? { expectedConfigRevision: revision } : {}) })
  await assert.rejects(update({ name: 'x' }), code('INVALID_REQUEST'))
  for (const patch of [{}, { folder: 'x' }, { enabled: 'no' }, { agentId: 7 }]) await assert.rejects(update(patch, job.configRevision), code('INVALID_REQUEST'))
  const named = await update({ name: 'Evening', payload: { message: 'Close the door' } }, job.configRevision)
  assert.deepEqual([named.name, named.payload.message], ['Evening', 'Close the door'])
  await assert.rejects(update({ name: 'x' }, job.configRevision), code('CONFLICT'))

  access('full', 'wren')
  await assert.rejects(ask('cron.add', { agentId: 'wren', name: 'x', enabled: false, ...plan }), code('FULL_ACCESS'))
  await assert.rejects(update({ agentId: 'wren', enabled: false }, named.configRevision), code('FULL_ACCESS'))
  const hers = await window('cron.add', { agentId: 'wren', name: 'Hers', ...plan })
  const change = (patch: Fields) => ask('cron.update', { id: hers.id, expectedConfigRevision: hers.configRevision, patch })
  // Taking it over to a Bot of one's own would be a way around.
  for (const patch of [{ agentId: 'otto' }, { name: 'x' }, { enabled: false, name: 'x' }, { enabled: true }]) await assert.rejects(change(patch), code('FULL_ACCESS'))
  await assert.rejects(ask('cron.remove', { id: hers.id, expectedConfigRevision: hers.configRevision }), code('FULL_ACCESS'))
  assert.equal((await change({ enabled: false })).enabled, false)
  list.get('p1')!.full = true

  await assert.rejects(ask('cron.remove', { id: job.id }), code('INVALID_REQUEST'))
  await assert.rejects(ask('cron.remove', { id: job.id, expectedConfigRevision: job.configRevision }), code('CONFLICT'))
  const remove = () => ask('cron.remove', { id: job.id, expectedConfigRevision: named.configRevision })
  assert.deepEqual(await remove(), { ok: true, removed: true })
  assert.deepEqual(await remove(), { ok: true, removed: false })
})

test('a chat’s look and thinking from a phone', async (t) => {
  const { ask, access, host } = await setup(t)
  assert.deepEqual((host.hello() as Reply).features.extras, ['session.look', 'thinking', 'tiles'])
  const key = 'agent:otto:hq-side'
  const made = await ask('sessions.create', { key, agentId: 'otto', thinkingLevel: 'high', icon: 'leaf' })
  assert.deepEqual([made.thinkingLevel, made.icon], ['high', undefined])
  const patch = async (change: Fields) => (await ask('sessions.patch', { key, ...change })).entry as Reply
  const row = await patch({ thinkingLevel: 'off', icon: 'leaf', color: 'green', snoozedUntil: 5000 })
  assert.deepEqual([row.thinkingLevel, row.icon, row.color, row.snoozedUntil], ['off', 'leaf', 'green', 5000])
  const plain = await patch({ thinkingLevel: null, icon: null, color: null, snoozedUntil: null })
  assert.deepEqual([plain.thinkingLevel, plain.icon, plain.color, plain.snoozedUntil], [null, undefined, undefined, undefined])
  for (const wrong of [{ thinkingLevel: 3 }, { thinkingLevel: 'Very high' }, { icon: 7 }, { color: 'x'.repeat(201) }, { snoozedUntil: 'soon' }]) await assert.rejects(patch(wrong), code('INVALID_REQUEST'))
  access('full')
  await assert.rejects(patch({ thinkingLevel: 'low' }), code('FULL_ACCESS'))
  assert.equal((await patch({ icon: 'sun' })).icon, 'sun')
})

test('auto-approval is an additional confirmed choice for this phone and this Bot only', async (t) => {
  const { ask, window, given, told, revision, host } = await setup(t)
  assert.deepEqual(await ask('hq.bot.approvals'), { autoApprove: true })
  const bot = () => ask('hq.bot.get', { agentId: 'otto' })
  const change = (more: Fields, id = 'p1') =>
    ask('agents.update', { agentId: 'otto', expectedRevision: revision(), ...more }, id)
  const enable = { autoApprove: true, confirmFullAccess: true, confirmAutoApprove: true }
  await assert.rejects(change(enable), code('INVALID_REQUEST'))
  await assert.rejects(change({ ...enable, access: 'full' }), code('FULL_ACCESS'))
  await ask('hq.phone.full', { on: true, confirm: true })
  await change({ access: 'full', confirmFullAccess: true })
  assert.equal((await bot()).autoApprove, false)
  await assert.rejects(change({ ...enable, autoApprove: 'true' }), code('INVALID_REQUEST'))
  await assert.rejects(change({ ...enable, confirmAutoApprove: false }), code('CONFIRM_REQUIRED'))
  await assert.rejects(change({ ...enable, confirmFullAccess: false }), code('CONFIRM_REQUIRED'))
  await assert.rejects(change(enable, 'p2'), code('FULL_ACCESS'))
  await assert.rejects(window('agents.update', { agentId: 'otto', ...enable }), code('INVALID_REQUEST'))
  await change(enable)
  assert.equal((await bot()).autoApprove, true)
  assert.equal(given().at(-1)?.autoApprove, true)
  assert.match(told.at(-1)!, /auto-approval for Otto/)
  const copy = await ask('agents.duplicate', { agentId: 'otto' })
  assert.equal(host.bots.get(copy.agentId)?.access, 'ask')
  assert.equal((await ask('hq.bot.get', { agentId: copy.agentId })).autoApprove, false)
  await change({ access: 'ask' }, 'p2')
  await change({ access: 'full', confirmFullAccess: true })
  assert.equal((await bot()).autoApprove, false)
  await assert.rejects(ask('agents.create', { name: 'Juno', ...enable, access: 'full', confirmAutoApprove: false }), code('CONFIRM_REQUIRED'))
  await ask('agents.create', { name: 'Juno', ...enable, access: 'full' })
  assert.equal((await ask('hq.bot.get', { agentId: 'juno' })).autoApprove, true)
})
