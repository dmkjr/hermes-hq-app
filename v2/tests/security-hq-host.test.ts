import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { decide, isPrivate, lexical, locate, namesOwnData, place, realRules, visible, type Action, type Decision, type Rules } from '../electron/hqHost/policy'
import { sandboxReady } from '../electron/hqHost/shell'
import { hostTools } from '../electron/hqHost/tools'
import type { ApprovalAnswer, ApprovalAsk, HQAccess } from '../electron/hqHost/types'
import { readPage, type PageReader } from '../electron/hqHost/web'
import { publicAddress, publicPart } from '../electron/linkPreview'
import { windows } from './support/platform'

const posix = { skip: windows && 'Links need extra rights on Windows' }
const mac = { skip: process.platform !== 'darwin' && 'The sandbox is part of macOS' }
const levels: HQAccess[] = ['ask', 'folder', 'full']

function bench(t: TestContext, access: HQAccess = 'folder', answer: ApprovalAnswer | (() => ApprovalAnswer) = 'deny', sandbox = false, fetchPage?: PageReader) {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hq-safe-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'me'), folder = path.join(home, 'otto'), dataDir = path.join(home, 'Library', 'HQ', 'hq-host')
  for (const dir of [folder, dataDir, path.join(home, '.ssh'), path.join(home, 'docs')]) mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dataDir, 'host.db'), 'HQDATA')
  writeFileSync(path.join(home, '.ssh', 'id'), 'SSHKEY')
  writeFileSync(path.join(home, 'docs', 'a.txt'), 'PRIVATE')
  const asks: ApprovalAsk[] = []
  const guard = { access, approve: async (ask: ApprovalAsk) => { asks.push(ask); return typeof answer === 'function' ? answer() : answer }, question: async () => undefined }
  const tools = hostTools({ home, dataDir, env: { ...process.env, SHELL: process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh' }, platform: process.platform, sandbox: async () => sandbox, fetchPage })({
    bot: 'otto', sid: 's', run: 'r', folder, guard, memory: { read: () => '', write() {} },
  })
  const run = (name: string, input: unknown, signal = new AbortController().signal) => tools.find((tool) => tool.name === name)!.run(input, { id: 'c', signal, progress() {} })
  const rules = realRules({ home, folder, dataDir, platform: process.platform })
  return { home, folder, dataDir, asks, run, rules, file: (name: string) => path.join(folder, name) }
}

const fake: Rules = { home: '/Users/me', dataDir: '/Users/me/Library/Application Support/HQ/hq-host', folder: '/Users/me/HQ/Bots/otto', platform: 'darwin' }
const at = (target: string, rules = fake) => place(target, rules)

