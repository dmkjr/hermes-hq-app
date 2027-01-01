import { readFile, stat } from 'node:fs/promises'
import { hqTile } from '../src/shared/hqTile'
import { record, string } from '../src/shared/identity'
import { pageTitle } from '../src/shared/pageOrder'
import type { Tile, TileBoard, TileRequest } from '../src/shared/tiles'
import type { CronJobRow } from '../vendor/hermes/gateway-contract.generated'
import type { Files } from './files'
import type { HostTiles } from './hqHost/tiles'
import { HostError, type Fields } from './hqHost/types'
import type { RemoteFiles } from './remoteFiles'
import { tileOperations } from './tiles'
import { TileWork } from './tileWork'

// The Tiles page for the Bots HQ runs. It is the page Hermes' Bots have, so only what is beneath it differs: where the
// board is kept, and how a tile's file is found from its `hq-tile:` name.

const synced = 'hermes-hq-sync.'
const documents = { [synced + 'pins']: 'pins', [synced + 'tileRequests']: 'tileRequests' } as const
const keys = Object.keys(documents) as (keyof typeof documents)[]
const unavailable = 'This tile is no longer available.'
const moved = 'This file changed or is missing. Open it again.'

type Deps = {
  tiles(): Pick<HostTiles, 'get' | 'save' | 'file' | 'choose' | 'add'>
  bots(): string[]
  files: Files
  /** Asks HQ as this window. */
  ask(profile: string, method: string, params: Fields): Promise<Fields>
  window?: () => import('electron').BrowserWindow | null
}

/** The two requests that Tiles makes to Hermes, answered from HQ's own documents. */
function client({ tiles, bots, files }: Deps) {
  /** A tile is called what its page is called. The window that pins it only knows the file. */
  async function name(pin: Tile) {
    if (!hqTile(pin.value) || pin.title || pin.pageTitle !== undefined) return
    try {
      const { path } = tiles().file(pin.profile, pin.value)
      if ((await stat(path)).size > 2 * 1024 * 1024) return
      files.checkSize((await stat(path)).size)
      const text = await readFile(path, 'utf8')
      const title = path.endsWith('.json') ? string(JSON.parse(text)?.title) || string(JSON.parse(text)?.cards?.[0]?.title) : pageTitle(text)
      if (title?.trim()) pin.pageTitle = title.trim().slice(0, 120)
    } catch {
      /* It keeps the file's name. */
    }
  }
  async function request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (method === 'profiles.list') {
      const docs = keys.map((key) => [key, tiles().get({ name: documents[key] })] as const)
      const shared = {
        is_default: true,
        ui_meta: Object.fromEntries(docs.filter(([, doc]) => doc.value).map(([key, doc]) => [key, doc.value])) as Fields,
        ui_meta_revisions: Object.fromEntries(docs.map(([key, doc]) => [key, doc.revision])),
      }
      const [first, ...rest] = bots()
      // The board stays when the last Bot is deleted. It then belongs to nobody.
      const owner = first === undefined ? { ...shared, name: '', ui_meta: { ...shared.ui_meta, 'hermes-bots': { hidden: true } } } : { ...shared, name: first }
      return { profiles: [owner, ...rest.map((bot) => ({ name: bot, is_default: false }))] } as T
    }
    if (method !== 'profiles.configure') throw Error('This action isn’t available for Bots that run in HQ.')
    const { ui_meta, ui_meta_expected_revisions } = record(params)
    const entry = keys.map((key) => [key, record(ui_meta)[key]] as const).find(([, value]) => value)
    if (!entry) throw Error('This action isn’t available for Bots that run in HQ.')
    const [key, value] = entry
    if (key === synced + 'pins') await Promise.all((record(record(value).data).pins as Tile[]).map(name))
    try {
      const { revision } = tiles().save({ name: documents[key], value, expectedRevision: record(ui_meta_expected_revisions)[key] })
      return { ok: true, applied: { ui_meta: true, ui_meta_revisions: { [key]: revision } } } as T
    } catch (error) {
      if (!(error instanceof HostError) || error.code !== 'CONFLICT') throw error
      return { ok: true, applied: { ui_meta_conflicts: { [key]: true } } } as T
    }
  }
  return { request }
}

