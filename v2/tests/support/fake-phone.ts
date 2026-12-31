import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { connect as dial, type TLSSocket } from 'node:tls'
import { WebSocket } from 'ws'
import { GatewayAccounts } from '../../electron/accounts'
import { HQHostService, type HQHostServiceDeps, type PhoneOptions } from '../../electron/hqHost/service'
import type { Driver, DriverEnd, RunInput } from '../../electron/hqHost/types'
import type { SecureCipher } from '../../electron/privateRecord'
import type { HQHostRequest } from '../../src/shared/hqHost'

type Fields = Record<string, unknown>
export type PhoneSetup = {
  url: string; host: string; port: number; tls: boolean; product: string; macId: string; macName: string; routes: string[]
  tlsFingerprint: string; bootstrapToken: string; expiresAtMs: number
}
export const readCode = (code: string) => JSON.parse(Buffer.from(code, 'base64url').toString()) as PhoneSetup

export class PhoneRefused extends Error {
  readonly code: string
  readonly details: Fields
  constructor(readonly error: Fields) {
    super(String(error.message))
    this.details = (error.details ?? {}) as Fields
    this.code = String(this.details.code ?? error.code)
  }
}

export type Dial = { host?: string; port: number; pin: string; origin?: string; path?: string }
/** Encrypts first and looks at the certificate before a word is said, as the app does. */
export async function secure({ host = '127.0.0.1', port, pin }: Dial) {
  const socket = await new Promise<TLSSocket>((done, fail) => {
    const socket = dial({ host, port, rejectUnauthorized: false, minVersion: 'TLSv1.3' }, () => done(socket))
    socket.once('error', fail)
    socket.once('close', () => fail(Error('closed')))
  })
  socket.on('error', () => {})
  const found = createHash('sha256').update(socket.getPeerX509Certificate()!.raw).digest('hex')
  if (found !== pin) {
    socket.destroy()
    throw Error('This is not the Mac of the code.')
  }
  return socket
}

/** One connection, speaking as the iPhone app does. */
export class PhoneLine {
  readonly events: { event: string; payload: Fields }[] = []
  /** What the Mac's last word was. */
  closed?: number
  challenge?: { nonce: string; ts: number }
  private readonly waiting = new Map<string, { done(value: Fields): void; fail(error: Error): void }>()
  private readonly wakers = new Set<() => void>()

  private constructor(readonly ws: WebSocket, readonly socket: TLSSocket) {
    ws.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as Fields
      if (frame.type === 'event') {
        const payload = (frame.payload ?? {}) as Fields
        if (frame.event === 'connect.challenge') this.challenge = payload as never
        else this.events.push({ event: String(frame.event), payload })
      } else {
        const waits = this.waiting.get(String(frame.id))
        this.waiting.delete(String(frame.id))
        if (frame.ok) waits?.done((frame.payload ?? {}) as Fields)
        else waits?.fail(new PhoneRefused((frame.error ?? {}) as Fields))
      }
      this.wake()
    })
    ws.on('error', () => {})
    ws.on('close', (code) => {
      this.closed = code
      for (const { fail } of this.waiting.values()) fail(Error('closed'))
      this.waiting.clear()
      this.wake()
    })
  }
  static async open(to: Dial) {
    const socket = await secure(to)
    const ws = new WebSocket(`wss://phone.local:${to.port}${to.path ?? '/'}`, {
      createConnection: () => socket, ...(to.origin ? { origin: to.origin } : {}),
    })
    const line = new PhoneLine(ws, socket)
    await line.until(() => line.challenge ?? (line.closed === undefined ? undefined : true))
    if (!line.challenge) throw Error('closed')
    return line
  }
  private wake() {
    for (const wake of [...this.wakers]) wake()
  }
  /** Waits for what `find` looks for. */
  until<T>(find: () => T | undefined | false, ms = 5000): Promise<T> {
    return new Promise((done, fail) => {
      const end = () => { clearTimeout(timer); this.wakers.delete(look) }
      const look = () => {
        const found = find()
        if (found) { end(); done(found) }
      }
      const timer = setTimeout(() => { end(); fail(Error('Nothing came. Last: ' + JSON.stringify(this.events.slice(-3)))) }, ms)
      this.wakers.add(look)
      look()
    })
  }
  event(name: string, match: (payload: Fields) => boolean = () => true, ms?: number) {
    return this.until(() => this.events.find((one) => one.event === name && match(one.payload))?.payload, ms)
  }
  request<T = Fields>(method: string, params: Fields = {}, id: string = randomUUID()): Promise<T> {
    if (this.closed !== undefined) return Promise.reject(Error('closed'))
    return new Promise((done, fail) => {
      this.waiting.set(id, { done: done as never, fail })
      this.ws.send(JSON.stringify({ type: 'req', id, method, params }))
    })
  }
  close() {
    this.ws.terminate()
  }
}

