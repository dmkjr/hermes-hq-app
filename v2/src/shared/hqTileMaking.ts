import { tileFrequencies, type TileSchedule } from './tileMaking'

// What is asked of a Bot that HQ runs. It knows what a tile is from its own instructions, and it saves one with a tool,
// so nothing here names a file or a skill. The first line and the one after it are read back by askedWords.

function scheduleWords(choice: TileSchedule) {
  if (choice === 'once') return 'Make it once. Do not add a schedule for it.'
  const every = tileFrequencies.find((f) => f.cron === choice)
  return `Keep it up to date with a schedule that ${every ? 'runs ' + every.short : 'runs as often as makes sense'}, and tell me how often.`
}
const last = 'When it’s ready, end your reply with the MEDIA line from save_tile alone on the last line. The app puts it on my Tiles page.'

export const newHQTile = (what: string, looks: string, schedule: TileSchedule = 'auto') =>
  `Make me a live tile for my Tiles page showing: ${what}

Use save_tile, with the real numbers in it.${looks} ${scheduleWords(schedule)}

${last}`

export const changeHQTile = (tile: string, what: string) =>
  `Change my tile ${tile}: ${what}

Use read_tile first, then save_tile with this same tile. Keep its name (unless I asked for a new one) and everything I didn’t ask to change. If a schedule of yours updates this tile, change it too so its next run keeps the change.

If you need something from me first, ask me and leave out the MEDIA line. When it’s done, say in a line or two what you changed, then end your reply with this line alone: MEDIA:${tile}`

export const duplicateHQTile = (tile: string, name: string, what: string, looks: string) =>
  `Make me a new tile for my Tiles page based on my tile “${name}” (${tile}), but changed to show: ${what}

Use read_tile for its style, then save_tile without “tile”, so that one stays as it is.${looks} ${scheduleWords('auto')}

${last}`

export const hqTileAction = (tile: string, name: string, prompt: string) =>
  `${prompt}

(Asked from my tile “${name}”, ${tile}. Do it, then use read_tile and save_tile to give that same tile its new data, so it shows the result. Keep its look and its name. Reply in a line or two.)`

/** The words of the person in those requests. */
export const hqMakerWords = {
  new: /^Make me a live tile for my Tiles page showing: ([\s\S]*?)\n\nUse save_tile/,
  change: /^Change my tile hq-tile:\S+: ([\s\S]*?)\n\nUse read_tile/,
  duplicate: /^Make me a new tile for my Tiles page based on my tile .+?, but changed to show: ([\s\S]*?)\n\nUse read_tile/,
}
