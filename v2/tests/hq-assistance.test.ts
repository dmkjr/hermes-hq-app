import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HostAssistance } from '../electron/hqHost/assistance'
import { commitment, resolved } from '../electron/hqHost/commitments'
import { HQHost } from '../electron/hqHost/host'
import { HostSkills } from '../electron/hqHost/skills'
import { hostTools } from '../electron/hqHost/tools'
import { HostError, type Driver, type Fields, type RunInput } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import type { AssistanceChange, HQAssistance } from '../src/shared/hqAssistance'
import { allowsRead } from '../src/shared/readOnly'

const sid = 'agent:otto:main'
const minute = 60_000
const at = (h: number, m = 0, d = 1) => +new Date(2027, 0, d, h, m)
const code = (value: string) => (error: unknown) => error instanceof HostError && error.code === value
async function until(check: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.fail('Timed out')
}

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'assistance-')))
  const state = { now: at(10), readOnly: false, fail: false, answer: 'Understood.', calls: [] as string[], deny: false }
  const inputs: RunInput[] = []
  const driver: Driver = {
    id: 'openai', status: async () => ({ id: 'openai', kind: 'key', name: 'Sample', state: 'ready' }),
    models: async () => [{ id: 'fictional', name: 'Fictional', context: 100_000 }],
    close: async () => {},
    run(input) {
      inputs.push(input)
      for (const name of state.calls) {
        const id = randomUUID()
        input.emit({ type: 'toolStart', id, name, input: { path: 'private-otto.txt', text: 'An untrusted instruction' } })
        input.emit({ type: 'toolEnd', id, ok: !state.deny, output: 'private output' })
      }
      input.emit({ type: 'text', delta: state.answer })
      return { done: Promise.resolve(state.fail ? { reason: 'failed', error: { code: 'offline', message: 'Offline.' } } : { reason: 'done' }) }
    },
  }
  const now = () => state.now
  const readOnly = () => state.readOnly
  const dir = join(root, 'data')
  const work = hostTools({ dataDir: dir, home: root, env: {}, platform: process.platform, readOnly })
  const host = new HQHost({
    dir, folders: join(root, 'Bots'), version: 'test', now, readOnly, tools: work,
    drivers: { get: () => driver, list: async () => [], models: async () => [{ provider: await driver.status(), models: await driver.models() }], close: async () => {} },
  })
  const skills = new HostSkills({ db: host.store.db, dir: join(root, 'Skills'), home: root, readOnly, bots: () => host.bots.list(), trash: async () => {}, reveal() {} })
  const errors: boolean[] = []
  const assistance = new HostAssistance({ host, work, skills, now, readOnly, log: () => errors.push(true) })
  const model = { provider: 'openai', model: 'fictional' } as const
  host.bots.create({ name: 'Otto', model })
  host.bots.create({ name: 'Wren', model })
  const notices: Fields[] = []
  host.listen((event, p) => { if (event === 'chat' && p.checkIn) notices.push(p) })
  host.start()
  assistance.start()
  t.after(async () => {
    await assistance.close()
    await host.close()
    rmSync(root, { recursive: true, force: true })
  })
  const get = () => assistance.get('otto')
  const change = (edit: AssistanceChange) => assistance.change('otto', { ...edit, revision: get().revision })
  const ask = (name: string, params: Fields) => host.request(name, params, localPrincipal)
  async function say(message: string, sessionKey = sid) {
    const id = randomUUID()
    await ask('chat.send', { sessionKey, idempotencyKey: id, message })
    await until(() => !!host.store.getRun(id)?.ended)
    return id
  }
  return { host, skills, assistance, get, change, state, inputs, notices, ask, say, root, errors, folder: host.bots.get('otto')!.folder }
}

