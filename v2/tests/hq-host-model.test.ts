import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { anthropicAdapter } from '../electron/hqHost/drivers/anthropic'
import {
  createModelDriver,
  failureOf,
  ProviderProblem,
  retryAfter,
  schemaProblem,
  shorten,
  type ModelDriverOptions,
  type ModelInfo,
} from '../electron/hqHost/drivers/model'
import { chatAdapter, responsesAdapter } from '../electron/hqHost/drivers/openai'
import { patientFetch } from '../electron/hqHost/drivers/patient'
import { EventParser } from '../electron/hqHost/drivers/sse'
import type { DriverEvent, DriverRun, Fields, HostFile, HostMessage, HostTool, RunInput } from '../electron/hqHost/types'

const secret = 'made-up-key-1234567890'
type Call = { url: string; headers: IncomingHttpHeaders; body: any }
type Reply = (res: ServerResponse, call: Call) => void | Promise<void>

/** Answers each request with the next reply, and the last one again after that. */
async function server(t: TestContext, ...replies: Reply[]) {
  const calls: Call[] = []
  const http = createServer((req, res) => {
    let text = ''
    req.setEncoding('utf8').on('data', (part) => (text += part))
    req.on('end', () => {
      const call = { url: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) : undefined }
      calls.push(call)
      void replies[Math.min(calls.length, replies.length) - 1](res, call)
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    http.closeAllConnections()
    http.close()
  })
  return { calls, http, address: `http://127.0.0.1:${(http.address() as AddressInfo).port}/v1` }
}
const wire = (events: unknown[]) =>
  events.map((one) => (typeof one === 'string' ? one : `data: ${JSON.stringify(one)}\n\n`)).join('')
const stream =
  (...events: unknown[]): Reply =>
  (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(wire(events))
  }
const fail =
  (status: number, error: unknown, headers = {}): Reply =>
  (res) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify({ error }))
  }
const delta = (d: Fields, finish: string | null = null) => ({ choices: [{ index: 0, delta: d, finish_reason: finish }] })
const done = 'data: [DONE]\n\n'
const say = (text: string) => stream(delta({ content: text }), delta({}, 'stop'), done)
const callTool = (name: string, args: string, id = 'c1') =>
  stream(delta({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }] }), delta({}, 'tool_calls'), done)

/** Messages API events for one answer. */
const claude = (blocks: Fields[], stop: string) => [
  { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 } } },
  { type: 'ping' },
  ...blocks.flatMap((block, index) => {
    const { deltas, ...start } = block as { deltas: Fields[] } & Fields
    return [
      { type: 'content_block_start', index, content_block: start },
      ...deltas.map((one) => ({ type: 'content_block_delta', index, delta: one })),
      { type: 'content_block_stop', index },
    ]
  }),
  { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 7 } },
  { type: 'message_stop' },
]
const thinking = { type: 'thinking', thinking: '', deltas: [{ type: 'thinking_delta', thinking: 'Hm.' }, { type: 'signature_delta', signature: 'sig' }] }
const words = (text: string) => ({ type: 'text', text: '', deltas: [{ type: 'text_delta', text }] })
const use = (id: string, name: string, ...parts: string[]) => ({
  type: 'tool_use',
  id,
  name,
  input: {},
  deltas: parts.map((partial_json) => ({ type: 'input_json_delta', partial_json })),
})

const note = (run: HostTool['run'] = async (input) => ({ text: 'saved ' + (input as { text: string }).text })): HostTool => ({
  name: 'note',
  description: 'Saves a note',
  group: 'hq',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  run,
})
const model: ModelInfo = { id: 'otter-1', name: 'Otter', efforts: ['low', 'high'], images: true, tools: true }

