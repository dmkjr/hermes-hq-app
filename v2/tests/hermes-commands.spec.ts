import { test, expect, jasper, authorityHistory } from './support/fixture'

test.use({ withAgent: true })

test('Hermes offers commands at the caret and never runs a selection on completion', async ({
  hq: { server, page, resize },
}) => {
  const answer = server.answer.bind(server)
  server.answer = (profile, method, p) => {
    if (method === 'complete.slash')
      return { items: [{ text: 'studio', display: 'Studio', meta: 'Local' }], replace_from: 7 }
    if (method === 'commands.catalog')
      return {
        pairs: [
          ['/notes', 'Notes'],
          ['/model', 'Set model'],
          ['/motion', 'Other skill'],
          ['/stale', 'Removed'],
          ['/btw', 'Ask'],
        ],
        skills: { '/notes': {}, '/motion': {} },
        canon: { '/mc': '/model' },
        retired: { '/stale': 'Removed' },
      }
    return answer(profile, method, p)
  }
  await jasper(page)
  await resize(520, 540)
  const box = page.locator('#composer')
  const list = page.getByRole('listbox', { name: 'Hermes commands' })
  await box.fill('/')
  await expect(list).toBeVisible()
  await expect(list).not.toContainText('/stale')
  await box.press('Enter')
  await expect(page.getByLabel('Search chat commands')).toBeVisible()
  await page.keyboard.press('Escape')
  await box.fill('/mo')
  await expect(list.getByRole('option')).toHaveCount(2)
  await box.press('ArrowDown')
  await expect(list.getByRole('option', { selected: true })).toContainText('/motion')
  await box.press('ArrowUp')
  await box.press('Enter')
  await expect(box).toHaveValue('/model ')
  await box.fill('/model st')
  await expect(list).toContainText('Studio')
  await box.press('Tab')
  await expect(box).toHaveValue('/model studio ')
  await box.fill('/mc')
  await expect(list).toContainText('Alias for /model')
  await box.press('Escape')
  await expect(list).toHaveCount(0)
  await box.fill('🍋 Use /no later')
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(10, 10))
  await expect(list.getByRole('option')).toHaveCount(1)
  await box.press('Tab')
  await expect(box).toHaveValue('🍋 Use /notes later')
  await expect.poll(() => box.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(13)
  await box.fill('https://example.org/no')
  await expect(list).toHaveCount(0)
  await box.fill('/btw keep this private')
  await box.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(
    server.calls
      .filter((c) => c.method === 'complete.slash')
      .every((c) => c.params.text.startsWith('/model')),
  ).toBe(true)
  expect(
    server.calls.some((c) =>
      ['prompt.submit', 'slash.exec', 'prompt.btw', 'command.dispatch'].includes(c.method),
    ),
  ).toBe(false)
})

import type { Page } from '@playwright/test'
import type { Fixture } from './support/fixture'
import { card, item, pinned, seed } from './support/favorites'
import { catalog as modelCatalog } from './support/model-catalog'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

