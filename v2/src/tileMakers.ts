import { errorWords } from './shared/errorWords'
import { create } from 'zustand'
import { isHQ } from './shared/availability'
import { errorText, keyFor } from './shared/identity'
import { hqTile } from './shared/hqTile'
import { uiText } from './shared/localization'
import { emptyThread } from './shared/messages'
import {
  changeTilePrompt,
  firstLine,
  rolledBackPrompt,
  tileActionPrompt,
  tileTurn,
} from './shared/tileMaking'
import { tileRequestRows, type TileWorkItem } from './shared/tileRequests'
import { suggestedSchedule } from './shared/tileModels'
import { tileJobs } from './tileSchedules'
import {
  tileName,
  tileOwner,
  tilePage,
  tileSource,
  type Tile,
  type TileBoard,
  type TileChange,
} from './shared/tiles'
import type { Message, Receipt } from './shared/types'
import { finishFavorite, rememberFavorite } from './favoriteTiles'
import { keepAfter, keepMade, makerFinished } from './tileVersions'
import { get, interrupt, pref, send, set, toast, useHQ } from './store'
import { startVisibleInterval } from './useVisibleInterval'
import {
  dropTile,
  forgetTile,
  pendingTiles,
  subscribeTiles,
  trackTile,
  type Request,
  type TileMaker,
} from './tileWork'

export type TileOutcome = { title: string; text: string; retry?: boolean }
/** Tiles whose Bot stopped without handing the page over, and pins changed a moment ago. */
export const useTileMakers = create<{
  outcomes: Record<string, TileOutcome>
  changed: Record<string, boolean>
  trouble: Record<string, string>
  drawn: number
}>(() => ({ outcomes: {}, changed: {}, trouble: {}, drawn: 0 }))

const fill = (text: string, ...values: string[]) =>
  values.reduce((s, value) => s.replace('%@', () => value), uiText(text))
const botName = (profile: string) => get().bots.find((b) => b.id === profile)?.name || profile
const gateway = () => get().host?.gatewayId || ''

type Ask = Pick<TileWorkItem, 'profile' | 'kind' | 'page' | 'size' | 'sourceKey'> & {
  maker: Omit<TileMaker, 'gateway'>
  prompt: string
  favoritePage?: string
}
/** Asks the Bot in a new chat of its own. The chat on screen, its draft and its files stay as they are. */
export async function makeTile({ prompt, maker, favoritePage, ...ask }: Ask) {
  const { status, host, bots } = get()
  if (host?.readOnly) throw Error(isHQ(host) ? uiText('HQ is read-only on this Mac. Allow changes in Gateways first.') : 'This gateway is read-only.')
  if (status !== 'online') throw Error(uiText('Reconnect before sending.'))
  if (!bots.some((b) => b.id === ask.profile && !b.members)) throw Error('Choose an available Bot.')
  const id = crypto.randomUUID()
  const key = keyFor(ask.profile, 'draft-tile-' + id)
  set((s) => ({ threads: { ...s.threads, [key]: emptyThread(ask.profile) } }))
  trackTile({ ...ask, id, at: Date.now(), maker: { ...maker, gateway: gateway() } })
  if (favoritePage) rememberFavorite(id, favoritePage)
  // `page` keeps the failure in the sheet that asked, without a second notice.
  const pass: { id: string; page?: undefined; receipt?: Receipt; error?: string } = {
    id: crypto.randomUUID(),
    page: undefined,
  }
  await send(prompt + '\n\nTile request ' + id, false, undefined, key, false, pass)
  if (pass.receipt) return
  const unknown = get().threads[key]?.rows.some((m) => m.delivery === 'unknown')
  dropTile(id)
  set((s) => {
    const threads = { ...s.threads }
    delete threads[key]
    return { threads }
  })
  throw Error(
    unknown
      ? uiText('Delivery isn’t confirmed. Check this Bot’s recent chats before asking again.')
      : pass.error || uiText('Reconnect before sending.'),
  )
}

export const makerThread = (req: Request, threads = get().threads) =>
  req.sid
    ? Object.keys(threads).find((key) => threads[key].profile === req.profile && threads[key].sid === req.sid)
    : undefined

