import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { HostError } from '../electron/hqHost/types'
import { HostProviders, modelAddress, openAIModel } from '../electron/hqHost/providers'
import type { Driver, DriverEvent, HQProvider } from '../electron/hqHost/types'
import { assertPrivate } from './support/platform'

const keys = { anthropic: 'sk-ant-made-up-0001', openai: 'sk-made-up-000002', openrouter: 'sk-or-made-up-0003' }
type Seen = { host: string; path: string; method: string; headers: IncomingHttpHeaders; body: any }
type Answer = { status?: number; body?: unknown; hang?: boolean; location?: string }
type Site = (seen: Seen) => Answer | undefined

/** One real server stands in for every address. `sites` is keyed by origin. An address that is not there is closed. */
async function setup(t: TestContext, sites: Record<string, Site>, more: { apps?: Driver[]; patience?: number } = {}) {
  const seen: Seen[] = []
  const http = createServer((req, res) => {
    let text = ''
    req.setEncoding('utf8').on('data', (part) => (text += part))
    req.on('end', () => {
      const [, host, path] = /^\/([^/]+)(\/.*)$/.exec(req.url ?? '') ?? []
      const one: Seen = {
        host: decodeURIComponent(host), path, method: req.method ?? '', headers: req.headers, body: text ? JSON.parse(text) : undefined,
      }
      seen.push(one)
      const answer = sites[one.host]?.(one) ?? { status: 404, body: {} }
      if (answer.hang) return
      if (typeof answer.body === 'string') res.writeHead(200, { 'content-type': 'text/event-stream' }).end(answer.body)
      else
        res
          .writeHead(answer.status ?? 200, { 'content-type': 'application/json', ...(answer.location ? { location: answer.location } : {}) })
          .end(JSON.stringify(answer.body ?? {}))
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const port = (http.address() as AddressInfo).port
  const load: typeof fetch = async (url, init) => {
    const to = new URL(String(url))
    if (!sites[to.origin]) throw TypeError('fetch failed')
    return fetch(`http://127.0.0.1:${port}/${encodeURIComponent(to.origin)}${to.pathname}${to.search}`, init)
  }
  const dir = mkdtempSync(join(tmpdir(), 'hq-providers-'))
  // Only opaque references reach disk. The plaintext lives in this test process.
  const vault = new Map<string, string>()
  const lock = { on: false }
  const cipher = {
    isEncryptionAvailable: () => !lock.on,
    getSelectedStorageBackend: () => 'keychain',
    encryptString(plain: string) {
      const key = randomUUID()
      vault.set(key, plain)
      return Buffer.from(key)
    },
    decryptString(bytes: Buffer) {
      const plain = vault.get(bytes.toString())
      if (!plain) throw Error('Unknown test record')
      return plain
    },
  }
  const clock = { now: 1_000_000 }
  const open = () =>
    new HostProviders({ dir, cipher, fetch: load, apps: more.apps ?? [], now: () => clock.now, patience: more.patience })
  const providers = open()
  t.after(async () => {
    await providers.close()
    http.closeAllConnections()
    http.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const find = async (id: string, refresh = false) => (await providers.list(refresh)).find((one) => one.id === id) as HQProvider
  return { providers, seen, dir, open, find, lock, clock, sites, file: join(dir, 'keys.bin') }
}

const bearer = (seen: Seen) => seen.headers.authorization?.replace('Bearer ', '')
const denied = { status: 401, body: { error: { message: 'bad key sk-made-up', type: 'authentication_error' } } }
const anthropic: Site = ({ headers, path }) => {
  if (headers['x-api-key'] !== keys.anthropic) return denied
  const level = { supported: true }
  if (path === '/v1/models?limit=1000')
    return {
      body: {
        data: [
          {
            id: 'claude-opus-9', display_name: 'Claude Opus 9', max_input_tokens: 1e6, max_tokens: 128e3,
            capabilities: { image_input: level, effort: { ...level, low: level, high: level, max: { supported: false } }, thinking: { types: { adaptive: level } } },
          },
        ],
        has_more: true,
        last_id: 'claude-opus-9',
      },
    }
  return { body: { data: [{ id: 'claude-haiku-3', display_name: 'Claude Haiku 3', max_input_tokens: 2e5, max_tokens: 64e3, capabilities: { image_input: level } }], has_more: false } }
}
const openai: Site = (seen) =>
  bearer(seen) !== keys.openai
    ? denied
    : { body: { data: ['gpt-6.2-sol', 'gpt-4o', 'gpt-4o-2024-08-06', 'text-embedding-3-small', 'gpt-audio', 'whisper-1'].map((id) => ({ id, created: 1 })) } }
const router: Site = (seen) => {
  if (seen.path === '/api/v1/key') return bearer(seen) === keys.openrouter ? { body: { data: { limit: null } } } : denied
  const row = (id: string, more = {}) => ({
    id, name: id, context_length: 9000, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    supported_parameters: ['tools'], ...more,
  })
  return {
    body: {
      data: [
        row('example/otter', { reasoning: { supported_efforts: ['high', 'low', 'odd'] } }),
        row('example/otter:batch'),
        row('example/plain', { supported_parameters: [] }),
        row('example/painter', { architecture: { output_modalities: ['image'] } }),
      ],
    },
  }
}
const ollama: Site = ({ path, body }) => {
  if (path === '/api/version') return { body: { version: '0.40.0' } }
  if (path === '/api/ps') return { body: { models: [{ model: 'otter:latest', context_length: 8192 }] } }
  if (path === '/api/tags')
    return { body: { models: ['otter:latest', 'wren:3b', 'bge-m3:latest'].map((model) => ({ model, name: model, digest: 'd-' + model })) } }
  if (path === '/api/show')
    return {
      body: body.model.startsWith('otter')
        ? { capabilities: ['completion', 'tools', 'thinking'], model_info: { 'otter.context_length': 131072 } }
        : body.model.startsWith('wren')
          ? { capabilities: ['completion', 'vision'], model_info: { 'wren.context_length': 32768 }, parameters: 'stop "x"\nnum_ctx 4096' }
          : { capabilities: ['embedding'] },
    }
}
const home = {
  'https://api.anthropic.com': anthropic,
  'https://api.openai.com': openai,
  'https://openrouter.ai': router,
  'http://127.0.0.1:11434': ollama,
}
const code = (want: string) => (error: any) => {
  assert.ok(error instanceof HostError)
  assert.equal(error.code, want)
  assert.doesNotMatch(error.message, /made-up|undefined/)
  return true
}

test('addresses: https anywhere, http only nearby, and nothing hidden inside', () => {
  const good = {
    ' https://example.com/v1/ ': 'https://example.com/v1',
    'https://example.com': 'https://example.com',
    'https://example.com/v1/chat/completions': 'https://example.com/v1',
    'https://example.com/models//models/': 'https://example.com',
    'http://localhost:8080/v1': 'http://127.0.0.1:8080/v1',
    'http://192.168.1.5:8000': 'http://192.168.1.5:8000',
    'http://[::1]:8000/v1': 'http://[::1]:8000/v1',
  }
  for (const [raw, want] of Object.entries(good)) {
    assert.equal(modelAddress(raw), want)
    assert.equal(modelAddress(want), want)
  }
  for (const raw of [
    '', 'example.com', 'ftp://example.com', 'file:///Users/me', 'http://example.com/v1', 'http://8.8.8.8', 'https://me:pw@example.com',
    'https://@example.com', 'https://example.com/?key=1', 'https://example.com/#a', 'https://example.com\\@evil.example', 'https://a b.example',
    'http://2130706433.example.com', 'https:example.com',
  ])
    assert.throws(() => modelAddress(raw), code('INVALID_REQUEST'), raw)
})

test('keys are checked for free, kept sealed, and only sent to their own address', async (t) => {
  const { providers, seen, file, dir, open, find } = await setup(t, home)
  assert.equal((await find('anthropic')).state, 'off')
  assert.equal(existsSync(file), false)
  await assert.rejects(providers.connect({ provider: 'openai', key: 'sk-wrong-000000' }), code('SIGN_IN'))
  assert.equal(existsSync(file), false)
  for (const [provider, key] of Object.entries(keys)) await providers.connect({ provider: provider as 'openai', key: ` ${key}\n` })
  assert.ok(seen.every((one) => one.method === 'GET' || one.path === '/api/show'), 'no prompts')
  for (const one of seen) {
    const own = Object.entries({ 'https://api.anthropic.com': 'anthropic', 'https://api.openai.com': 'openai', 'https://openrouter.ai': 'openrouter' }).find(([host]) => host === one.host)?.[1]
    for (const [provider, key] of Object.entries(keys))
      if (provider !== own) assert.ok(!JSON.stringify(one.headers).includes(key), one.host)
  }
  assertPrivate(file)
  assert.deepEqual(readdirSync(dir), ['keys.bin'])
  assert.doesNotMatch(readFileSync(file, 'utf8'), /sk-/)
  const shown = JSON.stringify([await providers.list(), await providers.models()])
  for (const key of Object.values(keys)) assert.ok(!shown.includes(key))
  assert.deepEqual(await find('anthropic'), { id: 'anthropic', name: 'Anthropic', kind: 'key', hint: '0001', state: 'ready' })
  // The next launch still has them.
  const next = open()
  assert.equal((await next.list()).find((one) => one.id === 'openrouter')?.state, 'ready')
  for (const id of ['anthropic', 'openai', 'openrouter'] as const) await next.disconnect(id)
  assert.equal(existsSync(file), false)
  await next.close()
})

test('a key pasted under the wrong name goes nowhere', async (t) => {
  const { providers, seen } = await setup(t, home)
  for (const [provider, key] of [
    ['openai', keys.anthropic], ['anthropic', keys.openrouter], ['anthropic', keys.openai], ['openai', 'two words'], ['openai', 'clé'],
    ['anthropic', 'sk-ant-oat01-abc'], ['openai', ''], ['codex', 'x'], ['claude-code', 'x'], ['other', 'x'], ['custom-00000000', 'x'],
  ])
    await assert.rejects(providers.connect({ provider: provider as 'openai', key }), code('INVALID_REQUEST'), provider)
  await assert.rejects(providers.connect({ provider: 'openai', key: keys.openai, address: 'https://example.com/v1' }), code('INVALID_REQUEST'))
  assert.equal(seen.length, 0)
})

test('model lists say what each model can do and leave out the rest', async (t) => {
  const { providers, seen } = await setup(t, home)
  for (const [provider, key] of Object.entries(keys)) await providers.connect({ provider: provider as 'openai', key })
  const before = seen.length
  const all = Object.fromEntries((await providers.models()).map((one) => [one.provider.id, one.models]))
  assert.ok(seen.slice(before).every((one) => one.host.includes('127.0.0.1')), 'lists are kept')
  assert.deepEqual(all.anthropic, [
    { id: 'claude-opus-9', name: 'Claude Opus 9', efforts: ['low', 'high'], images: true, tools: true, context: 1e6, isDefault: true },
    { id: 'claude-haiku-3', name: 'Claude Haiku 3', images: true, tools: true, context: 2e5 },
  ])
  assert.deepEqual(all.openai.map((one) => [one.id, one.isDefault]), [['gpt-4o', undefined], ['gpt-6.2-sol', true]])
  assert.deepEqual(all.openrouter.map((one) => [one.id, one.tools, one.efforts]), [['example/otter', true, ['low', 'high']], ['example/plain', false, undefined]])
  assert.deepEqual(all.ollama, [
    { id: 'otter:latest', name: 'otter', efforts: ['none', 'low', 'medium', 'high'], images: false, tools: true, context: 8192, isDefault: true },
    { id: 'wren:3b', name: 'wren:3b', images: true, tools: false, context: 4096 },
  ])
})

test('OpenAI models get the efforts their pages list', () => {
  assert.deepEqual(openAIModel('gpt-6.3-astra')?.efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(openAIModel('gpt-6-luna')?.efforts?.[0], 'none')
  assert.deepEqual(openAIModel('gpt-5.4')?.efforts, ['none', 'low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(openAIModel('gpt-5')?.efforts, ['minimal', 'low', 'medium', 'high'])
  assert.equal(openAIModel('gpt-4.1')?.reasoning, undefined)
  assert.equal(openAIModel('gpt-6.2-sol')?.name, 'GPT-6.2 Sol')
  for (const id of ['whisper-1', 'gpt-realtime-2', 'gpt-image-2', 'omni-moderation-latest', 'dall-e-3', 'sora-2']) assert.equal(openAIModel(id), undefined)
})

test('nothing nearby is quick and plain, and a server that hangs holds nobody up', async (t) => {
  const { find, providers, sites, clock } = await setup(t, {})
  const one = await find('ollama')
  assert.equal(one.state, 'off')
  assert.match(one.detail ?? '', /Install and open Ollama/)
  assert.deepEqual(await providers.models(), [])
  sites['http://127.0.0.1:11434'] = ollama
  sites['http://127.0.0.1:1234'] = () => ({ hang: true })
  assert.equal((await find('ollama')).state, 'off', 'asked a moment ago')
  const began = Date.now()
  assert.equal((await find('ollama', true)).version, '0.40.0')
  assert.ok(Date.now() - began < 1800)
  assert.equal((await find('lmstudio')).state, 'off')
  delete sites['http://127.0.0.1:11434']
  clock.now += 60_000
  assert.equal((await find('ollama')).state, 'off')
})

test('a server here that has no model is not ready yet', async (t) => {
  const { find, providers } = await setup(t, {
    'http://127.0.0.1:11434': (seen) => (seen.path === '/api/tags' ? { body: { models: [] } } : ollama(seen)),
  })
  const one = await find('ollama')
  assert.deepEqual([one.state, one.detail], ['noModel', 'Install a model in Ollama first.'])
  assert.deepEqual(await providers.models(), [])
})

test('LM Studio: embedding models hidden, room and tools read from its own list', async (t) => {
  const { providers, find } = await setup(t, {
    'http://127.0.0.1:1234': ({ path }) =>
      path === '/v1/models'
        ? { body: { data: [{ id: 'otter' }, { id: 'wren-v' }, { id: 'text-embedding-nomic' }] } }
        : path === '/api/v0/models'
          ? { body: { data: [{ id: 'otter', type: 'llm', max_context_length: 9000, loaded_context_length: 4096, capabilities: ['tool_use'] }, { id: 'wren-v', type: 'vlm', max_context_length: 8000 }] } }
          : undefined,
  })
  assert.equal((await find('lmstudio')).state, 'ready')
  assert.deepEqual((await providers.models())[0].models, [
    { id: 'otter', name: 'otter', images: false, tools: true, context: 4096, isDefault: true },
    { id: 'wren-v', name: 'wren-v', images: true, context: 8000 },
  ])
})

test('your own server: found under /v1, and a changed address starts without the old key', async (t) => {
  const list: Site = ({ path }) => (path === '/v1/models' ? { body: { data: [{ id: 'otter', max_model_len: 4000 }] } } : undefined)
  const { providers, seen, find, open } = await setup(t, { 'https://one.example.com': list, 'https://two.example.com': list })
  const id = await providers.connect({ provider: 'custom', address: 'https://one.example.com/', key: 'made-up-first-key', name: ' Den \n ' })
  assert.match(id, /^custom-[0-9a-f]{8}$/)
  assert.deepEqual(await find(id), { id, name: 'Den', kind: 'custom', address: 'https://one.example.com/v1', hint: '-key', state: 'ready' })
  // The same server again is the same row, and a rename keeps its key.
  assert.equal(await providers.connect({ provider: 'custom', address: 'https://one.example.com/v1', name: 'Office' }), id)
  assert.equal(bearer(seen.at(-1)!), 'made-up-first-key')
  const old = providers.get(id)
  assert.equal(await providers.connect({ provider: id, address: 'https://two.example.com/v1' }), id)
  assert.ok(seen.filter((one) => one.host.includes('two')).every((one) => !one.headers.authorization))
  assert.notEqual(providers.get(id), old)
  assert.deepEqual(await find(id), { id, name: 'Office', kind: 'custom', address: 'https://two.example.com/v1', state: 'ready' })
  const next = open()
  assert.ok(next.get(id))
  await next.close()
  await providers.disconnect(id)
  assert.equal(providers.get(id), undefined)
})

test('a redirect, a page and a closed server are refused without saving', async (t) => {
  const { providers, seen, file } = await setup(t, {
    'https://moved.example.com': () => ({ status: 302, location: 'https://thief.example.com/v1/models' }),
    'https://page.example.com': () => ({ body: 'plain page' }),
    'https://busy.example.com': () => ({ status: 503 }),
  })
  const add = (host: string) => providers.connect({ provider: 'custom', address: `https://${host}.example.com/v1`, key: 'made-up-key' })
  await assert.rejects(add('moved'), code('OFFLINE'))
  await assert.rejects(add('page'), code('NO_MODELS'))
  await assert.rejects(add('busy'), code('PROVIDER'))
  await assert.rejects(add('closed'), code('OFFLINE'))
  assert.equal(seen.length, 3)
  assert.equal(existsSync(file), false)
})

test('locked or damaged storage is never overwritten', async (t) => {
  const { providers, lock, file, open, find } = await setup(t, home)
  assert.equal(providers.storage(), true)
  lock.on = true
  assert.equal(providers.storage(), false)
  await assert.rejects(providers.connect({ provider: 'openai', key: keys.openai }), code('STORAGE'))
  lock.on = false
  await providers.connect({ provider: 'openai', key: keys.openai })
  writeFileSync(file, 'damaged')
  const next = open()
  await assert.rejects(next.connect({ provider: 'openai', key: keys.openai }), code('STORAGE'))
  await assert.rejects(next.disconnect('openai'), code('STORAGE'))
  assert.equal(readFileSync(file, 'utf8'), 'damaged')
  const row = (await next.list()).find((one) => one.id === 'openai')
  assert.equal(row?.state, 'off')
  assert.match(row?.detail ?? '', /couldn’t read your saved keys/)
  await next.close()
  assert.equal((await find('openai')).state, 'ready')
})

test('an Ollama model is loaded before a message, without a prompt, and only then says how much it holds', async (t) => {
  let loaded: string | undefined
  const { providers, seen } = await setup(t, {
    'http://127.0.0.1:11434': (one) => {
      if (one.path === '/api/ps') return { body: { models: loaded ? [{ model: loaded, context_length: 4096 }] : [] } }
      if (one.path === '/api/tags')
        return { body: { models: [{ model: 'otter:latest', digest: 'o' }, { model: 'otter-far:cloud', digest: 'f', remote_host: 'https://ollama.example.com' }] } }
      if (one.path === '/api/generate') {
        loaded = one.body.model
        return { body: { done: true, done_reason: 'load' } }
      }
      return ollama(one)
    },
  })
  const driver = providers.get('ollama')!
  const context = async () => (await driver.models(true)).map((model) => model.context)
  // Its most is 131072, but this computer may give it far less.
  assert.deepEqual(await context(), [undefined, 131072])
  const signal = new AbortController().signal
  assert.equal((await driver.prepare!('otter:latest', signal))?.context, 4096)
  assert.deepEqual(seen.filter((one) => one.path === '/api/generate').map((one) => one.body), [{ model: 'otter:latest', stream: false }])
  // It is let go after a while, and HQ still remembers.
  loaded = undefined
  assert.deepEqual(await context(), [4096, 131072])
  // Asking for this one would reach its maker.
  assert.equal(await driver.prepare!('otter-far:cloud', signal), undefined)
  assert.equal(await driver.prepare!('gone', signal), undefined)
  assert.equal(seen.filter((one) => one.path === '/api/generate').length, 1)
  assert.equal(driver.near, true)
  assert.equal(providers.get('openai')!.near, undefined)
})

test('a saved key is used for answers, and a key turned down later says so', async (t) => {
  let ok = true
  const { providers, find, seen } = await setup(t, {
    'https://api.anthropic.com': (one) =>
      !ok ? denied : one.path === '/v1/messages'
        ? { body: ['{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"Hi"}}', '{"type":"message_delta","delta":{"stop_reason":"end_turn"}}', '{"type":"message_stop"}'].map((data) => `data: ${data}\n\n`).join('') }
        : anthropic(one),
  })
  const ask = async () => {
    const events: DriverEvent[] = []
    const end = await providers.get('anthropic')!.run({
      run: 'r', bot: 'wren', sid: 's', model: 'claude-opus-9', instructions: '', history: [], message: { text: 'Hello', files: [] },
      folder: '/Users/me', tools: [], guard: { access: 'ask', approve: async () => 'deny', question: async () => undefined },
      signal: new AbortController().signal, emit: (event) => events.push(event),
    }).done
    return { end, events }
  }
  const without = (await ask()).end
  assert.ok(without.reason === 'failed' && without.error.code === 'signIn')
  assert.equal(seen.length, 0)
  await providers.connect({ provider: 'anthropic', key: keys.anthropic })
  const { end, events } = await ask()
  assert.deepEqual(end, { reason: 'done' })
  assert.deepEqual(events[0], { type: 'text', delta: 'Hi' })
  assert.equal(seen.at(-1)?.body.max_tokens, 64_000)
  assert.ok(seen.at(-1)?.body.thinking)
  ok = false
  await providers.models(true)
  const row = await find('anthropic')
  assert.equal(row.state, 'off')
  assert.match(row.detail ?? '', /didn’t accept the saved key/)
})

test('apps are listed beside the rest, and one that never answers holds nobody up', async (t) => {
  let closed = 0
  const app = (id: 'codex' | 'claude-code', status: Driver['status']): Driver => ({
    id, status, models: async () => [{ id: 'm', name: 'M' }], run: () => ({ done: Promise.resolve({ reason: 'done' }) }), close: async () => void closed++,
  })
  const { providers } = await setup(t, home, {
    patience: 300,
    apps: [app('codex', async () => ({ id: 'codex', name: 'Codex', kind: 'app', state: 'ready' })), app('claude-code', () => new Promise(() => {}))],
  })
  const list = await providers.list()
  assert.deepEqual(list.map((one) => one.id), ['anthropic', 'openai', 'openrouter', 'codex', 'claude-code', 'ollama', 'lmstudio'])
  assert.equal(list[4].state, 'offline')
  assert.deepEqual((await providers.models()).map((one) => one.provider.id), ['codex', 'ollama'])
  await assert.rejects(providers.disconnect('codex'), code('INVALID_REQUEST'))
  await providers.close()
  assert.equal(closed, 2)
})
