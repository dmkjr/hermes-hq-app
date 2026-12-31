import { isSSHRecord, type SSHRecord } from './sshIdentity'
import { SSHGateway } from './sshGateway'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { accessHeaders, createRemoteSession, isRemoteCredentials, validAccess, type RemoteCredentials } from './remoteAuth'
import { createOpenClawCredentials, isOpenClawCredentials, openClawAddress, type OpenClawCredentials } from './openClawTransport'
import { isHermesCloud } from '../src/shared/browserSetup'
import type { AccessToken } from '../src/shared/gateways'
import type { RemoteGatewayState } from '../src/shared/types'

type Cipher = {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptString(plain: string): Buffer
  decryptString(data: Buffer): string
}
// Shared gateway secrets are used for enrollment only.
function isDeviceGrant(device: unknown): device is OpenClawCredentials {
  return isOpenClawCredentials(device) && !!device.deviceToken
}
// `harness` marks the Bots HQ runs itself. The rest is a complete device record,
// so an older HQ lists it as an offline gateway and keeps every other one.
type ClawAccount = { base: string; device: OpenClawCredentials; access?: AccessToken; harness?: 'hq' }
/** Part of what names this account everywhere, so it never changes. Nothing listens here unless phones may connect. */
export const hqAddress = 'ws://127.0.0.1:18931/'
// A service token only travels over an encrypted connection.
const validClawAccess = (base: string, access?: AccessToken) => access === undefined || (base.startsWith('wss://') && validAccess(access))
type Account = { id: string; name: string; credentials: RemoteCredentials | ClawAccount | SSHRecord }
type Saved = { active: string; accounts: Account[] }
const locked = 'HQ couldn’t open your saved gateways. Unlock Keychain and reopen HQ.'
const saveFailed = 'HQ couldn’t save your gateway securely. Unlock Keychain and try again.'

