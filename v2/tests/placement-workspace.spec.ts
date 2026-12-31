import { here } from './support/platform'
import { destinations } from '../src/workspace'
import { clawPlaces, clawSections } from '../src/shared/clawSections'
import { desktopGroups } from '../src/shared/clawSections'
import { expect, jasper, test } from './support/fixture'
import { gateway, openStudio } from './support/open-claw'
import type { Page } from '@playwright/test'

// Keep this inventory independent of the renderer. Moving a page, losing one or
// adding a second home should require a placement decision in the same PR.
const settings = {
  [here('This Mac')]: [
    'General',
    'Appearance',
    'Chat & browser',
    'Typing & shortcuts',
    'Notifications',
    'Voice & microphone',
    ...(process.platform === 'darwin' ? ['Device Access'] : []),
    'Backup & recovery',
    'About HQ Bot',
  ],
  Bot: [
    'Profile & instructions',
    'Model & reasoning',
    'Tools & permissions',
    'Check-ins',
    'Tile Model',
    'Memory settings',
    'Advanced settings',
  ],
  'Hermes services': [
    'Models & providers',
    'Apps & extensions',
    'Channels & pairing',
    'Vault & keys',
    'Usage',
    'System & setup',
  ],
}

test.use({ withAgent: true, visualReferences: true })

test('More ends with external HQ links that leave the conversation intact', async ({
  hq: { app, page, resize, server },
}, info) => {
  const opened = await app.evaluateHandle(({ shell }) => {
    const urls: string[] = []
    shell.openExternal = async (url) => { urls.push(url) }
    return urls
  })
  await jasper(page)
  const draft = page.locator('#composer')
  await draft.fill('Keep the Friday draft')
  const more = page.locator('.place-bar').getByRole('button', { name: 'More', exact: true })
  const menu = page.getByRole('group', { name: 'More destinations' })
  const links = menu.getByRole('group', { name: 'HQ links' })
  const titles = ['Website', 'GitHub', 'Discord']
  await resize(1440, 900)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  for (const name of titles) {
    await more.click()
    await expect(links.getByRole('button')).toHaveText(titles)
    await expect(menu.locator(':scope > :last-child')).toHaveAccessibleName('HQ links')
    await links.scrollIntoViewIfNeeded()
    if (name === 'Website') await menu.screenshot({ path: info.outputPath('more-links-light.png') })
    await links.getByRole('button', { name }).click()
    await expect(menu).toBeHidden()
    await expect(more).toBeFocused()
    await expect(draft).toHaveValue('Keep the Friday draft')
    await expect(page.locator('.chat-title')).toContainText('Jasper')
  }
  await expect.poll(() => opened.jsonValue()).toEqual([
    'https://gethermeshq.com/',
    'https://github.com/mrcharlesiv/hermes-hq-app',
    'https://discord.gg/KP9cDXD6ET',
  ])

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true })
  await panel.getByRole('button', { name: 'Appearance', exact: true }).click()
  await panel.getByLabel('Interface text', { exact: true }).selectOption('largest')
  await page.keyboard.press('Escape')
  await resize(520, 500)
  await page.emulateMedia({ colorScheme: 'dark', contrast: 'more', reducedMotion: 'reduce' })
  await expect(page.locator('html')).toHaveAttribute('data-ui-scale', 'largest')
  await more.press('Enter')
  await expect(menu.getByRole('button', { name: 'Connect Apps', exact: true })).toBeFocused()
  for (const [index, name] of titles.entries()) {
    await page.keyboard.press(index ? 'ArrowRight' : 'End')
    const button = links.getByRole('button', { name })
    await expect(button).toBeFocused()
    await expect(button).toBeInViewport({ ratio: 1 })
  }
  const rows = await links.getByRole('button').evaluateAll((buttons) =>
    new Set(buttons.map((button) => button.getBoundingClientRect().top)).size)
  expect(rows).toBe(1)
  await menu.screenshot({ path: info.outputPath('more-links-compact.png') })
  await page.keyboard.press('Escape')
  await expect(more).toBeFocused()
  await expect(draft).toHaveValue('Keep the Friday draft')
  expect(server.calls.some((call) => call.method === 'prompt.submit')).toBe(false)
})

