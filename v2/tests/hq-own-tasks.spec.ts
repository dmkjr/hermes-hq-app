import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from './support/fixture'

// Tasks of the Bots HQ runs, against the real list on this computer. The model is a small server here: nothing is
// billed and no other app's sign-in is touched.
test.use({ gatewayOffline: true, withAgent: true })

type Sent = { messages: { role: string; content?: unknown }[] }
async function garden() {
  const asked: string[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', () => {
      if (request.url!.endsWith('/models')) {
        response.setHeader('content-type', 'application/json')
        return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
      }
      const last = (JSON.parse(body) as Sent).messages.at(-1)!
      const words = JSON.stringify(last.content)
      if (last.role === 'user') asked.push(words)
      response.setHeader('content-type', 'text/event-stream')
      const chunk = (delta: object, finish_reason: string | null = null) =>
        response.write('data: ' + JSON.stringify({ id: 'reply', object: 'chat.completion.chunk', model: 'garden-7b', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      if (last.role === 'user' && words.includes('Remind me about the stakes')) {
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'tasks_add', arguments: JSON.stringify({ title: 'Buy bean stakes', who: 'me' }) } }] })
        chunk({}, 'tool_calls')
      } else {
        chunk({ role: 'assistant', content: last.role === 'user' ? 'Beans first, then the peas.' : 'It is on your list.' })
        chunk({}, 'stop')
      }
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    asked,
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

async function otto({ app, page }: { app: ElectronApplication; page: Page }, address: string) {
  await page.getByRole('button', { name: /^Run Bots on this/ }).click()
  const setup = page.getByRole('dialog', { name: /^Run Bots on this/ })
  const all = setup.getByRole('button', { name: 'All choices' })
  const custom = setup.getByRole('button', { name: /^Custom address/ })
  await expect(all.or(custom)).toBeVisible()
  if (await all.isVisible()) await all.click()
  await custom.click()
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

/** Light and dark, wide and narrow, for a person to look at. */
async function look(app: ElectronApplication, page: Page, info: TestInfo, name: string) {
  const frame = await app.browserWindow(page)
  for (const [width, height] of [[1280, 860], [560, 720]] as const) {
    await frame.evaluate((window, size) => window.setContentSize(size[0], size[1]), [width, height])
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await page.waitForTimeout(300)
      await page.screenshot({ path: info.outputPath(`${name}-${width}-${colorScheme}.png`) })
    }
  }
  await frame.evaluate((window) => window.setContentSize(1280, 860))
}
/** Words that only make sense for the other kinds of Bots. */
const foreign = /gateway|add-on|Hermes|harness|Ideas|Goals|Get it ready|Preparation/i

async function openTasks(page: Page) {
  const rail = page.getByRole('navigation', { name: 'Workspace' })
  const tasks = rail.getByRole('button', { name: 'Tasks', exact: true })
  if (!(await tasks.isVisible())) await rail.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('button', { name: 'Tasks', exact: true }).first().click()
  const panel = page.getByRole('main', { name: 'Tasks', exact: true })
  await expect(panel).toBeVisible()
  return panel
}

