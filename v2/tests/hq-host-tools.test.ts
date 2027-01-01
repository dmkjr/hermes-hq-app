import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { commandEnv, personShell, programPath, runWindows, windowsShell, windowsStop } from '../electron/hqHost/shell'
import { globRule, hostTools, type ToolDeps } from '../electron/hqHost/tools'
import type { ApprovalAnswer, ApprovalAsk, HostQuestion, HQAccess, ToolResult } from '../electron/hqHost/types'
import { htmlText, pageURL, readPage } from '../electron/hqHost/web'
import { windows } from './support/platform'

const posix = { skip: windows && 'Uses a POSIX shell' }

function bench(t: TestContext, access: HQAccess = 'folder', answer: ApprovalAnswer | ((ask: ApprovalAsk) => ApprovalAnswer) = 'deny', more: Partial<ToolDeps> = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hq-tools-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'me'), folder = path.join(home, 'otto'), dataDir = path.join(home, 'app', 'hq-host')
  for (const dir of [folder, dataDir]) mkdirSync(dir, { recursive: true })
  const asks: ApprovalAsk[] = [], asked: HostQuestion[][] = []
  let notes = '', reply: Record<string, string[]> | undefined
  const guard = {
    access,
    approve: async (ask: ApprovalAsk) => { asks.push(ask); return typeof answer === 'function' ? answer(ask) : answer },
    question: async (questions: HostQuestion[]) => { asked.push(questions); return reply },
  }
  const tools = hostTools({ home, dataDir, env: { PATH: process.env.PATH, SHELL: '/bin/sh', OTTO_TOKEN: 'hidden' }, platform: process.platform, sandbox: async () => false, ...more })({
    bot: 'otto', sid: 's', run: 'r', folder, guard, memory: { read: () => notes, write: (text) => { notes = text } },
  })
  const run = (name: string, input: unknown, signal = new AbortController().signal): Promise<ToolResult> =>
    tools.find((tool) => tool.name === name)!.run(input, { id: 'c', signal, progress() {} })
  return {
    root, home, folder, dataDir, asks, asked, tools, run, guard,
    file: (name: string) => path.join(folder, name),
    put(name: string, content: string | Buffer) {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
      writeFileSync(path.join(folder, name), content)
    },
    notes: () => notes, setNotes: (text: string) => { notes = text }, setReply: (value: typeof reply) => { reply = value },
  }
}

test('the tools are split between work and HQ', (t) => {
  const { tools } = bench(t)
  assert.deepEqual(tools.filter((tool) => tool.group === 'work').map((tool) => tool.name), ['list_files', 'read_file', 'write_file', 'edit_file', 'search_files', 'run_command', 'fetch_page'])
  assert.deepEqual(tools.filter((tool) => tool.group === 'hq').map((tool) => tool.name), ['ask_person', 'remember', 'forget'])
  for (const tool of tools) assert.equal(tool.inputSchema.type, 'object')
})

test('dedicated file tools stay inside the Bot folder even with a willing approver', posix, async t => {
  const b = bench(t, 'folder', 'once', { folderOnly: true })
  assert.equal(b.tools.some(tool => tool.name === 'run_command'), false)
  assert.match((await b.run('write_file', { path: 'notes.txt', content: 'garden' })).text, /Created/)
  const outside = path.join(b.home, 'private.txt')
  writeFileSync(outside, 'orchard')
  symlinkSync(outside, b.file('link'))
  for (const file of [outside, '../private.txt', 'link']) {
    assert.equal((await b.run('read_file', { path: file })).error, true)
    assert.equal((await b.run('write_file', { path: file, content: 'violets' })).error, true)
  }
  assert.equal(readFileSync(outside, 'utf8'), 'orchard')
  assert.deepEqual(b.asks, [])
})

