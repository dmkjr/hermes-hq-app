import test from 'node:test'
import assert from 'node:assert/strict'
import type { DesktopEvent, Thread } from '../src/shared/types'
import { promptDeadline } from '../src/shared/questions'
import {
  canCancelQueuedMessage,
  DeferredChat,
  streamDelta,
  emptyThread,
  eventIn,
  extractFiles,
  fileLinks,
  mergeMessages,
  shortResult,
  streamEvents,
  toMessages,
} from '../src/shared/messages'

const event = (
  type: string,
  payload: Record<string, unknown> = {},
  seq = 1,
  generation = 2,
  epoch = 'one',
): Extract<DesktopEvent, { kind: 'chat' }> => ({
  kind: 'chat',
  profile: 'desk',
  sid: 'thread-1',
  type,
  payload,
  seq,
  generation,
  epoch,
  run: 'run',
})
const fresh = () => ({ ...emptyThread('desk'), sid: 'thread-1' })

test('a restored question never receives a fresh timeout on reconnect', () => {
  assert.equal(promptDeadline({ deadline_at: 11, remaining_s: 5, timeout_s: 60 }, 10000), 11000)
  assert.equal(promptDeadline({ remaining_s: 0, timeout_s: 60 }, 10000), 10000)
  assert.equal(promptDeadline({ created_at: 5, timeout_s: 60 }, 10000), 65000)
  assert.equal(promptDeadline({ timeout_s: 60 }, 10000), 70000)
})

test('an unknown reply never becomes a queued prompt, even after a detached worker exits', () => {
  const row = { status: 'unknown', admission_id: 'first', text: 'hidden', execution_generation: 3 }
  const chat = eventIn(fresh(), event('session.info', { pending: [{ ...row, detached_hold: { remaining_s: 0 } }] }))
  assert.deepEqual(chat.interruptedReply, { admission: 'first', generation: 3, detached: true })
  assert.deepEqual(chat.queued, [])
  const released = eventIn(chat, event('session.info', { pending: [row] }, 2))
  assert.equal(released.interruptedReply?.detached, false)
  assert.equal(eventIn(released, event('session.info', { pending: [] }, 3)).interruptedReply, undefined)
})

test('a storage failure keeps the reply visible without offering history edits or exposing diagnostics', () => {
  const frame = event('message.complete', { text: 'Finished', unsaved: 'disk', warning: 'private detail' })
  const chat = eventIn(fresh(), frame)
  assert.deepEqual(chat.rows.map(row => row.role), ['assistant', 'note'])
  assert.equal(chat.rows[0].text, 'Finished')
  assert.equal(chat.rows[0].protectedTurn, true)
  assert.match(chat.rows[1].text, /couldn’t save/)
  assert.doesNotMatch(JSON.stringify(chat.rows), /private detail|disk/)
  assert.equal(eventIn(chat, frame), chat)
  assert.deepEqual(eventIn(chat, { ...frame, seq: 2 }).rows, chat.rows)
  const saved = eventIn(fresh(), event('message.complete', { text: 'Finished' }))
  assert.equal(saved.rows.length, 1)
  assert.ok(!saved.rows[0].protectedTurn)
})

test('deferred chat drops provider-only fields and resyncs overflows without losing requests or receipts', () => {
  const first = streamDelta(event('message.delta', { text: 'private', content: 'private', display_content: 'ok' }))
  const hidden = streamDelta(event('message.delta', { model_only: true, text: 'private', replace: true }))
  assert.equal(first.payload.text, 'ok')
  assert.doesNotMatch(JSON.stringify([first, hidden]), /private/)
  for (const text of ['a', 'x'.repeat(2 * 1024 * 1024 + 1)]) {
    const pending = new DeferredChat()
    const request = event('approval.request'), done = event('message.complete')
    pending.push(first)
    pending.push(request)
    const chunk = event('message.delta', { text })
    for (let i = 0; i < 20000; i++) pending.push(chunk)
    pending.push(done)
    assert.equal(pending.overflow, true)
    assert.equal(pending.destination?.sid, 'thread-1')
    assert.deepEqual(pending.events, [request, done])
  }
})

