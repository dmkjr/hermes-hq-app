import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { GatewayAccounts } from '../electron/accounts'
import type { AlertPreferences } from '../electron/backgroundAlerts'
import { Files } from '../electron/files'
import { HostAlerts } from '../electron/hqHost/alerts'
import { hqFile } from '../electron/hqHost/files'
import { HQHostService } from '../electron/hqHost/service'
import type { Driver, DriverEnd, HostListener, HostTool, RunInput } from '../electron/hqHost/types'
import type { HQBotDraft, HQHostRequest } from '../src/shared/hqHost'
import { promptReview } from '../src/shared/questions'
import type { ClearNotices, Notice } from '../src/shared/notifications'
import type { DesktopEvent, Question } from '../src/shared/types'

const otto: HQBotDraft = { name: 'Otto', model: { provider: 'codex', model: 'writer' } }

/** Answers as Codex would, without a program. */
function driver() {
  const runs: RunInput[] = []
  const state = { ready: true, closed: 0, reply: async (input: RunInput): Promise<DriverEnd> => {
    input.emit({ type: 'text', delta: 'Hello from Otto' })
    return { reason: 'done' }
  } }
  const make = (): Driver => ({
    id: 'codex',
    status: async () => ({ id: 'codex', name: 'Codex', kind: 'app', state: state.ready ? 'ready' : 'signedOut', ...(state.ready ? {} : { detail: 'Sign in to Codex first.' }) }),
    models: async () => [{ id: 'writer', name: 'Writer', isDefault: true }],
    run(input) {
      runs.push(input)
      return { done: state.reply(input) }
    },
    close: async () => void state.closed++,
  })
  return { runs, state, make }
}

function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-own-service-')))
  const home = join(root, 'home')
  const data = join(root, 'data')
  const folders = join(home, 'HQ', 'Bots')
  mkdirSync(home)
  mkdirSync(data)
  const plain = new Map<string, string>()
  const cipher = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString(text: string) {
      const key = randomUUID()
      plain.set(key, text)
      return Buffer.from(key)
    },
    decryptString: (bytes: Buffer) => plain.get(bytes.toString()) ?? assert.fail('Unknown test record'),
  }
  const accounts = new GatewayAccounts(data, cipher)
  const flags = { readOnly: false }
  const heard: { events?: HostListener } = {}
  const model = driver()
  const logs: string[] = []
  const shown: string[] = []
  const make = () => new HQHostService({
    root: data, folders, home, version: '2.0.0', cipher, accounts,
    readOnly: () => flags.readOnly,
    environment: () => ({ PATH: '/usr/bin:/bin', HQ_BOT_CODEX: 'none', HQ_BOT_CLAUDE: 'none' }),
    log: (event, fields) => logs.push(event + JSON.stringify(fields ?? {})),
    trash: async (folder) => rmSync(folder, { recursive: true }),
    showItemInFolder: (folder) => shown.push(folder),
    events: (event, payload) => heard.events?.(event, payload),
    fetch: (async () => { throw Error('offline') }) as unknown as typeof fetch,
    apps: () => [model.make()],
  })
  const services = [make()]
  t.after(async () => {
    for (const service of services) await service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const service = services[0]
  const ask = (q: HQHostRequest, choose: () => Promise<string | undefined> = async () => assert.fail('No dialog expected')) =>
    services.at(-1)!.request(q, choose)
  const again = () => (services.push(make()), services.at(-1)!)
  return { root, home, data, folders, accounts, flags, heard, model, logs, shown, service, ask, again }
}
type Setup = ReturnType<typeof setup>

async function window(s: Setup, service = s.service) {
  const events: DesktopEvent[] = []
  const chat = service.client((event) => events.push(event))
  const [bot] = await chat.roster({})
  await chat.open({ profile: bot.id })
  const until = async <T>(find: () => T | undefined) => {
    for (let i = 0; i < 400; i++) {
      const found = find()
      if (found) return found
      await new Promise((done) => setTimeout(done, 5))
    }
    return assert.fail('Nothing happened. ' + JSON.stringify(events.slice(-3)))
  }
  const sid = bot.session!
  return {
    chat, events, bot, sid, until,
    ended: () => until(() => events.find((e) => e.kind === 'chat' && /complete|error|interrupt/.test(e.type))),
    request: () => until(() => events.find((e): e is Extract<DesktopEvent, { kind: 'request' }> => e.kind === 'request')?.request as Question | undefined),
    say: (text: string) => chat.send({ profile: bot.id, sid, id: randomUUID(), text, files: [] } as never),
  }
}

test('Looking at the status creates nothing', async (t) => {
  const s = setup(t)
  s.service.launch()
  assert.equal(s.service.running, false)
  const { status } = await s.ask({ action: 'status' })
  assert.equal(status?.gateway, undefined)
  assert.equal(status?.bots, 0)
  assert.equal(status?.storage, true)
  assert.equal(status?.providers.find((p) => p.id === 'codex')?.state, 'ready')
  assert.equal(status?.providers.find((p) => p.id === 'anthropic')?.state, 'off')
  assert.deepEqual(readdirSync(s.data), [])
  assert.deepEqual((await s.ask({ action: 'models', provider: 'codex' })).models?.map((m) => m.id), ['writer'])
  await assert.rejects(s.ask({ action: 'bot', profile: 'otto' }), /first/)
  await assert.rejects(s.ask({ action: 'createBot', bot: otto }), /first/)
})

test('Starting adds one account and one Bot, and a window chats with it', async (t) => {
  const s = setup(t)
  const [first, second] = await Promise.all([s.ask({ action: 'start', bot: otto }), s.ask({ action: 'start', bot: otto })])
  assert.deepEqual(first, second)
  assert.equal(first.profile, 'otto')
  assert.equal(s.accounts.hq, first.gateway)
  assert.equal(s.accounts.list().active, first.gateway)
  assert.deepEqual(await s.ask({ action: 'start', bot: otto }), { gateway: first.gateway })
  assert.equal((await s.ask({ action: 'status' })).status?.bots, 1)
  const { bot } = await s.ask({ action: 'bot', profile: 'otto' })
  assert.deepEqual([bot?.name, bot?.access, bot?.folder], ['Otto', 'ask', join(s.folders, 'otto')])

  const w = await window(s)
  await w.say('Good morning')
  const end = await w.ended()
  assert.equal(end.kind === 'chat' && end.type, 'message.complete')
  assert.equal(s.model.runs[0].message.text, 'Good morning')
  assert.deepEqual(s.model.runs[0].tools.filter((tool) => tool.name.startsWith('schedule')).map((tool) => tool.group)[0], 'hq')
  const page = await w.chat.history({ profile: 'otto', sid: w.sid, cursor: '' })
  assert.deepEqual(page.rows.map((row) => row.text), ['Good morning', 'Hello from Otto'])
  assert.ok(!s.logs.join().includes('Good morning'))
})

test('A command waits for the person, and their answer reaches the tool', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  const answers: string[] = []
  s.model.state.reply = async ({ guard }) => {
    answers.push(await guard.approve({ kind: 'command', title: 'Run a command', detail: 'npm test', command: 'npm test', cwd: '/Users/me', remember: 'command:/Users/me\nnpm test' }))
    return { reason: 'done' }
  }
  const w = await window(s)
  await w.say('Test it')
  const q = await w.request()
  assert.deepEqual(q.choices, ['once', 'session', 'deny'])
  await w.chat.answer({
    profile: 'otto', sid: w.sid, id: q.id, type: 'approval', rpc: true, value: 'once', generation: q.generation, frame: q.frame, review: promptReview(q),
  } as never)
  await w.ended()
  assert.deepEqual(answers, ['once'])
})

