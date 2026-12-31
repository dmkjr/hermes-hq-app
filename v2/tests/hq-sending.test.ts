import assert from 'node:assert/strict'
import test from 'node:test'
import { LinkedChats, type LinkedClient } from '../electron/linkedChat'
import { chunks } from '../src/shared/chat-steps'
import type { GatewaySection } from '../src/shared/gateways'
import { sentKey, sentRows, withKept } from '../src/shared/hqSending'
import type { LinkedRequest, LinkedSource, LinkedView } from '../src/shared/linkedBots'
import { emptyThread, eventIn } from '../src/shared/messages'
import type { Bot, Chat, DesktopEvent, HostInfo, Message, Outgoing, Receipt, Thread } from '../src/shared/types'

const own = { engine: 'openclaw', harness: 'hq' } as HostInfo
const claw = { engine: 'openclaw' } as HostInfo
const local = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
let answer: (op: string, q: any) => unknown = () => undefined
Object.assign(globalThis, {
  localStorage: local,
  window: { setTimeout, clearTimeout, localStorage: local, hq: { call: async (op: string, q: unknown) => answer(op, q) } },
})
const settle = () => new Promise((done) => setTimeout(done))
const user = (id: string, more: Partial<Message> = {}): Message => ({ id, run: id, role: 'user', text: id, time: 1, ...more })
const chat = (more: Partial<Thread> = {}): Thread => ({
  ...emptyThread('otto', 'side'), sid: 'side', modelSession: true, loading: false, generation: 1, ...more,
})
const event = (type: string, payload: Record<string, unknown> = {}, run = 'first') =>
  ({ kind: 'chat', type, sid: 'side', profile: 'otto', run, payload }) as never
const shape = (t: { rows: Message[] }) => t.rows.map((r) => r.text)

test('the reply goes on above a waiting message, and what follows its take-up is drawn below it', () => {
  let t = chat({ running: true, rows: [user('first')] })
  t = eventIn(t, event('message.start'))
  t = eventIn(t, event('message.delta', { text: 'One ' }))
  t = { ...t, rows: [...t.rows, user('second', { waiting: true }), user('third', { waiting: true })] }
  t = eventIn(t, event('message.delta', { text: 'two' }))
  assert.deepEqual(shape(t), ['first', 'One two', 'second', 'third'])
  const [, , second] = t.rows
  t = eventIn(t, event('message.taken', { runs: ['second'] }))
  assert.equal(t.rows[2].id, second.id)
  assert.deepEqual(t.rows.map((r) => !!r.waiting), [false, false, false, true])
  t = eventIn(t, event('message.taken', { runs: ['unknown'] }))
  assert.equal(t.rows.length, 4)
})

test('a reload keeps the order, drops no message and doubles none', () => {
  const picture = { id: 'p', name: 'plan.png', path: '/Users/me/plan.png', mime: 'image/png', bytes: 3 }
  const old = [
    user('first', { files: [picture] }),
    { id: 'live', role: 'assistant', text: 'Half', time: 2, pending: true } as Message,
    user('second', { waiting: true }),
    user('third', { waiting: true, delivery: 'sending' }),
  ]
  const page = [
    user('entry:1', { run: 'first', files: [{ ...picture, id: 'copy' }] }),
    user('entry:2', { run: 'second', waiting: true }),
  ]
  const rows = sentRows(old, page, () => true)
  assert.deepEqual(rows.map((r) => r.run ?? r.id), ['first', 'live', 'second', 'third'])
  assert.equal(rows[0].files![0].id, 'p')
  assert.deepEqual([old[0], old[2]].map(sentKey), [rows[0], rows[2]].map(sentKey))
})

test('a card closed by writing says so', () => {
  const t = chat({ running: true, prompts: [{ id: 'ask', type: 'approval', title: 'Write notes.md', sid: 'side', profile: 'otto' } as never] })
  const next = eventIn(t, event('approval.settled', { id: 'ask', request_id: 'ask', replied: true }))
  assert.equal(next.prompts.length, 0)
  assert.equal(next.rows.at(-1)?.text, 'You replied instead')
})

