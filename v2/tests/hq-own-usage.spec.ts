import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from './support/fixture'

// The Token Usage and Files pages of the Bots HQ runs, against the real thing on this computer. The model is a small
// server here, and the older replies are made up.
test.use({ gatewayOffline: true, withAgent: true })

async function garden() {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', () => {
      if (request.url!.endsWith('/models')) {
        response.setHeader('content-type', 'application/json')
        return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
      }
      const last = (JSON.parse(body) as { messages: { role: string; content?: unknown }[] }).messages.at(-1)!
      response.setHeader('content-type', 'text/event-stream')
      const send = (more: object) => response.write('data: ' + JSON.stringify({ id: 'reply', object: 'chat.completion.chunk', model: 'garden-7b', ...more }) + '\n\n')
      const chunk = (delta: object, finish_reason: string | null = null) => send({ choices: [{ index: 0, delta, finish_reason }] })
      if (last.role === 'user' && JSON.stringify(last.content).includes('Write the plan')) {
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'planting-plan.md', content: '# Planting plan\n\n- Beans in May\n' }) } }] })
        chunk({}, 'tool_calls')
      } else {
        chunk({ role: 'assistant', content: last.role === 'user' ? 'The beans go in first.' : 'The plan is in planting-plan.md.' })
        chunk({}, 'stop')
      }
      send({ choices: [], usage: { prompt_tokens: 1200, completion_tokens: 300 } })
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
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
  if (text.includes('Write')) await button(page, 'Allow once').click()
  await expect(page.locator('.bubble').getByText(answer).last()).toBeVisible()
  await expect(page.locator('.chat-subtitle').getByText('Working…')).toHaveCount(0)
}
/** A second Bot, made outside this window, which shows it once it has loaded again. */
async function wren(page: Page) {
  await page.evaluate(async () => {
    const { bot } = await window.hq.call('hqHost', { action: 'bot', profile: 'otto' })
    await window.hq.call('hqHost', { action: 'createBot', bot: { name: 'Wren', model: bot!.model! } })
  })
  await page.reload()
  await expect(button(page, 'More').first()).toBeVisible()
}
/** Light and dark, wide and narrow, for a person to look at. */
async function look(app: ElectronApplication, page: Page, info: TestInfo, name: string) {
  const window = await app.browserWindow(page)
  const before = await window.evaluate((one) => one.getSize())
  for (const [size, width] of [['wide', 1240], ['narrow', 700]] as const) {
    await window.evaluate((one, width) => one.setSize(width, 860), width)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await page.waitForTimeout(300)
      await page.screenshot({ path: info.outputPath(`${name}-${size}-${colorScheme}.png`) })
    }
  }
  await window.evaluate((one, [width, height]) => one.setSize(width, height), before)
}
/** Three weeks of made-up replies of two Bots. */
function history(dir: string) {
  const db = new DatabaseSync(join(dir, 'hq-host', 'host.db'), { timeout: 5000 })
  try {
    const now = Date.now()
    const { provider } = db.prepare("SELECT provider FROM bots WHERE id = 'otto'").get() as { provider: string }
    const row = db.prepare("INSERT INTO messages(sid, seq, id, run, role, at, text, data) VALUES(?, ?, ?, ?, 'assistant', ?, 'Fine.', ?)")
    for (const [bot, model, size] of [['otto', provider + '/garden-7b', 900], ['wren', 'anthropic/claude-opus-9', 2600]] as const) {
      const sid = `agent:${bot}:hq-00000000-0000-4000-8000-00000000000${bot.length}`
      db.prepare("INSERT INTO chats(sid, bot, session_id, kind, label, last_seq, count, created, updated) VALUES(?, ?, ?, 'side', 'Seeds', 21, 21, ?, ?)").run(sid, bot, 'made-up-' + bot, now, now)
      for (let day = 1; day <= 20; day++)
        if (day % 6) row.run(sid, day, `old-${bot}-${day}`, `old-${bot}-${day}`, now - day * 86_400_000, JSON.stringify({ usage: { input: size * (day % 5 + 2), output: size * (day % 3 + 1), by: model } }))
    }
  } finally {
    db.close()
  }
}

