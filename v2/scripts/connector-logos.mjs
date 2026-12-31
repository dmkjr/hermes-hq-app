// Finds each connector's own logo for scripts/update-connector-directory.mjs. The app shows it from that address, so
// only the address is kept. A logo comes from the connector's own site, never from a third-party icon service.
import { createHash } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

// Sites where every customer gets a name under the same address, so the parent's logo is not theirs.
const shared = new RegExp('(^|\\.)(' + ['vercel.app', 'workers.dev', 'pages.dev', 'netlify.app', 'onrender.com', 'fly.dev', 'railway.app',
  'herokuapp.com', 'run.app', 'web.app', 'github.io', 'azurewebsites.net', 'azurecontainerapps.io', 'azure-api.net', 'amazonaws.com',
  'cloudfront.net', 'cloudfunctions.net', 'appspot.com', 'replit.app', 'repl.co', 'supabase.co', 'lovable.app', 'ngrok.io', 'ngrok.app',
  'ngrok.dev', 'deno.dev', 'hf.space', 'modal.run', 'ondigitalocean.app', 'duckdns.org', 'sslip.io', 'b-cdn.net', 'koyeb.app',
  'zeabur.app', 'gradio.live'].map((site) => site.replaceAll('.', '\\.')).join('|') + ')$')
const twoPart = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/
/** The part of a host its owner registered: mcp.shop.example.co.uk is example.co.uk. */
export const site = (host) => {
  const parts = host.split('.')
  return parts.slice(twoPart.test(parts.slice(-2).join('.')) ? -3 : -2).join('.')
}

const inside = new BlockList()
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.168.0.0', 16], ['224.0.0.0', 3]]) inside.addSubnet(ip, bits, 'ipv4')
const hosts = new Map()
const open = (host) => {
  if (!hosts.has(host))
    hosts.set(host, lookup(host, { all: true }).then(
      (found) => found.length > 0 && found.every(({ address }) => (isIP(address) === 4 ? !inside.check(address) : /^[23]/.test(address))),
      () => false,
    ))
  return hosts.get(host)
}
const biggest = 65536
async function get(address, accept, limit, whole, any = false) {
  let url = new URL(address)
  const signal = AbortSignal.timeout(9000)
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== 'https:' || !(await open(url.hostname))) return
    const reply = await fetch(url, { redirect: 'manual', signal, headers: { accept, 'user-agent': 'Mozilla/5.0 (compatible; connector-directory/1.0)' } })
    const next = reply.status >= 300 && reply.status < 400 && reply.headers.get('location')
    if (next || (!reply.ok && !any)) {
      await reply.body?.cancel()
      if (!next) return
      url = new URL(next, url)
      continue
    }
    const parts = []
    let size = 0
    for await (const part of reply.body) {
      parts.push(part)
      size += part.length
      if (size > limit) {
        if (whole) return
        break
      }
    }
    return { url, data: Buffer.concat(parts) }
  }
}
function measure(data) {
  const head = data.subarray(0, 12).toString('hex')
  if (head.startsWith('89504e470d0a1a0a')) return { k: 'png', w: data.readUInt32BE(16) }
  if (head.startsWith('00000100'))
    return { k: 'ico', w: Math.max(...Array.from({ length: Math.min(data.readUInt16LE(4), 20) }, (_, i) => data[6 + i * 16] || 256)) }
  if (head.startsWith('ffd8ff')) return { k: 'jpg', w: 200 }
  if (/^52494646.{8}57454250/.test(head)) return { k: 'webp', w: 200 }
  if (data.subarray(4, 12).toString() === 'ftypavif') return { k: 'avif', w: 200 }
  if (/<svg[\s>]/i.test(data.subarray(0, 2048).toString())) return { k: 'svg', w: 999 }
}
async function picture(address) {
  const got = await get(address, 'image/png,image/webp,image/jpeg,image/avif,image/x-icon,image/svg+xml', biggest, true).catch(() => undefined)
  const kind = got && got.data.length >= 48 && measure(got.data)
  if (!kind || kind.w < 16) return
  // Some sites redirect to a long signed address that soon stops working. The short one keeps answering.
  const icon = got.url.href.length < 300 ? got.url.href : address
  if (icon.length >= 300) return
  return { icon, ...kind, h: createHash('sha1').update(got.data).digest('hex').slice(0, 16) }
}
const attribute = (tag, name) => {
  const found = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag)
  return (found?.[1] ?? found?.[2] ?? found?.[3] ?? '').replaceAll('&amp;', '&')
}
/** A page's icons, the ones that look best at 40 to 100 pixels first. */
export function pageIcons(html, page) {
  const icons = []
  for (const [tag] of html.matchAll(/<link\s[^<>]{1,2000}>/gi)) {
    const rel = attribute(tag, 'rel').toLowerCase()
    const href = attribute(tag, 'href')
    if (!/\b(icon|apple-touch-icon)/.test(rel) || rel.includes('mask') || !href || href.startsWith('data:')) continue
    const size = Number(/(\d+)x/i.exec(attribute(tag, 'sizes'))?.[1] ?? 0)
    const good = /svg/i.test(attribute(tag, 'type') + href) ? 20
      : size ? (size > 256 ? 70 : size >= 64 ? 100 : size >= 32 ? 50 : 25)
        : rel.includes('apple') ? 95 : 40
    try {
      icons.push([new URL(href, page).href, good])
    } catch { /* Not an address. */ }
  }
  icons.push([new URL('/apple-touch-icon.png', page).href, 30], [new URL('/favicon.ico', page).href, 28])
  return icons.sort((a, b) => b[1] - a[1]).slice(0, 6).map(([href]) => href)
}
async function find({ url, icons = [], websiteUrl }, defaults = new Set()) {
  const host = new URL(url).hostname
  const home = site(host)
  const own = (address) => {
    try {
      const other = new URL(address).hostname
      return address.startsWith('https:') && site(other) === home && (!shared.test(home) || other === host)
    } catch {
      return false
    }
  }
  let drawn
  // The first picture made of pixels wins. A drawing is the second choice, because phones show fewer of them.
  const first = async (list) => {
    for (const address of list) {
      const found = await picture(address)
      if (defaults.has(found?.h)) continue
      if (found && found.k !== 'svg') return found
      drawn ??= found
    }
  }
  const listed = await first(icons.map((icon) => icon.src).filter(own))
  if (listed) return listed
  const pages = [...(websiteUrl && own(websiteUrl) ? [websiteUrl] : []),
    ...(shared.test(host) ? [] : ['https://' + home + '/', 'https://www.' + home + '/']), 'https://' + host + '/']
  for (const page of new Set(pages)) {
    const got = await get(page, 'text/html', 300000, false, true).catch(() => undefined)
    const found = got && (await first(pageIcons(got.data.toString(), got.url)))
    if (found) return found
  }
  return drawn ?? {}
}

