import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
} from 'node:crypto'
import WebSocket from 'ws'
import { pluginChallenge } from './claw/consent'
import pkg from '../package.json' with { type: 'json' }
import { record, string } from '../src/shared/identity'
import { proxiedTlsConnection } from './networkProxy'
import { pinnedConnection } from './openClawTrust'
import { certificatePin, OpenClawError, openClawAddress } from '../src/shared/openClaw'
export { OpenClawError, openClawAddress }

// This type stays in Electron. One key per account, including retries of a pending pairing.
export type OpenClawCredentials = {
  privateKey: string
  tlsFingerprint?: string
  token?: string
  password?: string
  bootstrapToken?: string
  deviceToken?: string
  scopes?: string[]
  management?: true
}

type Hello = {
  type: 'hello-ok'
  protocol: 4
  server: Record<string, unknown>
  controlUi?: string
  features: Record<string, unknown>
  policy: Record<string, unknown>
  auth: { role: 'operator'; method?: string; scopes?: string[] }
}
type Callbacks = {
  onCredentials?(credentials: OpenClawCredentials): void
  onReady?(hello: Hello): void
  onEvent?(event: string, payload: unknown, seq?: number): void
  onGap?(): void
  onClose?(error: OpenClawError): void
}

function identity(encoded: string) {
  if (typeof encoded !== 'string' || encoded.length !== 64) throw invalidCredentials()
  const key = createPrivateKey({ format: 'der', type: 'pkcs8', key: Buffer.from(encoded, 'base64url') })
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    key.export({ format: 'der', type: 'pkcs8' }).toString('base64url') !== encoded
  )
    throw invalidCredentials()
  const publicKey = createPublicKey(key).export({ format: 'jwk' }).x!
  const id = createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex')
  return { key, publicKey, id }
}

function terminalError(code: string, message: string) {
  return Object.assign(new OpenClawError(code, message), { retryable: false as const, nonRetryable: true as const })
}

function invalidCredentials() {
  return terminalError('INVALID_CREDENTIALS', 'Check the OpenClaw sign-in details and try again.')
}

function secret(value: unknown, allowPipe = false): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= 16384 &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    (allowPipe || !value.includes('|'))
  )
}

const chatScopes = ['operator.read', 'operator.write', 'operator.approvals', 'operator.questions']
export const clientCapabilities = ['agent-kind', 'tool-events', 'approvals', 'exec-approvals', 'terminal-offset-seq',
  'usage-refreshing', 'skill-curator-live-inventory', 'terminal-session-metadata', 'terminal-upload-path-style']
const managementScopes = [...chatScopes,'operator.admin']
const deviceScopes = [...chatScopes, 'operator.sessions.read', 'operator.sessions.write', 'operator.pairing']
const sameScopes = (a?: string[], b?: string[]) =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((s) => b.includes(s)) && b.every((s) => a.includes(s)))

export function isOpenClawCredentials(value: unknown): value is OpenClawCredentials {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { privateKey, token, password, bootstrapToken, deviceToken, scopes } = value as OpenClawCredentials
  const tokens = [token, bootstrapToken, deviceToken].filter((v) => v !== undefined)
  const suppliedCount = tokens.length + (password !== undefined ? 1 : 0)
  if(value && 'management' in value && value.management!==true && value.management!==undefined)return false
  const allowed=(value as OpenClawCredentials).management?[...deviceScopes,'operator.admin']:deviceScopes
  if (
    suppliedCount > 1 ||
    !tokens.every((v) => secret(v, false)) ||
    (password !== undefined && !secret(password, true))
  )
    return false
  if (
    scopes !== undefined &&
    (!deviceToken ||
      !Array.isArray(scopes) ||
      scopes.length > allowed.length ||
      !scopes.every((scope) => allowed.includes(scope)))
  )
    return false
  try {
    identity(privateKey)
    const pin = (value as OpenClawCredentials).tlsFingerprint
    if (pin !== undefined && certificatePin(pin) !== pin) return false
    return true
  } catch {
    return false
  }
}

export function openClawDeviceId(credentials: OpenClawCredentials) {
  return identity(credentials.privateKey).id
}

