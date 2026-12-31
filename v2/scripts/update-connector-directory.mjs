// Rebuilds the offline list of connectors people can search in Connect Apps, from the public MCP registry.
//   node scripts/update-connector-directory.mjs [saved-registry.jsonl] [logo-answers.jsonl]
// Finding the logos takes about half an hour. The second file keeps the answers, so a stopped run carries on.
// Only connectors that are hosted online, run from the publisher's own web address and need no typed key are kept.
// Nobody at HQ reviews these. The apps HQ picked are in src/shared/pickedConnectors.json.
import { readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { findLogos, site } from './connector-logos.mjs'

const read = async (name) => JSON.parse(await readFile(new URL('../src/shared/' + name, import.meta.url), 'utf8'))
const picked = await read('pickedConnectors.json')
const blocked = new Set((await read('blockedConnectors.json')).hosts)
const perSite = 5

async function* registry() {
  if (process.argv[2]) {
    for (const line of (await readFile(process.argv[2], 'utf8')).split('\n')) if (line) yield JSON.parse(line)
    return
  }
  let cursor = ''
  do {
    const url = new URL('https://registry.modelcontextprotocol.io/v0.1/servers?limit=100&version=latest')
    if (cursor) url.searchParams.set('cursor', cursor)
    let page
    for (let tries = 0; !page; tries++) {
      const response = await fetch(url).catch(() => undefined)
      if (response?.ok) page = await response.json()
      else if (tries === 4) throw Error('The registry stopped answering.')
      else await new Promise((done) => setTimeout(done, 2000 * 2 ** tries))
    }
    yield* page.servers
    cursor = page.metadata?.nextCursor
  } while (cursor)
}

const plain = (text) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')
// The app and its public source carry this list, so nobody's email address or phone number goes in it:
// the text stops at the phrase before one.
const contact = /[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}|\+\d{1,3}([ .-]?\d{2,4}){2,4}|\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/i
const clean = (text, limit) => {
  const raw = String(text ?? '')
  const at = raw.search(contact)
  const line = (at < 0 ? raw : raw.slice(0, at).replace(/[,.;][^,.;]*$/, '')).replace(/[\p{C}\s]+/gu, ' ').trim()
  return line.length > limit ? line.slice(0, limit - 1).trimEnd() + '…' : line
}
// Names people trust. An entry that uses one from somewhere else is left out.
const trusted = [
  ...picked.apps.map((app) => [plain(app.name), site(new URL(app.url).hostname)]),
  ...Object.entries(picked.reserved),
].map(([name, home]) => [name, [home].flat()])
const adult = /\b(porn|xxx|escorts?|hentai|nsfw|onlyfans|camgirls?|casino|sportsbook)\b/i

const latest = new Map()
for await (const row of registry()) latest.set(row.server.name, row)
const sites = new Map()
const dropped = { offline: 0, key: 0, address: 0, lookalike: 0, blocked: 0, extra: 0 }
for (const { server, _meta } of latest.values()) {
  const about = _meta['io.modelcontextprotocol.registry/official']
  if (about.status !== 'active') continue
  const remotes = (server.remotes ?? []).filter((r) => r.url?.startsWith('https://') && !/[{?#@]/.test(r.url))
  const remote = remotes.find((r) => r.type === 'streamable-http') ?? remotes[0]
  if (!remote) { dropped.offline++; continue }
  if (remote.headers?.some((h) => h.isRequired)) { dropped.key++; continue }
  const host = new URL(remote.url).hostname
  const space = server.name.split('/')[0]
  const owner = space.split('.').reverse().join('.')
  if (space.startsWith('io.github') || !(host === owner || host.endsWith('.' + owner) || owner.endsWith('.' + host))) {
    dropped.address++
    continue
  }
  const home = site(host)
  const name = clean(server.title || server.name.split('/')[1].replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), 60)
  const description = clean(server.description, 160)
  if (blocked.has(home) || blocked.has(host) || adult.test(name + ' ' + description)) { dropped.blocked++; continue }
  const words = plain(name)
  if (trusted.some(([brand, homes]) => !homes.includes(home) && words.startsWith(brand))) { dropped.lookalike++; continue }
  const row = { id: server.name, name, description, url: remote.url, sse: remote.type === 'sse', at: about.updatedAt,
    icons: server.icons, websiteUrl: server.websiteUrl }
  sites.set(home, [...(sites.get(home) ?? []), row])
}
const taken = new Set(picked.apps.map((app) => new URL(app.url).hostname))
const rows = []
for (const list of sites.values()) {
  const own = list.filter((row) => !taken.has(new URL(row.url).hostname)).sort((a, b) => (a.at < b.at ? 1 : -1))
  dropped.extra += Math.max(0, own.length - perSite)
  rows.push(...own.slice(0, perSite))
}
rows.sort((a, b) => (a.id < b.id ? -1 : 1))
const logos = await findLogos(rows, { cache: process.argv[3], famous: trusted.flatMap(([, homes]) => homes) })
const out = {
  made: new Date().toISOString().slice(0, 10),
  // One line per connector: name, description, address, 1 when it uses the older SSE transport, logo address.
  apps: rows.map((r) => {
    const logo = logos.get(new URL(r.url).hostname)
    return [r.name, r.description, r.url, ...(r.sse || logo ? [r.sse ? 1 : 0] : []), ...(logo ? [logo] : [])]
  }),
}
const packed = gzipSync(JSON.stringify(out), { level: 9 })
await writeFile(new URL('../src/shared/connectorDirectory.json.gz', import.meta.url), packed)
console.log(rows.length + ' connectors from ' + sites.size + ' sites, ' + Math.round(packed.length / 1024) + ' KB', dropped)
