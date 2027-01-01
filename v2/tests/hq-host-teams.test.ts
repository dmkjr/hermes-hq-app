import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { createModelDriver } from '../electron/hqHost/drivers/model'
import { chatAdapter } from '../electron/hqHost/drivers/openai'
import { cardsFor } from '../src/shared/chatCards'
import { allowsRead } from '../src/shared/readOnly'
import { fakeMac } from './support/fake-phone'
import { HQHost } from '../electron/hqHost/host'
import { localPrincipal } from '../electron/hqHost/wire'
import type { Driver, DriverEnd, Fields, HostDeps, HostPhone, HQProviderID, RunInput } from '../electron/hqHost/types'
import { canHaveTeam, type HQTeam } from '../src/shared/hqTeam'

const sid = 'agent:otto:main'
test('Team chat is available only in personal conversations', () => {
  assert.equal(canHaveTeam(sid), true)
  assert.equal(canHaveTeam('agent:otto:hq-side'), true)
  assert.equal(canHaveTeam('agent:otto:channel:slack'), false)
  assert.equal(canHaveTeam('agent:otto:cron:daily:1'), false)
  assert.equal(canHaveTeam(''), false)
})

const done: DriverEnd = { reason: 'done' }
const until = async (ready: () => unknown) => {
  for (let i = 0; i < 500; i++) {
    if (ready()) return
    await new Promise(next => setTimeout(next, 5))
  }
  assert.fail('The expected change did not arrive')
}

function fixture(t: TestContext, lead: HQProviderID = 'openai') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-team-')))
  const inputs: RunInput[] = []
  const state = {
    readonly: false, recipient: 'Sample', approvals: [] as Record<string, any>[], closed: [] as string[],
    run: async (input: RunInput): Promise<DriverEnd> => {
      input.emit({ type: 'thinking', delta: 'never share thoughts' })
      input.emit({ type: 'text', delta: 'Report from ' + input.bot })
      input.emit({ type: 'native', content: { secret: 'CONFIDENTIAL_blocks' } })
      input.emit({ type: 'usage', usage: { input: 123, output: 13, cost: .002 } })
      return done
    },
  }
  const drivers = new Map<string, Driver>()
  for (const id of ['openai', 'codex', 'claude-code'] as const) drivers.set(id, {
    id, status: async () => ({ id, name: id, state: 'ready', kind: 'app' }),
    models: async () => [{ id: 'sample', name: 'Example' }], close: async () => {},
    run(input) {
      inputs.push(input)
      return { done: state.run(input) }
    },
    release: id => state.closed.push(id),
  })
  const deps: HostDeps = {
    dir: join(root, 'store'), folders: join(root, 'Bots'), version: '2',
    drivers: { get: id => drivers.get(id), list: async () => [], models: async () => [], close: async () => {} },
    readOnly: () => state.readonly, recipient: () => ({ label: 'Sample', address: state.recipient }),
    tools: () => [], skills: async () => ({ text: 'CONFIDENTIAL_skills', places: { root, folders: [] } }),
  }
  let host = new HQHost(deps)
  t.after(async () => {
    await host.close()
    rmSync(root, { recursive: true, force: true })
  })
  const start = () => {
    host.listen((name, data) => {
      if (name === 'exec.approval.requested') state.approvals.push(data)
    })
    host.start()
  }
  for (const [name, provider] of [['Otto', lead], ['Ivy', 'claude-code'], ['Wren', 'codex']] as const)
    host.bots.create({ name, model: { provider, model: 'sample' }, instructions: 'You specialize in ' + name })
  start()
  const ask = (method: string, fields: Fields, phone?: HostPhone) =>
    host.request(method, fields, phone ? { phone, scopes: new Set() } : localPrincipal) as Promise<Record<string, any>>
  const get = (sessionKey = sid, phone?: HostPhone) => ask('hq.team.get', { sessionKey }, phone) as Promise<HQTeam>
  const members = async (ids: unknown[], phone?: HostPhone) =>
    ask('hq.team.set', { sessionKey: sid, members: ids, revision: (await get()).revision }, phone)
  const send = (message: string, idempotencyKey = 'first', phone?: HostPhone) =>
    ask('chat.send', { message, sessionKey: sid, idempotencyKey }, phone)
  const approve = async (index = 0, decision = 'allow-once', phone?: HostPhone) => {
    await until(() => state.approvals[index])
    const { id, revision } = state.approvals[index]
    return ask('approval.resolve', { id, revision, decision }, phone)
  }
  const save = (id: string, change: Parameters<typeof host.bots.save>[2]) => host.bots.save(id, host.bots.get(id)!.revision, change)
  return {
    drivers, state, inputs, get host() { return host }, get, members, ask, send, approve, save, idle: () => until(() => !host.busy()),
    async reopen() { await host.close(); host = new HQHost(deps); start() },
  }
}

