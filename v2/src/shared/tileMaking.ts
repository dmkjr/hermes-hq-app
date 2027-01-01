import { handedPath } from './folderPath'
import { hqTile, splitTiles } from './hqTile'
import { changeHQTile, duplicateHQTile, hqTileAction } from './hqTileMaking'
import { requestLine } from './tileRequests'
import type { TileSize } from './tiles'
import type { Message } from './types'

// The words the iPhone app sends. Keep both the same: the Bot's skill and the hand-over line depend on them.
export const tileFrequencies = [
  { title: 'Every 15 Minutes', short: 'every 15 min', cron: '*/15 * * * *' },
  { title: 'Every 30 Minutes', short: 'every 30 min', cron: '*/30 * * * *' },
  { title: 'Every Hour', short: 'hourly', cron: '0 * * * *' },
  { title: 'Every 3 Hours', short: 'every 3 hours', cron: '0 */3 * * *' },
  { title: 'Every 6 Hours', short: 'every 6 hours', cron: '0 */6 * * *' },
  { title: 'Once a Day', short: 'daily', cron: '0 8 * * *' },
] as const
/** 'auto', 'once' or a frequency's cron. */
export type TileSchedule = string
export const tileSchedules: [TileSchedule, string][] = [
  ['auto', 'Automatic'],
  ...tileFrequencies.map(({ cron, title }): [string, string] => [cron, title]),
  ['once', 'One-Time (Static)'],
]
export function scheduleWords(choice: TileSchedule) {
  if (choice === 'once') return 'Make it a one-time static tile (do not create a scheduled job).'
  const every = tileFrequencies.find((f) => f.cron === choice)
  return every
    ? `Keep it up to date with a scheduled job running ${every.short} (cron: ${every.cron}), and tell me how often.`
    : 'Keep it up to date with a scheduled job on a sensible schedule, and tell me how often.'
}

const shapes: Record<TileSize, string> = {
  small: 'Small (1×1 square)',
  medium: 'Medium (2×1 wide)',
  tall: 'Tall (1×2 vertical)',
  banner: 'Banner (full-width × 1 strip)',
  large: 'Large (2×2 big square)',
  extraLarge: 'Extra Large (full-width × 3)',
}
export const sizeWords = (size?: TileSize) => (size ? ` Design it to look great especially at ${shapes[size]}.` : '')

export function newTilePrompt(what: string, size?: TileSize, schedule: TileSchedule = 'auto') {
  return `Make me a live tile for my Hermes HQ Dashboard showing: ${what}

Use the hermes-hq-push:dashboard-tile skill (open it with skill_view first) and follow it: make the tile the way it says, with the real numbers in, run its check_tile.py until it passes, and look at the pictures it makes.${sizeWords(size)} ${scheduleWords(schedule)}

If that skill isn't there: one self-contained .html file that fills its window exactly at any size from about 160×160 to 800×600 (100vw/100vh, text in em from a size that grows with the window, charts in SVG with a viewBox, no scrolling, nothing loaded from the network), with a light and a dark look.

When it's ready, end your reply with the page alone on its own line: MEDIA:/absolute/path/to/the/tile.html (the app pins it to my Dashboard by itself, so don't tell me how to pin it)`
}
export function changeTilePrompt(path: string, what: string) {
  if (hqTile(path)) return changeHQTile(path, what)
  return `Change my Hermes HQ Dashboard tile ${path}: ${what}

Use the hermes-hq-push:dashboard-tile skill (open it with skill_view first). Change that same tile in place, the way the skill says: keep its path, its name (unless I asked for a new one), the job that keeps it fresh (its <meta name="hq-tile-job">) and everything I didn't ask to change. If a scheduled job or a refresh script rewrites this tile, change it too so the next update keeps the change. Run check_tile.py until it passes and look at the pictures it makes.

If you need something from me first (which data, a sign-in), ask me and leave out the MEDIA line. When it's done, say in a line or two what you changed, then end your reply with the page alone on its own line: MEDIA:${path}`
}
export function duplicateTilePrompt(path: string, name: string, what: string, size?: TileSize) {
  if (hqTile(path)) return duplicateHQTile(path, name, what, sizeWords(size))
  return `Make me a new live tile for my Hermes HQ Dashboard based on my existing tile “${name}” (${path}), but changed to show: ${what}

Use the hermes-hq-push:dashboard-tile skill (open it with skill_view first). Read ${path} for its visual style and structure, then write the new tile to a NEW .html file (do not overwrite ${path}).${sizeWords(size)} Keep it up to date with its own scheduled job on a sensible schedule, and tell me how often. Run check_tile.py until it passes and look at the pictures it makes.

When it's ready, end your reply with the new page alone on its own line: MEDIA:/absolute/path/to/the/new-tile.html (the app pins it to my Dashboard by itself, so don't tell me how to pin it)`
}

