import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Files } from '../electron/files'
import { BotFiles } from '../electron/hqHost/botFiles'
import { HostStore } from '../electron/hqHost/store'
import { HostTiles } from '../electron/hqHost/tiles'
import type { Fields } from '../electron/hqHost/types'
import { hqTiles } from '../electron/hqTiles'
import { configurationResults } from '../src/settingsSearch'
import { canOpenWork } from '../src/shared/availability'
import { hqTile, splitTiles } from '../src/shared/hqTile'
import { newHQTile } from '../src/shared/hqTileMaking'
import { emptyThread, eventIn } from '../src/shared/messages'
import { tileFiles } from '../src/shared/tileFiles'
import { changeTilePrompt, duplicateTilePrompt, pagePath, tileActionPrompt, tileTurn } from '../src/shared/tileMaking'
import { askedWords } from '../src/shared/tileRequests'
import type { TileBoard, TileChange } from '../src/shared/tiles'
import type { HostInfo, Message } from '../src/shared/types'
import { windows } from './support/platform'

const tile = 'hq-tile:t-' + 'a'.repeat(32) + '/weekly.html'
const other = 'hq-tile:t-' + 'b'.repeat(32) + '/tasks.tile.json'
const page = (words: string) => `<!doctype html><title>${words}</title><p>${words}</p>`
const main = (bot: string) => `agent:${bot}:main`

function setup(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hq-own-tiles-')))
  const dataDir = join(home, 'data', 'hq-host')
  const store = new HostStore(dataDir)
  t.after(() => {
    store.close()
    rmSync(home, { recursive: true, force: true })
  })
  const bots = ['otto', 'wren']
  const folder = (bot: string) => join(home, 'HQ', 'Bots', bot)
  for (const id of bots) {
    mkdirSync(folder(id), { recursive: true })
    store.addBot({ id, name: id, instructions: '', access: 'ask', folder: folder(id) }, 1)
    store.addChat({ sid: main(id), bot: id, kind: 'main' }, 1)
  }
  const state = { readOnly: false }
  const files = new BotFiles({ store, home, dataDir, platform: process.platform })
  const host = new HostTiles({
    store, home, dataDir, platform: process.platform, files,
    readOnly: () => state.readOnly, emit() {},
  })
  const answers: Record<string, (params: Fields) => Fields> = {}
  const asked: Fields[] = []
  const window = () => hqTiles({
    tiles: () => host, bots: () => bots, files: new Files(join(home, 'files')),
    ask: async (profile, method, params) => {
      asked.push({ profile, method, ...params })
      return answers[method](params)
    },
  })
  const ops = window()
  const make = async (name: string, bot = 'otto', content = page(name)) => {
    const { text } = await host.tools({ bot }).find((tool) => tool.name === 'save_tile')!
      .run({ name, content }, { id: 'c', signal: new AbortController().signal, progress() {} })
    return text.split('MEDIA:')[1]
  }
  const list = () => ops.tiles({ action: 'list' })
  const change = async (what: TileChange, from?: TileBoard, by = ops) => {
    const { at, revision } = from ?? (await list())
    return by.tiles({ ...what, at, expectedRevision: revision })
  }
  const pin = (value: string, profile = 'otto'): TileChange =>
    ({ action: 'pin', profile, value, link: false, title: '', page: 'main', size: 'small', sessionId: main(profile), sessionTitle: 'Chat' })
  /** A page the Bot wrote with its own file tool and named in this chat. */
  const wrote = (path: string, bot = 'otto') => {
    writeFileSync(join(folder(bot), path), page(path))
    const n = String(Math.random())
    store.addMessage(main(bot), { id: 'm' + n, role: 'assistant', at: 1, run: 'r', text: 'See ' + path, calls: [{ id: n, name: 'write_file', input: { path } }] } as never)
    store.addMessage(main(bot), { id: 'o' + n, role: 'tool', at: 2, run: 'r', text: 'done', call: { id: n, name: 'write_file' } } as never)
  }
  return { home, store, files, host, state, bots, folder, answers, asked, window, ops, make, list, change, pin, wrote }
}

