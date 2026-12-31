import { here } from './support/platform'
import { test, expect } from './support/fixture'
import { settingsGateway, settingsButton } from './support/settings-gateway'
import { base } from './support/studio'
import type { Page } from '@playwright/test'
const key = 'DEMO_KEY_ONLY_28'
/** A gateway and a Composio project that only exist inside this test. */
function composioStudio(
  hq: Parameters<typeof settingsGateway>[0],
  check: (
    page: Page,
    access: {
      active: boolean
      failed: boolean
      refreshed: boolean
      servers: Set<string>
      addCalls: string[]
    },
  ) => Promise<void>,
  options: { failAccess?: boolean; failOnce?: string } = {},
) {
  const access = { active: false, failed: false, refreshed: false, servers: new Set<string>(), addCalls: [] as string[] }
  const failedOnce = new Set<string>()
  return settingsGateway(
    hq,
    async (app, studio) => {
      await app.evaluate(({ safeStorage }) => {
        for (const [name, value] of Object.entries({
          isEncryptionAvailable: () => true,
          getSelectedStorageBackend: () => 'gnome_libsecret',
          encryptString: (text: string) => Buffer.from(text),
          decryptString: (buffer: Buffer) => buffer.toString(),
        }))
          Object.defineProperty(safeStorage, name, { configurable: true, value })
      })
      const original = studio.answer.bind(studio)
      studio.answer = (p, m, q) => {
        if (m === 'mcp.servers.list')
          return {
            servers: access.servers.has(p)
              ? [
                  {
                    name: 'composio',
                    url: 'https://backend.composio.dev/tool_router/v3/trs_1/mcp',
                    source: 'config',
                    enabled: true,
                  },
                ]
              : [],
          }
        if (m === 'profiles.list' && access.failed) access.refreshed = true
        if (m === 'mcp.servers.add') {
          access.addCalls.push(p)
          if ((options.failAccess && p === 'jasper') || (options.failOnce === p && !failedOnce.has(p))) {
            access.failed = true
            failedOnce.add(p)
            throw Object.assign(new Error("server 'composio' already exists"), { code: 4090 })
          }
          access.servers.add(p)
          if (p === 'jasper') access.active = true
          return { ok: true }
        }
        if (m === 'mcp.servers.remove') {
          access.servers.delete(p)
          if (p === 'jasper') access.active = false
          return { ok: true, removed: true }
        }
        if (m === 'reload.mcp') return { ok: true }
        return original(p, m, q)
      }
      await app.evaluate(
        ({ shell }, { base, key }) => {
          let alias = '',
            connected = false,
            slug = '',
            retry = false
          const saved = new Map<string, string>()
          const open = shell.openExternal,
            next = globalThis.fetch
          shell.openExternal = async (raw, opts) => {
            if (raw === 'https://composio.dev/toolkits') {
              process.env.HQ_PUBLIC_DIRECTORY = raw
              return
            }
            if (raw === 'https://connect.composio.dev/mock?code=private-demo-code') {
              connected = true
              return
            }
            return open(raw, opts)
          }
          globalThis.fetch = async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input)
            const path = url.pathname
            const profile = url.searchParams.get('profile') ?? ''
            if (url.origin === base && path.startsWith('/api/env') && profile) {
              if (path.endsWith('/reveal')) return Response.json({ value: saved.get(profile) ?? '' })
              if (init?.method === 'PUT') saved.set(profile, JSON.parse(String(init.body)).value)
              if (init?.method === 'DELETE') saved.delete(profile)
              const value = saved.get(profile) ?? ''
              const mask = value.length < 12 ? '***' : value.slice(0, 4) + '...' + value.slice(-4)
              return Response.json({
                ok: true,
                COMPOSIO_API_KEY: {
                  is_set: saved.has(profile),
                  ...(saved.has(profile) ? { redacted_value: '«redacted:' + mask + '»' } : {}),
                },
              })
            }
            if (url.origin !== 'https://backend.composio.dev') return next(input, init)
            process.env.HQ_PROJECT_API_USED = 'yes'
            if (new Headers(init?.headers).get('x-api-key') !== key)
              return new Response(null, { status: 401 })
            const body = init?.body ? JSON.parse(String(init.body)) : {}
            if (path.endsWith('/session') || /\/session\/trs_1$/.test(path))
              return Response.json({
                session_id: 'trs_1',
                mcp: { url: 'https://backend.composio.dev/tool_router/v3/trs_1/mcp' },
                config: { user_id: body.user_id },
              })
            if (path.endsWith('/toolkits') && url.searchParams.get('search') === 'Gmail')
              return Response.json({ items: [{ slug: 'gmail', name: 'Gmail' }] })
            if (path.endsWith('/toolkits') && ['zotero', 'gmail'].includes(url.searchParams.get('toolkits') ?? ''))
              return Response.json({ items: url.searchParams.get('toolkits') === 'gmail' ? [{ slug: 'gmail', name: 'Gmail' }] : [{ slug: 'zotero', name: 'Zotero' }] })
            if (path.endsWith('/toolkits') && url.searchParams.get('is_connected') && !url.searchParams.get('search') && ['gmail', 'zotero'].includes(slug))
              return Response.json({ items: connected ? [{ slug, name: slug === 'gmail' ? 'Gmail' : 'Zotero', connected_account: { status: 'ACTIVE' } }] : [] })
            if (path.endsWith('/toolkits') && url.searchParams.get('search') === 'Archive') {
              const cursor = url.searchParams.get('cursor')
              const linked = { slug: 'archive-a', name: 'Archive A', connected_account: { status: 'ACTIVE' } }
              if (url.searchParams.get('is_connected')) return Response.json({ items: [linked] })
              if (!cursor)
                return Response.json({
                  items: [{ slug: 'archive-b', name: 'Archive B' }],
                  next_cursor: 'next',
                })
              if (!retry) {
                retry = true
                return new Response(null, { status: 429 })
              }
              if (cursor === 'next') return Response.json({ items: [linked], next_cursor: 'last' })
              return Response.json({
                items: [linked, { slug: 'archive-z', name: 'Archive Z', is_no_auth: true }],
              })
            }
            if (path.endsWith('/toolkits') && url.searchParams.get('search') === 'Slow') {
              process.env.HQ_SLOW_STARTED = 'yes'
              await new Promise((resolve) => setTimeout(resolve, 600))
              process.env.HQ_SLOW_FINISHED = 'yes'
              return Response.json({ items: [{ slug: 'slow', name: 'Slow' }] })
            }
            if (path.endsWith('/toolkits'))
              return Response.json({
                items: [{ slug: 'notes', name: 'Studio Notes', meta: { description: 'Studio notebooks' } }],
              })
            if (path.endsWith('/tools')) return Response.json({ items: [{ name: 'Read a notebook' }] })
            if (path.endsWith('/link')) {
              alias = body.alias
              slug = body.toolkit
              return Response.json({
                redirect_url: 'https://connect.composio.dev/mock?code=private-demo-code',
                connected_account_id: 'ca_1',
              })
            }
            if (path.endsWith('/connected_accounts'))
              return Response.json({ items: connected ? [{ id: 'ca_1', status: 'ACTIVE', alias }] : [] })
            if (path.endsWith('/ca_1')) {
              if (init?.method === 'PATCH') alias = body.alias
              if (init?.method === 'DELETE') connected = false
              return Response.json({ ok: true })
            }
            throw Error('Unexpected Composio request')
          }
        },
        { base, key },
      )
    },
    (page) => check(page, access),
  )
}

