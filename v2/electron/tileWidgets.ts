import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { record } from '../src/shared/identity'
import {
  widgetKey,
  widgetSizes,
  type TileWidgetInput,
  type WidgetFamily,
  type WidgetItem,
  type WidgetTile,
} from '../src/shared/tileWidgets'
import { validTheme } from '../src/shared/pageTheme'
import type { ReportItem } from '../src/shared/tileWindow'

type Want = { tile?: string; family: WidgetFamily; width: number; height: number; at: number }
type Spec = { family: WidgetFamily; width: number; height: number }
type Listed = { id: string; name: string; bot: string; pageName: string; main: boolean; off?: boolean }
export type DrawTile = (
  item: WidgetItem,
  name: string,
  size: { width: number; height: number; dark: boolean },
) => Promise<Buffer | undefined>
export type WidgetHost = {
  folder: string
  reload: () => Promise<unknown>
  /** The sizes macOS says are placed, or nothing when it can't say. */
  placed?: () => Promise<string[] | undefined>
  draw: DrawTile
  now?: () => number
}

const families = Object.keys(widgetSizes) as WidgetFamily[]
const first: WidgetFamily[] = ['small', 'medium', 'large']
// A widget still on the desktop says so several times a day.
const wantDays = 3 * 86_400_000
// Drawn before anyone picks them, so a tile just chosen shows its picture at once.
const ahead = 4
const maxPicture = 2_000_000,
  maxPage = 2_000_000
const tileId = /^[0-9a-f]{16}\.[0-9a-f]{16}$/
const pictureName = /^([0-9a-f]{16}\.[0-9a-f]{16})\.(small|medium|large|extraLarge)\.[ld]\.jpg$/
const text = (value: unknown, max = 160) =>
  typeof value === 'string'
    ? value
        .replace(/[\x00-\x1f\x7f]+/g, ' ')
        .trim()
        .slice(0, max)
    : ''

export const widgetTileId = (account: string, pin: string) => widgetKey(account) + '.' + widgetKey(pin)

/**
 * Keeps what the desktop's Tile widgets show: the list of tiles, and a picture of each wanted one at its size, light
 * and dark. The widget only reads this folder, and notes there what each placed widget is.
 */
export class TileWidgets {
  private tail: Promise<unknown> = Promise.resolve()
  private accounts?: Map<string, { name: string; tiles: Listed[] }>
  private asked = new Set<string>()
  /** What each picture was drawn from, so a page that didn't change isn't drawn again. */
  private drawn = new Map<string, string>()
  private cachedPlan?: { at: number; mtimeMs: number; plan: Map<string, Spec[]> }
  constructor(private host: WidgetHost) {}

  private invalidatePlan() {
    this.cachedPlan = undefined
  }
  private async wantsMtime(): Promise<number> {
    return stat(join(this.host.folder, 'wants'))
      .then((info) => info.mtimeMs)
      .catch(() => -1)
  }

