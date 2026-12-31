import type { ElectronApplication } from 'playwright'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect, jasper } from './support/fixture'
import { fakeInput } from './support/fake-input'
import { nativeShortcuts } from './support/mac-shortcuts'
import { settingsGateway } from './support/settings-gateway'
import { base } from './support/studio'
import legacy from './mac/ShortcutsV1.json' with { type: 'json' }
import { addonTask, hasTasks } from './support/tasks'
import { nativeShareFile, shareFile } from './support/share'
import { shortcutKey, type ShortcutCommand, type ShortcutResult } from '../src/shared/macShortcuts'
import { localSource } from '../electron/connection'

test.skip(process.platform !== 'darwin', 'Requires Mac')
test.use({ withAgent: true, withMacServices: true })

function caller(app: ElectronApplication) {
  const run = (command: ShortcutCommand, args: Record<string, unknown> = {}) =>
    app.evaluate(
      (_, { command, args }) =>
        (
          globalThis as typeof globalThis & {
            testShortcut: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ result?: ShortcutResult; error?: string }>
          }
        ).testShortcut(command, args),
      { command, args },
    )
  const go = async (command: ShortcutCommand, args: Record<string, unknown> = {}) => {
    const reply = await run(command, args)
    expect(reply.error).toBeUndefined()
    return reply.result!
  }
  const pick = async (profile = 'jasper') => {
    const options = (await go('bots')).choices!.filter((b) => b.detail === 'Local Hermes · @' + profile)
    expect(options).toHaveLength(1)
    return options[0].id
  }
  return { run, go, pick }
}

test('Saved v1 Open Bot and Memo reach only the explicitly reselected Studio chats', async ({
  hq: { app, page, dir, server },
}) => {
  test.setTimeout(120000)
  const { run, go, pick } = caller(app)
  await jasper(page)
  await fakeInput(page)
  await page.locator('#composer').fill('Local draft')
  const local = [await pick('atlas'), await pick('tulip')]
  let studioCalls: typeof server.calls = []
  await settingsGateway(
    { app, page },
    async (_, studio) => {
      studioCalls = studio.calls
    },
    async (remote) => {
      await fakeInput(remote)
      await remote.locator('#composer').fill('Studio draft')
      const { active, gateways } = await remote.evaluate(() => window.hq.call('gatewayList', undefined))
      expect(gateways).toEqual([{ id: active, name: 'Studio', base, open: true }])
      for (const row of legacy.defaults['dispatch.voice.bots']) expect(row.account).toBe(base + '\nnous:42')
      const selection = (profile: string, user = '42') => {
        const identity = JSON.stringify([active, base, { user, provider: 'nous' }])
        const scope = createHash('sha256').update(identity).digest('hex').slice(0, 32)
        return shortcutKey({ scope, generations: { [profile]: '' } }, 'bot', profile)
      }
      const settings = remote.getByRole('dialog', { name: 'Settings', exact: true })
      const find = async (name: string) => {
        await remote.getByRole('button', { name: 'Search', exact: true }).click()
        const input = remote.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
        await input.fill(name)
        await input.press('Enter')
        await expect(settings).toBeVisible()
      }
      // The remembered name of both saved Bots is also the current default.
      await find('Bot for Apple Shortcuts')
      await settings.getByLabel('Bot for Apple Shortcuts', { exact: true }).selectOption('jasper')
      await remote.keyboard.press('Escape')
      const directory = await go('bots')
      expect(directory.preferred).toBeUndefined()
      for (const [i, command] of (['open', 'memo'] as const).entries()) {
        const profile = i ? 'tulip' : 'atlas'
        for (const id of [local[i], selection(profile)])
          expect(directory.choices?.filter(row => row.id === id)).toHaveLength(1)
        expect((await run(command, { bot: selection(profile, '43') })).error).toMatch(/selection changed/)
      }
      await expect(remote.locator('#composer')).toHaveValue('Studio draft')
      expect((await run('memo', { bot: selection('jasper') })).error).toMatch(/Enable voice input/)
      await expect(remote.locator('html')).not.toHaveAttribute('data-mics')
      await find('Gateway transcription')
      await settings.getByRole('switch', { name: 'Gateway transcription' }).click()
      await remote.keyboard.press('Escape')
      await expect(settings).toBeHidden()

      // Forward the real Swift queries and perform() packets through the
      // fictional native adapter. Each side owns its own continuation ticket.
      const native = await nativeShortcuts(dir, 'migration')
      const delivered: [ShortcutCommand, unknown, string][] = []
      try {
        for (let packet; (packet = await native.next());) {
          const { command, args, ticket } = packet
          expect(['bots', 'open', 'memo']).toContain(command)
          const { result, error } = await run(command, args)
          if (command !== 'bots') {
            delivered.push([command, args, error ? 'refused' : 'accepted'])
            if (error) expect(error).toMatch(/selection changed/)
            else if (command === 'open') {
              await expect(remote.locator('.chat-title')).toContainText('Atlas')
              await expect(remote.locator('html')).not.toHaveAttribute('data-mics')
              await remote.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
            }
          }
          native.reply({ action: 'shortcutResult', ticket, result, error })
        }
        await native.done()
      } finally {
        native.stop()
      }
      expect(delivered).toEqual([
        ['open', { bot: legacy.savedActions[0].parameters.bot.id }, 'refused'],
        ['open', { bot: selection('atlas') }, 'accepted'],
        ['memo', { bot: legacy.savedActions[1].parameters.bot.id }, 'refused'],
        ['memo', { bot: selection('tulip') }, 'accepted'],
      ])
      await expect(remote.locator('.chat-title')).toContainText('Tulip')
      const memo = remote.getByRole('dialog', { name: 'Voice memo' })
      await expect(memo).toContainText('Tulip')
      await expect(memo.locator('time')).toHaveText(/0:0[1-9]/)
      await memo.getByRole('button', { name: 'Stop recording' }).press('Enter')
      await expect(memo.getByLabel('Review voice memo')).toBeVisible()
      await expect(remote.locator('html')).toHaveAttribute('data-live', '0')
      await memo.getByRole('button', { name: 'Discard', exact: true }).press('Enter')
      await remote.keyboard.press('Escape')
      await expect(memo).toBeHidden()
      await expect(remote.locator('html')).toHaveAttribute('data-mics', '1')
      await go('open', { bot: selection('jasper') })
      await expect(remote.locator('#composer')).toHaveValue('Studio draft')
      await expect(page.locator('#composer')).toHaveValue('Local draft')
      await expect(page.locator('html')).not.toHaveAttribute('data-mics')
      expect(
        [...studioCalls, ...server.calls].filter((c) => ['prompt.submit', 'file.attach'].includes(c.method)),
      ).toEqual([])
    },
  )
})