export function createOpenClawCredentials(
  input: {
    privateKey?: string
    tlsFingerprint?: string
    token?: string
    password?: string
    bootstrapToken?: string
    management?: boolean
  } = {},
): OpenClawCredentials {
  const privateKey =
    input.privateKey ??
    generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
  const { token, password, bootstrapToken } = input
  const credentials = {
    privateKey,
    token,
    password,
    bootstrapToken,
    ...(input.management===true?{management:true as const}:{}),
    ...(input.tlsFingerprint !== undefined ? { tlsFingerprint: certificatePin(input.tlsFingerprint) } : {}),
  }
  if (!isOpenClawCredentials(credentials)) throw invalidCredentials()
  return credentials
}

function connectParams(credentials: OpenClawCredentials, challenge: Record<string, unknown>) {
  const nonce = typeof challenge.nonce === 'string' ? challenge.nonce.trim() : ''
  const signedAt = challenge.ts
  const now = Date.now()
  if (
    !nonce ||
    nonce.length > 4096 ||
    /[|\x00-\x1f]/.test(nonce) ||
    typeof signedAt !== 'number' ||
    !Number.isSafeInteger(signedAt) ||
    signedAt < now - 300000 ||
    signedAt > now + 300000
  )
    throw terminalError(
      'BAD_CHALLENGE',
      'OpenClaw sent an invalid sign-in challenge. Check the gateway and its clock.',
    )

  const { privateKey, token, password, bootstrapToken, deviceToken, scopes = credentials.management?managementScopes:chatScopes } = credentials
  const { key, id, publicKey } = identity(privateKey)
  const client = {
    id:
      process.platform === 'darwin'
        ? 'openclaw-macos'
        : process.platform === 'linux'
          ? 'openclaw-linux'
          : 'gateway-client',
    displayName: 'HQ',
    version: pkg.version,
    mode: 'ui',
    platform: process.platform,
    deviceFamily: 'desktop',
  }
  const role = 'operator'
  // Protocol 4 uses the v3 device proof. Passwords do not participate in the signed payload.
  const proof = [
    'v3',
    id,
    client.id,
    client.mode,
    role,
    scopes.join(','),
    signedAt,
    token ?? deviceToken ?? bootstrapToken ?? '',
    nonce,
    client.platform,
    client.deviceFamily,
  ].join('|')
  const signature = sign(null, Buffer.from(proof), key).toString('base64url')
  return {
    minProtocol: 4,
    maxProtocol: 4,
    client,
    role,
    scopes,
    caps: clientCapabilities,
    device: { id, publicKey, nonce, signedAt, signature },
    auth:
      token || password || bootstrapToken || deviceToken
        ? { token, password, bootstrapToken, deviceToken }
        : undefined,
  }
}

