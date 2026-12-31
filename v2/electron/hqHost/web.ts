import { isIP } from 'node:net'
import { attribute, publicPart, title as plainTitle, type Part } from '../linkPreview'
import { Refusal, siteOf } from './policy'

export type PageOptions = {
  signal: AbortSignal
  /** Asked before the first request and before each move to another site. Throws to refuse. */
  allow(url: URL): Promise<void>
}
export type Page = { url: string; title: string; text: string; /** The page was longer than HQ reads. */ cut: boolean }
export type PageReader = (raw: string, options: PageOptions) => Promise<Page>

const pageLimit = 2_000_000
const readable = (mime: string) => /^(?:text\/(?!css|javascript)[\w.+-]+|application\/(?:[\w.+-]+\+)?(?:json|xml|xhtml\+xml))$/.test(mime)

/** A public https address, or a `Refusal` that says what is wrong. */
export function pageURL(raw: string) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096) throw new Refusal('Give a web address of up to 4,096 characters.')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Refusal('This is not a full web address. It should start with https://.')
  }
  if (url.protocol === 'http:' && !url.port) url.protocol = 'https:'
  if (url.protocol !== 'https:' || url.port) throw new Refusal('Only ordinary https:// pages can be opened.')
  if (url.username || url.password) throw new Refusal('A web address with a sign-in in it cannot be opened.')
  const host = url.hostname.replace(/\.$/, '')
  if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || /\.(?:localhost|local|onion|lan|home|internal|intranet|corp|arpa|invalid|test)$/i.test(host))
    throw new Refusal('Only public websites can be opened.')
  url.hash = ''
  return url
}