test('Shortcuts asks the selected Bot, returns its reply and leaves unrelated draft content alone', async ({
  hq: { app, page, server, dir },
}) => {
  await jasper(page)
  await page.locator('#composer').fill('Leave this message here.')
  const { go, pick, run } = caller(app)
  const bot = await pick()
  const folder = join(dir, 'HQBot-Share-' + randomUUID())
  await mkdir(folder)
  const message = 'Compare these samples.'
  const archive = await shareFile(folder, message, [{ name: 'Size.txt', data: 'A4' }])
  const result = await go('ask', { bot, message, archive, wait: true })
  expect(result.text).toContain('Received')
  await expect(page.locator('#composer')).toHaveValue('Leave this message here.')
  const calls = server.calls.filter((c) => c.method === 'prompt.submit')
  expect(calls).toHaveLength(1)
  expect(JSON.stringify(calls)).toContain(message)
  expect(JSON.stringify(calls)).not.toContain('Leave this message')
  await expect(page.getByRole('button', { name: 'Remove Size.txt' })).toHaveCount(0)
  const stale = JSON.parse(bot)
  stale[0] = 'different-account'
  expect((await run('ask', { bot: JSON.stringify(stale), message })).error).toMatch(/selection changed/)
  expect(server.calls.filter((c) => c.method === 'prompt.submit')).toHaveLength(1)
})

test('Open, Favorites and New Chat validate their target, project and send choice', async ({
  hq: { page, app, server },
}) => {
  await jasper(page)
  const { go, pick, run } = caller(app)
  server.projectLists.set('jasper', [
    { id: 'press-1', name: 'Print studies', primary_path: '/fixture/press' },
    { id: 'gone', name: 'Archive', archived: true },
  ])
  const bot = await pick()
  const projects = (await go('projects')).choices!
  expect(projects.map((p) => p.name)).toEqual(['Print studies'])
  const project = projects[0].id
  await go('favorites')
  await expect(page.getByRole('main', { name: 'Favorites' })).toBeVisible()
  await go('open', { bot })
  await expect(page.locator('.chat-title')).toContainText('Jasper')
  const other = await pick('atlas')
  expect((await run('newChat', { bot: other, project })).error).toMatch(/Choose a project/)
  await go('newChat', { bot, project, message: 'Inspect this proof.', send: false })
  await expect(page.locator('#composer')).toHaveValue('Inspect this proof.')
  expect((await run('newChat', { bot, project, message: 'Overwrite.', send: true })).error).toMatch(
    /unsent draft/,
  )
  await expect(page.locator('#composer')).toHaveValue('Inspect this proof.')
  expect(server.calls.filter((c) => c.method === 'prompt.submit')).toHaveLength(0)
  await go('newChat', { bot: other, message: 'Summarize the proof.', send: true })
  expect(server.calls.filter((c) => c.method === 'prompt.submit')).toHaveLength(1)
  expect((await run('newChat', { bot, project })).error).toMatch(/unsent draft/)
  await expect(page.locator('.chat-title')).toContainText('Atlas')
})