const phone = { id: '1', name: 'Example iPad', full: false }
test('an explicit mention reviews attached text and keeps paths and other file types private', async t => {
  const s = fixture(t)
  await s.members(['ivy'])
  const file = (fileName: string, mimeType: string, content: string) =>
    ({ type: 'file', fileName, mimeType, content: Buffer.from(content).toString('base64') })
  await s.ask('chat.send', { message: '@ivy compare', sessionKey: sid, idempotencyKey: 'attachments',
    attachments: [file('plan.txt', 'text/plain', 'Garden in April'), file('archive.zip', 'application/zip', 'do not forward')] })
  await s.approve()
  await s.idle()
  const shared = s.inputs[0].message
  assert.equal(s.inputs[0].bot, 'ivy')
  assert.match(JSON.stringify(s.state.approvals[0]), /Garden in April/)
  assert.match(shared.text, /Garden in April/)
  assert.doesNotMatch(shared.text, /archive.zip|do not forward|\.hq\/attachments/)
  assert.deepEqual(shared.files, [])
})

test('team membership is explicit, scoped to the chat generation, versioned and checked on both devices', async t => {
  const s = fixture(t)
  assert.equal(allowsRead('hqHost', { action: 'team' }), true)
  assert.equal(allowsRead('hqHost', { action: 'teamStop' }), true)
  assert.equal(allowsRead('hqHost', { action: 'teamMembers' }), false)
  const empty = await s.get()
  assert.deepEqual(empty.members, [])
  for (const members of [['otto'], ['ivy', 'ivy'], ['other'], [true], ['wren', 'ivy', '', 'x', 'y']])
    await assert.rejects(s.members(members), { code: 'INVALID_REQUEST' })
  await s.members(['ivy'], phone)
  await assert.rejects(s.ask('hq.team.set', { sessionKey: sid, members: [], revision: empty.revision }), { code: 'CONFLICT' })
  assert.deepEqual((await s.get()).members, ['ivy'])
  assert.deepEqual((await s.get('agent:ivy:main')).members, [])
  await s.reopen()
  assert.deepEqual((await s.get()).members, ['ivy'])
  s.save('wren', { access: 'full', autoApprove: true })
  await assert.rejects(s.members(['wren'], phone), { code: 'FULL_ACCESS' })
  const view = await s.get(sid, phone)
  assert.equal(view.bots.find(bot => bot.id === 'wren')?.available, false)
  assert.doesNotMatch(JSON.stringify(view), /specialize|folder|instructions|autoApprove/)
  s.state.readonly = true
  assert.equal((await s.get()).editable, false)
  await assert.rejects(s.members([]), { code: 'READ_ONLY' })
  s.state.readonly = false
  await s.ask('sessions.reset', { key: sid })
  assert.deepEqual((await s.get()).members, [])
  await s.send('@team private again')
  await s.idle()
  assert.deepEqual(s.inputs.map(one => one.bot), ['otto'])
  assert.ok(!s.inputs[0].tools.some(tool => tool.name === 'delegate_task'))
})