function commands(server: Fixture) {
  const base = server.answer.bind(server)
  const pairs = [
    'goal',
    'btw',
    'bg',
    'notes',
    'context',
    'status',
    'model',
    'title',
    'queue',
    'new',
    'branch',
    'resume',
    'help',
    'stop',
    'yolo',
    'reasoning',
    'tools',
    'reload',
    'fast',
    'insights',
    'toolsets',
    'cron',
    'kanban',
    'curator',
    'compress',
    'plugin',
    'rewrite',
    'alias',
    'request',
  ]
  server.answer = (profile, method, q) => {
    if (method === 'commands.catalog')
      return {
        pairs: pairs.map((n) => ['/' + n, 'Description for ' + n]),
        canon: { '/stats': '/status' },
        retired: { '/gone': 'This command was retired.' },
        skills: { '/notes': {} },
        commands: Object.fromEntries(
          ['goal', 'status', 'cron', 'kanban', 'curator', 'toolsets', 'insights', 'fast'].map((n) => [
            '/' + n,
            { slash_exec: true },
          ]),
        ),
        plugin_commands: { plugin: 'Answer', rewrite: 'Draft', alias: 'Alias', request: 'Prepare' },
      }
    if (method === 'process.stop') return { killed: 2, delegations: 1 }
    if (method === 'prompt.background') return { task_id: 'bg_1' }
    if (method === 'prompt.btw') return { task_id: 'btw_1' }
    if (method === 'tools.show')
      return {
        total: 1,
        sections: [{ name: 'Files', tools: [{ name: 'list', description: 'List workspace files' }] }],
      }
    if (method === 'reload.mcp') return { status: 'ok', message: 'MCP ready.' }
    if (method === 'skills.reload') return { status: 'ok', message: 'Skills ready.' }
    if (method === 'command.dispatch') {
      if (q.name === 'plugin') return { type: 'plugin', output: 'Friday is booked.' }
      if (q.name === 'rewrite')
        return { type: 'prefill', message: 'A draft for the studio', notice: 'Prepared.' }
      if (q.name === 'alias') return { type: 'alias', target: 'plugin' }
      if (q.name === 'request')
        return {
          type: 'send',
          message: 'Private instructions for the fixture model',
          display: '/request',
          notice: 'Review this request.',
        }
    }
    return base(profile, method, q)
  }
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const prompt = (page: Page) => page.locator('#composer')
const dialog = (page: Page) => page.getByRole('dialog').last()
async function review(page: Page, text: string) {
  await prompt(page).fill(text)
  await prompt(page).press('Enter')
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByRole('button', { name: 'Send as plain text' })).toHaveCount(0)
}
async function close(page: Page) {
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
}
const delivered = (server: Fixture) => server.calls.filter((c) => c.method === 'prompt.submit')

test('goal continuation reviews the exact command and sends the prepared turn only once', async ({
  hq: { page, server },
}) => {
  commands(server)
  const base = server.answer.bind(server)
  server.answer = (profile, method, params) => {
    if (method === 'slash.exec')
      return { type: 'send', message: 'Private continuation', goal_resume: 'stamp', notice: 'Goal resumed.' }
    return base(profile, method, params)
  }
  await jasper(page)
  const command = '/goal Continue building'
  await review(page, command)
  await expect(dialog(page).getByLabel('Command instructions')).toHaveValue('Continue building')
  await expect(button(page, 'Resume goal')).toBeEnabled()
  await close(page)
  await expect(prompt(page)).toHaveValue(command)
  expect(server.calls.some((c) => c.method === 'slash.exec')).toBe(false)
  await review(page, '/goal Continue')
  await button(page, 'Resume goal').click()
  await expect(dialog(page)).toContainText('Goal resumed.')
  expect(delivered(server)).toHaveLength(0)
  await button(page, 'Send /goal').click()
  await expect.poll(() => delivered(server).length).toBe(1)
  expect(delivered(server)[0].params).toMatchObject({
    text: 'Private continuation',
    display_kind: 'hidden',
    goal_resume: 'stamp',
  })
  expect(delivered(server)[0].params.api_text).toBeUndefined()
  expect(server.calls.filter((c) => c.method === 'slash.exec').map((c) => c.params)).toEqual([
    { session_id: 'jasper-main', command: '/goal Continue' },
  ])
})