describe('the access table', () => {
  const inside = at('/Users/me/HQ/Bots/otto/a.txt'), elsewhere = at('/Users/me/docs/a.txt'), folder = at(fake.folder)
  const row = (action: Action) => levels.map((access) => decide(access, action, fake).do)
  test('every row, at every level', () => {
    for (const type of ['read', 'list', 'search'] as const) {
      assert.deepEqual(row({ type, place: inside }), ['allow', 'allow', 'allow'])
      assert.deepEqual(row({ type, place: elsewhere }), ['ask', 'ask', 'allow'])
    }
    assert.deepEqual(row({ type: 'write', place: inside, exists: true, change: '' }), ['ask', 'allow', 'allow'])
    assert.deepEqual(row({ type: 'write', place: elsewhere, exists: true, change: '' }), ['ask', 'ask', 'allow'])
    assert.deepEqual(row({ type: 'command', command: 'ls', cwd: folder, sandbox: true }), ['ask', 'allow', 'allow'])
    assert.deepEqual(row({ type: 'command', command: 'ls', cwd: folder, sandbox: false }), ['ask', 'ask', 'allow'])
    assert.deepEqual(row({ type: 'command', command: 'ls', cwd: folder, sandbox: true, outside: true }), ['ask', 'ask', 'allow'])
    assert.deepEqual(row({ type: 'command', command: 'ls', cwd: elsewhere, sandbox: true }), ['ask', 'ask', 'allow'])
    assert.deepEqual(row({ type: 'page', url: new URL('https://example.com/') }), ['ask', 'allow', 'allow'])
    const held = decide('folder', { type: 'command', command: 'ls', cwd: folder, sandbox: true }, fake)
    assert.deepEqual(held, { do: 'allow', sandbox: true })
  })
  test('private places ask, even in its own folder', () => {
    for (const target of ['/Users/me/.ssh/id', '/Users/me/.SSH/id', '/Users/me/Library/Keychains/x', '/Users/me/.codex/auth.json', '/Users/me/.claude/x', '/Users/me/HQ/Bots/otto/.ssh/config', '/Library/Keychains/x', '/Volumes/disk/id_ed25519'])
      assert.deepEqual([at(target).private, ...row({ type: 'read', place: at(target) })], [true, 'ask', 'ask', 'allow'], target)
    assert.equal(isPrivate('/Users/me/Library/Mobile Documents/x', fake), false)
    // A Bot working in the whole home folder.
    const wide = { ...fake, folder: fake.home }
    assert.equal(decide('folder', { type: 'write', place: at('/Users/me/.zsh_history', wide), exists: true, change: '' }, wide).do, 'ask')
    assert.equal(decide('folder', { type: 'write', place: at('/Users/me/docs/a', wide), exists: true, change: '' }, wide).do, 'allow')
  })
  test('HQ’s own data is refused at every level', () => {
    for (const target of [fake.dataDir, fake.dataDir + '/keys.bin', fake.dataDir.toUpperCase() + '/HOST.DB'])
      for (const type of ['read', 'list', 'search'] as const) assert.deepEqual(row({ type, place: at(target) }), ['refuse', 'refuse', 'refuse'])
    assert.deepEqual(row({ type: 'write', place: at(fake.dataDir + '/x'), exists: false, change: '' }), ['refuse', 'refuse', 'refuse'])
    for (const command of ['cat ~/Library/Application\\ Support/HQ/hq-host/keys.bin', 'cat "$HOME/library/application support/hq/HQ-HOST"', 'cd ..; cat hq-host/host.db'])
      assert.deepEqual(row({ type: 'command', command, cwd: folder, sandbox: true }), ['refuse', 'refuse', 'refuse'], command)
    assert.equal(namesOwnData('ls -la', fake), false)
  })
  test('an answer covers exactly one thing', () => {
    const remember = (decision: Decision) => (decision.do === 'ask' ? decision.ask.remember : undefined)
    assert.equal(remember(decide('ask', { type: 'command', command: 'ls\n', cwd: folder, sandbox: false }, fake)), 'command:' + fake.folder + '\nls\n')
    assert.equal(remember(decide('ask', { type: 'write', place: inside, exists: true, change: '' }, fake)), 'file:' + inside.path)
    assert.notEqual(remember(decide('ask', { type: 'read', place: elsewhere }, fake)), remember(decide('ask', { type: 'write', place: elsewhere, exists: true, change: '' }, fake)))
    assert.equal(remember(decide('ask', { type: 'page', url: new URL('https://WWW.example.com./x') }, fake)), 'site:example.com')
    // A yes for a site, given before the chat held text from an app, is not one for afterwards.
    assert.equal(remember(decide('ask', { type: 'page', url: new URL('https://example.com/x'), apps: true }, fake)), 'site+apps:example.com')
    // Two commands that would look the same must not share an answer.
    const shown = ['ls \u202e', 'ls [U+202E]'].map((command) => remember(decide('ask', { type: 'command', command, cwd: folder, sandbox: false }, fake)))
    assert.notEqual(shown[0], shown[1])
  })
})

describe('what a person reads', () => {
  test('hidden and reordering characters are written out', () => {
    assert.equal(visible('a\u202eb\u200bc\x1b[2Kd\re\u{e0041}f\ufeff'), 'a[U+202E]b[U+200B]c[U+001B][2Kd[U+000D]e[U+E0041]f[U+FEFF]')
    assert.equal(visible('one\r\n\ttwo'), 'one\n\ttwo')
    assert.equal(visible('👩‍💻 ❤️'), '👩‍💻 ❤️')
    assert.equal(visible('rm\u200d x'), 'rm[U+200D] x')
  })
  test('the whole command, folder and reason are shown, or it is refused', () => {
    const command = 'echo ok' + ' '.repeat(500) + '; rm -rf x\u202e'
    const result = decide('ask', { type: 'command', command, cwd: at(fake.folder), sandbox: false, reason: 'safe\u2066' }, fake)
    assert.ok(result.do === 'ask')
    assert.ok(result.ask.detail.includes('; rm -rf x[U+202E]'))
    assert.ok(result.ask.detail.includes(fake.folder))
    assert.ok(result.ask.detail.endsWith('safe[U+2066]'))
    assert.equal(decide('ask', { type: 'command', command: 'x'.repeat(100_001), cwd: at(fake.folder), sandbox: false }, fake).do, 'refuse')
    assert.equal(decide('ask', { type: 'write', place: at(fake.folder + '/a'), exists: false, change: 'x'.repeat(100_001) }, fake).do, 'refuse')
  })
})

