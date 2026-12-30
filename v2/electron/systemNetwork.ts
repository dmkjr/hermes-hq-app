import * as http from 'node:http'
import * as https from 'node:https'
import { isIP } from 'node:net'
import * as tls from 'node:tls'
import { clearProxyRuleCache } from './networkProxy'

type ElectronNetResponse = {
  statusCode: number
  headers: Record<string, string | string[]>
  on(event: 'data', listener: (chunk: Buffer) => void): void
  on(event: 'end', listener: () => void): void
  on(event: 'error', listener: (error: Error) => void): void
  on(event: 'aborted', listener: () => void): void
  pause?(): void
  resume?(): void
}

type ElectronNetRequest = {
  setHeader(name: string, value: string): void
  write(chunk: Buffer | string): void
  end(chunk?: Buffer | string): void
  abort(): void
  on(event: 'response', listener: (response: ElectronNetResponse) => void): void
  on(
    event: 'redirect',
    listener: (
      statusCode: number,
      method: string,
      redirectUrl: string,
      responseHeaders: Record<string, string | string[]>,
    ) => void,
  ): void
  on(event: 'error', listener: (error: Error) => void): void
}

export type SystemNetworkDeps = {
  app: { isReady(): boolean }
  session: {
    resolveProxy(url: string): Promise<string>
    fetch(input: string | Request, init?: RequestInit & { bypassCustomProtocolHandlers?: boolean }): Promise<Response>
  }
  net: { request: Function; online?: boolean }
  powerMonitor?: {
    on(event: 'resume', listener: () => void): unknown
    removeListener?(event: 'resume', listener: () => void): unknown
    off?(event: 'resume', listener: () => void): unknown
  }
}

const DEFAULT_PROXY_TIMEOUT_MS = 15_000
const PROXY_CACHE_TTL_MS = 20_000
const PROXY_CACHE_MAX = 256
const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/

let activeDeps: SystemNetworkDeps | undefined
let baseFetch: typeof fetch | undefined
let proxyCacheEpoch = 0
let lastKnownOnline: boolean | undefined
let detachPowerMonitor: (() => void) | undefined
const proxyCache = new Map<string, { value: string; expiresAt: number }>()
const proxyInFlight = new Map<string, Promise<string>>()

export function clearSystemProxyCache(): void {
  proxyCacheEpoch++
  proxyCache.clear()
  proxyInFlight.clear()
  clearProxyRuleCache()
}

function abortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  const err = new Error(typeof reason === 'string' && reason ? reason : 'The operation was aborted.')
  err.name = 'AbortError'
  return err
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  return clean === 'localhost' || clean === '::1' || LOOPBACK_IPV4.test(clean)
}

function firstProxyEntry(proxyRule: string): string {
  for (const part of proxyRule.split(';')) {
    const trimmed = part.trim()
    if (trimmed) return trimmed
  }
  return 'DIRECT'
}

function isDirectProxy(proxyRule: string): boolean {
  const first = firstProxyEntry(proxyRule)
  return !first || /^DIRECT$/i.test(first)
}

function toHeaders(raw: Record<string, string | string[]> | undefined, redirectUrl?: string): Headers {
  const headers = new Headers()
  if (raw) {
    for (const [key, value] of Object.entries(raw)) {
      if (Array.isArray(value)) {
        for (const item of value) headers.append(key, item)
      } else if (typeof value === 'string') {
        headers.append(key, value)
      }
    }
  }
  if (redirectUrl && !headers.has('location')) headers.set('location', redirectUrl)
  return headers
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

async function writeBody(req: ElectronNetRequest, body: BodyInit | null | undefined, signal?: AbortSignal | null) {
  if (body == null) {
    req.end()
    return
  }
  if (typeof body === 'string') {
    req.end(body)
    return
  }
  if (body instanceof URLSearchParams) {
    req.end(body.toString())
    return
  }
  if (body instanceof ArrayBuffer) {
    req.end(Buffer.from(body))
    return
  }
  if (ArrayBuffer.isView(body)) {
    req.end(Buffer.from(body.buffer, body.byteOffset, body.byteLength))
    return
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    const data = Buffer.from(await body.arrayBuffer())
    if (signal?.aborted) {
      req.abort()
      return
    }
    req.end(data)
    return
  }
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) {
    const reader = body.getReader()
    try {
      for (;;) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {})
          req.abort()
          return
        }
        const { done, value } = await reader.read()
        if (done) break
        if (value) req.write(Buffer.from(value))
      }
      req.end()
    } catch {
      req.abort()
    }
    return
  }
  req.end(String(body))
}

