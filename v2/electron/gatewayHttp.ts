import { measured } from './stagedUpload'
import { GatewayConfigurationError } from '../vendor/hermes/node/gateway-client'
import { reachability, remoteProfileTarget } from './gatewayReachability'
import { execFile } from 'node:child_process'
import { record, string } from '../src/shared/identity'
import { bootstrap, gatewayBinding, localCommand, validProfile, withLocalGrantSlot } from './connection'
import type { Hermes } from './gateway'
import type { AuthenticatedFetch } from './remoteTransport'
import { refusal, type GatewayReason } from './gatewayReason'
import { revalidation } from './revalidation'

export type Purpose = 'native-http' | 'native-profile-create' | 'native-profile-registry'
export type BoundGateway = { origin: string; profile_id: string; instance_id: string }
export type HttpRequest = {
  profile: string
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  path: string
  body?: unknown
  query?: Record<string, string>
  purpose?: Purpose
  timeout?: number
  includeDefaultProfile?: boolean
  largeToolOutput?: boolean
  limit?: number
  current?: () => boolean
  /** Keep the gateway's own sentence about a refusal on the error, for services that explain themselves. */
  explain?: boolean
}
export type GatewayHttp = (request: HttpRequest) => Promise<Record<string, unknown>>
export type GatewayBytes = (request: HttpRequest, limit?: number) => Promise<Buffer>
export type GatewayUploadRequest = Omit<HttpRequest, 'body'> & {
  rawBody: Buffer
  contentType: string
  /** Follows the body as the connection takes it. */
  progress?: import('./stagedUpload').SentBytes
  signal?: AbortSignal
}
export type GatewayUpload = (request: GatewayUploadRequest) => Promise<Record<string, unknown>>

export const tooMuchData = 'The service returned too much data.'
export const unreadableResponse = 'The gateway returned an unreadable response.'
export class GatewayHttpError extends Error {
  reason?: GatewayReason
  constructor(
    readonly status: number,
    detail?: string,
  ) {
    super(
      detail ||
        (
          {
            401: 'Sign in to the gateway again.',
            403: 'This account cannot access this service.',
            404: 'This service is unavailable for the selected Bot.',
            409: 'The gateway is busy or the item has changed. Refresh before continuing.',
            422: 'Check the requested settings and try again.',
          } as Record<number, string>
        )[status] ||
        'Gateway service unavailable. Try again shortly.',
    )
  }
}

