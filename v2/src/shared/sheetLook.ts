// The colors and weight a workbook gives its cells, made readable on a light
// and on a dark page. The iPhone and iPad app does the same in SheetGridView.
export type Look = {
  fill?: string
  ink?: string
  bold?: boolean
  italic?: boolean
  align?: 'left' | 'center' | 'right'
}
type Color = [number, number, number]
const page = { light: [255, 255, 255] as Color, dark: [32, 32, 32] as Color }
const words = { light: [28, 28, 28] as Color, dark: [240, 240, 240] as Color }

const parse = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(-6).slice(i, i + 2), 16)) as Color
const print = (c: Color) => '#' + c.map((n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')).join('')
const mix = (a: Color, b: Color, part: number) => a.map((n, i) => n + (b[i] - n) * part) as Color
function luminance(c: Color) {
  const [r, g, b] = c.map((n) => (n / 255 <= 0.03928 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrast(a: Color, b: Color) {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
function readable(ink: Color, ground: Color, least: number) {
  const end: Color = contrast([255, 255, 255], ground) > contrast([0, 0, 0], ground) ? [255, 255, 255] : [0, 0, 0]
  for (let step = 0; step < 10; step++) {
    const moved = mix(ink, end, step / 10)
    if (contrast(moved, ground) >= least) return moved
  }
  return end
}
// Keep near-white stripes close to the page and give highlights more of their hue, as in SheetColor.
function darkFill(c: Color) {
  if (luminance(c) <= 0.3) return contrast(c, page.dark) < 1.2 ? mix(c, [255, 255, 255], 0.12) : c
  const low = Math.min(...c), range = Math.max(...c) - low
  const strength = 0.05 + 0.17 * Math.min(1, (1 - low / 255) * 5)
  if (range / 255 <= 0.02) return mix(page.dark, c, strength)
  const hue = c.map((n) => ((n - low) / range) * 255) as Color
  return mix(page.dark, mix(c, hue, Math.min(1, (range / 255) * 6)), strength)
}
function side(look: Look, name: 'light' | 'dark') {
  let ground = page[name]
  if (look.fill) {
    ground = parse(look.fill)
    if (name === 'dark') ground = darkFill(ground)
  }
  const least = name === 'dark' && luminance(ground) < 0.1 ? 9 : 4.5
  return { ground: print(ground), ink: print(readable(look.ink ? parse(look.ink) : words[name], ground, least)) }
}
const pairs = new Map<string, { background?: string; color?: string }>()
export function lookColors(look?: Look) {
  if (!look?.fill && !look?.ink) return {}
  const key = look.fill + '/' + look.ink
  let made = pairs.get(key)
  if (!made) {
    const light = side(look, 'light'), dark = side(look, 'dark')
    made = {
      background: look.fill && `light-dark(${light.ground}, ${dark.ground})`,
      color: `light-dark(${light.ink}, ${dark.ink})`,
    }
    if (pairs.size > 500) pairs.clear()
    pairs.set(key, made)
  }
  return made
}

const office = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72']
const slots = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']
// Excel's old numbered palette.
const basic = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF'
const indexed = (basic + ' ' + basic + ` 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF
  660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF
  FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366
  333399 333333`).split(/\s+/)

const all = (node: Document | Element | null | undefined, name: string) =>
  Array.from(node?.getElementsByTagNameNS('*', name) ?? [])
const child = (el: Element | undefined, name: string) =>
  el && Array.from(el.children).find((n) => n.localName === name)

/** Each cell style's look, by its place in cellXfs. */
export function readLooks(styles?: Document, theme?: Document): Look[] {
  const scheme = slots.map((slot, i) => {
    const color = all(theme, slot)[0]?.firstElementChild
    const hex = color?.getAttribute('lastClr') ?? color?.getAttribute('val') ?? ''
    return /^[\dA-F]{6}$/i.test(hex) ? hex : office[i]
  })
  const color = (el?: Element) => {
    if (!el) return
    const rgb = el.getAttribute('rgb') ?? ''
    const from = (list: string[], name: string) => (el.hasAttribute(name) ? list[Number(el.getAttribute(name))] : undefined)
    const hex = /^[\dA-F]{6,8}$/i.test(rgb) ? rgb.slice(-6) : (from(scheme, 'theme') ?? from(indexed, 'indexed'))
    if (!hex) return
    const tint = Number(el.getAttribute('tint') ?? 0)
    return print(tint ? mix(parse(hex), tint > 0 ? [255, 255, 255] : [0, 0, 0], Math.min(1, Math.abs(tint))) : parse(hex))
  }
  const on = (font: Element, name: string) => {
    const el = child(font, name)
    return !!el && !/^(0|false)$/.test(el.getAttribute('val') ?? '')
  }
  const fonts = Array.from(all(styles, 'fonts')[0]?.children ?? [], (font): Look => {
    const ink = child(font, 'color')
    // Theme 1 is the ordinary black, which follows the app's own ink.
    const plain = !ink || (ink.getAttribute('theme') === '1' && !ink.hasAttribute('tint')) || ink.getAttribute('indexed') === '64'
    const shown = plain ? undefined : color(ink)
    return { bold: on(font, 'b'), italic: on(font, 'i'), ink: shown === '#000000' ? undefined : shown }
  })
  const fills = Array.from(all(styles, 'fills')[0]?.children ?? [], (fill) => {
    const pattern = child(fill, 'patternFill')
    const shown = pattern?.getAttribute('patternType') === 'solid' ? color(child(pattern, 'fgColor')) : undefined
    return shown === '#ffffff' ? undefined : shown
  })
  return all(all(styles, 'cellXfs')[0], 'xf').map((xf) => {
    const align = child(xf, 'alignment')?.getAttribute('horizontal')
    return {
      ...fonts[Number(xf.getAttribute('fontId'))],
      fill: fills[Number(xf.getAttribute('fillId'))],
      align: align === 'center' || align === 'right' || align === 'left' ? align : undefined,
    }
  })
}
