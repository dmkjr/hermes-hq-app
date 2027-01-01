import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type WebSocket from 'ws'
import { PrivateRecord } from '../electron/privateRecord'
import { DirectApps } from '../electron/hqHost/directApps'
import { HostChannels, type BeforeChannelChat, type ChannelEvent } from '../electron/hqHost/channels'
import { ChannelAPI, SlackInstall } from '../electron/hqHost/channels/api'
import { listen, socket, verifiedMessages, type Listener } from '../electron/hqHost/channels/listen'
import { access, discordMessage, slackMessage, telegramMessage, type Account, type Incoming } from '../electron/hqHost/channels/messages'
import { HQHost } from '../electron/hqHost/host'
import type { Driver, Fields, RunInput } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import type { WorkflowDetail } from '../src/shared/hqWorkflows'
import type { Channel } from '../src/shared/hqChannels'

const now = 1800000000
const tokens = { slack: 'xoxb-fictional', telegram: '1234:fictional', discord: 'fictional.discord', whatsapp: 'fictional.whatsapp' }
const appSecret = 'fictional-signing-test'
const appToken = 'xapp-fictional'
const wa: Account = { provider: 'whatsapp', account: '3000', token: tokens.whatsapp, appSecret }
const slack: Account = { provider: 'slack', account: 'U991', team: 'T444', token: tokens.slack, appToken }
const discord: Account = { provider: 'discord', account: '7000', token: tokens.discord }
const telegram = { update_id: 51, message: { from: { id: 42, is_bot: false }, chat: { id: -100, type: 'supergroup' },
  message_id: 7, message_thread_id: 5, date: now, text: 'tea' } }
const im: Incoming = { sender: '42', chat: '42', messageId: '8', group: false, at: now, text: 'apple' }
const packet = { type: 'events_api', envelope_id: 'envelope', payload: { type: 'event_callback', team_id: 'T444',
  authorizations: [{ is_bot: true, user_id: slack.account }], event: { type: 'message', user: 'U111', channel: 'C222',
    text: 'tea', ts: now + '.1234', thread_ts: now + '.0001' } } }
const discordPacket = { op: 0, t: 'MESSAGE_CREATE', s: 100, d: { id: '502', channel_id: '901', guild_id: '600', type: 0,
  author: { id: '402' }, content: 'tea', timestamp: new Date(now * 1000).toISOString() } }
const waRaw = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages',
  value: { messaging_product: 'whatsapp', metadata: { phone_number_id: wa.account }, messages: [
    { id: 'wamid.demo', from: '15550100123', timestamp: String(now), type: 'text', text: { body: 'tea' } },
  ] } }] }] }))
const signed = 'sha256=' + createHmac('sha256', appSecret).update(waRaw).digest('hex')
async function until(check: () => boolean) {
  for (let count = 0; count < 300; count++) {
    if (check()) return
    await sleep(5)
  }
  assert.fail('No reply arrived')
}