test('full access requires review of the exact Bot and session, Cancel, stale and refusal preserve policy', async ({
  hq: { page, server, resize },
}, info) => {
  modelCatalog(server)
  commands(server)
  const base = server.answer.bind(server)
  let stale = false,
    refused = false
  server.answer = (profile, method, q) => {
    if (method === 'config.get' && q.key === 'yolo' && stale) return { scope: 'session', value: '1' }
    if (method === 'config.set' && refused) throw Error('Access refused by gateway.')
    return base(profile, method, q)
  }
  await jasper(page)
  await resize(520, 500)
  await review(page, '/yolo')
  await button(page, 'Review full access').press('Enter')
  const panel = dialog(page)
  await expect(panel).toContainText('Jasper · jasper-main')
  await expect(panel).toContainText('without asking for approval')
  await button(page, 'Allow full access').focus()
  await panel.screenshot({ path: info.outputPath('access-dark.png'), scale: 'css' })
  await button(page, 'Keep current settings').press('Enter')
  expect(server.calls.filter((c) => c.method === 'config.set')).toHaveLength(0)
  await close(page)
  await expect(prompt(page)).toHaveValue('/yolo')
  await review(page, '/yolo on')
  await button(page, 'Review full access').click()
  stale = true
  await button(page, 'Allow full access').click()
  await expect(panel).toContainText('changed')
  expect(server.calls.filter((c) => c.method === 'config.set')).toHaveLength(0)
  stale = false
  await close(page)
  refused = true
  await review(page, '/yolo')
  await button(page, 'Review full access').click()
  await button(page, 'Allow full access').click()
  await expect(panel).toContainText('Access refused')
  await expect(prompt(page)).toHaveValue('/yolo')
  refused = false
  await button(page, 'Review full access').click()
  await button(page, 'Allow full access').click()
  await expect(panel).toContainText('Full access is on')
  await close(page)
  await expect(prompt(page)).toHaveValue('')
  await review(page, '/yolo off')
  await button(page, 'Review full access').click()
  await button(page, 'Turn off full access').click()
  await expect(panel).toContainText('Full access is off')
  expect(server.calls.filter((c) => c.method === 'config.set').map((c) => [c.profile, c.params])).toEqual(
    ['1', '1', '0'].map((value) => ['jasper', { session_id: 'jasper-main', key: 'yolo', value }]),
  )
  expect(delivered(server)).toHaveLength(0)
  expect(server.calls.some((c) => ['slash.exec', 'command.dispatch'].includes(c.method))).toBe(false)
})

test('Hermes side and background results belong to the original chat through switch, ID rotation, duplicate and reload', async ({
  hq: { page, server, dir },
}) => {
  commands(server)
  await jasper(page)
  await prompt(page).fill('hold main turn')
  await prompt(page).press('Enter')
  await expect.poll(() => server.active.has('jasper-main')).toBe(true)
  await review(page, '/side check Friday')
  await button(page, 'Ask on the side').click()
  await expect(dialog(page)).toContainText('Side question accepted')
  await close(page)
  const results = page.getByRole('region', { name: 'Command results' })
  await expect(results).toContainText('Waiting for a side answer')
  await review(page, '/background check Monday')
  await button(page, 'Start background task').click()
  await expect(dialog(page)).toContainText('Background task accepted')
  await close(page)
  expect(server.active.has('jasper-main')).toBe(true)
  await page.getByTitle('Atlas', { exact: true }).click()
  await prompt(page).fill('Atlas draft')
  server.send('jasper', 'jasper-main', 'btw.complete', { task_id: 'btw_1', text: 'Friday at noon.' })
  server.send('jasper', 'jasper-alternate', 'background.complete', {
    task_id: 'bg_1',
    text: 'Monday at nine.',
  })
  server.send('jasper', 'jasper-main', 'background.complete', {
    task_id: 'bg_1',
    text: 'Duplicate must not render.',
  })
  server.complete('jasper', 'Main turn finished.')
  await expect
    .poll(() =>
      page.evaluate(() => window.hq.call('commandHistory', { profile: 'jasper', sid: 'jasper-main' })),
    )
    .toMatchObject([
      { text: 'Monday at nine.', state: 'done' },
      { text: 'Friday at noon.', state: 'done' },
    ])
  await expect(results).toHaveCount(0)
  await expect(prompt(page)).toHaveValue('Atlas draft')
  await page.getByTitle('Jasper', { exact: true }).click()
  await expect(results).toContainText('Monday at nine.')
  await page.reload()
  await button(page, 'Earlier results (1)').click()
  await results.locator('summary').last().click()
  await expect(results.getByText('Friday at noon.')).toBeVisible()
  await expect(results).not.toContainText('Duplicate')
  await expect(page.locator('.chat')).toContainText('Main turn finished.')
  expect(delivered(server).map((c) => c.params.text)).toEqual(['hold main turn'])
  expect(
    server.calls.filter((c) => ['prompt.background', 'prompt.btw'].includes(c.method)).map((c) => c.params),
  ).toEqual([
    { session_id: 'jasper-main', text: 'check Friday' },
    { session_id: 'jasper-main', text: 'check Monday' },
  ])
  expect((await readFile(join(dir, 'command-history.bin'))).includes('Friday at noon.')).toBe(false)
})