/** A tile's own button, as its Bot gets it: the page's words, and which file shows the outcome. */
export function tileActionPrompt(path: string, name: string, prompt: string) {
  if (hqTile(path)) return hqTileAction(path, name, prompt)
  return `${prompt}

(Asked from my Hermes HQ tile “${name}”, ${path}. Do it, then give that tile its new data in place so it shows the result (the way the hermes-hq-push:dashboard-tile skill says); keep its look, its name and its job. Reply in a line or two.)`
}
/** After a roll back: the page is already right, so only its job may need to follow. */
export function rolledBackPrompt(path: string, name: string, version: number) {
  return `I rolled my Hermes HQ tile “${name}” (${path}) back to its version ${version}. The file is already restored and looks the way I want: don't change its look, layout, <title> or <meta> tags.

If a scheduled job or a refresh script rewrites this tile, make sure its next run keeps this version's look and fills in the data this version shows (change the script or the job's prompt if it would bring the newer look back). Then refresh the tile's data once so it's current. Reply in a line or two.`
}

/** The newest page a reply named: a MEDIA line first, else any absolute .html path. `handed` takes the MEDIA line only. */
export function pagePath(text: string, handed = false) {
  const last = (pattern: RegExp) => [...text.matchAll(pattern)].at(-1)?.[1]
  return (
    splitTiles(text).values.at(-1) ??
    last(/MEDIA:\s*`?((?:~?\/|[a-z]:[\\/])[^\s`"'<>]+?\.html?)`?(?=\s|$)/gi) ??
    (handed ? undefined : last(/(?:^|[\s`("'])((?:~?\/|[a-z]:[\\/])[^\s`"'<>()]+?\.html?)(?=[\s`)"'.,:;]|$)/gi))
  )
}

/** What the Bot's turn for this ask came to so far. While it may still be working, a path it only mentions is not
 *  the finished page: `handed` waits for the hand-over line. */
export function tileTurn(rows: Message[], id: string, handed = false) {
  const start = rows.findIndex((m) => m.role === 'user' && requestLine(m.text, id))
  let path: string | undefined,
    problem: string | undefined,
    replied = false,
    stopped = false
  if (start >= 0)
    for (const m of rows.slice(start + 1)) {
      if (m.role === 'user') break
      if (m.stopped) stopped = true
      if (m.role === 'error') {
        problem = m.text || m.result || ''
        continue
      }
      if (m.role !== 'assistant' || m.author || m.pending || m.protectedTurn) continue
      replied = true
      // A page sent as a file has already left the words.
      const file = m.files?.findLast(
        (f) => f.path && !f.roomFile && !f.missing && (hqTile(f.path) || (handedPath(f.path) && /\.html?$/i.test(f.path))),
      )?.path
      path = file ?? pagePath(m.text, handed) ?? path
    }
  return { found: start >= 0, path, problem, replied, stopped }
}

/** A problem's first line, ending in a full stop, as the sentence after it goes on. */
export function firstLine(problem: string) {
  const line =
    problem
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) ?? ''
  const short = line.length > 160 ? line.slice(0, 159) + '…' : line
  return !short || /[.!?…]$/.test(short) ? short : short + '.'
}

export const quickChanges = [
  ['Bar Chart', 'Make it a bar chart'],
  ['Vs Last Month', 'Compare with last month'],
  ['Trend', 'Show the trend over time'],
  ['Bigger Numbers', 'Bigger numbers, fewer words'],
  ['More Detail', 'Show more detail'],
  ['New Colors', 'Change the colors'],
  ['Fix What’s Wrong', 'Fix anything that looks wrong'],
  ['Update More Often', 'Update it more often'],
] as const

const at = (text: string, change: string) => text.toLowerCase().indexOf(change.toLowerCase())
export const hasChange = (text: string, change: string) => at(text, change) >= 0
/** Adds a quick change after what is typed, or takes it out with the comma that joined it. */
export function toggleChange(change: string, text: string) {
  const index = at(text, change)
  if (index < 0) {
    const words = text.trim()
    if (!words) return change
    const first = change.split(/\s/)[0]
    const sentence = /[.!?]$/.test(words)
    const start =
      sentence || (first.length > 1 && first === first.toUpperCase())
        ? change
        : change[0].toLowerCase() + change.slice(1)
    return words + (/[.,;:!?]$/.test(words) ? ' ' : ', ') + start
  }
  let before = text.slice(0, index),
    after = text.slice(index + change.length)
  if (/[,;]\s*$/.test(before)) before = before.replace(/[,;]\s*$/, '')
  else after = after.replace(/^\s*[,;]\s*/, '')
  const left = (before + after).trim().replace(/^(?:[,;]\s*)+/, '')
  return left && left[0].toUpperCase() + left.slice(1)
}
