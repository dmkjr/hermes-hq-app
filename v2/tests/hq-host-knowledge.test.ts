import assert from 'node:assert/strict'
import test from 'node:test'
import { configurationResults } from '../src/settingsSearch'
import { canOpenWork } from '../src/shared/availability'
import { addNote, changeNote, findNote, readNotes, roomLeft } from '../src/shared/hqNotes'
import type { HQFoundSkill, HQProvider } from '../src/shared/hqHost'
import { checkDelay, nothingReady, sortProviders, wayProviders } from '../src/shared/hqSetup'
import { botWords, groupFound, skillName, skillRequest } from '../src/shared/hqSkills'
import { railAvailable } from '../src/shared/rail'
import { allowsRead } from '../src/shared/readOnly'
import { toolPhrase } from '../src/shared/tool-phrase'
import type { HostInfo } from '../src/shared/types'

const hq = { engine: 'openclaw', harness: 'hq', gatewayName: 'On this Mac', platform: 'darwin' } as HostInfo

test('notes are the lines a Bot wrote, and a change touches one line only', () => {
  const text = '# Kept\n- Tea at four\n\n* Tea at four\n- Wren waters the plants'
  const notes = readNotes(text)
  assert.deepEqual(notes.map((note) => note.text), ['# Kept', 'Tea at four', 'Tea at four', 'Wren waters the plants'])
  assert.equal(changeNote(text, notes[2], 'Tea at\n  five '), '# Kept\n- Tea at four\n\n- Tea at five\n- Wren waters the plants')
  assert.equal(changeNote(text, notes[1]), '# Kept\n\n* Tea at four\n- Wren waters the plants')
  assert.equal(addNote('', ' New\nline '), '- New line')
  assert.equal(addNote('- One\n', 'Two'), '- One\n- Two')
})

test('a note that moved is found again, and one that is gone is never guessed', () => {
  const note = readNotes('- One\n- Two')[1]
  assert.equal(findNote('- Zero\n- One\n- Two', note), 2)
  assert.equal(changeNote('- One', note, 'Three'), undefined)
})

test('room left never promises more than there is', () => {
  assert.equal(roomLeft(6000, 0), 1000)
  assert.equal(roomLeft(6000, 5900), 10)
  assert.equal(roomLeft(6000, 5990), 0)
  assert.equal(roomLeft(6000, 7000), 0)
  assert.equal(roomLeft(6000, 5000, false), 1000)
})

test('a skill’s folder name comes from what the person types', () => {
  assert.equal(skillName(' Weekly Meals! '), 'weekly-meals')
  assert.equal(skillName('Café plan'), 'cafe-plan')
  assert.equal(skillName('花园'), '')
  assert.match(skillName('a'.repeat(63) + ' b'), /^a+$/)
})

test('skills say who has them, and found ones say where they come from', () => {
  const known = [{ id: 'otto', name: 'Otto' }, { id: 'wren', name: 'Wren' }]
  assert.equal(botWords('all', known), 'All Bots')
  assert.equal(botWords(['wren', 'gone'], known), 'Wren')
  assert.equal(botWords(['gone'], known), 'No Bot uses it')
  const one = (from: HQFoundSkill['from']) => ({ from, name: from }) as HQFoundSkill
  assert.deepEqual(groupFound([one('Hermes'), one('Codex'), one('Folder'), one('Codex')]).map((group) => [group.from, group.skills.length]), [['Folder', 1], ['Codex', 2], ['Hermes', 1]])
})

test('only the labels of a skill request are HQ’s words, never the Bot’s text', () => {
  const detail = 'Name: beans\n\nUsed by: this Bot only\n\nWhen to use it (no change):\nName: x\n\nInstructions (- is taken out, + is new):\n- Instructions:\nInstructions:'
  assert.equal(skillRequest(detail), detail.replace('beans\n\n', 'beans\n'))
  assert.equal(skillRequest('rm -rf x'), 'rm -rf x')
})

const provider = (id: string, kind: HQProvider['kind'], state: HQProvider['state']) => ({ id, name: id, kind, state }) as HQProvider
test('setup starts from what someone has, and a server without a model is not ready', () => {
  const none = [provider('anthropic', 'key', 'off'), provider('ollama', 'local', 'noModel'), provider('codex', 'app', 'missing')]
  assert.ok(nothingReady(none))
  assert.deepEqual(sortProviders(none).map((one) => one.id), ['codex', 'ollama', 'anthropic'])
  assert.deepEqual((['plan', 'free', 'key'] as const).map((way) => wayProviders(way, none).map((one) => one.id)), [['codex'], ['ollama'], ['anthropic']])
  assert.equal(wayProviders('all', none).length, 3)
  const some = [...none, provider('openai', 'key', 'ready')]
  assert.ok(!nothingReady(some))
  assert.equal(sortProviders(some)[0].id, 'openai')
})

test('coming back looks again at most every 5 seconds', () => {
  assert.equal(checkDelay(0, 60_000), 0)
  assert.equal(checkDelay(10_000, 11_000), 4000)
  assert.equal(checkDelay(10_000, 15_000), 0)
  // A clock set back never makes someone wait longer.
  assert.equal(checkDelay(90_000, 10_000), 5000)
})

test('Memory and Skills are where people look for them', () => {
  for (const page of ['memory', 'skills'] as const) {
    assert.ok(canOpenWork(hq, page), page)
    assert.ok(railAvailable(page, hq), page)
  }
  assert.ok(!canOpenWork(hq, 'terminal'))
  assert.deepEqual(configurationResults('about you', hq).map((row) => row.work), ['memory'])
  assert.deepEqual(configurationResults('skill.md', hq).map((row) => row.work), ['skills'])
})

test('reading notes and skills is a read, and changing them is not', () => {
  for (const action of ['notes', 'about', 'skills', 'skill', 'findSkills']) assert.ok(allowsRead('hqHost', { action }), action)
  for (const action of ['saveNotes', 'saveAbout', 'createSkill', 'saveSkill', 'skillBots', 'deleteSkill', 'addSkills', 'chooseSkills', 'showSkill'])
    assert.ok(!allowsRead('hqHost', { action }), action)
})

test('a Bot’s memory and skill steps read as plain words', () => {
  assert.equal(toolPhrase({ name: 'use_skill' }), 'using a skill')
  assert.equal(toolPhrase({ name: 'search_chats' }), 'searching its chats')
})
