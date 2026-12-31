import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { AppLogos } from '../electron/appLogos'
import { ConnectorDirectory } from '../electron/connectorDirectory'
import { indexConnector, searchConnectors, searchWords, serverName } from '../src/shared/connectorSearch'
// @ts-expect-error Build scripts are plain JavaScript.
import { pageIcons, site } from '../scripts/connector-logos.mjs'
import picked from '../src/shared/pickedConnectors.json'

const rows = [
  ['Hotel Prices', 'Compare hotels and find a cheap room', 'https://hotels.example.com/mcp', 0, 'https://hotels.example.com/icon.png'],
  ['Room Finder', 'Cheap rooms near you', 'https://rooms.example.com/mcp'],
  ['Notes', 'Keep notes', 'https://notes.example.com/mcp'],
] as [string, string, string, number?, string?][]
const indexed = rows.map(([name, description, url]) => indexConnector({ name, description, url }))
const file = join(mkdtempSync(join(tmpdir(), 'hq-connectors-')), 'list.json.gz')
writeFileSync(file, gzipSync(JSON.stringify({ made: '2026-12-31', apps: rows })))

function hermes(test: (url: string) => object = () => ({ ok: true, tools: [] })) {
  const servers = new Map<string, Record<string, unknown>>()
  const calls: string[] = []
  const directory = new ConnectorDirectory(async (_profile, method, q) => {
    const name = String(q.name)
    calls.push(method.slice(12) + (name === 'undefined' ? '' : ' ' + name))
    if (method === 'mcp.servers.list')
      return { servers: [...servers].map(([name, config]) => ({ name, source: 'config', ...config })) }
    if (method === 'mcp.servers.add') {
      servers.set(name, q.config as Record<string, unknown>)
      return { ok: true, name }
    }
    if (method === 'mcp.servers.remove') return { ok: servers.delete(name), removed: true }
    if (method === 'mcp.servers.test') return test(String(servers.get(name)?.url))
    throw Error(method)
  }, file)
  return { directory, servers, calls }
}

