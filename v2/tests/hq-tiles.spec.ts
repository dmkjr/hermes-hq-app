import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from './support/fixture'

// Tiles of the Bots HQ runs, against the real thing on this computer. The model is a small server here: nothing is
// billed and no other app's sign-in is touched.
test.use({ gatewayOffline: true, withAgent: true })

const tilePage = (title: string, figure: string) =>
  `<!doctype html><html><head><title>${title}</title><style>:root{color-scheme:light dark}body{margin:0;padding:16px;font:16px system-ui}b{font-size:40px;display:block}</style></head><body>${title}<b>${figure}</b></body></html>`
type Sent = { messages: { role: string; content?: unknown }[]; tools?: { function: { name: string } }[] }

/** A Bot that saves a tile when it is asked for one, and hands over what the tool gave it. */
async function maker() {
  const asked: string[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', () => {
      if (request.url!.endsWith('/models')) {
        response.setHeader('content-type', 'application/json')
        return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
      }
      const { messages, tools } = JSON.parse(body) as Sent
      const last = messages.at(-1)!
      const words = typeof last.content === 'string' ? last.content : JSON.stringify(last.content)
      if (last.role === 'user') asked.push(words)
      response.setHeader('content-type', 'text/event-stream')
      const chunk = (delta: object, finish_reason: string | null = null) =>
        response.write('data: ' + JSON.stringify({ id: 'reply', object: 'chat.completion.chunk', model: 'garden-7b', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      const save = (input: object) => {
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-' + asked.length, type: 'function', function: { name: 'save_tile', arguments: JSON.stringify(input) } }] })
        chunk({}, 'tool_calls')
      }
      const change = /Change my tile (hq-tile:[^\s:]+)/.exec(words)?.[1]
      if (last.role === 'user' && tools?.some((tool) => tool.function.name === 'save_tile') && (change || /tile/i.test(words))) {
        if (change) save({ name: 'seeds', content: tilePage('Seeds left', '9 packets'), tile: change })
        else if (words.includes('seeds')) save({ name: 'seeds', content: tilePage('Seeds left', '4 packets') })
        else save({ name: 'garden', content: tilePage('Garden week', '3 beds') })
      } else {
        const line = last.role === 'tool' && /MEDIA:hq-tile:\S+/.exec(words)?.[0]
        chunk({ role: 'assistant', content: line ? 'Here is your tile.\n\n' + line : 'Hello from Otto.' })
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
async function openTiles(page: Page) {
  await page.locator('.place-bar').getByRole('button', { name: 'More' }).click()
  await page.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Tiles', exact: true }).click()
  const tiles = page.locator('.tiles-workspace')
  await expect(tiles).toBeVisible()
  return tiles
}
/** Light and dark, for a person to look at. */
async function look(page: Page, info: TestInfo, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await page.waitForTimeout(500)
    await page.screenshot({ path: info.outputPath(`${name}-${colorScheme}.png`) })
  }
}
async function size(app: ElectronApplication, page: Page, width: number, height: number) {
  await (await app.browserWindow(page)).evaluate((window, [w, h]) => window.setContentSize(w, h), [width, height])
  await page.waitForTimeout(300)
}
const menu = async (page: Page) => (await page.getByRole('menuitem').allInnerTexts()).map((name) => name.trim())
const titles = (page: Page) => page.locator('.tiles-workspace article').evaluateAll((all) => all.map((one) => one.querySelector('[aria-label^="Move "]')?.getAttribute('aria-label')))

test('a tile an own Bot made goes on the board, is drawn, moved, changed, and is there after a restart', async ({ hq }, info) => {
  test.setTimeout(180_000)
  const model = await maker()
  try {
    const { app } = hq
    const chat = await otto(hq, model.address)
    await openTiles(chat)
    await look(chat, info, 'empty')

    // One made in a chat goes there with its button.
    await chat.getByRole('tab', { name: 'Otto' }).click()
    await chat.locator('#composer').fill('Make me a tile for the garden')
    await chat.keyboard.press('Enter')
    await expect(chat.locator('.bubble').getByText('Here is your tile.')).toBeVisible()
    await expect(chat.getByText('hq-tile:')).toHaveCount(0)
    await look(chat, info, 'reply')
    await chat.getByRole('button', { name: 'Add to Tiles', exact: true }).click()
    const ask = chat.getByRole('dialog', { name: 'Add to Main?' })
    await expect(ask.getByText('garden.html')).toBeVisible()
    await look(chat, info, 'add')
    await ask.getByRole('button', { name: 'Add to Tiles' }).click()
    const tiles = await openTiles(chat)
    await expect(tiles.locator('article')).toHaveCount(1)
    await expect(tiles.getByRole('button', { name: 'Move Garden week' })).toBeAttached()

    // One asked for on the page comes by itself.
    await tiles.getByRole('button', { name: 'Add Tile' }).click()
    await look(chat, info, 'new')
    const editor = chat.getByRole('dialog').last()
    await editor.getByText('Live data', { exact: true }).click()
    await expect(editor.getByText('Token usage')).toBeVisible()
    await look(chat, info, 'new-live')
    await editor.getByText('Files', { exact: true }).click()
    await expect(editor.getByText('No new files or links in these chats.')).toBeVisible()
    await look(chat, info, 'new-files')
    await editor.getByText('Ask a Bot', { exact: true }).click()
    await editor.getByRole('textbox').first().fill('How many seeds are left')
    await look(chat, info, 'new-filled')
    await editor.locator('button.primary').click()
    await expect(tiles.locator('article')).toHaveCount(2, { timeout: 30_000 })
    await expect(tiles.getByRole('button', { name: 'Move Seeds left' })).toBeAttached()
    await expect(chat.getByText(/versions|hermes/i)).toHaveCount(0)
    await look(chat, info, 'board')

    const order = await titles(chat)
    const options = (title: string) => tiles.getByRole('button', { name: 'Options for ' + title }).click()
    await options('Garden week')
    await expect(chat.getByRole('menuitem').first()).toBeVisible()
    expect((await menu(chat)).join()).not.toMatch(/Versions|Desktop|Manage|Copy path/)
    await look(chat, info, 'menu')
    await chat.getByRole('menuitem', { name: 'Move earlier' }).click()
    await expect.poll(() => titles(chat)).toEqual([...order].reverse())

    // A change is drawn in the same place.
    await options('Seeds left')
    await chat.getByRole('menuitem', { name: /^Change/ }).click()
    await chat.getByRole('dialog').last().getByRole('textbox').first().fill('Count again')
    await look(chat, info, 'change')
    await chat.getByRole('dialog').last().locator('button.primary').click()
    await expect.poll(() => model.asked.some((text) => /Change my tile hq-tile:/.test(text))).toBe(true)
    await expect.poll(async () => (await Promise.all(chat.frames().map((frame) => frame.locator('body').innerText().catch(() => '')))).join(), { timeout: 30_000 }).toContain('9 packets')
    await expect(tiles.locator('article')).toHaveCount(2)
    await size(app, chat, 1440, 900)
    await look(chat, info, 'wide')
    await size(app, chat, 480, 800)
    await look(chat, info, 'narrow')
    await size(app, chat, 1280, 860)

    const kept = await titles(chat)
    const next = await hq.relaunch()
    let again: Page | undefined
    await expect.poll(async () => {
      for (const page of next.app.windows()) if (await page.locator('#composer, .tiles-workspace').first().isVisible().catch(() => false)) again = page
      return !!again
    }, { timeout: 30_000 }).toBe(true)
    if (!(await again!.locator('.tiles-workspace').isVisible())) await openTiles(again!)
    await expect.poll(() => titles(again!)).toEqual(kept)
    await look(again!, info, 'reopened')
  } finally {
    await model.close()
  }
})