/** An iPhone or iPad with a real key of its own. */
export class FakePhone {
  readonly key: KeyObject
  readonly publicKey: string
  readonly device: string
  token?: string
  hello?: Fields
  constructor(readonly family = 'iPhone', readonly caps = ['approvals', 'hq-bots-1']) {
    const pair = generateKeyPairSync('ed25519')
    this.key = pair.privateKey
    const raw = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
    this.publicKey = raw.toString('base64url')
    this.device = createHash('sha256').update(raw).digest('hex')
  }
  /** What the app sends to sign in. */
  params(challenge: { nonce: string; ts: number }, auth: { bootstrapToken?: string; deviceToken?: string }): Fields {
    const scopes = ['operator.read', 'operator.write', 'operator.approvals', 'operator.questions']
    const said = ['v3', this.device, 'openclaw-ios', 'ui', 'operator', scopes.join(','), challenge.ts, auth.bootstrapToken ?? auth.deviceToken ?? '',
      challenge.nonce, 'ios', this.family.toLowerCase()].join('|')
    return {
      minProtocol: 4, maxProtocol: 4, caps: this.caps, role: 'operator', scopes, auth,
      client: { id: 'openclaw-ios', displayName: 'HQ', version: '2.1.0', platform: 'ios', mode: 'ui', deviceFamily: this.family },
      device: { id: this.device, publicKey: this.publicKey, signature: sign(null, Buffer.from(said), this.key).toString('base64url'), signedAt: challenge.ts, nonce: challenge.nonce },
    }
  }
  async signIn(to: Dial, auth: { bootstrapToken?: string; deviceToken?: string }) {
    const line = await PhoneLine.open(to)
    const hello = await line.request('connect', this.params(line.challenge!, auth))
    this.hello = hello
    const given = (hello.auth as Fields).deviceToken
    if (typeof given === 'string') this.token = given
    return line
  }
  /** Shows the code until the Mac lets it in, as the app does while the number is on its screen. */
  async pair(code: string, asked: (number: string) => void = () => {}, every = 10) {
    const { port, tlsFingerprint: pin, bootstrapToken } = readCode(code)
    for (;;)
      try {
        return await this.signIn({ port, pin }, { bootstrapToken })
      } catch (error) {
        if (!(error instanceof PhoneRefused) || error.code !== 'PAIRING_REQUIRED') throw error
        asked(String(error.details.number))
        await new Promise((done) => setTimeout(done, every))
      }
  }
  back(to: Dial) {
    return this.signIn(to, { deviceToken: this.token })
  }
}

// ----------------------------------------------------------------- A whole Mac

/**
 * Answers without a model or a network. What it does goes by the words of a message: `run` asks before a command, `send`
 * asks as a connected app does (every time), `ask` asks a question, and `slow` writes one word after the other.
 */