test('messages kept on this computer look like any other, and one that is held says it was not sent', () => {
  const item = { id: 'kept', profile: 'otto', key: 'otto::side', text: 'Later', files: ['plan.png'], time: 3, paused: false }
  assert.deepEqual(withKept([user('first')], [item], () => undefined).map((r) => r.delivery), [undefined, 'sending'])
  assert.equal(withKept([], [{ ...item, paused: true }], () => undefined)[0].delivery, 'failed')
  const sent = [user('kept')]
  assert.equal(withKept(sent, [item], () => undefined), sent)
})

test('messages with files go out during a reply, in order and without waiting for each other', async () => {
  const { get, send, set } = await import('../src/store')
  const calls: { q: Outgoing; done: (r: Receipt) => void; fail: (e: Error) => void }[] = []
  answer = (op, q) =>
    op === 'send' ? new Promise((done, fail) => calls.push({ q, done, fail })) : undefined
  const file = { id: 'p', name: 'plan.png', path: '/Users/me/plan.png', mime: 'image/png', bytes: 3 }
  set({ status: 'online', host: own, key: 'otto::side', bots: [{ id: 'otto', name: 'Otto' } as never],
    threads: { 'otto::side': chat({ running: true, rows: [user('first')], prompts: [{ id: 'ask', type: 'approval' } as never], draft: 'Use blue', files: [file] }) } })
  const now = () => get().threads['otto::side']
  const one = send()
  await settle()
  assert.equal(now().draft, '')
  assert.equal(now().files.length, 0)
  assert.equal(!!now().submitting, false)
  set((s) => ({ threads: { ...s.threads, 'otto::side': { ...now(), draft: 'And gold' } } }))
  const two = send()
  await settle()
  assert.deepEqual(shape(now()), ['first', 'Use blue', 'And gold'])
  assert.deepEqual(calls.map((c) => [c.q.text, c.q.queued, c.q.mode, c.q.steerGeneration, c.q.files?.length]), [
    ['Use blue', true, undefined, undefined, 1],
    ['And gold', true, undefined, undefined, 0],
  ])
  const ids = now().rows.map((r) => r.id)
  calls[0].done({ sid: 'side', run: calls[0].q.id, status: 'queued' } as Receipt)
  await one
  calls[1].fail(Error('The disk is full.'))
  await two
  assert.deepEqual(now().rows.map((r) => r.id), ids)
  assert.deepEqual(now().rows.map((r) => r.delivery), [undefined, undefined, 'failed'])
  assert.equal(now().running, true)
  const again = send(undefined, false, ids[2], 'otto::side')
  await settle()
  assert.equal(calls[2].q.id, ids[2])
  assert.equal(calls[2].q.text, 'And gold')
  calls[2].done({ sid: 'side', run: ids[2], status: 'queued' } as Receipt)
  await again
  assert.deepEqual(now().rows.map((r) => r.id), ids)
  assert.equal(now().rows[2].delivery, undefined)
})

test('the first messages of a new chat leave the composer at once and are stored in order', async () => {
  const { get, sendTyped, set } = await import('../src/store')
  const { keptItem, useOutbox } = await import('../src/outbox')
  const adds: { id: string; text: string }[] = []
  let first = () => {}
  answer = async (op, q) => {
    if (op !== 'outbox') return
    if (q.action === 'add') {
      adds.push(q)
      if (adds.length === 1) await new Promise<void>((done) => (first = done))
    }
    return adds.map((a) => ({ id: a.id, profile: 'otto', key: 'otto::draft-1', text: a.text, files: [], time: 1, paused: false }))
  }
  const key = 'otto::draft-1'
  set({ host: own, key, threads: { [key]: chat({ sid: undefined, submitting: true, draft: 'One' }) } })
  const type = (draft: string) => set((s) => ({ threads: { ...s.threads, [key]: { ...s.threads[key], draft } } }))
  void sendTyped(key)
  await settle()
  assert.equal(get().threads[key].draft, '')
  type('Two')
  void sendTyped(key)
  await settle()
  assert.equal(get().threads[key].draft, '')
  const shown = [...useOutbox.getState().items, ...useOutbox.getState().saving].map((i) => i.text)
  assert.deepEqual([...new Set(shown)], ['One', 'Two'])
  first()
  for (let i = 0; i < 10; i++) await settle()
  assert.deepEqual(adds.map((a) => a.text), ['One', 'Two'])
  assert.ok(keptItem(adds[1].id))
})

