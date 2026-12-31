import { git } from './support/platform'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { expect, jasper, test } from './support/fixture'
test.use({ withAgent: true })
test('Browse a local folder, inspect a staged change and return to the original draft', async ({
  hq: { app, dir, page, resize, server },
}, info) => {
  await jasper(page)
  await resize(520, 500)
  const project = join(dir, 'Studio')
  const sub = join(project, 'Review')
  await mkdir(sub, { recursive: true })
  await writeFile(join(sub, 'agenda.md'), 'Fictional agenda\n')
  execFileSync(git, ['init', '-q'], { cwd: project })
  execFileSync(git, ['add', '.'], { cwd: project })
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ filePaths: [folder], canceled: false })
  }, project)
  const draft = page.locator('#composer')
  await draft.fill('Keep my draft')
  await page.locator('.place-bar').getByRole('button', { name: 'Files' }).click()
  const files = page.locator('.workspace-files')
  await files.getByRole('button', { name: 'Browse folder' }).click()
  await files.getByRole('button', { name: 'Review' }).click()
  await files.getByRole('button', { name: 'agenda.md' }).click()
  await expect(page.locator('.file-dialog')).toContainText('Fictional agenda')
  await page.keyboard.press('Escape')
  await files.getByLabel('Folder view').selectOption('changes')
  await files.getByRole('button', { name: /agenda.md.*Added/ }).click()
  await expect(files.locator('.folder-diff')).toContainText('+Fictional agenda')
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.screenshot({ path: info.outputPath('folder-diff.png') })
  await files.getByRole('button', { name: 'Back to changes' }).click()
  await files.getByRole('button', { name: 'Chat files' }).click()
  await page.locator('.place-bar').getByRole('button', { name: 'Chat' }).click()
  await expect(draft).toHaveValue('Keep my draft')
  expect(server.calls.some((c) => c.method === 'file.attach' || c.method === 'prompt.submit')).toBe(false)
})

test('Delimited data supports filtering, sorting, hiding and a draft question', async ({
  hq: { dir, page, server, resize },
}, info) => {
  const path = join(dir, 'studio.csv')
  await writeFile(path, 'Material,Units\nWalnut,3\nOak,10\nAsh,4\n')
  server.threads.get('jasper-main')![0].text = '[Data](' + path + ')'
  server.threads.get('jasper-main')![0].content = '[Data](' + path + ')'
  server.threads.get('jasper-main')![2].text = '[Data](' + path + ')'
  server.threads.get('jasper-main')![2].content = '[Data](' + path + ')'
  await jasper(page)
  await resize(520, 500)
  await page.locator('#composer').fill('Here are the latest figures.')
  await page.locator('.place-bar').getByRole('button', { name: 'Files' }).click()
  const files = page.locator('.workspace-files')
  const dialog = page.locator('.file-dialog')
  const file = files.getByRole('button', { name: /studio.csv/ })
  await expect(file).toContainText('2 mentions')
  await file.click()
  await dialog.getByRole('button', { name: 'Units', exact: true }).click()
  await expect(dialog.locator('tbody tr').last()).toContainText('Oak')
  await dialog.getByLabel('Filter rows').fill('ash')
  await expect(dialog.locator('tbody tr')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('table.png') })
  await dialog.getByText('Hide from Files').click()
  await expect(file).toHaveCount(0)
  await files.getByText('Hidden files (1)').click()
  await file.click()
  await dialog.getByText('Restore in Files').click()
  await files.getByText('Show visible files').click()
  await file.click()
  const ask = dialog.getByRole('button', { name: 'Ask Jasper', exact: true })
  const question = dialog.getByLabel('Ask about this file')
  await expect(question).toHaveCount(0)
  await ask.click()
  await expect(question).toBeFocused()
  await question.fill('Which material has the most units?')
  await question.press('Escape')
  await expect(ask).toBeFocused()
  await expect(question).toHaveCount(0)
  await ask.press('Enter')
  await expect(question).toHaveValue('Which material has the most units?')
  await dialog.getByRole('button', { name: 'Hide field' }).click()
  await expect(question).toHaveCount(0)
  await ask.click()
  await expect(question).toBeFocused()
  await dialog.getByRole('button', { name: 'Add to draft' }).click()
  await expect(page.locator('#composer')).toHaveValue(
    /Here are the latest figures.*Which material.*studio.csv/s,
  )
  expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
})
