// Two loopback listeners behind HAProxy. Control connections terminate at the edge.
// The phone's TLS session goes all the way through to the paired Mac.
import { createServer as http } from 'node:http'
import { createServer as tcp } from 'node:net'
import { createHash, randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { createWebSocketStream, WebSocketServer } from 'ws'

const magic = Buffer.from('0d0a0d0a000d0a515549540a', 'hex')
// The only metadata used for routing is a public hostname passed by HAProxy.
// Reject unknown headers, duplicate names and everything except TCP over IPv4/v6.
function route(header, domain) {
  if (!header.subarray(0, 12).equals(magic) || header[12] !== 0x21) return
  if (header[13] !== 0x11 && header[13] !== 0x21) return
  let key
  for (let at = header[13] === 0x11 ? 28 : 52; at < header.length;) {
    if (at + 3 > header.length) return
    const next = at + 3 + header.readUInt16BE(at + 1)
    if (next > header.length) return
    if (header[at] === 0xee) {
      const host = header.toString('utf8', at + 3, next).toLowerCase()
      if (key || !/^hq-[0-9a-f]{32}\./.test(host) || host.slice(36) !== domain) return
      key = host.slice(3, 35)
    }
    at = next
  }
  return key
}

export function makeRelay(domain) {
  const live = new Map()
  const api = http({ maxHeaderSize: 4096, headersTimeout: 5000 }, (_, res) => res.writeHead(404).end())
  const server = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false, clientTracking: false })
  api.maxConnections = 12000
  api.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const secret = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '')?.[1]
    if (!secret || req.headers.origin !== undefined) return socket.destroy()
    const key = createHash('sha256').update(secret).digest('hex').slice(0, 32)
    const id = /^\/v1\/join\/([a-f0-9]{32})$/.exec(req.url)?.[1]
    if (id) {
      const account = live.get(key)
      const dest = account?.waiting.get(id)
      if (!dest || dest.destroyed) return socket.destroy()
      account.waiting.delete(id)
      server.handleUpgrade(req, socket, head, (ws) => {
        dest.setTimeout(0)
        const data = createWebSocketStream(ws)
        dest.on('close', () => ws.terminate())
        data.on('error', () => dest.destroy())
        data.on('close', () => dest.destroy())
        dest.pipe(data).pipe(dest)
      })
      return
    }
    if (req.url !== '/v1/listen' || live.size >= 4096 || live.has(key)) return socket.destroy()
    server.handleUpgrade(req, socket, head, (ws) => {
      const account = { ws, waiting: new Map(), phones: new Set(), alive: true }
      live.set(key, account)
      ws.on('message', () => ws.terminate())
      ws.on('error', () => ws.terminate())
      ws.on('pong', () => { account.alive = true })
      ws.on('close', () => {
        live.delete(key)
        for (const phone of account.phones) phone.destroy()
      })
      ws.send('ready')
    })
  })
  const timer = setInterval(() => {
    for (const account of live.values()) {
      if (!account.alive) account.ws.terminate()
      else { account.alive = false; account.ws.ping() }
    }
  }, 20_000)
  timer.unref()
  api.on('close', () => clearInterval(timer))

  const phones = tcp((phone) => {
    phone.on('error', () => phone.destroy())
    phone.setTimeout(10_000, () => phone.destroy())
    let header = Buffer.alloc(0)
    const read = (bytes) => {
      header = Buffer.concat([header, bytes])
      if (header.length < 16) return
      const size = 16 + header.readUInt16BE(14)
      if (size > 1024) return phone.destroy()
      if (header.length < size) return
      phone.pause()
      phone.off('data', read)
      const account = live.get(route(header.subarray(0, size), domain))
      if (!account || account.phones.size >= 16 || account.waiting.size >= 3 || account.ws.readyState !== 1) return phone.destroy()
      if (header.length > size) phone.unshift(header.subarray(size))
      const id = randomBytes(16).toString('hex')
      account.phones.add(phone)
      account.waiting.set(id, phone)
      phone.on('close', () => { account.waiting.delete(id); account.phones.delete(phone) })
      account.ws.send(id)
    }
    phone.on('data', read)
  })
  phones.maxConnections = 8192
  return { api, phones }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const domain = process.env.HQ_PHONE_RELAY
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(domain)) throw Error('Set HQ_PHONE_RELAY to the relay domain.')
  const { api, phones } = makeRelay(domain)
  api.listen(8341, '127.0.0.1')
  phones.listen(8342, '127.0.0.1')
}