test('an OpenClaw gateway keeps its rules during a reply', async () => {
  const { get, send, set } = await import('../src/store')
  const sent: string[] = []
  answer = (op) => void sent.push(op)
  set({ host: claw, threads: { 'otto::side': chat({ running: true, draft: 'Use blue' }) } })
  await send()
  assert.equal(sent.includes('send'), false)
  assert.equal(get().threads['otto::side'].draft, 'Use blue')
})

test('the choice of how to send is not offered or found for HQ’s own Bots', async () => {
  const { preferenceResults } = await import('../src/settingsSearch')
  const prefs = { appearance: {} } as Parameters<typeof preferenceResults>[1]
  const found = (host: HostInfo) => preferenceResults('Send while replying', prefs, host).some((r) => r.name === 'Send while replying')
  assert.equal(found(claw), true)
  assert.equal(found(own), false)
})

async function linked(harness?: 'hq') {
  let saved: LinkedSource[] | undefined
  let notify = (_: DesktopEvent) => {}
  const sent: Outgoing[] = []
  const stops: string[] = []
  const hold: { wait?: Promise<void>; refuse?: string; last?: LinkedView } = {}
  const bots = [{ profile: 'juno', name: 'Juno', unread: 0, working: false }]
  const links = new LinkedChats(
    '',
    { read: () => saved, save: (next) => void (saved = next) },
    async () => [
      { id: '', name: 'Home', state: 'online', bots: [] },
      { id: 'mac', name: 'This Mac', state: 'online', bots },
    ] as unknown as GatewaySection[],
    (_id, emit) => {
      notify = emit
      return {
        hermes: false,
        ...(harness && { harness }),
        roster: async () => [{ id: 'juno', name: 'Juno' } as Bot],
        mainSession: async () => 'owned',
        sessions: async () => ({ scope: 'stored', sessions: [] }),
        open: async () => ({ sid: 'owned', running: true, generation: 1, queued: [], rows: [user('first')],
          prompts: [{ id: 'ask', type: 'approval', title: 'Write notes.md', choices: ['once', 'deny'], sid: 'owned', profile: 'juno' }] }) as unknown as Chat,
        send: async (input: Outgoing, _assigned: unknown, upload: { commit: () => void }) => {
          upload.commit()
          sent.push(input)
          await hold.wait
          if (hold.refuse) throw Error(hold.refuse)
          return { sid: 'owned', run: input.id, status: 'queued' }
        },
        answer: async () => {},
        stop: async (_p: string, sid: string) => void stops.push(sid),
        adopt: async (ids: string[]) => ids.map((id) => ({ id, name: id + '.txt', path: '', mime: 'text/plain', bytes: 1 })),
        close: () => {},
      } as unknown as LinkedClient
    },
    () => false,
    (_token, next) => void (hold.last = next),
  )
  await links.list({ refresh: true })
  await links.list({ change: { id: 'mac', profile: 'juno', enabled: true } })
  const view = (await links.request({ action: 'open', token: 'tab', id: 'mac', profile: 'juno', reading: {} })) as LinkedView
  const act = (request: object) =>
    links.request({ token: 'tab', scope: view.scope, owner: view.owner, ...request } as LinkedRequest) as Promise<LinkedView>
  return { view, act, sent, stops, hold, emit: (e: DesktopEvent) => notify(e) }
}

