import { uiText } from '../shared/localization'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { orderedRows, type Grid, type Sort } from './tableGrid'
import { moveInSheet, sheetColumns, sheetSpans } from './sheetLayout'
import { Copy, Minus, Plus } from 'lucide-react'
import { parseTable, tableText } from '../shared/delimited'
import { readSheets, type Sheet, type SheetMerge } from '../shared/workbook'
import { lookColors, type Look } from '../shared/sheetLook'
import { searchText } from '../shared/searchText'
import { codeLanguage, colorable } from '../shared/codeFiles'
import { Button, copy, Feedback, highlightMatch, useResource } from './ui'

type TableActions = { ask?: ReactNode }

export function WorkbookPreview({ data, ask }: { data: string } & TableActions) {
  const sheets = useResource(() => readSheets(data), [data])
  if (!sheets.value)
    return (
      <>
        <Feedback
          loading={sheets.loading}
          error={
            sheets.error &&
            uiText('No workbook preview. The file may be too large, damaged or encrypted. Save a copy to open it in your spreadsheet app.')
          }
        />
        {sheets.error && ask}
      </>
    )
  return <FileTable sheets={sheets.value} ask={ask} />
}

export function TablePreview({ name, text, ask }: { name: string; text: string } & TableActions) {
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
        {ask}
      </>
    )
  return <FileTable table={data} text={text} ask={ask} />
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
  zoom: number
  scale: (zoom: number) => void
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

type Selection = { index: number; column: number }
type Layout = ReturnType<typeof sheetColumns>

// Moving the outline only needs to redraw the previous and current rows.
const SheetRow = memo(function SheetRow({
  data, sheet, index, number, query, layout, spans, current, select,
}: Pick<GridProps, 'data' | 'sheet' | 'query'> & {
  index: number
  number: number
  layout: Layout
  spans?: SheetMerge[]
  current?: number
  select: (cell: Selection) => void
}) {
  const row = data.rows[index]
  return (
    <tr data-row={number}>
      <th scope="row" data-current={current !== undefined || undefined}>{number}</th>
      {row.map((cell, column) => {
        const span = spans?.[column]
        if (span && (span.row !== number || span.column !== column)) return null
        const { letters, amount, heading } = layout.columns[column]
        const numeric = sheet ? sheet.numbers[index]?.[column] !== undefined : amount
        const selected = column === current
        return (
          <td
            key={column}
            data-col={column}
            data-label={(column === layout.label && (!span || span.width === 1)) || undefined}
            data-current={selected || undefined}
            style={shown(sheet?.looks[index]?.[column], numeric)}
            colSpan={span?.width}
            rowSpan={span?.height}
            onClick={(event) => event.currentTarget.querySelector('button')?.focus({ preventScroll: true })}
          >
            <button
              className="copy-cell"
              tabIndex={-1}
              aria-current={selected || undefined}
              aria-label={[letters + number, heading, cell || uiText('Empty')].filter(Boolean).join(' · ')}
              aria-keyshortcuts="Enter Meta+C Control+C"
              onFocus={() => select({ index, column })}
              onKeyDown={(event) => {
                const shortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c'
                if (event.key !== 'Enter' && !(shortcut && window.getSelection()?.isCollapsed)) return
                event.preventDefault()
                event.stopPropagation()
                void copy(cell)
              }}
            >
              {highlightMatch(cell || ' ', query)}
            </button>
          </td>
        )
      })}
      <td data-col={row.length} className="sheet-copy">
        <Button
          plain
          size={15}
          label={uiText('Copy row %@').replace('%@', String(number))}
          tabIndex={-1}
          icon={Copy}
          onClick={() => void copy(tableText([row]))}
        />
      </td>
    </tr>
  )
})