test('revised or commentary text stays out of early Talk playback across appends', () => {
  for (const flags of [{ replace: true }, { phase: 'commentary' }, { channel: 'commentary' },
    { display_kind: 'commentary' }, { redacted: true }, { protectedTurn: true }]) {
    const first = streamDelta(event('message.delta', { text: 'A partial sentence', ...flags }, 1))
    const more = streamDelta(event('message.delta', { text: ' that is still growing', offset: 18 }, 2))
    const t = eventIn(eventIn(fresh(), first), more)
    assert.equal(t.segmentBuffer?.deferSpeech, true)
  }
})

test('a held receipt keeps more than four thousand single-character deltas and completes exactly once', () => {
  const pending = new DeferredChat()
  for (let i = 0; i < 4097; i++) pending.push(streamDelta(event('message.delta', { text: 'x', offset: i }, i+1)))
  assert.equal(pending.overflow, false)
  const chat = streamEvents(fresh(), pending.events as ReturnType<typeof event>[])
  const complete = eventIn(chat, event('message.complete', { status: 'completed' }, 4098))
  assert.equal(complete.rows.length, 1)
  assert.equal(complete.rows[0].text, 'x'.repeat(4097))
})

test('a hidden replacement prefix cannot move a bubble ahead of an intervening notice', () => {
  let chat = eventIn(fresh(), event('message.delta', { segment: 1, text: 'First' }), 100)
  chat = eventIn(chat, event('status.update', { kind: 'fallback', text: 'Switching to fallback provider' }, 2), 100)
  const batch = [
    event('message.delta', { segment: 1, text: 'S', replace: true }, 3),
    event('message.delta', { segment: 1, text: 'econd' }, 4),
  ]
  assert.deepEqual(streamEvents(chat, batch, 101), batch.reduce((t, e) => eventIn(t, e, 101), chat))
})

test('stream batches match sequential reduction across replay, redaction, replacement and Unicode', () => {
  const chunks = ['🍂', 'A', ' ', '東京', 'ß', '👩‍💻', '<think>', 'draft', '</think>', 'done']
  let seed = 37
  const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n
  for (let run = 0; run < 120; run++) {
    let offset = 0, segment = 0
    const events = Array.from({ length: 80 }, (_, i) => {
      const text = chunks[random(chunks.length)]
      const replace = random(10) === 0
      if (random(12) === 0) { segment++; offset = 0 }
      if (replace) offset = 0
      const frame = event(i % 29 === 2 ? 'thinking.delta' : 'message.delta', {
        segment, text, offset, replace, model_only: random(19) === 0,
        ...(random(11) === 0 && { display_content: '' }),
      }, random(9) === 0 ? Math.max(1, i - 3) : i + 1, random(9) === 0 ? 1 : 2, i < 60 ? 'a' : 'b')
      offset += text.length
      return frame
    })
    const initial = eventIn(fresh(), event('message.start', {}, 0), 100)
    const expected = events.reduce((chat, item) => eventIn(chat, item, 101), initial)
    assert.deepEqual(streamEvents(initial, events, 101), expected, 'sequence ' + run)
  }
})
const apply = (
  chat: Thread,
  type: string,
  payload: Record<string, unknown> = {},
  seq = (chat.seq ?? 0) + 1,
) => eventIn(chat, event(type, payload, seq), 1000)