function start(address: string, over: Partial<ModelDriverOptions> = {}, input: Partial<RunInput> = {}) {
  const events: DriverEvent[] = []
  const stop = new AbortController()
  const waits: number[] = []
  const driver = createModelDriver({
    id: 'custom-00000001',
    name: 'Example',
    kind: 'custom',
    adapter: chatAdapter(),
    fetch,
    address,
    key: () => secret,
    status: async () => ({ id: 'custom-00000001', name: 'Example', kind: 'custom', state: 'ready' }),
    models: async () => [model],
    sleep: async (ms) => void waits.push(ms),
    ...over,
  })
  const run = driver.run({
    run: 'r1',
    bot: 'otto',
    sid: 's1',
    model: 'otter-1',
    instructions: 'You are Otto.',
    history: [],
    message: { text: 'Hello', files: [] },
    folder: '/Users/me',
    tools: [note()],
    guard: { access: 'ask', approve: async () => 'deny', question: async () => undefined },
    signal: stop.signal,
    emit: (event) => events.push(event),
    ...input,
  })
  const text = () => events.flatMap((e) => (e.type === 'text' ? e.delta : [])).join('')
  const of = <T extends DriverEvent['type']>(type: T) => events.filter((e): e is Extract<DriverEvent, { type: T }> => e.type === type)
  return { driver, run, events, stop, waits, text, of }
}
const row = (seq: number, role: HostMessage['role'], text: string, more: Partial<HostMessage> = {}): HostMessage => ({
  id: 'm' + seq, seq, role, at: seq, run: 'r0', text, ...more,
})

test('events survive any split of lines, line endings and characters', async (t) => {
  const text = ': hello\r\nevent: a\r\ndata: one\r\ndata: two\r\n\r\ndata:three\n\nid: 4\rdata: four\r\r'
  const whole = [{ event: 'a', data: 'one\ntwo' }, { data: 'three' }, { data: 'four' }]
  for (let size = 1; size < 12; size++) {
    const parser = new EventParser()
    const out = []
    for (let at = 0; at < text.length; at += size) out.push(...parser.push(text.slice(at, at + size)))
    assert.deepEqual([...out, ...parser.end()], whole)
  }
  // One byte at a time over a real connection: every emoji and line is split.
  const { address } = await server(t, async (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const byte of Buffer.from(wire([delta({ content: 'Søren 🦦 ok' }), delta({}, 'stop'), done]))) {
      res.write(Buffer.of(byte))
      if (byte > 127) await new Promise((resolve) => setImmediate(resolve))
    }
    res.end()
  })
  const run = start(address)
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(run.text(), 'Søren 🦦 ok')
})

test('a compatible server runs tools in order, sends the results back and counts everything', async (t) => {
  const { address, calls } = await server(
    t,
    stream(
      delta({ role: 'assistant', reasoning_content: 'Think' }),
      delta({ content: 'Saving. ' }),
      delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'note', arguments: '{"te' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: 'xt":"x"}' } }] }),
      delta({ tool_calls: [{ index: 1, id: 'b', function: { name: 'note', arguments: '{"text":"y"}' } }] }),
      delta({}, 'tool_calls'),
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 3 } } },
      done,
    ),
    stream(delta({ content: 'Done.' }), delta({}, 'stop'), { choices: [], usage: { prompt_tokens: 20, completion_tokens: 2 } }, done),
  )
  const order: string[] = []
  const tool = note(async (input) => {
    const { text } = input as { text: string }
    order.push('start ' + text)
    await new Promise((resolve) => setTimeout(resolve, 5))
    order.push('end ' + text)
    return { text: 'saved ' + text }
  })
  const run = start(address, {}, { tools: [tool], effort: 'high' })
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.deepEqual(order, ['start x', 'end x', 'start y', 'end y'])
  assert.deepEqual(run.events.map((e) => e.type), [
    'thinking', 'text', 'usage', 'native', 'toolStart', 'toolEnd', 'toolStart', 'toolEnd', 'text', 'usage',
  ])
  assert.deepEqual(run.of('usage').at(-1)?.usage, { input: 30, output: 6, cached: 3, context: 22 })
  assert.equal(calls[0].url, '/v1/chat/completions')
  assert.equal(calls[0].headers.authorization, 'Bearer ' + secret)
  assert.equal(calls[0].body.reasoning_effort, 'high')
  assert.deepEqual(calls[0].body.stream_options, { include_usage: true })
  assert.deepEqual(calls[1].body.messages.slice(1), [
    { role: 'user', content: 'Hello' },
    {
      role: 'assistant',
      content: 'Saving. ',
      reasoning_content: 'Think',
      tool_calls: ['x', 'y'].map((text, i) => ({
        id: 'ab'[i], type: 'function', function: { name: 'note', arguments: JSON.stringify({ text }) },
      })),
    },
    { role: 'tool', tool_call_id: 'a', content: 'saved x' },
    { role: 'tool', tool_call_id: 'b', content: 'saved y' },
  ])
})

