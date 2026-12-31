import { absoluteFolder, folderParts, plainFolder } from './folderPath'
import type { ProjectInfo } from '../../vendor/hermes/gateway-contract.generated'
import { storedId } from './identity'
import { shownFolder } from './hqProjects'
import { owningFolder, projectKey } from './projectChats'
import type { CanonicalSessionListRow } from '../../vendor/hermes/gateway-contract.generated'

// Chats outside every saved project. Shared with iPhone, where the key is stored in filters and order.
export const homeProject = 'home'

export type ProjectHolder = { profile: string; item: ProjectInfo }
export type SavedProject = {
  key: string
  name: string
  // The folder's distinguishing tail, only when another project has the same name.
  suffix?: string
  holders: ProjectHolder[]
}

export function projectFolders(item: ProjectInfo): string[] {
  return [item.primary_path, ...(item.folders ?? []).map((folder) => folder.path)].flatMap((path) =>
    path && absoluteFolder(path.trim()) ? [plainFolder(path)] : [],
  )
}

// Names compare as people read them, so “Café” and “cafe” are the same name.
const foldedName = (name: string) =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/).filter(Boolean).join(' ')
const folderTails = (path: string) => {
  const parts = folderParts(path)
  return parts.map((_, index) => parts.slice(-index - 1).join('/'))
}

// Every copy of a folder is one project, named by the first Bot in the roster that holds it.
export function savedProjects(profiles: string[], lists: ReadonlyMap<string, ProjectInfo[]>): SavedProject[] {
  const byKey = new Map<string, SavedProject>()
  for (const profile of profiles)
    for (const item of lists.get(profile) ?? []) {
      if (item.archived) continue
      const key = projectKey(item, profile)
      const known = byKey.get(key)
      if (known) known.holders.push({ profile, item })
      else byKey.set(key, { key, name: item.name, holders: [{ profile, item }] })
    }
  const projects = [...byKey.values()].sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) ||
      a.key.localeCompare(b.key),
  )
  // A project named like the Home group needs its folder too.
  const names = new Map<string, SavedProject[]>([
    [foldedName('Home'), [{ key: homeProject, name: 'Home', holders: [] }]],
  ])
  for (const project of projects) {
    const name = foldedName(project.name)
    names.set(name, [...(names.get(name) ?? []), project])
  }
  for (const same of names.values())
    if (same.length > 1)
      for (const project of same) {
        if (!shownFolder(project.key)) continue
        const tails = folderTails(project.key)
        const others = new Set(
          same.flatMap((other) =>
            other === project || !absoluteFolder(other.key) ? [] : folderTails(other.key),
          ),
        )
        project.suffix = tails.find((tail) => !others.has(tail)) ?? project.key
      }
  return projects
}

// Every Bot's copy of one project, for removing it. A copy archived by
// Hermes' own switch is still a copy.
export function projectHolders(key: string, lists: ReadonlyMap<string, ProjectInfo[]>): ProjectHolder[] {
  return [...lists].flatMap(([profile, items]) =>
    items.filter((item) => projectKey(item, profile) === key).map((item) => ({ profile, item })),
  )
}

export const projectLabel = (project: SavedProject) =>
  project.suffix ? project.name + ' · ' + project.suffix : project.name

// A chat belongs to the closest saved folder: its own Bot's first, then the
// same folder saved by another Bot. A project's extra folders and checkouts
// all lead back to that one project.
export function projectFinder(projects: SavedProject[], membership: Record<string, string> = {}) {
  const own = new Map<string, Map<string, string>>()
  const shared = new Map<string, string>()
  const keys = new Set(projects.map((project) => project.key))
  for (const { key, holders } of projects)
    for (const { profile, item } of holders) {
      let folders = own.get(profile)
      if (!folders) own.set(profile, (folders = new Map()))
      for (const folder of projectFolders(item)) {
        if (!folders.has(folder)) folders.set(folder, key)
        if (!shared.has(folder) || folder === key) shared.set(folder, key)
      }
    }
  const search = (path: string, folders?: Map<string, string>) => {
    const folder = folders && owningFolder(path, [...folders.keys()])
    return folder ? folders!.get(folder) : undefined
  }
  return (
    profile: string,
    row: Pick<CanonicalSessionListRow, 'id' | 'cwd' | 'workspace'> & Partial<CanonicalSessionListRow>,
  ) => {
    const paths = [row.cwd, row.workspace].flatMap((path) => (path?.trim() ? [plainFolder(path)] : []))
    const known = [row.id, storedId(row as CanonicalSessionListRow)]
      .map((id) => id && membership[JSON.stringify([profile, id])])
      .find((key) => key && keys.has(key))
    // A project without a folder can only be recognized from its own page.
    if (known?.startsWith('id:')) return known
    for (const path of paths) {
      const key = search(path, own.get(profile)) ?? search(path, shared)
      if (key) return key
    }
    return (!paths.length && known) || homeProject
  }
}

// Every saved folder with the project it opens. A project's own first folder
// always wins over another project's extra one.
export function folderKeys(projects: ReadonlyMap<string, ProjectHolder[]>) {
  const keys = new Map<string, string>()
  for (const [key, holders] of projects)
    for (const { item } of holders)
      for (const folder of projectFolders(item)) {
        if (!keys.has(folder)) keys.set(folder, key)
      }
  for (const key of projects.keys()) if (absoluteFolder(key)) keys.set(key, key)
  return keys
}

