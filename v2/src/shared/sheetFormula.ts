// Works out a formula whose file holds no result. Bots write workbooks with
// tools that store "SUM(B5:B9)" and nothing else until Excel opens the file.
// It covers the arithmetic and functions common in such files. Anything else
// is undefined, and the cell shows its formula instead. The iPhone and iPad
// app reads the same formulas in SheetFormula.swift.
export type Value = number | string | boolean | undefined
export type Area = { sheet?: string; top: number; bottom: number; left: number; right: number }
export type Cells = {
  // Rows and columns from 0. No sheet name is the formula's own sheet.
  cell(sheet: string | undefined, row: number, column: number): Value
  // How far a sheet goes, so A:A stops at the last row with something in it.
  extent(sheet: string | undefined): { rows: number; columns: number }
}
type Operand = { value: Value } | { area: Area }

class Unsupported extends Error {}
// An Excel error such as #DIV/0!, carried up to the nearest IFERROR.
export class SheetError extends Error {}

export function formulaValue(source: string, cells: Cells): Value {
  const run = new Reader(source, cells)
  const made = run.comparison()
  run.space()
  if (run.at !== source.length) throw new Unsupported()
  return run.single(made)
}

const words = (value: Value) =>
  value === undefined ? '' : typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE')
    : typeof value === 'number' ? String(Number(value.toPrecision(12))) : value
function amount(value: Value) {
  if (typeof value === 'string') {
    const n = value.trim() ? Number(value) : NaN
    if (Number.isNaN(n)) throw new SheetError('#VALUE!')
    return n
  }
  return Number(value ?? 0)
}
function truth(value: Value) {
  if (typeof value !== 'string') return !!value
  if (/^true$/i.test(value)) return true
  if (/^false$/i.test(value)) return false
  throw new SheetError('#VALUE!')
}
const rank = (value: Value) => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2)
function compare(a: Value, b: Value, sign: string) {
  const left = a ?? (typeof b === 'string' ? '' : 0)
  const right = b ?? (typeof left === 'string' ? '' : 0)
  let order = rank(left) - rank(right)
  if (!order) {
    const x = typeof left === 'string' ? left.toLowerCase() : Number(left)
    const y = typeof right === 'string' ? right.toLowerCase() : Number(right)
    order = x < y ? -1 : x > y ? 1 : 0
  }
  switch (sign) {
    case '=': return order === 0
    case '<>': return order !== 0
    case '>': return order > 0
    case '<': return order < 0
    case '>=': return order >= 0
    default: return order <= 0
  }
}
// ">100", "<>Open", "Reorder" or "Rye*".
function criterion(wanted: Value): (value: Value) => boolean {
  if (typeof wanted !== 'string') return (value) => value !== undefined && compare(value, wanted, '=')
  const sign = /^(>=|<=|<>|>|<|=)/.exec(wanted)?.[1] ?? ''
  const rest = wanted.slice(sign.length)
  const target = rest.trim() && Number.isFinite(Number(rest)) ? Number(rest) : rest
  if (typeof target === 'string' && /[*?]/.test(rest)) {
    const pattern = rest.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replaceAll('?', '.')
    const found = RegExp('^' + pattern + '$', 'is')
    return (value) => found.test(words(value)) === (sign !== '<>')
  }
  return (value) => {
    if (value === undefined) return sign === '<>' ? rest !== '' : (!sign || sign === '=') && !rest
    // A number never matches words, except as "not equal".
    if (typeof value !== typeof target) return sign === '<>'
    return compare(value, target, sign || '=')
  }
}

// "$AB$12", or "AB" for a whole column.
function place(source: string) {
  const match = /^\$?([A-Z]{1,3})(?:\$?([1-9]\d{0,6}))?$/i.exec(source)
  if (!match) return
  let column = 0
  for (const ch of match[1].toUpperCase()) column = column * 26 + ch.charCodeAt(0) - 64
  if (column > 16384) return
  return { column: column - 1, row: match[2] ? Number(match[2]) - 1 : undefined }
}

class Reader {
  at = 0
  depth = 0
  constructor(private text: string, private cells: Cells) {}