function fixture(t: TestContext, beforeChat?: BeforeChannelChat) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-channels-'))
  const plain = new Map<string, string>()
  let locked = false, readOnly = false
  const cipher = {
    isEncryptionAvailable: () => !locked,
    encryptString(v: string) { const id = randomUUID(); plain.set(id, v); return Buffer.from(id) },
    decryptString(bytes: Buffer) { return plain.get(bytes.toString())! },
  }
  const lookups: string[] = []
  let direct: DirectApps
  const inputs: RunInput[] = [], sent: { provider: Channel; data: Fields }[] = []
  const driver: Driver = {
    id: 'openai',
    status: async () => ({ id: 'openai', name: 'Pond', kind: 'key', state: 'ready' }),
    models: async () => [{ id: 'pond', name: 'Pond' }],
    run(input) {
      inputs.push(input)
      if (input.tools.some(tool => tool.name === 'direct_notion')) {
        const done = input.tools[0].run({ action: 'notion-search', arguments: { query: 'Garden' } },
          { id: 'example', signal: input.signal, progress() {} }).then(output => {
            input.emit({ type: 'text', delta: output.text })
            return { reason: 'done' as const }
          })
        return { done }
      }
      input.emit({ type: 'text', delta: 'reply to ' + input.message.text })
      return { done: Promise.resolve({ reason: 'done' }) }
    },
    close: async () => {},
  }
  const host = new HQHost({ dir, folders: join(dir, 'Bots'), version: '2', tools: () => [], readOnly: () => readOnly,
    notionGrant: id => direct.notionGrant(id), notionRead: (bot, guard) => direct.tools({ bot, guard }, true)[0],
    drivers: { get: () => driver, list: async () => [], models: async () => [{ provider: await driver.status(), models: await driver.models() }], close: async () => {} } })
  for (const name of ['Otto', 'Wren']) host.bots.create({ name, model: { provider: 'openai', model: 'pond' }, access: 'ask' })
  direct = new DirectApps({ dir, cipher, readOnly: () => readOnly, changed() {}, bot: id => host.store.getBot(id),
    fetch: async (url, init) => {
      assert.equal(String(url), 'https://mcp.notion.com/mcp')
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fictional-lookup')
      const { id, method, params } = JSON.parse(String(init?.body))
      if (method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (method === 'tools/call') lookups.push(params.name)
      const result = method === 'initialize' ? { protocolVersion: '2025-06-18' }
        : method === 'tools/list' ? { tools: [{ name: 'notion-search', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: 'Garden opens Friday.' }] }
      return Response.json({ jsonrpc: '2.0', id, result })
    } })
  const connectNotion = () => new PrivateRecord(join(dir, 'direct', 'otto.notion.bin'), cipher,
    (v: unknown): v is Fields => !!v).write({ revision: 'approved', mode: 'write', owner: host.store.getBot('otto')!.order,
      token: { access: 'fictional-lookup', client: 'example' } })
  host.start()
  const receivers = new Map<Channel, Listener>()
  const calls: string[] = []
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(init?.redirect, 'error')
    const method = url.pathname.split('/').at(-1)!
    calls.push(method)
    const answer = (data: unknown) => Response.json(data)
    const auth = new Headers(init?.headers).get('authorization')
    if (method === 'oauth.v2.access') {
      assert.equal((init?.body as URLSearchParams).get('code'), 'fictional-code')
      return answer({ ok: true, token_type: 'bot', access_token: tokens.slack })
    }
    if (method === 'apps.connections.open') {
      assert.equal(auth, 'Bearer ' + appToken)
      return answer({ ok: true, url: 'wss://wss-primary.slack.com/fixture' })
    }
    const provider = (Object.keys(tokens) as Channel[]).find(id => id === 'telegram'
      ? url.pathname.includes('/bot' + tokens.telegram + '/') : auth === (id === 'discord' ? 'Bot ' : 'Bearer ') + tokens[id])
    if (!provider) throw Error('unexpected request')
    if (method === 'auth.test') return answer({ ok: true, user_id: slack.account, team_id: slack.team, bot_id: 'B333' })
    if (method === 'getMe') return answer({ ok: true, result: { id: 1234, is_bot: true } })
    if (method === 'getWebhookInfo') return answer({ ok: true, result: { url: '' } })
    if (method === '@me') return answer({ bot: true, id: discord.account })
    if (method === wa.account) return answer({ id: wa.account, display_phone_number: 'Inbox' })
    if (provider === 'discord') assert.equal(url.pathname, '/api/v10/channels/901/messages')
    if (provider === 'whatsapp') assert.equal(url.pathname, '/v24.0/3000/messages')
    sent.push({ provider, data: JSON.parse(String(init?.body)) })
    return answer({ ok: true, ts: '1.23', result: { message_id: 11 }, id: '1', messages: [{ id: 'sent' }] })
  }
  const channels = new HostChannels({ dir, cipher, host, fetch: request, beforeChat, now: () => now * 1000, readOnly: () => readOnly,
    listen: async (_api, account, listener) => { receivers.set(account.provider, listener); listener.ready() } })
  host.addMethods(channels.methods)
  channels.bindWorkflows()
  channels.start()
  t.after(async () => { channels.stop(); await host.close(); rmSync(dir, { recursive: true, force: true }) })
  const enable = (provider: Channel, fields: Fields = {}) => channels.change({
    action: 'enable', agentId: 'otto', revision: channels.status().revision, confirm: true, provider, token: tokens[provider], senders: '42', room: '', ...fields,
  })
  const receive = (provider: Channel, event: Incoming) => receivers.get(provider)!.receive(event)
  return { host, channels, enable, receivers, receive, calls, sent, inputs, dir, connectNotion, lookups, lock: () => { locked = true }, readOnly: () => { readOnly = true } }
}

