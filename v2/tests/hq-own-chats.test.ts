import assert from 'node:assert/strict'
import test from 'node:test'
import { hqFileList } from '../electron/hqFileList'
import type { ClawWire } from '../electron/claw/page'
import type { ProjectInfo } from '../vendor/hermes/gateway-contract.generated'
import { canOpenAgent, canOpenWork, clawList, hasProjects } from '../src/shared/availability'
import { hqCan } from '../src/shared/hqCan'
import { madeUpFolder, shownFolder } from '../src/shared/hqProjects'
import { emptyThread, eventIn } from '../src/shared/messages'
import { projectLabel, savedProjects } from '../src/shared/sessionProjects'
import { railAvailable } from '../src/shared/rail'
import { allowsRead } from '../src/shared/readOnly'
import { ownAgain, turnBoundary } from '../src/shared/sessionTurns'
import type { DesktopEvent, HostInfo, Message, Thread } from '../src/shared/types'

const host = (more: object) => ({ engine: 'openclaw', ...more }) as HostInfo
const hq = (projects: boolean) =>
  host({ harness: 'hq', hqCan: { projects, rewind: false, branch: false, files: false, thinking: false, usage: false, tiles: false } })

test('what these Bots can do is read from their greeting, and an older one offers nothing new', () => {
  assert.deepEqual(hqCan({ methods: ['chat.send'] }), { projects: false, rewind: false, branch: false, files: false, tasks: false, thinking: false, usage: false, tiles: false })
  assert.deepEqual(hqCan(undefined), { projects: false, rewind: false, branch: false, files: false, tasks: false, thinking: false, usage: false, tiles: false })
  assert.deepEqual(
    hqCan({ methods: ['projects.list', 'chat.rewind', 'sessions.branch', 'hq.files.list', 'hq.usage.get', 'hq.sync.save', 'tasks.list'], extras: ['thinking'] }),
    { projects: true, rewind: true, branch: true, files: true, tasks: true, thinking: true, usage: true, tiles: true },
  )
})

test('HQ’s own Bots have the Hermes list, and projects only once they can keep them', () => {
  assert.equal(clawList(hq(false)), false)
  assert.equal(hasProjects(hq(false)), false)
  assert.equal(hasProjects(hq(true)), true)
  assert.equal(hasProjects(host({ harness: 'hq' })), false)
  // OpenClaw and Hermes stay as they were.
  assert.equal(clawList(host({})), true)
  assert.equal(hasProjects(host({})), false)
  assert.equal(clawList({ engine: 'hermes' } as unknown as HostInfo), false)
  assert.equal(hasProjects({ engine: 'hermes' } as unknown as HostInfo), true)
})

test('Token Usage and Files open once these Bots have them, and OpenClaw keeps its own', () => {
  const can = (more: object) => host({ harness: 'hq', hqCan: { ...hqCan(undefined), ...more } })
  for (const [one, open] of [[can({}), false], [can({ usage: true, files: true }), true]] as const) {
    assert.equal(canOpenAgent(one, 'system', 'gateway-usage'), open)
    assert.equal(canOpenWork(one, 'files'), open)
    assert.equal(railAvailable('usage', one), open)
    assert.equal(railAvailable('files', one), open)
  }
  assert.equal(allowsRead('hqUsage', { profile: 'otto', days: 30 }), true)
  // Plan limits, bills and the rest of that page belong to other Bots.
  assert.equal(canOpenAgent(can({ usage: true }), 'system', 'usage'), false)
  assert.equal(canOpenWork(host({}), 'files'), false)
})

const id = (n: number) => `0a1b2c3d-0000-4000-8000-00000000000${n}`
const project = (n: number, name: string) =>
  ({ id: id(n), name, primary_path: '/hq-projects/' + id(n), folders: [{ path: '/hq-projects/' + id(n) }], archived: false }) as unknown as ProjectInfo

test('a project without a folder never shows its made-up place, also when two have the same name', () => {
  assert.equal(madeUpFolder('/hq-projects/' + id(1)), true)
  assert.equal(madeUpFolder('/hq-projects/garden'), false)
  assert.equal(shownFolder('/hq-projects/' + id(1)), false)
  assert.equal(shownFolder('/Users/me/garden'), true)
  const items = [project(1, 'Garden'), project(2, 'Garden')]
  const saved = savedProjects(['otto', 'wren'], new Map([['otto', items], ['wren', items]]))
  assert.equal(saved.length, 2)
  for (const one of saved) {
    assert.equal(projectLabel(one), 'Garden')
    assert.deepEqual(one.holders.map((holder) => holder.profile), ['otto', 'wren'])
  }
})