describe('files', () => {
  test('reads lines, long files, pictures and nothing else', async (t) => {
    const b = bench(t)
    b.put('a.txt', 'one\r\ntwo\nthree\n')
    assert.equal((await b.run('read_file', { path: 'a.txt' })).text, '1\tone\n2\ttwo\n3\tthree')
    const part = await b.run('read_file', { path: 'a.txt', start_line: 2, lines: 1 })
    assert.match(part.text, /^2\ttwo\n\nLines 2 to 2 of 3\. Read on from line 3\./)
    assert.match((await b.run('read_file', { path: 'a.txt', start_line: 9 })).text, /has 3 lines/)
    b.put('long.txt', 'x'.repeat(90) + '\n' + ('y'.repeat(99) + '\n').repeat(3000))
    const long = await b.run('read_file', { path: 'long.txt' })
    assert.ok(long.text.length < 70_000)
    assert.match(long.text, /Read on from line/)
    b.put('p.bin', Buffer.from('89504e470d0a1a0a00000000', 'hex'))
    assert.equal((await b.run('read_file', { path: 'p.bin' })).images?.[0].mime, 'image/png')
    b.put('z.bin', Buffer.from([1, 0, 2, 0]))
    assert.match((await b.run('read_file', { path: 'z.bin' })).text, /not a text file/)
    b.put('empty', '')
    assert.equal((await b.run('read_file', { path: 'empty' })).text, 'This file is empty.')
    assert.deepEqual(await b.run('read_file', { path: 'gone' }), { text: 'There is nothing at this path.', error: true })
    assert.match((await b.run('read_file', { path: '.' })).text, /This is a folder/)
    assert.match((await b.run('read_file', {})).text, /“path” is missing/)
    assert.equal(b.asks.length, 0)
  })
  test('a file over the size limit is refused', async (t) => {
    const b = bench(t)
    b.put('big.txt', Buffer.alloc(20 * 1024 * 1024 + 1, 65))
    assert.match((await b.run('read_file', { path: 'big.txt' })).text, /too large/)
  })
  test('writes whole files and leaves nothing behind', async (t) => {
    const b = bench(t)
    assert.match((await b.run('write_file', { path: 'new/deep/a.txt', content: 'hé' })).text, /^Created .*a\.txt \(3 B\)/)
    assert.equal(readFileSync(b.file('new/deep/a.txt'), 'utf8'), 'hé')
    if (!windows) chmodSync(b.file('new/deep/a.txt'), 0o755)
    assert.match((await b.run('write_file', { path: 'new/deep/a.txt', content: '' })).text, /^Replaced/)
    if (!windows) assert.equal(statSync(b.file('new/deep/a.txt')).mode & 0o777, 0o755)
    assert.deepEqual(readdirSync(b.file('new/deep')), ['a.txt'])
    assert.match((await b.run('write_file', { path: 'new', content: 'x' })).text, /already a folder/)
    assert.match((await b.run('write_file', { path: 'new/', content: 'x' })).text, /names a folder/)
    // A long name in letters of three bytes each still fits.
    const name = '名'.repeat(80) + '.txt'
    assert.equal((await b.run('write_file', { path: name, content: 'x' })).error, undefined)
  })
  test('edits exact text once, or everywhere', async (t) => {
    const b = bench(t)
    b.put('a.txt', 'red\r\nblue\r\nred\r\n')
    assert.match((await b.run('edit_file', { path: 'a.txt', old_text: 'red', new_text: 'x' })).text, /appears 2 times/)
    assert.match((await b.run('edit_file', { path: 'a.txt', old_text: 'green', new_text: 'x' })).text, /not in this file/)
    assert.match((await b.run('edit_file', { path: 'a.txt', old_text: 'red\nblue', new_text: 'pink\nblue' })).text, /in 1 place\./)
    assert.equal(readFileSync(b.file('a.txt'), 'utf8'), 'pink\r\nblue\r\nred\r\n')
    b.put('b.txt', 'a a $&')
    assert.match((await b.run('edit_file', { path: 'b.txt', old_text: 'a', new_text: '$&', replace_all: true })).text, /in 2 places/)
    assert.equal(readFileSync(b.file('b.txt'), 'utf8'), '$& $& $&')
    b.put('old.txt', Buffer.from([99, 97, 102, 0xe9]))
    assert.match((await b.run('edit_file', { path: 'old.txt', old_text: 'caf', new_text: 'x' })).text, /older text encoding/)
  })
  test('two edits at once both land', async (t) => {
    const b = bench(t)
    b.put('a.txt', 'one two')
    await Promise.all([b.run('edit_file', { path: 'a.txt', old_text: 'one', new_text: '1' }), b.run('edit_file', { path: 'a.txt', old_text: 'two', new_text: '2' })])
    assert.equal(readFileSync(b.file('a.txt'), 'utf8'), '1 2')
  })
  test('nobody is asked about an edit that cannot work', async (t) => {
    const b = bench(t, 'ask', 'once')
    b.put('a.txt', 'one')
    assert.match((await b.run('edit_file', { path: 'a.txt', old_text: 'two', new_text: '2' })).text, /not in this file/)
    assert.equal(b.asks.length, 0)
    assert.match((await b.run('edit_file', { path: 'a.txt', old_text: 'one', new_text: '1' })).text, /Changed a\.txt/)
    assert.match(b.asks[0].detail, /Replace:\none\n\nWith:\n1$/)
  })
  test('a file changed while the person was deciding is kept', async (t) => {
    const b = bench(t, 'ask', () => { writeFileSync(path.join(b.folder, 'a.txt'), 'theirs, and longer'); return 'once' })
    b.put('a.txt', 'before')
    assert.match((await b.run('write_file', { path: 'a.txt', content: 'mine' })).text, /changed in the meantime/)
    assert.equal(readFileSync(b.file('a.txt'), 'utf8'), 'theirs, and longer')
  })
  test('lists folders in levels', async (t) => {
    const b = bench(t)
    b.put('src/a.ts', 'x'); b.put('node_modules/m/i.js', 'x'); b.put('b.txt', 'xx')
    assert.equal((await b.run('list_files', {})).text, 'b.txt  2 B\nnode_modules/\nsrc/')
    assert.equal((await b.run('list_files', { depth: 3 })).text, 'b.txt  2 B\nnode_modules/\nsrc/\n  a.ts  1 B')
  })
})

