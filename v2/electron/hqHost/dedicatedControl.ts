import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { HQHostRequest } from '../../src/shared/hqHost'
import { acquire, type Machine, openDedicated, privatePath, serviceRoot, SetupError } from './dedicated'
import type { ConfirmPhone } from './phones'
import type { HQHostService } from './service'

export type Control =
  | { action: 'status' | 'pair' | 'phones-on' | 'phones-off' }
  | { action: 'remove'; id: string }
  | { action: 'backup'; password: string; file: string }

type Pairing = {
  code(value: string): void
  number(kind: string, signal: AbortSignal): Promise<string>
}
type Status = ReturnType<HQHostService['dedicatedStatus']>
type Result = { status?: Status; paired?: string; backup?: object }
type Message = Result & { error?: string; code?: string; kind?: string }

const unavailable = 'HQ is not responding. Check the service and its permissions.'
const failed = 'HQ could not complete this request. Check the service status and try again.'
const refused = 'Pairing ended. Run pair again to get a new code.'
const send = (socket: Socket, data: object) => socket.write(JSON.stringify(data) + '\n')
const controlPaths = (root: string) => {
  const path = join(root, 'control')
  if (Buffer.byteLength(path) > 100) throw new SetupError('Use a shorter home folder path for the dedicated account.')
  return { path, token: join(root, 'hq-host', 'control.key') }
}

// One authenticated request per connection. Only the terminal holding the pairing session can answer its challenge.
function receive(socket: Socket, processLine: (value: Message) => void) {
  let line = ''
  socket.setEncoding('utf8')
  socket.on('error', () => socket.destroy())
  socket.on('data', data => {
    line += data
    if (line.length > 64 * 1024) return socket.destroy()
    while (line.includes('\n')) {
      const at = line.indexOf('\n')
      const frame = line.slice(0, at)
      line = line.slice(at + 1)
      try { processLine(JSON.parse(frame)) } catch { socket.destroy(); return }
    }
  })
}

class TerminalPair {
  private owner?: Socket
  private answer?: (text: string) => void

  readonly confirm: ConfirmPhone = (kind, number, signal) => new Promise(resolve => {
    const socket = this.owner
    if (!socket || socket.destroyed || signal.aborted || this.answer) return resolve(false)
    const deny = () => finish('')
    const finish = (text: string) => {
      signal.removeEventListener('abort', deny)
      socket.off('close', deny)
      this.answer = undefined
      resolve(text === number && !signal.aborted && !socket.destroyed && this.owner === socket)
    }
    signal.addEventListener('abort', deny, { once: true })
    socket.once('close', deny)
    this.answer = finish
    send(socket, { kind })
  })

  reply(socket: Socket, text: unknown) {
    if (socket === this.owner && this.answer && typeof text === 'string') this.answer(text)
    else socket.destroy()
  }

  async run(socket: Socket, service: HQHostService) {
    if (this.owner) throw new SetupError('Finish the other pairing first.')
    this.owner = socket
    let id: string | undefined
    const ask = (q: HQHostRequest) => service.request(q, async () => undefined)
    try {
      const { phoneCode } = await ask({ action: 'addPhone' })
      if (!phoneCode) throw new SetupError(refused)
      id = phoneCode.id
      if (!socket.destroyed) send(socket, { code: phoneCode.code })
      while (!socket.destroyed && service.running) {
        const { phoneCodeState: state } = await ask({ action: 'phoneCode', id })
        if (state?.state === 'added' && state.phone && service.dedicatedPaired(id))
          return { paired: state.phone.id }
        if (!state || !['waiting', 'asking', 'added'].includes(state.state) || Date.now() >= phoneCode.expires) break
        await wait(400)
      }
      throw new SetupError(refused)
    } catch (error) {
      if (error instanceof SetupError) throw error
      throw new SetupError('Check Tailscale and make sure the phone connection is available. Then run pair again.')
    } finally {
      this.answer?.('')
      if (id) await ask({ action: 'cancelPhoneCode', id }).catch(() => {})
      this.owner = undefined
    }
  }
}

