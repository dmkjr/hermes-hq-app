import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { ConfirmChatModel } from '../electron/hqHost/service'
import { modelSharing } from '../src/shared/hqSetup'
import { fakeMac } from './support/fake-phone'

const yes = async () => true
const model = { action: 'model', provider: 'codex', model: 'thinker' } as const

async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-consent-')))
  const calls: string[] = []
  const mac = await fakeMac(root, { confirm: yes, confirmFull: yes }, undefined, undefined, {
    fetch: async url => {
      calls.push(String(url))
      if (!String(url).endsWith('/models')) throw Error('Offline')
      return Response.json({ data: [{ id: 'garden' }, { id: 'sprout' }] })
    },
  })
  const seen: Parameters<ConfirmChatModel>[0][] = []
  const state = { answer: async () => false }
  const chat = mac.service.client(() => {}, undefined, undefined, async question => {
    seen.push(question)
    return state.answer()
  })
  t.after(async () => {
    chat.close()
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const [bot] = await chat.roster({})
  const profile = bot.id
  const sid = bot.session!
  const open = () => chat.open({ profile, sid })
  const change = async (choice: { action: 'model'; model: string; provider: string } | { action: 'reset' }) => {
    const { generation, revision } = await open()
    return chat.modelChange({ profile, sid, generation, revision: revision!, ...choice })
  }
  return { mac, calls, open, change, state, seen }
}

test('changing an existing chat and restoring a remote Bot default require separate decisions, even for the same provider', async t => {
  const { mac, state, seen, change, open } = await setup(t)
  await change({ ...model, model: 'writer' })
  assert.equal(seen.length, 0)
  await assert.rejects(change(model), /stayed the same/)
  assert.equal((await open()).model, 'writer')
  assert.match(seen[0].label, /service you use with Codex/)
  assert.match(seen[0].detail, /chat history.*limits and charges/)
  assert.equal(seen[0].model, 'thinker')
  state.answer = yes
  await change(model)
  assert.equal((await open()).model, 'thinker')
  state.answer = async () => false
  await assert.rejects(change({ action: 'reset' }), /stayed the same/)
  assert.equal((await open()).model, 'thinker')
  state.answer = yes
  await change({ action: 'reset' })
  assert.equal((await open()).model, 'writer')
  assert.deepEqual(seen.map(one => one.model), ['thinker', 'thinker', 'writer', 'writer'])
  assert.equal(mac.model.runs.length, 0)
})

test('a review names the actual server, never its key, and cannot authorize a changed endpoint or a read-only chat', async t => {
  const { mac, seen, state, calls, open, change } = await setup(t)
  const provider = (await mac.ask({
    action: 'connect', provider: 'custom', address: 'https://garden.example.com/v1', name: 'Garden', key: 'fictional-key',
  })).provider!
  state.answer = async () => {
    await mac.ask({ action: 'connect', provider, address: 'https://orchard.example.com/v1' })
    return true
  }
  await assert.rejects(change({ action: 'model', model: 'garden', provider }), /changed/)
  assert.equal((await open()).model, 'writer')
  assert.match(seen[0].label, /Garden \(garden\.example\.com\)/)
  assert.doesNotMatch(JSON.stringify(seen), /fictional-key/)
  state.answer = async () => { mac.flags.readOnly = true; return true }
  await assert.rejects(change({ action: 'model', model: 'garden', provider }), /read-only/)
  assert.match(seen[1].label, /orchard\.example\.com/)
  mac.flags.readOnly = false
  assert.equal((await open()).model, 'writer')
  assert.equal(calls.some(url => /completions|responses/.test(url)), false)
})

test('only a loopback model without a cloud signal can change without a remote sharing prompt', async t => {
  const { mac, seen, open, change } = await setup(t)
  const provider = (await mac.ask({
    action: 'connect', provider: 'custom', address: 'http://127.0.0.1:47000/v1', name: 'Garden',
  })).provider!
  await change({ action: 'model', model: 'sprout', provider })
  assert.equal((await open()).model, 'sprout')
  assert.equal(seen.length, 0)
  const local = { id: 'ollama', kind: 'local', name: 'Ollama', address: 'http://localhost:11434/v1' } as const
  const explain = (key: string) => key
  assert.equal(modelSharing(local, 'garden', explain).label, undefined)
  assert.ok(modelSharing(local, 'garden:cloud', explain).label)
  assert.ok(modelSharing({ ...local, remote: true }, 'garden', explain).label)
  assert.match(modelSharing({ ...local, address: 'http://192.168.2.1/v1' }, 'garden', explain).label!, /192\.168\.2\.1/)
  assert.match(modelSharing({ id: 'openrouter', kind: 'key', name: 'OpenRouter' }, 'vendor/model', explain).label!, /OpenRouter and its model provider/)
})
