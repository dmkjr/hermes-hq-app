import { here } from './support/platform'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, jasper, test } from './support/fixture'
import { services } from './support/services'
import { openViewer } from './support/viewer'
import { shellRoute } from '../src/shared/shells'
import { watchBase as base } from '../src/shared/watch'

test('Bot info shows the browser profile, and unreadable Chrome sign-ins come with the steps to fix it', async ({
  hq: { page, server },
}, info) => {
  let window = 'hidden'
  services(server, ({ path, method, body }) => {
    if (path === base + '/health')
      return { installed: true, protocol: 3, features: { control: true, choice: true } }
    if (path === base + '/choice') {
      if (method === 'POST') window = String(body.window)
      return {
        schema: 'hermes-hq-browser.choice.v1',
        profile: 'jasper',
        changeable: true,
        mode: 'own',
        window,
      }
    }
    if (path === base + '/chrome-profiles')
      return { supported: false, reason: 'no_access', program: '/Users/me/hermes/bin/python3', profiles: [] }
  })
  await jasper(page)
  await page.locator('#composer').fill('Keep my draft')
  const row = page.getByRole('button', { name: /Profile and Window/ })
  await expect(row).toContainText('Its Own')
  await row.click()
  const dialog = page.getByRole('dialog', { name: 'Profile and Window' })
  await expect(dialog.getByRole('button', { name: 'Back to browser' })).toHaveCount(0)
  await dialog.getByRole('button', { name: /Choose a profile/ }).click()
  await expect(dialog).toContainText(
    'Full Disk Access, click +, press Command-Shift-G and add “/Users/me/hermes/bin/python3”',
  )
  await dialog.screenshot({ path: info.outputPath('full-disk-access.png'), scale: 'css' })
  await page.keyboard.press('Escape')
  await expect(row).toBeVisible()
  await expect(page.locator('#composer')).toHaveValue('Keep my draft')
})

test('a Mac screen that can’t be controlled says why and leads to setup', async ({
  hq: { app, page, server },
}, info) => {
  test.skip(process.platform === 'linux')
  server.display.mode = 'mac'
  let health: Record<string, unknown> = {
    installed: true,
    control: false,
    helper: { locked: true, secure_input: true },
  }
  services(server, ({ path }) => (path === '/api/plugins/hermes-hq-screen/health' ? health : 404))
  await page.locator('.computer-card').click()
  const viewer = await openViewer(app, page, 'screen', () =>
    page.getByRole('button', { name: 'View screen' }).click(),
  )
  const notes = viewer.locator('.screen-notes')
  await expect(notes).toContainText(here('Control needs setup on this Mac'))
  await expect(notes).toContainText('The Mac is locked')
  await expect(notes).toContainText('A password field has focus')
  await expect(viewer.getByRole('button', { name: 'Take control' })).toBeDisabled()
  await viewer.screenshot({ path: info.outputPath('screen-notes.png'), scale: 'css' })
  await notes.getByRole('button', { name: 'Enable Screen Control' }).click()
  const setup = viewer.getByRole('dialog', { name: 'Enable Screen Control' })
  await expect(setup).toContainText('Your whole screen is shared')
  await setup.getByRole('button', { name: 'Check Setup' }).click()
  await expect(setup.getByRole('status')).toContainText('screen sharing')
  await setup.screenshot({ path: info.outputPath('enable-control.png'), scale: 'css' })
  await setup.getByRole('button', { name: 'Enable Control with Hermes' }).click()
  await expect(page.getByRole('dialog', { name: 'Set up screen sharing' })).toBeVisible()
})

/** Run this window as if its gateway were a hosted agent, without a real address. */
async function hosted(app: ElectronApplication) {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    type Handler = (event: unknown, key: string, payload: unknown) => Promise<unknown>
    const handler = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers.get(
      'hq:call',
    )!
    BrowserWindow.getAllWindows()[0].webContents.ipc.handle(
      'hq:call',
      async (event, key: string, payload: unknown) => {
        const answer = await handler(event, key, payload)
        return key === 'host'
          ? { ...(answer as object), cloudAgent: 'studio.agents.nousresearch.com' }
          : answer
      },
    )
  })
}
test('a Hermes Cloud agent without Screen explains the size and opens Hermes Cloud', async ({
  hq: { app, page, server },
}, info) => {
  test.skip(process.platform === 'linux')
  server.display.installed = false
  await hosted(app)
  await page.reload()
  await jasper(page)
  await page.locator('#composer').fill('Keep my draft')
  await expect(page.locator('.computer-card')).toContainText('Screen Isn’t Included')
  await page.locator('.computer-card').click()
  const computer = page.getByRole('dialog', { name: 'Bot’s computer' })
  await expect(computer).toContainText('8 GB of memory or more')
  await expect(computer.getByRole('button', { name: 'Set up screen sharing' })).toHaveCount(0)
  await computer.screenshot({ path: info.outputPath('cloud-screen.png'), scale: 'css' })
  await computer.getByRole('button', { name: 'Agent Size…' }).click()
  await expect(page.getByRole('dialog', { name: 'Hermes Cloud' })).toBeVisible()
  await expect(computer).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('#composer')).toHaveValue('Keep my draft')
})

