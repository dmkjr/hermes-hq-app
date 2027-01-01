import { createHash, randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { WebSocket, createWebSocketStream } from 'ws'
import { PrivateRecord, type SecureCipher } from '../privateRecord'

// The relay has no Mac key or certificate. The phone's pinned TLS connection runs
// inside the byte stream. The separate registration secret never goes to a phone.
type Registration = { domain: string; secret: string }
const valid = (v: unknown): v is Registration => {
  const r = v as Registration
  return typeof r?.domain === 'string' && typeof r.secret === 'string' && /^[0-9a-f]{64}$/.test(r.secret)
}
export function relayDomain(domain = '') {
  return domain.length <= 180 && !/(?:^|\.)(?:local|ts\.net)$/.test(domain) && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) ? domain : ''
}
export type RelayDial = (url: string, secret: string) => WebSocket
const connect: RelayDial = (url, secret) => new WebSocket(url, {
  headers: { Authorization: 'Bearer ' + secret }, perMessageDeflate: false, maxPayload: 512 * 1024,
  handshakeTimeout: 10_000, followRedirects: false,
})

export class RemoteAccess {
  private readonly saved: PrivateRecord<Registration>
  private control?: WebSocket
  private peers = new Set<WebSocket>()
  private retry?: NodeJS.Timeout
  private attempt = 0
  private online = false
  private secret = ''
  private active = false
  constructor(private readonly domain: string, file: string, cipher: SecureCipher,
              private readonly accept: (socket: Duplex) => void, private readonly changed: () => void,
              private readonly dial: RelayDial = connect) {
    if (!relayDomain(domain)) throw Error('Invalid relay domain')
    this.saved = new PrivateRecord(file, cipher, valid)
  }
  get state() {
    return !this.secret ? 'off' as const : this.online ? 'online' as const : 'waiting' as const
  }
  get route() {
    if (!this.secret) return
    const id = createHash('sha256').update(this.secret).digest('hex').slice(0, 32)
    return 'hq-' + id + '.' + this.domain + ':443'
  }
  start() {
    if (this.active) return
    const saved = this.saved.read()
    this.active = true
    if (saved?.domain === this.domain) {
      this.secret = saved.secret
      this.open()
    }
  }
  enable(on: boolean) {
    if (on) {
      if (this.secret) return
      const secret = randomBytes(32).toString('hex')
      this.saved.write({ domain: this.domain, secret })
      this.secret = secret
      if (this.active) this.open()
    } else {
      this.secret = ''
      this.close()
      this.saved.clear()
    }
    this.changed()
  }
  stop() {
    this.active = false
    this.close()
  }
  private close() {
    clearTimeout(this.retry)
    this.online = false
    const previous = this.control
    this.control = undefined
    previous?.terminate()
    for (const socket of this.peers) socket.terminate()
    this.peers.clear()
  }
  private open() {
    if (!this.active || !this.secret || this.control) return
    const address = 'wss://control.' + this.domain + '/v1/'
    const ws = this.control = this.dial(address + 'listen', this.secret)
    let last = Date.now()
    const health = setInterval(() => {
      if (Date.now() - last > 60_000) ws.terminate()
    }, 15_000)
    health.unref()
    ws.on('ping', () => { last = Date.now() })
    ws.on('error', () => ws.terminate())
    ws.on('message', (data, binary) => {
      if (ws !== this.control || binary || data.toString().length > 64) return
      const id = data.toString()
      if (id === 'ready') {
        this.online = true
        this.attempt = 0
        this.changed()
        return
      }
      if (!this.online || !/^[a-f0-9]{32}$/.test(id) || this.peers.size >= 16) return
      const socket = this.dial(address + 'join/' + id, this.secret)
      this.peers.add(socket)
      socket.on('error', () => socket.terminate())
      socket.once('close', () => this.peers.delete(socket))
      socket.once('open', () => {
        if (!this.active || this.control !== ws || !this.peers.has(socket)) return socket.terminate()
        const stream = createWebSocketStream(socket)
        this.accept(stream)
      })
    })
    ws.on('close', () => {
      clearInterval(health)
      if (ws !== this.control) return
      this.close()
      this.changed()
      this.retry = setTimeout(() => this.open(), Math.min(30_000, 1000 * 2 ** this.attempt++))
      this.retry.unref()
    })
  }
}
