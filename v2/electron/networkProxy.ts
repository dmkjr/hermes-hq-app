import { isIP } from 'node:net'
import tls from 'node:tls'
import type { ClientOptions } from 'ws'

export type NetworkProxyHooks = {
  resolve: (url: string) => Promise<string>
  openTls: (
    proxyRule: string,
    targetHost: string,
    targetPort: number,
    tlsOptions: tls.ConnectionOptions,
    signal?: AbortSignal,
  ) => Promise<tls.TLSSocket>
}

const PROXY_RULE_TTL_MS = 20_000
const PROXY_RULE_MAX = 256

let hooks: NetworkProxyHooks | null = null
let ruleCacheEpoch = 0
const ruleCache = new Map<string, { value: string | undefined; expiresAt: number }>()
const ruleInFlight = new Map<string, Promise<string | undefined>>()

export function clearProxyRuleCache(): void {
  ruleCacheEpoch++
  ruleCache.clear()
  ruleInFlight.clear()
}

export function setNetworkProxy(next: NetworkProxyHooks | null): void {
  clearProxyRuleCache()
  hooks = next
}

export function getNetworkProxy(): NetworkProxyHooks | null {
  return hooks
}

/**
 * Extracts the first HTTP `PROXY host:port` rule from a PAC/Chromium proxy
 * result string unless `DIRECT` takes precedence.
 */
export function selectHttpProxyRule(pacResult: string): string | undefined {
  for (const part of pacResult.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    if (/^DIRECT$/i.test(trimmed)) return undefined
    if (/^(?:PROXY|HTTP|HTTPS)\s+\S+$/i.test(trimmed)) return trimmed
  }
  return undefined
}

/**
 * Resolves a non-DIRECT `PROXY host:port` rule for a `wss:` (or `https:`) URL
 * without exposing query parameters or secrets to PAC scripts.
 */
export async function resolveProxyRule(address: string): Promise<string | undefined> {
  const current = hooks
  if (!current) return undefined
  const parsed = URL.parse(address)
  if (!parsed || (parsed.protocol !== 'wss:' && parsed.protocol !== 'https:')) return undefined
  const safeUrl = parsed.origin + parsed.pathname
  const now = Date.now()
  const cached = ruleCache.get(safeUrl)
  if (cached) {
    if (cached.expiresAt > now) {
      ruleCache.delete(safeUrl)
      ruleCache.set(safeUrl, cached)
      return cached.value
    }
    ruleCache.delete(safeUrl)
  }
  const pending = ruleInFlight.get(safeUrl)
  if (pending) return pending
  const epoch = ruleCacheEpoch
  const flight = (async () => {
    try {
      const rule = await current.resolve(safeUrl)
      const selected = typeof rule === 'string' ? selectHttpProxyRule(rule) : undefined
      if (epoch === ruleCacheEpoch && hooks === current) {
        ruleCache.delete(safeUrl)
        ruleCache.set(safeUrl, { value: selected, expiresAt: Date.now() + PROXY_RULE_TTL_MS })
        while (ruleCache.size > PROXY_RULE_MAX) {
          ruleCache.delete(ruleCache.keys().next().value!)
        }
      }
      return selected
    } catch {
      return undefined
    }
  })().finally(() => {
    if (ruleInFlight.get(safeUrl) === flight) ruleInFlight.delete(safeUrl)
  })
  ruleInFlight.set(safeUrl, flight)
  return flight
}

/**
 * Returns a `ws` `createConnection` adapter that tunnels `wss:` over the active
 * `NetworkProxyHooks` when a `PROXY` rule applies, or falls back to direct TLS
 * when `DIRECT` is returned. Returns `undefined` when no proxy hooks are active
 * or the address is not `wss:`.
 */
export function proxiedTlsConnection(
  address: string,
  signal?: AbortSignal,
  resolvedRule?: string,
): ClientOptions['createConnection'] | undefined {
  const current = hooks
  if (!current) return undefined
  const parsed = URL.parse(address)
  if (!parsed || parsed.protocol !== 'wss:') return undefined
  const targetHost = parsed.hostname.replace(/^\[|\]$/g, '')
  const targetPort = Number(parsed.port || 443)
  const tlsOptions: tls.ConnectionOptions = {
    servername: isIP(targetHost) ? undefined : targetHost,
    minVersion: 'TLSv1.2',
  }
  return ((_options: unknown, done: (error: Error | null, socket?: tls.TLSSocket) => void) => {
    void (async () => {
      try {
        if (signal?.aborted) throw new Error('Connection aborted.')
        const rule = resolvedRule ?? (await resolveProxyRule(address))
        if (signal?.aborted) throw new Error('Connection aborted.')
        if (rule) {
          const socket = await current.openTls(rule, targetHost, targetPort, tlsOptions, signal)
          if (signal?.aborted) {
            socket.destroy()
            throw new Error('Connection aborted.')
          }
          done(null, socket)
          return
        }
        const socket = tls.connect({ host: targetHost, port: targetPort, ...tlsOptions })
        done(null, socket)
      } catch (err) {
        done(err instanceof Error ? err : new Error('Proxy TLS connection failed.'))
      }
    })()
  }) as unknown as ClientOptions['createConnection']
}
