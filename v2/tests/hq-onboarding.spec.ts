import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import type { HQHostRequest, HQProvider } from '../src/shared/hqHost'
import { expect, test } from './support/fixture'

test.use({ gatewayOffline: true, withAgent: true })

type Activity = { writes: HQHostRequest[]; sends: number }
const activity = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { onboarding: Activity }).onboarding)
const run = (page: Page) => page.getByRole('button', { name: /^Run Bots on this/ })

/** Only the fixture's Bot records are real. Never contact a model or use an installed app's sign-in. */
async function setup({ app, page }: { app: ElectronApplication; page: Page }, existing = false) {
  await app.evaluate(({ ipcMain }, existing) => {
    type Call = (event: unknown, method: string, request: HQHostRequest) => unknown
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Call> })._invokeHandlers
    const real = handlers.get('hq:call')!
    const log: Activity = { writes: [], sends: 0 }
    ;(globalThis as unknown as { onboarding: Activity }).onboarding = log
    const providers: HQProvider[] = [
      { id: 'codex', name: 'Codex', kind: 'app', state: 'ready' },
      { id: 'openai', name: 'OpenAI', kind: 'key', state: 'ready' },
      { id: 'openrouter', name: 'OpenRouter', kind: 'key', state: 'ready' },
      { id: 'ollama', name: 'Ollama', kind: 'local', state: 'ready', address: 'http://127.0.0.1:11434/v1' },
      { id: 'lmstudio', name: 'LM Studio', kind: 'local', state: 'ready', address: 'https://models.example.com/v1' },
      { id: 'custom-1234abcd', name: 'Studio', kind: 'custom', state: 'ready', address: 'https://localhost.example.com/v1' },
      { id: 'custom-5678abcd', name: 'Garden', kind: 'custom', state: 'ready', address: 'http://[::1]:8080/v1' },
    ]
    handlers.set('hq:call', (event, method, request) => {
      if (method === 'send') {
        log.sends++
        throw Error('Unexpected send during setup')
      }
      if (method === 'hqHost') {
        if (request.action === 'backupBots' || request.action === 'restoreBots') {
          if (request.password !== 'a fictional password') throw Error('Wrong backup password')
          return { backup: { bots: 2, chats: 3, files: 4, skipped: 0, externalFolders: 1, schedules: 2 } }
        }
        if (request.action === 'status') return { status: { providers, storage: true, bots: existing ? 1 : 0 } }
        if (request.action === 'models') return { models: [
          { id: 'garden', name: 'Garden', isDefault: true },
          { id: 'orchard:cloud', name: 'Orchard' },
        ] }
        if (request.action === 'start' || request.action === 'createBot' || request.action === 'saveBot') {
          log.writes.push(request)
          if (existing) return {}
        }
      }
      return real(event, method, request)
    })
  }, existing)
  await run(page).click()
  return page.getByRole('dialog', { name: /^Run Bots on this/ })
}