test('plugin output, alias review, draft-only prefill and a single explicit model request stay separate', async ({
  hq: { page, server },
}) => {
  commands(server)
  await jasper(page)
  await review(page, '/alias Friday')
  await button(page, 'Run /alias').click()
  await expect(dialog(page)).toContainText('Review this command')
  await expect(dialog(page).getByLabel('Command instructions')).toHaveValue('Friday')
  await button(page, 'Run /plugin').click()
  await expect(dialog(page).locator('.report')).toHaveText('Friday is booked.')
  await close(page)
  await review(page, '/rewrite Friday')
  await button(page, 'Run /rewrite').click()
  await button(page, 'Use draft').click()
  await expect(prompt(page)).toHaveValue('A draft for the studio')
  await review(page, '/request')
  await button(page, 'Run /request').click()
  await expect(dialog(page)).toContainText('Review this request.')
  expect(delivered(server)).toHaveLength(0)
  await button(page, 'Send /request').click()
  await expect.poll(() => delivered(server).length).toBe(1)
  expect(delivered(server)[0].params).toMatchObject({
    text: '/request',
    api_text: 'Private instructions for the fixture model',
  })
  await expect(page.locator('body')).not.toContainText('Private instructions')
  expect(server.calls.filter((c) => c.method === 'command.dispatch').map((c) => c.params.name)).toEqual([
    'alias',
    'plugin',
    'rewrite',
    'request',
  ])
})

test('compression must be previewed again after a chat change and reports remain available in chat', async ({
  hq: { page, server },
}) => {
  commands(server)
  await jasper(page)
  await review(page, '/stats')
  await button(page, 'Run /stats').click()
  await expect(dialog(page).locator('.report')).toContainText('2,741 tokens')
  await close(page)
  await expect(page.locator('.command-results')).toContainText('2,741 tokens')
  await review(page, '/compact keep Friday')
  await expect(dialog(page).getByLabel('Compression focus')).toHaveValue('keep Friday')
  await expect(dialog(page)).toContainText('Summarize three messages')
  server.sessionRevisions.set('jasper-main', 2)
  await button(page, 'Confirm compression').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('body')).toContainText('Preview compression again')
  await review(page, '/compact keep Friday')
  await expect(dialog(page)).toContainText('Summarize three messages')
  await button(page, 'Confirm compression').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.command-results')).toContainText('completed the compression')
  expect(
    server.calls.filter((c) => c.method === 'session.mutate').map((c) => c.params.payload.preview),
  ).toEqual([true, true, false])
  expect(delivered(server)).toHaveLength(0)
})

test('local command aliases open editable new drafts, help and filtered history without replacing another draft', async ({
  hq: { page, server },
}) => {
  commands(server)
  await jasper(page)
  for (const alias of ['/help model', '/commands model']) {
    await review(page, alias)
    await button(page, 'Browse commands').click()
    const search = page.getByLabel('Search chat commands')
    await expect(search).toHaveValue('model')
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await close(page)
    await expect(prompt(page)).toHaveValue('')
  }
  for (const alias of ['/sessions', '/switch', '/resume']) {
    await review(page, alias + ' search Friday')
    await dialog(page).getByRole('button', { name: 'Chat history', exact: true }).click()
    const history = page.getByRole('dialog', { name: 'Chat history' })
    await expect(history.getByRole('combobox')).toHaveValue('Friday')
    await history.getByRole('button', { name: 'Back to chat' }).click()
    await expect(history).toHaveCount(0)
  }
  for (const alias of ['/new', '/clear', '/reset']) {
    await review(page, alias + ' Prepare notes')
    await dialog(page).getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(prompt(page)).toHaveValue('Prepare notes')
    await page.getByTitle('Jasper', { exact: true }).click()
    await expect(prompt(page)).toHaveValue('')
    await review(page, '/new Conflicting draft')
    await dialog(page).getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(page.getByText(/has an unsent new chat/)).toBeVisible()
    await close(page)
    await expect(prompt(page)).toHaveValue('/new Conflicting draft')
    await review(page, '/new')
    await dialog(page).getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(prompt(page)).toHaveValue('Prepare notes')
    await prompt(page).fill('')
    await page.getByTitle('Jasper', { exact: true }).click()
    await expect(page.locator('.chat .message')).toHaveCount(13)
  }
  expect(delivered(server)).toHaveLength(0)
  expect(server.calls.some((c) => c.method === 'session.create')).toBe(false)
})

