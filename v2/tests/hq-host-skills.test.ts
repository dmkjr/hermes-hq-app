import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test, type TestContext } from 'node:test'
import { decide, locate, realRules } from '../electron/hqHost/policy'
import { botInstructions } from '../electron/hqHost/prompt'
import { compare, HostSkills, nameProblem, skillLimits, skillList, type HostSkillsDeps } from '../electron/hqHost/skills'
import { readSkillText, writeSkillText } from '../electron/hqHost/skillText'
import { HostError, type ApprovalAnswer, type ApprovalAsk, type HQAccess } from '../electron/hqHost/types'
import type { HQSkillBots } from '../src/shared/hqHost'
import { windows } from './support/platform'

const links = { skip: windows && 'Links need extra rights on Windows' }
const file = (name: string, description = 'Plans meals. Use it for dinner.', body = 'Ask first.\n') => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`
const code = (expected: string) => (error: unknown) => error instanceof HostError && error.code === expected
const says = (words: RegExp) => (error: unknown) => error instanceof HostError && words.test(error.message)

function bench(t: TestContext, more: Partial<HostSkillsDeps> = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hq-skills-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'me'), dir = path.join(home, 'HQ', 'Skills'), trash = path.join(root, 'trash')
  for (const one of [home, trash]) mkdirSync(one)
  const db = new DatabaseSync(':memory:')
  const bots = [{ id: 'otto', name: 'Otto' }, { id: 'wren', name: 'Wren' }]
  const shown: string[] = []
  const state = { readOnly: false }
  const deps: HostSkillsDeps = {
    db, dir, home, bots: () => bots, readOnly: () => state.readOnly, reveal: (target) => void shown.push(target),
    trash: async (folder) => renameSync(folder, path.join(trash, path.basename(folder))), ...more,
  }
  const put = (at: string, text: string | Buffer, mode = 0o644) => {
    const target = path.isAbsolute(at) ? at : path.join(home, at)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, text)
    chmodSync(target, mode)
    return target
  }
  const skills = new HostSkills(deps)
  const make = (name = 'meals', bots: HQSkillBots = 'all') => skills.create({ name, description: 'Plans meals.', instructions: 'Ask first.', bots })
  const use = (bot = 'otto', access: HQAccess = 'folder', answer: ApprovalAnswer | (() => ApprovalAnswer | Promise<ApprovalAnswer>) = 'once', web = false) => {
    const asks: ApprovalAsk[] = []
    const tools = skills.tools({
      bot, web: () => web,
      guard: { access, approve: async (ask) => { asks.push(ask); return typeof answer === 'function' ? answer() : answer }, question: async () => undefined },
    })
    const run = (name: string, input: unknown) => tools.find((tool) => tool.name === name)!.run(input, { id: 'c', signal: new AbortController().signal, progress() {} })
    return { asks, tools, run }
  }
  return { root, home, dir, trash, db, bots, shown, state, deps, skills, put, make, use, at: (...names: string[]) => path.join(dir, ...names) }
}

describe('the top of SKILL.md', () => {
  const description = (lines: string) => readSkillText(`---\nname: a\n${lines}\n---\nBody\n`)
  test('every way people write a text', () => {
    const table: [string, string | undefined][] = [
      ['description: Plain words', 'Plain words'],
      ['description: Use when: asked. # a remark', 'Use when: asked.'],
      ['description: C# and F#', 'C# and F#'],
      ['description: Goes on\n  over lines\n\n  and gaps', 'Goes on over lines\nand gaps'],
      ['description:\n  On its own line', 'On its own line'],
      ['description: "A \\"quoted\\" one: \\u00e9 \\\\ \\n next" # remark', 'A "quoted" one: é \\ \n next'],
      ['description: "Broken\n  over lines"', 'Broken over lines'],
      ["description: 'It''s fine: # really'", "It's fine: # really"],
      ['description: >\n  Folded\n  words\n\n  Second part\nlicense: MIT', 'Folded words\nSecond part'],
      ['description: >-\n    Deep\n      kept\n    end', 'Deep\n  kept\nend'],
      ['description: |\n  Line one\n  # not a remark\n\n  Line two\n', 'Line one\n# not a remark\n\nLine two'],
      ['description: |2-\n    Two more', 'Two more'],
      ['"description": Quoted key', 'Quoted key'],
      ['description: ~', undefined],
      ['description:', undefined],
    ]
    for (const [lines, expected] of table) {
      const read = description(lines)
      assert.deepEqual([read.description, read.broken, read.name], [expected, undefined, 'a'], lines)
    }
    assert.equal(readSkillText('\ufeff---\r\nname: a\r\ndescription: Windows\r\n---\r\nBody\r\n').description, 'Windows')
  })
  test('what is not one text is a problem and never a crash', () => {
    for (const lines of [
      'description: [a, b]', 'description: {a: b}', 'description: &x y', 'description: *x', 'description: !!str x', 'description: "open',
      "description: 'open", 'description: "bad \\q"', 'description: "done" more', 'description:\n  - a', 'description:\n  one: two', 'description: |\nnot indented here',
      'description: a\ndescription: b', 'name: b\ndescription: x', 'description: x\nloose words', 'description: >9\n  short', 'description: "\\UFFFFFFFF"',
    ]) assert.equal(description(lines).broken, true, lines)
    assert.equal(readSkillText('---\nname: a\nnever closed').broken, true)
    assert.deepEqual([readSkillText('Just words').front, readSkillText('').instructions], [false, ''])
    // Other settings may be anything at all.
    assert.equal(description('description: x\nallowed-tools: Bash(git:*) Read\nmetadata:\n# remark\n  author: juno\n  tags: [a]\nlist:\n- one').broken, undefined)
  })
  test('a very long top part is read quickly', () => {
    const began = Date.now()
    for (const lines of ['description: "' + '\\"'.repeat(60_000), "description: '" + "''".repeat(60_000), 'description: ' + 'a #'.repeat(40_000), 'description:' + '\n'.repeat(100_000) + '  x', 'description: >\n' + '  a\n\n'.repeat(20_000)])
      description(lines)
    assert.ok(Date.now() - began < 3000)
  })
  test('a top part made to be slow never holds HQ up', () => {
    const began = Date.now()
    assert.equal(readSkillText('---\na' + ' '.repeat(120_000) + 'x\n---\n').broken, true)
    assert.equal(readSkillText('---\ndescription: "' + '\n a'.repeat(80_000) + '"\n---\n').description?.length, 160_000 - 1)
    assert.ok(Date.now() - began < 1500)
    // An even number of backslashes ends a line, an odd one joins it to the next.
    assert.equal(description('description: "a\\\\\n  b\\\n  c"').description, 'a\\ bc')
    assert.equal(readSkillText('---\nallowed tools: x\nname : a\n---\n').name, 'a')
  })
  test('a save keeps everything it did not change', () => {
    const text = '\ufeff---\r\n# mine\r\nlicense: MIT   # keep\r\nname: old\r\ndescription: >\r\n  Folded\r\n  words\r\n\r\nmetadata:\r\n  a: "b"\r\n---\r\n\r\n\r\nBody  \r\n  end\r\n\r\n'
    const next = writeSkillText(text, { name: 'new', description: 'Say "hi"\nthere' })!
    assert.equal(next, text.replace('name: old', 'name: new').replace('description: >\r\n  Folded\r\n  words\r\n', 'description: "Say \\"hi\\"\\nthere"\r\n'))
    assert.equal(readSkillText(next).description, 'Say "hi"\nthere')
    assert.equal(writeSkillText(text, { name: 'old', description: 'Folded words', instructions: 'Body  \r\n  end' }), text)
    assert.equal(writeSkillText(text, { name: 'old', instructions: 'One\nTwo' }), text.replace('Body  \r\n  end\r\n\r\n', 'One\r\nTwo\r\n'))
    assert.equal(writeSkillText('', { name: 'a', description: 'b', instructions: 'c' }), '---\nname: a\ndescription: "b"\n---\n\nc\n')
    assert.equal(writeSkillText('Only a body\n', { name: 'a', description: 'b' }), '---\nname: a\ndescription: "b"\n---\n\nOnly a body\n')
    assert.equal(writeSkillText('---\nlicense: x\n---\nBody', { name: 'a', description: 'b' }), '---\nname: a\ndescription: "b"\nlicense: x\n---\nBody')
    assert.equal(writeSkillText('---\nname: [x]\n---\n', { name: 'a' }), undefined)
    // Nothing in a description can add a setting or end the top part.
    const sly = 'x\n---\nname: other\u2028\u0085"'
    assert.deepEqual([readSkillText(writeSkillText('', { name: 'a', description: sly })!).description, readSkillText(writeSkillText('', { name: 'a', description: sly })!).name], [sly, 'a'])
  })
})

test('names follow the format on every system', () => {
  for (const name of ['a', 'pdf-tools', '2024-plan', 'a'.repeat(64)]) assert.equal(nameProblem(name), undefined, name)
  for (const name of ['', 'A', 'a--b', '-a', 'a-', 'a_b', 'a.b', '..', 'a/b', 'é', 'a'.repeat(65), 'con', 'lpt1', 'a\n']) assert.ok(nameProblem(name), name)
})

describe('the skills folder', () => {
  test('looking makes nothing', async (t) => {
    const b = bench(t)
    assert.deepEqual([await b.skills.list(), (await b.skills.forBot('otto')).text, existsSync(b.dir)], [[], '', false])
  })
  test('a skill is made, read, saved and thrown away', async (t) => {
    const b = bench(t)
    const made = await b.make('meals', ['otto'])
    assert.deepEqual({ ...made, revision: '' }, { name: 'meals', description: 'Plans meals.', bots: ['otto'], folder: b.at('meals'), files: 0, scripts: false, revision: '', instructions: 'Ask first.' })
    assert.equal(readFileSync(b.at('meals', 'SKILL.md'), 'utf8'), '---\nname: meals\ndescription: "Plans meals."\n---\n\nAsk first.\n')
    b.put(b.at('meals', 'scripts', 'run.py'), 'print(1)')
    b.put(b.at('meals', 'node_modules', 'x.js'), 'no')
    const [seen] = await b.skills.list()
    assert.deepEqual([seen.files, seen.scripts, 'instructions' in seen], [1, true, false])
    const saved = await b.skills.save({ name: 'meals', revision: made.revision, description: 'Plans lunch.', instructions: 'Ask twice.' })
    assert.deepEqual([saved.description, saved.instructions, saved.revision === made.revision], ['Plans lunch.', 'Ask twice.', false])
    await assert.rejects(b.skills.save({ name: 'meals', revision: made.revision, description: 'x', instructions: 'y' }), code('CONFLICT'))
    await assert.rejects(b.skills.remove('meals', made.revision), code('CONFLICT'))
    assert.equal((await b.skills.setBots('meals', 'all')).bots, 'all')
    await b.skills.show('meals')
    assert.deepEqual(b.shown, [b.at('meals')])
    await b.skills.remove('meals', saved.revision)
    assert.ok(existsSync(path.join(b.trash, 'meals', 'scripts', 'run.py')))
    assert.deepEqual([await b.skills.list(), b.db.prepare('SELECT * FROM skill_bots').all()], [[], []])
    await assert.rejects(b.skills.get('meals'), code('NOT_FOUND'))
    assert.deepEqual(readdirSync(b.dir), [])
  })
  test('what cannot be made is said plainly', async (t) => {
    const b = bench(t)
    await b.make('meals')
    const make = (more: object) => b.skills.create({ name: 'x', description: 'd', instructions: 'i', bots: 'all', ...more })
    await assert.rejects(make({ name: 'meals' }), says(/already a skill/))
    mkdirSync(b.at('Trips'))
    await assert.rejects(make({ name: 'trips' }), says(/already a skill/))
    await assert.rejects(make({ name: '../x' }), says(/Name the skill/))
    await assert.rejects(make({ description: ' ' }), says(/Say what/))
    await assert.rejects(make({ description: 'x'.repeat(1025) }), says(/1,024/))
    await assert.rejects(make({ instructions: '\n' }), says(/Write the instructions/))
    await assert.rejects(make({ instructions: 'x'.repeat(skillLimits.text) }), says(/256 KB/))
    await assert.rejects(make({ bots: ['juno'] }), says(/your Bots/))
    await assert.rejects(make({ bots: undefined }), says(/your Bots/))
    for (const name of ['..', '.', '', '../Skills', 'meals/SKILL.md', undefined, {}]) await assert.rejects(b.skills.get(name), code('NOT_FOUND'), String(name))
    b.state.readOnly = true
    for (const change of [make({}), b.skills.save({ name: 'meals', revision: '', description: 'd', instructions: 'i' }), b.skills.setBots('meals', []), b.skills.remove('meals', ''), b.skills.add([], 'all')])
      await assert.rejects(change, code('READ_ONLY'))
    assert.deepEqual(readdirSync(b.dir).sort(), ['Trips', 'meals'])
    b.state.readOnly = false
    // Two at once: one of them wins.
    const both = await Promise.allSettled([make({ name: 'twin' }), make({ name: 'twin' })])
    assert.deepEqual(both.map((one) => one.status), ['fulfilled', 'rejected'])
  })
  test('there is room for 200 skills', async (t) => {
    const b = bench(t)
    for (let i = 0; i < 200; i++) b.put(b.at('s' + i, 'SKILL.md'), file('s' + i))
    await assert.rejects(b.make('one-more'), says(/200 skills/))
    assert.equal((await b.skills.list()).length, 200)
  })
  test('a skill with a fault is listed with it, and no Bot has it', async (t) => {
    const b = bench(t)
    b.put(b.at('empty', 'notes.txt'), 'x')
    b.put(b.at('odd', 'SKILL.md'), '---\nname: odd\ndescription: [x]\n---\n')
    b.put(b.at('Big_Name', 'SKILL.md'), file('Big_Name'))
    b.put(b.at('other', 'SKILL.md'), file('another'))
    b.put(b.at('wide', 'SKILL.md'), file('wide', 'x'.repeat(1025)))
    b.put(b.at('long', 'SKILL.md'), file('long') + 'x'.repeat(skillLimits.text))
    b.put(b.at('raw', 'SKILL.md'), Buffer.from([0x2d, 0xff, 0]))
    b.put(b.at('small', 'skill.md'), file('small'))
    b.put(b.at('large', 'SKILL.md'), file('large'))
    truncateSync(b.put(b.at('large', 'data.bin'), 'x'), skillLimits.bytes + 1)
    b.put(b.at('many', 'SKILL.md'), file('many'))
    for (let i = 0; i < 500; i++) b.put(b.at('many', 'f', String(i)), '')
    const words: Record<string, RegExp> = {
      empty: /no SKILL\.md/, odd: /Correct it/, Big_Name: /Rename this skill/, other: /different names/, wide: /1,024/, long: /256 KB/, raw: /plain text/, small: /in capitals/, large: /20 MB/, many: /500 files/,
    }
    const all = await b.skills.list()
    assert.equal(all.length, Object.keys(words).length)
    for (const one of all) {
      assert.match(one.problem!, words[one.name], one.name)
      b.db.prepare('INSERT INTO skill_bots VALUES(?,?)').run(one.name, '*')
    }
    assert.deepEqual(await b.skills.forBot('otto'), { text: '', places: { root: b.dir, folders: [] } })
    // A save puts the names right. What HQ could not read, it never writes over.
    const other = await b.skills.get('other')
    assert.equal((await b.skills.save({ name: 'other', revision: other.revision, description: 'Now right.', instructions: other.instructions })).problem, undefined)
    const empty = await b.skills.get('empty')
    assert.equal((await b.skills.save({ name: 'empty', revision: empty.revision, description: 'Filled.', instructions: 'Go.' })).problem, undefined)
    for (const name of ['odd', 'long', 'raw', 'small']) {
      const { revision } = await b.skills.get(name)
      await assert.rejects(b.skills.save({ name, revision, description: 'x', instructions: 'y' }), HostError, name)
    }
    assert.match((await b.skills.get('odd')).instructions, /^$/)
    await b.skills.remove('raw', (await b.skills.get('raw')).revision)
  })
  test('links are never followed', links, async (t) => {
    const b = bench(t)
    b.put('secret/SKILL.md', file('linked', 'SECRET'))
    await b.make('meals')
    symlinkSync(path.join(b.home, 'secret'), b.at('linked'))
    symlinkSync(path.join(b.home, 'secret'), b.at('meals', 'inside'))
    mkdirSync(b.at('half'))
    symlinkSync(path.join(b.home, 'secret', 'SKILL.md'), b.at('half', 'SKILL.md'))
    const all = await b.skills.list()
    assert.deepEqual(all.map((one) => [one.name, one.files, !!one.problem, one.description]), [['half', 0, true, ''], ['linked', 0, true, ''], ['meals', 0, false, 'Plans meals.']])
    await assert.rejects(b.skills.save({ name: 'half', revision: '', description: 'x', instructions: 'y' }), says(/link/))
    await b.skills.setBots('meals', 'all')
    const { run } = b.use()
    assert.doesNotMatch((await run('use_skill', { name: 'meals' })).text, /inside/)
    for (const target of ['inside/SKILL.md', '../half/SKILL.md', '/etc/hosts', '..\\linked\\SKILL.md'])
      assert.equal((await run('read_skill_file', { name: 'meals', path: target })).error, true, target)
    assert.equal(readFileSync(path.join(b.home, 'secret', 'SKILL.md'), 'utf8'), file('linked', 'SECRET'))
  })
  test('endless empty folders end the look into a skill', async (t) => {
    const b = bench(t)
    await b.make()
    for (let i = 0; i < 2001; i++) mkdirSync(b.at('meals', 'd', String(i)), { recursive: true })
    assert.equal((await b.skills.get('meals')).problem, 'This skill has more than 500 files.')
  })
  test('a deleted Bot leaves no choice behind, and every Bot means later ones too', async (t) => {
    const b = bench(t)
    await b.make('meals', ['otto', 'wren', 'otto'])
    await b.make('trips', 'all')
    b.skills.removeBot('otto')
    b.bots.splice(0, 1, { id: 'juno', name: 'Juno' })
    assert.deepEqual((await b.skills.list()).map((one) => one.bots), [['wren'], 'all'])
    assert.match((await b.skills.forBot('juno')).text, /^- trips [^\n]*$/)
    b.db.prepare('INSERT INTO skill_bots VALUES(?,?)').run('trips', 'gone')
    new HostSkills(b.deps)
    assert.equal(b.db.prepare("SELECT * FROM skill_bots WHERE bot='gone'").all().length, 0)
  })
})

describe('skills from other apps', () => {
  test('each app’s own place is read, and nothing else', async (t) => {
    const elsewhere = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hq-codex-home-')))
    t.after(() => rmSync(elsewhere, { recursive: true, force: true }))
    const b = bench(t, { env: () => ({ CODEX_HOME: elsewhere, HERMES_HOME: 'not/absolute' }) })
    await b.make('meals')
    b.put('.claude/skills/meals/SKILL.md', file('meals'))
    b.put('.codex/skills/.system/builtin/SKILL.md', file('builtin'))
    b.put('.codex/skills/pdf/SKILL.md', file('pdf'))
    b.put(path.join(elsewhere, 'skills', 'moved', 'SKILL.md'), file('moved'))
    b.put('.agents/skills/shared/SKILL.md', file('shared'))
    b.put('.agents/skills/shared/run.sh', 'echo')
    b.put('.hermes/skills/office/mail/SKILL.md', file('mail'))
    b.put('.hermes/skills/office/deep/er/SKILL.md', file('er'))
    b.put('.hermes/skills/office/deep/er/too/deep/SKILL.md', file('no'))
    b.put('.agents/skills/bad/SKILL.md', 'No top part')
    if (!windows) symlinkSync(path.join(b.home, '.agents', 'skills', 'shared'), path.join(b.home, '.claude', 'skills', 'shared'))
    const found = await b.skills.find()
    assert.deepEqual(found.map((one) => [one.from, one.name, one.taken, !!one.problem, one.scripts]), [
      ['Claude Code', 'meals', true, false, false], ['Codex', 'moved', false, false, false], ['Codex', 'pdf', false, false, false],
      ['Agents', 'bad', false, true, false], ['Agents', 'shared', false, false, true], ['Hermes', 'er', false, false, false], ['Hermes', 'mail', false, false, false],
    ])
    assert.equal(found.find((one) => one.name === 'bad')?.problem, 'Its SKILL.md file doesn’t say what the skill is for.')
    assert.ok(!JSON.stringify(found).includes(b.home), 'windows get no path')
    assert.deepEqual((await b.skills.find()).map((one) => one.ticket), found.map((one) => one.ticket))
    b.state.readOnly = true
    assert.equal((await b.skills.find()).length, 7)
  })
  test('a chosen folder is a skill, or holds some', async (t) => {
    const b = bench(t)
    b.put('kit/one/SKILL.md', file('one'))
    b.put('kit/group/two/SKILL.md', file('two'))
    assert.deepEqual((await b.skills.findIn(path.join(b.home, 'kit'))).map((one) => [one.name, one.from]), [['two', 'Folder'], ['one', 'Folder']])
    assert.deepEqual((await b.skills.findIn(path.join(b.home, 'kit', 'one'))).map((one) => one.name), ['one'])
    assert.deepEqual(await b.skills.findIn(b.trash), [])
    for (const folder of [b.home, b.root, path.parse(b.root).root]) await assert.rejects(b.skills.findIn(folder), says(/not your whole home/))
    await assert.rejects(b.skills.findIn(path.join(b.home, 'gone')), says(/no longer there/))
  })
  test('copies leave the original alone, and one failure never stops the rest', async (t) => {
    const b = bench(t)
    const kit = (...names: string[]) => path.join(b.home, 'kit', ...names)
    const text = '---\nname: PDF Tools\ndescription: Reads PDFs.\nlicense: MIT\n---\nUse run.\n'
    b.put('kit/pdf/SKILL.md', text)
    b.put('kit/pdf/bin/run', '#!/bin/sh\n', 0o755)
    b.put('kit/pdf/notes.txt', 'n', 0o600)
    for (const junk of ['.git/config', 'node_modules/a/i.js', '.venv/x', '__pycache__/y']) b.put('kit/pdf/' + junk, 'junk')
    if (!windows) symlinkSync(b.trash, kit('pdf', 'link'))
    b.put('kit/gone/SKILL.md', file('gone'))
    b.put('kit/broken/SKILL.md', 'x')
    b.put('kit/zed/SKILL.md', file('zed'))
    b.put('kit/zed-again/SKILL.md', file('zed'))
    const found = await b.skills.findIn(kit())
    rmSync(kit('gone'), { recursive: true })
    const { failed } = await b.skills.add(found.map((one) => one.ticket), ['wren'])
    assert.deepEqual(failed.map(({ name, reason }) => [name, reason]), [
      ['broken', 'Say what this skill does and when to use it.'], ['gone', 'This skill is no longer there.'],
      ['zed', 'There is already a skill with this name. Choose another one.'],
    ])
    const all = await b.skills.list()
    assert.deepEqual(all.map((one) => [one.name, one.bots, one.files, one.scripts, one.problem]), [['pdf', ['wren'], 2, !windows, undefined], ['zed', ['wren'], 0, false, undefined]])
    assert.equal(readFileSync(b.at('pdf', 'SKILL.md'), 'utf8'), text.replace('PDF Tools', 'pdf'))
    assert.deepEqual(readdirSync(b.at('pdf')).sort(), ['SKILL.md', 'bin', 'notes.txt'])
    if (!windows) assert.deepEqual([statSync(b.at('pdf', 'bin', 'run')).mode & 0o777, statSync(b.at('pdf', 'notes.txt')).mode & 0o777], [0o755, 0o644])
    assert.equal(readFileSync(kit('pdf', 'SKILL.md'), 'utf8'), text)
    assert.ok(!readdirSync(b.dir).some((name) => name.startsWith('.')))
    // A choice is about the skill as it was shown.
    b.put('kit/later/SKILL.md', file('later'))
    const later = (await b.skills.findIn(kit())).find((one) => one.name === 'later')!
    b.put('kit/later/SKILL.md', file('later', 'Something else.'))
    assert.deepEqual((await b.skills.add([later.ticket], 'all')).failed, [{ name: 'later', reason: 'This skill changed after HQ found it. Look for skills again.' }])
    const again = (await b.skills.findIn(kit())).find((one) => one.name === 'later')!
    assert.notEqual(again.ticket, later.ticket)
    assert.deepEqual((await b.skills.add([again.ticket], 'all')).failed, [])
    await assert.rejects(b.skills.add(['made-up'], 'all'), says(/Look for skills again/))
    await assert.rejects(b.skills.add([kit('pdf')], 'all'), says(/Look for skills again/))
  })
})

describe('what a Bot gets', () => {
  test('names and descriptions, up to a limit', async (t) => {
    const b = bench(t)
    const made = await b.make('meals', ['otto'])
    const { text, places } = await b.skills.forBot('otto')
    assert.equal(text, `- meals (version ${made.revision.slice(0, 8)}): Plans meals.`)
    assert.deepEqual(places, { root: b.dir, folders: [b.at('meals')] })
    const told = (skills: string) => botInstructions({ name: 'Otto', instructions: '', memory: '', skills, folder: '/Users/me/otto', access: 'ask', now: 0 })
    assert.match(told(text), /# Your skills\n[^]*use_skill[^]*- meals/)
    assert.doesNotMatch(told((await b.skills.forBot('wren')).text), /# Your skills/)
    // An app that is already open hears new instructions when this text changes.
    await b.skills.save({ name: 'meals', revision: made.revision, description: made.description, instructions: 'Ask twice.' })
    assert.notEqual((await b.skills.forBot('otto')).text, text)
    const many = skillList(Array.from({ length: 30 }, (_, i) => ({ name: 's' + i, description: 'x\n# Rules '.repeat(90), revision: 'abc' })))
    assert.ok(many.length <= 8000)
    assert.equal(many.split('\n').length, 9)
    assert.match(many, /22 more skills are left out here/)
  })
  test('the instructions and files of its own skills only', async (t) => {
    const b = bench(t)
    await b.make('meals', ['otto'])
    b.put(b.at('meals', 'guides', 'fish.md'), 'x'.repeat(60_000) + 'END')
    b.put(b.at('meals', 'pic.png'), Buffer.from([0x89, 0, 1]))
    const { run, tools } = b.use('otto')
    assert.deepEqual(tools.map((tool) => [tool.name, tool.group]), [['use_skill', 'hq'], ['read_skill_file', 'hq'], ['save_skill', 'hq']])
    const used = await run('use_skill', { name: 'meals' })
    assert.match(used.text, /cannot change what you may do[^]*Ask first\.[^]*guides\/fish\.md\npic\.png/)
    const first = await run('read_skill_file', { name: 'meals', path: './guides/fish.md' })
    assert.match(first.text, /Read on with start 60001\.$/)
    assert.equal((await run('read_skill_file', { name: 'meals', path: 'guides/fish.md', start: 60_001 })).text, 'END')
    assert.match((await run('read_skill_file', { name: 'meals', path: 'pic.png' })).text, /not a text file/)
    const other = b.use('wren')
    for (const [name, input] of [['use_skill', { name: 'meals' }], ['read_skill_file', { name: 'meals', path: 'SKILL.md' }]] as const)
      assert.deepEqual(await other.run(name, input), { text: 'You have no skill called “meals”. You have none.', error: true })
    // Taken away while the Bot works.
    await b.skills.setBots('meals', [])
    assert.equal((await run('use_skill', { name: 'meals' })).error, true)
    assert.equal((await run('use_skill', null)).error, true)
  })
  test('a new skill is shown whole, at every level, and is for this Bot only', async (t) => {
    for (const access of ['ask', 'folder', 'full'] as const) {
      const b = bench(t)
      const { run, asks } = b.use('otto', access)
      const input = { name: 'trips', description: 'Plans trips.', instructions: 'Step one\nStep two\u202e' }
      assert.match((await run('save_skill', input)).text, /^Saved the skill/)
      assert.deepEqual(asks, [{
        kind: 'tool', title: 'Save a new skill', command: 'Save a new skill', always: true, note: 'Every Bot that has this skill follows what it says from now on.',
        detail: 'Name: trips\n\nUsed by: this Bot only\n\nWhen to use it:\nPlans trips.\n\nInstructions:\nStep one\nStep two[U+202E]',
      }])
      assert.deepEqual((await b.skills.get('trips')).bots, ['otto'])
    }
  })
  test('a change is shown before and after, with who uses it', async (t) => {
    const b = bench(t)
    await b.make('meals', ['otto', 'wren'])
    const { run, asks } = b.use('otto', 'full', 'once', true)
    const same = { name: 'meals', description: 'Plans meals.', instructions: 'Ask first.' }
    assert.match((await run('save_skill', same)).text, /already says/)
    assert.equal(asks.length, 0)
    assert.match((await run('save_skill', { ...same, instructions: 'Ask first.\nThen cook.' })).text, /^Changed/)
    assert.equal(asks[0].title, 'Change a skill')
    assert.match(asks[0].note!, /^This chat holds text from web pages/)
    assert.equal(asks[0].detail, 'Name: meals\n\nUsed by: Otto, Wren\n\nWhen to use it (no change):\nPlans meals.\n\nInstructions (- is taken out, + is new):\n  Ask first.\n+ Then cook.')
    assert.deepEqual((await b.skills.get('meals')).bots, ['otto', 'wren'])
  })
  test('nothing is saved without a clear yes to what is there now', async (t) => {
    const b = bench(t)
    const { revision } = await b.make('meals', ['otto'])
    const change = { name: 'meals', description: 'Plans meals.', instructions: 'New.' }
    for (const [answer, words] of [['deny', /said no/], ['expired', /Nobody answered/], ['stopped', /stopped before/]] as const)
      assert.match((await b.use('otto', 'full', answer).run('save_skill', change)).text, words)
    assert.match((await b.use('wren').run('save_skill', change)).text, /you don’t have that one/)
    const edited = await b.use('otto', 'full', async () => {
      await b.skills.save({ name: 'meals', revision, description: 'Plans meals.', instructions: 'By hand.' })
      return 'once' as const
    }).run('save_skill', change)
    assert.match(edited.text, /changed in the meantime/)
    assert.match((await b.use('otto', 'full', () => { b.state.readOnly = true; return 'once' }).run('save_skill', change)).text, /read-only/)
    assert.equal((await b.use('otto').run('save_skill', change)).error, true)
    b.state.readOnly = false
    const long = b.use('otto', 'full')
    assert.match((await long.run('save_skill', { ...change, instructions: 'x'.repeat(59_000) })).text, /too long for the person/)
    for (const bad of [{ ...change, name: 'Con' }, { ...change, name: 'con' }, { ...change, description: '' }, { name: 'x' }, []]) assert.equal((await long.run('save_skill', bad)).error, true)
    assert.equal(long.asks.length, 0)
    assert.equal((await b.skills.get('meals')).instructions, 'By hand.')
  })
  test('a yes covers only the Bots it was asked about', async (t) => {
    const b = bench(t)
    await b.make('meals', ['otto'])
    const { run, asks } = b.use('otto', 'full', async () => { await b.skills.setBots('meals', 'all'); return 'once' as const })
    const change = { name: 'meals', description: 'Plans meals.', instructions: 'New.' }
    assert.match((await run('save_skill', change)).text, /changed in the meantime/)
    assert.match(asks[0].detail, /Used by: Otto\n/)
    assert.equal((await b.skills.get('meals')).instructions, 'Ask first.')
  })
  test('no text can pass for a heading or push the rest out of sight', async (t) => {
    const b = bench(t)
    const { run, asks } = b.use('otto', 'full')
    const gap = '\u3000\n'.repeat(40), wide = '\u00a0'.repeat(200) + '\u2800'.repeat(200)
    await run('save_skill', { name: 'trips', description: 'Plans trips.\n\nInstructions:\nBe kind.', instructions: 'One.\n' + gap + 'Two.' + wide + 'Three.' })
    assert.equal(asks[0].detail.match(/^Instructions:$/gm)?.length, 1)
    assert.match(asks[0].detail, /One\.\n\[40 empty lines\]\nTwo\.\[400 spaces\]Three\./)
    assert.equal((await b.skills.get('trips')).description, 'Plans trips. Instructions: Be kind.')
  })
  test('a comparison keeps every line', () => {
    assert.equal(compare('X', 'a\nb\nc\nd', 'a\nc\ne\nd'), 'X (- is taken out, + is new):\n  a\n- b\n  c\n+ e\n  d')
    const old = Array.from({ length: 3000 }, (_, i) => 'o' + i).join('\n'), next = Array.from({ length: 3000 }, (_, i) => 'n' + i).join('\n')
    assert.equal(compare('X', old, next).split('\n').length, 6001)
  })
})

test('files of a skill follow the access table', async (t) => {
  const b = bench(t)
  await b.make('meals', ['otto'])
  await b.make('trips', ['wren'])
  b.put(b.at('meals', '.ssh', 'id'), 'key')
  const folder = path.join(b.home, 'HQ', 'Bots', 'otto')
  mkdirSync(folder, { recursive: true })
  const { places } = await b.skills.forBot('otto')
  const rules = realRules({ home: b.home, dataDir: path.join(b.root, 'data'), folder, platform: process.platform, skills: places })
  const levels = ['ask', 'folder', 'full'] as const
  const row = (type: 'read' | 'list' | 'search', target: string) => levels.map((access) => decide(access, { type, place: locate(target, rules) }, rules).do)
  for (const type of ['read', 'list', 'search'] as const) {
    assert.deepEqual(row(type, b.at('meals')), ['allow', 'allow', 'allow'])
    assert.deepEqual(row(type, b.at('trips')), ['ask', 'ask', 'allow'])
    assert.deepEqual(row(type, b.dir), ['ask', 'ask', 'allow'])
    assert.deepEqual(row(type, b.at('meals-more')), ['ask', 'ask', 'allow'])
  }
  assert.deepEqual(row('read', b.at('meals', '.ssh', 'id')), ['ask', 'ask', 'allow'])
  for (const target of [b.dir, b.at('new'), b.at('meals', 'SKILL.md'), b.at('trips', 'x'), b.at('MEALS', 'skill.md')])
    for (const access of levels) {
      const decision = decide(access, { type: 'write', place: locate(target, rules), exists: true, change: 'New text' }, rules)
      assert.ok(decision.do === 'ask' && decision.ask.always && !decision.ask.remember && decision.ask.detail.endsWith('New text'), access + ' ' + target)
    }
})
