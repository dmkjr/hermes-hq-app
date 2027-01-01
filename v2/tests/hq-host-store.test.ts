import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { HostStore, storeVersion } from '../electron/hqHost/store'
import { botInstructions, fitRows, handoffText, memoryLimit, summaryRequest, tokensIn } from '../electron/hqHost/prompt'
import { HostError, type HostMessage } from '../electron/hqHost/types'

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'hq-host')
}
const bot = { id: 'otto', name: 'Otto', instructions: '', access: 'ask' as const, folder: '/Users/me/HQ/otto', model: { provider: 'openai' as const, model: 'sample' } }
function seeded(t: TestContext) {
  const store = new HostStore(folder(t))
  t.after(() => store.close())
  store.addBot(bot, 1)
  store.addChat({ sid: 'agent:otto:main', bot: 'otto', kind: 'main' }, 1)
  return store
}
const say = (store: HostStore, text: string, more: Partial<HostMessage> = {}) =>
  store.addMessage('agent:otto:main', { id: text, role: 'user', at: 1, run: 'r', text, ...more })

test('the file is private, reopens with its data and refuses a newer version untouched', (t) => {
  const dir = folder(t)
  const store = new HostStore(dir)
  store.addBot(bot, 1)
  if (process.platform !== 'win32') {
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(store.path).mode & 0o777, 0o600)
  }
  assert.equal(store.db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal')
  store.close()
  store.close()

  const again = new HostStore(dir)
  assert.equal(again.getBot('otto')?.name, 'Otto')
  again.close()

  const db = new DatabaseSync(store.path)
  db.exec(`PRAGMA journal_mode=DELETE; PRAGMA user_version=${storeVersion + 1}`)
  db.close()
  const before = readFileSync(store.path)
  assert.throws(() => new HostStore(dir), (error) => error instanceof HostError && error.code === 'NEWER_DATA')
  assert.deepEqual(readFileSync(store.path), before)
})

test('a file that is not a database is refused and left alone', (t) => {
  const dir = folder(t)
  new HostStore(dir).close()
  const path = join(dir, 'host.db')
  for (const extra of ['', '-wal', '-shm']) rmSync(path + extra, { force: true })
  writeFileSync(path, 'x'.repeat(200))
  assert.throws(() => new HostStore(dir), (error) => error instanceof HostError && error.code === 'DAMAGED_DATA')
  assert.equal(readFileSync(path, 'utf8'), 'x'.repeat(200))
})

test('a Bot is saved only over the revision that was read', (t) => {
  const store = seeded(t)
  assert.equal(store.saveBot('otto', 1, { name: 'Otto Two' }, 5), true)
  assert.equal(store.saveBot('otto', 1, { name: 'Lost' }, 6), false)
  assert.equal(store.getBot('otto')?.name, 'Otto Two')
  assert.equal(store.getBot('otto')?.revision, 2)
})

test('rows page back from the newest, never reuse a number and leave out a reply being written', (t) => {
  const store = seeded(t)
  for (const text of ['a', 'b', 'c', 'd']) say(store, text)
  say(store, 'e', { role: 'assistant', run: 'now' })
  const words = (page: { rows: HostMessage[] }) => page.rows.map((row) => row.text).join('')
  assert.equal(words(store.page('agent:otto:main', 2, 0)), 'de')
  assert.equal(words(store.page('agent:otto:main', 2, 2)), 'bc')
  assert.deepEqual(store.page('agent:otto:main', 2, 0, 'now').total, 4)
  assert.equal(words(store.page('agent:otto:main', 2, 0, 'now')), 'cd')
  const before = store.getChat('agent:otto:main')!
  const after = store.resetChat('agent:otto:main', 9)
  assert.notEqual(after.sessionId, before.sessionId)
  assert.equal(after.count, 0)
  assert.equal(say(store, 'f').seq, 6)
})

test('a failed transaction leaves nothing, and a nested one joins the outer', (t) => {
  const store = seeded(t)
  assert.throws(() => store.tx(() => (say(store, 'gone'), store.tx(() => say(store, 'gone too')), assert.fail('stop'))))
  assert.equal(store.getChat('agent:otto:main')?.count, 0)
  assert.equal(say(store, 'kept').seq, 1)
})

test('search finds words as written and a deleted Bot takes everything with it', (t) => {
  const store = seeded(t)
  say(store, '100% proof')
  say(store, '100 proofs')
  assert.deepEqual(store.search('100%', 'otto', 5).map((m) => m.text), ['100% proof'])
  assert.deepEqual(store.search('100%', 'wren', 5), [])
  store.addRun({ run: 'one', sid: 'agent:otto:main', state: 'waiting', text: 'hi', files: [], model: '', job: '', ack: 'queued', created: 1 })
  store.saveResume('agent:otto:main', 'codex', 'm', { token: 't', upto: 1 })
  store.removeBot('otto')
  for (const table of ['bots', 'chats', 'messages', 'runs', 'resumes'])
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()?.n, 0, table)
})

