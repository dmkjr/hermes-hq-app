import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './support/fixture'

// An impatient person and one of HQ's own Bots. The model is a small server on this computer that says each word when
// the test tells it to.
test.use({ gatewayOffline: true, withAgent: true })

type Reply = {
  model: string
  /** What the Bot was asked, oldest first. */
  asked: string[]
  say: (words: string) => void
  run: (command: string) => void
  end: () => void
}
async function modelServer() {
  const replies: Reply[] = []
  const state = { down: false }
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (part) => (raw += part))
    request.on('end', () => {
      if (request.url === '/v1/models') {
        response.setHeader('content-type', 'application/json')
        return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b' }, { id: 'orchard-9b' }] }))
      }
      if (state.down) {
        response.writeHead(400, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ error: { message: 'The garden is closed.' } }))
      }
      const { model, messages } = JSON.parse(raw) as { model: string; messages: { role: string; content?: unknown }[] }
      response.setHeader('content-type', 'text/event-stream')
      response.flushHeaders()
      const chunk = (delta: object, finish_reason: string | null = null) => {
        if (!response.destroyed)
          response.write('data: ' + JSON.stringify({ id: 'r', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      }
      const finish = (reason: string) => {
        chunk({}, reason)
        response.end('data: [DONE]\n\n')
      }
      replies.push({
        model,
        asked: messages.filter((m) => m.role === 'user').map((m) => JSON.stringify(m.content)),
        say: (content) => chunk({ content }),
        run: (command) => {
          chunk({ tool_calls: [{ index: 0, id: 'call' + replies.length, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command }) } }] })
          finish('tool_calls')
        },
        end: () => finish('stop'),
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    replies,
    state,
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    async reply(n: number) {
      await expect.poll(() => replies.length).toBeGreaterThan(n)
      return replies[n]
    },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
// Closing HQ during a reply asks first.
const allowQuit = (app: ElectronApplication) => app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })

async function newBot({ app, page }: { app: ElectronApplication; page: Page }, address: string) {
  await allowQuit(app)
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
  await chat.evaluate(watch)
  return chat
}
/** Follows every painted frame: words about queues, messages seen twice, and messages pushed down while others come in. */
function watch() {
  const seen = { words: [] as string[], twice: [] as string[], down: [] as string[] }
  ;(window as unknown as { seen: typeof seen }).seen = seen
  let before = new Map<string, number>()
  const frame = () => {
    const now = new Map<string, number>()
    for (const el of document.querySelectorAll<HTMLElement>('.transcript .message.user')) {
      const text = el.innerText.trim()
      if (now.has(text)) seen.twice.push(text)
      const top = Math.round(el.getBoundingClientRect().top)
      const was = before.get(text)
      if (was !== undefined && top - was > 2) seen.down.push(`${text} ${top - was}`)
      now.set(text, top)
    }
    before = now
    const said = document.body.innerText.match(/\b(queued?|steer\w*|sending|sent to)\b.*/gi)
    if (said) seen.words.push(...said)
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
const watched = (chat: Page) => chat.evaluate(() => (window as unknown as { seen: object }).seen)
async function write(chat: Page, ...all: string[]) {
  for (const words of all) {
    await chat.locator('#composer').fill(words)
    await chat.locator('#composer').press('Enter')
    await expect(chat.locator('#composer')).toHaveValue('')
  }
}
const lines = async (chat: Page) =>
  (await chat.locator('.transcript .message').allInnerTexts()).map((text) => text.trim())
const idle = (chat: Page) => expect(chat.getByRole('button', { name: 'Stop reply' })).toHaveCount(0)
/** The end of the chat is on screen. */
const atEnd = (chat: Page) =>
  expect
    .poll(() => chat.locator('.transcript').evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)))
    .toBeLessThanOrEqual(1)