export async function stopTile(req: Request) {
  const key = makerThread(req)
  if (!key || !get().threads[key]?.running) return
  await interrupt(key)
  await forgetTile(req)
}
export function dismissTile(req: Request) {
  useTileMakers.setState((s) => {
    const outcomes = { ...s.outcomes }
    delete outcomes[req.id]
    return { outcomes }
  })
  return forgetTile(req)
}

/** Changes a tile in place, in a new chat. */
export function changeTile(pin: Tile, board: Pick<TileBoard, 'previewKeys' | 'pages'>, what: string) {
  const name = tileName(pin)
  return makeTile({
    profile: pin.profile,
    kind: 'change',
    page: tilePage(board.pages, pin),
    size: pin.size ?? 'small',
    sourceKey: board.previewKeys[pin.id],
    maker: { pin: pin.id, name, path: pin.value, what },
    prompt: changeTilePrompt(pin.value, what),
  })
}
type Known = Pick<TileBoard, 'previewKeys' | 'pages'>
const act = (pin: Tile, board: Known, what: string, prompt: string) =>
  makeTile({
    profile: pin.profile,
    kind: 'change',
    page: tilePage(board.pages, pin),
    size: pin.size ?? 'small',
    sourceKey: board.previewKeys[pin.id],
    maker: { pin: pin.id, name: tileName(pin), path: pin.value, what, acting: true },
    prompt,
  })
/** A tile's own button. Its Bot answers by updating the page. */
export const actTile = (pin: Tile, board: Known, words: string) =>
  act(pin, board, words, tileActionPrompt(pin.value, tileName(pin), words))
/** Asks the tile's Bot to make its update job keep the version that was just put back. */
export const keepVersion = (pin: Tile, board: Known, version: number) =>
  act(
    pin,
    board,
    uiText('its updates follow Version %d').replace('%d', String(version)),
    rolledBackPrompt(pin.value, tileName(pin), version),
  )
/** After a roll back, from Tiles or the file viewer. A job can still draw the newer design, so the tile's Bot is asked
 * to keep the one just put back. A tile nothing updates is left alone. */
export async function followVersion(id: string, version: number) {
  try {
    const board = await window.hq.call('tiles', { action: 'list' })
    const pin = board.pins.find((p) => p.id === id)
    if (!pin || get().host?.readOnly || !tileOwner(get().bots, pin.profile, board)) return
    if (
      pendingTiles().some(
        (req) => req.kind === 'change' && req.maker?.pin === id && !useTileMakers.getState().outcomes[req.id],
      )
    )
      return
    if (!pin.jobId && !suggestedSchedule(pin.value, await tileJobs(pin.profile))) return
    await keepVersion(pin, board, version)
    toast(fill('%@ is checking that its updates keep this version.', botName(pin.profile)))
  } catch (error) {
    toast(
      uiText('The version is back, but its update job couldn’t be checked.') +
        ' ' +
        errorWords(errorText(error)),
    )
  }
}
export async function retryTile(req: Request, board: TileBoard) {
  const pin = board.pins.find((p) => p.id === req.maker?.pin)
  if (!pin) throw Error(uiText('This tile is no longer on your Tiles page.'))
  await changeTile(pin, board, req.maker!.what!)
  await dismissTile(req)
}

/** Reads the board again when another device changed it between the read and the write. */
async function changeBoard(build: (board: TileBoard) => TileChange | undefined) {
  for (let tries = 0; ; tries++) {
    const board = await window.hq.call('tiles', { action: 'list' })
    const change = build(board)
    if (!change) return { board, saved: false }
    try {
      return {
        board: await window.hq.call('tiles', { ...change, at: board.at, expectedRevision: board.revision }),
        saved: true,
      }
    } catch (error) {
      if (tries >= 2 || !/changed|conflict|refresh/i.test(errorText(error))) throw error
    }
  }
}
function drawAgain() {
  set((s) => ({ artifactRevision: (s.artifactRevision ?? 0) + 1 }))
  useTileMakers.setState((s) => ({ drawn: s.drawn + 1 }))
}

