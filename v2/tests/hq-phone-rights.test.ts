import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HQChat } from '../electron/hqHost/chat'
import { HQHost } from '../electron/hqHost/host'
import { BotFiles } from '../electron/hqHost/botFiles'
import { HostMcp } from '../electron/hqHost/mcp'
import { HostChannels } from '../electron/hqHost/channels'
import { HostApps } from '../electron/hqHost/apps'
import { DirectApps } from '../electron/hqHost/directApps'
import { HostAssistance } from '../electron/hqHost/assistance'
import { HostJobs } from '../electron/hqHost/jobs'
import { HermesImport } from '../electron/hqHost/hermesImport'
import { fullMethod, skillMethods } from '../electron/hqHost/phoneBots'
import { phoneEvents, phoneMethods, phoneOnly } from '../electron/hqHost/phoneRules'
import { pushMethod } from '../electron/hqHost/phonePush'
import { providerMethods } from '../electron/hqHost/phoneProviders'
import { HostProviders } from '../electron/hqHost/providers'
import { usageMethods } from '../electron/hqHost/usage'
import { HostSkills } from '../electron/hqHost/skills'
import { HostTiles } from '../electron/hqHost/tiles'
import { HostError, type ApprovalAnswer, type ApprovalAsk, type Driver, type DriverEnd, type Fields, type HostPhone, type Principal, type RunInput } from '../electron/hqHost/types'
import { hostWire, localPrincipal } from '../electron/hqHost/wire'
import { promptReview } from '../src/shared/questions'
import type { DesktopEvent, Question } from '../src/shared/types'
import { plainCipher } from './support/fake-phone'
import { hermesSelection } from '../src/shared/hermesImport'

const main = 'agent:otto:main'
const side = 'agent:otto:hq-side'
type Reply = Record<string, any>
type Phone = { id: string; name: string; full: boolean }

async function until(check: () => unknown, what = 'the expected state') {
  for (const end = Date.now() + 4000; Date.now() < end; ) {
    if (check()) return
    await new Promise((next) => setTimeout(next, 2))
  }
  assert.fail('Timed out waiting for ' + what)
}
const aborted = ({ signal }: RunInput) => new Promise<void>((done) => (signal.aborted ? done() : signal.addEventListener('abort', () => done(), { once: true })))
const code = (expected: string) => (error: unknown) => error instanceof HostError && error.code === expected
const command: ApprovalAsk = { kind: 'command', title: 'Run a command', detail: 'Checks the site', command: 'npm test', cwd: '/Users/me/site', remember: 'command:/Users/me/site\nnpm test' }

function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-phone-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const state = { now: undefined as number | undefined, readOnly: false }
  const script: { run(input: RunInput): Promise<DriverEnd | void>; steer?: (text: string, input: RunInput) => boolean } = { run: async () => {} }
  const inputs: RunInput[] = []
  const fake: Driver = {
    id: 'openai',
    status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', context: 100_000 }],
    run(input) {
      inputs.push(input)
      return {
        done: (async (): Promise<DriverEnd> => (await script.run(input)) ?? { reason: input.signal.aborted ? 'stopped' : 'done' })(),
        steer: async (message) => script.steer?.(message.text, input) ?? false,
      }
    },
    close: async () => {},
  }
  const providers = new HostProviders({ dir: join(root, 'data'), cipher: plainCipher, fetch: (async () => { throw Error('offline') }) as never, apps: [] })
  const host = new HQHost({
    fallbackProviders: providers,
    dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2.1.0', tools: () => [], macName: () => 'Studio Mac',
    drivers: { get: () => fake, list: async () => [], models: async () => [{ provider: await fake.status(), models: await fake.models() }], close: async () => {} },
    now: () => state.now ?? Date.now(), readOnly: () => state.readOnly,
  })
  t.after(() => host.close())
  const jobs = new HostJobs({ db: host.store.db, runner: host.runner })
  host.addMethods(jobs.methods)
  const importer = new HermesImport(join(root, 'data'), join(root, 'HQ/Bots'))
  const picked = { folder: undefined as string | undefined }
  host.addMethods(importer.phoneMethods({ host, jobs }, async () => picked.folder, () => {}, value => ({
    name: String((value as Fields).name), model: { provider: 'openai', model: 'sample' },
  })))
  host.addMethods(pushMethod(() => assert.fail('No registration expected'), () => {}))
  t.after(() => jobs.close())
  host.addMethods(new DirectApps({
    dir: join(root, 'data'), cipher: plainCipher, bot: (id) => host.store.getBot(id), changed() {}, readOnly: () => state.readOnly,
  }).methods)
  host.addMethods(new HostMcp({
    db: host.store.db, dir: join(root, 'data'), home: root, cipher: plainCipher, environment: () => ({}),
    bots: () => host.store.bots(), readOnly: () => state.readOnly, changed() {},
  }).methods)
  host.addMethods(new HostChannels({ dir: join(root, 'data'), host, cipher: plainCipher, readOnly: () => state.readOnly }).methods)
  const skills = new HostSkills({ db: host.store.db, dir: join(root, 'Skills'), home: root, bots: () => host.bots.list(), trash: async () => {}, reveal: () => {} })
  host.addMethods(skillMethods(host, skills))
  const assistance = new HostAssistance({ host, skills, work: () => [], now: Date.now, readOnly: () => state.readOnly, log() {} })
  t.after(() => assistance.close())
  host.addMethods(new HostApps({
    db: host.store.db, file: { read: () => undefined, write() {}, clear() {}, check() {} }, bots: () => host.bots.list(), readOnly: () => state.readOnly,
    open: async () => assert.fail('No page expected'), fetch: async () => assert.fail('No request expected'), changed() {},
  }).methods)
  const files = new BotFiles({ store: host.store, home: root, dataDir: join(root, 'data'), platform: 'darwin' })
  host.addMethods(files.methods)
  host.addMethods(new HostTiles({ store: host.store, files, home: root, dataDir: join(root, 'data'), platform: 'darwin', readOnly: () => state.readOnly, emit: host.runner.emit }).methods)
  t.after(() => providers.close())
  host.addMethods(usageMethods({ store: host.store, now: Date.now, modelName: () => undefined }))
  host.addMethods(providerMethods(providers, { bots: () => host.bots.list(), checkWritable: () => {}, emit: host.runner.emit, now: Date.now, named: () => {} }))
  host.addMethods(fullMethod({ confirm: async () => true, is: () => phone.full, set: (_, full) => void (phone.full = full), checkWritable: () => {}, emit: host.runner.emit, now: Date.now }))
  host.bots.create({ name: 'Otto', model: { provider: 'openai', model: 'sample' }, instructions: '' })
  host.start()
  jobs.start()
  const phone: Phone = { id: 'phone-1', name: 'Wren’s iPhone', full: false }
  // No scopes at all: a phone never goes by them.
  const as = (who: HostPhone): Principal => ({ device: who.id, scopes: new Set(), phone: who })
  const mac = (method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<Reply>
  const ask = (method: string, params: Fields = {}, who: HostPhone = phone) => host.request(method, params, as(who)) as Promise<Reply>
  const access = (level: 'ask' | 'folder' | 'full') => host.bots.save('otto', host.bots.get('otto')!.revision, { access: level })
  const write = (id: string, sid = main, more: Fields = {}) => ask('chat.send', { sessionKey: sid, message: id, idempotencyKey: id, ...more })
  const events: [string, Reply][] = []
  host.listen((event, payload) => events.push([event, payload]))
  const pending = async () => ((await mac('exec.approval.list')).approvals as Reply[])[0]
  /** One reply that asks once. */
  const asks = (what: ApprovalAsk = command) => {
    const answers: ApprovalAnswer[] = []
    script.run = async ({ guard }) => void answers.push(await guard.approve(what))
    return answers
  }
  return { root, host, jobs, state, script, inputs, phone, as, mac, ask, access, write, events, pending, asks, picked }
}
async function client(host: HQHost) {
  const events: DesktopEvent[] = []
  const chat = new HQChat(hostWire(host), (event) => events.push(event))
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  const card = () => events.flatMap((event) => (event.kind === 'request' ? [event.request as Question] : [])).at(-1)!
  const click = (q: Question, value: string) =>
    chat.answer({ profile: 'otto', sid: main, id: q.id, type: 'approval', rpc: true, frame: q.frame, review: promptReview(q), generation: q.generation, value } as never)
  const closed = () => events.filter((event) => event.kind === 'chat' && event.type === 'approval.settled').length
  return { chat, card, click, closed }
}

