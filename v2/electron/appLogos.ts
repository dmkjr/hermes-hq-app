import { previewURL } from '../src/shared/browser'
import { publicPart } from './linkPreview'

const limit = 262144
/** What the bytes are, whatever the site calls them. An <img> never runs what is inside an SVG. */
function pictureType(data: Buffer) {
  const head = data.subarray(0, 12).toString('hex')
  if (head.startsWith('89504e470d0a1a0a')) return 'png'
  if (head.startsWith('00000100')) return 'x-icon'
  if (head.startsWith('ffd8ff')) return 'jpeg'
  if (/^52494646.{8}57454250/.test(head)) return 'webp'
  if (data.subarray(4, 12).toString() === 'ftypavif') return 'avif'
  if (/<svg[\s>]/i.test(data.subarray(0, 2048).toString())) return 'svg+xml'
}
async function read(first: URL) {
  const signal = AbortSignal.timeout(8000)
  let url = first
  for (let hop = 0; hop < 5; hop++) {
    const part = await publicPart(url, { accept: 'image/png,image/webp,image/jpeg,image/avif,image/svg+xml,image/x-icon', limit, whole: true }, signal)
    if (!part.location) return part.data
    const next = previewURL(new URL(part.location, url).href)
    if (!next) return
    url = next
  }
}

/** App logos, read without cookies from public https sites and kept while the app is open. */
export class AppLogos {
  private kept = new Map<string, Promise<string | undefined>>()
  private active = 0
  private queue: (() => void)[] = []
  constructor(private fetch: (url: URL) => Promise<Buffer | undefined> = read) {}

  app(slug: string) {
    if (!/^[\w-]{1,100}$/.test(slug)) return Promise.resolve(undefined)
    return this.get('https://logos.composio.dev/api/' + slug)
  }
  get(address?: string) {
    const url = address && previewURL(address)
    if (!url) return Promise.resolve(undefined)
    const found = this.kept.get(url.href)
    if (found) return found
    const logo = this.load(url).catch(() => {
      // Offline, or a site having a bad moment: ask again next time.
      this.kept.delete(url.href)
      return undefined
    })
    if (this.kept.size >= 400) this.kept.delete(this.kept.keys().next().value!)
    this.kept.set(url.href, logo)
    return logo
  }
  private async load(url: URL) {
    if (this.active >= 8) await new Promise<void>((start) => this.queue.push(start))
    this.active++
    try {
      const data = await this.fetch(url)
      const type = data && pictureType(data)
      // Composio draws the same grey picture for every app it has no logo for. A letter says more.
      if (!type || (type === 'svg+xml' && data.includes('composio-fallback'))) return
      return 'data:image/' + type + ';base64,' + data.toString('base64')
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }
}
