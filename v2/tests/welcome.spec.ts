import { AxeBuilder } from '@axe-core/playwright'
import type { Page, TestInfo } from '@playwright/test'
import { mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { localSource } from '../electron/connection'
import { windows } from './support/platform'
import { expect, hermesFile, test } from './support/fixture'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp('^' + name + '(?: |$)') })
test.use({ gatewayOffline: true, withAgent: true, withWorkspace: true, visualReferences: true })

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await document.querySelector<HTMLImageElement>('.welcome-scene img')!.decode()
  })
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  const issues = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .setLegacyMode()
    .analyze()
  expect(
    issues.violations
      .filter((v) => ['serious', 'critical'].includes(v.impact || ''))
      .map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
  ).toEqual([])
  expect(await page.locator('.welcome-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
}

test('welcome and guided local setup fit both appearances and preserve keyboard focus', async ({
  hq: { page, resize, server },
}, info) => {
  test.slow()
  await expect(page.getByRole('heading', { name: 'Welcome to HQ' })).toBeVisible()
  for (const [width, height] of [
    [1440, 900],
    [800, 710],
    [620, 900],
    [520, 500],
  ]) {
    await resize(width, height)
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      await expect(button(page, 'Start Hermes')).toBeInViewport({ ratio: 1 })
      await expect(button(page, 'I have an address')).toBeInViewport({ ratio: 1 })
      await expect(button(page, 'Gateways')).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('heading', { name: 'Welcome to HQ' })).toBeInViewport({ ratio: 1 })
      await page.mouse.move(5, 52)
      await page
        .locator('button:focus')
        .evaluateAll((buttons) => buttons.forEach((button) => (button as HTMLElement).blur()))
      await capture(page, info, 'home-' + width + '-' + colorScheme)
      await button(page, 'Set up Hermes').press('Enter')
      await expect(page.getByRole('heading', { name: windows ? 'Set up this computer' : 'Set up this Mac' })).toBeFocused()
      await capture(page, info, 'local-' + width + '-' + colorScheme)
      await page.keyboard.press('Escape')
      await expect(button(page, 'Set up Hermes')).toBeFocused()
    }
  }
  await button(page, 'I have an address').press('Enter')
  await expect(page.getByLabel('Gateway address')).toBeFocused()
  await button(page, 'Find your address').press('Enter')
  await expect(page.getByRole('dialog', { name: 'Find your address' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'I have an address')).toBeFocused()
  await button(page, 'Gateways').press('Enter')
  await expect(page.getByRole('dialog', { name: 'Gateways' })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(server.calls.some((call) => call.method === 'prompt.submit')).toBe(false)
})

test('a failed start provides a path to help and an explicit retry into chat', async ({
  hq: { page, server },
}) => {
  await button(page, 'Start Hermes').click()
  await expect(page.getByRole('alert')).toContainText('Hermes didn’t start')
  await button(page, 'Set up Hermes').click()
  await button(page, 'Start Hermes').click()
  await expect(page.getByRole('alert')).toContainText('hermes doctor')
  if (localSource()) {
    await button(page, 'Set up a model in HQ').click()
    const dialog = page.getByRole('dialog', { name: 'Hermes Agent' })
    await expect(dialog.getByText('hermes --profile default model')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
  server.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByRole('heading', { name: windows ? 'Set up this computer' : 'Set up this Mac' })).toBeVisible()
  await button(page, 'Try again').click()
  await expect(page.locator('#composer')).toBeVisible()
  expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
})

test('a new Mac can get installation help and detect a new standard install without relaunching', async ({
  hq: { app, dir, page, server, resize },
}, info) => {
  test.skip(windows, 'Looks for Hermes in the Mac and Linux folders')
  const original = await app.evaluate(({ shell }, home) => {
    const { HOME, PATH, HQ_BOT_HERMES } = process.env
    process.env.HOME = home
    process.env.PATH = '/usr/bin:/bin'
    delete process.env.HQ_BOT_HERMES
    shell.openExternal = async (url) => {
      process.env.FIXTURE_GUIDE = url
      throw Error('Browser unavailable')
    }
    return { HOME, PATH, HQ_BOT_HERMES }
  }, dir)
  try {
    const probe = await page.evaluate(() => window.hq.call('localRoster', undefined))
    test.skip(
      probe.installation === 'installed',
      'System-wide Hermes installation outside the temporary home',
    )
    expect(probe.installation).toBe('missing')
    await page.reload()
    await expect(button(page, 'Set up Hermes')).toBeVisible()
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await resize(1200, 800)
    await capture(page, info, 'fresh')
    await button(page, 'Set up Hermes').click()
    await capture(page, info, 'install')
    await expect(page.getByText('Install Hermes Agent')).toBeVisible()
    await button(page, 'Open installation guide').click()
    await expect(page.getByRole('alert')).toContainText(
      'https://hermesagent.com/docs/getting-started/installation',
    )
    expect(await app.evaluate(() => process.env.FIXTURE_GUIDE)).toBe(
      'https://hermesagent.com/docs/getting-started/installation',
    )
    await resize(520, 500)
    await capture(page, info, 'new-mac-520')
    await button(page, 'Check installation').click()
    await expect(page.getByText(/HQ couldn’t find Hermes yet/)).toBeInViewport()
    await mkdir(join(dir, '.local/bin'), { recursive: true })
    await rename(join(dir, hermesFile), join(dir, '.local/bin/hermes'))
    await button(page, 'Check installation').click()
    await expect(page.getByText('Hermes Agent found')).toBeVisible()
    server.offline = false
    await button(page, 'Start Hermes').click()
    await expect(page.locator('#composer')).toBeVisible()
    await expect(page.locator('.bot-text small').first()).toContainText('All set')
  } finally {
    await app.evaluate((_, values) => {
      Object.assign(process.env, values)
    }, original)
  }
})

test.describe('an address supplied at launch', () => {
  const address = 'https://studio.example.invalid:10000'
  test.use({ gatewayLaunch: address })
  test('waits for approval and clears the prefill when dismissed', async ({ hq: { page, app } }) => {
    await expect(page.getByLabel('Gateway address')).toHaveValue(address)
    await expect(page.getByLabel('Gateway name (optional)')).toHaveValue('Studio')
    await expect(button(page, 'Continue')).toBeEnabled()
    await expect(button(page, 'Sign in with Nous')).toHaveCount(0)
    expect(app.windows()).toHaveLength(1)
    await page.keyboard.press('Escape')
    await button(page, 'I have an address').click()
    await expect(page.getByLabel('Gateway address')).toHaveValue('')
    await expect(page.getByLabel('Gateway name (optional)')).toHaveValue('')
    await expect(button(page, 'Continue')).toBeDisabled()
    await page.keyboard.press('Escape')
    await page.reload()
    await expect(button(page, 'I have an address')).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})

// The way to Hermes has another name where HQ can also run Bots itself.
for (const [ownBots, setup] of [[true, 'Set up Hermes'], [false, 'I’m starting from scratch']] as const) test.describe(ownBots ? 'with HQ’s own Bots' : 'without HQ’s own Bots', () => {
  test.use({ ownBots })
  test('a missing custom CLI is detected and the same window rechecks the repaired installation', async ({
    hq: { dir, page, server },
  }) => {
    const bin = join(dir, hermesFile)
    await rename(bin, bin + '.disabled')
    await button(page, 'Try again').click()
    await button(page, setup).click()
    await expect(button(page, setup === 'Set up Hermes' ? 'I’m starting from scratch' : 'Set up Hermes')).toHaveCount(0)
    await expect(page.getByText(/Correct the absolute path/)).toBeVisible()
    await expect(button(page, 'Start Hermes')).toHaveCount(0)
    await rename(bin + '.disabled', bin)
    await button(page, 'Check installation').click()
    await expect(page.getByText('Hermes Agent found')).toBeVisible()
    server.offline = false
    await button(page, 'Start Hermes').click()
    await expect(page.locator('#composer')).toBeVisible()
  })
})

test('an empty first chat checks the selected model and only drafts the starter question', async ({
  hq: { page, server },
}, info) => {
  server.threads.delete('default-main')
  server.modelReady = false
  server.offline = false
  await button(page, 'Start Hermes').click()
  await expect(page.getByText(/Your Bot is connected/)).toBeVisible()
  await page.locator('#composer').fill('My unsent question')
  await button(page, 'Models & providers').click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(settings.locator('.agent-top h2')).toHaveText('Models & providers')
  server.modelReady = true
  await page.keyboard.press('Escape')
  await expect(page.locator('#composer')).toHaveValue('My unsent question')
  await expect(button(page, 'Draft a first question')).toHaveCount(0)
  await page.locator('#composer').clear()
  await expect(page.locator('.setup-checklist')).toContainText('Model ready')
  await page.screenshot({ path: info.outputPath('ready.png'), scale: 'css' })
  await button(page, 'Draft a first question').click()
  await expect(page.locator('#composer')).toHaveValue('What can you help me with?')
  await expect(page.locator('#composer')).toBeFocused()
  expect(server.calls.some((c) => c.method === 'setup.runtime_check' && c.profile === 'default')).toBe(true)
  expect(server.calls.some((c) => ['session.create', 'prompt.submit'].includes(c.method))).toBe(false)
})

test('an older gateway can open chat without a verified model or a test prompt', async ({
  hq: { page, server },
}) => {
  server.threads.delete('default-main')
  server.modelReady = 'legacy'
  server.offline = false
  await button(page, 'Start Hermes').click()
  await expect.poll(() => server.calls.some((c) => c.method === 'setup.status')).toBe(true)
  await expect(button(page, 'Draft a first question')).toHaveCount(0)
  await expect(page.getByText(/Your Bot is connected/)).toHaveCount(0)
  await expect(page.locator('.setup-checklist')).toContainText('Model not verified')
  await expect(page.locator('#composer')).toBeEditable()
  expect(server.calls.some((c) => ['session.create', 'prompt.submit'].includes(c.method))).toBe(false)
})

test('canceling a stalled first connection ignores late profiles and permits an explicit retry', async ({
  hq: { page, server },
}) => {
  await expect(button(page, 'Start Hermes')).toBeVisible()
  let release!: (value: unknown) => void
  const paused = new Promise((resolve) => {
    release = resolve
  })
  const original = server.answer.bind(server)
  server.answer = (profile, method, args) =>
    method === 'profiles.list' ? paused : original(profile, method, args)
  await button(page, 'Start Hermes').click()
  await button(page, 'Cancel connection').click()
  release({ profiles: server.profiles })
  server.answer = original
  server.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(button(page, 'Start Hermes')).toBeEnabled()
  await button(page, 'Try again').click()
  await expect(page.locator('#composer')).toBeVisible()
  expect(server.calls.some((row) => row.method === 'prompt.submit')).toBe(false)
})
test('guided host instructions preserve an address and support alternate ports and keyboard navigation', async ({
  hq: { page, resize },
}) => {
  await resize(520, 500)
  await button(page, 'I have an address').press('Enter')
  const address = page.getByLabel('Gateway address')
  await address.fill('https://studio.invalid:8443')
  await button(page, 'Find your address').press('Enter')
  await page.getByText('Set up or repair a host').press('Enter')
  const host = page.getByLabel('Computer running Hermes')
  for (const name of ['Another Mac', 'Linux server', 'Windows', 'Custom HTTPS']) {
    await host.selectOption(name)
    await expect(page.locator('.host-guide')).toContainText(
      name === 'Windows'
        ? 'PowerShell'
        : name === 'Custom HTTPS'
          ? 'reverse proxy'
          : name === 'Another Mac'
            ? 'Terminal'
            : 'SSH session',
    )
    expect(
      await page.locator('.gateway-login .dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
  }
  await host.selectOption('Windows')
  await page.getByLabel('Another site already uses the default port').press('Space')
  await expect(page.locator('.host-guide')).toContainText('--https=8443')
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value
        },
      },
    }),
  )
  await button(page, 'Copy setup steps').click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-copied',
    /--https=8443[\s\S]*keep it and skip to step 4/,
  )
  await host.selectOption('Custom HTTPS')
  await button(page, 'Copy setup steps').click()
  await expect(page.locator('body')).toHaveAttribute('data-copied', /reverse proxy/)
  await expect(page.locator('body')).not.toHaveAttribute('data-copied', /tailscale serve/)
  await button(page, 'Back to address').click()
  await expect(address).toHaveValue('https://studio.invalid:8443')
})

