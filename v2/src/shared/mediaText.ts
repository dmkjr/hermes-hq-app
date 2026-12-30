import { draftURL } from './draftLinks'
import type { Attachment } from './types'

// Keep paths on message attachments. The existing FileChip handles opening
// and previewing them. Copy and read-aloud get only the accompanying prose.
const image = /\.(?:png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?)$/i
const media = /\.(?:png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?|mp4|mov|m4v)$/i
const deliveryExtension =
  /\.(?:png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?|svg|mp4|mov|m4v|avi|mkv|webm|3gp|mp3|m2a|wav|ogg|opus|m4a|flac|pdf|docx?|odt|rtf|txt|md|epub|xlsx?|ods|csv|tsv|json|xml|ya?ml|kmz|kml|geojson|gpx|pptx?|odp|key|zip|tar|gz|tgz|bz2|xz|7z|rar|apk|ipa|html?)/
const local = /^(?:~?\/(?!\/)|[A-Za-z]:[\\/])/
const relative = new RegExp(/^(?![\\/])[^:`<>]+/.source + deliveryExtension.source + '$', 'i')
const previewFile = /(?:^|\s)(?:file|src|path)\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s'"]+))/
const fileOnly = /^(?:(?:[-*+]|\d+[.)])\s+)?[.,;:!?\s]*$/

// Scan each line in order. Literal code takes priority over markers inside it.
// A known delivery extension ends an unquoted absolute path containing spaces.
const quoted = /"[^"\n]+"|'[^'\n]+'|`[^`\n]+`/
const spaced =
  /(?:~?\/(?!\/)|[a-z]:[\\/])(?:(?!\bMEDIA:)[^`"'\n]){1,4096}?/.source +
  deliveryExtension.source +
  /(?=[\s`"'*_,;:.!?)\]}]|MEDIA:|$)/.source
const mediaTag =
  /\bMEDIA:[ \t]*/.source + '(?<tag>' + [quoted.source, spaced, /[^\s`"']+/.source].join('|') + ')'
const token = new RegExp(
  [
    /(?<!`)(?<ticks>`+)(?!`)(?<code>.*?)\k<ticks>(?!`)/.source,
    /(?<marker>\[Preview:[^\]\n]*\]\(#preview[^)\n]*\))/.source,
    /(?<link>https?:\/\/[^\s`<>"']+|!?\[[^[\]\r\n]*\]\([^\r\n)]*\))/.source,
    mediaTag,
    /(?<![\w/\\:(\[<.~-])(?:~?\/(?!\/)|[A-Za-z]:\\)[^\s`"'<>()\[\]|]*\.(?:png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?|mp4|mov|m4v)(?=$|[\s"'*_,;:.!?)\]}])/
      .source,
  ].join('|'),
  'gi',
)

function unquote(value: string) {
  return /^(['"`]).+\1$/.test(value) ? value.slice(1, -1) : value
}

function deliverable(path: string, explicit: boolean, inferred = false) {
  return (
    // Shell brace expansion is a naming pattern, not an inferred attachment.
    // Explicit MEDIA/@file deliveries may intentionally name a literal brace file.
    !(inferred && /\{[^{}]*,/.test(path)) &&
    path.length <= 4096 &&
    !/[\x00-\x1f\x7f]/.test(path) &&
    (local.test(path) || (explicit && relative.test(path) && !path.split(/[\\/]/).includes('..')))
  )
}

type Media = { text: string; paths: string[]; folders?: Set<string> }
export function assistantMedia(text: string, streaming = false): Media {
  const { places: _, ...media } = splitMedia(text, streaming, false, false)
  return media
}

// Also say where each file belongs in the cleaned text, so a reply can show a
// picture beneath the words that introduce it.
export function placedMedia(text: string) {
  return splitMedia(text, false, false, true)
}

// Text-only transports cannot open attachments. Keep the filename in the reply
// without handing a path to the renderer or the local file service.
export function mediaWords(text: string, streaming = false): string {
  return splitMedia(text, streaming, true, false).text
}

function filename(path: string) {
  return (path.split(/[\\/]/).at(-1) || 'File').replace(/[[\]<>]/g, '\\$&')
}

function webFile(path: string, namesOnly: boolean) {
  if (!/^https:\/\//i.test(path) || !draftURL(path)) return
  const url = new URL(path)
  const name = filename(url.pathname)
  return namesOnly ? name : '[' + name + '](<' + url.href + '>)'
}

// A file goes at the next paragraph break after its path. Cutting anywhere else
// would split a code block, a table or an indented list item into two documents.
function placeFiles(lines: string[], fenced: boolean[], found: Map<string, number>) {
  const places = new Map<string, number>()
  if (!found.size) return places
  const starts = lineStarts(lines)
  const end = starts.at(-1)!
  // Links and footnotes can be defined in a later paragraph of the same text.
  const whole = lines.some((line, i) => !fenced[i] && /^ {0,3}\[[^\]]+\]:/.test(line))
  for (const [path, line] of found) {
    let at = end
    for (let i = line + 1; !whole && i < lines.length; i++) {
      if (fenced[i] || lines[i - 1].trim()) continue
      let next = ''
      for (let j = i; j < lines.length; j++) {
        if (lines[j].trim()) {
          next = lines[j]
          break
        }
      }
      if (next && /^\s/.test(next)) continue
      at = starts[i]
      break
    }
    places.set(path, at)
  }
  return places
}

// Fast-path superset: a non-fenced line without any of these markers or media
// extensions cannot match any delivery directive, preview tag or inferred media path.
const lineHasMediaCandidate =
  /media:|::preview\{|\[Preview:|@(?:file|image|folder):|\.(?:png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?|mp4|mov|m4v)(?=$|[\s`"'*_,;:.!?)\]}])/i

function splitMedia(
  text: string,
  streaming: boolean,
  namesOnly: boolean,
  needPlaces = !namesOnly,
): Media & { places: Map<string, number> } {
  if (!lineHasMediaCandidate.test(text)) return { text, paths: [], places: new Map() }
  const paths = new Map<string, number>()
  // Prefer a dedicated delivery line over an earlier mention in prose.
  const alone = new Set<string>()
  const fenced: boolean[] = []
  const folders = new Set<string>()
  let fence = ''
  const lines = text.split('\n')
  const shown = lines.map((line, index) => {
    const add = (path: string, standalone: boolean) => {
      if (!paths.has(path) || (standalone && !alone.has(path))) paths.set(path, index)
      if (standalone) alone.add(path)
    }
    if (needPlaces) fenced.push(!!fence)
    const edge = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (edge?.startsWith(fence) && line.trim() === edge) fence = ''
      return line
    }
    if (edge) {
      fence = edge
      return line
    }
    if (/^(?:    |\t)/.test(line)) return line
    if (!lineHasMediaCandidate.test(line)) return line
    const last = streaming && index === lines.length - 1
    if (last && /^\s*(?:::preview\{|@(?:image|file|folder):)/.test(line)) return ''
    const preview = /^\s*::preview\{([^}\n]*)\}\s*$/.exec(line)
    const file = preview && previewFile.exec(preview[1])
    const ref = /^(@file|@image|@folder):[ \t]*(.+)$/.exec(line)
    const path = file ? (file[1] || file[2] || file[3]).trim() : ref && unquote(ref[2].trim())
    if (path && deliverable(path, !!file) && (ref?.[1] !== '@image' || image.test(path))) {
      add(path, true)
      if (ref?.[1] === '@folder') folders.add(path)
      return namesOnly ? filename(path) : ''
    }
    if (file && path) return webFile(path, namesOnly) ?? line

    const found: string[] = []
    let result = '',
      prose = '',
      start = 0
    for (const match of line.matchAll(token)) {
      const { marker, code, tag, link } = match.groups!
      if (link) continue
      const before = line.slice(start, match.index)
      let name = '',
        punctuation = ''
      if (!marker) {
        const value = tag ? unquote(tag) : (code?.trim() ?? match[0])
        if (code !== undefined && !media.test(value)) continue
        if (tag === value) punctuation = /[.,;:!?]+$/.exec(tag)?.[0] || ''
        const path = value.slice(0, value.length - punctuation.length)
        if (
          last &&
          tag &&
          (match.index + match[0].length === line.length ||
            (tag === value && local.test(path) && !deliveryExtension.test(path.toLowerCase())))
        )
          return result + before
        if (deliverable(path, !!tag, !tag)) {
          add(path, false)
          found.push(path)
          name = filename(path)
        } else {
          const web = tag && webFile(path, namesOnly)
          if (!web) continue
          name = web
          prose += web
        }
      }
      result += before + name + punctuation
      prose += before + punctuation
      start = match.index + match[0].length
    }
    // Don't flash a partial quoted file path or preview label while streaming.
    let tail = line.slice(start)
    if (last) tail = tail.replace(/\[Preview:.*$|\bMEDIA:\s*(?:["'`][^"'`]*|~?)$/i, '')
    const only = found.length > 0 && fileOnly.test((prose + tail).trimStart())
    if (only) for (const path of found) add(path, true)
    return only && (!namesOnly || last) ? '' : result + tail
  })
  return {
    text: shown.join('\n'),
    paths: namesOnly ? [] : [...paths.keys()],
    places: !namesOnly && needPlaces ? placeFiles(shown, fenced, paths) : new Map(),
    ...(folders.size ? { folders } : {}),
  }
}

// Offsets into the joined text, including its end for a trailing delivery.
export function lineStarts(lines: string[]) {
  const starts = [0]
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1)
  starts[lines.length]--
  return starts
}

type Part = { text: string; files?: undefined } | { text?: undefined; files: Attachment[] }

// Only split at line boundaries. Older or edited messages may have stale offsets.
export function replyParts(text: string, files: Attachment[] = []): Part[] {
  if (!files.length) return text ? [{ text }] : []
  const place = ({ at = 0 }: Attachment) =>
    Number.isSafeInteger(at) && at > 0 && (at === text.length || text[at - 1] === '\n') ? at : 0
  const parts: Part[] = []
  let start = 0
  for (const file of files.toSorted((a, b) => place(a) - place(b))) {
    const end = place(file)
    const before = text.slice(start, end)
    if (before.trim()) parts.push({ text: before })
    start = end
    const last = parts.at(-1)
    if (last?.files) last.files.push(file)
    else parts.push({ files: [file] })
  }
  const rest = text.slice(start)
  if (rest.trim()) parts.push({ text: rest })
  return parts
}
