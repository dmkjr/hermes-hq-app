import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { BotFiles } from '../electron/hqHost/botFiles'
import { HostStore } from '../electron/hqHost/store'
import { HostTiles } from '../electron/hqHost/tiles'
import { HostError, type Fields } from '../electron/hqHost/types'
import { hqTile, hqTileLine } from '../src/shared/hqTile'
import { windows } from './support/platform'

const main = 'agent:otto:main'
const says = (code: string, words = /./) => (error: unknown) => error instanceof HostError && error.code === code && words.test(error.message)
const page = (words: string) => `<!doctype html><title>${words}</title><p>${words}</p>`

function setup(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hq-tiles-')))
  const dataDir = join(home, 'data', 'hq-host')
  const store = new HostStore(dataDir)
  t.after(() => {
    store.close()
    rmSync(home, { recursive: true, force: true })
  })
  const folders = { otto: join(home, 'HQ', 'Bots', 'otto'), wren: join(home, 'HQ', 'Bots', 'wren') }
  for (const [id, folder] of Object.entries(folders)) {
    mkdirSync(folder, { recursive: true })
    store.addBot({ id, name: id, instructions: '', access: 'ask', folder }, 1)
    store.addChat({ sid: `agent:${id}:main`, bot: id, kind: 'main' }, 1)
  }
  const files = new BotFiles({ store, home, dataDir, platform: process.platform })
  const state = { readOnly: false }
  const events: Fields[] = []
  const tiles = new HostTiles({ store, files, home, dataDir, platform: process.platform, readOnly: () => state.readOnly, emit: (event, payload) => events.push({ event, ...payload }) })
  const call = async (name: string, input: Fields, bot = 'otto', signal = new AbortController().signal) =>
    tiles.tools({ bot }).find((tool) => tool.name === name)!.run(input, { id: 'c', signal, progress() {} })
  const make = async (name: string, content = page(name), bot = 'otto') => {
    const { text, error } = await call('save_tile', { name, content }, bot)
    assert.ok(!error, text)
    return text.split('MEDIA:')[1]
  }
  const pin = (value: string, more: Fields = {}, profile = 'otto') =>
    ({ id: profile + '\u001f' + value, profile, value, label: 'Tile', kind: 'file', sessionId: main, sessionTitle: '', pinnedAt: 1, ...more })
  const board = (pins: Fields[], more: Fields = {}) => ({ v: 1, at: 5, by: 'HQ Bot', data: { pins, pages: [{ id: 'main', name: 'Main' }] }, ...more })
  const save = (value: unknown, expectedRevision = 0, name = 'pins') => tiles.save({ name, value, expectedRevision })
  const wrote = (path: string, sid = main) => {
    const n = String(Math.random())
    store.addMessage(sid, { id: 'm' + n, role: 'assistant', at: 1, run: 'r', text: '', calls: [{ id: n, name: 'write_file', input: { path } }] } as never)
    store.addMessage(sid, { id: 'o' + n, role: 'tool', at: 2, run: 'r', text: 'done', call: { id: n, name: 'write_file' } } as never)
  }
  const text = async (id: string) => Buffer.from((await tiles.read({ id })).data as string, 'base64').toString()
  return { home, dataDir, store, folders, folder: folders.otto, files, tiles, state, events, call, make, pin, board, save, wrote, text }
}

test('a Bot saves a tile, reads it, and changes it under the same address', async (t) => {
  const s = setup(t)
  const { text } = await s.call('save_tile', { name: 'Weekly Révenue!', content: page('One') })
  const [, value] = [...text.matchAll(hqTileLine)][0]
  assert.equal(hqTile(value)!.name, 'weekly-re-venue.html')
  assert.ok(!text.includes(s.home))
  assert.deepEqual(s.events, [])
  assert.equal(await s.text(hqTile(value)!.id), page('One'))
  assert.equal((await s.call('read_tile', { tile: value })).text, page('One'))
  assert.match((await s.call('read_tile', {})).text, new RegExp(value))
  const again = await s.call('save_tile', { name: 'other', content: page('Two'), tile: value })
  assert.ok(again.text.endsWith('MEDIA:' + value))
  assert.deepEqual(s.events, [{ event: 'hq.tiles.changed', name: 'pins', revision: 0, tile: hqTile(value)!.id }])
  assert.equal(await s.text(value), page('Two'))
  // One of the same name is another tile, also when both are made at once.
  const [a, b] = await Promise.all([s.make('Weekly Révenue!'), s.make('Weekly Révenue!')])
  assert.equal(new Set([value, a, b]).size, 3)
  const json = await s.make('Tasks', '{"title":"Open tasks","kind":"metric","value":"4"}')
  assert.match(json, /\/tasks\.tile\.json$/)
  assert.equal((await s.tiles.read({ id: hqTile(json)!.id })).mime, 'application/json')
  assert.match((await s.call('save_tile', { name: 'x', content: page('No'), tile: json })).text, /This tile is tile JSON/)
})