test('Token Usage counts the replies of HQ’s own Bots, by day, model and Bot', async ({ hq }, info) => {
  const model = await garden()
  try {
    const chat = await otto(hq, model.address)
    const problems: string[] = []
    chat.on('pageerror', (error) => problems.push(error.message))
    await say(chat, 'What do I plant first?', 'The beans go in first.')
    // Two taps: More, then Token Usage.
    const open = async () => {
      await button(chat, 'More').first().click()
      await chat.locator('#workspace-more').getByRole('button', { name: 'Token Usage', exact: true }).click()
    }
    await open()
    const page = chat.locator('.gateway-report')
    await expect(page.getByText('1.2K in · 300 out').or(page.getByText('1,200 in · 300 out'))).toBeVisible()
    await expect(page.getByText('Garden 7B')).toBeVisible()
    // Only what was counted: no prices, sessions or skills, and one Bot needs no list.
    await expect(page.getByText(/cost|\$|Sessions|Skills|gateway|All Bots/i)).toHaveCount(0)
    await chat.keyboard.press('Escape')
    await expect(page).toHaveCount(0)

    await wren(chat)
    history(hq.dir)
    await open()
    const picker = page.getByRole('combobox', { name: 'Bot', exact: true })
    await expect(picker).toBeVisible()
    await expect(page.getByText('Wren', { exact: true }).last()).toBeVisible()
    await expect(page.getByText('Opus 9')).toBeVisible()
    await look(hq.app, chat, info, 'usage')
    await picker.selectOption({ label: 'Otto' })
    await expect(page.getByText('Opus 9')).toHaveCount(0)
    await page.getByRole('combobox', { name: 'Reporting period' }).selectOption('7')
    await expect(page.getByRole('slider')).toHaveAttribute('aria-valuemax', '7')
    await page.getByRole('combobox', { name: 'Daily metric' }).selectOption('replies')
    await expect(page.getByRole('slider', { name: 'Daily replies' })).toHaveAttribute('aria-valuetext', /1 reply/)
    await chat.keyboard.press('Escape')

    // The Chat menu's Usage opens the same page, and search finds it.
    const shown = await hq.app.browserWindow(chat)
    await shown.evaluate((window) => window.webContents.send('hq:event', { kind: 'navigate', action: 'desk.chat.usage' }))
    await expect(page.getByRole('heading', { name: 'Tokens your Bots used' }).or(page.getByText('Tokens your Bots used'))).toBeVisible()
    expect(problems).toEqual([])
  } finally {
    await model.close()
  }
})

test('Token Usage fills an unpriced reply, saves a limit per Bot and checks it before another request', async ({ hq }) => {
  const model = await garden()
  try {
    const chat = await otto(hq, model.address)
    await say(chat, 'What do I plant first?', 'The beans go in first.')
    await button(chat, 'More').first().click()
    await chat.locator('#workspace-more').getByRole('button', { name: 'Token Usage', exact: true }).click()
    const page = chat.locator('.gateway-report')
    await expect(page.getByText('No priced usage for this period')).toBeVisible()
    await button(chat, 'Model prices').click()
    const prices = chat.getByRole('dialog', { name: 'Model prices' })
    await prices.getByLabel('Input price', { exact: true }).fill('10')
    await prices.getByLabel('Output price', { exact: true }).fill('20')
    await prices.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Known spending for this period')).toBeVisible()
    await page.getByRole('combobox', { name: 'Bot', exact: true }).selectOption({ label: 'Otto' })
    await button(chat, 'Spending limits').click()
    const limits = chat.getByRole('dialog', { name: 'Spending limits' })
    await expect(limits.getByRole('heading', { name: 'Otto' })).toBeVisible()
    await limits.getByLabel('Daily limit (USD)').fill('0.01')
    await limits.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Limit reached')).toBeVisible()
    await chat.keyboard.press('Escape')
    if (!(await chat.locator('#composer').isVisible())) await button(chat, 'Chat').first().click()
    await chat.locator('#composer').fill('What should I water?')
    await chat.keyboard.press('Enter')
    await expect(chat.getByText(/This Bot reached its daily spending limit/).last()).toBeVisible()
  } finally {
    await model.close()
  }
})

test('Files is a page for everything one Bot made', async ({ hq }, info) => {
  const model = await garden()
  try {
    const chat = await otto(hq, model.address)
    const open = async () => {
      await button(chat, 'More').first().click()
      await chat.locator('#workspace-more').getByRole('button', { name: 'Files', exact: true }).click()
    }
    await open()
    await expect(chat.getByRole('main', { name: 'Files' }).getByText(/Files Otto makes or you send appear here/)).toBeVisible()
    await chat.keyboard.press('Escape')
    if (!(await chat.locator('#composer').isVisible())) await button(chat, 'Chat').first().click()
    await say(chat, 'Write the plan', 'The plan is in planting-plan.md.')
    // A reply can be kept, and is in the Library of its chat.
    await chat.locator('.assistant .bubble').last().click({ button: 'right' })
    await chat.getByRole('menuitem', { name: 'Save to Library' }).click()
    if (!(await chat.getByRole('tab', { name: 'Library' }).isVisible())) await button(chat, 'Inspector').click()
    await chat.getByRole('tab', { name: 'Library' }).click()
    await expect(chat.locator('.library')).toContainText('Saved messages')
    await chat.locator('.library .row').filter({ hasText: 'The plan is in planting-plan.md.' }).first().click()
    await expect(chat.locator('.message.match')).toHaveCount(1)

    await open()
    const page = chat.getByRole('main', { name: 'Files' })
    await expect(page.getByText(/Made by Otto/)).toBeVisible()
    await look(hq.app, chat, info, 'files')
    await page.getByText('planting-plan.md').click()
    await expect(chat.getByText('Beans in May')).toBeVisible()
    await chat.keyboard.press('Escape')

    // Another Bot has its own.
    await wren(chat)
    await open()
    await chat.getByRole('combobox', { name: 'Workspace Bot' }).selectOption({ value: 'wren' })
    await expect(page.getByText(/Files Wren makes or you send appear here/)).toBeVisible()
    // Pinned, it stays in the sidebar.
    await button(chat, 'More').first().click()
    await chat.locator('#workspace-more').getByRole('button', { name: 'Pin Files', exact: true }).click()
    await chat.keyboard.press('Escape')
    await expect(chat.getByRole('navigation').getByRole('button', { name: 'Files', exact: true }).first()).toBeVisible()
  } finally {
    await model.close()
  }
})