/** Reads one public page without cookies. Every address on the way is checked again, by name and by what the name leads to. */
export async function readPage(raw: string, options: PageOptions, read: typeof publicPart = publicPart): Promise<Page> {
  let url = pageURL(raw)
  await options.allow(url)
  let site = siteOf(url)
  let page: Part | undefined
  for (let hop = 0; hop < 6 && !page; hop++) {
    // A person's answer can take a while, so each step has its own limit.
    const limit = AbortSignal.timeout(20_000)
    const signal = AbortSignal.any([options.signal, limit])
    let part: Part
    try {
      part = await abortable(read(url, { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1', limit: pageLimit, whole: false, type: readable }, signal), signal)
    } catch (error) {
      options.signal.throwIfAborted()
      if (limit.aborted) throw new Refusal('The page took too long to answer.')
      const reason = error instanceof Error ? error.message : ''
      if (reason === 'Private site') throw new Refusal('This address leads to a private network, so it cannot be opened.')
      if (reason === 'No page') throw new Refusal('The site did not return a readable page.')
      throw new Refusal('The page could not be opened.')
    }
    if (part.location === undefined) { page = part; break }
    let next: URL
    try { next = new URL(part.location, url) } catch { throw new Refusal('The page sent a broken redirect.') }
    url = pageURL(next.href)
    if (siteOf(url) !== site) {
      await options.allow(url)
      site = siteOf(url)
    }
  }
  if (!page) throw new Refusal('The page redirects too many times.')
  const raw_ = decode(page.data)
  const html = /html/.test(page.mime)
  return {
    url: url.href,
    title: html ? plainTitle(/<title\b[^<>]{0,512}>([^<]{1,2048})<\/title\s*>/i.exec(raw_.slice(0, 256_000))?.[1] ?? '') : '',
    text: html ? htmlText(raw_, url) : raw_,
    cut: page.data.length >= pageLimit,
  }
}
/** Name lookups ignore the signal. Stop must not wait for them. */
function abortable<T>(work: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
function decode(data: Buffer) {
  const head = data.subarray(0, 2048).toString('latin1')
  const named = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : /<meta[^<>]{0,200}charset\s*=\s*["']?([\w-]{2,24})/i.exec(head)?.[1]
  try { return new TextDecoder(named ?? 'utf-8').decode(data) } catch { return data.toString('utf8') }
}

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘',
  rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', deg: '°', times: '×', laquo: '«', raquo: '»',
  rarr: '→', larr: '←', eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á', oacute: 'ó', uuml: 'ü', ouml: 'ö', auml: 'ä', szlig: 'ß', ntilde: 'ñ', ccedil: 'ç',
}
const unescape = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));?/gi, (all, ten?: string, hex?: string, name?: string) => {
    if (name) return entities[name] ?? entities[name.toLowerCase()] ?? all
    const point = ten ? Number(ten) : parseInt(hex!, 16)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : ''
  })

const skipped = /^(?:script|style|noscript|template|svg|iframe|object|canvas|head|select|textarea)$/
const blocks = /^(?:address|article|aside|blockquote|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|header|hr|main|nav|ol|p|section|summary|table|tr|ul)$/
/** The words of a page, with headings, lists and links kept. Goes through the page once, whatever its shape. */
export function htmlText(html: string, base?: URL) {
  const out: string[] = []
  const unclosed = new Set<string>()
  const links: { at: number; href: string }[] = []
  let pre = 0
  const text = (value: string) => {
    if (value) out.push(pre ? unescape(value) : unescape(value.replace(/\s+/g, ' ')))
  }
  let at = 0
  while (at < html.length) {
    const open = html.indexOf('<', at)
    if (open < 0) { text(html.slice(at)); break }
    text(html.slice(at, open))
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4)
      if (end < 0) break
      at = end + 3
      continue
    }
    const head = /^<(\/?)([a-z][a-z\d:-]{0,40})/i.exec(html.slice(open, open + 44))
    if (!head) {
      if (/[!?/]/.test(html[open + 1] ?? '')) {
        const end = html.indexOf('>', open)
        if (end < 0) break
        at = end + 1
      } else { text('<'); at = open + 1 }
      continue
    }
    const end = tagEnd(html, open + head[0].length)
    if (end < 0) break
    const tag = html.slice(open, end)
    const name = head[2].toLowerCase()
    const closing = head[1] === '/'
    at = end
    if (!closing && skipped.test(name) && !unclosed.has(name) && !tag.endsWith('/>')) {
      const close = new RegExp('</' + name + '(?=[\\s/>])[^<>]*>?', 'gi')
      close.lastIndex = at
      if (close.exec(html)) at = close.lastIndex
      else if (name === 'script' || name === 'style') break
      // Remembered, so a page full of them is not searched to its end each time.
      else unclosed.add(name)
      continue
    }
    if (name === 'br') out.push('\n')
    else if (/^h[1-6]$/.test(name)) out.push(closing ? '\n\n' : '\n\n' + '#'.repeat(Number(name[1])) + ' ')
    else if (name === 'li') out.push(closing ? '' : '\n- ')
    else if (name === 'td' || name === 'th') out.push(closing ? ' | ' : '')
    else if (name === 'pre') { pre = Math.max(0, pre + (closing ? -1 : 1)); out.push('\n') }
    else if (name === 'img') { const alt = attribute(tag, 'alt').trim(); if (alt) text('[Picture: ' + alt.slice(0, 300) + ']') }
    else if (name === 'a' && !closing) { if (links.length < 20) links.push({ at: out.length, href: attribute(tag, 'href') }) }
    else if (name === 'a') {
      const link = links.pop()
      const target = link && address(unescape(link.href), base)
      if (target && out.slice(link.at).join('').trim()) out.push(' (' + target + ')')
    } else if (blocks.test(name)) out.push('\n')
  }
  // Each run of spaces is looked at once. A page of nothing else must not keep HQ busy.
  return out.join('').replace(/[\x00-\x08\x0b-\x1f\x7f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/(?<![ \t\u00a0])[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
function tagEnd(html: string, from: number) {
  let mark = ''
  const last = Math.min(html.length, from + 8192)
  for (let at = from; at < last; at++) {
    const char = html[at]
    if (mark) { if (char === mark) mark = '' }
    else if (char === '"' || char === "'") mark = char
    else if (char === '>') return at + 1
  }
  // A quote nobody closed. Take the first end there is.
  const end = html.indexOf('>', from)
  return end < 0 ? -1 : end + 1
}
function address(href: string, base?: URL) {
  if (!href || href.startsWith('#') || href.length > 500) return
  try {
    const url = new URL(href, base)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined
  } catch { return }
}
