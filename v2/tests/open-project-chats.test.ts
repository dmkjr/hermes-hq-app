import assert from 'node:assert/strict'
import test from 'node:test'
import { openProjectChats } from '../src/shared/openProjectChats'
import type { Thread } from '../src/shared/types'

const thread = (sid: string | undefined, extra: Partial<Thread> = {}) =>
  ({ profile: 'jasper', sid, title: '', rows: [], prompts: [], files: [], running: false, ...extra }) as unknown as Thread
const said = (time: number) => [{ role: 'user', text: 'Draw the labels', time }] as unknown as Thread['rows']
const ids = (
  threads: Record<string, Thread>,
  options: Partial<Parameters<typeof openProjectChats>[1]> = {},
) =>
  (openProjectChats(threads, {
    profiles: ['jasper'],
    listed: () => [],
    readAt: () => 2_000_000_000_000,
    active: (_, t) => t.running,
    marks: () => ({}),
    ...options,
  }).get('jasper') ?? []).map((row) => row.session_id)

test('a new chat is listed while it works and until the gateway has been asked again', () => {
  const working = { a: thread('new', { running: true, projectId: 'p1', cwd: '/Studio/labels', rows: said(1_999_999_999_000) }) }
  assert.deepEqual(ids(working), ['new'])
  const row = openProjectChats(working, {
    profiles: ['jasper'], listed: () => undefined, readAt: () => undefined, active: () => true, marks: () => ({}),
  }).get('jasper')![0]
  assert.deepEqual([row.title, row.project_id, row.cwd, row.running], ['New chat', 'p1', '/Studio/labels', true])
  const finished = { a: thread('new', { rows: said(2_000_000_001_000) }) }
  assert.deepEqual(ids(finished), ['new'], 'the last list was read before this reply')
  assert.deepEqual(ids(finished, { readAt: () => 2_000_000_002_000 }), [], 'a chat the gateway leaves out is gone')
  assert.deepEqual(ids(finished, { readAt: () => undefined }), ['new'], 'nothing has been read yet')
})

test('listed, continued, archived, side and other Bots’ chats are not added again', () => {
  const on = { running: true }
  assert.deepEqual(ids({ a: thread('old', on) }, { listed: () => [{ id: 'old' }] }), [])
  assert.deepEqual(ids({ a: thread('old', on) }, { listed: () => [{ id: 'next', _lineage_root_id: 'old' }] }), [])
  assert.deepEqual(ids({ a: thread('old', on) }, { listed: () => [{ id: 'next', _lineage_ids: ['old'] }] }), [])
  assert.deepEqual(ids({ a: thread('one', on), b: thread('one', on) }), ['one'])
  assert.deepEqual(ids({
    a: thread(undefined, on),
    b: thread('b', { ...on, archived: true }),
    c: thread('c', { ...on, branch: { parent: 'a', row: 1, ref: 'r', id: 'c', title: 'Aside' } }),
    d: thread('d', { ...on, readonly: 'Another app has this chat' }),
    e: thread('e', { ...on, error: 'No connection' }),
    f: thread('f', { ...on, profile: 'mika' }),
  }), [])
})
