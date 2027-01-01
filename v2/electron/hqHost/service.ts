import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { dirname, isAbsolute, join, parse } from 'node:path'
import { hqAccess, type HQBotDraft, type HQHostReply, type HQHostRequest, type HQHostStatus, type HQPhones, type HQProviderID } from '../../src/shared/hqHost'
import { record, string } from '../../src/shared/identity'
import { modelSharing } from '../../src/shared/hqSetup'
import type { DesktopEvent } from '../../src/shared/types'
import type { GatewayAccounts } from '../accounts'
import { say } from '../dialogText'
import type { Files } from '../files'
import type { SecureCipher } from '../privateRecord'
import { MacCertificate, pinOf, type MacIdentity } from './certificate'
import { projectFile, type ComposioQuery } from '../composio'
import { InstalledAgents } from './installedAgent'
import { HostChannels, type BeforeChannelChat, type ChannelTarget } from './channels'
import { HostApps } from './apps'
import { DirectApps } from './directApps'
import { HostMcp, type McpOptions } from './mcp'
import { HostAssistance } from './assistance'
import { createHostBackup, HostBackupError, restoreHostBackup } from './backup'
import { HostStore } from './store'
import { Spending } from './spending'
import { BotFiles } from './botFiles'
import { HQChat } from './chat'
import { findApp, type AppName } from './cli'
import { createClaudeDriver } from './drivers/claude'
import { createCodexDriver } from './drivers/codex'
import { patientFetch } from './drivers/patient'
import { eraseBots, hasBotData, type ConfirmErase } from './erase'
import type { ConfirmFallbacks } from './fallbacks'
import { HQHost } from './host'
import { HermesImport } from './hermesImport'
import { HostJobs } from './jobs'
import { RemoteAccess, relayDomain, type RelayDial } from './remote'
import { PhoneDoor, phonePort, type DoorDeps } from './listener'
import { fullMethod, skillMethods } from './phoneBots'
import { providerMethods, providersChanged } from './phoneProviders'
import { PhonePush, pushMethod, type PhoneRelay } from './phonePush'
import { addressesOf, dedicatedAddress, Phones, type ConfirmPhone, type Interfaces } from './phones'
import { isPrivate, locate, nearSkills, realPlace, realRules, Refusal, visible, within, type Place, type Rules } from './policy'
import { HostProviders } from './providers'
import { recallTools } from './recall'
import { HostSkills } from './skills'
import { usageMethods } from './usage'
import { HostTiles } from './tiles'
import { taskTools } from './taskTools'
import { hostTools } from './tools'
import { HostError, type Driver, type DriverRegistry, type HostDeps, type HostListener } from './types'
import { hostWire, localPrincipal } from './wire'

export type HQHostServiceDeps = McpOptions & {
  /** HQ's own data folder. The Bots' data goes in `hq-host` there. */
  root: string
  /** Where new Bots get their folder: `~/HQ/Bots`. */
  folders: string
  home: string
  version: string
  cipher: SecureCipher
  accounts: Pick<GatewayAccounts, 'hq' | 'addHQ' | 'prepareSignIn' | 'list' | 'remove' | 'select'>
  readOnly(): boolean
  /** The person's own environment, with their PATH. */
  environment(): NodeJS.ProcessEnv
  log: NonNullable<HostDeps['log']>
  /** Moves a folder to the Trash. */
  trash(folder: string): Promise<void>
  /** Shows a folder in Finder or File Explorer. */
  showItemInFolder(folder: string): void
  /** Opens a page in this computer's browser. */
  openExternal?(url: string): Promise<void>
  controls?: { tools: import('./types').ToolFactory; forget: NonNullable<HostDeps['forgetBrowser']> }
  macApps?: import('../macAccess').MacBridge
  macGoogle?: import('./googleApps').MacGoogle
  /** Where other apps say they keep their files. A test looks in its own home folder only. */
  skillEnvironment?(): NodeJS.ProcessEnv
  /** Hears everything the host tells its clients, whether or not a window is open. */
  events?: HostListener
  /** Whether any of these Bots is working, so the computer must not go to sleep. */
  awake?: HostDeps['awake']
  /** HQ as people install it. */
  packaged?: boolean
  platform?: NodeJS.Platform
  fetch?: typeof fetch
  beforeChannelChat?: BeforeChannelChat
  /** Tests bring their own. */
  apps?: () => Driver[]
  /** Makes a picture smaller for a phone. */
  shrink?: HostDeps['shrink']
  /** Only the standalone service opts in. No renderer action can select this mode. */
  dedicated?: boolean
  /** Lets an iPhone or iPad use these Bots. */
  phones?: PhoneOptions
}
export type PhoneOptions = {
  /** Dialogs of the system's, which no window can answer. An aborted one closes by itself. */
  remoteDomain?: string
  relayDial?: RelayDial
  chooseHermes?(name: string): Promise<string | undefined>
  confirm: ConfirmPhone
  confirmFull(name: string, signal?: AbortSignal): Promise<boolean>
  /** The rest is for tests. */
  relay?: PhoneRelay
  interfaces?(): Interfaces
  /** What the person calls this Mac. */
  macName?(): string
  /** What it is called on the home network, without `.local`. */
  localName?(): string
  port?: number
  /** Only a phone in a simulator on this Mac can connect, and codes may then hold 127.0.0.1. Never set in the app. */
  loopback?: boolean
  now?(): number
  limits?: DoorDeps['limits']
  /** How long the Mac still listens for a phone that was just turned away, so that it can hear why. */
  linger?: number
}
type Confirm = (name: string, autoApprove: boolean) => Promise<boolean>
export type ConfirmChatModel = (question: { bot: string; model: string; label: string; detail: string }) => Promise<boolean>
type Core = { host: HQHost; installed: InstalledAgents; assistance: HostAssistance; jobs: HostJobs; skills: HostSkills; files: BotFiles; apps: HostApps; direct: DirectApps; mcp: HostMcp; tiles: HostTiles; channels: HostChannels }

const lingerMs = 20_000
const failed = 'HQ couldn’t do that. Try again.'
const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const known: readonly string[] = ['anthropic', 'openai', 'openrouter', 'ollama', 'lmstudio', 'codex', 'claude-code']
const providerID = (value: unknown) => {
  if (typeof value !== 'string' || !(known.includes(value) || /^custom-[0-9a-f]{8}$/.test(value)))
    throw invalid('Choose where the Bot gets its answers.')
  return value as HQProviderID
}
/** Text from a window, or nothing. The host checks what it means. */
const words = (value: unknown, most: number, message: string) => {
  if (value === undefined) return
  if (typeof value !== 'string' || value.length > most) throw invalid(message)
  return value
}
const botID = (value: unknown) => {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) throw invalid('Choose an available Bot.')
  return value
}