test('a round shares only approved assignments and completed reports, then returns to its origin with attribution', async t => {
  const s = fixture(t)
  await s.send('CONFIDENTIAL_conversation', 'private')
  await s.idle()
  s.inputs.length = 0
  for (const id of ['otto', 'ivy', 'wren']) s.host.notes.save(id, s.host.notes.get(id).revision, 'CONFIDENTIAL_notes')
  await s.members(['ivy', 'wren'])
  await s.send('@team compare two designs')
  await s.approve()
  await s.approve(1, 'allow-once', phone)
  await s.idle()
  const [ivy, wren, lead] = s.inputs
  assert.deepEqual(s.inputs.map(one => one.bot), ['ivy', 'wren', 'otto'])
  for (const child of [ivy, wren]) {
    assert.deepEqual([child.guard.access, child.guard.autoApprove, child.resume], ['ask', false, undefined])
    assert.deepEqual([child.history, child.tools, child.message.files], [[], [], []])
    assert.match(child.instructions, /You specialize in/)
    assert.doesNotMatch(child.message.text + child.instructions, /CONFIDENTIAL_|never share/)
    assert.ok(s.state.closed.includes(child.sid))
    assert.notEqual(child.folder, s.host.bots.get(child.bot)!.folder)
    assert.equal(s.host.spending.report(child.bot, 0).reported, .002)
  }
  assert.match(wren.message.text, /Report from ivy/)
  assert.match(s.state.approvals[1].request.description, /Report from ivy/)
  assert.doesNotMatch(JSON.stringify(s.state.approvals), /CONFIDENTIAL_|never share/)
  assert.match(lead.message.text, /Report from ivy.*\n.*Report from wren/)
  assert.equal(lead.sid, sid)
  assert.equal(lead.tools.some(tool => tool.name === 'delegate_task'), false)
  const rows = s.host.store.runMessages(sid, 'first')
  assert.deepEqual(rows.filter(row => row.call).map(row => JSON.parse(row.text).results[0].agent), ['ivy', 'wren'])
  assert.equal(s.host.store.messages('agent:ivy:main').length, 0)
  await s.reopen()
  assert.deepEqual((await s.get()).tasks.map(one => [one.bot, one.status]), [['wren', 'done'], ['ivy', 'done']])
  await s.send('@ivy update', 'second')
  await s.approve(2)
  await s.idle()
  assert.match(s.inputs[3].message.text, /Report from wren/)
  await s.members(['wren'])
  await s.send('@team new group', 'third')
  await s.approve(3)
  await s.idle()
  assert.doesNotMatch(s.inputs[5].message.text, /Report from|update/)
  await s.ask('sessions.reset', { key: sid })
  assert.deepEqual((await s.get()).tasks, [])
})

for (const lead of ['openai', 'codex', 'claude-code'] as const) test(lead + ' can delegate by handle once, even auto-approval cannot share silently', async t => {
  const s = fixture(t, lead)
  for (const id of ['otto', 'ivy']) s.save(id, { access: 'full', autoApprove: true })
  await s.members(['ivy'])
  const original = s.state.run
  let output = ''
  s.state.run = async input => {
    if (input.bot === 'otto') {
      const tool = input.tools.find(one => one.name === 'delegate_task' && one.group === 'hq')!
      const delegate = (agent: string) => tool.run({ agent, goal: 'Check spelling' }, { id: 'a', signal: input.signal, progress() {} })
      assert.equal((await delegate('otto')).error, true)
      assert.equal((await delegate('wren')).error, true)
      output = (await delegate('ivy')).text
      assert.equal((await delegate('ivy')).error, true)
    }
    return original(input)
  }
  await s.send('Ask Ivy to review')
  await until(() => s.state.approvals.length)
  assert.equal(s.inputs.length, 1)
  assert.deepEqual(s.state.approvals[0].allowedDecisions, ['allow-once', 'deny'])
  await assert.rejects(s.approve(0, 'allow-session'), { code: 'INVALID_REQUEST' })
  await assert.rejects(s.approve(0, 'allow-once', phone), { code: 'FULL_ACCESS' })
  await s.approve()
  await s.idle()
  assert.match(output, /Report from ivy/)
  assert.equal(s.inputs.length, 2)
  assert.equal(s.inputs[1].tools.length, 0)
})

