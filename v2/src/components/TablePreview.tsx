import { uiText } from '../shared/localization'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { moveCell, orderedRows, type Grid, type Sort } from './tableGrid'
import { Copy } from 'lucide-react'
import { parseTable, tableText } from '../shared/delimited'
import { readSheets, type Sheet } from '../shared/workbook'
import { lookColors, type Look } from '../shared/sheetLook'
import { searchText } from '../shared/searchText'
import { codeLanguage, colorable } from '../shared/codeFiles'
import { Button, copy, Feedback, highlightMatch, useResource } from './ui'

export function WorkbookPreview({ data }: { data: string }) {
  const sheets = useResource(() => readSheets(data), [data])
  if (!sheets.value)
    return (
      <Feedback
        loading={sheets.loading}
        error={
          sheets.error &&
          'No workbook preview. The file may be too large, damaged or encrypted. Save a copy to open it in your spreadsheet app.'
        }
      />
    )
  return <FileTable sheets={sheets.value} />
}

export function TablePreview({ name, text }: { name: string; text: string }) {
  const data = useMemo(
    () => (/\.(csv|tsv)$/i.test(name) ? parseTable(text, /\.tsv$/i.test(name) ? '\t' : ',') : undefined),
    [name, text],
  )
  if (!data)
    return (
      <>
        <button className="secondary" onClick={() => void copy(text)}>
          {uiText("Copy text")}
        </button>
        <CodeText name={name} text={text} />
      </>
    )
  return <FileTable table={data} text={text} />
}

// The words show at once. A code file takes its colours a moment later.
function CodeText({ name, text }: { name: string; text: string }) {
  const [colors, show] = useState<{ name: string; text: string; html?: string }>()
  useEffect(() => {
    if (!codeLanguage(name) || !colorable(text)) return
    let active = true
    void import('./codeColors')
      .then(({ colored }) => { if (active) show({ name, text, html: colored(name, text) }) })
      .catch(() => {}) // Plain text is still the whole file.
    return () => { active = false }
  }, [name, text])
  const html = colors?.name === name && colors.text === text ? colors.html : undefined
  return <pre className="code-file">{html ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{text}</code>}</pre>
}

type GridProps = {
  data: Grid
  sheet?: Sheet
  rows: number[]
  firstRow: number
  limit: number
  query: string
  sort?: Sort
  order: (sort?: Sort) => void
}

// The file's own colors and weight. Amounts line up at the right.
function shown(look: Look | undefined, amount: boolean) {
  const side = look?.align ?? (amount ? 'right' : undefined)
  return {
    ...lookColors(look),
    fontWeight: look?.bold ? 600 : undefined,
    fontStyle: look?.italic ? 'italic' : undefined,
    textAlign: side,
  }
}
// Short words stay on one line. Long ones wrap.
const long = (text: string) => text.length > 32 || text.includes('\n') || undefined
const isAmount = (text: string) => /^[-+(]*[$€£¥]?\s?[-+]?\d[\d,]*(\.\d+)?\s?%?\)?$/.test(text) && !/^0\d/.test(text)