test('a linked Bot that HQ runs takes a message during a reply and an open approval', async () => {
  const { view, act, sent } = await linked('hq')
  assert.equal(view.blocked, undefined)
  assert.equal(view.hq, true)
  assert.equal(view.queue, undefined)
  assert.ok(view.approval)
  const id = '11111111-2222-4333-8444-555555555555'
  const next = await act({ action: 'send', id, text: 'Use blue' })
  assert.deepEqual(sent.map((q) => [q.id, q.text, q.queued]), [[id, 'Use blue', true]])
  assert.equal(next.rows.at(-1)!.sent, id)
  assert.equal(next.rows.filter((r) => r.text === 'Use blue').length, 1)
  assert.equal(next.queue, undefined)
})

test('any other linked Bot still waits for the approval', async () => {
  const { view, act, sent } = await linked()
  assert.ok(view.blocked)
  assert.equal(view.hq, undefined)
  await assert.rejects(act({ action: 'send', queued: true, text: 'Use blue' }))
  assert.equal(sent.length, 0)
})

test('Stop reaches a linked HQ Bot while a message is on its way', async () => {
  const { act, hold, stops } = await linked('hq')
  let go = () => {}
  hold.wait = new Promise((done) => (go = done))
  const sending = act({ action: 'send', text: 'Use blue' })
  await settle()
  await act({ action: 'stop' })
  assert.deepEqual(stops, ['owned'])
  go()
  await sending
})

test('a message a linked HQ Bot did not get keeps its name and files, and the next one takes none of them', async () => {
  const { act, sent, hold } = await linked('hq')
  const [one, two] = ['11111111-2222-4333-8444-555555555555', '21111111-2222-4333-8444-555555555555']
  await act({ action: 'attach', files: ['plan'] })
  hold.refuse = 'The disk is full.'
  await assert.rejects(act({ action: 'send', id: one, text: 'Use blue' }), /disk is full/)
  assert.deepEqual(hold.last?.attachments, [])
  hold.refuse = undefined
  await act({ action: 'attach', files: ['notes'] })
  let view = await act({ action: 'send', id: one, again: true, text: 'Use blue' })
  assert.deepEqual(sent.at(-1)!.files.map((f) => f.id), ['plan'])
  assert.equal(sent.at(-1)!.id, one)
  assert.deepEqual(view.attachments!.map((f) => f.id), ['notes'])
  // It arrived, so another try changes nothing.
  const count = sent.length
  await act({ action: 'send', id: one, again: true, text: 'Use blue' })
  assert.equal(sent.length, count)
  hold.refuse = 'The disk is full.'
  await assert.rejects(act({ action: 'send', id: two, text: 'And gold' }))
  view = await act({ action: 'unsent', id: two, edit: true })
  assert.deepEqual(view.attachments!.map((f) => f.id), ['notes'])
})

test('a second round without words leaves the first answer where it is', () => {
  let t = chat({ running: true, rows: [user('first')] })
  t = eventIn(t, event('message.start'))
  t = eventIn(t, event('message.delta', { text: 'One answer' }))
  t = { ...t, rows: [...t.rows, user('second', { waiting: true })] }
  t = eventIn(t, event('message.taken', { runs: ['second'] }))
  t = eventIn(t, event('message.complete', { text: '' }))
  assert.deepEqual(shape(t).slice(0, 3), ['first', 'One answer', 'second'])
})

test('the steps after a message that was taken up are a group of their own', () => {
  const step = (id: string): Message => ({ id, role: 'tool', run: 'first', name: 'run_command', text: id, time: 1 })
  const { groups, live } = chunks([user('first'), step('a'), user('second', { taken: true }), step('b')], true, 'first', { busy: true })
  assert.deepEqual(groups.map((g) => g.message?.text ?? g.tools?.map((r) => r.text)), ['first', ['a'], 'second'])
  assert.deepEqual(live.map((r) => r.text), ['b'])
})