test('Native Share keeps focus and drafts when Shortcuts tries to open another destination', async ({
  hq: { page, app, server, dir },
}) => {
  await jasper(page)
  await fakeInput(page)
  const { run, go, pick } = caller(app)
  const original = await pick()
  const bot = await pick('atlas')
  const prompt = page.locator('#composer')
  await prompt.fill('Keep this in Jasper')
  const path = await nativeShareFile(dir)
  await app.evaluate(
    ({ app }, path) => app.emit('open-file', { preventDefault() {} } as Electron.Event, path),
    path,
  )
  const review = page.getByRole('dialog', { name: 'Share with a Bot' })
  const message = review.getByRole('textbox', { name: 'Message', exact: true })
  await expect(message).toHaveValue('Choose linen\nhttps://example.test/paper')
  await message.focus()
  for (const command of ['open', 'memo', 'talk', 'newChat', 'favorites'] as const) {
    const args = command === 'favorites' ? {} : { bot }
    expect((await run(command, args)).error).toMatch(/Finish the current action/)
    await expect(message).toBeFocused()
  }
  await expect(review.getByText('Sent without location or camera details')).toBeVisible()
  await expect(review.locator('.share-thumb img').first()).toBeVisible()
  await review.getByRole('button', { name: 'Bot Chat Atlas' }).click()
  await expect(review.getByRole('button', { name: 'Open draft' })).toBeEnabled()
  await review.getByRole('button', { name: 'Open draft' }).press('Enter')
  await expect(review).toHaveCount(0)
  await expect(page.locator('.chat-title')).toContainText('Atlas')
  await expect(prompt).toHaveValue('Choose linen\nhttps://example.test/paper')
  for (const name of ['Study.jpg', 'Proof.txt'])
    await expect(page.getByRole('button', { name: 'Remove ' + name })).toBeVisible()
  expect((await run('memo', { bot })).error).toMatch(/unsent draft/)
  await expect(page.locator('html')).toHaveAttribute('data-live', '0')
  await go('favorites')
  await expect(page.getByRole('main', { name: 'Favorites' })).toBeVisible()
  await go('open', { bot: original })
  await expect(prompt).toHaveValue('Keep this in Jasper')
  expect(server.calls.filter((c) => ['prompt.submit', 'file.attach'].includes(c.method))).toHaveLength(0)
})

test('New Chat refuses a removed project and stale saved Bots without switching or sending', async ({
  hq: { page, app, server },
}) => {
  await jasper(page)
  await fakeInput(page)
  const { go, pick, run } = caller(app)
  const bot = await pick('atlas')
  const prompt = page.locator('#composer')
  await prompt.fill('Leave this draft alone')
  server.projectLists.set('atlas', [{ id: 'old', name: 'Proofs' }])
  const project = (await go('projects')).choices![0].id
  server.projectLists.set('atlas', [{ id: 'new', name: 'Proofs' }])
  expect((await run('newChat', { bot, project, send: false })).error).toMatch(/available project/)
  const stale = JSON.parse(bot)
  stale[3] = 'removed-profile'
  for (const id of [JSON.stringify(stale), 'EPOCH-A:bot:ios-direct::atlas', 'Atlas']) {
    expect((await run('open', { bot: id })).error).toMatch(/selection changed/)
    expect((await run('memo', { bot: id })).error).toMatch(/selection changed/)
  }
  await expect(page.locator('.chat-title')).toContainText('Jasper')
  await expect(prompt).toHaveValue('Leave this draft alone')
  await go('newChat', { bot, message: 'Review only', send: false })
  await expect(prompt).toHaveValue('Review only')
  expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
})