async function checkMarketplace(page: Page, entries: [string, string, string][], bot: string) {
  const bar = page.locator('.place-bar')
  const more = bar.getByRole('button', { name: 'More', exact: true })
  const menu = page.getByRole('group', { name: 'More destinations' })
  const draft = page.locator('#composer')
  await draft.fill('Review the shortlist')
  for (const [name, query, section] of entries) {
    const checkPage = async () => {
      if (section) await expect(page.getByLabel('OpenClaw section')).toHaveValue(section)
      else {
        const dialog = page.getByRole('dialog', { name, exact: true })
        if (name === 'Skills & Plugins')
          await expect(dialog.getByLabel('Install to Bot')).toHaveValue('jasper')
        else {
          await expect(dialog.getByRole('searchbox', { name: 'Search all apps' })).toBeFocused()
          await expect(dialog.getByRole('heading', { name: 'Your apps' })).toBeVisible()
          await expect(dialog.getByRole('heading', { name: 'Popular' })).toBeVisible()
          await dialog.getByRole('searchbox', { name: 'Search all apps' }).fill('GitHub')
          await expect(dialog.getByRole('button', { name: 'Connect GitHub · Via Nous' })).toBeVisible()
          await expect(dialog.locator('[data-app="composio-github"]')).toHaveCount(0)
          await dialog.getByRole('searchbox', { name: 'Search all apps' }).fill('')
          await expect(dialog.getByLabel('Composio API key')).toHaveCount(0)
        }
      }
      await page.keyboard.press('Escape')
      await expect(draft).toHaveValue('Review the shortlist')
      await expect(page.locator('.chat-title')).toContainText(bot)
    }
    await more.click()
    await expect(menu.getByRole('region', { name: 'Updates available' })).toHaveCount(0)
    const catalogs = menu.getByRole('region', { name: 'Marketplace' })
    await expect(catalogs.locator('.place-option > button:first-child')).toHaveText(entries.map(([title]) => title))
    await expect(menu.locator('.place-option').first()).toContainText(entries[0][0])
    const open = catalogs.getByRole('button', { name, exact: true })
    await expect(open).toHaveCount(1)
    await expect(open).toBeInViewport({ ratio: 1 })
    await open.click()
    await checkPage()

    await more.click()
    await catalogs.getByRole('button', { name: 'Pin ' + name, exact: true }).click()
    await page.keyboard.press('Escape')
    await bar.getByRole('button', { name, exact: true }).click()
    await checkPage()

    await page.getByRole('button', { name: 'Search', exact: true }).click()
    const input = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
    await input.fill('Marketplace')
    await expect(
      page
        .locator('#result-list .result strong')
        .filter({ hasText: /^(Connect Apps|Skills & Plugins|Skills|Plugins)$/ }),
    ).toHaveText(entries.map(([title]) => title))
    await input.fill(name)
    await expect(page.getByRole('option').first()).toContainText(name)
    await input.fill(query)
    await expect(page.getByRole('option').first()).toContainText(name)
    await input.press('Enter')
    await checkPage()
  }
}

