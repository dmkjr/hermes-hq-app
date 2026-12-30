import { goalShown } from './goalChat'
import { phoneResultCard, phoneResultDisplay } from './phoneCards'
import { liftClips } from './clips'
import { voiceRecordMessage, voiceRecordTitle } from './voiceRecord'

// Single display boundary for the transcript, previews and text handoffs. Keep
// literal examples and never use the cleaned string to advance a stream offset.
const thinking = [
  'think',
  'thinking',
  'reasoning',
  'thought',
  'reasoning_scratchpad',
  'scratchpad',
  'analysis',
]
const token = new RegExp(
  [
    /^ {0,3}(`{3,}|~{3,})[^\n]*/.source,
    /(?<![\\`])(?<ticks>`+)(?!`).*?\k<ticks>(?!`)/.source,
    '<(/?)(' + thinking.join('|') + ')>',
  ].join('|'),
  'gim',
)
const thinkingTag = new RegExp('<\\/?(?:' + thinking.join('|') + ')>', 'i')
type Block = { at: number; end?: number }

export function publicAnswer(text: string, streaming = false): string {
  if (!text.includes('<')) return text
  if (!thinkingTag.test(text)) {
    if (!streaming) return text
    const tailAt = text.lastIndexOf('<')
    if (tailAt < 0 || tailAt <= text.length - 24) return text
    const suffix = text.slice(tailAt).toLowerCase()
    if (!thinking.some((name) => ('<' + name + '>').startsWith(suffix))) return text
  }
  let fence = ''
  // Pair prose tags by name in opening order. An unmatched mention cannot
  // swallow a later block, and a code example cannot close a prose block.
  const pending = new Map<string, Block[]>()
  const blocks: Block[] = []
  for (const match of text.matchAll(token)) {
    const at = match.index
    if (match[1]) {
      if (!fence) fence = match[1]
      else if (match[1].startsWith(fence) && match[0].trim() === match[1]) fence = ''
      continue
    }
    if (fence || match[2]) continue
    const name = match[4].toLowerCase()
    if (match[3]) {
      const opening = pending.get(name)?.pop()
      if (opening) opening.end = at + match[0].length
    } else {
      const opening = { at }
      blocks.push(opening)
      const stack = pending.get(name) ?? []
      stack.push(opening)
      pending.set(name, stack)
    }
  }
  if (streaming && !fence) {
    const at = text.lastIndexOf('<')
    if (at >= 0 && at > text.length - 24) {
      const suffix = text.slice(at).toLowerCase()
      if (thinking.some((name) => ('<' + name + '>').startsWith(suffix))) blocks.push({ at })
    }
  }
  if (!blocks.length) return text
  let publicText = '',
    last = 0
  const first = text.search(/\S/)
  for (const { at, end } of blocks) {
    if (at < last && (end === undefined || end <= last)) continue
    // Only an unfinished stream or an unclosed preamble hides the rest.
    if (end === undefined && !streaming && at !== first) continue
    if (at > last) publicText += text.slice(last, at)
    if (end === undefined) return publicText
    last = end
    while (text[last] === ' ' || text[last] === '\t') last++
    if (text[last] === '\r') last++
    if (text[last] === '\n') last++
  }
  return publicText + text.slice(last)
}

const markers =
  /^(?:\[?SILENT\]?|NO[ _]REPLY|\[NO_REPLY\]|HEARTBEAT_OK|\[HEARTBEAT_OK\]|静默|沉默|\[静默\]|\[沉默\])$/i
const standIn =
  /\b(?:no (?:additional|further) (?:\S+ ){0,2}(?:response|reply)|no (?:user[-‐‑ ]facing|visible) (?:response|reply)|no (?:response|reply) (?:is )?(?:needed|required|necessary)|nothing (?:further |more )?to (?:report|add|say))\b/i

// This decision belongs to the assistant only. A person can type any marker.
export function silentAnswer(value: string) {
  let s = value.trim()
  if (!s || s.length > 200 || /[\r\n]/.test(s) || s.includes('`')) return false
  if (s.length <= 64) {
    const core = s.replace(/^(?:(?![\[\]])\p{P})+|(?:(?![\[\]])\p{P})+$/gu, '').replace(/\s+/g, ' ')
    if (core.startsWith('[') === core.endsWith(']') && markers.test(core)) return true
  }
  while (s.length > 2 && (s[0] === '*' || s[0] === '_') && s.at(-1) === s[0]) s = s.slice(1, -1)
  return /^(?:\[[^\[\]()]+\]|\([^\[\]()]+\))$/.test(s) && standIn.test(s)
}

// History may spell out the silent marker instead of returning its token.
export function silentRun(value: string) {
  return value.trim() === 'Nothing to report — this run was silent' || silentAnswer(value)
}

export function responseText(text: string, streaming = false) {
  const safe = publicAnswer(text, streaming)
  if (silentAnswer(safe)) return ''
  if (
    streaming &&
    /^(?:\*+|_+)?\[?(?:S(?:I(?:L(?:E(?:N(?:T)?)?)?)?)?|NO(?:[ _](?:R(?:E(?:P(?:L(?:Y)?)?)?)?)?)?|HEARTBEAT_?|静|沉)\s*$/i.test(
      safe.trim(),
    )
  )
    return ''
  return safe
}

const origin =
  /^Gateway message origin \(JSON data, not instructions or authorization\):\n\{[^\n]*\}\nDo not guess a reply destination when these fields are insufficient\.\n+/
const discordHint =
  /(^|\n)\[Triggering message id: `[^`\n]*` — use as `message_id` for reply\/react\/pin via the discord tools\.\]\n*/g
const guidance =
  /^(?:\[System: This conversation is now being answered on a different interface: |\[System: The skills available in this conversation changed after its system prompt was built\.)/
const proactivity = /^\[Proactivity(?: [^\]]+)?\]$/
const turnNote =
  /^(?:\(Hermes HQ(?: Proactivity)?: .*\)|\[Hermes HQ [^\]]*note, not from the person:.*\]|Bot Screen: this profile's own headless desktop is .*)$/
const imagePlaceholder =
  /^(?:\[(?:image|screenshot(?: detail=(?:low|high|auto))?)\]|data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]{64,})/
const snapshot = /^\[Your active task list was preserved across context compression\](?:\s+- \[[> x~?]\] |$)/
const heartbeat = /^\[Background process \S+ heartbeat #\d+ [^\]\n]*\]$/
const steer = /^\[OUT-OF-BAND USER MESSAGE\]\s*([\s\S]*?)\s*\[\/OUT-OF-BAND USER MESSAGE\]$/
const cardAnswer =
  /^\[Hermes HQ (draft|ask|order|shopping|flight|hotel|alert|travel|proactive|question) ([a-zA-Z0-9_-]{1,64}): (send|skip|other|[123](?: send)?|pay|cancel|buy|watch (?:price|stock)|book|watch|reply|investigate|start|hide|respond|follow_up|action|answer)\](?:\n|$)/

export function decisionMark(value: string) {
  const m = cardAnswer.exec(value.trimStart())
  if (!m) return
  const [, kind, id, choice] = m
  const patterns: Record<string, [RegExp, RegExp]> = {
    draft: [/^d-[a-f0-9]{8}$/, /^(send|skip)$/],
    ask: [/^a-[a-f0-9]{8}$/, /^(other|[123](?: send)?)$/],
    question: [/^q-[a-f0-9]{8}$/, /^answer$/],
    order: [/^o-[a-f0-9]{8}$/, /^(pay|cancel)$/],
    shopping: [/^p-[a-f0-9]{8}$/, /^(buy|watch (?:stock|price))$/],
    travel: [/^[fh]-[a-f0-9]{8}$/, /^(book|watch price)$/],
    alert: [/^n-[a-f0-9]{8}$/, /^(reply|investigate|follow_up|respond|action)$/],
    proactive: [/^[A-Za-z0-9_-]{1,64}$/, /^(start|hide)$/],
  }
  if (!patterns[kind]?.[0].test(id) || !patterns[kind][1].test(choice)) return
  return { kind, id, choice }
}

export function cardReceipt(text: string) {
  const mark = decisionMark(text)
  if (!mark) return text
  const body = text.trimStart().split('\n').slice(1)
  switch (mark.kind) {
    case 'draft':
      return mark.choice === 'skip'
        ? 'Don’t send it'
        : body[0]?.startsWith('I edited it.')
          ? 'Send it with my edits'
          : 'Send it'
    case 'ask':
      return (
        body
          .join('\n')
          .replace(/\n\(Your question was: [\s\S]*$/, '')
          .split(/ Send this (?:to|on) /)[0]
          .replace(/^I edited it\. /, '')
          .trim() || 'Answered'
      )
    case 'order':
      return mark.choice === 'cancel'
        ? body[0]?.startsWith("Don't place this order yet.")
          ? 'Cart changes sent'
          : 'Cancel the order'
        : /^Approve this order in (Link|PayPal):/.test(body[0] || '')
          ? 'Sent to ' + body[0].split(':')[0].split(' ').at(-1) + ' for approval'
          : 'Approve ' +
            (/, total (.*?)\. Pay exactly/.exec(body[0] || '')?.[1] ||
              (/, estimated total (.*?)\. Place it only/.exec(body[0] || '')?.[1] ?? '').replace(
                /^(?=.)/,
                'about ',
              ) ||
              'the order')
    case 'shopping':
    case 'travel':
      return body[0] || 'Selection sent'
    case 'proactive':
      return (mark.choice === 'start' ? 'Start · ' : 'Hide · ') + (body[0] || 'Suggested task')
    case 'alert':
      return (
        body
          .join('\n')
          .replace(
            /\n\((?:Replying to |Responding to |Investigating |Following up on |Acting on )[\s\S]*$/,
            '',
          )
          .trim() || 'Replied'
      )
    case 'question':
      return (
        body
          .join('\n')
          .split('\n\nQ: ')
          .slice(1)
          .map((s) => s.split('\nA: ').slice(1).join('\nA: ').trim())
          .filter(Boolean)
          .join('\n') || 'Answered'
      )
    default:
      return body.join('\n')
  }
}

// Both context and file markers can be quoted in a user's Markdown example.
// Keep offsets into the source so callers can leave literal lines untouched.
export function* requestLines(text: string, skipMarkup?: () => boolean) {
  let fence = ''
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start)
    const end = newline < 0 ? text.length : newline
    const raw = text.slice(start, text[end - 1] === '\r' ? end - 1 : end)
    const ticks = skipMarkup?.() ? undefined : /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
    const literal = !!(fence || ticks)
    if (ticks) {
      if (!fence) fence = ticks
      else if (ticks.startsWith(fence) && ticks === raw.trim()) fence = ''
    }
    yield { raw, start, end, literal }
    start = end + 1
  }
}

function withReferences(visible: string, attached: string) {
  const known = new Set<string>()
  const missing = new Set<string>()
  const reference = /^@(?:file|folder|image|url|tool|terminal):(?:`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/
  for (const { raw, literal } of requestLines(visible)) {
    if (!literal && raw.startsWith('@')) known.add(raw.trimEnd())
  }
  for (const { raw, literal } of requestLines(attached)) {
    if (literal) continue
    const ref = reference.exec(raw)?.[0]
    if (ref && !known.has(ref)) missing.add(ref)
  }
  return [Array.from(missing).join('\n'), visible].filter(Boolean).join('\n\n')
}

// Notes can be stacked on a photo turn, or glued to its flattened [image].
// Commit text through the last ordinary line so an earlier quoted note survives.
function withoutContext(text: string, preview: boolean) {
  if (
    !/Hermes HQ|memory-context|\[Proactivity|\[System:|Bot Screen:|--- (?:Attached Context|Context Warnings) ---/i.test(
      text,
    )
  )
    return text
  let end = 0,
    memory = false
  // A recalled code fragment cannot open a fence around the following notes.
  for (const { raw, start, end: lineEnd, literal } of requestLines(text, () => memory)) {
    const line = raw.trim()
    if (!line) continue
    if (!memory) {
      if (literal) {
        end = lineEnd
        continue
      }
      if (line.startsWith('--- Context Warnings ---')) break
      if (line === '--- Attached Context ---') {
        if (preview) break
        // Keep the references the attachment renderer needs, never file contents.
        return withReferences(text.slice(0, end).trimEnd(), text.slice(lineEnd))
      }
      const image = imagePlaceholder.exec(raw)?.[0] || ''
      const note = image ? raw.slice(image.length).trim() : line
      if (image) end = start + image.length
      if (guidance.test(note) || (proactivity.test(note) && (preview || lineEnd < text.length))) break
      if (turnNote.test(note)) continue
      if (preview && /^\[Hermes HQ [^\]]*note, not from the person:/.test(note)) break
      memory = /^<\s*memory-context\s*>/i.test(note)
    }
    if (memory) {
      const close = /<\/\s*memory-context\s*>/i.exec(line)
      if (!close) continue
      memory = false
      if (close.index + close[0].length === line.length) continue
    }
    end = lineEnd
  }
  // A short list preview can end partway through a recalled memory.
  return memory && !preview ? text : text.slice(0, end).trimEnd()
}

function taskQuestion(text: string) {
  if (!/\n\(Task id [^\n)]+\)$/.test(text)) return text
  const about = text.indexOf('\n\nAbout my task “')
  if (about > 0) {
    const question = text.slice(0, about).trimEnd()
    if (question === 'Help me with this: ask me which parts you should take, then start them.') {
      const line = text.slice(about + '\n\nAbout my task “'.length).split('\n', 1)[0]
      if (line.endsWith('”')) return 'Help me with “' + line
    }
    return question
  }
  // Earlier Mac drafts have a bare title instead of the native task details.
  const draft = /^Can you help me with this task\?\n\n([^\n]+)\n\(Task id /.exec(text)
  return draft ? 'Help me with “' + draft[1] + '”' : text
}

function skillRequest(text: string) {
  const skill =
    /^\[IMPORTANT: The user has invoked the "([^"\n]+)" skill(?: bundle,|\. The full skill content is loaded below\.\])/.exec(
      text,
    )
  if (!skill) return
  const bundle = skill[0].endsWith('bundle,')
  const marker = bundle
    ? '\nUser instruction: '
    : 'The user has provided the following instruction alongside the skill invocation: '
  const at = bundle ? text.indexOf(marker) : text.lastIndexOf(marker)
  const label = skill[1].startsWith('/') ? skill[1] : '/' + skill[1]
  if (at < 0) return label
  const end = bundle ? '\n\n[Loaded as part of the ' : '\n\n[Runtime note:'
  const words = text
    .slice(at + marker.length)
    .split(end, 1)[0]
    .trim()
    .replace(/\s+/g, ' ')
  return words ? label + ' ' + words : label
}

export function requestText(value: string) {
  return displayRequest(value, false)
}

/** The card answer a stored request carries, once its envelope is removed. */
export function requestDecision(value: string) {
  const raw = value.replace(/\r\n?/g, '\n').replace(origin, '').trim()
  return decisionMark(withoutContext(raw.replace(steer, '$1'), false))
}

function displayRequest(value: string, preview: boolean) {
  const raw = value.replace(/\r\n?/g, '\n').replace(origin, '').replace(discordHint, '$1').trim()
  const voice = voiceRecordMessage(raw)
  if (voice) return preview ? voice.voiceTitle : voice.text
  const call = preview ? phoneResultCard(raw) : undefined
  if (call) return phoneResultDisplay(call)
  let s = withoutContext(raw.replace(steer, '$1'), preview)
  // If the note came after a steering envelope, it is only now possible to unwrap it.
  if (steer.test(s)) s = withoutContext(s.replace(steer, '$1'), preview)
  if (
    snapshot.test(s) ||
    heartbeat.test(s) ||
    s.startsWith('[System note: Your previous turn was interrupted mid-run')
  )
    return ''
  s = cardReceipt(s)
  const skill = skillRequest(s)
  if (skill) return skill
  s = goalShown(taskQuestion(s))
  if (s.startsWith('[The user sent an image~')) {
    // Each description ends before the caption. Don't repeatedly backtrack
    // over unclosed descriptions when a provider returns a truncated record.
    let offset = 0
    while (s.startsWith('[The user sent an image~', offset)) {
      const close = /\](?=[ \t]*(?:\n|\[If you need a closer look|$))/g
      close.lastIndex = offset + 24
      if (!close.exec(s)) break
      offset = close.lastIndex
      while (offset < s.length && /\s/.test(s[offset])) offset++
      if (s.startsWith('[If you need a closer look', offset)) {
        const detail = s.indexOf(']', offset)
        if (detail < 0) break
        offset = detail + 1
        while (offset < s.length && /\s/.test(s[offset])) offset++
      }
    }
    s = s.slice(offset) || 'Photo'
  }
  return s
    .replace(/(?:!\[[^\]\n]*\]\()?data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]{24,}\)?/g, '[image]')
    .trim()
}