test('guidance starts privately and keeps direct access to advanced sign-in', async ({
  hq: { page, resize, server },
}, info) => {
  await resize(1200, 800)
  await button(page, 'Help me connect my Bot').press('Enter')
  await expect(page.getByRole('dialog', { name: 'Find your address' })).toBeVisible()
  const copyMessage = button(page, 'Copy message for Hermes')
  await expect(copyMessage).toBeFocused()
  await expect(page.getByText('Paste the message and send it.')).toBeVisible()
  await page.screenshot({ path: info.outputPath('help.png'), scale: 'css' })
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.message = text
        },
      },
    }),
  )
  await copyMessage.press('Enter')
  await expect(page.locator('body')).toHaveAttribute('data-message', /--agent --private/)
  await expect(button(page, 'Copy again')).toBeVisible()
  await expect(button(page, 'I have the address')).toHaveClass(/primary/)
  await page.screenshot({ path: info.outputPath('copied.png'), scale: 'css' })
  await page.keyboard.press('Escape')
  await expect(button(page, 'Help me connect my Bot')).toBeFocused()
  await button(page, 'Help me connect my Bot').press('Enter')
  await page.getByText('Show the message').press('Enter')
  const message = page.locator('.gateway-message')
  await expect(message).toContainText('--agent --private')
  await page.getByRole('switch', { name: 'Private Tailscale network' }).click()
  await expect(message).not.toContainText('--private')
  await page.getByLabel('Where does your Bot run?').selectOption('Windows')
  await expect(message).not.toContainText('connect.sh')
  await expect(message).toContainText('Do not enable public access')
  await page.getByText('Use Terminal on Mac or Linux').press('Enter')
  await expect(page.locator('code.gateway-command')).toContainText('sh -s -- --private')
  await button(page, 'I have the address').click()
  await expect(page.getByLabel('Gateway address')).toBeFocused()
  await page.screenshot({ path: info.outputPath('address.png'), scale: 'css' })
  await page.keyboard.press('Escape')
  await expect(button(page, 'Help me connect my Bot')).toBeFocused()
  await button(page, 'Advanced setup').press('Enter')
  await page.screenshot({ path: info.outputPath('advanced.png'), scale: 'css' })
  for (const name of [
    'Cloudflare Access',
    ...(process.platform === 'linux' ? ['Connect with SSH'] : ['Connect with SSH', 'Hermes Cloud']),
  ]) {
    await button(page, name).press('Enter')
    await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible()
    if (name === 'Cloudflare Access') {
      await expect(page.getByLabel('Gateway address')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: 'Add gateway', exact: true })).toBeVisible()
    }
    await page.keyboard.press('Escape')
    // The native dialog restores focus on close. A second Escape belongs to the welcome screen.
    await expect(button(page, name)).toBeFocused()
  }
  await page.keyboard.press('Escape')
  await expect(button(page, 'Advanced setup')).toHaveAttribute('aria-expanded', 'false')
  await expect(button(page, 'Advanced setup')).toBeFocused()
  expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
})