test('stored projection renders human-facing messages and skips machine rows', () => {
  const rows = toMessages([
    { role: 'user', row_id: 1, content: [{ type: 'text', text: 'Plan' }], timestamp: 101 },
    { role: 'assistant', row_id: 2, text: '[SILENT]' },
    { role: 'assistant', row_id: 3, display_kind: 'hidden', text: 'internal' },
    { role: 'system', row_id: 4, text: 'policy' },
    { role: 'tool', row_id: 5, name: 'read_file', args: { file: 'plan.md' }, content: 'some text' },
    {
      role: 'assistant',
      row_id: 6,
      text: 'Done',
      timestamp: 1234567891234,
      reactions: [{ author: 'user', emoji: '👍' }],
    },
    { role: 'system', row_kind: 'compaction', row_id: 7, text: 'Earlier discussion' },
  ])
  assert.deepEqual(
    rows.map((r) => r.id),
    ['row:1', 'row:5', 'row:6', 'row:7'],
  )
  assert.deepEqual(
    rows.map((r) => r.role),
    ['user', 'tool', 'assistant', 'note'],
  )
  assert.equal(rows[0].time, 101000)
  assert.equal(rows[2].time, 1234567891234)
  assert.equal(rows[2].reaction, '👍')
  assert.equal(rows[1].result, 'some text')
  assert.match(rows[1].args!, /plan.md/)
  assert.match(rows[3].text, /summarized/)
  assert(shortResult('x'.repeat(90000)).length < 25000)
})
test('quoted file and folder references survive user context expansion without exposing the expanded text', () => {
  const { text, files } = extractFiles(
    'Look at these.\n@file:`app/Sample note.txt`\n@folder:"/tmp/draft plans"\n\n--- Attached Context ---\n\nother data',
    true,
  )
  assert.equal(text, 'Look at these.')
  assert.deepEqual(
    files.map((f) => f.name),
    ['Sample note.txt', 'draft plans'],
  )
  assert.equal(files[1].mime, 'inode/directory')
  const natural = 'Quoted words\n--- Attached Context ---\nAnother paragraph'
  assert.equal(extractFiles(natural, true).text, natural)
  assert.equal(extractFiles('@file:../secrets', true).files.length, 0)
  assert.equal(extractFiles('MEDIA: https://example.test/x.png').files.length, 0)
  assert.deepEqual(
    fileLinks('[draft](file:///tmp/work%20in%20progress.md) [broken](/%zz)').map((f) => f.name),
    ['work in progress.md'],
  )
})
test('stream offsets are UTF-16 code units, even through replay and null boundaries', () => {
  let t = apply(fresh(), 'message.start')
  t = apply(t, 'message.delta', { text: 'Hi 🪴', segment: 1, offset: 0 })
  t = apply(t, 'message.delta', { text: '🪴 friend', segment: 1, offset: 3 })
  t = apply(t, 'message.delta', { text: null })
  t = apply(t, 'message.delta', { text: '!', segment: 1, offset: 12 })
  assert.equal(t.rows.length, 1)
  assert.equal(t.rows[0].text, 'Hi 🪴 friend!')
  assert.equal(eventIn(t, event('message.delta', { text: 'stale' }, 3)), t)
  assert.equal(eventIn(t, event('message.complete', { text: 'stale' }, 8, 1)), t)
  t = apply(t, 'message.complete', { text: 'Hi 🪴 friend!' })
  assert(!t.running && !t.streamId && !t.rows[0].pending)
  assert.equal(t.rows.length, 1)
  assert.equal(eventIn(t, event('message.start', {}, 1, 1, 'two')).generation, 1)
})
test('interim replies and tool progress seal independently of the final reply', () => {
  let t = apply(fresh(), 'message.start')
  t = apply(t, 'message.delta', { text: 'Checking', segment: 0 })
  t = apply(t, 'message.interim', { text: 'Checking…', already_streamed: true, segment: 0 })
  t = apply(t, 'tool.start', { tool_id: 't', name: 'read_file', args: { file: 'note' } })
  t = apply(t, 'tool.complete', { tool_id: 't', name: 'read_file', result_text: 'contents' })
  t = apply(t, 'message.delta', { text: 'Done', segment: 1 })
  t = apply(t, 'message.complete', {
    text: 'Done\nMEDIA: /tmp/report.png',
    persisted_turn: { final_assistant_row_id: 500 },
  })
  assert.deepEqual(
    t.rows.map((r) => r.role),
    ['assistant', 'tool', 'assistant'],
  )
  assert.deepEqual(
    t.rows.map((r) => r.text),
    ['Checking…', 'Read a file', 'Done'],
  )
  assert.equal(t.rows[2].files?.[0].name, 'report.png')
  assert.equal(t.rows[2].id, 'row:500')
  assert.equal(t.rows[1].result, 'contents')
  assert(!t.rows.some((r) => r.pending))
})
test('tool calls without stored row IDs remain distinct across transcript pages', () => {
  const base = { role: 'tool', name: 'read_file', timestamp: 1 }
  const older = toMessages([{ ...base, tool_call_id: 'first', is_error: true }])
  const newer = toMessages([{ ...base, tool_call_id: 'second' }])
  assert.equal(mergeMessages(older, newer).length, 2)
  assert.equal(older[0].toolFailed, true)
})
test('tool progress stays with its call, and interrupted steps never show as running', () => {
  const tool = { tool_id: 'a', name: 'read_file' }
  let t = apply(fresh(), 'tool.start', { ...tool, args: {}, context: 'notes.txt' })
  t = apply(t, 'tool.start', { tool_id: 'b', name: 'web_search' })
  t = apply(t, 'tool.progress', { ...tool, percent: 24.9, message: 'Reading' })
  assert.equal(t.rows[0].progress, '25% · Reading')
  assert.equal(t.rows[1].progress, undefined)
  t = apply(t, 'tool.complete', { ...tool, args: {}, duration_s: 0.3, result_text: 'A note' })
  t = apply(t, 'tool.progress', { ...tool, percent: 95 })
  t = apply(t, 'message.complete', { status: 'interrupted' })
  assert.deepEqual(
    t.rows.map((r) => r.role),
    ['tool', 'tool', 'note'],
  )
  assert.equal(t.rows[2].text, 'Stopped')
  assert.equal(t.rows[0].args, 'notes.txt')
  assert.equal(t.rows[0].durationSeconds, 0.3)
  assert.equal(t.rows[0].progress, undefined)
  assert.equal(t.rows[0].stopped, undefined)
  assert.equal(t.rows[1].stopped, true)
  assert(!t.rows.some((r) => r.pending))
})
test('queue cancellation after a pending snapshot preserves the live stream and identical follow-up', () => {
  let chat = apply(fresh(), 'message.start')
  chat = apply(chat, 'message.delta', { text: 'Still working' })
  for (const id of ['first', 'second'])
    chat.rows.push({ role: 'user', text: 'More', time: 2, id, run: id, delivery: 'queued' })
  chat = apply(chat, 'session.info', { running: true, pending: [{ admission_id: 'second', status: 'queued' }] })
  const cancelled = eventIn(chat, {
    ...event('message.complete', { outcome: 'cancelled', admission_id: 'first', text: '' }, 4),
    run: undefined, generation: undefined,
  })
  assert.equal(cancelled.running, true)
  assert.equal(cancelled.turn, chat.turn)
  assert.equal(cancelled.segmentBuffer, chat.segmentBuffer)
  assert.deepEqual(cancelled.queued.map((q) => q.admission_id), ['second'])
  assert.deepEqual(cancelled.rows.filter((m) => m.role === 'user').map((m) => m.id), ['second'])
  assert.equal(apply(cancelled, 'message.delta', { text: ' now' }).segmentBuffer?.source, 'Still working now')
})