test('Voice shortcuts use only the selected Bot and release the synthetic microphone on cancellation', async ({
  hq: { page, app, server },
}) => {
  await jasper(page)
  await fakeInput(page)
  const { go, pick } = caller(app)
  const bot = await pick()
  await go('talk', { bot })
  const doc = page.locator('html')
  await expect(page.getByRole('group', { name: 'Voice chat', exact: true })).toContainText('Listening')
  await expect(doc).toHaveAttribute('data-live', '1')
  await page.getByRole('button', { name: 'End call' }).click()
  await expect(doc).toHaveAttribute('data-live', '0')
  await go('memo', { bot })
  const dialog = page.getByRole('dialog', { name: 'Voice memo' })
  await expect(dialog).toBeVisible()
  await expect(doc).toHaveAttribute('data-live', '1')
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(doc).toHaveAttribute('data-live', '0')
  expect(server.calls.filter((c) => c.method === 'prompt.submit')).toHaveLength(0)
})

test.describe('Tasks shortcuts', () => {
  test.use({ withTasks: true })
  test.skip(!hasTasks, 'Requires installed Tasks')
  test('timed repeats keep the Shortcut’s calendar after another client completes them', async ({
    hq: { page, app, dir },
  }) => {
    await jasper(page)
    const { go } = caller(app)
    const title = 'Check paper every morning'
    await go('addTask', {
      title,
      who: 'me',
      repeat: 'daily',
      due: '2027-03-13T09:15:00-06:00',
      timezone: 'America/Chicago',
    })
    const read = async () =>
      (await page.evaluate(() => window.hq.call('tasks', { profile: 'default' }))).tasks.find(
        (item) => item.title === title,
      )!
    const created = await read()
    expect(created.due).toBe('2027-03-13T09:15:00-06:00')
    addonTask(join(dir, '.hermes'), created.id, { status: 'done' })
    expect((await read()).due).toBe('2027-03-14T09:15:00-05:00')
    await go('completeTask', { name: title })
    expect((await read()).due).toBe('2027-03-15T09:15:00-05:00')
  })
  test('Add, Get and Complete Task use the same lists and reject ambiguous names', async ({
    hq: { page, app },
  }) => {
    await jasper(page)
    const { go, pick, run } = caller(app)
    const bot = await pick()
    const title = 'Call the print studio'
    await go('addTask', {
      bot,
      who: 'together',
      title,
      list: 'Design',
      priority: 1,
      tags: ['press'],
      notes: 'Bring paper.',
    })
    await go('addTask', { title: 'Call the print studio manager', who: 'me' })
    expect((await go('getTasks', { view: 'all', query: 'Call the print' })).values).toHaveLength(2)
    expect((await go('getTasks', { view: 'inbox', query: 'Call the print' })).values).toEqual([
      'Call the print studio manager',
    ])
    expect((await run('completeTask', { name: 'call the print' })).error).toMatch(/More than one/)
    expect((await go('completeTask', { name: title })).text).toEqual(title)
    expect((await go('getTasks', { view: 'all', query: 'Call the print' })).values).toEqual([
      'Call the print studio manager',
    ])
  })
})

