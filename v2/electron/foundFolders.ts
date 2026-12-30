import { absoluteFolder, folderName, folderParts, plainFolder } from '../src/shared/folderPath'
import { record, string } from '../src/shared/identity'
import type { FoundFolder } from '../src/shared/types'

// Folders a Bot has worked in that nobody saved as a project. A Bot's own working folder comes back from Hermes the
// same way, but a chat there is the same as one with no project, so those are marked and left out like on iPhone.

const folderKey = plainFolder

/** `terminal.cwd` as a folder. Hermes's placeholders (`.`, `auto`, `cwd`) name none. */
export function configFolder(value: unknown) {
  const folder = folderKey(string(value))
  return folder.length > 1 && (absoluteFolder(folder) || folder.startsWith('~/')) ? folder : undefined
}

/** A `~/…` folder is the same one under any home folder of the gateway computer. */
export function sameFolder(path: string, folder: string) {
  const root = folderKey(path),
    own = folderKey(folder)
  if (!own.startsWith('~/')) return root === own
  const tail = own.slice(1)
  if (tail.length < 2 || !root.endsWith(tail)) return false
  return /^\/(root|(home|Users)\/[^/]+)$/.test(root.slice(0, -tail.length))
}

/** Some Bot's home, or a folder inside this Bot's own. */
export function profileHome(path: string, profile: string) {
  const parts = folderParts(folderKey(path))
  const at = parts.lastIndexOf('.hermes')
  if (at < 0) return false
  const rest = parts.slice(at + 1)
  return (
    !rest.length || (rest[0] === 'profiles' && rest.length >= 2 && (rest.length === 2 || rest[1] === profile))
  )
}

type Node = { path: string; name: string; found: boolean; paths: string[] }
export function treeFolders(answer: unknown): Node[] {
  const { projects } = record(answer)
  return (Array.isArray(projects) ? projects : []).flatMap((raw): Node[] => {
    const node = record(raw)
    if (node.isNoProject === true) return []
    const repos = (Array.isArray(node.repos) ? node.repos : []).map(record)
    const roots = [string(node.path), ...repos.map((repo) => string(repo.path))]
      .map(folderKey)
      .filter(Boolean)
    const lanes = repos.flatMap((repo) =>
      (Array.isArray(repo.groups) ? repo.groups : [])
        .map((lane) => folderKey(string(record(lane).path)))
        .filter(Boolean),
    )
    const path = roots[0]
    if (!absoluteFolder(path) || path.length > 500) return []
    return [
      {
        path,
        name: (string(node.label) || folderName(path)).slice(0, 512),
        found: node.isAuto === true,
        paths: [...roots, ...lanes],
      },
    ]
  })
}

/** `folders` are every Bot's own ones. `mine` is where this Bot's own chat runs. */
export function foundFolders(
  answer: unknown,
  profile: string,
  folders: string[],
  mine?: string,
): FoundFolder[] {
  const nodes = treeFolders(answer)
  const saved = new Set(nodes.filter((node) => !node.found).map((node) => node.path))
  const holds = (node: Node) =>
    Math.max(
      -1,
      ...node.paths
        .filter((path) => mine === path || mine?.startsWith(path === '/' ? path : path + '/'))
        .map((path) => path.length),
    )
  const closest = mine
    ? nodes.reduce<Node | undefined>(
        (best, node) => (holds(node) > (best ? holds(best) : -1) ? node : best),
        undefined,
      )
    : undefined
  const seen = new Set<string>()
  return nodes.flatMap((node) => {
    if (!node.found || node.path === '/' || saved.has(node.path) || seen.has(node.path)) return []
    seen.add(node.path)
    const own =
      node === closest ||
      profileHome(node.path, profile) ||
      folders.some((folder) => sameFolder(node.path, folder))
    return [{ path: node.path, name: node.name, ...(own && { own: true }) }]
  })
}

