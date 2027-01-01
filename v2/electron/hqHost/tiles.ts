import { randomBytes } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { liveTileSource, parseDashboard } from '../../src/shared/dashboard'
import { hqTile, hqTileFile, hqTileValue } from '../../src/shared/hqTile'
import { record, string } from '../../src/shared/identity'
import { workItem } from '../../src/shared/tileRequests'
import { validPin, webLink } from '../../src/shared/tiles'
import type { BotFiles } from './botFiles'
import { locate, realRules, Refusal } from './policy'
import type { HostStore } from './store'
import { replaceFile } from './tools'
import { HostError, type Fields, type HostTool, type ToolContext, type Origin, type ToolResult } from './types'

// The board of tiles, the requests for new ones, and the files behind them. The board travels to phones, so it names a
// tile by an id, and only this computer knows which file that is.

const limits = { bytes: 60_000, pins: 120, pages: 100, open: 24, closed: 96, content: 180_000 }
const names = ['pins', 'tileRequests'] as const
type Name = (typeof names)[number]

const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const gone = () => new HostError('NOT_FOUND', 'This tile’s file is no longer there. Ask its Bot to make it again.')
const unreadable = () => invalid('HQ couldn’t read these tiles. Update HQ on this device and try again.')
const placed = () => invalid('This tile names a place on a computer, so it was not saved. Add it again from the chat.')
const conflict = () => new HostError('CONFLICT', 'Tiles changed on another device. Refresh Tiles before trying again.')

type Caller = { here(): void; check(bot: string, sid?: string): void }
type Row = { id: string; bot: string; path: string; created: number; origin: string }
type Deps = {
  store: Pick<HostStore, 'db' | 'tx' | 'getBot'>
  files: Pick<BotFiles, 'find' | 'bytes' | 'list'>
  home: string
  dataDir: string
  platform: NodeJS.Platform
  now?: () => number
  readOnly(): boolean
  emit(event: string, payload: Fields): void
}

// ------------------------------------------------------------ No place on this computer

const rooted = /^\s*(?:~[\\/]|\/|[A-Za-z]:[\\/]|\\\\|file:)/i
/** A place inside words, whole or up to its first space. A web address is none. */
const within = /(?<![\p{L}\p{N}_.:/\\~-])(?:file:\/\/|~[\\/]|\\\\|[A-Za-z]:[\\/]|\/(?=[^\s/\\]+[\\/]))[^\s"'`<>|]*/giu
const nameOnly = (text: string) => text.replace(within, (path) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? '')
/** What a person reads. A chat's title can hold a path they typed, so only its last name is kept. */
const spoken = new Set(['title', 'label', 'pageTitle', 'sessionTitle', 'name'])
/** A copy without places, or a refusal where one would be a name of something. */
function clean(value: unknown, field = '', depth = 0): unknown {
  if (depth > 8) throw unreadable()
  if (typeof value === 'string') {
    if (spoken.has(field)) return nameOnly(value)
    // An address on the web may well hold one, and it is no place on this computer.
    if (!(field === 'value' && webLink(value)) && !(field === 'id' && webLink(value.split('\u001f')[1] ?? '')) &&
        value.split('\u001f').some((part) => rooted.test(part) || nameOnly(part) !== part)) throw placed()
    return value
  }
  if (Array.isArray(value)) return value.map((one) => clean(one, field, depth + 1))
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, one]) => {
      if (rooted.test(key)) throw placed()
      return [key, clean(one, key, depth + 1)]
    }))
  return value
}

// ----------------------------------------------------------------------- Pages

/** Things a page would load by itself. HQ shows tiles without the network, so they would stay empty. */
const loads = /<(?:script|img|iframe|video|audio|source|embed)\b[^>]*?\ssrc\s*=\s*["']?\s*(?:https?:)?\/\/|<link\b[^>]*?\shref\s*=\s*["']?\s*(?:https?:)?\/\/|@import\s+(?:url\()?\s*["']?(?:https?:)?\/\//i
function kindOf(content: string): '.html' | '.tile.json' {
  const text = content.replace(/^\uFEFF/, '').trimStart()
  if (text.startsWith('{')) {
    let data
    try {
      data = parseDashboard(content)
    } catch {
      throw new Refusal('HQ can’t draw this tile JSON. Check each card’s kind and values, or save an HTML page.')
    }
    if (data.live) throw new Refusal('Only the person can add a tile with “live”. Save the values themselves in “cards”.')
    return '.tile.json'
  }
  if (!/^<(?:!doctype html|html|!--)/i.test(text)) throw new Refusal('“content” must be one whole HTML page, starting with <!doctype html>, or tile JSON.')
  if (loads.test(content)) throw new Refusal('This page loads something from the network, and tiles have none. Put everything inside the page, then save it again.')
  return '.html'
}
const lookAt = (path: string) => lstat(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error
  return undefined
})
const slug = (name: string) =>
  name.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60).replace(/-+$/, '') || 'tile'