test('messages written during a reply stay put and are answered once, together', async ({ hq }) => {
  const server = await modelServer()
  try {
    const chat = await newBot(hq, server.address)
    await write(chat, 'Plan the beds')
    const first = await server.reply(0)
    // The tip about Talk made way for the first message and does not come back between the next ones.
    await chat.waitForTimeout(1000)
    await expect(chat.locator('.voice-tip')).toHaveCount(0)
    await write(chat, 'Use the south side', 'Add beans')
    // Pauses between messages are when something could come back and push the chat about.
    await chat.waitForTimeout(1000)
    expect(await watched(chat)).toEqual({ words: [], twice: [], down: [] })
    first.say('Beds along ')
    await write(chat, 'And carrots')
    // A model chosen now answers what is written from here on.
    await chat.getByRole('button', { name: 'Model and controls for Otto' }).click()
    await chat.getByText('orchard-9b').first().click()
    await chat.getByRole('button', { name: 'Use model' }).click()
    await expect(chat.getByRole('dialog')).toHaveCount(0)
    await write(chat, 'No cabbages')
    first.say('the fence.')
    await expect(chat.getByText('Beds along the fence.')).toBeVisible()
    first.end()
    const second = await server.reply(1)
    expect(second.model).toBe('garden-7b')
    expect(second.asked.at(-1)).toBe(JSON.stringify('Use the south side\n\nAdd beans\n\nAnd carrots'))
    second.say('Noted, all three.')
    second.end()
    const third = await server.reply(2)
    expect(third.model).toBe('orchard-9b')
    expect(third.asked.at(-1)).toBe(JSON.stringify('No cabbages'))
    third.say('None at all.')
    third.end()
    await idle(chat)
    expect(await lines(chat)).toEqual([
      'Plan the beds', 'Beds along the fence.', 'Use the south side', 'Add beans', 'And carrots', 'Noted, all three.', 'No cabbages', 'None at all.',
    ])
    expect(server.replies).toHaveLength(3)
    expect(await watched(chat)).toMatchObject({ words: [], twice: [] })

    // A person who reads further up and writes sees their message, and then the answer.
    await write(chat, 'A long list please')
    const long = await server.reply(3)
    long.say(Array.from({ length: 40 }, (_, i) => `- Row ${i + 1}`).join('\n'))
    long.end()
    await idle(chat)
    await atEnd(chat)
    await chat.locator('.transcript').hover()
    await chat.mouse.wheel(0, -600)
    await expect(chat.getByRole('button', { name: 'Scroll to bottom' })).toBeVisible()
    await write(chat, 'Thanks, one more')
    await atEnd(chat)
    const last = await server.reply(4)
    last.say('Go on.\n\nI am here.')
    last.end()
    await idle(chat)
    await atEnd(chat)
  } finally {
    await server.close()
  }
})

test('what a Bot takes up while a command runs keeps its place when the chat opens again', async ({ hq }) => {
  const server = await modelServer()
  try {
    const chat = await newBot(hq, server.address)
    await write(chat, 'Count the pots')
    const first = await server.reply(0)
    first.say('Counting them now.')
    first.run('sleep 2; echo 12 pots')
    await chat.getByRole('button', { name: 'Allow once' }).click()
    await write(chat, 'And the trays', 'And the bags')
    const second = await server.reply(1)
    expect(second.asked.at(-1)).toBe(JSON.stringify('And the trays\n\nAnd the bags'))
    second.say('Twelve pots,')
    await write(chat, 'Quickly please')
    const order = ['Count the pots', 'Counting them now.', 'And the trays', 'And the bags', 'Twelve pots,', 'Quickly please']
    await expect.poll(() => lines(chat)).toEqual(order)
    await chat.reload()
    await expect.poll(() => lines(chat)).toEqual(order)
    second.say(' six trays.')
    second.end()
    const third = await server.reply(2)
    third.say('Three bags.')
    third.end()
    await idle(chat)
    expect(await lines(chat)).toEqual([...order.slice(0, 4), 'Twelve pots, six trays.', 'Quickly please', 'Three bags.'])
    expect(server.replies).toHaveLength(3)
  } finally {
    await server.close()
  }
})

