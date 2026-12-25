import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import type { DesktopEvent, Ops } from '../src/shared/types'
import type { State, Preferences } from '../src/store'
import { startSync, syncNow } from '../src/sync'
import { localMark, startReadSync } from '../src/readSync'
import { gatewayReadMark } from '../electron/readMark'
import { readChoice } from '../src/shared/readMark'
import { keyFor } from '../src/shared/identity'

function fixture(t: TestContext, call: (key: string, request: Ops['readMark'][0]) => Promise<unknown>) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 })
  let notify = (_: DesktopEvent) => {}
  const hq = {
    call,
    listen(fn: typeof notify) {
      notify = fn
      return () => { notify = () => {} }
    },
  }
  let focused = false
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused })
  const win = Object.assign(new EventTarget(), { hq, setTimeout, clearTimeout })
  let stop: () => void
  t.after(() => stop?.())
  for (const [key, value] of Object.entries({ window: win, document: doc })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  let state = {
    host: { gatewayId: 'one', readOnly: false }, status: 'online',
    prefs: { synced: ['sessions'], sessionPrefs: {}, readMarks: {}, seen: {}, unread: [] },
    bots: Array.from({ length: 20 }, (_, i) => ({
      id: i ? 'bot' + i : 'default', session: 'session' + i, lastActive: 5000,
    })),
  } as unknown as State
  let listener = (_: State, _old: State) => {}
  const subscribe = (fn: typeof listener) => {
    listener = fn
    return () => { listener = () => {} }
  }
  const set = (patch: Partial<State>) => {
    const old = state
    state = { ...state, ...patch }
    listener(state, old)
  }
  const save = (patch: Partial<Preferences>) => set({ prefs: { ...state.prefs, ...patch } })
  return {
    get: () => state, set, save,
    readSync() { stop = startReadSync(() => state, save, subscribe) },
    preferences() { stop = startSync(() => state, set, save, subscribe) },
    event: (event: DesktopEvent) => notify(event),
    focus(value: boolean) { focused = value },
    hide(hidden: boolean) {
      doc.hidden = hidden
      doc.dispatchEvent(new Event('visibilitychange'))
    },
    async tick(ms: number) {
      t.mock.timers.tick(ms)
      await setImmediate()
    },
  }
}

test('20 profiles probe unsupported sessions once per five minutes and still notice remote marks', async t => {
  const calls: string[] = []
  let inflight = 0, peak = 0, watermark = 0
  const f = fixture(t, async (_, q) => {
    calls.push(q.profile)
    peak = Math.max(peak, ++inflight)
    await Promise.resolve()
    inflight--
    return q.profile === 'bot4' ? { activity: 5000, watermark } : { activity: 5000, unsupported: true }
  })
  f.readSync()
  await f.tick(450)
  assert.equal(peak, 2)
  assert.equal(calls.length, 20)
  assert.deepEqual(f.get().prefs.unread, ['bot4'])
  watermark = 5000
  await f.tick(60_000)
  assert.deepEqual(calls.slice(20), ['bot4'])
  assert.deepEqual(f.get().prefs.unread, [])
  watermark = 0
  await f.tick(16_000)
  f.event({ kind: 'refresh', profile: 'bot4' })
  await f.tick(450)
  assert.deepEqual(f.get().prefs.unread, ['bot4'])
  f.event({ kind: 'connection', profile: 'bot3', state: 'reconnecting' })
  f.event({ kind: 'connection', profile: 'bot3', state: 'online' })
  await f.tick(450)
  assert.equal(calls.at(-1), 'bot3')
  await f.tick(225_000)
  assert.equal(calls.filter(c => c === 'default').length, 2)
  assert.equal(calls.filter(c => c === 'bot3').length, 2)
  f.hide(true)
  await f.tick(600_000)
  const count = calls.length
  await f.tick(600_000)
  assert.equal(calls.length, count)
  f.hide(false)
  await f.tick(450)
  assert.equal(calls.length, count + 20)
})