test('durable row ids track the admitted turn, leaving a queued user input alone', () => {
  let t: Thread = {
    ...fresh(),
    rows: [
      { role: 'user', text: 'first', time: 1, id: 'local-1', run: 'run' },
      { role: 'user', text: 'next', time: 2, id: 'local-2', run: 'other', delivery: 'queued' },
    ],
  }
  t = apply(t, 'message.start')
  t = apply(t, 'message.complete', {
    text: 'first reply',
    persisted_turn: { complete: true, user_row_id: 7, final_assistant_row_id: 8 },
  })
  assert.deepEqual(
    t.rows.map((r) => r.id),
    ['row:7', 'local-2', 'row:8'],
  )
  t = apply(t, 'message.reaction', { row_id: 8, reactions: [{ author: 'user', emoji: '❤️' }] })
  assert.equal(t.rows[2].reaction, '❤️')
  t = apply(t, 'message.reaction', { row_id: 8, reactions: [] })
  assert.equal(t.rows[2].reaction, undefined)
  assert.equal(mergeMessages(t.rows, t.rows).length, 3)
})
test('the newest task revision and prompt survive replay and interruptions', () => {
  let t = apply(fresh(), 'message.start')
  t = apply(t, 'approval.request', { description: 'Read the file?', prompt_id: 'p1' })
  t = apply(t, 'approval.request', { description: 'Read the file?', prompt_id: 'p1' })
  t = apply(t, 'clarify.request', { question: 'Which one?', prompt_id: 'p2', choices: ['A', 'B'] })
  assert.deepEqual(
    t.prompts.map((p) => p.id),
    ['p1', 'p2'],
  )
  t = apply(t, 'approval.settled', { prompt_id: 'p1' })
  assert.equal(t.prompts.length, 1)
  t = apply(t, 'todo.updated', { revision: 3, todos: [{ content: 'Review', status: 'in_progress' }] })
  t = apply(t, 'todo.updated', { revision: 2, todos: [] })
  assert.equal(t.todos?.todos[0].content, 'Review')
  t = apply(t, 'message.complete', { status: 'interrupted' })
  assert(!t.running && !t.prompts.length)
  assert.equal(t.rows.at(-1)?.text, 'Stopped')
})