test('an app that needs Composio asks for the key once, then signs in and offers its Bots', async ({ hq }, info) => {
  await composioStudio(hq, async (page, access) => {
    await settingsButton(page, 'More').first().click()
    const apps = page.getByRole('button', { name: 'Connect Apps', exact: true })
    await expect(apps).toHaveAccessibleDescription('Email, calendars, files and more')
    await apps.click()
    const d = page.getByRole('dialog', { name: 'Connect Apps', exact: true })
    const button = (name: string | RegExp) => d.getByRole('button', { name, exact: true })
    await d.getByRole('searchbox', { name: 'Search all apps' }).fill('Zotero')
    await expect(d.locator('.app-name')).toContainText('Project key required')
    expect(await hq.app.evaluate(() => process.env.HQ_PROJECT_API_USED)).toBeUndefined()
    await button('Set up Zotero · Via Composio').click()
    await expect(d.getByRole('heading', { name: 'Set up Composio' })).toBeVisible()
    await expect(button('Continue to Zotero')).toBeDisabled()
    await expect(d.getByRole('switch', { name: 'Composio apps for Jasper' })).toBeChecked()
    await expect(d.getByRole('switch', { name: 'All Bots' })).not.toBeChecked()
    await d.screenshot({ path: info.outputPath('one-time-setup.png'), scale: 'css' })
    await d.getByLabel('Composio key').fill('NOT_THE_DEMO_KEY_00')
    await button('Continue to Zotero').click()
    await expect(d.getByRole('alert')).toContainText('Check your Composio project key')
    expect(access.active).toBe(false)
    await d.getByLabel('Composio key').fill(key)
    await button('Continue to Zotero').click()
    // The key is saved, this Bot gets access, and the sign-in opens without another click.
    await expect(d.locator('.connected-text')).toContainText('Connected', { timeout: 20000 })
    expect(access.active).toBe(true)
    await expect(d).toContainText('Which Bots can use your Composio apps?')
    await expect(d.getByRole('switch', { name: 'Composio apps for Jasper' })).toBeChecked()
    await expect(d.getByRole('button', { name: /^Ask Jasper/ })).toHaveCount(1)
    await d.screenshot({ path: info.outputPath('composio-connected.png'), scale: 'css' })
    await button('Back to apps').click()
    await expect(d.getByLabel('Composio key')).toHaveCount(0)
    await button('Manage Zotero · Via Composio').click()
    await button('Disconnect Zotero').click()
    await d.locator('.connect-confirm').getByRole('button', { name: 'Disconnect', exact: true }).click()
    await expect(d.locator('.connected-text')).toHaveCount(0)
    expect(await page.evaluate(() => document.body.innerText + JSON.stringify(localStorage))).not.toMatch(
      /DEMO_KEY_ONLY_28|private-demo-code/,
    )
  })
})

