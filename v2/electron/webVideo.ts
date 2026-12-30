import { lookup } from 'node:dns/promises'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { request } from 'node:https'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { randomUUID } from 'node:crypto'
import type { FilePreview } from '../src/shared/types'
import { authorizationPage } from './authorizationPage'
import { publicAddress } from './linkPreview'
import type { MediaStreams } from './mediaStreams'

const limit = 1024 * 1024 * 1024
const types: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }
type Hop = { status: number; headers: Record<string, string | string[] | undefined>; body: Readable }

// A provider's own link to a video it made. It gets no cookies, gateway
// credentials or browser session, and every hop is checked and pinned.
async function connect(url: URL, range: string, signal: AbortSignal): Promise<Hop> {
  const addresses = await lookup(url.hostname, { all: true })
  if (!addresses.length || !addresses.every((a) => publicAddress(a.address))) throw Error('This video is not on a public website.')
  const target = addresses.find((a) => a.family === 4) ?? addresses[0]
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const req = request({
      protocol: 'https:', hostname: target.address, port: 443, servername: url.hostname, agent: false, method: 'GET',
      path: url.pathname + url.search, signal,
      headers: { Host: url.host, Accept: 'video/*,application/octet-stream', 'Accept-Encoding': 'identity', Range: range },
    }, (response: IncomingMessage) => resolve({ status: response.statusCode || 0, headers: response.headers, body: response }))
    req.once('error', reject)
    req.setTimeout(30_000, () => req.destroy(Error('The video took too long to answer.')))
    req.end()
  })
}
function checked(raw: string) {
  try { return new URL(authorizationPage(raw).url) } catch { throw Error('This video link is not a public web address.') }
}

export class WebVideos {
  constructor(private media: Pick<MediaStreams, 'remote'>, private read = connect) {}
  private async get(raw: string, range: string, signal: AbortSignal) {
    let url = checked(raw)
    for (let i = 0; i < 5; i++) {
      const hop = await this.read(url, range, signal)
      if ([301, 302, 303, 307, 308].includes(hop.status) && typeof hop.headers.location === 'string') {
        hop.body.destroy()
        url = checked(new URL(hop.headers.location, url).href)
        continue
      }
      if (hop.status !== 200 && hop.status !== 206) {
        hop.body.destroy()
        throw Error([401, 403, 404, 410].includes(hop.status)
          ? 'This video link has expired or was removed. Ask your bot to make it again.'
          : 'The website could not send this video. Try again later.')
      }
      return hop
    }
    throw Error('This video link redirects too many times.')
  }
  private async info(raw: string) {
    const hop = await this.get(raw, 'bytes=0-0', AbortSignal.timeout(30_000))
    hop.body.destroy()
    const total = /\/(\d+)$/.exec(String(hop.headers['content-range'] ?? ''))?.[1] ?? (hop.status === 200 ? hop.headers['content-length'] : '')
    const size = Number(total)
    let last = new URL(raw).pathname.split('/').at(-1) || ''
    try { last = decodeURIComponent(last) } catch { /* Keep the plain address. */ }
    const name = last.replace(/[^\p{L}\p{N}._ -]/gu, '').slice(-80)
    const sent = String(hop.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    const mime = /^video\/[a-z0-9.+-]+$/.test(sent) ? sent
      : !sent || /octet-stream$/.test(sent) ? types[name.split('.').pop()!.toLowerCase()] ?? 'video/mp4' : ''
    if (!mime) throw Error('This link did not return a video.')
    if (!Number.isSafeInteger(size) || size <= 0) throw Error('The website did not say how large this video is. Open the link instead.')
    if (size > limit) throw Error('This video is larger than 1 GB. Open the link instead.')
    return { size, mime, name: /\.\w{2,4}$/.test(name) ? name : (name || 'video') + '.mp4' }
  }
  async open(raw: string): Promise<FilePreview> {
    const { size, mime, name } = await this.info(raw)
    return this.media.remote(name, mime, size, async (start, end, signal) => {
      const stop = new AbortController()
      const onAbort = () => stop.abort(signal.reason)
      if (signal.aborted) stop.abort(signal.reason)
      else signal.addEventListener('abort', onAbort, { once: true })
      let hop: Hop
      try {
        hop = await this.get(raw, `bytes=${start}-${end}`, stop.signal)
      } catch (error) {
        signal.removeEventListener('abort', onAbort)
        throw error
      }
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort)
        stop.abort()
        if (!hop.body.destroyed) hop.body.destroy()
      }
      return toSlicedWebStream(hop.body, hop.status === 206 ? undefined : { start, end }, cleanup)
    })
  }
  /** Writes beside the chosen file first, so a dropped download never leaves half a video in its place. */
  async save(raw: string, choose: (name: string) => Promise<string | undefined>) {
    const { size, name } = await this.info(raw)
    const path = await choose(name)
    if (!path) return false
    const part = path + '.' + randomUUID().slice(0, 8) + '.part'
    try {
      const hop = await this.get(raw, 'bytes=0-', AbortSignal.timeout(30 * 60_000))
      let got = 0
      await pipeline(hop.body, new Transform({
        transform(chunk: Buffer, _encoding, done) {
          got += chunk.length
          done(got > size ? Error('The video changed while downloading. Try again.') : null, chunk)
        },
      }), createWriteStream(part, { mode: 0o600, flags: 'wx' }))
      if (got !== size) throw Error('The video did not finish downloading. Try again.')
      await rename(part, path)
      return true
    } catch (error) {
      await rm(part, { force: true })
      throw error
    }
  }
}
// Some hosts ignore Range and always send the whole file. Pull-driven slicing
// stops and tears down the upstream body as soon as the requested range ends or cancels.
function toSlicedWebStream(
  body: Readable,
  range: { start: number; end: number } | undefined,
  cleanup: () => void,
): ReadableStream<Uint8Array> {
  let at = 0
  let closed = false
  let ctrl!: ReadableStreamDefaultController<Uint8Array>
  const detach = () => {
    body.off('data', onData)
    body.off('end', onEnd)
    body.off('close', onClose)
    body.off('error', onError)
  }
  const finish = () => {
    if (closed) return
    closed = true
    detach()
    cleanup()
    try {
      ctrl.close()
    } catch { /* Already closed or errored. */ }
  }
  const fail = (error: unknown) => {
    if (closed) return
    closed = true
    detach()
    cleanup()
    try {
      ctrl.error(error)
    } catch { /* Already closed or errored. */ }
  }
  const onData = (chunk: Buffer | Uint8Array) => {
    if (closed) return
    const buf = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk)
    if (range) {
      const from = Math.max(0, range.start - at)
      const to = Math.min(buf.length, range.end + 1 - at)
      at += buf.length
      if (from < to) ctrl.enqueue(buf.subarray(from, to))
      if (at > range.end) {
        finish()
        return
      }
    } else {
      ctrl.enqueue(buf)
    }
    if ((ctrl.desiredSize ?? 1) <= 0) body.pause()
  }
  const onEnd = () => finish()
  const onClose = () => finish()
  const onError = (error: unknown) => fail(error)

  return new ReadableStream<Uint8Array>({
    start(controller) {
      ctrl = controller
      body.on('data', onData)
      body.pause()
      body.once('end', onEnd)
      body.once('close', onClose)
      body.once('error', onError)
      body.on('error', () => {})
      if (body.destroyed || body.readableEnded) finish()
    },
    pull() {
      if (!closed) body.resume()
    },
    cancel() {
      if (closed) return
      closed = true
      detach()
      cleanup()
    },
  })
}
