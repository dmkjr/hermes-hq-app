import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createModelDriver } from '../electron/hqHost/drivers/model'
import { chatAdapter } from '../electron/hqHost/drivers/openai'
import { Spending } from '../electron/hqHost/spending'
import { HostStore } from '../electron/hqHost/store'
import type { RunInput } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import type { HQSpendingChange } from '../src/shared/hqSpending'
import type { HQUsage } from '../src/shared/hqHost'
import { allowsRead } from '../src/shared/readOnly'
import { fakeMac } from './support/fake-phone'

const model = 'openai/garden'
const signal = new AbortController().signal
const price = { input: 10, output: 20, cached: 2 }
const rates = { kind: 'price', model, price } as const
const caps = (agentId: string, daily: number | null, monthly: number | null = null): HQSpendingChange => ({ kind: 'limits', agentId, daily, monthly })
const usage = { input: 1_000, output: 200, cached: 500, reasoning: 200 } // exactly one cent

function root(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hq-spend-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function setup(t: TestContext, before?: (store: HostStore, at: number) => void) {
  const dir = root(t)
  const clock = { at: new Date(2026, 11, 30, 23, 58).getTime() }
  let store = new HostStore(dir)
  t.after(() => store.close())
  for (const id of ['otto', 'wren']) store.addBot({
    id, name: id, instructions: '', access: 'ask', folder: join(dir, id), model: { provider: 'openai', model: 'garden' },
  }, clock.at)
  before?.(store, clock.at)
  let ledger = new Spending(store, () => clock.at)
  const report = (bot = '') => ledger.report(bot, 0)
  const save = (change: HQSpendingChange) => ledger.save(report().revision, change)
  const begin = (bot = 'otto', which = model, stop = signal) => ledger.begin(bot, which, stop)
  return {
    clock, get ledger() { return ledger }, get store() { return store }, report, save, begin,
    reopen() {
      store.close()
      store = new HostStore(dir)
      ledger = new Spending(store, () => clock.at)
    },
  }
}

test('a ledger survives deleting every chat and rebooting, imports saved counts only once and ignores copied replies', async (t) => {
  const sid = 'agent:otto:main'
  const f = setup(t, (store, at) => {
    store.addChat({ sid, bot: 'otto', kind: 'main' }, at)
    for (const run of ['one', 'hqb-copied']) store.addMessage(sid, {
      id: run, at, role: 'assistant', run, text: 'Private reply', usage: { ...usage, by: model },
    })
  })
  assert.equal(f.report().unknown, 1)
  f.save(rates)
  assert.equal(f.report().estimated, .01)
  f.store.removeChat(sid)
  const finish = await f.begin()
  finish({ ...usage, cost: .02 })
  finish({ ...usage, cost: .02 })
  f.save({ ...rates, price: { input: 2, output: 4 } })
  f.reopen()
  const { reported, estimated, input, output, priced, unknown } = f.report()
  assert.deepEqual({ reported, estimated, input, output, priced, unknown }, { reported: .02, estimated: .01, input: 2000, output: 400, priced: 2, unknown: 0 })
  assert.doesNotMatch(JSON.stringify(f.store.db.prepare('SELECT * FROM hq_spend').all()), /Private|otto|agent:/)
})

test('one Bot hitting its daily limit does not block another. The shared monthly limit applies to both across midnight', async (t) => {
  const f = setup(t)
  f.save(caps('otto', .01))
  f.save(caps('', null, .03))
  await assert.rejects(f.begin(), /prices/)
  f.save(rates)
  ;(await f.begin())(usage)
  await assert.rejects(f.begin(), /daily spending limit/)
  ;(await f.begin('wren'))(usage)
  assert.equal(f.report('wren').shared?.today, .02)
  f.clock.at = new Date(2026, 11, 31, 0, 1).getTime()
  ;(await f.begin())(usage)
  assert.equal(f.report('otto').scope.month, .02)
  await assert.rejects(f.begin('wren'), /shared monthly/)
  f.clock.at = new Date(2027, 0, 1, 0, 1).getTime()
  assert.equal(f.report().scope.month, 0)
  ;(await f.begin())(usage)
})

test('concurrent requests recheck shared funds, cancelled waits make no charge and interrupted requests require review', async (t) => {
  const f = setup(t)
  f.save(rates)
  f.save(caps('', .01))
  const finish = await f.begin()
  const second = f.begin('wren')
  const stop = new AbortController()
  const third = f.begin('otto', model, stop.signal)
  stop.abort()
  await assert.rejects(third, /abort/i)
  finish(usage)
  await assert.rejects(second, /shared daily/)
  f.save(caps('', 1))
  await f.begin() // a crash before the bill arrives
  f.reopen()
  await assert.rejects(f.begin('wren'), /report usage/)
  const through = f.report().scope.review!
  assert.ok(through)
  assert.throws(() => f.save({ kind: 'review', agentId: '', through: through + 1 }), /changed/)
  f.save({ kind: 'review', agentId: '', through })
  ;(await f.begin())('rejected')
  assert.equal(f.report().unknown, 1)
  ;(await f.begin())()
  assert.equal(f.report().unknown, 2)
  await assert.rejects(f.begin(), /report usage/)
})

test('a stopped app releases its place immediately and a late answer cannot overwrite the partial charge', async (t) => {
  const f = setup(t)
  f.save(rates)
  f.save(caps('', 1))
  const stop = new AbortController()
  const partial = await f.begin('otto', model, stop.signal)
  partial(usage, true)
  assert.equal(f.report().scope.review, undefined)
  const next = f.begin('wren')
  stop.abort()
  await assert.rejects(next, /report usage/)
  partial({ ...usage, cost: 99 })
  assert.equal(f.report().scope.today, .01)
  f.reopen()
  assert.equal(f.report().scope.today, .01)
  assert.ok(f.report().scope.review)
})

test('deleting a Bot does not remove its shared spending or hand its limits to a new Bot of the same name', async (t) => {
  const f = setup(t)
  f.save(rates)
  f.save(caps('otto', .01))
  ;(await f.begin())(usage)
  f.store.removeBot('otto')
  f.store.addBot({ id: 'otto', name: 'Otto', instructions: '', access: 'ask', folder: '/Users/me/Otto' }, f.clock.at)
  assert.equal(f.report().scope.today, .01)
  assert.equal(f.report('otto').scope.today, 0)
  assert.equal(f.report('otto').scope.daily, null)
})

test('restoring only living Bots never reuses a deleted Bot’s spending number', async (t) => {
  const f = setup(t)
  f.save(rates)
  f.save(caps('wren', .01))
  ;(await f.begin('wren'))(usage)
  f.store.removeBot('wren')
  // Importing just the surviving Bot rows reconstructs the sequence from the highest surviving number.
  f.store.db.exec("UPDATE sqlite_sequence SET seq=(SELECT MAX(ord) FROM bots) WHERE name='bots'")
  f.reopen()
  f.store.addBot({ id: 'newt', name: 'Newt', instructions: '', access: 'ask', folder: '/Users/me/Newt' }, f.clock.at)
  assert.equal(f.report().scope.today, .01)
  assert.equal(f.report('newt').scope.daily, null)
  assert.equal(f.report('newt').scope.today, 0)
})

test('stale, malformed and read-only spending changes fail. Jobs count cumulative app usage once and stop at the limit', async (t) => {
  const mac = await fakeMac(root(t), { confirm: async () => true, confirmFull: async () => true })
  t.after(() => mac.service.close())
  const report = async () => (await mac.host().request('hq.usage.get', { days: 7 }, localPrincipal) as HQUsage).spending!
  const save = (revision: number, change: HQSpendingChange) => mac.ask({ action: 'saveSpending', revision, change })
  const first = (await report()).revision
  assert.equal(allowsRead('hqHost', { action: 'saveSpending' }), false)
  mac.flags.readOnly = true
  await assert.rejects(save(first, rates), /read-only/i)
  mac.flags.readOnly = false
  for (const n of [NaN, -1, Infinity, 0.001]) await assert.rejects(save(first, caps('', n)), /Check/)
  await assert.rejects(save(first, { ...rates, price: { input: -1, output: 10 } }), /Check/)
  await save(first, { ...rates, model: 'codex/writer' })
  await assert.rejects(save(first, caps('', 5)), /changed/)
  await save((await report()).revision, caps('otto', .01))
  let calls = 0
  mac.model.run = (input: RunInput) => {
    calls++
    input.emit({ type: 'usage', usage: { input: 10, output: 1 } })
    input.emit({ type: 'usage', usage })
    input.emit({ type: 'text', delta: 'Done.' })
    return { done: Promise.resolve({ reason: 'done' }) }
  }
  const job = (run: string) => mac.host().runner.run({ bot: 'otto', job: 'garden', run, title: 'Garden', text: 'Check plants', main: false })
  assert.ok((await job('first')).ok)
  assert.equal((await report()).estimated, .01)
  await mac.again()
  assert.match((await job('second')).error!, /daily spending limit/)
  assert.equal(calls, 1)
})

test('API spending is checked at every step, even after a tool, before any second charge', async (t) => {
  const f = setup(t)
  f.save(rates)
  f.save(caps('', .01))
  let calls = 0
  const driver = createModelDriver({
    id: 'openai', name: 'Example', kind: 'key', address: 'https://example.com', key: () => 'fictional',
    status: async () => ({ id: 'openai', name: 'Example', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'garden', name: 'Garden' }],
    adapter: chatAdapter(),
    fetch: async () => {
      calls++
      return Response.json({
        choices: [{ message: { role: 'assistant', tool_calls: [{ id: 'one', type: 'function', function: { name: 'read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 500 } },
      })
    },
  })
  const run = await f.ledger.run(driver, {
    run: 'one', bot: 'otto', model: 'garden', sid: 'chat', instructions: '', history: [], message: { text: 'Hello', files: [] },
    folder: '/Users/me', signal, emit: () => {}, guard: { access: 'ask', approve: async () => 'deny', question: async () => undefined },
    tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' }, group: 'hq', run: async () => ({ text: 'OK' }) }],
  })
  const end = await run.done
  assert.equal(end.reason, 'failed')
  assert.match(end.error.message, /shared daily/)
  assert.equal(calls, 1)
  assert.equal(f.report().priced, 1)
  assert.equal(f.report().estimated, .01)
})
