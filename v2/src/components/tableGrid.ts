import type { KeyboardEvent } from 'react'
import { noReplyValue, replyMagnitude } from '../shared/replyTable'
import { searchText } from '../shared/searchText'
import type { Sheet } from '../shared/workbook'

export type Grid = Pick<Sheet, 'header' | 'rows'> & Partial<Pick<Sheet, 'numbers'>>
// A table takes the whole window. Other files keep the usual size.
export const isTable = (name: string) => /\.(xlsx|xlsm|xltx|csv|tsv)$/i.test(name)

export type Sort = { column: number; ascending: boolean }

// Keep source row identities across successive sorts and filters. Workbook
// cells carry numeric keys, delimited files keep exact values, and a reply
// can include other words after a price or measurement.
export function orderedRows(data: Grid, query: string, sort?: Sort, reply = false) {
  const result = data.rows
    .map((_, i) => i)
    .filter((i) => !query || data.rows[i].some((value) => searchText(value).includes(query)))
  if (!sort) return result
  const { column, ascending } = sort
  const compare = new Intl.Collator(undefined, { numeric: true }).compare
  const keys = data.rows.map((row, i) => {
    const text = row[column]?.trim()
    if (!text || (reply && noReplyValue(text))) return undefined
    if (reply) return replyMagnitude(text) ?? text
    if (data.numbers) return data.numbers[i]?.[column] ?? text
    return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text))
      ? Number(text)
      : text
  })
  // Decide once per column so filtering never changes the underlying sort.
  const numeric = !reply || keys.filter(k => typeof k === 'number').length*2 >= keys.filter(k => k !== undefined).length
  return result.sort((a, b) => {
    const x = keys[a], y = keys[b]
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined)
    let order: number
    if (!numeric) order = compare(data.rows[a][column],data.rows[b][column])
    else if (typeof x === 'number' && typeof y === 'number') order = x - y
    else if (typeof x === 'string' && typeof y === 'string') order = compare(x,y)
    else {
      order = typeof x === 'number' ? -1 : 1
      if (reply) return order
    }
    return ascending ? order : -order
  })
}

export function moveCell(event: KeyboardEvent<HTMLTableElement>) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const cell = (event.target as Element).closest('td, th') as HTMLTableCellElement | null
  if (!cell) return
  const table = event.currentTarget
  const button = cell.querySelector('button')
  if (event.key === 'PageDown' || event.key === 'PageUp') {
    if (!button || button.scrollHeight <= button.clientHeight) return
    event.preventDefault()
    button.scrollTop += (event.key === 'PageDown' ? 1 : -1) * button.clientHeight
    return
  }
  let row = (cell.parentElement as HTMLTableRowElement).rowIndex
  let column = cell.cellIndex
  switch (event.key) {
    case 'ArrowLeft':
      column--
      break
    case 'ArrowRight':
      column++
      break
    case 'ArrowUp':
      row--
      break
    case 'ArrowDown':
      row++
      break
    case 'Home':
      column = 1
      break
    case 'End':
      column = Array.from(table.rows[row].cells).findLastIndex(cell => cell.querySelector('button') !== null)
      break
    default:
      return
  }
  const target = table.rows[row]?.cells[column]?.querySelector('button')
  event.preventDefault()
  target?.focus()
}
