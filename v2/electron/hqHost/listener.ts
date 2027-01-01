import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { createServer as createHTTP, type IncomingMessage, type Server as HTTPServer } from 'node:http'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { createSecureContext, TLSSocket, type SecureContext } from 'node:tls'
import { WebSocketServer, type WebSocket } from 'ws'
import type { HQHost } from './host'
import { phoneEvent, phoneEvents } from './phoneRules'
import { dedicatedAddress, dedicatedCaller, mayCall, type Interfaces, type PhoneKind, type Phones } from './phones'
import { HostError, type Fields, type HostDeps, type Principal } from './types'

export const phonePort = 18931
const MiB = 1024 * 1024
export const doorLimits = {
  /** Before a phone has signed in. */
  signInBytes: 64 * 1024,
  signInMs: 10_000,
  waiting: 8,
  waitingPerAddress: 3,
  failsPerMinute: 10,
  /** After that. */
  message: 64 * MiB,
  unread: 16 * MiB,
  socketsPerPhone: 4,
  callsPerMinute: 240,
  sendsPerMinute: 20,
  pingMs: 20_000,
  tickMs: 30_000,
}
export type DoorDeps = {
  host: Pick<HQHost, 'hello' | 'request' | 'listen'>
  phones: Phones
  identity: { key: string; cert: string }
  port: number
  /** Only this Mac itself can call. For a simulator that runs on it. */
  loopback?: boolean
  dedicated?: { address: string; platform: NodeJS.Platform }
  now(): number
  interfaces(): Interfaces
  /** The `phone` of a hello, as it is now. */
  info(): Fields
  log: NonNullable<HostDeps['log']>
  limits?: Partial<typeof doorLimits>
}

type Refusal = { code: string; message: string; details?: Fields; retryAfterMs?: number }
/** One caller, from the first byte on. */
type Caller = {
  raw: Duplex
  remote?: boolean
  address: string
  socket?: WebSocket
  timer?: NodeJS.Timeout
  nonce: string
  ts: number
  /** Set once it has signed in. */
  phone?: string
  principal?: Principal
  off?: () => void
  /** Pings without an answer. */
  missed: number
  seq: number
  gone?: true
}

const minute = 60_000
const text = (value: unknown, most = 512) => (typeof value === 'string' && value.length <= most ? value : '')
const row = (value: unknown): Fields => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {})
/** As the app writes it into what it signs. */
const plain = (value: string) => value.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase())
/** Raw Ed25519 public keys come without the header Node wants. */
const ed25519 = Buffer.from('302a300506032b6570032100', 'hex')

/** Counts what happened in the last minute. */
class Recent {
  private times: number[] = []
  constructor(private readonly most: number) {}
  /** How long to wait, or 0. */
  wait(now: number) {
    this.times = this.times.filter((at) => at > now - minute && at <= now)
    return this.times.length < this.most ? 0 : this.times[0] + minute - now
  }
  add(now: number) {
    this.times.push(now)
  }
  empty(now: number) {
    return !this.wait(now) && !this.times.length
  }
}

/**
 * The door for phones. It is a second way to the same host as the windows: it says who is calling and keeps limits, and
 * the host decides what a phone may do.
 */
/** What makes a Bot answer or fills the disk. A copy of a chat has a copy of each of its files. */
const sends = ['chat.send', 'chat.rewind', 'sessions.branch', 'tasks.attach']

export class PhoneDoor {
  private readonly limits: typeof doorLimits
  private readonly http: HTTPServer
  private readonly ws: WebSocketServer
  private readonly secure: SecureContext
  private server?: Server
  private timer?: NodeJS.Timeout
  /** Oldest first. */
  private readonly callers = new Set<Caller>()
  private readonly bySocket = new WeakMap<Duplex, Caller>()
  private readonly fails = new Map<string, Recent>()
  private readonly calls = new Map<string, { all: Recent; sends: Recent }>()
  private told = ''

