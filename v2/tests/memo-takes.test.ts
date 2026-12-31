import { here } from './support/platform'
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoTakes } from '../electron/memoTakes'
import { gatewayPending } from '../electron/gatewayPending'
import { SealedFile } from '../electron/continuity'
import { memoRecovery, memoScope } from '../src/memoRecovery'
import { lostWords, removalWords, signOutWords } from '../src/shared/gatewayRemoval'
import { wav } from '../src/shared/voiceMemo'
import type { MemoClip } from '../src/voice'

let unlocked = true
const cipher = {
  isEncryptionAvailable: () => unlocked,
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (b: Buffer) => Buffer.from(b).reverse().toString(),
}
const clip = (level = 0.25): MemoClip => ({
  data: wav(new Float32Array(16000).fill(level)),
  wave: [10, 40],
  seconds: 1,
  liveText: 'Bring the blue one',
  onDevice: true,
})
const bytes = (take?: MemoClip | null) => take && Buffer.from(take.data).toString('base64')
function setup(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'hq-takes-'))
  t.after(() => {
    unlocked = true
    rmSync(root, { recursive: true, force: true })
  })
  let owner = 'one'
  return {
    root,
    folder: join(root, 'memo-takes'),
    open: () => new MemoTakes(root, cipher, () => owner),
    account: (next: string) => {
      owner = next
    },
  }
}

test('an unsent recording is encrypted, reopens after a quit, and leaves nothing behind once it is gone', (t) => {
  const { root, folder, open } = setup(t)
  const first = clip()
  open().perform({
    action: 'save',
    key: 'otto::',
    profile: 'otto',
    sid: 'main',
    clip: first,
    transcript: 'The blue one',
    rate: 1.5,
  })
  const [name] = readdirSync(folder)
  assert.ok(!readFileSync(join(folder, name)).includes('RIFF'))
  const later = open()
  const [take] = later.list()
  assert.deepEqual(
    [take.key, take.sid, take.seconds, take.transcript, take.rate],
    ['otto::', 'main', 1, 'The blue one', 1.5],
  )
  assert.ok(!('secret' in take) && !('owner' in take))
  const saved = later.open({ key: 'otto::', profile: 'otto' })!
  assert.equal(bytes(saved), bytes(first))
  assert.deepEqual([saved.liveText, saved.onDevice, saved.wave], ['Bring the blue one', true, [10, 40]])
  // Later edits keep the audio. A new recording replaces it.
  later.perform({ action: 'save', key: 'otto::', profile: 'otto', transcript: '' })
  assert.equal(later.list()[0].transcript, '')
  assert.deepEqual(readdirSync(folder), [name])
  later.perform({ action: 'save', key: 'otto::', profile: 'otto', clip: clip(0.5) })
  assert.equal(readdirSync(folder).length, 1)
  assert.notEqual(bytes(later.open({ key: 'otto::', profile: 'otto' })), bytes(first))
  assert.deepEqual(later.perform({ action: 'remove', key: 'otto::', profile: 'otto' }), [])
  assert.deepEqual(readdirSync(folder), [])
  assert.ok(!existsSync(join(root, 'memo-takes.bin')))
  assert.equal(later.open({ key: 'otto::', profile: 'otto' }), null)
})

test('a recording for a linked chat whose owner is known is kept, and any other key is refused', (t) => {
  const takes = setup(t).open()
  const key = 'hq.ownerDraft:["studio","bot","ivy","side"]'
  assert.deepEqual(takes.perform({ action: 'save', key, clip: clip() }).map((take) => take.key), [key])
  assert.throws(() => takes.perform({ action: 'save', key: 'hq.other:x', clip: clip() }), /valid chat/)
})

test('recordings follow their account, chat and Bot', (t) => {
  const { folder, open, account } = setup(t)
  const takes = open()
  takes.perform({ action: 'save', key: 'otto::draft-new', profile: 'otto', clip: clip() })
  takes.perform({ action: 'save', key: 'wren::', profile: 'wren', clip: clip() })
  takes.perform({ action: 'save', key: 'hq.linkedDraft:["studio","ivy"]', clip: clip() })
  takes.perform({ action: 'move', profile: 'otto', key: 'otto::draft-new', to: 'otto::fresh' })
  assert.deepEqual(
    takes.list().map((take) => take.key),
    ['otto::fresh', 'wren::', 'hq.linkedDraft:["studio","ivy"]'],
  )
  account('two')
  assert.deepEqual(takes.list(), [])
  assert.equal(takes.open({ key: 'wren::', profile: 'wren' }), null)
  account('one')
  takes.forget('wren')
  assert.equal(takes.list().length, 2)
  // Audio whose list entry was never written is cleaned up.
  writeFileSync(join(folder, 'stray'), 'x')
  takes.list()
  assert.equal(readdirSync(folder).length, 2)
})

test('untrusted input is refused, and a locked or damaged recording is an error, not an empty one', (t) => {
  const { folder, open } = setup(t)
  const takes = open()
  const save = (q: object) =>
    takes.perform({ action: 'save', key: 'otto::', profile: 'otto', clip: clip(), ...q } as never)
  assert.throws(() => save({ key: 'wren::' }))
  assert.throws(() => save({ profile: undefined }))
  assert.throws(() => save({ clip: { ...clip(), data: new ArrayBuffer(90) } }))
  assert.throws(() => save({ clip: { ...clip(), wave: ['x'] } }))
  assert.throws(() => save({ clip: undefined }))
  assert.throws(() => takes.perform({ action: 'other' } as never))
  save({})
  unlocked = false
  assert.throws(() => takes.open({ key: 'otto::', profile: 'otto' }))
  assert.throws(() => save({}))
  unlocked = true
  assert.equal(readdirSync(folder).length, 1)
  writeFileSync(join(folder, readdirSync(folder)[0]), Buffer.alloc(64))
  assert.throws(() => takes.open({ key: 'otto::', profile: 'otto' }), /could not be opened/)
})