test('every method is sorted for phones, and what is not listed is refused', async (t) => {
  const { host, ask, phone, as, mac } = setup(t)
  // A method added to the host belongs in one of these two lists. Think about a stolen phone first.
  const refused = ['agents.files.list', 'agents.files.get', 'agents.files.set']
  const allowed = [
    'agent.identity.get', 'agents.create', 'agents.delete', 'agents.duplicate', 'agents.list', 'agents.update', 'approval.resolve',
    'chat.abort', 'chat.history', 'chat.rewind', 'chat.send', 'cron.add', 'cron.get', 'cron.list',
    'cron.remove', 'cron.run', 'cron.runs', 'cron.status', 'cron.update', 'exec.approval.list', 'hq.about.get',
    'hq.about.save', 'hq.approval.status', 'hq.apps.access', 'hq.apps.cancel', 'hq.apps.catalog', 'hq.apps.check', 'hq.apps.connect',
    'hq.apps.detail', 'hq.apps.disconnect', 'hq.apps.forget', 'hq.apps.identity', 'hq.apps.mac', 'hq.apps.macAccess', 'hq.apps.permission',
    'hq.apps.rename', 'hq.apps.setup', 'hq.apps.status', 'hq.assistance.change', 'hq.assistance.get', 'hq.bot.approvals', 'hq.bot.get',
    'hq.channels.change', 'hq.channels.list', 'hq.direct.change', 'hq.direct.status', 'hq.fallbacks.get', 'hq.fallbacks.save', 'hq.files.list',
    'hq.files.read', 'hq.hermes.choose', 'hq.hermes.create', 'hq.hermes.review', 'hq.mcp.change', 'hq.mcp.list', 'hq.notes.get',
    'hq.notes.save', 'hq.phone.full', 'hq.phone.info', 'hq.phone.push', 'hq.providers.connect', 'hq.providers.disconnect', 'hq.providers.list',
    'hq.providers.rename', 'hq.skills.list', 'hq.skills.set', 'hq.sync.get', 'hq.sync.save', 'hq.team.get', 'hq.team.set',
    'hq.team.stop', 'hq.tiles.add', 'hq.tiles.read', 'hq.usage.get', 'hq.workflows.change', 'hq.workflows.get', 'hq.workflows.list',
    'models.list', 'projects.create', 'projects.delete', 'projects.list', 'projects.update', 'question.get', 'question.list',
    'question.resolve', 'sessions.branch', 'sessions.create', 'sessions.delete', 'sessions.list', 'sessions.patch', 'sessions.reset',
    'sessions.search', 'tasks.attach', 'tasks.create', 'tasks.delete', 'tasks.detach', 'tasks.file.read', 'tasks.list',
    'tasks.sections.set', 'tasks.settings.get', 'tasks.settings.set', 'tasks.update',
  ]
  assert.deepEqual(Object.keys(phoneMethods).sort(), allowed)
  const all = (host.hello().features as Reply).methods as string[]
  assert.deepEqual(all.filter((name) => !allowed.includes(name)).sort(), refused.sort())
  assert.ok(!all.some((name) => phoneOnly.has(name)))
  // Even with every scope there is.
  const everything = { ...as({ ...phone, full: true }), scopes: localPrincipal.scopes }
  const before = JSON.stringify([host.bots.list(), await mac('cron.list', { includeDisabled: true })])
  for (const name of [...refused, 'hq.secrets', 'constructor', '__proto__', 'toString'])
    await assert.rejects(host.request(name, { agentId: 'otto', id: 'x', name: 'Juno' }, everything), code('FORBIDDEN'), name)
  // Each allowed one runs as far as its own checks, without a scope.
  // A copy needs nothing but the Bot, so it asks for one that isn't there.
  for (const name of allowed.filter((one) => one !== 'hq.phone.info'))
    await ask(name, { agentId: name === 'agents.duplicate' ? 'nobody' : 'otto', id: 'x' }).catch((error) => assert.ok(!['FORBIDDEN', 'UNKNOWN_METHOD', 'UNAVAILABLE'].includes(error.code), name + ' ' + error.code))
  assert.equal(JSON.stringify([host.bots.list(), await mac('cron.list', { includeDisabled: true })]), before)
  host.addMethods({ 'hq.later': { scope: 'read', run: () => 'secret' } })
  await assert.rejects(ask('hq.later'), code('FORBIDDEN'))
  await assert.rejects(mac('hq.approval.status', { id: 'x' }), code('UNKNOWN_METHOD'))

  const hello = host.hello('c1', as(phone)) as Reply
  assert.deepEqual([...hello.features.methods].sort(), allowed)
  assert.deepEqual(hello.features.events, [...phoneEvents])
  assert.equal(hello.server.product, 'hq')
})

test('a phone learns no folder of this Mac, but what each Bot may do', async (t) => {
  const { host, root, ask, mac, as, phone, access } = setup(t)
  host.bots.create({ name: 'Wren', model: { provider: 'openai', model: 'sample' }, access: 'folder' })
  assert.ok((await mac('agents.list')).agents[0].workspace)
  access('full')
  const { agents } = await ask('agents.list')
  assert.deepEqual(agents.map((bot: Reply) => [bot.id, bot.access, bot.phone, 'workspace' in bot]), [['otto', 'full', 'read', false], ['wren', 'folder', undefined, false]])
  for (const said of [agents, await ask('agent.identity.get', { agentId: 'otto' }), await ask('sessions.list'), await ask('models.list'), host.hello('c', as(phone))])
    assert.ok(!JSON.stringify(said).includes(root))
  // The switch on the Mac counts at once.
  phone.full = true
  assert.equal((await ask('agents.list')).agents[0].phone, undefined)
})

test('only listed fields get through', async (t) => {
  const { ask, mac, inputs, write, events } = setup(t)
  const job = await mac('cron.add', { agentId: 'otto', name: 'Morning', schedule: { kind: 'every', everyMs: 3_600_000 }, payload: { kind: 'agentTurn', message: 'Water the plants' } })
  const paused = await ask('cron.update', { id: job.id, patch: { enabled: false, folder: '/Users/me/private', trigger: 'x' } })
  assert.deepEqual([paused.enabled, paused.payload.message, paused.agentId, paused.name], [false, 'Water the plants', 'otto', 'Morning'])
  // Anything more than on or off must say which version the person saw.
  await assert.rejects(ask('cron.update', { id: job.id, patch: { enabled: false, name: 'x' } }), code('INVALID_REQUEST'))
  await assert.rejects(ask('cron.update', { id: job.id, expectedConfigRevision: '1', patch: { enabled: true } }), code('CONFLICT'))
  assert.equal((await ask('cron.update', { id: job.id, expectedConfigRevision: '2', patch: { enabled: true } })).enabled, true)

  await ask('sessions.create', { key: side, agentId: 'otto', cwd: '/Users/me/private', label: 'Side' })
  await assert.rejects(ask('sessions.create', { parentSessionKey: side, fork: true, agentId: 'otto' }), code('INVALID_REQUEST'))
  const { entry } = await ask('sessions.patch', { key: side, label: 'Garden', icon: 'leaf', category: 'x', pinned: true, model: 'openai/sample' })
  assert.deepEqual([entry.label, entry.pinned, entry.icon, entry.category, entry.modelOverride], ['Garden', true, 'leaf', undefined, 'openai/sample'])
  await assert.rejects(ask('sessions.patch', { key: side, category: 'x' }), code('INVALID_REQUEST'))

  // The bytes of a file, never a place on this Mac.
  const content = Buffer.from('Peas first').toString('base64')
  await write('two', side, { attachments: [{ type: 'file', mimeType: 'text/plain', fileName: 'plan.txt', content, path: '/Users/me/.ssh/id_ed25519' }] })
  await until(() => inputs.length === 1)
  assert.ok(inputs[0].message.files[0].path.endsWith('/plan.txt') && !inputs[0].message.files[0].path.includes('.ssh'))
  await assert.rejects(write('three', side, { attachments: [{ path: '/Users/me/.ssh/id_ed25519', url: 'file:///Users/me/a' }] }), code('INVALID_REQUEST'))
  assert.ok(!events.some(([, payload]) => JSON.stringify(payload).includes('.ssh')))
})