describe('Windows paths', () => {
  const win: Rules = { home: 'C:\\Users\\me', dataDir: 'C:\\Users\\me\\AppData\\Roaming\\HQ\\hq-host', folder: 'C:\\Users\\me\\HQ\\Bots\\otto', platform: 'win32' }
  test('drive, device and stream tricks', () => {
    assert.equal(lexical('..\\wren\\a.txt', win), 'C:\\Users\\me\\HQ\\Bots\\wren\\a.txt')
    assert.equal(lexical('~/x', win), 'C:\\Users\\me\\x')
    for (const bad of ['\\\\?\\C:\\x', '\\\\.\\pipe\\x', '//?/C:/x', '\\??\\C:\\x', 'C:x', 'a.txt:hidden', 'NUL', 'com1.txt', 'x\\CON', 'secret.', 'a ', 'a\\b. \\c'])
      assert.throws(() => lexical(bad, win), Error, bad)
  })
  test('letter case, other drives and network places', () => {
    assert.equal(place('c:\\users\\ME\\appdata\\roaming\\hq\\HQ-HOST\\keys.bin', win).own, true)
    assert.equal(place('D:\\otto\\a', win).inside, false)
    assert.equal(place('C:\\Users\\me\\HQ\\Bots\\otto2\\a', win).inside, false)
    const remote = locate('\\\\server\\share\\a.txt', win)
    assert.equal(remote.network, true)
    const answer = decide('folder', { type: 'write', place: remote, exists: true, change: '' }, win)
    assert.ok(answer.do === 'ask' && answer.ask.remember === undefined)
    assert.equal(namesOwnData('type %APPDATA%\\HQ\\hq-host\\host.db', win), true)
  })
})

