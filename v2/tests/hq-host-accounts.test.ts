import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { GatewayAccounts, hqAddress } from '../electron/accounts'
import { hqOperations, openClawOperations } from '../electron/openClawAccount'
import { createOpenClawCredentials, isOpenClawCredentials, openClawAddress } from '../electron/openClawTransport'
import { allowsRead } from '../src/shared/readOnly'
import { assertPrivate } from './support/platform'

const hermes = {
  base: 'https://studio.example.com/team',
  userId: 'fictional-login',
  accessToken: 'fictional-access',
  refreshToken: 'fictional-refresh',
  obtainedAt: 1000,
  expiresAt: 3000,
}
const base = openClawAddress('https://claw.example.com')
const device = () => ({ privateKey: createOpenClawCredentials().privateKey, deviceToken: randomUUID() })

function vault(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'hq-own-accounts-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const records = new Map<string, string>()
  let available = true
  const cipher = {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => 'keychain',
    encryptString(plain: string) {
      const key = randomUUID()
      records.set(key, plain)
      return Buffer.from(key)
    },
    decryptString: (bytes: Buffer) => records.get(bytes.toString()) ?? assert.fail('Unknown test record'),
  }
  return {
    file: join(root, 'gateways.bin'),
    open: () => new GatewayAccounts(root, cipher),
    saved: () => JSON.parse([...records.values()].filter((v) => v.startsWith('{')).at(-1)!),
    lock: () => void (available = false),
  }
}

test('HQ keeps one record for its own Bots beside every other gateway', (t) => {
  const { open, file, saved } = vault(t)
  const app = open()
  const remote = app.add(hermes, 'Studio')
  const claw = app.addOpenClaw(base, device(), 'Claw')
  assert.equal(app.hq, undefined)
  const id = app.addHQ()
  assertPrivate(file)
  assert.equal(app.hq, id)
  assert.equal(app.addHQ('Another'), id)

  const restored = open()
  assert.deepEqual(restored.list(), {
    active: id,
    gateways: [
      { id, name: 'HQ', base: hqAddress, engine: 'openclaw', harness: 'hq' },
      { id: claw, name: 'Claw', base, engine: 'openclaw' },
      { id: remote, name: 'Studio', base: hermes.base },
    ],
  })
  assert.deepEqual(restored.identity(id), { user: 'This Mac', provider: 'HQ' })
  assert.deepEqual([id, claw, remote, '', 'nobody'].map((other) => restored.isHQ(other)), [true, false, false, false, false])
  assert.equal(restored.isOpenClaw(id), true)
  assert.equal(restored.nativeAccount(id), undefined)
  assert.throws(() => restored.session(id), /requires a Hermes gateway/)
  assert.equal(saved().accounts.length, 3)
})

test('An older HQ accepts the record as an ordinary device, so it keeps every gateway', (t) => {
  const { open, saved } = vault(t)
  const app = open()
  app.addHQ('This Mac')
  const [{ id, credentials }] = saved().accounts
  // What every earlier build checks before it opens the list.
  assert.match(id, /^[0-9a-f-]{36}$/)
  assert.equal(openClawAddress(credentials.base), credentials.base)
  assert.ok(isOpenClawCredentials(credentials.device))
  assert.ok(credentials.device.deviceToken)
  assert.equal(credentials.harness, 'hq')
})

test('Choosing HQ again selects its record, and its address never becomes another device', (t) => {
  const { open } = vault(t)
  const app = open()
  const id = app.addHQ()
  const before = app.directoryGrant(id)
  app.select('')
  assert.equal(app.addHQ(), id)
  assert.equal(app.list().active, id)
  assert.equal(app.directoryGrant(id), before)
  assert.throws(() => app.addOpenClaw(hqAddress, device(), 'Other', id), /Choose an OpenClaw gateway/)
  assert.throws(() => app.access(id), /Cloudflare/)
  app.rename(id, 'Desk')
  assert.equal(app.isHQ(id), true)
  assert.equal(open().name(id), 'Desk')
})

test('Rotation keeps the marker, and removal lets HQ be added again', (t) => {
  const { open } = vault(t)
  const app = open()
  const id = app.addHQ()
  const old = app.openClaw(id)
  app.rotateOpenClaw(id, old, { ...old.device, deviceToken: 'rotated' })
  assert.equal(app.isHQ(id), true)
  app.remove(id)
  assert.equal(app.hq, undefined)
  assert.notEqual(app.addHQ(), id)
})

test('Without secure storage nothing is saved', (t) => {
  const { open, lock, file } = vault(t)
  const app = open()
  lock()
  assert.throws(() => app.addHQ(), /securely/)
  assert.equal(existsSync(file), false)
  assert.equal(app.hq, undefined)
})

test('An HQ window reaches its own list of actions and nothing that needs a gateway', () => {
  for (const key of ['hqHost', 'send', 'answer', 'history', 'sessions', 'clawSession', 'clawJob', 'gatewayUse'] as const)
    assert.ok(hqOperations.has(key), key)
  for (const key of ['clawUpdates', 'clawAsk', 'clawFrame', 'create', 'configure', 'terminal'] as const)
    assert.equal(hqOperations.has(key as never), false, key)
  // Files on this computer are only opened for HQ's own Bots.
  assert.ok(hqOperations.has('hqFile') && !openClawOperations.has('hqFile'))
  // A schedule can wait in a chat no window opened. Only HQ's own Bots can list those.
  assert.ok(hqOperations.has('waitingChats') && !openClawOperations.has('waitingChats'))
  // Any window can turn HQ's own Bots on.
  assert.ok(openClawOperations.has('hqHost'))
})

test('Only looking at Bots, models and status is a read', () => {
  for (const action of ['status', 'models', 'bot', 'notes', 'about', 'skills', 'skill', 'findSkills']) assert.equal(allowsRead('hqHost', { action }), true, action)
  for (const action of ['connect', 'disconnect', 'start', 'createBot', 'saveBot', 'deleteBot', 'chooseFolder', 'saveNotes', 'saveAbout', 'createSkill', 'saveSkill', 'skillBots', 'deleteSkill', 'chooseSkills', 'addSkills', 'showSkill', '', undefined])
    assert.equal(allowsRead('hqHost', { action }), false, String(action))
})
