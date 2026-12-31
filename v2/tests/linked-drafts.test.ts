import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { hasLinkedDrafts, keepLinkedDrafts, readLinkedDraft, saveLinkedDraft } from '../src/linkedDrafts'

const disk = new Map<string, string>()
let full = false
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw Error('full')
      disk.set(key, value)
    },
    removeItem: (key: string) => disk.delete(key),
  },
})
beforeEach(() => {
  keepLinkedDrafts([])
  disk.clear()
  full = false
  for (const id of ['a', 'b']) saveLinkedDraft(id, { text: '' }, '')
})

test('Words for a linked Bot are on disk until they are cleared', () => {
  saveLinkedDraft('a', { text: 'Ask about the ferns' }, 'studio')
  saveLinkedDraft('b', { text: 'Second', unconfirmed: true }, 'studio')
  assert.match(disk.get('hq.linkedDrafts.v1')!, /Ask about the ferns/)
  assert.deepEqual(readLinkedDraft('a'), { text: 'Ask about the ferns' })
  assert.deepEqual(readLinkedDraft('b'), { text: 'Second', unconfirmed: true })
  saveLinkedDraft('a', { text: '' }, 'studio')
  saveLinkedDraft('b', { text: '' }, 'studio')
  assert.deepEqual(readLinkedDraft('a'), { text: '' })
  assert.equal(hasLinkedDrafts(), false)
})
test('Removing a gateway removes the drafts for its Bots, and no others', () => {
  saveLinkedDraft('a', { text: 'Studio' }, 'studio')
  saveLinkedDraft('b', { text: 'This Mac' }, '')
  keepLinkedDrafts(['studio'])
  assert.equal(readLinkedDraft('a').text, 'Studio')
  keepLinkedDrafts(['garden'])
  assert.equal(readLinkedDraft('a').text, '')
  assert.equal(readLinkedDraft('b').text, 'This Mac')
})
test('Full storage keeps the words in the window, and damaged storage reads as empty', () => {
  full = true
  saveLinkedDraft('a', { text: 'Not on disk' }, '')
  assert.equal(readLinkedDraft('a').text, 'Not on disk')
  full = false
  saveLinkedDraft('a', { text: '' }, '')
  disk.set('hq.linkedDrafts.v1', '{"a":1}')
  assert.equal(readLinkedDraft('a').text, '')
  disk.set('hq.linkedDrafts.v1', '[["a",{"text":7}],["b",{"text":"Fine","source":""}]]')
  assert.equal(readLinkedDraft('b').text, 'Fine')
})
test('Only the newest hundred drafts stay', () => {
  for (let i = 0; i < 105; i++) saveLinkedDraft('k' + i, { text: 'words ' + i }, '')
  assert.equal(readLinkedDraft('k4').text, '')
  assert.equal(readLinkedDraft('k5').text, 'words 5')
})

test('messages that were not sent are kept with their chat', () => {
  const unsent = [{ id: 'one', text: 'Use blue', time: 1, files: ['plan.png'] }]
  saveLinkedDraft('u', { text: '', unsent }, 'studio')
  assert.deepEqual(readLinkedDraft('u'), { text: '', unsent })
  saveLinkedDraft('u', { text: '' }, 'studio')
  assert.deepEqual(readLinkedDraft('u'), { text: '' })
})