async function finish(req: Request, turn: ReturnType<typeof tileTurn>, rows: Message[]) {
  const maker = req.maker!,
    bot = botName(req.profile)
  const say = (outcome: TileOutcome) =>
    useTileMakers.setState((s) => ({ outcomes: { ...s.outcomes, [req.id]: outcome } }))
  const problem = turn.problem === undefined ? undefined : firstLine(turn.problem)
  const sessionTitle =
    get().threads[makerThread(req) ?? '']?.title || (req.kind === 'change' ? 'Tile change' : 'Tile request')
  if (req.kind === 'change') {
    // Drawn again whatever the reply said: the Bot may have changed the file before it stopped.
    const pin = maker.pin!,
      name = maker.name || uiText('Tile')
    // The version is read from the tile's own chat, so it is kept before the tile moves to this one.
    await keepAfter(req, rows)
    const { board } = await changeBoard((board) => {
      const tile = board.pins.find((p) => p.id === pin)
      // A tile's own button keeps the chat the tile came from, so an opened tile stays current.
      if (tile && !maker.acting && tile.sessionId !== req.sid)
        return {
          action: 'chat',
          id: pin,
          expectedSource: tileSource(tile),
          sessionId: req.sid!,
          sessionTitle,
        }
    })
    makerFinished(req.id)
    drawAgain()
    document.dispatchEvent(new CustomEvent('hq-tile-refresh', { detail: pin }))
    if (maker.acting) {
      if (problem !== undefined)
        return say({
          title: fill('Couldn’t Update %@', name),
          text: fill('%@ stopped with a problem: %@ Open the chat to see what happened.', bot, problem),
        })
      toast(fill('%@ Updated', name))
      return forgetTile(req)
    }
    if (problem !== undefined)
      return say({
        title: fill('Couldn’t Change %@', name),
        retry: true,
        text: fill(
          '%@ stopped with a problem: %@ Open the chat to see what happened, or ask again.',
          bot,
          problem,
        ),
      })
    if (!turn.path)
      return say({
        title: fill('%@ Needs You', bot),
        text: fill(
          '%@ didn’t say the change is done. It may have a question for you. Open the chat to see what it said.',
          bot,
        ),
      })
    if (board.pins.some((p) => p.id === pin)) {
      useTileMakers.setState((s) => ({ changed: { ...s.changed, [pin]: true } }))
      setTimeout(() => useTileMakers.setState((s) => ({ changed: { ...s.changed, [pin]: false } })), 4000)
    }
    toast(fill('%@ Changed', name))
    return forgetTile(req)
  }
  // A copy written over the tile it came from is not a new tile.
  const path = turn.path === maker.path ? undefined : turn.path
  if (!path)
    return say(
      problem !== undefined
        ? {
            title: uiText('Couldn’t Make the Tile'),
            text: fill('%@ stopped with a problem: %@ Open the chat to see what happened.', bot, problem),
          }
        : {
            title: fill('%@ Needs You', bot),
            text: fill('%@ didn’t hand over a tile yet. Open the chat to see what it said.', bot),
          },
    )
  try {
    const { board, saved } = await changeBoard((board) =>
      board.pins.some((p) => p.profile === req.profile && p.value === path)
        ? undefined
        : {
            action: 'pin',
            profile: req.profile,
            value: path,
            link: false,
            title: '',
            size: req.size,
            sessionId: req.sid,
            sessionTitle,
            page: board.pages.some((p) => p.id === req.page) ? req.page : 'main',
          },
    )
    const tile = board.pins.find((p) => p.profile === req.profile && p.value === path)!
    const { tilePreviews, hiddenArtifacts } = get().prefs
    // Asking for a tile that pins itself is the go-ahead to show this one page.
    if (saved)
      pref({
        tilePreviews: [...new Set([...tilePreviews, board.previewKeys[tile.id]])],
        hiddenArtifacts: hiddenArtifacts.filter((k) => k !== JSON.stringify([tile.profile, tile.value])),
      })
    drawAgain()
    void keepMade(req, [path], rows)
    // Asked from Favorites: a page there gets the tile too, and says so.
    await finishFavorite(req.id, req.profile, [path]).then(
      () => toast(uiText('Your New Tile Is Pinned')),
      () => toast(uiText('Add the finished tile to Favorites from its menu in Tiles.')),
    )
    await forgetTile(req)
  } catch (error) {
    say({
      title: uiText('Couldn’t Pin the Tile'),
      text: firstLine(errorText(error)) + ' ' + uiText('Your new page is in the chat.'),
    })
  }
}

