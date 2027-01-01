import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { InstalledAgents, runAgent } from '../electron/hqHost/installedAgent'
import type { ToolContext } from '../electron/hqHost/types'
import { allowsRead } from '../src/shared/readOnly'
import { plainCipher } from './support/fake-phone'

const fake = fileURLToPath(new URL('./support/fake-agent.mjs', import.meta.url))
const signal = new AbortController().signal
const call = { id: 'fixture', signal, progress() {} }
test('an ACP brief gets one bounded report, no other session, file access or implicit permissions', async () => {
  const app = { file: process.execPath, args: [fake], env: {} }
  const cwd = realpathSync(process.cwd())
  assert.equal(await runAgent(app, cwd, 'pear', signal), 'pear report')
  await assert.rejects(runAgent(app, cwd, 'too much', signal))
  await assert.rejects(runAgent(app, cwd, 'wait', AbortSignal.timeout(100)))
  await assert.rejects(runAgent(app, cwd, 'pear', AbortSignal.abort()))
})

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hq-agent-')))
  const program = join(dir, 'fixture.mjs')
  writeFileSync(program, '#!' + process.execPath + '\n' + readFileSync(fake, 'utf8'), { mode: 0o700 })
  const bot = { order: 9, access: 'full', folder: dir }
  const flags = { available: true, yes: true, called: 0 }
  const agents = new InstalledAgents({ dir, home: dir, cipher: plainCipher, bot: () => bot,
    available: () => flags.available, environment: () => ({ HQ_ACCOUNT_SECRET: 'must stay private' }) })
  t.after(() => { agents.clear(); rmSync(dir, { recursive: true, force: true }) })
  const context: ToolContext = {
    bot: 'wren', folder: dir, sid: 'chat', run: '1', interactive: { sessionId: 'fixture', signal, name: 'Wren' },
    guard: { access: 'full', autoApprove: true, question: async () => undefined, approve: async ask => {
      assert.equal(ask.kind, 'control')
      assert.equal(ask.always, true)
      assert.ok(ask.detail.includes('pear'))
      flags.called++
      return flags.yes ? 'once' : 'deny'
    } },
    memory: { read: () => assert.fail(), write: () => assert.fail() },
  }
  return { bot, flags, agents, context, program }
}
test('only a saved full-access Bot without spending caps can use its program in live chat', async t => {
  const { agents, context, program, flags, bot } = setup(t)
  const revision = agents.status('wren').revision
  assert.equal(agents.tools(context).length, 0)
  assert.equal(allowsRead('hqHost', { action: 'setInstalledAgent' }), false)
  await assert.rejects(agents.configure('wren', revision, '-c', async () => assert.fail()))
  await agents.configure('wren', revision, '', async () => process.platform === 'win32' ? process.execPath : program)
  await assert.rejects(agents.configure('wren', revision, null, async () => undefined))
  assert.equal(agents.tools({ ...context, interactive: undefined }).length, 0)
  const tool = agents.tools(context)[0]
  flags.yes = false
  assert.ok((await tool.run({ brief: 'pear' }, call)).error)
  assert.equal(flags.called, 1)
  flags.available = false
  assert.equal(agents.tools(context).length, 0)
  assert.ok((await tool.run({ brief: 'pear' }, call)).error)
  assert.equal(flags.called, 1)
  flags.available = true
  bot.order++
  assert.equal(agents.tools(context).length, 0)
  assert.equal(agents.status('wren').name, '')
})
test('handoffs stop on revocation and the program needs fresh selection after it changes',
  { skip: process.platform === 'win32' }, async t => {
    const { agents, flags, context, program } = setup(t)
    const enable = () => agents.configure('wren', agents.status('wren').revision, '', async () => program)
    await enable()
    const tool = agents.tools(context)[0]
    assert.match((await tool.run({ brief: 'pear' }, call)).text, /pear report/)
    appendFileSync(program, '\n')
    assert.ok((await tool.run({ brief: 'pear' }, call)).error)
    assert.equal(flags.called, 1)
    await enable()
    const refreshed = agents.tools(context)[0]
    context.guard.approve = async () => 'once'
    const pending = refreshed.run({ brief: 'wait' }, call)
    await new Promise(resolve => setTimeout(resolve, 70))
    await agents.configure('wren', agents.status('wren').revision, null, async () => assert.fail())
    assert.ok((await pending).error)
    assert.equal(agents.tools(context).length, 0)
  })