test('Closing a window leaves its Bot working; stopping ends it', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  let stopped = false
  s.model.state.reply = ({ signal }) => new Promise((done) => signal.addEventListener('abort', () => ((stopped = true), done({ reason: 'stopped' }))))
  const w = await window(s)
  await w.say('A long job')
  await w.until(() => s.model.runs[0])
  w.chat.close()
  assert.equal(s.service.working(), 1)
  const other = await window(s)
  await s.service.stop()
  assert.equal(stopped, true)
  assert.equal(s.service.working(), 0)
  assert.equal(s.model.state.closed, 1)
  assert.ok(other.events.some((e) => e.kind === 'connection' && e.state === 'offline'))
  // The Bots are still here when they are opened again.
  assert.equal((await window(s)).bot.id, 'otto')
})

test('Bots and their account come back after HQ is reopened', async (t) => {
  const s = setup(t)
  const { gateway } = await s.ask({ action: 'start', bot: otto })
  await s.service.close()
  await assert.rejects(s.service.request({ action: 'status' }, async () => undefined), /stopping/)
  assert.equal(s.service.running, false)
  const next = s.again()
  assert.equal(next.running, false)
  next.launch()
  assert.equal(next.running, true)
  assert.equal((await window(s, next)).bot.name, 'Otto')

  // Removed and turned on again: the same Bots, a new account.
  const stopping = next.stop()
  assert.equal(next.running, false)
  await stopping
  s.accounts.remove(gateway!)
  // The caller's own check comes first, so a removed account wakes nothing.
  await assert.rejects(next.client(() => {}, undefined, () => { throw Error('Choose a saved gateway.') }).roster({}), /Choose a saved/)
  assert.equal((await s.ask({ action: 'status' })).status?.bots, 1)
  const back = await s.ask({ action: 'start' })
  assert.notEqual(back.gateway, gateway)
  assert.equal(back.profile, undefined)
  assert.equal((await s.ask({ action: 'status' })).status?.bots, 1)
})

test('A first Bot that cannot be made leaves no empty account', async (t) => {
  const s = setup(t)
  for (const bot of [undefined, { ...otto, name: ' ' }, { ...otto, model: { provider: 'nobody', model: 'x' } }, { ...otto, access: 'everything' }] as never[]) {
    await assert.rejects(s.ask({ action: 'start', bot }))
    assert.equal(s.accounts.hq, undefined)
    assert.equal(s.accounts.list().active, '')
  }
  assert.equal((await s.ask({ action: 'start', bot: otto })).profile, 'otto')
})

test('A Bot is changed only over the version that was read', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  const save = (revision: number, change: object, profile = 'otto') => s.ask({ action: 'saveBot', profile, revision, change } as HQHostRequest)
  const { bot } = await save(1, { name: 'Otto R.', access: 'folder', instructions: 'Be brief.' })
  assert.deepEqual([bot?.name, bot?.access, bot?.instructions, bot?.revision], ['Otto R.', 'folder', 'Be brief.', 2])
  await assert.rejects(save(1, { name: 'Late' }), /changed elsewhere/)
  for (const change of [{}, { id: 'x' }, { access: 'root' }, { revision: 9 }]) await assert.rejects(save(2, change))
  await assert.rejects(save(2, { name: 'X' }, '../otto'), /available Bot/)
  await assert.rejects(save(2, { name: 'X' }, 'wren'), /no longer available/)
})