test('Terminal offers the add-on update, then asks before opening a printed link', async ({
  hq: { app, page, server },
}, info) => {
  test.setTimeout(120_000)
  let ready = false
  services(server, ({ path }) =>
    path === '/api/plugins/hermes-hq-push/status'
      ? ready
        ? { terminal: true, terminalOff: false }
        : {}
      : 404,
  )
  server.gateway.on('connection', (ws, req) => {
    if (!req.url?.startsWith(shellRoute)) return
    ws.send(JSON.stringify({ type: 'ready', shell: '/bin/zsh', offset: 0, resumed: false }))
    ws.send(Buffer.from('https://example.com/device?code=1234\r\n'))
  })
  await app.evaluate(({ dialog, systemPreferences, BrowserWindow, shell }) => {
    const host = BrowserWindow.getAllWindows()[0]
    host.removeAllListeners('blur')
    host.isFocused = () => true
    host.isVisible = () => true
    host.isMinimized = () => false
    dialog.showMessageBoxSync = () => 1
    systemPreferences.canPromptTouchID = () => true
    systemPreferences.promptTouchID = async () => {}
    const opened: string[] = []
    Object.assign(globalThis, { openedLinks: opened })
    shell.openExternal = async (url) => void opened.push(url)
  })
  await jasper(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('More').click()
  await page
    .getByRole('group', { name: 'More destinations' })
    .getByRole('button', { name: 'Terminal', exact: true })
    .click()
  await button('Enable Terminal').click()
  await button('Unlock Terminal').click()
  const panel = page.getByRole('main', { name: 'Terminal' })
  await expect(panel.getByRole('heading', { name: 'Update the Add-on' })).toBeVisible()
  await expect(panel.getByRole('alert')).toContainText('needs version 0.9.25 or later')
  await panel.screenshot({ path: info.outputPath('terminal-update.png'), scale: 'css' })
  await button('Update Add-on').click()
  await expect(page.getByRole('dialog')).toContainText('HQ add-ons')
  await page.keyboard.press('Escape')
  await expect(panel.getByRole('alert')).toContainText('has restarted, try again')
  ready = true
  await button('Try again').click()
  const line = panel.locator('.xterm-rows').getByText('https://example.com/device?code=1234').first()
  await expect(line).toBeVisible({ timeout: 25_000 })
  const at = (await panel.locator('.xterm-rows > div').first().boundingBox())!
  const open = async () => {
    await page.mouse.move(at.x + 50, at.y + at.height / 2)
    await page.mouse.move(at.x + 60, at.y + at.height / 2)
    await page.mouse.click(at.x + 60, at.y + at.height / 2)
  }
  await open()
  const prompt = page.getByRole('dialog', { name: 'Open Link from Terminal?' })
  await expect(prompt).toContainText('https://example.com/device?code=1234')
  await prompt.screenshot({ path: info.outputPath('terminal-link.png'), scale: 'css' })
  await prompt.getByRole('button', { name: 'Cancel' }).click()
  const links = () => app.evaluate(() => (globalThis as unknown as { openedLinks: string[] }).openedLinks)
  expect(await links()).toEqual([])
  await open()
  await prompt.getByRole('button', { name: 'Open', exact: true }).click()
  await expect.poll(links).toEqual(['https://example.com/device?code=1234'])
})

test('Connect Apps switches the Bot it connects for', async ({ hq: { page, server } }) => {
  await jasper(page)
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('button', { name: 'Connect Apps', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect Apps', exact: true })
  const picker = dialog.getByLabel('Connect for')
  await expect(picker).toHaveValue('jasper')
  const other = (
    await picker.locator('option').evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value))
  ).find((id) => id !== 'jasper')!
  server.calls.length = 0
  await picker.selectOption(other)
  await expect(picker).toHaveValue(other)
  await expect
    .poll(() => server.calls.some((c) => c.method === 'connectors.list' && c.profile === other))
    .toBe(true)
})

test('Connect Apps lists and removes a server the Bot already has when Hermes has no presets', async ({
  hq: { page, server },
}, info) => {
  const original = server.answer.bind(server)
  server.servers = ['linear', 'local-notes']
  server.answer = (profile, method, q) => (method === 'mcp.catalog' ? { servers: [] } : original(profile, method, q))
  await jasper(page)
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('button', { name: 'Connect Apps', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect Apps', exact: true })
  const manage = dialog.getByRole('button', { name: 'Manage Linear · Via Bot server', exact: true })
  await expect(manage).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Manage Local Notes · Via Bot server', exact: true })).toBeVisible()
  await dialog.screenshot({ path: info.outputPath('bot-servers.png'), scale: 'css' })
  await manage.click()
  await expect(dialog.locator('.connected-text')).toContainText('Connected')
  await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click()
  await dialog.locator('.connect-confirm').getByRole('button', { name: 'Disconnect', exact: true }).click()
  await expect.poll(() => server.servers).toEqual(['local-notes'])
})

const search = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Search', exact: true }).first().click()
  const input = page.getByRole('dialog', { name: 'Search', exact: true }).getByRole('combobox')
  await input.fill(name)
  await expect(page.getByRole('option').first()).toContainText(name)
  await input.press('Enter')
}
const post = 'POST /api/tools/toolsets/web/post-setup'
test('All Tools asks before turning everything off, and a toolset sets its services, keys and install', async ({
  hq: { page, server },
}, info) => {
  const original = server.answer.bind(server)
  const enabled = new Set(['web', 'files', 'discord'])
  server.answer = (profile, method, q) => {
    if (method === 'profiles.configure' && q.enabled_toolsets) {
      enabled.clear()
      for (const name of q.enabled_toolsets) enabled.add(name)
    }
    const result = original(profile, method, q)
    if (method === 'profiles.describe' && q.name === 'jasper')
      return {
        ...(result as object),
        toolsets: ['web', 'files', 'discord'].map((name) => ({
          name,
          label: name,
          enabled: enabled.has(name),
        })),
      }
    return result
  }
  const use = { search: 'alpha', extract: 'alpha' } as Record<string, string>
  let saved = true,
    polls = 0
  const calls = services(server, ({ path, method, body }) => {
    if (path === '/api/tools/toolsets/web/post-setup') return { ok: true, name: 'tools-post-setup' }
    if (path === '/api/actions/tools-post-setup/status')
      return polls++
        ? { running: false, exit_code: 0, lines: ['Done'] }
        : { running: true, lines: ['Downloading'] }
    if (path === '/api/env' && method === 'DELETE') {
      saved = false
      return { ok: true }
    }
    if (path === '/api/tools/toolsets/web/env') {
      saved = true
      return { ok: true, name: 'web', saved: Object.keys(body.env as object) }
    }
    if (path === '/api/tools/toolsets/web/provider') {
      use[String(body.capability)] = String(body.provider).toLowerCase()
      return { ok: true, name: 'web' }
    }
    if (path === '/api/tools/toolsets/web/models') return { has_models: false }
    if (path === '/api/tools/toolsets/web/config')
      return {
        name: 'web',
        active_search_backend: use.search,
        active_extract_backend: use.extract,
        providers: [
          {
            name: 'Alpha',
            is_active: true,
            status: 'ready',
            web_backend: 'alpha',
            capabilities: ['search', 'extract'],
            env_vars: [
              { key: 'ALPHA_KEY', prompt: 'Alpha API Key', url: 'https://example.com/keys', is_set: saved },
            ],
          },
          {
            name: 'Beta',
            status: 'needs_setup',
            web_backend: 'beta',
            capabilities: ['extract'],
            post_setup: 'beta-reader',
            env_vars: [],
          },
        ],
      }
    return 404
  })
  await jasper(page)
  await search(page, 'Tools & permissions')
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true })
  const all = panel.getByRole('switch', { name: 'All Tools' })
  await expect(all).toBeChecked()
  await all.click()
  const ask = page.getByRole('dialog', { name: 'Turn Off All Tools for Jasper?' })
  await expect(ask).toContainText('Jasper won’t be able to use any tools in new chats.')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  expect(server.calls.filter((c) => c.method === 'profiles.configure')).toHaveLength(0)
  await all.click()
  await ask.getByRole('button', { name: 'Turn Off' }).click()
  await expect(all).not.toBeChecked()
  await expect(panel.getByRole('switch', { name: 'Use web' })).not.toBeChecked()
  await expect(panel.getByRole('switch', { name: 'Use discord' })).toBeChecked()
  await all.click()
  await expect(all).toBeChecked()
  expect(
    server.calls.filter((c) => c.method === 'profiles.configure').map((c) => c.params.enabled_toolsets),
  ).toEqual([['discord'], ['web', 'files', 'discord']])

  await panel.getByRole('button', { name: 'Configure web' }).click()
  const editor = page.getByRole('dialog', { name: 'Configure web' })
  await expect(editor).toContainText('Search: alpha · Extract: alpha')
  await expect(editor.getByRole('button', { name: 'Get a Key' })).toBeVisible()
  await editor.getByRole('button', { name: /Alpha API Key/ }).click()
  await editor.screenshot({ path: info.outputPath('toolset-key.png'), scale: 'css' })
  await editor.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(editor).toContainText('Jasper loses this key.')
  await editor.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(editor.getByRole('button', { name: /Alpha API Key/ })).toContainText('Not Set')
  await editor.getByRole('button', { name: /Alpha API Key/ }).click()
  await editor.getByLabel('ALPHA_KEY').fill('made-up-value')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor.getByRole('button', { name: /Alpha API Key/ })).not.toContainText('Not Set')
  await editor.getByLabel('Toolset provider').selectOption('Beta')
  await expect(editor).toContainText('Setup required')
  await editor.getByRole('button', { name: 'Use for Extract' }).click()
  await expect(editor).toContainText('Search: alpha · Extract: beta')
  await expect(editor).toContainText('Extract backend')
  await expect(editor).toContainText('This backend needs a one-time install (beta-reader).')
  await editor.getByRole('button', { name: 'Run Setup' }).click()
  await expect(editor).toContainText('Installing…')
  await editor.screenshot({ path: info.outputPath('toolset-install.png'), scale: 'css' })
  await expect(editor).toContainText('Setup complete. beta-reader installed.')
  const writes = calls
    .filter((c) => c.method !== 'GET')
    .map((c) => [c.profile, c.method + ' ' + c.path, c.body])
  expect(writes).toEqual([
    ['jasper', 'DELETE /api/env', { key: 'ALPHA_KEY' }],
    ['jasper', 'PUT /api/tools/toolsets/web/env', { env: { ALPHA_KEY: 'made-up-value' } }],
    ['jasper', 'PUT /api/tools/toolsets/web/provider', { provider: 'Beta', capability: 'extract' }],
    ['jasper', post, { key: 'beta-reader' }],
  ])
})

