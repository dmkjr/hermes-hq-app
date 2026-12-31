import type { ElectronApplication } from '@playwright/test'
import { createServer } from 'node:http'
import { readdir } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from './support/fixture'

// HQ's own Bots work from launch, so their schedules must reach the person before the HQ window was ever opened.
// The model is a small server on this computer: nothing is billed.
test.use({ gatewayOffline: true, withAgent: true })

async function modelServer() {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', part => (body += part))
    request.on('end', () => {
      if (request.url === '/v1/models') {
        response.setHeader('content-type', 'application/json')
        return response.end(JSON.stringify({ object: 'list', data: [{ id: 'garden-7b', object: 'model' }] }))
      }
      if (request.url !== '/v1/chat/completions') {
        response.statusCode = 404
        return response.end('{}')
      }
      response.setHeader('content-type', 'text/event-stream')
      const chunk = (delta: object, finish_reason: string | null = null) =>
        response.write('data: ' + JSON.stringify({
          id: 'reply', object: 'chat.completion.chunk', model: 'garden-7b', choices: [{ index: 0, delta, finish_reason }],
        }) + '\n\n')
      // Its schedule asks for a command first. Everything else gets an answer.
      const asks = body.includes('Count the pots') && !body.includes('"role":"tool"')
      if (asks) chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function',
        function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo pots' }) } }] })
      else chunk({ role: 'assistant', content: 'Nine pots are ready.' })
      chunk({}, asks ? 'tool_calls' : 'stop')
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
type Shown = { title: string; body: string }
const recordAlerts = (app: ElectronApplication) => app.evaluate(({ Notification }) => {
  const shown: Shown[] = []
  Object.assign(globalThis, { shown })
  Notification.isSupported = () => true
  Notification.prototype.show = function () { shown.push({ title: this.title, body: this.body }) }
})
const alerts = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { shown: Shown[] }).shown)

/** Saves a daily schedule for the next launch, first due at `at`. */
function due(dir: string, id: string, at: number) {
  const db = new DatabaseSync(join(dir, 'hq-host', 'host.db'), { timeout: 5000 })
  const bot = (db.prepare('SELECT id FROM bots').get() as { id: string }).id
  db.prepare('INSERT INTO hq_jobs (id, bot, config, enabled, revision, created, updated, anchor, next) VALUES (?,?,?,1,1,?,?,?,?)')
    .run(id, bot, JSON.stringify({
      name: 'Morning count', schedule: { kind: 'every', everyMs: 86_400_000, anchorMs: at }, sessionTarget: 'isolated',
      payload: { kind: 'agentTurn', message: 'Count the pots' },
    }), at, at, at, at)
  db.close()
}

test('a schedule that asks reaches the person before the HQ window was opened, and once it is open', async ({ hq }) => {
  test.setTimeout(240_000)
  const model = await modelServer()
  try {
    const { app, page, dir } = hq
    await page.getByRole('button', { name: /^Run Bots on this/ }).click()
    const setup = page.getByRole('dialog', { name: /^Run Bots on this/ })
    // With nothing ready, setup first asks what the person has.
    const all = setup.getByRole('button', { name: 'All choices' })
    await expect(all.or(setup.getByRole('button', { name: /^Custom address/ }))).toBeVisible()
    if (await all.isVisible()) await all.click()
    await setup.getByRole('button', { name: /^Custom address/ }).click()
    const address = page.getByRole('dialog', { name: 'Custom address' })
    await address.getByLabel('Name', { exact: true }).fill('Garden server')
    await address.getByLabel('Address', { exact: true }).fill(model.address)
    await address.getByRole('button', { name: 'Save' }).click()
    await setup.getByLabel('Name', { exact: true }).fill('Otto')
    const opening = app.waitForEvent('window')
    await setup.getByRole('button', { name: 'Create Bot' }).click()
    const chat = await opening
    await expect(chat.locator('.empty-state h1')).toHaveText('Otto')

    const file = join(dir, 'gateways')
    await expect.poll(async () => (await readdir(file, { recursive: true })).some(name => name.endsWith('alert-context.bin'))).toBe(true)

    // Quit from the other window, so HQ's own does not come back by itself.
    await page.evaluate(() => window.hq.call('gatewayUse', { id: '' }))
    const first = Date.now() + 20_000
    due(dir, 'before', first)
    due(dir, 'after', first + 20_000)
    const next = await hq.relaunch()
    await recordAlerts(next.app)
    await expect.poll(() => alerts(next.app), { timeout: 40_000 }).toEqual([{ title: 'Otto', body: expect.any(String) }])
    expect(next.app.windows()).toHaveLength(1)

    // Its window never opened the schedules' chats. It lists both, and the second is told once.
    const again = next.app.waitForEvent('window')
    const [id] = await readdir(file)
    await next.page.evaluate(gateway => window.hq.call('gatewayUse', { id: gateway }), id)
    const bots = await again
    const sessions = bots.getByRole('button', { name: 'Sessions', exact: true }).first()
    await expect(sessions).toHaveAttribute('data-updates', '1')
    await expect(sessions).toHaveAttribute('data-waiting', 'true')
    await expect.poll(async () => (await alerts(next.app)).length, { timeout: 40_000 }).toBe(2)
    await expect(sessions).toHaveAttribute('data-updates', '2')
    expect(await alerts(next.app)).toHaveLength(2)
    // Both still wait, so quitting would ask first.
    await next.app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })
  } finally {
    await model.close()
  }
})