test('a tile a Bot made is pinned, named, drawn, moved and taken off, and no place on this computer is in the board', async (t) => {
  const s = setup(t)
  assert.deepEqual((await s.list()).pins, [])
  const [first, second] = [await s.make('Garden week'), await s.make('Seeds', 'otto', '{"title":"Seeds left","kind":"metric","value":"4"}')]
  await s.change(s.pin(first))
  let board = await s.change(s.pin(second))
  assert.deepEqual(board.pins.map((pin) => pin.value), [second, first])
  assert.deepEqual((await s.list()).pins.map((pin) => pin.pageTitle), ['Seeds left', 'Garden week'])
  assert.deepEqual(board.ownerIds, ['otto', 'wren'])
  board = await s.change({ action: 'move', id: board.pins[0].id, target: board.pins[1].id })
  assert.deepEqual(board.pins.map((pin) => pin.value), [first, second])
  board = await s.change({ action: 'page', name: 'Garden' })
  board = await s.change({ action: 'edit', id: board.pins[0].id, title: 'This week', size: 'large', page: board.pages[1].id })
  const [html, json] = await Promise.all(['garden-week', 'seeds'].map((name) => {
    const { profile, id } = board.pins.find((pin) => pin.value.includes(name))!
    return s.ops.tilePreview({ profile, id })
  }))
  assert.match(JSON.stringify(html), /Garden week/)
  assert.match(JSON.stringify(json), /Seeds left/)
  for (const shown of [board, html, json, s.host.get({ name: 'pins' })]) assert.ok(!JSON.stringify(shown).includes(s.home))
  board = await s.change({ action: 'unpin', id: board.pins[0].id })
  assert.equal(board.pins.length, 1)
  // Another window reads the same board.
  assert.deepEqual((await s.window().tiles({ action: 'list' })).pins, board.pins)
})

test('a page named in a chat gets a tile name first; one of another Bot, a link out and a file nobody named do not', async (t) => {
  const s = setup(t)
  s.wrote('plan.html')
  const board = await s.change(s.pin('plan.html'))
  assert.match(board.pins[0].value, /^hq-tile:t-[0-9a-f]{32}\/plan\.html$/)
  await assert.rejects(s.change(s.pin('plan.html')), /already has a tile/)
  writeFileSync(join(s.folder('otto'), 'quiet.html'), page('quiet'))
  await assert.rejects(s.change(s.pin('quiet.html')))
  // The list of a Bot's files names each by an id.
  s.wrote('beds.html')
  const { files } = await s.files.list({ agentId: 'otto' }, false)
  const { id: listed } = files.find((file) => file.name === 'beds.html')!
  assert.match((await s.change(s.pin(listed))).pins[0].value, /\/beds\.html$/)
  await assert.rejects(s.change(s.pin(listed, 'wren')))
  const theirs = await s.make('wrens', 'wren')
  await assert.rejects(s.change(s.pin(theirs)), /no longer available/)
  assert.equal((await s.list()).pins.length, 2)
  if (windows) return
  writeFileSync(join(s.home, 'private.html'), page('private'))
  unlinkSync(join(s.folder('otto'), 'plan.html'))
  symlinkSync(join(s.home, 'private.html'), join(s.folder('otto'), 'plan.html'))
  const { profile, id } = board.pins[0]
  await assert.rejects(s.ops.tilePreview({ profile, id }), (error: Error) => !error.message.includes(s.home))
})

test('two windows cannot undo each other, and HQ that is read-only keeps the board as it is', async (t) => {
  const s = setup(t)
  const [first, second] = [await s.make('One'), await s.make('Two')]
  const old = await s.list()
  await s.change(s.pin(first), old)
  await assert.rejects(s.change(s.pin(second), old, s.window()), /changed on another device/)
  // Between reading the board and saving it, a phone was faster.
  const board = await s.list()
  const get = s.host.get.bind(s.host)
  s.host.get = (params) => {
    const doc = get(params)
    s.host.get = get
    const value = structuredClone(doc.value) as Fields
    s.host.save({ name: 'pins', value: { ...value, at: Date.now() + 5 }, expectedRevision: doc.revision })
    return doc
  }
  await assert.rejects(s.change(s.pin(second), board), /changed on another device/)
  assert.equal((await s.list()).pins.length, 1)
  s.state.readOnly = true
  await assert.rejects(s.change(s.pin(second)), /read-only/)
  assert.equal((await s.list()).pins.length, 1)
})

test('the board outlives its last Bot', async (t) => {
  const s = setup(t)
  await s.change(s.pin(await s.make('One')))
  s.bots.length = 0
  const board = await s.list()
  assert.equal(board.pins.length, 1)
  assert.deepEqual(board.ownerIds, [])
})

test('live tiles count HQ’s own numbers and read the Bot’s own schedules', async (t) => {
  const s = setup(t)
  s.answers['hq.usage.get'] = () => ({ days: 7, daily: [{ day: '2026-12-30', input: 30, output: 12, messages: 2 }], models: [], bots: [], total: { input: 30, output: 12, messages: 2, chats: 1 } })
  s.answers['cron.list'] = ({ offset }) => offset
    ? { jobs: [{ id: 'b', name: 'Water', enabled: false, state: {} }], hasMore: false }
    : { jobs: [{ id: 'a', name: 'Weekly plan', enabled: true, state: { nextRunAtMs: 1_800_000_000_000, lastStatus: 'ok' } }], hasMore: true }
  const live = (source: 'usage' | 'jobs') => s.change({ action: 'live', source, profile: 'otto', title: '', page: 'main', size: 'medium' })
  const { pins: [usage] } = await live('usage')
  const shown = await s.ops.tilePreview(usage) as Fields
  assert.deepEqual(shown.usage, { days: 7, daily: [{ input: 30, output: 12 }], total: { input: 30, output: 12, sessions: 1 } })
  assert.deepEqual(s.asked, [{ profile: 'otto', method: 'hq.usage.get', agentId: 'otto', days: 7 }])
  const { pins: [jobs] } = await live('jobs')
  const { jobs: rows } = await s.ops.tilePreview(jobs) as unknown as { jobs: Fields[] }
  assert.deepEqual(rows.map((row) => [row.name, row.state, row.next_run_at]), [['Weekly plan', 'scheduled', '2027-01-15T08:00:00.000Z'], ['Water', 'paused', undefined]])
})