test('owed marks run first and while hidden. Stale successes never consume an owed decision', async t => {
  const calls: string[] = []
  let release!: () => void
  const wait = new Promise<void>(done => { release = done })
  const f = fixture(t, async (_, q) => {
    calls.push(q.profile)
    if (calls.length === 1) {
      await wait
      return { activity: 5000, watermark: 5000 }
    }
    return { unsupported: true, activity: 5000 }
  })
  const owed = { sid: 'session19', owed: { unread: false, through: 5000 }, watermark: 1000 }
  f.save({ readMarks: { bot19: owed }, unread: ['bot19'] })
  f.readSync()
  await f.tick(450)
  assert.equal(calls[0], 'bot19')
  f.hide(true)
  f.set({ status: 'offline' })
  f.set({ status: 'online' })
  release()
  await setImmediate()
  await f.tick(450)
  assert.equal(calls.filter(c => c === 'bot19').length, 2)
  assert.deepEqual(f.get().prefs.unread, ['bot19'])
  assert.equal(f.get().prefs.readMarks.bot19, owed)
  const count = calls.length
  await f.tick(60_000)
  assert.equal(calls.length, count)
  f.save({ readMarks: { bot19: { sid: owed.sid, owed: { unread: true, through: 5000 } } } })
  await f.tick(450)
  assert.deepEqual(calls.slice(count), ['bot19'])
  f.save({ synced: [] })
  await f.tick(600_000)
  assert.deepEqual(f.get().prefs.readMarks, {})
  assert.equal(calls.length, count + 1)
})

test('the same session ID cannot authorize a write after reconnect or clear a newer reply', async () => {
  const q = { profile: 'bot', sid: 'main', intent: { unread: false, through: 5000 } }
  const row = { profile: 'bot', id: 'main', last_active: 5, last_read_at: 0, runtime_revision: 2, runtime_generation: 1 }
  for (const boundary of ['get', 'main', 'patch']) {
    let current = true, writes = 0
    await assert.rejects(gatewayReadMark(async request => {
      if (request.method === 'PATCH') {
        writes++
        if (boundary === 'patch') current = false
        return { ok: true }
      }
      if (boundary === 'get') current = false
      return row
    }, q, async () => {
      if (boundary === 'main') current = false
      return q.sid
    }, () => current), /connection changed/)
    assert.equal(writes, boundary === 'patch' ? 1 : 0)
  }
  assert.notEqual(readChoice({ watermark: 5000, activity: 5000 }, 5050, false), 'read')
  assert.notEqual(readChoice({ watermark: 5000, activity: 5050, moved: true }, 5000, false), 'read')
})

test('hidden preference sync preserves local edits and manual sync, and ignores a late reply after login', async t => {
  let calls = 0, release!: () => void
  const wait = new Promise<void>(done => { release = done })
  const f = fixture(t, async key => {
    assert.equal(key, 'preferenceSync')
    calls++
    if (calls === 4) {
      await wait
      return { at: Date.now(), data: { sessions: { sortBy: 'stale' } } }
    }
    return { at: Date.now(), data: {} }
  })
  f.preferences()
  await f.tick(600)
  f.hide(true)
  await f.tick(600_000)
  assert.equal(calls, 1)
  f.save({ sessionPrefs: { sortBy: 'title' } })
  await f.tick(600)
  assert.equal(calls, 2)
  syncNow()
  await f.tick(0)
  assert.equal(calls, 3)
  await f.tick(90_000)
  f.hide(false)
  await f.tick(0)
  assert.equal(calls, 4)
  f.set({ host: { ...f.get().host!, gatewayId: 'two' } })
  release()
  await setImmediate()
  assert.deepEqual(f.get().prefs.sessionPrefs, { sortBy: 'title' })
  await f.tick(600)
  assert.equal(calls, 5)
})

