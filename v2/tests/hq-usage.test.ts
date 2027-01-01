import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { readUsage, usageMethods } from '../electron/hqHost/usage'
import { HostError, type DriverEnd, type Fields, type RunInput } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import type { HQUsage } from '../src/shared/hqHost'
import { hqCan } from '../src/shared/hqCan'
import { fakeMac } from './support/fake-phone'

const code = (expected: string) => (error: unknown) => error instanceof HostError && error.code === expected
const copyKey = 'agent:otto:hq-00000000-0000-4000-8000-000000000001'
const [otto, wren] = ['agent:otto:main', 'agent:wren:main']

async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-usage-')))
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true })
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const host = mac.host()
  // Each reply reports what the next entry says.
  const counts: (Fields | undefined)[] = []
  mac.model.run = (input: RunInput) => {
    const usage = counts.shift()
    if (usage) input.emit({ type: 'usage', usage } as never)
    input.emit({ type: 'text', delta: 'Fine.' })
    return { done: Promise.resolve({ reason: 'done' } as DriverEnd) }
  }
  const ask = (method: string, params: Fields = {}) => host.request(method, params, localPrincipal) as Promise<any>
  let n = 0
  const say = async (sessionKey: string, usage?: Fields) => {
    counts.push(usage)
    await ask('chat.send', { sessionKey, message: 'Hello', idempotencyKey: 'u' + ++n })
    for (const end = Date.now() + 4000; host.busy() && Date.now() < end; ) await new Promise((next) => setTimeout(next, 2))
  }
  const usage = (days = 7, agentId?: string) => ask('hq.usage.get', { days, ...(agentId ? { agentId } : {}) }) as Promise<HQUsage>
  return { mac, host, ask, say, usage }
}

test('usage adds up what replies reported, and leaves out what nobody counted', async (t) => {
  const { ask, say, usage } = await setup(t)
  assert.deepEqual((await usage(3)).total, { input: 0, output: 0, messages: 0, chats: 0 })
  await say(otto, { input: 100, cached: 80, output: 20, reasoning: 5 })
  await say(otto, { input: 200, output: 30 })
  await say(otto)
  await say(wren, { input: 1000, output: 1 })
  await ask('models.list')
  const all = await usage(3)
  // What came from a cache is part of the input already.
  assert.deepEqual(all.total, { input: 1300, output: 51, messages: 3, chats: 2 })
  assert.equal(all.daily.length, 3)
  assert.deepEqual(all.daily.map((day) => day.messages), [0, 0, 3])
  const today = new Date()
  assert.equal(all.daily[2].day, [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-'))
  assert.deepEqual(all.models, [{ model: 'codex/writer', name: 'Writer', input: 1300, output: 51, messages: 3 }])
  assert.deepEqual(all.bots.map((bot) => [bot.agentId, bot.input]), [['wren', 1000], ['otto', 300]])
  const one = await usage(3, 'otto')
  assert.deepEqual([one.total, one.bots.length], [{ input: 300, output: 50, messages: 2, chats: 1 }, 1])

  for (const days of [0, 91, 1.5, '7', undefined, NaN]) await assert.rejects(ask('hq.usage.get', { days }), code('INVALID_REQUEST'), String(days))
  await assert.rejects(ask('hq.usage.get', { days: 7, agentId: 'nobody' }), code('NOT_FOUND'))
  await assert.rejects(ask('hq.usage.get', { days: 7, agentId: 7 }), code('NOT_FOUND'))
  assert.equal(hqCan({ methods: ['hq.usage.get'] }).usage, true)
})

test('a copied chat counts once, and a chat that is gone no longer counts', async (t) => {
  const { ask, say, usage } = await setup(t)
  const side = 'agent:otto:hq-side'
  await ask('sessions.create', { key: side, agentId: 'otto' })
  await say(side, { input: 10, output: 1 })
  await say(side, { input: 20, output: 2 })
  const { messages } = await ask('chat.history', { sessionKey: side })
  const copy = await ask('sessions.branch', { key: side, newKey: copyKey, targetId: messages.at(-1).__openclaw.id })
  assert.ok(copy)
  const history = await ask('chat.history', { sessionKey: copyKey })
  assert.ok(history.messages.length >= 2, 'the copy holds the replies')
  assert.deepEqual((await usage()).total, { input: 30, output: 3, messages: 2, chats: 1 })
  // What is said in the copy is new.
  await say(copyKey, { input: 5, output: 5 })
  assert.deepEqual((await usage()).total, { input: 35, output: 8, messages: 3, chats: 2 })
  await ask('sessions.delete', { key: side })
  assert.deepEqual((await usage()).total, { input: 5, output: 5, messages: 1, chats: 1 })
})

test('days follow the calendar of this Mac, and older replies fall out', async (t) => {
  const { host, say, usage } = await setup(t)
  await say(otto, { input: 7, output: 1 })
  const now = new Date()
  const at = (back: number, hour = 12) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hour).getTime()
  const read = (days: number, when: number) => readUsage({ store: host.store, now: () => when, modelName: () => undefined }, { days })
  const put = (id: string, when: number) => host.store.addMessage(otto, { id, role: 'assistant', at: when, run: 'r-' + id, text: 'x', usage: { input: 1, output: 0, by: 'openai/a/b' } } as never)
  put('first', at(6, 0))
  put('late', at(7, 23))
  const week = await usage(7)
  assert.deepEqual([week.daily[0].messages, week.total.messages], [1, 2])
  assert.equal((await usage(8)).total.messages, 3)
  assert.deepEqual(week.models.map((one) => [one.model, one.name]), [['codex/writer', 'Writer'].map((x, i) => (i ? week.models[0].name : x)), ['openai/a/b', 'a/b']])
  // 90 days cross at least one change of the clocks in most places, and still are 90 different days.
  for (const month of [2, 3, 9, 10, 11]) {
    const { daily } = read(90, new Date(2026, month, 5, 0, 30).getTime())
    assert.equal(new Set(daily.map((day) => day.day)).size, 90)
  }
})

test('reading 90 days of a full history is quick', async (t) => {
  const { host } = await setup(t)
  const { db } = host.store
  const add = db.prepare(`INSERT INTO messages(sid, seq, id, run, role, at, text, data) VALUES('${otto}', ?, ?, ?, 'assistant', ?, ?, ?)`)
  host.store.tx(() => {
    for (let i = 0; i < 40_000; i++) add.run(i + 1000, 'x' + i, 'r' + i, Date.now() - i * 1000, 'word '.repeat(100), JSON.stringify({ usage: { input: 1, output: 1, by: 'openai/a' } }))
  })
  host.store.saveChat(otto, { updated: Date.now() })
  const { run } = usageMethods({ store: host.store, now: Date.now, modelName: () => undefined })['hq.usage.get']
  const from = performance.now()
  assert.equal((run({ days: 90 }) as HQUsage).total.messages, 40_000)
  // About 80 ms on its own. Tests share this computer with others.
  assert.ok(performance.now() - from < 3000, String(performance.now() - from))
})
