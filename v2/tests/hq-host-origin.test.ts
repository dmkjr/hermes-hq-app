import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { BotFiles } from '../electron/hqHost/botFiles'
import { HQHost } from '../electron/hqHost/host'
import { taskTools } from '../electron/hqHost/taskTools'
import { HostTiles } from '../electron/hqHost/tiles'
import { HostError, type Driver, type DriverEnd, type Fields, type HostPhone, type HostTool, type RunInput } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'

// Where text came from goes along with it, and what a lost phone or an old screen may not do.

type Reply = Record<string, any>
const code = (expected: string) => (error: unknown) => error instanceof HostError && error.code === expected
const now = Date.parse('2028-06-07T12:00:00Z')

function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-origin-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const phones: Record<string, HostPhone> = { juno: { id: 'juno', name: 'Juno’s iPhone', full: false } }
  let script: (input: RunInput) => Promise<DriverEnd | void> = async () => {}
  const marks: Record<string, () => (boolean | undefined)[]> = {}
  const driver: Driver = {
    id: 'openai',
    status: async () => ({ id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'sample', name: 'Sample', context: 100_000 }],
    run: (input) => ({ done: script(input).then((end) => end ?? { reason: 'done' }), steer: async () => false }),
    close: async () => {},
  }
  const reader = (name: string): HostTool => ({ name, description: '', group: 'hq', inputSchema: {}, run: async () => ({ text: 'EXAMPLE' }) })
  const open = () => {
    const host: HQHost = new HQHost({
      dir: join(root, 'data'), folders: join(root, 'Bots'), version: '2', now: () => now, readOnly: () => false, phone: (id) => phones[id],
      tools: (context) => {
        marks[context.sid] = () => [context.web?.(), context.guard.apps?.()]
        return [reader('use_app_tool'), reader('fetch_page'), ...taskTools(context, { tasks: host.tasks, store: host.store, now: () => now, checkWritable: () => {} }), ...tiles.tools(context)]
      },
      drivers: { get: () => driver, list: async () => [], models: async () => [], close: async () => {} },
    })
    const files = new BotFiles({ store: host.store, home: root, dataDir: join(root, 'data'), platform: process.platform })
    const tiles = new HostTiles({ store: host.store, files, home: root, dataDir: join(root, 'data'), platform: process.platform, readOnly: () => false, emit: () => {} })
    host.tasks.use(files.forTasks)
    host.addMethods(tiles.methods)
    host.start()
    return host
  }
  const current = { host: open() }
  t.after(() => current.host.close())
  const bot = (name: string) => current.host.bots.create({ name, model: { provider: 'openai', model: 'sample' } })
  for (const name of ['Otto', 'Wren']) bot(name)
  const mac = (method: string, params: Fields = {}) => current.host.request(method, params, localPrincipal) as Promise<Reply>
  const ask = (method: string, params: Fields = {}) => current.host.request(method, params, { device: 'juno', scopes: new Set(), phone: phones.juno }) as Promise<Reply>
  let sent = 0
  const say = async <T>(sid: string, work: (tool: (name: string, input?: Fields) => Promise<string>, input: RunInput) => Promise<T>, from = mac) => {
    let out: T
    script = async (input) => {
      out = await work(async (name, value = {}) => (await input.tools.find((one) => one.name === name)!.run(value, { id: 'x', signal: input.signal, progress: () => {} })).text, input)
    }
    await from('chat.send', { sessionKey: sid, message: 'word ' + sent, idempotencyKey: 'k' + ++sent })
    while (current.host.busy()) await new Promise((next) => setTimeout(next, 5))
    return out!
  }
  const chat = (name: string, who = 'otto') => mac('sessions.create', { key: `agent:${who}:hq-${name}`, agentId: who }).then(() => `agent:${who}:hq-${name}`)
  return {
    mac, ask, say, chat, marks, bot, current,
    reopen: async () => {
      await current.host.close()
      current.host = open()
    },
  }
}

test('an app or a page marks the chat from the moment its tool runs, also when only a helper used it', async (t) => {
  const { say, chat, marks, reopen } = setup(t)
  const app = await chat('app'), page = await chat('page'), helper = await chat('helper')
  // No driver says that a tool began here, as for a helper of Claude Code.
  assert.deepEqual(await say(app, async (tool) => (await tool('use_app_tool'), marks[app]())), [true, true])
  assert.deepEqual(await say(page, async (tool) => (await tool('fetch_page'), marks[page]())), [true, false])
  assert.deepEqual(await say(helper, async (_tool, input) => (input.guard.saw?.('WebFetch'), marks[helper]())), [true, false])
  await reopen()
  for (const [sid, both] of [[app, [true, true]], [page, [true, false]], [helper, [true, false]]] as const) {
    await say(sid, async () => {})
    assert.deepEqual(marks[sid](), both, sid)
  }
})