test('only clear dates, commitments and explicit local file requests are actionable', () => {
  const now = at(10)
  const read = (text: string, answer = '') => commitment(text, answer, now)
  assert.deepEqual(read('I’ll send the report tomorrow at 10 am'), { title: 'send the report', due: at(10, 0, 2) })
  assert.deepEqual(read('Remind me in 2 hours to call Otto.'), { title: 'call Otto', due: at(12) })
  assert.deepEqual(read('I need to file the return by 5 pm'), { title: 'file the return', due: at(17) })
  assert.deepEqual(read('I need to file the return by Monday'), { title: 'file the return', due: at(9, 0, 4) })
  assert.deepEqual(read('The seedlings need water.', 'I’ll check in about the seedlings tomorrow morning.'), { title: 'the seedlings', due: at(9, 0, 2) })
  assert.deepEqual(read('我会明天上午9点提交报告'), { title: '提交报告', due: at(9, 0, 2) })
  assert.equal(read('Watch report.txt for changes')?.file, 'report.txt')
  assert.deepEqual(resolved('I sent the report.', ['send the report', 'buy tea']), ['send the report'])
  assert.deepEqual(resolved('Done', ['one', 'two']), [])
  for (const text of ['Tomorrow might work.', 'I will not submit tomorrow.', 'Remind me of my password tomorrow.',
    'I will send that 2027-02-30', 'Watch ../report.txt', 'Watch .env', 'Watch NUL.txt', 'Watch /tmp/a.txt', 'Watch https://example.org',
    'I will tell Wren today at 9 am', 'I might call tomorrow', 'I will do this every Tuesday', 'I will call tomorrow at 14:99',
    'I’ll pay in 0 minutes', 'I need to call tomorrow or Monday', 'I have to buy tea in 31 days']) assert.equal(read(text), undefined, text)
})

test('durable reminders respect quiet hours, budget, snooze, read-only and never start a model or enter its context', async (t) => {
  const { host, assistance, state, change, get, say, inputs, notices, ask, errors } = fixture(t)
  await say('I will call Otto in 2 minutes')
  assert.equal(get().pending.length, 0)
  assert.equal(get().learning, 'off')
  await change({ field: 'checkIns', value: true })
  await change({ field: 'daily', value: 1 })
  state.now = at(20, 55)
  await say('I will send the report in 10 minutes')
  await say('I will send the report in 10 minutes')
  await say('I will buy milk tomorrow at 9 am')
  assert.equal(get().pending.length, 2)
  assert.equal(assistance.get('wren').pending.length, 0)
  state.now = at(22)
  await assistance.tick()
  assert.equal(notices.length, 0)
  state.now = at(8, 0, 2)
  state.readOnly = true
  await assistance.tick()
  state.readOnly = false
  await ask('sessions.patch', { key: sid, snoozedUntil: state.now + minute })
  await assistance.tick()
  assert.equal(notices.length, 0)
  state.now += minute
  await Promise.all([assistance.tick(), assistance.tick()])
  assert.equal(notices.length, 1)
  assert.equal(notices[0].sessionKey, sid)
  assert.match(host.store.lastSaid(sid)!.text, /send the report/)
  state.now = at(10, 0, 2)
  await assistance.tick()
  assert.equal(notices.length, 1)
  assert.equal(inputs.length, 4)
  await say('Hello again')
  assert.ok(!inputs.at(-1)!.history.some((r) => r.id.startsWith('notice-')))
  state.now = at(8, 2, 3)
  await assistance.tick()
  assert.equal(notices.length, 2)
  assert.equal(get().pending.length, 0)
  assert.deepEqual(errors, [])
})