test('Only a folder from the dialog can be given to a Bot, and never a private one', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  const project = join(s.home, 'Project')
  const secrets = join(s.home, '.ssh', 'keys')
  for (const dir of [project, secrets]) mkdirSync(dir, { recursive: true })
  symlinkSync(secrets, join(s.home, 'Shortcut'), 'junction')
  await assert.rejects(s.ask({ action: 'saveBot', profile: 'otto', revision: 1, change: { folder: project } }), /Choose button/)
  await assert.rejects(s.ask({ action: 'createBot', bot: { ...otto, folder: project } }), /Choose button/)
  for (const bad of [s.home, s.root, s.data, join(s.data, 'hq-host'), secrets, join(s.home, 'Shortcut'), join(s.home, 'Nowhere'), 'Project'])
    await assert.rejects(s.ask({ action: 'chooseFolder' }, async () => bad), Error, bad)
  assert.deepEqual(await s.ask({ action: 'chooseFolder' }, async () => undefined), {})
  const { folder } = await s.ask({ action: 'chooseFolder' }, async () => project)
  const { bot } = await s.ask({ action: 'saveBot', profile: 'otto', revision: 1, change: { folder: folder! } })
  assert.equal(bot?.folder, project)
  // A saved folder needs no dialog, also after HQ is reopened.
  await s.service.close()
  s.again()
  assert.equal((await s.ask({ action: 'createBot', bot: { ...otto, name: 'Wren', folder: project } })).bot?.folder, project)
  // Back to the Bot's own.
  assert.equal((await s.ask({ action: 'saveBot', profile: 'otto', revision: 2, change: { folder: join(s.folders, 'otto') } })).bot?.folder, join(s.folders, 'otto'))
})

test('Deleting a Bot takes its schedules along, and the last Bot stays', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  await assert.rejects(s.ask({ action: 'deleteBot', profile: 'otto' }), /at least one Bot/)
  assert.equal((await s.ask({ action: 'createBot', bot: { ...otto, name: 'Wren' } })).profile, 'wren')
  const w = await window(s)
  await w.say('Hi')
  await w.ended()
  const wire = w.chat.tools('otto')
  await wire.request('cron.add', {
    name: 'Morning', agentId: 'wren', enabled: true, schedule: { kind: 'every', everyMs: 3600000 },
    sessionTarget: 'isolated', payload: { kind: 'agentTurn', message: 'Good morning' },
  })
  const jobs = async () => ((await wire.request('cron.list', { includeDisabled: true })) as { jobs: unknown[] }).jobs.length
  assert.equal(await jobs(), 1)
  await s.ask({ action: 'deleteBot', profile: 'wren', files: true })
  assert.equal(await jobs(), 0)
  assert.equal(existsSync(join(s.folders, 'wren')), false)
  assert.equal(existsSync(join(s.folders, 'otto')), true)
})

test('Full access needs a yes from outside the window', async (t) => {
  const s = setup(t)
  const asked: string[] = []
  let yes = false
  const ask = (q: HQHostRequest) => s.service.request(q, async () => undefined, async (name) => { asked.push(name); return yes })
  await assert.rejects(ask({ action: 'start', bot: { ...otto, access: 'full' } }), /Full access wasn’t given/)
  assert.equal(s.accounts.hq, undefined)
  await ask({ action: 'start', bot: { ...otto, access: 'folder' } })
  const raise: HQHostRequest = { action: 'saveBot', profile: 'otto', revision: 1, change: { access: 'full' } }
  await assert.rejects(ask(raise), /Full access wasn’t given/)
  // A window that says nothing about it gets a no.
  await assert.rejects(s.ask({ action: 'createBot', bot: { ...otto, access: 'full' } }), /Full access wasn’t given/)
  assert.equal((await ask({ action: 'bot', profile: 'otto' })).bot?.access, 'folder')
  yes = true
  assert.equal((await ask(raise)).bot?.access, 'full')
  assert.deepEqual(asked, ['Otto', 'Otto', 'Otto'])
  // Taking it away, or changing something else, asks nothing.
  await ask({ action: 'saveBot', profile: 'otto', revision: 2, change: { access: 'full', name: 'Otto R.' } })
  await ask({ action: 'saveBot', profile: 'otto', revision: 3, change: { access: 'ask' } })
  assert.equal(asked.length, 3)
})

test('Read-only ends a reply that is under way', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  s.model.state.reply = (input) => new Promise((end) => input.signal.addEventListener('abort', () => end({ reason: 'stopped' }), { once: true }))
  const w = await window(s)
  await w.say('Work for a while')
  await w.until(() => s.model.runs.length)
  s.flags.readOnly = true
  s.service.halt()
  await w.ended()
  await w.until(() => s.service.working() === 0)
})

