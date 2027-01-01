import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { record } from '../../src/shared/identity'
import { HostError } from './types'

const digest = (secret: string) => createHash('sha256').update(secret).digest()

/** The shared secret only ever travels inward. Store its verifier outside workflow and run JSON. */
export function webhookVerifier(secret: unknown) {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_.~-]{32,128}$/.test(secret))
    throw new HostError('INVALID_REQUEST', 'Use a random webhook token of 32 to 128 letters and digits.')
  return digest(secret).toString('hex')
}

/** No public listener, URL credentials, redirects, browser requests or arbitrary callback destinations. */
export class WorkflowWebhook {
  private server?: Server
  constructor(
    private readonly verifier: (id: string) => string | undefined,
    private readonly accept: (id: string, eventId: unknown, text: unknown) => void,
    private readonly port = 18937,
  ) {}

  get listening() { return !!this.server?.listening }
  url(id: string) {
    const address = this.server?.address()
    return 'http://127.0.0.1:' + (address && typeof address !== 'string' ? address.port : this.port) + '/workflows/' + id
  }

  set(on: boolean) {
    if (!on) {
      this.server?.close()
      this.server?.closeAllConnections()
      this.server = undefined
    } else if (!this.server) {
      const server = createServer({ maxHeaderSize: 4096, requestTimeout: 10_000, headersTimeout: 5000 }, (req, res) => {
        res.setHeader('Connection', 'close')
        void this.post(req, res).catch(() => res.writeHead(400).end())
      })
      this.server = server
      server.maxConnections = 12
      server.setTimeout(10_000)
      server.on('error', () => { if (this.server === server) this.set(false) })
      server.listen(this.port, '127.0.0.1').unref()
    }
  }

  private async post(req: IncomingMessage, res: ServerResponse) {
    const id = /^\/workflows\/([a-f0-9-]{36})$/.exec(req.url ?? '')?.[1]
    const token = /^Bearer ([A-Za-z0-9_.~-]{32,128})$/.exec(req.headers.authorization ?? '')?.[1]
    const expected = id && this.verifier(id)
    if (!id || !expected || !token || req.headers.origin || req.method !== 'POST' ||
        !timingSafeEqual(Buffer.from(expected, 'hex'), digest(token))) return res.writeHead(401).end()
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return res.writeHead(415).end()
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 64 * 1024) return res.writeHead(413).end()
      chunks.push(chunk)
    }
    const { eventId, text } = record(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    // A pause, token rotation or disconnect while reading the body wins.
    if (expected !== this.verifier(id)) return res.writeHead(401).end()
    try {
      this.accept(id, eventId, text)
      res.writeHead(202).end()
    } catch (error) {
      res.writeHead(error instanceof HostError && error.code === 'INVALID_REQUEST' ? 400 : 503).end()
    }
  }
}