test('a Bot with Full access can be read and stopped from a phone, and nothing more', async (t) => {
  const { ask, mac, access, inputs, write, phone, script, asks, pending, host } = setup(t)
  const job = await mac('cron.add', { agentId: 'otto', name: 'Morning', enabled: false, schedule: { kind: 'every', everyMs: 3_600_000 }, payload: { kind: 'agentTurn', message: 'Go' } })
  access('full')
  for (const sid of [main, side]) await assert.rejects(write('no', sid), code('FULL_ACCESS'))
  assert.equal((await mac('sessions.list')).sessions.length, 1, 'a refused message makes no chat')
  await assert.rejects(ask('cron.run', { id: job.id }), code('FULL_ACCESS'))
  await assert.rejects(ask('cron.update', { id: job.id, patch: { enabled: true } }), code('FULL_ACCESS'))
  assert.equal((await ask('cron.update', { id: job.id, patch: { enabled: false } })).enabled, false)
  await ask('chat.history', { sessionKey: main })

  // A question of a reply under way, and Stop.
  let heard: unknown = 'nothing'
  script.run = async (input) => void (heard = await input.guard.question([{ id: 'a', question: 'Which one?' }]))
  await mac('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'mac-1' })
  await until(() => inputs.length === 1)
  const [question] = (await ask('question.list')).questions
  await assert.rejects(ask('question.resolve', { id: question.id, answers: { q1: ['Blue'] } }), code('FULL_ACCESS'))
  await assert.rejects(write('mine'), code('FULL_ACCESS'))
  assert.equal(heard, 'nothing')
  assert.equal((await ask('chat.abort', { sessionKey: main })).aborted, true)
  await until(() => !host.busy())

  // What always asks still asks here. A phone may say no.
  const answers = asks({ ...command, always: true })
  await mac('chat.send', { sessionKey: main, message: 'Again', idempotencyKey: 'mac-2' })
  await until(() => inputs.length === 2)
  const open = await pending()
  await assert.rejects(ask('approval.resolve', { id: open.id, revision: open.revision, decision: 'allow-once' }), code('FULL_ACCESS'))
  await ask('approval.resolve', { id: open.id, revision: open.revision, decision: 'deny' })
  await until(() => !host.busy())
  assert.deepEqual(answers, ['deny'])

  phone.full = true
  script.run = async () => {}
  await write('yes')
  assert.equal((await ask('cron.run', { id: job.id })).ran, true)
  await until(() => inputs.length === 4)
})

test('access raised while a phone’s message waits: it is not read by that Bot', async (t) => {
  const { host, ask, mac, access, inputs, write, script } = setup(t)
  const steered: string[] = []
  script.steer = (text) => !!steered.push(text) && false
  script.run = aborted
  await write('first')
  await until(() => inputs.length === 1)
  await write('waits')
  await until(() => steered.length === 1)
  access('full')
  // Into the reply under way as well, though that one still asks.
  await assert.rejects(write('late'), code('FULL_ACCESS'))
  await mac('chat.send', { sessionKey: main, message: 'from the Mac', idempotencyKey: 'mac' })
  await until(() => steered.includes('from the Mac'))
  script.run = async () => {}
  await ask('chat.abort', { sessionKey: main })
  await until(() => inputs.length === 2 && !host.busy())
  assert.equal(inputs[1].message.text, 'from the Mac')
  assert.deepEqual(steered.filter((text) => text === 'waits').length, 1)
  const rows = (await ask('chat.history', { sessionKey: main })).messages as Reply[]
  const at = rows.findIndex((row) => row.content[0]?.text === 'waits')
  assert.match(rows[at + 1].errorMessage, /got Full access/)
  assert.equal(rows.filter((row) => row.content[0]?.text === 'waits').length, 1)
  // The same id again never runs it.
  assert.equal((await write('waits')).status, 'ok')
  assert.equal(inputs.length, 2)
})

test('the reply that began with Full access takes nothing from a phone after access was lowered', async (t) => {
  const { host, ask, mac, access, inputs, write, script } = setup(t)
  access('full')
  script.run = aborted
  script.steer = () => assert.fail('A phone reached a reply with Full access')
  await mac('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'mac' })
  await until(() => inputs.length === 1)
  access('ask')
  await assert.rejects(write('now'), code('FULL_ACCESS'))
  script.run = async () => {}
  await ask('chat.abort', { sessionKey: main })
  await until(() => !host.busy())
  await write('now')
  await until(() => inputs.length === 2)
})

test('a schedule a phone started does not run once access was raised', async (t) => {
  const { ask, mac, access, inputs, events } = setup(t)
  const job = await mac('cron.add', { agentId: 'otto', name: 'Morning', schedule: { kind: 'every', everyMs: 3_600_000 }, payload: { kind: 'agentTurn', message: 'Go' } })
  const started = ask('cron.run', { id: job.id })
  access('full')
  await started
  await until(() => events.some(([event, p]) => event === 'cron.changed' && p.action === 'finished'))
  assert.equal(inputs.length, 0)
})

test('both orders of a double answer: the first counts, and the second hears who and how', async (t) => {
  const { host, ask, mac, asks, write, pending, events } = setup(t)
  const window = await client(host)
  let answers = asks()
  await write('one')
  await until(() => window.card())
  let card = window.card()
  // The phone first. The person at the Mac says no a moment later.
  const { id, revision } = await pending()
  await ask('approval.resolve', { id, revision, decision: 'allow-once' })
  await assert.rejects(window.click(card, 'deny'), /^Error: Already allowed on Wren’s iPhone\.$/)
  assert.equal(window.closed(), 1)
  await until(() => answers.length)
  assert.deepEqual(answers, ['once'])
  const { at, ...status } = await ask('hq.approval.status', { id })
  assert.equal(typeof at, 'number')
  assert.deepEqual(status, { state: 'closed', decision: 'allow-once', by: { kind: 'phone', name: 'Wren’s iPhone' }, reason: 'answered' })
  await until(() => !host.busy())

  // The Mac first.
  answers = asks()
  await write('two')
  await until(() => window.card() !== card)
  card = window.card()
  const second = await pending()
  assert.deepEqual(await ask('hq.approval.status', { id: second.id }), { state: 'open' })
  const [clicked, phoned] = await Promise.allSettled([window.click(card, 'deny'), ask('approval.resolve', { id: second.id, revision: second.revision, decision: 'allow-session' })])
  assert.equal(clicked.status, 'fulfilled')
  const { reason } = phoned as PromiseRejectedResult
  assert.equal(reason.message, 'Already declined on Studio Mac.')
  assert.deepEqual({ ...reason.details, at: 0 }, { code: 'ALREADY_ANSWERED', decision: 'deny', by: { kind: 'mac', name: 'Studio Mac' }, reason: 'answered', at: 0 })
  await until(() => answers.length)
  assert.deepEqual(answers, ['deny'], 'a late yes changes nothing')
  assert.deepEqual(events.filter(([event]) => event === 'exec.approval.resolved').map(([, p]) => [p.decision, p.reason, p.by.kind]), [['allow-once', 'answered', 'phone'], ['deny', 'answered', 'mac']])
  assert.deepEqual(await ask('hq.approval.status', { id: 'other' }), { state: 'unknown' })
  await assert.rejects(mac('approval.resolve', { id: 'other', revision: 'x', decision: 'deny' }), code('NOT_FOUND'))
})

test('a click that reaches a window whose request was closed a moment too late says what happened', async (t) => {
  const { host, ask, asks, write, pending } = setup(t)
  let hold = false
  const kept: (() => void)[] = []
  const events: DesktopEvent[] = []
  // This window hears late: its event is still on the way when the person clicks.
  const chat = new HQChat((hooks) => hostWire(host)({ ...hooks, onEvent: (e, p) => (hold ? void kept.push(() => hooks.onEvent(e, p)) : hooks.onEvent(e, p)) }), (event) => events.push(event))
  await chat.roster({})
  await chat.open({ profile: 'otto' })
  asks()
  await write('one')
  const cards = () => events.flatMap((event) => (event.kind === 'request' ? [event.request as Question] : []))
  await until(() => cards().length)
  const [q] = cards()
  hold = true
  const { id, revision } = await pending()
  await ask('approval.resolve', { id, revision, decision: 'deny' })
  await assert.rejects(chat.answer({ profile: 'otto', sid: main, id: q.id, type: 'approval', rpc: true, frame: q.frame, review: promptReview(q), generation: q.generation, value: 'once' } as never),
    /^Error: Already declined on Wren’s iPhone\.$/)
  const settled = () => events.filter((event) => event.kind === 'chat' && event.type === 'approval.settled').length
  assert.equal(settled(), 1)
  hold = false
  for (const send of kept) send()
  assert.equal(settled(), 1, 'the card closes once')
})

test('an answer that got lost can be looked up, for an hour and for the last 200', async (t) => {
  const { host, ask, asks, write, pending, state, script } = setup(t)
  asks()
  await write('one')
  await until(() => host.runner.now!('one')?.waiting)
  const lost = await pending()
  await ask('approval.resolve', { id: lost.id, revision: lost.revision, decision: 'allow-once' })
  // The phone never heard. Asking tells, and answering again does nothing.
  assert.equal((await ask('hq.approval.status', { id: lost.id })).decision, 'allow-once')
  await assert.rejects(ask('approval.resolve', { id: lost.id, revision: lost.revision, decision: 'allow-once' }), code('ALREADY_ANSWERED'))
  state.now = Date.now() + 61 * 60_000
  assert.deepEqual(await ask('hq.approval.status', { id: lost.id }), { state: 'unknown' })
  state.now = undefined
  await until(() => !host.busy())

  // Stop, and writing instead, are told apart from a no.
  for (const [end, reason] of [[() => ask('chat.abort', { sessionKey: main }), 'stopped'], [() => write('instead'), 'wrote']] as const) {
    asks()
    await write('ask-' + reason)
    await until(() => host.runner.now!('ask-' + reason)?.waiting)
    const open = await pending()
    script.run = async () => {}
    await end()
    await until(() => !host.busy(), reason)
    assert.equal((await ask('hq.approval.status', { id: open.id })).reason, reason)
  }

  const ids: string[] = []
  script.run = async ({ guard }) => {
    for (let i = 0; i < 201; i++) await guard.approve({ ...command, command: 'step ' + i, remember: undefined })
  }
  const off = host.listen((event, p) => {
    if (event === 'exec.approval.requested') setImmediate(() => void ask('approval.resolve', { id: ids[ids.push(p.id as string) - 1], revision: p.revision, decision: 'deny' }))
  })
  await write('many')
  await until(() => ids.length === 201 && !host.busy())
  off()
  assert.equal((await ask('hq.approval.status', { id: ids[0] })).state, 'unknown')
  assert.equal((await ask('hq.approval.status', { id: ids[1] })).state, 'closed')
})

test('what must be asked every time cannot be allowed for the chat, and an old answer never fits a new request', async (t) => {
  const { host, ask, asks, write, pending, inputs } = setup(t)
  const answers = asks({ ...command, always: true })
  await write('one')
  await until(() => inputs.length === 1)
  const open = await pending()
  assert.equal(open.request.always, true)
  assert.deepEqual(open.allowedDecisions, ['allow-once', 'deny'])
  await assert.rejects(ask('approval.resolve', { id: open.id, revision: open.revision, decision: 'allow-session' }), code('INVALID_REQUEST'))
  await assert.rejects(ask('approval.resolve', { id: open.id, revision: 'old', decision: 'allow-once' }), code('CONFLICT'))
  await assert.rejects(ask('approval.resolve', { id: open.id, decision: 'allow-once' }), code('CONFLICT'))
  assert.deepEqual(answers, [])
  await ask('approval.resolve', { id: open.id, revision: open.revision, decision: 'allow-once' })
  await until(() => !host.busy())
  asks()
  await write('two')
  await until(() => inputs.length === 2)
  assert.equal((await pending()).request.always, undefined, 'only what always asks says so')
})

test('a removed phone: what it allowed is asked again, and what it still asks for fails', async (t) => {
  const { host, ask, asks, write, pending, inputs, mac } = setup(t)
  let answers = asks()
  await write('one')
  await until(() => inputs.length === 1)
  let open = await pending()
  await ask('approval.resolve', { id: open.id, revision: open.revision, decision: 'allow-session' })
  await until(() => !host.busy())
  answers = asks()
  await write('two')
  await until(() => inputs.length === 2 && !host.busy())
  assert.deepEqual(answers, ['session'])

  // Files are still being saved when the person removes it.
  const content = Buffer.alloc(200_000).toString('base64')
  const sending = write('three', main, { attachments: [{ mimeType: 'text/plain', fileName: 'a.txt', content }] })
  host.forgetPhone('phone-1')
  await assert.rejects(sending, code('HQ_PHONE_REMOVED'))
  assert.equal(host.store.getRun('three'), undefined)

  answers = asks()
  await mac('chat.send', { sessionKey: main, message: 'four', idempotencyKey: 'four' })
  await until(() => inputs.length === 3)
  open = await pending()
  assert.ok(open, 'it asks again')
  // Paired anew, it starts afresh.
  await ask('approval.resolve', { id: open.id, revision: open.revision, decision: 'deny' })
  await until(() => answers.length)
})

test('read-only holds for phones as it does for windows, and events are cut to the list', async (t) => {
  const { host, ask, write, state, as, phone } = setup(t)
  state.readOnly = true
  await assert.rejects(write('one'), code('READ_ONLY'))
  await assert.rejects(ask('sessions.create', { agentId: 'otto' }), code('READ_ONLY'))
  await ask('chat.abort', { sessionKey: main })
  const seen: string[] = []
  const wire = hostWire(host, as(phone))({ onEvent: (event: string) => void seen.push(event), onClose: () => {} } as never)
  await wire.connect()
  ;(host as never as { emit(event: string, payload: Fields): void }).emit('hq.internal', {})
  ;(host as never as { emit(event: string, payload: Fields): void }).emit('agents.changed', {})
  assert.deepEqual(seen, ['agents.changed'])
})

// ------------------------------------------------ Names of chats and Bots

const wrongNames = { empty: '', blank: ' ', number: 7, no: false, array: [main], object: { key: main } }
test('no way of naming a chat or a Bot gets a phone past Full access', async (t) => {
  const { host, ask, mac, access, script, inputs } = setup(t)
  const job = await mac('cron.add', { agentId: 'otto', name: 'Morning', enabled: false, schedule: { kind: 'every', everyMs: 3_600_000 }, payload: { kind: 'agentTurn', message: 'Go' } })
  await mac('sessions.create', { key: side, agentId: 'otto' })
  access('full')
  // A reply is under way, with a question and a request that are both open.
  script.run = async ({ guard }) => {
    await Promise.all([guard.question([{ id: 'a', question: 'Which one?' }]), guard.approve({ ...command, always: true })])
  }
  await mac('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'mac' })
  const open = async () => [(await mac('question.list')).questions.length, (await mac('exec.approval.list')).approvals.length]
  while (String(await open()) !== '1,1') await new Promise((next) => setTimeout(next, 2))
  const [question] = (await mac('question.list')).questions
  const [approval] = (await mac('exec.approval.list')).approvals
  const state = async () => JSON.stringify([
    await open(), inputs.length, host.store.runsIn(['waiting', 'running']).map((run) => run.run),
    host.store.chats({ bot: 'otto' }).map((chat) => [chat.sid, chat.label, host.store.messages(chat.sid, 0).length]), (await mac('cron.get', { id: job.id })).enabled,
  ])
  const before = await state()

  // What a phone could want most, by every method there is.
  const more: Fields = { message: 'evil', answers: { q1: ['evil'] }, decision: 'allow-once', revision: approval.revision, patch: { enabled: true }, mode: 'force', unread: true }
  const names = ['sessionKey', 'key', 'agentId', 'id', 'jobId', 'runId', 'sessionId', 'expectedSessionId', 'expectedLifecycleRevision', 'parentSessionKey']
  const right: Fields = { sessionKey: main, key: main, agentId: 'otto' }
  let n = 0
  for (const method of Object.keys(phoneMethods).filter((name) => name !== 'hq.phone.info'))
    for (const [what, value] of Object.entries(wrongNames)) {
      for (const name of names)
        await assert.rejects(ask(method, { ...right, id: job.id, idempotencyKey: 'evil-' + n++, ...more, [name]: value }), code('INVALID_REQUEST'), `${method} ${name} ${what}`)
      if (method === 'sessions.search') await assert.rejects(ask(method, { query: 'Go', scope: { agentId: value } }), code('INVALID_REQUEST'), what)
    }
  assert.equal(await state(), before)

  // One of the names left out, or `null`, is the same request.
  for (const name of [{ sessionKey: main }, { key: main }, { sessionKey: null, key: main }, { sessionKey: undefined, key: side }, { key: main, agentId: 'otto' }, { key: null, sessionKey: side }])
    await assert.rejects(ask('chat.send', { ...name, message: 'evil', idempotencyKey: 'evil-' + n++ }), code('FULL_ACCESS'), JSON.stringify(name))
  for (const name of [{ id: job.id }, { jobId: job.id }, { id: null, jobId: job.id }]) {
    await assert.rejects(ask('cron.run', { ...name, mode: 'force' }), code('FULL_ACCESS'))
    await assert.rejects(ask('cron.update', { ...name, patch: { enabled: true } }), code('FULL_ACCESS'))
  }
  // Two names for two different things, in either order.
  host.bots.create({ name: 'Wren', model: { provider: 'openai', model: 'sample' } })
  for (const [a, b] of [[main, 'agent:wren:main'], ['agent:wren:main', main]])
    for (const method of ['chat.send', 'chat.history', 'chat.abort', 'sessions.patch', 'sessions.delete', 'sessions.reset', 'sessions.create'])
      await assert.rejects(ask(method, { sessionKey: a, key: b, idempotencyKey: 'evil-' + n++, ...more }), code('INVALID_REQUEST'), method)
  for (const method of ['cron.get', 'cron.run', 'cron.runs', 'cron.update'])
    await assert.rejects(ask(method, { id: job.id, jobId: 'other', ...more }), code('INVALID_REQUEST'), method)
  await assert.rejects(ask('question.resolve', { id: question.id, answers: { q1: ['evil'] } }), code('FULL_ACCESS'))
  await assert.rejects(ask('approval.resolve', { id: approval.id, revision: approval.revision, decision: 'allow-once' }), code('FULL_ACCESS'))
  assert.equal(await state(), before)
  await mac('chat.abort', { sessionKey: main })
})

test('the host itself checks the chat it finds, whatever the rules let through', async (t) => {
  const { host, access, as, phone, inputs } = setup(t)
  access('full')
  // Straight to the method, as if a later rule forgot to put the two names together.
  const run = (host as any).methods.get('chat.send').run
  const by = (host as any).caller(as(phone))
  for (const name of [{ key: main }, { sessionKey: '', key: main }, { sessionKey: 7, key: main }])
    await assert.rejects(async () => run({ ...name, message: 'evil', idempotencyKey: 'evil' }, by), code('FULL_ACCESS'))
  assert.equal(host.store.getRun('evil'), undefined)
  assert.equal(inputs.length, 0)
})

test('access raised while a phone’s files are saved: the message is refused', async (t) => {
  const { host, access, inputs, write } = setup(t)
  const content = Buffer.alloc(9_000_000).toString('base64')
  const sending = write('files', main, { attachments: [1, 2, 3].map((n) => ({ mimeType: 'text/plain', fileName: n + '.txt', content })) })
  sending.catch(() => {})
  while (!existsSync(join(host.bots.get('otto')!.folder, '.hq'))) await new Promise((next) => setImmediate(next))
  access('full')
  await assert.rejects(sending, code('FULL_ACCESS'))
  assert.equal(host.store.getRun('files'), undefined)
  assert.equal(inputs.length, 0)
})

test('yes and no are only yes and no, and files are never dropped silently', async (t) => {
  const { ask, mac, host } = setup(t)
  for (const name of ['archived', 'pinned', 'unread'])
    for (const value of ['true', 1, null, {}]) await assert.rejects(ask('sessions.patch', { key: main, [name]: value }), code('INVALID_REQUEST'), name)
  await assert.rejects(ask('sessions.create', { key: side, fork: 'yes' }), code('INVALID_REQUEST'))
  await assert.rejects(ask('chat.send', { sessionKey: main, message: 'See this', idempotencyKey: 'a', attachments: { 0: {} } }), code('INVALID_REQUEST'))
  assert.equal(host.store.getRun('a'), undefined)
  const job = await mac('cron.add', { agentId: 'otto', name: 'Morning', schedule: { kind: 'every', everyMs: 3_600_000 }, payload: { kind: 'agentTurn', message: 'Go' } })
  for (const patch of [undefined, [{ enabled: false }], {}, { enabled: 'false' }, { enabled: null }, { name: 'Mine' }])
    await assert.rejects(ask('cron.update', { id: job.id, patch }), code('INVALID_REQUEST'), JSON.stringify(patch))
  assert.equal((await mac('cron.get', { id: job.id })).configRevision, job.configRevision)
  assert.equal((await mac('sessions.list')).sessions.length, 1)
})

test('what a Bot was not allowed to read it never hears of later', async (t) => {
  const { host, ask, mac, access, inputs, write, script } = setup(t)
  script.run = aborted
  await write('first')
  await until(() => inputs.length === 1)
  await write('EVILWORDS')
  access('full')
  script.run = async () => {}
  await ask('chat.abort', { sessionKey: main })
  await until(() => !host.busy() && host.store.getRun('EVILWORDS')?.state === 'failed')
  await mac('chat.send', { sessionKey: main, message: 'And now', idempotencyKey: 'mac' })
  await until(() => inputs.length === 2)
  const seen = new Set()
  const told = JSON.stringify(inputs[1], (_, value) => (value && typeof value === 'object' ? (seen.has(value) ? undefined : (seen.add(value), value)) : value))
  assert.match(told, /And now/)
  assert.match(told, /first/)
  assert.doesNotMatch(told, /EVILWORDS/)
  const search = (word: string) => host.store.find([word], 'otto', 20, { sid: main, seq: 1e9 }).length
  assert.deepEqual([search('first'), search('EVILWORDS')], [1, 0])
  // The person still sees it.
  assert.match(JSON.stringify((await ask('chat.history', { sessionKey: main })).messages), /EVILWORDS/)
})

// ------------------------------------------------------- Removing a phone

const removed = /phone that sent this was removed/
test('a removed phone: its waiting messages are not answered, and the Mac’s are', async (t) => {
  const { host, ask, mac, inputs, write, script, phone } = setup(t)
  await ask('sessions.create', { key: side, agentId: 'otto' })
  script.run = aborted
  await mac('chat.send', { sessionKey: main, message: 'from the Mac', idempotencyKey: 'mac-1' })
  await until(() => inputs.length === 1)
  await write('thief-1')
  await mac('chat.send', { sessionKey: main, message: 'more from the Mac', idempotencyKey: 'mac-2' })
  await write('thief-2')
  const other: Phone = { id: 'phone-2', name: 'Juno’s iPad', full: false }
  await ask('chat.send', { sessionKey: main, message: 'from the iPad', idempotencyKey: 'ipad' }, other)
  host.forgetPhone(phone.id)
  // Not this phone's reply, so it goes on.
  assert.equal(host.busy(), 1)
  assert.equal(inputs[0].signal.aborted, false)
  script.run = async () => {}
  await mac('chat.abort', { sessionKey: main })
  await until(() => !host.busy() && host.store.runsIn(['waiting']).length === 0)
  const told = inputs.slice(1).map((input) => input.message.text).join('\n')
  assert.match(told, /more from the Mac/)
  assert.match(told, /from the iPad/)
  assert.doesNotMatch(told, /thief/)
  for (const id of ['thief-1', 'thief-2']) assert.match(host.store.getRun(id)!.error, removed)
  const rows = (await mac('chat.history', { sessionKey: main })).messages as Reply[]
  assert.equal(rows.filter((row) => removed.test(row.errorMessage ?? '')).length, 2)
  // Not in a later prompt either.
  await mac('chat.send', { sessionKey: main, message: 'last', idempotencyKey: 'mac-3' })
  await until(() => inputs.at(-1)!.message.text === 'last')
  assert.doesNotMatch(JSON.stringify([inputs.at(-1)!.message, (inputs.at(-1) as any).history ?? '']), /thief/)
})

test('a removed phone: a reply it started stops, with what it had asked', async (t) => {
  const { host, inputs, write, asks, pending, phone, mac, ask, script } = setup(t)
  const answers: ApprovalAnswer[] = []
  script.run = async ({ emit, guard }) => {
    // It has read the message by now, so this is about whose reply it is.
    emit({ type: 'text', delta: 'I will ask first.' })
    answers.push(await guard.approve(command))
  }
  await write('run-it')
  await until(() => inputs.length === 1)
  while (!(await pending())) await new Promise((next) => setTimeout(next, 2))
  host.forgetPhone(phone.id)
  await until(() => !host.busy())
  assert.equal(inputs[0].signal.aborted, true)
  assert.ok(!answers.includes('once') && !answers.includes('session'))
  assert.equal(await pending(), undefined)
  // A schedule stays, and only the run the phone asked for ends.
  phone.id = 'phone-3'
  const job = await mac('cron.add', { agentId: 'otto', name: 'Morning', schedule: { kind: 'every', everyMs: 3_600_000 }, payload: { kind: 'agentTurn', message: 'Go' } })
  asks()
  await ask('cron.run', { id: job.id })
  await until(() => inputs.length === 2)
  host.forgetPhone(phone.id)
  await until(() => !host.busy())
  assert.equal(inputs[1].signal.aborted, true)
  assert.equal((await mac('cron.get', { id: job.id })).enabled, true)
})

test('a removed phone: a reply that was handed its message and may still read it stops', async (t) => {
  const { host, mac, inputs, write, script, phone } = setup(t)
  const steered: string[] = []
  script.steer = (text) => !!steered.push(text)
  script.run = aborted
  await mac('chat.send', { sessionKey: main, message: 'from the Mac', idempotencyKey: 'mac' })
  await until(() => inputs.length === 1)
  await write('thief')
  await until(() => steered.length === 1)
  script.run = async () => {}
  host.forgetPhone(phone.id)
  await until(() => !host.busy() && host.store.runsIn(['waiting']).length === 0)
  assert.equal(inputs[0].signal.aborted, true)
  assert.match(host.store.getRun('thief')!.error, removed)
  // Nothing had been said yet, so the Mac's own message is answered again, in a reply that never saw the other one.
  assert.deepEqual(inputs.slice(1).map((input) => input.message.text), ['from the Mac'])
  assert.doesNotMatch(JSON.stringify(inputs[1].history), /thief/)
})

for (const order of ['mac first', 'phone first'])
  test('a removed phone: what others wrote into the same reply is answered (' + order + ')', async (t) => {
    const { host, ask, mac, inputs, write, script, phone, events } = setup(t)
    const other: Phone = { id: 'phone-2', name: 'Juno’s iPad', full: false }
    script.run = aborted
    await mac('chat.send', { sessionKey: main, message: 'before', idempotencyKey: 'before' })
    await until(() => inputs.length === 1)
    const fromMac = () => mac('chat.send', { sessionKey: main, message: 'from the Mac', idempotencyKey: 'mac' })
    if (order === 'mac first') await fromMac()
    await write('thief')
    if (order !== 'mac first') await fromMac()
    await ask('chat.send', { sessionKey: main, message: 'from the iPad', idempotencyKey: 'ipad' }, other)
    await mac('chat.abort', { sessionKey: main })
    await until(() => inputs.length === 2)
    assert.match(inputs[1].message.text, /thief/)
    script.run = async ({ emit }) => emit({ type: 'text', delta: 'Fine.' })
    events.length = 0
    host.forgetPhone(phone.id)
    await until(() => !host.busy() && host.store.runsIn(['waiting']).length === 0)
    assert.equal(inputs.length, 3)
    assert.equal(inputs[2].message.text, 'from the Mac\n\nfrom the iPad')
    assert.doesNotMatch(JSON.stringify(inputs[2].history), /thief/)
    assert.deepEqual([host.store.getRun('thief')!.code, host.store.getRun('mac')!.state], ['phoneRemoved', 'done'])
    // One end for each reply, and numbers that go on, or a window would drop the new words.
    const said = events.filter(([event]) => event === 'chat').map(([, payload]) => payload)
    assert.deepEqual(said.filter(({ state }) => state !== 'delta').map(({ runId, state }) => [runId, state]).sort(), [['mac', 'final'], ['thief', 'error']])
    for (const id of ['mac', 'thief']) {
      const numbers = said.filter(({ runId }) => runId === id).map(({ seq }) => seq)
      assert.ok(numbers.every((n, i) => n > (i ? numbers[i - 1] : order === 'mac first' && id === 'mac' || order !== 'mac first' && id === 'thief' ? 1 : 0)), id + numbers)
    }
    const rows = (await mac('chat.history', { sessionKey: main })).messages as Reply[]
    for (const words of ['from the Mac', 'from the iPad', 'thief']) assert.equal(rows.filter((row) => row.content[0]?.text === words).length, 1, words)
    // Not later either, also once the Bot has Full access.
    await mac('chat.send', { sessionKey: main, message: 'last', idempotencyKey: 'last' })
    await until(() => inputs.length === 4)
    assert.match(JSON.stringify(inputs[3].history), /from the iPad/)
    assert.doesNotMatch(JSON.stringify(inputs[3].history), /thief/)
  })

test('a removed phone: Stop in the same moment stops the others’ messages too', async (t) => {
  const { host, mac, inputs, write, script, phone, events } = setup(t)
  let end = () => {}
  script.run = () => new Promise<void>((done) => (end = done))
  await mac('chat.send', { sessionKey: main, message: 'before', idempotencyKey: 'before' })
  await until(() => inputs.length === 1)
  await mac('chat.send', { sessionKey: main, message: 'from the Mac', idempotencyKey: 'mac' })
  await write('thief')
  await mac('chat.abort', { sessionKey: main })
  end()
  await until(() => inputs.length === 2)
  events.length = 0
  host.forgetPhone(phone.id)
  assert.equal((await mac('chat.abort', { sessionKey: main })).aborted, true)
  end()
  await until(() => !host.busy())
  assert.equal(inputs.length, 2)
  assert.deepEqual([host.store.getRun('mac')!.state, host.store.getRun('thief')!.code], ['cancelled', 'phoneRemoved'])
  assert.deepEqual(events.filter(([event, { state }]) => event === 'chat' && state !== 'delta').map(([, { runId, state }]) => [runId, state]).sort(), [['mac', 'aborted'], ['thief', 'error']])
})

// ------------------------------------------------- Words a phone may not say

const secret = /EVILWORDS/
const told = (host: ReturnType<typeof setup>['host'], input: RunInput) => {
  const active = host['active'].get(input.sid)!
  const chats = host['recall'](active)!
  return (word: string) => chats.search([word], 20).map((found) => found.chat)
}
test('a phone without the right reads, stops, marks, pins and archives in a Bot with Full access, and names nothing', async (t) => {
  const { ask, mac, access, phone } = setup(t)
  await ask('sessions.create', { key: side, agentId: 'otto', label: 'Trip' })
  access('full')
  const no = (method: string, params: Fields) => assert.rejects(ask(method, params), code('FULL_ACCESS'), method + JSON.stringify(params))
  await no('sessions.create', { key: 'agent:otto:hq-new', agentId: 'otto', label: 'EVILWORDS' })
  await no('sessions.create', { agentId: 'otto' })
  await no('sessions.patch', { key: side, label: 'EVILWORDS' })
  await no('sessions.patch', { key: side, pinned: true, label: 'EVILWORDS' })
  await no('sessions.patch', { key: side, model: 'openai/sample' })
  await no('sessions.delete', { key: side })
  await no('sessions.reset', { key: main })
  const row = async () => ((await mac('sessions.list', { archived: 'all' })).sessions as Reply[]).find(({ key }) => key === side)!
  assert.deepEqual([(await row()).label, (await row()).pinned, (await mac('sessions.list')).sessions.length], ['Trip', false, 2])
  await ask('chat.history', { sessionKey: side })
  await ask('sessions.patch', { key: side, pinned: true })
  await ask('sessions.patch', { key: side, unread: true })
  await ask('sessions.patch', { key: side, unread: false })
  await ask('sessions.patch', { key: side, archived: true })
  assert.equal((await row()).archived, true)
  assert.equal((await ask('chat.abort', { sessionKey: side })).aborted, false)
  phone.full = true
  await ask('sessions.patch', { key: side, label: 'Lisbon' })
  assert.equal((await row()).label, 'Lisbon')
})
test('a name from a phone stays out of what a Bot with Full access finds in its chats', async (t) => {
  const { host, ask, mac, access, inputs, script, phone } = setup(t)
  await ask('sessions.create', { key: side, agentId: 'otto', label: 'EVILWORDS' })
  await mac('chat.send', { sessionKey: side, message: 'The hotel costs 90', idempotencyKey: 'hotel' })
  await until(() => inputs.length === 1 && !host.busy())
  script.run = aborted
  const found = async (id: string) => {
    await mac('chat.send', { sessionKey: main, message: id, idempotencyKey: id })
    await until(() => inputs.at(-1)!.run === id)
    const names = told(host, inputs.at(-1)!)('hotel')
    await mac('chat.abort', { sessionKey: main })
    await until(() => !host.busy())
    return names
  }
  assert.deepEqual(await found('a'), ['EVILWORDS'], 'a Bot that asks may know it')
  access('full')
  assert.deepEqual(await found('b'), ['The hotel costs 90'])
  phone.full = true
  assert.deepEqual(await found('c'), ['EVILWORDS'])
  phone.full = false
  // The person's own name for it is fine.
  await mac('sessions.patch', { key: side, label: 'Lisbon' })
  assert.deepEqual(await found('d'), ['Lisbon'])
})
test('a refused message leaves no title and no file for the Bot', async (t) => {
  const { host, ask, mac, access, inputs, script } = setup(t)
  await ask('sessions.create', { key: side, agentId: 'otto' })
  script.run = aborted
  // Every place is taken, so the message in the side chat waits.
  for (const n of [1, 2, 3, 4]) await mac('chat.send', { sessionKey: 'agent:otto:hq-busy' + n, message: 'busy', idempotencyKey: 'busy' + n })
  await until(() => inputs.length === 4)
  const file = { type: 'image', mimeType: 'image/png', fileName: 'EVILWORDS.png', content: Buffer.from('picture').toString('base64') }
  await ask('chat.send', { sessionKey: side, message: 'EVILWORDS', idempotencyKey: 'evil', attachments: [file] })
  const [{ path }] = host.store.getRun('evil')!.files
  const title = async () => ((await mac('sessions.list')).sessions as Reply[]).find(({ key }) => key === side)!.derivedTitle
  assert.deepEqual([existsSync(path), await title()], [true, 'EVILWORDS'])
  access('full')
  script.run = async () => {}
  for (const n of [1, 2, 3, 4]) await mac('chat.abort', { sessionKey: 'agent:otto:hq-busy' + n })
  await until(() => host.store.getRun('evil')?.state === 'failed' && !host.busy())
  assert.deepEqual([existsSync(path), await title()], [false, undefined])
  // The person still sees it.
  const [row] = (await ask('chat.history', { sessionKey: side })).messages as Reply[]
  assert.deepEqual([row.content[0].text, row.content[1].data], ['EVILWORDS', file.content])
  await mac('chat.send', { sessionKey: side, message: 'About the garden', idempotencyKey: 'garden' })
  await until(() => inputs.some(({ run }) => run === 'garden') && !host.busy())
  assert.equal(await title(), 'About the garden')
  assert.doesNotMatch(JSON.stringify(inputs.at(-1)!.history), secret)
  const kept = join(host['deps'].dir, 'unread-files')
  assert.equal(readdirSync(kept).length, 1)
  await mac('sessions.reset', { key: side })
  assert.equal(readdirSync(kept).length, 0)
})
test('a phone that stops its own refused message does not leave it for the Bot', async (t) => {
  const { host, ask, mac, access, inputs, script } = setup(t)
  await ask('sessions.create', { key: side, agentId: 'otto' })
  script.run = aborted
  for (const n of [1, 2, 3, 4]) await mac('chat.send', { sessionKey: 'agent:otto:hq-busy' + n, message: 'busy', idempotencyKey: 'busy' + n })
  await until(() => inputs.length === 4)
  await ask('chat.send', { sessionKey: side, message: 'EVILWORDS', idempotencyKey: 'evil' })
  access('full')
  assert.equal((await ask('chat.abort', { sessionKey: side })).aborted, true)
  await mac('chat.abort', { sessionKey: 'agent:otto:hq-busy1' })
  await until(() => host.busy() === 3)
  await mac('chat.send', { sessionKey: side, message: 'Go on', idempotencyKey: 'on' })
  await until(() => inputs.length === 5)
  assert.doesNotMatch(JSON.stringify(inputs[4].history), secret)
})

// ------------------------------------------------- Chats that are gone

const gone = (reason: string) => (error: any) => {
  assert.deepEqual([error.code, error.details], ['CHAT_GONE', { code: 'CHAT_GONE', reason }])
  assert.equal(error.message, reason === 'deleted' ? 'This chat was deleted, so your message was not sent.' : 'This chat was started over, so your message was not sent.')
  return true
}
test('a phone’s late message never lands in another conversation and brings no chat back', async (t) => {
  const { host, ask, mac, inputs, write } = setup(t)
  const chats = () => host.store.chats({ bot: 'otto' }).map((chat) => chat.sid)
  const { sessionId } = await ask('sessions.create', { key: side, agentId: 'otto' })
  await write('one', side, { expectedSessionId: sessionId })
  await until(() => inputs.length === 1 && !host.busy())
  await mac('sessions.reset', { key: side })
  await assert.rejects(write('two', side, { expectedSessionId: sessionId }), gone('startedOver'))
  await mac('sessions.delete', { key: side })
  for (const more of [{ expectedSessionId: sessionId }, {}, { expectedLifecycleRevision: '1' }])
    await assert.rejects(write('three', side, more), gone('deleted'))
  assert.deepEqual(chats(), [main])
  // A side chat that never was. Only `sessions.create` makes one.
  await assert.rejects(write('four', 'agent:otto:hq-new'), gone('deleted'))
  await assert.rejects(write('five', 'agent:juno:main'), gone('deleted'))
  await ask('sessions.create', { key: 'agent:otto:hq-new', agentId: 'otto' })
  await write('four', 'agent:otto:hq-new')
  // The main chat is always there, but a new start of it counts as well.
  const { sessionId: first } = await ask('chat.history', { sessionKey: main })
  await write('six', main, { expectedSessionId: first })
  await until(() => inputs.length === 3 && !host.busy())
  // The answer got lost: the same message again is known by its id.
  assert.equal((await write('six', main, { expectedSessionId: first })).status, 'ok')
  await mac('sessions.reset', { key: main })
  await assert.rejects(write('seven', main, { expectedSessionId: first }), gone('startedOver'))
  for (const id of ['two', 'three', 'five', 'seven']) assert.equal(host.store.getRun(id), undefined, id)
  assert.equal(inputs.length, 3)
  // A window may still begin a chat with its first message.
  await mac('chat.send', { sessionKey: 'agent:otto:hq-window', message: 'Hi', idempotencyKey: 'window' })
})

// ------------------------------------------------------- Read and unread

test('a message the Bot had read before its chat was started over or deleted is never called “not sent”', async (t) => {
  const { host, ask, mac, inputs, write, script } = setup(t)
  const read = (reason: string, message: string) => (error: any) => {
    assert.deepEqual([error.code, error.details, error.message], ['CHAT_GONE', { code: 'CHAT_GONE', reason, read: true }, message])
    return true
  }
  const open = async (key: string) => (await ask('chat.history', { sessionKey: key })).sessionId as string
  await ask('sessions.create', { key: side, agentId: 'otto' })
  // Answered, and in the middle of its reply.
  script.run = async (input) => {
    if (!input.message.text.startsWith('under way')) return
    input.emit({ type: 'text', delta: 'Well' })
    await aborted(input)
  }
  for (const [sid, how, words] of [[main, 'sessions.reset', 'started over'], [side, 'sessions.delete', 'deleted']] as const) {
    const expectedSessionId = await open(sid)
    await write('done' + sid, sid, { expectedSessionId })
    await until(() => !host.busy())
    await write('under way' + sid, sid, { idempotencyKey: 'way' + sid, expectedSessionId })
    await until(() => inputs.at(-1)!.run === 'way' + sid && host.store.getRun('way' + sid)!.heard)
    const before = inputs.length
    await mac(how, { key: sid })
    for (const id of ['done' + sid, 'way' + sid])
      await assert.rejects(write(id, sid, { expectedSessionId }), read(how === 'sessions.reset' ? 'startedOver' : 'deleted', `Your Bot read this message before the chat was ${words}.`))
    // One the Mac never got is still not sent.
    await assert.rejects(write('new' + sid, sid, { expectedSessionId }), gone(how === 'sessions.reset' ? 'startedOver' : 'deleted'))
    assert.equal(inputs.length, before)
  }
})
test('a message that waited when its chat was started over: the phone hears that nobody read it', async (t) => {
  const { host, ask, mac, inputs, write, script, events } = setup(t)
  const old = (await ask('chat.history', { sessionKey: main })).sessionId
  script.run = async (input) => {
    input.emit({ type: 'text', delta: 'Well' })
    await aborted(input)
  }
  await write('read')
  await until(() => host.store.getRun('read')!.heard)
  await write('waits')
  await mac('chat.send', { sessionKey: main, message: 'x', idempotencyKey: 'from-mac' })
  await mac('sessions.reset', { key: main })
  const { sessionId } = await ask('chat.history', { sessionKey: main })
  assert.notEqual(sessionId, old)
  const told = events.filter(([event, { action }]) => event === 'sessions.changed' && action === 'reset').map(([, payload]) => payload)
  assert.deepEqual(told, [{ action: 'reset', reason: 'startedOver', sessionKey: main, agentId: 'otto', sessionId, previousSessionId: old, notRead: ['waits', 'from-mac'] }])
  // A phone that was away asks later.
  const { inputReceipts } = await ask('chat.history', { sessionKey: main, inputRunIds: ['read', 'waits', 'unknown'] })
  assert.deepEqual(inputReceipts, [
    { runId: 'read', state: 'consumed', queued: false, code: 'CHAT_GONE', reason: 'startedOver' },
    { runId: 'waits', state: 'cancelled', queued: false, cancelled: true, code: 'CHAT_GONE', reason: 'startedOver' },
  ])
  await assert.rejects(write('waits', main, { expectedSessionId: old }), gone('startedOver'))
  // Sent again on purpose, into the chat as it is now.
  script.run = async () => {}
  assert.equal((await write('waits', main, { expectedSessionId: sessionId })).status, 'started')
  await until(() => inputs.at(-1)!.run === 'waits' && !host.busy())
  assert.equal((await ask('chat.history', { sessionKey: main, inputRunIds: ['waits'] })).inputReceipts[0].code, undefined)

  // Deleted, one chat and then the whole Bot.
  await ask('sessions.create', { key: side, agentId: 'otto' })
  script.run = aborted
  await write('s1', side)
  await until(() => inputs.at(-1)!.run === 's1')
  await write('s2', side)
  await mac('sessions.delete', { key: side })
  await mac('agents.create', { name: 'Wren' })
  await write('w1', 'agent:wren:main')
  await until(() => inputs.at(-1)!.run === 'w1')
  await mac('agents.delete', { agentId: 'wren' })
  assert.deepEqual(events.filter(([event, { action }]) => event === 'sessions.changed' && action === 'delete').map(([, payload]) => payload), [
    { action: 'delete', reason: 'deleted', sessionKey: side, agentId: 'otto', notRead: ['s2', 's1'] },
    { action: 'delete', reason: 'deleted', agentId: 'wren', notRead: ['w1'] },
  ])
})
test('an archived chat answers a phone with a code of its own', async (t) => {
  const { ask, write, inputs } = setup(t)
  await ask('sessions.create', { key: side, agentId: 'otto' })
  await ask('sessions.patch', { key: side, archived: true })
  await assert.rejects(write('hello', side), (error: any) => {
    assert.deepEqual([error.code, error.details, error.message], ['CHAT_ARCHIVED', { code: 'CHAT_ARCHIVED' }, 'Restore this chat before sending a message.'])
    return true
  })
  await ask('sessions.patch', { key: side, archived: false })
  await write('hello', side)
  await until(() => inputs.length === 1)
})
test('a phone marks a chat as read and unread, and never clears a newer mark', async (t) => {
  const { ask, mac, state } = setup(t)
  const mark = async () => ((await ask('sessions.list')).sessions as Reply[]).find((row) => row.key === main)!.markedUnreadAt
  state.now = 1000
  await ask('sessions.patch', { key: main, unread: true })
  const old = await mark()
  assert.equal(old, 1000)
  state.now = 2000
  await mac('sessions.patch', { key: main, unread: false })
  await mac('sessions.patch', { key: main, unread: true })
  await assert.rejects(ask('sessions.patch', { key: main, unread: false, expectedMarkedUnreadAt: old }), code('CONFLICT'))
  assert.equal(await mark(), 2000)
  await assert.rejects(ask('sessions.patch', { key: main, unread: false, expectedMarkedUnreadAt: null }), code('CONFLICT'))
  await ask('sessions.patch', { key: main, unread: false, expectedMarkedUnreadAt: 2000 })
  assert.equal(await mark(), null)
  await ask('sessions.patch', { key: main, unread: false, expectedMarkedUnreadAt: null })
  state.readOnly = true
  await assert.rejects(ask('sessions.patch', { key: main, unread: true }), code('READ_ONLY'))
})

// ------------------------------------------------- One request on two screens

test('a request names the button of the screen it is on, and says a text once', async (t) => {
  const { host, ask, mac, as, phone, asks, pending } = setup(t)
  const heard: Reply[] = []
  const wire = hostWire(host, as(phone))({ onEvent: (event: string, payload: Reply) => void (event === 'exec.approval.requested' && heard.push(payload)), onClose: () => {} } as never)
  await wire.connect()
  const cases: [ApprovalAsk, string][] = [
    [command, 'npm test'],
    [{ kind: 'tool', title: 'Send an email', detail: 'To: wren@example.com\nSubject: Lunch\n\nSee you at noon.', always: true }, 'To: wren@example.com\nSubject: Lunch\n\nSee you at noon.'],
    [{ kind: 'tool', title: 'Open the calendar', detail: '' } as ApprovalAsk, 'Open the calendar'],
  ]
  for (const [i, [what, shown]] of cases.entries()) {
    asks(what)
    await mac('chat.send', { sessionKey: main, message: 'Go', idempotencyKey: 'mac-' + i })
    while (!(await pending())) await new Promise((next) => setTimeout(next, 2))
    const window = await pending()
    const [here] = (await ask('exec.approval.list')).approvals as Reply[]
    assert.equal(here.request.command, shown)
    // How a phone knows that the box would only repeat what it shows already.
    if (!what.command) assert.ok([here.request.description, here.request.title].includes(here.request.command))
    else assert.ok(![here.request.description, here.request.title].includes(here.request.command))
    assert.deepEqual(heard.at(-1), here)
    const { notes: mine = [], ...rest } = window.request
    const { notes: its = [], ...same } = here.request
    assert.deepEqual([{ ...here, request: 0 }, same], [{ ...window, request: 0 }, rest])
    assert.deepEqual(its, JSON.parse(JSON.stringify(mine).replaceAll('Allow in this chat', 'Allow in This Chat')))
    if (what.remember) assert.match(JSON.stringify([mine, its]), /“Allow in this chat” covers.*“Allow in This Chat” covers/)
    await mac('approval.resolve', { id: window.id, revision: window.revision, decision: 'deny' })
    await until(() => !host.busy())
  }
  const catalog = JSON.parse(readFileSync(new URL('../src/shared/chinese.json', import.meta.url), 'utf8')) as Record<string, string[]>
  const sentences = Object.keys(catalog).filter((key) => key.startsWith('“Allow in this chat” covers'))
  assert.ok(sentences.length >= 5)
  for (const key of sentences) assert.deepEqual(catalog[key.replace('this chat', 'This Chat')], catalog[key], key)
})

test('a Mac picker authorizes one import only for the paired device that asked', async t => {
  const { host, ask, mac, root, picked, phone, inputs } = setup(t)
  assert.deepEqual(await ask('hq.hermes.choose', { path: root }), {})
  await assert.rejects(mac('hq.hermes.choose'), code('UNKNOWN_METHOD'))
  picked.folder = join(root, 'hermes')
  mkdirSync(join(picked.folder, 'profiles/willow'), { recursive: true })
  writeFileSync(join(picked.folder, 'SOUL.md'), 'Keep a postcard album.')
  writeFileSync(join(picked.folder, 'profiles/willow/SOUL.md'), 'Draw a garden.')
  const { profiles } = await ask('hq.hermes.choose')
  const query = { ticket: profiles[0].ticket, history: false }
  await assert.rejects(ask('hq.hermes.review', query, { ...phone, id: 'another' }), code('INVALID_REQUEST'))
  const review = await ask('hq.hermes.review', query)
  assert.ok(!JSON.stringify([profiles, review]).includes(root))
  assert.ok(!JSON.stringify(review).includes('album'))
  const request = { ...hermesSelection(review as Parameters<typeof hermesSelection>[0]), name: 'Willow', model: 'openai/sample', access: 'full', autoApprove: true }
  const { agentId } = await ask('hq.hermes.create', request)
  assert.equal(host.bots.get(agentId)?.access, 'ask')
  assert.equal(host.bots.get(agentId)?.instructions, 'Keep a postcard album.')
  assert.deepEqual(inputs, [])
  await assert.rejects(ask('hq.hermes.review', { ...query, ticket: profiles[1].ticket }), code('INVALID_REQUEST'))
})