test('stop, removal, denial, changed recipients and late answers never continue a handoff', async t => {
  const s = fixture(t)
  await s.members(['ivy', 'wren'])
  await s.send('@team first')
  await s.approve(0, 'deny')
  await s.idle()
  assert.equal((await s.get()).tasks[0].status, 'declined')
  await s.send('@ivy second', 'second')
  await until(() => s.state.approvals.length === 2)
  s.state.recipient = 'Changed destination'
  await s.approve(1)
  await s.idle()
  assert.equal((await s.get()).tasks[0].status, 'stopped')
  await s.send('@team third', 'third')
  await until(() => s.state.approvals.length === 3)
  await s.members(['wren'])
  await s.idle()
  await assert.rejects(s.approve(2), { code: 'ALREADY_ANSWERED' })
  assert.ok(s.inputs.every(one => one.bot === 'otto'))
  const original = s.state.run
  let release!: () => void
  s.state.run = async input => {
    if (input.bot === 'wren') await new Promise<void>(done => release = done)
    return original(input)
  }
  await s.send('@wren finish', 'fourth')
  await s.approve(3)
  await until(() => !!release)
  const work = (await s.get()).tasks[0]
  assert.equal(work.status, 'working')
  await assert.rejects(s.ask('hq.team.stop', { sessionKey: 'agent:ivy:main', id: work.id }), { code: 'CONFLICT' })
  await s.ask('hq.team.stop', { sessionKey: sid, id: work.id }, phone)
  await s.idle()
  assert.ok(s.inputs.find(one => one.bot === 'wren')?.signal.aborted)
  release()
  await until(() => s.state.closed.length > 0)
  assert.equal((await s.get()).tasks[0].status, 'stopped')
  assert.doesNotMatch(JSON.stringify(s.host.store.runMessages(sid, 'fourth')), /Report from wren/)
})

test('a shared spending limit never waits on the app holding it, a directed round still works', async t => {
  const s = fixture(t, 'codex')
  await s.members(['ivy'])
  const spend = s.host.spending
  for (const model of ['codex/sample', 'claude-code/sample'])
    spend.save(spend.report('', 0).revision, { kind: 'price', model, price: { input: 1, output: 1 } })
  spend.save(spend.report('', 0).revision, { kind: 'limits', agentId: '', daily: 1, monthly: null })
  const original = s.state.run
  s.state.run = async input => {
    const tool = input.tools.find(one => one.name === 'delegate_task')
    if (tool) await tool.run({ agent: 'ivy', goal: 'Review' }, { id: 'b', signal: input.signal, progress() {} })
    return original(input)
  }
  await s.send('Ask Ivy')
  await s.approve()
  await s.idle()
  assert.match((await s.get()).tasks[0].result!, /spending limit/)
  await s.send('@ivy review', 'second')
  await s.approve(1)
  await s.idle()
  assert.equal((await s.get()).tasks[0].status, 'done')
})

test('the desktop action and a paired device share one roster, approval and attributed report on chat reopen', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-team-screen-')))
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => false })
  t.after(async () => { await mac.service.close(); rmSync(root, { recursive: true, force: true }) })
  const host = mac.host()
  Object.assign(mac.service['phones']!, { has: () => true, asHost: () => phone })
  const client = mac.service.client(() => {})
  await client.roster({})
  await client.open({ profile: 'otto', sid })
  const { team } = await mac.ask({ action: 'team', sessionKey: sid })
  await mac.ask({ action: 'teamMembers', sessionKey: sid, revision: team!.revision, members: ['wren'] })
  const paired = (method: string, p: Fields) => host.request(method, p, { phone, scopes: new Set() }) as Promise<Record<string, any>>
  assert.deepEqual((await paired('hq.team.get', { sessionKey: sid })).members, ['wren'])
  let approval: Fields | undefined
  host.listen((name, value) => { if (name === 'exec.approval.requested') approval = value })
  await client.send({ profile: 'otto', sid, id: randomUUID(), text: '@team compare gardens', files: [] })
  await until(() => approval)
  await paired('approval.resolve', { id: approval!.id, revision: approval!.revision, decision: 'allow-once' })
  await until(() => !host.busy())
  const rows = (await client.open({ profile: 'otto', sid })).rows
  const output = rows.find(row => row.role === 'tool' && row.name === 'delegate_task')
  assert.ok(output)
  const [card] = cardsFor(output)
  assert.equal(card?.kind, 'delegate')
  assert.equal(card.title, 'compare gardens')
  assert.match(card.details.join(' '), /Wren.*done/)
  assert.match(card.body!, /compare gardens/)
  assert.equal((await mac.ask({ action: 'team', sessionKey: sid })).team!.tasks[0].status, 'done')
  assert.doesNotMatch(mac.logs.join('\n'), /compare gardens/)
})