// Errors may be shown in chat or during sign-in. Never display a raw server error, close reason or URL.
function gatewayError(rawError: unknown, connecting: boolean) {
  const error = record(rawError)
  const detail = record(error.details)
  const code = detail?.code ?? error?.code
  const retryable = error.retryable === true || detail.retryable === true
  const rawRetryAfter = error.retryAfterMs ?? detail.retryAfterMs
  const retryAfterMs =
    typeof rawRetryAfter === 'number' && Number.isSafeInteger(rawRetryAfter) && rawRetryAfter > 0
      ? Math.min(rawRetryAfter, 60000)
      : undefined
  const reason =
    typeof detail.reason === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(detail.reason)
      ? detail.reason
      : undefined
  if (!connecting && detail.state === 'rebuilding')
    return new OpenClawError('WIKI_REBUILDING', 'The wiki is rebuilding. Refresh in a moment.')
  if (!connecting && detail.state === 'compile-required')
    return new OpenClawError('WIKI_COMPILE', 'Open Wiki tools and compile the vault first.')
  if(!connecting&&code==='SESSION_COMPANION_BUSY')return new OpenClawError(code,'A side question is already in progress.')
  if (code === 'PAIRING_REQUIRED' || error?.code === 'NOT_PAIRED') {
    const id = detail?.requestId ?? detail?.pairingRequestId
    const safe =
      typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) && id.toLowerCase() !== 'latest'
    const pairing = terminalError(
      'PAIRING_REQUIRED',
      'Review and approve this device' +
        (safe ? ' (request ' + id + ')' : '') +
        ' in OpenClaw, then try again.',
    )
    return safe ? Object.assign(pairing, { requestId: id }) : pairing
  }
  if (code === 'AUTH_RATE_LIMITED' || error?.code === 'RATE_LIMITED')
    return terminalError('RATE_LIMITED', 'OpenClaw is limiting requests. Wait a moment and try again.')
  if (error?.code === 'UNAVAILABLE' || code === 'UNAVAILABLE') {
    if (reason === 'startup-sidecars')
      return new OpenClawError(
        'UNAVAILABLE',
        'OpenClaw is still starting its plugins. Wait a moment and try again.',
        { retryable: true, retryAfterMs, reason },
      )
    return new OpenClawError(
      'UNAVAILABLE',
      retryable
        ? 'OpenClaw is temporarily busy or reloading. Wait a moment and try again.'
        : 'This OpenClaw feature is temporarily unavailable. Try again in a moment.',
      { retryable, retryAfterMs, reason },
    )
  }
  if (
    code === 'AUTH_SCOPE_MISMATCH' ||
    code === 'OPERATOR_ACCESS_DENIED' ||
    (!connecting && error?.code === 'FORBIDDEN')
  )
    return terminalError('FORBIDDEN', 'Check this device’s chat permissions in OpenClaw.')
  if (code === 'PROTOCOL_MISMATCH' || code === 'PROTOCOL_VERSION_MISMATCH' || detail?.expectedProtocol)
    return protocolError()
  if (code === 'AUTH_BOOTSTRAP_TOKEN_INVALID' || code === 'BOOTSTRAP_TOKEN_INVALID')
    return terminalError(
      'BOOTSTRAP_TOKEN_INVALID',
      'This setup code is invalid, expired or already used. Get a new code from OpenClaw.',
    )
  if (code === 'DEVICE_TOKEN_REQUIRED')
    return terminalError(
      'DEVICE_TOKEN_REQUIRED',
      'OpenClaw requires a paired device token. Sign in again to reconnect.',
    )
  if (code === 'INVALID_CREDENTIALS') return invalidCredentials()
  if (
    [code, error?.code].some(
      (c) => typeof c === 'string' && /^(?:AUTH_|UNAUTHORIZED|FORBIDDEN|DEVICE_AUTH_)/.test(c),
    )
  )
    return terminalError(
      'UNAUTHORIZED',
      'OpenClaw refused this sign-in. Check your token, password or paired device.',
    )
  if (connecting) {
    return terminalError(
      'CONNECT_FAILED',
      'Couldn’t sign in. Check that this address serves an OpenClaw gateway.',
    )
  }
  if (
    error?.code === 'UNKNOWN_METHOD' ||
    (error?.code === 'INVALID_REQUEST' &&
      typeof error.message === 'string' &&
      /^unknown method/i.test(error.message))
  )
    return new OpenClawError('UNKNOWN_METHOD', 'This OpenClaw gateway doesn’t support that action.')
  if (error?.code === 'INVALID_REQUEST' || error?.code === 'INVALID_PARAMS')
    return new OpenClawError('INVALID_REQUEST', 'OpenClaw couldn’t accept this request.')
  return new OpenClawError('REQUEST_FAILED', 'OpenClaw couldn’t complete this request.')
}
// A configuration can be saved even though the gateway could not load it.
function requestError(rawError: unknown) {
  const error = gatewayError(rawError, false)
  const { details, data } = record(rawError)
  return [details, data].some((part) => record(part).persistedConfig === true)
    ? Object.assign(error, { persistedConfig: true }) : error
}

function protocolError() {
  return terminalError('PROTOCOL_MISMATCH', 'HQ needs an OpenClaw gateway that supports protocol 4.')
}

function connectionLost() {
  return new OpenClawError('CONNECTION_LOST', 'The connection to OpenClaw was interrupted.')
}

const tlsCertCodes = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
])
const localNetCodes = new Set(['EHOSTUNREACH', 'EPERM', 'ENETUNREACH', 'EHOSTDOWN'])
const dnsCodes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME'])