test('Stop and a restart of HQ lose no message', async ({ hq }) => {
  const server = await modelServer()
  try {
    const chat = await newBot(hq, server.address)
    await write(chat, 'Tell me about beans')
    ;(await server.reply(0)).say('Beans like sun')
    await expect(chat.getByText('Beans like sun')).toBeVisible()
    await chat.getByRole('button', { name: 'Stop reply' }).click()
    await write(chat, 'Sorry, I meant peas')
    ;(await server.reply(1)).say('Peas like shade')
    await expect(chat.getByText('Peas like shade')).toBeVisible()
    await write(chat, 'And carrots')
    await chat.getByRole('button', { name: 'Stop reply' }).click()
    const third = await server.reply(2)
    expect(third.asked.at(-1)).toContain('And carrots')
    third.say('Carrots like sand')
    await expect(chat.getByText('Carrots like sand')).toBeVisible()
    await write(chat, 'And leeks', 'And kale')
    await expect(chat.locator('.transcript .message.user')).toHaveCount(5)

    const { app } = await hq.relaunch()
    await allowQuit(app)
    // Both waiting messages are answered without another press, in one reply.
    const fourth = await server.reply(3)
    expect(fourth.asked.at(-1)).toBe(JSON.stringify('And leeks\n\nAnd kale'))
    fourth.say('Leeks and kale like rain.')
    fourth.end()
    await expect
      .poll(async () => (await Promise.all(app.windows().map((page) => lines(page).catch(() => [])))).flat())
      .toEqual([
        'Tell me about beans', 'Beans like sun', 'Sorry, I meant peas', 'Peas like shade', 'And carrots', 'Carrots like sand',
        'HQ closed before this reply finished.', 'And leeks', 'And kale', 'Leeks and kale like rain.',
      ])
    expect(server.replies).toHaveLength(4)
  } finally {
    await server.close()
  }
})

test('a failed reply can still be tried again after the chat opens again', async ({ hq }) => {
  const server = await modelServer()
  try {
    const chat = await newBot(hq, server.address)
    server.state.down = true
    await write(chat, 'Plan the beds')
    const again = chat.locator('.transcript').getByRole('button', { name: 'Review request' })
    await expect(again).toBeVisible()
    await chat.reload()
    await expect(again).toBeVisible()
    server.state.down = false
    // It puts the words back in the box, and nothing is sent until the person does.
    await again.click()
    await expect(chat.locator('#composer')).toHaveValue('Plan the beds')
    await chat.locator('#composer').press('Enter')
    const reply = await server.reply(0)
    reply.say('Beds along the fence.')
    reply.end()
    await expect(chat.getByText('Beds along the fence.')).toBeVisible()
  } finally {
    await server.close()
  }
})