test('the window keeps every take in the store until it is sent or discarded', async (t) => {
  const { root, open } = setup(t)
  let store = open()
  const errors: unknown[] = []
  const bridge = {
    call: async (op: string, input: never) => (op === 'memoTakes' ? store.perform(input) : store.open(input)),
  }
  Object.assign(globalThis, { window: { hq: bridge } })
  t.after(() => Reflect.deleteProperty(globalThis, 'window'))
  const scope = (key: string, sid?: string) => memoScope('A', key, 'otto', sid)
  await memoRecovery.start((error) => errors.push(error))
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
      await memoRecovery.settled()
    }
  }
  for (let i = 0; i < 6; i++)
    memoRecovery.remember(scope('otto::s' + i, 's' + i), { clip: Promise.resolve(clip()) })
  memoRecovery.remember(scope('otto::s0', 's0'), {
    clip: Promise.resolve(clip()),
    transcript: 'Edited',
    rate: 2,
  })
  await settle()
  assert.equal(store.list().length, 6)

  // A relaunch: another account scope string, a rotated Bot Chat session, nothing in memory.
  store = open()
  await memoRecovery.start((error) => errors.push(error))
  assert.ok(memoRecovery.has(memoScope('B', 'otto::s1', 'otto', 'later')))
  assert.ok(!memoRecovery.has(scope('otto::other', 'other')))
  const again = memoRecovery.get(memoScope('B', 'otto::s0', 'otto'))!
  assert.deepEqual([again.transcript, again.rate, (await again.clip)?.seconds], ['Edited', 2, 1])

  unlocked = false
  const locked = memoRecovery.get(memoScope('B', 'otto::s2', 'otto'))!
  assert.equal(await locked.clip, undefined)
  assert.equal(locked.locked, true)
  assert.equal(errors.length, 1)
  unlocked = true
  assert.ok(memoRecovery.has(memoScope('B', 'otto::s2', 'otto')))

  // A damaged file is not a locked one. The chat is told, and a new recording takes its place.
  const folder = join(root, 'memo-takes')
  for (const name of readdirSync(folder)) writeFileSync(join(folder, name), Buffer.alloc(64))
  const broken = memoRecovery.get(memoScope('B', 'otto::s3', 'otto'))!
  assert.equal(await broken.clip, undefined)
  assert.deepEqual([broken.locked, broken.damaged, errors.length], [true, true, 1])
  assert.equal(locked.damaged, false)
  memoRecovery.remember(memoScope('B', 'otto::s3', 'otto'), { clip: Promise.resolve(clip()) })
  await settle()
  assert.equal(store.open({ key: 'otto::s3', profile: 'otto' })?.seconds, 1)

  for (let i = 0; i < 6; i++) memoRecovery.forget(memoScope('B', 'otto::s' + i, 'otto'))
  await settle()
  assert.deepEqual(store.list(), [])
  // Discarding before the save finished still wins.
  memoRecovery.remember(scope('otto::'), { clip: Promise.resolve(clip()) })
  memoRecovery.forget(scope('otto::'))
  await settle()
  assert.deepEqual(store.list(), [])
  // A new chat's recording follows it to its saved session.
  memoRecovery.remember(scope('otto::draft-new'), { clip: Promise.resolve(clip()) })
  await settle()
  memoRecovery.move('otto', 'otto::draft-new', 'otto::real')
  await settle()
  assert.ok(memoRecovery.has(scope('otto::real', 'real')) && !memoRecovery.has(scope('otto::draft-new')))
  memoRecovery.forget(scope('otto::real', 'real'))
  await settle()
  assert.deepEqual(store.list(), [])
})

test('removing a gateway names the unsent messages and recordings it deletes', (t) => {
  const { root, open } = setup(t)
  assert.deepEqual(gatewayPending(root, cipher), { unsent: 0, recordings: 0 })
  open().perform({ action: 'save', key: 'otto::', profile: 'otto', clip: clip() })
  new SealedFile(root, cipher, 'outbox').save({ owners: {}, items: [{ id: 'a' }, { id: 'b' }] })
  new SealedFile(root, cipher, 'unconfirmed').save([{ id: 'b' }, { id: 'c' }])
  new SealedFile(root, cipher, 'draft-attachments').save([
    {
      files: [
        { file: { name: 'voice-memo.wav', memo: { transcript: 'x' } } },
        { file: { name: 'plan.txt' } },
      ],
    },
  ])
  assert.deepEqual(gatewayPending(root, cipher), { unsent: 3, recordings: 2 })
  assert.equal(lostWords({ unsent: 0, recordings: 0 }), 'its drafts')
  assert.equal(lostWords({ unsent: 1, recordings: 0 }), 'its drafts and 1 unsent message')
  assert.equal(lostWords({ unsent: 2, recordings: 1 }), 'its drafts, 2 unsent messages and 1 voice recording')
  assert.match(
    removalWords({ unsent: 0, recordings: 3 }),
    /^Its drafts and 3 voice recordings here are deleted/,
  )
  assert.equal(
    signOutWords({ unsent: 2, recordings: 3 }, true),
    here('Its drafts, 2 unsent messages and 3 voice recordings on this Mac are deleted.'),
  )
  assert.match(removalWords(undefined), /^Its drafts, unsent messages and voice recordings here/)
})