/** What clients call the file. They choose how to draw a tile by its ending. */
function shownName(path: string) {
  const file = basename(path)
  const end = /\.tile\.json$/i.test(file) ? '.tile.json' : '.html'
  const stem = file.replace(/\.(?:html?|tile\.json)$/i, '')
  return (/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(stem) ? stem : slug(stem)) + end
}

export class HostTiles {
  /** One save after the other: a Bot can call several tools at once. */
  private saving: Promise<unknown> = Promise.resolve()
  constructor(private readonly deps: Deps) {}

  readonly methods = {
    'hq.sync.get': { scope: 'read' as const, run: (p: Fields) => this.get(p) },
    'hq.sync.save': { scope: 'write' as const, run: (p: Fields, by?: Caller) => this.save(p, by) },
    'hq.tiles.add': { scope: 'write' as const, run: (p: Fields, by?: Caller) => this.add(p, by) },
    'hq.tiles.read': { scope: 'read' as const, run: (p: Fields, by?: Caller) => this.read(p, by) },
  }

  // --------------------------------------------------------- Synced documents

  private document(value: unknown): { name: Name; revision: number; value: Fields | null } {
    const name = names.find((one) => one === value)
    if (!name) throw invalid('HQ can’t sync this.')
    const row = this.deps.store.db.prepare('SELECT revision, value FROM documents WHERE name=?').get(name) as { revision: number; value: string } | undefined
    if (!row) return { name, revision: 0, value: null }
    try {
      return { name, revision: row.revision, value: JSON.parse(row.value) }
    } catch {
      return { name, revision: row.revision, value: null }
    }
  }
  get(p: Fields) {
    const { value, revision } = this.document(p.name)
    return { value, revision }
  }
  /** Only over the version it was made from, so two devices never undo each other's work. */
  save(p: Fields, by?: Caller): { revision: number } {
    if (this.deps.readOnly()) throw new HostError('READ_ONLY', 'HQ is read-only on this Mac. Allow changes in Gateways first.')
    const { expectedRevision } = p
    if (!Number.isSafeInteger(expectedRevision) || (expectedRevision as number) < 0) throw unreadable()
    const saved = this.deps.store.tx(() => {
      const before = this.document(p.name)
      by?.here()
      if (before.revision !== expectedRevision) throw conflict()
      const text = JSON.stringify(this.checked(before.name, p.value, before.value))
      if (Buffer.byteLength(text) > limits.bytes)
        throw invalid('This dashboard is too large for HQ sync. Remove a tile or shorten its name.')
      const revision = before.revision + 1
      this.deps.store.db.prepare(
        'INSERT INTO documents(name,revision,value,updated) VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET revision=excluded.revision, value=excluded.value, updated=excluded.updated',
      ).run(before.name, revision, text, this.now())
      return { name: before.name, revision }
    })
    this.deps.emit('hq.tiles.changed', saved)
    return { revision: saved.revision }
  }
  private checked(name: Name, raw: unknown, before: Fields | null): Fields {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw unreadable()
    const value = clean(raw) as Fields
    const data = record(value.data)
    if (value.v !== 1 || typeof value.at !== 'number' || !Number.isFinite(value.at) || string(value.by).length > 120) throw unreadable()
    if (name === 'pins') this.checkBoard(data, before)
    else {
      const { open, closed } = data
      if (!Array.isArray(open) || !Array.isArray(closed) || open.length > limits.open || closed.length > limits.closed ||
          !open.every((item) => workItem(item)) || !closed.every((item) => string(record(item).id) && Number.isSafeInteger(record(item).at)))
        throw unreadable()
    }
    return value
  }
  private checkBoard({ pins, pages }: Fields, before: Fields | null) {
    if (!Array.isArray(pins) || !Array.isArray(pages) || pages.length > limits.pages) throw unreadable()
    if (pins.length > limits.pins) throw invalid('Remove a tile before adding another. HQ supports 120 tiles.')
    if (!pages.every((page) => string(record(page).id) && string(record(page).name)) || new Set(pages.map((page) => record(page).id)).size !== pages.length) throw unreadable()
    const saved = record(before?.data).pins
    // A deleted Bot leaves its tiles on the board until the person takes them away.
    const there = new Set((Array.isArray(saved) ? saved : []).map((pin) => string(record(pin).id)))
    const ids = new Set<string>()
    for (const pin of pins.map(record)) {
      const profile = string(pin.profile), value = string(pin.value), id = string(pin.id)
      if (!profile || !value || id !== profile + '\u001f' + value || ids.has(id) || !validPin(pin)) throw unreadable()
      ids.add(id)
      if (there.has(id)) continue
      if (!this.deps.store.getBot(profile)) throw new HostError('NOT_FOUND', 'This Bot is no longer available. Refresh Bots and try again.')
      const tile = hqTile(value)
      if (tile ? this.row(tile.id)?.bot !== profile || this.value(this.row(tile.id)!) !== value : !liveTileSource(value) && !webLink(value))
        throw new HostError('NOT_FOUND', 'This tile is no longer available.')
    }
  }