function netRequestManual(
  deps: SystemNetworkDeps,
  url: string,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  if (signal?.aborted) return Promise.reject(abortError(signal.reason))

  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  const headers = new Headers(input instanceof Request ? input.headers : undefined)
  if (init?.headers) {
    const override = new Headers(init.headers)
    override.forEach((value, key) => headers.set(key, value))
  }
  const body = init?.body !== undefined ? init.body : input instanceof Request ? input.body : undefined

  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
    let req: ElectronNetRequest

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (error: unknown) => {
      if (!settled) {
        settled = true
        cleanup()
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (streamController) {
        try {
          streamController.error(error instanceof Error ? error : new Error(String(error)))
        } catch {
          // Stream already closed or errored.
        }
        streamController = undefined
      }
    }
    const onAbort = () => {
      try {
        req.abort()
      } catch {
        // Ignore abort races.
      }
      fail(abortError(signal?.reason))
    }

    try {
      req = deps.net.request({
        session: deps.session,
        url,
        method,
        redirect: 'manual',
        credentials: 'omit',
        bypassCustomProtocolHandlers: true,
      }) as ElectronNetRequest
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }

    headers.forEach((value, key) => req.setHeader(key, value))
    signal?.addEventListener('abort', onAbort, { once: true })

    req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
      if (settled) return
      settled = true
      cleanup()
      try {
        req.abort()
      } catch {
        // Stopping manual redirect after capturing headers is expected.
      }
      resolve(new Response(null, { status: statusCode, headers: toHeaders(responseHeaders, redirectUrl) }))
    })

    req.on('response', (res) => {
      if (settled) return
      settled = true
      const responseHeaders = toHeaders(res.headers)
      if (res.statusCode === 204 || res.statusCode === 304 || method === 'HEAD') {
        cleanup()
        res.resume?.()
        resolve(new Response(null, { status: res.statusCode, headers: responseHeaders }))
        return
      }
      let paused = false
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller
          res.on('data', (chunk) => {
            if (!streamController) return
            try {
              streamController.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
              if ((streamController.desiredSize ?? 1) <= 0 && !paused) {
                paused = true
                res.pause?.()
              }
            } catch {
              streamController = undefined
            }
          })
          res.on('end', () => {
            cleanup()
            if (!streamController) return
            const ctrl = streamController
            streamController = undefined
            try {
              ctrl.close()
            } catch {
              // Stream already closed or cancelled.
            }
          })
          res.on('error', (error) => {
            cleanup()
            fail(error)
          })
          res.on('aborted', () => {
            cleanup()
            fail(abortError(signal?.reason ?? 'The response was aborted.'))
          })
        },
        pull() {
          if (paused) {
            paused = false
            res.resume?.()
          }
        },
        cancel() {
          streamController = undefined
          cleanup()
          try {
            req.abort()
          } catch {
            // Already finished.
          }
        },
      })
      resolve(new Response(stream, { status: res.statusCode, headers: responseHeaders }))
    })

    req.on('error', (error) => {
      fail(error)
    })

    void writeBody(req, body, signal).catch(fail)
  })
}

