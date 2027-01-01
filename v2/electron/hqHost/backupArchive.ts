import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { TextDecoder } from 'node:util'

const problems = {
  CANCELLED: 'Bot transfer cancelled. Nothing changed.',
  PASSWORD: 'Use a backup password between 12 and 4,096 characters long.',
  INVALID: 'Check the password and make sure the backup is complete.',
  NEWER_DATA: 'Update HQ before opening this backup.',
  SCHEMA: 'This version of HQ cannot transfer all the required Bot data.',
  UNSAFE_PATH: 'The backup contains a link or a file name that can’t be safely transferred.',
  EXISTS: 'Choose an unused destination. HQ won’t replace existing files or Bots.',
  CHANGED: 'A Bot’s files changed during the backup. Try again when the files are ready.',
  LIMIT: 'This backup exceeds the supported size or number of items.',
  STORAGE: 'HQ couldn’t read or save the backup. Check permissions and free space.',
  ROLLBACK: 'HQ couldn’t finish undoing the restore. Check the destination before trying again.',
}

export class HostBackupError extends Error {
  readonly code: keyof typeof problems
  constructor(code: keyof typeof problems) {
    super(problems[code])
    this.name = 'HostBackupError'
    this.code = code
  }
}

export function check(ok: unknown, code: HostBackupError['code'] = 'INVALID'): asserts ok {
  if (!ok) throw new HostBackupError(code)
}

// v1: magic | 16-byte salt | 8-byte nonce prefix. No names, counts or dates in clear.
// Each frame is uint32be length | AES-256-GCM ciphertext | 16-byte tag. Nonces
// append the frame number to the prefix. The header and length are AAD. An
// authenticated empty frame and physical EOF are both required at the end.
const magic = Buffer.from('HQBOTS\0\x01', 'latin1')
const headerBytes = magic.length + 16 + 8
const tagBytes = 16
export const blockBytes = 1024 * 1024
const maxFrame = 16 * blockBytes
const maxFrames = 2_000_000
const maxArchive = 64 * 1024 ** 3
const utf8 = new TextDecoder('utf-8', { fatal: true })

async function keyFor(header: Buffer, password: string) {
  check(
    typeof password === 'string' &&
      password.length <= 4096 &&
      password.trim().length >= 12 &&
      !/[\ud800-\udfff]/u.test(password),
    'PASSWORD',
  )
  const salt = header.subarray(magic.length, magic.length + 16)
  // Parameters belong to the format. An input file cannot ask for an arbitrary amount of work.
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 1 << 17, r: 8, p: 1, maxmem: 192 * 1024 ** 2 }, (error, key) =>
      error ? reject(error) : resolve(key),
    )
  })
}

export async function readExactly(file: FileHandle, bytes: number) {
  const data = Buffer.allocUnsafe(bytes)
  for (let at = 0; at < bytes;) {
    const { bytesRead } = await file.read(data, at, bytes - at)
    check(bytesRead > 0)
    at += bytesRead
  }
  return data
}

export async function writeAll(file: FileHandle, data: Buffer) {
  for (let at = 0; at < data.length;) {
    const { bytesWritten } = await file.write(data, at, data.length - at)
    check(bytesWritten > 0, 'STORAGE')
    at += bytesWritten
  }
}

class Frames {
  private sequence = 0
  private bytes = headerBytes
  protected readonly file: FileHandle
  protected readonly key: Buffer
  private readonly header: Buffer
  protected constructor(file: FileHandle, header: Buffer, key: Buffer) {
    this.file = file
    this.header = header
    this.key = key
  }
  protected next(size: number) {
    this.bytes += size + 4 + tagBytes
    check(size <= maxFrame && this.sequence < maxFrames && this.bytes <= maxArchive, 'LIMIT')
    const nonce = Buffer.alloc(12)
    this.header.copy(nonce, 0, headerBytes - 8)
    nonce.writeUInt32BE(this.sequence++, 8)
    const length = Buffer.alloc(4)
    length.writeUInt32BE(size)
    return { nonce, length, aad: Buffer.concat([this.header, length]) }
  }
  clear() {
    this.key.fill(0)
  }
}

export class BackupWriter extends Frames {
  static async start(file: FileHandle, password: string) {
    const header = Buffer.concat([magic, randomBytes(24)])
    await writeAll(file, header)
    return new BackupWriter(file, header, await keyFor(header, password))
  }
  async frame(data: Buffer) {
    const { nonce, length, aad } = this.next(data.length)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce, { authTagLength: tagBytes })
    cipher.setAAD(aad)
    const encrypted = cipher.update(data)
    await writeAll(this.file, Buffer.concat([length, encrypted, cipher.final(), cipher.getAuthTag()]))
  }
  json(value: unknown) {
    return this.frame(Buffer.from(JSON.stringify(value)))
  }
  async finish() {
    await this.frame(Buffer.alloc(0))
    await this.file.sync()
  }
}

export class BackupReader extends Frames {
  static async start(file: FileHandle, password: string) {
    const size = (await file.stat()).size
    check(size <= maxArchive, 'LIMIT')
    const header = await readExactly(file, headerBytes)
    check(header.subarray(0, magic.length).equals(magic))
    return new BackupReader(file, header, await keyFor(header, password))
  }
  async frame(expected?: number) {
    const size = (await readExactly(this.file, 4)).readUInt32BE()
    check(expected === undefined ? size > 0 : expected === size)
    const { nonce, aad } = this.next(size)
    const data = await readExactly(this.file, size + tagBytes)
    const decipher = createDecipheriv('aes-256-gcm', this.key, nonce, { authTagLength: tagBytes })
    decipher.setAAD(aad)
    decipher.setAuthTag(data.subarray(size))
    try {
      const plain = decipher.update(data.subarray(0, size))
      decipher.final()
      return plain
    } catch {
      throw new HostBackupError('INVALID')
    }
  }
  async json(): Promise<unknown> {
    const bytes = await this.frame()
    try {
      return JSON.parse(utf8.decode(bytes))
    } catch {
      throw new HostBackupError('INVALID')
    }
  }
  async finish() {
    await this.frame(0)
    check((await this.file.read(Buffer.alloc(1))).bytesRead === 0)
  }
}
