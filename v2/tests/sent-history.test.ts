import assert from 'node:assert/strict'
import test from 'node:test'
import { publicRows } from '../src/shared/continuity'
import { emptyThread } from '../src/shared/messages'
import type { Chat, Message, Thread } from '../src/shared/types'
import { mergeSentHistory, sentHistory, sentHistoryLimit } from '../src/shared/sentHistory'

const owner = 'fictional-account-one'
const base = (): Thread => ({ ...emptyThread('atlas', 'chat'), sid: 'chat', storedId: 'stored-chat', generation: 3 })
const user = (id: string, run: string, text = 'Continue'): Message => ({ id, run, role: 'user', text, time: 100 })
const reply = (id: string, run: string): Message => ({ id, run, role: 'assistant', text: 'Checking', time: 101 })
function sent(id = 'local', run = 'run', extra: Partial<Message> = {}) {
  return { ...user(id, run), ...extra, sent: sentHistory(base(), owner, 100) }
}
function merge(rows: Message[], page: Partial<Chat> = {}, previous: Partial<Thread> = {}, scope = owner) {
  return mergeSentHistory({ ...base(), ...previous, rows }, { ...base(), ...page }, scope)
}

test('only the exact user admission or durable row identity replaces a retained send', () => {
  const local = sent()
  assert.deepEqual(merge([local], { rows: [user('row:1', 'other')] }).map(m => m.id), ['row:1', 'local'])
  assert.deepEqual(merge([local], { rows: [user('row:1', 'run', 'Transformed by gateway')] }).map(m => m.id), ['row:1'])
  assert.deepEqual(merge([sent('row:1')], { rows: [user('row:1', '')] }).map(m => m.id), ['row:1'])
  assert.deepEqual(merge([local], { rows: [reply('row:2', 'run')] }).map(m => m.id), ['local', 'row:2'])
})

test('two identical sends retain their own positions beside partial and stored replies', () => {
  const first = sent('one', 'r1'), second = sent('two', 'r2')
  const a = reply('row:2', 'r1'), b = reply('row:4', 'r2')
  const rows = [first, a, second, b]
  assert.deepEqual(merge(rows, { rows: [a, b] }).map(m => m.id), ['one', 'row:2', 'two', 'row:4'])
  assert.deepEqual(merge(rows, { rows: [user('row:1', 'r1'), a, user('row:3', 'r2'), b] }).map(m => m.id), ['row:1', 'row:2', 'row:3', 'row:4'])
})

test('retention cannot cross session, account, gateway, compaction or execution replacement', () => {
  for (const page of [{ sid: 'other' }, { storedId: 'compacted' }, { generation: 4 }])
    assert.deepEqual(merge([sent()], page), [], JSON.stringify(page))
  for (const scope of ['fictional-account-two', 'fictional-gateway-two'])
    assert.deepEqual(merge([sent()], {}, {}, scope), [])
  assert.deepEqual(merge([]), [])
})

test('queued admissions stay under queue authority and a started admission can be retained', () => {
  assert.deepEqual(merge([sent('queued', 'r', { delivery: 'queued' })]), [])
  assert.deepEqual(merge([sent('started', 'r')]).map(m => m.id), ['started'])
  assert.deepEqual(merge([user('steered', '')]), [])
})

test('files, quotes, memo presentation and group event identity are preserved without text matching', () => {
  const local = sent('event', 'run', { text: '> Quoted sample\n\nContinue', isVoiceMemo: true,
    files: [{ id: 'file', name: 'sample.txt', bytes: 4, mime: 'text/plain' }] })
  assert.deepEqual(merge([local])[0], local)
  assert.deepEqual(merge([local], { rows: [{ ...user('event', ''), roomThread: 'thread' }] }).map(m => m.id), ['event'])
})

test('a renderer restart preserves only the scoped accepted copy, not permission to resend it', () => {
  const local = sent()
  const cached = publicRows([local])
  assert.equal(cached[0].protectedTurn, true)
  assert.equal(cached[0].run, local.run)
  assert.deepEqual(cached[0].sent, local.sent)
  const restored = { ...base(), rows: cached, generation: 0, cachedAt: 1 }
  assert.equal(mergeSentHistory(restored, base(), owner)[0].id, local.id)
  assert.deepEqual(mergeSentHistory(restored, { ...base(), storedId: 'rewritten' }, owner), [])
  assert.deepEqual(mergeSentHistory(restored, { ...base(), generation: 4 }, owner), [])
  assert.deepEqual(mergeSentHistory(restored, base(), 'another-account'), [])
})

test('the live-retention deadline is bounded and does not change on repeated refreshes', () => {
  const local = sent()
  assert.equal(local.sent.until, 100 + sentHistoryLimit)
  const once = merge([local])[0]
  assert.equal(once.sent?.until, local.sent.until)
  const twice = merge([once])[0]
  assert.equal(twice.sent?.until, local.sent.until)
})

test('compact refresh retains only matching live step results in the same session', () => {
  const live: Message = { role:'tool', id:'tool:r:k', run:'r', callId:'k', name:'terminal',
    text:'Command', args:'sample', result:'done', time:100, pending:false, durationSeconds:1 }
  const compact: Message = {role:'tool', id:'entry:k', callId:'k', name:'terminal',
    text:'Command', args:'sample', time:101, outcomeUnavailable:true}
  const page = { rows:[compact], epoch:'a', running:true }
  const previous = {epoch:'a'}
  const [step] = merge([live], page, previous)
  assert.equal(step.id, compact.id)
  assert.equal(step.result, 'done')
  assert.equal(step.outcomeUnavailable, undefined)
  assert.equal(step.durationSeconds, 1)
  for (const patch of [{pending:true},{protectedTurn:true},{args:'other'},{name:'read_file'}])
    assert.deepEqual(merge([{...live,...patch}],page,previous),[compact])
  assert.deepEqual(merge([live,live],page,previous),[compact])
  assert.deepEqual(merge([live],page,{epoch:'b'}),[compact])
  assert.deepEqual(merge([live],{...page,storedId:'other'},previous),[compact])
  assert.deepEqual(merge([live],{...page,rows:[compact,compact]},previous),[compact,compact])
})

test('a long compact refresh keeps distinct outputs and the authoritative final answer', () => {
  const live: Message[] = Array.from({length:55}, (_,i) => ({
    id:'tool:run:'+i, callId:String(i), role:'tool', name:'terminal', text:'Command',
    args:'same input', time:i, result:'output '+i, pending:false, toolFailed:i===7,
  }))
  const steps = live.map((step,i) => ({...step, id:'entry:'+i, result:'', exit:{code:i===7 ? 1 : 0}}))
  const answer = reply('row:100','run')
  const rows = merge(live, {epoch:'a', rows:[...steps,answer]}, {epoch:'a'})
  assert.deepEqual(rows.slice(0,-1).map(step=>step.result),live.map(step=>step.result))
  assert.equal(rows[7].toolFailed,true)
  assert.equal(rows.at(-1),answer)
})