async function systemFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const fallback = baseFetch ?? globalThis.fetch
  const deps = activeDeps
  if (!deps || !deps.app.isReady()) return fallback(input, init)

  const urlStr = requestUrl(input)
  const parsed = URL.parse(urlStr)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || isLoopbackHost(parsed.hostname)) {
    return fallback(input, init)
  }

  const proxyRule = await resolveSystemProxy(parsed.href)
  if (isDirectProxy(proxyRule)) return fallback(input, init)

  const redirect = init?.redirect ?? (input instanceof Request ? input.redirect : undefined)
  if (redirect === 'manual') {
    return netRequestManual(deps, parsed.href, input, init)
  }
  return deps.session.fetch(input instanceof URL ? parsed.href : input, {
    ...init,
    credentials: 'omit',
    bypassCustomProtocolHandlers: true,
  })
}

/**
 * Merges OS-trusted CA certificates (macOS Keychain / Windows CryptoAPI / system store)
 * into Node's default TLS trust store so undici fetch, global WebSocket, ws, and tls.connect
 * trust system-installed CAs in packaged Electron builds where NODE_* env vars are disabled.
 */
export function installSystemCACertificates(): number {
  try {
    if (typeof tls.getCACertificates !== 'function' || typeof tls.setDefaultCACertificates !== 'function') {
      return 0
    }
    const current = tls.getCACertificates('default')
    const system = tls.getCACertificates('system')
    if (!system.length) return 0
    const merged = [...new Set([...current, ...system])]
    const added = merged.length - current.length
    if (added > 0) tls.setDefaultCACertificates(merged)
    return added
  } catch {
    return 0
  }
}

export function installSystemNetwork(deps: SystemNetworkDeps): void {
  detachPowerMonitor?.()
  detachPowerMonitor = undefined
  clearSystemProxyCache()
  lastKnownOnline = typeof deps.net.online === 'boolean' ? deps.net.online : undefined
  activeDeps = deps
  if (deps.powerMonitor) {
    const onResume = () => clearSystemProxyCache()
    deps.powerMonitor.on('resume', onResume)
    detachPowerMonitor = () => {
      if (deps.powerMonitor?.off) deps.powerMonitor.off('resume', onResume)
      else deps.powerMonitor?.removeListener?.('resume', onResume)
    }
  }
  if (globalThis.fetch !== systemFetch) {
    baseFetch = globalThis.fetch
    globalThis.fetch = systemFetch as typeof fetch
  }
}

export function resetSystemNetwork(): void {
  detachPowerMonitor?.()
  detachPowerMonitor = undefined
  clearSystemProxyCache()
  lastKnownOnline = undefined
  activeDeps = undefined
  if (baseFetch && globalThis.fetch === systemFetch) {
    globalThis.fetch = baseFetch
  }
  baseFetch = undefined
}

export async function resolveSystemProxy(url: string): Promise<string> {
  const deps = activeDeps
  if (!deps || !deps.app.isReady()) return 'DIRECT'
  const parsed = URL.parse(url)
  if (!parsed) return 'DIRECT'
  if (parsed.protocol === 'ws:') parsed.protocol = 'http:'
  else if (parsed.protocol === 'wss:') parsed.protocol = 'https:'
  else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'DIRECT'
  if (isLoopbackHost(parsed.hostname)) return 'DIRECT'

  const onlineNow = deps.net.online
  if (typeof onlineNow === 'boolean') {
    if (lastKnownOnline !== undefined && lastKnownOnline !== onlineNow) {
      clearSystemProxyCache()
    }
    lastKnownOnline = onlineNow
  }

  // Strip query parameters and fragments so tickets or tokens never reach PAC scripts.
  const key = parsed.origin + parsed.pathname
  const now = Date.now()
  const cached = proxyCache.get(key)
  if (cached) {
    if (cached.expiresAt > now) {
      proxyCache.delete(key)
      proxyCache.set(key, cached)
      return cached.value
    }
    proxyCache.delete(key)
  }

  const pending = proxyInFlight.get(key)
  if (pending) return pending

  const epoch = proxyCacheEpoch
  const flight = (async () => {
    try {
      const resolved = await deps.session.resolveProxy(key)
      const value = typeof resolved === 'string' && resolved.trim() ? resolved.trim() : 'DIRECT'
      if (epoch === proxyCacheEpoch && activeDeps === deps) {
        proxyCache.delete(key)
        proxyCache.set(key, { value, expiresAt: Date.now() + PROXY_CACHE_TTL_MS })
        while (proxyCache.size > PROXY_CACHE_MAX) {
          proxyCache.delete(proxyCache.keys().next().value!)
        }
      }
      return value
    } catch {
      return 'DIRECT'
    }
  })().finally(() => {
    if (proxyInFlight.get(key) === flight) proxyInFlight.delete(key)
  })
  proxyInFlight.set(key, flight)
  return flight
}