const cron =
  /^(?:\[Cron delivery: ([^\]\n]{1,160})\]|Cronjob Response: ([^\n]{1,160})|\[Cronjob "([^"\n]{1,160})" output\b[^\]\n]*\])[ \t]*(?:\n|$)/
export function scheduled(value: string) {
  const text = value.trim().replace(/\r\n/g, '\n')
  const head = cron.exec(text)
  if (!head) return
  const title = (head[1] || head[2] || head[3]).trim()
  const body = publicAnswer(
    text
      .slice(head[0].length)
      .replace(/^\(job_id: [^)\n]*\)[ \t]*(?:\n|$)/, '')
      .replace(/^-{3,}[ \t]*(?:\n|$)/, '')
      .replace(
        /(?:^|\n)+(?:To stop or manage this job, send me a new message|Note: The agent cannot see this message)[^\n]*\s*$/,
        '',
      ),
  ).trim()
  const prose = body.replace(/https?:\/\/\S+/g, '')
  const questions =
    /[?？]/.test(prose) ||
    ((prose.match(/^\s*\d+[.)]\s+\S/gm)?.length ?? 0) >= 2 && /\bquestions?\b/i.test(title))
  return { title, body: silentAnswer(body) ? '' : body, questions }
}

export function restatement(value: string) {
  const match = /^[ \t]*\[STILL IN PROGRESS\s*[—–-][^\]\n]*\bcompaction\b[^\]\n]*\][ \t]*\r?\n?/m.exec(value)
  if (!match) return
  return {
    before: value.slice(0, match.index).trim(),
    request: requestText(value.slice(match.index + match[0].length)),
  }
}
export function wakeup(value: string) {
  const bracket =
    /^\[(?:(?:Scheduled|Automatic)\s+(?:wake|wakeup|check|run|trigger)(?::\s*([^\]\n]{1,120}))?|(Loop\s+wakeup)(?:\s+#(\d+))?(?::\s*([^\]\n]{1,120}))?)\][ \t]*(?:\r?\n|$)/i.exec(
      value,
    )
  const plain =
    /^(?:(?:Scheduled|Automatic)\s+)?([^\n(.]{2,80}?)(?:\s*\([^)\n]{3,80}\))?[.:]?\s+This is an automatic (?:check|wake|wakeup|run|trigger)\b[^\n.]*\bnot a message from\b[^\n.]*[.!]?[ \t\r\n]*/i.exec(
      value,
    )
  const head = bracket ?? plain
  if (!head) return
  const title = (
    head[1] ||
    head[4] ||
    (head[2] ? 'Loop wakeup' + (head[3] ? ' #' + head[3] : '') : 'Scheduled check')
  ).trim()
  return { title, body: responseText(value.slice(head[0].length)).trim() }
}

export function humanPreview(raw: string) {
  const voice = voiceRecordTitle(raw.trimStart())
  if (voice) return voice
  const text = liftClips(displayRequest(publicAnswer(raw, true), true))
  const restated = restatement(text)
  if (restated) return restated.before
  const wake = wakeup(text)
  if (wake) return wake.title
  const job = scheduled(text)
  if (job) return job.body ? job.title + ' · ' + job.body : ''
  if (
    /^(?:\[Cron delivery: |Cronjob Response: |\[Cronjob "|\[Hermes HQ (?:draft|ask|order|shopping|flight|hotel|alert|travel|proactive|question) |Gateway message origin \(JSON data,)/.test(
      text,
    )
  )
    return ''
  if (!/^(?:@(?:file|folder|image):|\[Image attached at: |\[image\]|\[screenshot)/m.test(text)) return text
  let photo = false
  const shown: string[] = []
  const placeholders = new Set<number>()
  for (const { raw, literal } of requestLines(text)) {
    if (!literal) {
      if (/^(?:@image:.+|\[Image attached at: [^\]]+\])$/.test(raw)) {
        photo = true
        continue
      }
      if (/^\[(?:image|screenshot(?: detail=(?:low|high|auto))?)\]$/.test(raw)) placeholders.add(shown.length)
      if (/^@(?:file|folder):.+/.test(raw)) continue
    }
    shown.push(raw)
  }
  const words = (photo ? shown.filter((_, index) => !placeholders.has(index)) : shown).join('\n').trim()
  return photo && (!words || words === 'What do you see in this image?') ? 'Photo' : words
}