describe('search', () => {
  test('finds text and names, and skips generated folders', async (t) => {
    const b = bench(t)
    b.put('src/a.ts', 'const wren = 1\n// Wren\n'); b.put('src/b.md', 'wren\n'); b.put('node_modules/x.ts', 'wren'); b.put('.git/x.ts', 'wren'); b.put('c.bin', Buffer.from('wren\0'))
    const slash = (text: string) => text.replaceAll('\\', '/')
    assert.equal(slash((await b.run('search_files', { pattern: 'wren', glob: '*.ts', ignore_case: true })).text), 'src/a.ts:1: const wren = 1\nsrc/a.ts:2: // Wren')
    assert.equal(slash((await b.run('search_files', { glob: 'src/**/*.md' })).text), 'src/b.md')
    assert.equal((await b.run('search_files', { pattern: 'juno' })).text, 'Nothing found.')
    assert.match((await b.run('search_files', { pattern: 'wren', limit: 1 })).text, /There are more results/)
    assert.match((await b.run('search_files', { pattern: '(' })).text, /not valid/)
    assert.match((await b.run('search_files', {})).text, /Give a pattern/)
  })
  test('a pattern that never ends is stopped', { timeout: 15_000 }, async (t) => {
    const b = bench(t)
    b.put('a.txt', 'a'.repeat(60) + '!')
    assert.match((await b.run('search_files', { pattern: '^(a+)+$' })).text, /takes too long/)
  })
  test('name patterns', () => {
    for (const [glob, name, hit] of [
      ['*.ts', 'a/b.ts', true], ['*.ts', 'b.tsx', false], ['src/**/*.ts', 'src/a.ts', true], ['src/**/*.ts', 'src/x/y/a.ts', true], ['src/*.ts', 'src/x/a.ts', false],
      ['*.{ts,md}', 'a.md', true], ['./a.?s', 'a.js', true], ['a+b.txt', 'a+b.txt', true], ['**', 'x/y', true],
    ] as const) assert.equal(globRule(glob).test(name), hit, glob + ' ' + name)
    // Many stars must not make one long search.
    const from = Date.now()
    globRule('**/'.repeat(20) + 'x').test('a/'.repeat(200))
    assert.ok(Date.now() - from < 1000)
  })
})

