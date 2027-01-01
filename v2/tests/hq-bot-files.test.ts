import assert from 'node:assert/strict'
import { appendFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { BotFiles, linksIn } from '../electron/hqHost/botFiles'
import { hqFile } from '../electron/hqHost/files'
import { HostStore } from '../electron/hqHost/store'
import { HostError, type HostMessage, type ShrinkPicture } from '../electron/hqHost/types'
import type { HQChatFile } from '../src/shared/hqHost'

const main = 'agent:otto:main'
const side = 'agent:otto:hq-side'
const MiB = 1024 * 1024
const says = (code: string, words: RegExp) => (error: unknown) => error instanceof HostError && error.code === code && words.test(error.message)

function setup(t: TestContext, shrink?: ShrinkPicture) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hq-bot-files-')))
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
  store.addChat({ sid: side, bot: 'otto', kind: 'side' }, 1)
  const files = new BotFiles({ store, home, dataDir, platform: 'darwin', shrink })
  let n = 0
  const add = (sid: string, row: Partial<HostMessage>) => store.addMessage(sid, { id: 'm-' + ++n, role: 'assistant', at: n * 1000, run: 'r1', text: '', ...row } as never)
  /** A call and how it ended. Without an end it is still running, or HQ quit. */
  const call = (name: string, input: unknown, end: 'ok' | 'error' | 'none' = 'ok', sid = main) => {
    const id = 'c' + ++n
    add(sid, { calls: [{ id, name, input }] })
    if (end !== 'none') add(sid, { role: 'tool', text: 'done', call: { id, name, ...(end === 'error' ? { error: true } : {}) } } as never)
  }
  const put = (path: string, text: string | Buffer = 'Made up') => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, text), path)
  const list = async (sid = main) => (await files.list({ sessionKey: sid }, true)).files
  const named = async (name: string, sid = main) => (await list(sid)).find((file) => file.name === name)!
  const read = (file: Pick<HQChatFile, 'id'>, more = {}, here = () => {}) => files.read({ sessionKey: main, id: file.id, ...more }, { here })
  return { home, dataDir, store, folder: folders.otto, folders, files, add, call, put, list, named, read }
}

test('a chat’s files are what its Bot made or named and what the person sent', async (t) => {
  const s = setup(t)
  const { folder, put, call, add } = s
  put(join(folder, 'plan.md'))
  put(join(folder, 'a.txt')); put(join(folder, 'b.txt')); put(join(folder, 'c.md')); put(join(folder, 'd.ipynb')); put(join(folder, 'e.md'))
  for (const name of ['failed.txt', 'running.txt', 'removed.txt', 'looked.txt', 'quiet.txt']) put(join(folder, name))
  put(join(folder, 'my pic.png')); put(join(folder, '.hq/attachments/x/list.pdf'))
  call('write_file', { path: 'plan.md', content: 'x' })
  call('edit_files', { changes: [{ path: join(folder, 'a.txt'), kind: 'update' }, { path: join(folder, 'removed.txt'), kind: 'delete' }, { path: 'b.txt', kind: 'add' }] })
  call('Write', { file_path: join(folder, 'c.md') })
  call('NotebookEdit', { notebook_path: join(folder, 'd.ipynb') })
  call('Edit', { file_path: join(folder, 'e.md') })
  call('write_file', { path: 'failed.txt' }, 'error')
  call('write_file', { path: 'running.txt' }, 'none')
  call('read_file', { path: 'looked.txt' })
  call('write_file', { path: 'vanished.txt' })
  add(main, { role: 'user', files: [{ name: 'Shopping.pdf', mime: 'application/pdf', size: 7, path: join(folder, '.hq/attachments/x/list.pdf') }] as never })
  add(main, { text: `Here is [your plan](${folder}/plan.md) and [a picture](<${folder}/my pic.png>) ![same](${folder}/my%20pic.png). I also made a.txt, not xa.txt.` })
  add(main, { id: 'notice-1', text: `[x](${folder}/quiet.txt)` })

  const files = await s.list()
  assert.deepEqual(files.map((file) => [file.name, file.kind, file.state]).sort(), [
    ['Shopping.pdf', 'sent', 'ok'], ['a.txt', 'made', 'ok'], ['b.txt', 'made', 'ok'], ['c.md', 'made', 'ok'], ['d.ipynb', 'made', 'ok'], ['e.md', 'made', 'ok'],
    ['my pic.png', 'named', 'ok'], ['plan.md', 'made', 'ok'], ['vanished.txt', 'made', 'missing'],
  ])
  assert.deepEqual(files.map((file) => file.at), files.map((file) => file.at).sort((a, b) => b - a))
  const plan = files.find((file) => file.name === 'plan.md')!
  assert.ok(plan.written.includes(folder + '/plan.md'))
  assert.match(plan.id, /^f-[0-9a-f]{32}$/)
  assert.deepEqual([plan.sessionKey, plan.agentId, plan.size, plan.picture], [main, 'otto', 7, false])
  assert.equal(files.find((file) => file.name === 'my pic.png')!.picture, true)
  assert.deepEqual(files.find((file) => file.name === 'a.txt')!.written, ['a.txt'])
  assert.deepEqual(files.find((file) => file.name === 'b.txt')!.written, [])
  assert.ok(files.every((file) => !('path' in file)))
  assert.equal((await s.files.list({ sessionKey: main }, false)).files.find((file) => file.id === plan.id)!.path, join(folder, 'plan.md'))

  // The other chats of a Bot, and never those of another one.
  call('write_file', { path: 'plan.md' }, 'ok', side)
  const all = (await s.files.list({ agentId: 'otto' }, true)).files
  assert.equal(all.length, files.length + 1)
  assert.notEqual(all.find((file) => file.sessionKey === side)!.id, plan.id)
  assert.deepEqual((await s.files.list({ agentId: 'wren' }, true)).files, [])
  for (const wrong of [{}, { sessionKey: main, agentId: 'otto' }]) await assert.rejects(s.files.list(wrong, true), says('INVALID_REQUEST', /./))
  await assert.rejects(s.files.list({ sessionKey: 'agent:otto:nowhere' }, true), says('NOT_FOUND', /./))
  await assert.rejects(s.files.list({ agentId: 'nobody' }, true), says('NOT_FOUND', /./))
})