/** The Bots HQ runs on this computer, for every window. Nothing starts before someone asks for them. */
export class HQHostService {
  private readonly dir: string
  /** `~/HQ/Skills`, beside the Bots' folders. */
  private readonly skillsDir: string
  private readonly hermes: HermesImport
  private readonly platform: NodeJS.Platform
  private core?: Core
  private started = false
  private sources?: HostProviders
  private readonly names = new Map<string, string>()
  private readonly modelNames = new Map<string, string>()
  /** Folders a person picked in the system's own dialog since HQ opened. */
  private readonly picked = new Set<string>()
  private starting?: Promise<HQHostReply>
  private stopping?: Promise<void>
  private closed = false
  private maintenance = false
  private requests = 0
  private exporting?: Promise<HQHostReply>
  private phones?: Phones
  private certificate!: MacCertificate
  private authorizing?: { id: string; stop: AbortController }
  private door?: PhoneDoor
  private relay?: RemoteAccess
  /** Opening and closing the door, one after the other. */
  private doorWork: Promise<void> = Promise.resolve()
  private doorProblem?: string
  private doorAgain?: NodeJS.Timeout
  /** Closes the door once nobody is left who may call. */
  private doorEnd?: { timer: NodeJS.Timeout; at: number }
  /** Codes being made. The door opens before there is one. */
  private adding = 0
  private identity?: MacIdentity
  /** Asked for again whenever phones may need it. macOS changes the second one by itself when another Mac has it. */
  private mac = { name: 'Mac', local: '' }

  constructor(private readonly deps: HQHostServiceDeps) {
    this.dir = join(deps.root, 'hq-host')
    this.skillsDir = join(dirname(deps.folders), 'Skills')
    this.hermes = new HermesImport(this.dir, deps.folders)
    this.platform = deps.platform ?? process.platform
    this.loadPhoneServices()
  }
  /** Erasing the files must also forget every in-memory pairing, relay secret and certificate. */
  private loadPhoneServices() {
    const { deps } = this
    this.identity = undefined
    this.certificate = new MacCertificate(join(this.dir, 'mac-certificate'), deps.cipher)
    if (deps.phones && !deps.dedicated && this.platform === 'darwin' && relayDomain(deps.phones.remoteDomain)) {
      this.relay = new RemoteAccess(deps.phones.remoteDomain!, join(this.dir, 'remote'), deps.cipher,
        (stream) => {
          if (this.door && this.phones?.on) this.door.remote(stream)
          else stream.destroy()
        }, () => this.door?.changed(), deps.phones.relayDial)
    }
    if (deps.phones && (this.platform === 'darwin' || (deps.dedicated && this.platform === 'linux')))
      this.phones = new Phones({
        path: join(this.dir, 'phones'), cipher: deps.cipher, now: deps.phones.now ?? Date.now, confirm: deps.phones.confirm,
        readOnly: deps.readOnly,
        dropped: (id) => {
          if (this.authorizing?.id === id) this.authorizing.stop.abort()
          // It comes back at once to hear why it was cut off.
          if (this.door?.here(id)) this.trimDoor(true)
          this.door?.drop(id)
          this.core?.host.forgetPhone(id)
          this.core?.apps.forgetPhone(id)
          this.core?.direct.forgetPhone(id)
          // A future pairing must not inherit a removed phone's public route.
          if (this.relay && !this.phones?.list(() => false).length) {
            try { this.relay.enable(false) } catch { this.deps.log('remote', { ok: false }) }
          }
        },
        fewer: (talking) => this.trimDoor(talking),
      })
  }

  // ------------------------------------------------------------- Lifecycle

  /** When HQ opens: schedules and waiting messages go on, once a person turned these Bots on. */
  launch() {
    try {
      if (!this.deps.accounts.hq) return
      if (this.deps.dedicated) {
        // A damaged service must fail before any queued message or job can run.
        this.supported().list(() => false)
        if (!this.providers().storage()) throw new HostError('UNAVAILABLE', 'Check the saved provider keys before restarting HQ.')
      }
      this.begin()
    } catch (error) {
      if (this.deps.dedicated) throw error
      // Opening the window says what is wrong.
      this.deps.log('launch', { ok: false, error: kindOf(error) })
    }
  }
  /** Startup health never opens the database or starts work. */
  get running() {
    return this.started && !this.stopping && !this.closed
  }
  /** HQ became read-only: replies end here, with the commands and apps behind them. */
  halt() {
    this.authorizing?.stop.abort()
    this.core?.channels.stop()
    this.core?.host.stopAll()
    this.core?.apps.clear()
    this.core?.installed.clear()
    this.core?.direct.clear()
    this.core?.mcp.clear()
    // Nobody new gets in, also not with a yes that comes later.
    this.phones?.cancelCodes(true)
    this.door?.changed()
  }
  /** Changes are allowed again, so what waited goes on without another request. */
  accessChanged() {
    this.core?.host.resume()
    if (this.started) this.core?.channels.start()
    this.door?.changed()
  }
  /** This Mac goes to sleep. */
  phoneSleep() {
    this.core?.host.suspend()
  }
  /** It is back. Phones can't know that their connection is dead, so they are made to dial again. */
  phoneWake() {
    this.core?.host.wake()
    void this.core?.assistance.tick()
    this.door?.hangUp()
    if (this.door) void this.nameMac().then(() => this.door?.changed())
  }
  /** What a Bot is called, for an alert. */
  botName(id: string) {
    return this.core?.host.bots.get(id)?.name
  }
  /**
   * The real place of a file or folder this Bot keeps in its own folder. Everything else on the computer stays closed to
   * windows, also what a link inside the folder leads to.
   */
  file(profile: string, path: string) {
    const bot = this.on(false).host.bots.get(botID(profile))
    if (!bot) throw gone()
    let folder: string, found: Place
    try {
      const rules = realRules({ home: this.deps.home, dataDir: this.dir, folder: bot.folder, platform: this.platform })
      folder = rules.folder
      found = locate(path, rules)
    } catch (error) {
      if (error instanceof Refusal) throw invalid('This file is no longer there.')
      throw error
    }
    if (!found.inside || found.own || found.private || found.network)
      throw invalid('HQ only opens files in this Bot’s own folder. Ask the Bot to put a copy there.')
    return { folder, path: found.path }
  }
  /** The place of a file that this Bot's chat has, by the id in its list of files. */
  chatFile(profile: string, sid: string, id: string) {
    const { files } = this.on(false)
    const found = files.find(sid, id)
    if (found.agentId !== botID(profile)) throw new HostError('NOT_FOUND', 'This file is no longer in this chat.')
    return { folder: found.folder, path: found.path }
  }
  /** The tiles of these Bots, for windows. */
  get tiles() {
    return this.on(false).tiles
  }
  /** The place of a file on a task. */
  taskFile(id: string, item: string) {
    return this.on(false).host.tasks.file(id, item)
  }
  /** Where this Bot works, for reading the paths in its chats. */
  botFolder(profile: string) {
    return this.core?.host.bots.get(botID(profile))?.folder ?? ''
  }
  /** How many Bots are replying right now. */
  working() {
    return this.core?.host.busy() ?? 0
  }
  /** Ends every reply and every program these Bots started. They can be opened again. */
  stop(): Promise<void> {
    return (this.stopping ??= this.end().finally(() => (this.stopping = undefined)))
  }
  /** HQ is quitting. */
  async close() {
    this.closed = true
    await this.stop()
  }
  private async end() {
    this.core?.channels.stop()
    this.hermes.clear()
    await this.core?.assistance.close()
    if (this.exporting) await this.exporting.catch(() => {})
    const { core, sources } = this
    core?.installed.clear()
    core?.direct.clear()
    core?.mcp.clear()
    this.phones?.cancelCodes(true)
    await this.shutDoor()
    this.core = undefined
    this.sources = undefined
    this.started = false
    try {
      core?.jobs.close()
    } finally {
      // The host lets go of the providers as well.
      await (core ? core.host.close() : sources?.close())
      this.deps.awake?.(false)
    }
  }