test('name a new chat with /title and keep a title-only draft safe from /new text', async ({
  hq: { page, server },
}) => {
  commands(server)
  await jasper(page)
  const open = async (command: string) => {
    await review(page, command)
    await dialog(page).getByRole('button', { name: 'New chat', exact: true }).click()
  }
  await open('/new')
  await expect(prompt(page)).toHaveValue('')
  await review(page, '/title Friday review')
  await dialog(page).getByRole('button', { name: 'Rename chat' }).click()
  await expect(dialog(page)).toContainText('Chat renamed')
  await close(page)
  await expect(page.locator('.chat .chat-name')).toHaveText('Friday review')
  await expect(prompt(page)).toHaveValue('')
  await page.getByTitle('Jasper', { exact: true }).click()
  await open('/new Unrelated notes')
  await expect(page.getByText(/has an unsent new chat/)).toBeVisible()
  await close(page)
  await expect(prompt(page)).toHaveValue('/new Unrelated notes')
  await open('/new')
  await expect(page.locator('.chat .chat-name')).toHaveText('Friday review')
  await expect(prompt(page)).toHaveValue('')
  expect(server.calls.some(c => ['session.create', 'session.mutate', 'prompt.submit'].includes(c.method))).toBe(false)
})

test('branch and fork name a separate session, title cannot overwrite the Bot chat', async ({
  hq: { page, server },
}) => {
  commands(server)
  await jasper(page)
  await review(page, '/title Sample')
  await expect(dialog(page)).toContainText('The main chat uses the Bot’s name')
  await expect(dialog(page).getByRole('button', { name: 'Rename chat' })).toHaveCount(0)
  await close(page)
  for (const [i, name] of ['branch', 'fork'].entries()) {
    const title = 'Friday review ' + i
    await review(page, '/' + name + ' ' + title)
    await dialog(page).getByRole('button', { name: 'Branch chat' }).click()
    await expect(page.locator('.chat-name')).toContainText(title)
    await expect(prompt(page)).toHaveValue('')
    await review(page, '/title Bot Chat')
    await dialog(page).getByRole('button', { name: 'Rename chat' }).click()
    await expect(dialog(page)).toContainText('Choose another chat title')
    await expect(prompt(page)).toHaveValue('/title Bot Chat')
    await close(page)
    await review(page, '/title Renamed review ' + i)
    await dialog(page).getByRole('button', { name: 'Rename chat' }).click()
    await expect(dialog(page)).toContainText('Chat renamed')
    await close(page)
    await expect(page.locator('.chat-name')).toContainText('Renamed review ' + i)
    await button(page, 'Back to Jasper').click()
    await expect(prompt(page)).toHaveValue('')
  }
  expect(server.calls.filter((c) => c.method === 'session.mutate').map((c) => c.params.operation)).toEqual([
    'branch',
    'rename',
    'branch',
    'rename',
  ])
  expect(delivered(server)).toHaveLength(0)
})