test('at most 200, and says that there are more', async (t) => {
  const s = setup(t)
  for (let i = 0; i < 205; i++) s.call('write_file', { path: `n${i}.txt` })
  const { files, more } = await s.files.list({ sessionKey: main }, true)
  assert.deepEqual([files.length, more, files[0].name], [200, true, 'n204.txt'])
})

test('outside its folder only what the Bot wrote there itself, and private places never', async (t) => {
  const s = setup(t)
  const { home, folder, put, call, add } = s
  const outside = put(join(home, 'Documents', 'letter.txt'))
  const onlyNamed = put(join(home, 'Documents', 'diary.md'))
  symlinkSync(onlyNamed, join(folder, 'link.md'))
  symlinkSync(join(home, 'Documents'), join(folder, 'away'))
  symlinkSync(onlyNamed, join(home, 'Documents', 'way.md'))
  const never = [
    onlyNamed, join(folder, 'link.md'), join(folder, 'away', 'diary.md'), join(home, 'Documents', 'way.md'), put(join(folder, '.env')), put(join(home, '.ssh', 'id_ed25519')),
    join(s.dataDir, 'host.db'), folder, home, 'https://example.com/a.txt', '//server.example.com/share/a.txt',
  ]
  add(main, { text: never.map((path) => `[x](${path})`).join(' ') })
  for (const path of never.slice(1).filter((path) => !path.startsWith('https:'))) call('write_file', { path })
  call('Write', { file_path: outside })
  assert.deepEqual((await s.list()).map((file) => file.name), ['letter.txt'])
  assert.equal(Buffer.from((await s.read(await s.named('letter.txt'))).data as string, 'base64').toString(), 'Made up')
  // A file elsewhere that is gone is not even mentioned.
  unlinkSync(outside)
  assert.deepEqual(await s.list(), [])
})

