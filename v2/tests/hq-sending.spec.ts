import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './support/fixture'

// Writing to one of HQ's own Bots while it answers. The model is a small server on this computer that answers slowly.
test.use({ gatewayOffline: true, withAgent: true })

async function start({ app, page }: { app: ElectronApplication; page: Page }) {
  const here = process.platform === 'darwin' ? 'this Mac' : 'this computer'
  const open: (() => void)[] = []
  const asked: string[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', () => {
      if (request.url === '/v1/models') {
        response.setHeader('content-type', 'application/json')
        return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
      }
      asked.push(body)
      response.setHeader('content-type', 'text/event-stream')
      const chunk = (delta: object, finish_reason: string | null = null) =>
        response.write('data: ' + JSON.stringify({ id: 'r', object: 'chat.completion.chunk', model: 'garden-7b', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      const last = (JSON.parse(body) as { messages: { role: string; content?: unknown }[] }).messages.at(-1)!
      if (last.role === 'user' && JSON.stringify(last.content).includes('Count the pots')) {
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo pots' }) } }] })
        chunk({}, 'tool_calls')
        return response.end('data: [DONE]\n\n')
      }
      chunk({ role: 'assistant', content: `Answer ${asked.length} begins` })
      open.push(() => {
        chunk({ content: ' and ends.' })
        chunk({}, 'stop')
        response.end('data: [DONE]\n\n')
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const close = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
  try {
    await page.getByRole('button', { name: new RegExp('^Run Bots on ' + here) }).click()
    const setup = page.getByRole('dialog', { name: 'Run Bots on ' + here })
    const all = setup.getByRole('button', { name: 'All choices' })
    const custom = setup.getByRole('button', { name: /^Custom address/ })
    await expect(all.or(custom)).toBeVisible()
    if (await all.isVisible()) await all.click()
    await custom.click()
    const address = page.getByRole('dialog', { name: 'Custom address' })
    await address.getByLabel('Name', { exact: true }).fill('Garden server')
    await address.getByLabel('Address', { exact: true }).fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`)
    await address.getByRole('button', { name: 'Save' }).click()
    await setup.getByLabel('Name', { exact: true }).fill('Otto')
    const opening = app.waitForEvent('window')
    await setup.getByRole('button', { name: 'Create Bot' }).click()
    const chat = await opening
    const composer = chat.locator('#composer')
    const send = chat.locator('.composer .send')
    const bubbles = chat.locator('.transcript .message.user')
    await expect(composer).toBeVisible()
    return { chat, composer, send, bubbles, open, asked, close }
  } catch (error) {
    await close()
    throw error
  }
}

test('a person keeps writing while a Bot that HQ runs answers', async ({ hq }) => {
  const { chat, composer, send, bubbles, open, asked, close } = await start(hq)
  try {
    // Three in a row, the first of which still has to open the chat.
    for (const words of ['Plan the beds', 'Use the south side', 'Add beans']) {
      await composer.fill(words)
      await chat.keyboard.press('Enter')
      await expect(composer).toHaveValue('')
      await expect(composer).toBeFocused()
    }
    await expect(bubbles).toHaveText([/Plan the beds/, /Use the south side/, /Add beans/])
    await expect(chat.getByText(/Answer 1 begins/)).toBeVisible()
    // Marks the bubbles, to see that each stays the very same one.
    await bubbles.evaluateAll((all) => all.forEach((one, i) => one.setAttribute('data-same', String(i))))

    await composer.fill('And one more')
    await expect(send).toHaveAccessibleName('Send message')
    await expect(chat.getByRole('button', { name: 'Stop reply' })).toBeVisible()
    await send.click()
    await expect(bubbles).toHaveCount(4)
    await expect(chat.getByText(/^(Queue|Queued|Steer|Sending…|Cancel|Sent to the current reply|Queued for the next reply)$/)).toHaveCount(0)
    await expect.poll(() => open.length).toBeGreaterThan(0)
    for (let i = 0; i < 6; i++) {
      open.splice(0).forEach((done) => done())
      await chat.waitForTimeout(250)
    }
    await expect(chat.getByRole('button', { name: 'Stop reply' })).toHaveCount(0)
    await expect(bubbles).toHaveText([/Plan the beds/, /Use the south side/, /Add beans/, /And one more/])
    expect(await bubbles.evaluateAll((all) => all.slice(0, 3).map((one) => one.getAttribute('data-same')))).toEqual(['0', '1', '2'])
    for (const words of ['Plan the beds', 'Use the south side', 'Add beans', 'And one more']) expect(asked.at(-1)).toContain(words)
    await expect(chat.getByText('Not sent')).toHaveCount(0)

    const before = await chat.locator('.transcript .message').allInnerTexts()
    await chat.reload()
    await expect(bubbles).toHaveCount(4)
    expect(await chat.locator('.transcript .message').allInnerTexts()).toEqual(before)
  } finally {
    await close()
  }
})

test('writing under an approval closes it, and the Bot answers what was written', async ({ hq }) => {
  const { chat, composer, bubbles, open, asked, close } = await start(hq)
  try {
    await composer.fill('Count the pots')
    await chat.keyboard.press('Enter')
    await expect(chat.getByRole('button', { name: 'Deny' })).toBeVisible()
    await expect(composer).toBeEnabled()
    await expect(composer).toHaveAttribute('placeholder', 'Write a reply')
    await composer.fill('Leave the pots, plan the beds')
    await composer.press('Enter')
    await expect(composer).toHaveValue('')
    await expect(chat.getByRole('button', { name: 'Deny' })).toHaveCount(0)
    await expect(chat.getByText('You replied instead')).toBeVisible()
    await expect(bubbles).toHaveText([/Count the pots/, /Leave the pots/])
    await expect.poll(() => open.length).toBeGreaterThan(0)
    expect(asked.at(-1)).toContain('Leave the pots, plan the beds')
    open.splice(0).forEach((done) => done())
    await expect(chat.getByText(/begins and ends/)).toBeVisible()
    await expect(bubbles).toHaveCount(2)
  } finally {
    await close()
  }
})

test('the late word on which Bot to show leaves an open page alone, and a click on an alert goes to the chat', async ({ hq }) => {
  const { chat, composer, close } = await start(hq)
  try {
    const show = async (extra: object) => (await hq.app.browserWindow(chat)).evaluate(
      (win, event) => win.webContents.send('hq:event', event), { kind: 'navigate', action: 'chat', profile: 'otto', ...extra })
    await chat.getByRole('button', { name: 'More', exact: true }).first().click()
    await chat.getByRole('button', { name: /^Memory/ }).first().click()
    const memory = chat.getByRole('button', { name: 'Add note' })
    await expect(memory).toBeVisible()
    await show({ waited: true })
    await chat.waitForTimeout(500)
    await expect(memory).toBeVisible()
    await show({})
    await expect(memory).toBeHidden()
    await expect(composer).toBeVisible()
  } finally {
    await close()
  }
})