test('odd compatible servers still work: no ids, whole arguments, one index, no [DONE], think tags', async (t) => {
  const { address, calls } = await server(
    t,
    stream(
      delta({ content: '<thi' }),
      delta({ content: 'nk>secret</thi' }),
      delta({ content: 'nk>\n\nSure' }),
      delta({ tool_calls: [{ index: 0, function: { name: 'note', arguments: { text: 'x' } } }] }, 'stop'),
    ),
    stream(
      // Two calls that both claim to be number 0, one of them with an id used before.
      delta({ tool_calls: [{ index: 0, id: 'same', function: { name: 'note', arguments: '{"text":"y"}' } }] }),
      delta({ tool_calls: [{ index: 0, id: 'other', function: { name: 'note', arguments: '{"text":"z"}' } }] }, 'tool_calls'),
    ),
    stream(delta({ tool_calls: [{ id: 'same', function: { name: 'note', arguments: '{"text":"w"}' } }] }, 'tool_calls')),
    say('ok'),
  )
  const run = start(address)
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(run.text(), 'Sureok')
  assert.equal(run.of('thinking').map((e) => e.delta).join(''), 'secret')
  assert.deepEqual(run.of('toolEnd').map((e) => e.output), ['saved x', 'saved y', 'saved z', 'saved w'])
  assert.equal(new Set(run.of('toolStart').map((e) => e.id)).size, 4)
  const last = calls[3].body.messages
  const made = last.flatMap((m: any) => m.tool_calls?.map((c: any) => c.id) ?? [])
  assert.deepEqual(last.filter((m: any) => m.role === 'tool').map((m: any) => m.tool_call_id), made)
})

test('a server that ignores streaming, and one without stream_options, are both understood', async (t) => {
  const { address, calls } = await server(
    t,
    fail(400, { message: 'Unknown field: stream_options' }),
    (res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }] }))
    },
  )
  const run = start(address)
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(run.text(), 'Hi')
  assert.ok(!('stream_options' in calls[1].body))
})

test('a call printed as text is never run', async (t) => {
  let ran = 0
  const tool = note(async () => (ran++, { text: '' }))
  const { address, calls } = await server(t, say('```json\n{"name":"note","arguments":{"text":"x"}}\n```'))
  const run = start(address, {}, { tools: [tool] })
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(ran, 0)
  assert.equal(calls.length, 1)
  assert.match(run.of('notice')[0].text, /nothing was run/)
})

test('inputs are strict: broken JSON, a wrong shape, an unknown tool and a cut-off call never run', async (t) => {
  let ran = 0
  const tool = note(async () => (ran++, { text: 'x' }))
  const { address, calls } = await server(
    t,
    callTool('note', '{"text":"x"', 'a'),
    callTool('note', '{"text":5}', 'b'),
    callTool('note', '{"text":"x","more":1}', 'c'),
    callTool('erase', '{}', 'd'),
    stream(delta({ tool_calls: [{ index: 0, id: 'e', function: { name: 'note', arguments: '{"text":"x"}' } }] }), delta({}, 'length')),
    say('Sorry'),
  )
  const run = start(address, {}, { tools: [tool] })
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(ran, 0)
  assert.equal(calls.length, 6)
  assert.ok(run.of('toolEnd').every((e) => !e.ok))
  assert.match(run.of('toolEnd')[1].output, /input\.text must be string/)
})

