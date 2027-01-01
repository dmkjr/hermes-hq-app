import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test } from './support/fixture'

// Bots that HQ runs itself, from the first screen to an answer. The model is a small server on this
// computer: nothing is billed and no other app's sign-in is touched.
test.use({ gatewayOffline: true, withAgent: true })

/** What the Bot asks to keep in the skills test. */
const skill = {
  name: 'plant-beans', description: 'Plants beans in a raised bed. Use it when someone asks about beans.',
  instructions: '# Beans\n\n1. Wait for a warm week.\n2. Plant them a thumb deep.\n3. Water in the morning.',
}
type Asked = { path: string; body: string }
async function modelServer() {
  const asked: Asked[] = []
  const server: Server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', () => {
      const path = new URL(request.url!, 'http://127.0.0.1').pathname
      asked.push({ path, body })
      if (path === '/v1/models') {
        response.setHeader('content-type', 'application/json')
        return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
      }
      if (path !== '/v1/chat/completions') {
        response.statusCode = 404
        return response.end('{}')
      }
      response.setHeader('content-type', 'text/event-stream')
      const chunk = (delta: object, finish_reason: string | null = null) =>
        response.write('data: ' + JSON.stringify({
          id: 'reply', object: 'chat.completion.chunk', model: 'garden-7b', choices: [{ index: 0, delta, finish_reason }],
        }) + '\n\n')
      const messages = (JSON.parse(body) as { messages: { role: string; content?: unknown }[] }).messages
      const last = messages.at(-1)!
      if (last.role === 'user' && JSON.stringify(last.content).includes('Save this as a skill')) {
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'save_skill', arguments: JSON.stringify(skill) } }] })
        chunk({}, 'tool_calls')
      } else {
        chunk({ role: 'assistant', content: 'The beans ' })
        chunk({ content: 'go in first.' })
        chunk({}, 'stop')
      }
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    asked,
    prompts: () => asked.filter(({ path }) => path.endsWith('/chat/completions')),
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
const here = process.platform === 'darwin' ? 'this Mac' : 'this computer'
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name })

/** Past the three questions someone with nothing ready gets first. What this computer has is not up to the test. */
async function everyChoice(setup: Locator) {
  const all = setup.getByRole('button', { name: 'All choices' })
  const custom = setup.getByRole('button', { name: /^Custom address/ })
  await expect(all.or(custom)).toBeVisible()
  if (await all.isVisible()) await all.click()
}

test('a first Bot runs on this computer without a gateway, and nothing is sent before the person writes', async ({
  hq: { app, page, resize },
}) => {
  const model = await modelServer()
  try {
    const run = button(page, new RegExp('^Run Bots on ' + here))
    await expect(run).toBeVisible()
    await resize(520, 500)
    await expect(run).toBeInViewport({ ratio: 1 })
    await resize(1200, 800)
    await run.click()
    const setup = page.getByRole('dialog', { name: 'Run Bots on ' + here })
    await everyChoice(setup)
    await setup.getByRole('button', { name: /^Custom address/ }).click()

    // A server that is not there says so and keeps what was typed.
    const address = page.getByRole('dialog', { name: 'Custom address' })
    await address.getByLabel('Name', { exact: true }).fill('Garden server')
    await address.getByLabel('Address', { exact: true }).fill('http://127.0.0.1:9/v1')
    await address.getByRole('button', { name: 'Save' }).click()
    await expect(address.getByRole('alert')).toBeVisible()
    await address.getByLabel('Address', { exact: true }).fill(model.address)
    await address.getByRole('button', { name: 'Save' }).click()

    await expect(setup.getByLabel('Name', { exact: true })).toBeFocused()
    await expect(setup.getByLabel('Model', { exact: true })).toHaveValue('garden-7b')
    await expect(setup.getByRole('radio', { name: 'Ask first' })).toBeChecked()
    await expect(setup.getByRole('button', { name: 'Create Bot' })).toBeDisabled()
    await setup.getByLabel('Name', { exact: true }).fill('Otto')
    const opening = app.waitForEvent('window')
    await setup.getByRole('button', { name: 'Create Bot' }).click()
    const chat = await opening
    await expect(chat.locator('#composer')).toBeVisible()
    await expect(chat.locator('.empty-state h1')).toHaveText('Otto')
    expect(model.prompts()).toHaveLength(0)

    await chat.locator('#composer').fill('What do I plant first?')
    await chat.keyboard.press('Enter')
    await expect(chat.getByText('The beans go in first.')).toBeVisible()
    expect(model.prompts().length).toBeGreaterThan(0)
    await expect(chat.getByText(/OpenClaw|Hermes/)).toHaveCount(0)

    // New Bot uses the same screen in this window.
    await button(chat, 'New Bot').first().click()
    const create = chat.getByRole('dialog', { name: 'New Bot' })
    await create.getByRole('button', { name: 'Back' }).click()
    await create.getByRole('button', { name: /^Garden server/ }).click()
    await create.getByLabel('Name', { exact: true }).fill('Wren')
    await expect(create.getByLabel('Model', { exact: true })).toHaveValue('garden-7b')
    await create.getByRole('button', { name: 'Create Bot' }).click()
    await expect(create).toHaveCount(0)
    await expect(chat.locator('.empty-state h1')).toHaveText('Wren')

    // Deleting keeps the files unless the person says otherwise.
    await chat.locator('.bot-button', { hasText: 'Wren' }).click({ button: 'right' })
    await chat.getByRole('menuitem', { name: 'Delete Bot…' }).click()
    const remove = chat.getByRole('dialog', { name: 'Delete Wren?' })
    await expect(remove.getByRole('switch', { name: 'Delete its files too' })).toHaveAttribute('aria-checked', 'false')
    await remove.getByRole('button', { name: 'Delete Bot' }).click()
    await expect(chat.locator('.bot-button', { hasText: 'Wren' })).toHaveCount(0)

    // The last Bot stays.
    await chat.locator('.bot-button', { hasText: 'Otto' }).click({ button: 'right' })
    await expect(chat.getByRole('menuitem', { name: 'Edit Bot' })).toBeVisible()
    await expect(chat.getByRole('menuitem', { name: 'Delete Bot…' })).toHaveCount(0)
  } finally {
    await model.close()
  }
})

