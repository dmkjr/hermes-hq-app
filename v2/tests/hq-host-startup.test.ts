import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { LoginItemSettings, LoginItemSettingsOptions, Settings } from 'electron'
import { HQStartup, loginFlag, loginItem } from '../electron/hqHost/startup'
import { windowsAppId } from '../electron/windowsDesktop'
import { preferenceResults } from '../src/settingsSearch'
import { allowsRead } from '../src/shared/readOnly'
import type { HostInfo } from '../src/shared/types'

const id = 'otto'
const yes = () => true
const never = () => assert.fail('No permission prompt expected')

function fixture(t: TestContext, platform: NodeJS.Platform = 'darwin') {
  const root = mkdtempSync(join(tmpdir(), 'hq-login-'))
  mkdirSync(join(root, 'hq-host'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const exec = platform === 'win32' ? 'C:\\Apps\\HQ Bot.exe' : '/opt/HQ "Bot" $5/100%/hq-bot'
  const flags = {
    account: id as string | undefined, running: true, readOnly: false, quitting: false,
    atLogin: false, on: false, blocked: false, fail: false, ignore: false,
  }
  const reads: (LoginItemSettingsOptions | undefined)[] = []
  const writes: Settings[] = []
  const app = {
    getLoginItemSettings(options?: LoginItemSettingsOptions): LoginItemSettings {
      reads.push(options)
      if (flags.fail) throw Error('private error')
      return {
        status: flags.blocked ? 'requires-approval' : flags.on ? 'enabled' : 'not-registered',
        wasOpenedAtLogin: flags.atLogin,
        openAtLogin: flags.on,
        // A different, enabled entry for the same executable must not count.
        executableWillLaunchAtLogin: true,
        launchItems: [
          { name: windowsAppId, path: exec, args: [loginFlag], scope: 'user', enabled: !flags.blocked },
          { name: windowsAppId, path: exec, args: [], scope: 'machine', enabled: true },
        ],
      }
    },
    setLoginItemSettings(settings: Settings) {
      writes.push(settings)
      if (flags.fail) throw Error('private error')
      if (!flags.ignore) flags.on = !!settings.openAtLogin
      if (!flags.on) flags.blocked = false
    },
  }
  const options = { packaged: true, store: false, app, platform, exec, config: root }
  const host = {
    root, packaged: true, account: () => flags.account, running: () => flags.running,
    readOnly: () => flags.readOnly, quitting: () => flags.quitting,
  }
  const start = () => new HQStartup(host, loginItem(options))
  return { host, options, flags, reads, writes, start, startup: start() }
}

test('only a confirmed opt-in starts HQ without a window, and the next ordinary launch opens it', t => {
  const { startup, start, flags, writes, host } = fixture(t)
  assert.deepEqual(startup.status(id), { running: true, background: true, login: 'off' })
  assert.equal(startup.entry([]), 'open')
  assert.equal(startup.change(id, true, () => false).login, 'off')
  assert.deepEqual(writes, [])
  assert.deepEqual(readdirSync(join(host.root, 'hq-host')), [])
  assert.equal(startup.change(id, true, yes).login, 'on')
  assert.deepEqual(writes, [{ openAtLogin: true }])
  flags.atLogin = true
  assert.equal(start().entry([]), 'background')
  flags.atLogin = false
  assert.equal(start().entry([]), 'open')
  flags.quitting = true
  assert.equal(startup.background(), false)
  assert.throws(() => startup.change(id, true, never))
  assert.deepEqual(writes, [{ openAtLogin: true }], 'Quit never registers again or forgets the login choice')
  flags.quitting = false
  flags.running = false
  assert.equal(startup.background(), false)
  assert.equal(startup.status(id).running, false)
})

test('read-only permits revocation only and an old login launch cannot re-enable startup', t => {
  const { startup, flags, writes } = fixture(t)
  assert.equal(allowsRead('hqHost', { action: 'startup' }), true)
  assert.equal(allowsRead('hqHost', { action: 'startAtLogin', on: false }), true)
  for (const on of [true, 0, 'false', null, undefined]) {
    assert.equal(allowsRead('hqHost', { action: 'startAtLogin', on }), false)
    if (on !== true) assert.throws(() => startup.change(id, on as never, never))
  }
  assert.throws(() => startup.change('ivy', true, never))
  assert.throws(() => startup.change(id, true, () => (flags.readOnly = true)))
  assert.throws(() => startup.change(id, true, never))
  assert.deepEqual(writes, [])
  flags.readOnly = false
  startup.change(id, true, yes)
  flags.atLogin = flags.readOnly = true
  assert.equal(startup.change(id, false, never).login, 'off')
  assert.equal(startup.entry([]), 'skip')
  assert.equal(startup.background(), true)
  assert.deepEqual(writes, [{ openAtLogin: true }, { openAtLogin: false }])
})

test('an unrelated Mac login item still opens a regular gateway window', t => {
  const { startup, flags, writes } = fixture(t)
  flags.account = undefined
  flags.atLogin = flags.on = true
  assert.equal(startup.entry([]), 'open')
  assert.equal(startup.background(), false)
  assert.deepEqual(writes, [])
})

test('removal, a disabled offer and a replacement account cannot inherit an old login item', t => {
  const { startup, flags, writes } = fixture(t)
  startup.change(id, true, yes)
  flags.atLogin = true
  flags.account = undefined
  assert.equal(startup.entry([]), 'skip')
  assert.equal(startup.background(), false)
  assert.throws(() => startup.change(id, true, never))
  flags.account = 'ivy'
  assert.equal(startup.entry([]), 'skip')
  assert.equal(startup.status('ivy').login, 'off')
  startup.remove('ivy')
  assert.equal(writes.length, 1)
  startup.remove(id)
  assert.equal(flags.on, false)
})

for (const platform of ['darwin', 'win32'] as const) {
  test(platform + ' checks the OS, reports blocked startup and never silently re-registers', t => {
    const { startup, flags, reads, writes, options } = fixture(t, platform)
    const args = platform === 'win32' ? [loginFlag] : []
    flags.atLogin = true
    flags.blocked = true
    assert.equal(startup.change(id, true, yes).login, 'blocked')
    assert.equal(startup.entry(args), 'skip')
    flags.blocked = false
    assert.equal(startup.entry(args), 'background')
    if (platform === 'win32') {
      assert.equal(startup.entry([]), 'open')
      const command = { path: options.exec, args }
      assert.deepEqual(writes, [{ ...command, openAtLogin: true }])
      for (const read of reads) assert.deepEqual(read, command)
    }
    flags.on = false
    assert.equal(startup.status(id).login, 'off')
    assert.equal(startup.entry(args), 'skip')
    assert.equal(writes.length, 1)
  })
}

test('startup failures stay private, and revocation works even if the OS ignores it', t => {
  const { startup, flags } = fixture(t)
  flags.ignore = true
  assert.throws(() => startup.change(id, true, yes), /couldn’t change startup/)
  flags.ignore = false
  startup.change(id, true, yes)
  flags.fail = true
  assert.equal(startup.status(id).login, 'unknown')
  assert.throws(() => startup.change(id, false, never), /couldn’t change startup/)
  flags.atLogin = true
  flags.fail = false
  assert.equal(startup.entry([]), 'skip')
  startup.change(id, true, yes)
  flags.ignore = true
  assert.throws(() => startup.change(id, false, never), /couldn’t change startup/)
  assert.equal(startup.entry([]), 'skip')
})

test('Linux registers only the packaged executable, respects a disabled entry and removes its file', t => {
  const { startup, host, writes, reads } = fixture(t, 'linux')
  const file = join(host.root, 'autostart', 'com.hqbot.linux.bots.desktop')
  assert.equal(startup.entry([]), 'open')
  assert.equal(startup.entry([loginFlag]), 'skip')
  assert.ok(!existsSync(file))
  assert.equal(startup.change(id, true, yes).login, 'on')
  assert.equal(readFileSync(file, 'utf8').split('\n').find(s => s.startsWith('Exec=')),
    'Exec="/opt/HQ \\\\"Bot\\\\" \\\\$5/100%%/hq-bot" ' + loginFlag)
  assert.equal(startup.entry([loginFlag]), 'background')
  appendFileSync(file, 'Hidden=true\n')
  assert.equal(startup.status(id).login, 'blocked')
  assert.equal(startup.entry([loginFlag]), 'skip')
  startup.change(id, false, never)
  assert.ok(!existsSync(file))
  assert.deepEqual([...reads, ...writes], [])
})

test('development, Store and unsupported installations never read or change system startup', t => {
  const { host, options, reads, writes } = fixture(t)
  for (const change of [{ packaged: false }, { store: true }, { platform: 'freebsd' as const }]) {
    const startup = new HQStartup({ ...host, packaged: !('packaged' in change) }, loginItem({ ...options, ...change }))
    assert.equal(startup.status(id).login, 'unavailable')
    if ('packaged' in change) assert.equal(startup.background(), false)
    assert.throws(() => startup.change(id, true, never))
    startup.remove(id)
  }
  assert.deepEqual([...reads, ...writes], [])
})

test('startup and sleep search results focus General only in the HQ Bots window', () => {
  const hq = { engine: 'openclaw', harness: 'hq', ownBots: true, platform: 'darwin' } as HostInfo
  const prefs = { appearance: {} } as Parameters<typeof preferenceResults>[1]
  const hits = (query: string, host = hq) =>
    preferenceResults(query, prefs, host).filter(row => row.focus === 'Start HQ at login')
  for (const query of ['start at login', 'background', 'sleep']) {
    assert.deepEqual(hits(query).map(row => row.tab), ['General'])
    assert.deepEqual(hits(query, { ...hq, ownBots: false }), [])
    assert.deepEqual(hits(query, { ...hq, harness: undefined }), [])
    assert.deepEqual(hits(query, { ...hq, harness: undefined, engine: undefined }), [])
  }
})