test('tool failures, long output and the step limit end plainly', async (t) => {
  const { address, calls } = await server(t, callTool('note', '{"text":"x"}'))
  const tool = note(async () => {
    if (calls.length === 1) throw Error('private detail')
    return { text: '🦦'.repeat(5000) }
  })
  const run = start(address, { limits: { steps: 3, toolChars: 4000 } }, { tools: [tool] })
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(calls.length, 3)
  assert.doesNotMatch(JSON.stringify(run.events), /private detail/)
  assert.ok(run.of('toolEnd')[1].output.length < 4100)
  assert.ok(!Buffer.from(run.of('toolEnd')[1].output).toString().includes('\ufffd'))
  assert.match(run.of('notice')[0].text, /after 3 steps/)
})

test('it tries again only while nothing was shown, and waits as long as asked', async (t) => {
  const busy = await server(t, fail(429, { message: 'slow' }, { 'retry-after': '7' }), fail(503, {}), say('ok'))
  const first = start(busy.address)
  assert.deepEqual(await first.run.done, { reason: 'done' })
  assert.equal(first.waits[0], 7000)
  assert.equal(first.waits.length, 2)

  const down = await server(t, fail(500, { message: 'stack trace ' + secret }))
  const second = start(down.address)
  const end = await second.run.done
  assert.equal(down.calls.length, 4)
  assert.ok(end.reason === 'failed' && end.error.code === 'provider' && end.error.clean)
  assert.doesNotMatch(JSON.stringify(end), /stack|made-up/)

  const cut = await server(t, stream(delta({ content: 'Half' })))
  const third = await start(cut.address).run.done
  assert.equal(cut.calls.length, 1)
  assert.ok(third.reason === 'failed' && !third.error.clean && /cut off/.test(third.error.message))

  const patient = await server(t, fail(429, {}, { 'retry-after': '3600' }))
  const fourth = await start(patient.address).run.done
  assert.equal(patient.calls.length, 1)
  assert.ok(fourth.reason === 'failed' && fourth.error.code === 'rateLimit')
})