test('reviewed stop affects only processes in this chat and holds a running reply’s queue', async ({
  hq: { page, server },
}) => {
  commands(server)
  await jasper(page)
  const stop = () => dialog(page).getByRole('button', { name: 'Stop work in this chat' })
  const requests = () => server.calls.filter((c) => ['session.interrupt', 'process.stop'].includes(c.method))
  const answer = server.answer.bind(server)
  server.answer = (profile, method, params) => {
    const result = answer(profile, method, params)
    return method === 'session.interrupt' ? { hold_stored: false } : result
  }
  await review(page, '/stop')
  await expect(dialog(page)).toContainText('Jasper · jasper-main')
  await close(page)
  expect(requests()).toHaveLength(0)
  await review(page, '/stop')
  await stop().click()
  await expect(dialog(page)).toContainText('Processes stopped · 2')
  await close(page)
  expect(requests().map((c) => c.method)).toEqual(['process.stop'])
  await prompt(page).fill('hold the main chat')
  await prompt(page).press('Enter')
  await expect.poll(() => server.active.has('jasper-main')).toBe(true)
  await review(page, '/stop')
  await stop().click()
  await expect(dialog(page)).toContainText('Stop requested for this reply')
  await expect(dialog(page)).toContainText('They may send if Hermes restarts.')
  await close(page)
  expect(requests().map((c) => c.method)).toEqual(['process.stop', 'session.interrupt', 'process.stop'])
  expect(requests().every((c) => c.profile === 'jasper' && c.params.session_id === 'jasper-main')).toBe(true)
  expect(requests()[1].params.hold_queue).toBe(true)
  expect(delivered(server).map((c) => c.params.text)).toEqual(['hold the main chat'])
})

test('queue aliases distinguish controls from messages, wait for submission, and accept one message across idle transitions', async ({
  hq: { page, server },
}) => {
  commands(server)
  await jasper(page)
  await review(page, '/q clear')
  await expect(dialog(page)).toContainText('The queue is empty')
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  await expect(prompt(page)).toHaveValue('')
  for (const arg of ['move -1 2', 'edit 0', 'flush', '/yolo on']) {
    await review(page, '/queue ' + arg)
    await expect(dialog(page)).toContainText('No message was sent')
    await close(page)
  }
  await prompt(page).fill('hold main reply')
  await prompt(page).press('Enter')
  await expect.poll(() => server.active.has('jasper-main')).toBe(true)
  await review(page, '/q list our Thursday meetings')
  await dialog(page).getByRole('button', { name: 'Queue message' }).click()
  await expect(page.locator('.queue')).toContainText('list our Thursday meetings')
  await review(page, '/queue list')
  await expect(dialog(page).locator('.queue')).toContainText('list our Thursday meetings')
  await dialog(page).getByRole('button', { name: 'Cancel queued message' }).click()
  await expect(dialog(page)).toContainText('The queue is empty')
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  await review(page, '/queue Ask once')
  server.complete('jasper', 'Main reply done.')
  const send = dialog(page).getByRole('button', { name: 'Send message' })
  await expect(send).toBeEnabled()
  await send.click()
  await expect.poll(() => delivered(server).length).toBe(3)
  expect(delivered(server).map((c) => [c.params.text, !!c.params.queued])).toEqual([
    ['hold main reply', false],
    ['list our Thursday meetings', true],
    ['Ask once', false],
  ])
  expect(server.calls.filter((c) => c.method === 'prompt.cancel')).toHaveLength(1)
})

test('gateway report, tools and reload commands respect supported verbs and fresh server permissions', async ({
  hq: { page, server },
}) => {
  commands(server)
  const base = server.answer.bind(server)
  let deny = false
  server.answer = (profile, method, q) => {
    if (method === 'commands.catalog' && deny)
      return { pairs: [['/cron', 'Scheduled jobs']], commands: { '/cron': { slash_exec: false } } }
    return base(profile, method, q)
  }
  await jasper(page)
  for (const [command, action, response] of [
    ['/tools list', 'Run /tools', 'List workspace files'],
    ['/reload skills', 'Reload skills', 'Skills ready.'],
    ['/reload mcp', 'Reload mcp', 'MCP ready.'],
    ['/fast status', 'Run /fast', '2,741 tokens'],
    ['/insights 7', 'Run /insights', '2,741 tokens'],
    ['/toolsets', 'Run /toolsets', '2,741 tokens'],
    ['/cron list', 'Run /cron', '2,741 tokens'],
    ['/kanban stats', 'Run /kanban', '2,741 tokens'],
    ['/curator status', 'Run /curator', '2,741 tokens'],
  ]) {
    await review(page, command)
    await dialog(page).getByRole('button', { name: action, exact: true }).click()
    await expect(dialog(page).locator('.report')).toContainText(response)
    await close(page)
    await expect(prompt(page)).toHaveValue('')
  }
  for (const command of [
    '/cron run now',
    '/kanban move draft done',
    '/curator run',
    '/reload all',
    '/tools disable',
    '/fast drop',
  ]) {
    await review(page, command)
    await expect(dialog(page).getByRole('alert')).toBeVisible()
    await expect(dialog(page).getByRole('button', { name: /^Run \/|^Reload / })).toHaveCount(0)
    await close(page)
  }
  await review(page, '/cron list')
  await expect(button(page, 'Run /cron')).toBeEnabled()
  deny = true
  await button(page, 'Run /cron').click()
  await expect(dialog(page)).toContainText('doesn’t allow')
  await expect(prompt(page)).toHaveValue('/cron list')
  expect(server.calls.filter((c) => c.method === 'slash.exec').map((c) => c.params.command)).toEqual([
    '/fast status',
    '/insights 7',
    '/toolsets',
    '/cron list',
    '/kanban stats',
    '/curator status',
  ])
  expect(server.calls.filter((c) => c.method === 'reload.mcp').map((c) => c.params)).toEqual([
    { session_id: 'jasper-main', confirm: true },
  ])
  expect(delivered(server)).toHaveLength(0)
})

