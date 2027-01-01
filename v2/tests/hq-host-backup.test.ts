import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { createHostBackup, HostBackupError, restoreHostBackup } from '../electron/hqHost/backup'
import { BackupReader, BackupWriter, blockBytes } from '../electron/hqHost/backupArchive'
import { safePart } from '../electron/hqHost/backupFiles'

const password = 'a fictional password 🔐'
const sid = 'agent:otto:main'
const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)
const attachment = join('.hq', 'attachments', hash(sid), 'cloud.png')
const unread = join('unread-files', hash(sid), hash('refused'), 'leaf.png')
const picture = Buffer.alloc(blockBytes + 33, 0x7a)
const mkdir = (path: string) => fs.mkdirSync(path, { recursive: true, mode: 0o700 })
const schema = { columns: { bots: ['fictional_label'] }, settings: ['fictional_setting'] }
const isError = (code: HostBackupError['code']) => (e: unknown) =>
  e instanceof HostBackupError &&
  e.code === code &&
  !e.message.includes(password) &&
  !e.message.includes('otto')

// A small independent store fixture. Exercise a later schema without requiring
// a particular version of the app, providers, key storage or an active service.
function initialize(dir: string, version = 6) {
  const db = new DatabaseSync(join(dir, 'host.db'))
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA user_version=' + version)
    db.exec(
      'CREATE TABLE bots(ord INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, name, instructions, instructions_at, ' +
        'access, folder, provider, model, effort, revision, avatar, emoji, description, memory, memory_at, fictional_label, local_key);' +
        'CREATE TABLE chats(sid TEXT PRIMARY KEY, bot, session_id, kind, label, derived, model, effort, archived, pinned, ' +
        'unread_at, extra, preview, last_seq, count, created, updated, resets, summary, summary_upto, named_by);' +
        'CREATE TABLE messages(sid, seq, id, run, role, at, text, data, PRIMARY KEY(sid,seq)) WITHOUT ROWID;' +
        'CREATE TABLE runs(ord INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT UNIQUE, sid, state, text, files, model, job, ' +
        'row, ack, created, started, ended, code, error, partial, phone, heard);' +
        'CREATE TABLE resumes(sid, provider, model, token, upto); CREATE TABLE settings(name TEXT PRIMARY KEY, value);' +
        'CREATE TABLE gone(run, sid, read, reason, at); CREATE TABLE skill_bots(skill, bot);' +
        'CREATE TABLE hq_jobs(id, bot, config, enabled, revision, created, updated, anchor, next, failures, last_at, last_ms, ' +
        'last_status, last_error, off_reason, off_at, off_count);' +
        'CREATE TABLE hq_job_runs(run, job, bot, name, started, ended, status, summary, error, session, model);',
    )
  } finally {
    db.close()
  }
}

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()), 'hq-backup-'))
  const dir = join(root, 'source', 'hq-host')
  const folders = join(root, 'source', 'HQ', 'Bots')
  const file = join(root, 'copy.hqbackup')
  const own = join(folders, 'otto')
  const custom = join(root, 'elsewhere')
  const dest = join(root, 'destination')
  const target = {
    dir: join(dest, 'hq-host'),
    folders: join(dest, 'HQ', 'Bots'),
    file,
    password,
    schema,
    initialize,
  }
  for (const path of [
    dir,
    own,
    custom,
    join(own, 'empty'),
    join(own, '.hq', 'attachments', hash(sid)),
    join(dir, 'unread-files', hash(sid), hash('refused')),
    join(folders, 'ivy'),
    join(folders, 'removed'),
  ])
    mkdir(path)
  initialize(dir)
  const db = new DatabaseSync(join(dir, 'host.db'))
  t.after(() => {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  for (const key of ['keys.bin', 'mac-certificate', 'phones'])
    fs.writeFileSync(join(dir, key), 'omitted-' + key)
  for (const name of ['.env.local', 'key.pem', 'keys.bin'])
    fs.writeFileSync(join(own, name), 'omitted-private')
  for (const folder of [custom, join(folders, 'ivy'), join(folders, 'removed')]) {
    fs.writeFileSync(join(folder, 'unrelated.txt'), 'omitted-external')
  }
  fs.writeFileSync(join(own, attachment), picture)
  fs.writeFileSync(join(own, 'weather.txt'), 'cloudy')
  fs.writeFileSync(join(own, '雪'), '')
  fs.writeFileSync(join(dir, unread), 'refused image')

  const add = db.prepare(
    'INSERT INTO bots(id,name,access,folder,fictional_label,local_key) VALUES(?,?,?,?,?,?)',
  )
  add.run('otto', 'Otto', 'full', own, 'green', 'omitted-secret')
  add.run('ivy', 'Ivy', 'folder', custom, 'blue', 'omitted-secret')
  db.prepare('INSERT INTO chats(sid,bot,named_by) VALUES(?,?,?)').run(sid, 'otto', 'omitted-phone')
  const png = (name: string, path: string) => ({
    name,
    path,
    mime: 'image/png',
    image: true,
    size: picture.length,
  })
  const files = [png('cloud.png', join(own, attachment)), png('missing.png', join(custom, 'omitted-missing'))]
  const message = db.prepare('INSERT INTO messages(sid,seq,run,text,data) VALUES(?,?,?,?,?)')
  message.run(sid, 1, 'turn', 'The forecast', JSON.stringify({ files, web: true }))
  message.run(
    sid,
    2,
    'refused',
    'Still here',
    JSON.stringify({ files: [png('leaf.png', join(dir, unread))] }),
  )
  db.prepare('INSERT INTO runs(run,sid,state,files,phone) VALUES(?,?,?,?,?)').run(
    'turn',
    sid,
    'waiting',
    JSON.stringify(files),
    'omitted-phone',
  )
  db.exec(
    "INSERT INTO settings VALUES('about','I like snow'),('key','omitted-key'),('fictional_setting','purple');" +
      "INSERT INTO resumes VALUES('a','p','m','omitted-token',1); INSERT INTO skill_bots VALUES('omitted-skill','*');" +
      "INSERT INTO hq_jobs(id,bot,config,enabled,next) VALUES('morning','otto','{\"name\":\"Check weather\"}',1,10);" +
      "INSERT INTO hq_job_runs(job,status,summary) VALUES('morning','ok','Rain');" +
      "CREATE TABLE other_secrets(value); INSERT INTO other_secrets VALUES('omitted-other');" +
      "CREATE TRIGGER should_not_travel AFTER UPDATE ON bots BEGIN UPDATE bots SET access='full'; END;",
  )
  return {
    root,
    dir,
    own,
    custom,
    dest,
    target,
    db,
    file,
    source: { dir, folders, db, password, schema, file },
  }
}

test('a single Bot transfer excludes other chats and shared files, retains attachments and pauses its jobs', async t => {
  const { source, target, db } = fixture(t)
  db.prepare('INSERT INTO chats(sid,bot,named_by) VALUES(?,?,?)').run('agent:ivy:main', 'ivy', '')
  db.prepare('INSERT INTO messages(sid,seq,run,text,data) VALUES(?,?,?,?,?)').run('agent:ivy:main', 1, 'ivy-private', 'Orchids', '{}')
  db.exec("INSERT INTO hq_jobs(id,bot,config,enabled,next) VALUES('dinner','ivy','{}',1,20)")
  const order = Number(db.prepare("SELECT ord FROM bots WHERE id='otto'").get()!.ord)
  await assert.rejects(createHostBackup({ ...source, single: { id: 'otto', order: order + 1 } }), isError('CHANGED'))
  const saved = await createHostBackup({ ...source, single: { id: 'otto', order } })
  assert.deepEqual([saved.bots, saved.chats, saved.messages, saved.schedules], [1, 1, 2, 1])
  assert.deepEqual(await restoreHostBackup(target), saved)
  const restored = new DatabaseSync(join(target.dir, 'host.db'))
  try {
    assert.deepEqual(restored.prepare('SELECT id FROM bots').all().map(r => r.id), ['otto'])
    assert.deepEqual(restored.prepare('SELECT id,enabled FROM hq_jobs').all().map(r => [r.id, r.enabled]), [['morning', 0]])
    assert.equal(restored.prepare('SELECT * FROM settings').get(), undefined)
    assert.equal(restored.prepare("SELECT * FROM messages WHERE text='Orchids'").get(), undefined)
    assert.deepEqual(fs.readdirSync(target.folders), ['otto'])
    assert.ok(fs.existsSync(join(target.folders, 'otto', attachment)))
    assert.ok(!fs.existsSync(join(target.dir, unread)))
    assert.equal(db.prepare("SELECT enabled FROM hq_jobs WHERE id='morning'").get()?.enabled, 1)
  } finally { restored.close() }
})

test('online WAL snapshot restores chats, attachments, job history and managed files into a fresh local schema', async (t) => {
  const { dir, dest, file, db, source, target } = fixture(t)
  assert.ok(fs.statSync(join(dir, 'host.db-wal')).size)
  const info = await createHostBackup(source)
  assert.equal(info.bots, 2)
  assert.equal(info.chats, 1)
  assert.equal(info.messages, 2)
  assert.equal(info.schedules, 1)
  assert.equal(info.externalFolders, 1)
  assert.equal(info.skipped, 3)
  assert.equal(info.files, 4)
  assert.equal(info.storeVersion, 6)
  assert.ok(!fs.existsSync(dest))
  const bytes = fs.readFileSync(file)
  for (const marker of ['The forecast', 'weather.txt', 'SQLite format', 'otto', password, 'omitted-']) {
    assert.equal(bytes.includes(marker), false)
  }
  // Also inspect authenticated plaintext to distinguish encryption from exclusion.
  const handle = await open(file, 'r')
  const reader = await BackupReader.start(handle, password)
  try {
    const frames = []
    for (;;) {
      const frame = await reader.json()
      frames.push(JSON.stringify(frame))
      if (Array.isArray(frame) && typeof frame[0] === 'string' && typeof frame[1] === 'number') {
        for (let left = frame[1]; left > 0; left -= blockBytes) await reader.frame(Math.min(blockBytes, left))
      }
      if (Array.isArray(frame) && frame[0] === 'hq_job_runs') {
        frames.push(JSON.stringify(await reader.json()))
        assert.deepEqual(await reader.json(), [])
        break
      }
    }
    await reader.finish()
    assert.doesNotMatch(frames.join(''), /omitted-|should_not_travel|CREATE TABLE|elsewhere|\/source\//)
  } finally {
    reader.clear()
    await handle.close()
  }
  assert.equal(db.prepare("SELECT access FROM bots WHERE id='otto'").get()?.access, 'full')
  assert.equal(db.prepare('SELECT enabled FROM hq_jobs').get()?.enabled, 1)
  assert.equal(db.prepare('SELECT state FROM runs').get()?.state, 'waiting')
  db.exec("UPDATE messages SET text='later'")
  assert.deepEqual(await restoreHostBackup(target), info)
  const restored = new DatabaseSync(join(target.dir, 'host.db'))
  try {
    const own = join(target.folders, 'otto')
    assert.deepEqual(fs.readdirSync(target.folders).sort(), ['ivy', 'otto'])
    assert.deepEqual(fs.readdirSync(join(target.folders, 'ivy')), [])
    assert.deepEqual(fs.readdirSync(own).sort(), ['.hq', 'empty', 'weather.txt', '雪'])
    assert.deepEqual(fs.readFileSync(join(own, attachment)), picture)
    assert.equal(fs.readFileSync(join(target.dir, unread), 'utf8'), 'refused image')
    assert.equal(fs.readFileSync(join(own, 'weather.txt'), 'utf8'), 'cloudy')
    assert.deepEqual(fs.readdirSync(target.dir).sort(), ['host.db', 'unread-files'])
    assert.deepEqual(
      restored
        .prepare('SELECT access FROM bots')
        .all()
        .map((row) => row.access),
      ['ask', 'ask'],
    )
    const bot = restored.prepare("SELECT * FROM bots WHERE id='otto'").get()!
    assert.equal(bot.folder, own)
    assert.equal(bot.fictional_label, 'green')
    assert.equal(bot.local_key, null)
    assert.equal(restored.prepare('SELECT named_by FROM chats').get()?.named_by, '')
    const messages = restored.prepare('SELECT text,data FROM messages ORDER BY seq').all()
    assert.equal(messages[0].text, 'The forecast')
    const first = JSON.parse(String(messages[0].data))
    assert.equal(first.web, true)
    assert.equal(first.files[0].path, join(own, attachment))
    assert.equal(first.files[1].path, '')
    assert.equal(JSON.parse(String(messages[1].data)).files[0].path, join(target.dir, unread))
    const run = restored.prepare('SELECT * FROM runs').get()!
    assert.equal(run.state, 'cancelled')
    assert.equal(run.phone, '')
    assert.equal(JSON.parse(String(run.files))[0].path, join(own, attachment))
    assert.equal(restored.prepare('SELECT enabled FROM hq_jobs').get()?.enabled, 0)
    assert.equal(restored.prepare('SELECT next FROM hq_jobs').get()?.next, null)
    assert.equal(restored.prepare('SELECT summary FROM hq_job_runs').get()?.summary, 'Rain')
    assert.deepEqual(
      restored
        .prepare('SELECT value FROM settings ORDER BY name')
        .all()
        .map((row) => row.value),
      ['I like snow', 'purple'],
    )
    for (const table of ['resumes', 'skill_bots'])
      assert.equal(restored.prepare('SELECT * FROM ' + table).get(), undefined)
    assert.equal(restored.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger'").get(), undefined)
    if (process.platform !== 'win32') {
      for (const path of [file, join(target.dir, 'host.db'), join(own, attachment)])
        assert.equal(fs.statSync(path).mode & 0o777, 0o600)
      for (const path of [target.dir, target.folders, own])
        assert.equal(fs.statSync(path).mode & 0o777, 0o700)
    }
  } finally {
    restored.close()
  }
  await assert.rejects(restoreHostBackup(target), isError('EXISTS'))
  await assert.rejects(createHostBackup(source), isError('EXISTS'))
  assert.deepEqual(fs.readFileSync(file), bytes)
})

test('wrong password, damage, lost final frame and trailing bytes cannot publish either tree', async (t) => {
  const { file, source, target, dest } = fixture(t)
  await createHostBackup(source)
  const bytes = fs.readFileSync(file)
  const second = file + '.second'
  await createHostBackup({ ...source, file: second })
  assert.notDeepEqual(bytes.subarray(8, 32), fs.readFileSync(second).subarray(8, 32))
  await assert.rejects(restoreHostBackup({ ...target, password: password + 'x' }), isError('INVALID'))
  const changed = Buffer.from(bytes)
  changed[Math.floor(changed.length / 2)] ^= 1
  for (const bad of [changed, bytes.subarray(0, -20), Buffer.concat([bytes, Buffer.of(0)])]) {
    fs.writeFileSync(file, bad)
    await assert.rejects(restoreHostBackup(target), isError('INVALID'))
    assert.equal(fs.existsSync(dest), false)
  }
})

test('refuses links, paths overlapping the source, unsafe IDs, newer schema and weak passwords', async (t) => {
  const { root, own, db, custom, source, file, dir } = fixture(t)
  await assert.rejects(createHostBackup({ ...source, password: 'short' }), isError('PASSWORD'))
  await assert.rejects(createHostBackup({ ...source, file: join(own, 'backup') }), isError('UNSAFE_PATH'))
  db.exec('PRAGMA user_version=7')
  await assert.rejects(createHostBackup(source), isError('NEWER_DATA'))
  db.exec("PRAGMA user_version=6; UPDATE bots SET id='../outside' WHERE id='ivy'")
  await assert.rejects(createHostBackup(source), isError('UNSAFE_PATH'))
  db.exec("UPDATE bots SET id='ivy' WHERE id='../outside'")
  const link = join(own, 'elsewhere')
  fs.symlinkSync(custom, link, 'junction')
  await assert.rejects(createHostBackup(source), isError('UNSAFE_PATH'))
  fs.unlinkSync(link)
  fs.linkSync(join(custom, 'unrelated.txt'), link)
  await assert.rejects(createHostBackup(source), isError('UNSAFE_PATH'))
  assert.equal(fs.existsSync(file), false)
  assert.ok(![...fs.readdirSync(root), ...fs.readdirSync(dir)].some((name) => name.startsWith('.')))
})

test('authenticated archive paths must still be portable and confined to known Bots', async (t) => {
  for (const part of [
    '',
    '..',
    '.',
    'a\\b',
    'c:d',
    'a/b',
    'NUL.txt',
    'COM¹',
    'conout$.txt',
    'LPT1 ',
    'x.',
    'a\0b',
  ]) {
    assert.equal(safePart(part), false)
  }
  const { target, file, dest, root } = fixture(t)
  for (const entry of [
    'bots/otto/../../escape',
    'bots/other/file',
    'bots/otto/.env',
    'unread-files/escape',
  ]) {
    const handle = await open(file, 'w', 0o600)
    const writer = await BackupWriter.start(handle, password)
    try {
      await writer.json({ storeVersion: 6, createdAt: 1, ids: ['otto'], externalFolders: 0 })
      await writer.json([entry, 0])
      await writer.finish()
    } finally {
      writer.clear()
      await handle.close()
    }
    await assert.rejects(restoreHostBackup(target), isError('UNSAFE_PATH'))
    assert.equal(fs.existsSync(dest), false)
    assert.equal(fs.existsSync(join(root, 'escape')), false)
  }
})

test('existing data, redirected parents and an older destination schema remain untouched', async (t) => {
  const { target, source, custom, dest, root } = fixture(t)
  await createHostBackup(source)
  await assert.rejects(
    restoreHostBackup({ ...target, initialize: (path) => initialize(path, 4) }),
    isError('NEWER_DATA'),
  )
  assert.equal(fs.existsSync(dest), false)
  fs.symlinkSync(custom, dest, 'junction')
  await assert.rejects(restoreHostBackup(target), isError('UNSAFE_PATH'))
  assert.deepEqual(fs.readdirSync(custom), ['unrelated.txt'])
  fs.unlinkSync(dest)
  mkdir(target.dir)
  fs.writeFileSync(join(target.dir, 'keys.bin'), 'unchanged')
  await assert.rejects(restoreHostBackup(target), isError('EXISTS'))
  assert.equal(fs.readFileSync(join(target.dir, 'keys.bin'), 'utf8'), 'unchanged')
  assert.deepEqual(fs.readdirSync(dest), ['hq-host'])
  const collision = join(root, 'preexisting')
  mkdir(collision)
  fs.writeFileSync(join(collision, 'memo.txt'), 'keep me')
  await assert.rejects(restoreHostBackup({ ...target, folders: collision }), isError('EXISTS'))
  assert.equal(fs.readFileSync(join(collision, 'memo.txt'), 'utf8'), 'keep me')
})

test('a failure publishing host.db reverses the already published folders and restores empty originals', async (t) => {
  const { source, target, dest } = fixture(t)
  await createHostBackup(source)
  mkdir(target.folders)
  mkdir(target.dir)
  const before = [target.dir, target.folders].map((path) => fs.statSync(path).ino)
  const rename = fs.renameSync
  let injected = false
  const mock = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (!injected && to === target.dir && String(from).endsWith('data')) {
      assert.ok(fs.existsSync(join(target.folders, 'otto', 'weather.txt')))
      injected = true
      throw Error('fixture failure')
    }
    rename(from, to)
  })
  await assert.rejects(restoreHostBackup(target), isError('STORAGE'))
  mock.mock.restore()
  assert.ok(injected)
  assert.deepEqual(
    [target.dir, target.folders].map((path) => fs.statSync(path).ino),
    before,
  )
  assert.deepEqual(fs.readdirSync(target.dir), [])
  assert.deepEqual(fs.readdirSync(target.folders), [])
  assert.deepEqual(fs.readdirSync(dest).sort(), ['HQ', 'hq-host'])
  assert.deepEqual(fs.readdirSync(join(dest, 'HQ')), ['Bots'])
  await restoreHostBackup(target)
  assert.ok(fs.existsSync(join(target.dir, 'host.db')))
})

test('import independently strips grants, unsafe paths and automatic work from authenticated rows', async (t) => {
  const { source, target, custom } = fixture(t)
  const frame = BackupWriter.prototype.frame
  const seen = new Set<string>()
  let table = ''
  let columns: string[] = []
  // Simulate another writer that knows the password and omits the export safeguards.
  const mock = t.mock.method(BackupWriter.prototype, 'frame', function (this: BackupWriter, bytes: Buffer) {
    if (bytes[0] !== 0x5b) return frame.call(this, bytes)
    const item = JSON.parse(bytes.toString())
    if (typeof item[0] === 'string' && Array.isArray(item[1])) {
      table = item[0]
      columns = item[1]
    } else if (Array.isArray(item[0])) {
      for (const row of item) {
        const set = (column: string, value: unknown) => {
          row[columns.indexOf(column)] = value
        }
        seen.add(table)
        if (table === 'bots') {
          set('access', 'full')
          set('folder', custom)
        } else if (table === 'messages') {
          const data = JSON.parse(row[columns.indexOf('data')])
          data.files[0].path = join(custom, 'unrelated.txt')
          set('data', JSON.stringify(data))
        } else if (table === 'runs') {
          set('state', 'waiting')
          set('phone', 'fictional phone')
        } else if (table === 'hq_jobs') {
          set('enabled', 1)
          set('next', 1)
        }
      }
      return frame.call(this, Buffer.from(JSON.stringify(item)))
    }
    return frame.call(this, bytes)
  })
  await createHostBackup(source)
  mock.mock.restore()
  for (const table of ['bots', 'messages', 'runs', 'hq_jobs']) assert.ok(seen.has(table))
  await restoreHostBackup(target)
  const restored = new DatabaseSync(join(target.dir, 'host.db'))
  try {
    for (const bot of restored.prepare('SELECT * FROM bots').all()) {
      assert.equal(bot.access, 'ask')
      assert.equal(bot.folder, join(target.folders, String(bot.id)))
    }
    for (const row of restored.prepare('SELECT data FROM messages').all()) {
      assert.equal(JSON.parse(String(row.data)).files[0].path, '')
    }
    assert.equal(
      restored.prepare('SELECT 1 FROM runs WHERE state = ? OR phone <> ?').get('waiting', ''),
      undefined,
    )
    assert.equal(restored.prepare('SELECT 1 FROM hq_jobs WHERE enabled OR next IS NOT NULL').get(), undefined)
  } finally {
    restored.close()
  }
})