async function firstBot({ app, page }: { app: ElectronApplication; page: Page }, address: string) {
  await button(page, new RegExp('^Run Bots on ' + here)).click()
  const setup = page.getByRole('dialog', { name: 'Run Bots on ' + here })
  await everyChoice(setup)
  await setup.getByRole('button', { name: /^Custom address/ }).click()
  const form = page.getByRole('dialog', { name: 'Custom address' })
  await form.getByLabel('Name', { exact: true }).fill('Garden server')
  await form.getByLabel('Address', { exact: true }).fill(address)
  await form.getByRole('button', { name: 'Save' }).click()
  await setup.getByLabel('Name', { exact: true }).fill('Otto')
  const opening = app.waitForEvent('window')
  await setup.getByRole('button', { name: 'Create Bot' }).click()
  const chat = await opening
  await expect(chat.locator('#composer')).toBeVisible()
  return chat
}
async function openPage(chat: Page, name: string) {
  await button(chat, 'More').first().click()
  const at = new RegExp('^' + name)
  await chat.getByRole('menuitem', { name: at }).or(button(chat, at)).first().click()
}

test('Memory shows, changes and clears what a Bot keeps, and a change elsewhere never loses what was typed', async ({ hq }) => {
  const model = await modelServer()
  try {
    const chat = await firstBot(hq, model.address)
    await openPage(chat, 'Memory')
    await expect(chat.getByText('No notes yet')).toBeVisible()
    await button(chat, 'Add note').click()
    await chat.getByLabel('New note').fill('Waters the beans on Mondays.')
    await button(chat, 'Save note').click()
    await expect(chat.getByText('Waters the beans on Mondays.')).toBeVisible()
    await expect(chat.getByText(/^Room for about .* more words$/)).toBeVisible()

    // The Bot saves a note while the person edits one.
    await button(chat, 'Edit “Waters the beans on Mondays.”').click()
    await chat.getByLabel('Edit note').fill('Waters the beans on Tuesdays.')
    await chat.evaluate(async () => {
      const hq = (window as unknown as { hq: { call: (name: string, request: object) => Promise<{ notes: { text: string; revision: string } }> } }).hq
      const { notes } = await hq.call('hqHost', { action: 'notes', profile: 'otto' })
      await hq.call('hqHost', { action: 'saveNotes', profile: 'otto', revision: notes.revision, text: notes.text + '\n- Likes short answers.' })
    })
    await button(chat, 'Save note').click()
    await expect(chat.getByText('This changed while you were writing.')).toBeVisible()
    await expect(chat.getByLabel('Edit note')).toHaveValue('Waters the beans on Tuesdays.')
    await button(chat, 'Keep mine').click()
    await button(chat, 'Save note').click()
    await expect(chat.getByText('Waters the beans on Tuesdays.')).toBeVisible()
    await expect(chat.getByText('Likes short answers.')).toBeVisible()

    await button(chat, 'About you').click()
    await expect(chat.getByText('Every Bot that HQ runs reads this.')).toBeVisible()
    await chat.getByRole('textbox', { name: 'About you' }).fill('I grow vegetables.')
    await button(chat, 'Save').click()
    await expect(button(chat, 'Save')).toBeDisabled()
    await button(chat, 'Bot notes').click()
    await button(chat, 'About you').click()
    await expect(chat.getByRole('textbox', { name: 'About you' })).toHaveValue('I grow vegetables.')

    await button(chat, 'Bot notes').click()
    await button(chat, 'Delete all…').click()
    await chat.getByRole('dialog', { name: 'Delete all notes?' }).getByRole('button', { name: 'Delete all' }).click()
    await expect(chat.getByText('No notes yet')).toBeVisible()
    expect(model.prompts()).toHaveLength(0)
  } finally {
    await model.close()
  }
})