test('a failed Bot grant stays visible after setup refreshes the linked project', async ({ hq }) => {
  await composioStudio(
    hq,
    async (page, access) => {
      await settingsButton(page, 'More').first().click()
      await settingsButton(page, 'Connect Apps').click()
      const d = page.getByRole('dialog', { name: 'Connect Apps', exact: true })
      const button = (name: string | RegExp) => d.getByRole('button', { name, exact: true })
      await d.getByRole('searchbox', { name: 'Search all apps' }).fill('Zotero')
      await button('Set up Zotero · Via Composio').click()
      await d.getByLabel('Composio key').fill(key)
      await button('Continue to Zotero').click()
      await expect.poll(() => access.refreshed, { timeout: 15000 }).toBe(true)
      await page.waitForTimeout(400)
      await expect(d.getByRole('heading', { name: 'Set up Composio' })).toBeVisible()
      await expect(d.getByRole('alert')).toContainText("server 'composio' already exists")
      await expect(d.getByRole('alert')).not.toContainText(/GrantFailure|GrantError|Refresh/)
      expect(access.active).toBe(false)
    },
    { failAccess: true },
  )
})

test('a partial Setup failure keeps the failed Bot selected for retry', async ({ hq }) => {
  await composioStudio(
    hq,
    async (page, access) => {
      await settingsButton(page, 'More').first().click()
      await settingsButton(page, 'Connect Apps').click()
      const d = page.getByRole('dialog', { name: 'Connect Apps', exact: true })
      const button = (name: string | RegExp) => d.getByRole('button', { name, exact: true })
      await d.getByRole('searchbox', { name: 'Search all apps' }).fill('Zotero')
      await button('Set up Zotero · Via Composio').click()
      await expect(d.getByRole('switch', { name: 'Composio apps for Jasper' })).toBeChecked()
      await d.getByRole('switch', { name: 'Composio apps for Atlas' }).click()
      await d.getByLabel('Composio key').fill(key)
      await button('Continue to Zotero').click()
      await expect(d.getByRole('alert')).toContainText("server 'composio' already exists")
      await expect(d.getByRole('alert')).not.toContainText(/GrantFailure|GrantError|Refresh/)
      await expect.poll(() => access.refreshed, { timeout: 15000 }).toBe(true)
      await expect(d.getByRole('switch', { name: 'Composio apps for Jasper' })).toBeChecked()
      await expect(d.getByRole('switch', { name: 'Composio apps for Atlas' })).toBeChecked()
      await expect(d.getByRole('switch', { name: 'Composio apps for Atlas' })).toBeDisabled()
      await button('Continue to Zotero').click()
      await expect(d.locator('.connected-text')).toContainText('Connected', { timeout: 20000 })
      expect(access.servers.has('atlas')).toBe(true)
      expect(access.servers.has('jasper')).toBe(true)
    },
    { failOnce: 'jasper' },
  )
})