test('sharing is specific to the selected service and model, even on return to a draft', async ({ hq }) => {
  const { app, page, resize } = hq
  await resize(520, 500)
  const dialog = await setup(hq)
  await expect(dialog.getByText(/Step 1 of 2/)).toBeVisible()
  await expect(dialog.getByText(/while HQ is open and this (Mac|computer) is awake/)).toBeVisible()
  await dialog.getByRole('button', { name: /^Codex/ }).press('Enter')
  await expect(dialog.getByText(/Step 2 of 2/)).toBeVisible()
  const name = dialog.getByLabel('Name', { exact: true })
  await expect(name).toBeFocused()
  await name.fill('Otto')
  await expect(dialog.getByRole('radio', { name: 'Ask first' })).toBeChecked()
  await expect(dialog.getByText(/Even with Full access/)).toContainText('sending messages, buying or deleting')
  const automatic = dialog.getByRole('switch', { name: 'Auto-approve all requests' })
  await expect(automatic).not.toBeChecked()
  const consent = dialog.getByRole('checkbox')
  const create = dialog.getByRole('button', { name: 'Create Bot' })
  const provider = dialog.getByLabel('Runs with', { exact: true })
  const model = dialog.getByLabel('Model', { exact: true })
  await expect(consent).toHaveAccessibleName(/share data with .*Codex/)
  await expect(consent).toHaveAccessibleDescription(/chat history.*file contents.*connected apps.*limits and charges/)
  await expect(consent).not.toBeChecked()
  await expect(create).toBeDisabled()
  // Exercise the submit handler itself, independently of the disabled button and native validation.
  await dialog.locator('form').dispatchEvent('submit')
  expect(await activity(app)).toEqual({ writes: [], sends: 0 })
  await consent.press('Space')
  await expect(create).toBeEnabled()
  await model.selectOption('orchard:cloud')
  await expect(consent).not.toBeChecked()
  await expect(create).toBeDisabled()
  await consent.check()
  await provider.selectOption('openai')
  await expect(consent).toHaveAccessibleName(/share data with OpenAI/)
  await expect(consent).toHaveAccessibleDescription(/API use may cost extra/)
  await expect(consent).not.toBeChecked()
  await consent.check()
  await dialog.getByRole('button', { name: 'Back' }).click()
  await dialog.getByRole('button', { name: /^OpenAI/ }).click()
  await expect(consent).not.toBeChecked()
  await consent.check()
  await automatic.click()
  await expect(dialog.getByRole('radio', { name: 'Full access' })).toBeChecked()
  await page.keyboard.press('Escape')
  await run(page).click()
  await expect(name).toHaveValue('Otto')
  await expect(automatic).not.toBeChecked()
  await expect(dialog.getByRole('radio', { name: 'Ask first' })).toBeChecked()
  await expect(consent).not.toBeChecked()
  await provider.selectOption('openrouter')
  await expect(consent).toHaveAccessibleName(/OpenRouter and its model provider/)
  await provider.selectOption('lmstudio')
  await expect(consent).toHaveAccessibleName(/LM Studio .*models\.example\.com/)
  await provider.selectOption('custom-1234abcd')
  await expect(consent).toHaveAccessibleName(/Studio .*localhost\.example\.com/)
  await expect(create).toBeDisabled()
  expect(await dialog.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await provider.selectOption('custom-5678abcd')
  await expect(create).toBeEnabled()
  await expect(consent).toHaveCount(0)
  await provider.selectOption('ollama')
  await expect(dialog.getByText(/no per-reply fee/)).toBeVisible()
  await expect(create).toBeEnabled()
  await model.selectOption('orchard:cloud')
  await expect(consent).toHaveAccessibleName(/Ollama/)
  await expect(create).toBeDisabled()
  expect(await activity(app)).toEqual({ writes: [], sends: 0 })
})

test('auto-approval needs a separate confirmation for this Bot and can be turned off or lowered', async ({ hq }) => {
  const dialog = await setup(hq)
  type Questions = { questions: Electron.MessageBoxOptions[] }
  await hq.app.evaluate(({ dialog }) => {
    const questions: Electron.MessageBoxOptions[] = []
    ;(globalThis as unknown as Questions).questions = questions
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const { message, detail, buttons, defaultId, cancelId } = args.at(-1) as Electron.MessageBoxOptions
      questions.push({ message, detail, buttons, defaultId, cancelId })
      return { response: questions.length === 1 ? 0 : 1, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  })
  const questions = () => hq.app.evaluate(() => (globalThis as unknown as Questions).questions)
  await dialog.getByRole('button', { name: /^OpenAI/ }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Otto')
  const create = dialog.getByRole('button', { name: 'Create Bot' })
  await dialog.getByRole('switch', { name: 'Auto-approve all requests' }).click()
  await expect(dialog.getByRole('radio', { name: 'Full access' })).toBeChecked()
  await expect(dialog).toContainText(/skills.*connected apps.*schedule/)
  await expect(create).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await create.click()
  await expect(dialog.getByRole('alert')).toContainText('nothing changed')
  expect(await questions()).toMatchObject([{
    message: 'Auto-approve all requests for Otto?', defaultId: 0, cancelId: 0,
    buttons: ['Cancel', 'Auto-approve all requests'], detail: expect.stringMatching(/skills.*connected apps.*scheduled work/),
  }])
  const opening = hq.app.waitForEvent('window')
  await create.click()
  const chat = await opening
  const edit = chat.getByRole('dialog', { name: 'Edit Bot' })
  const automatic = edit.getByRole('switch', { name: 'Auto-approve all requests' })
  const folder = edit.getByRole('radio', { name: 'Work in its folder' })
  const open = async () => {
    await chat.locator('.bot-button', { hasText: 'Otto' }).click({ button: 'right' })
    await chat.getByRole('menuitem', { name: 'Edit Bot', exact: true }).click()
    await expect(automatic).toBeVisible()
  }
  const save = async () => {
    await edit.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(edit).toHaveCount(0)
  }
  await open()
  await expect(automatic).toBeChecked()
  await expect(edit).toContainText('Turning this off keeps Full access.')
  await automatic.click()
  await expect(edit.getByRole('radio', { name: 'Full access' })).toBeChecked()
  await save()
  await open()
  await expect(automatic).not.toBeChecked()
  await folder.press('Space')
  await automatic.click()
  await expect(edit.getByRole('radio', { name: 'Full access' })).toBeChecked()
  await automatic.click()
  await expect(folder).toBeChecked()
  await automatic.click()
  await save()
  await open()
  await expect(automatic).toBeChecked()
  await folder.press('Space')
  await expect(automatic).not.toBeChecked()
  await save()
  await open()
  await expect(folder).toBeChecked()
  await expect(automatic).not.toBeChecked()
  expect((await questions()).map((q) => q.message)).toEqual(Array(3).fill('Auto-approve all requests for Otto?'))
  expect((await activity(hq.app)).writes).toMatchObject([
    { action: 'start', bot: { access: 'full', autoApprove: true } },
    { action: 'start', bot: { access: 'full', autoApprove: true } },
    { action: 'saveBot', change: { autoApprove: false } },
    { action: 'saveBot', change: { autoApprove: true } },
    { action: 'saveBot', change: { access: 'folder', autoApprove: false } },
  ])
})

test('the first task is an editable draft, and a change of model needs its own consent', async ({ hq }) => {
  const dialog = await setup(hq)
  await dialog.getByRole('button', { name: /^OpenAI/ }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Otto')
  await dialog.getByRole('checkbox').check()
  const opening = hq.app.waitForEvent('window')
  await dialog.getByRole('button', { name: 'Create Bot' }).click()
  const chat = await opening
  const starter = chat.getByRole('button', { name: 'Draft a weekend packing list' })
  const composer = chat.locator('#composer')
  await expect(starter).toBeVisible()
  await expect(composer).toHaveValue('')
  await composer.fill('My unsent message')
  await expect(starter).toHaveCount(0)
  await composer.clear()
  await starter.click()
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue(/^Make a short packing list for a rainy weekend/)
  await expect(starter).toHaveCount(0)
  await composer.fill('My edited list')
  expect(await activity(hq.app)).toEqual({ sends: 0, writes: [
    { action: 'start', bot: { name: 'Otto', access: 'ask', model: { provider: 'openai', model: 'garden' } } },
  ] })

  await chat.locator('.bot-button', { hasText: 'Otto' }).click({ button: 'right' })
  await chat.getByRole('menuitem', { name: 'Edit Bot', exact: true }).click()
  const edit = chat.getByRole('dialog', { name: 'Edit Bot' })
  const save = edit.getByRole('button', { name: 'Save', exact: true })
  await edit.getByLabel('Instructions (optional)').fill('Keep it short.')
  await expect(save).toBeEnabled()
  await expect(edit.getByRole('checkbox')).toHaveCount(0)
  await edit.getByLabel('Model', { exact: true }).selectOption('orchard:cloud')
  await expect(save).toBeDisabled()
  await edit.locator('form').dispatchEvent('submit')
  expect((await activity(hq.app)).writes).toHaveLength(1)
  await edit.getByRole('checkbox', { name: /OpenAI/ }).check()
  await save.click()
  await expect(edit).toHaveCount(0)
  await expect(composer).toHaveValue('My edited list')
  await chat.getByRole('button', { name: 'New Bot' }).first().click()
  const create = chat.getByRole('dialog', { name: 'New Bot' })
  await create.getByLabel('Name', { exact: true }).fill('Wren')
  await expect(create.getByRole('checkbox', { name: /Codex/ })).not.toBeChecked()
  await expect(create.getByRole('button', { name: 'Create Bot' })).toBeDisabled()
  await create.getByRole('button', { name: 'Close dialog' }).click()
  await expect(composer).toHaveValue('My edited list')
  const log = await activity(hq.app)
  expect(log.sends).toBe(0)
  expect(log.writes).toHaveLength(2)
  expect(log.writes[1]).toMatchObject({ action: 'saveBot', change: { model: { provider: 'openai', model: 'orchard:cloud' } } })
})

test('opening existing Bots skips setup and does not create a Bot or send anything', async ({ hq }) => {
  const dialog = await setup(hq, true)
  await expect(dialog.getByRole('button', { name: /^Restore Bots/ })).toHaveCount(0)
  await expect(dialog.getByText(/Step 1 of 2/)).toHaveCount(0)
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(await activity(hq.app)).toEqual({ writes: [{ action: 'start' }], sends: 0 })
})

test('restoring requires a password, allows a retry and never starts a chat', async ({ hq }) => {
  const dialog = await setup(hq)
  await dialog.getByRole('button', { name: /^Restore Bots/ }).click()
  const password = dialog.getByLabel('Backup password', { exact: true })
  const choose = dialog.getByRole('button', { name: 'Choose backup' })
  await password.fill('too short')
  await expect(choose).toBeDisabled()
  await password.fill('wrong fictional password')
  await choose.click()
  await expect(dialog.getByRole('alert')).toContainText('Wrong backup password')
  await password.fill('a fictional password')
  await choose.click()
  await expect(dialog.getByText(/Restored. Review your providers/)).toContainText('2 Bots, 3 chats, 4 files')
  await expect(password).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /^Restore Bots/ })).toHaveCount(0)
  expect(await activity(hq.app)).toEqual({ writes: [], sends: 0 })
})

test('dedicated setup opens from General and direct search without changing startup or sending a chat', async ({ hq }) => {
  const dialog = await setup(hq)
  await dialog.getByRole('button', { name: /^OpenAI/ }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Otto')
  await dialog.getByRole('checkbox').check()
  const opening = hq.app.waitForEvent('window')
  await dialog.getByRole('button', { name: 'Create Bot' }).click()
  const chat = await opening
  const settings = chat.getByRole('dialog', { name: 'Settings', exact: true })
  const row = settings.getByRole('button', { name: /^Run Bots while you’re away/ })
  const guide = chat.getByRole('dialog', { name: 'Run Bots while you’re away', exact: true })
  await chat.getByRole('button', { name: 'Settings', exact: true }).click()
  const nav = settings.getByRole('button', { name: 'Settings navigation' })
  if (await nav.isVisible()) await nav.click()
  await settings.getByRole('button', { name: 'General', exact: true }).click()
  const startup = settings.getByRole('switch', { name: 'Start HQ at login' })
  const wasOn = await startup.isChecked()
  await row.click()
  await expect(guide).toContainText('Tailscale')
  await expect(guide).toContainText('encrypted backup')
  await chat.keyboard.press('Escape')
  await expect(row).toBeFocused()
  expect(await startup.isChecked()).toBe(wasOn)
  await chat.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await chat.getByRole('button', { name: 'Search', exact: true }).click()
  const search = chat.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
  await search.fill('VPS')
  await search.press('Enter')
  await expect(row).toBeFocused()
  await row.press('Enter')
  await expect(guide.getByRole('button', { name: 'Done' })).toBeFocused()
  await chat.keyboard.press('Enter')
  await expect(row).toBeFocused()
  expect((await activity(hq.app)).sends).toBe(0)
})

test('Bot backup confirms the password and clears it after saving', async ({ hq }) => {
  const dialog = await setup(hq)
  await dialog.getByRole('button', { name: /^OpenAI/ }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Otto')
  await dialog.getByRole('checkbox').check()
  const opening = hq.app.waitForEvent('window')
  await dialog.getByRole('button', { name: 'Create Bot' }).click()
  const chat = await opening
  await chat.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = chat.getByRole('dialog', { name: 'Settings', exact: true })
  const nav = settings.getByRole('button', { name: 'Settings navigation' })
  if (await nav.isVisible()) await nav.click()
  await settings.getByRole('button', { name: 'Backup & recovery' }).click()
  await settings.getByRole('button', { name: /^Back up Bots/ }).click()
  const password = settings.getByLabel('Backup password', { exact: true })
  const again = settings.getByLabel('Repeat password', { exact: true })
  const save = settings.getByRole('button', { name: 'Save backup' })
  await password.fill('a fictional password')
  await again.fill('a different password')
  await expect(save).toBeDisabled()
  await expect(settings.getByText('Passwords don’t match.')).toBeVisible()
  await again.fill('a fictional password')
  await save.click()
  await expect(settings.getByText(/Encrypted backup saved/)).toContainText('2 Bots, 3 chats, 4 files')
  await expect(password).toHaveCount(0)
  await expect(again).toHaveCount(0)
  await chat.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await chat.getByRole('button', { name: 'Search', exact: true }).click()
  const search = chat.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
  await search.fill('Back up Bots')
  await search.press('Enter')
  await expect(settings.getByRole('button', { name: /^Back up Bots/ })).toBeFocused()
  await expect(password).toHaveCount(0)
})

test('a description is a local, editable suggestion until the person chooses Create Bot', async ({ hq }) => {
  const { app, page, resize } = hq
  await resize(520, 500)
  const setupPage = await setup(hq)
  await setupPage.getByRole('button', { name: /^OpenAI/ }).click()
  const name = setupPage.getByLabel('Name', { exact: true })
  await expect(name).toBeFocused()
  await name.fill('Manual name')
  const describe = setupPage.getByRole('button', { name: 'Describe your Bot' })
  await describe.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Describe your Bot' })
  const request = sheet.getByLabel('What should this Bot help with?')
  await expect(request).toBeFocused()
  const review = sheet.getByRole('button', { name: 'Review draft' })
  await expect(review).toBeDisabled()
  await request.fill('Turn my meeting notes into next steps. Keep it short.')
  await review.press('Enter')
  const draft = page.getByRole('dialog', { name: 'Review Bot draft' })
  await expect(draft).toContainText('replaces the name and instructions')
  await expect(draft.getByLabel('Name', { exact: true })).toHaveValue('Meeting Notes')
  await expect(draft.getByLabel('Instructions', { exact: true })).toHaveValue(/Keep it short.*\nSeparate decisions/)
  await draft.getByLabel('Name', { exact: true }).fill('Wren')
  await draft.getByRole('button', { name: 'Back' }).click()
  await expect(request).toHaveValue(/meeting notes/)
  await review.click()
  await expect(draft.getByLabel('Name', { exact: true })).toHaveValue('Wren')
  await page.keyboard.press('Escape')
  await expect(name).toHaveValue('Manual name')
  await expect(describe).toBeFocused()
  await describe.click()
  await draft.getByLabel('Purpose').fill('Summarize decisions.')
  await draft.getByLabel('Instructions', { exact: true }).fill('List owners.')
  expect(await draft.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await draft.getByRole('button', { name: 'Use draft' }).click()
  await expect(name).toHaveValue('Wren')
  await expect(setupPage.getByLabel('Instructions (optional)')).toHaveValue('Summarize decisions.\n\nList owners.')
  await expect(setupPage.getByRole('radio', { name: 'Ask first' })).toBeChecked()
  await expect(setupPage.getByRole('switch', { name: 'Auto-approve all requests' })).not.toBeChecked()
  const create = setupPage.getByRole('button', { name: 'Create Bot' })
  await expect(create).toBeDisabled()
  expect(await activity(app)).toEqual({ writes: [], sends: 0 })
  await setupPage.getByRole('checkbox', { name: /OpenAI/ }).check()
  const opening = app.waitForEvent('window')
  await create.click()
  const chat = await opening
  const composer = chat.locator('#composer')
  await composer.fill('Keep this unsent')
  const sidebar = chat.getByRole('button', { name: 'Show sidebar', exact: true })
  if (await sidebar.isVisible()) await sidebar.click()
  await chat.getByRole('button', { name: 'New Bot' }).first().click()
  const another = chat.getByRole('dialog', { name: 'New Bot' })
  await another.getByRole('button', { name: 'Describe your Bot' }).click()
  const local = chat.getByRole('dialog', { name: 'Describe your Bot' })
  await expect(local.getByRole('textbox')).toHaveValue('')
  await local.getByRole('button', { name: 'Cancel' }).click()
  await expect(another.getByLabel('Name', { exact: true })).toHaveValue('')
  await chat.keyboard.press('Escape')
  await expect(composer).toHaveValue('Keep this unsent')
  expect(await activity(app)).toEqual({ sends: 0, writes: [
    { action: 'start', bot: { name: 'Wren', instructions: 'Summarize decisions.\n\nList owners.', access: 'ask', model: { provider: 'openai', model: 'garden' } } },
  ] })
})

test('Hermes import uses the first Bot form, preserves a blank draft and reopens from the Bot menu and search', async ({ hq }) => {
  const folder = join(hq.dir, 'postcards')
  await mkdir(join(folder, 'profiles/Willow/memories'), { recursive: true })
  await writeFile(join(folder, 'SOUL.md'), 'Help with writing.')
  await writeFile(join(folder, 'profiles/Willow/memories/USER.md'), 'I prefer postcards.')
  await hq.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] })
  }, folder)
  await hq.resize(520, 500)
  await hq.page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  const setupForm = await setup(hq)
  await setupForm.getByRole('button', { name: /^OpenAI/ }).click()
  await setupForm.getByLabel('Name', { exact: true }).fill('Unfinished Bot')
  await setupForm.getByRole('button', { name: 'Import from Hermes' }).press('Enter')
  const review = hq.page.getByRole('dialog', { name: 'Import from Hermes' })
  const pick = review.getByRole('button', { name: 'Choose…', exact: true })
  await expect(pick).toBeFocused()
  await pick.press('Enter')
  await expect(review.getByRole('switch', { name: 'Include old chats' })).not.toBeChecked()
  await review.getByLabel('Hermes profile', { exact: true }).selectOption({ label: 'Willow' })
  await expect(review.getByRole('switch', { name: 'Preferences and memories for this Bot' })).toBeChecked()
  await expect(review.getByRole('radio')).toHaveCount(0)
  expect(await review.locator('.dialog-body').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await review.getByRole('button', { name: 'Start blank' }).click()
  await expect(setupForm.getByLabel('Name', { exact: true })).toHaveValue('Unfinished Bot')
  await setupForm.getByRole('button', { name: 'Import from Hermes' }).click()
  await pick.click()
  await review.getByLabel('Hermes profile', { exact: true }).selectOption({ label: 'Willow' })
  await expect(review.getByLabel('Name', { exact: true })).toHaveValue('Willow')
  await review.getByRole('checkbox').check()
  const opening = hq.app.waitForEvent('window')
  await review.getByRole('button', { name: 'Import as new Bot' }).click()
  const chat = await opening
  await chat.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await expect(chat.locator('.empty-state h1')).toHaveText('Willow')
  const draft = chat.locator('#composer')
  await draft.fill('Keep this message')
  const dialog = chat.getByRole('dialog', { name: 'Import from Hermes' })
  await chat.getByRole('button', { name: /^Create chat or/ }).click()
  await chat.getByRole('menuitem', { name: 'Import from Hermes' }).click()
  await expect(dialog).toBeVisible()
  await chat.keyboard.press('Escape')
  await chat.getByRole('button', { name: 'Search', exact: true }).click()
  const search = chat.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
  await search.fill('Import from Hermes')
  await search.press('Enter')
  await expect(dialog).toBeVisible()
  await chat.keyboard.press('Escape')
  await expect(draft).toHaveValue('Keep this message')
  expect((await activity(hq.app)).sends).toBe(0)
})