test('one message that was not sent holds no later one back, and trying again is about that one alone', async () => {
  const { get, sendTyped, set } = await import('../src/store')
  const { mustQueue, resumeQueue, useOutbox } = await import('../src/outbox')
  const key = 'otto::side'
  const item = (id: string, more = {}) => ({ id, profile: 'otto', key, requested: 'side', text: id, files: [], time: 1, paused: false, ...more })
  const calls: { op: string; q: any }[] = []
  answer = async (op, q) => {
    calls.push({ op, q })
    if (op === 'send') return { sid: 'side', run: q.id, status: 'queued' }
    if (op === 'outbox') return q.action === 'resume' ? [item('Broken')] : [item('Broken', { paused: true })]
  }
  set({ status: 'online', host: own, key, bots: [{ id: 'otto', name: 'Otto' } as never],
    threads: { [key]: chat({ running: true, rows: [user('first')], draft: 'Next' }) } })
  useOutbox.setState({ items: [item('Broken', { paused: true })], saving: [] })
  assert.equal(mustQueue(get().threads[key], key), false)
  await sendTyped(key)
  assert.deepEqual(calls.filter((c) => c.op === 'send').map((c) => c.q.text), ['Next'])
  set({ host: claw })
  assert.equal(mustQueue(get().threads[key], key), true)
  await resumeQueue(item('Broken', { paused: true }))
  assert.deepEqual(calls.at(-1)!.q, { action: 'resume', profile: 'otto', key })
  set({ host: own })
  useOutbox.setState({ items: [], saving: [] })
  set({ status: 'offline' })
  await resumeQueue(item('Broken', { paused: true }))
  assert.equal(calls.at(-1)!.q.id, 'Broken')
  useOutbox.setState({ items: [], saving: [] })
})

test('a stored message that waits goes out past one that is held', async () => {
  const { set } = await import('../src/store')
  const { useOutbox } = await import('../src/outbox')
  const key = 'otto::side'
  const item = (id: string, paused: boolean) => ({ id, profile: 'otto', key, requested: 'side', text: id, files: [], time: 1, paused })
  const sent: string[] = []
  let items = [item('Broken', true), item('Fine', false)]
  answer = async (op, q) => {
    if (op === 'outbox') return items
    if (op === 'outboxDraft') return { profile: 'otto', id: q.id, text: q.id, files: [], outbox: true }
    if (op === 'send') {
      sent.push(q.text)
      items = [item('Broken', true)]
      return { sid: 'side', run: q.id, status: 'started' }
    }
  }
  const { watchOutbox } = await import('../src/outbox')
  set({ status: 'offline', host: own, key, bots: [{ id: 'otto', name: 'Otto' } as never], threads: { [key]: chat() } })
  const stop = watchOutbox()
  useOutbox.setState({ items, saving: [] })
  set({ status: 'online' })
  for (let i = 0; i < 30; i++) await settle()
  stop()
  assert.deepEqual(sent, ['Fine'])
  useOutbox.setState({ items: [], saving: [] })
})

test('two quick messages that both fail leave no reply on the way', async () => {
  const { get, send, set } = await import('../src/store')
  const fails: (() => void)[] = []
  answer = (op) => op === 'send' ? new Promise((_done, fail) => fails.push(() => fail(Error('The disk is full.')))) : undefined
  const key = 'otto::side'
  set({ status: 'online', host: own, key, bots: [{ id: 'otto', name: 'Otto' } as never], threads: { [key]: chat({ draft: 'One' }) } })
  const one = send()
  await settle()
  set((s) => ({ threads: { ...s.threads, [key]: { ...s.threads[key], draft: 'Two' } } }))
  const two = send()
  await settle()
  assert.equal(get().threads[key].running, true)
  for (const fail of fails) fail()
  await Promise.all([one, two])
  assert.equal(get().threads[key].running, false)
  assert.equal(get().threads[key].activity, undefined)
  assert.deepEqual(get().threads[key].rows.map((r) => r.delivery), ['failed', 'failed'])
})

test('a sender that waits for a new chat gets the key the chat moves to', async () => {
  const { sendable, set } = await import('../src/store')
  const from = 'otto::draft-9'
  set({ status: 'online', host: own, threads: { [from]: chat({ submitting: true, sid: undefined, requested: undefined }) } })
  const key = sendable(from)
  // The receipt names the session a moment before the chat moves.
  set({ threads: { [from]: chat({ requested: undefined }) } })
  await settle()
  set({ threads: { 'otto::side': chat() } })
  assert.equal(await key, 'otto::side')
})

