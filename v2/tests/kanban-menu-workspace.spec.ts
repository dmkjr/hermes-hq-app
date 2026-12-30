import type { TaskChange, TaskDetail, TaskInfo } from '../src/shared/agent'
import { expect, jasper, test } from './support/fixture'

type Call = [method: string, query: Record<string, unknown>]
type Sent = { task: { id: string; change: TaskChange }[]; created: { parents?: string[] }[] }

test('a card’s menu opens each change for review, an active card can be deleted, and a new card waits for several', async ({
  hq: { app, page, resize },
}, info) => {
  await jasper(page)
  const win = await app.browserWindow(page)
  await win.evaluate(({ webContents }) => {
    let cards: (TaskInfo & Partial<TaskDetail>)[] = [
      {
        id: 'saw',
        title: 'Cut the boards',
        status: 'blocked',
        priority: 3,
        assignee: 'jasper',
        blockKind: 'needs_input',
        createdAt: 1796115600,
        createdBy: 'atlas',
        failures: 2,
        model: 'studio-large',
        effort: 'high',
        workspace: '/srv/work/shelf',
      },
      { id: 'sand', title: 'Sand the edges', status: 'todo', priority: 1 },
      { id: 'busy', title: 'Mix the paint', status: 'running', priority: 1, assignee: 'atlas' },
      { id: 'done', title: 'Buy screws', status: 'done', priority: 1, completedAt: 1796119200 },
    ]
    const sent: Sent = { task: [], created: [] }
    ;(globalThis as unknown as { kanbanSent: Sent }).kanbanSent = sent
    webContents.ipc.handle('hq:call', (_event: unknown, ...[method, q]: Call) => {
      if (method === 'agentBoard') {
        const create = q.create as { title: string; parents?: string[] } | undefined
        if (create) {
          sent.created.push(create)
          cards.push({ id: 'new', title: create.title, status: 'blocked', priority: 0 })
        }
        return {
          board: 'default',
          instance: 'one',
          revision: 'r' + sent.task.length,
          boards: [{ slug: 'default', name: 'Studio' }],
          tasks: cards,
          writable: true,
          more: false,
          fallback: 'jasper',
          ...(create && { saved: { id: 'new', status: 'blocked', replayed: false } }),
        }
      }
      if (method !== 'agentTask') return
      const change = q.change as TaskChange | undefined
      const card = {
        skills: [],
        parents: [],
        children: [],
        events: [],
        files: [],
        comments: [],
        runs: [],
        log: '',
        revision: 'r',
        writable: true,
        editable: true,
        goalMode: false,
        fallback: 'jasper',
        body: '',
        ...cards.find((c) => c.id === q.id)!,
      }
      if (change) {
        sent.task.push({ id: String(q.id), change })
        if (change.action === 'delete') cards = cards.filter((c) => c.id !== q.id)
        if (change.action === 'assign') card.assignee = change.assignee || null
      }
      return card
    })
  })
  await win.dispose()
  const sent = () => app.evaluate(() => (globalThis as unknown as { kanbanSent: Sent }).kanbanSent)
  await page
    .getByRole('navigation', { name: 'Workspace' })
    .getByRole('button', { name: 'Kanban', exact: true })
    .click()
  const card = (id: string) => page.locator('#kanban-task-' + id)
  const item = (name: string) => page.getByRole('menuitem', { name, exact: true })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const items = page.locator('[role="menu"] [role^="menuitem"]')

  await card('saw').click({ button: 'right' })
  await expect(items).toHaveText(['Open Task', 'Unblock', 'Move To', 'Assign To', 'Archive', 'Delete Task…'])
  await page.screenshot({ path: info.outputPath('menu.png'), scale: 'css' })
  await item('Move To').click()
  await expect(items).toHaveText(['‹ Move To', 'Triage', 'Todo', 'Ready', 'Done'])
  await page.keyboard.press('Escape')
  await card('busy').click({ button: 'right' })
  await expect(items).toHaveText(['Open Task', 'Move To', 'Assign To', 'Delete Task…'])
  await item('Move To').click()
  await expect(items).toHaveText(['‹ Move To', 'Triage', 'Todo', 'Ready', 'Blocked', 'Done'])
  await item('Todo').click()
  await expect(page.getByLabel('Move to stage')).toHaveValue('todo')
  await expect(page.getByText('This stops the running worker.')).toBeVisible()
  await page.keyboard.press('Escape')
  await button('Cancel').click()
  await button('Board').click()

  // Todo can be blocked from here, with a reason.
  await card('sand').click({ button: 'right' })
  await item('Move To').click()
  await item('Blocked').click()
  await page.getByLabel('Reason').fill('Waiting for wood')
  await button('Block task').click()
  await expect
    .poll(async () => (await sent()).task.at(-1))
    .toEqual({ id: 'sand', change: { action: 'block', revision: 'r', text: 'Waiting for wood' } })
  await button('Board').click()

  // A choice is reviewed before anything is sent.
  await card('sand').press('Shift+F10')
  await item('Assign To').click()
  await expect(page.getByRole('menuitemradio', { name: 'Jasper (default)' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  await page.getByRole('menuitemradio', { name: 'Atlas' }).click()
  await expect(page.getByLabel('Task assignee')).toHaveValue('atlas')
  expect((await sent()).task).toHaveLength(1)
  await button('Assign task').click()
  await expect
    .poll(async () => (await sent()).task.at(-1))
    .toEqual({ id: 'sand', change: { action: 'assign', revision: 'r', assignee: 'atlas' } })
  await button('Board').click()

  // Unblock is the card's own step, not a move to a stage.
  await card('saw').click({ button: 'right' })
  await item('Unblock').click()
  await expect(page.getByRole('heading', { name: 'Unblock task' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('unblock.png'), scale: 'css' })
  await button('Unblock task').click()
  await expect
    .poll(async () => (await sent()).task.at(-1))
    .toEqual({ id: 'saw', change: { action: 'unblock', revision: 'r' } })
  await button('Board').click()

  await card('saw').click()
  const facts = page.locator('section.section').filter({ hasText: 'Failed Runs in a Row' })
  await expect(facts).toContainText('Created ByAtlas')
  await expect(facts).toContainText('Failed Runs in a Row2')
  await expect(facts).toContainText('Studio Large · high')
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      document.body.dataset.copied = text
    }
  })
  await facts.getByRole('button', { name: 'Copy Workspace Path' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-copied', '/srv/work/shelf')
  await facts.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('details.png'), scale: 'css' })
  await button('Board').click()

  await card('saw').click({ button: 'right' })
  await item('Delete Task…').click()
  await expect(
    page.getByText('“Cut the boards” is deleted for every bot and device. This can’t be undone.'),
  ).toBeVisible()
  await button('Delete permanently').click()
  await expect
    .poll(async () => (await sent()).task.at(-1))
    .toEqual({ id: 'saw', change: { action: 'delete', revision: 'r', from: 'blocked' } })
  await expect(card('saw')).toHaveCount(0)

  await button('New task').click()
  await page.getByLabel('Task title').fill('Paint the shelf')
  await page.getByText('Depends on (0)').click()
  const depends = page.locator('.kanban-depends')
  await expect(depends.getByRole('checkbox')).toHaveCount(2)
  await depends.getByLabel('Sand the edges').check()
  await depends.getByLabel('Mix the paint').check()
  await expect(depends).toContainText('Depends on (2)')
  await page.screenshot({ path: info.outputPath('depends.png'), scale: 'css' })
  await button('Save task').click()
  await expect.poll(async () => (await sent()).created[0]?.parents).toEqual(['sand', 'busy'])

  await button('How Kanban Works').click()
  const help = page.getByRole('dialog', { name: 'How Kanban Works' })
  await expect(help).toContainText('that bot picks it up within a minute')
  await expect(help.locator('dt')).toHaveCount(8)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await page.screenshot({ path: info.outputPath('help-' + colorScheme + '.png'), scale: 'css' })
  }
  await resize(520, 500)
  expect(await help.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
})
