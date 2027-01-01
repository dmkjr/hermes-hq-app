import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { hqFileList } from '../electron/hqFileList'
import type { Driver, Fields, HostPhone } from '../electron/hqHost/types'
import type { HQChatFile } from '../src/shared/hqHost'
import { hqProjectFolder, hqProjectID } from '../src/shared/hqHost'
import type { DesktopEvent } from '../src/shared/types'
import { fakeMac } from './support/fake-phone'

// Projects, changing a chat, copying it, files and thinking, all at once: a window and a phone on the same real Bots.

type Reply = Record<string, any>

/** Thinks, writes a file when asked to, and says what it was told. */
const writer: Driver = {
  id: 'codex',
  status: async () => ({ id: 'codex', name: 'Codex', kind: 'app', state: 'ready' }),
  models: async () => [{ id: 'writer', name: 'Writer', context: 100_000, isDefault: true }],
  run(input) {
    const reply = async () => {
      const { text } = input.message
      input.emit({ type: 'thinking', delta: 'About ' + text })
      const name = /Write (\S+)/.exec(text)?.[1]
      if (name) {
        const path = join(input.folder, name)
        input.emit({ type: 'toolStart', id: 'c-' + input.run, name: 'Write', input: { file_path: path } })
        writeFileSync(path, '# ' + name)
        input.emit({ type: 'toolEnd', id: 'c-' + input.run, ok: true, output: 'Saved' })
      }
      input.emit({ type: 'text', delta: 'Re: ' + text })
      return { reason: 'done' as const }
    }
    return { done: reply() }
  },
  close: async () => {},
}

async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-together-')))
  const mac = await fakeMac(root, { confirm: async () => true, confirmFull: async () => true }, undefined, undefined, { apps: () => [writer] })
  t.after(async () => {
    await mac.service.close()
    rmSync(root, { recursive: true, force: true })
  })
  const host = mac.host()
  const heard: [string, Reply][] = []
  host.listen((event, payload) => heard.push([event, payload]))
  const iphone: HostPhone = { id: 'p1', name: 'Wren’s iPhone', full: false }
  Object.assign(mac.service['phones']!, { has: () => true, asHost: () => iphone })
  const phone = (method: string, params: Fields = {}) => host.request(method, params, { scopes: new Set(), phone: iphone }) as Promise<Reply>
  const events: DesktopEvent[] = []
  const chat = mac.service.client((event) => events.push(event))
  await chat.roster({})
  const idle = async () => {
    for (const end = Date.now() + 10_000; host.busy(); ) {
      assert.ok(Date.now() < end, 'the replies end')
      await new Promise((next) => setTimeout(next, 2))
    }
  }
  const open = (sid: string) => chat.open({ profile: 'otto', sid })
  const project = async (sid: string) => hqProjectID((await chat.sessions({ profile: 'otto' })).sessions.find((row) => row.id === sid)?.cwd)
  const files = async (sid: string) => (await hqFileList({ profile: 'otto', sid }, chat.tools('otto'))).files
  return { root, host, heard, phone, chat, events, idle, open, project, files }
}
const said = (rows: { role: string; text: string }[]) => rows.filter((row) => row.role !== 'tool' && row.text).map((row) => row.text)