/**
 * The logo address for each host. `cache` is a file of earlier answers, so a stopped run carries on.
 * `famous` maps a site to the names it may use: its logo on anyone else's connector is left out.
 */
export async function findLogos(rows, { cache, famous = [], workers = 60 } = {}) {
  const found = new Map()
  if (cache)
    for (const line of (await readFile(cache, 'utf8').catch(() => '')).split('\n')) {
      const row = line && JSON.parse(line)
      if (row && (row.icon || row.tries > 1 || !found.has(row.host))) found.set(row.host, row)
    }
  const ask = new Map(rows.map((row) => [new URL(row.url).hostname, row]))
  // The same picture on many sites is a website builder's default, not anyone's logo.
  const usual = () => {
    const sites = new Map()
    for (const { host, h } of found.values()) if (h) sites.set(h, (sites.get(h) ?? new Set()).add(site(host)))
    return new Set([...sites].filter(([, on]) => on.size > 7).map(([h]) => h))
  }
  // Sites that did not answer, or only had a default, get one more try.
  const defaults = usual()
  const todo = [...ask].filter(([host]) => {
    const row = found.get(host)
    return !row || (!(row.tries > 1) && (!row.icon || defaults.has(row.h)))
  })
  let at = 0
  await Promise.all(Array.from({ length: workers }, async () => {
    while (at < todo.length) {
      const [host, row] = todo[at++]
      const answer = { host, tries: found.has(host) ? 2 : 1, ...(await find(row, defaults).catch(() => ({}))) }
      found.set(host, answer)
      if (cache) await appendFile(cache, JSON.stringify(answer) + '\n')
      if (at % 2000 === 0) console.log('logos: ' + at + ' of ' + todo.length)
    }
  }))
  const brands = new Map()
  for (const home of new Set(famous)) {
    const { h } = await find({ url: 'https://' + home + '/' }).catch(() => ({}))
    if (h) brands.set(h, home)
  }
  const builders = new Set([...defaults, ...usual()])
  const logos = new Map()
  const left = { none: 0, default: 0, famous: 0 }
  for (const host of ask.keys()) {
    const { icon, h } = found.get(host) ?? {}
    if (!icon || icon.length >= 300) left.none++
    else if (brands.has(h) && brands.get(h) !== site(host)) left.famous++
    else if (builders.has(h)) left.default++
    else logos.set(host, icon)
  }
  console.log(logos.size + ' logos for ' + ask.size + ' addresses', left)
  return logos
}