test('disconnecting Gmail from Composio leaves the Nous account connected', async ({ hq }) => {
  await composioStudio(hq, async (page) => {
    await settingsButton(page, 'More').first().click()
    await settingsButton(page, 'Connect Apps').click()
    const d = page.getByRole('dialog', { name: 'Connect Apps', exact: true })
    const button = (name: string) => d.getByRole('button', { name, exact: true })
    await d.getByRole('searchbox', { name: 'Search all apps' }).fill('Gmail')
    await button('Manage Gmail · Via Nous').click()
    const other = d.locator('.section').filter({ hasText: 'Other ways to connect' })
    await other.getByRole('button', { name: /^Via Composio/ }).click()
    await button('Set up Gmail · Via Composio').click()
    await d.getByLabel('Composio key').fill(key)
    await button('Continue to Gmail').click()
    await expect(d.locator('.connected-text')).toContainText('Connected', { timeout: 20000 })
    await expect(d).toContainText('Via Composio')
    await button('Back to apps').click()
    await expect(button('Manage Gmail · Via Nous')).toBeVisible()
    await button('Manage Gmail · Via Composio').click()
    await button('Disconnect Gmail').click()
    await d.locator('.connect-confirm').getByRole('button', { name: 'Disconnect', exact: true }).click()
    await expect(d.locator('.connected-text')).toHaveCount(0)
    await button('Back to apps').click()
    await expect(d.locator('[data-app="composio-gmail"]')).toHaveCount(0)
    await button('Manage Gmail · Via Nous').click()
    await expect(d).toContainText('Via Nous')
    await expect(d.locator('.connected-text')).toContainText('Connected')
  })
})