test('four official adapters verify identity, feed HQ chat and return only to the originating conversation', async t => {
  const { enable, inputs, sent, receive, channels, dir } = fixture(t)
  await enable('slack', { senders: 'U111', room: 'C222', appToken })
  await enable('telegram', { room: '-100', agentId: 'wren' })
  await enable('discord', { senders: '402', room: '901' })
  const status = await enable('whatsapp', { senders: '15550100123', phoneId: wa.account, appSecret, verifyToken: 'fictional-verify-token' })
  assert.equal(status.routes.length, 4)
  assert.doesNotMatch(JSON.stringify(status), /fictional|token|secret/i)
  assert.doesNotMatch(readFileSync(join(dir, 'channels.bin')).toString(), /fictional|15550100123|token|secret/i)
  receive('slack', slackMessage(slack, packet)!)
  receive('telegram', telegramMessage(telegram)!)
  receive('discord', discordMessage(discord, discordPacket)!)
  receive('whatsapp', verifiedMessages(wa, signed, waRaw)[0])
  await until(() => sent.length === 4)
  assert.equal(new Set(inputs.map(i => i.sid)).size, 4)
  assert.equal(inputs.filter(i => i.bot === 'wren').length, 1)
  assert.ok(inputs.every(i => i.sid.startsWith('agent:' + i.bot + ':channel:')))
  const body = (p: Channel) => sent.find(s => s.provider === p)!.data
  assert.equal(body('slack').thread_ts, packet.payload.event.thread_ts)
  assert.equal(body('slack').channel, 'C222')
  assert.equal(body('slack').text, 'reply to tea')
  assert.deepEqual(body('telegram').reply_parameters, { message_id: 7 })
  assert.equal(body('telegram').message_thread_id, 5)
  assert.equal(body('telegram').chat_id, '-100')
  assert.deepEqual(body('discord').message_reference, { message_id: '502', channel_id: '901' })
  assert.deepEqual(body('discord').allowed_mentions, { parse: [], replied_user: false })
  assert.deepEqual(body('whatsapp').context, { message_id: 'wamid.demo' })
  assert.equal(body('whatsapp').to, '15550100123')
  assert.ok(!channels.status().routes.some(r => r.failed))
})

test('reviewed retries never repeat provider-confirmed parts of the same delivery after restart', async t => {
  let source: ChannelEvent | undefined
  const { channels, enable, receive, sent } = fixture(t, event => { source = event; return true })
  await enable('telegram')
  receive('telegram', im)
  await until(() => !!source)
  const text = 'A'.repeat(3999) + '🍎' + 'B'.repeat(80)
  await channels.send(source!, text, undefined, 'reviewed')
  channels.stop()
  channels.start()
  await channels.send(source!, text, undefined, 'reviewed')
  assert.equal(sent.length, 2)
  assert.equal(sent.map(part => part.data.text).join(''), text)
})

test('Slack app mentions share a receipt with the equivalent message event', async t => {
  const { enable, receive, inputs, sent } = fixture(t)
  await enable('slack', { senders: 'U111', room: 'C222', appToken })
  const event = { ...packet.payload.event, type: 'app_mention', text: '<@U991> find the brief' }
  const mention = slackMessage(slack, { ...packet, payload: { ...packet.payload, event } })!
  receive('slack', { ...mention, sender: 'U222' })
  receive('slack', mention)
  receive('slack', slackMessage(slack, packet)!)
  await until(() => sent.length > 0)
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0].message.text, event.text)
  assert.equal(sent[0].data.thread_ts, event.thread_ts)
})

