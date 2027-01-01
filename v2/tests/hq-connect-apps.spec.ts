import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { composioKey, fakeComposio } from './support/fake-composio'
import { expect, test } from './support/fixture'

// Connect Apps for the Bots HQ runs, against the real thing on this computer. Composio and the model are small servers here.
test.use({ gatewayOffline: true, withAgent: true })

/** A model that calls the tool a message names. */
async function garden() {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => (body += part)).on('end', () => {
      if (request.url!.endsWith('/models')) return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
      const { messages, tools = [] } = JSON.parse(body) as { messages: { role: string; content?: unknown }[]; tools?: { function: { name: string } }[] }
      const last = messages.at(-1)!
      const chunk = (delta: object, finish_reason: string | null = null) =>
        response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      response.setHeader('content-type', 'text/event-stream')
      if (last.role === 'user' && JSON.stringify(last.content).includes('Invite Ivy') && tools.some((tool) => tool.function.name === 'use_app_tool')) {
        const input = { tool: 'GMAIL_SEND_EMAIL', arguments: { to: 'ivy@example.com', subject: 'Lunch on Friday', body: 'Hi Ivy,\n\nLunch on Friday at noon?' } }
        chunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'use_app_tool', arguments: JSON.stringify(input) } }] })
        chunk({}, 'tool_calls')
      } else {
        chunk({ content: last.role === 'tool' ? 'The invitation is sent.' : 'I have no app for that yet.' })
        chunk({}, 'stop')
      }
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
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
  const window = await app.browserWindow(page)
  for (const [size, width] of [['wide', 1180], ['narrow', 720]] as const) {
    await window.evaluate((shown, width) => shown.setContentSize(width, 800), width)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await page.waitForTimeout(300)
      await page.screenshot({ path: info.outputPath(`${name}-${size}-${colorScheme}.png`) })
    }
  }
}