test.describe('Marketplace', () => {
  test.use({ withWorkspace: true })
  test('Hermes opens Connect Apps and Skills & Plugins in this window through More, pins and search', async ({
    hq: { page, app, resize },
  }) => {
    await app.evaluate(() => {
      const next = globalThis.fetch
      globalThis.fetch = async (input, init) =>
        ['hermesagent.com', 'nousresearch.github.io', 'hermes-agent.nousresearch.com'].includes(new URL(input instanceof Request ? input.url : input).hostname)
          ? Response.json([])
          : next(input, init)
    })
    await jasper(page)
    await resize(520, 500)
    await checkMarketplace(
      page,
      [
        ['Connect Apps', 'Apps & Integrations', ''],
        ['Skills & Plugins', 'Nous Research', ''],
      ],
      'Jasper',
    )
  })

  test('Connect Apps lists an app once, offers its other providers and keeps the draft', async ({
    hq: { page, app, resize },
  }, info) => {
    await jasper(page)
    await resize(520, 500)
    const bar = page.locator('.place-bar')
    const chat = page.locator('#composer')
    await chat.fill('Review the shortlist')
    const dialog = (name: string) => page.getByRole('dialog', { name, exact: true })
    const chooser = dialog('Connect Apps')
    const windows = app.windows().length
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      await bar.getByRole('button', { name: 'More', exact: true }).press('Enter')
      const menu = page.locator('#workspace-more')
      const first = menu.getByRole('button', { name: 'Connect Apps', exact: true })
      await expect(first).toBeFocused()
      await expect(menu.getByRole('button', { name: 'Composio', exact: true })).toHaveCount(0)
      await menu.screenshot({ path: info.outputPath('mac-more-' + colorScheme + '.png'), scale: 'css' })
      await first.press('Enter')
      const search = chooser.getByRole('searchbox', { name: 'Search all apps' })
      await expect(search).toBeFocused()
      await expect(chooser.locator('[data-app="nous-gmail"]')).toHaveCount(1)
      await expect(chooser).not.toContainText(/HQ Workspace|Skills/)
      await chooser.screenshot({ path: info.outputPath('mac-connect-' + colorScheme + '.png'), scale: 'css' })
      await search.fill('GitHub')
      await expect(chooser.locator('[data-app="nous-github"]')).toHaveCount(1)
      await expect(chooser.locator('[data-app]').first()).toHaveAttribute('data-app', 'nous-github')
      await expect(chooser.locator('[data-app="composio-github"]')).toHaveCount(0)
      await chooser.locator('[data-app="nous-github"]').click()
      await expect(chooser.getByRole('button', { name: /^Via Composio/ })).toBeVisible()
      await chooser.getByRole('button', { name: 'Back to apps', exact: true }).click()
      await expect(search).toHaveValue('GitHub')
      await page.keyboard.press('Escape')
      await expect(chat).toHaveValue('Review the shortlist')
    }

    for (const [query, name] of [['Nous Research connectors', 'Connect Apps'], ['Composio', 'Composio']]) {
      await page.getByRole('button', { name: 'Search', exact: true }).click()
      const input = dialog('Search').getByRole('combobox')
      await input.fill(query)
      await expect(page.getByRole('option').first()).toContainText(name)
      await input.press('Enter')
      await expect(dialog(name)).toBeVisible()
      await page.keyboard.press('Escape')
      await bar.getByRole('button', { name: 'More', exact: true }).click()
      await page.locator('#workspace-more').getByRole('button', { name: 'Edit pins' }).click()
      const edit = dialog('Edit pins')
      await edit.getByLabel('Add destination').selectOption({ label: name })
      await edit.getByRole('button', { name: 'Done' }).click()
      await bar.getByRole('button', { name, exact: true }).click()
      await expect(dialog(name)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(chat).toHaveValue('Review the shortlist')
    }
    expect(app.windows()).toHaveLength(windows)
  })

  test('OpenClaw uses this gateway’s Skills and Plugins without opening Hermes or a companion', async ({
    hq,
  }, info) => {
    const studio = await gateway(false)
    try {
      Object.assign(studio.methods, {
        'skills.search': () => ({ results: [] }),
        'skills.status': () => ({ skills: [] }),
        'plugins.list': () => ({ plugins: [] }),
        'plugins.catalog.browse': () => ({ items: [] }),
      })
      const page = await openStudio(hq, studio)
      await checkMarketplace(
        page,
        [
          ['Skills', 'ClawHub', 'skillManager'],
          ['Plugins', 'Plugins', 'pluginManager'],
        ],
        'Nova',
      )
      await page.locator('.place-bar').getByRole('button', { name: 'More', exact: true }).click()
      await expect(page.locator('#workspace-more')).not.toContainText(/Nous Research|Composio/)
      await page.screenshot({ path: info.outputPath('openclaw-more.png'), scale: 'css' })
      expect(studio.calls.some(({ method }) => /install|chat.send|connectors\./.test(method))).toBe(false)
      expect(hq.app.windows()).toHaveLength(2)
    } finally {
      studio.close()
    }
  })

  test('OpenClaw separates skill discovery from an installed-only plugin list', async ({ hq }) => {
    const studio = await gateway(false)
    try {
      Object.assign(studio.methods, {
        'skills.search': () => ({ results: [] }),
        'plugins.list': () => ({
          plugins: [
            { id: 'paper', name: 'Paper', installed: true },
            { id: 'ink', name: 'Ink', installed: false },
          ],
        }),
        'plugins.catalog.categories': () => ({ categories: [] }),
      })
      const page = await openStudio(hq, studio)
      await page.locator('.place-bar').getByRole('button', { name: 'More', exact: true }).click()
      const group = page.getByRole('region', { name: 'Marketplace' })
      await expect(group.getByRole('button', { name: 'Skills', exact: true })).toHaveAccessibleDescription(
        'ClawHub · Discover new capabilities',
      )
      const plugins = group.getByRole('button', { name: 'Plugins', exact: true })
      await expect(plugins).toHaveAccessibleDescription('Installed plugins')
      await plugins.click()
      const dialog = page.getByRole('dialog', { name: 'Settings' })
      await expect(dialog.getByRole('button', { name: 'Paper Off', exact: true })).toBeVisible()
      await expect(dialog).not.toContainText(/Ink|Plugin catalog|Browse catalog/)
      expect(studio.calls.some(({ method }) => method.startsWith('plugins.catalog.'))).toBe(false)
    } finally {
      studio.close()
    }
  })
})

