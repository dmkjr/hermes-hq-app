import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { HQChat } from '../electron/hqHost/chat'
import { HQHost } from '../electron/hqHost/host'
import { HostError, type Driver, type Fields, type HostPhone, type Principal } from '../electron/hqHost/types'
import { hostWire, localPrincipal } from '../electron/hqHost/wire'
import { projectPage } from '../src/sessionPage'
import { hqProjectFolder, hqProjectID } from '../src/shared/hqHost'
import { projectFinder, savedProjects } from '../src/shared/sessionProjects'
import type { DesktopEvent } from '../src/shared/types'
import type { ProjectInfo, ProjectTreeNode } from '../vendor/hermes/gateway-contract.generated'

const main = 'agent:otto:main'
const side = 'agent:otto:hq-side'
type Reply = Record<string, any>
const refused = (code: string, message?: string) => (error: unknown) =>
  error instanceof HostError && error.code === code && (!message || error.message === message)
const gone = refused('NOT_FOUND', 'This project was deleted.')
const sideOnly = refused('INVALID_REQUEST', 'Only side chats can be in a project.')
const nameWords = refused('INVALID_REQUEST', 'Choose a project name, up to 120 characters.')
const unread = refused('INVALID_REQUEST', 'HQ couldn’t read this request. Update HQ on your phone and try again.')

function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-projects-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const told: string[] = []
  const fake: Driver = {
    id: 'openai',
    status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', context: 100_000 }],
    run(input) {
      told.push(JSON.stringify([input.instructions, input.message, input.history]))
      return { done: Promise.resolve({ reason: 'done' }), steer: async () => false }
    },
    close: async () => {},
  }
  const state = { now: 1000, readOnly: false }
  const host = new HQHost({
    dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2.1.0', tools: () => [], now: () => state.now, readOnly: () => state.readOnly,
    drivers: { get: () => fake, list: async () => [], models: async () => [{ provider: await fake.status(), models: await fake.models() }], close: async () => {} },
  })
  t.after(() => host.close())
  for (const name of ['Otto', 'Wren']) host.bots.create({ name, model: { provider: 'openai', model: 'sample' } })
  host.start()
  const events: [string, Reply][] = []
  host.listen((event, payload) => events.push([event, payload]))
  const phone: HostPhone = { id: 'phone-1', name: 'Juno’s iPhone', full: false }
  const principal: Principal = { device: phone.id, scopes: new Set(), phone }
  const mac = (method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<Reply>
  const ask = (method: string, params: Fields = {}) => host.request(method, params, principal) as Promise<Reply>
  const make = async (name: string) => (await mac('projects.create', { name })).project as Reply
  const row = async (key: string) => ((await mac('sessions.list', { archived: 'all' })).sessions as Reply[]).find((one) => one.key === key)
  const heard = () => events.splice(0).map(([event, p]) => (event === 'sessions.changed' ? [event, p.action, p.sessionKey, p.agentId] : [event, p]))
  return { root, told, host, state, mac, ask, make, row, heard }
}

