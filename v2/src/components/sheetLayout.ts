import type { KeyboardEvent } from 'react'
import type { Sheet, SheetMerge } from '../shared/workbook'
import { moveCell, type Grid } from './tableGrid'

export function columnLetters(index: number) {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + (n - 1) % 26) + name
  return name
}

const isAmount = (text: string) => /^[-+(]*[$€£¥]?\s?[-+]?\d[\d,]*(\.\d+)?\s?%?\)?$/.test(text) && !/^0\d/.test(text)

// Sample once per sheet. Filtering and sorting should not shift the columns.
// A leading blank column or a column of IDs can precede the useful label.
export function sheetColumns(data: Grid) {
  const sample = data.rows.slice(0, 200)
  const columns = data.header.map((name, column) => {
    let filled = 0, numeric = 0, length = name.length
    sample.forEach((row, index) => {
      const value = row[column]
      if (!value) return
      filled++
      if (data.numbers ? data.numbers[index]?.[column] !== undefined : isAmount(value)) numeric++
      length = Math.max(length, value.length)
    })
    const amount = numeric * 2 > filled
    const width = Math.min(16, Math.max(length ? 6.5 : 4, 2.5 + length * 0.62))
    // Keep very long headings out of the accessible name of each data cell.
    const heading = name.length > 80 ? name.slice(0, 80) + '…' : name
    return { letters: columnLetters(column), heading, amount, width, filled }
  })
  const first = columns.findIndex((c) => c.filled)
  const label = columns.findIndex((c, i) => i <= first + 1 && c.filled && !c.amount)
  return { columns, label: label < 0 ? first : label, width: columns.reduce((n, c) => n + c.width, 0) }
}

// A vertical span only describes adjacent, original rows. Fall back to the
// individual cells when sorting, filtering or paging would break that span.
export function sheetSpans(sheet: Sheet | undefined, limit: number, reordered: boolean) {
  const spans: SheetMerge[][] = []
  if (!sheet) return spans
  for (const merge of sheet.merges) {
    const { row, column, height, width } = merge
    if (height > 1 && (reordered || row + height > sheet.first + limit)) continue
    for (let r = row; r < row + height; r++)
      for (let c = column; c < column + width; c++) (spans[r] ??= [])[c] = merge
  }
  return spans
}

// Native cellIndex counts DOM nodes, not spreadsheet columns. Horizontal
// moves already skip covered cells. Vertical moves need the source column.
export function moveInSheet(event: KeyboardEvent<HTMLTableElement>, spans: SheetMerge[][]) {
  if (!spans.length || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return moveCell(event)
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const cell = (event.target as Element).closest<HTMLTableCellElement>('[data-col]')
  if (!cell) return
  event.preventDefault()
  const table = event.currentTarget
  const row = cell.closest('tr')!
  const next = row.rowIndex + (event.key === 'ArrowDown' ? cell.rowSpan : -1)
  const number = Number(table.rows[next]?.dataset.row)
  const column = Number(cell.dataset.col)
  const span = spans[number]?.[column]
  const target = span ? next - (number - span.row) : next
  table.rows[target]?.querySelector<HTMLButtonElement>('[data-col="' + (span?.column ?? column) + '"] button')?.focus()
}
