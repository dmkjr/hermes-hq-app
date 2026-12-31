import { accountAction, expect, jasper, test } from './support/fixture'

test('Connect apps keeps Workspace optional', async ({ hq: { page } }) => {
  await jasper(page)
  await accountAction(page, 'Connect apps')
  await expect(page.locator('.app-name').first()).toBeVisible()
  await expect(page.locator('.app-workspace')).toHaveCount(0)
})

test.describe('Connection management', () => {
  test.use({ withWorkspace: true })

  test('separates expired access, preserves the draft and returns keyboard focus', async ({
    hq: { page, server, resize },
  }, info) => {
    await jasper(page)
    const draft = page.locator('#composer')
    await draft.fill('Keep the connection notes')
    const original = server.answer.bind(server)
    server.answer = (profile, method, params) => {
      if (method === 'connectors.list')
        return {
          available: true,
          connectors: [
            { connector: 'gmail', enabled: true, connected: true, connection_status: 'active' },
            { connector: 'slack', enabled: true, connected: true, connection_status: 'expired' },
            { connector: 'github', enabled: false, connected: true, connection_status: 'active' },
          ],
        }
      if (method === 'connectors.connect')
        return { targets: [{ name: 'slack', state: 'connected' }], settled: true }
      return original(profile, method, params)
    }
    await accountAction(page, 'Connect apps')
    const dialog = page.getByRole('dialog', { name: 'Connect Apps' })
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    const mine = dialog.getByRole('region', { name: 'Your apps' })
    await expect(mine.locator('.app-name').first()).toHaveText(/Slack\s*Via Nous\s*Sign-in expired/)
    await expect(mine.locator('[data-app="nous-gmail"]')).toBeVisible()
    await expect(mine.locator('[data-app="nous-github"]')).toBeVisible()
    await expect(mine.locator('.app-name')).toHaveCount(4)
    await expect(dialog.getByRole('region', { name: 'Popular' }).locator('.app-name')).toHaveCount(8)
    await button('Browse all apps').click()
    await expect(dialog.getByRole('region', { name: 'All apps' }).locator('.app-name')).toHaveCount(60)
    await button('Back to apps').click()
    for (const theme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
      for (const [w, h] of [
        [1440, 900],
        [520, 500],
      ]) {
        await resize(w, h)
        await expect(button('Refresh apps')).toBeInViewport()
        expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
        await dialog.screenshot({ path: info.outputPath(`connections-${theme}-${w}.png`), scale: 'css' })
      }
    }
    await dialog.getByRole('combobox', { name: 'App category' }).selectOption('Developer')
    await expect(dialog.locator('[data-app="nous-github"]')).toBeVisible()
    await expect(dialog.locator('[data-app="nous-gmail"]')).toHaveCount(0)
    await dialog.getByRole('searchbox').fill('unfinished')
    await button('Clear search').last().press('Enter')
    const slack = dialog.locator('[data-app="nous-slack"]')
    await slack.press('Enter')
    await expect(button('Back to apps')).toBeFocused()
    await button('Back to apps').press('Enter')
    await expect(slack).toBeFocused()
    await button('Reconnect Slack · Via Nous').press('Enter')
    await expect
      .poll(() => server.calls.filter((c) => c.method === 'connectors.connect').map((c) => c.params))
      .toEqual([{ profile: 'jasper', owner: { type: 'account' }, connectors: ['slack'], reconnect: true }])
    // The finished sign-in opens its own page. Nothing is sent to the Bot.
    await expect(dialog.getByRole('heading', { name: 'Slack' })).toBeVisible()
    await button('Back to apps').click()
    await dialog.getByRole('combobox', { name: 'App category' }).selectOption('')
    await button('Manage Gmail · Via Nous').press('Enter')
    await expect(dialog).toContainText('Via Nous')
    await expect(dialog).toContainText('Try it')
    await expect(dialog.getByRole('button', { name: /^Bots/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(draft).toHaveValue('Keep the connection notes')
    expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
  })

  test('one click opens the sign-in, waits for it and offers something to try', async ({
    hq: { page, server, app },
  }, info) => {
    let signedIn = false, begun = false
    const original = server.answer.bind(server)
    server.answer = (profile, method, params) => {
      const target = { name: 'linear', state: signedIn ? 'connected' : 'initiated', connect_url: 'https://accounts.example.com/connect?state=demo' }
      if (method === 'connectors.list')
        return { available: true, connectors: signedIn ? [{ connector: 'linear', enabled: true, connected: true, connection_status: 'active' }] : [] }
      if (method === 'connectors.connect') { begun = true; return { op_id: 'op-demo', targets: [target], settled: false } }
      if (method === 'connectors.operation.status') return { op_id: 'op-demo', targets: [target], settled: signedIn }
      if (method === 'connection.respond') return {}
      return original(profile, method, params)
    }
    await app.evaluate(({ shell }) => {
      const links: string[] = []
      ;(globalThis as typeof globalThis & { signInLinks: string[] }).signInLinks = links
      shell.openExternal = async (url) => void links.push(url)
    })
    const links = () => app.evaluate(() => (globalThis as typeof globalThis & { signInLinks: string[] }).signInLinks.length)
    await jasper(page)
    await page.locator('#composer').fill('Keep the launch notes')
    await accountAction(page, 'Connect apps')
    const dialog = page.getByRole('dialog', { name: 'Connect Apps' })
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    expect(begun).toBe(false)
    await button('Connect Linear · Via Nous').click()
    await expect.poll(links).toBe(1)
    await expect(dialog.getByRole('status')).toContainText('Finish signing in in your browser')
    await expect(button('Connect Notion · Via Nous')).toBeDisabled()
    await dialog.screenshot({ path: info.outputPath('signing-in.png'), scale: 'css' })
    await button('Open again').click()
    await expect.poll(links).toBe(2)
    await button('Cancel sign-in').click()
    await expect(button('Connect Linear · Via Nous')).toBeEnabled()
    await button('Connect Linear · Via Nous').click()
    await expect.poll(links).toBe(3)
    signedIn = true
    await expect(dialog.locator('.connected-text')).toContainText('Connected', { timeout: 15000 })
    await dialog.screenshot({ path: info.outputPath('connected.png'), scale: 'css' })
    await dialog.getByRole('button', { name: /^Ask Jasper: What issues are assigned/ }).click()
    await expect(page.locator('#composer')).toHaveValue('What issues are assigned to me?')
    expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
  })
})