test('projects are made, renamed and listed oldest first, for every device', async (t) => {
  const { state, mac, make, ask, heard } = setup(t)
  assert.deepEqual(await mac('projects.list'), { projects: [] })
  const garden = await make('  Garden\n plan ')
  assert.match(garden.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(garden, { id: garden.id, name: 'Garden  plan', createdAt: 1000, updatedAt: 1000, chatCount: 0 })
  state.now = 2000
  const trip = await make('Äpfel')
  assert.deepEqual(heard(), [['projects.changed', {}], ['projects.changed', {}]])
  for (const name of ['äpfel', 'A\u0308PFEL', 'GARDEN  PLAN'])
    await assert.rejects(mac('projects.create', { name }), refused('CONFLICT', 'You already have a project with this name.'), name)
  await assert.rejects(mac('projects.update', { id: garden.id, name: 'äpfel' }), refused('CONFLICT'))
  for (const name of ['', ' \n ', 'x'.repeat(121), 7, null, undefined, { a: 1 }]) await assert.rejects(mac('projects.create', { name }), nameWords)
  assert.deepEqual(heard(), [])
  // Its own name in other letters is no clash.
  const { project } = await mac('projects.update', { id: trip.id, name: 'ÄPFEL' })
  assert.deepEqual([project.name, project.createdAt, project.updatedAt], ['ÄPFEL', 2000, 2000])
  assert.deepEqual(heard(), [['projects.changed', {}]])
  assert.deepEqual((await ask('projects.list')).projects.map((one: Reply) => one.name), ['Garden  plan', 'ÄPFEL'])
  for (const id of ['x', '', undefined, 3]) {
    await assert.rejects(mac('projects.update', { id, name: 'New' }), gone)
    await assert.rejects(mac('projects.delete', { id }), gone)
  }
  assert.equal((await make('x'.repeat(120))).name.length, 120)
})

test('there is room for 200 projects', async (t) => {
  const { make, mac } = setup(t)
  for (let i = 0; i < 200; i++) await make('Project ' + i)
  await assert.rejects(mac('projects.create', { name: 'One more' }), refused('INVALID_REQUEST', 'HQ can keep 200 projects. Delete one you no longer need.'))
  const { projects } = await mac('projects.list')
  assert.deepEqual([projects.length, projects[0].name, projects[199].name], [200, 'Project 0', 'Project 199'])
})

test('a side chat goes into a project, stays there and comes out; main chats and scheduled runs never do', async (t) => {
  const { host, mac, make, row, heard, told } = setup(t)
  const garden = await make('Secret garden')
  assert.equal((await mac('sessions.create', { key: side, agentId: 'otto', projectId: garden.id })).projectId, garden.id)
  // The same key again is the same chat, wherever it was.
  assert.equal((await mac('sessions.create', { key: side, agentId: 'otto', projectId: null })).projectId, garden.id)
  heard()
  const before = (await mac('sessions.reset', { key: side })).entry
  assert.equal(before.projectId, garden.id, 'starting over keeps the project')
  await mac('sessions.patch', { key: side, archived: true })
  assert.equal((await mac('projects.list')).projects[0].chatCount, 0)
  await mac('sessions.patch', { key: side, archived: false })
  assert.equal((await mac('projects.list')).projects[0].chatCount, 1)

  heard()
  const { entry } = await mac('sessions.patch', { key: side, projectId: null })
  assert.ok(!('projectId' in entry))
  assert.deepEqual(heard(), [['sessions.changed', 'patch', side, 'otto']])
  await mac('sessions.patch', { key: side, projectId: garden.id })
  // Other changes leave it where it is.
  assert.equal((await mac('sessions.patch', { key: side, pinned: true })).entry.projectId, garden.id)

  const job = 'agent:otto:hq-run'
  host.store.addChat({ sid: job, bot: 'otto', kind: 'job' }, 1)
  for (const key of [main, job]) {
    await assert.rejects(mac('sessions.patch', { key, projectId: garden.id }), sideOnly)
    assert.ok(!('projectId' in (await mac('sessions.patch', { key, projectId: null })).entry))
  }
  host.store.removeChat(main)
  await assert.rejects(mac('sessions.create', { key: main, agentId: 'otto', projectId: garden.id }), sideOnly)
  assert.equal(host.store.getChat(main), undefined, 'a refused request leaves no chat')
  await assert.rejects(mac('sessions.create', { key: side + '2', agentId: 'otto', projectId: 'gone' }), gone)
  assert.equal(await row(side + '2'), undefined)
  await assert.rejects(mac('sessions.patch', { key: side, label: 'Kept out', projectId: 'gone' }), gone)
  assert.equal((await row(side))!.label, undefined, 'nothing of a refused change is saved')
  await assert.rejects(mac('sessions.patch', { key: side, projectId: 5 }), refused('INVALID_REQUEST'))

  await mac('chat.send', { sessionKey: side, message: 'Hello', idempotencyKey: 'one' })
  for (const end = Date.now() + 4000; !told.length && Date.now() < end; ) await new Promise((next) => setTimeout(next, 2))
  assert.equal(told.length, 1)
  assert.doesNotMatch(told[0], /Secret garden/)
})

test('deleting a project keeps its chats and deleting a Bot keeps the project', async (t) => {
  const { host, mac, make, row, heard } = setup(t)
  const garden = await make('Garden'), trip = await make('Trip')
  const wren = 'agent:wren:hq-a'
  for (const [key, agentId, projectId] of [[side, 'otto', garden.id], [wren, 'wren', garden.id], [side + '2', 'otto', trip.id]])
    await mac('sessions.create', { key, agentId, projectId })
  await mac('sessions.patch', { key: side, archived: true })
  const at = (await row(side))!.updatedAt
  heard()
  assert.deepEqual(await mac('projects.delete', { id: garden.id }), { ok: true })
  const said = heard()
  assert.deepEqual(said[0], ['projects.changed', {}])
  assert.deepEqual(said.slice(1).sort(), [['sessions.changed', 'patch', side, 'otto'], ['sessions.changed', 'patch', wren, 'wren']])
  assert.deepEqual([(await row(side))!.projectId, (await row(wren))!.projectId, (await row(side + '2'))!.projectId], [undefined, undefined, trip.id])
  assert.equal((await row(side))!.updatedAt, at)
  await assert.rejects(mac('projects.delete', { id: garden.id }), gone)

  await host.bots.remove('otto')
  assert.deepEqual((await mac('projects.list')).projects.map((one: Reply) => [one.name, one.chatCount]), [['Trip', 0]])
})

test('a phone keeps projects as a window does, and null takes a chat out', async (t) => {
  const { host, root, ask, mac, make, state, row } = setup(t)
  const { project } = await ask('projects.create', { name: 'Garden', path: '/Users/me/garden', id: 'mine' })
  assert.notEqual(project.id, 'mine')
  assert.equal((await ask('sessions.create', { key: side, agentId: 'otto', projectId: project.id })).projectId, project.id)
  assert.equal((await ask('sessions.patch', { key: side, projectId: null })).entry.projectId, undefined)
  assert.equal((await ask('sessions.patch', { key: side, projectId: project.id })).entry.projectId, project.id)
  for (const projectId of [7, '', '  ', false, [], {}]) {
    await assert.rejects(ask('sessions.patch', { key: side, projectId }), unread, JSON.stringify(projectId))
    await assert.rejects(ask('sessions.create', { key: side + '3', agentId: 'otto', projectId }), unread)
  }
  await assert.rejects(ask('projects.delete', { id: 7 }), unread)
  // Moving a chat tells a Bot nothing, so it needs no Full access. Beginning one with such a Bot still does.
  host.bots.save('otto', host.bots.get('otto')!.revision, { access: 'full' })
  assert.equal((await ask('sessions.patch', { key: side, projectId: null })).entry.projectId, undefined)
  await assert.rejects(ask('sessions.create', { key: side + '4', agentId: 'otto', projectId: project.id }), refused('FULL_ACCESS'))
  assert.equal((await ask('projects.update', { id: project.id, name: 'Yard', cwd: '/Users/me' })).project.name, 'Yard')
  for (const said of [await ask('projects.list'), await ask('sessions.list')]) assert.ok(!JSON.stringify(said).includes(root))

  state.readOnly = true
  await assert.rejects(ask('projects.create', { name: 'Late' }), refused('READ_ONLY'))
  await assert.rejects(mac('projects.delete', { id: project.id }), refused('READ_ONLY'))
  assert.equal((await ask('projects.list')).projects.length, 1)
  state.readOnly = false
  assert.deepEqual(await ask('projects.delete', { id: project.id }), { ok: true })
  assert.equal((await row(side))!.projectId, undefined)
  void make
})

test('the windows group chats by a made-up folder that never travels', async (t) => {
  const { host, mac, row } = setup(t)
  const events: DesktopEvent[] = []
  const calls: [string, Fields][] = []
  const chat = new HQChat((hooks) => {
    const wire = hostWire(host)(hooks)
    const request = wire.request.bind(wire)
    wire.request = (method, params, ...rest) => (calls.push([method, params ?? {}]), request(method, params, ...rest))
    return wire
  }, (event) => events.push(event))
  await chat.roster({})
  assert.equal(chat.hasProjects, true)
  assert.equal(chat.catalogs?.projects, false, 'OpenClaw’s own page of projects stays off')

  const garden = await chat.createProject({ profile: 'otto', name: 'Garden' })
  const folder = hqProjectFolder(garden.id)
  assert.deepEqual([garden.primary_path, garden.folders?.[0].path, garden.created_at, hqProjectID(folder)], [folder, folder, 1, garden.id])
  assert.equal(hqProjectID('/Users/me/garden'), undefined)
  assert.deepEqual(events.filter((e) => e.kind === 'refresh' && e.projects).map((e) => (e as { profile: string }).profile).sort(), ['otto', 'wren'])

  // A new chat, before and with its first message.
  const project = { id: garden.id, name: 'Garden', key: folder }
  const draft = await chat.startChat({ profile: 'otto', id: 'draft-0001', fresh: true, project })
  const sent = await chat.send({ profile: 'wren', id: 'first-0001', text: 'Peas', files: [], fresh: true, project })
  for (const sid of [draft.sid, sent.sid]) assert.equal((await row(sid))!.projectId, garden.id)
  // The project was for the new chat only. A later message leaves the chat where it is by then.
  await chat.moveProjectChat({ profile: 'otto', sid: draft.sid, project: '' })
  await chat.send({ profile: 'otto', sid: draft.sid, id: 'next-0001', text: 'Beans', files: [], project })
  assert.equal((await row(draft.sid))!.projectId, undefined)
  await chat.moveProjectChat({ profile: 'otto', sid: draft.sid, project: garden.id })
  await assert.rejects(chat.send({ profile: 'otto', id: 'lost-0001', text: 'Hi', files: [], project }), /isn’t available for this chat/)
  await assert.rejects(chat.startChat({ profile: 'otto', id: 'draft-0002', project }), /isn’t available/)
  await assert.rejects(chat.startChat({ profile: 'otto', id: 'draft-0002', fresh: true, project: { ...project, folder: true } }), /isn’t available/)
  await assert.rejects(chat.startChat({ profile: 'otto', id: 'draft-0002', fresh: true, project: { id: 'gone', name: 'Old' } }), /This project was deleted/)

  // The grouping the lists use for Hermes works as it is, with one project for all Bots.
  const lists = new Map<string, ProjectInfo[]>()
  for (const id of ['otto', 'wren']) lists.set(id, ((await chat.rpc(id, 'projects.list', { refresh: true })) as unknown as { projects: ProjectInfo[] }).projects)
  const saved = savedProjects(['otto', 'wren'], lists)
  assert.deepEqual(saved.map((one) => [one.name, one.suffix, one.holders.length]), [['Garden', undefined, 2]])
  const find = projectFinder(saved)
  const { sessions } = await chat.sessions({ profile: 'otto' })
  assert.deepEqual(sessions.map((one) => [one.id, find('otto', one)]).sort(), [[draft.sid, folder], [main, 'home']].sort())

  const tree = (await chat.rpc('otto', 'projects.tree', { preview_limit: 1 })) as unknown as { projects: ProjectTreeNode[]; scoped_session_ids: string[] }
  assert.deepEqual(tree.projects.map((node) => [node.id, node.label, node.sessionIds]), [[garden.id, 'Garden', [draft.sid]]])
  assert.deepEqual(tree.scoped_session_ids, [draft.sid])

  // The project's own page, more than one page long.
  for (let i = 0; i < 4; i++) await mac('sessions.create', { key: side + i, agentId: 'otto', projectId: garden.id })
  const before = globalThis.window
  globalThis.window = { hq: { rpc: (...args: Parameters<HQChat['rpc']>) => chat.rpc(...args) } } as never
  try {
    const page = await projectPage('otto', garden.id, 5)
    assert.deepEqual([page.chats.length, page.more], [5, false])
    assert.deepEqual([(await projectPage('otto', garden.id, 2)).chats.length, (await projectPage('otto', garden.id, 2)).more], [2, true])
    await assert.rejects(projectPage('otto', 'gone', 5), /This project was deleted/)
  } finally {
    globalThis.window = before
  }

  assert.equal(((await chat.rpc('wren', 'projects.update', { id: garden.id, name: 'Yard' })) as unknown as { project: ProjectInfo }).project.name, 'Yard')
  // Windows ask once for each Bot.
  for (const id of ['otto', 'wren']) assert.deepEqual(await chat.rpc(id, 'projects.delete', { id: garden.id }), { projects: [], active_id: null })
  assert.equal((await chat.sessions({ profile: 'otto' })).sessions.some((one) => one.cwd), false)
  await assert.rejects(chat.rpc('otto', 'projects.add_folder' as never, { id: garden.id, path: '/Users/me' }), /isn’t available for these Bots/)
  assert.ok(!JSON.stringify(calls).includes('/hq-projects'), 'the made-up folder never leaves the window')
})
