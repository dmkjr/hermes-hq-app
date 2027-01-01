import { AxeBuilder } from '@axe-core/playwright'
import type { ElectronApplication, Page } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { FakePhone, PhoneRefused, readCode, type PhoneSetup } from './support/fake-phone'
import { expect, test } from './support/fixture'

// Settings › Phones, with a phone that speaks to the app itself. In a test only this computer can reach it.
test.use({ gatewayOffline: true, withAgent: true })
test.skip(process.platform !== 'darwin', 'Phones need a Mac')

/** What the Mac answers a phone that tries to sign in once. */
async function why(phone: FakePhone, to: PhoneSetup, auth: { bootstrapToken?: string; deviceToken?: string } = { bootstrapToken: to.bootstrapToken }) {
  try {
    const line = await phone.signIn({ port: to.port, pin: to.tlsFingerprint }, auth)
    line.close()
    return { code: 'welcome', number: '' }
  } catch (error) {
    if (!(error instanceof PhoneRefused)) throw error
    return { code: error.code, number: String(error.details.number ?? '') }
  }
}

type Dialogs = { asked: { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number; onWindow: boolean }[]; answer?: number }
/** Stands in for the system's dialogs. Without an answer one stays open until HQ takes it back. */
const watchDialogs = (app: ElectronApplication) => app.evaluate(({ dialog, BrowserWindow }) => {
  const dialogs = ((globalThis as unknown as { dialogs: Dialogs }).dialogs = { asked: [] } as Dialogs)
  dialog.showMessageBox = (async (...args: unknown[]) => {
    const options = args.at(-1) as Electron.MessageBoxOptions
    dialogs.asked.push({
      message: options.message, detail: options.detail ?? '', buttons: options.buttons ?? [], defaultId: options.defaultId ?? -1,
      cancelId: options.cancelId ?? -1, onWindow: args[0] instanceof BrowserWindow,
    })
    while (dialogs.answer === undefined && !options.signal?.aborted) await new Promise((next) => setTimeout(next, 20))
    return { response: options.signal?.aborted ? options.cancelId! : dialogs.answer!, checkboxChecked: false }
  }) as typeof dialog.showMessageBox
})
const answer = (app: ElectronApplication, response?: number) =>
  app.evaluate((_, value) => { (globalThis as unknown as { dialogs: Dialogs }).dialogs.answer = value ?? undefined }, response ?? null)
const asked = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { dialogs: Dialogs }).dialogs.asked)