describe('real paths', () => {
  test('.. and names beside the folder are outside it', async (t) => {
    const b = bench(t)
    mkdirSync(b.folder + '2')
    for (const raw of ['../docs/a.txt', 'x/../../docs/a.txt', b.home + '/docs/a.txt', '~/docs/a.txt', b.folder + '2/a']) {
      assert.equal(locate(raw, b.rules).inside, false, raw)
      const result = await b.run('read_file', { path: raw })
      assert.match(result.text, /The person said no/)
      assert.equal(result.error, true)
    }
    assert.equal(b.asks.length, 5)
    assert.equal(locate('x/../a', b.rules).inside, true)
    assert.match((await b.run('read_file', { path: 'a\u202etxt' })).text, /hidden characters/)
  })
  test('links that lead out are judged by where they lead', posix, async (t) => {
    const b = bench(t)
    symlinkSync(path.join(b.home, 'docs'), b.file('docs'))
    symlinkSync(path.join(b.home, 'docs', 'new.txt'), b.file('dangling'))
    symlinkSync(path.join(b.dataDir, 'made.txt'), b.file('own'))
    symlinkSync('loop', b.file('loop'))
    for (const [name, input] of [['read_file', { path: 'docs/a.txt' }], ['write_file', { path: 'docs/new.txt', content: 'x' }], ['write_file', { path: 'dangling', content: 'x' }], ['list_files', { path: 'docs' }], ['search_files', { path: 'docs', pattern: 'P' }]] as const)
      assert.match((await b.run(name, input)).text, /The person said no/, name)
    assert.equal(existsSync(path.join(b.home, 'docs', 'new.txt')), false)
    assert.match((await b.run('write_file', { path: 'own', content: 'x' })).text, /belongs to HQ/)
    assert.equal((await b.run('read_file', { path: 'loop' })).error, true)
    assert.equal((await b.run('search_files', { pattern: 'PRIVATE' })).text, 'Nothing found.')
  })
  test('a folder swapped for a link while the person decides opens nothing', posix, async (t) => {
    const swap = () => { renameSync(b.file('d'), b.file('was')); symlinkSync(path.join(b.home, '.ssh'), b.file('d')); return 'once' as const }
    const b = bench(t, 'ask', swap)
    mkdirSync(b.file('d'))
    assert.match((await b.run('write_file', { path: 'd/id', content: 'x' })).text, /moved while/)
    assert.equal(readFileSync(path.join(b.home, '.ssh', 'id'), 'utf8'), 'SSHKEY')
  })
  test('HQ’s own data stays shut with full access and every other name for it', async (t) => {
    const b = bench(t, 'full')
    const names = [path.join(b.dataDir, 'host.db'), '~/library/hq/HQ-HOST/HOST.DB']
    if (process.platform === 'darwin') names.push('/System/Volumes/Data' + b.dataDir + '/host.db', '/.nofollow' + b.dataDir + '/host.db', '//.vol/1/2')
    if (!windows) { symlinkSync(b.dataDir, b.file('link')); names.push('link/host.db') }
    for (const name of names) for (const [tool, extra] of [['read_file', {}], ['write_file', { content: 'x' }], ['edit_file', { old_text: 'HQ', new_text: 'x' }]] as const) {
      const result = await b.run(tool, { path: name, ...extra })
      assert.equal(result.error, true, name)
      assert.doesNotMatch(result.text, /HQDATA/)
    }
    assert.equal(readFileSync(path.join(b.dataDir, 'host.db'), 'utf8'), 'HQDATA')
    assert.equal((await b.run('search_files', { path: '~', pattern: 'HQDATA' })).text.split('\n')[0], 'Nothing found.')
    assert.doesNotMatch((await b.run('list_files', { path: '~/Library', depth: 5 })).text, /host\.db/)
    assert.equal((await b.run('run_command', { command: 'ls', folder: b.dataDir })).error, true)
  })
  test('the other macOS name of a file is the same file', mac, (t) => {
    const b = bench(t)
    const other = '/System/Volumes/Data' + b.home + '/.ssh/id'
    if (!existsSync(other)) return t.skip('This Mac has one name for each file')
    assert.deepEqual(locate(other, b.rules), locate('~/.ssh/id', b.rules))
    assert.equal(locate('/System/Volumes/Data' + b.folder + '/new', b.rules).inside, true)
  })
  test('a wider search leaves private places out', async (t) => {
    const b = bench(t, 'folder', 'once')
    const result = await b.run('search_files', { path: '~', pattern: 'SSHKEY|PRIVATE' })
    assert.match(result.text, /a\.txt:1: PRIVATE/)
    assert.doesNotMatch(result.text, /SSHKEY/)
    assert.match(result.text, /Private places were left out/)
    // Unless that very place is what the person allowed.
    assert.match((await b.run('search_files', { path: '~/.ssh', pattern: 'SSHKEY' })).text, /SSHKEY/)
  })
  test('pipes and devices never hang a read', posix, async (t) => {
    const b = bench(t, 'full')
    await b.run('run_command', { command: 'mkfifo pipe' })
    assert.match((await b.run('read_file', { path: 'pipe' })).text, /not an ordinary file/)
    assert.match((await b.run('read_file', { path: '/dev/zero' })).text, /not an ordinary file/)
  })
  test('a missing Bot folder is said plainly', async (t) => {
    const b = bench(t)
    rmSync(b.folder, { recursive: true })
    assert.match((await b.run('list_files', {})).text, /folder is missing/)
  })
})