  constructor(private readonly deps: DoorDeps) {
    this.limits = { ...doorLimits, ...deps.limits }
    this.secure = createSecureContext({ key: deps.identity.key, cert: deps.identity.cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' })
    // It never listens by itself: it only reads the first request of a socket that is encrypted already.
    this.http = createHTTP({ maxHeaderSize: 8192 }, (request) => void request.socket.destroy())
    this.http.on('clientError', (_, socket) => void socket.destroy())
    this.http.on('upgrade', (request, socket, head) => this.upgrade(request, socket, head))
    // Without compression a small message can't unpack into a huge one.
    this.ws = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: this.limits.message, clientTracking: false })
    this.ws.on('wsClientError', (_, socket) => void socket.destroy())
  }

  /** Rejects with the system's own error, such as `EADDRINUSE`. */
  async open() {
    const { dedicated, interfaces, loopback } = this.deps
    if (dedicated && (!dedicated.address || dedicated.address !== dedicatedAddress(interfaces(), dedicated.platform)))
      throw new HostError('UNAVAILABLE', 'Turn on Tailscale on this computer and try again.')
    const host = dedicated ? dedicated.address : loopback ? '127.0.0.1' : '0.0.0.0'
    const server = createServer({ noDelay: true }, (socket) => this.call(socket))
    await new Promise<void>((done, fail) => {
      server.once('error', fail)
      server.listen({ host, port: this.deps.port, exclusive: true }, () => {
        server.off('error', fail)
        server.on('error', () => this.deps.log('phoneDoor', { ok: false }))
        done()
      })
    })
    this.server = server
    this.told = JSON.stringify(this.deps.info())
    this.timer = setInterval(() => this.tick(), this.limits.tickMs)
    this.timer.unref()
  }
  get dedicatedAddress() {
    return this.deps.dedicated?.address
  }
  get port() {
    return (this.server?.address() as AddressInfo | null | undefined)?.port ?? this.deps.port
  }
  close() {
    clearInterval(this.timer)
    this.hangUp()
    this.ws.close()
    this.server?.close()
    this.server = undefined
  }
  /** Closes every connection. Phones dial again at once. */
  hangUp() {
    for (const caller of [...this.callers]) this.end(caller)
  }
  /** The person removed this phone. Answers it still waits for never arrive. */
  drop(phone: string) {
    this.calls.delete(phone)
    for (const caller of [...this.callers]) if (caller.phone === phone) this.end(caller, 4001)
  }
  here(phone: string) {
    return [...this.callers].some((caller) => caller.phone === phone)
  }
  /** Tells every phone, but only when something is different. */
  changed() {
    const info = this.deps.info()
    const now = JSON.stringify(info)
    if (now === this.told) return
    this.told = now
    for (const caller of [...this.callers]) if (caller.phone) this.event(caller, 'hq.phone.info', this.info(caller, info))
  }
  /** Tells one phone, whose own rights changed. */
  tell(phone: string) {
    for (const caller of [...this.callers]) if (caller.phone === phone) this.event(caller, 'hq.phone.info', this.info(caller))
  }
  /** What a phone hears about this Mac, and whether it may use Bots with Full access. */
  private info(caller: Caller, info = this.deps.info()): Fields {
    return { ...info, full: caller.principal?.phone?.full === true }
  }
  private tick() {
    const now = this.deps.now()
    this.changed()
    for (const [address, recent] of this.fails) if (recent.empty(now)) this.fails.delete(address)
    for (const caller of [...this.callers]) if (caller.phone) this.event(caller, 'tick', { ts: now })
  }

  // -------------------------------------------------------- Before signing in