function inspectSocketError(err: unknown, depth = 0): { code?: string; message?: string } {
  if (!err || typeof err !== 'object' || depth > 4) return {}
  const e = err as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown }
  const code = typeof e.code === 'string' && e.code ? e.code : undefined
  const message = typeof e.message === 'string' && e.message ? e.message : undefined
  if (code) return { code, message }
  if (e.cause) {
    const nested = inspectSocketError(e.cause, depth + 1)
    if (nested.code) return nested
  }
  if (Array.isArray(e.errors)) {
    for (const item of e.errors) {
      const nested = inspectSocketError(item, depth + 1)
      if (nested.code) return nested
    }
  }
  return { message }
}

export function classifyOpenClawConnectError(err: unknown, address: string): OpenClawError {
  if (err instanceof OpenClawError) return err
  const { code, message = '' } = inspectSocketError(err)
  if (code && tlsCertCodes.has(code)) {
    if (code === 'ERR_TLS_CERT_ALTNAME_INVALID')
      return new OpenClawError(
        'CONNECT_FAILED',
        'Could not verify the OpenClaw TLS certificate because its hostname does not match this address. Use Check certificate to pin it, or check the address.',
      )
    return new OpenClawError(
      'CONNECT_FAILED',
      'Could not verify the OpenClaw TLS certificate. Use Check certificate to pin it, or trust its CA in macOS Keychain Access.',
    )
  }
  if (
    address.startsWith('wss://') &&
    (code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
      code === 'ERR_SSL_PACKET_LENGTH_TOO_LONG' ||
      (code === 'EPROTO' && /wrong version number|packet length too long|http request/i.test(message)))
  )
    return new OpenClawError(
      'CONNECT_FAILED',
      'Could not connect over wss:// — this port does not appear to speak TLS. Check the OpenClaw port and TLS setting.',
    )
  if (code && localNetCodes.has(code))
    return new OpenClawError(
      'CONNECT_FAILED',
      'Could not reach the OpenClaw gateway. On Mac, allow HQ in System Settings → Privacy & Security → Local Network, and check your network or VPN.',
    )
  if (code === 'ECONNREFUSED')
    return new OpenClawError(
      'CONNECT_FAILED',
      'OpenClaw refused the connection. Check that the OpenClaw gateway is running and the port is open.',
    )
  if (code && dnsCodes.has(code))
    return new OpenClawError(
      'CONNECT_FAILED',
      'Could not find the OpenClaw gateway host. Check the address, DNS, VPN or Tailscale.',
    )
  if (code === 'ETIMEDOUT')
    return new OpenClawError('TIMEOUT', 'OpenClaw didn’t respond. Check the gateway address and try again.')
  const statusMatch = /Unexpected server response:\s*(\d{3})/i.exec(message)
  if (statusMatch) {
    const status = Number(statusMatch[1])
    if (status >= 300 && status < 400)
      return new OpenClawError(
        'CONNECT_FAILED',
        'A sign-in page is in front of this OpenClaw gateway. If it uses Cloudflare Access, enter its service token.',
      )
    if (status === 401 || status === 403)
      return new OpenClawError(
        'CONNECT_FAILED',
        'OpenClaw or a proxy refused the WebSocket upgrade. Check your sign-in details or access proxy.',
      )
    if (status === 404)
      return new OpenClawError(
        'CONNECT_FAILED',
        'No OpenClaw WebSocket endpoint was found at this address. Check the URL and path.',
      )
  }
  return gatewayError(undefined, true)
}

function idempotentReadMethod(method: string) {
  return (
    method === 'chat.history' ||
    method === 'health' ||
    method === 'status' ||
    /(?:\.(?:list|get|status|inspect|snapshot|options|defaults|schema|search|diff))$/.test(method)
  )
}

const interactiveReadMethods = new Set([
  'chat.history',
  'agents.list',
  'models.list',
  'commands.list',
  'last-heartbeat',
  'question.get',
  'sessions.companion.state',
])

const extraBackgroundMethods = new Set([
  'sessions.usage',
  'usage.cost',
  'logs.tail',
  'cron.runs',
  'system-presence',
  'diagnostics.lanes',
  'diagnostics.stability',
  'approval.history',
  'plugins.uiDescriptors',
  'plugins.catalog.browse',
  'mcp.app.discover',
  'worktrees.branches',
  'wiki.overview',
  'logbook.timeline',
  'doctor.memory.dreamDiary',
])