test('a page that needs the network, live tiles and broken ones are not saved', async (t) => {
  const s = setup(t)
  for (const [content, why] of [
    ['<!doctype html><script src="https://cdn.example.com/a.js"></script>', /loads something from the network/],
    ['<!doctype html><link rel=stylesheet href=//example.com/a.css>', /loads something from the network/],
    ['{"live":"usage"}', /Only the person/], ['{"kind":"nothing"}', /can’t draw/], ['Hello', /whole HTML page/], ['', /missing/],
    [page('x'.repeat(180_001)), /too long/],
  ] as const) {
    const said = await s.call('save_tile', { name: 'x', content })
    assert.ok(said.error, content.slice(0, 40))
    assert.match(said.text, why)
  }
  assert.ok(!existsSync(join(s.folder, 'tiles')))
  // A link a person can choose loads nothing.
  await s.make('links', '<!doctype html><a href="https://example.com">More</a>')
})

test('no Bot reaches the tiles of another', async (t) => {
  const s = setup(t)
  const theirs = await s.make('garden', page('Wren'), 'wren')
  for (const [name, input] of [['read_tile', { tile: theirs }], ['save_tile', { tile: theirs, name: 'x', content: page('Mine') }]] as const) {
    const said = await s.call(name, input)
    assert.ok(said.error)
    assert.equal(said.text, 'This tile is no longer available.')
  }
  assert.equal(await s.text(theirs), page('Wren'))
  assert.throws(() => s.tiles.file('otto', theirs), says('NOT_FOUND'))
  assert.throws(() => s.save(s.board([s.pin(theirs)])), says('NOT_FOUND'))
  assert.throws(() => s.save(s.board([s.pin(theirs.replace('garden', 'other'), {}, 'wren')])), says('NOT_FOUND'))
  s.save(s.board([s.pin(theirs, {}, 'wren')]))
})

test('a swapped link is never followed', { skip: windows && 'Makes links' }, async (t) => {
  const s = setup(t)
  const secret = join(s.home, 'Documents', 'diary.html')
  mkdirSync(join(s.home, 'Documents'))
  writeFileSync(secret, page('Private'))
  const value = await s.make('a')
  const path = s.tiles.file('otto', value).path
  unlinkSync(path)
  symlinkSync(secret, path)
  await assert.rejects(s.tiles.read({ id: value }), says('NOT_FOUND'))
  assert.throws(() => s.tiles.file('otto', value), says('NOT_FOUND'))
  assert.ok((await s.call('read_tile', { tile: value })).error)
  assert.ok((await s.call('save_tile', { name: 'a', content: page('Over'), tile: value })).error)
  // The whole folder swapped.
  renameSync(join(s.folder, 'tiles'), join(s.folder, 'old'))
  symlinkSync(join(s.home, 'Documents'), join(s.folder, 'tiles'))
  assert.match((await s.call('save_tile', { name: 'diary', content: page('Over') })).text, /leads somewhere else/)
  await assert.rejects(s.tiles.read({ id: value }), says('NOT_FOUND'))
  assert.equal(readFileSync(secret, 'utf8'), page('Private'))
})

