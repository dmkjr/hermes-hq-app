import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { offersOwnBots } from '../electron/ownBots'
import { gatewayResults } from '../src/settingsSearch'
import { canOpenPreference } from '../src/shared/availability'
import catalog from '../src/shared/chinese.json'
import { uiText } from '../src/shared/localization'
import { allowsRead } from '../src/shared/readOnly'
import type { HostInfo } from '../src/shared/types'

const none = () => false

test('an installed app offers its own Bots only when it was built to, or already has some', () => {
  assert.equal(offersOwnBots({ packaged: true, built: false, saved: none }), false)
  assert.equal(offersOwnBots({ packaged: true, built: true, saved: none }), true)
  assert.equal(offersOwnBots({ packaged: true, built: false, saved: () => true }), true)
  // Nothing set on a person's computer turns it on, and saved gateways that are locked don't either.
  assert.equal(offersOwnBots({ packaged: true, built: false, setting: '1', saved: none }), false)
  assert.equal(offersOwnBots({ packaged: true, built: false, saved: () => { throw Error('locked') } }), false)
  assert.equal(offersOwnBots({ packaged: true, built: true, setting: '0', saved: none }), true)
})
test('HQ run from its source offers its own Bots unless told not to', () => {
  assert.equal(offersOwnBots({ packaged: false, built: false, saved: none }), true)
  assert.equal(offersOwnBots({ packaged: false, built: false, setting: '0', saved: none }), false)
  assert.equal(offersOwnBots({ packaged: false, built: false, setting: '0', saved: () => true }), true)
})

const hq = { engine: 'openclaw', harness: 'hq', platform: 'darwin' } as HostInfo
test('Phones is a page of HQ’s own Bots on a Mac and nowhere else', () => {
  assert.equal(canOpenPreference(hq, 'Phones'), true)
  for (const host of [undefined, { ...hq, platform: 'win32' }, { ...hq, platform: 'linux' }, { ...hq, harness: undefined }, { platform: 'darwin' }])
    assert.equal(canOpenPreference(host as HostInfo | undefined, 'Phones'), false)
})
test('search leaves out what this version of HQ does not offer', () => {
  assert.ok(gatewayResults('run bots', { platform: 'darwin', ownBots: true } as HostInfo).some((row) => row.entry === 'hq'))
  assert.ok(!gatewayResults('run bots', { platform: 'darwin', ownBots: false } as HostInfo).some((row) => row.entry === 'hq'))
})
test('a read-only Mac lets no phone in, and can still shut one out', () => {
  const allowed = (request: object) => allowsRead('hqHost', request)
  for (const request of [{ action: 'phones' }, { action: 'phonesOn', on: false }, { action: 'phoneFull', full: false }, { action: 'removePhone' }, { action: 'cancelPhoneCode' }])
    assert.equal(allowed(request), true, request.action)
  for (const request of [{ action: 'addPhone' }, { action: 'phonesOn', on: true }, { action: 'phonesOn' }, { action: 'phoneFull', full: true }, { action: 'phoneFull' }, { action: 'renamePhone' }])
    assert.equal(allowed(request), false, request.action)
})
test('every sentence about phones has both Chinese scripts', () => {
  const page = readFileSync(new URL('../src/components/HQPhones.tsx', import.meta.url), 'utf8')
  const words = new Set([
    ...[...page.matchAll(/(?:uiText|fill)\(\s*'([^'\n]+)'/g)].map((match) => match[1]),
    ...[...page.matchAll(/'([A-Z][^'\n]* [^'\n]*\.)'/g)].map((match) => match[1]),
    'Phones', 'Turned off', 'Allow this iPhone? It should show %@.', 'Allow this iPad? It should show %@.', 'Let “%@” use Bots with full access?',
    'It can use your Bots and allow what they ask to do on this Mac. If the number is different, don’t allow it.',
    'This version of HQ can’t run Bots by itself yet.',
  ])
  assert.ok(words.size > 30, 'the scan reads the page')
  for (const key of words) {
    assert.ok(Object.hasOwn(catalog, key), key)
    for (const language of ['zh-Hans', 'zh-Hant'] as const) assert.match(uiText(key, language), /[\u4e00-\u9fff]/, key)
    assert.doesNotMatch(key, /\b(harness|engine|host|protocol|loopback|port|gateway|queue|steer|turn|busy)\b/, key)
  }
})
