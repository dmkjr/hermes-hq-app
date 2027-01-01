// A Bots row's preview line (DESIGN §4.11, BP-02): what the bot last said, cleaned of the machinery the gateway
// keeps in a chat's text. No "[System: …]" note, no "[SILENT]" sentinel, no scheduler section, no markdown; a
// model switch reads "Model changed to Opus 5.5"; a delivery from another bot leads with "From Inbox:". Pure.

import { containsThreadHistory } from '../shared/userText'
import { humanPreview, silentAnswer } from '../shared/conversationText'
import { cutPhoneNote } from '../shared/phoneNote'
import { splitTiles } from '../shared/hqTile'
import { assistantMedia } from '../shared/mediaText'
import { aroundCode } from '../shared/inlineCode'

export interface PreviewParts {
  /** "You:", "From Inbox:" or "Draft:", drawn in the label colour ahead of the text. */
  prefix: string | null
  text: string
}
export interface PreviewInput {
  text: string | null | undefined
  /** The sender of a bot-to-bot delivery, as the row names it ("Inbox"). */
  fromBot?: string | null
  /** The last message is yours. */
  fromYou?: boolean
  /** A draft is waiting in this chat. */
  draft?: boolean
  /** The fallbacks when nothing is left: the bot's role, then "No messages yet". */
  role?: string | null
  model?: (id: string) => string
}

const DELIVERY = /^\s*(?:\[\s*)?Message from (?:agent '[^']+'|🤖[^:\]]+)\]?:?\s*/i
// A bracketed machine note ("[System: …]", "[SYSTEM: …]", "[Runtime note: …]", "[CRON_FAILURE]"), closed or cut
// short by the gateway's 80-character preview.
const NOTE = /\[\s*(?:system(?: note)?|runtime note|note to self|context|internal)\s*:[^\]]*(?:\]|$)/gi
const SENTINEL = /\[\s*(?:SILENT|CRON_FAILURE|NO_REPLY|SYSTEM)\s*\]/gi
const SCHEDULER = /\n?#{1,3}\s*Run Context[\s\S]*$/i
// The model-switch note, whole or cut short before it names the model (fe-lists rowPreview words it).
const MODEL_SWITCH = /^\s*\[System: The active model for this chat\b/i

export function stripMarkdown(text: string) {
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/^\s{0,3}>\s?/gm, '')
  // Keep the space beside a stray backtick, so that the words around it stay apart.
  return aroundCode(prose, plainProse, code => code).replace(/\s+/g, ' ').trim()
}
function plainProse(text: string) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*$/, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|\s)[*_](\S(?:.*?\S)?)[*_](?=\s|$|[.,;:!?])/g, '$1$2')
    .replace(/~~(.*?)~~/g, '$1')
    // The gateway cuts previews at 80 characters, often inside a pair: the opening half stays behind.
    .replace(/\*\*|__|~~|`+/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s{0,3}\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/gm, ' ')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*·\s*){2,}/g, ' · ')
    .replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, '')
}

/** Keep Markdown intact until the list or notification has applied its own formatting. */
export function previewSource(raw: string | null | undefined): string {
  const value = humanPreview(cutPhoneNote(String(raw ?? '')))
  if (!value || containsThreadHistory(value) || silentAnswer(value) || DELIVERY.test(value)) return ''
  if (MODEL_SWITCH.test(value)) return 'Model changed'
  return assistantMedia(splitTiles(value).text).text.replace(SCHEDULER, '').replace(NOTE, ' ').replace(SENTINEL, ' ').trim()
}

export function cleanPreviewText(raw: string | null | undefined, _model?: (id: string) => string): string {
  return stripMarkdown(previewSource(raw))
}

export function botPreview({ text, fromBot, fromYou, draft, role, model }: PreviewInput): PreviewParts {
  const raw = String(text ?? '')
  const delivered = DELIVERY.test(raw)
  const body = cleanPreviewText(fromBot ? raw.replace(DELIVERY, '') : raw, model)
  const sender = fromBot?.trim().replace(/^@/, '')
  if (draft) return { prefix: 'Draft:', text: body }
  if (body) {
    if ((delivered || fromBot) && sender) return { prefix: `From ${sender}:`, text: body }
    return { prefix: fromYou ? 'You:' : null, text: body }
  }
  return { prefix: null, text: role?.trim() || (silentAnswer(raw) ? '' : 'No messages yet') }
}

/** One line for VoiceOver and search: the prefix and the text. */
export const previewLine = (parts: PreviewParts) => parts.prefix ? `${parts.prefix} ${parts.text}` : parts.text