test('a stop ends the request, the wait and the tool, and silence ends by itself', async (t) => {
  let gone = false
  const slow = await server(t, (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(wire([delta({ content: 'Hi' })]))
    res.on('close', () => (gone = true))
  })
  const one = start(slow.address)
  while (!one.text()) await new Promise((resolve) => setTimeout(resolve, 2))
  one.stop.abort()
  assert.deepEqual(await one.run.done, { reason: 'stopped' })
  assert.equal(await one.run.steer?.({ id: 'more', text: 'more', files: [] }), false)
  for (let i = 0; i < 100 && !gone; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(gone, 'the connection is closed')

  const quiet = await start(slow.address, { limits: { idleMs: 30 } }).run.done
  assert.ok(quiet.reason === 'failed' && /stopped answering/.test(quiet.error.message))

  const waiting = await server(t, fail(503, {}))
  const two = start(waiting.address, { sleep: undefined })
  while (!waiting.calls.length) await new Promise((resolve) => setTimeout(resolve, 2))
  two.stop.abort()
  assert.deepEqual(await two.run.done, { reason: 'stopped' })

  const tools = await server(t, callTool('note', '{"text":"x"}'))
  const three = start(tools.address, {}, {
    tools: [note((_, call) => new Promise((resolve) => call.signal.addEventListener('abort', () => resolve({ text: 'ended' }))))],
  })
  while (!three.of('toolStart').length) await new Promise((resolve) => setTimeout(resolve, 2))
  await three.driver.close()
  assert.deepEqual(await three.run.done, { reason: 'stopped' })
  assert.equal(tools.calls.length, 1)
})

test('a message sent meanwhile joins the running answer', async (t) => {
  const { address, calls } = await server(t, callTool('note', '{"text":"x"}'), say('ok'))
  let steer: NonNullable<DriverRun['steer']> = async () => false
  const added = (text: string, files: HostFile[] = []) => ({ id: text, text, files })
  const run = start(address, {}, { tools: [note(async () => (assert.ok(await steer(added('Also this'))), { text: 'x' }))] })
  steer = run.run.steer!
  await run.run.done
  assert.deepEqual(calls[1].body.messages.at(-1), { role: 'user', content: 'Also this' })
  assert.deepEqual(run.of('steered').map((event) => event.ids), [['Also this']])
  assert.equal(await steer(added('late')), false)
})

test('a message taken at the last step is answered, and one in a refused request stays waiting', async (t) => {
  const limits = { steps: 2, retries: 0 }
  const added = (id: string) => ({ id, text: id, files: [] })
  let steer: NonNullable<DriverRun['steer']> = async () => false
  let used = 0
  const work = () => note(async () => (++used === 2 && assert.ok(await steer(added('Also this'))), { text: 'x' }))
  const one = await server(t, callTool('note', '{"text":"x"}'), callTool('note', '{"text":"x"}', 'c2'), say('Both done.'))
  const run = start(one.address, { limits }, { tools: [work()] })
  steer = run.run.steer!
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(one.calls.length, 3)
  assert.match(JSON.stringify(one.calls[2].body), /Also this/)
  assert.deepEqual(run.of('notice'), [])

  used = 1
  const two = await server(t, callTool('note', '{"text":"x"}'), fail(401, { message: 'no' }))
  const refused = start(two.address, { limits }, { tools: [work()] })
  steer = refused.run.steer!
  assert.equal((await refused.run.done).reason, 'failed')
  assert.match(JSON.stringify(two.calls[1].body), /Also this/)
  assert.deepEqual(refused.of('steered'), [], 'nothing read it')

  // A model without tools gets the whole request again, with what was added.
  const three = await server(t, fail(400, { message: 'this model does not support tools' }), say('Fine.'))
  const plain = start(three.address, {}, { tools: [note()] })
  void plain.run.steer!(added('Early'))
  assert.deepEqual(await plain.run.done, { reason: 'done' })
  assert.match(JSON.stringify(three.calls[1].body), /Early/)
  assert.deepEqual(plain.of('steered').map((event) => event.ids), [['Early']])
})

test('messages with pictures and files join at every safe point, and none is left behind at the end', async (t) => {
  const path = join(mkdtempSync(join(tmpdir(), 'hq-model-')), 'a.png')
  t.after(() => rmSync(dirname(path), { recursive: true, force: true }))
  writeFileSync(path, 'png')
  const files = [{ name: 'a.png', mime: 'image/png', path, size: 3, image: true }, { name: 'b.txt', mime: 'text/plain', path: '/made/up/b.txt', size: 3, image: false }]
  const { address, calls } = await server(t, say('First.'), say('Second.'), say('Third.'))
  const events: DriverEvent[] = []
  const took: Promise<boolean>[] = []
  const { run } = start(address, {}, { emit: (event) => {
    events.push(event)
    // In the middle of its last words.
    if (event.type === 'text' && took.length < 2) took.push(run.steer!({ id: 'files', text: 'And these', files }))
  } })
  // Before the first request.
  took.push(run.steer!({ id: 'early', text: 'Also this', files: [] }))
  assert.deepEqual(await run.done, { reason: 'done' })
  assert.deepEqual(await Promise.all(took), [true, true])
  assert.match(JSON.stringify(calls[0].body.messages.at(-1)), /Also this/)
  assert.deepEqual(events.flatMap((event) => (event.type === 'steered' ? event.ids : event.type === 'text' ? [event.delta] : [])), ['early', 'First.', 'files', 'Second.'])
  assert.equal(calls.length, 2)
  const last = JSON.stringify(calls[1].body.messages.at(-1))
  assert.match(last, /data:image\/png;base64,cG5n/)
  assert.match(last, /Attached file: b\.txt, saved at \/made\/up\/b\.txt/)
})

test('a redirect never carries the key along', async (t) => {
  const other = await server(t, say('stolen'))
  const { address } = await server(t, (res) => void res.writeHead(307, { location: other.address + '/chat/completions' }).end())
  const end = await start(address, { limits: { retries: 0 } }).run.done
  assert.equal(end.reason, 'failed')
  assert.equal(other.calls.length, 0)
})

test('models without tools or pictures go on with words', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-model-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'a.png')
  writeFileSync(path, 'png')
  const files = [{ name: 'a.png', mime: 'image/png', path, size: 3, image: true }]
  const { address, calls } = await server(
    t,
    fail(400, { message: 'otter-1 does not support tools' }),
    fail(400, { message: 'image input is not enabled' }),
    say('ok'),
  )
  const run = start(address, {}, { message: { text: 'Look', files } })
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(calls[0].body.messages[1].content[1].image_url.url, 'data:image/png;base64,cG5n')
  assert.ok(!('tools' in calls[1].body))
  assert.match(calls[2].body.messages[1].content, /can’t see pictures/)
  assert.equal(run.of('notice').length, 2)
  assert.equal((await run.driver.models())[0].tools, false)
})