test('a file of a chat becomes a tile, by its id or for a window by its words', async (t) => {
  const s = setup(t)
  for (const name of ['report.html', 'quiet.html', 'notes.md']) writeFileSync(join(s.folder, name), page(name))
  const outside = join(s.home, 'out.html')
  writeFileSync(outside, page('Out'))
  for (const path of ['report.html', 'notes.md', outside]) s.wrote(path)
  const { files } = await s.files.list({ sessionKey: main }, true)
  const id = (name: string) => files.find((file) => file.name === name)!.id
  const made = s.tiles.add({ sessionKey: main, id: id('report.html') })
  assert.deepEqual(Object.keys(made), ['value', 'name'])
  assert.equal(made.name, 'report.html')
  assert.deepEqual(await s.tiles.choose('otto', join(s.folder, 'report.html'), main), made)
  assert.deepEqual(await s.tiles.choose('otto', 'report.html'), made)
  assert.throws(() => s.tiles.add({ sessionKey: main, id: id('notes.md') }), says('INVALID_REQUEST'))
  assert.throws(() => s.tiles.add({ sessionKey: main, id: id('out.html') }), says('INVALID_REQUEST', /own folder/))
  assert.throws(() => s.tiles.add({ sessionKey: 'agent:wren:main', id: id('report.html') }), says('NOT_FOUND'))
  await assert.rejects(s.tiles.choose('otto', join(s.folder, 'quiet.html'), main), says('INVALID_REQUEST', /chat that names it/))
  await assert.rejects(s.tiles.choose('otto', outside, main), says('INVALID_REQUEST', /own folder/))
  await assert.rejects(s.tiles.choose('wren', join(s.folder, 'report.html'), main), says('INVALID_REQUEST'))
  // The person's file stays as it is when the Bot changes the tile.
  await s.call('save_tile', { name: 'report', content: page('Newer'), tile: made.value })
  assert.equal(await s.text(made.value), page('Newer'))
  assert.equal(readFileSync(join(s.folder, 'report.html'), 'utf8'), page('report.html'))
})