test('stored skill turns use only the short command projection', () => {
  const messages = toMessages([
    {
      role: 'user',
      row_id: 1,
      display_kind: 'skill_invocation',
      text: '/notes read Friday',
      content: 'Expanded skill instructions',
    },
    { role: 'user', row_id: 2, display_kind: 'skill_invocation', content: 'Do not show model-only input' },
    { role: 'user', row_id: 3, display_kind: 'skill_invocation', text: 'Scaffolding without a command' },
  ])
  assert.deepEqual(
    messages.map((m) => m.text),
    ['/notes read Friday'],
  )
})

test('two helpers survive a parent reply, late reports and replay without changing the chat draft', () => {
  const a = { subagent_id: 'one', goal: 'Check the samples' }
  const b = { subagent_id: 'two', goal: 'Check the lighting' }
  let t = apply({ ...fresh(), draft: 'My notes' }, 'message.start')
  t = apply(t, 'subagent.start', a)
  t = apply(t, 'subagent.spawn_requested', b)
  t = apply(t, 'subagent.tool', { ...a, tool_name: 'read_file', tool_preview: 'plan.md' })
  t = apply(t, 'message.complete', { text: 'The checks are in progress.' })
  assert.deepEqual(
    t.helpers?.map((h) => h.status),
    ['running', 'queued'],
  )
  assert.equal(t.helpers?.[0].steps[0].text, 'plan.md')
  assert.equal(t.running, false)
  t = apply(t, 'subagent.complete', { ...a, status: 'completed', summary: 'Two samples.' })
  t = apply(t, 'subagent.start', a)
  assert.equal(t.helpers?.[0].status, 'completed')
  assert.equal(t.helpers?.[0].summary, 'Two samples.')
  t = apply(t, 'message.start')
  assert.deepEqual(
    t.helpers?.map((h) => h.id),
    ['two'],
  )
  assert.equal(t.draft, 'My notes')
})

test('a question can use the public context of its own pending clarify tool only', () => {
  const call = {name:'clarify', tool_id:'one', args:{
    context:'We need a finish for the studio shelves.', questions:[{question:'Which finish?'}], hidden:'private',
  }}
  const started = eventIn(emptyThread('jasper'), event('tool.start', call, 1))
  const ask = (t:Thread) => eventIn(t, event('clarify.request', {prompt_id:'p', question:'Which finish?'}, 3)).prompts[0]
  assert.equal(ask(started).toolExplanation, call.args.context)
  assert.equal(ask(started).minimized, false)
  const parallel = eventIn(started, event('tool.start', {...call, tool_id:'two'}, 2))
  assert.equal(ask(parallel).minimized, true)
  assert.equal(ask(eventIn(started,event('tool.complete', call, 2))).minimized, true)
  const unrelated = eventIn(emptyThread('jasper'), event('tool.start',{...call,args:{...call.args,questions:[{question:'Where?'}]}},1))
  assert.equal(ask(unrelated).minimized, true)
})