test('what is written while a new chat gets its session follows it, however late it was stored', async () => {
  const { set } = await import('../src/store')
  const { moveQueue, queueMessage, useOutbox } = await import('../src/outbox')
  const from = 'otto::draft-7', to = 'otto::side'
  const calls: any[] = []
  let store = (_: unknown) => {}
  answer = (op, q) => {
    if (op !== 'outbox') return
    calls.push(q)
    const row = { id: 'late', profile: 'otto', key: calls.length > 1 ? to : from, text: 'Late', files: [], time: Date.now() + 5000, paused: true }
    return q.action === 'add' ? new Promise((done) => (store = () => done([row]))) : [row]
  }
  useOutbox.setState({ items: [], saving: [] })
  const t = chat({ sid: undefined, requested: undefined, submitting: true })
  set({ status: 'online', host: own, threads: { [from]: t } })
  const saving = queueMessage(from, t, { id: 'late', profile: 'otto', text: 'Late', files: [], fresh: true } as unknown as Outgoing)
  await settle()
  set({ threads: { [to]: chat() } })
  moveQueue('otto', from, to)
  store(undefined)
  await saving
  await settle()
  assert.deepEqual(calls.map((q) => [q.action, q.to]).slice(0, 2), [['add', undefined], ['move', to]])
  assert.equal(useOutbox.getState().items[0].key, to)
  useOutbox.setState({ items: [], saving: [] })
})

test('what HQ says about its own Bots names no queue, in any language', async () => {
  const { plainSending } = await import('../src/shared/hqSending')
  const { uiText } = await import('../src/shared/localization')
  for (const text of ['This message is too long to queue. Keep the draft and reconnect to send it.', 'This message is already queued.',
    'This queued message was already sent or removed.', 'The queued message changed.', 'Too many messages are queued. Reconnect or cancel one first.',
    'Could not read the queued messages.', 'Unknown queue action.']) {
    const plain = plainSending(text)
    assert.doesNotMatch(plain, /queue|steer/i)
    for (const locale of ['zh-Hans', 'zh-Hant'] as const) assert.notEqual(uiText(plain, locale), plain)
  }
  assert.equal(plainSending('The disk is full.'), 'The disk is full.')
  assert.deepEqual([uiText('Not sent', 'zh-Hans'), uiText('Not sent', 'zh-Hant')], ['未发送', '未傳送'])
})

test('every starting point for a new chat has its Chinese words', async () => {
  const { chatStarters } = await import('../src/shared/chatStarters')
  const { uiText } = await import('../src/shared/localization')
  for (const [description, project] of [['', false], ['', true], ['coding', false], ['research', false], ['notes', false], ['writing', false]] as const)
    for (const { title, draft } of chatStarters({ name: 'Otto', description }, project))
      for (const text of [title, draft])
        for (const locale of ['zh-Hans', 'zh-Hant'] as const) assert.notEqual(uiText(text, locale), text, text)
})

test('a message on its way stands as close to the one before as it will once it is there', () => {
  const one = user('first', { time: 1 })
  const on = user('second', { time: 2, delivery: 'sending', waiting: true })
  const joins = (rows: Message[]) => chunks(rows, true, 'first', { busy: true }).groups.map((g) => g.join)
  assert.equal(on.run, on.id)
  assert.deepEqual(joins([one, on]), [false, true])
  assert.deepEqual(joins([one, { ...on, delivery: undefined }]), [false, true])
  assert.deepEqual(joins([{ ...one, delivery: 'sending' }, on]), [false, true])
  assert.deepEqual(joins([one, { ...on, delivery: 'failed' }]), [false, false])
  // Hermes and OpenClaw chats stay as they are.
  assert.deepEqual(joins([one, { ...on, run: undefined }]), [false, false])
})