test('Mac gateway menu and pin keep OpenClaw read-only and recover from a removed destination', async ({ hq }) => {
  test.skip(process.platform === 'linux', 'Gateway menu on Mac and Windows')
  const studio = await gateway(false, true)
  const { app, page } = hq
  try {
    const remote = await openStudio(hq, studio)
    const current = await remote.evaluate(async () => (await window.hq.call('gatewayList', undefined)).active)
    const switcher = remote.getByRole('button', { name: 'Switch gateway, Print shop', exact: true })
    await switcher.click()
    await expect(remote.getByRole('menuitemradio', { name: 'Print shop' })).toBeChecked()
    await remote.getByRole('menuitem', { name: 'Manage gateways' }).click()
    const lock = remote.getByRole('switch', { name: 'Read-only gateway' })
    await expect(lock).toBeChecked()
    await expect(lock).toBeDisabled()
    await remote.keyboard.press('Escape')
    await expect(switcher).toBeFocused()
    await remote.locator('.place-bar').getByRole('button', { name: 'Gateways', exact: true }).click()
    await expect(lock).toBeDisabled()
    await remote.keyboard.press('Escape')
    await remote.close()
    await expect.poll(() => app.windows().length).toBe(1)

    const draft = page.locator('#composer')
    await draft.fill('Keep this with Jasper')
    const footer = page.locator('.side-footer').getByRole('button', { name: /^Switch gateway/ })
    await footer.click()
    const saved = page.getByRole('menuitemradio', { name: 'Print shop' })
    await expect(saved).toBeVisible()

    // A cancelled switch must keep live work in this window and never start sign-in.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => {
        Object.assign(globalThis, { cancelledSwitch: true })
        return 0
      }
    })
    const token = await page.evaluate(() => crypto.randomUUID())
    await page.evaluate((token) => window.hq.call('liveTool', { token, tool: 'voice', active: true }), token)
    await saved.click()
    await expect.poll(() => app.evaluate(() => 'cancelledSwitch' in globalThis)).toBe(true)
    await page.evaluate((token) => window.hq.call('liveTool', { token, tool: 'voice', active: false }), token)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(app.windows()).toHaveLength(1)
    await expect(draft).toHaveValue('Keep this with Jasper')

    // A stale menu row should lead to the refreshed directory, never another account.
    await footer.click()
    await expect(saved).toBeVisible()
    await page.evaluate((id) => window.hq.call('gatewayRemove', { id }), current)
    await saved.click()
    const dialog = page.getByRole('dialog', { name: 'Gateways', exact: true })
    await expect(dialog.getByRole('alert')).toContainText('Select a saved gateway')
    await expect(dialog.getByText('Print shop')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(footer).toBeFocused()
    await expect(draft).toHaveValue('Keep this with Jasper')
    await expect(page.locator('.chat-title')).toContainText('Jasper')
    expect(studio.calls.some(({ method }) => method === 'chat.send')).toBe(false)
  } finally {
    studio.close()
  }
})