test('Read-only stops every change here, but not looking or opening', async (t) => {
  const s = setup(t)
  const { gateway } = await s.ask({ action: 'start', bot: otto })
  s.flags.readOnly = true
  for (const q of [
    { action: 'connect', provider: 'anthropic', key: 'made-up' }, { action: 'disconnect', provider: 'anthropic' },
    { action: 'createBot', bot: otto }, { action: 'saveBot', profile: 'otto', revision: 1, change: { name: 'X' } },
    { action: 'deleteBot', profile: 'otto' }, { action: 'chooseFolder' },
  ] as HQHostRequest[])
    await assert.rejects(s.ask(q), /read-only/i, q.action)
  assert.equal((await s.ask({ action: 'status' })).status?.bots, 1)
  assert.equal((await s.ask({ action: 'bot', profile: 'otto' })).bot?.name, 'Otto')
  assert.deepEqual(await s.ask({ action: 'start' }), { gateway })
})

test('Bad requests and failures say something plain and never repeat a key', async (t) => {
  const s = setup(t)
  const key = 'sk-made-up-0123456789'
  await assert.rejects(s.ask({ action: 'connect', provider: 'anthropic', key }), (error: Error) => !error.message.includes(key))
  for (const q of [{ action: 'nothing' }, {}, null, { action: 'models', provider: 'constructor' }, { action: 'connect', provider: 'anthropic', key: 7 }, { action: 'disconnect', provider: 'codex' }])
    await assert.rejects(s.ask(q as never))
  s.model.state.ready = false
  await assert.rejects(s.ask({ action: 'models', provider: 'codex' }), /Sign in to Codex first/)
  assert.ok(!s.logs.join().includes(key))
  assert.ok(!existsSync(join(s.data, 'hq-host', 'keys.bin')) || !readFileSync(join(s.data, 'hq-host', 'keys.bin'), 'utf8').includes(key))
})

test('Windows look after the skills, and Bots hear of a change with their next message', async (t) => {
  const s = setup(t)
  await assert.rejects(s.ask({ action: 'skills' }), /Run Bots on this Mac first/)
  await s.ask({ action: 'start', bot: otto })
  await s.ask({ action: 'createBot', bot: { ...otto, name: 'Wren' } })
  assert.deepEqual(await s.ask({ action: 'skills' }), { skills: [] })
  const { skill } = await s.ask({ action: 'createSkill', name: 'meals', description: 'Plans meals.', instructions: 'Ask first.', bots: ['otto', 'wren'] })
  assert.equal(skill?.folder, join(s.home, 'HQ', 'Skills', 'meals'))
  const w = await window(s)
  await w.say('Hi')
  await w.ended()
  const first = s.model.runs[0]
  assert.match(first.instructions, /- meals \(version [0-9a-f]{8}\): Plans meals\./)
  assert.deepEqual(first.skills?.folders, [skill!.folder])
  assert.ok(['use_skill', 'read_skill_file', 'save_skill'].every((name) => first.tools.some((tool) => tool.name === name && tool.group === 'hq')))
  const saved = await s.ask({ action: 'saveSkill', name: 'meals', revision: skill!.revision, description: 'Plans lunch.', instructions: 'Ask first.' })
  await w.say('Again')
  await w.until(() => s.model.runs[1])
  assert.match(s.model.runs[1].instructions, /Plans lunch\./)
  await s.ask({ action: 'deleteBot', profile: 'wren' })
  assert.deepEqual((await s.ask({ action: 'skill', name: 'meals' })).skill?.bots, ['otto'])
  await s.ask({ action: 'showSkill', name: 'meals' })
  assert.deepEqual(s.shown, [skill!.folder])

  const kit = join(s.home, 'kit')
  mkdirSync(join(kit, 'trips'), { recursive: true })
  writeFileSync(join(kit, 'trips', 'SKILL.md'), '---\nname: trips\ndescription: Plans trips.\n---\nGo.\n')
  assert.deepEqual(await s.ask({ action: 'findSkills' }), { found: [] })
  assert.deepEqual(await s.ask({ action: 'chooseSkills' }, async () => undefined), {})
  const { found } = await s.ask({ action: 'chooseSkills' }, async () => kit)
  assert.deepEqual((await s.ask({ action: 'addSkills', tickets: [found![0].ticket], bots: 'all' })).failed, [])
  assert.deepEqual((await s.ask({ action: 'skillBots', name: 'trips', bots: [] })).skills?.[0].bots, [])

  // No Bot may work where the skills are, or around them.
  for (const folder of [join(s.home, 'HQ', 'Skills'), skill!.folder, join(s.home, 'HQ')])
    await assert.rejects(s.ask({ action: 'chooseFolder' }, async () => folder), /keeps the skills of all your Bots/)
  s.flags.readOnly = true
  assert.equal((await s.ask({ action: 'skills' })).skills?.length, 2)
  for (const q of [
    { action: 'createSkill', name: 'x', description: 'd', instructions: 'i', bots: 'all' }, { action: 'chooseSkills' }, { action: 'skillBots', name: 'trips', bots: 'all' },
    { action: 'addSkills', tickets: [], bots: 'all' }, { action: 'deleteSkill', name: 'trips', revision: '' }, { action: 'saveSkill', name: 'trips', revision: '', description: 'd', instructions: 'i' },
  ] as HQHostRequest[]) await assert.rejects(s.ask(q), /read-only/i, q.action)
  s.flags.readOnly = false
  await s.ask({ action: 'deleteSkill', name: 'meals', revision: saved.skill!.revision })
  assert.equal(existsSync(skill!.folder), false)
})