test('Skills say what they do and turn off the ones never used', async ({ hq: { page, server } }, info) => {
  const original = server.answer.bind(server)
  let off: string[] = ['drafts']
  const names = ['drafts', 'atlas', 'notes', 'garden']
  server.answer = (profile, method, q) => {
    if (method === 'profiles.configure' && q.disabled_skills) off = q.disabled_skills
    const result = original(profile, method, q)
    if (method === 'profiles.describe' && q.name === 'jasper')
      return { ...(result as object), skills: names.map((name) => ({ name, enabled: !off.includes(name) })) }
    return result
  }
  services(server, ({ path }) =>
    path === '/api/skills'
      ? {
          items: [
            { name: 'drafts', description: 'Saves drafts', category: 'writing', usage: 0 },
            { name: 'atlas', description: 'Finds places on a map', category: 'research', usage: 12 },
            { name: 'notes', description: 'Keeps a journal', category: 'writing', usage: 0, locked: true },
            { name: 'garden', description: 'Plans a planting calendar', category: 'home', usage: 0 },
          ],
        }
      : 404,
  )
  await jasper(page)
  await page.locator('.place-bar').getByRole('button', { name: 'More', exact: true }).click()
  await page
    .getByRole('group', { name: 'More destinations' })
    .getByRole('button', { name: 'Skills', exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Skills', exact: true })
  const rows = dialog.locator('.app-name')
  await expect(rows.first()).toContainText('Research · Used 12 times · Finds places on a map')
  await expect(rows.filter({ hasText: 'notes' })).toContainText('Writing · Locked · Keeps a journal')
  await dialog.screenshot({ path: info.outputPath('skills.png'), scale: 'css' })
  await dialog.getByRole('searchbox', { name: 'Search skills' }).fill('journal')
  await expect(rows).toHaveCount(1)
  // The search never narrows what is turned off.
  await dialog.getByRole('button', { name: 'Disable Unused' }).click()
  const ask = page.getByRole('dialog', { name: 'Turn Off 2 Unused Skills for Jasper?' })
  await expect(ask).toContainText('These skills have never been used.')
  await ask.getByRole('button', { name: 'Turn Off' }).click()
  await expect(dialog.getByText('Updated 2 items for new chats.')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Disable Unused' })).toBeDisabled()
  expect(off.sort()).toEqual(['drafts', 'garden', 'notes'])
  expect(server.calls.filter((c) => c.method === 'profiles.configure')).toHaveLength(1)
})