// The ticket channel is the official gateway CLI. The same profile, owner
// instance and loopback origin must still own the visible chat. A ticket
// cannot be replayed on another request or sent to a redirect.
export function ticketResponse(stdout: string, expected: BoundGateway) {
  try {
    const lines = stdout.trim().split('\n')
    if (lines.length !== 2) throw Error()
    const [hello, answer] = lines.map((s) => record(JSON.parse(s)))
    const endpoint = record(hello.endpoint)
    const origin = new URL(string(endpoint.api_origin))
    if (
      hello.type !== 'hello' ||
      hello.protocol !== 1 ||
      endpoint.profile_id !== expected.profile_id ||
      endpoint.instance_id !== expected.instance_id ||
      origin.origin !== expected.origin ||
      !['http:', 'https:'].includes(origin.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname) ||
      !origin.port ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash ||
      origin.pathname !== '/' ||
      answer.id !== 1 ||
      answer.ok !== true ||
      !/^[\x21-\x7e]{1,8192}$/.test(string(answer.ticket))
    )
      throw Error()
    return string(answer.ticket)
  } catch {
    throw new GatewayHttpError(
      0,
      'The gateway changed or cannot issue a local service ticket. Reconnect and check its version.',
    )
  }
}
const ticketBootstrap = `
import contextlib, os, sys
from pathlib import Path
root = Path(sys.argv.pop(1))
base = Path(sys.argv.pop(1))
profile = sys.argv.pop(1)
sys.path.insert(0, str(root))
with contextlib.redirect_stdout(sys.stderr):
    try:
        from pm.environments import activate_dependencies
        activate_dependencies(root)
    except ImportError:
        import hermes_bootstrap  # noqa: F401
    os.environ["HERMES_HOME"] = str(base)
    from hermes_cli.main import main
sys.argv = ["hermes", "--profile", profile, "gateway", "tickets", "--serve"]
main()
`
function ticketError(err: unknown) {
  const info = err as { code?: unknown; killed?: unknown; signal?: unknown; name?: unknown }
  const code = typeof info?.code === 'string' ? info.code : undefined
  if (code === 'ENOENT')
    return new GatewayHttpError(0, 'Install Hermes Agent or set HQ_BOT_HERMES to the path of the Hermes CLI.')
  if (
    info?.killed === true ||
    info?.signal === 'SIGTERM' ||
    info?.signal === 'SIGKILL' ||
    code === 'ETIMEDOUT' ||
    info?.name === 'TimeoutError'
  )
    return new GatewayHttpError(0, 'Hermes took too long to issue a local service ticket. Try again shortly.')
  return new GatewayHttpError(0, 'Update Hermes to a version with gateway tickets, then reconnect.')
}
function runTicketProcess(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  owner: BoundGateway,
  purpose: Purpose | 'interactive',
) {
  return new Promise<string>((resolve, reject) => {
    let settled = false
    const done = (err?: unknown, ticket?: string) => {
      if (settled) return
      settled = true
      if (err !== undefined) reject(err)
      else resolve(ticket!)
    }
    const child = execFile(
      bin,
      args,
      { env, cwd, timeout: 16000, maxBuffer: 65536, windowsHide: true },
      (err, out) => {
        if (err) return done(err)
        try {
          done(undefined, ticketResponse(out, owner))
        } catch (e) {
          done(e)
        }
      },
    )
    child.stdin?.once('error', (err) => done(err))
    child.stdin?.end(JSON.stringify({ id: 1, purpose }) + '\n')
  })
}
// Protocol 1 does not negotiate multi-request support. Keep the one-shot
// exchange even when several reads share the same connection setup.
export async function localTicket(
  profile: string,
  owner: BoundGateway,
  purpose: Purpose | 'interactive',
  signal?: AbortSignal,
) {
  return withLocalGrantSlot(async () => {
    const { bin, cwd, env } = localCommand()
    try {
      return await runTicketProcess(
        bin,
        ['--profile', profile, 'gateway', 'tickets', '--serve'],
        env,
        cwd,
        owner,
        purpose,
      )
    } catch (err) {
      if (err instanceof GatewayHttpError) throw err
      const code =
        typeof (err as NodeJS.ErrnoException | undefined)?.code === 'string'
          ? (err as NodeJS.ErrnoException).code
          : undefined
      if (code === 'ENOENT' && !process.env.HQ_BOT_HERMES) {
        const fast = bootstrap(profile)
        if (fast) {
          try {
            return await runTicketProcess(
              fast.python,
              ['-I', '-c', ticketBootstrap, fast.root, fast.base, profile],
              { ...env, HERMES_HOME: fast.base },
              cwd,
              owner,
              purpose,
            )
          } catch (fallbackErr) {
            if (fallbackErr instanceof GatewayHttpError) throw fallbackErr
            throw ticketError(fallbackErr)
          }
        }
      }
      throw ticketError(err)
    }
  }, signal)
}
export async function responseBytes(
  response: Response,
  limit: number,
  progress?: (received: number, total?: number) => void,
) {
  const oversized = Number(response.headers.get('content-length')) > limit
  if (!response.ok || response.redirected || oversized) {
    await response.body?.cancel().catch(() => {})
    if (response.ok && !response.redirected) throw new GatewayHttpError(0, tooMuchData)
    throw new GatewayHttpError(response.ok ? 0 : response.status)
  }
  if (response.status === 204) return Buffer.alloc(0)
  const reader = response.body?.getReader()
  if (!reader) throw new GatewayHttpError(0)
  const chunks: Uint8Array[] = []
  let count = 0
  // A compressed answer's length is not the file's.
  const length = response.headers.get('content-encoding') ? 0 : Number(response.headers.get('content-length'))
  const total = length > 0 ? length : undefined
  progress?.(0, total)
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    count += value.byteLength
    progress?.(count, total)
    if (count > limit) {
      await reader.cancel().catch(() => {})
      throw new GatewayHttpError(0, tooMuchData)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}
export async function responseJSON(response: Response, limit = 2 * 1024 * 1024) {
  const data = await responseBytes(response, limit)
  if (response.status === 204) return {}
  try {
    const result = JSON.parse(data.toString('utf8'))
    if (!result || typeof result !== 'object') throw Error()
    return Array.isArray(result) ? { items: result } : record(result)
  } catch {
    throw new GatewayHttpError(0, unreadableResponse)
  }
}
// Internal client only. Each IPC exposes a typed operation, never a URL,
// header, ticket, HTTP verb or unfiltered service response from the renderer.
export function gatewayHttp(hermes: Hermes, remote?: AuthenticatedFetch): GatewayHttp {
  return (q) =>
    gatewayRequest(hermes, remote, q, (r) =>
      responseJSON(r, q.limit ?? (q.largeToolOutput ? 8 * 1024 * 1024 + 65536 : undefined)),
    )
}
export function gatewayBytes(hermes: Hermes, remote?: AuthenticatedFetch): GatewayBytes {
  return (q, limit = 25 * 1024 * 1024) => gatewayRequest(hermes, remote, q, (r) => responseBytes(r, limit))
}
export function gatewayUpload(hermes: Hermes, remote?: AuthenticatedFetch): GatewayUpload {
  return ({ rawBody, contentType, progress, signal, ...q }) =>
    gatewayRequest(hermes, remote, q, (r) => responseJSON(r), false, {
      body: rawBody,
      contentType,
      progress,
      signal,
    })
}
export function captureDownload(hermes: Hermes, remote?: AuthenticatedFetch) {
  return (profile: string, sid: string, path: string) =>
    gatewayRequest(
      hermes,
      remote,
      {
        profile,
        path: '/api/fs/download',
        includeDefaultProfile: true,
        query: { session_id: sid, path },
      },
      (r) => responseBytes(r, 8 * 1024 * 1024),
    )
}
// Only the isolated dashboard host can request a manifest asset. No caller
// headers, tickets, cookies, redirects or raw gateway errors cross this bridge.
export function dashboardTransport(hermes: Hermes, remote?: AuthenticatedFetch) {
  return (route: import('./dashboard').PageRoute) =>
    gatewayRequest(
      hermes,
      remote,
      route.request,
      async (response) => {
        // Only this one fact about a refused request crosses: the server has no route for the plugin at all.
        if (route.kind === 'api' && response.status === 404)
          throw Object.assign(new GatewayHttpError(404), {
            routeMissing: missingRoute(await opening(response)),
          })
        return {
          status: response.status,
          type: response.headers.get('content-type')?.split(';')[0] || '',
          data: await responseBytes(response, route.kind === 'asset' ? 12 * 1024 * 1024 : 8 * 1024 * 1024),
        }
      },
      route.kind === 'asset',
    )
}
/** The first few kilobytes of a refused answer. The rest is never read. */
async function opening(response: Response) {
  const reader = response.body?.getReader()
  let text = ''
  const decoder = new TextDecoder()
  while (reader && text.length < 4096) {
    const { value, done } = await reader.read()
    if (done) return text
    text += decoder.decode(value, { stream: true })
  }
  await reader?.cancel().catch(() => {})
  return text
}
/** The web server's own bare "Not Found", not a plugin saying that something isn't there. */
export function missingRoute(body: string) {
  try {
    return string(record(JSON.parse(body)).detail).trim() === 'Not Found'
  } catch {
    return !body.trim()
  }
}
// Only share the readiness probe. Never retain a ticket, its promise, or
// the result of a service operation (even a GET may be an action check).
const connecting = new WeakMap<object, { profile: string; id: number | undefined; ready: Promise<void> }>()
async function gatewayRequest<T>(
  hermes: Hermes,
  remote: AuthenticatedFetch | undefined,
  {
    profile,
    method = 'GET',
    path,
    query,
    body,
    purpose = 'native-http',
    timeout = 25000,
    includeDefaultProfile,
    current,
    explain,
  }: HttpRequest,
  read: (response: Response) => Promise<T>,
  asset = false,
  raw?: {
    body: Buffer
    contentType: string
    progress?: import('./stagedUpload').SentBytes
    signal?: AbortSignal
  },
): Promise<T> {
  if (
    !validProfile(profile) ||
    !path.startsWith(asset ? '/dashboard-plugins/' : '/api/') ||
    /[?#\\\x00-\x20]/.test(path) ||
    new URL(path, 'https://app.invalid').pathname !== path ||
    (query && 'profile' in query)
  )
    throw Error('Invalid gateway operation.')
  const changed = () => new GatewayHttpError(0, 'The connection changed. Reopen this page.')
  if (current && !current()) throw changed()
  // Never spawn a cold per-profile WebSocket for a remote HTTP read on a real
  // Hermes instance; keep legacy `{ client }` mocks on their per-Bot client gates.
  const hasPeek = typeof hermes.peekClient === 'function'
  const client = remote && hasPeek ? undefined : hermes.client(profile)
  const reachTarget =
    remote && hasPeek ? (hermes.peekClient(profile) ?? remoteProfileTarget(remote, profile)) : client!
  const note = method === 'GET' ? reachability(reachTarget).admit() : undefined
  if (note === 'offline')
    throw new GatewayHttpError(0, 'The gateway is offline. Reconnect or try again shortly.')
  if (note === 'stall')
    throw new GatewayHttpError(0, 'The gateway is taking too long to respond. Try again shortly.')
  const params = new URLSearchParams(query)
  if (!asset && (includeDefaultProfile || profile !== 'default')) params.set('profile', profile)
  const route = path + (params.size ? '?' + params.toString() : '')
  const headers: Record<string, string> = { accept: asset ? '*/*' : 'application/json' }
  if (raw) headers['content-type'] = raw.contentType
  else if (body !== undefined) headers['content-type'] = 'application/json'
  const init: import('./requestAdmission').GuardedRequestInit = {
    current,
    method,
    headers,
    body: raw ? new Uint8Array(raw.body) : body === undefined ? undefined : JSON.stringify(body),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  }
  if (raw?.signal) init.signal = AbortSignal.any([raw.signal, init.signal!])
  if (raw?.progress)
    Object.assign(init, { body: measured(raw.body, raw.progress, raw.signal), duplex: 'half' })
  // Only the parsed lists. Files and raw bytes are always read in full.
  const saved = remote && method === 'GET' && !asset && !raw ? revalidation(remote, route) : undefined
  const kept = saved?.kept(route)
  if (kept) headers['if-none-match'] = kept.tag
  const receive = async (response: Response) => {
    if (saved && [401, 403].includes(response.status)) saved.clear()
    if (kept && response.status === 304) {
      note?.(200)
      return JSON.parse(kept.text) as T
    }
    if (explain && !response.ok) {
      const reason = await refusal(response)
      throw Object.assign(new GatewayHttpError(response.status, reason.message), { reason })
    }
    const result = await read(response)
    saved?.save(route, response.headers.get('etag'), result)
    note?.(response.status)
    return result
  }
  let sent = !!remote
  try {
    if (remote) return await receive(await remote(route, init))
    const localClient = client!
    const id = hermes.connectionId(profile)
    const check = () => {
      if (init.signal?.aborted)
        throw new GatewayHttpError(0, 'The gateway is taking too long to respond. Try again shortly.')
      if (hermes.connectionId(profile) !== id || (current && !current())) throw changed()
    }
    if (!gatewayBinding.has(localClient)) {
      let probe = connecting.get(localClient)
      if (!probe || probe.id !== id || probe.profile !== profile) {
        const ready: Promise<void> = localClient
          .request('plugins.list', {}, 20000)
          .then(() => {})
          .finally(() => {
            if (connecting.get(localClient)?.ready === ready) connecting.delete(localClient)
          })
        probe = { profile, id, ready }
        connecting.set(localClient, probe)
      }
      await probe.ready
      check()
    }
    const owner = gatewayBinding.get(localClient)
    if (!owner) throw new GatewayHttpError(0, 'Connect to this Bot first.')
    headers['x-hermes-gateway-ticket'] = await localTicket(profile, owner, purpose)
    // Hermes can take seconds to issue a ticket on a busy Mac, and that has its own limit.
    // The request gets its full time, and a slow ticket is not a slow gateway.
    init.signal = AbortSignal.timeout(timeout)
    check()
    if (owner !== gatewayBinding.get(localClient) || hermes.client(profile) !== localClient) throw changed()
    sent = true
    return await receive(await fetch(owner.origin + route, init))
  } catch (e) {
    // A rejected sign-in can be raised by token renewal before there is an
    // HTTP response. Do not let offline readers treat it as a network outage.
    if (remote && e instanceof GatewayConfigurationError) throw new GatewayHttpError(401)
    if (e instanceof GatewayHttpError) {
      if (e.status) note?.(e.status)
      throw e
    }
    if (sent)
      note?.(
        init.signal?.aborted || (e instanceof Error && e.name === 'TimeoutError') ? 'timeout' : 'unreachable',
      )
    throw new GatewayHttpError(0, 'The gateway could not confirm the request. Refresh to check the result.')
  }
}
