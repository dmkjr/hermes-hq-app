import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { createServer } from 'node:http'
import { connect, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { publicAddress } from '../linkPreview'
import { pageURL } from './web'

/** Applies to every frame and subresource, including redirects. Never upgrade an unsafe URL. */
export function site(raw: string) {
  if (!/^https:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f]/.test(raw)) return
  try {
    const url = pageURL(raw)
    if (url.hostname.length > 253 || !url.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return
    return url.origin
  } catch { return }
}

export function startPage(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 1024 || !site(raw) || /[?#@]/.test(raw)) return
  const url = new URL(raw)
  // Never ask the Bot to copy a session link, authorization code or signed URL.
  if (!/^[/a-z0-9._~-]*$/i.test(url.pathname) || /(?:token|password|secret|session|[a-z0-9_-]{32})/i.test(url.pathname)) return
  return url.href
}

/** Resolve at the socket, not in a webRequest preflight that would leave Chromium to look it up a second time. */
export async function publicTarget(authority: string, resolve = (name: string) => lookup(name, { all: true })) {
  const match = /^([a-z0-9.-]+):443$/i.exec(authority)
  if (!match || !site('https://' + match[1])) return
  const answers = await resolve(match[1])
  if (!answers.length || answers.some(({ address }) => !publicAddress(address))) return
  return (answers.find(item => item.family === 4) ?? answers[0]).address
}

/** A short-lived, authenticated CONNECT proxy just for this session. No HTTP forwarding, PAC, direct fallback,
 * local DNS exceptions or TLS interception. Closing the window tears down established connections as well. */
export async function browserTunnel(signal: AbortSignal) {
  signal.throwIfAborted()
  const secret = randomBytes(32).toString('hex')
  const header = 'Basic ' + Buffer.from('hq:' + secret).toString('base64')
  const server = createServer({ headersTimeout: 5000, maxHeaderSize: 8192 }, (_request, response) => response.destroy())
  const sockets = new Set<Duplex>()
  function track(socket: Socket) {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
    socket.setTimeout(120_000, () => socket.destroy())
  }
  server.maxConnections = 64
  server.on('connection', track)
  server.on('connect', (request, client, head) => {
    if (request.headers['proxy-authorization'] !== header) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="HQ"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    void publicTarget(request.url ?? '').then(address => {
      if (!address || signal.aborted || client.destroyed) return client.destroy()
      const remote = connect({ host: address, port: 443 })
      track(remote)
      client.once('close', () => remote.destroy())
      remote.once('close', () => client.destroy())
      remote.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) remote.write(head)
        client.pipe(remote).pipe(client)
      })
    }).catch(() => client.destroy())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const close = () => {
    server.close()
    for (const socket of sockets) socket.destroy()
  }
  if (signal.aborted) close()
  signal.throwIfAborted()
  signal.addEventListener('abort', close, { once: true })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  return { port: address.port, secret }
}
