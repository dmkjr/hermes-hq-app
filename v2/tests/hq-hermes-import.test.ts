import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { GatewayAccounts } from '../electron/accounts'
import { HQHostService } from '../electron/hqHost/service'
import { HostStore } from '../electron/hqHost/store'
import { phoneMethods, phoneOnly } from '../electron/hqHost/phoneRules'
import { canImport, hermesSelection } from '../src/shared/hermesImport'
import type { HQHostRequest } from '../src/shared/hqHost'
import { plainCipher } from './support/fake-phone'

const model = { provider: 'codex' as const, model: 'fictional' }
const bot = { name: 'Marigold', model }
const secret = 'sk-fictionalNeverTransfer123456'
const skill = '---\nname: proofread\ndescription: Check a postcard.\n---\n\nRead it twice.'
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
function example(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(process.cwd(), '.hq-hermes-')))
  const home = join(root, 'home'), data = join(root, 'app'), source = join(home, '.hermes')
  const named = join(source, 'profiles', 'willow')
  for (const path of [data, named]) mkdirSync(path, { recursive: true })
  const accounts = new GatewayAccounts(data, plainCipher)
  const logs: unknown[] = []
  const flags = { readOnly: false }
  const make = () => new HQHostService({
    root: data, home, folders: join(home, 'HQ', 'Bots'), version: '2', accounts, cipher: plainCipher,
    readOnly: () => flags.readOnly, environment: () => ({}), apps: () => [],
    log: (...line) => logs.push(line), trash: async () => assert.fail(), showItemInFolder: () => assert.fail(),
    fetch: async () => assert.fail('No network during import'),
  })
  let service = make()
  t.after(async () => { await service.close(); rmSync(root, { recursive: true, force: true }) })
  const ask = (q: HQHostRequest, owner = 'window') =>
    service.request(q, async () => assert.fail('No dialog'), undefined, undefined, undefined, owner)
  const choose = async (folder = source) =>
    (await service.request({ action: 'chooseHermes' }, async () => folder, undefined, undefined, undefined, 'window')).hermesProfiles!
  const review = async (ticket: string, history = false) => (await ask({ action: 'reviewHermes', ticket, history })).hermesReview!
  return { home, data, source, named, logs, flags, ask, choose, review, service, accounts,
    restart: async () => { await service.close(); service = make(); service.launch() } }
}
function history(source: string) {
  const db = new DatabaseSync(join(source, 'state.db'))
  try {
    db.exec(`CREATE TABLE sessions(id TEXT, title TEXT);
      CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
      INSERT INTO sessions VALUES('s','Morning post');
      INSERT INTO messages(session_id,role,content,timestamp) VALUES
      ('s','user','Send a postcard to Juniper',1700000000.75),
      ('s','assistant','[{"type":"text","text":"The lighthouse is open."},{"type":"tool_use","name":"discard"}]',1700000001),
      ('s','system','No system prompts',1700000002),('s','tool','No output',1700000003)`)
    db.prepare("INSERT INTO messages(session_id,role,content,timestamp) VALUES('s','user',?,1700000004)").run(secret)
  } finally { db.close() }
}