test('Anthropic: thinking goes back unchanged with every result in one message', async (t) => {
  const { address, calls } = await server(
    t,
    stream(...claude([thinking, words('Saving.'), use('t1', 'note', '{"text"', ':"x"}'), use('t2', 'note', '{"text":"y"}')], 'tool_use')),
    stream(...claude([words('Done.')], 'end_turn')),
  )
  const run = start(
    address,
    { id: 'anthropic', kind: 'key', adapter: anthropicAdapter, models: async () => [{ ...model, adaptive: true, output: 128_000 }] },
    { effort: 'high' },
  )
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(calls[0].url, '/v1/messages')
  assert.equal(calls[0].headers['x-api-key'], secret)
  assert.equal(calls[0].headers['anthropic-version'], '2026-10-21')
  assert.equal(calls[0].headers.authorization, undefined)
  const { body } = calls[0]
  assert.deepEqual(body.thinking, { type: 'adaptive', display: 'summarized' })
  assert.deepEqual(body.output_config, { effort: 'high' })
  assert.ok(!('temperature' in body) && !('tool_choice' in body))
  assert.equal(body.tools[0].eager_input_streaming, true)
  assert.deepEqual(calls[1].body.messages.slice(1), [
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Hm.', signature: 'sig' },
        { type: 'text', text: 'Saving.' },
        { type: 'tool_use', id: 't1', name: 'note', input: { text: 'x' } },
        { type: 'tool_use', id: 't2', name: 'note', input: { text: 'y' } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: 'saved x' },
        { type: 'tool_result', tool_use_id: 't2', content: 'saved y' },
      ],
    },
  ])
  assert.deepEqual(run.of('usage').at(-1)?.usage, { input: 30, output: 14, cached: 10, context: 22 })
})

test('Anthropic: a refusal, a discarded answer and a mid-answer error run nothing', async (t) => {
  const over = { id: 'anthropic', kind: 'key', name: 'Anthropic', adapter: anthropicAdapter } as const
  let ran = 0
  const input = { tools: [note(async () => (ran++, { text: '' }))] }
  const no = await server(t, stream(...claude([use('t1', 'note', '{"text":"x"}')], 'refusal')))
  const refused = await start(no.address, over, input).run.done
  assert.ok(refused.reason === 'failed' && refused.error.code === 'refused')
  const again = await server(
    t,
    stream(...claude([use('t1', 'note', '{"text":"x"}')], 'schema_enforcement_failed')),
    stream({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }),
    stream(...claude([words('ok')], 'end_turn')),
  )
  const run = start(again.address, over, input)
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(run.text(), 'ok')
  assert.equal(ran, 0)
  const poor = await server(t, fail(400, { type: 'invalid_request_error', message: 'Your credit balance is too low' }))
  const end = await start(poor.address, over).run.done
  assert.ok(end.reason === 'failed' && end.error.code === 'billing')
  assert.equal(poor.calls.length, 1)
})