test('files are opened by their id, and an answer that does not fit is left out', async () => {
  const asked: unknown[] = []
  const wire = {
    supports: () => true,
    request: async (method: string, params: object) => {
      asked.push([method, params])
      return { more: false, files: [
        { id: 'f-0a', sessionKey: 'agent:otto:main', name: 'plan.md', mime: 'text/markdown', size: 48, at: 5, kind: 'made', state: 'ok' },
        { id: '/Users/me/plan.md', sessionKey: 'agent:otto:main', name: 'plan.md', kind: 'made', state: 'ok' },
        { id: 'f-0b', sessionKey: 'agent:wren:main', name: 'other.md', kind: 'sent', state: 'ok' },
        { id: 'f-0c', sessionKey: 'agent:otto:main', name: 'gone.png', kind: 'sent', state: 'missing', picture: true },
      ] }
    },
  } as unknown as ClawWire
  const list = await hqFileList({ profile: 'otto', sid: 'agent:otto:main' }, wire)
  assert.deepEqual(asked, [['hq.files.list', { sessionKey: 'agent:otto:main' }]])
  assert.deepEqual(list.files.map((file) => [file.id, file.kind, file.state]), [['f-0a', 'made', 'ok'], ['f-0c', 'sent', 'missing']])
  await hqFileList({ profile: 'otto' }, wire)
  assert.deepEqual(asked[1], ['hq.files.list', { agentId: 'otto' }])
  await assert.rejects(hqFileList({ profile: 'otto' }, { supports: () => false } as unknown as ClawWire))
})

const row = (id: string, role: Message['role'], text: string, more = {}): Message => ({ id, role, text, time: 1, ...more })
const chat = (more: Partial<Thread> = {}): Thread => ({
  ...emptyThread('otto'),
  sid: 'agent:otto:main',
  rows: [
    row('entry:claw:m-1', 'user', 'Beans?'),
    row('entry:claw:m-2', 'assistant', 'In May.'),
    row('entry:claw:m-3', 'user', 'Peas?', { files: [{ id: 'f', name: 'peas.png' }] }),
    row('entry:claw:m-4', 'assistant', 'In March.'),
  ],
  ...more,
})

test('a message of an own Bot is changed by its saved id, never while it answers', () => {
  assert.equal(turnBoundary(chat(), 'entry:claw:m-1', 'edit', true)?.count, 4)
  assert.equal(turnBoundary(chat(), 'entry:claw:m-3', 'edit', true)?.target.id, 'entry:claw:m-3')
  assert.equal(turnBoundary(chat(), 'entry:claw:m-4', 'regenerate', true)?.target.id, 'entry:claw:m-3')
  assert.equal(turnBoundary(chat(), 'entry:claw:m-2', 'regenerate', true), undefined)
  assert.equal(turnBoundary(chat(), 'entry:claw:m-2', 'rewind', true), undefined)
  assert.equal(turnBoundary(chat({ running: true }), 'entry:claw:m-1', 'edit', true), undefined)
  assert.equal(turnBoundary(chat({ sid: 'agent:otto:cron:a' }), 'entry:claw:m-1', 'edit', true), undefined)
  // Without that ability, and for every other kind of Bot, such a row has no boundary.
  assert.equal(turnBoundary(chat(), 'entry:claw:m-1', 'edit'), undefined)
})

test('a reply seen live is found again by the message it answers', () => {
  const live = [row('sent', 'user', 'Peas?', { run: 'r1' }), row('live', 'assistant', 'In March.', { run: 'r1' })]
  const read = [row('entry:claw:m-3', 'user', 'Peas?', { run: 'r1' }), row('entry:claw:m-4', 'assistant', 'In March.')]
  assert.equal(ownAgain(live, 'live', read)?.id, 'entry:claw:m-4')
  assert.equal(ownAgain(live, 'sent', read)?.id, 'entry:claw:m-3')
  assert.equal(ownAgain(live, 'live', []), undefined)
})

test('thinking stands above the words it led to, and opening a chat in the middle shows it once', () => {
  let seq = 0
  const event = (type: string, payload: object) =>
    ({ kind: 'chat', profile: 'otto', sid: 'agent:otto:main', type, payload, seq: ++seq, generation: 1, epoch: 'one', run: 'r1' }) as Extract<DesktopEvent, { kind: 'chat' }>
  const frames = [
    event('message.start', {}),
    event('reasoning.delta', { text: 'Warm ' }),
    event('reasoning.delta', { text: 'soil.' }),
    event('reasoning.delta', { text: 'Warm soil. ', replace: true }),
    event('reasoning.delta', { text: 'Then beans.' }),
    event('message.delta', { text: 'Beans ' }),
    event('message.complete', { text: 'Beans first.', status: 'complete' }),
  ]
  const at = (count: number) => frames.slice(0, count).reduce((now, frame) => eventIn(now, frame), chat({ rows: [row('sent', 'user', 'What first?', { run: 'r1' })], running: true }))
  const said = (t: Thread) => t.rows.filter((m) => m.role === 'assistant').map((m) => [m.thought, m.text])
  assert.deepEqual(said(at(5)), [['Warm soil. Then beans.', '']])
  assert.deepEqual(said(at(7)), [['Warm soil. Then beans.', 'Beans first.']])
})