test('requests that wait are kept with the board', async (t) => {
  const s = setup(t)
  const item = { id: crypto.randomUUID(), profile: 'otto', kind: 'new' as const, page: 'main', size: 'small' as const, sid: 'agent:otto:tile', at: Date.now() }
  await s.ops.tileWork({ action: 'add', item })
  assert.match(JSON.stringify(s.host.get({ name: 'tileRequests' }).value), new RegExp(item.id))
})

test('a reply’s tile lines become its files, unless they are an example', () => {
  assert.deepEqual(splitTiles(`Here it is.\n\nMEDIA:${tile}`), { text: 'Here it is.', values: [tile] })
  assert.deepEqual(splitTiles(`Two.\nMEDIA:${tile}\n\`MEDIA:${other}\`\nMEDIA:${tile}`).values, [tile, other])
  for (const text of ['```\nMEDIA:' + tile + '\n```', 'Write MEDIA:' + tile + ' last.', 'MEDIA:/Users/me/a.html'])
    assert.deepEqual(splitTiles(text), { text, values: [] })
  const event = (openclaw: boolean) => ({ kind: 'event' as const, profile: 'otto', type: 'message.complete', sid: 's', payload: { text: `Done.\n\nMEDIA:${tile}`, openclaw, status: 'complete' } })
  const row = eventIn(emptyThread('otto'), event(true) as never).rows.at(-1)!
  assert.equal(row.text, 'Done.')
  assert.deepEqual(row.files?.map((file) => file.path), [tile])
  assert.equal(tileFiles(row).length, 1)
})

test('what is asked of an own Bot names its tile and can be read back; Hermes’ words stay', () => {
  const texts = {
    new: newHQTile('open orders\n\nand late ones', '', 'auto'),
    change: changeTilePrompt(tile, 'make it blue'),
    duplicate: duplicateTilePrompt(tile, 'Weekly', 'last month', 'small'),
  }
  assert.equal(askedWords('new', texts.new), 'open orders\n\nand late ones')
  assert.equal(askedWords('change', texts.change), 'make it blue')
  assert.equal(askedWords('duplicate', texts.duplicate), 'last month')
  for (const text of [...Object.values(texts), tileActionPrompt(tile, 'Weekly', 'Next')]) {
    assert.match(text, /save_tile/)
    assert.doesNotMatch(text, /hermes|skill|\/absolute|check_tile/i)
  }
  assert.match(changeTilePrompt('/Users/me/a.html', 'x'), /hermes-hq-push:dashboard-tile/)
  assert.equal(pagePath(`Done.\nMEDIA:${other}`), other)
  assert.equal(pagePath('MEDIA:/Users/me/a.html'), '/Users/me/a.html')
  assert.equal(pagePath('MEDIA:/Users/me/a.tile.json'), undefined)
  const rows = (path: string) => [
    { id: '1', role: 'user', text: 'Make it.\nTile request r', time: 1 },
    { id: '2', role: 'assistant', text: 'Done.', time: 2, files: [{ name: 'x', path, mime: '', id: 'f', bytes: 0 }] },
  ] as Message[]
  assert.equal(JSON.stringify(tileTurn(rows(other), 'r')).includes(other), true)
  assert.equal(JSON.stringify(tileTurn(rows('/Users/me/a.tile.json'), 'r')).includes('/Users/me'), false)
})

test('Tiles shows only where HQ keeps a board', () => {
  const host = (tiles: boolean) => ({ mode: 'remote', engine: 'openclaw', harness: 'hq', hqCan: { tiles } }) as unknown as HostInfo
  assert.equal(canOpenWork(host(true), 'tiles'), true)
  assert.equal(canOpenWork(host(false), 'tiles'), false)
  assert.equal(canOpenWork({ mode: 'remote', engine: 'openclaw', harness: 'openclaw' } as unknown as HostInfo, 'tiles'), false)
  assert.equal(canOpenWork({ mode: 'local' } as unknown as HostInfo, 'tiles'), true)
  const found = (tiles: boolean) => configurationResults('dashboard', host(tiles)).some((result) => result.work === 'tiles')
  assert.deepEqual([found(true), found(false)], [true, false])
  assert.ok(hqTile(tile))
})
