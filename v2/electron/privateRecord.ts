import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

export type SecureCipher = Pick<
  typeof import('electron').safeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString'
> & { getSelectedStorageBackend?(): string }

type CacheEntry = {
  cipher: SecureCipher
  decryptFn: SecureCipher['decryptString']
  encryptFn: SecureCipher['encryptString']
  valid: (value: unknown) => boolean
  stamp: string
  value: unknown
}

const MAX_CACHE = 64

function fileStamp(path: string): string | undefined {
  try {
    const st = statSync(path, { bigint: true })
    return `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}:${st.size}`
  } catch {
    return undefined
  }
}

export class PrivateRecord<T> {
  private static cache = new Map<string, CacheEntry>()
  /** An account can remove its whole private directory in one operation. Drop those decrypted snapshots as well. */
  static forgetDirectory(dir: string) {
    for (const path of PrivateRecord.cache.keys()) if (path.startsWith(dir + sep)) PrivateRecord.cache.delete(path)
  }
  private static verified = new WeakMap<
    SecureCipher,
    { encryptFn: SecureCipher['encryptString']; decryptFn: SecureCipher['decryptString'] }
  >()

  constructor(
    private path: string,
    private cipher: SecureCipher,
    private valid: (value: unknown) => value is T,
  ) {}

  private static putCache(path: string, entry: CacheEntry) {
    PrivateRecord.cache.delete(path)
    PrivateRecord.cache.set(path, entry)
    if (PrivateRecord.cache.size > MAX_CACHE) {
      const oldest = PrivateRecord.cache.keys().next().value
      if (oldest !== undefined) PrivateRecord.cache.delete(oldest)
    }
  }

  private assertAvailable() {
    try {
      if (!this.cipher.isEncryptionAvailable() || this.cipher.getSelectedStorageBackend?.() === 'basic_text')
        throw Error()
    } catch {
      PrivateRecord.verified.delete(this.cipher)
      throw Error('Unlock secure storage on this Mac and try again.')
    }
  }

  check() {
    try {
      this.assertAvailable()
      const value = randomUUID()
      if (this.cipher.decryptString(this.cipher.encryptString(value)) !== value) throw Error()
      PrivateRecord.verified.set(this.cipher, {
        encryptFn: this.cipher.encryptString,
        decryptFn: this.cipher.decryptString,
      })
    } catch {
      PrivateRecord.verified.delete(this.cipher)
      throw Error('Unlock secure storage on this Mac and try again.')
    }
  }

  private ensureWriteReady() {
    this.assertAvailable()
    const seen = PrivateRecord.verified.get(this.cipher)
    if (seen && seen.encryptFn === this.cipher.encryptString && seen.decryptFn === this.cipher.decryptString) return
    this.check()
  }

  private loadCached(): T | undefined {
    const stamp = fileStamp(this.path)
    if (!stamp) {
      PrivateRecord.cache.delete(this.path)
      return undefined
    }
    try {
      this.assertAvailable()
      const cached = PrivateRecord.cache.get(this.path)
      if (
        cached &&
        cached.cipher === this.cipher &&
        cached.decryptFn === this.cipher.decryptString &&
        cached.encryptFn === this.cipher.encryptString &&
        cached.valid === this.valid &&
        cached.stamp === stamp
      ) {
        PrivateRecord.cache.delete(this.path)
        PrivateRecord.cache.set(this.path, cached)
        return cached.value as T
      }
      // decryptString(bytes) itself proves Keychain unlock — no redundant randomUUID() probe needed.
      const data: unknown = JSON.parse(this.cipher.decryptString(readFileSync(this.path)))
      if (!this.valid(data)) throw Error()
      PrivateRecord.putCache(this.path, {
        cipher: this.cipher,
        decryptFn: this.cipher.decryptString,
        encryptFn: this.cipher.encryptString,
        valid: this.valid,
        stamp,
        value: data,
      })
      return data
    } catch {
      PrivateRecord.cache.delete(this.path)
      throw Error('Could not read this account. Unlock secure storage on this Mac and try again.')
    }
  }

  /** Read-only cached snapshot without cloning. Callers must not mutate the returned object. */
  peek(): Readonly<T> | undefined {
    return this.loadCached()
  }

  read(): T | undefined {
    const data = this.loadCached()
    return data === undefined ? undefined : structuredClone(data)
  }

  write(data: T) {
    this.ensureWriteReady()
    const temp = this.path + '.' + randomUUID()
    try {
      if (!this.valid(data)) throw Error()
      const snapshot = structuredClone(data)
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      writeFileSync(temp, this.cipher.encryptString(JSON.stringify(snapshot)), { flag: 'wx', mode: 0o600 })
      renameSync(temp, this.path)
      const stamp = fileStamp(this.path)
      if (stamp) {
        PrivateRecord.putCache(this.path, {
          cipher: this.cipher,
          decryptFn: this.cipher.decryptString,
          encryptFn: this.cipher.encryptString,
          valid: this.valid,
          stamp,
          value: snapshot,
        })
      } else {
        PrivateRecord.cache.delete(this.path)
      }
    } catch {
      PrivateRecord.cache.delete(this.path)
      rmSync(temp, { force: true })
      throw Error('Could not save this account securely. Check Keychain access.')
    }
  }

  clear() {
    PrivateRecord.cache.delete(this.path)
    rmSync(this.path, { force: true })
  }
}