test('real model loop executes the HQ tool and returns the report to the calling model', async t => {
  const s = fixture(t)
  const bodies: any[] = []
  const driver = createModelDriver({
    id: 'openai', name: 'Fictional', kind: 'key', adapter: chatAdapter(), address: 'https://fictional.invalid/v1',
    key: () => 'fictional', models: async () => [{ id: 'sample', name: 'Sample', tools: true }],
    status: async () => ({ id: 'openai', name: 'Fictional', kind: 'key', state: 'ready' }),
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      const delta = bodies.length === 1 ? { tool_calls: [{ index: 0, id: 'call1', type: 'function',
        function: { name: 'delegate_task', arguments: JSON.stringify({ agent: 'ivy', goal: 'Compare gardens' }) } }] } : { content: 'Ivy answered.' }
      const event = { choices: [{ index: 0, delta, finish_reason: bodies.length === 1 ? 'tool_calls' : 'stop' }] }
      return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  s.drivers.set('openai', driver)
  await s.members(['ivy'])
  await s.send('Ask Ivy')
  await s.approve()
  await s.idle()
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0].tools[0].function.name, 'delegate_task')
  assert.match(bodies[1].messages.at(-1).content, /Report from ivy/)
  assert.match(s.host.store.messages(sid).at(-1)!.text, /Ivy answered/)
})

test('aborting the origin or deleting a specialist stops its run and closes pending requests', async t => {
  const s = fixture(t)
  await s.members(['ivy'])
  const original = s.state.run
  s.state.run = async input => {
    if (input.bot === 'ivy') {
      await new Promise<void>(resolve => input.signal.addEventListener('abort', () => resolve()))
      return { reason: 'stopped' }
    }
    return original(input)
  }
  await s.send('@ivy compare')
  await s.approve()
  await until(() => s.inputs.length)
  await s.ask('chat.abort', { sessionKey: sid })
  await s.idle()
  assert.equal(s.inputs[0].signal.aborted, true)
  assert.equal(s.host.store.getRun('first')!.state, 'stopped')
  await s.send('@ivy again', 'second')
  await s.approve(1)
  await until(() => s.inputs.length > 1)
  await s.host.bots.remove('ivy')
  await s.idle()
  assert.equal(s.inputs[1].signal.aborted, true)
  const next = s.host.bots.create({ name: 'Ivy', model: { provider: 'openai', model: 'sample' } })
  assert.equal(next.id, 'ivy')
  assert.deepEqual((await s.get()).members, [])
  assert.equal((await s.get()).tasks[0].status, 'stopped')
})

test('a restricted sender cannot use a member added on desktop, removing a sending phone cancels review', async t => {
  const s = fixture(t)
  s.save('wren', { access: 'full', autoApprove: true })
  await s.members(['wren', 'ivy'])
  await s.send('@wren hello', 'first', phone)
  await s.idle()
  assert.deepEqual(s.inputs.map(one => one.bot), ['otto'])
  assert.equal(s.state.approvals.length, 0)
  await s.send('@ivy hello', 'second', phone)
  await until(() => s.state.approvals.length)
  s.host.forgetPhone(phone.id)
  await s.idle()
  await assert.rejects(s.approve(), { code: 'ALREADY_ANSWERED' })
  assert.ok(!s.inputs.some(one => one.bot === 'ivy'))
})

test('the team handle is unambiguous, capped at four, and resolves every owner in order', async t => {
  const s = fixture(t)
  for (const name of ['Team', 'Pia']) s.host.bots.create({ name, model: { provider: 'openai', model: 'sample' } })
  const members = ['ivy', 'team', 'wren', 'pia']
  await s.members(members)
  await s.send('@team share the work')
  for (let i = 0; i < 4; i++) await s.approve(i)
  await s.idle()
  assert.deepEqual(s.inputs.map(one => one.bot), [...members, 'otto'])
  await s.send('@bot:team one more', 'second')
  await s.approve(4)
  await s.idle()
  assert.deepEqual(s.inputs.slice(5).map(one => one.bot), ['team', 'otto'])
  assert.ok(!s.inputs.some(one => one.bot !== 'otto' && !one.textOnly))
})