test('a fast response cannot cancel the retry of an edit made while hidden', async t => {
  let release!: () => void
  const pending = new Promise<void>(done => { release = done })
  let calls = 0
  const f = fixture(t, async () => {
    if (++calls === 1) await pending
    return { at: Date.now(), data: {} }
  })
  f.preferences()
  await f.tick(600)
  f.hide(true)
  f.save({ sessionPrefs: { sortBy: 'date' } })
  release()
  await setImmediate()
  await f.tick(600)
  assert.equal(calls, 2)
  await f.tick(600_000)
  assert.equal(calls, 2)
})

test('20 quiet profiles keep polling on capable servers and recheck missing support after a login', async t => {
  const calls: string[] = []
  let supported = false
  const f = fixture(t, async (_, q) => {
    calls.push(q.profile)
    return supported ? { activity: 5000, watermark: 5000 } : { activity: 5000, unsupported: true }
  })
  f.readSync()
  await f.tick(450)
  for (let i = 0; i < 4; i++) await f.tick(60_000)
  assert.equal(calls.length, 20)
  supported = true
  f.event({ kind: 'connection', profile: 'default', state: 'online' })
  await f.tick(450)
  assert.equal(calls.length, 40)
  assert.equal(Object.keys(f.get().prefs.seen).length, 20)
  await f.tick(60_000)
  assert.equal(calls.length, 60)
  const updated = f.get().bots.map(b => b.id === 'bot2' ? { ...b, session: 'new' } : b)
  f.set({ bots: updated })
  await f.tick(450)
  assert.deepEqual(calls.slice(60), ['bot2'])
  assert.equal(f.get().prefs.readMarks.bot2.sid, 'new')
})

test('newer work on the gateway marks a covered Bot unread, never the chat in front', async t => {
  const f = fixture(t, async (_, q) => q.intent && !q.intent.unread
    ? { watermark: 4000, activity: 9000, moved: true } : { watermark: 5000, activity: 5000 })
  const owed = (id: string, sid: string) => ({ [id]: { sid, owed: { unread: false, through: 5000 }, watermark: 4000 } })
  f.set({ active: 'bot1', key: keyFor('bot1') } as Partial<State>)
  f.readSync()
  f.focus(true)
  f.save({ readMarks: { ...owed('bot1', 'session1'), ...owed('bot2', 'session2') } })
  await f.tick(450)
  assert.deepEqual(f.get().prefs.unread, ['bot2'])
  // The gateway was not told that anything newer was read.
  assert.equal(f.get().prefs.readMarks.bot1?.watermark, 4000)
  assert.equal(f.get().prefs.readMarks.bot1?.owed, undefined)
  // The same chat behind another app is not being read.
  f.focus(false)
  f.save({ readMarks: owed('bot1', 'session1') })
  await f.tick(450)
  assert.ok(f.get().prefs.unread.includes('bot1'))
})

test('remote Bot receipts are read without enabling writes or replaying old sync intents', async t => {
  let watermark = 1000
  const requests: Ops['readMark'][0][] = []
  const f = fixture(t, async (_, q) => {
    requests.push(q)
    return { activity: 5000, watermark }
  })
  f.set({host: {...f.get().host!, gatewayName: 'Example'}, threads: {}, bots: f.get().bots.slice(0, 1)})
  f.save({synced: [], seen: {default: 5000}, readMarks: {default: {sid: 'session0', owed: {through: 5000, unread: false}}}})
  f.readSync()
  await f.tick(450)
  assert.deepEqual(f.get().prefs.unread, ['default'])
  f.save({...localMark(f.get(), 'default', false, true), unread: []})
  await f.tick(60000)
  assert.deepEqual(f.get().prefs.unread, [])
  watermark = 0
  await f.tick(60000)
  assert.deepEqual(f.get().prefs.unread, ['default'])
  watermark = 5000
  await f.tick(60000)
  assert.deepEqual(f.get().prefs.unread, [])
  assert.equal(requests.length, 4)
  assert.ok(requests.every(q => q.intent === undefined))
})