type Ref = { profile: string; path: string }
/** Reads a tile's file as Tiles reads one on a gateway. A window never learns or names the place it is in. */
function reader({ tiles, files }: Deps) {
  const find = ({ profile, path }: Ref) => {
    if (!hqTile(path)) throw Error(unavailable)
    return tiles().file(profile, path)
  }
  const stamp = async (path: string) => {
    const info = await stat(path).catch(() => undefined)
    if (!info?.isFile()) throw Error(moved)
    return { size: info.size, stamp: [info.dev, info.ino].join(':') }
  }
  return {
    identity: (ref: Ref) => (find(ref), ref.profile),
    check: (ref: Ref) => (find(ref), ref),
    stat: async (ref: Ref) => ({ ...(await stamp(find(ref).path)), path: ref.path }),
    async preview(ref: Ref, media = true) {
      const { path, folder } = find(ref)
      const before = await stamp(path)
      if (files.hasCustomLimit()) files.checkSize(before.size)
      const preview = await files.inspectTile(path, media, folder)
      // The Bot can put a link in its place while it is read.
      if (find(ref).path !== path || (await stamp(path)).stamp !== before.stamp) throw Error(moved)
      return preview
    },
  }
}

const time = (value: unknown) => (typeof value === 'number' ? new Date(value).toISOString() : undefined)
/** A Bot's schedules, as the tile for them reads Hermes' jobs. */
function job(raw: unknown): CronJobRow {
  const { id, name, enabled, state } = record(raw)
  const { nextRunAtMs, lastStatus, lastError } = record(state)
  return {
    job_id: string(id), name: string(name), enabled: enabled === true, state: enabled === true ? 'scheduled' : 'paused',
    next_run_at: enabled === true ? time(nextRunAtMs) : undefined, last_status: string(lastStatus) || undefined, last_error: string(lastError) || undefined,
  }
}

export function hqTiles(deps: Deps) {
  const { tiles, ask, files } = deps
  const wire = client(deps) as unknown as ReturnType<Parameters<typeof tileOperations>[0]['client']>
  /** What HQ counts, in the words of Hermes' page for it. */
  const usage: Parameters<typeof tileOperations>[6] = async ({ profile }) => {
    const { daily, total } = await ask(profile!, 'hq.usage.get', { agentId: profile, days: 7 })
    const { input, output, chats } = record(total)
    return {
      daily: (Array.isArray(daily) ? daily : []).map((day) => ({ input_tokens: record(day).input, output_tokens: record(day).output })),
      totals: { total_input: input, total_output: output, total_sessions: chats },
    }
  }
  const shared = tileOperations({ client: () => wire }, files, undefined, deps.window, reader(deps) as unknown as RemoteFiles, undefined, usage)
  const work = new TileWork(() => wire)

  /** Files a chat names become tiles here. From then on only their `hq-tile:` name is used. */
  async function named(request: TileRequest): Promise<TileRequest> {
    const value = async (profile: string, path: unknown, sid?: string) => {
      if (hqTile(path)) return string(path)
      // From a Bot's list of files, which names each by an id. Whose tile it is, is checked again as it is pinned.
      if (/^f-[0-9a-f]+$/.test(string(path))) return tiles().add({ sessionKey: sid, id: path }).value
      return (await tiles().choose(profile, string(path).trim(), sid)).value
    }
    if (request.action === 'pin' && !request.link) return { ...request, value: await value(request.profile, request.value, request.sessionId) }
    if (request.action === 'batch' && Array.isArray(request.values) && request.values.length <= 12) {
      const values: string[] = []
      for (const path of request.values) values.push(await value(request.profile, path, request.sessionId))
      return { ...request, values: [...new Set(values)] }
    }
    return request
  }
  return {
    tiles: async (request: TileRequest): Promise<TileBoard> => shared.tiles(await named(request)),
    tilePreview: async (ref: Parameters<typeof shared.tilePreview>[0]) => {
      const preview = await shared.tilePreview(ref)
      if (!('managedTile' in preview) || !ref.id.startsWith(ref.profile + '\u001fhq-live://jobs/')) return preview
      const rows: CronJobRow[] = []
      for (let offset = 0; offset < 1000; ) {
        const { jobs, hasMore } = await ask(ref.profile, 'cron.list', { agentId: ref.profile, includeDisabled: true, limit: 200, offset })
        if (!Array.isArray(jobs)) throw Error('Cannot read this Bot’s jobs.')
        rows.push(...jobs.map(job))
        offset += jobs.length
        if (hasMore !== true || !jobs.length) break
      }
      return { ...preview, jobs: rows }
    },
    tileSnapshot: shared.tileSnapshot,
    tileWork: (request: Parameters<TileWork['apply']>[0]) => work.apply(request),
  }
}
