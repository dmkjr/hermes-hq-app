import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign, X509Certificate } from 'node:crypto'
import { PrivateRecord, type SecureCipher } from '../privateRecord'
import type { Fields } from './types'

/** Who this Mac is to its phones. Made once and never replaced by itself: a new certificate would lock every phone out. */
export type MacIdentity = { version: 1; macId: string; key: string; cert: string }

// ----------------------------------------------------------------------- DER

const der = (tag: number, ...parts: Uint8Array[]) => {
  const body = Buffer.concat(parts)
  const size = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...size]), body])
}
const sequence = (...parts: Uint8Array[]) => der(0x30, ...parts)
const oid = (...numbers: number[]) => {
  const [first, second, ...rest] = numbers
  const bytes = [first * 40 + second]
  for (let number of rest) {
    const part = [number & 0x7f]
    while ((number = Math.floor(number / 128))) part.unshift((number & 0x7f) | 0x80)
    bytes.push(...part)
  }
  return der(0x06, Buffer.from(bytes))
}
const bits = (body: Uint8Array, unused = 0) => der(0x03, Buffer.from([unused]), body)
// The short form ends in 2049 and the long one has to be used from 2050.
const time = (at: Date) => {
  const text = at.toISOString().replace(/[-:T]|\.\d+/g, '')
  return at.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(text.slice(2))) : der(0x18, Buffer.from(text))
}
const yes = der(0x01, Buffer.from([0xff]))
const extension = (id: Buffer, value: Buffer, critical = false) => sequence(id, ...(critical ? [yes] : []), der(0x04, value))

const ecdsaSHA256 = sequence(oid(1, 2, 840, 10045, 4, 3, 2))
const tenYears = 3652

/**
 * A certificate this Mac signs itself: P-256, ten years, for a server only. A phone goes by its fingerprint, so the names
 * may be out of date without doing harm.
 */
export function makeCertificate(names: string[], now: number) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const day = 86_400_000
  const id = randomBytes(16)
  // Positive, and without a leading zero byte.
  id[0] = (id[0] & 0x3f) | 0x40
  const name = sequence(der(0x31, sequence(oid(2, 5, 4, 3), der(0x0c, Buffer.from('HQ on this Mac')))))
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, id),
    ecdsaSHA256,
    name,
    // A phone whose clock runs behind must still accept it.
    sequence(time(new Date(now - day)), time(new Date(now + tenYears * day))),
    name,
    spki,
    der(0xa3, sequence(
      extension(oid(2, 5, 29, 19), sequence(), true),
      // digitalSignature
      extension(oid(2, 5, 29, 15), bits(Buffer.from([0x80]), 7), true),
      // serverAuth
      extension(oid(2, 5, 29, 37), sequence(oid(1, 3, 6, 1, 5, 5, 7, 3, 1))),
      extension(oid(2, 5, 29, 17), sequence(...names.map((one) => der(0x82, Buffer.from(one, 'ascii'))))),
    )),
  )
  const cert = sequence(body, ecdsaSHA256, bits(sign('sha256', body, privateKey)))
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/(.{64})(?=.)/g, '$1\n')}\n-----END CERTIFICATE-----\n`,
  }
}
/** What a phone compares: the SHA-256 of the whole certificate, as 64 hex digits. */
export const pinOf = (cert: string) => createHash('sha256').update(new X509Certificate(cert).raw).digest('hex')

function valid(value: unknown): value is MacIdentity {
  try {
    const { version, macId, key, cert } = value as Fields
    if (version !== 1 || typeof macId !== 'string' || !/^[0-9a-f-]{36}$/.test(macId) || typeof key !== 'string' || typeof cert !== 'string') return false
    return new X509Certificate(cert).publicKey.equals(createPublicKey(createPrivateKey(key)))
  } catch {
    return false
  }
}

/** This Mac's own key and certificate, sealed like the keys of providers. */
export class MacCertificate {
  private readonly file: PrivateRecord<MacIdentity>
  private kept?: MacIdentity

  constructor(path: string, cipher: SecureCipher) {
    this.file = new PrivateRecord(path, cipher, valid)
  }
  /** What is saved. Throws when it can't be opened, so that a locked Keychain never leads to a new one. */
  read() {
    return (this.kept ??= this.file.read())
  }
  /** `name` is what this Mac is called on the home network now. */
  get(name: string, now: number): MacIdentity {
    const saved = this.read()
    if (saved) return saved
    const macId = randomUUID()
    const fresh: MacIdentity = { version: 1, macId, ...makeCertificate([...(name ? [name] : []), `hq-${macId.slice(0, 8)}.local`], now) }
    this.file.write(fresh)
    return (this.kept = fresh)
  }
}