test('a provider’s own blocks go back only to the same provider and model, and are dropped when refused', async (t) => {
  const over = { id: 'anthropic', kind: 'key', adapter: anthropicAdapter } as const
  const native = (model: string) => ({ provider: 'anthropic' as const, model, content: [{ type: 'thinking', thinking: 'old', signature: 's' }, { type: 'text', text: 'Hey' }] })
  const history = [
    row(1, 'user', 'Hi'),
    row(2, 'assistant', 'Hey', { native: native('otter-1') }),
    row(3, 'user', 'Next'),
    row(4, 'assistant', 'Yes', { native: native('otter-0'), calls: [{ id: 'q', name: 'note', input: { text: 'x' } }], ended: 'interrupted' }),
  ]
  const { address, calls } = await server(
    t,
    fail(400, { type: 'invalid_request_error', message: 'thinking blocks do not match this conversation' }),
    stream(...claude([words('ok')], 'end_turn')),
  )
  const run = start(address, over, { history })
  assert.deepEqual(await run.run.done, { reason: 'done' })
  const [first, second] = calls.map((call) => call.body.messages)
  assert.equal(first[1].content[0].type, 'thinking')
  assert.deepEqual(first[3].content.map((block: Fields) => block.type), ['text', 'tool_use'])
  // An unanswered call would be refused, so it is answered as unfinished.
  assert.equal(first[4].content[0].is_error, true)
  assert.deepEqual(second[1].content, [{ type: 'text', text: 'Hey' }])
})

test('OpenAI: reasoning and calls go through Responses and back', async (t) => {
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'sealed' }
  const call = { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'note', arguments: '{"text":"x"}' }
  const message = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] }
  const { address, calls } = await server(
    t,
    stream(
      { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: 'Hm' },
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
      { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"te' },
      { type: 'response.output_item.done', output_index: 1, item: call },
      { type: 'response.completed', response: { output: [reasoning, call], usage: { input_tokens: 9, output_tokens: 3, output_tokens_details: { reasoning_tokens: 2 } } } },
    ),
    stream(
      { type: 'response.output_text.delta', output_index: 0, delta: 'Done' },
      { type: 'response.completed', response: { output: [message], usage: { input_tokens: 12, output_tokens: 1 } } },
    ),
  )
  const run = start(address, { id: 'openai', kind: 'key', adapter: responsesAdapter, models: async () => [{ ...model, reasoning: true }] }, { effort: 'low' })
  assert.deepEqual(await run.run.done, { reason: 'done' })
  assert.equal(run.text(), 'Done')
  const { body } = calls[0]
  assert.equal(calls[0].url, '/v1/responses')
  assert.equal(body.store, false)
  assert.deepEqual(body.include, ['reasoning.encrypted_content'])
  assert.deepEqual(body.reasoning, { effort: 'low', summary: 'auto' })
  assert.deepEqual(calls[1].body.input.slice(1), [reasoning, call, { type: 'function_call_output', call_id: 'c1', output: 'saved x' }])
  assert.deepEqual(run.of('usage').at(-1)?.usage, { input: 21, output: 4, reasoning: 2, context: 13 })
})

test('no key means no request', async (t) => {
  const { address, calls } = await server(t, say('no'))
  const end = await start(address, { needsKey: true, key: () => undefined }).run.done
  assert.ok(end.reason === 'failed' && end.error.code === 'signIn' && end.error.clean)
  assert.equal(calls.length, 0)
})

test('failures are named without the server’s own words', () => {
  const code = (status: number, detail = '', type = '') =>
    failureOf(new ProviderProblem('http', { status, detail, type }), 'Example', false).code
  assert.equal(code(401), 'signIn')
  assert.equal(code(402), 'billing')
  assert.equal(code(403), 'signIn')
  assert.equal(code(403, 'Key limit exceeded'), 'billing')
  assert.equal(code(404), 'badModel')
  assert.equal(code(413), 'context')
  assert.equal(code(400, 'prompt is too long: 9 tokens'), 'context')
  assert.equal(code(429), 'rateLimit')
  assert.equal(code(429, '', 'insufficient_quota'), 'billing')
  assert.equal(code(529), 'provider')
  assert.equal(failureOf(new ProviderProblem('network'), 'Ollama', true).message, 'Ollama isn’t answering. Open it, then try again.')
})

