import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { record, string } from '../../../src/shared/identity'
import type { ChannelAPI } from './api'
import { discordMessage, invalid, slackMessage, telegramMessage, whatsappMessages, type Account, type Incoming } from './messages'

type Receive = (message: Incoming) => void
export type Listener = {
  signal: AbortSignal
  receive: Receive
  ready(): void
  retrying(): void
}
export type OpenSocket = (url: string) => WebSocket
const openSocket: OpenSocket = url => new WebSocket(url, { handshakeTimeout: 15000, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false })
const gateway = 'wss://gateway.discord.gg/?v=10&encoding=json'

/** One connection. On disconnect request a fresh Slack URL or identify again with Discord. */
export function socket(url: string, account: Account, { signal, receive, ready }: Listener, open = openSocket) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const ws = open(url)
    let seq: number | null = null, acknowledged = true, identified = false, alive = true
    let beat: NodeJS.Timeout | undefined
    const end = () => {
      if (!alive) return
      alive = false
      clearTimeout(beat)
      clearInterval(watch)
      signal.removeEventListener('abort', end)
      ws.terminate()
      if (signal.aborted) resolve()
      else reject(invalid())
    }
    const opened = Date.now()
    let last = opened
    const watch = setInterval(() => {
      if (Date.now() - last > 75000 || (!identified && Date.now() - opened > 20000)) return end()
      if (ws.readyState === WebSocket.OPEN) ws.ping()
    }, 15000)
    const send = (payload: unknown) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload))
    }
    const heartbeat = () => {
      acknowledged = false
      send({ op: 1, d: seq })
    }
    ws.on('error', end).on('close', end).on('pong', () => { last = Date.now() })
    signal.addEventListener('abort', end, { once: true })
    ws.on('message', data => {
      if (!alive) return
      last = Date.now()
      try {
        const packet = record(JSON.parse(data.toString()))
        if (account.provider === 'slack') {
          if (packet.type === 'disconnect') return end()
          if (packet.type === 'hello') { identified = true; ready() }
          const event = identified && slackMessage(account, packet)
          if (event) receive(event)
          if (packet.envelope_id) send({ envelope_id: packet.envelope_id })
          return
        }
        if (typeof packet.s === 'number') seq = packet.s
        if (packet.op === 7 || packet.op === 9) return end()
        if (packet.op === 11) acknowledged = true
        if (packet.op === 1) heartbeat()
        if (packet.op === 10) {
          const interval = Number(record(packet.d).heartbeat_interval)
          if (beat || !(interval >= 1000 && interval <= 120000)) return end()
          const tick = () => {
            if (!acknowledged) return end()
            heartbeat()
            beat = setTimeout(tick, interval)
          }
          beat = setTimeout(tick, Math.random() * interval)
          // GUILD_MESSAGES, DIRECT_MESSAGES, MESSAGE_CONTENT. No member or presence data.
          send({ op: 2, d: { token: account.token, intents: 512 | 4096 | 32768,
            properties: { os: process.platform, browser: 'HQ', device: 'HQ' } } })
        }
        if (packet.op === 0 && packet.t === 'READY') {
          if (record(record(packet.d).user).id !== account.account) return end()
          identified = true
          ready()
        }
        const event = identified && discordMessage(account, packet)
        if (event) receive(event)
      } catch { end() }
    })
  })
}

function challenge(account: Account, query: URLSearchParams) {
  const code = query.get('hub.challenge')
  if (!account.verifyToken || query.get('hub.mode') !== 'subscribe' || query.get('hub.verify_token') !== account.verifyToken ||
      !code || !/^[\w-]{1,256}$/.test(code)) throw invalid()
  return code
}
/** Meta signs the raw request bytes. Check those before decoding anything in the payload. */
export function verifiedMessages(account: Account, signature: string, raw: Buffer) {
  if (!account.appSecret || !/^sha256=[a-f0-9]{64}$/.test(signature)) throw invalid()
  const wanted = createHmac('sha256', account.appSecret).update(raw).digest()
  if (!timingSafeEqual(wanted, Buffer.from(signature.slice(7), 'hex'))) throw invalid()
  return whatsappMessages(account, JSON.parse(raw.toString('utf8')))
}
export async function webhook(account: Account, receive: Receive, req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'text/plain')
  try {
    const url = new URL(req.url ?? '', 'http://127.0.0.1')
    if (url.pathname !== '/whatsapp') throw invalid()
    if (req.method === 'GET') return res.end(challenge(account, url.searchParams))
    if (req.method !== 'POST') throw invalid()
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 1024 * 1024) throw invalid()
      chunks.push(chunk)
    }
    const messages = verifiedMessages(account, string(req.headers['x-hub-signature-256']), Buffer.concat(chunks))
    try { messages.forEach(receive) } catch { return res.writeHead(503).end() }
    res.end('OK')
  } catch { res.writeHead(403).end() }
}

function whatsapp(account: Account, { signal, ready, receive }: Listener) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
      void webhook(account, receive, req, res)
    })
    server.maxConnections = 16
    server.on('error', () => reject(invalid()))
    server.once('close', resolve)
    server.listen({ port: 18936, host: '127.0.0.1', signal }, ready)
  })
}

/** A stop cancels long polls, open sockets, webhook handling and retry delays. */
export async function listen(api: ChannelAPI, account: Account, listener: Listener) {
  const { signal, receive, retrying } = listener
  let offset: number | undefined, failures = 0
  const ready = () => { failures = 0; listener.ready() }
  while (!signal.aborted) {
    try {
      switch (account.provider) {
        case 'slack':
          await socket(await api.socketURL(account.appToken!, signal), account, { ...listener, ready })
          break
        case 'discord':
          await socket(gateway, account, { ...listener, ready })
          break
        case 'whatsapp':
          await whatsapp(account, { ...listener, ready })
          break
        case 'telegram': {
          const updates = await api.updates(account.token, signal, offset)
          ready()
          for (const update of updates) {
            const id = record(update).update_id
            if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw invalid()
            const event = telegramMessage(update)
            if (event) receive(event)
            offset = id + 1
          }
          continue
        }
      }
    } catch {
      if (signal.aborted) return
      retrying()
    }
    await sleep(Math.min(120000, 5000 * 2 ** failures++), undefined, { signal }).catch(() => {})
  }
}