test('HQ’s own tools reach the Bot and stay in its folder', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: { ...otto, access: 'folder' } })
  let tools: HostTool[] = []
  let text = ''
  s.model.state.reply = async (input) => {
    tools = input.tools
    const write = tools.find((tool) => /write/.test(tool.name))
    if (write) text = (await write.run({ path: 'note.txt', content: 'hello', text: 'hello' }, { id: 'c1', signal: input.signal, progress() {} })).text
    return { reason: 'done' }
  }
  const w = await window(s)
  await w.say('Write a note')
  await w.ended()
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length)
  if (tools.some((tool) => /write/.test(tool.name))) assert.equal(readFileSync(join(s.folders, 'otto', 'note.txt'), 'utf8'), 'hello', text)
})

test('A message that waited for read-only to end goes on by itself', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  s.model.state.reply = (input) => new Promise((end) => input.signal.addEventListener('abort', () => end({ reason: 'stopped' }), { once: true }))
  const w = await window(s)
  await w.say('Work for a while')
  await w.until(() => s.model.runs.length)
  await s.service.client(() => {}).roster({})
  const sent = w.chat.tools('otto').request('chat.send', { sessionKey: w.sid, message: 'And then this', queueMode: 'followup', idempotencyKey: randomUUID() })
  await sent
  s.flags.readOnly = true
  s.service.halt()
  await w.until(() => s.service.working() === 0)
  await new Promise((done) => setTimeout(done, 20))
  assert.equal(s.model.runs.length, 1)
  s.flags.readOnly = false
  s.service.accessChanged()
  assert.equal(s.service.working(), 1)
  await w.until(() => s.model.runs[1])
  assert.equal(s.model.runs[1].message.text, 'And then this')
})

function alerts(s: Setup) {
  const notices: Notice[] = []
  const cleared: ClearNotices[] = []
  const told: string[] = []
  const state = {
    preferences: { notifications: true, showBody: true, disabledAlerts: [], projectNotify: [] } as AlertPreferences | undefined,
    muted: 0, watched: false, followed: (_profile: string, _sid: string) => false,
  }
  const host = new HostAlerts({
    preferences: () => state.preferences, mutedUntil: () => state.muted, name: (id) => s.service.botName(id) ?? id,
    followed: (profile, sid) => state.followed(profile, sid), watched: () => state.watched,
    send: (notice) => void notices.push(notice), clear: (target) => void cleared.push(target),
    tell: (title, detail) => void told.push(title + ': ' + detail),
  })
  s.heard.events = (event, payload) => host.receive(event, payload)
  return { notices, cleared, told, state, host }
}
const schedule = (w: Awaited<ReturnType<typeof window>>, patch = {}) => async () => {
  const wire = w.chat.tools('otto')
  const { id } = (await wire.request('cron.add', {
    name: 'Morning', agentId: 'otto', enabled: true, schedule: { kind: 'every', everyMs: 3600000 },
    sessionTarget: 'isolated', payload: { kind: 'agentTurn', message: 'Sort my notes' }, ...patch,
  })) as { id: string }
  return () => wire.request('cron.run', { id, mode: 'force' })
}

test('With a window open, a schedule that waits is announced, listed and answered', async (t) => {
  const s = setup(t)
  const a = alerts(s)
  await s.ask({ action: 'start', bot: otto })
  const w = await window(s)
  a.state.followed = (profile, sid) => w.chat.hasChat(profile, sid)
  const answers: string[] = []
  s.model.state.reply = async ({ guard, emit }) => {
    answers.push(await guard.approve({ kind: 'command', title: 'Run a command', detail: 'npm test', command: 'npm test', cwd: '/Users/me' }))
    emit({ type: 'text', delta: 'Your notes are sorted' })
    return { reason: 'done' }
  }
  await (await schedule(w)())()
  const notice = await w.until(() => a.notices[0])
  assert.equal(notice.category, 'approvals')
  assert.equal(notice.title, 'Otto')
  assert.match(notice.sid!, /^agent:otto:cron:/)
  assert.match(notice.detail, /npm test/)
  assert.match(notice.eventId!, /^request:exec:/)
  // The window hears that something waits, and can find and answer it.
  assert.ok(w.events.some((e) => e.kind === 'clawChange' && e.page === 'attention'))
  assert.deepEqual((await w.chat.waiting()).chats, [{ profile: 'otto', sid: notice.sid, main: false }])
  await w.chat.open({ profile: 'otto', sid: notice.sid })
  const q = await w.request()
  await w.chat.answer({
    profile: 'otto', sid: notice.sid, id: q.id, type: 'approval', rpc: true, value: 'once', generation: q.generation, frame: q.frame, review: promptReview(q),
  } as never)
  await w.until(() => s.service.working() === 0)
  assert.deepEqual(answers, ['once'])
  assert.equal(a.cleared[0].eventId, notice.eventId)
  assert.deepEqual((await w.chat.waiting()).chats, [])
  // That chat is open now, so its window tells how it ended.
  assert.equal(a.notices.length, 1)
})