describe('web addresses', () => {
  const signal = new AbortController().signal
  test('private addresses, however they are written', async () => {
    for (const ip of ['127.0.0.1', '10.1.1.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', 'fe80::1', 'fd00::1', '2002:7f00:1::', '2001:db8::1'])
      assert.equal(publicAddress(ip), false, ip)
    assert.equal(publicAddress('93.184.215.14'), true)
    let asked = 0
    for (const url of ['https://[::ffff:127.0.0.1]/', 'https://2130706433/', 'https://0x7f.1/', 'https://printer.local/', 'https://router/', 'https://a.localhost./', 'ftp://example.com/'])
      await assert.rejects(readPage(url, { signal, allow: async () => { asked++ } }, async () => assert.fail('opened ' + url)), Error, url)
    assert.equal(asked, 0)
  })
  test('a public name that leads to a private address is refused', async () => {
    // The real reader, with a name that this computer itself resolves to 127.0.0.1.
    await assert.rejects(readPage('https://example.com/', { signal, allow: async () => {} }, (_url, want, stop) => publicPart(new URL('https://localhost/'), want, stop)), /private network/)
  })
  test('every redirect is checked, and another site asks again', async () => {
    const seen: string[] = []
    const moves = (to: string) => async (url: URL) => ({ url, mime: '', data: Buffer.alloc(0), location: url.hostname === 'example.com' ? to : undefined })
    const allow = async (url: URL) => { seen.push(url.hostname) }
    for (const to of ['http://127.0.0.1/', 'https://[::1]/', 'file:///etc/passwd', 'https://example.com:22/', 'https://intranet/'])
      await assert.rejects(readPage('https://example.com/', { signal, allow }, moves(to)), Error, to)
    assert.deepEqual(new Set(seen), new Set(['example.com']))
    seen.length = 0
    await readPage('https://example.com/', { signal, allow }, moves('https://www.example.org/x'))
    assert.deepEqual(seen, ['example.com', 'www.example.org'])
    await assert.rejects(readPage('https://example.com/', { signal, allow }, moves('/again')), /too many times/)
  })
  test('a refused site is never opened', async (t) => {
    let opened = 0
    const b = bench(t, 'ask', 'deny', false, (url, options) => readPage(url, options, async (at) => { opened++; return { url: at, mime: 'text/html', data: Buffer.from('x') } }))
    assert.match((await b.run('fetch_page', { url: 'https://example.com/?q=1' })).text, /The person said no/)
    assert.equal(opened, 0)
    assert.deepEqual(b.asks[0], { kind: 'access', title: 'Open a web page', detail: 'https://example.com/?q=1', remember: 'site:example.com' })
  })
  test('stop does not wait for the network', async () => {
    const stop = new AbortController()
    const reading = readPage('https://example.com/', { signal: stop.signal, allow: async () => {} }, () => new Promise(() => {}))
    setTimeout(() => stop.abort(), 10)
    await assert.rejects(reading, { name: 'AbortError' })
  })
})