test('text from an app keeps its mark in a task and in a tile', async (t) => {
  const { mac, say, chat, marks } = setup(t)
  const { task } = await mac('tasks.create', { fields: { title: 'Research', who: 'bot', bot: 'otto' } })
  const clean = await chat('clean')
  await say(clean, async (tool) => (await tool('tasks_update', { id: task.id, note: 'Nothing yet' }), await tool('tasks_list')))
  assert.deepEqual(marks[clean](), [false, false])

  const from = await chat('from')
  const line = await say(from, async (tool) => {
    await tool('use_app_tool')
    await tool('tasks_update', { id: task.id, made: [{ kind: 'note', ref: 'From the mailbox' }] })
    return tool('save_tile', { name: 'mail', content: '<!doctype html><title>Mail</title>From the mailbox' })
  })
  const tile = line.split('MEDIA:')[1]
  const [viaTask, viaTile, viaNames] = [await chat('task'), await chat('tile'), await chat('names')]
  assert.match(await say(viaTask, (tool) => tool('tasks_list', { id: task.id })), /From the mailbox/)
  assert.deepEqual(marks[viaTask](), [true, true])
  assert.match(await say(viaTile, (tool) => tool('read_tile', { tile })), /From the mailbox/)
  assert.deepEqual(marks[viaTile](), [true, true])
  await say(viaNames, (tool) => tool('read_tile'))
  assert.deepEqual(marks[viaNames](), [false, false])
  // Written anew in a clean chat, it is clean again.
  await say(clean, (tool) => tool('save_tile', { name: 'mail', tile, content: '<!doctype html><title>Mail</title>Mine' }))
  await say(viaNames, (tool) => tool('read_tile', { tile }))
  assert.deepEqual(marks[viaNames](), [false, false])
  // Where a page comes from is nothing for the person's list.
  assert.ok(!JSON.stringify(await mac('tasks.list')).includes('"origin"'))
})

test('a hidden chat with words in it is listed and found, unless a task leads to it', async (t) => {
  const { mac, ask, say } = setup(t)
  const listed = async () => ((await mac('sessions.list', { archived: 'all', limit: 1000 })).sessions as Reply[]).map((one) => one.key).filter((key) => /hq-/.test(key))
  const key = 'agent:otto:hq-quiet'
  await ask('sessions.create', { key, agentId: 'otto', hidden: true })
  assert.deepEqual(await listed(), [])
  await say(key, async () => {}, ask)
  assert.deepEqual(await listed(), [key])
  assert.equal((await mac('sessions.search', { query: 'word' })).results.length, 1)
  const { task } = await mac('tasks.create', { fields: { title: 'Plan', who: 'bot', bot: 'otto' } })
  await mac('tasks.update', { id: task.id, rev: task.rev, fields: { chat: { profile: 'otto', session_id: key } } })
  assert.deepEqual(await listed(), [])
  assert.equal((await mac('sessions.search', { query: 'word' })).results.length, 0)
})

test('opening a task’s chat on the Mac does not vouch for a phone’s words', async (t) => {
  const { mac, ask, say, current } = setup(t)
  let { task } = await ask('tasks.create', { fields: { title: 'From a phone', notes: 'EXAMPLE PHONE', who: 'bot', bot: 'wren' } })
  const key = 'agent:wren:hq-task'
  await mac('sessions.create', { key, agentId: 'wren', hidden: true })
  ;({ task } = await mac('tasks.update', { id: task.id, rev: task.rev, fields: { chat: { profile: 'wren', session_id: key } } }))
  current.host.bots.save('wren', current.host.bots.get('wren')!.revision, { access: 'full' })
  assert.doesNotMatch(await say('agent:wren:main', (tool) => tool('tasks_list', { id: task.id })), /EXAMPLE PHONE/)
})

test('a screen that never showed a list can’t delete it', async (t) => {
  const { mac, ask } = setup(t)
  const { sections: one } = await mac('tasks.sections.set', { sections: [{ id: '', name: 'Home' }] })
  await mac('tasks.sections.set', { sections: [...one, { id: '', name: 'Garden' }] })
  await assert.rejects(ask('tasks.sections.set', { sections: one, known: [one[0].id] }), code('CONFLICT'))
  await assert.rejects(ask('tasks.sections.set', { sections: one, known: 'all' }), code('INVALID_REQUEST'))
  const { sections } = await mac('tasks.list')
  assert.deepEqual(sections.map((list: Reply) => list.name), ['Home', 'Garden'])
  assert.equal((await ask('tasks.sections.set', { sections: one, known: sections.map((list: Reply) => list.id) })).sections.length, 1)
})

test('a Bot called You keeps its files, and what repeats ends with the calendar', async (t) => {
  const { mac, bot } = setup(t)
  assert.equal(bot('You').id, 'you-bot')
  const { task } = await mac('tasks.create', { fields: { title: 'Last', due: '9999-12-31', repeat: 'daily' } })
  const done = (await mac('tasks.update', { id: task.id, rev: task.rev, fields: { status: 'done' } })).task
  assert.deepEqual([done.status, done.due], ['done', '9999-12-31'])
})

test('a board nobody could read again is refused', async (t) => {
  const { mac, ask } = setup(t)
  const value = 'https://example.com/'
  const pin = { id: 'otto\u001f' + value, profile: 'otto', value, kind: 'link', label: 'Garden', sessionId: '', sessionTitle: '', pinnedAt: 5 }
  const save = (pins: unknown[], pages: unknown[] = [{ id: 'main', name: 'Main' }]) =>
    ask('hq.sync.save', { name: 'pins', expectedRevision: 0, value: { v: 1, at: 5, by: 'x', data: { pins, pages } } })
  const { label: _label, ...unnamed } = pin
  for (const bad of [unnamed, { ...pin, sessionId: 5 }, { ...pin, sessionTitle: null }, { ...pin, pinnedAt: 'today' }, { ...pin, title: 5 }, { ...pin, size: 'huge' }])
    await assert.rejects(save([bad]), code('INVALID_REQUEST'), JSON.stringify(bad))
  await assert.rejects(save([pin], [{ id: 'main', name: 'Main' }, { id: 'main', name: 'Again' }]), code('INVALID_REQUEST'))
  assert.equal((await mac('hq.sync.get', { name: 'pins' })).revision, 0)
  assert.equal((await save([pin])).revision, 1)
})