  private serial<T>(work: () => Promise<T>) {
    const next = this.tail.then(work, work)
    this.tail = next.catch(() => {})
    return next
  }
  private now() {
    return this.host.now?.() ?? Date.now()
  }
  private async save(name: string, data: string | Buffer) {
    const path = join(this.host.folder, name),
      next = path + '.' + randomUUID()
    await writeFile(next, data, { mode: 0o600 })
    await rename(next, path)
  }
  private async open() {
    if (this.accounts) return this.accounts
    for (const name of ['', 'pictures', 'wants']) {
      await mkdir(join(this.host.folder, name), { recursive: true, mode: 0o700 })
      await chmod(join(this.host.folder, name), 0o700)
    }
    const accounts = new Map<string, { name: string; tiles: Listed[] }>()
    try {
      // The last lists, for gateways whose window isn't open.
      const saved = record(JSON.parse(await readFile(join(this.host.folder, 'accounts.json'), 'utf8')))
      for (const [account, value] of Object.entries(saved)) {
        const { name, tiles } = record(value)
        if (/^[0-9a-f]{16}$/.test(account) && Array.isArray(tiles))
          accounts.set(account, { name: text(name), tiles: tiles as Listed[] })
      }
    } catch {
      /* The first list, or a damaged one, is written again. */
    }
    return (this.accounts = accounts)
  }
  /** What a widget with no tile chosen shows: the first of Main that can be drawn. */
  private standard(tiles: Listed[]) {
    const drawable = tiles.filter((tile) => !tile.off)
    return (drawable.find((tile) => tile.main) ?? drawable[0] ?? tiles[0])?.id
  }
  /** Writes the one list every widget reads. True when it changed. */
  private async publish() {
    const accounts = [...(await this.open())]
    const several = accounts.filter(([, row]) => row.tiles.length).length > 1
    const tiles = accounts.flatMap(([, { name, tiles }], at) =>
      tiles.map((tile) => ({
        ...tile,
        main: tile.main && at === 0,
        pageName: several ? name + ' · ' + tile.pageName : tile.pageName,
      })),
    )
    const index = JSON.stringify({
      version: 1,
      state: accounts.length ? 'live' : 'signedOut',
      tiles,
      ...(tiles.length && { standard: this.standard(tiles) }),
    })
    if (index === (await readFile(join(this.host.folder, 'index.json'), 'utf8').catch(() => ''))) return false
    await this.save('accounts.json', JSON.stringify(Object.fromEntries(accounts)))
    await this.save('index.json', index)
    return true
  }
  private async wants(): Promise<Want[]> {
    const folder = join(this.host.folder, 'wants'),
      found: (Want & { name: string })[] = []
    for (const name of (await readdir(folder)).filter((name) => name.endsWith('.json')).slice(0, 200)) {
      const row = record(
        await readFile(join(folder, name), 'utf8')
          .then(JSON.parse)
          .catch(() => undefined),
      )
      const { tile, family, width, height } = row,
        at = Number(row.at) * 1000
      const size = (value: unknown) => typeof value === 'number' && value >= 80 && value <= 1200
      if (
        families.includes(family as WidgetFamily) &&
        size(width) &&
        size(height) &&
        (tile === undefined || tileId.test(String(tile))) &&
        at > 0 &&
        at < this.now() + 86_400_000
      )
        found.push({
          name,
          tile: tile as string | undefined,
          family: family as WidgetFamily,
          width: Math.round(width as number),
          height: Math.round(height as number),
          at,
        })
      else await rm(join(folder, name), { force: true })
    }
    // A Mac that slept for a week has old notes and the same widgets. macOS knows which sizes are still there.
    const placed = found.length ? await this.host.placed?.().catch(() => undefined) : undefined
    const newest = (family: string) =>
      Math.max(...found.filter((row) => row.family === family).map((row) => row.at))
    const kept = found.filter((row) =>
      placed
        ? placed.includes(row.family) && row.at > newest(row.family) - wantDays
        : row.at > this.now() - wantDays,
    )
    for (const { name } of found.filter((row) => !kept.includes(row)))
      await rm(join(folder, name), { force: true })
    return kept
  }
  /** Every placed widget at its own size, the default tile and the asked ones at the usual three, and a few ahead. */
  private async plan(useCache = false) {
    const now = this.now()
    const mtimeMs = await this.wantsMtime()
    if (useCache && this.cachedPlan && now - this.cachedPlan.at < 5_000 && this.cachedPlan.mtimeMs === mtimeMs) {
      return this.cachedPlan.plan
    }
    const wants = await this.wants()
    // Nobody placed a widget or asked for one. The gallery shows its sample, and nothing is drawn.
    if (!wants.length && !this.asked.size) {
      const empty = new Map<string, Spec[]>()
      this.cachedPlan = { at: now, mtimeMs: await this.wantsMtime(), plan: empty }
      return empty
    }
    const tiles = [...(await this.open())].flatMap(([, row]) => row.tiles).filter((tile) => !tile.off)
    const known = new Set(tiles.map((tile) => tile.id))
    const standard = this.standard(tiles)
    const sizes = Object.fromEntries(
      families.map((family) => {
        const want = wants.filter((row) => row.family === family).sort((a, b) => b.at - a.at)[0]
        return [family, want ? [want.width, want.height] : widgetSizes[family]]
      }),
    ) as Record<WidgetFamily, readonly [number, number]>
    const plan = new Map<string, Spec[]>()
    const add = (tile: string | undefined, family: WidgetFamily) => {
      if (!tile || !known.has(tile)) return
      const specs = plan.get(tile) ?? []
      if (!specs.some((spec) => spec.family === family))
        specs.push({ family, width: sizes[family][0], height: sizes[family][1] })
      plan.set(tile, specs)
    }
    for (const want of wants) add(want.tile ?? standard, want.family)
    for (const tile of [standard, ...this.asked, ...tiles.slice(0, ahead).map((row) => row.id)])
      for (const family of first) add(tile, family)
    this.cachedPlan = { at: now, mtimeMs: await this.wantsMtime(), plan }
    return plan
  }
  private async sweep(plan: Map<string, Spec[]>) {
    let removed = false
    for (const name of await readdir(join(this.host.folder, 'pictures'))) {
      const parts = pictureName.exec(name)
      if (parts && plan.get(parts[1])?.some((spec) => spec.family === parts[2])) continue
      await rm(join(this.host.folder, 'pictures', name), { force: true })
      this.drawn.delete(name)
      removed = true
    }
    return removed
  }