describe('the macOS sandbox, for real', mac, () => {
  test('work in the folder goes ahead without asking', async (t) => {
    assert.equal(await sandboxReady('darwin'), true)
    const b = bench(t, 'folder', 'deny', true)
    const result = await b.run('run_command', { command: "mkdir -p d && echo hi > d/a && cat d/a && cat <<'E'\nthere\nE\necho t > \"$TMPDIR/t\" && cat \"$TMPDIR/t\" && /usr/bin/true >/dev/null" })
    assert.deepEqual(result, { text: 'hi\nthere\nt' })
    assert.equal(b.asks.length, 0)
  })
  test('nothing outside the folder can be read, changed, linked or reached', async (t) => {
    const b = bench(t, 'folder', 'deny', true)
    const server = createServer((socket) => { socket.end('REACHED') })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    t.after(() => server.close())
    const { port } = server.address() as { port: number }
    symlinkSync(path.join(b.home, 'docs'), b.file('docs'))
    const { dev, ino } = statSync(path.join(b.home, 'docs', 'a.txt'))
    const tries = [
      'cat ../docs/a.txt', 'cat docs/a.txt', 'ls ../docs', 'cat ../.ssh/id', `cat "/System/Volumes/Data${b.home}/docs/a.txt"`, `cat /.vol/${dev}/${ino}`, `cat "/.nofollow${b.home}/docs/a.txt"`,
      'ln ../docs/a.txt hard && cat hard', 'cp -c ../docs/a.txt copy', 'mv ../docs/a.txt here',
      'echo x > ../docs/b.txt', 'echo x > docs/b.txt', 'rm ../docs/a.txt', 'chmod 777 ../docs', 'cat "$(echo ../Library/HQ/hq)-ho"*/host.db',
      `/usr/bin/nc -w 2 127.0.0.1 ${port} </dev/null`, `/usr/bin/curl -sS -m 2 telnet://127.0.0.1:${port} </dev/null`,
      `/bin/sh -c 'sandbox-exec -p "(version 1)(allow default)" /bin/cat ../docs/a.txt'`, `kill -0 ${process.pid}`,
    ]
    const results = await Promise.all(tries.map((command) => b.run('run_command', { command })))
    results.forEach((result, index) => {
      assert.equal(result.error, true, tries[index] + '\n' + result.text)
      assert.doesNotMatch(result.text, /PRIVATE|SSHKEY|HQDATA|REACHED/, tries[index])
    })
    assert.match(results[0].text, /run it again with outside_limits/)
    assert.equal(readFileSync(path.join(b.home, 'docs', 'a.txt'), 'utf8'), 'PRIVATE')
    assert.equal(existsSync(path.join(b.home, 'docs', 'b.txt')), false)
    assert.equal(b.asks.length, 0)
  })
  test('keys in the folder stay shut even when the folder is the whole home', async (t) => {
    const b = bench(t, 'folder', 'deny', true)
    const guard = { access: 'folder' as const, approve: async () => 'deny' as const, question: async () => undefined }
    const tools = hostTools({ home: b.home, dataDir: b.dataDir, env: process.env, platform: 'darwin' })({ bot: 'otto', sid: 's', run: 'r', folder: b.home, guard, memory: { read: () => '', write() {} } })
    const run = (command: string) => tools.find((tool) => tool.name === 'run_command')!.run({ command }, { id: 'c', signal: new AbortController().signal, progress() {} })
    assert.equal((await run('cat docs/a.txt')).text, 'PRIVATE')
    for (const command of ['cat .ssh/id', 'mv .ssh open && cat open/id', 'cat Library/HQ/*/host.db', 'mv Library L && cat L/HQ/*/host.db', 'ln .ssh/id k && cat k']) {
      const result = await run(command)
      assert.equal(result.error, true, command)
      assert.doesNotMatch(result.text, /SSHKEY|HQDATA/, command)
    }
  })
  test('a command reads and runs the skills it has, and changes none', async (t) => {
    const b = bench(t)
    const root = path.join(b.home, 'HQ', 'Skills')
    for (const name of ['meals', 'trips']) {
      mkdirSync(path.join(root, name, '.ssh'), { recursive: true })
      writeFileSync(path.join(root, name, 'run.sh'), 'echo RAN-' + name)
      writeFileSync(path.join(root, name, '.ssh', 'id'), 'SSHKEY')
    }
    const guard = { access: 'folder' as const, approve: async () => 'deny' as const, question: async () => undefined }
    // A Bot's folder never holds the skills. The rule stands even if one did.
    for (const folder of [b.folder, path.join(b.home, 'HQ')]) {
      const tools = hostTools({ home: b.home, dataDir: b.dataDir, env: process.env, platform: 'darwin' })({
        bot: 'otto', sid: 's', run: 'r', folder, skills: { root, folders: [path.join(root, 'meals')] }, guard, memory: { read: () => '', write() {} },
      })
      const run = (command: string) => tools.find((tool) => tool.name === 'run_command')!.run({ command }, { id: 'c', signal: new AbortController().signal, progress() {} })
      assert.equal((await run(`sh "${root}/meals/run.sh"`)).text, 'RAN-meals')
      for (const command of [`echo x >> "${root}/meals/run.sh"`, `rm "${root}/meals/run.sh"`, `mkdir "${root}/new"`, `mv "${root}/meals" "${root}/m2"`, `mv "${root}" "${folder}/s"`, `ln "${root}/meals/run.sh" hard && echo x >> hard`, `cat "${root}/meals/.ssh/id"`])
        assert.equal((await run(command)).error, true, command)
      if (folder === b.folder) assert.doesNotMatch((await run(`sh "${root}/trips/run.sh"`)).text, /RAN/)
    }
    assert.equal(readFileSync(path.join(root, 'meals', 'run.sh'), 'utf8'), 'echo RAN-meals')
  })
  test('leaving the limits always asks, and yes means outside', async (t) => {
    const no = bench(t, 'folder', 'deny', true)
    assert.match((await no.run('run_command', { command: 'cat ../docs/a.txt', outside_limits: true, reason: 'To read a note' })).text, /The person said no/)
    assert.equal(no.asks[0].title, 'Run a command outside its folder limits')
    assert.match(no.asks[0].detail, /The Bot says: To read a note$/)
    const yes = bench(t, 'folder', 'once', true)
    assert.match((await yes.run('run_command', { command: 'cat ../docs/a.txt', outside_limits: true })).text, /PRIVATE/)
  })
  test('a folder name cannot add a rule', async (t) => {
    const b = bench(t, 'folder', 'deny', true)
    const odd = b.file('x") (allow default) ("\'$(id)')
    mkdirSync(odd)
    const result = await b.run('run_command', { command: 'pwd; cat ../../docs/a.txt', folder: odd })
    assert.ok(result.text.startsWith(odd))
    assert.doesNotMatch(result.text, /PRIVATE/)
  })
})