  private call(raw: Socket) {
    raw.on('error', () => raw.destroy())
    const address = raw.remoteAddress ?? ''
    const { dedicated, interfaces } = this.deps
    const allowed = dedicated
      ? dedicatedCaller(address, raw.localAddress, dedicated.address, interfaces(), dedicated.platform)
      : mayCall(address, raw.localAddress, interfaces())
    if (!allowed) return void raw.destroy()
    this.accept(raw, address, false)
  }
  /** Only the preconfigured relay can supply a stream. Run the very same pinned
   * TLS and device authentication as on Wi-Fi. No first pairing over a relay. */
  remote(raw: Duplex) {
    raw.on('error', () => raw.destroy())
    this.accept(raw, 'remote', true)
  }
  private accept(raw: Duplex, address: string, remote: boolean) {
    const caller: Caller = { raw, address, remote, nonce: '', ts: 0, missed: 0, seq: 0 }
    this.callers.add(caller)
    raw.once('close', () => this.end(caller))
    this.makeRoom()
    caller.timer = setTimeout(() => this.end(caller), this.limits.signInMs)
    caller.timer.unref()
    const socket = new TLSSocket(raw, { isServer: true, secureContext: this.secure })
    this.bySocket.set(socket, caller)
    socket.on('error', () => this.end(caller))
    socket.once('close', () => this.end(caller))
    socket.once('secure', () => {
      if (!caller.gone) this.http.emit('connection', socket)
    })
  }
  /** A new caller pushes out the oldest of whoever holds the most places, so nobody can fill them all and lock a phone out. */
  private makeRoom() {
    for (;;) {
      const waiting = new Map<string, Caller[]>()
      let all = 0
      for (const caller of this.callers) {
        if (caller.phone) continue
        all++
        waiting.set(caller.address, [...(waiting.get(caller.address) ?? []), caller])
      }
      const most = [...waiting.values()].reduce((a, b) => (b.length > a.length ? b : a), [])
      if (all <= this.limits.waiting && most.length <= this.limits.waitingPerAddress) return
      this.end(most[0])
    }
  }
  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const caller = this.bySocket.get(socket)
    // A page in a browser always names itself in `Origin`. The app never sends one.
    if (!caller || caller.gone || caller.socket || request.url !== '/' || 'origin' in request.headers) return void socket.destroy()
    let bytes = (socket as TLSSocket).bytesRead
    // Counted as it arrives: the limit of `ws` is for a whole message and stays the same for as long as the socket is open.
    const count = (chunk: Buffer) => {
      if (caller.phone) return void socket.off('data', count)
      bytes += chunk.length
      if (bytes > this.limits.signInBytes) this.end(caller)
    }
    socket.on('data', count)
    this.ws.handleUpgrade(request, socket, head, (ws) => {
      if (caller.gone) return ws.terminate()
      caller.socket = ws
      ws.on('error', () => this.end(caller))
      ws.on('close', () => this.end(caller))
      ws.on('pong', () => (caller.missed = 0))
      ws.on('message', (data, binary) => {
        if (caller.gone) return
        if (binary) return this.end(caller, 1003)
        void this.message(caller, data.toString())
      })
      caller.nonce = randomBytes(24).toString('base64url')
      caller.ts = this.deps.now()
      this.write(caller, { type: 'event', event: 'connect.challenge', payload: { nonce: caller.nonce, ts: caller.ts } })
    })
  }

  // ---------------------------------------------------------------- Messages

  private async message(caller: Caller, data: string) {
    let frame: Fields
    try {
      frame = row(JSON.parse(data))
    } catch {
      return this.end(caller, 1007)
    }
    const id = text(frame.id, 128)
    const method = text(frame.method, 128)
    if (frame.type !== 'req' || !id || !method) return this.end(caller, 1008)
    if (!caller.phone) {
      if (method !== 'connect') return this.end(caller, 1008)
      return this.connect(caller, id, row(frame.params))
    }
    const { phone, principal } = caller
    const slow = this.tooFast(phone, sends.includes(method))
    if (slow)
      return this.fail(caller, id, { code: 'RATE_LIMITED', message: 'Too many at once. Try again in a moment.', retryAfterMs: slow })
    try {
      const reply = method === 'hq.phone.info' ? this.info(caller) : await this.deps.host.request(method, row(frame.params), principal!)
      this.write(caller, { type: 'res', id, ok: true, payload: reply ?? {} })
    } catch (error) {
      const known = error instanceof HostError
      this.fail(caller, id, {
        code: known ? error.code : 'UNAVAILABLE',
        message: known ? error.message : 'HQ couldn’t do that. Try again.',
        ...(known && error.details ? { details: error.details } : {}),
      })
    }
  }
  private tooFast(phone: string, send: boolean) {
    const now = this.deps.now()
    const counts = this.calls.get(phone) ?? { all: new Recent(this.limits.callsPerMinute), sends: new Recent(this.limits.sendsPerMinute) }
    this.calls.set(phone, counts)
    const wait = Math.max(counts.all.wait(now), send ? counts.sends.wait(now) : 0)
    if (wait) return wait
    counts.all.add(now)
    if (send) counts.sends.add(now)
    return 0
  }

  /** The handshake of OpenClaw, which the app speaks already. */
  private connect(caller: Caller, id: string, params: Fields) {
    const signed = this.signature(caller, params)
    if ('code' in signed) return this.refuse(caller, id, signed)
    const caps = Array.isArray(params.caps) ? params.caps : []
    if (!caps.includes('hq-bots-1')) return this.refuse(caller, id, { code: 'HQ_UPDATE_REQUIRED', message: `Update HQ on this ${signed.kind}.` })
    const { phones } = this.deps
    try {
      if (signed.token) {
        const back = phones.signIn(signed.device, signed.token)
        if (back.ok) return this.welcome(caller, id, back.phone)
        // It keeps everything and tries again later.
        if (back.code === 'UNAVAILABLE') return this.refuse(caller, id, { code: back.code, message: 'Phones are turned off on your Mac.' }, false)
        return this.refuse(caller, id, {
          code: back.code,
          message: back.code === 'HQ_PHONE_REMOVED' ? 'This phone was removed on your Mac.' : 'Add this phone again with a new code from your Mac.',
        })
      }
      if (caller.remote) return this.refuse(caller, id, { code: 'HQ_PAIRING_REFUSED', message: 'Connect a phone on this network first.' })
      const answer = phones.useCode(signed.secret, signed.device, signed.kind)
      if (answer.ok) return this.welcome(caller, id, answer.phone, answer.token)
      if (answer.code === 'PAIRING_REQUIRED') {
        const { code, requestId, number } = answer
        // It is waiting for the person, and trying again is what it should do.
        return this.refuse(caller, id, { code, message: 'Allow this phone on your Mac.', details: { requestId, number } }, false)
      }
      return this.refuse(caller, id, {
        code: answer.code,
        message: answer.code === 'HQ_PAIRING_REFUSED' ? 'This phone wasn’t allowed on your Mac.' : 'This code no longer works. Show a new one on your Mac.',
      })
    } catch (error) {
      // The list of phones could not be read or saved. That is not the phone's fault, and nobody gets in.
      return this.refuse(caller, id, { code: 'UNAVAILABLE', message: error instanceof HostError ? error.message : 'HQ couldn’t do that. Try again.' }, false)
    }
  }
  /** Checks that the caller holds the key it names, and signed this very connection with it. */
  private signature(caller: Caller, params: Fields): { device: string; kind: PhoneKind; token: string; secret: string } | Refusal {
    const bad = (code: string, message = 'HQ couldn’t check this phone. Try again.'): Refusal => ({ code, message })
    const client = row(params.client)
    const device = row(params.device)
    const auth = row(params.auth)
    const [clientId, mode, role] = [text(client.id), text(client.mode), text(params.role)]
    const [platform, family] = [plain(text(client.platform)), plain(text(client.deviceFamily))]
    const scopes = Array.isArray(params.scopes) && params.scopes.length <= 32 ? params.scopes.map((one) => text(one)) : undefined
    const token = text(auth.deviceToken).trim()
    const secret = text(auth.bootstrapToken).trim()
    if (Number(params.minProtocol) > 4 || Number(params.maxProtocol) < 4)
      return bad('HQ_UPDATE_REQUIRED', 'Update HQ on this iPhone.')
    if (role !== 'operator' || !scopes || !token === !secret) return bad('AUTH_REQUIRED')
    if ([clientId, mode, platform, family, ...scopes].some((part) => /[|\p{Cc}]/u.test(part))) return bad('DEVICE_AUTH_INVALID')
    const key = Buffer.from(text(device.publicKey), 'base64url')
    if (key.length !== 32 || device.id !== createHash('sha256').update(key).digest('hex')) return bad('DEVICE_AUTH_DEVICE_ID_MISMATCH')
    if (device.nonce !== caller.nonce) return bad('DEVICE_AUTH_NONCE_MISMATCH')
    if (device.signedAt !== caller.ts) return bad('DEVICE_AUTH_SIGNATURE_EXPIRED')
    const said = ['v3', device.id, clientId, mode, role, scopes.join(','), caller.ts, token || secret, caller.nonce, platform, family].join('|')
    let good = false
    try {
      good = verify(null, Buffer.from(said), createPublicKey({ key: Buffer.concat([ed25519, key]), format: 'der', type: 'spki' }),
        Buffer.from(text(device.signature), 'base64url'))
    } catch {
      // Not a key at all.
    }
    if (!good) return bad('DEVICE_AUTH_SIGNATURE_INVALID')
    const kind = [family, client.modelIdentifier, client.displayName].some((part) => /ipad/i.test(text(part))) ? 'iPad' : 'iPhone'
    return { device: device.id as string, kind, token, secret }
  }
  /** Says why, then hangs up. After ten bad tries in a minute an address only hears that it must wait. */
  private refuse(caller: Caller, id: string, why: Refusal, counts = true) {
    const now = this.deps.now()
    if (counts) {
      const recent = this.fails.get(caller.address) ?? new Recent(this.limits.failsPerMinute)
      this.fails.set(caller.address, recent)
      const wait = recent.wait(now)
      if (wait) why = { code: 'AUTH_RATE_LIMITED', message: 'Too many tries. Wait a minute and try again.', retryAfterMs: wait }
      else recent.add(now)
    }
    this.deps.log('phoneSignIn', { ok: false, error: why.code })
    this.fail(caller, id, why)
    // The nonce was for one try.
    this.end(caller, 1008)
  }
  private welcome(caller: Caller, id: string, phone: string, deviceToken?: string) {
    const { host, phones } = this.deps
    const principal: Principal = {
      device: phone,
      scopes: new Set(['operator.read', 'operator.write', 'operator.approvals', 'operator.questions']),
      phone: phones.asHost(phone),
    }
    const hello = host.hello(randomUUID(), principal)
    const mine = [...this.callers].filter((one) => one.phone === phone)
    // Sockets left from a sleeping Mac or a lost network would otherwise lock the phone out.
    for (const old of mine.slice(0, Math.max(0, mine.length + 1 - this.limits.socketsPerPhone))) this.end(old, 4000)
    // Phones that are here already hear of a change now. This one gets it with its hello.
    this.changed()
    clearTimeout(caller.timer)
    caller.phone = phone
    caller.principal = principal
    caller.timer = setInterval(() => this.ping(caller), this.limits.pingMs)
    caller.timer.unref()
    phones.sawNow(phone)
    const info = this.info(caller)
    this.write(caller, {
      type: 'res', id, ok: true,
      payload: { ...hello, auth: { ...row(hello.auth), ...(deviceToken ? { deviceToken } : {}) }, phone: info },
    })
    if (caller.gone) return
    caller.off = host.listen((event, payload) => {
      if (phoneEvents.has(event)) this.event(caller, event, phoneEvent(event, payload))
      if (event === 'shutdown') this.end(caller, 1001)
    })
    this.deps.log('phoneSignIn', { ok: true })
  }
  private ping(caller: Caller) {
    if (caller.missed >= 2) return this.end(caller)
    caller.missed++
    caller.socket?.ping()
  }

  // ------------------------------------------------------------------- Sending

  private event(caller: Caller, event: string, payload: Fields) {
    this.write(caller, { type: 'event', event, payload, seq: ++caller.seq })
  }
  private fail(caller: Caller, id: string, { code, message, details, retryAfterMs }: Refusal) {
    this.write(caller, {
      type: 'res', id, ok: false,
      error: {
        code, message, details: { ...details, code, ...(retryAfterMs ? { retryAfterMs } : {}) },
        ...(retryAfterMs ? { retryable: true, retryAfterMs } : {}),
      },
    })
  }
  private write(caller: Caller, frame: Fields) {
    const { socket } = caller
    if (caller.gone || !socket || socket.readyState !== socket.OPEN) return
    // A phone that stopped reading must not fill this Mac's memory. It loads the chat again when it comes back.
    if (socket.bufferedAmount > this.limits.unread) return this.end(caller)
    socket.send(JSON.stringify(frame))
  }
  /** With a `code` the phone gets what was written and hears why. Without one the socket is simply cut. */
  private end(caller: Caller, code?: number) {
    if (caller.gone) return
    caller.gone = true
    this.callers.delete(caller)
    clearTimeout(caller.timer)
    caller.off?.()
    if (caller.phone) this.deps.phones.sawNow(caller.phone)
    const cut = () => {
      caller.socket?.terminate()
      caller.raw.destroy()
    }
    if (!code || !caller.socket) return cut()
    caller.socket.close(code)
    // Nobody gets to keep a socket open by not answering.
    setTimeout(cut, 2000).unref()
  }
}