test('credentials are masked before review and before results reach the team, the original message stays intact', async t => {
  const s = fixture(t)
  await s.members(['ivy', 'wren'])
  const original = s.state.run
  s.state.run = async input => {
    if (input.bot !== 'ivy') return original(input)
    input.emit({ type: 'text', delta: 'Fictional report\nAuthorization: Bearer sample-result-value' })
    return done
  }
  await s.send('@team Review this\nAuthorization: Bearer sample-input-value')
  await s.approve()
  await s.approve(1)
  await s.idle()
  assert.match(s.inputs[0].message.text, /••••/)
  assert.match(s.inputs[1].message.text, /Fictional report/)
  assert.match(s.inputs[2].message.text, /sample-input-value/)
  assert.doesNotMatch(s.inputs[2].message.text, /sample-result-value/)
  const group = [s.state.approvals, s.inputs.slice(0, 2).map(child => child.message), (await s.get()).tasks]
  assert.doesNotMatch(JSON.stringify(group), /sample-(input|result)-value/)
})

test('a directed message sent after adding a team mid-reply stays separate from an ordinary follow-up', async t => {
  const s = fixture(t)
  const driver = s.drivers.get('openai')!
  const initial = driver.run
  const offered: string[] = []
  let finish!: () => void
  driver.run = input => {
    if (input.run !== 'first') return initial(input)
    return {
      done: new Promise<DriverEnd>(resolve => { finish = () => { input.emit({ type: 'text', delta: 'Good' }); resolve(done) } }),
      async steer(message) { offered.push(message.text); return false },
    }
  }
  await s.send('first')
  await until(() => !!finish)
  await s.members(['ivy'])
  await s.send('@ivy read this', 'second')
  await s.send('personal follow-up', 'third')
  assert.deepEqual(offered, [])
  finish()
  await s.approve()
  await s.idle()
  assert.deepEqual(s.inputs.map(one => one.bot), ['ivy', 'otto', 'otto'])
  assert.doesNotMatch(s.inputs[0].message.text, /personal follow-up/)
  assert.equal(s.inputs.at(-1)?.message.text, 'personal follow-up')
})

test('a side chat keeps its own team, and neither a hidden task chat nor the lead’s main chat can share its context', async t => {
  const s = fixture(t)
  const hidden = await s.ask('sessions.create', { agentId: 'otto', hidden: true })
  await assert.rejects(s.get(hidden.key), { code: 'INVALID_REQUEST' })
  const side = await s.ask('sessions.create', { agentId: 'otto' })
  const sessionKey = side.key
  const team = await s.get(sessionKey)
  await s.ask('hq.team.set', { sessionKey, revision: team.revision, members: ['ivy'] })
  await s.ask('chat.send', { sessionKey, message: '@ivy side conversation', idempotencyKey: 'side' })
  await s.approve()
  await s.idle()
  assert.deepEqual((await s.get(sessionKey)).tasks.map(task => task.goal), ['side conversation'])
  assert.equal(s.inputs[1].sid, sessionKey)
  assert.deepEqual((await s.get()).tasks, [])
  assert.deepEqual((await s.get()).members, [])
  await s.members(['ivy'])
  await s.send('@team main conversation')
  await s.approve(1)
  await s.idle()
  assert.doesNotMatch(s.inputs[2].message.text, /side conversation|Report from ivy/)
})

test('a specialist cannot inherit Full access, command approval, session grants or questions from the lead', async t => {
  const s = fixture(t)
  for (const id of ['otto', 'ivy']) s.save(id, { access: 'full', autoApprove: true })
  await s.members(['ivy'])
  const original = s.state.run
  const decisions: unknown[] = []
  s.state.run = async input => {
    if (input.bot === 'ivy') {
      const action = { title: 'Fictional', detail: 'Fictional action', remember: 'command:sample' }
      decisions.push(await input.guard.approve({ kind: 'command', ...action }))
      decisions.push(await input.guard.question([{ id: '1', question: 'Fictional' }]))
      decisions.push(await input.guard.approve({ kind: 'access', ...action }))
    }
    return original(input)
  }
  await s.send('@ivy review')
  await s.approve()
  await until(() => s.state.approvals.length === 2)
  assert.deepEqual(s.state.approvals[1].allowedDecisions, ['allow-once', 'deny'])
  await s.approve(1, 'deny')
  await s.idle()
  assert.deepEqual(decisions, ['deny', undefined, 'deny'])
})