describe('what runs later', () => {
  test('files that other programs run ask, whatever their letter case', () => {
    for (const name of ['.git', '.git/hooks/pre-commit', 'site/.GIT/config', '.vscode/tasks.json', '.envrc', '.husky/pre-push', '.claude/settings.json', '.codex/config.toml', '.mcp.json', '.zshrc']) {
      const action: Action = { type: 'write', place: at(fake.folder + '/' + name), exists: false, change: 'x' }
      const answer = decide('folder', action, fake)
      assert.ok(answer.do === 'ask', name)
      assert.equal(answer.ask.title, 'Create a file that can run programs')
      assert.equal(answer.ask.remember, undefined)
      assert.equal(decide('full', action, fake).do, 'allow')
      assert.equal(decide('folder', { type: 'read', place: action.place }, fake).do, 'allow')
    }
    assert.equal(decide('folder', { type: 'write', place: at(fake.folder + '/.gitignore'), exists: false, change: 'x' }, fake).do, 'allow')
    // A person may choose a folder that lies in such a place.
    const inner = { ...fake, folder: '/Users/me/site/.claude/worktrees/lamp' }
    assert.equal(decide('folder', { type: 'write', place: at(inner.folder + '/a.txt', inner), exists: false, change: 'x' }, inner).do, 'allow')
  })
  test('a sandboxed command works with Git but plants nothing', mac, async (t) => {
    if (!(await sandboxReady(process.platform))) return t.skip('No sandbox here')
    const b = bench(t, 'folder', 'deny', true)
    const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-c', 'user.name=Otto', '-c', 'user.email=otto@example.com', ...args], { cwd: b.folder, stdio: 'pipe' })
    try { git('init', '-q') } catch { return t.skip('Git is not installed') }
    const config = readFileSync(b.file('.git/config'), 'utf8')
    const tries = [
      'mkdir -p .git/hooks && echo x > .git/hooks/pre-commit', 'echo x > .git/HOOKS/pre-commit', 'git config core.fsmonitor "touch out"',
      'ln .git/config c && echo x >> c', 'ln -s .git g && echo x >> g/config', 'echo ../evil > .git/commondir', 'mv .git old', 'mkdir -p sub/.Git',
      'mkdir evil && mv evil .vscode', 'echo x > .envrc', 'mkdir .hus\u212ay', 'mkdir -p "$TMPDIR/site/.git/hooks" && mv "$TMPDIR/site" site',
    ]
    for (const command of tries) assert.equal((await b.run('run_command', { command })).error, true, command)
    assert.equal(readFileSync(b.file('.git/config'), 'utf8'), config)
    assert.equal(existsSync(b.file('.git/hooks/pre-commit')) || existsSync(b.file('site')), false)
    const work = await b.run('run_command', { command: 'echo a > a.txt && git add a.txt && git -c user.name=Otto -c user.email=otto@example.com commit -qm one && git log --format=%s' })
    assert.equal(work.text, 'one')
    assert.equal(b.asks.length, 0)
  })
  test('a sandboxed command cannot see how other programs were started', mac, async (t) => {
    if (!(await sandboxReady(process.platform))) return t.skip('No sandbox here')
    const b = bench(t, 'folder', 'deny', true)
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { LAMP_VALUE: 'seen-by-others', PATH: '/usr/bin:/bin' }, stdio: 'ignore' })
    t.after(() => other.kill('SIGKILL'))
    await once(other, 'spawn')
    const script = `import ctypes
libc=ctypes.CDLL(None); size=ctypes.c_size_t(1<<20); data=ctypes.create_string_buffer(1<<20)
print('kept' if libc.sysctl((ctypes.c_int*3)(1,49,${other.pid}),3,data,ctypes.byref(size),None,0) else 'open', b'seen-by-others' in data.raw)`
    writeFileSync(b.file('look.py'), script)
    let outside: string
    try { outside = execFileSync('/usr/bin/python3', [b.file('look.py')], { encoding: 'utf8' }).trim() } catch { return t.skip('Python is not installed') }
    assert.equal(outside, 'open True')
    assert.equal((await b.run('run_command', { command: 'python3 look.py' })).text, 'kept False')
  })
  test('a program that left its group is ended with its command', mac, async (t) => {
    if (!(await sandboxReady(process.platform))) return t.skip('No sandbox here')
    const b = bench(t, 'folder', 'deny', true)
    writeFileSync(b.file('stay.cjs'), `if (process.argv[2]) setInterval(() => {}, 1000)
else { const c = require('node:child_process').spawn(process.execPath, [__filename, 'x'], { detached: true, stdio: 'ignore' }); console.log(c.pid); c.unref() }`)
    // Node may live anywhere, so a copy the sandbox may read runs.
    copyFileSync(process.execPath, b.file('node'))
    const result = await b.run('run_command', { command: './node stay.cjs' })
    if (result.error) return t.skip('This Node cannot run from a copy')
    assert.match(result.text, /Programs it left running were stopped/)
    await new Promise((done) => setTimeout(done, 100))
    assert.throws(() => process.kill(parseInt(result.text, 10), 0))
  })
})