describe('commands', posix, () => {
  test('reports output, codes and leftovers', async (t) => {
    const b = bench(t, 'full')
    assert.equal((await b.run('run_command', { command: 'pwd; echo "[$OTTO_TOKEN]"' })).text, b.folder + '\n[]')
    assert.deepEqual(await b.run('run_command', { command: 'echo no >&2; exit 3' }), { text: 'no\n\nIt ended with code 3.', error: true })
    assert.match((await b.run('run_command', { command: 'sleep 30 & echo $!' })).text, /left running were stopped/)
    assert.match((await b.run('run_command', { command: 'sleep 30', background: true })).text, /cannot be left running/)
    assert.match((await b.run('run_command', { command: 'x', folder: 'nowhere' })).text, /no folder/)
  })
  test('a long answer keeps its start and end', async (t) => {
    const b = bench(t, 'full')
    const { text } = await b.run('run_command', { command: 'echo first; yes middle | head -c 3000000; echo last' })
    assert.ok(text.length < 31_000)
    assert.match(text, /characters left out/)
    assert.match(text, /last\n\nOnly the last part of the output was kept\./)
  })
  test('stop and time limits end everything the command started, and nothing else', async (t) => {
    const b = bench(t, 'full')
    const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
    const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) await new Promise((next) => setTimeout(next, 30)); return done() }
    const stop = new AbortController()
    const running = b.run('run_command', { command: 'sleep 60 & echo $! > child; wait' }, stop.signal)
    assert.ok(await until(() => existsSync(b.file('child')) && readFileSync(b.file('child'), 'utf8').trim() !== ''))
    const child = Number(readFileSync(b.file('child'), 'utf8'))
    assert.ok(alive(child))
    stop.abort()
    assert.deepEqual(await running, { text: 'Stopped.', error: true })
    assert.ok(await until(() => !alive(child)))
    const slow = await b.run('run_command', { command: 'echo begun; sleep 60', timeout_seconds: 1 })
    assert.match(slow.text, /begun[\s\S]*It was stopped after 1 seconds/)
    const ended = new AbortController()
    ended.abort()
    assert.equal((await b.run('run_command', { command: 'touch ran' }, ended.signal)).text, 'Stopped.')
    assert.equal(existsSync(b.file('ran')), false)
  })
  test('without the sandbox, a command in the folder asks', async (t) => {
    const b = bench(t, 'folder', 'deny')
    const result = await b.run('run_command', { command: 'touch ran' })
    assert.match(result.text, /The person said no.*another way/)
    assert.equal(existsSync(b.file('ran')), false)
    // The Bot can change what the same command runs, so one yes never covers the next.
    assert.equal(b.asks[0].remember, undefined)
    assert.equal(b.asks[0].cwd, b.folder)
  })
})

