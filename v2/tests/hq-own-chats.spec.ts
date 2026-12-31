import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from './support/fixture'

// Chats, projects and files of the Bots HQ runs, against the real thing on this computer. The model is a small server
// here: nothing is billed and no other app's sign-in is touched.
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
      const { messages } = JSON.parse(body) as Sent
      const last = messages.at(-1)!
      const words = JSON.stringify(last.content)
      if (last.role === 'user') asked.push(words)
      response.setHeader('content-type', 'text/event-stream')
      const chunk = (delta: object, finish_reason: string | null = null) =>
        response.write('data: ' + JSON.stringify({ id: 'reply', object: 'chat.completion.chunk', model: 'garden-7b', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      if (last.role === 'user' && words.includes('Write the plan')) {
        chunk({ role: 'assistant', reasoning_content: 'A short list is enough here.' })
        chunk({ tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'planting-plan.md', content: '# Planting plan\n\n- Beans in May\n- Peas in March\n' }) } }] })
        chunk({}, 'tool_calls')
      } else {
        const text = last.role !== 'user' ? 'The plan is in planting-plan.md.' : words.includes('peas') ? 'Peas go in first.' : 'The beans go in first.'
        chunk({ role: 'assistant', reasoning_content: 'Warm soil matters most.' })
        chunk({ content: text })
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

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true })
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
async function say(page: Page, text: string, answer: string) {
  await page.locator('#composer').fill(text)
  await page.keyboard.press('Enter')
  await expect(page.locator('.bubble').getByText(answer).last()).toBeVisible()
  await expect(page.locator('.chat-subtitle').getByText('Working…')).toHaveCount(0)
}
/** Light and dark, for a person to look at. */
async function look(page: Page, info: TestInfo, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await page.waitForTimeout(300)
    await page.screenshot({ path: info.outputPath(`${name}-${colorScheme}.png`) })
  }
}
const items = async (page: Page) => (await page.getByRole('menuitem').allInnerTexts()).map((name) => name.trim())
test('a chat with an own Bot shows its thinking and model, and can be changed, answered again, taken back and copied', async ({ hq }, info) => {
  const model = await garden()
  try {
    const chat = await otto(hq, model.address)
    await expect(chat.locator('.chat-subtitle')).toContainText('Garden 7B')
    await say(chat, 'What do I plant first?', 'The beans go in first.')
    await say(chat, 'And then the peas?', 'Peas go in first.')
    await look(chat, info, 'chat')

    // The new words go once, and what came after the old ones is gone.
    const on = async (text: string, action: string | RegExp) => {
      await chat.locator('.bubble').filter({ hasText: text }).last().click({ button: 'right' })
      await expect(chat.getByRole('menuitem').first()).toBeVisible()
      expect((await items(chat)).join()).not.toMatch(/Fork|Side Chat|thread/i)
      await chat.getByRole('menuitem', { name: action }).click()
    }
    await chat.locator('.bubble').filter({ hasText: 'And then the peas?' }).click({ button: 'right' })
    await look(chat, info, 'message-menu')
    await chat.keyboard.press('Escape')
    await on('And then the peas?', /^Edit/)
    await chat.getByRole('textbox', { name: 'Edit message' }).fill('And the peas in March?')
    await look(chat, info, 'edit')
    await chat.getByRole('dialog').locator('button.primary').click()
    await expect(chat.locator('.bubble').getByText('And the peas in March?')).toBeVisible()
    await expect(chat.getByText('And then the peas?')).toHaveCount(0)
    await expect(chat.locator('.bubble').getByText('Peas go in first.')).toHaveCount(1)
    expect(model.asked.filter((text) => text.includes('And the peas in March?'))).toHaveLength(1)

    await on('Peas go in first.', /^Regenerate/)
    await chat.getByRole('dialog').locator('button.primary').click()
    await expect.poll(() => model.asked.filter((text) => text.includes('And the peas in March?')).length).toBe(2)
    await expect(chat.locator('.bubble').getByText('Peas go in first.')).toHaveCount(1)

    // Going back sends nothing. The words are there to change.
    const asked = model.asked.length
    await on('And the peas in March?', /^Rewind/)
    await chat.getByRole('dialog').locator('button.primary').click()
    await expect(chat.locator('.bubble').getByText('And the peas in March?')).toHaveCount(0)
    await expect(chat.locator('#composer')).toHaveValue('And the peas in March?')
    expect(model.asked).toHaveLength(asked)

    // A copy is a chat of its own, with the same messages.
    await on('What do I plant first?', /^Branch/)
    await expect(chat.locator('.chat-subtitle')).toContainText('Otto')
    await expect(chat.locator('.bubble').getByText('What do I plant first?')).toBeVisible()
    await look(chat, info, 'branch')
    expect(model.asked).toHaveLength(asked)
  } finally {
    await model.close()
  }
})