test('skills are written, added, chosen per Bot and used without sending anything', async ({ hq }) => {
  const model = await modelServer()
  try {
    // Skills of another app, in the test's own folder.
    for (const [name, text] of [['garden-log', 'Keeps a diary of the garden.'], ['tidy-photos', 'Sorts photos by day.']]) {
      await mkdir(join(hq.dir, '.claude/skills', name, 'scripts'), { recursive: true })
      await writeFile(join(hq.dir, '.claude/skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${text}\n---\n\nDo it with care.\n`)
    }
    await writeFile(join(hq.dir, '.claude/skills/tidy-photos/scripts/sort.sh'), 'echo sorted\n')
    // Neither Finder nor the person's Trash is part of a test.
    await hq.app.evaluate(({ shell }) => {
      const thrown = ((globalThis as unknown as { thrown: string[] }).thrown = [])
      Object.assign(shell, { showItemInFolder: () => {}, trashItem: async (path: string) => void thrown.push(path as never) })
    })
    const chat = await firstBot(hq, model.address)
    await openPage(chat, 'Skills')
    const page = chat.getByRole('dialog', { name: 'Skills' })
    await expect(page.getByText('No skills yet')).toBeVisible()

    await page.getByRole('button', { name: 'New skill' }).click()
    await page.getByLabel('Name', { exact: true }).fill('Weekly meals')
    await expect(page.getByText('Saved as weekly-meals.')).toBeVisible()
    await page.getByLabel('When to use it').fill('Plans a week of meals.')
    await page.getByLabel('Instructions').fill('Plan seven dinners.')
    await page.getByRole('button', { name: 'Create skill' }).click()
    await expect(page.getByRole('button', { name: /^Weekly Meals/ })).toContainText('All Bots')

    await page.getByRole('button', { name: 'Add skills…' }).click()
    await expect(page.getByText('Has scripts')).toHaveCount(1)
    await page.getByRole('button', { name: 'Select All' }).click()
    await page.getByRole('button', { name: 'Add 2 skills' }).click()
    await expect(page.getByRole('status')).toHaveText('Added 2 skills.')
    await page.getByRole('button', { name: 'Add skills…' }).click()
    await expect(page.getByText('Already in HQ')).toHaveCount(2)
    await page.getByRole('button', { name: 'Back to skills' }).click()

    await page.getByRole('button', { name: /^Garden Log/ }).click()
    await page.getByRole('switch', { name: 'All Bots' }).click()
    await page.getByRole('switch', { name: 'Otto' }).click()
    await expect(page.getByRole('switch', { name: 'Otto' })).toHaveAttribute('aria-checked', 'false')
    await page.getByLabel('Instructions').fill('Write one line a day.')
    await page.getByRole('button', { name: 'Back to skills' }).click()
    await chat.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Keep editing' }).click()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to skills' }).click()
    await expect(page.getByRole('button', { name: /^Garden Log/ })).toContainText('No Bot uses it')

    await page.getByRole('button', { name: /^Tidy Photos/ }).click()
    await page.getByRole('button', { name: /^Use in chat/ }).click()
    await expect(page).toHaveCount(0)
    await expect(chat.locator('#composer')).toHaveValue(/tidy.photos/i)
    expect(model.prompts()).toHaveLength(0)

    // A Bot shows the whole skill before it keeps one.
    await chat.locator('#composer').fill('Save this as a skill')
    await chat.keyboard.press('Enter')
    await expect(chat.getByText('Save a new skill').first()).toBeVisible()
    await expect(chat.getByText('Plant them a thumb deep.')).toBeVisible()
    await expect(button(chat, 'Allow in this chat')).toHaveCount(0)
    await button(chat, 'Allow once').click()
    await expect(chat.getByText('The beans go in first.')).toBeVisible()
    await openPage(chat, 'Skills')
    await expect(page.getByRole('button', { name: /^Plant Beans/ })).toContainText('Otto')

    await page.getByRole('button', { name: /^Weekly Meals/ }).click()
    await page.getByRole('button', { name: 'Delete skill…' }).click()
    await chat.getByRole('dialog', { name: /^Delete Weekly Meals/ }).getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Skill moved to the Trash.')).toBeVisible()
    expect(await hq.app.evaluate(() => (globalThis as unknown as { thrown: string[] }).thrown)).toEqual([expect.stringMatching(/weekly-meals$/)])
  } finally {
    await model.close()
  }
})

