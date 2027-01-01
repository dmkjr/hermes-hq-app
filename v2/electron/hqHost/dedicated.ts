/** Standalone HQ, under its own unprivileged OS account. Never open the desktop profile. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { HQHostRequest } from '../../src/shared/hqHost'
import { GatewayAccounts } from '../accounts'
import type { SecureCipher } from '../privateRecord'
import type { ConfirmPhone, Interfaces } from './phones'
import { HQHostService } from './service'

export const providers = ['openai', 'anthropic', 'openrouter', 'ollama', 'lmstudio'] as const
export type Provider = typeof providers[number]
export type Provision =
  | { action: 'init'; provider: Provider; model: string; name: string; key?: string }
  | { action: 'restore'; file: string; password: string }

export type Machine = {
  home: string
  version: string
  platform: NodeJS.Platform
  fetch?: typeof fetch
  interfaces?(): Interfaces
}

export class SetupError extends Error {}

const privateFiles = 'Check ownership and permissions on the dedicated HQ folder and its private files.'

/** Refuse symlinks, hard-linked secrets, foreign ownership and loose modes. Never repair or replace a key. */
export function privatePath(path: string, directory = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
      !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1)) throw new SetupError(privateFiles)
  return true
}

export function serviceRoot(home: string) {
  if (process.getuid?.() === 0) throw new SetupError('Run HQ as a dedicated user without administrator privileges.')
  const root = join(realpathSync.native(home), '.hq-dedicated')
  privatePath(root, true)
  return root
}

/** SQLite releases the separate lease even on a crash. Acquire before touching the service socket or the chat store. */
export function acquire(root: string, creating: boolean) {
  if (!privatePath(root, true)) {
    if (!creating) throw new SetupError('Set up or restore your Bots before starting the service.')
    mkdirSync(root, { mode: 0o700 })
  }
  const file = join(root, 'owner.db')
  if (!privatePath(file)) writeFileSync(file, '', { mode: 0o600, flag: 'wx' })
  const lease = new DatabaseSync(file)
  try {
    lease.exec('PRAGMA trusted_schema=OFF; BEGIN EXCLUSIVE')
  } catch {
    lease.close()
    throw new SetupError('HQ is already running or the service folder is locked.')
  }
  return () => lease.close()
}

// PrivateRecord expects a synchronous device cipher. This key is local to the OS account,
// never in an argument, environment variable, log, backup or managed Bot folder.
function deviceCipher(key: Buffer): SecureCipher {
  if (key.length !== 32) throw new SetupError(privateFiles)
  const format = Buffer.from('HQD1')
  return {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(format)
      return Buffer.concat([format, nonce, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()])
    },
    decryptString(data) {
      if (data.length < 32 || !data.subarray(0, 4).equals(format)) throw new SetupError(privateFiles)
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(4, 16))
      cipher.setAAD(format)
      cipher.setAuthTag(data.subarray(-16))
      return Buffer.concat([cipher.update(data.subarray(16, -16)), cipher.final()]).toString('utf8')
    },
  }
}

function makeService(machine: Machine, root: string, folders: string, key: Buffer, confirm?: ConfirmPhone) {
  const cipher = deviceCipher(key)
  const accounts = new GatewayAccounts(join(root, 'hq-host'), cipher)
  const service = new HQHostService({
    ...machine, root, folders, cipher, accounts, dedicated: true,
    readOnly: () => false,
    // No desktop app sign-ins, inherited secrets, shell, GUI prompts or unattended Full access.
    environment: () => ({}), apps: () => [],
    log() {}, showItemInFolder() {}, trash: async () => { throw new Error() },
    phones: confirm ? {
      interfaces() {
        // An interface can disappear during enumeration. Stay offline until the next check.
        try { return (machine.interfaces ?? networkInterfaces)() } catch { return {} }
      },
      confirm, confirmFull: async () => false,
      macName: () => machine.platform === 'linux' ? 'HQ · Linux' : 'HQ · Mac',
      localName: () => '',
    } : undefined,
  })
  return { service, accounts }
}

/** Only init and restore may provision a new account. Neither registers a service or listens for a phone. */
export async function provision(machine: Machine, plan: Provision) {
  const root = serviceRoot(machine.home)
  const release = acquire(root, true)
  try {
    const dir = join(root, 'hq-host')
    const folders = join(root, 'Bots')
    if (privatePath(dir, true) || privatePath(folders, true))
      throw new SetupError('This computer already has dedicated Bot data. Use an empty account to set up or restore.')
    const key = randomBytes(32)
    // Restore already stages both directories, and rewrites attachment paths to the final location.
    const staging = plan.action === 'init' ? mkdtempSync(join(root, '.setup-')) : undefined
    const { accounts, service } = makeService(machine, staging ?? root, folders, key)
    const ask = (q: HQHostRequest) => service.request(q, async () => undefined)
    try {
      if (plan.action === 'restore') {
        const result = await service.request({ action: 'restoreBots', password: plan.password }, async () => plan.file)
        if (!result.backup) throw new SetupError('Restore did not finish.')
        writeFileSync(join(dir, 'device.key'), key, { flag: 'wx', mode: 0o600 })
        accounts.addHQ()
        return result.backup
      }
      if (!providers.includes(plan.provider) || !plan.model.trim() || !plan.name.trim() ||
          plan.name.length > 60 || plan.model.length > 256 || /[\p{Cc}\p{Cf}]/u.test(plan.name + plan.model))
        throw new SetupError('Choose a provider, model and short Bot name.')
      const provider = plan.provider
      if (provider === 'ollama' || provider === 'lmstudio') {
        if (plan.key !== undefined) throw new SetupError('Set up local models without a key.')
      } else if (!plan.key) throw new SetupError('Enter a provider key.')
      await ask({ action: 'connect', provider, key: plan.key })
      const { models } = await ask({ action: 'models', provider })
      if (!models?.some(model => model.id === plan.model))
        throw new SetupError('The provider did not list this model. Check its model ID and try again.')
      await ask({ action: 'start', bot: { name: plan.name, model: { provider, model: plan.model }, access: 'ask' } })
      await service.close()
      const prepared = join(staging!, 'hq-host')
      writeFileSync(join(prepared, 'device.key'), key, { flag: 'wx', mode: 0o600 })
      renameSync(prepared, dir)
    } finally {
      await service.close()
      if (staging) rmSync(staging, { recursive: true, force: true })
    }
  } finally { release() }
}

/** The caller holds the exclusive lease until close() settles. Never bootstrap from an empty or damaged profile. */
export function openDedicated(machine: Machine, root: string, confirm: ConfirmPhone) {
  const dir = join(root, 'hq-host')
  if (!privatePath(dir, true) || !privatePath(join(dir, 'device.key')) ||
      !privatePath(join(dir, 'host.db')) || !privatePath(join(dir, 'gateways.bin')))
    throw new SetupError('Set up or restore your Bots before starting the service.')
  for (const file of ['phones', 'mac-certificate', 'keys.bin', 'host.db-shm', 'host.db-wal']) privatePath(join(dir, file))
  if (!privatePath(join(root, 'Bots'), true)) throw new SetupError(privateFiles)
  const key = readFileSync(join(dir, 'device.key'))
  const { service, accounts } = makeService(machine, root, join(root, 'Bots'), key, confirm)
  if (!accounts.hq) throw new SetupError('HQ could not open the saved account.')
  return service
}
