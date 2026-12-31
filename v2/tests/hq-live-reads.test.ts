import assert from 'node:assert/strict'
import test from 'node:test'
import { GatewaySourceBroker, type GatewaySource } from '../electron/gatewaySourceBroker'
import { OpenClawChat } from '../electron/openClawChat'
import { buildGroupedHistory, noMarkers, type HistoryBuildInput } from '../src/components/historyData'
import type { DesktopEvent, Message } from '../src/shared/types'

type Fields = Record<string, unknown>
type Hooks = Parameters<ConstructorParameters<typeof OpenClawChat>[0]>[0]
const profile = 'otto'
const sid = 'agent:otto:main'

/** What HQ's own Bots change in the client, without the rest of HQ. */
class OwnChat extends OpenClawChat {
  protected override anytime = true
}
function fixture() {
  const events: DesktopEvent[] = []
  const state = { names: ['Otto'], lists: 0, wait: undefined as Promise<void> | undefined }
  let hooks!: Hooks
  const chat = new OwnChat((callbacks) => {
    hooks = callbacks
    return {
      ready: true,
      close() {},
      connect: async () => ({ features: { methods: [] }, policy: {}, auth: {} }),
      async request(method, params: Fields = {}) {
        if (method === 'agents.list') {
          state.lists++
          const agents = state.names.map((name) => ({ id: name.toLowerCase(), name }))
          await state.wait
          return { defaultId: profile, mainKey: 'main', agents }
        }
        if (method === 'sessions.list') return { sessions: [{ key: sid, agentId: profile, sessionId: 'saved' }] }
        if (method === 'chat.history')
          return { sessionKey: sid, sessionId: 'saved', messages: [], sessionInfo: { key: sid, agentId: profile } }
        if (method === 'chat.send') return { status: 'started', runId: params.idempotencyKey }
        return {}
      },
    }
  }, (event) => events.push(event))
  return { chat, events, state, event: (name: string, payload: Fields) => hooks.onEvent(name, payload) }
}

test('a list of Bots that was being read when a Bot was added is read again', async () => {
  const { chat, state, event } = fixture()
  await chat.roster({})
  let go!: () => void
  state.wait = new Promise((done) => (go = done))
  const before = chat.roster({})
  state.names = ['Otto', 'Ivy']
  event('agents.changed', { action: 'created', agentId: 'ivy' })
  const after = [chat.roster({}), chat.roster({})]
  go()
  state.wait = undefined
  await before
  for (const list of await Promise.all(after)) assert.deepEqual(list.map((bot) => bot.id).sort(), ['ivy', 'otto'])
  assert.equal(state.lists, 3, 'Both waiting callers share the one new read')
  chat.close()
})

test('words that arrived just before a message was taken up stay above it', async () => {
  const { chat, events, event } = fixture()
  await chat.roster({})
  await chat.open({ profile, sid })
  await chat.send({ profile, sid, id: 'first', text: 'Plan the week', files: [] })
  events.length = 0
  const about = { sessionKey: sid, agentId: profile, runId: 'first' }
  const say = (text: string) => event('chat', { ...about, state: 'delta', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  event('agent', { ...about, stream: 'steer', data: { start: true, runs: ['first'] } })
  // Quick pieces are gathered, so the last of these is still held back when the message is taken.
  say('Monday')
  say('Monday is free.')
  event('agent', { ...about, stream: 'steer', data: { runs: ['second'] } })
  say('Monday is free. Tuesday too.')
  await new Promise((done) => setTimeout(done, 60))
  const seen = events.flatMap((e) =>
    e.kind !== 'chat' ? [] : e.type === 'message.delta' ? [String(e.payload?.text ?? '')] : e.type === 'message.taken' ? ['|'] : [])
  const text = seen.join('')
  const [above, below] = text.slice(text.indexOf('Monday')).split('|')
  assert.equal(above, 'Monday is free.')
  assert.equal(below.trim(), 'Tuesday too.')
  chat.close()
})

test('a sent message keeps its bubble when the saved copy replaces it', () => {
  const input = (rows: Message[], ownKeys: boolean): HistoryBuildInput => ({
    rows, ownKeys, prompts: [], markers: noMarkers, expandedVoice: new Set(), showSteps: true, running: false,
    day: () => 'today', stampText: () => '',
  })
  const sent: Message = { id: 'local', run: 'one', role: 'user', text: 'Hello', time: 1 }
  const saved = { ...sent, id: 'entry:4' }
  const first = buildGroupedHistory(input([sent], true))
  const next = buildGroupedHistory(input([saved], true), first)
  assert.equal(first.grouped[0].shown, 'sent:one')
  assert.equal(next.grouped[0].shown, 'sent:one')
  assert.equal(next.grouped[0].id, 'entry:4')
  // Hermes and OpenClaw keep the names they have.
  assert.equal(buildGroupedHistory(input([sent], false), first).grouped[0].shown, undefined)
})

test('a list of sources says which one HQ runs itself, also when that is all that changed', async () => {
  const source: GatewaySource = {
    id: 'own', name: 'This Mac', engine: 'openclaw', generation: '1', permissions: 'list',
    presence: () => ({ state: 'online', bots: [] }), read: async () => ({ state: 'online', bots: [] }), close() {},
  }
  const broker = new GatewaySourceBroker(() => [source])
  const sent: { harness?: string }[][] = []
  broker.start(1, 'view', (rows) => sent.push(rows))
  await new Promise((done) => setImmediate(done))
  assert.equal(sent.at(-1)![0].harness, undefined)
  source.harness = 'hq'
  broker.changed('own')
  await new Promise((done) => setImmediate(done))
  assert.equal(sent.at(-1)![0].harness, 'hq')
  broker.stop(1, 'view')
})