test('a task finds connectors, with the best match first', () => {
  assert.deepEqual(searchWords('find me cheap hotels'), ['hotel'])
  const found = searchConnectors(indexed, 'find me a hotel room', 10)
  assert.deepEqual(found.rows.map((row) => row.name), ['Hotel Prices', 'Room Finder'])
  assert.equal(searchConnectors(indexed, 'zzz', 10).total, 0)
  assert.equal(searchConnectors(indexed, '  ', 10).total, 0)
  assert.equal(searchConnectors(indexed, 'price', 1).rows.length, 1)
})
test('a connector never takes the name of a known app or an existing server', () => {
  const known = (id: string) => id === 'gmail'
  assert.equal(serverName('Hotel Prices', 'https://x.example.com/mcp', [], known), 'hotel_prices')
  assert.equal(serverName('Hotel Prices', 'https://x.example.com/mcp', ['Hotel_Prices'], known), 'hotel_prices_2')
  assert.equal(serverName('Gmail', 'https://mcp.mail.example.com/mcp', [], known), 'mail_example_com')
  assert.equal(serverName('酒店', 'https://hotels.example.com/mcp', [], known), 'hotels_example_com')
})
test('an open connector is added at once, and one that asks for a sign-in is added for it', async () => {
  const open = hermes()
  assert.deepEqual(await open.directory.run({ action: 'add', profile: 'otto', url: rows[0][2] }), { server: 'hotel_prices', signIn: false })
  assert.deepEqual(open.servers.get('hotel_prices'), { url: rows[0][2] })
  const { installed } = await open.directory.run({ action: 'installed', profile: 'otto' })
  assert.deepEqual(installed, [{ server: 'hotel_prices', name: 'Hotel Prices', description: rows[0][1], host: 'hotels.example.com', url: rows[0][2], picked: false }])
  await assert.rejects(open.directory.run({ action: 'add', profile: 'otto', url: rows[0][2] }), /already has/)

  const closed = hermes(() => ({ ok: false, error: 'authentication required (HTTP 401 from POST)' }))
  assert.deepEqual(await closed.directory.run({ action: 'add', profile: 'otto', url: rows[0][2] }), { server: 'hotel_prices', signIn: true })
  assert.deepEqual(closed.servers.get('hotel_prices'), { url: rows[0][2], auth: 'oauth' })
})
test('a connector that does not answer, or is not on the list, leaves nothing behind', async () => {
  const dead = hermes(() => ({ ok: false, error: 'connection refused' }))
  await assert.rejects(dead.directory.run({ action: 'add', profile: 'otto', url: rows[1][2] }), /isn’t answering/)
  assert.equal(dead.servers.size, 0)
  await assert.rejects(dead.directory.run({ action: 'add', profile: 'otto', url: 'https://elsewhere.example.com/mcp' }), /no longer on the list/)
  assert.deepEqual(dead.calls.filter((call) => call.startsWith('add')), ['add room_finder'])
})
test('a picked app goes straight to its sign-in', async () => {
  const { directory, calls, servers } = hermes()
  const canva = picked.apps.find((app) => app.slug === 'canva')!
  assert.deepEqual(await directory.run({ action: 'add', profile: 'otto', url: canva.url }), { server: 'canva', signIn: true })
  assert.deepEqual(servers.get('canva'), { url: canva.url, auth: 'oauth' })
  assert.deepEqual(calls, ['list', 'add canva'])
})
test('a logo is read only from an address on the list, and only when it is a picture', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex')
  const asked: string[] = []
  let answer: Buffer | undefined = png
  const logos = new AppLogos(async (url) => { asked.push(url.href); return answer })
  const directory = new ConnectorDirectory(async () => ({}), file, logos)
  const png64 = 'data:image/png;base64,' + png.toString('base64')
  assert.deepEqual(await directory.run({ action: 'logo', url: rows[0][2] }), { logo: png64 })
  assert.deepEqual(await directory.run({ action: 'logo', url: rows[0][2] }), { logo: png64 })
  assert.deepEqual(await directory.run({ action: 'logo', url: rows[1][2] }), { logo: undefined })
  assert.deepEqual(await directory.run({ action: 'logo', url: 'https://elsewhere.example.com/icon.png' }), { logo: undefined })
  assert.deepEqual(asked, ['https://hotels.example.com/icon.png'])
  assert.equal(await logos.app('../secrets'), undefined)
  answer = Buffer.from('<html>Not here</html>')
  assert.equal(await logos.app('outlook'), undefined)
  answer = Buffer.from('<svg><pattern id="composio-fallback-grid"/></svg>')
  assert.equal(await logos.app('canva'), undefined)
  answer = Buffer.from('<svg></svg>')
  assert.match((await logos.app('figma'))!, /^data:image\/svg\+xml;base64,/)
})
test('a site’s own icons are found, the clearest first', () => {
  const html = '<link rel="icon" href="/small.png" sizes="16x16"><link rel="apple-touch-icon" href="touch.png"><link rel="mask-icon" href="/mask.svg">' +
    '<link rel="icon" type="image/svg+xml" href="/mark.svg"><link rel="icon" href="https://cdn.example.com/b.png?a=1&amp;b=2" sizes="96x96">'
  assert.deepEqual(pageIcons(html, 'https://shop.example.com/home/'), ['https://cdn.example.com/b.png?a=1&b=2', 'https://shop.example.com/home/touch.png',
    'https://shop.example.com/apple-touch-icon.png', 'https://shop.example.com/favicon.ico', 'https://shop.example.com/small.png', 'https://shop.example.com/mark.svg'])
  assert.equal(site('mcp.shop.example.co.uk'), 'example.co.uk')
})
test('the shipped list holds only safe addresses and no lookalikes of picked apps', () => {
  const { apps } = JSON.parse(gunzipSync(readFileSync('src/shared/connectorDirectory.json.gz')).toString()) as { apps: [string, string, string, number?, string?][] }
  assert.ok(apps.length > 20000)
  const logos = apps.flatMap(([, , , , icon]) => (icon ? [icon] : []))
  assert.ok(logos.length > apps.length * 0.8)
  assert.ok(logos.every((icon) => new URL(icon).protocol === 'https:' && icon.length < 300))
  assert.equal(apps.some(([name, about]) => /[\w.+-]@[\w-]+\.[a-z]{2,}|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/i.test(name + ' ' + about)), false)
  const own = new Set(picked.apps.map((app) => new URL(app.url).hostname))
  for (const [name, , url] of apps) {
    const page = new URL(url)
    assert.ok(name && page.protocol === 'https:' && !page.username && !page.search && !page.hash && !own.has(page.hostname), url)
  }
  assert.equal(apps.some(([name, , url]) => /^(gmail|paypal|github)\b/i.test(name) && !/(google|paypal|github)\.com$/.test(new URL(url).hostname)), false)
  const began = performance.now()
  const all = apps.map(([name, description, url]) => indexConnector({ name, description, url }))
  const loaded = performance.now()
  assert.ok(searchConnectors(all, 'find cheap hotels', 50).rows.length === 50)
  console.log('index ' + Math.round(loaded - began) + ' ms, search ' + Math.round(performance.now() - loaded) + ' ms')
})