test('projects keep chats together without a folder, and a deleted one keeps its chats', async ({ hq }, info) => {
  const model = await garden()
  try {
    const chat = await otto(hq, model.address)
    await button(chat, 'Sessions').first().click()
    await button(chat, 'New chat').first().click()
    await say(chat, 'What do I plant first?', 'The beans go in first.')
    await look(chat, info, 'sessions')
    const pane = chat.getByRole('complementary', { name: 'Sessions' })
    const row = pane.getByRole('button', { name: /^What do I plant first\?/ })
    await row.click({ button: 'right' })
    expect((await items(chat)).join()).not.toMatch(/Fork|Side Chat|group|workspace/i)
    await look(chat, info, 'session-menu')
    await chat.keyboard.press('Escape')

    await pane.getByRole('button', { name: 'Projects', exact: true }).click()
    await look(chat, info, 'projects-empty')
    await pane.getByRole('button', { name: /^New project/ }).first().click()
    const create = chat.getByRole('dialog', { name: 'New project' })
    await expect(create.getByText(/folder/i)).toHaveCount(0)
    await create.getByLabel('Project name').fill('Garden')
    await look(chat, info, 'new-project')
    await create.getByRole('button', { name: 'Create' }).click()
    await expect(pane.getByRole('button', { name: /^Garden/ }).first()).toBeVisible()

    await pane.getByRole('button', { name: 'Chats', exact: true }).click()
    await row.click({ button: 'right' })
    await chat.getByRole('menuitem', { name: /^Move to project/ }).click()
    const move = chat.getByRole('dialog', { name: 'Move to project' })
    await look(chat, info, 'move')
    await move.getByRole('button', { name: /^Garden/ }).click()
    await chat.getByRole('button', { name: 'Move chat' }).click()
    await expect(chat.getByRole('dialog')).toHaveCount(0)
    await pane.getByRole('button', { name: 'Projects', exact: true }).click()
    await look(chat, info, 'projects')
    await expect(chat.getByText('/hq-projects')).toHaveCount(0)

    // A new chat from the project starts in it.
    await pane.getByRole('button', { name: /^Garden/ }).first().click()
    await expect(chat.locator('.bubble')).not.toHaveCount(0)
    await look(chat, info, 'project')
    await pane.getByRole('button', { name: 'New chat in Garden', exact: true }).click()
    await expect(chat.locator('.bubble')).toHaveCount(0)
    await look(chat, info, 'new-chat')
    await expect(chat.getByText('/hq-projects')).toHaveCount(0)
    await say(chat, 'When do the peas go in?', 'Peas go in first.')
    await expect(pane.getByRole('button', { name: /^When do the peas go in\?/ })).toBeVisible()
    await expect(pane.getByText('2 open chats')).toBeVisible()

    // The shortcut for a new chat beside this one asks where the chat is now. This one was moved here after it began.
    await pane.getByRole('button', { name: /^What do I plant first\?/ }).click()
    await expect(chat.locator('.bubble').getByText('What do I plant first?')).toBeVisible()
    const shown = await hq.app.browserWindow(chat)
    await shown.evaluate((window) => window.webContents.send('hq:event', { kind: 'navigate', action: 'desk.here' }))
    await expect(chat.locator('.bubble')).toHaveCount(0)
    await say(chat, 'Do the peas like shade?', 'Peas go in first.')
    await expect(pane.getByText('3 open chats')).toBeVisible()

    // It is a name only: nothing about a folder, code or Finder.
    await pane.getByRole('button', { name: /^Project actions/ }).click()
    await expect(chat.getByRole('menuitem').first()).toBeVisible()
    expect((await items(chat)).join()).not.toMatch(/Finder|folder|Coding|editor|Terminal/i)
    await look(chat, info, 'project-menu')
    await chat.getByRole('menuitem', { name: /^Rename project/ }).click()
    await chat.getByLabel('Project name').fill('Vegetables')
    await chat.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
    await expect(pane.getByText('Vegetables').first()).toBeVisible()
    await pane.getByRole('button', { name: /^Project actions/ }).click()
    await chat.getByRole('menuitem', { name: /^(Remove|Delete)/ }).click()
    await look(chat, info, 'project-delete')
    await chat.getByRole('dialog').locator('button.danger').click()
    await expect(pane.getByRole('button', { name: /^Vegetables/ })).toHaveCount(0)
    await pane.getByRole('button', { name: 'Chats', exact: true }).click()
    await expect(row).toBeVisible()
    await expect(pane.getByRole('button', { name: /^When do the peas go in\?/ })).toBeVisible()
  } finally {
    await model.close()
  }
})

test('what a Bot made is listed for its chat and opens in HQ', async ({ hq }, info) => {
  const model = await garden()
  try {
    const chat = await otto(hq, model.address)
    await say(chat, 'Hello', 'The beans go in first.')
    await expect(button(chat, 'Files')).toHaveCount(0)
    await chat.locator('#composer').fill('Write the plan')
    await chat.keyboard.press('Enter')
    await button(chat, 'Allow once').click()
    await expect(chat.locator('.bubble').getByText('The plan is in planting-plan.md.')).toBeVisible()
    await button(chat, 'Files').click()
    const files = chat.getByRole('dialog', { name: 'Files' })
    await expect(files.getByText('planting-plan.md')).toBeVisible()
    await expect(files.getByText(/Made by Otto/)).toBeVisible()
    await look(chat, info, 'files')
    await files.getByText('planting-plan.md').click()
    await expect(chat.getByText('Beans in May')).toBeVisible()
    await look(chat, info, 'file')
  } finally {
    await model.close()
  }
})
