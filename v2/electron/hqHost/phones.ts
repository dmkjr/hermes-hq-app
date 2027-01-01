import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { isIPv4 } from 'node:net'
import type { NetworkInterfaceInfo } from 'node:os'
import type { HQPhone, HQPhoneCode, HQPhoneCodeState, HQPhones } from '../../src/shared/hqHost'
import { PrivateRecord, type SecureCipher } from '../privateRecord'
import { validRegistration, type PhoneRegistration } from './phonePush'
import { HostError, type Fields, type HostPhone } from './types'

export type Interfaces = NodeJS.Dict<Pick<NetworkInterfaceInfo, 'address' | 'netmask' | 'family' | 'internal'>[]>
export type PhoneKind = HQPhone['kind']
/** `confirm` is a dialog of the system's. No window can answer it, so no Bot or page can let a phone in. */
export type ConfirmPhone = (kind: PhoneKind, number: string, signal: AbortSignal) => Promise<boolean>

// ------------------------------------------------------------------ Addresses

const ipv4 = (address: string) => {
  const parts = address.replace(/^::ffff:/i, '').split('.')
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return
  return parts.reduce((all, part) => all * 256 + Number(part), 0)
}
const block = (address: number, start: string, size: number) => {
  const width = 2 ** (32 - size)
  return Math.floor(address / width) === Math.floor(ipv4(start)! / width)
}
const isLoopback = (address: number) => block(address, '127.0.0.0', 8)
const isHome = (address: number) =>
  block(address, '10.0.0.0', 8) || block(address, '172.16.0.0', 12) || block(address, '192.168.0.0', 16)
/** Tailscale's numbers. Some internet providers hand out the same ones, so they count only on Tailscale's own interface. */
const isShared = (address: number) => block(address, '100.64.0.0', 10)
const isTailscale = (name: string, address: number) => /^utun\d+$/.test(name) && isShared(address)

/** A dedicated service has exactly one private bind address or none. Never infer it from a default route. */
export function dedicatedAddress(interfaces: Interfaces, platform: NodeJS.Platform) {
  const found = new Set<string>()
  for (const [name, rows] of Object.entries(interfaces)) {
    if (!(platform === 'linux' ? name === 'tailscale0' : platform === 'darwin' && /^utun\d+$/.test(name))) continue
    for (const row of rows ?? []) {
      const ip = ipv4(row.address)
      if (row.family === 'IPv4' && !row.internal && isIPv4(row.address) && ip !== undefined && isShared(ip)) found.add(row.address)
    }
  }
  return found.size === 1 ? [...found][0] : undefined
}

export function dedicatedCaller(remote: string, local: string | undefined, bound: string, interfaces: Interfaces, platform: NodeJS.Platform) {
  const ip = ipv4(remote)
  return ip !== undefined && isShared(ip) && !!bound && local === bound && bound === dedicatedAddress(interfaces, platform)
}

/** Whether a caller may even begin. This lowers exposure only: pairing is what protects the Mac. */
export function mayCall(remote: string | undefined, local: string | undefined, interfaces: Interfaces) {
  const from = ipv4(remote ?? '')
  const to = ipv4(local ?? '')
  if (from === undefined || to === undefined) return false
  const reached = Object.entries(interfaces).flatMap(([name, rows]) =>
    (rows ?? []).filter((row) => ipv4(row.address) === to).map((row) => ({ name, mask: ipv4(row.netmask) })))
  if (isShared(from)) return reached.some(({ name }) => isTailscale(name, to))
  if (isHome(from) || isLoopback(from) || block(from, '169.254.0.0', 16)) return true
  // A network with public numbers, as some schools have. Anything wider than 65,536 addresses is no home network.
  return reached.some(({ mask }) => {
    if (mask === undefined || mask < ipv4('255.255.0.0')!) return false
    const width = 2 ** 32 - mask
    return Math.floor(from / width) === Math.floor(to / width)
  })
}
/** Where a phone can reach this Mac, best first. `name` is what the Mac is called on the home network, without `.local`. */
export function addressesOf(name: string, interfaces: Interfaces, loopback = false): HQPhones['addresses'] {
  const found: HQPhones['addresses'] = name ? [{ address: name + '.local', kind: 'name' }] : []
  const tailscale: HQPhones['addresses'] = []
  for (const [device, rows] of Object.entries(interfaces))
    for (const row of rows ?? []) {
      const address = ipv4(row.address)
      if (address === undefined || row.internal) continue
      if (isTailscale(device, address)) tailscale.push({ address: row.address, kind: 'tailscale' })
      // Virtual machines and shared connections have numbers of their own that no phone at home can reach.
      else if (/^en\d+$/.test(device) && isHome(address)) found.push({ address: row.address, kind: 'home' })
    }
  if (loopback) found.push({ address: '127.0.0.1', kind: 'home' })
  return [...found, ...tailscale]
}