for (const [width, height] of [
  [1440, 900],
  [520, 500],
]) {
  const compact = width <= 800
  test(`Settings pages take at most ${compact ? 3 : 2} clicks from chat at ${width}px`, async ({
    hq: { page, resize },
  }) => {
    await jasper(page)
    await resize(width, height)
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: compact ? 'dark' : 'light' })
    const draft = page.locator('#composer')
    await draft.fill('Keep the samples')
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    const nav = dialog.getByRole('navigation', { name: 'Settings' })
    for (const [group, names] of Object.entries(settings)) {
      for (const name of names) {
        await test.step(`${group} → ${name}`, async () => {
          await page.getByRole('button', { name: 'Settings', exact: true }).click()
          if (compact) await dialog.getByRole('button', { name: 'Settings navigation' }).click()
          if (name === 'General') {
            await expect(nav.getByRole('group').getByRole('button')).toHaveText(Object.values(settings).flat())
            await expect(nav.getByRole('button', { name: /^Gateways · Local Hermes/ })).toBeVisible()
          }
          const item = nav
            .getByRole('group', { name: group, exact: true })
            .getByRole('button', { name, exact: true })
          await item.click()
          await expect(dialog.locator('.agent-top h2')).toHaveText(name)
          await expect(dialog.locator('.agent-top h2')).toBeInViewport()
          await page.keyboard.press('Escape')
          await expect(dialog).toBeHidden()
          await expect(draft).toHaveValue('Keep the samples')
          await expect(page.locator('.chat-title .chat-name')).toHaveText('Jasper')
        })
      }
    }
  })
}

function workDestination(page: Page, id: string, label: string, width: number) {
  if (id === 'skills') return page.locator('.apps-dialog')
  // On wide windows the Sessions list opens beside the chat. Compact
  // windows use the full directory for the same pin, More and search routes.
  const role = id === 'sessions' && width >= 760 ? 'complementary' : 'main'
  return page.getByRole(role, { name: label, exact: true })
}

test('every local work destination opens in two clicks via More and one when pinned', async ({
  hq: { page, resize },
}) => {
  await resize(1440, 900)
  await jasper(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const rail = page.getByRole('navigation', { name: 'Workspace' })
  const more = rail.getByRole('button', { name: 'More', exact: true })
  const menu = page.getByRole('group', { name: 'More destinations' })
  for (const [id, { label }] of Object.entries(destinations)) {
    await test.step(label, async () => {
      const pin = rail.locator('.place-bar').getByRole('button', { name: label, exact: true })
      const target = workDestination(page, id, label, 1440)
      const wasPinned = await pin.isVisible()
      await more.click()
      await menu.getByRole('button', { name: label, exact: true }).click()
      await expect(target).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('#composer')).toBeVisible()

      const toggle = async (action: string) => {
        await more.click()
        await menu.getByRole('button', { name: action + ' ' + label, exact: true }).click()
        await page.keyboard.press('Escape')
      }
      if (!wasPinned) await toggle('Pin')
      await pin.click()
      await expect(target).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(target).toBeHidden()
      if (!wasPinned) await toggle('Unpin')
    })
  }
})

test('group creation stays visible from Bots and opens directly through Search', async ({ hq: {page} }) => {
  await jasper(page)
  const draft = page.locator('#composer')
  await draft.fill('Compare the samples')
  for (const route of ['Bots', 'Search']) {
    if (route === 'Bots') {
      await page.getByRole('button', {name: 'Create chat or group'}).click()
      await page.getByRole('menuitem', {name: 'New group chat'}).click()
    } else {
      await page.getByRole('button', {name: 'Search', exact: true}).click()
      const search = page.getByRole('combobox').first()
      await search.fill('New group chat')
      await search.press('Enter')
    }
    await expect(page.getByLabel('Group name')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(draft).toHaveValue('Compare the samples')
    await expect(page.locator('.chat-title')).toContainText('Jasper')
  }
})

async function directSearch(page: Page, label: string, query = label) {
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  const input = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
  await input.fill(query)
  await expect(page.getByRole('option').first().locator('strong')).toHaveText(label)
  await input.press('Enter')
}

for (const [width, height] of [[1440, 900], [520, 500]]) {
  for (const group of ['work', 'settings'] as const) {
    test(`QA05 direct search opens every local ${group} destination at ${width}px without disturbing the chat`, async ({
      hq: { page, resize },
    }) => {
      await jasper(page)
      await resize(width, height)
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: width === 520 ? 'dark' : 'light' })
      const draft = page.locator('#composer')
      await draft.fill('Keep this unsent')
      const entries: [string, string][] = group === 'settings'
        // A plain “Usage” search opens the gateway’s history, Token Usage.
        ? Object.values(settings).flat().map(name => ['setting', name === 'Usage' ? 'Token Usage' : name])
        : Object.entries(destinations).map(([id, { label }]) => [id, label])
      for (const [id, label] of entries) {
        await test.step(label, async () => {
          await directSearch(page, label)
          if (id === 'setting') {
            const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
            await expect(dialog.locator('.agent-top h2')).toHaveText(label)
            await expect(dialog.locator('.agent-top h2')).toBeInViewport()
          } else {
            const target = workDestination(page, id, label, width)
            await expect(target).toBeVisible()
          }
          await page.keyboard.press('Escape')
          if (id === 'setting') await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeHidden()
          await expect(draft).toBeVisible()
          await expect(draft).toHaveValue('Keep this unsent')
          await expect(page.locator('.chat-title .chat-name')).toHaveText('Jasper')
        })
      }
    })
  }
}