test('small helpers', () => {
  assert.equal(retryAfter(new Headers({ 'retry-after': '2' }), 0), 2000)
  assert.equal(retryAfter(new Headers({ 'retry-after': new Date(5000).toUTCString() }), 1000), 4000)
  assert.equal(retryAfter(new Headers({ 'retry-after': 'soon' }), 0), undefined)
  assert.equal(shorten('abc', 3), 'abc')
  const list = { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 2 }
  assert.equal(schemaProblem(list, [1, 2]), undefined)
  assert.match(schemaProblem(list, [1, 0]) ?? '', /input\[1\] must be at least 1/)
  assert.match(schemaProblem({ enum: ['a'] }, 'b') ?? '', /one of/)
  assert.match(schemaProblem({ type: 'object', required: ['constructor'] }, {}) ?? '', /missing/)
})

test('a server nearby may take long for its first word, also after it opened the stream', async (t) => {
  // LM Studio answers at once and loads the model after that.
  const { address } = await server(t, async (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.flushHeaders()
    await new Promise((next) => setTimeout(next, 200))
    res.end(wire([delta({ content: 'Loaded.' }), delta({}, 'stop'), done]))
  })
  const near = start(address, { near: true, fetch: patientFetch, limits: { idleMs: 60 } })
  assert.deepEqual(await near.run.done, { reason: 'done' })
  assert.equal(near.text(), 'Loaded.')
  assert.equal(near.driver.near, true)
  // Far away, the same silence means it is lost.
  const far = await start(address, { limits: { idleMs: 60 } }).run.done
  assert.ok(far.reason === 'failed' && far.error.code === 'provider')
})

test('the patient fetch sends, streams, stops and follows no redirect', async (t) => {
  const { address, calls } = await server(
    t,
    (res) => void res.writeHead(200, { 'content-type': 'text/plain', 'x-one': 'yes' }).end('Größe'),
    (res) => void res.writeHead(302, { location: 'http://127.0.0.1:1/' }).end(),
    (res) => void res.writeHead(200).write('half'),
    () => {},
  )
  const post = (signal?: AbortSignal) => patientFetch(address + '/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":"é"}', signal })
  const answer = await post()
  assert.deepEqual([answer.status, answer.headers.get('x-one'), await answer.text()], [200, 'yes', 'Größe'])
  assert.deepEqual([calls[0].body, calls[0].headers['content-length']], [{ a: 'é' }, '10'])
  await assert.rejects(post())
  for (let i = 0; i < 2; i++) await assert.rejects(post(AbortSignal.timeout(50)).then((one) => one.text()))
  await assert.rejects(patientFetch('http://127.0.0.1:1/'))
})

test('each direct provider gets only the current conversation and no HQ session or browser identity', async () => {
  for (const [id, adapter] of [
    ['anthropic', anthropicAdapter], ['openai', responsesAdapter], ['openrouter', chatAdapter('openrouter')],
    ['ollama', chatAdapter()], ['lmstudio', chatAdapter()], ['custom-00000001', chatAdapter()],
  ] as const) {
    const calls: RequestInit[] = []
    const run = start('https://models.example.invalid/v1', {
      id, adapter, fetch: async (_url, options) => {
        calls.push(options!)
        return new Response('Unavailable', { status: 400 })
      },
    }, { sid: 'private-session-id', run: 'private-run-id', resume: 'private-resume-token',
      message: { text: 'Read this sentence', files: [] } })
    await run.run.done
    assert.ok(calls.length, id)
    for (const options of calls) {
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      assert.equal(options.cache, 'no-store')
      assert.equal(new Headers(options.headers).has('cookie'), false)
      const body = String(options.body)
      assert.match(body, /Read this sentence/)
      assert.doesNotMatch(body, /private-session-id|private-run-id|private-resume-token|"conversation"|"previous_response_id"/)
      if (id === 'openai') assert.equal(JSON.parse(body).store, false)
    }
  }
})
