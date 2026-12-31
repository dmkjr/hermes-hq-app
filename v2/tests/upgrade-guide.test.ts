import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { allowsRead } from '../src/shared/readOnly'
import { openClawOperations } from '../electron/openClawAccount'

type Step = { label: string; text?: string; mac?: string; ownBots?: string; mobile?: string }
const topics: { id: string; title: string; steps: Step[] }[] = JSON.parse(
  readFileSync('src/shared/hq2Guide.json', 'utf8'),
)

test('HQ 2 bookmarks are stable and every chapter has readable steps on its intended devices', () => {
  const ids = topics.map((t) => t.id)
  assert.deepEqual(ids, [
    'start',
    'connect',
    'chats',
    'import',
    'navigation',
    'message',
    'review',
    'work',
    'settings',
    'recovery',
  ])
  for (const { id, title, steps } of topics) {
    assert.ok(title.trim())
    assert.equal(new Set(steps.map((step) => step.label)).size, steps.length)
    for (const step of steps) {
      assert.ok(step.label.trim())
      assert.ok(step.text ? !step.mac && !step.mobile : step.mac || step.mobile || step.ownBots)
      // Only shown where HQ runs Bots itself. Everyone else reads a text that never mentions it.
      assert.doesNotMatch([step.text, step.mac, step.mobile].join(' '), /HQ runs|Run Bots on/)
      for (const value of Object.values(step)) assert.ok(value.trim())
    }
    assert.ok(steps.some((step) => step.text || step.mac))
    const mobile = steps.map((step) => step.mobile ?? step.text).filter(Boolean)
    assert.equal(mobile.length === 0, id === 'import')
    assert.doesNotMatch(mobile.join(' '), /⌘|HQ 2 Preview|Import from HQ|Library\/Containers/)
  }
})
test('the offline bookmark command works in read-only and OpenClaw windows', () => {
  assert.ok(allowsRead('guideBookmark', 'chats'))
  assert.ok(openClawOperations.has('guideBookmark'))
})
