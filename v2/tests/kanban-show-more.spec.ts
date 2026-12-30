import type { TaskInfo } from '../src/shared/agent'
import { expect, jasper, test } from './support/fixture'

test('Done starts with the latest cards, shows more on request and keeps its place', async ({ hq: { app, page } }, info) => {
  await jasper(page)
  const win = await app.browserWindow(page)
  await win.evaluate(({ webContents }) => {
    // Hermes sends equal priorities oldest first.
    const cards = (status: string, count: number): TaskInfo[] => Array.from({ length: count }, (_, i) => ({
      id: status + (i + 1), title: 'Shelf ' + (i + 1), status, priority: 1,
      createdAt: 1796115600 + i, ...(status !== 'ready' && { completedAt: 1796119200 + i * 60 }),
    }))
    const active = [...cards('ready', 18), ...cards('done', 40)]
    const archived = cards('archived', 16)
    webContents.ipc.handle('hq:call', (_event: unknown, method: string, q: Record<string, unknown>) => {
      if (method === 'agentBoard') return {
        board: 'default', instance: 'one', revision: 'r', boards: [{ slug: 'default', name: 'Studio' }],
        tasks: q.archived ? archived : active, writable: true, more: false, fallback: 'jasper',
      }
      if (method === 'agentTask') return {
        skills: [], parents: [], children: [], events: [], files: [], comments: [], runs: [], log: '', revision: 'r',
        writable: true, editable: true, goalMode: false, fallback: 'jasper', body: '',
        ...[...active, ...archived].find(c => c.id === q.id)!,
      }
    })
  })
  await win.dispose()
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Kanban', exact: true }).click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const column = (status: string) => page.locator(`.kanban-column[data-status="${status}"]`)
  const cards = (status: string) => column(status).locator('.kanban-card')

  await expect(cards('ready')).toHaveCount(18)
  await expect(cards('done')).toHaveCount(15)
  await expect(column('done').locator('h3')).toContainText('40')
  await expect(cards('done').first()).toContainText('Shelf 40')
  await button('Show more (25)').scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('done.png') })
  await button('Show more (25)').click()
  await expect(cards('done')).toHaveCount(35)
  await expect(button('Show more (5)')).toBeVisible()

  // Coming back from an older card finds it still on the board.
  await page.locator('#kanban-task-done10').click()
  await button('Board').click()
  await expect(cards('done')).toHaveCount(35)
  await expect(page.locator('#kanban-task-done10')).toBeFocused()

  // Search reaches cards that are not shown yet.
  await page.getByLabel('Search this board').fill('done2')
  await expect(page.locator('#kanban-task-done2')).toBeVisible()
  await page.getByLabel('Search this board').fill('')

  await button('Show archived tasks').click()
  await expect(cards('archived')).toHaveCount(15)
  await button('Show more (1)').click()
  await expect(cards('archived')).toHaveCount(16)
  await button('Show active tasks').click()
  await expect(cards('done')).toHaveCount(15)
})