  private available() {
    if (this.maintenance) throw invalid('Wait for the Bot data transfer to finish.')
  }
  private providers() {
    this.available()
    if (this.closed || this.stopping) throw new HostError('UNAVAILABLE', 'These Bots are stopping. Try again in a moment.')
    if (this.sources) return this.sources
    const { deps } = this
    const find = (name: AppName) => (again?: boolean) =>
      findApp(name, { env: deps.environment(), home: deps.home, platform: this.platform, packaged: deps.packaged, again })
    return (this.sources = new HostProviders({
      dir: this.dir,
      cipher: deps.cipher,
      fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
      patient: deps.fetch ?? patientFetch,
      apps: deps.apps?.() ?? [
        createCodexDriver({ find: find('codex'), version: deps.version, platform: this.platform, home: deps.home, dataDir: this.dir }),
        createClaudeDriver({
          find: find('claude'), version: deps.version, now: Date.now, platform: this.platform, home: deps.home, dataDir: this.dir,
        }),
      ],
    }))
  }
  private open(): Core {
    this.available()
    if (this.core) return this.core
    const { deps } = this
    const providers = this.providers()
    // The names are kept, as a chat's list of models only carries ids.
    const drivers: DriverRegistry = {
      get: (id) => providers.get(id),
      list: async (refresh) => this.named(await providers.list(refresh)),
      models: async (refresh) => {
        const all = await providers.models(refresh)
        this.named(all.map((one) => one.provider))
        for (const { provider, models } of all) for (const { id, name } of models) this.modelNames.set(provider.id + '/' + id, name)
        return all
      },
      close: () => providers.close(),
    }
    const work = hostTools({ folderOnly: deps.dedicated, home: deps.home, dataDir: this.dir, env: deps.environment(), platform: this.platform, readOnly: deps.readOnly })
    const host: HQHost = new HQHost({
      dir: this.dir, folders: deps.folders, folderOnly: deps.dedicated, version: deps.version, drivers, fallbackProviders: providers, readOnly: deps.readOnly, log: deps.log, awake: deps.awake, shrink: deps.shrink,
      recipient: ({ provider, model }) => {
        const { name, address, remote } = providers.recipient(provider, model)
        const host = address && URL.parse(address)?.host
        return { label: host && name !== host ? name + ' (' + host + ')' : name, address, remote }
      },
      macName: () => this.mac.name,
      phone: (id) => (this.phones?.has(id) ? this.phones.asHost(id) : undefined),
      tools: (context) => [...work(context), ...recallTools(context), ...skills.tools(context), ...jobs.tools(context), ...apps.tools(context), ...direct.tools(context), ...mcp.tools(context), ...installed.tools(context), ...(deps.controls?.tools(context) ?? []), ...tiles.tools(context), ...taskTools(context, { tasks: host.tasks, store: host.store, now: Date.now, checkWritable: () => this.checkWritable() })],
      notionGrant: id => deps.dedicated ? undefined : direct.notionGrant(id),
      notionRead: (bot, guard) => deps.dedicated ? undefined : direct.tools({ bot, guard }, true)[0],
      forgetBrowser: deps.controls?.forget,
      skills: (bot) => skills.forBot(bot),
      copied: (from, to) => {
        skills.copyBot(from, to)
        apps.copyBot(from, to)
      },
    })
    const installed: InstalledAgents = new InstalledAgents({
      dir: this.dir, home: deps.home, cipher: deps.cipher, environment: deps.environment,
      bot: id => host.store.getBot(id),
      available: id => !deps.dedicated && !!deps.accounts.hq && !deps.readOnly() && !this.stopping && !this.closed &&
        host.spending.allowsUnmetered(id),
    })
    const direct = new DirectApps({
      dir: this.dir, cipher: deps.cipher, readOnly: deps.readOnly, openExternal: deps.openExternal, fetch: deps.fetch,
      bot: (id) => host.store.getBot(id), changed: () => {
        host.workflows.accessChanged()
        host.runner.emit('hq.apps.changed', {})
      },
      tell: ({ phone }, name) => host.runner.emit('hq.access.changed', { kind: 'app', action: 'access', name,
        phone: { id: phone.id, name: phone.name }, at: (deps.phones?.now ?? Date.now)() }),
    })
    let jobs: HostJobs, skills: HostSkills, apps: HostApps, mcp: HostMcp, tiles: HostTiles, assistance: HostAssistance
    const channels = new HostChannels({ host, dir: this.dir, cipher: deps.cipher, readOnly: deps.readOnly,
      fetch: deps.fetch, beforeChat: deps.beforeChannelChat })
    channels.bindWorkflows()
    const files = new BotFiles({ store: host.store, home: deps.home, dataDir: this.dir, platform: this.platform, shrink: deps.shrink })
    try {
      jobs = new HostJobs({ db: host.store.db, runner: host.runner, readOnly: deps.readOnly })
      skills = new HostSkills({
        db: host.store.db, dir: this.skillsDir, home: deps.home, platform: this.platform, readOnly: deps.readOnly,
        bots: () => host.bots.list(), trash: deps.trash, reveal: deps.showItemInFolder, env: deps.skillEnvironment ?? deps.environment,
      })
      apps = new HostApps({
        native: this.platform === 'darwin' ? deps.macApps : undefined,
        google: this.platform === 'darwin' ? deps.macGoogle : undefined,
        db: host.store.db, file: projectFile(this.dir, deps.cipher), bots: () => host.bots.list(), readOnly: deps.readOnly, fetch: deps.fetch,
        open: async (url) => {
          if (!deps.openExternal) throw Error('Could not open the sign-in page. Check your default browser.')
          await deps.openExternal(url)
        },
        changed: () => host.runner.emit('hq.apps.changed', {}),
        told: (what, { id, name }) => host.runner.emit('hq.access.changed', { ...what, kind: 'app', phone: { id, name }, at: (deps.phones?.now ?? Date.now)() }),
      })
      mcp = new HostMcp({
        dir: this.dir, db: host.store.db, bots: () => host.store.bots(), cipher: deps.cipher, home: deps.home,
        environment: deps.environment, fetch: deps.fetch, confirmMcp: deps.confirmMcp, mcpProviders: deps.mcpProviders,
        readOnly: () => deps.readOnly() || this.closed || !!this.stopping || !deps.accounts.hq,
        changed: (by, event) => {
          host.runner.emit('hq.apps.changed', {})
          if (by && event) host.runner.emit('hq.access.changed', { ...event, kind: 'app',
            phone: { id: by.phone.id, name: by.phone.name }, at: Date.now() })
        },
      })
      if (!deps.dedicated) host.addMethods(mcp.methods)
      host.addMethods(jobs.methods)
      if (this.phones && deps.phones?.chooseHermes) host.addMethods(this.hermes.phoneMethods(
        { host, jobs }, deps.phones.chooseHermes, () => {
          this.checkWritable()
          if (!this.running || this.core?.host !== host || !this.deps.accounts.hq) throw gone()
        }, value => this.draft(value),
      ))
      host.addMethods(apps.methods)
      if (!deps.dedicated) host.addMethods(direct.methods)
      host.addMethods(channels.methods)
      host.addMethods(skillMethods(host, skills))
      assistance = new HostAssistance({ host, skills, work, now: Date.now, readOnly: deps.readOnly,
        log: () => deps.log('assistance', { ok: false }) })
      host.addMethods(files.methods)
      host.addMethods(usageMethods({ store: host.store, spending: host.spending, now: deps.phones?.now ?? Date.now, modelName: (id) => this.modelNames.get(id) }))
      host.addMethods(providerMethods(providers, {
        bots: () => host.bots.list(), checkWritable: () => this.checkWritable(), emit: host.runner.emit, now: deps.phones?.now ?? Date.now,
        named: (list) => void this.named(list),
      }))
      tiles = new HostTiles({
        store: host.store, files, home: deps.home, dataDir: this.dir, platform: this.platform, readOnly: deps.readOnly, emit: host.runner.emit,
      })
      host.addMethods(tiles.methods)
      host.tasks.use(files.forTasks)
      const phones = this.phones
      if (phones) {
        const push = new PhonePush({
          targets: () => this.core?.host === host && !this.stopping && !this.closed ? phones.pushTargets() : [],
          gone: (id, stale) => phones.pushGone(id, stale),
          job: (id) => !!host.store.getRun(id)?.job,
          send: deps.phones?.relay,
        })
        host.addMethods(pushMethod((id, registration) => phones.setPush(id, registration), () => this.checkWritable(), deps.phones?.now))
        host.listen((event, payload) => push.receive(event, payload))
      }
      if (!deps.dedicated) host.addMethods(fullMethod({
        cancel: (id) => { if (this.authorizing?.id === id) this.authorizing.stop.abort() },
        confirm: async (id, name) => {
          if (!deps.phones || this.authorizing || !this.supported().has(id)) return false
          const connected = this.door
          const stop = new AbortController()
          this.authorizing = { id, stop }
          const timer = setTimeout(() => stop.abort(), 20_000)
          try {
            const allowed = await deps.phones.confirmFull(name, stop.signal)
            return allowed && !stop.signal.aborted && connected === this.door && (!connected || connected.here(id)) && this.supported().asHost(id).name === name
          } finally {
            clearTimeout(timer)
            this.authorizing = undefined
          }
        },
        is: (phone) => this.supported().asHost(phone).full, set: (phone, full) => this.setFull(phone, full),
        checkWritable: () => this.checkWritable(), emit: host.runner.emit, now: deps.phones?.now ?? Date.now,
      }))
      host.listen((event, payload) => {
        if (event === 'agents.changed') {
          channels.refresh()
          installed.cancel(string(payload.agentId))
        }
        if (event !== 'agents.changed' || payload.action !== 'deleted') return
        jobs.removeBot(string(payload.agentId))
        skills.removeBot(string(payload.agentId))
        installed.remove(string(payload.agentId))
        mcp.removeBot(string(payload.agentId))
        apps.removeBot(string(payload.agentId))
        direct.removeBot(string(payload.agentId))
        tiles.removeBot(string(payload.agentId))
      })
      if (deps.events) host.listen(deps.events)
    } catch (error) {
      this.sources = undefined
      void host.close()
      throw error
    }
    return (this.core = { host, jobs, skills, files, apps, direct, mcp, tiles, channels, assistance, installed })
  }
  /** Lets replies and schedules run. */
  private begin() {
    const core = this.open()
    if (!this.started) {
      core.host.start()
      core.jobs.start()
      core.channels.start()
      core.assistance.start()
      this.started = true
      void this.nameMac()
      // Nothing is read or made for people without a phone.
      if (this.phones && existsSync(join(this.dir, 'phones'))) void this.openDoor()
    }
    return core
  }
  private named<T extends { id: string; name: string }>(list: T[]) {
    for (const { id, name } of list) this.names.set(id, name)
    return list
  }

