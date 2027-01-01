import { record, string } from './identity'
import { uiText } from './localization'

// Hermes HQ's "pins" document. The pages are shared across Bots and devices.
export const tileSizes = {
  small: 'Small',
  medium: 'Medium',
  tall: 'Tall',
  banner: 'Banner',
  large: 'Large',
  extraLarge: 'Extra large',
}

export type TileSize = keyof typeof tileSizes
/** Whether HQ can read a pin. One it can't read makes the whole board unavailable, so nobody may save one. */
export function validPin(value: unknown) {
  const pin = record(value)
  return (
    ['file', 'image', 'link'].includes(pin.kind as string) &&
    [pin.id, pin.value, pin.profile].every((v) => string(v)) &&
    [pin.label, pin.sessionId, pin.sessionTitle].every((v) => typeof v === 'string') &&
    [pin.title, pin.page, pin.pageTitle, pin.jobId].every((v) => v == null || typeof v === 'string') &&
    (pin.size == null || Object.hasOwn(tileSizes, pin.size as string)) &&
    Number.isFinite(pin.pinnedAt)
  )
}
export type TilePage = { id: string; name: string; symbol?: string }
export type Tile = {
  id: string
  profile: string
  kind: 'file' | 'image' | 'link'
  value: string
  label: string
  sessionId: string
  sessionTitle: string
  pinnedAt: number
  size?: TileSize
  title?: string
  page?: string
  pageTitle?: string
  jobId?: string
  version?: number
  chatAt?: number
}
export type TileBoard = {
  pins: Tile[]
  pages: TilePage[]
  at: number
  // Local read state, never part of the synced pins document.
  previewKeys: Record<string, string>
  ownerIds?: string[]
  revision?: number
}
export function tileOwner(bots: import('./types').Bot[], profile: string, board?: TileBoard) {
  if (!board?.ownerIds || board.ownerIds.includes(profile))
    return bots.find((b) => b.id === profile && !b.members && !b.hidden)
}
// A monitor, Favorites or another file viewer may refresh the main process's
// pin list while this renderer still has the previous source on screen.
export function tileSource(pin: Tile) {
  return JSON.stringify([pin.id, pin.profile, pin.kind, pin.value, pin.pinnedAt, pin.sessionId])
}
/** Whether two sources name one pinned page, whichever chat each came from. */
export function sameTile(source: string, other?: string) {
  const pinned = (value: string) => JSON.stringify(JSON.parse(value).slice(0, 5))
  try {
    return !!other && pinned(source) === pinned(other)
  } catch {
    return false
  }
}
export function tileReference(pin: Tile) {
  return { profile: pin.profile, id: pin.id, expectedSource: tileSource(pin) }
}
type Placement = { title: string; page: string; size: TileSize }
export type TileChange =
  | ({action:'live';profile:string;source:import('./dashboard').LiveSource}&Placement)
  | {action:'batch';profile:string;values:string[];sessionId:string;sessionTitle:string;size:TileSize;page:string}
  | ({
      action: 'pin'
      profile: string
      value: string
      link: boolean
      sessionId?: string
      sessionTitle?: string
    } & Placement)
  | ({ action: 'edit'; id: string; restoreIndex?: number } & Placement)
  | { action: 'unpin'; id: string }
  | { action: 'move'; id: string; target: string }
  | { action: 'page'; id?: string; name: string; symbol?: string }
  | { action: 'movePage'; id: string; target: string }
  | { action: 'job'; id: string; jobId?: string }
  | { action: 'version'; id: string; expectedSource: string; version: number }
  | { action: 'chat'; id: string; expectedSource: string; sessionId: string; sessionTitle: string }
  | { action: 'removePage'; id: string }
export type TileRequest = { action: 'list' } | (TileChange & { at: number; expectedRevision?: number })

export function tilePage(pages: TilePage[], pin: Tile) {
  return pages.find((p) => p.id === pin.page)?.id ?? 'main'
}

export function tileName(pin: Tile) {
  if (pin.title || pin.pageTitle) return pin.title || pin.pageTitle!
  if (pin.kind === 'link') return pin.label || pin.value
  const words = (pin.label || pin.value)
    .split(/[\\/]/)
    .pop()!
    .replace(/(?:\.tile)?\.\w{1,5}$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[-+_.\s]+/)
    .filter(Boolean)
  return (
    words
      .map((w, i) =>
        /[A-Z0-9]/.test(w) || (i && /^(a|an|and|as|at|by|for|in|of|on|or|the|to|vs|with)$/.test(w))
          ? w
          : w[0].toUpperCase() + w.slice(1),
      )
      .join(' ') ||
    pin.label ||
    'Tile'
  )
}

export function webLink(input: string) {
  try {
    const url = new URL(input)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch {
    /* Invalid URL */
  }
}

export const tileSymbols: Record<string, string> = {
  'rectangle.3.group': 'Dashboard',
  'chart.bar.fill': 'Chart',
  'briefcase.fill': 'Work',
  'house.fill': 'Home',
  calendar: 'Calendar',
  'dollarsign.circle.fill': 'Money',
  'chevron.left.forwardslash.chevron.right': 'Code',
  'heart.fill': 'Health',
  'bolt.fill': 'Energy',
  'star.fill': 'Favorites',
  globe: 'World',
  'tray.full.fill': 'Inbox',
}

export type TileVersion = {
  number: number
  at: number
  kind: string
  file: string
  design: string
  what?: string
}
export type KeepKind = 'made' | 'changed' | 'outside'
/** The row's second line, in the same words as the iPhone: what was asked, or how the version came to be. */
export function versionWords({ kind, what }: Pick<TileVersion, 'kind' | 'what'>) {
  const asked = what?.trim()
  if (kind === 'made') return asked || uiText('The tile as it was made')
  if (kind === 'changed') return asked || uiText('Changed in Tiles')
  if (kind === 'outside') return uiText('Changed in a chat')
  if (kind === 'first') return uiText('The tile when versions began')
  return asked ?? ''
}
export type VersionRequest = { profile: string; id: string; sourceId?:string; expectedSource?:string } & (
  | { action: 'list' }
  | { action: 'preview'; number: number; expected: string }
  | { action: 'save'; expected: string }
  /** Kept as the bot starts or ends, without asking. Nothing is written when the design is the one that shows. */
  | { action: 'keep'; kind: KeepKind; what?: string }
  | { action: 'restore'; number: number; expected: string; digest: string }
)
export type VersionResult = {
  current: number
  versions: TileVersion[]
  revision: string
  changed: boolean
  html?: string
  digest?: string
  cancelled?: boolean
}
export type TileSnapshot = {
  exportImage?:boolean
  profile: string
  id: string
  x: number
  y: number
  width: number
  height: number
}
