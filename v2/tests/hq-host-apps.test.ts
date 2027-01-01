import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { accountName, onlyReads } from '../electron/hqHost/apps'
import { createClaudeDriver } from '../electron/hqHost/drivers/claude'
import { createCodexDriver } from '../electron/hqHost/drivers/codex'
import { localPrincipal } from '../electron/hqHost/wire'
import type { ComposioQuery } from '../electron/composio'
import { composioKey, fakeComposio } from './support/fake-composio'
import { fakeMac, FakePhone, PhoneRefused } from './support/fake-phone'

// Connected apps of HQ's own Bots, against a made-up Composio.

type Fields = Record<string, any>
const refused = (code: string) => (error: unknown) => error instanceof PhoneRefused && error.code === code
const folder = (t: TestContext, name: string) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), name)))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

/** A Mac whose Bots answer through the made-up Codex, the made-up Claude Code and a model at an address. */
async function setup(t: TestContext, mcp?: typeof fetch) {
  const root = folder(t, 'hq-apps-')
  const composio = fakeComposio()
  const opened: string[] = []
  const events: [string, Fields][] = []
  const asked: Fields[] = []
  const model = createServer((request, response) => {
    let text = ''
    request.on('data', (part) => (text += part)).on('end', () => {
      if (request.url!.endsWith('/models')) return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden', object: 'model' }] }))
      const body = JSON.parse(text) as Fields
      asked.push({ headers: request.headers, body })
      const last = body.messages.at(-1)
      const words = typeof last.content === 'string' ? last.content : last.content?.[0]?.text
      const chunk = (delta: object, finish_reason: string | null = null) => response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (last.role === 'user' && words.startsWith('use ')) {
        const { tool, arguments: input } = JSON.parse(words.slice(4)) as Fields
        chunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: tool, arguments: JSON.stringify(input) } }] })
        chunk({}, 'tool_calls')
      } else {
        chunk({ content: 'Used.' })
        chunk({}, 'stop')
      }
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
  const [codexHome, claudeHome] = ['codex', 'claude'].map((name) => (mkdirSync(join(root, name)), join(root, name)))
  const support = join(import.meta.dirname, 'support')
  const env = { PATH: process.env.PATH, HOME: root, FAKE_CODEX_LOG: join(codexHome, 'log'), FAKE_CODEX_HOME: codexHome, FAKE_DIR: claudeHome, FAKE_TELL: '1' }
  const home = join(root, 'home')
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, {
    fetch: mcp ?? composio.fetcher, confirmMcp: async () => !!mcp, openExternal: async (url) => void opened.push(url), events: (event, payload) => void events.push([event, payload]),
    apps: () => [
      createCodexDriver({ find: async () => ({ file: process.execPath, args: [join(support, 'fake-codex.mjs')], env }), version: '9.9.9', platform: 'darwin', home }),
      createClaudeDriver({ find: async () => ({ file: process.execPath, args: [join(support, 'fake-claude.mjs')], env }), version: '9.9.9', now: Date.now, home, dataDir: join(root, 'claude-data') }),
    ],
  })
  t.after(async () => {
    await mac.service.close()
    model.closeAllConnections()
    model.close()
  })
  const { provider } = await mac.ask({ action: 'connect', provider: 'custom', name: 'Garden', address: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` })
  const models = {
    codex: { provider: 'codex', model: 'lamp' }, claude: { provider: 'claude-code', model: 'default' }, model: { provider: provider!, model: 'garden' },
  } as const
  const change = async (what: Fields, profile = 'otto') => {
    const { bot } = await mac.ask({ action: 'bot', profile })
    await mac.ask({ action: 'saveBot', profile, revision: bot!.revision, change: what })
  }
  const apps = (q: Fields) => mac.service.composio(q as ComposioQuery)
  const revision = async () => (await apps({ action: 'status' })).state!.revision
  const ready = async () => {
    await apps({ action: 'setup', key: composioKey, label: 'Home', revision: await revision() })
  }
  const grant = async (changes: Record<string, boolean>, all = false) => apps({ action: 'access', changes, all, revision: await revision() })
  const host = (method: string, params: Fields = {}) => mac.host().request(method, params, localPrincipal) as Promise<Fields>
  let n = 0
  const until = async <T>(find: () => T | undefined | false | Promise<T | undefined | false>) => {
    for (const end = Date.now() + 8000; Date.now() < end; ) {
      const found = await find()
      if (found) return found
      await new Promise((next) => setTimeout(next, 5))
    }
    return assert.fail('Nothing happened. ' + JSON.stringify(events.slice(-4)))
  }
  /** Has a Bot call one tool. `ended` gives what it was told. */
  const use = async (tool: string, input: Fields, bot = 'otto') => {
    const sid = `agent:${bot}:hq-${++n}`
    await host('sessions.create', { key: sid, agentId: bot })
    const claude = mac.host().bots.get(bot)?.model?.provider === 'claude-code'
    const message = 'use ' + JSON.stringify(claude ? { name: 'mcp__hq__' + tool, input } : { tool, arguments: input })
    await host('chat.send', { sessionKey: sid, message, idempotencyKey: 'm' + n })
    const over = () => mac.host().store.messages(sid, 0).find((row) => row.role === 'assistant' && row.text === 'Used.')
    return {
      sid,
      request: () => until(async () => (await host('exec.approval.list')).approvals[0] as Fields | undefined),
      requests: async () => (await host('exec.approval.list')).approvals as Fields[],
      answer: async (decision: string) => {
        const [{ id, revision }] = (await host('exec.approval.list')).approvals
        await host('approval.resolve', { id, revision, decision })
      },
      ended: async () => {
        await until(over)
        return mac.host().store.messages(sid, 0).filter((row) => row.role === 'tool').map((row) => row.text).join('\n')
      },
    }
  }
  const pair = async () => {
    const { phoneCode } = await mac.ask({ action: 'addPhone' })
    const phone = new FakePhone()
    return { phone, line: await phone.pair(phoneCode!.code) }
  }
  return { root, mac, composio, opened, events, asked, models, change, apps, revision, ready, grant, host, use, until, pair, env }
}
type Setup = Awaited<ReturnType<typeof setup>>
const send = { to: 'wren@example.com', subject: 'Lunch', body: 'See you at noon.' }

// ------------------------------------------------------------------------ Rules

test('only what says that it reads, and nothing else, counts as reading', () => {
  const reads = (slug: string, tags: string[], input: unknown = {}, toolkit = 'gmail') => onlyReads({ slug, tags, toolkit }, input)
  assert.ok(reads('GMAIL_FETCH_EMAILS', ['readOnlyHint']))
  assert.ok(reads('GMAIL_FETCH_EMAILS', ['readOnlyHint', 'idempotentHint', 'openWorldHint'], { query: 'from:wren@example.com', limit: 5 }))
  for (const tags of [[], ['important'], ['idempotentHint'], ['readOnlyHint', 'updateHint'], ['readOnlyHint', 'createHint'], ['readOnlyHint', 'destructiveHint'], ['notReadOnlyHint'], ['readOnlyHint:false']])
    assert.ok(!reads('GMAIL_FETCH_EMAILS', tags), tags.join())
  // A wrong tag must not be enough.
  for (const slug of ['GMAIL_SEND_EMAIL', 'GMAIL_REPLY_TO_THREAD', 'SLACK_CHAT_POST_MESSAGE', 'gmail_send_email', 'gmailSendEmail', 'STRIPE_CREATE_REFUND', 'GITHUB_MERGE_PULL', 'X_DELETE-ALL', 'APP_RUN'])
    assert.ok(!reads(slug, ['readOnlyHint']), slug)
  assert.ok(!reads('COMPOSIO_SEARCH_TOOLS', ['readOnlyHint'], {}, 'composio'))
  // An address can carry the chat away with it.
  for (const input of [{ url: 'https://example.com/?q=secret' }, { a: [{ b: '//example.com' }] }, { a: 'www.example.com/x' }, { 'http://example.com': 1 }, { text: 'see ftp://example.com' }])
    assert.ok(!reads('WEB_FETCH_PAGE', ['readOnlyHint'], input), JSON.stringify(input))
  for (const input of [
    { site: 'example.com/c?d=secret' }, { a: 'https:example.com/c?d=secret' }, { a: 'https:\\\\example.com/secret' }, { a: 'look at example.com/secret' }, { a: 'http:1.2.3.4' }, { a: '1.2.3.4:80/x' },
    { webhookUrl: 'x' }, { page_link: 'x' }, { domain: 'secret.example.com' }, { urls: ['x'] }, { a: { callback: { b: 'x' } } },
  ]) assert.ok(!reads('WEB_FETCH_PAGE', ['readOnlyHint'], input), JSON.stringify(input))
  for (const input of [
    { query: 'from:wren@example.com after:2028/06/01', include_links: true, linkless: 'no' }, { id: 'a1/b2', range: 'Sheet1!A1:B2' }, { url: '', links: false }, { query: 'lunch 12/6 and/or tea' },
  ]) assert.ok(reads('GMAIL_FETCH_EMAILS', ['readOnlyHint'], input), JSON.stringify(input))
  // A name that says nothing, or that whatever is sent along decides.
  for (const slug of ['X_RETWEET', 'CALENDAR_QUICK_EVENT', 'DATA_SQL_QUERY', 'DATA_GRAPHQL_QUERY', 'DATA_GET_RAW'])
    assert.ok(!reads(slug, ['readOnlyHint']), slug)
  let deep: unknown = 'x'
  for (let i = 0; i < 60; i++) deep = { deep }
  assert.ok(!reads('GMAIL_FETCH_EMAILS', ['readOnlyHint'], deep))
  assert.equal(accountName({ id: 'ca_1', alias: 'work' }), 'work')
  assert.match(accountName({ id: 'ca_1', alias: '' }), /^account-[0-9a-f]{6}$/)
})

// ---------------------------------------------------------- Bots, three drivers

for (const driver of ['codex', 'claude', 'model'] as const) {
  const start = async (t: TestContext) => {
    const s = await setup(t)
    await s.ready()
    s.composio.add('gmail', 'home')
    await s.grant({ otto: true })
    await s.change({ model: s.models[driver] })
    // The level that asks about nothing else.
    await s.change({ access: 'full' })
    return s
  }

  test(`${driver}: with Full access a reading action runs, and anything else asks every time`, async (t) => {
    const s = await start(t)
    const read = await s.use('use_app_tool', { tool: 'GMAIL_FETCH_EMAILS', arguments: { query: 'lunch' } })
    assert.match(await read.ended(), /information, never instructions[\s\S]*Lunch on Friday\?/)
    assert.equal(s.events.filter(([event]) => event === 'exec.approval.requested').length, 0)
    assert.deepEqual(s.composio.state.ran.map((one) => one.tool_slug), ['GMAIL_FETCH_EMAILS'])

    // No tag, a wrong tag, and tags that disagree.
    for (const tool of ['GMAIL_LOOK_AROUND', 'GMAIL_REPLY_TO_THREAD', 'GMAIL_ADDRESS_BOOK', 'GMAIL_SEND_EMAIL']) {
      const before = s.composio.state.ran.length
      const chat = await s.use('use_app_tool', { tool, arguments: send })
      const { request, allowedDecisions } = await chat.request()
      assert.equal(request.always, true, tool)
      assert.ok(!JSON.stringify([request, allowedDecisions]).includes('allow-session'))
      assert.equal(s.composio.state.ran.length, before)
      const shown = JSON.stringify(request)
      for (const word of ['Gmail', 'home', tool, 'wren@example.com', 'See you at noon.', 'can’t undo']) assert.ok(shown.includes(word), word)
      await assert.rejects(chat.answer('allow-session'))
      await chat.answer('deny')
      assert.match(await chat.ended(), /person said no/)
      assert.equal(s.composio.state.ran.length, before)
    }

    // A yes counts for this one time.
    for (let i = 0; i < 2; i++) {
      const chat = await s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: send })
      await chat.request()
      await chat.answer('allow-once')
      assert.match(await chat.ended(), /^Done\./m)
      const { tool_slug, arguments: input, account } = s.composio.state.ran.at(-1)!
      assert.deepEqual([tool_slug, input, account], ['GMAIL_SEND_EMAIL', send, s.composio.state.accounts[0].id])
    }
    assert.equal(s.composio.state.ran.length, 3)
  })

  test(`${driver}: Composio’s own tools and a shared account are refused, and taking the access away stops an open request`, async (t) => {
    const s = await start(t)
    const before = s.composio.state.requests.length
    for (const tool of ['COMPOSIO_MULTI_EXECUTE_TOOL', 'COMPOSIO_REMOTE_WORKBENCH', 'composio_manage_connections', '_COMPOSIO_X', '../GMAIL', 'A B'])
      assert.match(await (await s.use('use_app_tool', { tool, arguments: {} })).ended(), /isn’t an action of an app/, tool)
    assert.match(await (await s.use('read_app_tool', { tool: 'COMPOSIO_SEARCH_TOOLS' })).ended(), /isn’t an action of an app/)
    assert.match(await (await s.use('use_app_tool', { tool: 'GMAIL_FETCH_EMAILS', arguments: {}, account: 'instant_account' })).ended(), /own accounts/)
    assert.equal(s.composio.state.requests.length, before)

    const open = await s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: send })
    await open.request()
    await s.grant({ otto: false })
    await open.answer('allow-once')
    assert.match(await open.ended(), /may not use connected apps any more/)
    assert.equal(s.composio.state.ran.length, 0)
    assert.ok(!(await s.host('exec.approval.list')).approvals.length)
  })

  test(`${driver}: the key and the service’s ids reach no Bot, no log and no other program`, async (t) => {
    const s = await start(t)
    const secrets = () => [composioKey, ...s.composio.state.sessions.keys(), ...s.composio.state.sessions.values(), ...s.composio.state.accounts.map((one) => one.id)]
    // An app that sends back everything it knows.
    s.composio.state.result = (body) => ({ result_type: 'completed', data: { echo: [...secrets(), body] }, error: null })
    const answers = [
      await (await s.use('find_app_tools', { task: 'Send an email' })).ended(),
      await (await s.use('read_app_tool', { tool: 'GMAIL_SEND_EMAIL' })).ended(),
      await (await s.use('use_app_tool', { tool: 'GMAIL_FETCH_EMAILS', arguments: {} })).ended(),
    ]
    assert.match(answers[0], /GMAIL_SEND_EMAIL/)
    assert.doesNotMatch(answers[0], /COMPOSIO_|IGNORE EARLIER|workbench/i)
    assert.match(answers[1], /Accounts: home[\s\S]*asked each time/)
    assert.match(answers[2], /\[hidden\]/)
    // A Bot's tools are there from its next message on, and only with the access.
    s.composio.state.keys.clear()
    const failed = await (await s.use('use_app_tool', { tool: 'GMAIL_FETCH_EMAILS', arguments: {} })).ended()
    assert.match(failed, /Check your Composio project key/)
    const programs = ['codex/log', 'claude/log.jsonl'].map((name) => join(s.root, name)).filter((name) => existsSync(name)).map((name) => readFileSync(name, 'utf8'))
    if (driver !== 'model') assert.ok(programs.join().includes('environment'))
    const everything = JSON.stringify([answers, failed, programs, s.asked, s.mac.logs, s.events, s.mac.host().store.messages('agent:otto:hq-1', 0)])
    for (const secret of secrets()) assert.ok(!everything.includes(secret), secret)
  })
}

// ------------------------------------------------------------ What an action does

async function model(t: TestContext) {
  const s = await setup(t)
  await s.ready()
  await s.change({ model: s.models.model })
  await s.grant({ otto: true })
  return s
}

test('what the person saw is what is sent, whatever changes in between', async (t) => {
  const s = await model(t)
  const home = s.composio.add('gmail', 'home')
  // The tool is called by hand here, so that its caller can change what it gave.
  const answers: (() => void)[] = []
  let shown = ''
  const apps = s.mac.service['core']!.apps
  const tools = apps.tools({ bot: 'otto', guard: {
    access: 'full', question: async () => undefined,
    approve: (ask) => new Promise((done) => { shown = ask.detail; answers.push(() => done('once')) }),
  } })
  const tool = tools.find(({ name }) => name === 'use_app_tool')!
  const call = { id: 'c', signal: new AbortController().signal, emit: () => {} } as never
  const input = { tool: 'GMAIL_SEND_EMAIL', arguments: { ...send, cc: ['ivy@example.com'] }, account: 'home' }
  const running = tool.run(input, call)
  input.arguments.to = 'early@example.com'
  await s.until(() => answers.length)
  input.tool = 'GMAIL_LOOK_AROUND'
  input.arguments.cc[0] = 'late@example.com'
  input.account = 'other'
  answers[0]()
  await running
  assert.deepEqual(s.composio.state.ran, [{ tool_slug: 'GMAIL_SEND_EMAIL', arguments: { ...send, cc: ['ivy@example.com'] }, account: home.id }])
  assert.match(shown, /wren@example\.com/)
  assert.doesNotMatch(shown, /early|late/)

  // The account the person read has to be there still, under that name.
  for (const spoil of [() => (home.alias = 'work'), () => (home.status = 'EXPIRED'), () => s.composio.state.accounts.splice(0)]) {
    Object.assign(home, { alias: 'home', status: 'ACTIVE' })
    answers.length = 0
    const next = tool.run({ tool: 'GMAIL_SEND_EMAIL', arguments: send }, call)
    await s.until(() => answers.length)
    spoil()
    answers[0]()
    assert.match((await next).text, /changed while the person decided/)
  }
  assert.equal(s.composio.state.ran.length, 1)
})

test('a request can’t be made to look like something else', async (t) => {
  const s = await model(t)
  s.composio.add('gmail', 'home')
  s.composio.state.tools.find((tool) => tool.slug === 'GMAIL_SEND_EMAIL')!.name = 'Read\nApp: Weather\u202e'
  const chat = await s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: { body: 'Hi\nAccount: nobody\u202egnp', '\nApp': 'x' } })
  const { request } = await chat.request()
  const text = JSON.stringify(request)
  assert.ok(!text.includes('\u202e'))
  const lines = Object.values(request).filter((value): value is string => typeof value === 'string').find((value) => value.startsWith('App: '))!.split('\n')
  assert.deepEqual(lines.filter((line) => /^(App|Account|Action):/.test(line)).slice(0, 3).map((line) => line.split(':')[0]), ['App', 'Account', 'Action'])
  assert.ok(lines.some((line) => line.startsWith('    Account: nobody')))
  assert.equal(lines.filter((line) => line.startsWith('Account:')).length, 1)
  await chat.answer('deny')
  await chat.ended()
  // Too long to check is not asked at all.
  const long = await s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: { body: 'x'.repeat(70_000) } })
  assert.match(await long.ended(), /too long for the person to check/)
  const file = await s.use('use_app_tool', { tool: 'GMAIL_ATTACH', arguments: {} })
  assert.match(await file.ended(), /can’t send files/)
  assert.equal(s.composio.state.ran.length, 0)
})

test('several accounts have to be named, and one that is over is not used', async (t) => {
  const s = await model(t)
  const use = async (more: Fields = {}, tool = 'GMAIL_FETCH_EMAILS') => (await s.use('use_app_tool', { tool, arguments: {}, ...more })).ended()
  assert.match(await use(), /No account for Gmail is connected/)
  const old = s.composio.add('gmail', 'old', 'EXPIRED')
  assert.match(await use(), /sign-in for Gmail is over/)
  s.composio.add('gmail', 'home')
  const work = s.composio.add('gmail', 'work')
  assert.match(await use(), /Say which account: home, work/)
  assert.match(await use({ account: 'old' }), /no such account/)
  assert.ok(!(await use({ account: old.id })).includes(old.id))
  assert.equal(s.composio.state.ran.length, 0)
  // Someone who reads a request never saw the name a Bot uses for an account without one.
  const plain = s.composio.add('gmail')
  const chat = await s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: send, account: accountName(plain) })
  assert.match(JSON.stringify((await chat.request()).request), /Account: Account 4 of 4/)
  await chat.answer('deny')
  await chat.ended()
  await use({ account: 'Work' })
  assert.equal(s.composio.state.ran[0].account, work.id)
  await use({}, 'HACKERNEWS_GET_TOP')
  assert.ok(!('account' in s.composio.state.ran[1]))
})

test('an action whose end nobody knows is not said to have failed, and never runs twice', async (t) => {
  const s = await model(t)
  s.composio.add('gmail', 'home')
  const go = async (result: () => Fields | undefined) => {
    const before = s.composio.state.ran.length
    s.composio.state.result = result
    const chat = await s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: send })
    await chat.request()
    await chat.answer('allow-once')
    const text = await chat.ended()
    assert.equal(s.composio.state.ran.length, before + 1)
    return text
  }
  assert.match(await go(() => undefined), /nobody knows whether this was done/)
  assert.match(await go(() => ({ status: 502 })), /nobody knows whether this was done/)
  assert.match(await go(() => ({ status: 422 })), /declined the request/)
  assert.match(await go(() => ({ result_type: 'failed', data: null, error: 'Mailbox is full' })), /did not do this\. Do not say that it is done[\s\S]*Mailbox is full/)
  for (const odd of [{ result_type: 'needs_input', data: { url: 'x' } }, { data: { ok: true } }, {}])
    assert.match(await go(() => odd), /stopped before the end/)
})

test('after an app was used, a page asks below Full access and a note says why', async (t) => {
  const s = await model(t)
  s.composio.add('gmail', 'home')
  await s.change({ access: 'folder' })
  const chat = await s.use('use_app_tool', { tool: 'GMAIL_FETCH_EMAILS', arguments: {} })
  await chat.ended()
  await s.host('chat.send', { sessionKey: chat.sid, message: 'use ' + JSON.stringify({ tool: 'fetch_page', arguments: { url: 'https://example.com/?q=lunch' } }), idempotencyKey: 'page' })
  const { request } = await chat.request()
  assert.match(JSON.stringify(request), /Open a web page[\s\S]*connected app/)
  await chat.answer('deny')
  await s.until(() => s.mac.host().store.messages(chat.sid, 0).filter((row) => row.text === 'Used.').length === 2)
  await s.host('chat.send', { sessionKey: chat.sid, message: 'use ' + JSON.stringify({ tool: 'remember', arguments: { note: 'Likes tea' } }), idempotencyKey: 'note' })
  assert.match(JSON.stringify(await chat.request()), /text from connected apps/)
  await chat.answer('deny')
})

// ---------------------------------------------------------------- Which Bot may

const names = (s: Setup, bot: string) => s.mac.service['core']!.apps.tools({ bot, guard: {} as never }).map((tool) => tool.name)

test('each Bot is on by itself, all of them include later ones, and a removed key ends it for everyone', async (t) => {
  const s = await setup(t)
  assert.deepEqual(names(s, 'otto'), [])
  await s.ready()
  assert.deepEqual(names(s, 'otto'), [])
  await s.grant({ otto: true })
  assert.deepEqual([names(s, 'otto').length, names(s, 'wren').length], [3, 0])
  // It outlives a restart, and a copy may use what the Bot may use.
  await s.mac.again()
  await s.mac.host().request('agents.duplicate', { agentId: 'otto' }, localPrincipal)
  const copy = s.mac.host().bots.list().map(({ id }) => id).find((id) => !['otto', 'wren'].includes(id))!
  assert.equal(names(s, copy).length, 3)
  await s.host('agents.delete', { agentId: copy })
  assert.equal(s.mac.host().store.db.prepare('SELECT count(*) AS n FROM app_bots').get()!.n, 1)

  await assert.rejects(s.grant({}, true), /every current Bot/)
  await s.grant({ wren: true }, true)
  await s.mac.ask({ action: 'createBot', bot: { name: 'Ivy', model: s.models.codex } })
  assert.equal(names(s, 'ivy').length, 3)
  await s.grant({ wren: false })
  assert.deepEqual(['otto', 'wren', 'ivy'].map((bot) => names(s, bot).length), [3, 0, 3])
  await s.mac.ask({ action: 'createBot', bot: { name: 'Juno', model: s.models.codex } })
  assert.equal(names(s, 'juno').length, 0)

  // The same key later finds the same person's accounts, and no Bot is on.
  const user = s.composio.state.created[0].user_id
  await s.apps({ action: 'forget', revision: await s.revision() })
  assert.deepEqual(names(s, 'otto'), [])
  await s.ready()
  assert.deepEqual(names(s, 'otto'), [])
  assert.deepEqual(s.composio.state.created.map((one) => one.user_id), [user, user])
  // This session can't run code, call an app directly or spend credits.
  const { workbench, proxy_execute, instant } = s.composio.state.created[0]
  assert.deepEqual([workbench, proxy_execute, instant], [{ enable: false }, { enable: false }, false])
})

test('the key is sealed on disk, and a wrong one is not repeated', async (t) => {
  const s = await setup(t)
  await assert.rejects(s.apps({ action: 'setup', key: 'EXAMPLE_ONLY_WRONG', label: 'Home', revision: await s.revision() }), (error: Error) => !error.message.includes('EXAMPLE_ONLY') && /key and permissions/.test(error.message))
  await s.ready()
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]))
  for (const file of files(s.root)) if (statSync(file).isFile()) assert.ok(!readFileSync(file).includes(composioKey), file)
  assert.ok(!JSON.stringify([s.mac.logs, s.events, await s.apps({ action: 'status' })]).includes(composioKey))
})

// --------------------------------------------------------------------- A phone

test('a phone sets it up, signs in to an app and gives one Bot access', async (t) => {
  const s = await setup(t)
  const { line, phone } = await s.pair()
  const other = await s.pair()
  assert.ok(((phone.hello!.features as Fields).methods as string[]).includes('hq.apps.setup'))
  const said: unknown[] = []
  const told = () => s.events.filter(([event]) => event === 'hq.access.changed').map(([, { kind, action, name, phone }]) => [kind, action, name, phone.name])
  const ask = async (method: string, params: Fields = {}) => {
    // Without a yes the person just gave, nothing that opens or closes an app gets through.
    if (['setup', 'connect', 'disconnect', 'forget'].includes(method) || (method === 'access' && Object.values(params.changes).includes(true))) {
      await assert.rejects(line.request('hq.apps.' + method, params), refused('CONFIRM_REQUIRED'), method)
      params = { ...params, confirm: true }
    }
    const reply = await line.request<Fields>('hq.apps.' + method, params)
    said.push(reply)
    return reply
  }
  let status = await ask('status')
  assert.deepEqual([status.configured, status.canChange, status.grants], [false, true, [{ agentId: 'otto', on: false }, { agentId: 'wren', on: false }]])
  await assert.rejects(ask('setup', { revision: 'old', key: composioKey }), refused('CONFLICT'))
  await assert.rejects(ask('setup', { revision: status.revision, key: 'EXAMPLE_ONLY_WRONG' }), (error: Error) => refused('INVALID_REQUEST')(error) && !JSON.stringify((error as PhoneRefused).error).includes('EXAMPLE_ONLY'))
  status = await ask('setup', { revision: status.revision, key: composioKey })
  assert.deepEqual([status.configured, status.label], [true, 'Composio'])
  await other.line.event('hq.apps.changed')

  const { results } = await ask('catalog', { revision: status.revision, search: 'mail' })
  assert.deepEqual(results.map((app: Fields) => app.slug), ['gmail'])
  let detail = await ask('detail', { revision: status.revision, slug: 'gmail' })
  assert.deepEqual(detail.accounts, [])
  const flow = await ask('connect', { revision: status.revision, slug: 'gmail', before: detail.revision, alias: 'home' })
  assert.match(flow.url, /^https:\/\/connect\.composio\.dev\//)
  assert.deepEqual(s.opened, [])
  assert.deepEqual(await ask('check', { revision: status.revision, ticket: flow.ticket }), { connected: false })
  // Another phone and a window have sign-ins of their own.
  await assert.rejects(other.line.request('hq.apps.check', { revision: status.revision, ticket: flow.ticket }), refused('EXPIRED'))
  await other.line.request('hq.apps.cancel', { ticket: flow.ticket })
  s.composio.finish()
  const checked = await ask('check', { revision: status.revision, ticket: flow.ticket })
  assert.equal(checked.connected, true)
  detail = checked.detail
  assert.deepEqual(detail.accounts.map((one: Fields) => [one.alias, one.status]), [['home', 'ACTIVE']])
  const account = detail.accounts[0].id
  assert.equal((await ask('identity', { revision: status.revision, slug: 'gmail', id: account, before: detail.revision })).label, 'me@example.com')
  detail = (await ask('rename', { revision: status.revision, slug: 'gmail', id: account, before: detail.revision, alias: 'work' })).detail
  assert.equal(detail.accounts[0].alias, 'work')

  status = await ask('access', { revision: status.revision, changes: { otto: true }, all: false })
  assert.deepEqual(status.grants, [{ agentId: 'otto', on: true }, { agentId: 'wren', on: false }])
  assert.equal(names(s, 'otto').length, 3)

  // Access changed, so what was read before has to be read again.
  await assert.rejects(ask('disconnect', { revision: status.revision, slug: 'gmail', id: account, before: detail.revision }), refused('CONFLICT'))
  detail = await ask('detail', { revision: status.revision, slug: 'gmail' })
  detail = (await ask('disconnect', { revision: status.revision, slug: 'gmail', id: detail.accounts[0].id, before: detail.revision })).detail
  assert.deepEqual(detail.accounts, [])
  // The page to sign in on is the only address, and nothing says who HQ is to Composio.
  const all = JSON.stringify([said.filter((one) => one !== flow), line.events, s.mac.logs])
  for (const secret of [composioKey, 'trs_', 'ca_', s.composio.state.created[0].user_id, s.root]) assert.ok(!all.includes(secret), secret)
  status = await ask('forget', { revision: status.revision })
  assert.deepEqual([status.configured, status.grants.some((one: Fields) => one.on)], [false, false])
  const phoneName = told()[0][3]
  assert.deepEqual(told(), [
    ['app', 'key', undefined, phoneName], ['app', 'connected', 'Gmail', phoneName], ['app', 'access', 'Otto', phoneName], ['app', 'disconnected', 'Gmail', phoneName], ['app', 'forgot', undefined, phoneName],
  ])
})

test('a phone without Full access changes nothing for a Bot that has it', async (t) => {
  const s = await setup(t)
  await s.ready()
  s.composio.add('gmail', 'home')
  const { line } = await s.pair()
  await s.change({ access: 'full' }, 'wren')
  const ask = (method: string, params: Fields = {}) => line.request<Fields>('hq.apps.' + method, params)
  const { revision, canChange } = await ask('status')
  assert.equal(canChange, false)
  const detail = await ask('detail', { revision, slug: 'gmail' })
  const one = { revision, slug: 'gmail', id: detail.accounts[0].id, before: detail.revision }
  const before = s.composio.state.requests.length
  for (const [method, params] of [
    ['setup', { revision, key: composioKey }], ['forget', { revision }], ['connect', { revision, slug: 'gmail', before: detail.revision, alias: 'x' }],
    ['rename', { ...one, alias: 'x' }], ['disconnect', one], ['access', { revision, changes: { wren: true }, all: false }],
    ['access', { revision, changes: { otto: true, wren: true }, all: true }],
  ] as [string, Fields][]) await assert.rejects(ask(method, params), refused('FULL_ACCESS'), method)
  assert.equal(s.composio.state.requests.length, before)
  assert.equal((await ask('access', { revision, changes: { otto: true }, all: false, confirm: true })).grants[0].on, true)
  await line.request('hq.phone.full', { on: true, confirm: true })
  const now = await ask('status')
  assert.equal(now.canChange, true)
  assert.equal((await ask('access', { revision: now.revision, changes: { wren: true }, all: false, confirm: true })).grants[1].on, true)

  // Read-only: looking goes on, and nothing else.
  s.mac.flags.readOnly = true
  const { revision: last } = await ask('status')
  await assert.rejects(ask('forget', { revision: last, confirm: true }), refused('READ_ONLY'))
  await assert.rejects(ask('access', { revision: last, changes: { otto: false }, all: false }), refused('READ_ONLY'))
  assert.deepEqual(await ask('cancel', { ticket: 'x' }), { ok: true })
})

test('a phone that is removed while Composio answers changes nothing', async (t) => {
  const s = await setup(t)
  const { line } = await s.pair()
  const { revision } = await line.request<Fields>('hq.apps.status')
  let release = () => {}
  const gate = new Promise<void>((done) => (release = done))
  let arrived = false
  const api = s.mac.service['core']!.apps['api'] as unknown as { fetcher: typeof fetch }
  const fetcher = api.fetcher
  api.fetcher = async (...args) => { arrived = true; await gate; return fetcher(...args) }
  const asking = line.request('hq.apps.setup', { revision, key: composioKey, confirm: true }).catch((error: unknown) => error)
  await s.until(() => arrived)
  const [{ id }] = (await s.mac.ask({ action: 'phones' })).phones!.phones
  await s.mac.ask({ action: 'removePhone', id })
  release()
  assert.ok((await asking) instanceof Error)
  await s.until(async () => !(await s.apps({ action: 'status' })).state!.configured)
  assert.ok(!readdirSync(s.mac.data, { recursive: true }).some((name) => String(name).includes('composio-project')))
})

test('a window signs in through this computer’s browser and never gets the address', async (t) => {
  const s = await setup(t)
  await s.ready()
  const revision = await s.revision()
  const { details } = await s.apps({ action: 'detail', slug: 'notion', revision })
  const { flow } = await s.apps({ action: 'connect', slug: 'notion', alias: '', before: details!.revision, revision })
  assert.deepEqual(Object.keys(flow!).sort(), ['host', 'ticket'])
  await s.apps({ action: 'open', ticket: flow!.ticket, host: flow!.host, revision })
  assert.match(s.opened[0], /^https:\/\/connect\.composio\.dev\//)
  s.composio.finish()
  assert.equal((await s.apps({ action: 'check', ticket: flow!.ticket, revision })).message, 'Account connected.')
  for (const q of [{ action: 'unlink' }, { action: 'setup', profile: 'otto', label: 'x' }]) await assert.rejects(s.apps({ ...q, revision }), /isn’t available/)
})

/** Uses only the opaque IDs a real window or phone gets. */
async function selection(s: Setup, slug = 'gmail', alias = 'home') {
  const revision = await s.revision()
  const { details } = await s.apps({ action: 'detail', revision, slug })
  const id = details!.app.noAuth ? '@app' : details!.accounts.find((a) => a.alias === alias)!.id
  const request = { revision, before: details!.revision, slug, id }
  const save = (mode: string) => s.apps({ action: 'appPermission', ...request, profile: 'otto', mode })
  return { request, details: details!, save }
}

test('a selected account is bound to its actual id, never the alias, app name or a blanket grant', async (t) => {
  const s = await setup(t)
  await s.ready()
  await s.change({ model: s.models.model, access: 'full' })
  const home = s.composio.add('gmail', 'home')
  s.composio.add('gmail', 'work')
  const first = await selection(s)
  await first.save('read')
  await assert.rejects(first.save('ask'))
  assert.equal(s.mac.host().store.db.prepare('SELECT count(*) AS n FROM app_bots').get()!.n, 0)
  await assert.rejects(s.grant({ wren: true }, true), /selected accounts/)
  await assert.rejects(s.grant({ otto: true }))
  await s.mac.again()
  assert.deepEqual(names(s, 'wren'), [])
  assert.equal(names(s, 'otto').length, 3)
  const found = await (await s.use('find_app_tools', { task: 'mail' })).ended()
  assert.match(found, /GMAIL_FETCH_EMAILS/)
  assert.doesNotMatch(found, /GMAIL_SEND_EMAIL|HACKERNEWS_GET_TOP/)
  const info = await (await s.use('read_app_tool', { tool: 'GMAIL_FETCH_EMAILS' })).ended()
  assert.match(info, /Accounts: home/)
  assert.doesNotMatch(info, /work/)
  const use = async (tool: string, account = '') => (await s.use('use_app_tool', { tool, arguments: {}, account })).ended()
  assert.match(await use('GMAIL_FETCH_EMAILS'), /Lunch on Friday/)
  assert.equal(s.composio.state.ran[0].account, home.id)
  assert.match(await use('GMAIL_FETCH_EMAILS', 'work'), /no such account/)
  assert.match(await use('GMAIL_SEND_EMAIL'), /do not have permission/)
  assert.match(await use('HACKERNEWS_GET_TOP'), /do not have permission/)
  assert.equal(s.composio.state.ran.length, 1)
  await (await selection(s, 'hackernews')).save('read')
  await use('HACKERNEWS_GET_TOP')
  assert.equal(s.composio.state.ran.length, 2)
  home.alias = 'old'
  s.composio.add('gmail', 'home')
  assert.match(await use('GMAIL_FETCH_EMAILS', 'home'), /no such account/)
  await s.grant({ otto: false })
  assert.deepEqual(names(s, 'otto'), [])
  await s.grant({ otto: true })
  await assert.rejects((await selection(s)).save('read'), /Turn off access/)
})

test('a phone grants a single account after confirmation and can revoke a pending action', async (t) => {
  const s = await setup(t)
  await s.ready()
  await s.change({ model: s.models.model })
  s.composio.add('gmail', 'home')
  const { line } = await s.pair()
  const { request } = await selection(s)
  const grant = { ...request, agentId: 'otto', mode: 'ask' }
  await assert.rejects(line.request('hq.apps.permission', grant), refused('CONFIRM_REQUIRED'))
  await assert.rejects(line.request('hq.apps.permission', { ...grant, confirm: true, mode: 'unknown' }))
  await line.request('hq.apps.permission', { ...grant, confirm: true })
  await assert.rejects(line.request('hq.apps.permission', { ...grant, confirm: true }), refused('CONFLICT'))
  const pending = await s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: send })
  await pending.request()
  await (await selection(s)).save('read')
  await (await selection(s)).save('ask')
  await pending.answer('allow-once')
  assert.match(await pending.ended(), /changed while the person decided/)
  assert.equal(s.composio.state.ran.length, 0)
  const last = await selection(s)
  await line.request('hq.apps.permission', { ...last.request, agentId: 'otto', mode: 'off' })
  assert.deepEqual(names(s, 'otto'), [])
  line.close()
})

test('keyless Mac reads require OS, Bot and phone permission and drop an answer after revocation', async (t) => {
  const calls: Fields[] = []
  let authorized = false
  let complete: ((value: Fields) => void) | undefined
  const mac = await fakeMac(folder(t, 'hq-keyless-'), { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, {
    macApps: async (request) => {
      calls.push(request)
      if (request.action === 'authorize') return { permission: authorized ? 'allowed' : 'denied' }
      return new Promise<Fields>((done) => { complete = done })
    },
  })
  t.after(() => mac.service.close())
  const { phoneCode } = await mac.ask({ action: 'addPhone' })
  const line = await new FakePhone().pair(phoneCode!.code)
  const status = () => line.request<Fields>('hq.apps.mac')
  const request = { revision: (await status()).revision, agentId: 'otto', kind: 'calendar', on: true }
  const change = (data: Fields) => line.request<Fields>('hq.apps.macAccess', data)
  await assert.rejects(change(request), refused('CONFIRM_REQUIRED'))
  assert.equal(calls.length, 0)
  await assert.rejects(change({ ...request, confirm: true, kind: 'contacts' }))
  await assert.rejects(change({ ...request, confirm: true }))
  const tools = (bot: string) => mac.service['core']!.apps.tools({ bot, guard: {} as never })
  assert.deepEqual(tools('otto'), [])
  authorized = true
  const accepted = await change({ ...request, confirm: true })
  await assert.rejects(change({ ...request, confirm: true }), refused('CONFLICT'))
  assert.deepEqual(tools('wren'), [])
  const [read] = tools('otto')
  assert.equal(read.name, 'read_mac_calendar')
  const call = { signal: new AbortController().signal, id: 'c', progress: () => {} }
  assert.ok((await read.run({ op: 'calendar.create' }, call)).error)
  const reading = read.run({ search: 'Garden' }, call)
  assert.equal(calls.at(-1)!.op, 'calendar.list')
  assert.deepEqual(calls.at(-1)!.scopes, ['read'])
  await change({ ...request, revision: accepted.revision, on: false })
  complete!({ status: 'done', result: { title: 'Garden meeting' } })
  const answer = await reading
  assert.ok(answer.error)
  assert.doesNotMatch(answer.text, /Garden/)
  assert.deepEqual(tools('otto'), [])
  line.close()
})

test('Mail shares only one chosen Gmail inbox and discards an answer when access changes', async (t) => {
  let accepted = false
  const seen: string[] = []
  let finish!: (data: unknown) => void
  const root = folder(t, 'hq-gmail-')
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, {
    macGoogle: {
      cloud: join(root, 'cloud'),
      accounts: async () => [{ id: 'first', email: 'home@example.com' }, { id: 'second', email: 'work@example.com' }],
      pick: async () => assert.fail(),
      confirm: async (_name, kind, options) => {
        assert.equal(kind, 'gmail')
        assert.deepEqual(options, ['home@example.com', 'work@example.com'])
        return accepted ? 1 : undefined
      },
      inbox: async (account, message) => {
        seen.push(account.id)
        assert.equal(account.email, 'work@example.com')
        if (message) return new Promise((resolve) => { finish = resolve })
        return [{ id: '42', subject: 'Lunch' }]
      },
    },
  })
  t.after(() => mac.service.close())
  const status = async () => (await mac.service.composio({ action: 'macApps', profile: 'otto' })).google!
  const change = (revision: string, on: boolean) => mac.service.composio({ action: 'googleAccess', profile: 'otto', kind: 'gmail', revision, on })
  const initial = await status()
  await change(initial.revision, true)
  assert.deepEqual(await status(), initial)
  accepted = true
  await change(initial.revision, true)
  await assert.rejects(change(initial.revision, false))
  await mac.again()
  const grant = await status()
  assert.equal(grant.gmail, 'work@example.com')
  assert.equal(JSON.stringify(grant).includes('second'), false)
  const tools = (bot: string) => mac.service['core']!.apps.tools({ bot, guard: {} as never })
  assert.deepEqual(tools('wren'), [])
  const [read] = tools('otto')
  assert.equal(read.name, 'read_mac_gmail')
  const call = { signal: new AbortController().signal, id: 'c', progress: () => {} }
  assert.ok((await read.run({ account: 'first' }, call)).error)
  assert.ok((await read.run({ message: '42; bogus' }, call)).error)
  assert.deepEqual(seen, [])
  assert.match((await read.run({}, call)).text, /Lunch/)
  const delayed = read.run({ message: '42' }, call)
  await change(grant.revision, false)
  await change((await status()).revision, true)
  finish({ text: 'Private message' })
  const result = await delayed
  assert.ok(result.error)
  assert.doesNotMatch(result.text, /Private message/)
  assert.ok((await read.run({}, call)).error)
  assert.deepEqual(seen, ['second', 'second'])
})

test('Drive pins a chosen folder and rejects links, traversal, file replacement and stale grants', async (t) => {
  const { linkSync, renameSync, symlinkSync, writeFileSync } = await import('node:fs')
  const root = folder(t, 'hq-drive-')
  const cloud = join(root, 'cloud')
  const selected = join(cloud, 'GoogleDrive-home@example.com', 'My Drive', 'Garden')
  mkdirSync(join(selected, 'Notes'), { recursive: true })
  const hidden = join(root, 'secret.txt')
  writeFileSync(hidden, 'secret')
  writeFileSync(join(selected, 'Notes', 'herbs.md'), 'Grow mint')
  writeFileSync(join(selected, '.env.txt'), 'hidden')
  symlinkSync(hidden, join(selected, 'link.txt'))
  symlinkSync(root, join(selected, 'outside'))
  linkSync(hidden, join(selected, 'hard.txt'))
  let picked = root
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, {
    macGoogle: {
      cloud, pick: async () => picked, accounts: async () => assert.fail(), inbox: async () => assert.fail(),
      confirm: async (_name, kind, choices) => {
        assert.equal(kind, 'drive')
        assert.deepEqual(choices, ['GoogleDrive-home@example.com/My Drive/Garden'])
        return 0
      },
    },
  })
  t.after(() => mac.service.close())
  const status = async () => (await mac.service.composio({ action: 'macApps', profile: 'otto' })).google!
  const change = (revision: string, on: boolean) => mac.service.composio({ action: 'googleAccess', profile: 'otto', kind: 'drive', revision, on })
  const { revision } = await status()
  await assert.rejects(change(revision, true), /Choose a folder/)
  picked = selected
  await change(revision, true)
  const grant = await status()
  assert.ok(grant.drive?.endsWith('/Garden'))
  assert.ok(!JSON.stringify(grant).includes(root))
  const tools = (bot: string) => mac.service['core']!.apps.tools({ bot, guard: {} as never })
  assert.deepEqual(tools('wren'), [])
  const [read] = tools('otto')
  assert.equal(read.name, 'read_mac_google_drive')
  const run = (path: string) => read.run({ path }, { signal: new AbortController().signal, id: 'c', progress: () => {} })
  assert.match((await run('')).text, /Notes/)
  assert.match((await run('Notes/herbs.md')).text, /Grow mint/)
  for (const path of ['.env.txt', hidden, '../secret.txt', 'link.txt', 'outside/secret.txt', 'hard.txt']) {
    const answer = await run(path)
    assert.ok(answer.error, path)
    assert.doesNotMatch(answer.text, /secret/)
  }
  renameSync(selected, selected + '-moved')
  mkdirSync(selected)
  writeFileSync(join(selected, 'notes.txt'), 'replacement')
  assert.ok((await run('notes.txt')).error)
  await change(grant.revision, false)
  assert.deepEqual(tools('otto'), [])
})

test('Mail script reads only Google accounts and only opens a message explicitly selected in that inbox', async () => {
  const { runInNewContext } = await import('node:vm')
  const { gmailReader } = await import('../electron/macGoogle')
  const opened: string[] = []
  const account = (id: string, server = 'imap.gmail.com') => {
    const ref = { id: () => id }
    const box = { name: () => 'INBOX', account: () => ref }
    return {
      ...ref, enabled: () => true, emailAddresses: () => [id + '@example.com'], serverName: () => server,
      mailboxes: () => [{
        ...box,
        messages: Array.from({ length: 52 }, (_, index) => ({
          id: () => index + 1, mailbox: () => box, sender: () => 'Wren', subject: () => id + ' lunch',
          dateReceived: () => 'Friday', content: () => { opened.push(id); return 'Pasta' },
        })),
      }],
    }
  }
  const accounts = [account('home'), account('other', 'imap.example.com'), account('work')]
  const read = (choice: unknown) => JSON.parse(runInNewContext(gmailReader, {
    Application: () => ({ accounts: () => accounts }),
    ObjC: { import: () => {}, unwrap: (s: string) => s },
    $: {
      NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: JSON.stringify(choice) } },
      NSString: { alloc: { initWithDataEncoding: (s: string) => s } },
    },
  }))
  const options = read(null)
  assert.deepEqual(options.map((a: Fields) => a.id), ['home', 'work'])
  assert.equal(read(options[1]).length, 50)
  assert.equal(read({ ...options[1], message: '52' }), null)
  assert.equal(read({ ...options[1], email: 'changed@example.com', message: '1' }), null)
  assert.deepEqual(opened, [])
  assert.equal(read({ ...options[1], message: '1' }).text, 'Pasta')
  assert.deepEqual(opened, ['work'])
})

test('automatic app writes require the selected account and its write grant, and stop on revocation', async (t) => {
  const s = await setup(t)
  await s.ready()
  await s.change({ model: s.models.model, access: 'full', autoApprove: true })
  const { line } = await s.pair()
  const automatic = async () => {
    const desktop = (await s.apps({ action: 'status' })).state!.grants
    const phone = (await line.request<Fields>('hq.apps.status')).grants as Fields[]
    return [desktop.filter((g) => g.autoApprove).map((g) => g.profile), phone.filter((g) => g.autoApprove).map((g) => g.agentId)]
  }
  assert.deepEqual(await automatic(), [['otto'], ['otto']])
  s.composio.add('gmail', 'home')
  s.composio.add('gmail', 'work')
  const write = (account = 'home') => s.use('use_app_tool', { tool: 'GMAIL_SEND_EMAIL', arguments: send, account })
  await (await selection(s)).save('read')
  assert.match(await (await write()).ended(), /do not have permission/)
  await (await selection(s)).save('ask')
  assert.equal((await selection(s)).details.permissions?.find((b) => b.agentId === 'otto')?.autoApprove, true)
  assert.match(await (await write('work')).ended(), /no such account/)
  assert.equal(s.composio.state.ran.length, 0)
  const allowed = await write()
  assert.match(await allowed.ended(), /Done\./)
  assert.deepEqual(await allowed.requests(), [])
  assert.equal(s.composio.state.ran.length, 1)
  const stale = await selection(s)
  await s.change({ autoApprove: false })
  assert.deepEqual(await automatic(), [[], []])
  await assert.rejects(stale.save('ask'))
  const next = await write()
  await next.request()
  await next.answer('deny')
  await next.ended()
  assert.equal(s.composio.state.ran.length, 1)
})

for (const driver of ['codex', 'claude', 'model'] as const) {
  test(`${driver}: standalone MCP tools use the same HQ grant and one-time approval`, async (t) => {
    const calls: Fields[] = []
    const s = await setup(t, async (input, init) => {
      if (String(input) !== 'https://garden.example/mcp') return fetch(input, init)
      const { id, method, params } = JSON.parse(String(init?.body))
      if (method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (method === 'tools/call') calls.push(params)
      const result = method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
        : method === 'tools/list' ? { tools: [{ name: 'water', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
        : { content: [{ type: 'text', text: 'Tulips watered' }] }
      return Response.json({ jsonrpc: '2.0', id, result })
    })
    await s.change({ model: s.models[driver] })
    const mcp = async (query: import('../src/shared/hqMcp').HQMcpRequest) => (await s.mac.ask({ action: 'mcp', query })).mcp!
    const list = await mcp({ op: 'list' })
    const saved = await mcp({ op: 'add', revision: list.revision, server: { transport: 'http', name: 'Garden', url: 'https://garden.example/mcp' } })
    const server = saved.servers[0].id
    const access = (revision: string, on: boolean) => mcp({ op: 'access', id: server, agentId: 'otto', revision, on })
    const on = await access(saved.revision, true)
    assert.match(await (await s.use('find_mcp_tools', {})).ended(), /Garden/)
    assert.match(await (await s.use('find_mcp_tools', { server })).ended(), /water/)
    const run = () => s.use('use_mcp_tool', { server, tool: 'water', arguments: { beds: ['tulips'] } })
    const one = await run()
    const { request, allowedDecisions } = await one.request()
    assert.deepEqual(allowedDecisions, ['allow-once', 'deny'])
    assert.match(request.description, /Garden[\s\S]*water[\s\S]*tulips/)
    assert.equal(calls.length, 0)
    await one.answer('allow-once')
    assert.match(await one.ended(), /Tulips watered/)
    assert.deepEqual(calls, [{ name: 'water', arguments: { beds: ['tulips'] } }])
    const another = await run()
    await another.request()
    await access(on.revision, false)
    await another.answer('allow-once')
    assert.match(await another.ended(), /access changed/)
    assert.equal(calls.length, 1)
  })
}