test('setup with nothing ready asks what the person has, looks again, and keeps the Bot but not a key', async ({ hq: { app, page } }) => {
  // Replies stand in for what is on the computer. Only the state of Ollama changes.
  await app.evaluate(({ ipcMain }) => {
    const main = ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> }
    const real = main._invokeHandlers.get('hq:call')!
    const now = globalThis as unknown as { ollama: string; looks: number }
    now.ollama = 'noModel'
    now.looks = 0
    main._invokeHandlers.set('hq:call', async (event, ...args) => {
      if (args[0] !== 'hqHost') return real(event, ...args)
      const q = args[1] as { action: string; refresh?: boolean }
      if (q.action === 'models') return { models: [{ id: 'garden-7b', name: 'garden-7b', isDefault: true }] }
      if (q.refresh) now.looks++
      return { status: { bots: 0, storage: true, providers: [
        { id: 'claude-code', name: 'Claude Code', kind: 'app', state: 'missing', detail: 'Install Claude Code, then check again.' },
        { id: 'ollama', name: 'Ollama', kind: 'local', state: now.ollama, ...(now.ollama === 'ready' ? {} : { detail: 'Install a model in Ollama first.' }) },
        { id: 'openai', name: 'OpenAI', kind: 'key', state: 'off', detail: 'Add your OpenAI key.' },
      ] } }
    })
  })
  const run = button(page, new RegExp('^Run Bots on ' + here))
  await run.click()
  const setup = page.getByRole('dialog', { name: 'Run Bots on ' + here })
  await setup.getByRole('button', { name: /^I have an API key/ }).click()
  await setup.getByRole('button', { name: /^OpenAI/ }).click()
  const key = page.getByRole('dialog', { name: 'OpenAI' })
  await key.locator('input').first().fill('made-up-key')
  await key.getByRole('button', { name: 'Cancel' }).click()
  await setup.getByRole('button', { name: /^OpenAI/ }).click()
  await expect(key.locator('input').first()).toHaveValue('')
  await key.getByRole('button', { name: 'Cancel' }).click()
  await setup.getByRole('button', { name: 'Back' }).click()

  await setup.getByRole('button', { name: /^I want it free/ }).click()
  await setup.getByRole('button', { name: /^Ollama/ }).click()
  const ollama = page.getByRole('dialog', { name: 'Ollama' })
  await expect(ollama.getByRole('status')).toContainText('Install a model in Ollama first.')
  await expect(ollama.getByText(/16 GB of memory/)).toBeVisible()
  await app.evaluate(() => { (globalThis as unknown as { ollama: string }).ollama = 'ready' })
  await page.evaluate(() => { for (let i = 0; i < 5; i++) dispatchEvent(new Event('focus')) })
  // The one the person chose is ready, so its page is no longer needed.
  await expect(setup.getByLabel('Name', { exact: true })).toBeVisible()
  await expect(ollama).toHaveCount(0)
  expect(await app.evaluate(() => (globalThis as unknown as { looks: number }).looks)).toBeLessThanOrEqual(2)
  await expect(setup.getByText('Schedules run while HQ is open and')).toHaveCount(1)

  await setup.getByLabel('Name', { exact: true }).fill('Wren')
  await setup.getByRole('button', { name: 'Close' }).click()
  await run.click()
  await expect(setup.getByLabel('Name', { exact: true })).toHaveValue('Wren')
})