test('a task for an own Bot is added, given to the Bot, talked about in its chat and finished', async ({ hq }, info) => {
  test.slow()
  const model = await garden()
  try {
    const page = await otto(hq, model.address)
    const panel = await openTasks(page)
    // A row's name goes on with its date, its Bot and its state.
    const action = (name: string) => panel.getByRole('button', { name, exact: !name.startsWith('Open ') })
    const title = panel.getByLabel('Task title', { exact: true })
    await expect(title).toBeVisible()
    await look(hq.app, page, info, 'empty')
    expect(await panel.innerText()).not.toMatch(foreign)

    await title.fill('Water the seedlings')
    await title.press('Enter')
    await expect(action('Open Water the seedlings')).toBeVisible()
    await title.fill('Order bean seeds')
    await title.press('Enter')
    await action('Open Order bean seeds').click()
    await panel.getByRole('combobox', { name: 'Assigned to', exact: true }).selectOption('bot')
    await expect(panel.getByRole('combobox', { name: 'Bot', exact: true }).locator('option:checked')).toHaveText(/^Otto/)
    await panel.getByLabel('Notes').fill('Two packets are enough.')
    await look(hq.app, page, info, 'edit')
    expect(await panel.innerText()).not.toMatch(foreign)
    await action('Save task').click()
    await panel.getByRole('button', { name: 'Bots', exact: true }).click()
    await expect(action('Open Order bean seeds')).toContainText('Otto')

    // The chat of a task is one of its own, and it is there again the next time.
    await action('Open Order bean seeds').click()
    await look(hq.app, page, info, 'saved')
    await panel.getByRole('button', { name: /^Ask Otto/ }).click()
    const composer = page.locator('#composer')
    await expect(composer).toHaveValue(/Order bean seeds/)
    await look(hq.app, page, info, 'task-chat')
    expect(model.asked).toHaveLength(0)
    await composer.press('Enter')
    await expect(page.locator('.bubble').getByText('Beans first, then the peas.')).toBeVisible()
    expect(model.asked).toHaveLength(1)
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Sessions', exact: true }).click()
    await expect(page.getByRole('complementary', { name: 'Sessions' })).toBeVisible()
    // Sessions has it once, as a task's chat. The Bot's own list of chats leaves it out.
    await expect(page.getByRole('complementary', { name: 'Sessions' }).getByText(/bean seeds/)).toHaveCount(1)
    const listed = await page.evaluate(async () => (await window.hq.call('sessions', { profile: 'otto' })).sessions.map((row) => row.id))
    expect(listed).toEqual(['agent:otto:main'])

    await openTasks(page)
    await panel.getByRole('button', { name: 'Bots', exact: true }).click()
    await action('Open Order bean seeds').click()
    await look(hq.app, page, info, 'linked')
    await panel.getByRole('button', { name: 'Continue task chat' }).click()
    await expect(page.locator('.bubble').getByText('Beans first, then the peas.')).toBeVisible()

    // A Bot adds one itself when it is asked.
    await composer.fill('Remind me about the stakes')
    await composer.press('Enter')
    await expect(page.locator('.bubble').getByText('It is on your list.')).toBeVisible()
    await openTasks(page)
    await panel.getByRole('button', { name: 'All', exact: true }).click()
    await expect(action('Open Buy bean stakes')).toBeVisible()
    await action('Complete Order bean seeds').click()
    await panel.getByRole('button', { name: 'Logbook', exact: true }).click()
    await expect(action('Reopen Order bean seeds')).toBeVisible()
    await look(hq.app, page, info, 'logbook')
    expect(await panel.innerText()).not.toMatch(foreign)
  } finally {
    await model.close()
  }
})

test('lists, steps and a repeat are kept, and Tasks can be turned off and on again', async ({ hq }, info) => {
  test.slow()
  const model = await garden()
  try {
    const page = await otto(hq, model.address)
    const panel = await openTasks(page)
    const action = (name: string) => panel.getByRole('button', { name, exact: !name.startsWith('Open ') })
    await action('New list').click()
    await panel.getByLabel('List name').fill('Greenhouse')
    await action('Create list').click()
    const title = panel.getByLabel('Task title', { exact: true })
    await title.fill('Open the roof vents')
    await action('Task options').click()
    await panel.getByLabel('Due date').fill('2099-03-04')
    await panel.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('weekly')
    await action('Add step').click()
    await panel.getByRole('textbox', { name: /step/i }).first().fill('Find the ladder')
    await look(hq.app, page, info, 'options')
    expect(await panel.innerText()).not.toMatch(foreign)
    await panel.getByRole('button', { name: /^(Save|Add|Create) task$/ }).click()
    await expect(action('Open Open the roof vents')).toBeVisible()
    await look(hq.app, page, info, 'list')
    const kept = await page.evaluate(async () => (await window.hq.call('tasks', { profile: 'otto' })).tasks[0])
    expect(kept).toMatchObject({ title: 'Open the roof vents', who: 'me', due: '2099-03-04', repeat: 'weekly', steps: [{ title: 'Find the ladder' }] })
    expect(kept.section).toBeTruthy()
    await action('Open Open the roof vents').click()
    await look(hq.app, page, info, 'details')
    expect(await panel.innerText()).not.toMatch(foreign)
    await panel.getByRole('button', { name: 'Greenhouse', exact: true }).first().click()

    await action('Task actions').click()
    await expect(page.getByRole('menuitem').first()).toBeVisible()
    const names = (await page.getByRole('menuitem').allInnerTexts()).join()
    expect(names).not.toMatch(/Import|Ideas|Goals|gateway/i)
    await page.screenshot({ path: info.outputPath('menu.png') })
    await page.getByRole('menuitem', { name: /^(Task )?settings/i }).click()
    await expect(page.getByText(/Preparation|Quiet hours|Get it ready/i)).toHaveCount(0)
    await look(hq.app, page, info, 'settings')
    await panel.getByRole('checkbox', { name: 'Enable Tasks' }).uncheck()
    await panel.getByRole('button', { name: 'Save settings' }).click()
    await expect(action('Open Open the roof vents')).toHaveCount(0)
    await look(hq.app, page, info, 'off')
    expect(await panel.innerText()).not.toMatch(foreign)
    await panel.getByRole('button', { name: /Turn on|Enable|settings/i }).first().click()
    await panel.getByRole('checkbox', { name: 'Enable Tasks' }).check()
    await panel.getByRole('button', { name: 'Save settings' }).click()
    await panel.getByRole('button', { name: 'All', exact: true }).click()
    await expect(action('Open Open the roof vents')).toBeVisible()
  } finally {
    await model.close()
  }
})