type Deps = {
  profiles(): string[]
  tree(profile: string): Promise<unknown>
  config(profile: string): Promise<Record<string, unknown>>
  mainFolder(profile: string): Promise<string | undefined>
  knownMainFolder?(profile: string): string | undefined
  failBackoffMs?: number
  concurrency?: number
  now?: () => number
}
type OwnFolder = { until: number; config?: string; main?: string }
const keepFor = 600_000
const defaultFailBackoff = 15_000
const defaultConcurrency = 3

export class FoundFolders {
  private own = new Map<string, OwnFolder>()
  private epoch = 0
  // The list of every Bot asks at once. One read each is enough.
  private asking = new Map<string, Promise<OwnFolder>>()
  private listing = new Map<string, Promise<FoundFolder[]>>()
  constructor(private deps: Deps) {}
  private now() {
    return this.deps.now ? this.deps.now() : Date.now()
  }
  private backoffMs() {
    return this.deps.failBackoffMs ?? defaultFailBackoff
  }
  private maxConcurrency() {
    return Math.max(1, Math.min(3, this.deps.concurrency ?? defaultConcurrency))
  }
  forget(profile?: string) {
    this.epoch++
    this.listing.clear()
    if (profile === undefined) {
      this.own.clear()
      this.asking.clear()
      return
    }
    this.own.delete(profile)
    this.asking.delete(profile)
  }
  private learn(profile: string) {
    const running = this.asking.get(profile)
    if (running) return running
    const myEpoch = this.epoch
    const next = this.read(profile, myEpoch).finally(() => {
      if (this.asking.get(profile) === next) this.asking.delete(profile)
    })
    this.asking.set(profile, next)
    return next
  }
  private async read(profile: string, myEpoch: number): Promise<OwnFolder> {
    const known = this.own.get(profile)
    if (known && this.now() < known.until) return known
    let failed = false
    const miss = () => {
      failed = true
      return undefined
    }
    const fastMain = configFolder(this.deps.knownMainFolder?.(profile))
    const [config, main] = await Promise.all([
      this.deps.config(profile).catch(miss),
      fastMain ? Promise.resolve(fastMain) : this.deps.mainFolder(profile).catch(miss),
    ])
    const now = this.now()
    const next: OwnFolder = {
      until: failed ? now + this.backoffMs() : now + keepFor,
      config: config ? configFolder(record(record(config).terminal).cwd) : known?.config,
      main: configFolder(main) ?? known?.main,
    }
    if (myEpoch === this.epoch) this.own.set(profile, next)
    return next
  }
  private async loadList(profile: string): Promise<FoundFolder[]> {
    const answer = await this.deps.tree(profile)
    if (!treeFolders(answer).some((node) => node.found)) return []
    const ids = [...new Set(this.deps.profiles())]
    const known = new Map<string, OwnFolder>()
    const queue = [...ids]
    const workers = Math.min(this.maxConcurrency(), queue.length)
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          known.set(id, await this.learn(id))
        }
      }),
    )
    const folders = [...known.values()].flatMap(({ config, main }) =>
      [config, main].flatMap((path) => path ?? []),
    )
    return foundFolders(answer, profile, folders, known.get(profile)?.main)
  }
  async list(profile: string): Promise<FoundFolder[]> {
    if (!this.deps.profiles().includes(profile)) throw Error('Choose an available Bot.')
    const running = this.listing.get(profile)
    if (running) return running
    const task = this.loadList(profile).finally(() => {
      if (this.listing.get(profile) === task) this.listing.delete(profile)
    })
    this.listing.set(profile, task)
    return task
  }
  /** Only a folder this Bot's gateway still reports can start a chat. */
  async check(profile: string, path: unknown) {
    if (typeof path !== 'string')
      throw Error('This folder is no longer listed for this Bot. Choose where to start the chat.')
    if (!this.deps.profiles().includes(profile)) throw Error('Choose an available Bot.')
    const answer = await this.deps.tree(profile)
    if (foundFolders(answer, profile, []).some((folder) => folder.path === path)) return path
    throw Error('This folder is no longer listed for this Bot. Choose where to start the chat.')
  }
}