// The iPhone's saved-order rule. An item the order does not know stays on top
// when it is ahead of every known one, and goes below them otherwise.
export function manualOrder<T>(items: T[], id: (item: T) => string, order: string[]): T[] {
  const byId = new Map(items.map((item) => [id(item), item]))
  const known = [...new Set(order)].flatMap((key) => (byId.has(key) ? [byId.get(key) as T] : []))
  if (!known.length) return items
  const saved = new Set(known)
  const first = items.findIndex((item) => saved.has(item))
  const rest = items.filter((item) => !saved.has(item))
  return [
    ...rest.filter((item) => items.indexOf(item) < first),
    ...known,
    ...rest.filter((item) => items.indexOf(item) > first),
  ]
}

// The saved order after `moved` was rearranged. Projects that are not on
// screen keep their places.
export function mergedOrder(saved: string[], moved: string[]) {
  const run = new Set(moved)
  const at = saved.findIndex((key) => run.has(key))
  const rest = saved.filter((key) => !run.has(key))
  const start = at < 0 ? 0 : saved.slice(0, at).filter((key) => !run.has(key)).length
  return [...new Set([...rest.slice(0, start), ...moved, ...rest.slice(start)])]
}

type Placed = { key: string; favorite: boolean; waiting: boolean; working?: boolean; time: number }
// Favorites, projects waiting for an answer, optionally active/working projects,
// then the saved order or the most recent. Home stays last until someone moves it.
export function placedProjects<T extends Placed>(
  items: T[],
  order: string[],
  favorites: string[],
  options?: { activeFirst?: boolean },
): T[] {
  const homeLast = !order.includes(homeProject)
  const last = (item: T) => homeLast && item.key === homeProject
  const recent = items.slice().sort((a, b) => Number(last(a)) - Number(last(b)) || b.time - a.time)
  const placed = manualOrder(recent, (item) => item.key, order)
  const stars = new Map([...new Set([...order, ...favorites])].map((key, index) => [key, index]))
  const rest = placed.filter((item) => !item.favorite)
  const activeFirst = !!options?.activeFirst
  const isWorking = (item: T) => activeFirst && !!item.working && !item.waiting
  return [
    ...placed
      .filter((item) => item.favorite)
      .sort(
        (a, b) =>
          (activeFirst ? Number(Boolean(b.waiting || b.working)) - Number(Boolean(a.waiting || a.working)) : 0) ||
          (stars.get(a.key) ?? Infinity) - (stars.get(b.key) ?? Infinity),
      ),
    ...rest.filter((item) => item.waiting),
    ...rest.filter((item) => isWorking(item)),
    ...rest.filter((item) => !item.waiting && !isWorking(item) && !last(item)),
    ...rest.filter((item) => !item.waiting && !isWorking(item) && last(item)),
  ]
}

type GroupEntry = { time: number; waiting?: boolean; attention?: boolean }
export type ProjectGroup<T> = Placed & { project?: SavedProject; entries: T[] }

// Empty projects appear only when nothing is filtered.
export function projectGroups<T extends GroupEntry>(
  entries: T[],
  keyOf: (entry: T) => string,
  projects: SavedProject[],
  { order, favorites, empty }: { order: string[]; favorites: string[]; empty: boolean },
): ProjectGroup<T>[] {
  const grouped = new Map<string, T[]>()
  for (const entry of entries) {
    const key = keyOf(entry)
    grouped.set(key, [...(grouped.get(key) ?? []), entry])
  }
  const starred = new Set(favorites)
  const group = (key: string, project?: SavedProject): ProjectGroup<T>[] => {
    const rows = grouped.get(key) ?? []
    if (!rows.length && (!empty || !project)) return []
    return [
      {
        key,
        project,
        entries: rows,
        favorite: starred.has(key),
        waiting: rows.some((row) => row.waiting || row.attention),
        time: rows.reduce((time, row) => Math.max(time, row.time), 0),
      },
    ]
  }
  return placedProjects(
    [...projects.flatMap((project) => group(project.key, project)), ...group(homeProject)],
    order,
    favorites,
  )
}

// Move one project past its neighbor in `lane`, the projects that share its
// place in the list, and save the whole visible order.
export function movedOrder(order: string[], shown: string[], lane: string[], key: string, offset: number) {
  const other = lane[lane.indexOf(key) + offset]
  if (!lane.includes(key) || !other || !shown.includes(key) || !shown.includes(other)) return order
  return mergedOrder(
    order,
    shown.map((item) => (item === key ? other : item === other ? key : item)),
  )
}

// The Bot a project's new chat starts with. Undefined asks. A saved Bot counts
// even before it has the project.
export function projectStartBot(saved: string, holders: string[], bots: string[]) {
  if (saved === 'ask') return undefined
  if (saved && bots.includes(saved)) return saved
  return holders.length === 1 ? holders[0] : undefined
}

export type ProjectRowStatus = {
  waiting: boolean
  working: number
  unread: number
  count: number
  time: number
  more: boolean
  // Every Bot's whole list was read, so no chats means there are none.
  complete: boolean
}
// The number of chats known so far. A plus says that a Bot has older ones.
export const projectCount = (status: Pick<ProjectRowStatus, 'count' | 'more'>) =>
  status.count ? status.count + (status.more ? '+' : '') : ''
