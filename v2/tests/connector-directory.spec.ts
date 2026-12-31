import { expect, jasper, test } from './support/fixture'

test('Connect Apps finds a connector for a task, says who runs it, and adds it', async ({ hq: { app, page, server } }, info) => {
  const servers = new Map<string, Record<string, unknown>>()
  let answers = true
  const original = server.answer.bind(server)
  server.answer = (profile, method, q) => {
    if (method === 'mcp.catalog') return { servers: [] }
    if (method === 'mcp.servers.list')
      return { servers: [...servers].map(([name, config]) => ({ name, transport: 'http', source: 'config', enabled: true, env: [], args: [], ...config })) }
    if (method === 'mcp.servers.status')
      return { servers: [...servers].map(([name]) => ({ name, transport: 'http', tools: 3, connected: true, disabled: false, status: 'connected', source: 'config' })), checked_at: 0 }
    if (method === 'mcp.servers.add') {
      servers.set(String(q.name), q.config as Record<string, unknown>)
      return { ok: true, name: q.name }
    }
    if (method === 'mcp.servers.test') return answers ? { ok: true, tools: [{ name: 'search', description: 'Search' }] } : { ok: false, error: 'connection refused' }
    if (method === 'mcp.servers.remove') return { ok: servers.delete(String(q.name)), removed: true }
    if (method === 'mcp.servers.oauth.start')
      return { ok: true, session_id: 'demo', flow: 'pkce', auth_url: 'https://canva.example.com/authorize?state=demo&redirect_uri=' + encodeURIComponent(String(q.client_redirect_uri)) }
    if (method === 'mcp.servers.oauth.cancel') return { ok: true }
    return original(profile, method, q)
  }
  await app.evaluate(({ shell }) => { shell.openExternal = async () => {} })
  await jasper(page)
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('button', { name: 'Connect Apps', exact: true }).click()
  const d = page.getByRole('dialog', { name: 'Connect Apps', exact: true })
  const button = (name: string | RegExp) => d.getByRole('button', { name, exact: true })
  await expect(d.getByRole('heading', { name: 'Popular' })).toBeVisible()
  await expect(d.getByRole('heading', { name: 'Things Jasper could do' })).toBeVisible()
  await d.screenshot({ path: info.outputPath('home.png') })

  const search = d.getByRole('searchbox', { name: 'Search all apps' })
  await search.fill('find cheap hotels')
  const community = d.locator('[data-apps="community"]')
  await expect(community).toContainText('not reviewed by HQ')
  await expect(community.locator('.app-cell').first()).toBeVisible()
  await expect(d.getByRole('button', { name: 'Ask Jasper to do it' })).toBeVisible()
  await d.screenshot({ path: info.outputPath('search.png') })

  // A community connector opens its own page first. It never connects from the list.
  await expect(community.getByRole('button', { name: /^Connect/ })).toHaveCount(0)
  await community.getByRole('button', { name: /^Review/ }).first().click()
  await expect(d).toContainText('nobody at HQ has reviewed it')
  await d.screenshot({ path: info.outputPath('review.png') })
  answers = false
  await d.getByRole('button', { name: /^Connect .* · Community$/ }).click()
  await expect(d.getByRole('alert')).toContainText('isn’t answering')
  expect(servers.size).toBe(0)
  answers = true
  await d.getByRole('button', { name: /^Connect .* · Community$/ }).click()
  await expect(d.locator('.connected-text')).toContainText('Connected')
  await expect(d).toContainText('Community · ')
  expect(servers.size).toBe(1)
  await button('Back to apps').click()
  await search.fill('')
  await expect(d.locator('[data-apps="mine"] .app-cell').filter({ hasText: 'Community' })).toHaveCount(1)

  // A picked app goes straight to its sign-in, and cancelling takes it out again.
  await search.fill('Canva')
  await button('Connect Canva · Picked by HQ').click()
  await expect(d.getByRole('status')).toContainText('Finish signing in')
  expect(servers.get('canva')).toMatchObject({ auth: 'oauth' })
  await button('Cancel sign-in').click()
  await expect.poll(() => servers.has('canva')).toBe(false)
})