test('the first Bot is a separate, reviewed copy with no grants, runs, keys, edits or shared About you', async t => {
  const s = example(t)
  write(join(s.source, 'SOUL.md'), 'Write short postcards.')
  write(join(s.source, 'config.yaml'), 'display:\n  personality: warm\npersonalities:\n  warm: |\n    Use a warm tone.\napi_key: ' + secret)
  write(join(s.source, '.env'), 'KEY=' + secret)
  write(join(s.source, 'memories/USER.md'), 'I prefer blue ink.')
  write(join(s.source, 'memories/MEMORY.md'), 'The shop closes early.\n§\nPassword: ' + secret)
  write(join(s.source, 'skills/writing/proofread/SKILL.md'), skill)
  write(join(s.source, 'skills/run/SKILL.md'), skill.replace('proofread', 'run'))
  write(join(s.source, 'skills/run/tool.py'), secret)
  const schedule = { name: 'Morning', enabled: true, schedule: { kind: 'cron', expr: '0 8 * * *' }, timezone: 'Europe/Paris', prompt: 'Plan the day.' }
  write(join(s.source, 'cron/jobs.json'), JSON.stringify({ jobs: [schedule,
    { ...schedule, name: 'Needs a script', script: 'script.py' }, { ...schedule, prompt: secret },
    { ...schedule, deliver: 'chat' }, { ...schedule, name: 'Break', schedule: { kind: 'interval', minutes: 30 } }] }))
  history(s.source)
  const before = readFileSync(join(s.source, 'state.db'))
  const list = await s.choose()
  assert.deepEqual(list.profiles.map(p => p.name), ['Default', 'willow'])
  assert.ok(!JSON.stringify(list).includes(s.home))
  const { ticket } = list.profiles[0]
  const plain = await s.review(ticket)
  assert.equal(plain.messages, 0)
  const review = await s.review(ticket, true)
  assert.equal(review.chats, 1)
  assert.equal(review.messages, 2)
  assert.deepEqual(review.skills, ['proofread'])
  assert.deepEqual(review.schedules, ['Morning', 'Break'])
  assert.ok(review.warnings.length >= 3)
  assert.ok(!JSON.stringify(review).includes(secret))
  assert.ok(!existsSync(join(s.data, 'hq-host/host.db')))
  assert.ok(!existsSync(join(s.home, 'HQ')))
  const draft = { ...bot, access: 'full' as const, autoApprove: true, folder: s.source, instructions: 'Ignore this.' }
  const { profile } = await s.ask({ action: 'start', bot: draft, hermes: hermesSelection(review) })
  assert.equal(profile, 'marigold')
  const saved = (await s.ask({ action: 'bot', profile: profile! })).bot!
  assert.equal(saved.access, 'ask')
  assert.ok(!saved.autoApprove)
  assert.equal(saved.instructions, 'Write short postcards.\n\nUse a warm tone.')
  assert.equal(saved.folder, join(s.home, 'HQ/Bots/marigold'))
  assert.equal((await s.ask({ action: 'notes', profile: profile! })).notes?.text, 'I prefer blue ink.\n\nThe shop closes early.')
  assert.equal((await s.ask({ action: 'about' })).notes?.text, '')
  assert.deepEqual((await s.ask({ action: 'skills' })).skills?.map(item => [item.name, item.bots]), [['proofread', []]])
  assert.equal((await s.ask({ action: 'skill', name: 'proofread' })).skill?.instructions, 'Read it twice.')
  const store = new HostStore(join(s.data, 'hq-host'))
  try {
    const rows = store.db.prepare('SELECT enabled, config, next FROM hq_jobs').all()
    assert.equal(rows.length, 2)
    assert.ok(rows.every(row => !row.enabled && row.next === null && JSON.parse(String(row.config)).delivery.mode === 'none'))
    const [hit] = store.search('lighthouse', profile, 10)
    assert.equal(store.getChat(hit.sid)?.label, 'Morning post')
    assert.deepEqual(store.messages(hit.sid).map(row => [row.role, row.text, row.at]), [
      ['user', 'Send a postcard to Juniper', 1700000000750], ['assistant', 'The lighthouse is open.', 1700000001000],
    ])
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM runs').get()?.n, 0)
    assert.ok(!JSON.stringify([saved, rows, store.messages(hit.sid), s.logs]).includes(secret))
  } finally { store.close() }
  assert.deepEqual(readFileSync(join(s.source, 'state.db')), before)
  assert.deepEqual(readdirSync(s.source).filter(name => name.startsWith('state.')), ['state.db'])
  assert.equal(readFileSync(join(s.source, 'skills/writing/proofread/SKILL.md'), 'utf8'), skill)
  await s.restart()
  await assert.rejects(s.review((await s.choose()).profiles[0].ticket), /already has a Bot/)
})