function TableGrid({ data, sheet, rows, firstRow, limit, query, sort, order }: GridProps) {
  const scroll = useRef<HTMLDivElement>(null)
  // Keep the full heading in the table, without repeating a long value in
  // the accessible name of every single data cell.
  const headings = data.header.map((name, i) => {
    if (!name) return 'column ' + (i + 1)
    return name.length > 80 ? name.slice(0, 80) + '…' : name
  })
  // A heading stands over its amounts.
  const amounts = useMemo(
    () =>
      data.header.map((_, column) => {
        let count = 0
        const filled = data.rows.slice(0, 200).filter((row, i) => {
          if (sheet ? sheet.numbers[i]?.[column] !== undefined : isAmount(row[column] ?? '')) count++
          return row[column]
        })
        return count * 2 > filled.length
      }),
    [data, sheet],
  )
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [rows])
  useLayoutEffect(() => {
    const table = scroll.current!.querySelector('table')!
    // Arrow keys reach every cell. Tab enters the grid and stops at cells
    // that need independent scrolling, even after a resize or a filter.
    const update = () => {
      // The first column stays in view, so a focused cell must clear it.
      const names = table.rows[0]?.cells[1]
      scroll.current?.style.setProperty('--names-width', (names?.offsetWidth ?? 0) + 'px')
      const buttons = table.querySelectorAll<HTMLButtonElement>('th button, .copy-cell')
      buttons.forEach((button, i) => {
        const tabIndex = i === 0 || button.scrollHeight > button.clientHeight ? 0 : -1
        if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex
      })
    }
    const observer = new ResizeObserver(update)
    observer.observe(table)
    update()
    return () => observer.disconnect()
  }, [rows, limit])
  useLayoutEffect(() => {
    const grid = scroll.current
    if (!grid || !query) return
    // Reveal matches near the end of a long cell without stealing input focus.
    const matches = Array.from(grid.querySelectorAll('mark'), (mark) => {
      const cell = mark.parentElement!
      return { cell, offset: mark.offsetTop - cell.clientHeight / 2 }
    })
    for (const { cell, offset } of matches) cell.scrollTop = Math.max(0, offset)
    const first = matches[0]?.cell
    if (first) {
      const bounds = grid.getBoundingClientRect()
      const cell = first.getBoundingClientRect()
      if (cell.left < bounds.left || cell.right > bounds.right)
        grid.scrollLeft += cell.left - bounds.left - (bounds.width - cell.width) / 2
    }
    return () => {
      for (const { cell } of matches) cell.scrollTop = 0
    }
  }, [rows, query, limit])
  function toggle(column: number) {
    if (sort?.column !== column) order({ column, ascending: true })
    else if (sort.ascending) order({ column, ascending: false })
    else order()
  }

  return (
    <div className="table-scroll" role="region" aria-label={uiText("File rows")} ref={scroll}>
      <table
        onKeyDown={moveCell}
        aria-description={uiText("Use arrow keys to move, Page Up and Page Down to read long cells, and Return to copy a cell.")}
      >
        <thead>
          <tr>
            <th scope="col" aria-label={uiText("Original row number")}>
              #
            </th>
            {data.header.map((col, i) => {
              const active = sort?.column === i
              return (
                <th
                  key={i}
                  scope="col"
                  style={shown({ ...sheet?.headLooks[i], align: undefined }, amounts[i])}
                  aria-sort={!active ? 'none' : sort.ascending ? 'ascending' : 'descending'}
                >
                  <button data-long={long(col)} tabIndex={i === 0 ? 0 : -1} title={uiText("Sort column")} onClick={() => toggle(i)}>
                    {col || 'Column ' + (i + 1)}
                    {active ? (sort.ascending ? ' ↑' : ' ↓') : ''}
                  </button>
                </th>
              )
            })}
            <th scope="col">{uiText("Copy")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((index) => {
            const row = data.rows[index]
            const looks = sheet?.looks[index]
            const number = index + firstRow
            return (
              <tr key={index}>
                <th scope="row">{number}</th>
                {row.map((cell, i) => (
                  <td key={i} style={shown(looks?.[i], sheet ? sheet.numbers[index]?.[i] !== undefined : amounts[i])}>
                    <button
                      className="copy-cell"
                      data-long={long(cell)}
                      title={uiText("Copy cell")}
                      tabIndex={-1}
                      aria-label={'Copy ' + headings[i] + ' in row ' + number + ' · ' + (cell || 'Empty')}
                      onClick={() => void copy(cell)}
                    >
                      {highlightMatch(cell || ' ', query)}
                    </button>
                  </td>
                ))}
                <td>
                  <Button
                    label={'Copy row ' + number}
                    tabIndex={-1}
                    icon={Copy}
                    onClick={() => void copy(tableText([row]))}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function FileTable(props: { table: Grid; text: string } | { sheets: Sheet[] }) {
  const [at, select] = useState(0)
  const [filter, search] = useState('')
  const [raw, setRaw] = useState(false)
  const [sort, order] = useState<Sort>()
  const [limit, show] = useState(100)
  const sheet = 'sheets' in props ? props.sheets[at] : undefined
  const data = 'table' in props ? props.table : props.sheets[at]
  const query = searchText(filter.trim())
  const rows = useMemo(() => orderedRows(data, query, sort), [data, query, sort])
  const original = () => tableText([data.header, ...data.rows])
  const filtered = (separator: ',' | '\t') =>
    tableText([data.header, ...rows.map((i) => data.rows[i])], separator)
  const source = raw ? ('text' in props ? props.text : original()) : ''
  const empty = !data.header.length

  const filled = rows.length + ' of ' + data.rows.length + (data.rows.length === 1 ? ' row' : ' rows')
  function choose(index: number) {
    select(index)
    search('')
    setRaw(false)
    order(undefined)
    show(100)
  }
  function moveTab(event: KeyboardEvent<HTMLElement>) {
    const count = 'sheets' in props ? props.sheets.length : 0
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: count - 1 }[event.key]
    if (next === undefined || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    if (next < 0 || next >= count) return
    choose(next)
    event.currentTarget.querySelectorAll('button')[next]?.focus()
  }

  return (
    <div className="file-table">
      {!empty && (
        <div className="file-tools">
          {!raw && (
            <input
              className="field"
              type="search"
              value={filter}
              aria-label={uiText("Filter rows")}
              placeholder={uiText("Filter rows")}
              onChange={(e) => {
                search(e.target.value)
                show(100)
              }}
            />
          )}
          <button className="secondary" onClick={() => setRaw(!raw)}>
            {raw ? uiText("Show table") : uiText("Show text")}
          </button>
          <button className="secondary" onClick={() => void copy(raw ? source : filtered('\t'))}>
            {raw ? uiText("Copy text") : query ? uiText("Copy filtered rows") : uiText("Copy table")}
          </button>
          {!raw && (
            <button className="secondary" onClick={() => void copy(filtered(','))}>
              {uiText("Copy CSV")}
            </button>
          )}
          {!raw && (query || sort) && (
            <button className="secondary" onClick={() => void copy(original())}>
              {uiText("Copy original order")}
            </button>
          )}
          {!raw && sort && (
            <button className="secondary" onClick={() => order(undefined)}>
              {uiText("Clear sort")}
            </button>
          )}
        </div>
      )}
      {sheet && !raw && sheet.titles.length > 0 && (
        <div className="sheet-titles">
          {sheet.titles.map((title, i) => (
            <p key={i} style={{ ...lookColors(title.look && { ink: title.look.ink }), fontStyle: title.look?.italic ? 'italic' : undefined }}
              data-bold={title.look?.bold || undefined}>
              {title.text}
            </p>
          ))}
        </div>
      )}
      {empty ? (
        <p className="hint sheet-empty" role="status">
          {uiText("This sheet is empty.")}
        </p>
      ) : raw ? (
        <pre>{source}</pre>
      ) : (
        <TableGrid
          key={at}
          data={data}
          sheet={sheet}
          rows={rows}
          firstRow={sheet?.first ?? 1}
          limit={limit}
          query={query}
          sort={sort}
          order={order}
        />
      )}
      {sheet && (sheet.wide || sheet.rows.length < sheet.total) && (
        <p className="hint">
          Showing {sheet.rows.length} of {sheet.total} rows{sheet.wide ? ' and the first 80 columns' : ''}
          . Copy includes the preview only.
        </p>
      )}
      <div className="sheet-foot">
        {'sheets' in props && props.sheets.length > 1 && (
          <div className="segment-strip" role="tablist" aria-label={uiText("Sheets")} onKeyDown={moveTab}>
            {props.sheets.map((s, i) => (
              <button
                key={i}
                role="tab"
                aria-selected={i === at}
                tabIndex={i === at ? 0 : -1}
                title={s.name}
                onClick={() => choose(i)}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
        {!empty && !raw && (
          <p className="hint" role="status">
            {query && !rows.length ? uiText("No matching rows") : filled}
          </p>
        )}
        {!empty && !raw && rows.length > limit && (
          <button className="secondary" onClick={() => show(limit + 100)}>
            {uiText("Show more rows")}
          </button>
        )}
      </div>
    </div>
  )
}