export function scriptedModel(pace = 250): Driver & { runs: RunInput[] } {
  const runs: RunInput[] = []
  const reply = async (input: RunInput): Promise<DriverEnd> => {
    const say = (delta: string) => input.emit({ type: 'text', delta })
    const words = new Set(input.message.text.toLowerCase().split(/[^a-z]+/))
    const has = (word: string) => words.has(word)
    if (has('slow')) {
      for (let i = 1; i <= 40; i++) {
        say((i > 1 ? ' ' : '') + 'word' + i)
        await new Promise<void>((next) => {
          const timer = setTimeout(next, pace)
          input.signal.addEventListener('abort', () => { clearTimeout(timer); next() }, { once: true })
        })
        if (input.signal.aborted) return { reason: 'stopped' }
      }
      return { reason: 'done' }
    }
    if (has('run')) {
      const command = 'ls -la notes'
      const answer = await input.guard.approve({
        kind: 'command', title: 'Run a command', detail: 'List the files in the notes folder', command, cwd: input.folder,
        remember: `command:${input.folder}\n${command}`,
      }, input.signal)
      say(answer === 'once' || answer === 'session' ? 'I ran it. There are two notes.' : 'I did not run it (' + answer + ').')
    } else if (has('send')) {
      const answer = await input.guard.approve({
        kind: 'tool', title: 'Send an email', detail: 'To: wren@example.com\nSubject: Lunch\n\nSee you at noon.', always: true,
      }, input.signal)
      say(answer === 'once' ? 'The email is sent.' : 'The email was not sent (' + answer + ').')
    } else if (has('ask')) {
      const answer = await input.guard.question([{ id: 'day', header: 'Day', question: 'Which day suits you?', options: [{ label: 'Monday' }, { label: 'Friday' }] }], input.signal)
      say(typeof answer === 'object' ? 'You chose ' + Object.values(answer).flat().join(', ') + '.' : 'I will go on without an answer.')
    } else say('You said: ' + input.message.text)
    return input.signal.aborted ? { reason: 'stopped' } : { reason: 'done' }
  }
  return {
    runs, id: 'codex',
    status: async () => ({ id: 'codex', name: 'Codex', kind: 'app', state: 'ready' }),
    models: async () => [{ id: 'writer', name: 'Writer', context: 100_000, isDefault: true }, { id: 'thinker', name: 'Thinker', context: 100_000 }],
    run(input) {
      runs.push(input)
      return { done: reply(input).catch(() => ({ reason: 'stopped' }) as const) }
    },
    close: async () => {},
  }
}

/** Seals nothing. It only keeps what is saved from being readable by accident. */
export const plainCipher: SecureCipher & { locked: boolean } = {
  locked: false,
  isEncryptionAvailable() { return !this.locked },
  getSelectedStorageBackend: () => 'keychain',
  encryptString: (text: string) => Buffer.from(Buffer.from(text).toString('base64')),
  decryptString: (bytes: Buffer) => Buffer.from(bytes.toString(), 'base64').toString(),
}

/** HQ's own Bots on a Mac without a window, with otto and wren, and a door that only this computer reaches. */
export async function fakeMac(root: string, phones: PhoneOptions, cipher: SecureCipher = plainCipher, pace?: number, more: Partial<HQHostServiceDeps> = {}) {
  const [home, data] = [join(root, 'home'), join(root, 'data')]
  for (const folder of [home, data]) mkdirSync(folder, { recursive: true })
  const accounts = new GatewayAccounts(data, cipher)
  const flags = { readOnly: false }
  const logs: string[] = []
  const model = scriptedModel(pace)
  const make = () => new HQHostService({
    root: data, folders: join(home, 'HQ', 'Bots'), home, version: '2.1.0', cipher, accounts, platform: 'darwin',
    readOnly: () => flags.readOnly,
    environment: () => ({ PATH: '/usr/bin:/bin', HQ_BOT_CODEX: 'none', HQ_BOT_CLAUDE: 'none' }),
    log: (event, fields) => logs.push(event + JSON.stringify(fields ?? {})),
    trash: async () => {}, showItemInFolder: () => {},
    fetch: (async () => { throw Error('offline') }) as unknown as typeof fetch,
    apps: () => [model],
    phones: { interfaces: () => ({}), macName: () => 'Studio Mac', localName: () => '', port: 0, loopback: true, ...phones },
    ...more,
  })
  const mac = {
    data, accounts, flags, logs, model, service: make(),
    /** HQ quits and opens again. */
    async again(before: () => void = () => {}) {
      await mac.service.close()
      before()
      mac.service = make()
      mac.service.launch()
      return mac.service
    },
    ask: (q: HQHostRequest) => mac.service.request(q, async () => undefined, async () => true),
    host: () => mac.service['begin']().host,
  }
  const model1 = { provider: 'codex', model: 'writer' } as const
  await mac.ask({ action: 'start', bot: { name: 'Otto', model: model1 } })
  await mac.ask({ action: 'createBot', bot: { name: 'Wren', model: model1 } })
  return mac
}