describe('command setup', () => {
  test('keys and HQ’s own settings stay out of the environment', () => {
    const env = commandEnv({ PATH: '/x:relative:/usr/bin', OPENAI_API_KEY: 'a', GH_TOKEN: 'b', HQ_BOT_X: 'c', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '-r x', BASH_ENV: '/x', LANG: 'C', apikey: 'd' }, '/Users/me', 'darwin')
    assert.deepEqual(Object.keys(env).filter((key) => /KEY|TOKEN|HQ_|ELECTRON|NODE|BASH_ENV/i.test(key)), [])
    assert.equal(env.LANG, 'C')
    const more = commandEnv({ PWD: '/x', OLDPWD: '/y', MYSQL_PWD: 'a', REDIS_URL: 'redis://:pw@example.com', HTTPS_PROXY: 'http://me:pw@example.com:8080', DOCS: 'https://example.com/@me' }, '/Users/me', 'darwin')
    assert.deepEqual(['PWD', 'OLDPWD', 'MYSQL_PWD', 'REDIS_URL', 'HTTPS_PROXY', 'DOCS'].filter((key) => key in more), ['PWD', 'OLDPWD', 'DOCS'])
    assert.ok(env.PATH!.startsWith('/x:/usr/bin:'))
    assert.ok(programPath(undefined, '/Users/me', 'darwin').includes('/opt/homebrew/bin'))
  })
  test('only shells that read ordinary scripts are used', () => {
    assert.equal(personShell({ SHELL: '/bin/zsh' }, 'darwin', () => true), '/bin/zsh')
    assert.equal(personShell({ SHELL: '/opt/fish' }, 'linux', () => true), '/bin/bash')
    assert.equal(personShell({ SHELL: 'zsh' }, 'linux', () => false), '/bin/sh')
  })
  test('Windows gets PowerShell, encoded, or cmd', () => {
    const power = windowsShell('echo "a"; exit 2', { SystemRoot: 'D:\\Win' }, (file) => file.startsWith('D:\\Win'))
    assert.equal(power.file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    assert.match(Buffer.from(power.args.at(-1)!, 'base64').toString('utf16le'), /echo "a"; exit 2/)
    assert.equal(windowsShell('dir', {}, () => false).file, 'C:\\Windows\\System32\\cmd.exe')
    assert.deepEqual(windowsStop(42, {}).args, ['/PID', '42', '/T', '/F'])
  })
  test('stopping on Windows ends the tree by its number', posix, async () => {
    const { spawn } = await import('node:child_process')
    const calls: string[][] = []
    const stop = new AbortController()
    let pid = 0
    const start = ((file: string, args: string[]) => {
      calls.push([file, ...args])
      if (/taskkill/.test(file)) { process.kill(pid, 'SIGKILL'); return spawn('/bin/sh', ['-c', 'true']) }
      const child = spawn('/bin/sh', ['-c', 'echo begun; exec sleep 60'])
      pid = child.pid!
      child.stdout.once('data', () => stop.abort())
      return child
    }) as unknown as typeof spawn
    const result = await runWindows({ command: 'x', cwd: '/', timeoutMs: 9000, signal: stop.signal, env: {}, sandbox: false, rules: { home: 'C:\\me', dataDir: 'C:\\d', folder: 'C:\\f', platform: 'win32' } }, start)
    assert.equal(result.ended, 'stopped')
    assert.equal(result.code, 130)
    assert.deepEqual(calls[1].slice(1), ['/PID', String(pid), '/T', '/F'])
  })
})

describe('pages', () => {
  const page = (html: string, mime = 'text/html') => async (url: URL) => ({ url, mime, data: Buffer.from(html) })
  const signal = new AbortController().signal
  test('turns a page into text', async () => {
    const result = await readPage('http://example.com/a#b', { signal, allow: async () => {} }, page(
      '<html><head><title>Otto &amp; Wren</title><style>x{}</style></head><body><h1>Hi</h1><p>A&nbsp;<b>bold</b> <a href="/b?x=1&amp;y=2">link</a><!-- no --><script>if(a<b){}</script><ul><li>one<li>two</ul><pre>a\n  b</pre></body></html>'))
    assert.equal(result.url, 'https://example.com/a')
    assert.equal(result.title, 'Otto & Wren')
    assert.match(result.text, /^# Hi\n\nA bold link \(https:\/\/example\.com\/b\?x=1&y=2\)\n+- one\n- two\n+a\n {2}b$/)
    assert.equal((await readPage('https://example.com/x.json', { signal, allow: async () => {} }, page('{"a":1}', 'application/json'))).text, '{"a":1}')
  })
  test('hostile pages take no longer than others', () => {
    const from = Date.now()
    htmlText('<pre>' + ' '.repeat(1_900_000) + 'x')
    htmlText('<pre>' + '&nbsp;'.repeat(300_000))
    htmlText('<a href="'.repeat(200_000))
    htmlText('<textarea>'.repeat(190_000))
    htmlText('<div>'.repeat(390_000))
    htmlText('<a href=x>'.repeat(100_000) + '</a>'.repeat(100_000))
    assert.ok(Date.now() - from < 4000, String(Date.now() - from))
  })
  test('long pages come in parts', async (t) => {
    const b = bench(t, 'folder', 'deny', { fetchPage: async (url) => ({ url, title: 'T', text: 'x'.repeat(60_000) + 'end', cut: false }) })
    assert.match((await b.run('fetch_page', { url: 'https://example.com' })).text, /Continue with start 60000\./)
    assert.match((await b.run('fetch_page', { url: 'https://example.com', start: 60_000 })).text, /\n\nend$/)
  })
  test('only whole public addresses', () => {
    for (const bad of ['', 'example.com', 'file:///etc/hosts', 'https://example.com:8443/', 'https://me:pw@example.com/', 'http://localhost/', 'https://127.1/'])
      assert.throws(() => pageURL(bad), Error, bad)
  })
})

describe('asking and remembering', () => {
  test('questions keep their order', async (t) => {
    const b = bench(t)
    b.setReply({ q1: ['Red'], q2: [] })
    const input = { questions: [{ question: 'Which?', header: 'Colour', options: [{ label: 'Red' }, 'Blue'] }, { question: 'Why?', multi: true }] }
    assert.equal((await b.run('ask_person', input)).text, 'Which?\nRed\n\nWhy?\n(no answer)')
    assert.deepEqual(b.asked[0], [
      { id: 'q1', question: 'Which?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }] }, { id: 'q2', question: 'Why?', multi: true },
    ])
    b.setReply(undefined)
    assert.match((await b.run('ask_person', input)).text, /skipped/)
    assert.equal((await b.run('ask_person', { questions: [] })).error, true)
  })
  test('notes are saved once, capped and removed exactly', async (t) => {
    const b = bench(t)
    b.setNotes('# Notes\n')
    await b.run('remember', { note: ' Likes\ntea. ' })
    assert.equal(b.notes(), '# Notes\n- Likes tea.\n')
    assert.match((await b.run('remember', { note: 'likes  TEA' })).text, /already saved/)
    await b.run('remember', { note: 'Likes tea with milk' })
    assert.match((await b.run('forget', { note: 'likes' })).text, /More than one/)
    assert.equal((await b.run('forget', { note: 'Likes tea' })).text, 'Removed.')
    assert.equal(b.notes(), '# Notes\n- Likes tea with milk\n')
    assert.match((await b.run('forget', { note: 'Notes' })).text, /No saved note/)
    b.setNotes('- ' + 'x'.repeat(15_990))
    assert.match((await b.run('remember', { note: 'one more thing' })).text, /notes are full/)
    assert.equal((await b.run('remember', { note: 'x'.repeat(1001) })).error, true)
  })
  test('a link in the folder is listed, not followed', posix, async (t) => {
    const b = bench(t)
    symlinkSync(b.home, b.file('up'))
    assert.equal((await b.run('list_files', { depth: 5 })).text, 'up -> ' + b.home)
  })
})
