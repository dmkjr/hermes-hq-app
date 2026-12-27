import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import type { BoardCreate } from '../src/shared/agent'
import type { Ops } from '../src/shared/types'
import { expect, jasper, test } from './support/fixture'

test('Build options add a project, a time limit and a linked review without changing an ordinary card', async ({ hq: { app, page, resize } }) => {
  await jasper(page)
  const win = await app.browserWindow(page)
  const control = await win.evaluateHandle(({ webContents }) => {
    const state = { created: [] as BoardCreate[], choices: 0 }
    webContents.ipc.handle('hq:call', (_event: unknown, method: string, q: Ops['agentBoard'][0]) => {
      if (method !== 'agentBoard') return
      if (q.choices) state.choices++
      if (q.create) state.created.push(q.create)
      return { board: 'print', instance: 'one', revision: 'one', boards: [{ slug: 'print', name: 'Print' }], tasks: [],
        writable: true, more: false, saved: q.create ? { id: 'fold', status: 'ready', replayed: false } : null,
        ...(q.choices && { projects: [{ id: 'p1', name: 'Print shop' }], contracts: true }) }
    })
    return state
  })
  await win.dispose()
  await resize(1440, 900)
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'More', exact: true }).press('Enter')
  await page.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Kanban', exact: true }).press('Enter')
  const add = page.getByRole('button', { name: 'New task', exact: true })
  const title = page.getByRole('textbox', { name: 'Task title' })
  const save = page.getByRole('button', { name: 'Save task' })
  await add.press('Enter')
  await title.fill('Order paper')
  await save.press('Enter')
  await expect(title).toBeHidden()
  expect(await control.evaluate((s) => [s.choices, Object.keys(s.created[0]).sort()])).toEqual([0, ['body', 'id', 'instance', 'title']])

  await add.press('Enter')
  await title.fill('Fold guide')
  await page.getByText('Build options', { exact: true }).click()
  const build = page.locator('.kanban-build')
  await build.getByRole('combobox', { name: 'Project' }).selectOption('p1')
  await build.getByRole('combobox', { name: 'Review by' }).selectOption({ index: 1 })
  await expect(build).toContainText('Adds a review card that starts when this card is done.')
  await build.getByLabel('Time limit in hours').fill('80')
  await expect(build.getByRole('alert')).toHaveText('Choose a time limit from 1 to 72 hours.')
  await expect(save).toBeDisabled()
  await build.getByLabel('Time limit in hours').fill('2')
  await build.getByLabel('Pull request repository').fill('print')
  await expect(build.getByRole('alert')).toHaveText('Write the repository as owner/name.')
  await build.getByLabel('Pull request repository').fill('sample/print')
  await expect(build).toContainText('finishes only when its pull request passes')

  const shots = process.env.HQ_BUILD_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  for (const [width, height] of [[1440, 900], [520, 500]]) {
    await resize(width, height)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await expect.poll(() => page.locator('.work-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      const { violations } = await new AxeBuilder({ page }).include('.kanban-build')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).setLegacyMode().analyze()
      expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
      if (shots) {
        await build.scrollIntoViewIfNeeded()
        await page.screenshot({ path: join(shots, `build-${width}-${colorScheme}.png`) })
      }
    }
  }
  await resize(1440, 900)
  await save.press('Enter')
  await expect(title).toBeHidden()
  expect(await control.evaluate((s) => [s.choices, s.created[1]])).toEqual([1, expect.objectContaining(
    { title: 'Fold guide', project: 'p1', hours: 2, repository: 'sample/print', reviewer: expect.any(String) })])
})