test('Composio settings keep the full catalog, account names and staged sign-out', async ({ hq }, info) => {
  await composioStudio(hq, async (page, access) => {
      const click = (name: string) => settingsButton(page, name).first().click()
      const openSettings = async () => {
        await click('Search')
        const input = page.getByRole('dialog', { name: 'Search', exact: true }).getByRole('combobox')
        await input.fill('Composio')
        await expect(page.getByRole('option').first()).toContainText('Composio')
        await input.press('Enter')
      }
      await openSettings()
      const d = page.getByRole('dialog', { name: 'Composio', exact: true })
      const follow = (label: RegExp) => d.getByRole('button', { name: label }).click()
      const search = d.getByLabel('Search all apps')
      const order = d.getByLabel('Sort apps')
      const letter = d.getByLabel('First letter')
      const names = d.locator('.app-name strong')
      await expect(d.locator('.app-name')).toHaveCount(8)
      await expect(d.getByLabel('Composio API key')).toHaveCount(0)
      await d.screenshot({ path: info.outputPath('popular-apps.png'), scale: 'css' })
      await search.fill('Zotero')
      await expect(names).toHaveText(['Zotero'])
      await search.press('Escape')
      await expect(search).toHaveValue('')
      await order.selectOption('desc')
      await expect(names).toHaveCount(50)
      await names.last().scrollIntoViewIfNeeded()
      await expect(search).toBeInViewport()
      await expect(order).toBeInViewport()
      await click('Next apps')
      await expect(d.getByText('51–100')).toBeVisible()
      await expect(names.first()).toBeInViewport()
      await letter.selectOption('Z')
      await expect(names.first()).toHaveText(/^Z/)
      await expect(d.getByText('51–100')).toHaveCount(0)
      await search.fill('Gmail')
      await expect(names).toHaveCount(0)
      await click('Reset')
      await search.fill('calendar')
      await expect(names.first()).toHaveText('Google Calendar')
      await d.locator('[data-app="googlecalendar"]').press('Enter')
      await expect(d.getByLabel('Composio API key')).toBeVisible()
      await click('Cancel')
      await expect(search).toHaveValue('calendar')
      await search.fill('')
      await click('Composio website')
      expect(await hq.app.evaluate(() => process.env.HQ_PUBLIC_DIRECTORY)).toBe(
        'https://composio.dev/toolkits',
      )
      expect(await hq.app.evaluate(() => process.env.HQ_PROJECT_API_USED)).toBeUndefined()
      await click('Connect project')
      await expect(d.getByLabel('Composio API key')).toBeVisible()
      await click('Cancel')
      await follow(/Gmail/)
      await d.getByLabel(here('Project name on this Mac')).fill('Studio')
      await d.getByLabel('Composio API key').fill(key)
      await click('Review project')
      await click('Verify and save project')
      await expect(d.getByLabel('Search Composio')).toHaveValue('Gmail')
      await expect(d.locator('.app-name')).toHaveText(['Gmail'])
      expect(access.active).toBe(false)
      await click('Manage project and Bot access')
      await follow(/Bot access/)
      await d.getByRole('switch', { name: 'Composio for @jasper' }).click()
      await click('Review Bot access')
      expect(access.active).toBe(false)
      await click('Apply Bot access')
      await expect(d.getByText(/Bot access verified/)).toBeVisible()
      expect(access.active).toBe(true)
      await page.keyboard.press('Escape')
      await openSettings()
      await expect(d.getByLabel('Search Composio')).toBeVisible()
      await expect(d.locator('.app-name .brand')).toHaveCount(1)
      await d.screenshot({ path: info.outputPath('composio-catalog.png'), scale: 'css' })
      const live = d.getByLabel('Search Composio')
      const filter = d.getByLabel('Filter apps')
      await live.fill('Slow')
      await expect(d.getByRole('status')).toContainText('Loading')
      await expect.poll(() => hq.app.evaluate(() => process.env.HQ_SLOW_STARTED)).toBe('yes')
      await live.fill('Archive')
      await expect(d.getByRole('alert')).toContainText('Composio is busy')
      await expect(names).toHaveText(['Archive B'])
      await click('Try again')
      await order.selectOption('asc')
      await expect.poll(() => hq.app.evaluate(() => process.env.HQ_SLOW_FINISHED)).toBe('yes')
      await expect(names).toHaveText(['Archive A', 'Archive B', 'Archive Z'])
      await order.selectOption('desc')
      await expect(names).toHaveText(['Archive Z', 'Archive B', 'Archive A'])
      await expect(live).toHaveValue('Archive')
      await d.screenshot({ path: info.outputPath('sorted-composio.png'), scale: 'css' })
      const win = await hq.app.browserWindow(page)
      try {
        await win.evaluate((w) => w.setSize(1440, 900))
        await page.waitForFunction(() => innerWidth === 1440 && innerHeight === 900)
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
          await expect(d.locator('[data-app="archive-a"] small')).toHaveText('Connected')
          await d.screenshot({
            path: info.outputPath('composio-filters-' + colorScheme + '.png'),
            scale: 'css',
          })
        }
        await win.evaluate((w) => w.setSize(520, 500))
      } finally {
        await win.dispose()
      }
      await filter.selectOption('No sign-in')
      await expect(names).toHaveText(['Archive Z'])
      await filter.selectOption('Connected')
      await expect(names).toHaveText(['Archive A'])
      await click('Reset')
      await expect(names).toHaveText(['Studio Notes'])
      await follow(/Studio Notes/)
      await d.getByLabel(/New account name/).fill('Work Home')
      await click('Start sign-in')
      await click('Open connect.composio.dev')
      await click('Check connection')
      await expect(d.getByText('work-home')).toBeVisible()
      await click('Rename')
      await d.getByLabel('Account name', { exact: true }).fill('studio')
      await click('Save name')
      await expect(d.getByText('studio', { exact: true })).toBeVisible()
      await d.screenshot({ path: info.outputPath('composio.png'), scale: 'css' })
      expect(await page.evaluate(() => document.body.innerText + JSON.stringify(localStorage))).not.toMatch(
        /DEMO_KEY_ONLY_28|private-demo-code/,
      )
      await click('Disconnect')
      await click('Disconnect account')
      await expect(d.getByText('Account disconnected.')).toBeVisible()
      expect(access.active).toBe(true)
      await click('Back to apps')
      await expect(d.locator('[data-app="notes"]')).toBeFocused()
      await click('Manage project and Bot access')
      await follow(/Bot access/)
      await d.getByRole('switch', { name: 'Composio for @jasper' }).click()
      await click('Review Bot access')
      await click('Apply Bot access')
      await expect.poll(() => access.active).toBe(false)
      await click('Unlink gateway project')
      await click('Unlink project')
      await expect(settingsButton(page, 'Connect project')).toBeVisible()
  })
})