test('a file comes in pieces that belong together', async (t) => {
  const s = setup(t)
  const bytes = Buffer.alloc(2.5 * MiB, 'peas ')
  const path = s.put(join(s.folder, 'big.bin'), bytes)
  s.call('write_file', { path: 'big.bin' })
  const file = await s.named('big.bin')
  const parts: Buffer[] = []
  let reply = await s.read(file)
  assert.deepEqual([reply.id, reply.name, reply.size, reply.offset, reply.next], [file.id, 'big.bin', bytes.length, 0, MiB])
  for (;;) {
    parts.push(Buffer.from(reply.data as string, 'base64'))
    if (reply.next === null) break
    reply = await s.read(file, { offset: reply.next, revision: reply.revision })
  }
  assert.ok(Buffer.concat(parts).equals(bytes) && parts.length === 3)
  for (const wrong of [{ offset: 5 }, { revision: reply.revision }, { offset: -1, revision: reply.revision }, { offset: '1', revision: reply.revision }, { offset: 1.5, revision: reply.revision }])
    await assert.rejects(s.read(file, wrong), says('INVALID_REQUEST', /./), JSON.stringify(wrong))
  // Changed between two pieces.
  appendFileSync(path, '!')
  await assert.rejects(s.read(file, { offset: MiB, revision: reply.revision }), says('CONFLICT', /^This file changed while it was opening\. Try again\.$/))

  s.put(join(s.folder, 'empty.txt'), '')
  s.call('write_file', { path: 'empty.txt' })
  const empty = await s.read(await s.named('empty.txt'))
  assert.deepEqual([empty.data, empty.next, empty.size], ['', null, 0])
})

test('too large, gone, not a picture, and an id of another chat', async (t) => {
  const s = setup(t)
  s.put(join(s.folder, 'most.bin'), Buffer.alloc(20 * MiB))
  s.put(join(s.folder, 'more.bin'), Buffer.alloc(20 * MiB + 1))
  for (const path of ['most.bin', 'more.bin', 'gone.txt']) s.call('write_file', { path })
  assert.deepEqual([(await s.named('most.bin')).state, (await s.named('more.bin')).state], ['ok', 'tooLarge'])
  await assert.rejects(s.read(await s.named('more.bin')), says('INVALID_REQUEST', /^This file is larger than 20 MB\. Open it on your Mac\.$/))
  await assert.rejects(s.read(await s.named('gone.txt')), says('NOT_FOUND', /^This file is no longer there\.$/))
  await assert.rejects(s.read(await s.named('most.bin'), { small: true }), says('INVALID_REQUEST', /^This picture can’t be shown here\.$/))
  s.put(join(s.folder, 'mine.txt'))
  s.call('write_file', { path: 'mine.txt' }, 'ok', side)
  const other = await s.named('mine.txt', side)
  for (const id of [other.id, 'f-' + '0'.repeat(32), '', join(s.folder, 'mine.txt')])
    await assert.rejects(s.read({ id }), says('NOT_FOUND', /^This file is no longer in this chat\.$/), id)
  await assert.rejects(s.files.read({ sessionKey: 'agent:wren:main', id: other.id }), says('NOT_FOUND', /./))
})

test('small copies of pictures', async (t) => {
  const asked: number[] = []
  const s = setup(t, async (picture, edge) => {
    asked.push(edge)
    assert.ok(picture.data, 'the bytes that were read, never the place')
    return { data: Buffer.from('small'), mime: 'image/jpeg' }
  })
  s.put(join(s.folder, 'garden.png'), Buffer.alloc(3 * MiB))
  s.call('write_file', { path: 'garden.png' })
  const file = await s.named('garden.png')
  const copy = await s.read(file, { small: true, offset: 7 })
  assert.deepEqual([copy.mime, copy.small, Buffer.from(copy.data as string, 'base64').toString(), copy.size, copy.name], ['image/jpeg', true, 'small', 3 * MiB, 'garden.png'])
  await s.read(file, { small: true })
  assert.deepEqual(asked, [1600])
  // Without a smaller copy it would hold up everything else.
  const plain = setup(t)
  plain.put(join(plain.folder, 'garden.png'), Buffer.alloc(3 * MiB))
  plain.call('write_file', { path: 'garden.png' })
  await assert.rejects(plain.read(await plain.named('garden.png'), { small: true }), says('INVALID_REQUEST', /can’t be shown here/))
})