  space() { while (/\s/.test(this.text[this.at] ?? '')) this.at++ }
  take(sign: string) {
    this.space()
    if (!this.text.startsWith(sign, this.at)) return false
    this.at += sign.length
    return true
  }
  match(pattern: RegExp) {
    pattern.lastIndex = this.at
    const found = pattern.exec(this.text)?.[0] ?? ''
    this.at += found.length
    return found
  }
  single(operand: Operand): Value {
    if ('value' in operand) return operand.value
    const { sheet, top, bottom, left, right } = operand.area
    if (top !== bottom || left !== right) throw new Unsupported()
    return this.cells.cell(sheet, top, left)
  }
  clipped(area: Area) {
    const size = this.cells.extent(area.sheet)
    return { ...area, bottom: Math.min(area.bottom, size.rows - 1), right: Math.min(area.right, size.columns - 1) }
  }
  list(operand: Operand): Value[] {
    if ('value' in operand) return [operand.value]
    const area = this.clipped(operand.area), made: Value[] = []
    for (let row = area.top; row <= area.bottom; row++)
      for (let column = area.left; column <= area.right; column++) made.push(this.cells.cell(area.sheet, row, column))
    return made
  }

  comparison(): Operand {
    if (++this.depth > 60) throw new Unsupported()
    let left = this.joined()
    for (;;) {
      const sign = ['<>', '>=', '<=', '=', '>', '<'].find((s) => this.take(s))
      if (!sign) break
      const right = this.joined()
      left = { value: compare(this.single(left), this.single(right), sign) }
    }
    this.depth--
    return left
  }
  private joined(): Operand {
    let left = this.sum()
    while (this.take('&')) left = { value: words(this.single(left)) + words(this.single(this.sum())) }
    return left
  }
  private number(operand: Operand) { return amount(this.single(operand)) }
  private sum(): Operand {
    let left = this.product()
    for (;;) {
      if (this.take('+')) left = { value: this.number(left) + this.number(this.product()) }
      else if (this.take('-')) left = { value: this.number(left) - this.number(this.product()) }
      else return left
    }
  }
  private product(): Operand {
    let left = this.power()
    for (;;) {
      if (this.take('*')) left = { value: this.number(left) * this.number(this.power()) }
      else if (this.take('/')) {
        const over = this.number(left), under = this.number(this.power())
        if (!under) throw new SheetError('#DIV/0!')
        left = { value: over / under }
      } else return left
    }
  }
  private power(): Operand {
    let left = this.signed()
    while (this.take('^')) left = { value: this.number(left) ** this.number(this.signed()) }
    return left
  }
  private signed(): Operand {
    if (this.take('-')) return { value: -this.number(this.signed()) }
    if (this.take('+')) return this.signed()
    let made = this.atom()
    while (this.take('%')) made = { value: this.number(made) / 100 }
    return made
  }
  private quoted(mark: string) {
    let made = ''
    for (this.at++; this.at < this.text.length; this.at++) {
      if (this.text[this.at] === mark && this.text[++this.at] !== mark) return made
      made += this.text[this.at]
    }
    throw new Unsupported()
  }
  private atom(): Operand {
    if (this.take('(')) {
      const made = this.comparison()
      if (!this.take(')')) throw new Unsupported()
      return made
    }
    const first = this.text[this.at]
    if (first === '"') return { value: this.quoted('"') }
    if (first === '#') throw new SheetError(this.match(/#[^,) ]*/y))
    const digits = this.match(/(?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?/iy)
    if (digits) return { value: Number(digits) }
    let sheet: string | undefined
    if (first === "'") {
      sheet = this.quoted("'")
      if (!this.take('!')) throw new Unsupported()
    }
    let word = this.match(/[\p{L}\d$_.]+/uy)
    if (sheet === undefined && word && this.text[this.at] === '!') {
      sheet = word
      this.at++
      word = this.match(/[A-Z\d$]+/iy)
    }
    if (!word) throw new Unsupported()
    if (sheet === undefined && this.text[this.at] === '(') { this.at++; return this.call(word.toUpperCase()) }
    if (/^(true|false)$/i.test(word)) return { value: /^true$/i.test(word) }
    const start = place(word)
    let end = start
    if (this.text[this.at] === ':') { this.at++; end = place(this.match(/[A-Z\d$]+/iy)) }
    else if (start?.row === undefined) throw new Unsupported() // A name the workbook defines.
    if (!start || !end) throw new Unsupported()
    const top = start.row ?? 0, bottom = end.row ?? 1_048_575
    return { area: { sheet, top: Math.min(top, bottom), bottom: Math.max(top, bottom),
      left: Math.min(start.column, end.column), right: Math.max(start.column, end.column) } }
  }

  // IF and IFERROR must not fail on the branch they don't take.
  private call(name: string): Operand {
    const given: (Operand | SheetError)[] = []
    if (!this.take(')')) for (;;) {
      this.space()
      const start = this.at, depth = this.depth
      if (/[,)]/.test(this.text[this.at] ?? '')) given.push({ value: undefined })
      else try { given.push(this.comparison()) } catch (error) {
        if (!(error instanceof SheetError)) throw error
        given.push(error)
        this.at = start
        this.depth = depth
        this.skip()
      }
      if (this.take(')')) break
      if (!this.take(',') && !this.take(';')) throw new Unsupported()
    }
    const made = this.run(name.replace(/^_XLFN\./, ''), given)
    if ('value' in made && typeof made.value === 'number' && !Number.isFinite(made.value)) throw new SheetError('#NUM!')
    return made
  }
  private skip() {
    for (let open = 0; this.at < this.text.length; this.at++) {
      const c = this.text[this.at]
      if (c === '"' || c === "'") { this.quoted(c); this.at--; continue }
      if (c === '(') open++
      if (c === ')' && !open--) return
      if (c === ',' && !open) return
    }
    throw new Unsupported()
  }

  private run(name: string, given: (Operand | SheetError)[]): Operand {
    const operand = (i: number) => {
      const made = given[i]
      if (!made) throw new Unsupported()
      if (made instanceof SheetError) throw made
      return made
    }
    const value = (i: number) => this.single(operand(i))
    const number = (i: number, other?: number) => (i >= given.length && other !== undefined ? other : amount(value(i)))
    const list = (i: number) => this.list(operand(i))
    const area = (i: number) => {
      const made = operand(i)
      if (!('area' in made)) throw new Unsupported()
      return made.area
    }
    // Words in a range are passed over, as Excel does.
    const numbers = () => given.flatMap((_, i) =>
      'area' in operand(i) ? list(i).filter((v) => typeof v === 'number') : value(i) === undefined ? [] : [number(i)])
    const total = (values: Value[], average = false) => {
      const all = values.filter((v) => typeof v === 'number'), sum = all.reduce((a, b) => a + b, 0)
      if (average && !all.length) throw new SheetError('#DIV/0!')
      return { value: average ? sum / all.length : sum }
    }
    // Where every pair of a range and a criterion holds.
    const matching = (from: number) => {
      let keep: boolean[] | undefined
      for (let i = from; i + 1 < given.length; i += 2) {
        const found = list(i).map(criterion(value(i + 1)))
        if (keep && keep.length !== found.length) throw new SheetError('#VALUE!')
        keep = keep ? keep.map((k, n) => k && found[n]) : found
      }
      if (!keep) throw new Unsupported()
      return keep
    }
    const rounded = (rule: (n: number) => number) => {
      const scale = 10 ** number(1, 0), near = Math.abs(number(0)) * scale
      // Excel rounds 2.675 up: judge it by the digits people see.
      const seen = Number(near.toPrecision(14))
      return { value: (Math.sign(number(0)) * rule(seen)) / scale }
    }

    switch (name) {
      case 'SUM': return total(numbers())
      case 'AVERAGE': return total(numbers(), true)
      case 'MIN': case 'MAX': {
        const all = numbers()
        return { value: all.length ? all.reduce((a, b) => (name === 'MIN' ? Math.min(a, b) : Math.max(a, b))) : 0 }
      }
      case 'MEDIAN': {
        const all = numbers().sort((a, b) => a - b), half = all.length >> 1
        if (!all.length) throw new SheetError('#NUM!')
        return { value: all.length % 2 ? all[half] : (all[half - 1] + all[half]) / 2 }
      }
      case 'PRODUCT': return { value: numbers().reduce((a, b) => a * b, 1) }
      case 'COUNT': return { value: given.flatMap((_, i) => list(i)).filter((v) => typeof v === 'number').length }
      case 'COUNTA': return { value: given.flatMap((_, i) => list(i)).filter((v) => v !== undefined).length }
      case 'COUNTIF': case 'COUNTIFS': return { value: matching(0).filter(Boolean).length }
      case 'SUMIF': case 'AVERAGEIF': {
        const from = list(given.length > 2 ? 2 : 0), test = criterion(value(1))
        return total(list(0).map((v, i) => (test(v) ? from[i] : undefined)), name === 'AVERAGEIF')
      }
      case 'SUMIFS': case 'AVERAGEIFS': {
        const from = list(0)
        return total(matching(1).map((keep, i) => (keep ? from[i] : undefined)), name === 'AVERAGEIFS')
      }
      case 'SUMPRODUCT': {
        const all = given.map((_, i) => list(i))
        if (all.some((l) => l.length !== all[0].length)) throw new SheetError('#VALUE!')
        return { value: (all[0] ?? []).reduce<number>((sum, _, n) =>
          sum + all.reduce((made, l) => made * (typeof l[n] === 'number' ? l[n] : 0), 1), 0) }
      }
      case 'IF': return { value: truth(value(0)) ? value(1) : given.length > 2 ? value(2) : false }
      case 'IFS':
        for (let i = 0; i + 1 < given.length; i += 2) if (truth(value(i))) return { value: value(i + 1) }
        throw new SheetError('#N/A')
      case 'IFERROR': case 'IFNA':
        try { return { value: value(0) } } catch (error) {
          if (!(error instanceof SheetError)) throw error
          return { value: value(1) }
        }
      case 'AND': case 'OR': {
        const all = given.flatMap((_, i) => list(i)).filter((v) => v !== undefined).map(truth)
        return { value: name === 'AND' ? all.every(Boolean) : all.some(Boolean) }
      }
      case 'NOT': return { value: !truth(value(0)) }
      case 'ISBLANK': return { value: value(0) === undefined }
      case 'ABS': return { value: Math.abs(number(0)) }
      case 'SQRT': return { value: Math.sqrt(number(0)) }
      case 'POWER': return { value: number(0) ** number(1) }
      case 'INT': return { value: Math.floor(number(0)) }
      case 'MOD': {
        const over = number(0), under = number(1)
        if (!under) throw new SheetError('#DIV/0!')
        return { value: over - under * Math.floor(over / under) }
      }
      case 'ROUND': return rounded(Math.round)
      case 'ROUNDUP': return rounded(Math.ceil)
      case 'ROUNDDOWN': return rounded(Math.floor)
      case 'TODAY': case 'NOW': {
        const now = new Date(), serial = (now.getTime() - now.getTimezoneOffset() * 60000) / 86400000 + 25569
        return { value: name === 'TODAY' ? Math.floor(serial) : serial }
      }
      case 'CONCATENATE': case 'CONCAT': return { value: given.flatMap((_, i) => list(i)).map(words).join('') }
      case 'LEN': return { value: words(value(0)).length }
      case 'UPPER': return { value: words(value(0)).toUpperCase() }
      case 'LOWER': return { value: words(value(0)).toLowerCase() }
      case 'TRIM': return { value: words(value(0)).trim().replace(/ +/g, ' ') }
      case 'LEFT': return { value: words(value(0)).slice(0, Math.max(0, number(1, 1))) }
      case 'RIGHT': {
        const text = words(value(0))
        return { value: text.slice(Math.max(0, text.length - Math.max(0, number(1, 1)))) }
      }
      case 'VLOOKUP': {
        const table = area(1), wanted = value(0), column = table.left + number(2) - 1
        if (column < table.left || column > table.right) throw new SheetError('#REF!')
        return { value: this.cells.cell(table.sheet, table.top + this.find(
          this.list({ area: { ...table, right: table.left } }), wanted, given.length > 3 ? truth(value(3)) : true), column) }
      }
      case 'XLOOKUP': {
        const keys = list(1), answers = list(2)
        if (given.length > 4 || keys.length !== answers.length) throw new Unsupported()
        try { return { value: answers[this.find(keys, value(0), false)] } } catch (error) {
          if (given.length < 4 || !(error instanceof SheetError)) throw error
          return { value: value(3) }
        }
      }
      case 'MATCH': {
        const kind = number(2, 1)
        if (kind < 0) throw new Unsupported()
        return { value: this.find(list(1), value(0), kind !== 0) + 1 }
      }
      case 'INDEX': {
        const table = area(0), wide = table.right - table.left + 1, tall = table.bottom - table.top + 1
        let row = number(1), column = number(2, 0)
        if (given.length < 3 && tall === 1) [row, column] = [1, row]
        if (!column && wide === 1) column = 1
        if (row < 1 || column < 1 || row > tall || column > wide) throw new Unsupported()
        return { value: this.cells.cell(table.sheet, table.top + row - 1, table.left + column - 1) }
      }
      default: throw new Unsupported()
    }
  }
  private find(keys: Value[], wanted: Value, near: boolean) {
    let found = -1
    for (const [i, key] of keys.entries()) {
      if (key === undefined) continue
      if (compare(key, wanted, near ? '<=' : '=')) { found = i; if (!near) break } else if (near) break
    }
    if (found < 0) throw new SheetError('#N/A')
    return found
  }
}