  // ------------------------------------------------------------- Files of tiles

  private now = () => (this.deps.now ?? Date.now)()
  private row(id: string) {
    return this.deps.store.db.prepare('SELECT * FROM tile_files WHERE id=?').get(id) as Row | undefined
  }
  private value = (row: Row) => hqTileValue(row.id, shownName(row.path))
  /** The tile with this file. The same file is always the same tile. */
  private register(bot: string, path: string) {
    const { db } = this.deps.store
    const there = db.prepare('SELECT * FROM tile_files WHERE bot=? AND path=?').get(bot, path) as Row | undefined
    if (there) return there
    const row = { id: 't-' + randomBytes(16).toString('hex'), bot, path, created: this.now(), origin: '' }
    db.prepare('INSERT INTO tile_files(id,bot,path,created) VALUES(?,?,?,?)').run(row.id, bot, path, row.created)
    return row
  }
  private rules(bot: string) {
    const folder = this.deps.store.getBot(bot)?.folder
    if (!folder) throw gone()
    const { home, dataDir, platform } = this.deps
    return realRules({ home, dataDir, folder, platform })
  }
  /** Where a tile really is now. Its Bot can have moved the file away or put a link in its place since. */
  private place(row: Pick<Row, 'bot' | 'path'>) {
    let found, folder
    try {
      const rules = this.rules(row.bot)
      folder = rules.folder
      found = locate(row.path, rules)
    } catch (error) {
      if (error instanceof Refusal) throw gone()
      throw error
    }
    if (!found.inside || found.own || found.private || found.network || found.path !== row.path) throw gone()
    return { path: found.path, folder }
  }
  private known(raw: unknown, bot?: string) {
    const text = string(raw).trim()
    const row = this.row(hqTile(text)?.id ?? text)
    if (!row || (bot !== undefined && row.bot !== bot)) throw new HostError('NOT_FOUND', 'This tile is no longer available.')
    return row
  }
  /** For windows on this computer, which read the file themselves. Another Bot's tile is never opened under this one's name. */
  file(bot: string, value: string) {
    return this.place(this.known(value, bot))
  }
  /** For windows, which know a file by the words of a chat. They can only choose one that this Bot's chats have. */
  async choose(bot: string, named: string, sid?: string) {
    let found
    try {
      found = locate(named, this.rules(bot))
    } catch (error) {
      if (error instanceof Refusal) throw new HostError('NOT_FOUND', 'This file is no longer there.')
      throw error
    }
    if (!found.inside || found.own || found.private || found.network)
      throw invalid('HQ only makes tiles of files in this Bot’s own folder. Ask the Bot to put a copy there.')
    const has = async (where: Fields) =>
      (await this.deps.files.list(where, false)).files.some((file) => file.agentId === bot && file.state === 'ok' && file.path === found.path)
    if (!(sid && (await has({ sessionKey: sid }).catch(() => false))) && !(await has({ agentId: bot })))
      throw invalid('Open this file from the chat that names it.')
    return this.own(bot, found.path)
  }
  /** Makes a tile of a file. `path` was found in the Bot's own folder. */
  own(bot: string, path: string) {
    if (this.deps.readOnly()) throw new HostError('READ_ONLY', 'HQ is read-only on this Mac. Allow changes in Gateways first.')
    if (!hqTileFile(path)) throw invalid('Choose a web page or a .tile.json file.')
    this.place({ bot, path })
    const row = this.register(bot, path)
    return { value: this.value(row), name: shownName(path) }
  }
  add(p: Fields, by?: Caller) {
    const sid = string(p.sessionKey), id = string(p.id)
    if (!sid || !id) throw invalid('Choose a file from the chat.')
    const file = this.deps.files.find(sid, id)
    by?.here()
    by?.check(file.agentId, sid)
    if (!file.inside) throw invalid('HQ only makes tiles of files in this Bot’s own folder. Ask the Bot to put a copy there.')
    return this.own(file.agentId, file.path)
  }
  async read(p: Fields, by?: Caller): Promise<Fields> {
    const { offset, revision } = p
    if (p.small === true) throw invalid('This picture can’t be shown here.')
    if ((offset === undefined) !== (revision === undefined) ||
        (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || typeof revision !== 'string')))
      throw invalid('This part of the file can’t be opened. Open the file again.')
    const row = this.known(p.id)
    const { path } = this.place(row)
    const start = (offset as number | undefined) ?? 0
    const got = await this.deps.files.bytes(path, start, 1024 * 1024, revision as string | undefined)
    by?.here()
    // The Bot, its folder or a link on the way may be different by now.
    const now = this.known(row.id)
    if (now.path !== row.path || this.place(now).path !== path) throw new HostError('CONFLICT', 'This file changed while it was opening. Try again.')
    const name = shownName(path), next = start + got.data.length
    return {
      id: row.id, name, mime: name.endsWith('.json') ? 'application/json' : 'text/html', size: got.size, revision: got.revision,
      offset: start, data: got.data.toString('base64'), next: next < got.size ? next : null,
    }
  }
  /** A deleted Bot's tiles stay on the board as unavailable. */
  removeBot(bot: string) {
    const { changes } = this.deps.store.db.prepare('DELETE FROM tile_files WHERE bot=?').run(bot)
    if (Number(changes)) this.deps.emit('hq.tiles.changed', { name: 'pins', revision: this.document('pins').revision })
  }

  // ----------------------------------------------------------------- A Bot's tools

  private checkWritable() {
    if (this.deps.readOnly()) throw new Refusal('HQ was made read-only. Nothing was changed. Do not try again.')
  }
  /** Writes only in `tiles` of the Bot's own folder, which is why nobody is asked. */
  private async write(bot: string, name: string, content: string, tile: string | undefined, signal: AbortSignal, origin: Origin) {
    this.checkWritable()
    const end = kindOf(content)
    const row = tile === undefined ? undefined : this.known(tile, bot)
    if (row && !shownName(row.path).endsWith(end))
      throw new Refusal(end === '.html' ? 'This tile is tile JSON. Save it as tile JSON again, or leave out “tile” to make a new one.'
        : 'This tile is an HTML page. Save it as a page again, or leave out “tile” to make a new one.')
    const rules = this.rules(bot)
    const at = (path: string) => {
      const found = locate(path, rules)
      // `tiles` could be a link to somewhere else.
      if (!found.inside || found.own || found.private || found.network || dirname(found.path) !== dirname(path))
        throw new Refusal('The folder “tiles” leads somewhere else, so nothing was saved. It must be an ordinary folder in yours.')
      return found.path
    }
    const folder = at(join(rules.folder, 'tiles'))
    let target = ''
    if (row?.path.startsWith(folder + sep)) target = at(row.path)
    // Made from a file elsewhere: that file stays as it is. In a folder of its own the tile can keep its name.
    else if (row) target = at(join(at(join(folder, row.id)), shownName(row.path)))
    // Another file of this name, also one that a tile was made of, is never written over.
    for (let n = 1; !target; n++) {
      if (n > 1000) throw new Refusal('Choose another name.')
      const next = at(join(folder, slug(name) + (n > 1 ? '-' + n : '') + end))
      if (!(await lookAt(next)) && !this.deps.store.db.prepare('SELECT id FROM tile_files WHERE bot=? AND path=?').get(bot, next)) target = next
    }
    const before = await lookAt(target)
    if (before && !before.isFile()) throw new Refusal('Something that is not a file is in the way. Leave out “tile” to make a new one.')
    signal.throwIfAborted()
    this.checkWritable()
    // Before the page is there, so that nobody can read it without this.
    const from = Object.values(origin).some(Boolean) ? JSON.stringify(origin) : ''
    const mark = (id: string, text: string) => this.deps.store.db.prepare('UPDATE tile_files SET origin=? WHERE id=?').run(text, id)
    if (row && from) mark(row.id, from)
    await replaceFile(target, content, before)
    if (!row) {
      const made = this.register(bot, target)
      mark(made.id, from)
      return this.value(made)
    }
    mark(row.id, from)
    const value = this.value(row)
    if (row.path !== target) this.deps.store.db.prepare('UPDATE tile_files SET path=? WHERE id=?').run(target, row.id)
    this.deps.emit('hq.tiles.changed', { name: 'pins', revision: this.document('pins').revision, tile: row.id })
    return value
  }
  readonly tools = ({ bot, web, guard, carry }: Pick<ToolContext, 'bot' | 'web' | 'carry'> & { guard?: Pick<ToolContext['guard'], 'apps'> }): HostTool[] => {
    const tool = (name: string, description: string, properties: Fields, required: string[], run: (input: Fields, signal: AbortSignal) => Promise<string>): HostTool => ({
      name, description, group: 'hq', inputSchema: { type: 'object', properties, required, additionalProperties: false },
      async run(input, { signal }): Promise<ToolResult> {
        try {
          signal.throwIfAborted()
          return { text: await run(record(input), signal) }
        } catch (error) {
          if (signal.aborted) return { text: 'Stopped.', error: true }
          return { text: error instanceof Refusal || error instanceof HostError ? error.message : 'HQ couldn’t save or read this tile. Try again.', error: true }
        }
      },
    })
    const asText = (input: Fields, name: string, most: number) => {
      const value = input[name]
      if (typeof value !== 'string' || !value.trim()) throw new Refusal(`“${name}” is missing. It must be text.`)
      if (value.length > most) throw new Refusal(`“${name}” is too long. The most is ${most.toLocaleString('en-US')} characters.`)
      return value
    }
    const which = (input: Fields) => (input.tile === undefined || input.tile === null || input.tile === '' ? undefined : asText(input, 'tile', 200))
    return [
      tool('save_tile', 'Make a tile for the person’s Tiles page, or replace one you made. It needs no permission. Returns the line to end your reply with.', {
        name: { type: 'string', description: 'A short name for the tile’s file, such as “weekly revenue”.' },
        content: { type: 'string', description: 'One whole, self-contained HTML page with a <title>, or tile JSON such as {"title":"Open tasks","kind":"metric","value":"4"}.' },
        tile: { type: 'string', description: 'To replace a tile: its hq-tile: address. Leave it out for a new one.' },
      }, ['name', 'content'], (input, signal) => {
        const name = asText(input, 'name', 120), content = asText(input, 'content', limits.content), tile = which(input)
        const work = this.saving.then(() => this.write(bot, name, content, tile, signal, { web: !!web?.() || !!guard?.apps?.(), apps: !!guard?.apps?.() }))
        this.saving = work.catch(() => {})
        return work.then((value) => `Saved. End your reply with this line alone:\nMEDIA:${value}`)
      }),
      tool('read_tile', 'Read one of your tiles as it is now, to change it with save_tile. Without “tile” it lists your tiles.', {
        tile: { type: 'string', description: 'The tile’s hq-tile: address.' },
      }, [], async (input) => {
        const tile = which(input)
        if (tile === undefined) {
          const rows = this.deps.store.db.prepare('SELECT * FROM tile_files WHERE bot=? ORDER BY created DESC LIMIT 200').all(bot) as Row[]
          return rows.length ? 'Your tiles, newest first:\n' + rows.map(this.value).join('\n') : 'You have no tiles yet.'
        }
        const known = this.known(tile, bot)
        const { path } = this.place(known)
        if (known.origin) carry?.(JSON.parse(known.origin))
        const { data, size } = await this.deps.files.bytes(path, 0, limits.content * 4)
        if (data.length < size) throw new Refusal('This tile is too large to read here. Make a new one instead.')
        return data.toString('utf8')
      }),
    ]
  }
}