test('Run Job uses an exact schedule and refuses a changed selection before queuing it', async ({
  hq: { app, page, dir },
}) => {
  test.skip(!localSource(), 'Requires the installed scheduler')
  await jasper(page)
  const { go, run } = caller(app)
  const fields = {
    name: 'Proof update',
    schedule: '0 8 * * 1',
    prompt: 'Report on reviews. '.repeat(30).trim(),
    deliver: 'inbox',
    model: 'studio',
    provider: 'fixture',
  }
  const id = await page.evaluate(
    async (fields) =>
      (await window.hq.call('jobDetails', { profile: 'jasper', action: 'create', fields })).id!,
    fields,
  )
  const selection = async () => (await go('jobs')).choices!.find((c) => c.name === fields.name)!.id
  const original = await selection()
  expect(original).not.toContain('Report on reviews')
  const cron = join(dir, '.hermes', 'profiles', 'jasper', 'cron')
  const output = join(cron, 'output', id)
  await mkdir(output, { recursive: true })
  await writeFile(join(output, '2025-02-04_05-45-00.md'), 'Earlier report')
  await page.evaluate(
    async ({ id, prompt }) => {
      const { revision } = await window.hq.call('jobDetails', { profile: 'jasper', action: 'get', id })
      await window.hq.call('jobDetails', {
        profile: 'jasper',
        action: 'update',
        id,
        expected: revision!,
        fields: { prompt },
      })
    },
    { id, prompt: fields.prompt + ' Follow up on new requests.' },
  )
  expect((await run('runJob', { job: original, wait: false })).error).toMatch(/schedule changed/)
  const job = await selection()
  expect(job).not.toEqual(original)
  const store = join(cron, 'jobs.json')
  const previous = await readFile(store, 'utf8')
  const database = JSON.parse(previous)
  const paused = database.jobs.find((row: { id: string }) => row.id === id)
  Object.assign(paused, { enabled: false, state: 'paused', paused_reason: 'User request' })
  await writeFile(store, JSON.stringify(database))
  // The fixture has no running scheduler. Never queue a future run by
  // re-enabling the schedule when an immediate, single run isn't possible.
  expect((await run('runJob', { job, wait: false })).error).toMatch(/keeping its schedule paused/)
  const unchanged = JSON.parse(await readFile(store, 'utf8')).jobs.find(
    (row: { id: string }) => row.id === id,
  )
  expect(unchanged).toMatchObject({ enabled: false, state: 'paused', paused_reason: 'User request' })
  expect(unchanged.manual_run_at).toBeFalsy()
  await writeFile(store, previous)
  const pending = run('runJob', { job, wait: true })
  await expect
    .poll(
      async () => {
        const file = JSON.parse(await readFile(join(cron, 'jobs.json'), 'utf8'))
        return file.jobs.find((row: { id: string }) => row.id === id)?.manual_run_at
      },
      { timeout: 9000 },
    )
    .toBeTruthy()
  const now = new Date()
  const date = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)
  const stamp = date.replace('T', '_').replaceAll(':', '-')
  await writeFile(join(output, stamp + '.md'), 'New proof report')
  expect(await pending).toMatchObject({ result: { text: 'New proof report' } })
  expect((await run('runJob', { job, wait: false })).error).toMatch(/already been requested/)
})

test('Apple Shortcuts prefers the configured Bot independently of Command N and ignores a hidden default', async ({
  hq: { page, app, server },
}) => {
  await jasper(page)
  const { go, pick } = caller(app)
  const atlas = await pick('atlas')
  const jasperID = await pick('jasper')
  expect((await go('bots')).preferred).toBeUndefined()
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  const search = page.getByRole('combobox')
  await search.fill('Bot for Apple Shortcuts')
  await search.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true })
  await panel.getByLabel('Bot for Apple Shortcuts', { exact: true }).selectOption('atlas')
  await panel.getByLabel('Bot for new chats', { exact: true }).selectOption('jasper')
  await page.keyboard.press('Escape')
  expect((await go('bots')).preferred).toBe(atlas)
  await go('open', { bot: jasperID })
  await expect(page.locator('.chat-title')).toContainText('Jasper')
  await page.locator('.bot-button[data-profile="atlas"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Hide from Bots', exact: true }).click()
  expect((await go('bots')).preferred).toBeUndefined()
  expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
})

test.describe('A reminder from Siri', () => {
  test.use({ withAgent: false, withTasks: 'sample' })
  test('is filed in one of your lists, reads back, and survives a photo that can’t be added', async ({ hq: { page, app, dir } }) => {
    await jasper(page)
    const { go } = caller(app)
    const gateway = (await run(app)).preferred!
    expect((await go('taskLists', { gateway })).choices).toEqual([{ id: 'design', name: 'Design', detail: '' }])
    const folder = join(dir, 'HQBot-Share-' + randomUUID())
    await mkdir(folder)
    const archive = await shareFile(folder, 'Order linen', [{ name: 'Swatch.txt', data: 'A4' }])
    const made = await go('addTask', { gateway, title: 'Order linen', who: 'me', list: 'design', due: '2027-07-02T09:00:00-05:00', priority: 1, message: 'Order linen', archive })
    expect(made.text).toBe('Order linen')
    expect(made.tasks).toMatchObject([{ title: 'Order linen', due: '2027-07-02T09:00:00-05:00', flagged: true, done: false }])
    // The sample gateway keeps no files.
    await expect(page.getByText('The task was added without Swatch.txt.')).toBeVisible()
    const id = made.tasks![0].id
    expect((await go('taskDetails', { gateway, ids: [id, 'missing'] })).tasks!.map((task) => task.title)).toEqual(['Order linen'])
  })
})
const run = (app: ElectronApplication) => app.evaluate(async () => {
  const { testShortcut } = globalThis as unknown as { testShortcut: (command: string, args: object) => Promise<{ result: ShortcutResult }> }
  return (await testShortcut('gateways', {})).result
})
