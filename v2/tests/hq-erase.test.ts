import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { ConfirmErase } from '../electron/hqHost/erase'
import { allowsRead } from '../src/shared/readOnly'
import { FakePhone, fakeMac, readCode } from './support/fake-phone'

const all = { action: 'erase', folders: true, skills: true } as const
const keep = { action: 'erase', folders: false, skills: false } as const
const yes = async () => true
const model = { provider: 'codex', model: 'writer' } as const

async function setup(t: TestContext, denyTrash = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-erase-')))
  const trash: string[] = []
  const mac = await fakeMac(root, { confirm: yes, confirmFull: yes }, undefined, undefined, {
    trash: async folder => {
      if (denyTrash) throw Error('Unavailable')
      renameSync(folder, join(root, 'trash-' + trash.length))
      trash.push(folder)
    },
  })
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const home = join(root, 'home')
  const dir = join(mac.data, 'hq-host')
  const gateway = mac.accounts.hq!
  return {
    root, home, dir, mac, trash, gateway,
    folder: (id: string) => join(home, 'HQ', 'Bots', id),
    disconnect: async () => {
      await mac.service.stop()
      mac.accounts.remove(gateway)
    },
    erase: (confirm: ConfirmErase, q: typeof all | typeof keep = all) =>
      mac.service.request(q, async () => undefined, yes, confirm),
  }
}

test('erase requires disconnect, a fresh native decision and write access even after the dialog', async t => {
  const { mac, dir, disconnect, erase, trash } = await setup(t)
  assert.equal(allowsRead('hqHost', all), false)
  assert.equal((await mac.ask({ action: 'status' })).status?.canErase, undefined)
  await assert.rejects(erase(yes), /Gateways/)
  await disconnect()
  assert.equal((await mac.ask({ action: 'status' })).status?.canErase, true)
  assert.equal((await mac.ask(all)).erased, false) // A yes for Full Access is not a yes to deleting local data.
  assert.equal((await erase(async () => false)).erased, false)
  await assert.rejects(erase(async () => {
    await assert.rejects(mac.ask({ action: 'start' }), /finish|progress/)
    mac.flags.readOnly = true
    return true
  }), /read-only/)
  await assert.rejects(erase(yes), /read-only/)
  mac.flags.readOnly = false
  await assert.rejects(erase(async () => {
    mac.accounts.addHQ()
    return true
  }), /Gateways/)
  assert.ok(existsSync(join(dir, 'host.db')))
  assert.deepEqual(trash, [])
})

test('deleting local data removes keys, chats, pairings and cached identity while keeping folders by default', async t => {
  const { mac, root, dir, folder, gateway, disconnect, erase, trash } = await setup(t)
  const pairing = (await mac.ask({ action: 'addPhone' })).phoneCode!
  const first = readCode(pairing.code)
  const line = await new FakePhone().pair(pairing.code)
  t.after(() => line.close())
  assert.equal((await mac.ask({ action: 'phones' })).phones!.phones.length, 1)
  await mac.ask({ action: 'saveNotes', profile: 'otto', revision: (await mac.ask({ action: 'notes', profile: 'otto' })).notes!.revision, text: 'Private note' })
  await disconnect()
  for (const name of ['host.db.v5', 'keys.bin', 'composio-project.bin', 'remote']) writeFileSync(join(dir, name), 'fictional')
  writeFileSync(join(folder('otto'), 'work.txt'), 'Keep')
  writeFileSync(join(root, 'my.hqbackup'), 'Keep')
  assert.equal((await erase(async counts => {
    assert.deepEqual(counts, { folders: 0, skills: 0 })
    return true
  }, keep)).erased, true)
  assert.equal(mac.accounts.hq, undefined)
  assert.equal(existsSync(dir), false)
  assert.ok(existsSync(join(root, 'my.hqbackup')) && existsSync(join(folder('otto'), 'work.txt')))
  assert.deepEqual(trash, [])
  assert.deepEqual((await mac.ask({ action: 'phones' })).phones?.phones, [])
  assert.equal((await mac.ask({ action: 'status' })).status?.bots, 0)
  const fresh = await mac.ask({ action: 'start', bot: { name: 'Pi', model } })
  assert.notEqual(fresh.gateway, gateway)
  assert.equal((await mac.ask({ action: 'status' })).status?.bots, 1)
  const next = readCode((await mac.ask({ action: 'addPhone' })).phoneCode!.code)
  assert.notEqual(next.macId, first.macId)
  assert.notEqual(next.tlsFingerprint, first.tlsFingerprint)
})

test('only confirmed, unshared default folders and actual skill folders may move to Trash', async t => {
  const { mac, home, dir, folder, disconnect, erase, trash } = await setup(t)
  const custom = join(home, 'Work')
  mkdirSync(custom)
  await mac.service.request({ action: 'chooseFolder' }, async () => custom)
  await mac.ask({ action: 'createBot', bot: { name: 'Newt', model, folder: custom } })
  await mac.ask({ action: 'createBot', bot: { name: 'Pi', model, folder: folder('wren') } })
  await mac.ask({ action: 'createSkill', name: 'plants', description: 'Count plants', instructions: 'List all plants', bots: 'all' })
  const base = join(home, 'HQ', 'Skills')
  mkdirSync(join(base, 'unrelated'))
  mkdirSync(folder('another'))
  symlinkSync(custom, join(base, 'linked'), 'junction')
  symlinkSync(custom, join(dir, 'a-link'), 'junction')
  await disconnect()
  assert.equal((await erase(async counts => {
    assert.deepEqual(counts, { folders: 1, skills: 1 })
    return true
  })).erased, true)
  assert.deepEqual(trash, [folder('otto'), join(base, 'plants')])
  for (const path of [custom, folder('wren'), folder('another'), join(base, 'unrelated'), join(base, 'linked')]) assert.ok(existsSync(path))
  assert.equal(existsSync(dir), false)
})

test('replaced folders, redirected private data and Trash errors cannot erase the originals', async t => {
  const { root, dir, home, folder, erase, disconnect, trash } = await setup(t, true)
  await disconnect()
  await assert.rejects(erase(yes), /Trash/)
  await assert.rejects(erase(async () => {
    renameSync(folder('otto'), join(root, 'original'))
    symlinkSync(home, folder('otto'), 'junction')
    return true
  }), /folder changed/)
  const original = join(root, 'original-data')
  renameSync(dir, original)
  symlinkSync(original, dir, 'junction')
  await assert.rejects(erase(yes, keep), /folder changed/)
  assert.ok(existsSync(join(original, 'host.db')))
  assert.ok(existsSync(join(root, 'original')))
  assert.deepEqual(trash, [])
})