test('an app that signs people in itself gets guidance, never a sign-in', async ({ hq: { app, page } }) => {
  // Replies stand in for the real apps, so none is started.
  await app.evaluate(({ ipcMain }) => {
    const main = ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> }
    const real = main._invokeHandlers.get('hq:call')!
    main._invokeHandlers.set('hq:call', async (event, ...args) => {
      if (args[0] !== 'hqHost') return real(event, ...args)
      return { status: { bots: 0, storage: true, providers: [
        { id: 'codex', name: 'Codex', kind: 'app', state: 'signedOut', detail: 'Open Codex in Terminal and sign in there, then check again.' },
      ] } }
    })
  })
  await button(page, new RegExp('^Run Bots on ' + here)).click()
  await page.getByRole('dialog').getByRole('button', { name: /^I pay for Claude or ChatGPT/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: /^Codex/ }).click()
  const codex = page.getByRole('dialog', { name: 'Codex' })
  await expect(codex.getByRole('status')).toContainText('sign in there')
  await expect(codex.getByText('billed to your own account')).toBeVisible()
  await expect(codex.getByRole('button', { name: 'Open installation guide' })).toBeVisible()
  await expect(codex.getByRole('button', { name: /^Sign in/ })).toHaveCount(0)
  await expect(codex.getByRole('textbox')).toHaveCount(0)
})

test('HQ Jobs opens workflows from More, the pin and search while keeping the draft', async ({ hq }) => {
  const model = await modelServer()
  try {
    const chat = await firstBot(hq, model.address)
    await chat.locator('#composer').fill('Keep the garden draft')
    const rail = chat.locator('.place-bar')
    for (const route of ['more', 'pin', 'search']) {
      if (route === 'more') {
        await rail.getByRole('button', { name: 'More', exact: true }).click()
        await chat.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Jobs', exact: true }).click()
      } else if (route === 'pin') await rail.getByRole('button', { name: 'Jobs', exact: true }).click()
      else {
        await chat.getByRole('button', { name: 'Search', exact: true }).click()
        const search = chat.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
        await search.fill('workflows')
        await expect(chat.getByRole('option').first().locator('strong')).toHaveText('Jobs')
        await search.press('Enter')
      }
      await button(chat, /^Workflows$/).click()
      const sheet = chat.locator('dialog.hq-workflows')
      if (route === 'more') {
        await sheet.getByRole('button', { name: 'New workflow' }).click()
        await sheet.getByLabel('Workflow name').fill('Garden notes')
        await sheet.getByLabel('Instructions').fill('Describe the beans')
        await sheet.getByRole('button', { name: 'Add step' }).click()
        await sheet.getByLabel('Instructions').last().fill('Check the plan')
        await sheet.getByRole('switch', { name: 'Ask before this step' }).last().click()
        await sheet.getByRole('button', { name: 'Save' }).click()
        await expect(sheet.getByRole('button', { name: 'Run now' })).toBeVisible()
        await sheet.getByRole('button', { name: 'Back', exact: true }).click()
      }
      await expect(sheet.getByRole('button', { name: /^Garden notes/ })).toBeVisible()
      await chat.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await chat.keyboard.press('Escape')
      await expect(chat.locator('#composer')).toHaveValue('Keep the garden draft')
    }
    expect(model.prompts()).toHaveLength(0)
  } finally { await model.close() }
})

test('Check-ins & learning opens for the chat Bot from Bot Info and search, with a draft intact', async ({ hq }) => {
  const model = await modelServer()
  try {
    const chat = await firstBot(hq, model.address)
    const editor = chat.locator('#composer')
    await editor.fill('Unsent garden plan')
    await chat.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await button(chat, 'Chat actions').press('Enter')
    await chat.getByRole('menuitem', { name: 'Bot Info' }).press('Enter')
    const title = 'Check-ins & learning'
    await button(chat, title).click()
    const panel = chat.getByRole('dialog', { name: title })
    const checkIns = panel.getByRole('switch', { name: 'Check in with me' })
    await expect(checkIns).not.toBeChecked()
    await expect(panel.getByRole('switch', { name: 'Suggest skills' })).not.toBeChecked()
    await checkIns.press('Space')
    await expect(panel.getByRole('combobox', { name: 'Maximum per 24 hours' })).toHaveValue('3')
    await chat.keyboard.press('Escape')
    await expect(chat.getByRole('main', { name: 'Bot Info' })).toBeVisible()
    await chat.keyboard.press('Escape')
    await expect(editor).toHaveValue('Unsent garden plan')
    await chat.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await chat.getByRole('button', { name: 'Search', exact: true }).click()
    await chat.getByRole('dialog', { name: 'Search' }).getByRole('combobox').fill('proactive')
    await chat.getByRole('option').filter({ hasText: title }).click()
    await expect(checkIns).toBeChecked()
    await chat.keyboard.press('Escape')
    await expect(editor).toHaveValue('Unsent garden plan')
    expect(model.prompts()).toHaveLength(0)
  } finally {
    await model.close()
  }
})
