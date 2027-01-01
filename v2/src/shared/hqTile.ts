// A tile of one of HQ's own Bots, as the synced board and a Bot's reply name it. Only the computer that runs the Bot
// knows which file it is, so a phone never learns a place on it.

const name = '[A-Za-z0-9][A-Za-z0-9._-]{0,99}\\.(?:html|tile\\.json)'
const value = `hq-tile:(t-[0-9a-f]{32})/(${name})`
const whole = new RegExp(`^${value}$`)
/** The line a Bot ends its reply with. */
export const hqTileLine = new RegExp(`MEDIA:\\s*\`?(hq-tile:t-[0-9a-f]{32}/${name})\`?(?=\\s|$)`, 'g')

export function hqTile(text: unknown): { id: string; name: string } | undefined {
  const match = typeof text === 'string' ? whole.exec(text) : null
  return match ? { id: match[1], name: match[2] } : undefined
}
export const hqTileValue = (id: string, file: string) => `hq-tile:${id}/${file}`
/** A file that can become a tile of these Bots. */
export const hqTileFile = (path: string) => /\.(?:html?|tile\.json)$/i.test(path)

const alone = new RegExp(`^\\s*(?:\`\\s*)?MEDIA:\\s*\`?(${value})\`?\\s*$`)
const mark = /^\s*(```+|~~~+)/
/** Takes the lines that hand a tile over out of a reply. In a code block they are only an example. */
export function splitTiles(text: string): { text: string; values: string[] } {
  if (!text.includes('hq-tile:')) return { text, values: [] }
  const values = new Set<string>()
  let fence = ''
  const lines = text.split('\n').filter((line) => {
    const code = mark.exec(line)?.[1]
    if (code) fence = !fence ? code : code[0] === fence[0] && code.length >= fence.length ? '' : fence
    const found = !fence && alone.exec(line)?.[1]
    if (found) values.add(found)
    return !found
  })
  return values.size ? { text: lines.join('\n').trim(), values: [...values] } : { text, values: [] }
}