test('a locked gateway vault still opens the setup guide and Add gateway', async ({
  hq: { app, page },
}) => {
  await expect(page.getByRole('heading', { name: 'Welcome to HQ' })).toBeVisible()
  const win = await app.browserWindow(page)
  try {
    await win.evaluate(({ webContents }) => {
      webContents.ipc.handle('hq:call', (_event: unknown, method: string) => {
        if (method === 'gatewayList')
          throw Error('HQ couldn’t open your saved gateways. Unlock Keychain and reopen HQ.')
        if (method === 'gatewayBackground') return false
        throw Error('Unexpected call: ' + method)
      })
    })
    await button(page, 'Help me connect my Bot').click()
    await expect(page.getByRole('dialog', { name: 'Find your address' })).toBeVisible()
    await page.keyboard.press('Escape')
    await button(page, 'I have an address').click()
    await expect(page.getByRole('dialog', { name: 'Add gateway' })).toBeVisible()
    await page.keyboard.press('Escape')
    await button(page, 'Gateways').click()
    const gateways = page.getByRole('dialog', { name: 'Gateways', exact: true })
    await expect(gateways).toContainText('Unlock Keychain')
    const add = gateways.getByRole('button', { name: 'Add gateway', exact: true })
    await expect(add).toBeEnabled()
    await add.click()
    await expect(page.getByRole('dialog', { name: 'Add gateway', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await win.evaluate(({ webContents }) => webContents.ipc.removeHandler('hq:call'))
  } finally {
    await win.dispose()
  }
})