  // ---------------------------------------------------------------- Phones

  /** Asks macOS what this Mac is called, without holding up a window. */
  private async nameMac() {
    const { phones } = this.deps
    if (!this.phones || !phones) return
    const ask = (key: string) => new Promise<string>((done) =>
      execFile('/usr/sbin/scutil', ['--get', key], { timeout: 3000 }, (error, out) => done(error ? '' : out.trim())))
    const [name, local] = await Promise.all([phones.macName?.() ?? ask('ComputerName'), phones.localName?.() ?? ask('LocalHostName')])
    this.mac = {
      name: name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 80) || this.mac.name,
      local: /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(local) ? local.toLowerCase() : '',
    }
  }
  private addresses(): HQPhones['addresses'] {
    const phones = this.deps.phones!
    if (this.deps.dedicated) {
      const address = dedicatedAddress((phones.interfaces ?? networkInterfaces)(), this.platform)
      return address ? [{ address, kind: 'tailscale' }] : []
    }
    return addressesOf(this.mac.local, (phones.interfaces ?? networkInterfaces)(), phones.loopback)
  }
  /** Interface changes must never shift a dedicated listener onto another network. */
  refreshDedicatedNetwork() {
    if (!this.deps.dedicated || !this.running || !this.phones) return
    if (this.door && this.door.dedicatedAddress !== this.addresses()[0]?.address) this.closeDoor()
    if (!this.door && this.expecting()) return this.openDoor()
  }

  dedicatedPaired(id: string) {
    return this.deps.dedicated && this.supported().redeemed(id)
  }

  /** Read only. Never probes a provider or opens an inactive account. */
  dedicatedStatus() {
    if (!this.deps.dedicated || !this.running || !this.core) throw invalid('Run Bots on this Mac first.')
    const paired = this.supported().list(id => !!this.door?.here(id))
    const bots = this.core.host.bots.list()
    const needsProvider = bots.filter(({ model }) => !model || !this.providers().isSaved(model.provider)).length
    return {
      running: true, platform: this.platform, bots: bots.length, needsProvider, replying: this.working(),
      schedules: this.core.jobs.summary(), network: this.addresses().length ? 'ready' : 'unavailable',
      phones: paired.map(({ id, kind, added, here, seen }) => ({ id, kind, added, here, seen })),
      access: !this.expecting() ? 'off' : this.doorProblem ? 'retrying' : this.door ? 'listening' : 'starting',
    }
  }

  /** What every phone is told about this Mac. */
  private phoneInfo() {
    const port = this.door?.port ?? phonePort
    return {
      macId: this.identity?.macId ?? '', macName: this.mac.name, readOnly: this.deps.readOnly(),
      routes: this.addresses().map(({ address }) => address + ':' + port),
      ...(this.deps.dedicated ? { dedicated: this.platform } : {}),
      // Only a phone with a verified local pairing may learn the public route.
      ...(this.relay?.route ? { remote: this.relay.route } : {}),
    }
  }
  /** Whether any phone may call: one that was let in, or the one a code is shown to. */
  private expecting() {
    try {
      return !!this.phones && (this.phones.expected || this.adding > 0)
    } catch {
      // The list can't be read right now. Its phones may well be there.
      return true
    }
  }
  /** Stops listening once nobody may call any more. Where a phone was just turned away it may ask why first. */
  private trimDoor(talking: boolean) {
    const wait = talking ? (this.deps.phones?.linger ?? lingerMs) : 0
    const at = Date.now() + wait
    if (this.doorEnd && this.doorEnd.at >= at) return
    clearTimeout(this.doorEnd?.timer)
    const timer = setTimeout(() => {
      this.doorEnd = undefined
      if (!this.expecting()) this.closeDoor()
    }, wait)
    timer.unref()
    this.doorEnd = { timer, at }
  }
  /** Follows what the person chose. Safe to call at any time and as often as needed. */
  private openDoor() {
    return (this.doorWork = this.doorWork.then(async () => {
      const { phones, core } = this
      const options = this.deps.phones
      clearTimeout(this.doorAgain)
      if (!phones || !options || !core || !this.started || this.door || this.closed || this.stopping) return
      let door: PhoneDoor | undefined
      try {
        // Said here and not by `expecting`, as a list that can't be read is a problem to show.
        if (!phones.expected && !this.adding) return
        await this.nameMac()
        const address = this.deps.dedicated ? this.addresses()[0]?.address : undefined
        if (this.deps.dedicated && !address) throw new HostError('UNAVAILABLE', 'Turn on Tailscale on this computer and try again.')
        const now = options.now ?? Date.now
        if (this.deps.dedicated && phones.list(() => false).length && !this.certificate.read())
          throw new HostError('UNAVAILABLE', 'Check the saved phone certificate before restarting HQ.')
        this.identity = this.certificate.get(this.mac.local && this.mac.local + '.local', now())
        door = new PhoneDoor({
          ...(address ? { dedicated: { address, platform: this.platform } } : {}),
          host: core.host, phones, identity: this.identity, port: options.port ?? phonePort, loopback: options.loopback, now,
          interfaces: options.interfaces ?? networkInterfaces, info: () => this.phoneInfo(), log: this.deps.log, limits: options.limits,
        })
        await door.open()
        this.doorProblem = undefined
        this.door = door
        if (phones.list(() => false).length) {
          try { this.relay?.start() } catch { this.deps.log('remote', { ok: false }) }
        }
        // It was turned off, or HQ began to quit, in the meantime.
        if (!this.expecting() || this.core !== core || this.stopping || this.closed) this.closeDoor()
      } catch (error) {
        door?.close()
        this.deps.log('phoneDoor', { ok: false, error: kindOf(error) })
        this.doorProblem = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? 'Another app on this Mac is in the way, so phones can’t connect. Quit it and HQ tries again.'
          : error instanceof HostError ? error.message : 'HQ couldn’t open the connection for phones. Unlock the Keychain on this Mac. HQ tries again by itself.'
        this.doorAgain = setTimeout(() => void this.openDoor(), 30_000)
        this.doorAgain.unref()
      }
    }))
  }
  private closeDoor() {
    this.relay?.stop()
    this.authorizing?.stop.abort()
    clearTimeout(this.doorAgain)
    clearTimeout(this.doorEnd?.timer)
    this.doorEnd = undefined
    this.doorProblem = undefined
    this.door?.close()
    this.door = undefined
  }
  private async shutDoor() {
    this.closeDoor()
    // One that was just opening closes itself.
    await this.doorWork
    this.closeDoor()
  }
  private supported() {
    if (!this.phones) throw invalid('Phones aren’t supported on this computer yet.')
    return this.phones
  }
  /** Taking it away counts even when it can't be saved, so everyone hears of it either way. */
  private setFull(id: string, full: boolean) {
    if (this.authorizing?.id === id) this.authorizing.stop.abort()
    try {
      this.supported().setFull(id, full)
    } finally {
      this.core?.host.phoneChanged()
      this.door?.tell(id)
    }
  }
  private async phoneList(): Promise<HQPhones> {
    const { phones, door } = this
    if (!phones) return { supported: false, on: false, mac: '', addresses: [], phones: [] }
    await this.nameMac()
    door?.changed()
    const on = !!this.deps.accounts.hq && phones.on
    return {
      ...(this.relay ? { remote: this.relay.state } : {}),
      supported: true, on, ...(on && !door && this.doorProblem ? { problem: this.doorProblem } : {}),
      mac: this.mac.name, addresses: this.addresses(), phones: phones.list((id) => !!door?.here(id)),
    }
  }
  private async addPhone(): Promise<HQHostReply> {
    this.on()
    const phones = this.supported()
    this.adding++
    try {
      // Phones that were turned off stay off until the new one is in.
      phones.ready()
      await this.openDoor()
      return await this.showCode(phones)
    } finally {
      this.adding--
      this.trimDoor(false)
    }
  }
  private async showCode(phones: Phones): Promise<HQHostReply> {
    const { door, identity } = this
    if (!door || !identity) throw new HostError('UNAVAILABLE', this.doorProblem ?? 'Phones are turned off. Try again.')
    const { macId, macName, routes } = this.phoneInfo()
    if (this.deps.dedicated && (!routes.length || door.dedicatedAddress !== this.addresses()[0]?.address))
      throw new HostError('UNAVAILABLE', 'Turn on Tailscale on this computer and try again.')
    if (!routes.length) throw new HostError('UNAVAILABLE', 'This Mac isn’t on a network. Connect it to your Wi-Fi and try again.')
    const host = routes[0].slice(0, routes[0].lastIndexOf(':'))
    const phoneCode = phones.addCode((bootstrapToken, expiresAtMs) => Buffer.from(JSON.stringify({
      url: 'wss://' + routes[0], host, port: door.port, tls: true, product: 'hq', macId, macName, routes,
      ...(this.deps.dedicated ? { dedicated: this.platform } : {}),
      tlsFingerprint: pinOf(identity.cert), bootstrapToken, expiresAtMs,
    })).toString('base64url'))
    return { phoneCode, phones: await this.phoneList() }
  }
  private async phonesOn(on: boolean): Promise<HQHostReply> {
    const phones = this.supported()
    if (on) {
      this.on()
      phones.setOn(true)
      await this.openDoor()
    } else {
      // Connections end even when the choice can't be saved.
      phones.cancelCodes(true)
      this.closeDoor()
      phones.setOn(false)
      await this.shutDoor()
    }
    return { phones: await this.phoneList() }
  }

  // --------------------------------------------------------------- Windows

  /** A client for one window, list or alert reader. Closing it never stops a reply. */
  client(emit: (event: DesktopEvent) => void, files?: Files, current: () => void = () => {},
    confirmModel: ConfirmChatModel = async () => false) {
    return new HQChat(
      (hooks) => {
        current()
        return hostWire(this.begin().host)(hooks)
      },
      emit,
      files,
      (id) => this.names.get(id),
      (profile, sid, model) => this.reviewModel(profile, sid, model, current, confirmModel),
    )
  }

  /** Resolve a reset to the actual Bot default. A different window can change that default or endpoint mid-dialog. */
  private async reviewModel(profile: string, sid: string, change: string | null, current: () => void, confirm: ConfirmChatModel) {
    const changed = () => new HostError('CONFLICT', 'The chat or model changed. Review the model again.')
    const read = () => {
      current()
      const { host } = this.on()
      const bot = host.store.getBot(profile)
      const chat = host.store.getChat(sid)
      if (!bot || !chat || chat.bot !== profile) throw changed()
      const fallback = bot.model ? bot.model.provider + '/' + bot.model.model : ''
      const selected = change ?? fallback
      const slash = selected.indexOf('/')
      if (slash < 1 || !selected.slice(slash + 1).trim()) throw changed()
      const model = selected.slice(slash + 1)
      const recipient = this.providers().recipient(providerID(selected.slice(0, slash)), model)
      const previous = chat.model || fallback
      const stamp = JSON.stringify([chat.sessionId, bot.order, bot.revision, previous, selected, recipient])
      return { host, stamp, name: bot.name, model, recipient, same: selected === previous }
    }
    const before = read()
    if (before.same) return
    const { label, detail } = modelSharing(before.recipient, before.model, say)
    if (!label) return
    if (!(await confirm({ bot: visible(before.name), model: visible(before.model), label: visible(label), detail })))
      throw new HostError('CANCELLED', 'The model for this chat stayed the same.')
    const after = read()
    if (before.host !== after.host || before.stamp !== after.stamp) throw changed()
  }

  /** `choose` opens the system's folder dialog. `confirm` asks, outside the window, whether this Bot may do everything. */
  async request(input: HQHostRequest, choose: () => Promise<string | undefined>, confirm: Confirm = async () => false,
    confirmErase: ConfirmErase = async () => false, confirmFallbacks: ConfirmFallbacks = async () => false, owner = 'desktop'): Promise<HQHostReply> {
    const q = record(input) as HQHostRequest
    this.available()
    const exclusive = q.action === 'restoreBots' || q.action === 'erase'
    if (exclusive && (this.requests || this.stopping || this.starting || this.closed))
      throw invalid('Close other Bot activity and disconnect these Bots first.')
    this.maintenance = exclusive
    this.requests++
    try {
      return await this.answer(q, choose, confirm, confirmErase, confirmFallbacks, owner)
    } catch (error) {
      if (error instanceof HostError) throw error
      this.deps.log('window', { action: string(q.action).slice(0, 40), ok: false, error: kindOf(error) })
      if (error instanceof HostBackupError) throw invalid(error.message)
      throw Error(plain(error) ?? failed)
    } finally {
      this.requests--
      if (exclusive) this.maintenance = false
    }
  }
  private async transfer(q: { action: 'backupBots' | 'restoreBots'; password: string; profile?: string }, choose: () => Promise<string | undefined>): Promise<HQHostReply> {
    this.checkWritable()
    if (typeof q.password !== 'string' || q.password.trim().length < 12 || q.password.length > 4096)
      throw new HostBackupError('PASSWORD')
    if (q.action === 'restoreBots' && (this.deps.accounts.hq || this.core)) throw new HostBackupError('EXISTS')
    const profile = q.profile === undefined ? undefined : botID(q.profile)
    if (profile && q.action !== 'backupBots') throw new HostBackupError('INVALID')
    const selected = profile && this.on().host.store.getBot(profile)
    if (profile && !selected) throw new HostBackupError('CHANGED')
    const file = await choose()
    if (!file || this.closed || this.stopping) return {}
    this.checkWritable()
    const options = { file, password: q.password, dir: this.dir, folders: this.deps.folders,
      schema: { maxVersion: 6, columns: { chats: ['project', 'hidden'] } },
      allowed: () => !this.closed && !this.stopping && !this.deps.readOnly() &&
        (q.action === 'restoreBots' ? !this.deps.accounts.hq : !!this.deps.accounts.hq),
    }
    if (q.action === 'backupBots')
      return { backup: await createHostBackup({ ...options, db: this.on().host.store.db,
        ...(selected && { single: { id: selected.id, order: selected.order } }) }) }
    if (this.deps.accounts.hq || this.core) throw new HostBackupError('EXISTS')
    await this.stop()
    const backup = await restoreHostBackup({ ...options, initialize(dir) {
      const store = new HostStore(dir)
      try {
        new Spending(store, Date.now)
        new HostJobs({ db: store.db, runner: {
          bot: () => false, emit() {}, async run() { throw Error('Offline restore') },
        } }).close()
      } finally { store.close() }
    } })
    return { backup }
  }
  private async answer(q: HQHostRequest, choose: () => Promise<string | undefined>, confirm: Confirm, confirmErase: ConfirmErase, confirmFallbacks: ConfirmFallbacks, owner: string): Promise<HQHostReply> {
    switch (q.action) {
      case 'installedAgent':
        return { installedAgent: this.on(false).installed.status(botID(q.profile)) }
      case 'setInstalledAgent': {
        const core = this.on()
        return { installedAgent: await core.installed.configure(botID(q.profile), q.revision, q.argument, async () => {
          const file = await choose()
          if (this.core !== core || this.stopping || this.closed || !this.deps.accounts.hq) throw gone()
          this.checkWritable()
          return file
        }) }
      }
      case 'directStatus':
        return { direct: this.on(false).direct.status(botID(q.agentId)) }
      case 'directChange':
        return { direct: this.on(true).direct.change(q) }
      case 'mcp':
        return { mcp: await this.on(record(q.query).op !== 'list').mcp.request(q.query, undefined, owner) }
      case 'channelStatus':
        return { channels: this.on(false).channels.status() }
      case 'channelChange':
        return { channels: await this.on().channels.change(record(q.change)) }
      case 'backupBots':
        if (this.exporting) throw invalid('Wait for the Bot data transfer to finish.')
        return (this.exporting = this.transfer(q, choose).finally(() => { this.exporting = undefined }))
      case 'restoreBots':
        return this.transfer(q, choose)
      case 'erase': {
        const check = () => {
          this.checkWritable()
          if (this.closed || this.deps.accounts.hq || this.started)
            throw invalid('Remove these Bots from Gateways before deleting their data.')
        }
        check()
        await this.stop()
        return { erased: await eraseBots(this.deps, q, confirmErase, check, () => {
          this.picked.clear()
          this.names.clear()
          this.modelNames.clear()
          this.loadPhoneServices()
        }) }
      }
      case 'workflows': {
        const methods = this.on(q.operation === 'change').host.workflows.methods
        if (q.operation === 'list') return { workflows: { list: methods['hq.workflows.list'].run({}) } }
        if (q.operation === 'get') return { workflows: { detail: methods['hq.workflows.get'].run(record(q.params)) } }
        if (q.operation === 'change') return { workflows: { changed: methods['hq.workflows.change'].run(record(q.params)) } }
        throw invalid('Check the workflow settings and try again.')
      }
      case 'phones':
        return { phones: await this.phoneList() }
      case 'remoteAccess':
        if (!this.relay || typeof q.on !== 'boolean') throw invalid('Remote access isn’t available in this build.')
        if (q.on) {
          this.on()
          if (!this.door || !this.supported().on || !this.supported().list(() => false).length)
            throw invalid('Connect a phone on this network first.')
          this.relay.start()
        }
        this.relay.enable(q.on)
        return { phones: await this.phoneList() }
      case 'phonesOn':
        return this.phonesOn(q.on === true)
      case 'addPhone':
        return this.addPhone()
      case 'phoneCode':
        return { phoneCodeState: this.supported().codeState(string(q.id)) }
      case 'cancelPhoneCode':
        this.supported().cancelCode(string(q.id))
        return {}
      case 'renamePhone':
        this.on()
        this.supported().rename(string(q.id), q.name)
        return { phones: await this.phoneList() }
      case 'phoneFull': {
        const phones = this.supported()
        const id = string(q.id)
        const name = phones.name(id)
        if (q.full === true) {
          this.on()
          if (!(await this.deps.phones!.confirmFull(name))) throw new HostError('CANCELLED', 'Nothing changed for this phone.')
          this.on()
        }
        this.setFull(id, q.full === true)
        return { phones: await this.phoneList() }
      }
      case 'removePhone':
        // Possible on a read-only Mac as well: a lost phone must always be shut out.
        this.supported().remove(string(q.id))
        return { phones: await this.phoneList() }
      case 'status':
        return { status: await this.status(q.refresh === true) }
      case 'models':
        return { models: await this.models(providerID(q.provider), q.refresh === true) }
      case 'connect': {
        this.checkWritable()
        const provider = q.provider === 'custom' ? 'custom' : providerID(q.provider)
        const saved = await this.providers().connect({
          provider,
          key: words(q.key, 8192, 'Paste the whole key and nothing else.'),
          address: words(q.address, 2048, 'Check the address.'),
          name: words(q.name, 200, 'Choose a shorter name.'),
        })
        this.providersChanged()
        return { provider: saved }
      }
      case 'disconnect':
        this.checkWritable()
        await this.providers().disconnect(providerID(q.provider))
        this.providersChanged()
        return {}
      case 'chooseHermes':
        this.checkWritable()
        return { hermesProfiles: await this.hermes.choose(owner, choose) }
      case 'reviewHermes':
        this.checkWritable()
        return { hermesReview: await this.hermes.review(owner, q, this.core) }
      case 'start':
        // A second click joins the first.
        return (this.starting ??= this.start(q.bot, confirm, owner, q.hermes).finally(() => (this.starting = undefined)))
      case 'createBot':
        if (q.hermes !== undefined) {
          const make = await this.hermes.prepare(owner, q.hermes, this.on())
          return this.made(make(this.on(), this.importDraft(q.bot)).id)
        }
        return this.create(q.bot, confirm)
      case 'fallbacks':
        return { fallbacks: await this.on(false).host.fallbacks!.get(botID(q.profile)) }
      case 'saveFallbacks': {
        const { host } = this.on()
        await host.fallbacks!.save(botID(q.profile), q.change, confirmFallbacks, () => {
          if (this.on().host !== host) throw gone()
        })
        return {}
      }
      case 'team':
      case 'teamMembers':
      case 'teamStop': {
        const method = q.action === 'team' ? 'hq.team.get' : q.action === 'teamMembers' ? 'hq.team.set' : 'hq.team.stop'
        return { team: await this.on(q.action === 'teamMembers').host.request(method, q, localPrincipal) as HQHostReply['team'] }
      }
      case 'bot':
        return this.made(botID(q.profile))
      case 'saveBot':
        return this.save(q, confirm)
      case 'deleteBot':
        await this.on().host.bots.remove(botID(q.profile), q.files === true)
        return {}
      case 'chooseFolder': {
        this.checkWritable()
        const folder = await choose()
        return folder ? { folder: this.pick(folder) } : {}
      }
      case 'notes':
        return { notes: this.on(false).host.notes.get(botID(q.profile)) }
      case 'saveNotes':
        return { notes: this.on().host.notes.save(botID(q.profile), q.revision, q.text) }
      case 'about':
        return { notes: this.on(false).host.aboutPerson.get() }
      case 'saveAbout':
        return { notes: this.on().host.aboutPerson.save(q.revision, q.text) }
      case 'saveSpending':
        this.on().host.spending.save(q.revision, q.change)
        return {}
      case 'assistance':
        return { assistance: this.on(false).assistance.get(botID(q.profile)) }
      case 'changeAssistance':
        return { assistance: await this.on().assistance.change(botID(q.profile), q) }
      case 'skills':
        return { skills: await this.on(false).skills.list() }
      case 'skill':
        return { skill: await this.on(false).skills.get(q.name) }
      case 'createSkill':
        return { skill: await this.on().skills.create(q) }
      case 'saveSkill':
        return { skill: await this.on().skills.save(q) }
      case 'skillBots':
        return { skills: [await this.on().skills.setBots(q.name, q.bots)] }
      case 'deleteSkill':
        await this.on().skills.remove(q.name, q.revision)
        return {}
      case 'findSkills':
        return { found: await this.on(false).skills.find() }
      case 'chooseSkills': {
        this.on()
        const folder = await choose()
        return folder ? { found: await this.on().skills.findIn(folder) } : {}
      }
      case 'addSkills': {
        const { skills } = this.on()
        const { failed } = await skills.add(q.tickets, q.bots)
        return { skills: await skills.list(), failed }
      }
      case 'showSkill':
        await this.on(false).skills.show(q.name)
        return {}
      default:
        throw invalid('This action isn’t available for Bots that run in HQ.')
    }
  }

  /** Call on OAuth sign-in, account replacement or disconnect, not ordinary token refresh. */
  mcpChanged() {
    this.core?.mcp.clear()
    this.core?.host.runner.emit('hq.apps.changed', {})
  }

  /** Phones read their list again. */
  private providersChanged() {
    if (this.core) providersChanged(this.core.host.runner.emit)
  }
  /** Trusted workflow output, never exposed as a generic window or phone method. */
  sendChannel(target: ChannelTarget, text: string) {
    return this.on().channels.send(target, text)
  }
  /** Connect Apps, in a window. */
  composio(q: ComposioQuery) {
    return this.on(!['status', 'catalog', 'detail', 'cancel', 'macApps'].includes(q.action)).apps.run(q)
  }

  private async status(refresh: boolean): Promise<HQHostStatus> {
    const gateway = this.deps.accounts.hq
    const canErase = !gateway && hasBotData(this.dir)
    const providers = this.providers()
    // Looking never creates anything. Bots left from before still count.
    const bots = gateway || existsSync(join(this.dir, 'host.db')) ? this.open().host.bots.list().length : 0
    return { ...(gateway ? { gateway } : canErase ? { canErase: true } : {}),
      bots, storage: providers.storage(), providers: this.named(await providers.list(refresh)) }
  }
  private async models(id: HQProviderID, refresh: boolean) {
    const driver = this.providers().get(id)
    if (!driver) throw invalid('This provider is no longer saved. Add it again.')
    const ready = async (again = false) => {
      const { state, detail, name } = await driver.status(again)
      if (state !== 'ready') throw new HostError('NOT_READY', detail || name + ' isn’t ready yet.')
    }
    await ready(refresh)
    try {
      return await driver.models(refresh)
    } catch (error) {
      if (error instanceof HostError) throw error
      // Failing to read the list may be how HQ learns that a sign-in ended.
      await ready()
      throw new HostError('UNAVAILABLE', 'HQ couldn’t load these models. Check your connection and try again.')
    }
  }
  /** A window can only ask for Full access. The person gives it in a dialog of the system's. */
  private async full(name: string, confirm: Confirm, autoApprove = false) {
    if (!(await confirm(visible(name).slice(0, 200), autoApprove))) throw new HostError('CANCELLED', 'Full access wasn’t given, so nothing changed.')
  }
  private async create(value: unknown, confirm: Confirm) {
    this.on()
    const draft = this.draft(value)
    if (draft.access === 'full') await this.full(draft.name, confirm, draft.autoApprove)
    return this.made(this.on().host.bots.create(draft).id)
  }
  private importDraft(value: unknown) {
    const { name, model } = record(value)
    return this.draft({ name, model })
  }
  private async start(draft: unknown, confirm: Confirm, owner: string, hermes?: unknown): Promise<HQHostReply> {
    const { accounts } = this.deps
    if (hermes !== undefined) {
      this.checkWritable()
      draft = this.importDraft(draft)
    }
    const make = hermes === undefined ? undefined : await this.hermes.prepare(owner, hermes, this.core)
    const create = (core: Core, value: HQBotDraft) => make ? make(core, value) : core.host.bots.create(value)
    if (record(draft).access === 'full') await this.full(string(record(draft).name), confirm, record(draft).autoApprove === true)
    const before = accounts.hq
    if (before) {
      const core = this.begin()
      const profile = !make && core.host.bots.list().length ? undefined : create(core, this.draft(draft)).id
      // Opening them again is a choice, like opening any gateway.
      accounts.select(before)
      return { gateway: before, ...(profile ? { profile } : {}) }
    }
    if (this.deps.readOnly()) throw this.readOnly()
    accounts.prepareSignIn()
    const core = this.open()
    const { host } = core
    // Without a draft, Bots left from before simply come back.
    const next = draft === undefined && host.bots.list().length ? undefined : this.draft(draft)
    const active = accounts.list().active
    const gateway = accounts.addHQ()
    try {
      const profile = next && create(core, next).id
      this.begin()
      return { gateway, ...(profile ? { profile } : {}) }
    } catch (error) {
      // Nobody should be left with an empty window.
      if (!host.bots.list().length) {
        accounts.remove(gateway)
        accounts.select(active)
      }
      throw error
    }
  }
  private async save({ profile, revision, change }: Extract<HQHostRequest, { action: 'saveBot' }>, confirm: Confirm): Promise<HQHostReply> {
    const { host } = this.on()
    const id = botID(profile)
    const bot = host.bots.get(id)
    if (!bot) throw gone()
    const next = record(change)
    if (!Number.isSafeInteger(revision) || revision < 1) throw invalid('Reopen this Bot and try again.')
    const allowed = ['name', 'instructions', 'access', 'autoApprove', 'folder', 'model'] as const
    const keys = Object.keys(next)
    if (!keys.length || keys.some((key) => !(allowed as readonly string[]).includes(key))) throw invalid('Choose what to change.')
    if ('access' in next && !hqAccess.includes(next.access as never)) throw invalid('Choose what this Bot may do.')
    if ('folder' in next && next.folder !== bot.folder) next.folder = this.folder(next.folder, id)
    // The revision still refuses a Bot that changed while the person decided.
    if ((next.access === 'full' && bot.access !== 'full') || (next.autoApprove === true && !bot.autoApprove))
      await this.full(bot.name, confirm, next.autoApprove === true)
    this.on().host.bots.save(id, revision, next)
    return this.made(id)
  }
  private made(id: string): HQHostReply {
    const bot = this.on(false).host.bots.get(id)
    if (!bot) throw gone()
    return { bot, profile: id, gateway: this.deps.accounts.hq }
  }
  /** Bots can only be read or changed once a person turned them on. */
  private on(write = true) {
    if (!this.deps.accounts.hq) throw new HostError('OFF', 'Run Bots on this Mac first.')
    if (write) this.checkWritable()
    return this.begin()
  }
  /** Before there is an account, the window that asks has its own lock. */
  private checkWritable() {
    if (this.deps.readOnly()) throw this.readOnly()
  }
  private readOnly() {
    return new HostError('READ_ONLY', 'HQ is read-only on this Mac. Allow changes in Gateways first.')
  }

  // --------------------------------------------------------------- Folders

  private draft(value: unknown): HQBotDraft {
    const { name, model, instructions, access, autoApprove, folder } = record(value)
    if (!string(name).trim()) throw invalid('Name your Bot.')
    if (autoApprove !== undefined && typeof autoApprove !== 'boolean') throw invalid('Choose whether to auto-approve requests.')
    if (!record(model).model) throw invalid('Choose a model for this Bot.')
    return {
      name: string(name),
      model: { ...(record(model) as HQBotDraft['model']), provider: providerID(record(model).provider) },
      ...(instructions === undefined ? {} : { instructions: string(instructions) }),
      ...(access === undefined ? {} : { access: access as HQBotDraft['access'] }),
      ...(autoApprove === undefined ? {} : { autoApprove }),
      ...(folder === undefined || folder === '' ? {} : { folder: this.folder(folder) }),
    }
  }
  /** Only a folder from the system's dialog, one another Bot already has, or the Bot's own. A window cannot name others. */
  private folder(value: unknown, bot?: string) {
    const folder = string(value)
    if (bot && folder === join(this.deps.folders, bot)) return folder
    this.checkSkills(folder)
    if (this.picked.has(folder) || this.open().host.bots.list().some((other) => other.folder === folder)) return folder
    throw invalid('Choose the folder with the Choose button.')
  }
  private pick(chosen: string) {
    if (!isAbsolute(chosen)) throw invalid('Choose a folder on this Mac.')
    let folder: string
    try {
      folder = realpathSync.native(chosen)
    } catch {
      throw invalid('That folder is no longer there. Choose another one.')
    }
    const { home, root } = this.deps
    const own = real(root)
    const whole = real(home)
    // Judged from elsewhere: a private place is not less private because it was picked.
    const rules: Rules = { home: whole, dataDir: real(this.dir), folder: join(whole, 'HQ', 'Bots'), platform: this.platform }
    // The Bots' own folders are inside HQ's data only while it is tested.
    const inHQ = (within(own, folder, this.platform) && !within(real(this.deps.folders), folder, this.platform)) || within(folder, own, this.platform)
    if (folder === parse(folder).root || within(folder, whole, this.platform))
      throw invalid('Choose a folder for this Bot, not your whole home folder or disk.')
    if (inHQ || isPrivate(folder, rules)) throw invalid('That folder holds private data of HQ or another app. Choose another one.')
    this.checkSkills(folder)
    this.picked.add(folder)
    return folder
  }
  /** Every Bot follows what a skill says, so none may work where skills are kept and change them unasked. */
  private checkSkills(folder: string) {
    const settle = (place: string) => {
      try { return realPlace(place) } catch { return place }
    }
    if (nearSkills(settle(folder), settle(this.skillsDir), this.platform))
      throw invalid('HQ keeps the skills of all your Bots in that folder. Choose another one.')
  }
}

const gone = () => new HostError('NOT_FOUND', 'This Bot is no longer available. Refresh Bots and try again.')
const kindOf = (error: unknown) => (error instanceof HostError ? error.code : error instanceof Error ? error.name : 'unknown')
const real = (path: string) => {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}
// HQ's own sentences for a locked Keychain. Anything else could hold a path or worse.
const plain = (error: unknown) =>
  error instanceof Error && /^HQ couldn’t (open|save) your /.test(error.message) ? error.message : undefined
