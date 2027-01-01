import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { HostStore, storeVersion } from '../electron/hqHost/store'
import { HostError } from '../electron/hqHost/types'
import { oldSchemas, writeOldHost, type OldVersion } from './support/hqHostFiles'

const versions = Object.keys(oldSchemas).map(Number) as OldVersion[]
const side = 'agent:otto:hq-a'
const damaged = (error: unknown) => error instanceof HostError && error.code === 'DAMAGED_DATA' && error.message.startsWith('HQ couldn’t open its saved Bots.')

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'hq-upgrade-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'hq-host')
  mkdirSync(dir)
  return { dir, path: join(dir, 'host.db') }
}
const shape = (db: DatabaseSync) => {
  const names = db.prepare(`SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name`).all()
  return names.map((one) => [one.name, one.type, ...(one.type === 'table'
    ? db.prepare(`SELECT name || ' ' || type || ' ' || "notnull" || ' ' || ifnull(dflt_value,'-') || ' ' || pk AS c FROM pragma_table_info(?) ORDER BY name`).all(String(one.name)).map((c) => c.c)
    : db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(String(one.name)).map((c) => c.name))])
}
const everything = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all()
    return [db.prepare('PRAGMA user_version').get(), tables.map(({ name }) => [name, db.prepare('SELECT * FROM ' + name).all()])]
  } finally {
    db.close()
  }
}

for (const version of versions)
  test(`a file of version ${version} opens with all it held, and a copy of it stays`, (t) => {
    const { dir, path } = folder(t)
    writeOldHost(path, version).close()
    const before = everything(path)
    const store = new HostStore(dir)
    t.after(() => store.close())
    const fresh = new HostStore(join(dir, 'new'))
    t.after(() => fresh.close())
    assert.deepEqual(shape(store.db), shape(fresh.db), 'the same tables as a new file')
    assert.equal(store.db.prepare('PRAGMA user_version').get()?.user_version, storeVersion)

    const bot = store.getBot('otto')!
    assert.deepEqual([bot.name, bot.instructions, bot.access, bot.revision, bot.memory, bot.model?.effort], ['Otto', 'Water the plants.', 'folder', 3, '- Likes tea', 'high'])
    const chat = store.getChat(side)!
    assert.deepEqual([chat.sessionId, chat.label, chat.model, chat.pinned, chat.extra, chat.count, chat.resets, chat.summary, chat.project, chat.namedBy, chat.hidden],
      ['s2', 'Garden', 'openai/other', true, { icon: 'leaf' }, 2, 1, 'About peas', version > 4 ? 'p-1' : '', version > 3 ? 'phone-1' : '', false])
    assert.deepEqual(store.messages(side).map((row) => [row.id, row.text]), [['m-1', 'What first?'], ['m-2', 'Peas']])
    assert.deepEqual(['r1', 'r2'].map((run) => [store.getRun(run)!.state, store.getRun(run)!.heard, store.getRun(run)!.phone]),
      [['done', true, ''], ['waiting', false, version > 2 ? 'phone-1' : '']])
    assert.deepEqual(store.resume(side, 'codex', 'sample'), { token: 't1', upto: 2 })
    assert.equal(store.about(), version > 1 ? 'I live by the sea.' : '')
    assert.equal(store.goneRun('r0', 'agent:otto:main')?.read, version > 3 ? true : undefined)

    const copy = `${path}.v${version}`
    if (process.platform !== 'win32') assert.equal(statSync(copy).mode & 0o777, 0o600)
    assert.deepEqual(everything(copy), before)
    // Opening it again changes nothing and copies nothing.
    const kept = statSync(copy)
    store.saveChat(side, { label: 'Yard' })
    store.close()
    const again = new HostStore(dir)
    assert.equal(again.getChat(side)?.label, 'Yard')
    again.close()
    assert.deepEqual([statSync(copy).mtimeMs, statSync(copy).ino], [kept.mtimeMs, kept.ino])
    assert.deepEqual(readdirSync(dir).filter((name) => /\.v\d+$/.test(name)), [`host.db.v${version}`])
  })

test('what a crash left beside the file is upgraded and in the copy', (t) => {
  const { dir, path } = folder(t)
  const live = join(dir, 'live.db')
  const db = writeOldHost(live, 4)
  assert.ok(statSync(live + '-wal').size > 0)
  for (const end of ['', '-wal']) copyFileSync(live + end, path + end)
  db.close()
  const store = new HostStore(dir)
  assert.equal(store.messages(side).length, 2)
  store.close()
  const copy = new DatabaseSync(path + '.v4', { readOnly: true })
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM messages').get()?.n, 2)
  copy.close()
})

for (const version of versions)
  test(`an upgrade from version ${version} that fails leaves the file as it was`, (t) => {
    const { dir, path } = folder(t)
    const db = writeOldHost(path, version)
    // The last step stumbles over this one.
    db.exec('CREATE INDEX tasks_chat ON chats(bot)')
    db.close()
    const before = everything(path)
    for (let i = 0; i < 2; i++) assert.throws(() => new HostStore(dir), damaged)
    assert.deepEqual(everything(path), before)
    const open = new DatabaseSync(path)
    open.exec('DROP INDEX tasks_chat')
    open.close()
    const store = new HostStore(dir)
    assert.equal(store.getChat(side)?.label, 'Garden')
    store.close()
  })

test('without a copy there is no upgrade', (t) => {
  const { dir, path } = folder(t)
  writeOldHost(path, 4).close()
  const before = readFileSync(path)
  mkdirSync(path + '.v4')
  assert.throws(() => new HostStore(dir), damaged)
  assert.deepEqual(readFileSync(path), before)
  assert.ok(!existsSync(path + '.v4.part'))
  rmSync(path + '.v4', { recursive: true })
  new HostStore(dir).close()
})

test('a copy goes after 30 days, and nothing else does', (t) => {
  const { dir, path } = folder(t)
  writeOldHost(path, 4).close()
  // The copy is new, however long the file was left alone.
  const past = new Date(Date.now() - 31 * 24 * 60 * 60_000)
  utimesSync(path, past, past)
  new HostStore(dir).close()
  assert.ok(existsSync(path + '.v4'))
  const other = join(dir, 'host.db.vacation')
  writeFileSync(other, 'x')
  for (const file of [path + '.v4', other]) utimesSync(file, past, past)
  new HostStore(dir).close()
  assert.deepEqual([existsSync(path + '.v4'), existsSync(other)], [false, true])
})
