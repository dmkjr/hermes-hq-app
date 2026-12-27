import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import type { TaskInfo } from '../src/shared/agent'
import type { Ops } from '../src/shared/types'
import { expect, jasper, test } from './support/fixture'

type Method = 'agentTask' | 'agentBoard'
type Request = { [M in Method]: [method: M, query: Ops[M][0]] }[Method]

test('Factory shows the same cards by stage, says who needs you and changes nothing by itself', async ({
  hq: { app, page, resize },
}) => {
  await jasper(page)
  const draft = page.locator('#composer')
  await draft.fill('Keep the paper samples together')
  const win = await app.browserWindow(page)
  const control = await win.evaluateHandle(({ webContents }) => {
    const at = Date.now() / 1000
    const card = (id: string, title: string, status: string, more: Partial<TaskInfo> = {}): TaskInfo => ({
      id, title, status, body: '', result: '', priority: 0, assignee: 'otto', ...more,
    })
    const tasks = [
      card('idea', 'Collect cover ideas', 'triage'),
      card('fold', 'Fold the sample', 'blocked', { blockKind: 'dependency' }),
      card('press', 'Set up the press sheet', 'running', { startedAt: at - 3700, heartbeatAt: at - 1300 }),
      card('ink', 'Order the ink', 'ready', { limited: true }),
      card('proof', 'Check the proof', 'review', {
        failures: 2, pull: { url: 'https://github.com/sample/print/pull/42', number: 42 },
      }),
      card('paper', 'Choose the paper weight', 'blocked', { blockKind: 'needs_input', assignee: 'atlas' }),
      card('cover', 'Finish the cover', 'done', {
        createdAt: at - 10_800, completedAt: at - 3600, pull: { url: 'https://github.com/sample/print/pull/41', number: 41 },
      }),
      card('old', 'Last month’s cover', 'done', { createdAt: at - 40 * 86_400, completedAt: at - 30 * 86_400 }),
    ]
    const state = { tasks, writes: 0, opened: [] as string[], notify: () => webContents.send('hq:event', { kind: 'boardChanged', board: 'print' }) }
    webContents.ipc.handle('hq:call', (_event: unknown, ...[method, q]: Request) => {
      if (method === 'agentBoard') {
        if (q.create || q.manage || q.newBoard) state.writes++
        return { board: 'print', instance: 'one', revision: 'one', boards: [{ slug: 'print', name: 'Print' }],
          tasks: state.tasks, writable: true, more: false, fallback: 'otto' }
      }
      if (method === 'agentTask') {
        if (q.change) state.writes++
        state.opened.push(q.id)
        return { ...state.tasks.find((t) => t.id === q.id)!, writable: true, skills: [], parents: [], children: [],
          events: [], files: [], comments: [], runs: [], log: '', body: 'Inspect the margins.' }
      }
    })
    return state
  })
  await win.dispose()
  await resize(1440, 900)
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'More', exact: true }).press('Enter')
  await page.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Kanban', exact: true }).press('Enter')
  const layout = page.getByRole('group', { name: 'Kanban layout' })
  const pick = (name: string) => layout.getByRole('button', { name, exact: true })
  await expect(pick('Board')).toHaveAttribute('aria-pressed', 'true')
  await pick('Factory').press('Enter')
  await expect(pick('Factory')).toHaveAttribute('aria-pressed', 'true')
  await expect(pick('Factory')).toBeFocused()

  const view = page.getByRole('region', { name: 'Factory', exact: true })
  const stage = (id: string) => view.locator(`[data-stage=${id}]`)
  await expect(view.locator('.kanban-needs')).toContainText('Choose the paper weight')
  await expect(view.locator('.kanban-needs')).toContainText('Needs your input')
  await expect(view.locator('.kanban-needs .kanban-card')).toHaveCount(1)
  await expect(stage('find').locator('.kanban-card')).toHaveText([/Collect cover ideas/, /Fold the sample.*Waiting on another task/])
  await expect(stage('build')).toContainText('Running 1 hr')
  await expect(stage('build')).toContainText('No activity for 21 min')
  await expect(stage('build')).toContainText('Model credits or limit reached')
  await expect(stage('check')).toContainText('Last 2 runs failed')
  await expect(stage('check')).toContainText('Pull request #42')
  await expect(stage('check')).not.toContainText('Checks passed')
  await expect(stage('ship')).toContainText('Pull request #41 · Checks passed')
  await expect(stage('ship')).toContainText('1 finished earlier')
  await expect(view.locator('.kanban-pace dd')).toHaveText(['1', '1', '0', '2 hr'])

  const shots = process.env.HQ_FACTORY_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  for (const [width, height] of [[1440, 900], [520, 500]]) {
    await resize(width, height)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await expect.poll(() => page.locator('.work-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      const { violations } = await new AxeBuilder({ page }).include('.kanban-factory')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).setLegacyMode().analyze()
      expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
      if (shots) await page.screenshot({ path: join(shots, `factory-${width}-${colorScheme}.png`) })
    }
  }
  await resize(1440, 900)

  // A person’s filter narrows every stage. Live updates keep the chosen layout.
  const who = page.getByRole('combobox', { name: 'Filter by assignee' })
  await who.selectOption('atlas')
  await expect(view.locator('.kanban-card')).toHaveCount(1)
  await who.selectOption('')
  await control.evaluate((s) => {
    s.tasks = s.tasks.filter((t) => t.id !== 'ink').map((t) => (t.id === 'press' ? { ...t, status: 'review' } : t))
    s.notify()
  })
  await expect(stage('check').locator('.kanban-card')).toHaveCount(2)
  await expect(stage('build')).toContainText('No one is building')

  await stage('check').getByRole('button', { name: /Check the proof/ }).press('Enter')
  await expect(page.getByRole('region', { name: 'Task details' })).toContainText('Inspect the margins.')
  await page.locator('.kanban-details [data-page-back]').press('Enter')
  await expect(pick('Factory')).toHaveAttribute('aria-pressed', 'true')
  expect(await control.evaluate((s) => [s.writes, s.opened])).toEqual([0, ['proof']])
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Chat', exact: true }).click()
  await expect(draft).toHaveValue('Keep the paper samples together')
})
