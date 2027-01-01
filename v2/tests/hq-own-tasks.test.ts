import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { BotFiles } from '../electron/hqHost/botFiles'
import { HQHost } from '../electron/hqHost/host'
import { HostError, type Fields } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import { hqTasks } from '../electron/hqTasks'
import { hqOperations } from '../electron/openClawAccount'
import { taskChats } from '../electron/taskChat'
import { taskDocuments } from '../electron/taskDocuments'
import { taskOutbox } from '../electron/taskOutbox'
import { canOpenWork } from '../src/shared/availability'
import { hqCan } from '../src/shared/hqCan'
import { railAvailable } from '../src/shared/rail'
import type { HostInfo } from '../src/shared/types'

// The Tasks page's own operations, against the real list of HQ's Bots.
function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-own-tasks-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const driver = { id: 'openai', status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }), models: async () => [], run: () => ({ done: Promise.resolve({ reason: 'done' }), steer: async () => false }), close: async () => {} } as never
  const host = new HQHost({ dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2.1.0', tools: () => [], drivers: { get: () => driver, list: async () => [], models: async () => [], close: async () => {} } })
  t.after(() => host.close())
  host.tasks.use(new BotFiles({ store: host.store, home: root, dataDir: join(root, 'data'), platform: process.platform }).forTasks)
  for (const name of ['Otto', 'Wren']) host.bots.create({ name, model: { provider: 'openai', model: 'sample' } })
  const state = { online: true, available: undefined as boolean | undefined, owner: 'mac' }
  const calls: string[] = []
  const request = async (method: string, params: Fields = {}) => {
    calls.push(method)
    if (!state.online) throw Error('This chat changed.')
    return (await host.request(method, params, localPrincipal)) as Fields
  }
  const chat = {
    hasProfile: (id: string) => !!host.bots.get(id),
    tasks: request,
    startTaskChat: async (profile: string, id: string, title: string) => {
      const sid = 'agent:' + profile + ':hq-' + id
      await request('sessions.create', { key: sid, agentId: profile, label: title, hidden: true })
      return { sid, messages: 0 }
    },
  }
  const owner = (profile: string) => (profile === 'default' || chat.hasProfile(profile) ? state.owner + profile : undefined)
  const remote = hqTasks(chat, owner, (available) => (state.available = available))
  const ops = { ...remote.ops, ...taskOutbox(remote.ops, () => owner('default'), () => true) }
  return { root, host, state, calls, remote, ops, owner }
}

test('the Tasks page adds, gives away, changes and removes a task of HQ’s own Bots', async (t) => {
  const { ops, state, calls } = setup(t)
  const profile = 'otto'
  await ops.tasks({ profile })
  assert.equal(state.available, true)
  const section = await ops.taskListCreate({ profile, rev: (await ops.tasks({ profile })).rev, name: 'Garden' })
  const made = await ops.taskCreate({ profile, timezone: 'America/Chicago', fields: { title: 'Water the beans', section: section.id, due: '2028-06-07T09:00:00-05:00', repeat: 'weekly' } })
  const given = await ops.taskUpdate({ profile, id: made.id, rev: made.rev, fields: { who: 'together', bot: 'wren', steps: [{ id: 'a', title: 'Fill the can', who: 'me', done: false }] } })
  assert.deepEqual([given.who, given.bot, given.section], ['together', 'wren', section.id])
  await assert.rejects(ops.taskUpdate({ profile, id: made.id, rev: made.rev, fields: { title: 'Old' }, exactRevision: true }), /changed in HQ/)
  // A step on its own, the way the page does it.
  let list = await ops.taskChange({ profile, change: { kind: 'promote', task: { id: given.id, rev: given.rev }, step: 'a' } })
  assert.deepEqual(list.tasks.map((task) => [task.title, task.steps?.length]).sort(), [['Fill the can', 0], ['Water the beans', 0]])
  const water = list.tasks.find((task) => task.id === made.id)!
  const rolled = await ops.taskUpdate({ profile, id: water.id, rev: water.rev, fields: { status: 'done' } })
  assert.equal(rolled.status, 'open')
  assert.notEqual(rolled.due, water.due)
  list = await ops.taskChange({ profile, change: { kind: 'batch', items: list.tasks.filter((task) => task.id !== rolled.id).map(({ id, rev }) => ({ id, rev, fields: { priority: 1 } })) } })
  assert.equal(list.tasks.some((task) => task.priority === 1), true)
  list = await ops.taskChange({ profile, change: { kind: 'section', rev: list.rev, section: { ...list.sections![0], name: 'Yard', bot: 'otto', adds: 'ask' } } })
  assert.deepEqual([list.sections![0].name, list.sections![0].bot], ['Yard', 'otto'])
  assert.deepEqual((await ops.taskReminders({ profile, previews: true })).map((one) => one.title), ['Water the beans'])
  list = await ops.taskChange({ profile, change: { kind: 'delete', items: list.tasks.map(({ id, rev }) => ({ id, rev })) } })
  assert.equal(list.tasks.length, 0)
  assert.ok(calls.every((name) => name.startsWith('tasks.')))
  await assert.rejects(ops.taskCreate({ profile, fields: { title: 'x', who: 'bot', bot: 'juno' } }), /existing Bot/)
})

test('turned off, the list says so and can be turned on again from here', async (t) => {
  const { ops, state } = setup(t)
  const profile = 'otto'
  await ops.taskCreate({ profile, fields: { title: 'Stay' } })
  const before = (await ops.tasks({ profile })).settings!
  const off = await ops.taskChange({ profile, change: { kind: 'preferences', before, fields: { enabled: false } } })
  assert.deepEqual([off.enabled, off.settings!.enabled, off.tasks.length, state.available], [false, false, 0, true])
  const on = await ops.taskChange({ profile, change: { kind: 'preferences', before: off.settings!, fields: { enabled: true } } })
  assert.deepEqual([on.enabled !== false, on.settings!.enabled, on.tasks.length], [true, true, 1])
})

test('a task opens one chat with its Bot, also a task of the person alone', async (t) => {
  const { host, remote, ops, owner, state } = setup(t)
  const profile = 'otto'
  const open = taskChats({ owner, helper: (bot) => bot, list: ops.tasks, create: remote.createChat, link: remote.chatLink })
  const task = await ops.taskCreate({ profile, fields: { title: 'Find a hotel', who: 'bot', bot: 'wren' } })
  const linked = await open({ profile, id: task.id, rev: task.rev, bot: 'wren' })
  assert.equal(linked.chat!.profile, 'wren')
  assert.equal(host.store.getChat(linked.chat!.session_id)!.hidden, true)
  assert.equal((await open({ profile, id: task.id, rev: linked.rev, bot: 'wren' })).chat!.session_id, linked.chat!.session_id)
  const mine = await ops.taskCreate({ profile, fields: { title: 'Call Ivy' } })
  assert.equal((await open({ profile, id: mine.id, rev: mine.rev, bot: 'otto' })).chat!.profile, 'otto')
  const other = await ops.taskCreate({ profile, fields: { title: 'Later', who: 'bot', bot: 'wren' } })
  await assert.rejects(open({ profile, id: other.id, rev: other.rev, bot: 'otto' }), /changed/)
  state.online = false
  assert.equal((await ops.tasks({ profile })).offline, true)
  await assert.rejects(ops.taskCreate({ profile, fields: { title: 'x' } }), /not ready yet/)
})

test('a file on a task opens under its own name, and only the one this task has', async (t) => {
  const { root, host, remote, ops, owner } = setup(t)
  const profile = 'otto'
  const task = await ops.taskCreate({ profile, fields: { title: 'Read' } })
  const picked = join(root, 'notes.txt')
  writeFileSync(picked, 'Peas in March')
  const seen: string[] = []
  const documents = taskDocuments({
    available: () => true, scope: () => owner('default'), store: remote.documentStore, pick: async () => picked,
    remotePreview: (q) => remote.preview(q, (id, item) => host.tasks.file(id, item), async (path, folder) => {
      assert.ok(path.startsWith(folder) && path.endsWith('.txt'))
      seen.push(path)
      return { name: 'raw', type: 'text', size: 3 }
    }),
    files: {} as never,
  })
  const { list } = await documents({ profile, id: task.id, rev: task.rev, action: 'file' })
  const now = list!.tasks[0]
  assert.equal((await documents({ profile, id: now.id, rev: now.rev, action: 'preview', item: now.made![0].id })).preview!.name, 'notes.txt')
  await assert.rejects(documents({ profile, id: now.id, rev: now.rev, action: 'preview', item: 'other' }), (error) => error instanceof HostError || error instanceof Error)
  assert.equal(seen.length, 1)
  const after = await documents({ profile, id: now.id, rev: now.rev, action: 'detach', item: now.made![0].id })
  assert.equal(after.list!.tasks[0].made!.length, 0)
})

test('Tasks is offered for these Bots, and only what works there', () => {
  const host = (methods: string[], more: Partial<HostInfo> = {}) => ({ harness: 'hq', engine: 'openclaw', gatewayName: 'HQ', hqCan: hqCan({ methods }), ...more }) as HostInfo
  assert.equal(canOpenWork(host(['tasks.list']), 'tasks'), true)
  assert.equal(railAvailable('tasks', host(['tasks.list'])), true)
  assert.equal(canOpenWork(host([]), 'tasks'), false)
  assert.equal(canOpenWork(host(['tasks.list'], { remoteTasks: false }), 'tasks'), false)
  for (const name of ['tasks', 'taskCreate', 'taskUpdate', 'taskChange', 'taskChat', 'taskDocument', 'taskReminders'] as const) assert.ok(hqOperations.has(name), name)
  for (const name of ['taskIdeas', 'taskIdeasLook', 'taskIdeaRestore', 'goalChat', 'macTasks', 'tasksWidget'] as const) assert.ok(!hqOperations.has(name), name)
})