test('swapped while it is read, a file never becomes another one', async (t) => {
  const s = setup(t)
  const secret = s.put(join(s.home, 'diary.md'), 'My secret')
  const path = join(s.folder, 'poem.txt')
  const reset = () => (rmSync(path, { force: true }), s.put(path, 'Roses'))
  reset()
  s.call('write_file', { path: 'poem.txt' })
  const file = await s.named('poem.txt')
  const inner = s.files as unknown as { bytes(...args: unknown[]): Promise<unknown>; isHere(real: string, path: string): boolean }
  const swaps = { link: () => (unlinkSync(path), symlinkSync(secret, path)), other: () => (writeFileSync(path + '.new', 'Other'), renameSync(path + '.new', path)), hard: () => (unlinkSync(path), linkSync(secret, path)) }
  for (const [what, swap] of Object.entries(swaps)) {
    // Between the check and the opening.
    reset()
    const bytes = inner.bytes
    if (what === 'link') {
      inner.bytes = function (...args) { swap(); return bytes.apply(this, args) }
      await assert.rejects(s.read(file), HostError, what)
      inner.bytes = bytes
    }
    // Between the opening and the end of the reading.
    reset()
    const isHere = inner.isHere
    let done = false
    inner.isHere = function (...args) {
      const answer = isHere.apply(this, args)
      if (!done && args[0] === path) (done = true), swap()
      return answer
    }
    await assert.rejects(s.read(file, { offset: 0, revision: (await (async () => { done = true; const { revision } = await s.read(file); done = false; return revision })()) }), HostError, what)
    inner.isHere = isHere
  }
  // Right after.
  reset()
  await assert.rejects(s.read(file, {}, swaps.link), says('NOT_FOUND', /no longer in this chat/))
  // A folder on the way.
  s.put(join(s.folder, 'sub', 'diary.md'), 'Harmless')
  s.call('write_file', { path: 'sub/diary.md' })
  const deep = await s.named('diary.md')
  const bytes = inner.bytes
  inner.bytes = function (...args) {
    rmSync(join(s.folder, 'sub'), { recursive: true })
    symlinkSync(s.home, join(s.folder, 'sub'))
    return bytes.apply(this, args)
  }
  await assert.rejects(s.read(deep), HostError)
  inner.bytes = bytes
})

test('a window opens a file of the list by its id', async (t) => {
  const s = setup(t)
  const path = s.put(join(s.folder, 'plan.md'), '# Plan')
  s.call('write_file', { path: 'plan.md' })
  const { id } = await s.named('plan.md')
  const shown: string[] = []
  const open = (more: object) => hqFile({ profile: 'otto', sid: main, action: 'preview', ...more }, {
    bots: { file: () => assert.fail(), botFolder: () => assert.fail(), chatFile: (_, sid, id) => s.files.find(sid, id), tiles: undefined as never },
    chat: { mentions: () => assert.fail('an id needs no name in the text') }, reveal: (path) => void shown.push(path),
    files: { inspectTile: async (_path, _whole, folder) => ({ name: 'plan.md', data: folder } as never) },
  })
  assert.deepEqual(await open({ id }), { name: 'plan.md', data: s.folder, path })
  await open({ id, action: 'reveal' })
  assert.deepEqual(shown, [path])
  await assert.rejects(open({ id: 'f-1' }))
  for (const wrong of [{}, { id, path }, { id: '' }, { id: 7 }]) await assert.rejects(open(wrong), /chat that names it/)
})

test('links are found in one pass, the same ones as before', async (t) => {
  const pattern = (text: string) => [...text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)].map(([, place]) => place)
  let seed = 7
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  let links = 0
  for (let i = 0; i < 40_000; i++) {
    const text = Array.from({ length: random(24) }, () => ['[', ']', '(', ')', '](', 'a', '\n', '[b](', ' '][random(9)]).join('')
    const expected = pattern(text)
    links += expected.length
    assert.deepEqual(linksIn(text), expected, JSON.stringify(text))
  }
  assert.ok(links > 5000)
  // Half a megabyte of brackets that never close, in each of the ways that could be slow.
  const s = setup(t)
  for (const part of ['[', '[](', '[](a\n', '](', '[a](b'] ) s.add(main, { text: part.repeat(Math.ceil(500_000 / part.length)) })
  s.put(join(s.folder, 'plan.md'))
  s.add(main, { text: `[plan](${s.folder}/plan.md)` })
  const start = performance.now()
  assert.deepEqual((await s.list()).map((file) => file.name), ['plan.md'])
  assert.ok(performance.now() - start < 2000)
})
