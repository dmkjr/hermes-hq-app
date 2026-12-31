import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Outbox } from '../electron/outbox'
import { Recovery } from '../electron/recovery'
import { queueWords, type OutboxEntry } from '../src/shared/outbox'
import { allowsRead } from '../src/shared/readOnly'
import type { FileGrant } from '../electron/files'
import type { Attachment } from '../src/shared/types'

const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (b: Buffer) => Buffer.from(b).reverse().toString(),
}
const files = {
  draftGrant: (id: string): FileGrant => {
    if (id !== 'picked') throw Error('Choose this file again.')
    return { file: { id, name: 'plan.txt', mime: 'text/plain', bytes: 4 }, fingerprint: 'one' }
  },
  recover: async (grant: FileGrant): Promise<Attachment> => ({ ...grant.file, id: 'restored' }),
}
const entry = (id: string, text = id, more: Partial<OutboxEntry> = {}): OutboxEntry => ({
  id,
  text,
  profile: 'otto',
  key: 'otto::',
  files: [],
  ...more,
})
function setup(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'hq-outbox-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const homes: Record<string, string> = { otto: '/Users/me/otto', wren: '/Users/me/wren' }
  const recovery = new Recovery(root, cipher, (profile) => homes[profile])
  const open = () =>
    new Outbox(
      root,
      cipher,
      (profile) => homes[profile],
      files,
      () => new Set(recovery.list().map((r) => r.id)),
    )
  const send = async (
    box: Outbox,
    id: string,
    deliver = async () => ({ sid: 's', status: 'started', run: 'r' }),
  ) => {
    const payload = await box.draft({ profile: 'otto', id })
    box.expect(payload)
    return recovery.track(
      payload,
      () => {
        box.handoff(payload)
        return deliver()
      },
      () => assert.fail('journal'),
    )
  }
  return { root, homes, recovery, open, send }
}

test('queued messages keep their order, stay encrypted and leave once', async (t) => {
  const { root, open, send } = setup(t)
  const box = open()
  box.perform({ action: 'add', ...entry('one', 'First note') })
  const items = box.perform({ action: 'add', ...entry('two', 'Second note', { files: ['picked'] }) })
  assert.deepEqual(
    items.map((i) => [i.id, i.text, i.files, i.paused]),
    [
      ['one', 'First note', [], false],
      ['two', 'Second note', ['plan.txt'], false],
    ],
  )
  assert(!JSON.stringify(items).includes('fingerprint'))
  assert(!readFileSync(join(root, 'outbox.bin'), 'utf8').includes('First note'))
  const twice = await box.draft({ profile: 'otto', id: 'one' })
  await send(box, 'one')
  assert.throws(() => box.expect(twice), /already sent/)
  assert.throws(() => box.handoff(twice), /already sent/)
  assert.deepEqual(
    box.list().map((i) => i.id),
    ['two'],
  )
  assert.deepEqual(
    (await box.draft({ profile: 'otto', id: 'two' })).files.map((f) => f.id),
    ['restored'],
  )
})

test('a chosen message goes ahead of its own chat only', (t) => {
  const { open } = setup(t)
  const box = open()
  for (const [id, key] of [
    ['other', 'otto::side'],
    ['one', 'otto::'],
    ['two', 'otto::'],
    ['three', 'otto::'],
  ])
    box.perform({ action: 'add', ...entry(id, id, { key }) })
  const ids = (id: string) => box.perform({ action: 'first', profile: 'otto', id }).map((i) => i.id)
  assert.deepEqual(ids('three'), ['other', 'three', 'one', 'two'])
  assert.deepEqual(ids('three'), ['other', 'three', 'one', 'two'])
  assert.deepEqual(ids('other'), ['other', 'three', 'one', 'two'])
  assert.deepEqual(
    open()
      .list()
      .map((i) => i.id),
    ['other', 'three', 'one', 'two'],
  )
  assert.throws(() => box.perform({ action: 'first', profile: 'wren', id: 'one' }), /already sent/)
  assert.throws(() => box.perform({ action: 'first', profile: 'otto', id: 'gone' }), /already sent/)
  assert.equal(allowsRead('outbox', { action: 'first', profile: 'otto', id: 'one' }), false)
})

test('a queue read back after a restart waits for the person', (t) => {
  const { open } = setup(t)
  open().perform({ action: 'add', ...entry('one') })
  const next = open()
  assert.equal(next.list()[0].paused, true)
  assert.equal(next.perform({ action: 'resume', profile: 'otto', key: 'otto::' })[0].paused, false)
  assert.equal(next.perform({ action: 'pause', profile: 'otto', key: 'otto::' })[0].paused, true)
  next.perform({ action: 'add', ...entry('two') })
  const one = next.perform({ action: 'resume', profile: 'otto', key: 'otto::', id: 'one' })
  assert.deepEqual(one.map((i) => i.paused), [false, false])
  assert.deepEqual(next.perform({ action: 'pause', profile: 'otto', key: 'otto::', id: 'two' }).map((i) => i.paused), [false, true])
})

test('a lost response leaves the message with the recovery journal, never the queue', async (t) => {
  const { open, send, recovery } = setup(t)
  const box = open()
  box.perform({ action: 'add', ...entry('one') })
  await assert.rejects(
    send(box, 'one', async () => {
      throw Error('connection closed')
    }),
  )
  assert.deepEqual(box.list(), [])
  assert.deepEqual(open().list(), [])
  assert.deepEqual(
    recovery.list().map((r) => r.id),
    ['one'],
  )
})