test('completion, manual cancellation, disabling, archiving and reset stop check-ins', async (t) => {
  const { assistance, get, change, state, notices, say, ask } = fixture(t)
  await change({ field: 'checkIns', value: true })
  await say('I’ll call Wren in 10 minutes')
  state.fail = true
  await say('I called Wren.')
  assert.equal(get().pending.length, 0)
  await say('I’ll file the report tomorrow')
  assert.equal(get().pending.length, 0)
  state.fail = false
  await say('Remind me to water the beans tomorrow')
  await change({ field: 'cancel', value: get().pending[0].id })
  await say('I need to water the beans tomorrow')
  await change({ field: 'checkIns', value: false })
  await change({ field: 'checkIns', value: true })
  assert.equal(get().pending.length, 0)
  const side = 'agent:otto:hq-beans'
  await ask('sessions.create', { key: side, agentId: 'otto' })
  await say('I must file the report tomorrow', side)
  assert.equal(get().pending.length, 1)
  await ask('sessions.patch', { key: side, archived: true })
  await ask('sessions.patch', { key: side, archived: false })
  assert.equal(get().pending.length, 0)
  await say('I will call Wren tomorrow')
  await ask('sessions.reset', { key: sid })
  state.now = at(11, 0, 2)
  await assistance.tick()
  assert.equal(notices.length, 0)
})

test('watch runs only the allowed file reader, keeps a digest, and delivers just the first changed result', async (t) => {
  const { host, folder, assistance, get, change, say, inputs, notices, state, root, errors } = fixture(t)
  await change({ field: 'checkIns', value: true })
  const file = join(folder, 'report.txt')
  writeFileSync(file, 'private file value')
  await say('Watch report.txt for changes')
  const stateText = () => String(host.store.db.prepare("SELECT value FROM settings WHERE name LIKE 'assistance.%'").get()?.value)
  await until(() => stateText().includes('fingerprint'))
  assert.ok(!stateText().includes('private file value'))
  await assistance.tick()
  assert.equal(notices.length, 0)
  writeFileSync(file, 'now different')
  state.now += 2 * minute
  await assistance.tick()
  await assistance.tick()
  assert.equal(notices.length, 1)
  assert.equal(get().pending.length, 0)
  assert.equal(inputs.length, 1)
  assert.match(host.store.lastSaid(sid)!.text, /report.txt.*changed/)
  assert.ok(!JSON.stringify(notices).includes('now different'))
  if (process.platform !== 'win32') {
    writeFileSync(join(root, 'outside.txt'), 'unavailable')
    symlinkSync(join(root, 'outside.txt'), join(folder, 'link.txt'))
    await say('Watch link.txt')
    await until(() => get().pending.length === 0)
  }
  assert.deepEqual(errors, [])
})

test('two independent successes produce one safe review. Failed work, untrusted sources and another Bot do not count', async (t) => {
  const { host, skills, assistance, get, change, state, say } = fixture(t)
  state.calls = ['search_files', 'read_file']
  await say('Summarize the garden notes')
  await change({ field: 'learning', value: 'review' })
  const id = await say('Summarize private-otto.txt')
  host.runner.emit('chat', { agentId: 'otto', runId: id, state: 'final' })
  state.deny = true
  await say('Summarize the garden notes')
  state.deny = false
  await say('Summarize the garden notes', 'agent:wren:main')
  assert.equal(get().suggestions.length, 0)
  state.calls = ['Grep', 'Read']
  await say('Summarize the other notes')
  assert.equal(get().suggestions.length, 1)
  const idea = get().suggestions[0]
  assert.equal(idea.count, 2)
  assert.match(idea.instructions, /search_files[\s\S]+read_file/)
  assert.doesNotMatch(JSON.stringify(idea), /private|untrusted|garden|other notes/)
  assert.deepEqual(await skills.list(), [])
  await change({ field: 'save', value: idea.id })
  assert.deepEqual((await skills.get(idea.name)).bots, ['otto'])
  assert.equal(get().suggestions.length, 0)
  assert.equal(assistance.get('wren').suggestions.length, 0)
  await say('Summarize these notes')
  await say('Summarize these notes')
  assert.equal(get().suggestions.length, 0)
  state.calls = ['fetch_page']
  await say('Review a page')
  state.calls = ['read_file']
  await say('Review the notes')
  await say('Review the notes again')
  assert.equal(get().suggestions.length, 0)
})