function TableGrid({ data, sheet, rows, zoom, scale, limit, query, sort, order }: GridProps) {
  const scroll = useRef<HTMLDivElement>(null)
  const layout = useMemo(() => sheetColumns(data), [data])
  const { columns, label, width } = layout
  const [selection, select] = useState<Selection | undefined>(() => {
    // Start beside the row label, without jumping across the sheet to a distant amount.
    const index = rows[0]
    if (index === undefined) return
    const row = data.rows[index]
    const amount = columns.findIndex((column, i) =>
      i > label && i < 3 && row[i] && (column.amount || sheet?.numbers[index]?.[i] !== undefined))
    const column = amount < 0 ? row.findIndex(Boolean) : amount
    return column >= 0 ? { index, column } : undefined
  })
  const reordered = !!(query || sort)
  const spans = useMemo(() => sheetSpans(sheet, limit, reordered), [sheet, limit, reordered])
  // The first CSV/TSV record contains the headings. A workbook may also
  // have title lines and gaps before them.
  const firstRow = sheet?.first ?? 2
  const visible = rows.slice(0, limit)
  // A previously separate cell may be covered again when a filter clears.
  const span = selection && spans[selection.index + firstRow]?.[selection.column]
  const selected = span ? { index: span.row - firstRow, column: span.column } : selection
  const current = selected && visible.includes(selected.index) ? selected : undefined
  const address = current ? columns[current.column].letters + (current.index + firstRow) : ''
  const value = current ? data.rows[current.index][current.column] : ''
  const formula = current && sheet?.formulas[current.index + firstRow - 1]?.[current.column]
  const detail = formula ? (formula.startsWith('=') ? formula : '=' + formula) : value

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [rows])
  useLayoutEffect(() => {
    const grid = scroll.current!
    const table = grid.querySelector('table')!
    const update = () => {
      const gutter = table.rows[0].cells[0].getBoundingClientRect().width
      const names = label < 0 ? 0 : table.rows[0].cells[label + 1].getBoundingClientRect().width
      const frozen =
        grid.scrollWidth > grid.clientWidth + 1 && names > 0 && gutter + names <= grid.clientWidth * 0.5
      grid.dataset.frozen = String(frozen)
      grid.style.setProperty('--sheet-left', gutter + 'px')
      grid.style.scrollPaddingLeft = (gutter + (frozen ? names : 0)) + 'px'
      grid.style.scrollPaddingTop = table.tHead!.getBoundingClientRect().height + 'px'
      // Tab enters the grid and stops at independently scrollable cells.
      const buttons = table.querySelectorAll<HTMLButtonElement>('th button, .copy-cell')
      buttons.forEach((button, i) => {
        const tabIndex = i === 0 || button.scrollHeight > button.clientHeight ? 0 : -1
        if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex
      })
    }
    const observer = new ResizeObserver(update)
    observer.observe(grid)
    observer.observe(table)
    update()
    return () => observer.disconnect()
  }, [rows, limit, zoom, label])
  useLayoutEffect(() => {
    const grid = scroll.current!
    if (!query) return
    // Reveal the match inside its scrollable cell, clear of the frozen
    // headers and label, while keeping the search field focused.
    const matches = Array.from(grid.querySelectorAll('mark'), (mark) => {
      const cell = mark.parentElement!
      return { cell, offset: mark.offsetTop - cell.clientHeight / 2 }
    })
    for (const { cell, offset } of matches) cell.scrollTop = Math.max(0, offset)
    const first = matches[0]?.cell
    if (first) first.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return () => {
      for (const { cell } of matches) cell.scrollTop = 0
    }
  }, [rows, query, limit, zoom])
  useLayoutEffect(() => {
    scroll.current?.querySelector('td[data-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [zoom])

  function toggle(column: number) {
    if (sort?.column !== column) order({ column, ascending: true })
    else if (sort.ascending) order({ column, ascending: false })
    else order()
  }

  return (
    <>
      <div className="sheet-formula">
        <output aria-label={uiText('Cell value or formula')}>
          <span className="sheet-address">{address || '–'}</span>
          <i aria-hidden="true">fx</i>
          <span key={address} className="sheet-value" title={detail} tabIndex={current ? 0 : -1}>
            {current ? detail : uiText('Select a cell')}
          </span>
        </output>
        <Button plain size={15} label={uiText('Copy cell')} icon={Copy} disabled={!current} onClick={() => void copy(value)} />
        <div className="sheet-zoom">
          <Button plain size={15} label={uiText('Zoom out')} icon={Minus} disabled={zoom <= 70} onClick={() => scale(zoom - 10)} />
          <button type="button" aria-label={zoom + '% · ' + uiText('Reset zoom')}
            title={uiText('Reset zoom')} onClick={() => scale(100)}>
            {zoom}%
          </button>
          <Button plain size={15} label={uiText('Zoom in')} icon={Plus} disabled={zoom >= 200} onClick={() => scale(zoom + 10)} />
        </div>
      </div>
      <div className="table-scroll" role="region" aria-label={uiText('File rows')} ref={scroll}>
        <table
          style={{ '--sheet-width': width, '--sheet-scale': zoom / 100 } as CSSProperties}
          onKeyDown={(event) => moveInSheet(event, spans)}
          aria-description={uiText("Use arrow keys to move, Page Up and Page Down to read long cells, and Return to copy a cell.")}
        >
          <colgroup>
            <col className="sheet-gutter" />
            {columns.map((column, i) => (
              <col key={i} style={{ width: 'calc(var(--sheet-unit) * ' + column.width + ')' }} />
            ))}
            <col className="sheet-action" />
          </colgroup>
          <thead>
            <tr className="sheet-letters">
              <th scope="col" aria-label={uiText('Original row number')}>#</th>
              {columns.map(({ letters }, i) => (
                <th key={letters} scope="col" data-label={i === label || undefined} data-current={current?.column === i || undefined}>
                  {letters}
                </th>
              ))}
              <th scope="col" aria-label={uiText('Copy row')} />
            </tr>
            <tr>
              <th scope="row">{firstRow - 1}</th>
              {data.header.map((col, i) => {
                const active = sort?.column === i
                return (
                  <th
                    key={i}
                    data-col={i}
                    data-label={i === label || undefined}
                    data-current={current?.column === i || undefined}
                    scope="col"
                    style={shown({ ...sheet?.headLooks[i], align: undefined }, columns[i].amount)}
                    aria-sort={!active ? 'none' : sort.ascending ? 'ascending' : 'descending'}
                  >
                    <button tabIndex={i === 0 ? 0 : -1} title={uiText('Sort column')} onClick={() => toggle(i)}>
                      {col || uiText('Column') + ' ' + columns[i].letters}
                      {active ? (sort.ascending ? ' ↑' : ' ↓') : ''}
                    </button>
                  </th>
                )
              })}
              <th scope="col" className="sheet-copy">{uiText('Copy')}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((index) => (
              <SheetRow
                key={index}
                index={index}
                number={index + firstRow}
                data={data}
                sheet={sheet}
                layout={layout}
                query={query}
                spans={spans[index + firstRow]}
                current={current?.index === index ? current.column : undefined}
                select={select}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function FileTable(props: TableActions & ({ table: Grid; text: string } | { sheets: Sheet[] })) {
  const [at, select] = useState(0)
  const [filter, search] = useState('')
  const [raw, setRaw] = useState(false)
  const [sort, order] = useState<Sort>()
  const [limit, show] = useState(100)
  const [zoom, scale] = useState(100)
  const sheet = 'sheets' in props ? props.sheets[at] : undefined
  const data = 'table' in props ? props.table : props.sheets[at]
  const query = searchText(filter.trim())
  const rows = useMemo(() => orderedRows(data, query, sort), [data, query, sort])
  const original = () => tableText([data.header, ...data.rows])
  const filtered = (separator: ',' | '\t') =>
    tableText([data.header, ...rows.map((i) => data.rows[i])], separator)
  const source = raw ? ('text' in props ? props.text : original()) : ''
  const empty = !data.header.length

  const filled = uiText(data.rows.length === 1 ? '%1$@ of %2$@ row' : '%1$@ of %2$@ rows')
    .replace('%1$@', String(rows.length)).replace('%2$@', String(data.rows.length))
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
          zoom={zoom}
          scale={scale}
          limit={limit}
          query={query}
          sort={sort}
          order={order}
        />
      )}
      {sheet && (sheet.wide || sheet.rows.length < sheet.total) && (
        <p className="hint sheet-limit">
          {uiText(sheet.wide
            ? 'Showing %1$@ of %2$@ rows and the first 80 columns. Copy includes the preview only.'
            : 'Showing %1$@ of %2$@ rows. Copy includes the preview only.')
            .replace('%1$@', String(sheet.rows.length)).replace('%2$@', String(sheet.total))}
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
        {props.ask}
      </div>
    </div>
  )
}