function parseHttpProxyEntry(proxyRule: string): { scheme: 'http' | 'https'; host: string; port: number } | undefined {
  for (const part of proxyRule.split(';')) {
    const trimmed = part.trim()
    const match = /^(PROXY|HTTP|HTTPS)\s+(\[[^\]]+\]|[^:\s]+):(\d+)$/i.exec(trimmed)
    if (!match) continue
    const scheme = match[1].toUpperCase() === 'HTTPS' ? 'https' : 'http'
    const host = match[2].replace(/^\[|\]$/g, '')
    const port = Number(match[3])
    if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
      return { scheme, host, port }
    }
  }
  return undefined
}

export function createProxyTlsSocket(
  proxyRule: string,
  targetHost: string,
  targetPort: number,
  tlsOptions: tls.ConnectionOptions,
  signal?: AbortSignal,
): Promise<tls.TLSSocket> {
  const proxy = parseHttpProxyEntry(proxyRule)
  if (!proxy) {
    return Promise.reject(new Error('Unsupported system proxy configuration for TLS tunnel.'))
  }
  const cleanTarget = targetHost.replace(/^\[|\]$/g, '')
  if (!cleanTarget || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    return Promise.reject(new Error('Invalid proxy tunnel target.'))
  }
  if (signal?.aborted) {
    return Promise.reject(abortError(signal.reason))
  }

  const authority = `${cleanTarget.includes(':') ? `[${cleanTarget}]` : cleanTarget}:${targetPort}`

  return new Promise<tls.TLSSocket>((resolve, reject) => {
    let settled = false
    let tlsSocket: tls.TLSSocket | undefined
    const transport = proxy.scheme === 'https' ? https : http
    const req = transport.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      headers: { Host: authority },
    })

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      req.destroy()
      tlsSocket?.destroy()
      reject(error instanceof Error ? error : new Error(String(error)))
    }

    const onAbort = () => fail(abortError(signal?.reason))

    const timer = setTimeout(() => {
      const err = new Error('Timed out opening proxy tunnel.')
      err.name = 'TimeoutError'
      fail(err)
    }, DEFAULT_PROXY_TIMEOUT_MS)

    signal?.addEventListener('abort', onAbort, { once: true })

    req.once('error', fail)
    req.once('connect', (res, socket, head) => {
      if (settled) {
        socket.destroy()
        return
      }
      if (res.statusCode !== 200) {
        socket.destroy()
        fail(new Error(`System proxy refused CONNECT tunnel (${res.statusCode ?? 'unknown'}).`))
        return
      }
      if (head.length > 0) socket.unshift(head)

      const { host: _h, port: _p, socket: _s, ...restTls } = tlsOptions
      const servername =
        restTls.servername !== undefined ? restTls.servername : isIP(cleanTarget) ? undefined : cleanTarget
      const upgraded = tls.connect({
        ...restTls,
        socket,
        servername,
      })
      tlsSocket = upgraded
      const onClose = () => fail(new Error('Proxy TLS tunnel closed during handshake.'))
      upgraded.once('error', fail)
      upgraded.once('close', onClose)
      upgraded.once('secureConnect', () => {
        if (settled) {
          upgraded.destroy()
          return
        }
        settled = true
        cleanup()
        upgraded.removeListener('error', fail)
        upgraded.removeListener('close', onClose)
        resolve(upgraded)
      })
    })

    req.end()
  })
}