  /** One request from the window of `account`. Its list never touches another gateway's. */
  run(
    account: string,
    name: string,
    input: TileWidgetInput,
    valid: () => boolean = () => true,
  ): Promise<{ draw?: string[] }> {
    return this.serial(async () => {
      const key = widgetKey(account)
      const accounts = await this.open()
      if (!valid()) return {}
      if (input.action === 'tiles') {
        if (!Array.isArray(input.tiles) || input.tiles.length > 500)
          throw Error('Open Tiles again to update the widgets.')
        const pins = new Map<string, string>()
        const tiles = input.tiles.flatMap((row: WidgetTile): Listed[] => {
          if (!row || typeof row.pin !== 'string' || !row.pin || !text(row.name)) return []
          const id = widgetTileId(account, row.pin)
          pins.set(id, row.pin)
          return [
            {
              id,
              name: text(row.name),
              bot: text(row.bot),
              pageName: text(row.pageName) || 'Main',
              main: row.page === 'main',
              ...(row.shown !== true && { off: true }),
            },
          ]
        })
        accounts.set(key, { name: text(name), tiles })
        this.invalidatePlan()
        const changed = await this.publish()
        const plan = await this.plan(false)
        if ((await this.sweep(plan)) || changed) await this.host.reload()
        return { draw: [...plan.keys()].flatMap((id) => pins.get(id) ?? []) }
      }
      if (typeof input.pin !== 'string') throw Error('Choose a tile.')
      const id = widgetTileId(account, input.pin)
      if (input.action === 'add') {
        this.asked.add(id)
        this.invalidatePlan()
        return {}
      }
      if (input.action !== 'draw') throw Error('Choose a tile.')
      const tile = accounts.get(key)?.tiles.find((row) => row.id === id)
      const { html, data, run, themes } = record(input.item)
      const looks =
        Array.isArray(themes) && themes.length === 2 && themes.every(validTheme) ? themes : undefined
      const source = JSON.stringify([html, data, run === true])
      if (
        !tile ||
        tile.off ||
        source.length > maxPage ||
        (html !== undefined && typeof html !== 'string') ||
        (html === undefined && !data)
      )
        return {}
      let changed = false
      for (const { family, width, height } of (await this.plan(true)).get(id) ?? [])
        for (const dark of [false, true]) {
          const file = [id, family, dark ? 'd' : 'l', 'jpg'].join('.')
          const stamp = createHash('sha256')
            .update(JSON.stringify([source, looks?.[dark ? 1 : 0], width, height]))
            .digest('hex')
          if (this.drawn.get(file) === stamp) continue
          const picture = await this.host.draw(
            {
              html: html as string | undefined,
              data: data as ReportItem['data'],
              run: run === true,
              ...(looks && { themes: [looks[0], looks[1]] }),
            },
            tile.name,
            { width, height, dark },
          )
          // A picture that arrives after its gateway was removed is dropped.
          if (!picture?.length || picture.length > maxPicture || !valid() || !accounts.has(key)) continue
          const path = join('pictures', file)
          const same = await readFile(join(this.host.folder, path)).then(
            (old) => old.equals(picture),
            () => false,
          )
          if (!same) await this.save(path, picture)
          this.drawn.set(file, stamp)
          changed ||= !same
        }
      if (changed) await this.host.reload()
      return {}
    })
  }
  /** A gateway that was removed, or signed out of, leaves no name and no picture. */
  forget(account: string) {
    return this.serial(async () => {
      const key = widgetKey(account)
      if (!(await this.open()).delete(key)) return
      this.invalidatePlan()
      for (const id of this.asked) if (id.startsWith(key)) this.asked.delete(id)
      await this.publish()
      for (const name of await readdir(join(this.host.folder, 'pictures')))
        if (name.startsWith(key)) {
          await rm(join(this.host.folder, 'pictures', name), { force: true })
          this.drawn.delete(name)
        }
      await this.host.reload()
    })
  }
}