test('A schedule that ends is told once, by the words the person allowed', async (t) => {
  const s = setup(t)
  const a = alerts(s)
  await s.ask({ action: 'start', bot: otto })
  const w = await window(s)
  const run = await schedule(w)()
  const ended = async (count: number) => {
    await run()
    await w.until(() => s.model.runs.length === count && s.service.working() === 0)
    await new Promise((done) => setTimeout(done, 20))
    return a.notices.splice(0)
  }
  const [good, ...more] = await ended(1)
  assert.equal(more.length, 0)
  assert.deepEqual([good.category, good.detail, good.title], ['work', 'Hello from Otto', 'Otto'])
  assert.match(good.eventId!, /^job:/)
  a.state.preferences!.showBody = false
  assert.equal((await ended(2))[0].detail, 'A schedule finished')
  a.state.muted = Date.now() + 60_000
  assert.deepEqual(await ended(3), [])
  // A failure still tells, as every error does.
  s.model.state.reply = async () => ({ reason: 'failed', error: { code: 'provider', message: 'The model is gone.' } }) as DriverEnd
  assert.deepEqual((await ended(4)).map((n) => [n.category, n.detail]), [['errors', 'A schedule failed']])
  a.state.preferences!.disabledAlerts = ['errors']
  assert.deepEqual(await ended(5), [])
  // Nobody said yet whether alerts are wanted.
  a.state.preferences = undefined
  assert.deepEqual(await ended(6), [])
})

test('A schedule in the Bot’s own chat, or one a person stopped, is not told twice', async (t) => {
  const s = setup(t)
  const a = alerts(s)
  await s.ask({ action: 'start', bot: otto })
  const w = await window(s)
  a.state.watched = true
  await (await schedule(w, { sessionTarget: 'main', payload: { kind: 'systemEvent', text: 'Good morning' } })())()
  await w.until(() => s.model.runs.length === 1 && s.service.working() === 0)
  s.model.state.reply = (input) => new Promise((end) => input.signal.addEventListener('abort', () => end({ reason: 'stopped' }), { once: true }))
  await (await schedule(w)())()
  await w.until(() => s.model.runs[1])
  s.service.halt()
  await w.until(() => s.service.working() === 0)
  await new Promise((done) => setTimeout(done, 20))
  assert.deepEqual(a.notices, [])
})

test('A file its chat names opens from the Bot’s folder, and nothing else does', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  await s.ask({ action: 'createBot', bot: { ...otto, name: 'Wren' } })
  const folder = join(s.folders, 'otto')
  const put = (path: string, text = 'Made up') => (writeFileSync(path, text), path)
  const named = {
    report: put(join(folder, 'report.md'), '# Report'),
    program: put(join(folder, 'start.command'), 'echo hi'),
    outside: put(join(s.home, 'diary.md')),
    dots: folder + '/../../../diary.md',
    other: put(join(s.folders, 'wren', 'plan.md')),
    link: join(folder, 'link.md'),
    linked: join(folder, 'away', 'diary.md'),
    data: join(s.data, 'hq-host', 'host.db'),
    secret: put(join(folder, '.env')),
    gone: join(folder, 'gone.md'),
  }
  symlinkSync(named.outside, named.link)
  symlinkSync(s.home, join(folder, 'away'))
  put(join(folder, 'unsaid.md'))
  s.model.state.reply = async ({ emit }) => {
    emit({ type: 'text', delta: [...Object.values(named), folder].map((path) => `[file](${path})`).join('\n') })
    return { reason: 'done' }
  }
  const w = await window(s)
  await w.say('Write it')
  await w.ended()
  const shown: string[] = []
  const files = new Files(s.data, true)
  const swap: { now?: () => void } = {}
  const open = (path: string, action: 'preview' | 'reveal' = 'preview', profile = 'otto') => hqFile({ profile, sid: w.sid, path, action }, {
    bots: s.service, chat: w.chat, reveal: (path) => void shown.push(path),
    files: { inspectTile: async (...args) => {
      const preview = await files.inspectTile(...args)
      swap.now?.()
      return preview
    } },
  })
  const preview = await open(named.report)
  assert.deepEqual([preview?.name, preview?.data, preview?.path], ['report.md', '# Report', named.report])
  for (const key of ['outside', 'dots', 'other', 'link', 'linked', 'data', 'secret', 'gone'] as const)
    for (const action of ['preview', 'reveal'] as const) await assert.rejects(open(named[key], action), key)
  await assert.rejects(open(join(folder, 'unsaid.md')), /chat that names it/)
  await assert.rejects(open(named.report, 'preview', 'wren'))
  await assert.rejects(open(named.report, 'open' as never), /chat that names it/)
  assert.deepEqual(shown, [])
  // A program is only ever shown in its folder.
  await open(named.program, 'reveal')
  await open(folder, 'reveal')
  assert.deepEqual(shown, [named.program, folder])
  // Swapped for a link while HQ was reading.
  swap.now = () => (unlinkSync(named.report), symlinkSync(named.outside, named.report))
  await assert.rejects(open(named.report))
})