test('a chat in a project keeps its place when it is changed and copied, from the Mac and from a phone', async (t) => {
  const s = await setup(t)
  const { chat, idle, open, project, files, phone } = s
  assert.deepEqual(chat.can, { projects: true, rewind: true, branch: true, files: true, tasks: true, thinking: true, usage: true, tiles: true })

  const garden = await chat.createProject({ profile: 'otto', name: 'Garden' })
  assert.deepEqual((await phone('projects.list')).projects.map((one: Reply) => [one.id, one.name]), [[garden.id, 'Garden']])
  const { sid } = await chat.send({
    profile: 'otto', id: randomUUID(), text: 'Write peas.md', files: [], fresh: true, project: { id: garden.id, name: 'Garden', key: hqProjectFolder(garden.id) },
  })
  await idle()
  await chat.send({ profile: 'otto', sid, id: randomUUID(), text: 'Write beans.md', files: [] })
  await idle()
  assert.deepEqual((await files(sid)).map((file) => [file.name, file.kind]).sort(), [['beans.md', 'made'], ['peas.md', 'made']])

  // Edited on the Mac: the old words go, the project and the thinking stay, and so does the file on this Mac.
  let page = await open(sid)
  assert.deepEqual(said(page.rows), ['Write peas.md', 'Re: Write peas.md', 'Write beans.md', 'Re: Write beans.md'])
  const asked = page.rows.findLast((row) => row.role === 'user')!
  const beans = (await files(sid)).find((file) => file.name === 'beans.md')!
  await chat.sessionAction({
    action: 'revise', way: 'edit', profile: 'otto', sid, target: asked.id, lastSent: asked.run, text: 'Write corn.md', id: randomUUID(),
    revision: page.revision!, generation: page.generation!,
  })
  await idle()
  page = await open(sid)
  assert.deepEqual(said(page.rows), ['Write peas.md', 'Re: Write peas.md', 'Write corn.md', 'Re: Write corn.md'])
  assert.ok(page.rows.some((row) => row.thought === 'About Write corn.md'))
  assert.equal(await project(sid), garden.id)
  assert.deepEqual((await files(sid)).map((file) => file.name).sort(), ['corn.md', 'peas.md'])
  await assert.rejects(phone('hq.files.read', { sessionKey: sid, id: beans.id }), /no longer in this chat/)

  // The phone answers again, copies and opens the file of its copy. Each chat names its files by itself.
  const row = async (key: string) => (await phone('sessions.list', { agentId: 'otto' })).sessions.find((one: Reply) => one.key === key)
  const before = await row(sid)
  const again = await phone('chat.rewind', { sessionKey: sid, action: 'again', expectedSessionId: before.sessionId, idempotencyKey: 'hqm-again' })
  assert.notEqual(again.sessionId, before.sessionId)
  await idle()
  const copy = 'agent:otto:hq-' + randomUUID()
  const made = await phone('sessions.branch', { key: sid, newKey: copy, expectedSessionId: again.sessionId })
  assert.deepEqual([made.key, made.projectId], [copy, garden.id])
  assert.equal(await project(copy), garden.id)
  assert.deepEqual(said((await open(copy)).rows), said((await open(sid)).rows))
  const theirs = (await phone('hq.files.list', { sessionKey: copy })).files as HQChatFile[]
  assert.deepEqual(theirs.map((file) => file.name).sort(), ['corn.md', 'peas.md'])
  assert.ok(theirs.every((file) => !('path' in file)))
  const corn = theirs.find((file) => file.name === 'corn.md')!
  assert.ok(!(await files(sid)).some((file) => file.id === corn.id))
  assert.equal(Buffer.from((await phone('hq.files.read', { sessionKey: copy, id: corn.id })).data, 'base64').toString(), '# corn.md')
  await assert.rejects(phone('hq.files.read', { sessionKey: sid, id: corn.id }), /no longer in this chat/)
  const rows = (await phone('chat.history', { sessionKey: copy })).messages as Reply[]
  assert.ok(rows.some((message) => message.content[0]?.type === 'thinking' && message.content[0].thinking === 'About Write corn.md'))
  assert.ok(!JSON.stringify([rows, theirs, again, made]).includes(s.root + '/data'))

  // Taken out of the project on the phone, the chat leaves it on the Mac too. The copy stays.
  const tree = async () => ((await chat.rpc('otto', 'projects.tree', { preview_limit: 0 })) as unknown as { projects: { id: string; sessionIds: string[] }[] }).projects
  assert.deepEqual((await tree()).map((one) => [one.id, [...one.sessionIds].sort()]), [[garden.id, [sid, copy].sort()]])
  await phone('sessions.patch', { key: sid, projectId: null })
  assert.deepEqual((await tree()).map((one) => one.sessionIds), [[copy]])
  assert.equal(await project(sid), undefined)

  // Its deletion on the phone keeps the chats and reaches the window.
  s.events.length = 0
  await phone('projects.delete', { id: garden.id })
  assert.ok(s.events.some((event) => event.kind === 'refresh' && event.projects))
  assert.equal(await project(copy), undefined)
  assert.equal((await open(copy)).rows.length > 0, true)
})

test('a Bot’s Full access holds for what is new too', async (t) => {
  const { chat, phone, idle, host } = await setup(t)
  const { sid } = await chat.send({ profile: 'otto', id: randomUUID(), text: 'Write peas.md', files: [], fresh: true })
  await idle()
  host.bots.save('otto', host.bots.get('otto')!.revision, { access: 'full' })
  const { sessionId } = (await phone('sessions.list', { agentId: 'otto' })).sessions.find((one: Reply) => one.key === sid)
  const full = (error: unknown) => (error as { code?: string }).code === 'FULL_ACCESS'
  await assert.rejects(phone('chat.rewind', { sessionKey: sid, action: 'again', expectedSessionId: sessionId, idempotencyKey: 'hqm-1' }), full)
  await assert.rejects(phone('sessions.branch', { key: sid, newKey: 'agent:otto:hq-' + randomUUID() }), full)
  await assert.rejects(phone('sessions.create', { key: 'agent:otto:hq-' + randomUUID(), agentId: 'otto' }), full)
  // Its place in the lists says nothing to the Bot, and its files can be read as the chat can.
  const { project } = await phone('projects.create', { name: 'Garden' })
  await phone('sessions.patch', { key: sid, projectId: project.id })
  assert.equal((await phone('hq.files.list', { sessionKey: sid })).files.length, 1)
})
