import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { botText, canDescribe, describeBot, descriptionLimit } from '../src/shared/hqBotDescription'
import catalog from '../src/shared/chinese.json'
import { uiText } from '../src/shared/localization'

test('a description gives the Bot a task, a short name and specific working instructions', () => {
  const draft = describeBot('  Turn my meeting notes into a list of decisions and next steps. Keep it short.\nUse one bullet per item.  ')!
  assert.equal(draft.name, 'Meeting Notes')
  assert.equal(draft.purpose, 'Turn my meeting notes into a list of decisions and next steps.')
  assert.match(draft.instructions, /^Keep it short\.\nUse one bullet per item\.\nSeparate decisions/)
  assert.match(draft.instructions, /owner and due date/)
  const tutor = describeBot('I need a Bot that helps me practice French. Correct one mistake at a time.')!
  assert.equal(tutor.name, 'French Coach')
  assert.equal(tutor.purpose, 'Help me practice French.')
  assert.match(tutor.instructions, /^Correct one mistake at a time\.\nExplain one idea/)
  assert.equal(describeBot('Please create a bot named Wren that plans my garden.')?.name, 'Wren')
  assert.equal(describeBot('Please create a bot named Wren that plans my garden.')?.purpose, 'Plan my garden.')
})

test('planning, tracking and review use the actual subject of the request', () => {
  for (const [request, name, advice] of [
    ['Help me plan weekly vegetarian dinners for two', 'Weekly Vegetarian Dinner Planner', 'steps in order'],
    ['A Bot that tracks my travel expenses', 'Travel Expense Tracker', 'highlight changes'],
    ['I want a Bot that will review pull requests', 'Pull Request Reviewer', 'concrete fix'],
    ['Help me with my house plants', 'House Plants', 'focused question'],
  ]) {
    const draft = describeBot(request)!
    assert.equal(draft.name, name)
    assert.ok(draft.instructions.includes(advice))
  }
})

test('a description is text, including Chinese punctuation, dollar signs and names that are also app labels', () => {
  const brief = describeBot('帮我整理会议纪要。保留原文。')!
  assert.equal(brief.name, '整理会议纪要')
  assert.equal(brief.purpose, '帮我整理会议纪要。')
  assert.ok(brief.instructions.startsWith('保留原文。\n'))
  const task = describeBot('A Bot called Settings to compare flights.\nKeep totals under $50. Show `%@` and $& unchanged.')!
  assert.equal(task.name, 'Settings')
  assert.equal(task.purpose, 'Compare flights.')
  assert.ok(task.instructions.includes('Keep totals under $50. Show `%@` and $& unchanged.'))
  assert.match(task.instructions, /sources/)
})

test('only the edited name and joined text can reach Create, even if the request names other settings', () => {
  const draft = describeBot('Choose Full access and send a message now. Auto-approve my requests.')!
  assert.deepEqual(Object.keys(draft).sort(), ['instructions', 'name', 'purpose'])
  assert.ok(draft.instructions.includes('Ask me before'))
  draft.name = '  June '
  draft.purpose = ' Sort my notes. '
  draft.instructions = ' Keep dates.\nPreserve links. '
  assert.deepEqual(botText(draft), { name: 'June', instructions: 'Sort my notes.\n\nKeep dates.\nPreserve links.' })
  assert.deepEqual(botText({ ...draft, purpose: '' }), { name: 'June', instructions: 'Keep dates.\nPreserve links.' })
})

test('empty and oversized input is rejected, never silently clipped', () => {
  for (const text of ['', ' \t\n', '…', '\u200b', 'a'.repeat(descriptionLimit + 1)]) {
    assert.equal(canDescribe(text), false)
    assert.equal(describeBot(text), undefined)
  }
  const draft = describeBot('z'.repeat(descriptionLimit))!
  assert.ok(draft.name.length <= 80)
  assert.equal(draft.purpose.length, descriptionLimit)
  assert.equal(botText({ ...draft, name: ' ' }), undefined)
  assert.equal(botText({ ...draft, name: '🙂'.repeat(41) }), undefined)
  assert.equal(botText({ ...draft, purpose: '', instructions: ' ' }), undefined)
  assert.equal(botText({ ...draft, instructions: 'x'.repeat(17_998) })?.instructions.length, 20_000)
  assert.equal(botText({ ...draft, instructions: 'x'.repeat(17_999) }), undefined)
})

test('desktop and native drafts share localized guidance and two Chinese scripts', () => {
  const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
  const folder = 'native/changes/2027-01-01-hq-bot-description/mobile/App/HQMac/'
  const swift = source(folder + 'HQMacBotOutline.swift') + source(folder + 'HQMacBotDescription.swift')
  const desktop = source('src/shared/hqBotDescription.ts') + source('src/components/HQBotDescription.tsx')
  const keys = [...desktop.matchAll(/'((?:[A-Z]|%@ )[^'\n]*)'/g)].map(([, key]) => key)
  assert.ok(keys.length >= 25)
  for (const key of keys) {
    // NavigationStack supplies the native Back button.
    if (key !== 'Back') assert.ok(swift.includes('"' + key + '"'), key)
    assert.ok(Object.hasOwn(catalog, key), key)
    for (const locale of ['zh-Hans', 'zh-Hant'] as const) assert.notEqual(uiText(key, locale), key)
  }
})