test('session info arms first-chat reviews and ignores older or unrelated revision stamps', () => {
  let t = eventIn(fresh(), event('session.info', {revision: 0, running:true}, 1))
  assert.equal(t.revision, 0)
  t = eventIn(t, event('session.info', {revision: 2, running:false, yolo:false, reasoning_effort:'low'}, 2))
  assert.equal(t.revision, 2)
  assert.equal(t.fullAccess, false)
  assert.equal(t.reasoning, 'low')
  t = eventIn(t, event('session.info', {revision: 1}, 3))
  t = eventIn(t, event('session.info', {revision: '4'}, 4))
  t = eventIn(t, event('session.info', {revision: 9}, 2))
  t = eventIn(t, event('todo.updated', {revision: 10, todos: []}, 5))
  assert.equal(t.revision, 2)
  assert.equal(eventIn(t, event('session.info', {revision: 1}, 1, 1, 'two')).revision, 1)
})

test('canCancelQueuedMessage allows only live queued non-steering non-active admissions', () => {
  const row = (admission_id: string, sequence: number, status: 'queued' | 'started', text: string, steering = false) => ({
    admission_id,
    ref: { profile_id: 'jasper', session_id: 'jasper-main' },
    sequence,
    status,
    outcome: null,
    authority_epoch: 1,
    execution_generation: null,
    input_id: 'hq-' + admission_id,
    text,
    steering,
  })
  const base: Thread = {
    ...emptyThread('jasper'),
    sid: 'jasper-main',
    turn: { id: 'active', since: 1 },
    queued: [
      row('q1', 1, 'queued', 'Follow up'),
      row('q2', 2, 'queued', 'Steering', true),
      row('q3', 3, 'started', 'Started'),
      row('active', 4, 'queued', 'Active'),
    ],
  }
  assert.equal(canCancelQueuedMessage(base, 'q1', false), true)
  assert.equal(canCancelQueuedMessage(base, 'q1', true), false)
  assert.equal(canCancelQueuedMessage({ ...base, readonly: 'Read-only chat' }, 'q1', false), false)
  assert.equal(canCancelQueuedMessage({ ...base, cachedAt: 10 }, 'q1', false), false)
  assert.equal(canCancelQueuedMessage(base, 'q2', false), false)
  assert.equal(canCancelQueuedMessage(base, 'q3', false), false)
  assert.equal(canCancelQueuedMessage(base, 'active', false), false)
  assert.equal(canCancelQueuedMessage(base, 'missing', false), false)
})

test('a delayed tool receipt cannot restart a finished reply', () => {
  const call = { tool_id:'k', name:'terminal' }
  let t = eventIn(fresh(),event('tool.start',call))
  t = eventIn(t,event('message.complete',{text:'Answered'},2))
  t = eventIn(t,event('tool.complete',{...call,result_text:'done'},3))
  assert.equal(t.running,false)
  assert.equal(t.activity,undefined)
  assert.equal(t.rows.find(m => m.role === 'tool')?.result,'done')
  assert.equal(t.rows.at(-1)?.text,'Answered')
})

test('compact exit codes survive reload without restoring private command output', () => {
  const saved = {role:'tool', name:'terminal', tool_call_id:'cmd', compact_exit_code:7, is_error:true}
  const [step] = toMessages([saved])
  assert.equal(step.exit?.code,7)
  assert.equal(step.toolFailed,true)
  assert.equal(step.outcomeUnavailable,undefined)
  assert.equal(toMessages([{...saved,display_content:''}])[0]?.exit,undefined)
})
