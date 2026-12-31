// `SKILL.md`: a few lines of YAML between two `---`, then the instructions. HQ reads two of its keys, and when it saves one
// of them every other byte stays as it was. Only the forms people use for one text are read. The rest is a plain problem.

export type SkillText = {
  /** False when the file has no part between two `---` at its top. */
  front: boolean
  name?: string
  description?: string
  /** Without the empty lines around it. */
  instructions: string
  /** Set when the top part can't be read. HQ then leaves the file alone. */
  broken?: true
}
type Entry = { key: string; from: number; to: number; lines: string[] }
type Parts = SkillText & { entries: Entry[]; top: number; body: number; eol: string }

const lineEnd = /\r?\n$/
const outer = (text: string) => text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()

/** Joins lines as YAML does: a line break is a space, and an empty line is a line break. */
function fold(lines: string[]) {
  let text = ''
  let gaps = 0
  for (const line of lines) {
    if (!line) gaps++
    else {
      text += !text ? line : gaps ? '\n'.repeat(gaps) + line : ' ' + line
      gaps = 0
    }
  }
  return text
}
const escapes: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
  N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
}
/** Only an empty rest or a comment may follow a quoted text. */
const nothing = (rest: string) => /^\s*(?:#.*)?$/s.test(rest)
function doubled(lines: string[]) {
  // A backslash at the end of a line joins it to the next one. Each line is looked at once, however many there are.
  const parts: string[] = []
  let gaps = 0
  for (const [index, line] of lines.entries()) {
    if (index && !line) {
      gaps++
      continue
    }
    const last = parts.at(-1) ?? ''
    let slashes = 0
    while (!gaps && last[last.length - 1 - slashes] === '\\') slashes++
    const joined = slashes % 2 === 1
    if (joined) parts[parts.length - 1] = last.slice(0, -1)
    if (index && !joined) parts.push(gaps ? '\n'.repeat(gaps) : ' ')
    parts.push(line)
    gaps = 0
  }
  const raw = parts.join('')
  const [, inner, rest] = /^"((?:[^"\\]|\\[^])*)"([^]*)$/.exec(raw) ?? []
  if (inner === undefined || !nothing(rest)) return
  let bad = false
  const text = inner.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([^]))/g, (_, x, u, long, one) => {
    const code = x ?? u ?? long
    if (code !== undefined) {
      const point = parseInt(code, 16)
      if (point <= 0x10ffff) return String.fromCodePoint(point)
    } else if (Object.hasOwn(escapes, one)) return escapes[one]
    bad = true
    return ''
  })
  return bad ? undefined : text
}
/** `|` keeps the lines, `>` folds them. */
function block(head: string, lines: string[]) {
  const [, style, marks] = /^([|>])([+-]?[1-9]?[+-]?)[ \t]*(?:[ \t]#.*)?$/.exec(head) ?? []
  if (!style) return
  const given = /[1-9]/.exec(marks)?.[0]
  const indent = given ? +given : /^ */.exec(lines.find((line) => line.trim()) ?? '')![0].length
  if (!indent && lines.some((line) => line.trim())) return
  const rows = lines.map((line) => (line.trim() ? line : ''))
  if (rows.some((line) => line && !line.startsWith(' '.repeat(indent)))) return
  const text = rows.map((line) => line.slice(indent))
  if (style === '|') return text.join('\n')
  let out = ''
  let gaps = 0
  let last = ''
  for (const line of text) {
    if (!line) {
      gaps++
      continue
    }
    // Lines set further in are kept as they are, with their line breaks.
    const kept = /^\s/.test(line) || /^\s/.test(last)
    out += !out ? line : '\n'.repeat(gaps + (kept ? 1 : 0)) + (gaps || kept ? '' : ' ') + line
    gaps = 0
    last = line
  }
  return out
}
/** One text, or undefined when it is something else or not finished. */
function scalar({ key, lines }: Entry): string | undefined {
  const first = lines[0].slice(lines[0].indexOf(':', key.length) + 1).trim()
  const rest = lines.slice(1)
  const flat = [first, ...rest.map((line) => line.trim())]
  if (first[0] === '|' || first[0] === '>') return block(first, rest)
  if (first[0] === '"') return doubled(flat)
  if (first[0] === "'") {
    const [, inner, after] = /^'((?:[^']|'')*)'([^]*)$/.exec(fold(flat)) ?? []
    return inner === undefined || !nothing(after) ? undefined : inner.replaceAll("''", "'")
  }
  const words = flat.map((line) => (line.startsWith('#') ? '' : line.replace(/\s#.*$/, '').trimEnd()))
  const at = words.find(Boolean) ?? ''
  if (/^[&*!%@`[\]{},]/.test(at) || /^[-?](?:\s|$)/.test(at)) return
  // On lines of its own, `one: two` is a list of settings. Beside the key, people write it without quotes and mean text.
  if (!words[0] && /^[^\s:]+:(?:\s|$)/.test(at)) return
  const text = fold(words)
  return /^(?:~|null)$/i.test(text) ? '' : text
}

function split(text: string): Parts {
  const eol = /\r\n/.test(text.slice(0, 4000)) ? '\r\n' : '\n'
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const start = text.startsWith('\ufeff') ? 1 : 0
  const none: Parts = { front: false, instructions: outer(text.slice(start)), entries: [], top: start, body: start, eol }
  if (!/^\ufeff?---[ \t]*\r?\n?$/.test(lines[0] ?? '')) return none
  const end = lines.findIndex((line, index) => index > 0 && /^---[ \t]*\r?\n?$/.test(line))
  if (end < 0) return { ...none, front: true, broken: true }
  const entries: Entry[] = []
  let at = lines[0]!.length
  const top = at
  let broken = false
  for (const whole of lines.slice(1, end)) {
    const line = whole.replace(lineEnd, '')
    const key = /^(?:([A-Za-z_](?:[\w.-]| +(?=[\w.-]))*)|"([\w.-]+)"|'([\w.-]+)')[ \t]*:(?=[ \t]|$)/.exec(line)
    const open = entries.at(-1)
    if (key) entries.push({ key: key[1] ?? key[2] ?? key[3], from: at, to: at + whole.length, lines: [line] })
    else if (open && line.trim() && /^(?:[ \t]|-(?:\s|$))/.test(line)) {
      // Empty lines count only when more of the same value follows them.
      open.lines.push(...text.slice(open.to, at).split('\n').slice(1).map(() => ''), line)
      open.to = at + whole.length
    } else if (line.trim() && !line.startsWith('#')) broken = true
    at += whole.length
  }
  const body = at + lines[end].length
  const one = (key: string) => {
    const [entry, again] = entries.filter((each) => each.key === key)
    const value = entry && scalar(entry)
    if (again || (entry && value === undefined)) broken = true
    return value?.trim() || undefined
  }
  const name = one('name'), description = one('description')
  return {
    front: true, ...(name ? { name } : {}), ...(description ? { description } : {}), instructions: outer(text.slice(body)),
    ...(broken ? { broken: true } : {}), entries, top, body, eol,
  }
}
export function readSkillText(text: string): SkillText {
  const { front, name, description, instructions, broken } = split(text)
  return { front, name, description, instructions, broken }
}
// JSON is YAML too. YAML leaves out a few characters that JSON lets through.
const quoted = (text: string) =>
  JSON.stringify(text).replace(/[\x7f-\x9f\u2028\u2029\ufeff]/g, (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))

/** The file with these changes and everything else as it was. Undefined when its top part can't be read. */
export function writeSkillText(text: string, change: { name: string; description?: string; instructions?: string }): string | undefined {
  const parts = split(text)
  if (parts.broken) return
  const { eol, entries } = parts
  const lines = {
    name: change.name === parts.name ? undefined : 'name: ' + change.name + eol,
    description: change.description === undefined || change.description === parts.description ? undefined : 'description: ' + quoted(change.description) + eol,
  }
  let head = text.slice(0, parts.body)
  if (!parts.front) head += '---' + eol + (lines.name ?? '') + (lines.description ?? '') + '---' + eol + eol
  else {
    const place = entries.find((entry) => entry.key === 'name')
    const edits = (['name', 'description'] as const).flatMap((key) => {
      const line = lines[key]
      const entry = entries.find((one) => one.key === key)
      // A new description goes under the name.
      const at = key === 'description' && place ? place.to : parts.top
      return line ? [{ from: entry?.from ?? at, to: entry?.to ?? at, line, last: key === 'description' ? 1 : 0 }] : []
    })
    for (const { from, to, line } of edits.sort((a, b) => b.from - a.from || b.last - a.last)) head = head.slice(0, from) + line + head.slice(to)
  }
  if (change.instructions === undefined || change.instructions === parts.instructions) return head + text.slice(parts.body)
  if (!head.endsWith('\n')) head += eol
  const gap = parts.front ? (/^(?:[ \t]*\r?\n)+/.exec(text.slice(parts.body))?.[0] ?? eol) : ''
  return head + gap + outer(change.instructions).replace(/\r\n?|\n/g, eol) + eol
}