/** The first Bot, made through the screens a person uses, with a model on this computer. */
async function withBots(
  { app, page }: { app: ElectronApplication; page: Page },
  use: (chat: Page) => Promise<void>,
  talk?: (asked: { role: string; content?: unknown }[], chunk: (delta: object, end?: string) => void) => void,
) {
  const server = createServer((request, response) => {
    if (talk && request.url?.endsWith('/chat/completions')) {
      let body = ''
      request.on('data', (part) => (body += part))
      request.on('end', () => {
        response.setHeader('content-type', 'text/event-stream')
        talk(JSON.parse(body).messages, (delta, end) => {
          if (response.destroyed) return
          response.write('data: ' + JSON.stringify({ id: 'r', object: 'chat.completion.chunk', model: 'garden-7b', choices: [{ index: 0, delta, finish_reason: end ?? null }] }) + '\n\n')
          if (end) response.end('data: [DONE]\n\n')
        })
      })
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await app.evaluate(() => { process.env.HQ_BOT_TEST_ARRIVAL = '1' })
    await page.getByRole('button', { name: /^Run Bots on this Mac/ }).click()
    const setup = page.getByRole('dialog', { name: 'Run Bots on this Mac' })
    const [all, custom] = [setup.getByRole('button', { name: 'All choices' }), setup.getByRole('button', { name: /^Custom address/ })]
    await expect(all.or(custom)).toBeVisible()
    if (await all.isVisible()) await all.click()
    await custom.click()
    const form = page.getByRole('dialog', { name: 'Custom address' })
    await form.getByLabel('Name', { exact: true }).fill('Garden server')
    await form.getByLabel('Address', { exact: true }).fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`)
    await form.getByRole('button', { name: 'Save' }).click()
    await setup.getByLabel('Name', { exact: true }).fill('Otto')
    const opening = app.waitForEvent('window')
    await setup.getByRole('button', { name: 'Create Bot' }).click()
    const chat = await opening
    await expect(chat.locator('#composer')).toBeVisible()
    // Making a Bot here is no connection to celebrate, and nothing covers its chat.
    await chat.waitForTimeout(800)
    await expect(chat.getByRole('dialog')).toHaveCount(0)
    await use(chat)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
async function openPhones(chat: Page) {
  await chat.getByRole('button', { name: 'Search', exact: true }).click()
  const search = chat.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
  await search.fill('Add a Phone')
  await search.press('Enter')
  const settings = chat.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(settings.getByRole('button', { name: 'Add a Phone' })).toBeVisible()
  return settings
}
/** Both looks, with nothing that a screen reader or weak eyes can't follow. */
async function looks(app: ElectronApplication, chat: Page, within: string, file: (name: string) => string) {
  const window = await app.browserWindow(chat)
  const [width, height] = await window.evaluate((w) => w.getContentSize())
  for (const colorScheme of ['dark', 'light'] as const) {
    await chat.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await chat.screenshot({ path: file(colorScheme), scale: 'css' })
    const { violations } = await new AxeBuilder({ page: chat }).include(within).setLegacyMode().analyze()
    expect(violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary])).toEqual([])
  }
  // The smallest window HQ has.
  await window.evaluate((w) => w.setContentSize(520, 500))
  await expect.poll(() => chat.evaluate(() => innerWidth)).toBe(520)
  await expect.poll(() => chat.locator(within).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await chat.screenshot({ path: file('small'), scale: 'css' })
  const code = chat.locator('.hq-phone-qr svg')
  if (await code.count()) await expect(code).toBeInViewport({ ratio: 1 })
  await window.evaluate((w, [width, height]) => w.setContentSize(width, height), [width, height])
}
/** What the QR code holds, by Copy Code. The clipboard of whoever runs the tests is left alone. */
async function copied(chat: Page) {
  await chat.evaluate(() => {
    document.body.dataset.copied = ''
    navigator.clipboard.writeText = async (text) => { document.body.dataset.copied = text }
  })
  await chat.getByRole('dialog', { name: 'Add a Phone' }).getByRole('button', { name: 'Copy Code' }).click()
  await expect(chat.locator('body')).toHaveAttribute('data-copied', /./)
  return (await chat.locator('body').getAttribute('data-copied'))!
}

test('a phone is added with a yes on the Mac, renamed, trusted further and removed', async ({ hq }, info) => {
  const { app } = hq
  await withBots(hq, async (chat) => {
    await watchDialogs(app)
    const page = await openPhones(chat)
    await expect(page.getByText('Use your Bots on your iPhone or iPad. This Mac does the work and must be awake with HQ open.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Turn Off' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Add a Phone' }).click()
    const sheet = chat.getByRole('dialog', { name: 'Add a Phone' })
    await expect(sheet.getByText('In HQ on your iPhone or iPad, choose Use Bots from a Mac or server, then Scan the Code.')).toBeVisible()
    await expect(sheet.locator('.hq-phone-qr svg')).toBeVisible()
    await looks(app, chat, '.hq-phone-code', (name) => info.outputPath('sheet-' + name + '.png'))
    // Every square of the code is four pixels wide, so a camera can read it on a plain screen as well.
    await expect.poll(() => sheet.locator('.hq-phone-qr svg').evaluate((el) => el.getBoundingClientRect().width / (el as SVGSVGElement).viewBox.baseVal.width)).toBe(4)
    const shown = await copied(chat)
    const code = readCode(shown)
    expect(code.macName).toBe('Studio Mac')

    const phone = new FakePhone()
    const { code: first, number } = await why(phone, code)
    expect(first).toBe('PAIRING_REQUIRED')
    await expect(sheet.getByText('Check that the number matches your iPhone or iPad.')).toBeVisible()
    const [question] = await asked(app)
    expect(question).toMatchObject({
      message: `Allow this iPhone? It should show ${number.slice(0, 3)} ${number.slice(3)}.`,
      buttons: ['Don’t Allow', 'Allow'], defaultId: 0, cancelId: 0, onWindow: true,
    })
    await answer(app, 1)
    await expect(sheet.getByText('iPhone can use your Bots now.')).toBeVisible()
    const added = await phone.pair(shown)
    // A photo gets smaller on its way to a phone, by macOS itself, and stays whole in this window's chat.
    const photo = await chat.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 3000, height: 2000 })
      const paint = canvas.getContext('2d')!
      const pixels = paint.createImageData(3000, 2000)
      for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : Math.random() * 90 + (i % 4) * 50
      paint.putImageData(pixels, 0, 0)
      return canvas.toDataURL('image/jpeg', 0.7).split(',')[1]
    })
    const main = String(((await added.request<{ sessions: { key: string }[] }>('sessions.list')).sessions[0]).key)
    await added.request('chat.send', { sessionKey: main, message: 'A photo', idempotencyKey: 'photo', attachments: [{ type: 'image', mimeType: 'image/jpeg', fileName: 'garden', content: photo }] })
    type Row = { content: { type: string; data?: string; mimeType?: string; sizeBytes?: number }[] }
    const inHistory = (await added.request<{ messages: Row[] }>('chat.history', { sessionKey: main })).messages.flatMap((row) => row.content).find((part) => part.type === 'image')!
    const event = await added.event('agent', (payload) => payload.stream === 'user')
    const inEvent = (event.data as { message: Row }).message.content.find((part) => part.type === 'image')!
    for (const part of [inHistory, inEvent]) {
      expect(part).toMatchObject({ mimeType: 'image/jpeg', sizeBytes: Buffer.from(photo, 'base64').length })
      expect(part.data!.length).toBeLessThan(photo.length)
      const size = await app.evaluate(({ nativeImage }, data) => nativeImage.createFromBuffer(Buffer.from(data, 'base64')).getSize(), part.data!)
      expect(size).toEqual({ width: 1600, height: 1067 })
    }
    added.close()
    await sheet.getByRole('button', { name: 'Done' }).click()
    const to = { port: code.port, pin: code.tlsFingerprint }
    // After sleep a phone can't tell that its connection is dead, so HQ hangs up and it calls again.
    const before = await phone.back(to)
    await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend'); powerMonitor.emit('resume') })
    await before.until(() => before.closed !== undefined)
    const line = await phone.back(to)
    await expect(page.getByText('Here now')).toBeVisible()

    await page.getByRole('button', { name: 'Rename iPhone' }).click()
    const rename = chat.getByRole('dialog', { name: 'Rename iPhone' })
    await rename.getByLabel('Name', { exact: true }).fill('Otto’s iPhone')
    await rename.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Otto’s iPhone', { exact: true })).toBeVisible()

    await looks(app, chat, '.hq-phones', (name) => info.outputPath('phones-' + name + '.png'))

    // Full access is a yes of its own, and saying no is no error.
    const full = page.getByRole('switch', { name: 'Let Otto’s iPhone use Bots with full access' })
    await expect(full).toHaveAttribute('aria-checked', 'false')
    await answer(app, 0)
    await full.click()
    await expect.poll(async () => (await asked(app)).length).toBe(2)
    expect((await asked(app))[1]).toMatchObject({ message: 'Let “Otto’s iPhone” use Bots with full access?', defaultId: 0, cancelId: 0, onWindow: true })
    await expect(full).toBeEnabled()
    await expect(full).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await answer(app, 1)
    await full.click()
    await expect(full).toHaveAttribute('aria-checked', 'true')
    await full.click()
    await expect(full).toHaveAttribute('aria-checked', 'false')
    expect(await asked(app)).toHaveLength(3)

    // Off cuts the phone off and keeps it in the list.
    await page.getByRole('button', { name: 'Turn Off' }).click()
    await line.until(() => line.closed !== undefined)
    await expect(page.getByText('Turned off')).toBeVisible()
    await expect(phone.back(to)).rejects.toThrow()
    await page.getByRole('button', { name: 'Turn On' }).click()
    await expect(page.getByRole('button', { name: 'Turn Off' })).toBeVisible()

    await page.getByRole('button', { name: 'Remove Otto’s iPhone' }).click()
    const remove = chat.getByRole('dialog', { name: 'Remove Otto’s iPhone?' })
    // It is away and the last one, so nothing here promises that it deletes anything.
    await expect(remove.getByText(/won’t hear of this/)).toBeVisible()
    await expect(remove.getByText(/The next time it reaches this Mac/)).toHaveCount(0)
    await expect(remove.getByText(/erase it with Find My/)).toBeVisible()
    await remove.getByRole('button', { name: 'Remove' }).click()
    await expect(page.getByText('Otto’s iPhone')).toHaveCount(0)
    await page.getByRole('button', { name: 'Add a Phone' }).click()
    expect((await why(phone, readCode(await copied(chat)), { deviceToken: phone.token })).code).toBe('HQ_PHONE_REMOVED')
  })
})

test('a no, a second phone and a closed sheet each end the code', async ({ hq }) => {
  const { app } = hq
  await withBots(hq, async (chat) => {
    await watchDialogs(app)
    const page = await openPhones(chat)
    const sheet = chat.getByRole('dialog', { name: 'Add a Phone' })
    const add = page.getByRole('button', { name: 'Add a Phone' })

    // Closing takes the code back, and with it a question that is still open.
    await add.click()
    const closed = readCode(await copied(chat))
    const late = new FakePhone('iPad')
    expect((await why(late, closed)).code).toBe('PAIRING_REQUIRED')
    await expect.poll(async () => (await asked(app)).at(-1)?.message).toMatch(/^Allow this iPad\?/)
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet).toHaveCount(0)
    await expect.poll(async () => (await why(late, closed)).code).toBe('AUTH_BOOTSTRAP_TOKEN_INVALID')
    await answer(app, 1)
    expect((await why(late, closed)).code).toBe('AUTH_BOOTSTRAP_TOKEN_INVALID')

    await answer(app, 0)
    await add.click()
    const refused = readCode(await copied(chat))
    await why(new FakePhone(), refused)
    await expect(sheet.getByRole('alert')).toHaveText('You didn’t allow this phone, so it can’t connect.')

    await answer(app)
    await sheet.getByRole('button', { name: 'New Code' }).click()
    await expect(sheet.getByRole('button', { name: 'Copy Code' })).toBeEnabled()
    const shared = readCode(await copied(chat))
    expect(shared.bootstrapToken).not.toBe(refused.bootstrapToken)
    await why(new FakePhone(), shared)
    expect((await why(new FakePhone(), shared)).code).toBe('AUTH_BOOTSTRAP_TOKEN_INVALID')
    await expect(sheet.getByRole('alert')).toHaveText('Another device used this code. Show a new one.')
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.locator('.hq-phone-full')).toHaveCount(0)
  })
})

test.describe('a version of HQ that does not run Bots yet', () => {
  test.use({ ownBots: false })
  test('offers it nowhere and refuses when asked', async ({ hq: { page } }) => {
    await expect(page.getByRole('button').first()).toBeVisible()
    await expect(page.getByText(/Run Bots on/)).toHaveCount(0)
    await page.getByRole('button', { name: 'HQ 2 guide' }).click()
    const guide = page.getByRole('dialog', { name: 'HQ 2 guide' })
    await guide.getByRole('button', { name: 'Start guide' }).click()
    for (let topic = 1; ; topic++) {
      await expect(guide.getByText(new RegExp(`^Topic ${topic} of `))).toBeVisible()
      await expect(guide).not.toContainText(/HQ runs|Run Bots on|Bots without a gateway/)
      if (await guide.getByRole('button', { name: 'Finish' }).isVisible()) break
      await guide.getByRole('button', { name: 'Next' }).click()
    }
    await guide.getByRole('button', { name: 'Finish' }).click()
    const refused = await page.evaluate(() =>
      (window as unknown as { hq: { call(name: string, request: object): Promise<unknown> } }).hq
        .call('hqHost', { action: 'status' }).then(() => '', (error: Error) => error.message))
    expect(refused).toContain('This version of HQ can’t run Bots by itself yet.')
  })
})

test('a chat opened during a reply has its steps, and a message lost to a change on the phone can be sent again', async ({ hq }, info) => {
  const { app } = hq
  const asked: string[] = []
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })
  await withBots(hq, async (chat) => {
    await watchDialogs(app)
    await openPhones(chat)
    await chat.getByRole('button', { name: 'Add a Phone' }).click()
    const sheet = chat.getByRole('dialog', { name: 'Add a Phone' })
    const code = await copied(chat)
    await answer(app, 1)
    const phone = await new FakePhone().pair(code)
    await sheet.getByRole('button', { name: 'Done' }).click()
    await chat.keyboard.press('Escape')

    const composer = chat.locator('#composer')
    const write = async (words: string) => {
      await composer.fill(words)
      await composer.press('Enter')
      await expect(composer).toHaveValue('')
    }
    await write('Count the pots')
    const transcript = chat.locator('.transcript')
    await expect(transcript.getByText('Half of them')).toBeVisible()
    const lines = async () => (await transcript.locator('.message').allInnerTexts()).map((text) => text.trim())
    const before = await lines()
    await chat.reload()
    await expect(transcript.getByText('Half of them')).toBeVisible()
    await expect(transcript.getByText('Let me look.')).toHaveCount(1)
    await expect.poll(lines).toEqual(before)
    await chat.screenshot({ path: info.outputPath('opened-again.png'), scale: 'css' })

    await write('Buy seeds too')
    const { sessions: [main] } = await phone.request<{ sessions: { key: string }[] }>('sessions.list')
    const { messages, sessionId } = await phone.request<{ sessionId: string; messages: { role: string; idempotencyKey: string }[] }>('chat.history', { sessionKey: main.key })
    const [{ idempotencyKey: first }] = messages.filter((row) => row.role === 'user')
    await phone.request('chat.rewind', { sessionKey: main.key, action: 'edit', targetId: first, message: 'Count the beds', idempotencyKey: 'hqm-1', expectedSessionId: sessionId, lastSentId: first })
    const lost = transcript.locator('.message.user', { hasText: 'Buy seeds too' })
    await expect(transcript.getByText('Count the beds')).toBeVisible()
    await expect(transcript.getByText('Count the pots')).toHaveCount(0)
    await expect(transcript.getByText('Not sent', { exact: true })).toHaveAttribute('title', 'This chat was changed, so your message was not sent.')
    await expect(lost).toHaveCount(1)
    await expect(transcript.getByText('Answer to beds.')).toBeVisible()
    await expect(lost).toHaveCount(1)
    await chat.screenshot({ path: info.outputPath('not-sent.png'), scale: 'css' })
    await transcript.getByRole('button', { name: 'Try Again' }).click()
    await expect(transcript.getByText('Answer to seeds.')).toBeVisible()
    await expect(transcript.getByText('Not sent', { exact: true })).toHaveCount(0)
    await expect(lost).toHaveCount(1)
    expect(asked.filter((words) => words.includes('Buy seeds too'))).toHaveLength(1)

    // One that is only here, below everything the Bot read, does not stand in the way of another change.
    await write('Count the pots')
    await expect(transcript.getByText('Half of them')).toBeVisible()
    await write('Buy soil')
    const now = await phone.request<{ sessionId: string; messages: { role: string; content: unknown; idempotencyKey: string }[] }>('chat.history', { sessionKey: main.key })
    const pots = now.messages.findLast((row) => row.role === 'user' && JSON.stringify(row.content).includes('Count the pots'))!.idempotencyKey
    await phone.request('chat.rewind', { sessionKey: main.key, action: 'back', targetId: pots, idempotencyKey: 'hqm-2', expectedSessionId: now.sessionId, lastSentId: pots })
    const soil = transcript.locator('.message.user', { hasText: 'Buy soil' })
    await expect(transcript.getByText('Count the pots')).toHaveCount(0)
    await expect(transcript.getByText('Not sent', { exact: true })).toBeVisible()
    await expect(transcript.locator('.message.user').last()).toContainText('Buy soil')
    await lost.locator('.bubble').click({ button: 'right' })
    await chat.getByRole('menuitem', { name: /^Edit/ }).click()
    await chat.getByRole('textbox', { name: 'Edit message' }).fill('Count the beds twice')
    await chat.getByRole('dialog').locator('button.primary').click()
    await expect.poll(() => asked.filter((words) => words.includes('beds twice')).length).toBe(1)
    await expect(transcript.getByText('Count the beds twice')).toBeVisible()
    await expect(lost).toHaveCount(0)
    await expect(soil).toHaveCount(1)
    phone.close()
  }, (messages, chunk) => {
    const last = messages.at(-1)!
    const words = JSON.stringify(last.content)
    if (last.role === 'user') asked.push(words)
    if (last.role === 'tool') return chunk({ content: 'Half of them' })
    if (words.includes('Count the pots')) {
      chunk({ role: 'assistant', content: 'Let me look.' })
      chunk({ tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'list_files', arguments: '{}' } }] })
      return chunk({}, 'tool_calls')
    }
    chunk({ role: 'assistant', content: words.includes('seeds') ? 'Answer to seeds.' : 'Answer to beds.' })
    chunk({}, 'stop')
  })
})