// ---------------------------------------------------------------------- Phones

type SavedPhone = {
  id: string
  /** The SHA-256 of the phone's public key. */
  device: string
  /** The SHA-256 of its token. Empty until the phone has fetched it. */
  token: string
  name: string
  kind: PhoneKind
  added: number
  seen?: number
  full: boolean
  push?: PhoneRegistration
}
type Saved = { version: 1; on: boolean; phones: SavedPhone[] }
type Code = {
  id: string
  secret: string
  expires: number
  /** When the sheet last asked. A window that crashed can't cancel its code. */
  asked: number
  state: HQPhoneCodeState['state']
  requestId: string
  number: string
  abort: AbortController
  timer?: NodeJS.Timeout
  device?: string
  phone?: string
  redeemed?: boolean
}
/** What a phone that shows a code hears. */
export type CodeAnswer =
  | { ok: true; phone: string; token: string }
  | { ok: false; code: 'AUTH_BOOTSTRAP_TOKEN_INVALID' | 'HQ_PAIRING_REFUSED' }
  | { ok: false; code: 'PAIRING_REQUIRED'; requestId: string; number: string }

const codeFor = 10 * 60_000
const sheetGone = 90_000
const forgottenAfter = 90 * 86_400_000
const hex = /^[0-9a-f]{64}$/
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const same = (a: string, b: string) => hex.test(a) && hex.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