for (const index of [0, 1, 2]) {
  test(`QA05 OpenClaw direct search opens the selected section on this gateway, group ${index + 1}`, async ({ hq }) => {
    const studio = await gateway(false)
    try {
      Object.assign(studio.methods, {
        'sessions.catalog.list': () => ({sessions:[]}),
        'sessions.usage': () => ({sessions:[]}),
        'progressCard.get': () => ({}),
        'logbook.timeline': () => ({cards:[]}),
        'worktrees.list': () => ({worktrees:[]}),
        'environments.list': () => ({environments:[]}),
        'wiki.status': () => ({}),
        'skills.library.list': () => ({items:[]}),
        'approval.history': () => ({items:[]}),
        'themes.list': () => ({themes:[]}),
        'users.list': () => ({users:[]}),
        'cron.list': () => ({ jobs: [] }),
        'projects.list': () => ({ projects: [] }),
        'skills.search': () => ({ results: [] }),
        'skills.status': () => ({ skills: [] }),
        'plugins.list': () => ({ plugins: [] }),
        'plugins.catalog.browse': () => ({ items: [] }),
      })
      const page = await openStudio(hq, studio, true)
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([520, 500])
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: index % 2 ? 'dark' : 'light' })
      const draft = page.locator('#composer')
      await draft.fill('Unsent for Nova')
      for (const [key, name] of Object.entries(clawSections).filter((_, i) => i % 3 === index)) {
        await test.step(name, async () => {
          const label = key === 'skillManager' ? 'Skills' : key === 'pluginManager' ? 'Plugins' : name
          await directSearch(page, label, 'OpenClaw ' + name)
          await expect(page.getByLabel('OpenClaw section')).toHaveValue(key)
          await page.keyboard.press('Escape')
          await expect(draft).toBeVisible()
          await expect(draft).toHaveValue('Unsent for Nova')
          await expect(page.locator('.chat-title')).toContainText('Nova')
        })
      }
      expect(studio.calls.filter(({ method }) => /\.(?:send|install|update|delete|write|set)$/.test(method))).toEqual([])
    } finally {
      studio.close()
    }
  })
}