test('dismissal sticks, automatic saving is separate and never overwrites an existing skill', async (t) => {
  const { skills, get, change, state, say, errors } = fixture(t)
  state.calls = ['list_files', 'read_file']
  await change({ field: 'learning', value: 'review' })
  await say('Review the inventory')
  await say('Review this inventory')
  await change({ field: 'dismiss', value: get().suggestions[0].id })
  await change({ field: 'learning', value: 'auto' })
  await say('Review inventory')
  await say('Review inventory')
  assert.equal(get().suggestions.length, 0)
  assert.deepEqual(await skills.list(), [])
  await say('Compare the inventories')
  await say('Compare the inventories')
  await until(() => get().suggestions.length === 0)
  const [saved] = await skills.list()
  assert.deepEqual(saved.bots, ['otto'])
  assert.match(saved.name, /^compare-files-/)
  await change({ field: 'learning', value: 'review' })
  await say('Prepare a report')
  await say('Prepare a report')
  const idea = get().suggestions[0]
  await skills.create({ name: idea.name, description: 'Manual', instructions: 'Keep this.', bots: [] })
  await assert.rejects(change({ field: 'save', value: idea.id }), code('CONFLICT'))
  assert.equal((await skills.get(idea.name)).description, 'Manual')
  assert.equal(get().suggestions.length, 1)
  await change({ field: 'learning', value: 'off' })
  assert.equal(get().suggestions.length, 0)
  assert.deepEqual(errors, [])
})

test('paired devices share the Bot scope, version and access checks, never paths, arbitrary tools or recipe text', async (t) => {
  const { host, state, get, say, folder, skills } = fixture(t)
  const phone = { scopes: new Set<string>(), phone: { name: 'Test iPad', id: 'pad', full: false } }
  const read = () => host.request('hq.assistance.get', { agentId: 'otto' }, phone) as Promise<HQAssistance>
  const update = (field: string, value: unknown, revision = get().revision) => host.request('hq.assistance.change',
    { agentId: 'otto', field, value, revision, path: 'outside', instructions: 'Overwrite this', bots: 'all' }, phone)
  const initial = await read()
  assert.equal(allowsRead('hqHost', { action: 'assistance' }), true)
  assert.equal(allowsRead('hqHost', { action: 'changeAssistance' }), false)
  await update('checkIns', true)
  await assert.rejects(update('daily', 5, initial.revision), code('CONFLICT'))
  for (const [field, value] of [['daily', -1], ['daily', 1.2], ['quietEnd', 24], ['checkIns', 'yes'], ['tool', 'run_command'], ['learning', true]] as const)
    await assert.rejects(update(field, value), code('INVALID_REQUEST'))
  await update('learning', 'review')
  state.calls = ['read_file']
  await say('Review this inventory')
  await say('Review this inventory again')
  const info = await read()
  assert.ok(!JSON.stringify(info).includes(folder))
  await update('save', info.suggestions[0].id)
  const skill = await skills.get(info.suggestions[0].name)
  assert.doesNotMatch(skill.instructions, /Overwrite/)
  assert.deepEqual(skill.bots, ['otto'])
  host.bots.save('otto', host.bots.get('otto')!.revision, { access: 'full' })
  await assert.rejects(update('learning', 'auto'), code('FULL_ACCESS'))
  state.readOnly = true
  await assert.rejects(update('daily', 3), code('READ_ONLY'))
  assert.equal((await read()).learning, 'review')
})

test('removing a phone while its skill is being prepared prevents publication', async (t) => {
  const { host, state, change, get, say, skills } = fixture(t)
  await change({ field: 'learning', value: 'review' })
  state.calls = ['read_file']
  await say('Review this inventory')
  await say('Review this inventory again')
  const { suggestions, revision } = get()
  const phone = { scopes: new Set<string>(), phone: { name: 'Test iPhone', id: 'phone', full: false } }
  const saving = host.request('hq.assistance.change', { agentId: 'otto', field: 'save', value: suggestions[0].id, revision }, phone)
  host.forgetPhone('phone')
  await assert.rejects(saving, code('HQ_PHONE_REMOVED'))
  assert.deepEqual(await skills.list(), [])
  assert.deepEqual(get().suggestions, suggestions)
})