test('the board never keeps a place on this computer', async (t) => {
  const s = setup(t)
  const value = await s.make('a')
  const link = 'https://example.com/Users/me/plan'
  for (const [wrong, code] of [
    [s.pin('/Users/me/HQ/a.html'), 'INVALID_REQUEST'], [s.pin('~/a.html'), 'INVALID_REQUEST'], [s.pin('file:///Users/me/a.html'), 'INVALID_REQUEST'],
    [s.pin('C:\\Users\\me\\a.html'), 'INVALID_REQUEST'], [s.pin('\\\\server\\share\\a.html'), 'INVALID_REQUEST'], [s.pin('a.html'), 'NOT_FOUND'],
    [s.pin(value, { path: '/Users/me/a.html' }), 'INVALID_REQUEST'], [s.pin(value, { more: { deep: ['~/a'] } }), 'INVALID_REQUEST'],
    [s.pin(value, { sessionId: '/Users/me' }), 'INVALID_REQUEST'], [s.pin(value, { '/Users/me': 1 }), 'INVALID_REQUEST'],
    [s.pin(value, { id: 'otto\u001fother' }), 'INVALID_REQUEST'], [s.pin('https://otto:secret@example.com'), 'NOT_FOUND'],
  ] as const) assert.throws(() => s.save(s.board([wrong])), says(code), JSON.stringify(wrong))
  assert.equal(s.tiles.get({ name: 'pins' }).revision, 0)
  s.save(s.board([s.pin(value, { title: 'See /Users/me/HQ/plan.html today', sessionTitle: '~/Desktop/a b' }), s.pin(link, { kind: 'link' }), s.pin('hq-live://usage/0b8f8f52-24f9-4b67-9d50-1f0b8e4e4d11.tile.json')]))
  const kept = s.tiles.get({ name: 'pins' }).value as any
  assert.equal(kept.data.pins[0].title, 'See plan.html today')
  assert.equal(kept.data.pins[1].value, link)
  assert.ok(!/Users\/me\/HQ|~\//.test(JSON.stringify(kept)))
  const work = { id: '0b8f8f52-24f9-4b67-9d50-1f0b8e4e4d11', profile: 'otto', kind: 'new', page: 'main', size: 'small', sid: main, at: 5 }
  assert.deepEqual(s.save({ v: 1, at: 5, by: 'HQ', data: { open: [work], closed: [] } }, 0, 'tileRequests'), { revision: 1 })
  assert.throws(() => s.save({ v: 1, at: 5, by: 'HQ', data: { open: [{ ...work, sid: '/Users/me' }], closed: [] } }, 1, 'tileRequests'), says('INVALID_REQUEST'))
  assert.throws(() => s.tiles.get({ name: 'secrets' }), says('INVALID_REQUEST'))
})

test('of two writers one hears that the board changed, and nothing is lost', async (t) => {
  const s = setup(t)
  const a = await s.make('a'), b = await s.make('b')
  assert.deepEqual(s.tiles.get({ name: 'pins' }), { value: null, revision: 0 })
  assert.deepEqual(s.save(s.board([s.pin(a)])), { revision: 1 })
  assert.throws(() => s.save(s.board([s.pin(b)])), says('CONFLICT'))
  assert.deepEqual((s.tiles.get({ name: 'pins' }).value as any).data.pins.map((pin: Fields) => pin.value), [a])
  assert.deepEqual(s.save(s.board([s.pin(b), s.pin(a)]), 1), { revision: 2 })
  assert.deepEqual(s.events, [1, 2].map((revision) => ({ event: 'hq.tiles.changed', name: 'pins', revision })))
  for (const wrong of [undefined, -1, 1.5, '2']) assert.throws(() => s.tiles.save({ name: 'pins', value: s.board([]), expectedRevision: wrong }), says('INVALID_REQUEST'))
  for (const wrong of [null, [], {}, { ...s.board([]), v: 2 }, s.board([s.pin(a), s.pin(a)]), s.board([s.pin(a, { size: 'enormous' })])])
    assert.throws(() => s.save(wrong, 2), says('INVALID_REQUEST'), JSON.stringify(wrong))
  assert.throws(() => s.save(s.board([s.pin(a, { extra: 'x'.repeat(60_000) })]), 2), says('INVALID_REQUEST', /too large/))
})

test('a removed phone and a Bot it may not write to end a request before it counts', async (t) => {
  const s = setup(t)
  writeFileSync(join(s.folder, 'report.html'), page('r'))
  s.wrote('report.html')
  const { files } = await s.files.list({ sessionKey: main }, true)
  const left = { here: () => { throw new HostError('FORBIDDEN', 'Gone') }, check() {} }
  const shy = { here() {}, check: (bot: string, sid?: string) => { throw new HostError('FORBIDDEN', bot + ' ' + sid) } }
  assert.throws(() => s.tiles.save({ name: 'pins', value: s.board([]), expectedRevision: 0 }, left), says('FORBIDDEN'))
  assert.throws(() => s.tiles.add({ sessionKey: main, id: files[0].id }, shy), says('FORBIDDEN', /^otto agent:otto:main$/))
  await assert.rejects(s.tiles.read({ id: await s.make('a') }, left), says('FORBIDDEN'))
  assert.equal(s.tiles.get({ name: 'pins' }).revision, 0)
})

test('nothing changes while HQ is read-only', async (t) => {
  const s = setup(t)
  const value = await s.make('a')
  s.state.readOnly = true
  assert.throws(() => s.save(s.board([])), says('READ_ONLY'))
  assert.throws(() => s.tiles.own('otto', join(s.folder, 'tiles', 'a.html')), says('READ_ONLY'))
  for (const tile of [undefined, value]) {
    const said = await s.call('save_tile', { name: 'a', content: page('b'), tile })
    assert.ok(said.error)
    assert.match(said.text, /read-only/)
  }
  assert.equal(await s.text(value), page('a'))
  assert.equal(s.store.db.prepare('SELECT count(*) n FROM tile_files').get()!.n, 1)
})

test('the tiles of a deleted Bot stay on the board and open nothing', async (t) => {
  const s = setup(t)
  const value = await s.make('garden', page('Wren'), 'wren')
  s.save(s.board([s.pin(value, {}, 'wren')]))
  s.store.db.prepare('DELETE FROM bots WHERE id=?').run('wren')
  s.tiles.removeBot('wren')
  await assert.rejects(s.tiles.read({ id: value }), says('NOT_FOUND'))
  // Others can still be moved around it, and it can be taken away.
  assert.deepEqual(s.save(s.board([s.pin(value, {}, 'wren'), s.pin(await s.make('a'))]), 1), { revision: 2 })
  s.save(s.board([]), 2)
  assert.throws(() => s.save(s.board([s.pin(value, {}, 'wren')]), 3), says('NOT_FOUND'))
})

test('a large tile comes in pieces that belong together', async (t) => {
  const s = setup(t)
  const path = join(s.folder, 'big.html')
  writeFileSync(path, page('x'.repeat(0.75 * 1024 * 1024)))
  const { value } = s.tiles.own('otto', path)
  const one = await s.tiles.read({ id: value })
  assert.equal(one.next, 1024 * 1024)
  const two = await s.tiles.read({ id: value, offset: one.next, revision: one.revision })
  assert.equal(two.next, null)
  await assert.rejects(s.tiles.read({ id: value, offset: 1 }), says('INVALID_REQUEST'))
  await assert.rejects(s.tiles.read({ id: value, small: true }), says('INVALID_REQUEST'))
  writeFileSync(path, page('changed'))
  await assert.rejects(s.tiles.read({ id: value, offset: one.next, revision: one.revision }), says('CONFLICT'))
})
