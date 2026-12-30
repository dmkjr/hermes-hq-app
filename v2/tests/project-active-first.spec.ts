import type { Page } from '@playwright/test'
import { test, expect, jasper, type Fixture } from './support/fixture'

const projects = [
  ['catalog', 'Catalog refresh'],
  ['labels', 'Label prints'],
  ['bookmarks', 'Bookmark designs'],
  ['signage', 'Studio signage'],
] as const

function seed(server: Fixture, folders = true) {
  server.projectLists.set('jasper', projects.map(([id, name], i) => ({
    id, slug: id, name, ...(folders && { primary_path: '/Studio/' + id }), created_at: 100 + i,
  })))
  for (const [id, name] of projects) {
    const sid = 'jasper-' + id
    server.threads.set(sid, [{ row_id: 1, role: 'assistant', text: 'Ready.' }])
    server.titles.set(sid, name + ' notes')
    server.projectRows.set('jasper/' + id, [{ id: sid, title: name + ' notes' }])
  }
  const answer = server.answer.bind(server)
  server.answer = (profile, method, params) => {
    const result = answer(profile, method, params) as { sessions?: { id: string }[] } | undefined
    if (method === 'session.list' && folders)
      for (const row of result?.sessions ?? []) {
        const at = projects.findIndex(([id]) => row.id === 'jasper-' + id)
        if (at >= 0) Object.assign(row, { cwd: '/Studio/' + projects[at][0], last_active_at: 1_790_000_000 - at * 86400 })
      }
    return result
  }
}

async function openProjects(page: Page) {
  await page.getByRole('button', { name: 'More', exact: true }).press('Enter')
  await page.getByRole('group', { name: 'More destinations' })
    .getByRole('button', { name: 'Sessions', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Expand Sessions' }).click()
  const main = page.getByRole('main', { name: 'Sessions' })
  await main.getByRole('button', { name: 'Projects', exact: true }).click()
  return main
}

test('Keep active projects at top lifts working projects and stays on', async ({ hq: { page, server } }) => {
  seed(server)
  server.liveSessions.add('jasper-signage')
  server.active.set('jasper-signage', 'printing')
  await jasper(page)
  const main = await openProjects(page)
  const rows = main.locator('.project-directory .row')
  await expect(rows.filter({ hasText: 'Studio signage' })).toHaveAccessibleName(/Working/)
  await expect(rows.first()).toContainText('Catalog refresh')
  await page.screenshot({ path: 'test-results/active-first-off.png' })
  await main.getByRole('button', { name: 'Keep active projects at top' }).click()
  const on = main.getByRole('button', { name: 'Active projects pinned to top' })
  await expect(on).toHaveAttribute('aria-pressed', 'true')
  await expect(rows.first()).toContainText('Studio signage')
  await page.screenshot({ path: 'test-results/active-first-on.png' })
  await on.click()
  await expect(rows.first()).toContainText('Catalog refresh')
})

test('a project shows its chats while another chat stays busy and history is slow', async ({ hq: { page, server } }) => {
  seed(server)
  await jasper(page)
  const main = await openProjects(page)
  const row = main.locator('.project-directory .row').filter({ hasText: 'Bookmark designs' })
  await expect(row).toBeVisible()
  server.answer = slow(server.answer.bind(server))
  const busy = setInterval(() => server.send('jasper', 'jasper-signage', 'sessions.changed', {}), 400)
  try {
    await row.click()
    await expect(main.locator('.project-conversation').filter({ hasText: 'Bookmark designs notes' }))
      .toBeVisible({ timeout: 25_000 })
  } finally {
    clearInterval(busy)
  }
})
test('a project whose own chats load slowly still shows them while another chat stays busy', async ({ hq: { page, server } }) => {
  seed(server, false)
  await jasper(page)
  const main = await openProjects(page)
  const row = main.locator('.project-directory .row').filter({ hasText: 'Bookmark designs' })
  await expect(row).toBeVisible()
  server.answer = slow(server.answer.bind(server), 6000)
  const busy = setInterval(() => server.send('jasper', 'jasper-signage', 'sessions.changed', {}), 400)
  try {
    await row.click()
    await expect(main.locator('.project-conversation').filter({ hasText: 'Bookmark designs notes' }))
      .toBeVisible({ timeout: 25_000 })
  } finally {
    clearInterval(busy)
  }
})
test('a new project chat is listed at once while the gateway is slow to list the project', async ({ hq: { page, server } }) => {
  seed(server)
  await jasper(page)
  const main = await openProjects(page)
  await main.locator('.project-directory .row').filter({ hasText: 'Bookmark designs' }).click()
  const chats = main.locator('.project-conversation')
  await expect(chats.filter({ hasText: 'Bookmark designs notes' })).toBeVisible()
  await expect(chats).toHaveCount(1)
  // Every list asked for from here on takes longer than this test looks.
  server.answer = slow(server.answer.bind(server), 60_000)
  await main.getByRole('button', { name: 'New chat in Bookmark designs' }).click()
  const prompt = page.locator('#composer')
  await prompt.fill('Try a linen texture')
  await prompt.press('Enter')
  await expect.poll(() => server.calls.filter((c) => c.method === 'prompt.submit').length).toBe(1)
  const back = page.getByRole('button', { name: 'Expand Sessions' })
  if (await back.isVisible()) await back.click()
  await page.screenshot({ path: 'test-results/new-project-chat.png' })
  await expect(chats).toHaveCount(2, { timeout: 5_000 })
  await expect(chats.filter({ hasText: 'Bookmark designs notes' })).toHaveCount(1)
})
function slow(answer: Fixture['answer'], ms = 2500): Fixture['answer'] {
  return ((profile: string, method: string, params: never) => {
    const result = answer(profile, method, params)
    return method === 'session.list' || method === 'projects.project_sessions' ? new Promise((done) => setTimeout(() => done(result), ms)) : result
  }) as Fixture['answer']
}

test('the next project reuses the chat lists of the one before, and Refresh reads them again', async ({ hq: { page, server } }) => {
  seed(server)
  await jasper(page)
  const main = await openProjects(page)
  const lists = () => server.calls.filter(c => c.method === 'session.list').length
  const open = async (name: string) => {
    await main.locator('.project-directory .row').filter({ hasText: name }).click()
    await expect(main.locator('.project-conversation').filter({ hasText: name + ' notes' })).toBeVisible()
  }
  await open('Catalog refresh')
  await page.waitForTimeout(1000)
  await main.getByRole('button', { name: /^(All projects|Projects|Back)/ }).first().click()
  await page.waitForTimeout(1000)
  const before = lists()
  await open('Label prints')
  await page.waitForTimeout(1000)
  expect(lists()).toBe(before)
  await main.getByRole('button', { name: 'Refresh list' }).click()
  await expect.poll(lists).toBeGreaterThan(before)
})