test('a Slack mention can research Notion, pass facts to another Bot and send just one reviewed thread reply', async t => {
  const { enable, host, inputs, sent, connectNotion, lookups, receive } = fixture(t)
  connectNotion()
  await enable('slack', { room: 'C222', senders: 'U111', appToken })
  const change = (p: Fields) => host.request('hq.workflows.change', { agentId: 'otto', ...p }, localPrincipal)
  const { id } = await change({ op: 'save', definition: {
    name: 'Garden help', trigger: 'slack', sender: 'U111', channel: 'C222', cron: '', delivery: 'reply',
    steps: [{ botId: 'otto', approval: true, notion: true, contains: '', prompt: 'Look it up' },
      { botId: 'wren', approval: false, contains: '', prompt: 'Draft a reply' }],
  } }) as { id: string }
  const approve = async (step: number) => {
    const { item, run } = await host.request('hq.workflows.get', { agentId: 'otto', id }, localPrincipal) as WorkflowDetail
    assert.equal(run?.status, 'approval')
    assert.equal(run?.step, step)
    await change({ id, op: 'approve', revision: item.revision, runId: run?.id, version: run?.version })
  }
  const mention = slackMessage(slack, { ...packet, payload: { ...packet.payload, event: { ...packet.payload.event, type: 'app_mention' } } })!
  receive('slack', mention)
  receive('slack', mention)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(inputs.length, 0)
  await approve(0)
  await until(() => inputs.length === 2)
  assert.deepEqual(lookups, ['notion-search'])
  assert.deepEqual(inputs.map(i => i.bot), ['otto', 'wren'])
  assert.equal(sent.length, 0)
  await approve(2)
  await until(() => sent.length > 0)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].data.thread_ts, mention.thread)
  assert.match(String(sent[0].data.text), /Garden opens Friday/)
  assert.doesNotMatch(String(sent[0].data.text), /fictional-/)
})

test('a matched message runs once and reviewed delivery is bound to the original grant and topic', async t => {
  const { enable, channels, receive, host, sent, inputs } = fixture(t)
  const status = await enable('telegram', { room: '-100' })
  const change = (p: Fields) => host.request('hq.workflows.change', { agentId: 'otto', ...p }, localPrincipal)
  const { id } = await change({ op: 'save', definition: {
    name: 'Tea', trigger: 'telegram', sender: '42', channel: '-100', cron: '', delivery: 'reply',
    steps: [{ botId: 'wren', approval: false, contains: '', prompt: 'Translate to French' }],
  } }) as { id: string }
  const get = () => host.request('hq.workflows.get', { agentId: 'otto', id }, localPrincipal) as Promise<WorkflowDetail>
  const approve = async () => {
    const { item, run } = await get()
    assert.equal(run?.status, 'approval')
    await change({ id, op: 'approve', revision: item.revision, runId: run?.id, version: run?.version })
  }
  const event = telegramMessage(telegram)!
  receive('telegram', event)
  receive('telegram', event)
  await until(() => inputs.length > 0)
  await sleep(10)
  assert.equal(sent.length, 0)
  assert.deepEqual(inputs.map(i => i.bot), ['wren'])
  assert.deepEqual(inputs[0].tools, [])
  await approve()
  await until(() => sent.length > 0)
  assert.equal(sent[0].data.message_thread_id, 5)
  assert.deepEqual(sent[0].data.reply_parameters, { message_id: 7 })
  receive('telegram', { ...event, messageId: '88' })
  await until(() => inputs.length > 1)
  await sleep(10)
  await channels.change({ action: 'remove', agentId: 'otto', provider: 'telegram', revision: status.revision, confirm: true })
  await enable('telegram', { room: '-100' })
  await approve()
  await sleep(10)
  assert.equal((await get()).run?.status, 'failed')
  assert.equal(sent.length, 1)
  assert.equal(inputs.length, 2)
})