async function execute(service: HQHostService, pair: TerminalPair, socket: Socket, command: Control): Promise<Result> {
  const ask = (q: HQHostRequest) => service.request(q, async () => undefined)
  switch (command.action) {
    case 'status': break
    case 'pair': return pair.run(socket, service)
    case 'phones-on':
      if (!service.dedicatedStatus().phones.length) throw new SetupError('Pair a phone first.')
      await ask({ action: 'phonesOn', on: true })
      break
    case 'phones-off':
      await ask({ action: 'phonesOn', on: false })
      break
    case 'remove':
      if (typeof command.id !== 'string' || !service.dedicatedStatus().phones.some(phone => phone.id === command.id))
        throw new SetupError('Choose a paired device ID from status.')
      await ask({ action: 'removePhone', id: command.id })
      break
    case 'backup': {
      if (typeof command.file !== 'string' || !isAbsolute(command.file)) throw new SetupError(failed)
      const { backup } = await service.request({ action: 'backupBots', password: command.password }, async () => command.file)
      if (!backup) throw new SetupError(failed)
      return { backup }
    }
    default: throw new SetupError(failed)
  }
  return { status: service.dedicatedStatus() }
}

/** The user service owns this one private Unix socket. There is no TCP management endpoint. */
export async function serve(machine: Machine) {
  const root = serviceRoot(machine.home)
  const { path, token } = controlPaths(root)
  const release = acquire(root, false)
  const secret = randomBytes(32).toString('hex')
  const pair = new TerminalPair()
  const clients = new Set<Socket>()
  let service: HQHostService | undefined
  let refresh: NodeJS.Timeout | undefined
  let stopping: Promise<void> | undefined
  const server = createServer(socket => {
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
    socket.setTimeout(5000, () => socket.destroy())
    let started = false
    receive(socket, value => {
      const request = value as { token?: string; command?: Control; number?: string }
      if (started) return pair.reply(socket, request.number)
      if (stopping || typeof request.token !== 'string' || !/^[0-9a-f]{64}$/.test(request.token) ||
          !timingSafeEqual(Buffer.from(request.token), Buffer.from(secret)) || !request.command) return socket.destroy()
      started = true
      socket.setTimeout(0)
      void execute(service!, pair, socket, request.command)
        .then(result => send(socket, result), error => send(socket, { error: error instanceof SetupError ? error.message : failed }))
        .finally(() => socket.end())
    })
  })
  const close = () => stopping ??= (async () => {
    clearInterval(refresh)
    try {
      if (server.listening) server.close()
      for (const socket of clients) socket.destroy()
      await service?.close()
    } finally {
      try { if (privatePath(token) && readFileSync(token, 'utf8') === secret) rmSync(token) }
      finally { release() }
    }
  })()
  try {
    service = openDedicated(machine, root, pair.confirm)
    const stale = lstatSync(path, { throwIfNoEntry: false })
    if (stale) {
      if (!stale.isSocket() || stale.uid !== process.getuid?.()) throw new SetupError(unavailable)
      rmSync(path)
    }
    if (privatePath(token)) rmSync(token)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(path, () => { server.off('error', reject); resolve() })
    })
    chmodSync(path, 0o600)
    writeFileSync(token, secret, { mode: 0o600, flag: 'wx' })
    service.launch()
    service.dedicatedStatus()
    refresh = setInterval(() => void service?.refreshDedicatedNetwork(), 15_000)
    return { close }
  } catch (error) {
    await close()
    throw error
  }
}

export async function control(home: string, command: Control, pairing?: Pairing): Promise<Result> {
  const root = serviceRoot(home)
  const { path, token } = controlPaths(root)
  if (!privatePath(join(root, 'hq-host'), true) || !privatePath(token)) throw new SetupError(unavailable)
  const secret = readFileSync(token, 'utf8')
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new SetupError(unavailable)
  return new Promise((resolve, reject) => {
    const abort = new AbortController()
    const socket = connect(path, () => send(socket, { token: secret, command }))
    socket.setTimeout(command.action === 'status' ? 10_000 : 900_000, () => socket.destroy())
    socket.once('close', () => {
      abort.abort()
      reject(new SetupError(unavailable))
    })
    receive(socket, message => {
      if (command.action === 'pair' && pairing) {
        if (message.code) return pairing.code(message.code)
        if (message.kind) {
          void pairing.number(message.kind, abort.signal).then(number => send(socket, { number }), () => socket.destroy())
          return
        }
      }
      if (message.error) reject(new SetupError(message.error))
      else resolve(message)
      socket.end()
    })
  })
}
