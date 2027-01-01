import { errorWords } from './shared/errorWords'
import { hqTile } from './shared/hqTile'
import { errorText } from './shared/identity'
import { uiText } from './shared/localization'
import { askedWords, requestLine, type TileWorkItem } from './shared/tileRequests'
import { tileReference, type KeepKind, type Tile, type VersionResult } from './shared/tiles'
import type { Message, Thread } from './shared/types'
import { get, set, toast } from './store'

export const keptEvent = 'hq-tile-kept'
const isPage = (pin: Tile) => pin.kind === 'file' && /\.html?$/i.test(pin.value)

/** Looks at the tile and keeps its design as a version when it is not the one that shows. */
export async function keepTile(pin: Tile, kind: KeepKind, what?: string): Promise<VersionResult | undefined> {
  // The computer that runs HQ's own Bots keeps no versions of their tiles.
  if (!isPage(pin) || hqTile(pin.value) || get().host?.readOnly) return
  const result = await window.hq.call('tileVersions', { ...tileReference(pin), action: 'keep', kind, what })
  if (!result.cancelled && result.current && result.current !== pin.version) {
    // The pin now names another version, so open boards read it again.
    document.dispatchEvent(new CustomEvent(keptEvent, { detail: pin.id }))
    set((s) => ({ artifactRevision: (s.artifactRevision ?? 0) + 1 }))
  }
  return result
}
const failed = (error: unknown) =>
  toast(uiText('Couldn’t keep a version of this tile.') + ' ' + errorWords(errorText(error)))

/** New pages from a tile request are each their tile's Version 1. */
export async function keepMade(req: TileWorkItem, values: string[], rows: Message[]) {
  try {
    const board = await window.hq.call('tiles', { action: 'list' })
    for (const pin of board.pins)
      if (pin.profile === req.profile && values.includes(pin.value))
        await keepTile(pin, 'made', asked(req, rows))
  } catch (error) {
    failed(error)
  }
}
const asked = (req: TileWorkItem, rows: Message[]) => {
  const row = rows.find((m) => m.role === 'user' && requestLine(m.text, req.id))
  return row && askedWords(req.kind, row.text)
}
async function changing(req: TileWorkItem) {
  if (!req.sourceKey) return
  const board = await window.hq.call('tiles', { action: 'list' })
  return board.pins.find((p) => p.profile === req.profile && board.previewKeys[p.id] === req.sourceKey)
}
/** The tile as it is before its bot edits it. */
export async function keepBefore(req: TileWorkItem) {
  if (req.kind !== 'change' || get().host?.readOnly) return
  try {
    const pin = await changing(req)
    if (!pin) return
    if ((await keepTile(pin, 'outside'))?.cancelled)
      toast(uiText('HQ couldn’t keep the current design. Open Versions on this tile to save it first.'))
  } catch (error) {
    failed(error)
  }
}
/** Requests whose change is kept. Anything their chats do later is a change made in a chat. */
const kept = new Set<string>()
/** The tile after its bot worked on it, whatever the reply said. */
export async function keepAfter(req: TileWorkItem, rows: Message[]) {
  if (req.kind !== 'change' || get().host?.readOnly) return
  try {
    const pin = await changing(req)
    if (!pin) return
    const what = asked(req, rows)
    const result = await (kept.has(req.id) ? keepTile(pin, 'outside') : keepTile(pin, 'changed', what))
    const now = result?.versions.find((v) => v.number === result.current)
    if (now?.kind === 'changed' && now.what === what) kept.add(req.id)
  } catch (error) {
    failed(error)
  }
}

/** Changes whose maker still has to finish. It keeps the version itself, before it moves the tile to the new chat. */
const finished = new Set<string>()
export const makerFinished = (id: string) => void finished.add(id)

const sending = new Set<string>()
/** Follows open requests through their chats: a look as the request goes out, and one as each turn ends. */
export function watchChanges(
  pending: (TileWorkItem & { maker?: unknown })[],
  threads: Record<string, Thread>,
  old: Record<string, Thread>,
) {
  for (const req of pending) {
    if (req.kind !== 'change') continue
    for (const [key, t] of Object.entries(threads)) {
      if (t === old[key] || t.profile !== req.profile) continue
      const row = t.rows.find((m) => m.role === 'user' && requestLine(m.text, req.id))
      if (!row) continue
      if (row.delivery === 'sending') {
        if (!sending.has(req.id)) void keepBefore(req)
        sending.add(req.id)
      } else if (!row.delivery) {
        sending.delete(req.id)
        if (
          old[key]?.running &&
          !t.running &&
          !t.submitting &&
          !t.cachedAt &&
          (!req.maker || finished.has(req.id))
        )
          void keepAfter(req, t.rows)
      } else sending.delete(req.id)
    }
  }
}