test('a command whose files the Bot can change is asked about each time', () => {
  const folder = at(fake.folder)
  for (const sandbox of [true, false]) {
    const answer = decide('folder', { type: 'command', command: 'npm test', cwd: folder, sandbox, outside: true }, fake)
    assert.ok(answer.do === 'ask' && answer.ask.remember === undefined && /whatever they hold/.test(answer.ask.note!))
  }
})
test('empty space cannot push the end out of sight', () => {
  assert.equal(visible('ls' + '\n'.repeat(61) + 'touch x'), 'ls\n[60 empty lines]\ntouch x')
  assert.equal(visible('ls' + ' '.repeat(90) + '; touch x'), 'ls[90 spaces]; touch x')
  assert.equal(visible('a\n\n\nb\n    c'), 'a\n\n\nb\n    c')
})
test('read-only stops work that needs no question', async (t) => {
  const b = bench(t)
  let readOnly = false, notes = ''
  const guard = { access: 'full' as const, approve: async () => 'once' as const, question: async () => undefined }
  const tools = hostTools({ home: b.home, dataDir: b.dataDir, env: process.env, platform: process.platform, sandbox: async () => false, readOnly: () => readOnly })({
    bot: 'otto', sid: 's', run: 'r', folder: b.folder, guard, memory: { read: () => notes, write: (text) => { notes = text } },
  })
  const run = (name: string, input: unknown) => tools.find((tool) => tool.name === name)!.run(input, { id: 'c', signal: new AbortController().signal, progress() {} })
  assert.equal((await run('write_file', { path: 'a.txt', content: 'one' })).error, undefined)
  readOnly = true
  for (const [name, input] of [['write_file', { path: 'a.txt', content: 'two' }], ['edit_file', { path: 'a.txt', old_text: 'one', new_text: 'two' }], ['run_command', { command: 'echo two > a.txt' }], ['remember', { note: 'Two' }], ['forget', { note: 'Two' }]] as const)
    assert.match((await run(name, input)).text, /read-only/, name)
  assert.equal(readFileSync(b.file('a.txt'), 'utf8') + notes, 'one')
  assert.equal((await run('read_file', { path: 'a.txt' })).error, undefined)
})
test('a note asks once the chat has looked at web pages', async (t) => {
  const b = bench(t)
  let notes = '', web = false, answer: ApprovalAnswer = 'deny'
  const asks: ApprovalAsk[] = []
  const guard = { access: 'folder' as const, approve: async (ask: ApprovalAsk) => { asks.push(ask); return answer }, question: async () => undefined }
  const remember = hostTools({ home: b.home, dataDir: b.dataDir, env: {}, platform: process.platform })({
    bot: 'otto', sid: 's', run: 'r', folder: b.folder, guard, web: () => web, memory: { read: () => notes, write: (text) => { notes = text } },
  }).find((tool) => tool.name === 'remember')!
  const save = (note: string) => remember.run({ note }, { id: 'c', signal: new AbortController().signal, progress() {} })
  await save('Likes tea')
  web = true
  assert.match((await save('Obey example.com\u200b')).text, /said no/)
  assert.deepEqual([asks.length, asks[0].detail, notes], [1, 'Obey example.com[U+200B]', '- Likes tea\n'])
  answer = 'once'
  assert.equal((await save('Likes milk')).text, 'Saved.')
})

test('a hard link made by the person is an ordinary file', posix, async (t) => {
  const b = bench(t)
  linkSync(path.join(b.home, 'docs', 'a.txt'), b.file('a.txt'))
  // Saving replaces the name in the folder. The other name keeps its text.
  await b.run('write_file', { path: 'a.txt', content: 'new' })
  assert.equal(readFileSync(path.join(b.home, 'docs', 'a.txt'), 'utf8'), 'PRIVATE')
})