test('a Bot’s prompt holds who it is, what it may do and the day, and never cuts its notes', () => {
  const text = botInstructions({
    name: 'Otto', instructions: 'Water the plants.', memory: 'x'.repeat(memoryLimit), folder: '/Users/me/HQ/otto', access: 'ask',
    now: Date.UTC(2028, 5, 5, 23), zone: 'Asia/Tokyo', platform: 'win32', summary: 'We chose blue.',
  })
  for (const part of ['You are Otto', 'Water the plants.', '/Users/me/HQ/otto', 'each ask the person first', '6 June 2028', 'Windows', 'We chose blue.'])
    assert.ok(text.includes(part), part)
  assert.ok(text.includes('x'.repeat(memoryLimit)) && text.length < 16_000)
})

test('a handed over chat keeps the newest words whole and stays within its limit', () => {
  const rows = Array.from({ length: 200 }, (_, i): HostMessage => ({
    id: String(i), seq: i + 1, role: i % 2 ? 'assistant' : 'user', at: i, run: 'r', text: 'line ' + i + ' ' + 'word '.repeat(80),
  }))
  const text = handoffText(rows, 10_000)
  assert.ok(text.length < 11_000)
  assert.ok(text.includes('line 199') && text.includes('line 0 '))
  assert.equal(handoffText([]), '')
  assert.ok(tokensIn(summaryRequest(rows, 'before', 5000)) < 2000)
})

test('the rows of one reply are found without reading the whole chat', (t) => {
  const store = seeded(t)
  say(store, 'one', { run: 'a' })
  say(store, 'two', { run: 'b' })
  let source = ''
  const prepare = store.db.prepare.bind(store.db)
  store.db.prepare = (text: string) => prepare((source = text))
  assert.deepEqual(store.runMessages('agent:otto:main', 'b').map((row) => row.text), ['two'])
  assert.deepEqual(store.runMessages('agent:wren:main', 'b'), [])
  assert.match(String(prepare('EXPLAIN QUERY PLAN ' + source).get('x', 'y')?.detail), /messages_run/)
})

test('rows that are too big give up their steps before any words', () => {
  const row = (id: number, role: HostMessage['role'], text: string, more: Partial<HostMessage> = {}): HostMessage => ({ id: String(id), seq: id, role, at: 1, run: 'r', text, ...more })
  const rows = [row(1, 'user', 'Read it all')]
  for (let i = 0; i < 20; i++) {
    rows.push(row(2 + i * 2, 'assistant', 'Next.', { calls: [{ id: 'c' + i, name: 'read_file', input: { path: 'a' } }], native: { provider: 'openai', model: 'm', content: [1] } }))
    rows.push(row(3 + i * 2, 'tool', 'x'.repeat(7000), { call: { id: 'c' + i, name: 'read_file' } }))
  }
  rows.push(row(99, 'assistant', 'The plan. ' + 'word '.repeat(400)))
  assert.equal(fitRows(rows, 100_000, 100_000), rows)
  const some = fitRows(rows, 20_000, 30_000)
  assert.equal(some.length, rows.length)
  assert.ok(some[2].text.length < 1000 && some[40].text.length === 7000 && some[1].native === undefined)
  // Calls and results always leave together, and the last words stay whole.
  const few = fitRows(rows, 1500, 30_000)
  assert.deepEqual([few[0].text, few.at(-1)?.text], [rows[0].text, rows.at(-1)!.text])
  assert.ok(few.length > 2 && few.length < rows.length)
  assert.deepEqual(few.flatMap((one) => one.calls?.map((call) => call.id) ?? []), few.flatMap((one) => one.call?.id ?? []))
  const least = fitRows(rows, 100, 400)
  assert.equal(least.length, 2)
  assert.ok(least[1].text.length < 1500 && least[1].text.startsWith('The plan.'))
})

test('a local automatic approval grant survives restart and ordinary saves but never a downgrade or an older writer', (t) => {
  const dir = folder(t)
  const first = new HostStore(dir)
  first.addBot({ ...bot, access: 'full', autoApprove: true }, 1)
  first.close()
  const store = new HostStore(dir)
  t.after(() => store.close())
  assert.equal(store.bots()[0].autoApprove, true)
  assert.ok(store.saveBot(bot.id, 1, { name: 'Otto 2' }, 2))
  assert.ok(!store.saveBot(bot.id, 1, { autoApprove: false }, 2))
  assert.equal(store.getBot(bot.id)?.autoApprove, true)
  assert.ok(store.saveBot(bot.id, 2, { access: 'folder' }, 3))
  assert.ok(store.saveBot(bot.id, 3, { access: 'full' }, 4))
  assert.ok(!store.getBot(bot.id)?.autoApprove)
  assert.ok(store.saveBot(bot.id, 4, { autoApprove: true }, 5))
  store.db.exec('UPDATE bots SET revision=revision+1')
  assert.ok(!store.getBot(bot.id)?.autoApprove)
  store.removeBot(bot.id)
  store.addBot({ ...bot, access: 'full' }, 6)
  assert.ok(!store.getBot(bot.id)?.autoApprove)
})