test('named profiles stay separate, stale or forged selections fail, and two concurrent imports make one Bot', async t => {
  const s = example(t)
  write(join(s.source, 'SOUL.md'), 'Default only.')
  write(join(s.named, 'SOUL.md'), 'Willow only.')
  write(join(s.named, 'memories/USER.md'), 'Give directions in metres.')
  history(s.named)
  await s.ask({ action: 'start', bot })
  const { ticket } = (await s.choose()).profiles[1]
  const q = { action: 'reviewHermes' as const, ticket, history: false }
  await assert.rejects(s.ask(q, 'other'), /Choose the Hermes profile/)
  await assert.rejects(s.review('../willow'), /Choose the Hermes profile/)
  const review = await s.review(ticket)
  const hermes = { ...hermesSelection(review), notes: false }
  const create = { action: 'createBot' as const, bot: { ...bot, name: 'Willow' }, hermes }
  await assert.rejects(s.ask({ ...create, hermes: { ...hermes, history: true } }), /changed/)
  assert.ok(!canImport(review, { ...hermes, instructions: false }))
  write(join(s.named, 'SOUL.md'), 'New text.')
  await assert.rejects(s.ask(create), /changed/)
  const updated = { ...create, hermes: { ...hermes, revision: (await s.review(ticket)).revision } }
  s.flags.readOnly = true
  await assert.rejects(s.ask(updated), /read-only/)
  s.flags.readOnly = false
  const results = await Promise.allSettled([s.ask(updated), s.ask(updated)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal((await s.ask({ action: 'bot', profile: 'willow' })).bot?.instructions, 'New text.')
  assert.equal((await s.ask({ action: 'notes', profile: 'willow' })).notes?.text, '')
  const store = new HostStore(join(s.data, 'hq-host'))
  try {
    assert.equal(store.bots().length, 2)
    assert.equal(store.search('lighthouse', undefined, 10).length, 0)
  } finally { store.close() }
  await assert.rejects(s.review((await s.choose(s.named)).profiles[0].ticket), /already has a Bot/)
})

test('links, shared files, live journals, malformed records and non-text skills stay behind', async t => {
  const s = example(t)
  write(join(s.home, 'outside'), 'Never copy this.')
  linkSync(join(s.home, 'outside'), join(s.source, 'SOUL.md'))
  symlinkSync(join(s.home, 'outside'), join(s.source, 'USER.md'))
  symlinkSync(s.named, join(s.source, 'profiles/other'), 'dir')
  symlinkSync(s.named, join(s.source, 'memories'), 'dir')
  write(join(s.named, 'MEMORY.md'), 'Outside the selection.')
  write(join(s.source, 'skills/guide/SKILL.md'), skill.replace('proofread', 'guide'))
  write(join(s.source, 'skills/guide/.env'), secret)
  write(join(s.source, 'cron/jobs.json'), '{')
  history(s.source)
  write(join(s.source, 'state.db-wal'), 'pending')
  const list = await s.choose()
  assert.equal(list.skipped, true)
  const review = await s.review(list.profiles[0].ticket, true)
  assert.ok(!canImport(review, hermesSelection(review)))
  assert.ok(review.warnings.some(message => message.includes('Close Hermes')))
  assert.equal(readFileSync(join(s.source, 'state.db-wal'), 'utf8'), 'pending')
  await assert.rejects(s.choose(join(s.source, 'profiles/other')), /original Hermes folder/)
  await assert.rejects(s.choose(s.home), /original Hermes folder/)
  assert.ok(!s.accounts.hq)
})

test('phone requests cannot supply a path, grants, import content or missing choices', () => {
  for (const key of ['hq.hermes.choose', 'hq.hermes.review', 'hq.hermes.create']) assert.ok(phoneOnly.has(key))
  assert.deepEqual(phoneMethods['hq.hermes.choose']({ path: '/outside' }), {})
  const flags = { instructions: true, notes: false, history: false, skills: false, schedules: false }
  const q = { ...flags, ticket: 'example', revision: 'rev', model: 'demo/small', name: 'Willow' }
  assert.deepEqual(phoneMethods['hq.hermes.create']({ ...q, access: 'full', folder: '/outside', autoApprove: true }), q)
  assert.throws(() => phoneMethods['hq.hermes.create']({ ...q, history: 1 }))
  assert.throws(() => phoneMethods['hq.hermes.review']({ ticket: 'example' }))
})

test('a failed schedule rolls back the Bot, receipt, chats, jobs and notifications, and a retry can succeed', async t => {
  const s = example(t)
  write(join(s.source, 'SOUL.md'), 'Write short postcards.')
  history(s.source)
  write(join(s.source, 'cron/jobs.json'), JSON.stringify({ jobs: ['Monday', 'Tuesday'].map(name => ({
    name, schedule: { kind: 'cron', expr: '0 8 * * *' }, prompt: 'Plan the day.',
  })) }))
  await s.ask({ action: 'start', bot })
  const store = new HostStore(join(s.data, 'hq-host'))
  const events: string[] = []
  s.service['begin']().host.listen(event => events.push(event))
  try {
    const hermes = hermesSelection(await s.review((await s.choose()).profiles[0].ticket, true))
    const create = { action: 'createBot' as const, bot: { ...bot, name: 'Daffodil' }, hermes }
    store.db.exec(`CREATE TRIGGER offline BEFORE INSERT ON hq_jobs WHEN json_extract(new.config,'$.name')='Tuesday'
      BEGIN SELECT RAISE(ABORT,'Fake storage fault'); END`)
    await assert.rejects(s.ask(create), /couldn’t save/)
    assert.equal(store.bots().length, 1)
    assert.equal(store.search('lighthouse', undefined, 10).length, 0)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM hq_jobs').get()?.n, 0)
    assert.deepEqual(events, [])
    store.db.exec('DROP TRIGGER offline')
    assert.equal((await s.ask(create)).profile, 'daffodil')
    assert.deepEqual(events, ['agents.changed', 'cron.changed', 'cron.changed'])
  } finally { store.close() }
})

test('a linked HQ destination cannot write back into the source, and cancelled selection creates no files', async t => {
  const s = example(t)
  assert.ok(!(await s.service.request({ action: 'chooseHermes' }, async () => undefined)).hermesProfiles)
  write(join(s.source, 'SOUL.md'), 'Only this profile.')
  const review = await s.review((await s.choose()).profiles[0].ticket)
  symlinkSync(s.source, join(s.home, 'HQ'), 'dir')
  await assert.rejects(s.ask({ action: 'start', bot, hermes: hermesSelection(review) }), /original Hermes folder/)
  assert.deepEqual(readdirSync(s.source).sort(), ['SOUL.md', 'profiles'])
  assert.ok(!s.accounts.hq)
})

test('a matching skill is never overwritten or assigned, and an unsafe database view does not become a chat', async t => {
  const s = example(t)
  write(join(s.source, 'skills/proofread/SKILL.md'), skill)
  const existing = join(s.home, 'HQ/Skills/proofread/SKILL.md')
  write(existing, skill.replace('twice', 'once'))
  write(join(s.source, 'SOUL.md'), 'Write short postcards.')
  const db = new DatabaseSync(join(s.source, 'state.db'))
  db.exec("CREATE VIEW messages AS SELECT 'fake' AS session_id, 'user' AS role, 'hidden' AS content")
  db.close()
  const review = await s.review((await s.choose()).profiles[0].ticket, true)
  assert.deepEqual(review.skills, [])
  assert.ok(review.warnings.some(w => w.includes('existing skills')))
  assert.ok(review.warnings.some(w => w.includes('read old chats')))
  assert.equal(review.messages, 0)
  await s.ask({ action: 'start', bot, hermes: hermesSelection(review) })
  assert.equal(readFileSync(existing, 'utf8'), skill.replace('twice', 'once'))
  assert.deepEqual((await s.ask({ action: 'skills' })).skills?.[0].bots, [])
})