test('Notes and the text about the person are read and saved by a window', async (t) => {
  const s = setup(t)
  await assert.rejects(s.ask({ action: 'about' }), /first/)
  await s.ask({ action: 'start', bot: otto })
  const { notes } = await s.ask({ action: 'notes', profile: 'otto' })
  const seen = await window(s)
  const before = seen.events.length
  assert.equal((await s.ask({ action: 'saveNotes', profile: 'otto', revision: notes!.revision, text: '- Likes tea' })).notes?.text, '- Likes tea')
  await seen.until(() => seen.events.slice(before).find((event) => event.kind === 'refresh'))
  await assert.rejects(s.ask({ action: 'saveNotes', profile: 'otto', revision: notes!.revision, text: '' }), /changed while you were editing/)
  await assert.rejects(s.ask({ action: 'notes', profile: 'wren' }), /no longer available/)
  const about = (await s.ask({ action: 'about' })).notes!
  assert.deepEqual([about.text, about.limit], ['', 4000])
  await s.ask({ action: 'saveAbout', revision: about.revision, text: 'I live by the sea.' })
  s.flags.readOnly = true
  await assert.rejects(s.ask({ action: 'saveAbout', revision: about.revision, text: '' }), /read-only/)
  assert.equal((await s.ask({ action: 'about' })).notes?.text, 'I live by the sea.')
  assert.equal((await s.ask({ action: 'notes', profile: 'otto' })).notes?.text, '- Likes tea')
})

test('An encrypted move preserves real Bot data and requires an explicit reopen, with no inherited access', async t => {
  const from = setup(t), to = setup(t)
  await from.ask({ action: 'start', bot: { ...otto, access: 'folder' } })
  const live = await window(from)
  await live.say('Fixture chat for migration')
  await live.ended()
  const fixture = new DatabaseSync(join(from.data, 'hq-host', 'host.db'))
  const id = live.bot.id
  const owned = join(from.folders, id, 'weather.md')
  writeFileSync(owned, 'Rain')
  const taskFile = 'f'.repeat(32)
  mkdirSync(join(from.data, 'hq-host', 'task-files'), { recursive: true })
  writeFileSync(join(from.data, 'hq-host', 'task-files', taskFile + '.txt'), 'Mail')
  try {
    fixture.exec(`
      INSERT INTO projects VALUES('p1','Garden',1,1);
      UPDATE chats SET project='p1', hidden=1;
      INSERT OR REPLACE INTO documents VALUES('tasks',1,'{"sections":[]}',1),('pins',1,'{}',1),('apps.google.otto',2,'{"secret":"old grant"}',1);
      INSERT INTO hq_limits VALUES(0,1000,10000);
      INSERT INTO hq_prices VALUES('codex/writer',1,2,NULL);
      INSERT INTO app_bots VALUES('otto');
    `)
    fixture.prepare("INSERT INTO tile_files VALUES('t1',?,?,1,'')").run(id, owned)
    fixture.prepare("INSERT INTO tasks VALUES('task1',1,?,'','',?,1,1)").run(id, JSON.stringify({
      id: 'task1', kept: { phones: ['old phone'] }, made: [{ kind: 'file', id: taskFile, by: 'you', ref: 'note.txt' }],
    }))
    fixture.prepare("INSERT INTO task_files VALUES(?,'task1','note.txt','text/plain',4,'',1)").run(taskFile)
  } finally { fixture.close() }
  const file = join(from.root, 'move.hqbackup')
  const password = 'A fictional password'
  const save = { action: 'backupBots' as const, password }
  const restore = { action: 'restoreBots' as const, password }
  assert.deepEqual(await from.ask(save, async () => undefined), {})
  from.flags.readOnly = true
  await assert.rejects(from.ask(save), /read-only/)
  from.flags.readOnly = false
  const saved = await from.ask(save, async () => file)
  assert.equal(saved.backup?.bots, 1)
  assert.ok(saved.backup?.chats)
  await assert.rejects(from.ask(restore), /unused destination/)
  await to.ask({ action: 'status' })
  await assert.rejects(to.ask({ ...restore, password: 'wrong password' }, async () => file), /password/)
  assert.equal(to.accounts.hq, undefined)
  const restored = await to.ask(restore, async () => {
    await assert.rejects(to.ask({ action: 'start', bot: otto }), /transfer/)
    return file
  })
  assert.equal(restored.backup?.bots, 1)
  const copy = new DatabaseSync(join(to.data, 'hq-host', 'host.db'), { readOnly: true })
  try {
    assert.equal(copy.prepare('SELECT name FROM projects').get()?.name, 'Garden')
    assert.equal(copy.prepare('SELECT project FROM chats WHERE hidden=1').get()?.project, 'p1')
    assert.deepEqual(copy.prepare('SELECT name FROM documents ORDER BY name').all().map(r => r.name), ['pins', 'tasks'])
    assert.equal(copy.prepare('SELECT * FROM app_bots').get(), undefined)
    assert.equal(copy.prepare('SELECT path FROM tile_files').get()?.path, join(to.folders, id, 'weather.md'))
    assert.equal(copy.prepare('SELECT daily FROM hq_limits').get()?.daily, 1000)
    assert.equal(copy.prepare('SELECT output FROM hq_prices').get()?.output, 2)
    assert.doesNotMatch(String(copy.prepare('SELECT value FROM tasks').get()?.value), /old phone/)
    assert.equal(readFileSync(join(to.data, 'hq-host', 'task-files', taskFile + '.txt'), 'utf8'), 'Mail')
  } finally { copy.close() }
  assert.equal(to.service.running, false)
  assert.equal(to.accounts.hq, undefined)
  assert.equal((await to.ask({ action: 'status' })).status?.bots, 1)
  await to.ask({ action: 'start' })
  const bot = (await to.ask({ action: 'bot', profile: live.bot.id })).bot!
  assert.equal(bot.access, 'ask')
  assert.equal(bot.folder, join(to.folders, live.bot.id))
  assert.equal(to.model.runs.length, 0)
  assert.ok(!JSON.stringify([...from.logs, ...to.logs]).includes(password))
})