test('an own Bot gets an app: the key, the sign-in, the access, and a question before it sends', async ({ hq }, info) => {
  test.setTimeout(120_000)
  const model = await garden()
  const composio = fakeComposio()
  const service = await composio.listen()
  const { app } = hq
  try {
    await app.evaluate(({ shell }, address) => {
      const next = globalThis.fetch
      globalThis.fetch = (input, init) => {
        const url = String(input instanceof Request ? input.url : input)
        return url.startsWith('https://backend.composio.dev/') ? next(address + url.slice('https://backend.composio.dev'.length), init) : next(input, init)
      }
      shell.openExternal = async (url) => { process.env.HQ_OPENED = url }
    }, service.address)
    const chat = await otto(hq, model.address)
    await chat.getByRole('button', { name: 'More', exact: true }).first().click()
    await chat.screenshot({ path: info.outputPath('0-more.png') })
    const more = chat.locator('#workspace-more')
    const apps = more.getByRole('button', { name: 'Connect Apps', exact: true })
    await expect(apps).toHaveAccessibleDescription('Add connectors like Notion and Slack')
    await more.getByRole('button', { name: 'Pin Connect Apps', exact: true }).click()
    await apps.click()
    const page = chat.getByRole('dialog', { name: 'Connect Apps', exact: true })
    await expect(page.locator('[data-app="composio-gmail"]').first()).toBeVisible()
    // Nothing that only a Hermes Bot has.
    await expect(page).not.toContainText(/gateway|Hermes|Nous|Vault|its browser/i)
    await look(app, chat, info, '1-apps')

    // Browse the supplied catalog without a project, external sign-in or access grant.
    const add = page.getByRole('button', { name: 'Add connector', exact: true })
    await expect(add).toBeInViewport()
    await add.click()
    const search = page.getByRole('searchbox', { name: 'Search all apps' })
    await expect(search).toBeFocused()
    for (const name of ['Notion', 'Slack']) {
      const appId = 'composio-' + name.toLowerCase()
      await expect(page.locator('[data-app="' + appId + '"]')).toHaveCount(1)
      await expect(page.locator('[data-apps="popular"] [data-app="' + appId + '"]')).toBeVisible()
      await search.fill(name)
      await page.getByRole('button', { name: new RegExp('^Set up ' + name + ' ·') }).click()
      await expect(page.getByLabel('Composio key')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Continue to ' + name })).toBeDisabled()
      await page.getByRole('button', { name: 'Back to apps' }).click()
      await expect(search).toHaveValue(name)
      await search.clear()
    }
    expect(composio.state.pending).toHaveLength(0)
    await page.getByRole('button', { name: 'Back to apps' }).click()
    await expect(add).toBeVisible()
    await chat.keyboard.press('Escape')
    await chat.locator('.place-bar [data-place="connect-apps"]').click()
    await expect(add).toBeVisible()
    await chat.keyboard.press('Escape')
    await chat.getByRole('button', { name: 'Search', exact: true }).click()
    const palette = chat.getByRole('dialog', { name: 'Search', exact: true })
    const hit = palette.getByRole('option').locator('strong').filter({ hasText: /^Connect Apps$/ })
    for (const term of ['Add connector', 'Notion', 'Slack']) {
      await palette.getByRole('combobox').fill(term)
      await expect(hit).toHaveCount(1)
    }
    await hit.click()
    await expect(add).toBeVisible()

    // The first app asks for the key, and goes on to the sign-in by itself.
    await page.getByRole('button', { name: /^Set up Gmail/ }).first().click()
    await expect(page).not.toContainText(/gateway|Hermes|Nous|Vault/i)
    await look(app, chat, info, '2-key')
    await page.locator('input[type=password]').fill(composioKey)
    await page.getByRole('button', { name: 'Continue to Gmail' }).click()
    await expect(page.getByText('Finish signing in in your browser', { exact: false }).first()).toBeVisible()
    await expect.poll(() => app.evaluate(() => process.env.HQ_OPENED)).toMatch(/^https:\/\/connect\.composio\.dev\/link\/ca_/)
    await look(app, chat, info, '3-sign-in')
    composio.finish()
    await expect(page.getByText('Connected as me@example.com')).toBeVisible({ timeout: 15_000 })

    const access = page.getByRole('switch', { name: 'Composio apps for Otto' })
    if ((await access.getAttribute('aria-checked')) !== 'true') await access.click()
    await expect(access).toHaveAttribute('aria-checked', 'true')
    await expect(page).toContainText('Unless you turn on auto-approval for a Bot, HQ always asks you first')
    await expect(page).not.toContainText(/gateway|Hermes|Vault/i)
    await look(app, chat, info, '4-connected')

    // A second account of the same app.
    await page.getByRole('button', { name: 'Add another account' }).click()
    await page.getByLabel('Account name').fill('Work')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect.poll(() => composio.state.pending.length).toBe(1)
    composio.finish()
    await expect(page.getByRole('button', { name: 'Disconnect work' })).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Disconnect work' }).click()
    await page.getByRole('button', { name: 'Disconnect', exact: true }).last().click()
    await expect(page.getByRole('button', { name: 'Disconnect work' })).toHaveCount(0)

    // The project's own page.
    await page.getByRole('button', { name: 'Back to apps' }).click()
    await expect(page.locator('[data-apps="mine"]')).toContainText('Gmail')
    await look(app, chat, info, '5-yours')
    await page.getByRole('button', { name: 'Composio settings' }).click()
    const project = chat.getByRole('dialog', { name: /Composio/ })
    await project.getByRole('button', { name: 'Manage project and Bot access' }).click()
    await expect(project.getByRole('button', { name: /^Remove key/ })).toBeVisible()
    await expect(project).not.toContainText(/gateway|Hermes|Vault|Unlink/i)
    await look(app, chat, info, '6-project')
    await project.getByRole('button', { name: /^Bot access/ }).click()
    await expect(project).toContainText('Otto')
    await expect(project).not.toContainText(/@otto|environment|server/i)
    await look(app, chat, info, '7-access')
    for (let i = 0; i < 3 && (await chat.getByRole('dialog').count()); i++) await chat.keyboard.press('Escape')
    await expect(chat.getByRole('dialog')).toHaveCount(0)

    // The Bot can use it now, and asks before it sends.
    await chat.locator('#composer').fill('Invite Ivy to lunch on Friday')
    await chat.keyboard.press('Enter')
    const request = chat.getByLabel('Request details')
    await expect(request).toContainText('Account: the only one')
    // Who gets it shows without opening anything.
    await expect(request).toContainText('to: "ivy@example.com"')
    await expect(request).toHaveClass(/words/)
    expect(composio.state.ran).toHaveLength(0)
    await expect(chat.getByRole('button', { name: /this chat/i })).toHaveCount(0)
    await look(app, chat, info, '8-question')
    await chat.getByRole('button', { name: /^Allow/ }).first().click()
    await expect(chat.locator('.bubble').getByText('The invitation is sent.')).toBeVisible()
    expect(composio.state.ran.map((one) => one.tool_slug)).toEqual(['GMAIL_SEND_EMAIL'])

    // The same account can now send without another decision, after explicit approval for Otto.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const { message } = args.at(-1) as Electron.MessageBoxOptions
        return { response: message === 'Auto-approve all requests for Otto?' ? 1 : 0, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    // The last layout check left the window at 720 points with the Bot list hidden.
    await chat.getByRole('button', { name: 'Show sidebar', exact: true }).click()
    await chat.locator('.bot-button', { hasText: 'Otto' }).click({ button: 'right' })
    await chat.getByRole('menuitem', { name: 'Edit Bot', exact: true }).click()
    const edit = chat.getByRole('dialog', { name: 'Edit Bot' })
    await edit.getByRole('switch', { name: 'Auto-approve all requests' }).click()
    await edit.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(edit).toHaveCount(0)
    if (await chat.locator('.sidebar').isVisible()) await chat.keyboard.press('Escape')
    await chat.locator('.place-bar [data-place="connect-apps"]').click()
    await page.getByRole('button', { name: 'Composio settings' }).click()
    await project.getByRole('button', { name: 'Manage project and Bot access' }).click()
    await project.getByRole('button', { name: /^Bot access/ }).click()
    await expect(project).toContainText('This Bot auto-approves requests.')
    for (let i = 0; i < 3 && (await chat.getByRole('dialog').count()); i++) await chat.keyboard.press('Escape')
    await expect(chat.getByRole('dialog')).toHaveCount(0)
    await chat.locator('#composer').fill('Invite Ivy to lunch again')
    await chat.keyboard.press('Enter')
    await expect(chat.locator('.bubble').getByText('The invitation is sent.')).toHaveCount(2)
    await expect(request).toHaveCount(0)
    expect(composio.state.ran.map((one) => one.tool_slug)).toEqual(['GMAIL_SEND_EMAIL', 'GMAIL_SEND_EMAIL'])
  } finally {
    await model.close()
    await service.close()
  }
})

test('a Bot signs in to Notion without a project key, starts read-only, and disconnects', async ({ hq }) => {
  const model = await garden()
  try {
    await hq.app.evaluate(({ shell }) => {
      const next = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url === 'https://mcp.notion.com/register') return Response.json({ client_id: 'local-fixture' })
        if (url === 'https://mcp.notion.com/token') return Response.json({ token_type: 'Bearer', access_token: 'no-real-token' })
        if (/^https:\/\//.test(url)) throw Error('No network in this test')
        return next(input, init)
      }
      shell.openExternal = async (url) => {
        const auth = new URL(url)
        if (auth.origin !== 'https://mcp.notion.com') throw Error('Unexpected service')
        const callback = new URL(auth.searchParams.get('redirect_uri')!)
        if (callback.hostname !== '127.0.0.1') throw Error('Unexpected redirect')
        callback.searchParams.set('code', 'fictitious')
        callback.searchParams.set('state', auth.searchParams.get('state')!)
        await next(callback)
      }
    })
    const chat = await otto(hq, model.address)
    await chat.getByRole('button', { name: 'More', exact: true }).first().click()
    await chat.locator('#workspace-more').getByRole('button', { name: 'Connect Apps', exact: true }).click()
    const page = chat.getByRole('dialog', { name: 'Connect Apps', exact: true })
    const connect = page.getByRole('button', { name: 'Sign in to Notion', exact: true })
    await connect.click()
    const toggle = page.getByRole('switch', { name: 'Allow changes in Notion' })
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: 'Disconnect Notion' }).click()
    await page.getByRole('button', { name: 'Remove access', exact: true }).click()
    await expect(connect).toBeVisible()
    await expect(page.getByLabel('Composio key')).toHaveCount(0)
  } finally { await model.close() }
})