test('model selection, reasoning and reset distinguish the current chat from the default Bot', async ({
  hq: { page, server },
}) => {
  modelCatalog(server)
  commands(server)
  await jasper(page)
  const mutations = () =>
    server.calls.filter((c) => c.method === 'session.mutate' && c.params.operation === 'model')
  const writes = () => server.calls.filter((c) => c.method === 'profiles.configure' && c.params.model)
  await review(page, '/model review --provider fixture --reasoning high')
  await button(page, 'Review chat model').click()
  const model = page.getByRole('dialog', { name: 'Model', exact: true })
  await expect(model.getByRole('button', { name: 'review', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(model.getByRole('radio', { name: 'High', exact: true })).toBeChecked()
  await model.getByRole('button', { name: 'Apply changes' }).click()
  await expect(model).toContainText('This model costs more')
  expect(writes()).toHaveLength(0)
  await model.getByRole('button', { name: 'Confirm' }).click()
  await expect(model).toHaveCount(0)
  await expect(prompt(page)).toHaveValue('')
  expect(mutations()).toHaveLength(2)
  expect(mutations()[1].params.payload).toMatchObject({
    provider: 'fixture',
    model: 'review',
    reasoning: 'high',
  })
  await review(page, '/model reset')
  await button(page, 'Restore Bot model').click()
  await expect(dialog(page)).toContainText('Restored the Bot model')
  await close(page)
  expect(mutations().at(-1)?.params.payload.model).toBe('reset')
  for (const [request, error] of [
    ['review --provider absent', 'provider is unavailable'],
    ['other-model', 'model is unavailable'],
    ['review --reasoning max', 'does not offer the requested effort'],
  ]) {
    await review(page, '/model ' + request)
    await button(page, 'Review chat model').click()
    await expect(model).toContainText(error)
    await expect(model.getByRole('button', { name: 'Use model' })).toBeDisabled()
    await model.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(model).toHaveCount(0)
    await expect(prompt(page)).toHaveValue('/model ' + request)
  }
  await review(page, '/model draft --provider fixture --global')
  await button(page, 'Review Bot model').click()
  const global = page.getByRole('dialog', { name: 'Bot model', exact: true })
  await expect(global).toContainText('Jasper · Hermes profile')
  await expect(global.getByRole('button', { name: 'draft', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await global.getByRole('button', { name: 'Save model' }).click()
  await expect(global).toHaveCount(0)
  expect(writes().map((c) => [c.params.name, c.params.model])).toEqual([['jasper', 'draft']])
  expect(mutations()).toHaveLength(3)
  for (const [arg, scope] of [
    ['high', 'this chat'],
    ['low --global', 'Jasper'],
    ['hide', 'Jasper'],
  ]) {
    await review(page, '/reasoning ' + arg)
    await button(page, 'Apply to ' + scope).click()
    await expect(dialog(page).locator('.report')).toContainText('reasoning')
    await close(page)
  }
  const changed = server.calls.filter((c) => c.method === 'config.set' && c.params.key === 'reasoning')
  expect(changed.map((c) => [c.params.scope, c.params.value, c.params.session_id])).toEqual([
    ['session', 'high', 'jasper-main'],
    ['global', 'low', 'jasper-main'],
    ['global', 'hide', 'jasper-main'],
  ])
  expect(delivered(server)).toHaveLength(0)
})

test('a saved status alias shows its report and a saved access command still requires review without taking the draft', async ({
  hq: { page, server },
}) => {
  modelCatalog(server)
  commands(server)
  await jasper(page)
  await prompt(page).fill('/yolo on')
  await seed(page, [
    item('slash-command', 'Status check', { command: '/stats' }),
    item('slash-command', 'Review access', { command: '/yolo on' }),
    item('send', 'Plain message', { message: '/yolo', flag: false }),
  ])
  const play = async (name: string) => {
    await card(page, name).getByRole('button', { name, exact: true }).click()
    await dialog(page).getByRole('button', { name: 'Continue', exact: true }).click()
  }
  await play('Status check')
  await expect(page.getByRole('region', { name: 'Command results' })).toContainText('2,741 tokens')
  await expect(prompt(page)).toHaveValue('/yolo on')
  await pinned(page)
  await play('Review access')
  await button(page, 'Review full access').click()
  await expect(dialog(page)).toContainText('Jasper · jasper-main')
  await button(page, 'Keep current settings').click()
  await close(page)
  await expect(prompt(page)).toHaveValue('/yolo on')
  await pinned(page)
  await card(page, 'Plain message').getByRole('button', { name: 'Plain message', exact: true }).click()
  await dialog(page).getByRole('button', { name: 'Send', exact: true }).click()
  await expect(card(page, 'Plain message')).toContainText('Review the approval setting')
  expect(
    server.calls.filter((c) => c.method === 'slash.exec').map((c) => [c.profile, c.params.command]),
  ).toEqual([['jasper', '/status']])
  expect(
    server.calls.filter((c) => ['prompt.submit', 'command.dispatch', 'config.set'].includes(c.method)),
  ).toHaveLength(0)
})

test('a compression no-op reports the unchanged size and never claims a new summary', async ({
  hq: { page, server },
}) => {
  commands(server)
  const answer = server.answer.bind(server)
  server.answer = (profile, method, args) => {
    if (method === 'session.mutate' && args.operation === 'compress' && !args.payload.preview)
      return {
        status: 'noop',
        operation: 'compress',
        session_id: args.session_id,
        summary: { noop: true, token_line: '430 tokens (unchanged)', private_data: 'never show this' },
      }
    return answer(profile, method, args)
  }
  await jasper(page)
  await review(page, '/compress')
  await expect(dialog(page)).toContainText('Summarize')
  await button(page, 'Confirm compression').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.command-results')).toContainText('left the conversation unchanged')
  await expect(page.locator('body')).not.toContainText(/completed the compression|never show this/)
  expect(delivered(server)).toHaveLength(0)
})

for (const retry of [false, true]) test('saved chat command ' + (retry ? '/retry' : '/undo 2') + ' reviews a fenced rewind', async ({
  hq: { page, server, resize },
}) => {
  const rows = server.threads.get('jasper-main')!
  authorityHistory.set(rows, rows)
  await jasper(page)
  await resize(520, 500)
  await page.emulateMedia({ colorScheme: retry ? 'dark' : 'light', reducedMotion: 'reduce' })
  await review(page, retry ? '/retry' : '/undo 2')
  expect(server.calls.filter(c => c.method === 'session.mutate')).toHaveLength(0)
  await button(page, retry ? 'Rewind and retry' : 'Rewind and edit').press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  if (retry) await expect(page.locator('.message .bubble').last()).toHaveText('Received Great. Let’s go with that.')
  else await expect(prompt(page)).toHaveValue('Perfect. What should I bring?')
  expect(server.calls.filter(c => c.method === 'session.mutate')).toMatchObject([
    { params: { operation: 'rewind', expected_revision: 1, expected_generation: 1, payload: { target_message_id: retry ? 12 : 10 } } },
  ])
  expect(delivered(server)).toHaveLength(retry ? 1 : 0)
})