test('hooks run once before chat, may consume an event, and never receive secrets or disallowed messages', async t => {
  const events: ChannelEvent[] = []
  const { enable, channels, receive, inputs, sent, receivers } = fixture(t, async (event, reply) => {
    assert.ok(Object.isFrozen(event))
    events.push(event)
    if (event.text === 'skip') { await reply('handled'); return true }
    if (event.text === 'stop') throw Error('closed')
  })
  const status = await enable('telegram', { senders: '42, 43' })
  receive('telegram', { ...im, sender: '99' })
  receive('telegram', { ...im, group: true, chat: '-100' })
  receive('telegram', { ...im, at: now - 1 })
  receive('telegram', im)
  receive('telegram', im)
  receive('telegram', { ...im, messageId: '9', text: 'skip' })
  receive('telegram', { ...im, messageId: '10', text: 'pear' })
  await until(() => sent.length === 3)
  assert.deepEqual(sent.map(s => s.data.text), ['reply to apple', 'handled', 'reply to pear'])
  assert.equal(inputs[0].sid, inputs[1].sid)
  assert.ok(inputs[1].history.some(m => m.text === 'apple' && m.apps && m.web))
  assert.doesNotMatch(JSON.stringify(events), /fictional|token|secret/i)
  channels.stop()
  channels.start()
  receive('telegram', im)
  receive('telegram', { ...im, sender: '43', chat: '43' })
  await until(() => sent.length === 4)
  assert.notEqual(inputs.at(-1)?.sid, inputs[0].sid)
  assert.equal(events.length, 4)
  await channels.send(events[0], 'follow-up')
  assert.deepEqual(sent.at(-1)!.data.reply_parameters, { message_id: 8 })
  await assert.rejects(channels.send({ ...events[0], chat: '900' }, 'no'))
  await assert.rejects(channels.send({ ...events[0], thread: '2' }, 'no'))
  receive('telegram', { ...im, messageId: '11', text: 'stop' })
  await until(() => channels.status().routes[0].failed)
  assert.equal(inputs.length, 3)
  const target = { provider: 'telegram', agentId: 'otto', sender: '42' } as const
  await assert.rejects(channels.send({ ...target, sender: '44' }, 'no'))
  await assert.rejects(channels.send({ ...target, agentId: 'wren' }, 'no'))
  await channels.send(target, 'yes')
  assert.equal(sent.at(-1)!.data.chat_id, '42')
  const old = receivers.get('telegram')!
  await channels.change({ action: 'remove', agentId: 'otto', provider: 'telegram', revision: status.revision, confirm: true })
  assert.ok(old.signal.aborted)
  old.receive({ ...im, messageId: '15' })
  await assert.rejects(channels.send(target, 'no'))
  assert.equal(events.length, 5)
})

test('no implicit route, wildcard, group, duplicate account, stale grant, read-only change or insecure fallback', async t => {
  const { channels, enable, calls, receivers, host, lock, readOnly } = fixture(t)
  assert.equal(receivers.size, 0)
  for (const fields of [{ confirm: false }, { confirm: 'true' }, { senders: '*' }, { senders: '' }, { room: 'room' }, { agentId: 'missing' }])
    await assert.rejects(enable('telegram', fields))
  assert.throws(() => access('whatsapp', '15550100123', '900'))
  assert.equal(calls.length, 0)
  await enable('telegram')
  await assert.rejects(enable('telegram', { agentId: 'wren' }), /already in use/)
  await assert.rejects(enable('discord', { revision: 'empty' }), /changed/)
  const bot = host.bots.get('wren')!
  host.bots.save('wren', bot.revision, { access: 'full' })
  await assert.rejects(enable('discord', { agentId: 'wren' }), /Ask first/)
  lock()
  assert.throws(() => channels.status(), /secure storage/)
  channels.refresh()
  assert.ok(receivers.get('telegram')!.signal.aborted)
  readOnly()
  await assert.rejects(channels.change({ provider: 'slack', confirm: true, action: 'install', agentId: 'otto' }))
})