test('a crash between the journal and the handoff does not send the message again', async (t) => {
  const { root, homes, open, recovery } = setup(t)
  const box = open()
  box.perform({ action: 'add', ...entry('one') })
  const payload = await box.draft({ profile: 'otto', id: 'one' })
  void recovery.track(
    payload,
    () => new Promise<never>(() => {}),
    () => {},
  )
  // A new process sees both files.
  const journal = new Recovery(root, cipher, (profile) => homes[profile])
  const next = new Outbox(
    root,
    cipher,
    (profile) => homes[profile],
    files,
    () => new Set(journal.list().map((r) => r.id)),
  )
  assert.deepEqual(next.list(), [])
  await assert.rejects(next.draft({ profile: 'otto', id: 'one' }), /already sent/)
  next.perform({ action: 'list', profiles: ['otto'] })
  journal.dismiss('one', 'otto')
  assert.deepEqual(next.list(), [])
})

test('the queue belongs to its Bot and survives a cold offline start', (t) => {
  const { homes, open } = setup(t)
  const box = open()
  box.perform({ action: 'list', profiles: ['otto', 'wren', 'nobody'] })
  delete homes.otto
  const cold = open()
  assert.equal(cold.perform({ action: 'add', ...entry('one') }).length, 1)
  assert.throws(
    () => cold.perform({ action: 'add', ...entry('two', 'x', { profile: 'nobody', key: 'nobody::' }) }),
    /Reconnect before/,
  )
  homes.otto = '/Users/me/replaced'
  assert.deepEqual(cold.list(), [])
  homes.otto = '/Users/me/otto'
  assert.equal(cold.list().length, 1)
  cold.forget('otto')
  assert.deepEqual(cold.list(), [])
})

test('messages can be edited, cancelled and follow a new chat to its session', async (t) => {
  const { open } = setup(t)
  const box = open()
  box.perform({
    action: 'add',
    ...entry('one', 'Draft words', { key: 'otto::draft-', fresh: true, draftTitle: 'Plan' }),
  })
  assert.throws(
    () => box.perform({ action: 'edit', profile: 'otto', id: 'one', text: ' ' }),
    /Enter a message/,
  )
  assert.throws(() => box.perform({ action: 'edit', profile: 'wren', id: 'one', text: 'No' }), /already sent/)
  box.perform({ action: 'edit', profile: 'otto', id: 'one', text: 'New words' })
  const [item] = box.perform({ action: 'move', profile: 'otto', key: 'otto::draft-', to: 'otto::s9' })
  assert.deepEqual([item.key, item.requested, item.text], ['otto::s9', 's9', 'New words'])
  const payload = await box.draft({ profile: 'otto', id: 'one' })
  assert.deepEqual([payload.fresh, payload.draftTitle, payload.outbox], [undefined, undefined, true])
  assert.deepEqual(box.perform({ action: 'remove', profile: 'otto', id: 'one' }), [])
})

test('renderer input is checked before anything is stored', (t) => {
  const { root, open } = setup(t)
  const box = open()
  const add = (more: Partial<OutboxEntry>) => () =>
    box.perform({ action: 'add', ...entry('one', 'Hello', more) })
  assert.throws(add({ key: 'wren::' }), /valid chat/)
  assert.throws(add({ profile: 'room:a', key: 'room:a::' }), /valid chat/)
  assert.throws(add({ files: ['/Users/me/secret.txt'] }), /again/)
  assert.throws(add({ text: ' ' }), /Enter a message/)
  assert.throws(add({ text: 'x'.repeat(256 * 1024 + 1) }), /too long/)
  assert(!existsSync(join(root, 'outbox.bin')))
})

test('a read-only gateway can review and cancel, never add or resume', () => {
  assert.deepEqual(
    ['list', 'remove', 'pause', 'add', 'edit', 'resume', 'move'].map((action) =>
      allowsRead('outbox', { action }),
    ),
    [true, true, true, false, false, false, false],
  )
})

test('the heading matches the iPhone queue card', () => {
  assert.deepEqual(
    [
      queueWords(1, false),
      queueWords(3, false),
      queueWords(1, true),
      queueWords(2, true),
      queueWords(1, false, true),
      queueWords(2, false, true),
      queueWords(1, true, true),
    ].map((w) => w.text.replace('%@', String(w.count))),
    [
      'Queued',
      '3 Queued',
      'Queue Paused',
      'Queue Paused · 2 Messages',
      'Queued · Sends After This Reply',
      '2 Queued · Send After This Reply',
      'Queue Paused',
    ],
  )
})

test('a queued reply keeps the message it answers through a relaunch and an edit', async (t) => {
  const { open } = setup(t)
  const replyTo = { author: 'assistant' as const, excerpt: 'Two samples fit.', row_id: 42 }
  const box = open()
  box.perform({ action: 'add', ...entry('one', 'Order both', { replyTo }) })
  box.perform({ action: 'add', ...entry('two', 'Plain', { replyTo: { ...replyTo, row_id: 0 } }) })
  box.perform({ action: 'edit', profile: 'otto', id: 'one', text: 'Order one' })
  const later = open()
  const draft = await later.draft({ profile: 'otto', id: 'one' })
  assert.deepEqual([draft.text, draft.replyTo], ['Order one', replyTo])
  assert.equal((await later.draft({ profile: 'otto', id: 'two' })).replyTo, undefined)
})