test.describe('beside another gateway', () => {
  test.use({ gatewayOffline: false })

  test('a linked chat and HQ’s own window show the same messages, and either may close', async ({ hq }) => {
    const { app, page } = hq
    const server = await modelServer()
    try {
      await allowQuit(app)
      const opening = app.waitForEvent('window')
      await page.evaluate(async (address) => {
        const { provider } = await window.hq.call('hqHost', { action: 'connect', provider: 'custom', address, name: 'Garden server' })
        await window.hq.call('hqHost', { action: 'start', bot: { name: 'Otto', model: { provider: provider!, model: 'garden-7b' } } })
      }, server.address)
      let own = await opening
      await expect(own.locator('#composer')).toBeVisible()

      await page.getByRole('button', { name: 'Create chat or group', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Add Bots from gateways' }).click()
      const picker = page.getByRole('dialog', { name: 'Add Bots from gateways' })
      await picker.getByRole('searchbox').fill('Otto')
      await picker.getByRole('switch', { name: /^Otto/ }).click()
      await page.getByRole('button', { name: 'Done', exact: true }).click()
      const row = page.getByRole('region', { name: 'Linked Bots' }).getByRole('button', { name: /Otto/ }).first()
      await expect(page.getByText(/custom-[0-9a-f]{4}/)).toHaveCount(0)
      await row.click()
      const box = page.getByRole('textbox', { name: 'Message Otto' })
      await expect(box).toBeEnabled()
      const say = async (words: string) => {
        await box.fill(words)
        await box.press('Enter')
        await expect(box).toHaveValue('')
      }
      const here = page.locator('.transcript[aria-label="Conversation with Otto"] .message')
      const linked = async () => (await here.allInnerTexts()).map((text) => text.replace(/^\d.*[AP]M\s+/, '').trim())

      // Each shows what the other one sends, while the Bot works too.
      await say('Plan the beds')
      const first = await server.reply(0)
      first.say('Beds along the fence.')
      await expect.poll(() => lines(own)).toEqual(['Plan the beds', 'Beds along the fence.'])
      await write(own, 'Use the south side')
      await expect.poll(linked).toEqual(['Plan the beds', 'Beds along the fence.', 'Use the south side'])
      await say('Add beans')
      await expect.poll(() => lines(own)).toEqual(['Plan the beds', 'Beds along the fence.', 'Use the south side', 'Add beans'])

      // HQ's window goes away in the middle of it.
      await own.close()
      first.end()
      const second = await server.reply(1)
      expect(second.asked.at(-1)).toBe(JSON.stringify('Use the south side\n\nAdd beans'))
      second.say('South side, with beans.')
      const all = ['Plan the beds', 'Beds along the fence.', 'Use the south side', 'Add beans', 'South side, with beans.']
      await expect.poll(linked).toEqual(all)
      await say('And peas')
      second.end()
      const third = await server.reply(2)
      third.say('Peas too.')
      third.end()
      await expect.poll(linked).toEqual([...all, 'And peas', 'Peas too.'])

      // It comes back, and is reloaded.
      const again = app.waitForEvent('window')
      await page.evaluate(() => window.hq.call('hqHost', { action: 'start' }))
      own = await again
      await expect.poll(() => lines(own)).toEqual([...all, 'And peas', 'Peas too.'])
      await own.reload()
      await expect(own.locator('#composer')).toBeVisible()
      await say('Thanks')
      const fourth = await server.reply(3)
      fourth.say('Any time.')
      fourth.end()
      await expect.poll(linked).toEqual([...all, 'And peas', 'Peas too.', 'Thanks', 'Any time.'])
      await expect.poll(() => lines(own)).toEqual([...all, 'And peas', 'Peas too.', 'Thanks', 'Any time.'])
      expect(server.replies).toHaveLength(4)
      await expect(page.getByText('Not sent')).toHaveCount(0)

      // One that can't be sent stays where it was written, and the next one goes out.
      const stuck = page.locator('.transcript[aria-label="Conversation with Otto"]').getByText('Not sent')
      await say('Too long. ' + 'x'.repeat(200_000))
      await expect(stuck).toBeVisible()
      await say('Short then')
      const fifth = await server.reply(4)
      expect(fifth.asked.at(-1)).toBe(JSON.stringify('Short then'))
      fifth.say('Good.')
      fifth.end()
      await expect.poll(async () => (await linked()).map((text) => text.slice(0, 9))).toEqual([
        ...all, 'And peas', 'Peas too.', 'Thanks', 'Any time.', 'Too long. ', 'Short then', 'Good.',
      ].map((text) => text.slice(0, 9)))
      await expect(stuck).toBeVisible()
      await page.screenshot({ path: test.info().outputPath('linked.png') })
      await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
      await expect(stuck).toHaveCount(0)
    } finally {
      await server.close()
    }
  })
})