for (const { group, entries } of desktopGroups.filter(({ group }) => group.startsWith('OpenClaw · '))) {
  test(`QA05 ${group} pins open the same account from chat by name and after a restart`, async ({ hq }) => {
    const studio = await gateway(false)
    try {
      Object.assign(studio.methods, {
        'sessions.catalog.list': () => ({sessions:[]}),
        'sessions.usage': () => ({sessions:[]}),
        'progressCard.get': () => ({}),
        'logbook.timeline': () => ({cards:[]}),
        'worktrees.list': () => ({worktrees:[]}),
        'environments.list': () => ({environments:[]}),
        'wiki.status': () => ({}),
        'skills.library.list': () => ({items:[]}),
        'approval.history': () => ({items:[]}),
        'themes.list': () => ({themes:[]}),
        'users.list': () => ({users:[]}),
        'skills.search': () => ({ results: [] }),
        'skills.status': () => ({ skills: [] }),
        'plugins.list': () => ({ plugins: [] }),
        'plugins.catalog.browse': () => ({ items: [] }),
      })
      const page = await openStudio(hq, studio, true)
      const remote = await hq.app.browserWindow(page)
      try {
        await remote.evaluate(win => win.setSize(1440, 900))
      } finally {
        await remote.dispose()
      }
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1440, 900])
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const draft = page.locator('#composer')
      await draft.fill('For Nova only')
      const bar = page.locator('.place-bar')
      const more = bar.getByRole('button', { name: 'More', exact: true })
      const menu = page.getByRole('group', { name: 'More destinations' })
      await more.click()
      await menu.getByRole('button', { name: 'Edit pins', exact: true }).click()
      const editor = page.getByRole('dialog', { name: 'Edit pins' })
      for (const { id } of entries) await editor.getByLabel('Add destination').selectOption(id)
      await editor.getByRole('button', { name: 'Done' }).click()
      await page.reload()
      await expect(draft).toHaveValue('For Nova only')
      for (const { id, title } of entries) {
        await test.step(title, async () => {
          const key = clawPlaces[id]!
          const check = async () => {
            await expect(page.getByLabel('OpenClaw section')).toHaveValue(key)
            await page.keyboard.press('Escape')
            await expect(draft).toBeVisible()
            await expect(draft).toHaveValue('For Nova only')
            await expect(page.locator('.chat-title')).toContainText('Nova')
          }
          if (group === 'OpenClaw · Work' || ['skillManager', 'pluginManager'].includes(key)) {
            await more.click()
            const region = group === 'OpenClaw · Work' ? 'Workspace' : 'Marketplace'
            await menu.getByRole('region', { name: region, exact: true })
              .getByRole('button', { name: title, exact: true }).click()
            await check()
          }
          await bar.getByRole('button', { name: title, exact: true }).click()
          await check()
          // The read-only Agent files view and the full editor share a name.
          // Both results must remain available for that label.
          const label = ['skillManager', 'pluginManager'].includes(key) ? title : clawSections[key]
          if (key === 'agentFiles') {
            await page.getByRole('button', { name: 'Search', exact: true }).click()
            await page.getByRole('dialog', { name: 'Search' }).getByRole('combobox').fill(title)
            await page.getByRole('option').filter({ hasText: label }).click()
          } else await directSearch(page, label, title)
          await check()
        })
      }
    } finally {
      studio.close()
    }
  })
}

test('project preferences have one home through More, a pin and direct search', async ({
  hq: { page, server, resize },
}, info) => {
  server.projectLists.set('jasper', [{ id: 'book', slug: 'book', name: 'Book release', created_at: 100 }])
  await resize(1200, 760)
  await jasper(page)
  const composer = page.locator('#composer')
  await composer.fill('Save these proofs')
  const rail = page.getByRole('navigation', { name: 'Workspace' })
  const more = rail.getByRole('button', { name: 'More', exact: true })
  const menu = page.getByRole('group', { name: 'More destinations' })
  const projects = page.getByRole('main', { name: 'Projects' })
  for (const route of ['More', 'Pin', 'Search']) {
    if (route === 'More') {
      await more.click()
      await menu.getByRole('button', { name: 'Projects', exact: true }).click()
    } else if (route === 'Pin') {
      await more.click()
      await menu.getByRole('button', { name: 'Pin Projects' }).click()
      await page.keyboard.press('Escape')
      await rail.locator('.place-bar').getByRole('button', { name: 'Projects', exact: true }).click()
    } else {
      await resize(520, 500)
      await directSearch(page, 'Projects')
    }
    await projects.getByRole('button', { name: /^Book release/ }).press('Enter')
    await expect(projects.getByText('Project options', {exact:true})).toHaveCount(1)
    const notifications = projects.getByLabel('Project notifications')
    if (route === 'More') await notifications.selectOption('needsMe')
    await expect(notifications).toHaveValue('needsMe')
    await expect(projects.getByLabel('Default Bot', {exact:true})).toHaveValue('jasper')
    if (route === 'Search') {
      await notifications.focus()
      await projects.screenshot({path:info.outputPath('project-options.png'),scale:'css'})
    }
    await page.keyboard.press('Escape')
    await expect(composer).toHaveValue('Save these proofs')
  }
  expect(server.calls.some(c => c.method === 'prompt.submit')).toBe(false)
})