function valid(value: unknown): value is Saved {
  const { version, on, phones } = (value ?? {}) as Fields
  return version === 1 && typeof on === 'boolean' && Array.isArray(phones) && phones.every((row: Fields) =>
    !!row && typeof row.id === 'string' && !!row.id && typeof row.device === 'string' && hex.test(row.device) &&
    typeof row.token === 'string' && (!row.token || hex.test(row.token)) && typeof row.name === 'string' && !!row.name &&
    (row.kind === 'iPhone' || row.kind === 'iPad') && Number.isSafeInteger(row.added) &&
    (row.seen === undefined || Number.isSafeInteger(row.seen)) && typeof row.full === 'boolean' &&
    (row.push === undefined || validRegistration(row.push as PhoneRegistration)))
}
const phoneName = (value: unknown) => {
  // Characters that reorder or hide text could make one phone look like another.
  const name = (typeof value === 'string' ? value : '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()
  if (!name) throw new HostError('INVALID_REQUEST', 'Name this phone.')
  if (Array.from(name).length > 60) throw new HostError('INVALID_REQUEST', 'Choose a shorter name.')
  return name
}
const missing = () => new HostError('NOT_FOUND', 'This phone is no longer in the list.')

/** The phones a person let in, and the code for the next one. Only hashes of tokens are kept. */
export class Phones {
  private readonly file: PrivateRecord<Saved>
  private kept?: Saved
  /** The newest is the one on screen. Older ones stay only for a phone that was allowed and still has to fetch its token. */
  private codes: Code[] = []

  constructor(private readonly deps: {
    path: string
    cipher: SecureCipher
    now(): number
    confirm: ConfirmPhone
    readOnly(): boolean
    dropped(id: string): void
    /** A code ended or a phone was removed, so maybe nobody is left who may call. `talking` when one may still ask why. */
    fewer(talking: boolean): void
  }) {
    this.file = new PrivateRecord(deps.path, deps.cipher, valid)
  }

  private get saved(): Saved {
    if (this.kept) return this.kept
    try {
      const read = this.file.read() ?? { version: 1, on: false, phones: [] }
      // A phone that was allowed but never came back has nothing to sign in with.
      return (this.kept = { ...read, phones: read.phones.filter((row) => row.token) })
    } catch {
      throw new HostError('UNAVAILABLE', 'HQ couldn’t open your saved phones. Unlock the Keychain on this Mac and try again.')
    }
  }
  /** What shuts a phone out counts until HQ quits even when it can't be saved. The person hears that it wasn't. */
  private save(change: Partial<Saved>, anyway = false) {
    const next = { ...this.saved, ...change }
    if (anyway) this.kept = next
    try {
      this.file.write(next)
    } catch {
      throw new HostError('UNAVAILABLE', 'HQ couldn’t save your phones. Unlock the Keychain on this Mac and try again.')
    }
    this.kept = next
  }
  private change(id: string, change: Partial<SavedPhone>, anyway = false) {
    if (!this.row(id)) throw missing()
    this.save({ phones: this.saved.phones.map((row) => (row.id === id ? { ...row, ...change } : row)) }, anyway)
  }
  private row(id: string) {
    return this.saved.phones.find((row) => row.id === id)
  }

  /** A phone the person just allowed turns phones on, as soon as it has fetched its token. */
  get on() {
    return this.saved.on || this.codes.some((code) => code.secret && code.state === 'added')
  }
  /** Whether any phone could get in: one in the list while phones are on, or one with a code that still works. */
  get expected() {
    return (this.saved.on && this.saved.phones.length > 0) || this.codes.some((code) => code.secret)
  }
  /** Throws when a new phone couldn't be saved, before anyone is shown a code. */
  ready() {
    this.save({})
  }
  setOn(on: boolean) {
    if (this.saved.on !== on) this.save({ on }, !on)
  }
  list(here: (id: string) => boolean): HQPhone[] {
    return this.saved.phones.map(({ id, name, kind, added, seen, full }) => ({
      id, name, kind, added, ...(seen === undefined ? {} : { seen }), here: here(id), full,
    }))
  }
  has(id: string) {
    return !!this.row(id)
  }
  name(id: string) {
    const row = this.row(id)
    if (!row) throw missing()
    return row.name
  }
  rename(id: string, name: unknown) {
    this.change(id, { name: phoneName(name) })
  }
  setFull(id: string, full: boolean) {
    this.change(id, { full }, !full)
  }
  setPush(id: string, push?: PhoneRegistration) {
    const before = this.row(id)?.push
    if (!before && !push) return
    // Foreground and reconnect both renew a lease. Avoid rewriting the Keychain-backed record on every reconnect.
    if (before && push && push.renewed - before.renewed < 86_400_000 &&
        JSON.stringify({ ...before, renewed: push.renewed }) === JSON.stringify(push)) return
    this.change(id, { push }, !push)
  }
  pushTargets() {
    if (!this.saved.on) return []
    const since = this.deps.now() - 7 * 86_400_000
    return this.saved.phones.flatMap(({ id, push, token }) => token && push && push.renewed >= since ? [{ id, push }] : [])
  }
  pushGone(id: string, push: PhoneRegistration) {
    if (this.row(id)?.push === push) this.setPush(id)
  }
  /** `talking` when it is calling right now and is about to hear this. */
  remove(id: string, talking = false) {
    if (!this.row(id)) throw missing()
    try {
      this.save({ phones: this.saved.phones.filter((row) => row.id !== id) }, true)
    } finally {
      for (const code of this.codes) if (code.phone === id) this.end(code, 'expired')
      this.deps.dropped(id)
      this.deps.fewer(talking)
    }
  }
  sawNow(id: string) {
    try {
      this.change(id, { seen: this.deps.now() })
    } catch {
      // Only the date in the list is older than it should be.
    }
  }
  /** Read on every use, so a change counts at once, also for a phone that is connected. */
  asHost(id: string): HostPhone {
    const row = () => this.row(id)
    let last = this.name(id)
    return {
      id,
      get name() {
        return (last = row()?.name ?? last)
      },
      get full() {
        return row()?.full === true
      },
    }
  }

  /** A returning phone. A token works only with the key it was given to; the caller has checked that key's signature. */
  signIn(device: string, token: string): { ok: true; phone: string } | { ok: false; code: 'HQ_PHONE_REMOVED' | 'AUTH_DEVICE_TOKEN_MISMATCH' | 'UNAVAILABLE' } {
    const row = this.saved.phones.find((one) => one.device === device)
    // Only a phone that was let in once knows this Mac's certificate and has a token to show.
    if (!row) return { ok: false, code: 'HQ_PHONE_REMOVED' }
    // Phones are off, and the Mac listens only for the one a code is shown to.
    if (!this.saved.on) return { ok: false, code: 'UNAVAILABLE' }
    if (!same(row.token, sha(token))) return { ok: false, code: 'AUTH_DEVICE_TOKEN_MISMATCH' }
    if (this.deps.now() - (row.seen ?? row.added) > forgottenAfter) {
      this.remove(row.id, true)
      return { ok: false, code: 'HQ_PHONE_REMOVED' }
    }
    return { ok: true, phone: row.id }
  }

  // ---------------------------------------------------------------- Codes

  /** `write` puts the secret and its last minute into what the QR code holds. */
  addCode(write: (secret: string, expires: number) => string): HQPhoneCode {
    this.cancelCodes()
    const at = this.deps.now()
    const code: Code = {
      id: randomUUID(), secret: randomBytes(32).toString('base64url'), expires: at + codeFor, asked: at, state: 'waiting',
      requestId: randomUUID(), number: String(randomInt(1_000_000)).padStart(6, '0'), abort: new AbortController(),
    }
    code.timer = setInterval(() => this.check(code), 5000)
    code.timer.unref()
    this.codes.push(code)
    return { id: code.id, code: write(code.secret, code.expires), expires: code.expires }
  }
  redeemed(id: string) {
    return this.codes.some(code => code.id === id && code.redeemed && code.state === 'added')
  }
  codeState(id: string): HQPhoneCodeState {
    const code = this.codes.find((one) => one.id === id)
    if (!code) return { id, state: 'expired' }
    this.check(code)
    code.asked = this.deps.now()
    const phone = code.phone && this.list(() => false).find((row) => row.id === code.phone)
    return { id, state: code.state, ...(phone ? { phone } : {}) }
  }
  /** The sheet closed. A phone that was allowed may still fetch its token. */
  cancelCode(id: string) {
    const code = this.codes.find((one) => one.id === id)
    if (code && code.state !== 'added') this.end(code, 'expired')
  }
  cancelCodes(all = false) {
    for (const code of [...this.codes]) {
      if (all || code.state !== 'added') this.end(code, 'expired')
      this.codes = this.codes.filter((one) => one !== code || (!all && one.state === 'added'))
    }
  }
  private check(code: Code) {
    const at = this.deps.now()
    if (at >= code.expires || (code.state !== 'added' && at - code.asked > sheetGone))
      this.end(code, code.state === 'waiting' || code.state === 'asking' ? 'expired' : code.state)
  }
  /** Nothing gets in with this code any more. */
  private end(code: Code, state: Code['state']) {
    clearInterval(code.timer)
    const worked = !!code.secret
    code.state = state
    code.secret = ''
    code.abort.abort()
    if (worked) this.deps.fewer(!!code.device)
    const row = code.phone && this.row(code.phone)
    if (!row || row.token) return
    code.phone = undefined
    // It was allowed, but nobody came for the token.
    try { this.remove(row.id) } catch { /* Without a token it can't sign in, and it is left out when the list is read. */ }
  }
  /** `device` has shown that it holds its key. The first one with the right code is the only one that may use it. */
  useCode(secret: string, device: string, kind: PhoneKind): CodeAnswer {
    for (const code of this.codes) this.check(code)
    // A read-only Mac lets nobody in, also when the person said yes just before.
    if (this.deps.readOnly()) return { ok: false, code: 'AUTH_BOOTSTRAP_TOKEN_INVALID' }
    const given = sha(secret)
    const code = this.codes.find((one) => one.secret && same(sha(one.secret), given))
    if (!code) return { ok: false, code: 'AUTH_BOOTSTRAP_TOKEN_INVALID' }
    if (code.device && code.device !== device) {
      this.end(code, 'used')
      return { ok: false, code: 'AUTH_BOOTSTRAP_TOKEN_INVALID' }
    }
    if (code.state === 'refused') return { ok: false, code: 'HQ_PAIRING_REFUSED' }
    if (code.state === 'added' && code.phone) {
      // Asked for again when the first answer got lost, so every answer has a token of its own.
      const token = randomBytes(32).toString('base64url')
      const { phone } = code
      if (!this.row(phone)) throw missing()
      // Its first sign-in turns phones on, and not the code: one that nobody used leaves them as they were.
      this.save({ on: true, phones: this.saved.phones.map((row) => (row.id === phone ? { ...row, token: sha(token), seen: this.deps.now() } : row)) })
      code.redeemed = true
      return { ok: true, phone: code.phone, token }
    }
    if (code.state === 'waiting') {
      code.device = device
      code.state = 'asking'
      void this.ask(code, device, kind)
    }
    return { ok: false, code: 'PAIRING_REQUIRED', requestId: code.requestId, number: code.number }
  }
  private async ask(code: Code, device: string, kind: PhoneKind) {
    let yes = false
    try {
      yes = (await this.deps.confirm(kind, code.number, code.abort.signal)) === true
    } catch {
      // No dialog, no phone.
    }
    this.check(code)
    // Cancelled, expired or used by another phone while the dialog was open.
    if (code.state !== 'asking') return
    if (this.deps.readOnly()) return this.end(code, 'expired')
    if (!yes) {
      code.state = 'refused'
      return
    }
    try {
      const before = this.saved.phones.find((row) => row.device === device)
      // The same phone again keeps its name, but not what the person allowed the earlier one on top.
      if (before) this.change(before.id, { full: false, push: undefined })
      const id = before?.id ?? randomUUID()
      if (!before) this.save({ phones: [...this.saved.phones, { id, device, token: '', name: kind, kind, added: this.deps.now(), full: false }] })
      code.phone = id
      code.state = 'added'
    } catch {
      code.state = 'refused'
    }
  }
}