test('Slack OAuth binds the redirect, state, initiating Bot, room and caller, consumes the code once and expires', async t => {
  const { channels, calls } = fixture(t)
  const begin = { provider: 'slack', action: 'install', agentId: 'otto', confirm: true, revision: 'empty', room: '', senders: 'U111',
    clientId: '12.34', redirect: 'https://install.example.test/done' }
  const url = new URL((await channels.change(begin)).url!)
  assert.equal(url.origin, 'https://slack.com')
  assert.equal(url.searchParams.get('scope'), 'chat:write,im:history')
  assert.doesNotMatch(url.toString(), /fictional/)
  const callback = begin.redirect + '?code=fictional-code&state=' + url.searchParams.get('state')
  const finish = { ...begin, action: 'enable', appToken, clientSecret: 'fictional-client', callback }
  for (const fields of [{ callback: callback + '-wrong' }, { callback: callback.replace('/done', '/else') }, { agentId: 'wren' }, { room: 'C333' }])
    await assert.rejects(channels.change({ ...finish, ...fields }))
  assert.equal(calls.length, 0)
  await channels.change(finish)
  assert.deepEqual(calls, ['oauth.v2.access', 'auth.test', 'apps.connections.open'])
  await assert.rejects(channels.change(finish))
  const flow = new SlackInstall()
  assert.throws(() => flow.begin('one', { ...begin, redirect: 'http://example.test/' }, now))
  const state = new URL(flow.begin('one', begin, now)).searchParams.get('state')
  const after = { ...finish, callback: begin.redirect + '?code=fictional-code&state=' + state }
  assert.throws(() => flow.finish('two', after, now))
  assert.throws(() => flow.finish('one', after, now + 600001))
})

test('only trusted envelopes, original human text, the configured business phone and the exact signed bytes pass', () => {
  assert.equal(slackMessage({ ...slack, team: 'T999' }, packet), undefined)
  assert.equal(slackMessage({ ...slack, account: 'U555' }, packet), undefined)
  assert.equal(slackMessage(slack, { ...packet, payload: { ...packet.payload, event: { ...packet.payload.event, bot_id: 'B222' } } }), undefined)
  assert.equal(discordMessage(discord, { ...discordPacket, d: { ...discordPacket.d, webhook_id: 'x' } }), undefined)
  assert.equal(telegramMessage({ message: { ...telegram.message, sender_chat: {} } }), undefined)
  assert.equal(telegramMessage({ message: { ...telegram.message, from: { id: 42, is_bot: true } } }), undefined)
  assert.deepEqual(verifiedMessages({ ...wa, account: '999' }, signed, waRaw), [])
  assert.throws(() => verifiedMessages(wa, signed, Buffer.concat([waRaw, Buffer.from(' ')])))
  assert.throws(() => verifiedMessages(wa, '', waRaw))
})

test('Slack ACK and Discord identify, heartbeat and disconnect use only fictional sockets', async () => {
  for (const account of [slack, discord]) {
    const controls: Fields[] = [], events: Incoming[] = [], stop = new AbortController()
    const fake = Object.assign(new EventEmitter(), { readyState: 1, terminate() {}, ping() {}, send(data: string) { controls.push(JSON.parse(data)) } })
    const done = socket('wss://example.test/', account, {
      signal: stop.signal, receive: event => events.push(event), ready() {}, retrying() {},
    }, () => fake as unknown as WebSocket)
    const emit = (data: unknown) => fake.emit('message', Buffer.from(JSON.stringify(data)))
    if (account.provider === 'slack') {
      emit({ type: 'hello' })
      emit(packet)
      assert.deepEqual(controls, [{ envelope_id: 'envelope' }])
    } else {
      emit({ op: 10, d: { heartbeat_interval: 40000 } })
      emit({ op: 0, t: 'READY', d: { user: { id: discord.account } } })
      emit(discordPacket)
      emit({ op: 1 })
      assert.equal(controls[0].op, 2)
      assert.deepEqual(controls[1], { op: 1, d: 100 })
    }
    stop.abort()
    await done
    assert.equal(events.length, 1)
  }
})