const settling = new Set<string>()
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const working = (req: Request) => {
  const thread = get().threads[makerThread(req) ?? '']
  return !!thread && !thread.cachedAt && (thread.running || !!thread.submitting)
}
const open = (id: string) => pendingTiles().find((item) => item.id === id)
const saved = (req: Request) =>
  tileRequestRows(req.id, (cursor) =>
    window.hq.call('history', { profile: req.profile, sid: req.sid!, cursor }),
  )

/** The turn ended. Its last words can arrive a moment later, so wait for them before saying there is no page. */
async function settle(id: string, live: boolean) {
  if (settling.has(id)) return
  settling.add(id)
  try {
    for (const delay of live ? [0, 1000, 2000, 3000, 6000] : [0]) {
      if (delay) await wait(delay)
      const req = open(id)
      if (!req?.sid || working(req) || useTileMakers.getState().outcomes[id]) return
      const held = get().threads[makerThread(req) ?? '']
      const last = live ? delay === 6000 : Date.now() - req.at > 1_800_000
      // A chat HQ isn't following, such as after a restart, may still be running.
      const handed = !live && !last
      let rows: Message[] = held && !held.cachedAt ? held.rows : []
      // A tile's own button is done once its Bot has answered. It hands over no page.
      const acted = (turn: ReturnType<typeof tileTurn>) => !!req.maker?.acting && turn.replied && !handed
      let turn = tileTurn(rows, id, handed)
      if (!turn.path && turn.problem === undefined && !acted(turn)) {
        const past: Message[] = await saved(req).catch(() => [])
        const read = tileTurn(past, id, handed)
        if (read.found) {
          turn = read
          rows = past
        }
      }
      if (turn.path || turn.problem !== undefined || acted(turn) || last) {
        if (!open(id) || working(req)) return
        return await finish(req, turn, rows)
      }
    }
  } catch (error) {
    // Tiles could not be read or written. The row says so and the next check tries again.
    useTileMakers.setState((s) => ({ trouble: { ...s.trouble, [id]: errorText(error) } }))
  } finally {
    settling.delete(id)
  }
}

let stopTimer: (() => void) | undefined
function pollMakers() {
  if (get().status !== 'online' || get().host?.readOnly) return
  for (const req of pendingTiles())
    if (req.maker && req.sid && !working(req) && (req.maker.gateway || '') === gateway()) {
      const held = get().threads[makerThread(req) ?? '']
      void settle(req.id, !!held && !held.cachedAt && tileTurn(held.rows, req.id).found)
    }
}
function watch() {
  const makers = pendingTiles().some((req) => req.maker && !useTileMakers.getState().outcomes[req.id])
  if (!makers) {
    stopTimer?.()
    stopTimer = undefined
    return
  }
  stopTimer ??= startVisibleInterval(pollMakers, 12_000, { runOnVisible: true })
}
/** Another window, a phone or a Bot changed the board or the page of one of its tiles. */
let telling: number | undefined
const retold = new Set<string>()
async function changedElsewhere() {
  telling = undefined
  const tiles = [...retold]
  retold.clear()
  drawAgain()
  if (!tiles.length) return
  // An opened tile is not part of the board on screen.
  const board = await window.hq.call('tiles', { action: 'list' }).catch(() => undefined)
  for (const pin of board?.pins ?? [])
    if (tiles.includes(hqTile(pin.value)?.id ?? '')) document.dispatchEvent(new CustomEvent('hq-tile-refresh', { detail: pin.id }))
}
if (typeof window !== 'undefined') {
  window.addEventListener('hq.tiles.changed', (event) => {
    const { tile } = (event as CustomEvent<{ tile?: string }>).detail
    if (tile) retold.add(tile)
    telling ??= window.setTimeout(() => void changedElsewhere(), 250)
  })
  subscribeTiles(watch)
  watch()
  useHQ.subscribe((s, old) => {
    if (s.threads === old.threads) return
    for (const req of pendingTiles()) {
      if (!req.maker || !req.sid) continue
      const key = makerThread(req, s.threads)
      const now = key && s.threads[key],
        before = key ? old.threads[key] : undefined
      if (now && before?.running && !now.running && !now.submitting && !now.cachedAt)
        void settle(req.id, true)
    }
  })
}