test('a window cannot silently opt even a Full access Bot into automatic approvals', async (t) => {
  const s = setup(t)
  const prompts: [string, boolean][] = []
  let allow = false
  const ask = (q: HQHostRequest) => s.service.request(q, async () => undefined, async (name, automatic) => {
    prompts.push([name, automatic])
    return allow
  })
  const draft = { ...otto, access: 'full', autoApprove: true } as const
  await assert.rejects(ask({ action: 'start', bot: draft }), /Full access wasn’t given/)
  assert.equal(s.accounts.hq, undefined)
  allow = true
  await ask({ action: 'start', bot: { ...otto, access: 'full' } })
  const change: HQHostRequest = { action: 'saveBot', profile: 'otto', revision: 1, change: { autoApprove: true } }
  allow = false
  await assert.rejects(ask(change), /Full access wasn’t given/)
  assert.ok(!(await ask({ action: 'bot', profile: 'otto' })).bot?.autoApprove)
  allow = true
  assert.equal((await ask(change)).bot?.autoApprove, true)
  assert.deepEqual(prompts, [['Otto', true], ['Otto', false], ['Otto', true], ['Otto', true]])
  assert.ok(!(await ask({ ...change, revision: 2, change: { autoApprove: false } })).bot?.autoApprove)
  assert.equal(prompts.length, 4)
  await assert.rejects(ask({ action: 'createBot', bot: { ...otto, autoApprove: true } }), /requires Full access/)
})

test('desktop Jobs uses the connected HQ account, guards workflow writes and cannot supply a reply or approval', async t => {
  const s = setup(t)
  await assert.rejects(s.ask({ action: 'workflows', operation: 'list' }), /first/)
  await s.ask({ action: 'start', bot: otto })
  const agentId = 'otto'
  const definition = {
    name: 'Garden notes', trigger: 'manual', delivery: 'chat', cron: '', channel: '', sender: '',
    steps: [{ botId: agentId, prompt: 'Describe spring', approval: true, contains: '' }],
  } as const
  const saved = await s.ask({ action: 'workflows', operation: 'change', params: {
    op: 'save', agentId, definition: { ...definition, steps: [...definition.steps] },
  } })
  const id = saved.workflows!.changed!.id
  await assert.rejects(s.ask({ action: 'workflows', operation: 'change', params: {
    op: 'save', agentId, definition: { ...definition, steps: [...definition.steps], trigger: 'slack' },
  } }), /local or API model/)
  const params = { op: 'run' as const, id, agentId, revision: 1 }
  s.flags.readOnly = true
  await assert.rejects(s.ask({ action: 'workflows', operation: 'change', params }), /read-only/i)
  assert.equal((await s.ask({ action: 'workflows', operation: 'list' })).workflows?.list?.items[0].locked, true)
  s.flags.readOnly = false
  await s.ask({ action: 'workflows', operation: 'change', params: { ...params, status: 'approved', route: {} } as typeof params })
  const detail = (await s.ask({ action: 'workflows', operation: 'get', params: { id, agentId } })).workflows!.detail!
  assert.equal(detail.run?.status, 'approval')
  assert.equal(detail.run?.route, undefined)
  assert.equal(s.model.runs.length, 0)
})

test('Bot Info check-ins survive reopening HQ without a new model request. A cancelled one stays gone', async (t) => {
  const s = setup(t)
  await s.ask({ action: 'start', bot: otto })
  const read = async () => (await s.ask({ action: 'assistance', profile: 'otto' })).assistance!
  const view = await read()
  assert.equal(view.checkIns, false)
  assert.equal(view.learning, 'off')
  await s.ask({ action: 'changeAssistance', profile: 'otto', field: 'checkIns', value: true, revision: view.revision })
  const w = await window(s)
  await w.say('I will water the beans in an hour')
  await w.ended()
  const before = await read()
  assert.equal(before.pending.length, 1)
  await s.service.close()
  const next = s.again()
  next.launch()
  assert.deepEqual(await read(), before)
  await s.ask({ action: 'changeAssistance', profile: 'otto', field: 'cancel', value: before.pending[0].id, revision: before.revision })
  await next.close()
  s.again().launch()
  assert.equal((await read()).pending.length, 0)
  assert.equal(s.model.runs.length, 1)
  assert.ok(!s.logs.join().includes('water the beans'))
})

test('a check-in uses reply preferences, leaving the banner to a following window or background watcher', (t) => {
  const a = alerts(setup(t))
  const event = { state: 'final', checkIn: true, sessionKey: 'agent:otto:main', runId: 'one', message: { timestamp: 10, content: [{ text: 'private note' }] } }
  a.state.followed = () => true
  a.host.receive('chat', event)
  a.state.followed = () => false
  a.state.watched = true
  a.host.receive('chat', event)
  assert.equal(a.notices.length, 0)
  a.host.receive('chat', { ...event, sessionKey: 'agent:otto:hq-beans' })
  assert.equal(a.notices.length, 1)
  assert.equal(a.notices[0].category, 'replies')
  assert.equal(a.notices[0].detail, 'New check-in')
  a.state.watched = false
  a.state.muted = Date.now() + 60_000
  a.host.receive('chat', event)
  assert.equal(a.notices.length, 1)
})