test('polling advances after receipt and provider failures never echo request credentials', async () => {
  const stop = new AbortController(), offsets: number[] = [], got: Incoming[] = []
  const api = new ChannelAPI(async (_input, init) => {
    const { offset } = JSON.parse(String(init?.body))
    if (offset) { offsets.push(offset); stop.abort() }
    return Response.json({ ok: true, result: offset ? [] : [telegram] })
  })
  await listen(api, { provider: 'telegram', account: '1234', token: tokens.telegram },
    { ready() {}, retrying() {}, receive: event => got.push(event), signal: stop.signal })
  assert.deepEqual(offsets, [52])
  assert.equal(got.length, 1)
  const bad = new ChannelAPI(async input => { throw Error(String(input)) })
  await assert.rejects(bad.verify('telegram', { token: tokens.telegram }, new AbortController().signal),
    (err: Error) => !err.message.includes(tokens.telegram) && err.message.includes('credentials'))
})

test('paired phones require fresh confirmation, cannot read keys and cannot save after removal', async t => {
  const { channels, host, calls } = fixture(t)
  const principal = { phone: { id: 'one', name: 'Fixture', full: false }, scopes: new Set<string>() }
  const p = { action: 'enable', agentId: 'otto', provider: 'telegram', token: tokens.telegram, revision: 'empty', senders: '42', room: '' }
  const ask = (q: Fields) => host.request('hq.channels.change', q, principal)
  await assert.rejects(ask(p))
  await assert.rejects(ask({ ...p, confirm: 'yes' }))
  assert.equal(calls.length, 0)
  const pending = ask({ ...p, confirm: true })
  host.forgetPhone('one')
  await assert.rejects(pending)
  assert.equal(channels.status().routes.length, 0)
  await host.request('hq.channels.change', { ...p, confirm: true }, { ...principal, phone: { ...principal.phone, id: 'two' } })
  assert.doesNotMatch(JSON.stringify(await host.request('hq.channels.list', {}, principal)), /fictional/)
})

test('a paused or removed route cancels outstanding workflows and cannot send a late reply', async t => {
  let reply: ((text: string) => Promise<void>) | undefined
  let cancelled = false
  const { enable, receive, channels, host, sent, inputs } = fixture(t, async (_event, respond, signal) => {
    reply = respond
    await new Promise<void>(done => signal.addEventListener('abort', () => { cancelled = true; done() }, { once: true }))
    return false
  })
  await enable('telegram')
  receive('telegram', im)
  await until(() => !!reply)
  const bot = host.bots.get('otto')!
  host.bots.save(bot.id, bot.revision, { access: 'full' })
  channels.refresh()
  assert.equal(channels.status().routes[0].state, 'paused')
  assert.equal(cancelled, true)
  await assert.rejects(reply!('too late'))
  assert.equal(sent.length, 0)
  assert.equal(inputs.length, 0)
})

test('a group grant excludes DMs and other groups, with a separate session per topic', async t => {
  const { enable, receive, inputs, sent } = fixture(t)
  await enable('telegram', { room: '-100' })
  const message = telegramMessage(telegram)!
  receive('telegram', im)
  receive('telegram', { ...message, chat: '-200' })
  receive('telegram', message)
  receive('telegram', { ...message, thread: '42', messageId: '11' })
  await until(() => sent.length === 2)
  assert.equal(inputs.length, 2)
  assert.notEqual(inputs[0].sid, inputs[1].sid)
  assert.deepEqual(sent.map(s => Number(s.data.message_thread_id)).sort((a, b) => a - b), [5, 42])
})

test('verification checks webhook ownership before echoing a challenge, with no public listener', async () => {
  const { webhook } = await import('../electron/hqHost/channels/listen')
  const token = 'fictional-verify-token'
  async function get(query: string) {
    let code = 200, body = ''
    const request = { method: 'GET', url: '/whatsapp?hub.mode=subscribe&hub.challenge=808&' + query }
    const response = {
      setHeader() {}, writeHead(value: number) { code = value; return this }, end(text = '') { body = text },
    }
    await webhook({ ...wa, verifyToken: token }, () => assert.fail('No message expected'),
      request as import('node:http').IncomingMessage, response as unknown as import('node:http').ServerResponse)
    return { code, body }
  }
  assert.deepEqual(await get('hub.verify_token=wrong'), { code: 403, body: '' })
  assert.deepEqual(await get('hub.verify_token=' + token), { code: 200, body: '808' })
})