// One encrypted index, private to the desktop main process. A renderer gets
// gateway labels and public origins only. Never parse or import another app's vault.
export class GatewayAccounts {
  private saved?: Saved
  private path: string
  private links=new Map<string,SSHGateway>()
  private sessions = new Map<string, ReturnType<typeof createRemoteSession> & { revoke: () => void }>()
  private dropSession(id: string) {
    const saved = this.saved?.accounts.find(account => account.id === id)
    if (saved) this.directoryGrants.delete(saved.credentials)
    this.sessions.get(id)?.revoke()
    this.sessions.delete(id)
  }
  constructor(
    private root: string,
    private cipher: Cipher,
    private onSwitchingChange?: (available: boolean) => void,
  ) {
    this.path = join(root, 'gateways.bin')
  }
  private requireEncryption() {
    if (!this.cipher.isEncryptionAvailable() || this.cipher.getSelectedStorageBackend?.() === 'basic_text')
      throw new Error(locked)
  }
  // A fresh or cached index can be read without touching Keychain. Check both
  // directions before redeeming a one-time code or replacing a device grant.
  prepareSignIn() {
    this.read()
    try {
      this.requireEncryption()
      const probe = randomUUID()
      if (this.cipher.decryptString(this.cipher.encryptString(probe)) !== probe) throw new Error()
    } catch {
      throw new Error(saveFailed)
    }
  }
  private read() {
    if (this.saved) return this.saved
    if (!existsSync(this.path)) return (this.saved = { active: '', accounts: [] })
    try {
      this.requireEncryption()
      const data: Saved = JSON.parse(this.cipher.decryptString(readFileSync(this.path)))
      if (
        !Array.isArray(data.accounts) ||
        typeof data.active !== 'string' ||
        !data.accounts.every(
          (a) =>
            typeof a.name === 'string' && /^[0-9a-f-]{36}$/.test(a.id) &&
            ('device' in a.credentials
              ? openClawAddress(a.credentials.base) === a.credentials.base && isDeviceGrant(a.credentials.device) && validClawAccess(a.credentials.base, a.credentials.access)
              : 'ssh' in a.credentials ? isSSHRecord(a.credentials) : isRemoteCredentials(a.credentials)),
        ) ||
        (data.active && !data.accounts.some((a) => a.id === data.active))
      )
        throw new Error()
      for(const {credentials} of data.accounts){
        if ('device' in credentials || 'ssh' in credentials) continue
        if(credentials.username&&credentials.cookies)
          credentials.nativeDigest=createHash('sha256').update(credentials.base+'|'+credentials.username).digest('hex')
        delete credentials.username
      }
      return (this.saved = data)
    } catch {
      throw new Error(locked)
    }
  }
  // Local Hermes is always a choice alongside the saved remote gateways.
  get canSwitchGateways() {
    try {
      return this.read().accounts.length > 0
    } catch {
      // The local window remains available while the saved directory is locked.
      return false
    }
  }
  onDirectoryChange?: () => void
  private directoryGrants = new WeakMap<object, string>()
  /** Main-only, opaque incarnation. Reauthentication and changed grants revoke
   * offered rows without ever serializing account credentials to a renderer. */
  directoryGrant(id: string) {
    const credentials = this.find(id).credentials
    let grant = this.directoryGrants.get(credentials)
    if (!grant) { grant = randomUUID(); this.directoryGrants.set(credentials, grant) }
    return grant
  }
  private save(next: Saved) {
    const couldSwitch = this.canSwitchGateways
    const temp = this.path + '.' + randomUUID()
    try {
      this.requireEncryption()
      mkdirSync(this.root, { recursive: true, mode: 0o700 })
      writeFileSync(temp, this.cipher.encryptString(JSON.stringify(next)), { flag: 'wx', mode: 0o600 })
      renameSync(temp, this.path)
      this.saved = next
    } catch {
      rmSync(temp, { force: true })
      throw new Error(saveFailed)
    }
    if (couldSwitch !== this.canSwitchGateways) this.onSwitchingChange?.(this.canSwitchGateways)
    // Defer until the caller has finished replacing its authenticated session.
    queueMicrotask(() => this.onDirectoryChange?.())
  }
  list(active = this.read().active): RemoteGatewayState {
    return {
      active,
      gateways: this.read().accounts.map(({ id, name, credentials }) => ({
        id,
        name,
        base: credentials.base,
        ...('ssh' in credentials?{transport:'ssh' as const}:{}),
        ...('device' in credentials ? { engine: 'openclaw' as const } : {}),
        ...('device' in credentials && credentials.harness === 'hq' ? { harness: 'hq' as const } : {}),
        ...(!('ssh' in credentials) && credentials.access ? { access: true as const } : {}),
      })),
    }
  }
  private find(id: string) {
    const entry = this.read().accounts.find((a) => a.id === id)
    if (!entry) throw new Error('Select a saved gateway.')
    return entry
  }
  identity(id:string){
    const credentials=this.find(id).credentials
    if ('device' in credentials) return {user:'This Mac',provider:credentials.harness === 'hq' ? 'HQ' : 'OpenClaw'}
    if ('ssh' in credentials) return {user:credentials.ssh.user,provider:'SSH'}
    const {userId,provider='nous'}=credentials
    return {user:userId,provider}
  }
  nativeAccount(id:string){
    const credentials=this.find(id).credentials
    if ('device' in credentials || 'ssh' in credentials) return undefined
    const {base,userId,cookies,nativeDigest}=credentials
    return cookies?(nativeDigest?'digest:'+nativeDigest:undefined):base+'|nous:'+userId
  }
  name(id: string) {
    return this.find(id).name
  }
  select(id: string) {
    if (id !== '') this.find(id)
    if (this.read().active !== id) this.save({ ...this.read(), active: id })
  }
  add(credentials: RemoteCredentials, name: string, linkingFrom?: string) {
    if (!isRemoteCredentials(credentials)) throw new Error('Incomplete gateway sign-in.')
    const { accounts } = this.read()
    const prior = accounts.find(
      (a) => !('device' in a.credentials) && !('ssh' in a.credentials) && a.credentials.base === credentials.base && a.credentials.userId === credentials.userId &&
        (a.credentials.provider??'nous')===(credentials.provider??'nous'),
    )
    const id = prior?.id ?? randomUUID()
    if (id === linkingFrom) throw Error('This is the current gateway. Sign in to a different gateway.')
    const label = name.trim().slice(0, 64) || prior?.name || new URL(credentials.base).hostname
    const entry = { id, credentials, name: label }
    const active = linkingFrom === undefined ? id : this.read().active
    this.save({ active, accounts: [entry, ...accounts.filter((a) => a !== prior)] })
    this.dropSession(id)
    return id
  }
  sshRecord(id:string) {
    if(!id)return
    const entry=this.find(id).credentials
    if('ssh' in entry)return entry.ssh
  }
  ssh(id:string){
    const login=this.sshRecord(id)
    if(!login)return
    const prior=this.links.get(id)
    if(prior)return prior
    const connection=new SSHGateway(login)
    this.links.set(id,connection)
    return connection
  }
  release(id:string){
    this.links.get(id)?.close()
    this.links.delete(id)
  }
  close(){
    for (const id of this.sessions.keys()) this.dropSession(id)
    for(const id of this.links.keys())this.release(id)
  }
  saveSSH(record:SSHRecord,name:string,connection:SSHGateway,existing?:string){
    if(!isSSHRecord(record)||connection.login!==record.ssh)throw Error('Check this SSH account again.')
    const login=record.ssh
    if(existing){
      const prior=this.sshRecord(existing)
      if(!prior||prior.fingerprint!==login.fingerprint||prior.host!==login.host||prior.port!==login.port||
         prior.dashboard!==login.dashboard||prior.user!==login.user)throw Error('Select the original SSH account.')
    }
    const id=existing||randomUUID()
    const label=name.trim().slice(0,64)||(existing&&this.name(id))||login.host
    this.save({active:id,accounts:[{id,name:label,credentials:record},...this.read().accounts.filter(a=>a.id!==id)]})
    this.directoryGrants.delete(record)
    this.release(id)
    this.links.set(id,connection)
    return id
  }
  isOpenClaw(id: string) {
    return !!id && this.read().accounts.some(account => account.id === id && 'device' in account.credentials)
  }
  isHQ(id: string) {
    return !!id && this.read().accounts.some(({ id: other, credentials }) =>
      other === id && 'device' in credentials && credentials.harness === 'hq')
  }
  /** The account of the Bots HQ runs here, once they are turned on. */
  get hq(): string | undefined {
    return this.read().accounts.find(({ id }) => this.isHQ(id))?.id
  }
  /** One record at most. Its key pair and token only keep the record valid: windows never sign in with them. */
  addHQ(name = '') {
    const prior = this.hq
    if (prior) {
      this.select(prior)
      return prior
    }
    const id = randomUUID()
    const device: OpenClawCredentials = {
      privateKey: createOpenClawCredentials().privateKey,
      deviceToken: randomBytes(32).toString('base64url'),
    }
    const label = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 64) || 'HQ'
    this.save({ active: id, accounts: [
      { id, name: label, credentials: { base: hqAddress, device, harness: 'hq' } },
      ...this.read().accounts,
    ] })
    return id
  }
  openClaw(id: string) {
    const credentials = this.find(id).credentials
    if (!('device' in credentials)) throw Error('Choose an OpenClaw gateway.')
    return credentials
  }
  // Adding another device on an existing endpoint must never inherit its
  // chats or approvals. Only an explicit sign-in for that saved device can.
  addOpenClaw(base: string, device: OpenClawCredentials, name: string, existing?: string, stayInPicker = false, access?: AccessToken) {
    if (openClawAddress(base) !== base || !isDeviceGrant(device) || !validClawAccess(base, access)) throw Error('Incomplete OpenClaw sign-in.')
    if (existing) {
      const previous = this.openClaw(existing)
      if (previous.harness) throw Error('Choose an OpenClaw gateway.')
      if (previous.base !== base || previous.device.privateKey !== device.privateKey || (previous.device.tlsFingerprint && previous.device.tlsFingerprint !== device.tlsFingerprint))
        throw Error('The OpenClaw gateway changed. Add a new gateway instead.')
    }
    const id = existing || randomUUID()
    const label = name.trim().slice(0, 64) || (existing && this.name(existing)) || new URL(base).hostname
    const entry = {id, name: label, credentials: {base,device,...(access ? { access: { client: access.client, secret: access.secret } } : {})}}
    this.save({active:stayInPicker ? this.read().active : id,accounts:[entry,...this.read().accounts.filter(a=>a.id!==id)]})
    return id
  }
  rotateOpenClaw(id: string, previous: ClawAccount, device: OpenClawCredentials) {
    if (this.openClaw(id) !== previous || (device.management&&!previous.device.management) || previous.device.privateKey !== device.privateKey || previous.device.tlsFingerprint !== device.tlsFingerprint || !isDeviceGrant(device))
      throw Error('The sign-in changed. Reconnect.')
    const credentials = {...previous,device}
    const index = this.read()
    this.save({...index,accounts:index.accounts.map(a=>a.id===id?{...a,credentials}:a)})
    return credentials
  }
  rename(id:string,name:string) {
    const account=this.find(id)
    const label=(typeof name==='string' && name.trim())||''
    if(!label || label.length>64 || /[\u0000-\u001f\u007f]/.test(label)) throw Error('Use a gateway name between 1 and 64 characters.')
    this.save({...this.read(),accounts:this.read().accounts.map(a=>a===account?{...a,name:label}:a)})
  }
  access(id: string) {
    const credentials = this.find(id).credentials
    if ('ssh' in credentials || isHermesCloud(credentials.base) || credentials.base.startsWith('ws://'))
      throw Error('This gateway doesn’t use Cloudflare Access.')
    return credentials.access
  }
  /** Saves or removes the service token and keeps the sign-in. The next session carries the change. */
  async setAccess(id: string, change: { client: string; secret?: string } | null) {
    // An empty secret keeps the saved one, so a mistyped client ID can be fixed alone.
    const access = change && { client: change.client, secret: change.secret || this.access(id)?.secret || '' }
    this.access(id)
    if (access) accessHeaders(access)
    await this.sessions.get(id)?.settled()
    this.access(id)
    const index = this.read()
    this.save({ ...index, accounts: index.accounts.map((a) => {
      if (a.id !== id || 'ssh' in a.credentials) return a
      const { access: _old, ...rest } = a.credentials
      return { ...a, credentials: { ...rest, ...(access ? { access } : {}) } as RemoteCredentials | ClawAccount }
    }) })
    this.dropSession(id)
  }
  remove(id: string) {
    this.find(id)
    const { accounts, active } = this.read()
    this.save({ active: active === id ? '' : active, accounts: accounts.filter((a) => a.id !== id) })
    this.dropSession(id)
    this.release(id)
  }
  session(id: string):Omit<ReturnType<typeof createRemoteSession>, 'settled'> & {ssh?:SSHGateway} {
    const cached = this.sessions.get(id)
    if (cached) return cached
    const original = this.find(id).credentials
    if ('device' in original) throw Error('This action requires a Hermes gateway.')
    if('ssh' in original){
      const ssh=this.ssh(id)!
      return {authenticatedFetch:ssh.authenticatedFetch,access:undefined,ssh}
    }
    const lifetime = new AbortController()
    const client = { ...createRemoteSession(original, async (credentials) => {
      // A refresh that races with sign-out or a new sign-in cannot resurrect
      // the old grant. Always use the latest index when another gateway rotates.
      if (
        this.sessions.get(id) !== client ||
        credentials.base !== original.base ||
        credentials.userId !== original.userId ||
        credentials.provider !== original.provider
      )
        throw new Error('The sign-in changed. Reconnect.')
      const index = this.read()
      this.save({ ...index, accounts: index.accounts.map((a) => (a.id === id ? { ...a, credentials } : a)) })
    }, lifetime.signal), revoke: () => lifetime.abort() }
    this.sessions.set(id, client)
    return client
  }
  base(id: string) {
    return this.find(id).credentials.base
  }
}