// Bulk scans and background panel polls stay in a bounded lane so interactive
// sends, aborts, approvals and chat opens are never stalled behind them.
function isBackgroundMethod(method: string) {
  if (interactiveReadMethods.has(method)) return false
  return extraBackgroundMethods.has(method) || idempotentReadMethod(method)
}

const MAX_BACKGROUND_INFLIGHT = 4

function limit(value: unknown, fallback: number, maximum: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? Math.min(maximum, value)
    : fallback
}

type Pending = {
  method: string
  background: boolean
  progress?: (detail:string)=>void
  resolve(payload: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

type QueuedBackground = {
  dispatch: () => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

// The owner drives reconnection and session recovery. An interrupted write is never replayed here.
export class OpenClawTransport {
  private readonly address: string
  private current: OpenClawCredentials
  private verification?: AbortController
  private socket?: WebSocket
  private opening?: Promise<Hello>
  private rejectConnect?: (error: Error) => void
  private hello?: Hello
  private timer?: NodeJS.Timeout
  private pending = new Map<string, Pending>()
  private backgroundInFlight = 0
  private backgroundQueue: QueuedBackground[] = []

  constructor(
    address: string,
    credentials: OpenClawCredentials,
    private readonly callbacks: Callbacks = {},
    /** Sent with the handshake only, for a proxy in front of the gateway. */
    private readonly headers: Record<string, string> = {},
  ) {
    this.address = openClawAddress(address)
    if (Object.keys(headers).length && !this.address.startsWith('wss://')) throw invalidCredentials()
    if (!isOpenClawCredentials(credentials)) throw invalidCredentials()
    const { privateKey, token, password, bootstrapToken, deviceToken, scopes } = credentials
    if (credentials.tlsFingerprint && !this.address.startsWith('wss://')) throw invalidCredentials()
    this.current = {
      privateKey,
      token,
      password,
      bootstrapToken,
      deviceToken,
      scopes: scopes?.slice(),
      ...(credentials.management?{management:true}:{}),
      ...(credentials.tlsFingerprint ? { tlsFingerprint: credentials.tlsFingerprint } : {}),
    }
  }

  get credentials() {
    return structuredClone(this.current)
  }

  get ready() {
    return !!this.hello && this.socket?.readyState === WebSocket.OPEN
  }

  connect(): Promise<Hello> {
    if (this.opening) return this.opening
    if (this.ready) return Promise.resolve(this.hello!)
    this.close()
    let socket: WebSocket
    try {
      this.verification = new AbortController()
      const createConnection = this.current.tlsFingerprint
        ? pinnedConnection(this.address, this.current.tlsFingerprint, this.verification.signal)
        : proxiedTlsConnection(this.address, this.verification.signal)
      socket = new WebSocket(this.address, {
        ...(createConnection ? { createConnection } : {}),
        headers: this.headers,
        followRedirects: false,
        perMessageDeflate: false,
        handshakeTimeout: 30000,
        maxPayload: 64 << 20,
      })
    } catch {
      return Promise.reject(gatewayError(undefined, true))
    }
    this.socket = socket
    this.opening = new Promise((resolve, reject) => {
      this.rejectConnect = reject
      const fail = (error: OpenClawError) => {
        if (this.socket === socket) this.disconnect(error)
      }
      this.timer = setTimeout(
        () =>
          fail(
            new OpenClawError('TIMEOUT', 'OpenClaw didn’t respond. Check the gateway address and try again.'),
          ),
        30000,
      )
      const lost = () => fail(this.hello ? connectionLost() : gatewayError(undefined, true))
      socket.on('error', (e) => {
        if (e instanceof OpenClawError) fail(e)
        else fail(this.hello ? connectionLost() : classifyOpenClawConnectError(e, this.address))
      })
      socket.on('close', lost)
      let connectId: string | undefined
      let sequence: number | undefined
      socket.on('message', (data) => {
        if (this.socket !== socket) return
        try {
          const frame = record(JSON.parse(data.toString()))
          if (!connectId) {
            if (frame?.type !== 'event' || frame.event !== 'connect.challenge') throw protocolError()
            connectId = randomUUID()
            const params = connectParams(this.current, record(frame.payload))
            socket.send(JSON.stringify({ type: 'req', id: connectId, method: 'connect', params }), (err) => {
              if (err) lost()
            })
            return
          }
          if (!this.hello) {
            if (frame?.type !== 'res' || frame.id !== connectId) throw protocolError()
            if (frame.ok !== true) throw gatewayError(frame.error, true)
            const hello = this.accept(record(frame.payload))
            clearTimeout(this.timer)
            const interval = limit(hello.policy.tickIntervalMs, 30000, 120000)
            this.timer = setTimeout(lost, 2 * interval)
            this.hello = hello
            this.rejectConnect = undefined
            this.opening = undefined
            resolve(hello)
            this.callbacks.onReady?.(hello)
            return
          }
          if (frame.type === 'res' && typeof frame.id === 'string') {
            const call = this.pending.get(frame.id)
            if (!call) return
            // An invalid acknowledgement must never turn an uncertain send into a retryable refusal.
            if (typeof frame.ok !== 'boolean') throw connectionLost()
            this.timer?.refresh()
            this.pending.delete(frame.id)
            clearTimeout(call.timer)
            if (call.background) this.releaseBackground()
            if (frame.ok === true) call.resolve(frame.payload)
            else call.reject(pluginChallenge(call.method,frame.error) ?? requestError(frame.error))
          } else if (
            frame?.type === 'event' &&
            typeof frame.event === 'string' &&
            frame.event !== 'connect.challenge'
          ) {
            this.timer?.refresh()
            const seq =
              typeof frame.seq === 'number' && Number.isSafeInteger(frame.seq) && frame.seq >= 0
                ? frame.seq
                : undefined
            if (seq !== undefined && sequence !== undefined) {
              if (seq <= sequence) return
              if (seq > sequence + 1) {
                // Keep a terminal result, discard incomplete deltas and rebuild from history on reconnect.
                const { state } = record(frame.payload)
                if (
                  frame.event === 'chat' &&
                  typeof state === 'string' &&
                  ['final', 'aborted', 'error'].includes(state)
                )
                  this.callbacks.onEvent?.(frame.event, frame.payload, seq)
                this.callbacks.onGap?.()
                lost()
                return
              }
            }
            sequence = seq ?? sequence
            if(frame.event==='plugins.install.progress'){
              const {requestId,stage,status}=record(frame.payload)
              const pending=typeof requestId==='string'?this.pending.get(requestId):undefined
              if(pending?.method==='plugins.install'){
                const labels=[stage,status].filter((s):s is string=>typeof s==='string'&&/^[a-z][a-z0-9 ._-]{0,59}$/i.test(s))
                pending.progress?.(labels.join(' · ')||'Installing plugin…')
              }
              return
            }
            this.callbacks.onEvent?.(frame.event, frame.payload, seq)
          }
        } catch (error) {
          fail(error instanceof OpenClawError ? error : this.hello ? connectionLost() : protocolError())
        }
      })
    })
    return this.opening
  }

  private accept(payload: Record<string, unknown>): Hello {
    const auth = record(payload.auth)
    if (
      payload?.type !== 'hello-ok' ||
      payload.protocol !== 4 ||
      (auth?.role != null && auth.role !== 'operator')
    )
      throw protocolError()
    // Distinguish a legacy hello without scopes from an explicitly empty grant.
    // Even an owner token stays limited to chat unless the device explicitly opted into management.
    // Multi-role setup can return additional credentials. Only the operator
    // entry belongs to this client. Explicit live scopes always take precedence.
    const operators = Array.isArray(auth.deviceTokens)
      ? auth.deviceTokens.map(record).filter((entry) => entry.role === 'operator')
      : []
    const operator = operators.length === 1 ? operators[0] : undefined
    const token = auth.deviceToken ?? operator?.deviceToken
    const granted = auth.scopes === undefined && auth.deviceTokens !== undefined
      ? operator?.scopes ?? []
      : auth.scopes
    if (granted !== undefined && (!Array.isArray(granted) || granted.some((s) => typeof s !== 'string' || !s)))
      throw protocolError()
    const scopes =
      granted === undefined
        ? this.current.scopes
        : granted.includes('operator.admin')
          ? this.current.management ? managementScopes : chatScopes
          : deviceScopes.filter((scope) => granted.includes(scope))
    const management=this.current.management&&scopes?.includes('operator.admin')
    const nextToken = secret(token) ? token : this.current.deviceToken
    const scopesChanged = granted !== undefined && !sameScopes(scopes, this.current.scopes)
    const managementChanged = Boolean(this.current.management) !== Boolean(management)
    if (secret(nextToken) && (nextToken !== this.current.deviceToken || (this.current.deviceToken && (scopesChanged || managementChanged)))) {
      const next = {
        privateKey: this.current.privateKey,
        deviceToken: nextToken,
        ...(management?{management:true as const}:{}),
        ...(this.current.tlsFingerprint ? { tlsFingerprint: this.current.tlsFingerprint } : {}),
        ...(scopes ? { scopes } : {}),
      }
      try {
        this.callbacks.onCredentials?.(structuredClone(next))
      } catch {
        throw terminalError(
          'SAVE_FAILED',
          'HQ couldn’t save the OpenClaw sign-in. Unlock Keychain and try again.',
        )
      }
      this.current = next
    }
    return {
      server: record(payload.server),
      controlUi: string(payload.controlUiUrl) || string(record(payload.server).controlUiUrl) || undefined,
      features: record(payload.features),
      policy: record(payload.policy),
      auth: { role: 'operator', ...(string(auth.method) ? { method: string(auth.method).slice(0, 60) } : {}), scopes },
      type: 'hello-ok',
      protocol: 4,
    }
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000,
    progress?: (detail:string)=>void,
  ): Promise<T> {
    const startedAt = Date.now()
    try {
      return await this.sendRequest<T>(method, params, timeoutMs, progress)
    } catch (error) {
      // Only retry pure read RPCs once when the gateway reports startup plugin loading.
      // Never replay mutations, sends, aborts or tool invocations.
      if (
        error instanceof OpenClawError &&
        error.code === 'UNAVAILABLE' &&
        error.retryable &&
        error.reason === 'startup-sidecars' &&
        idempotentReadMethod(method)
      ) {
        const socket = this.socket
        const delayMs = Math.min(Math.max(error.retryAfterMs ?? 250, 50), 2000)
        const remaining = timeoutMs - (Date.now() - startedAt) - delayMs
        if (this.ready && socket && remaining > 500) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, delayMs)
            t.unref?.()
          })
          if (this.ready && this.socket === socket)
            return this.sendRequest<T>(method, params, Math.max(500, timeoutMs - (Date.now() - startedAt)), progress)
        }
      }
      throw error
    }
  }

  private releaseBackground() {
    while (this.backgroundQueue.length && this.ready) {
      const next = this.backgroundQueue.shift()!
      clearTimeout(next.timer)
      // Hand off the active slot directly so backgroundInFlight stays exact across microtasks.
      next.dispatch()
      return
    }
    this.backgroundInFlight = Math.max(0, this.backgroundInFlight - 1)
  }

  private async sendRequest<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000,
    progress?: (detail:string)=>void,
  ): Promise<T> {
    if (!this.ready || !this.socket)
      throw new OpenClawError('NOT_CONNECTED', 'Reconnect to OpenClaw and try again.')
    const background = isBackgroundMethod(method)
    const startedAt = Date.now()
    if (background) {
      if (this.backgroundInFlight < MAX_BACKGROUND_INFLIGHT) {
        this.backgroundInFlight++
      } else {
        await new Promise<void>((resolve, reject) => {
          const entry: QueuedBackground = {
            dispatch: () => resolve(),
            reject,
            timer: setTimeout(() => {
              const idx = this.backgroundQueue.indexOf(entry)
              if (idx >= 0) this.backgroundQueue.splice(idx, 1)
              reject(new OpenClawError('TIMEOUT', 'OpenClaw didn’t confirm the request in time.'))
            }, timeoutMs),
          }
          entry.timer.unref?.()
          this.backgroundQueue.push(entry)
        })
        const remaining = timeoutMs - (Date.now() - startedAt)
        if (remaining <= 0) {
          this.releaseBackground()
          throw new OpenClawError('TIMEOUT', 'OpenClaw didn’t confirm the request in time.')
        }
        timeoutMs = remaining
      }
    }
    const socket = this.socket
    if (!this.ready || !socket) {
      if (background) this.releaseBackground()
      throw new OpenClawError('NOT_CONNECTED', 'Reconnect to OpenClaw and try again.')
    }
    const id = randomUUID()
    const message = JSON.stringify({ type: 'req', id, method, params })
    const bytes = Buffer.byteLength(message)
    const { maxPayload, maxBufferedBytes } = this.hello?.policy ?? {}
    if (bytes > limit(maxPayload, 25 << 20, 64 << 20)) {
      if (background) this.releaseBackground()
      throw new OpenClawError('TOO_LARGE', 'This request exceeds the OpenClaw gateway size limit.')
    }
    if (socket.bufferedAmount + bytes > limit(maxBufferedBytes, 50 << 20, 128 << 20)) {
      if (background) this.releaseBackground()
      throw new OpenClawError('BUSY', 'OpenClaw is still receiving data. Wait a moment and try again.')
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          if (background) this.releaseBackground()
          reject(new OpenClawError('TIMEOUT', 'OpenClaw didn’t confirm the request in time.'))
        }
      }, timeoutMs)
      // The gateway may close the socket immediately after rotating this Mac's grant.
      // Persist it in the response handler, before any listeners can start a reconnect.
      const selfRotation = method === 'device.token.rotate' && params.role === 'operator' &&
        params.deviceId === openClawDeviceId(this.current)
      const target = params.deviceId
      this.pending.set(id, { timer, method, background, progress, resolve: (value) => {
        if (method !== 'device.token.rotate') return resolve(value as T)
        const { token, ...receipt } = record(value)
        if (selfRotation) {
          if (receipt.tokenDelivery !== 'in-band' || receipt.role !== 'operator' ||
            (receipt.deviceId != null && receipt.deviceId !== target) || !secret(token))
            return reject(terminalError('ROTATION_FAILED','OpenClaw did not return a valid grant for this Mac. Check its pairing.'))
          let nextScopes = this.current.scopes
          let nextManagement = this.current.management
          if (receipt.scopes !== undefined) {
            if (!Array.isArray(receipt.scopes) || receipt.scopes.some((s) => typeof s !== 'string' || !s))
              return reject(terminalError('ROTATION_FAILED','OpenClaw did not return a valid grant for this Mac. Check its pairing.'))
            const returned = receipt.scopes as string[]
            const allowed = nextScopes ?? (nextManagement ? managementScopes : chatScopes)
            const effective = returned.includes('operator.admin')
              ? (nextManagement ? managementScopes : chatScopes)
              : deviceScopes.filter((s) => returned.includes(s))
            nextScopes = effective.filter((s) => allowed.includes(s))
            nextManagement = nextManagement && nextScopes.includes('operator.admin') ? true : undefined
          }
          const next: OpenClawCredentials = {
            privateKey:this.current.privateKey, deviceToken:token,
            ...(nextScopes ? {scopes:nextScopes} : {}),
            ...(nextManagement ? {management:true} : {}),
            ...(this.current.tlsFingerprint ? {tlsFingerprint:this.current.tlsFingerprint} : {}),
          }
          try { this.callbacks.onCredentials?.(structuredClone(next)) }
          catch { return reject(terminalError('SAVE_FAILED','HQ couldn’t save the new device grant. Sign in again.')) }
          this.current=next
        }
        resolve(receipt as T)
      },reject })
      socket.send(message, (error) => {
        if (error && this.socket === socket) this.disconnect(connectionLost())
      })
    })
  }

  close() {
    this.disconnect(connectionLost(), false)
  }

  private disconnect(error: OpenClawError, notify = true) {
    const connected = !!this.hello
    const socket = this.socket
    this.verification?.abort()
    this.verification = undefined
    this.socket = undefined
    this.hello = undefined
    this.opening = undefined
    clearTimeout(this.timer)
    this.rejectConnect?.(error)
    this.rejectConnect = undefined
    for (const call of this.pending.values()) {
      clearTimeout(call.timer)
      call.reject(connectionLost())
    }
    this.pending.clear()
    this.backgroundInFlight = 0
    for (const queued of this.backgroundQueue.splice(0)) {
      clearTimeout(queued.timer)
      queued.reject(connectionLost())
    }
    socket?.terminate()
    if (connected && notify) this.callbacks.onClose?.(error)
  }
}
