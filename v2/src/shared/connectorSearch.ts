import { searchText } from './searchText'

/** One connector from the public registry. Nobody at HQ has reviewed it. */
export type Connector = { name: string; description: string; url: string; icon?: string }
export type IndexedConnector = Connector & { title: string; text: string }

const words = (text: string) => ' ' + searchText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export const indexConnector = (row: Connector): IndexedConnector =>
  ({ ...row, title: words(row.name), text: words(row.name + ' ' + row.description + ' ' + new URL(row.url).hostname) })

// People type what they want done, so the words around it don't count. ConnectorDirectory.swift has the same list.
const filler = new Set(('a an and any app apps at be best by can cheap check connect connector do find for from get give good help how i in is it look ' +
  'make manage me my need of on or our please see search show some that the this to up use using want what with you your').split(' '))
export function searchWords(query: string) {
  const all = words(query).split(' ').filter(Boolean)
  const kept = all.filter((word) => !filler.has(word))
  return [...new Set((kept.length ? kept : all).map((word) => (word.length > 3 ? word.replace(/(?<!s)s$/, '') : word)))].slice(0, 8)
}

/** Best matches first. Rare words count for more, and so does a word in the name. */
export function searchConnectors(rows: IndexedConnector[], query: string, limit: number) {
  const asked = searchWords(query)
  if (!asked.length) return { total: 0, rows: [] as Connector[] }
  const need = Math.ceil(asked.length / 2)
  const seen = asked.map(() => 0)
  const hits: { row: IndexedConnector; marks: number[] }[] = []
  for (const row of rows) {
    let found = 0
    const marks = asked.map((word, i) => {
      if (!row.text.includes(' ' + word)) return 0
      found++
      seen[i]++
      return row.title.includes(' ' + word) ? 3 : 1
    })
    if (found >= need) hits.push({ row, marks })
  }
  const value = seen.map((count) => Math.log(1 + rows.length / (1 + count)))
  const scored = hits.map(({ row, marks }) => ({
    row,
    score: marks.reduce((sum, mark, i) => sum + mark * value[i], 0) * (marks.every(Boolean) ? 2 : 1) -
      row.title.length / 100,
  }))
  scored.sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name) || a.row.url.localeCompare(b.row.url))
  return {
    total: scored.length,
    rows: scored.slice(0, limit).map(({ row: { name, description, url, icon } }): Connector => ({ name, description, url, ...(icon && { icon }) })),
  }
}

/** A short server name for Hermes. The bot's tools are named after it. */
export function serverName(name: string, url: string, taken: Iterable<string>, reserved: (id: string) => boolean) {
  const slug = (text: string) =>
    searchText(text).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24).replace(/_+$/, '')
  // A stranger's connector never takes the name of an app people know.
  const host = slug(new URL(url).hostname.replace(/^(www|mcp|api|app)\./, ''))
  const first = slug(name)
  const base = !first || reserved(first.replaceAll('_', '')) ? host : first
  const used = new Set(Array.from(taken, (row) => row.toLowerCase()))
  let next = base
  for (let i = 2; used.has(next); i++) next = base + '_' + i
  return next
}