test('MCP in Connect Apps keeps the draft through More, a pin, search and removing a server', async ({ hq }) => {
  const model = await garden()
  const { app } = hq
  try {
    await app.evaluate(({ dialog }) => {
      const next = globalThis.fetch
      globalThis.fetch = async (target, init) => {
        if (String(target) !== 'https://garden.example/mcp') return next(target, init)
        const { id, method } = JSON.parse(String(init?.body))
        if (method === 'notifications/initialized') return new Response(null, { status: 202 })
        const result = method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
          : { tools: [{ name: 'water_flowers', inputSchema: { type: 'object' } }] }
        return Response.json({ jsonrpc: '2.0', id, result })
      }
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const { message, detail } = args.at(-1) as Electron.MessageBoxOptions
        return { response: message === 'Test and save “Garden”?' && detail?.includes('https://garden.example/mcp') ? 1 : 0, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    const chat = await otto(hq, model.address)
    const draft = chat.locator('#composer')
    await draft.fill('Leave the tulips alone')
    await chat.getByRole('button', { name: 'More', exact: true }).first().click()
    const more = chat.locator('#workspace-more')
    await more.getByRole('button', { name: 'Pin Connect Apps', exact: true }).click()
    await more.getByRole('button', { name: 'Connect Apps', exact: true }).click()
    const page = chat.getByRole('dialog', { name: 'Connect Apps', exact: true })
    const search = page.getByRole('searchbox', { name: 'Search all apps' })
    await search.fill('MCP')
    await expect(page.getByRole('button', { name: 'Add MCP server' })).toBeVisible()
    await search.press('Enter')
    const add = chat.getByRole('dialog', { name: 'Add MCP server' })
    await expect(add.getByLabel('Name', { exact: true })).toBeFocused()
    await add.getByLabel('Name', { exact: true }).fill('Garden')
    await add.getByLabel('MCP address').fill('https://garden.example/mcp')
    await add.getByLabel('Bearer token (optional)').fill('fictional-token')
    await add.getByRole('button', { name: 'Test and save' }).click()
    const details = chat.getByRole('dialog', { name: 'Garden', exact: true })
    await expect(details).toContainText('water_flowers')
    const grant = details.getByRole('switch', { name: 'MCP access for Otto' })
    await expect(grant).toHaveAttribute('aria-checked', 'false')
    await grant.click()
    await expect(grant).toHaveAttribute('aria-checked', 'true')
    await chat.keyboard.press('Escape')
    await expect(search).toHaveValue('MCP')
    // The search box regains focus. Escape clears its filter before closing Connect Apps.
    await expect(search).toBeFocused()
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await expect(page).toBeVisible()
    await chat.keyboard.press('Escape')
    await expect(page).toHaveCount(0)
    await expect(draft).toHaveValue('Leave the tulips alone')
    await chat.locator('.place-bar [data-place="connect-apps"]').click()
    await page.getByRole('button', { name: /^Garden/ }).click()
    await expect(grant).toHaveAttribute('aria-checked', 'true')
    await grant.click()
    await expect(grant).toHaveAttribute('aria-checked', 'false')
    await chat.keyboard.press('Escape')
    await chat.keyboard.press('Escape')
    await chat.getByRole('button', { name: 'Search', exact: true }).click()
    const query = chat.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
    await query.fill('MCP servers')
    await chat.getByRole('option').filter({ hasText: 'Connect Apps' }).first().click()
    await page.getByRole('button', { name: /^Garden/ }).click()
    await details.getByRole('button', { name: 'Remove server' }).click()
    await chat.getByRole('dialog', { name: 'Remove Garden?' }).getByRole('button', { name: 'Remove server' }).click()
    await expect(page.getByRole('button', { name: /^Garden/ })).toHaveCount(0)
    await chat.keyboard.press('Escape')
    await expect(draft).toHaveValue('Leave the tulips alone')
  } finally {
    await model.close()
  }
})
