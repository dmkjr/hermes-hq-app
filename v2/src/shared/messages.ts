import type { UserContext } from './userText'
import { mixedQueue } from './mixedQueue'
import { trackSuggestion } from './promptSuggestion'
import type {
  CanonicalPendingPrompt,
  StoredTranscriptRow,
  TranscriptMessage,
} from '../../vendor/hermes/gateway-contract.generated'
import { connectorOutcomeUnknown } from './connectorOutcome'
import { parseMemo } from './voiceMemo'
import type { Attachment, DesktopEvent, Message, Question, Thread } from './types'
import { displayMetadata, rowReactions } from './reactions'
import { commentary, displayText, hiddenBody, hiddenMessage, publicCommentary } from './displayContent'
import { splitTiles } from './hqTile'
import { assistantMedia, placedMedia } from './mediaText'
import { displayExtras } from './changedFiles'
import { cardTool, conflictingOrderResult, deferredCard, jsonRecord } from './chatCards'
import { hash, millis, record, string } from './identity'
import {
  withToolExplanation,
  presentQuestion,
  promptDeadline,
  promptReceiptId,
  restoreQuestion,
} from './questions'
import {
  networkState,
  networkWait,
  providerWait,
  fallbackText,
  endsWait,
  endsThinking,
  outputRisk,
} from './providerActivity'
import { helperEvent, liveHelper } from './helpers'
import { botAuthor } from './botExchanges'
import { publicAnswer, requestLines, responseText, silentRun } from './conversationText'
import { commandExit } from './stepOutput'
import { liftClips } from './clips'
import { sentIn, startedWith, takenUp, waitingFrom } from './hqSending'
import {
  contentText,
  reactionList,
  toolError,
  visibleRow,
  fallbackNotice,
  readableThought,
  recoveryKind,
} from './timeline'

const spaces = /\s+/g
export function plain(v: unknown): string {
  if (v === undefined || v === null) return ''
  return typeof v === 'string' ? v : JSON.stringify(v, null, 2)
}
export function toolTitle(name?: string) {
  const known: Record<string, string> = {
    terminal: 'Ran a command',
    read_file: 'Read a file',
    write_file: 'Wrote a file',
    web_search: 'Searched the web',
    web_extract: 'Read a page',
    search_files: 'Searched files',
    execute_code: 'Ran code',
    delegate_task: 'Delegated a task',
    browser_navigate: 'Opened a page',
    browser_snapshot: 'Inspected a page',
    image_generate: 'Created an image',
    video_generate: 'Created a video',
    text_to_speech: 'Generated speech',
    // OpenClaw's own tools.
    exec: 'Ran a command',
    process: 'Checked a background task',
    read: 'Read a file',
    write: 'Wrote a file',
    edit: 'Edited a file',
    apply_patch: 'Edited files',
    web_fetch: 'Read a page',
    browser: 'Used the browser',
    canvas: 'Updated the canvas',
    nodes: 'Used a connected device',
    message: 'Sent a message',
    cron: 'Updated scheduled jobs',
    gateway: 'Checked the gateway',
    image: 'Looked at an image',
    pdf: 'Read a PDF',
    tts: 'Generated speech',
    music_generate: 'Created music',
    memory_search: 'Searched memory',
    memory_get: 'Read memory',
    agents_list: 'Listed agents',
    sessions_list: 'Listed chats',
    sessions_history: 'Read a past chat',
    sessions_send: 'Messaged another chat',
    sessions_spawn: 'Started a helper',
    sessions_yield: 'Waited for a helper',
    session_status: 'Checked this chat',
    subagents: 'Checked on helpers',
    update_plan: 'Updated the plan',
    // The tools of HQ's own Bots, and Claude Code's where the name says too little.
    run_command: 'Ran a command',
    edit_file: 'Edited a file',
    list_files: 'Listed a folder',
    fetch_page: 'Read a page',
    ask_person: 'Asked you a question',
    AskUserQuestion: 'Asked you a question',
    remember: 'Saved a note',
    forget: 'Removed a note',
    use_skill: 'Used a skill',
    read_skill_file: 'Read a file of a skill',
    save_skill: 'Saved a skill',
    search_chats: 'Searched its chats',
    read_chat: 'Read an earlier chat',
    schedule_list: 'Checked its schedules',
    schedule_add: 'Added a schedule',
    schedule_remove: 'Deleted a schedule',
    save_tile: 'Saved a tile',
    read_tile: 'Read a tile',
  }
  if (!name) return 'Used a tool'
  return Object.hasOwn(known, name) ? known[name] : name.replace(/[_-]/g, ' ').replace(/^\w/, (x) => x.toUpperCase())
}
/** A step the person said no to never happened, so its usual words would be untrue. */
export const refusedTitle = (failed: boolean, result: string) =>
  failed && /^(?:The person said no\b|This was not allowed\.|Nobody answered this request\b|The person wrote a message instead of answering this request\b|This was stopped before anyone answered\b)/.test(result) ? 'Not allowed, so it didn’t run' : undefined
export function short(text: string, max = 120) {
  const value = text.replace(spaces, ' ').trim()
  return value.length > max ? value.slice(0, max - 1) + '…' : value
}
export const partsText = contentText
export function attachmentOf(path: string): Attachment {
  const name = path.split(/[\\/]/).at(-1) || 'File'
  const ext = name.split('.').pop()?.toLowerCase() || ''
  const mime =
    (
      {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        gif: 'image/gif',
        webp: 'image/webp',
        avif: 'image/avif',
        bmp: 'image/bmp',
        html: 'text/html',
        htm: 'text/html',
        pdf: 'application/pdf',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        xls: 'application/vnd.ms-excel',
        txt: 'text/plain',
        csv: 'text/csv',
        tsv: 'text/tab-separated-values',
        md: 'text/markdown',
        json: 'application/json',
        mp4: 'video/mp4',
        m4v: 'video/mp4',
        webm: 'video/webm',
        ogv: 'video/ogg',
        m4a: 'audio/mp4',
        aiff: 'audio/aiff',
        aif: 'audio/aiff',
        weba: 'audio/webm',
        caf: 'audio/x-caf',
        aac: 'audio/aac',
        oga: 'audio/ogg',
        ogg: 'audio/ogg',
        opus: 'audio/ogg',
        flac: 'audio/flac',
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        mov: 'video/quicktime',
      } as Record<string, string>
    )[ext] || 'application/octet-stream'
  return { name, path, mime, id: 'path:' + path, bytes: 0 }
}
/** A tile that one of HQ's own Bots hands over is the only file such a reply can name. */
export function ownTiles(raw: string): { text: string; files: Attachment[] } {
  const { text, values } = splitTiles(raw)
  return { text, files: values.map(attachmentOf) }
}
// Main resolves a delivered path against the chat's working folder.
function deliveredFiles(text: string, resolved: unknown) {
  const parts = extractFiles(text)
  const paths = record(resolved)
  const files = parts.files.map((file) => {
    const path = file.path && Object.hasOwn(paths, file.path) ? string(paths[file.path]) : ''
    return path ? { ...file, path, id: 'path:' + path } : file
  })
  return { ...parts, files }
}
export function extractFiles(text: string, fromUser = false) {
  if (!fromUser) {
    const media = placedMedia(text)
    const body = media.text.trim()
    const lead = media.text.length - media.text.trimStart().length
    const files = media.paths.map((path) => {
      const file = attachmentOf(path)
      if (media.folders?.has(path)) file.mime = 'inode/directory'
      file.at = Math.min(body.length, Math.max(0, media.places.get(path)! - lead))
      return file
    })
    return { text: body, files }
  }
  const files: Attachment[] = []
  const memo = parseMemo(text)
  if (memo) {
    files.push({ ...attachmentOf(memo.path), memo: { transcript: memo.transcript } })
    text = memo.rest
  }
  text = liftClips(text)
  if (!/^(?:@(?:file|folder|image):|MEDIA:|\[Image attached at: |--- Attached Context ---)/m.test(text))
    return { text: text.trim(), files }

  function reference(line: string) {
    const normalized = line.replace(/^\[Image attached at: ((?:\/|[A-Za-z]:[\\/])[^\]]+)\]$/, '@image:$1')
    const match = /^(@file|@folder|@image|MEDIA):(.+)$/.exec(normalized)
    if (!match) return
    const kind = match[1]
    const value = match[2].trim()
    const quoted = ['"', "'", '`'].includes(value[0]) && value.at(-1) === value[0]
    const path = quoted ? value.slice(1, -1) : value
    if (!path || path.includes('\0')) return
    const absolute = /^(?:~?\/|[A-Za-z]:[\\/])/.test(path)
    if (!absolute && (kind === 'MEDIA' || path.split('/').includes('..') || /^\w+:/.test(path))) return
    const file = attachmentOf(path)
    if (kind === '@folder') file.mime = 'inode/directory'
    if (kind === '@image' && !file.mime.startsWith('image/')) return
    return file
  }
  const omit: { start: number; end: number; placeholder: boolean }[] = []
  let hasReference = false
  for (const { raw, start, end, literal } of requestLines(text)) {
    if (literal) continue
    if (raw === '--- Attached Context ---') {
      // Direct legacy callers can supply an expanded reference instead of
      // a separate file line. A bare heading alone can be ordinary prose.
      if (!hasReference) {
        const first = /^\s*(@(?:file|image|folder):(?:`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+))/.exec(
          text.slice(end),
        )
        if (!first) continue
        const file = reference(first[1])
        if (file) files.push(file)
      }
      text = text.slice(0, start)
      break
    }
    if (raw.startsWith('@url:')) hasReference = true
    const placeholder = /^\[(?:image|screenshot(?: detail=(?:low|high|auto))?)\]$/.test(raw.trim())
    if (!placeholder) {
      const file = reference(raw)
      if (!file) continue
      hasReference = true
      files.push(file)
    }
    omit.push({ start, end, placeholder })
  }
  const hasPhoto = files.some((file) => file.mime.startsWith('image/'))
  let cleaned = '',
    previous = 0
  for (const { start, end, placeholder } of omit) {
    if (placeholder && !hasPhoto) continue
    cleaned += text.slice(previous, start)
    previous = end + 1
  }
  cleaned += text.slice(previous)
  return { text: cleaned.trim(), files }
}
// The path in a link to a file, or undefined for any other link. Windows paths keep their drive:
// C:\Notes\a.md, C:/Notes/a.md or file:///C:/Notes/a.md. Throws when the link is malformed.
export const localLink = (url: string) => /^(?:(?:file:\/\/|sandbox:)?~?\/|[a-z]:(?:[\\/]|%5c))/i.test(url)
export function linkedPath(url: string) {
  if (!localLink(url)) return
  return decodeURIComponent(url.replace(/^(?:file:\/\/|sandbox:)/i, '')).replace(/^\/(?=[a-z]:[\\/])/i, '')
}
export function fileLinks(text: string) {
  const found: Attachment[] = []
  for (const m of text.matchAll(/\[[^\]\n]*\]\(((?:(?:file:\/\/|sandbox:)?~?\/|[A-Za-z]:(?:[\\/]|%5[Cc]))[^)\n]+)\)/g)) {
    try {
      found.push(attachmentOf(linkedPath(m[1])!))
    } catch {
      /* Malformed link. */
    }
  }
  return found
}
export function userReaction(value: unknown) {
  if (!Array.isArray(value)) return undefined
  const selected = reactionList(value)?.find((r) => r.author === 'user')
  return string(selected?.emoji) || undefined
}
const structuredLimit = 512000
function toolInput(args: unknown, fallback: string) {
  const full = Object.keys(record(args)).length
    ? plain(args)
    : typeof args === 'string' && Object.keys(jsonRecord(args)).length
      ? args
      : fallback || plain(args)
  if (full.length <= structuredLimit) return full
  // Formatting a large object for the inspector must not clip an otherwise
  // complete invocation that fits in the structured payload budget.
  const compact = typeof args === 'object' && args ? JSON.stringify(args) : full
  return compact.length <= structuredLimit ? compact : shortResult(full)
}
export function resultMetadata(row: Record<string, unknown>) {
  return displayMetadata(displayMetadata(row.display_metadata).tool_result_metadata)
}

function incomplete(row: Record<string, unknown>, result: string) {
  const data = jsonRecord(result)
  return !!(
    row.truncated ||
    row.content_truncated ||
    data.truncated ||
    data.content_truncated ||
    result.endsWith('… (truncated)')
  )
}
function toolResult(name: string | undefined, text: unknown, raw: unknown, summary?: unknown) {
  // A short display caption can accompany the actual structured result.
  // Keep a complete object or none. Never accept the prefix of an order.
  if (cardTool(name) || name === 'cronjob' || name === 'cronjob_manage') {
    for (const value of [text, raw]) {
      if (!Object.keys(jsonRecord(value)).length) continue
      const wire = typeof value === 'string' ? value : JSON.stringify(value)
      if (wire.length <= structuredLimit) return wire
    }
  }
  return shortResult(text || raw || summary)
}
function exitOf(name: string | undefined, row: Record<string, unknown>, raw: unknown) {
  // A public replacement stands for the whole result, so nothing else is read from it.
  const exit = Object.hasOwn(row, 'display_content')
    ? undefined
    : commandExit(name, typeof raw === 'object' && plain(raw).length <= 20_000 ? undefined : raw)
  return exit ? { exit } : {}
}
// Both the compact display page and its supplemental transcript can carry
// the assistant's physical call position. Consume each position only once.
export function storedQuestionSource(
  row: StoredTranscriptRow | TranscriptMessage,
  sources: Map<string, string>,
) {
  if (row.role === 'user') sources.clear()
  const physical = row.row_id ?? row._row_id
  if (row.role === 'assistant' && physical && Array.isArray(row.tool_calls)) {
    row.tool_calls.forEach((call, index) => {
      const id = string(record(call).id)
      if (id) sources.set(id, 'stored-call-' + physical + '-' + index)
    })
  }
  if (row.role !== 'tool' && row.role !== 'function') return
  const call = string(row.tool_call_id)
  const source = sources.get(call)
  sources.delete(call)
  return source ?? (physical ? 'row:' + physical : undefined)
}

export function toMessages(
  input: (StoredTranscriptRow | TranscriptMessage)[],
  output?: (row: StoredTranscriptRow | TranscriptMessage, value: string) => string | undefined,
  capture?: (row: StoredTranscriptRow | TranscriptMessage) => string | undefined,
  context?: UserContext,
): Message[] {
  const firstUser = context?.firstThreadPage ? input.find((row) => row.role === 'user') : undefined
  const out: Message[] = []
  const questionSources = new Map<string, string>()
  let triggered: Message['update']
  // Turns whose answer the gateway kept for another Bot.
  const toBot = new Set(
    input.flatMap((row) => {
      const meta = displayMetadata(row.display_metadata)
      return meta.bot_reply_withheld === true && typeof meta.silence_admission_id === 'string'
        ? [meta.silence_admission_id]
        : []
    }),
  )
  for (const row of input) {
    const questionSource = storedQuestionSource(row, questionSources)
    if (hiddenMessage(row)) continue
    const time = millis(row.timestamp)
    const text = displayText(row)
    // Stored tool results may have neither a row ID nor output. Different calls can
    // share a timestamp and occupy the same position on separate history pages.
    const isTool = row.role === 'tool' || row.role === 'function'
    const identity = isTool
      ? JSON.stringify([row.tool_call_id, row.name, time, text])
      : text + '-' + row.role + '-' + time
    const id = row.row_id != null ? 'row:' + row.row_id : 'entry:' + hash(identity) + '-' + out.length
    if (row.row_kind === 'compaction') {
      out.push({ role: 'note', id, text: 'Earlier context summarized', result: publicAnswer(text), time })
      continue
    }
    if (isTool && !hiddenBody(row)) {
      const outer = row.name || string(row.tool_name) || undefined
      const input = toolInput(row.args, string(row.context))
      const inner = deferredCard(outer, input)
      const name = inner?.name ?? outer
      const rawResult = Object.hasOwn(row, 'display_content') ? text : (row.result ?? row.content)
      const result = toolResult(name, text, rawResult)
      const args = inner ? toolInput(inner.args, '') : input
      const meta = resultMetadata(row)
      const clipped = incomplete(row, result)
      const code = record(row).compact_exit_code
      const compactExit = (name === 'terminal' || name === 'execute_code') && !result && !clipped &&
        !Object.hasOwn(row, 'display_content') && !row.display_payload_ref &&
        typeof code === 'number' && Number.isSafeInteger(code) && row.is_error === (code !== 0)
        ? code : undefined
      const unknown = connectorOutcomeUnknown({ name, args }, row, result, row.result ?? row.content)
      const unverifiedOrder =
        name === 'order_card' &&
        (row.display_payload_ref ||
          row.compacted ||
          row.active === 0 ||
          row.active === false ||
          conflictingOrderResult(result, row.content, row.result))
      out.push({
        id,
        role: 'tool',
        time,
        name,
        ...(inner ? { deferredTool: true } : {}),
        text: row.labels?.[0]?.text || toolTitle(name),
        args,
        result,
        ...displayExtras(name, { ...row, inline_diff: row.inline_diff ?? meta.inline_diff }),
        ...(capture ? { screenCapture: capture(row) } : {}),
        ...(output ? { outputToken: output(row, plain(text || rawResult)) } : {}),
        ...(clipped ? { partialOutput: true } : {}),
        ...(compactExit === undefined ? exitOf(name, row, rawResult) : { exit: { code: compactExit } }),
        ...(string(row.admission_id) ? { run: string(row.admission_id) } : {}),
        ...(questionSource && (name === 'clarify' || name === 'ask_to_act') ? { questionSource } : {}),
        callId: string(row.tool_call_id) || undefined,
        toolFailed:
          unknown ||
          toolError(row.is_error, result) ||
          toolError(false, row.result ?? row.content) ||
          !!meta.error ||
          meta.is_error === true,
        ...(unknown ? { outcomeUnknown: true } : {}),
        // A projected call can have input but no result or success bit. Do
        // not turn that into a successful operation while restoring history.
        ...(!result &&
        row.tool_call_id &&
        !clipped &&
        !row.display_payload_ref &&
        (row.is_error == null || (name === 'order_card' && row.is_error === false))
          ? { outcomeUnavailable: true }
          : {}),
        protectedTurn: !!(
          Object.hasOwn(row, 'display_content') ||
          row.archived ||
          row.compacted ||
          row.active === 0 ||
          row.active === false ||
          row.display_payload_ref ||
          unverifiedOrder ||
          clipped ||
          args.endsWith('… (truncated)')
        ),
        durationSeconds: typeof row.duration_s === 'number' ? row.duration_s : undefined,
      })
      continue
    }
    const projectionContext =
      row === firstUser ? context : context?.submitted ? { submitted: context.submitted } : undefined
    const mixed = mixedQueue(row, text, projectionContext)
    if (mixed) {
      // Keep one physical user identity and its attachments. Synthetic notices
      // have stable child identities, never a storage-row span of their own.
      const person = visibleRow(row, text, projectionContext)!
      out.push({
        ...person,
        ...extractFiles(mixed.words, true),
        id,
        time,
        protectedTurn: true,
        ...(string(row.admission_id) ? { run: string(row.admission_id) } : {}),
        ...rowReactions(row),
      })
      mixed.notes.forEach((text, index) => {
        const notice = visibleRow({ role: 'user', display_kind: 'internal_notification' }, text)
        if (notice)
          out.push({
            ...notice,
            id: id + ':mixed:' + index,
            time,
            ...(string(row.admission_id) ? { run: string(row.admission_id) } : {}),
          })
      })
      triggered = undefined
      continue
    }
    const visible = visibleRow(row, text, projectionContext)
    // A job posted as a request can wake the Bot without delivering a report.
    // Tool steps between the trigger and its answer do not end that turn.
    if (row.role === 'user') triggered = visible?.update?.kind === 'job' ? visible.update : undefined
    else if (
      triggered &&
      row.role === 'assistant' &&
      !(Array.isArray(row.tool_calls) && row.tool_calls.length)
    ) {
      if (!text.trim() || silentRun(text)) triggered.silent = true
      triggered = undefined
    }
    const commentary = publicCommentary(row)
    if (commentary && commentary.replace(spaces, ' ') !== visible?.text.trim().replace(spaces, ' ')) {
      const words = assistantMedia(commentary).text.trim()
      if (words)
        out.push({
          id: id + ':commentary',
          role: 'assistant',
          time,
          text: words,
          commentary: true,
          run: string(row.admission_id) || undefined,
        })
    }
    if (!visible) continue
    const parts =
      visible.role === 'note' || visible.role === 'error' || visible.voiceTitle
        ? { text: visible.text, files: [] }
        : extractFiles(visible.text, visible.role === 'user')
    if (!parts.text && !parts.files.length) continue
    out.push({
      ...(row.role === 'assistant' &&
        toBot.has(String(displayMetadata(row.display_metadata).silence_admission_id)) && { forBot: true }),
      id,
      time,
      ...visible,
      ...parts,
      ...(string(row.admission_id) ? { run: string(row.admission_id) } : {}),
      ...(row.archived || row.truncated ? { protectedTurn: true } : {}),
      ...rowReactions(row),
    })
  }
  return out
}
export function shortResult(v: unknown) {
  const str = plain(v)
  return str.length > 24000 ? str.slice(0, 24000) + '\n… (truncated)' : str
}
// An unknown execution is still owned by Hermes. Never copy its text into a draft or a queue row.
export function interruptedReply(pending: unknown[]): Thread['interruptedReply'] {
  for (const item of pending) {
    const row = record(item)
    if (row.status !== 'unknown') continue
    const generation = row.execution_generation
    const admission = string(row.admission_id)
    if (!admission || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0)
      return
    return { admission, generation, detached: row.detached_hold != null }
  }
}
export function questionOf(p: CanonicalPendingPrompt): Question {
  return presentQuestion(
    {
      id: p.prompt_id,
      restored: p.restored || undefined,
      generation: p.execution_generation,
      type: p.kind,
      title: p.question || p.description || (p.kind === 'clarify' ? 'Question' : 'Allow this action?'),
      detail: [p.command, p.edit ? plain(p.edit) : undefined].filter(Boolean).join('\n') || undefined,
      expiresAt: promptDeadline(record(p)),
      choices: p.choices,
      multi: p.kind === 'clarify' && p.multi_select === true,
      recommended: string(record(p).recommended ?? record(p).recommended_choice) || undefined,
    },
    record(p),
  )
}
export function mergeMessages(older: Message[], newer: Message[]) {
  const ids = new Set(newer.map((r) => r.id))
  return [...older.filter((r) => !ids.has(r.id)), ...newer]
}
export const emptyThread = (profile: string, requested?: string): Thread => ({
  profile,
  requested,
  rows: [],
  queued: [],
  generation: 0,
  prompts: [],
  running: false,
  draft: '',
  files: [],
})
export function updateQuestion(chat: Thread, request: Question) {
  const q = withToolExplanation(request, chat.rows, chat.turn?.id)
  const index = chat.prompts.findIndex(
    (p) =>
      (p.id === q.id && p.rpc === q.rpc) ||
      (q.approvalId && p.approvalId === q.approvalId && p.generation === q.generation),
  )
  return {
    ...chat,
    prompts:
      index < 0 ? [...chat.prompts, q] : chat.prompts.with(index, restoreQuestion(chat.prompts[index], q)),
  }
}

// Hermes publishes a completion for a cancelled queue entry, even while a
// different reply is streaming. Its pending snapshot may arrive first.
export function queueCancellation(chat: Thread, event: Extract<DesktopEvent, { kind: 'chat' }>) {
  if (event.type !== 'message.complete' || !['cancelled', 'canceled'].includes(string(event.payload.outcome)))
    return undefined
  const id = event.run || string(event.payload.admission_id)
  if (!id || id === chat.turn?.id) return undefined
  if (
    event.generation == null ||
    chat.queued.some((q) => q.admission_id === id) ||
    chat.rows.some((m) => m.run === id && m.delivery === 'queued')
  )
    return id
}

const thoughtOnly = (m: Message) => m.role === 'assistant' && !!m.thought && !m.text && !m.files?.length

// A voice record asks its Bot for silence. Hermes can put its own notice, in the person's language, where the
// Bot wrote only a silence marker. With no answer streamed and no tool used, those words are not the Bot's.
export function noticeForSilence(chat: Thread, event: Extract<DesktopEvent, { kind: 'chat' }>) {
  const { type, payload: p, run } = event
  if (
    type !== 'message.complete' ||
    p.error ||
    p.unsaved ||
    ['error', 'interrupted'].includes(string(p.status))
  )
    return false
  const asked = chat.rows.findLastIndex((m) => m.role === 'user' && m.delivery !== 'queued')
  const prompt = chat.rows[asked]
  if (!prompt?.voiceTitle) return false
  // A record read back from the saved chat can have only its row to say which turn it began.
  const own = prompt.run ? prompt.run === run : prompt.id === 'row:' + record(p.persisted_turn).user_row_id
  return (
    own &&
    !!responseText(displayText(p)).trim() &&
    !chat.rows.slice(asked + 1).some((m) => m.role === 'tool' || (m.role === 'assistant' && !thoughtOnly(m)))
  )
}

export function canCancelQueuedMessage(
  chat: Thread | undefined,
  admissionId: string | undefined,
  readOnly?: boolean,
) {
  if (
    !chat ||
    readOnly ||
    chat.readonly ||
    chat.cachedAt ||
    !chat.sid ||
    !admissionId ||
    admissionId === chat.turn?.id
  )
    return false
  const row = chat.queued.find((q) => q.admission_id === admissionId)
  return !!row && row.status === 'queued' && row.steering !== true
}

export function withoutQueuedMessage(chat: Thread, id: string): Thread {
  return {
    ...chat,
    queued: chat.queued.filter((q) => q.admission_id !== id),
    rows: chat.rows.filter((m) => !(m.run === id && m.delivery === 'queued')),
  }
}

type ChatEvent = Extract<DesktopEvent, { kind: 'chat' }>

export const isStreamDelta = (ev: DesktopEvent): ev is ChatEvent =>
  ev.kind === 'chat' &&
  (ev.type === 'message.delta' || ev.type === 'thinking.delta' || ev.type === 'reasoning.delta')

/** Only HQ's own Bots send the words themselves, and only new ones. Hermes leaves them out before they reach a window. */
const liveThought = (p: Record<string, unknown>) => typeof p.text === 'string' && !!p.text && !hiddenBody(p)

// Hold only the fields used by eventIn. A small public delta can accompany
// an arbitrarily large private provider payload or reasoning trace.
export function streamDelta(event: ChatEvent): ChatEvent {
  const p = event.payload
  const payload = hiddenBody(p)
    ? { display_kind: 'hidden' }
    : event.type === 'message.delta'
      ? {
          text: displayText(p),
          replace: p.replace === true,
          offset: typeof p.offset === 'number' ? p.offset : undefined,
          segment: typeof p.segment === 'number' ? p.segment : undefined,
          phase: commentary(p) ? 'commentary' : undefined,
          ...(p.risk || p.redacted || p.protectedTurn || p.author || p.display_metadata
            ? { deferSpeech: true }
            : {}),
        }
      : event.type === 'thinking.delta'
        ? { text: typeof p.text === 'string' ? p.text : '' }
        : liveThought(p)
          ? { text: p.text, replace: p.replace === true }
          : {}
  return { ...event, payload }
}

export class DeferredChat {
  events: DesktopEvent[] = []
  overflow = false
  private chars = 0
  destination?: Pick<ChatEvent, 'profile' | 'sid'>
  push(event: DesktopEvent) {
    if (event.kind === 'chat' && event.type === 'session.replay_gap') {
      this.overflow = true
      this.destination = { profile: event.profile, sid: event.sid }
      this.events = this.events.filter((e) => !isStreamDelta(e))
      return
    }
    if (isStreamDelta(event)) {
      if (this.overflow) return
      // Charge each entry for its envelope as well as its content so even
      // empty deltas are bounded. Do not merge across an unseen resume fence.
      this.chars += 128 + (typeof event.payload.text === 'string' ? event.payload.text.length : 0)
      if (this.chars > 2 * 1024 * 1024) {
        // A truncated delta stream is not a valid transcript. Retain control
        // events and receipts in order, then ask for the authoritative page.
        this.overflow = true
        this.destination = { profile: event.profile, sid: event.sid }
        this.events = this.events.filter((e) => !isStreamDelta(e))
        return
      }
    }
    this.events.push(event)
  }
}

// Join only consecutive public appends with the same replay and segment
// identity. Keep the first sequence for the bubble id and the last as cursor.
// Overlap with the previous frame is resolved once by eventIn, in UTF-16.
export function streamEvents(chat: Thread, events: ChatEvent[], now = Date.now()) {
  for (let i = 0; i < events.length; i++) {
    const first = events[i]
    const p = first.payload
    if ((first.type === 'reasoning.delta' && !liveThought(p)) || first.type === 'thinking.delta') {
      let curSeq = chat.seq
      let curEpoch = chat.epoch
      let curGen = chat.generation
      let best: ChatEvent | undefined
      let end = i
      for (
        ;
        end < events.length &&
        events[end].type === first.type &&
        !(first.type === 'reasoning.delta' && liveThought(events[end].payload)) &&
        events[end].epoch === first.epoch &&
        events[end].profile === first.profile &&
        events[end].sid === first.sid;
        end++
      ) {
        const ev = events[end]
        if (ev.seq != null && curSeq != null && curEpoch === ev.epoch && ev.seq <= curSeq) continue
        if (ev.generation != null && curGen > ev.generation && ev.epoch === curEpoch) continue
        curSeq = ev.seq ?? curSeq
        curEpoch = ev.epoch ?? curEpoch
        curGen = ev.generation ?? curGen
        best = ev
      }
      if (best) {
        chat = eventIn(chat, { ...best, seq: curSeq, epoch: curEpoch, generation: curGen }, now)
      }
      i = end - 1
      continue
    }
    if (
      first.type !== 'message.delta' ||
      hiddenBody(p) ||
      (chat.streamId && chat.rows[waitingFrom(chat.rows) - 1]?.id !== chat.streamId) ||
      (first.seq != null && chat.seq != null && first.epoch === chat.epoch && first.seq <= chat.seq)
    ) {
      chat = eventIn(chat, first, now)
      continue
    }
    let text = displayText(p)
    let end = i
    while (text && end + 1 < events.length) {
      const next = events[end + 1]
      const q = next.payload
      const seq = events[end].seq
      if (
        next.type !== first.type ||
        next.profile !== first.profile ||
        next.sid !== first.sid ||
        next.epoch !== first.epoch ||
        next.run !== first.run ||
        next.generation !== first.generation ||
        next.seq !== (seq == null ? undefined : seq + 1) ||
        q.replace ||
        q.segment !== p.segment ||
        q.phase !== p.phase ||
        q.deferSpeech !== p.deferSpeech ||
        hiddenBody(q)
      )
        break
      if (p.offset != null || q.offset != null) {
        if (
          typeof p.offset !== 'number' ||
          !Number.isSafeInteger(p.offset) ||
          p.offset < 0 ||
          q.offset !== p.offset + text.length
        )
          break
      }
      const append = displayText(q)
      if (!append) break
      text += append
      end++
    }
    const next = eventIn(
      chat,
      end === i ? first : { ...first, payload: { ...p, display_content: text } },
      now,
    )
    chat = next !== chat && end > i && events[end].seq != null ? { ...next, seq: events[end].seq } : next
    i = end
  }
  return chat
}

/** Thinking of one of HQ's own Bots that has no words below it yet. */
function thinkingRow(rows: Message[], run?: string) {
  const last = rows[waitingFrom(rows) - 1]
  return last && thoughtOnly(last) && (!run || last.run === run) ? last : undefined
}

// Only the owning profile and session call this reducer. A reconnect may replay
// part of a segment, including its last few UTF-16 code units.
export function eventIn(
  chat: Thread,
  event: Extract<DesktopEvent, { kind: 'chat' }>,
  now = Date.now(),
): Thread {
  const { type, payload: p, seq, run } = event
  if (seq != null && chat.seq != null && chat.epoch === event.epoch && seq <= chat.seq) return chat
  if (event.generation != null && chat.generation > event.generation && event.epoch === chat.epoch)
    return chat
  if ((type === 'reasoning.delta' && !liveThought(p)) || type === 'thinking.delta') {
    const nextSeq = seq ?? chat.seq
    const nextEpoch = event.epoch ?? chat.epoch
    const nextGen = event.generation ?? chat.generation
    const nextWait = type === 'reasoning.delta' ? undefined : chat.running ? providerWait(p.text) : chat.waitingReason
    const nextThinking =
      type === 'reasoning.delta' && chat.running ? (chat.thinkingSince ?? now) : chat.thinkingSince
    const recentActivity =
      chat.lastActivityAt === now || (chat.lastActivityAt != null && now - chat.lastActivityAt < 1000)
    if (
      nextSeq === chat.seq &&
      nextEpoch === chat.epoch &&
      nextGen === chat.generation &&
      nextWait === chat.waitingReason &&
      nextThinking === chat.thinkingSince &&
      recentActivity
    )
      return chat
  }
  let next = {
    ...chat,
    lastActivityAt: now,
    seq: seq ?? chat.seq,
    epoch: event.epoch ?? chat.epoch,
    generation: event.generation ?? chat.generation,
  }
  const cancelled = queueCancellation(chat, event)
  if (cancelled) return withoutQueuedMessage(next, cancelled)
  // A previously stored receipt can be delivered again under a fresh sequence.
  // It cannot settle the next admission or dismiss that admission's request.
  if (type === 'message.complete') {
    const active = chat.segmentBuffer?.run ?? chat.turn?.id
    const saved = record(p.persisted_turn).final_assistant_row_id
    if (
      active &&
      active !== run &&
      typeof saved === 'number' &&
      chat.rows.some(
        (m) => m.role === 'assistant' && !m.pending && m.id === 'row:' + saved && m.run !== active,
      )
    )
      return chat
  }
  const suggestion = trackSuggestion(chat.suggestion, type, p, chat.rows)
  if (suggestion !== chat.suggestion) next.suggestion = suggestion
  if (type === 'prompt.suggestion') return next
  if (type === 'reply.checked') {
    next.rows = next.rows.flatMap((m) =>
      m.replyCheck !== run
        ? [m]
        : p.withheld === true
          ? []
          : toMessages([{ ...p, role: 'assistant' }]).map((checked) => ({
              ...checked,
              id: m.id,
              time: m.time,
              run,
            })),
    )
    return next
  }
  if (type.startsWith('subagent.')) {
    next.helpers = helperEvent(chat.helpers ?? [], type, p, now)
    return next
  }
  if (type === 'openclaw.progress') {
    if (p.cleared === true) next.todos = undefined
    else if (Array.isArray(p.todos) && typeof p.revision === 'number') {
      const progress = {
        revision: p.revision,
        todos: p.todos.map(record),
        markdown: string(p.markdown),
        updatedAt: millis(p.updatedAt),
      }
      next.todos = progress
    }
    next.todoRun = undefined
    return next
  }
  const id = type + '-' + (run ?? now) + '-' + (seq ?? next.rows.length)
  const replace = (msg: Message) => {
    const i = next.rows.findIndex((r) => r.id === msg.id)
    if (i !== -1) return void (next.rows = next.rows.with(i, msg))
    // A reply goes on above the messages its Bot has not taken up yet.
    const at = waitingFrom(next.rows)
    next.rows = at === next.rows.length ? [...next.rows, msg] : next.rows.toSpliced(at, 0, msg)
  }
  const stream = next.streamId ? next.rows.find((m) => m.id === next.streamId) : undefined
  if (
    (type === 'todo.updated' || type === 'tool.complete') &&
    Array.isArray(p.todos) &&
    typeof p.revision === 'number' &&
    p.revision >= (chat.todos?.revision ?? 0)
  ) {
    next.todos = { revision: p.revision, todos: p.todos.map(record) }
    next.todoRun = run ?? next.turn?.id
  }
  if (endsWait.has(type)) next.waitingReason = undefined
  if (endsThinking.has(type) && next.thinkingSince != null) {
    next.thinkingMs = (next.thinkingMs ?? 0) + Math.max(0, now - next.thinkingSince)
    next.thinkingSince = undefined
  }
  switch (type) {
    case 'thinking.delta':
      if (next.running) next.waitingReason = providerWait(p.text)
      break
    case 'reasoning.delta':
      if (next.running) next.thinkingSince ??= now
      if (liveThought(p)) {
        // Thinking in the middle of a step stands above that step, as it does when the chat is opened again.
        const open = stream ?? thinkingRow(next.rows, run)
        replace({
          ...(open ?? { role: 'assistant', id, run, text: '', time: now }),
          thought: (p.replace === true ? '' : (open?.thought ?? '')) + p.text,
        })
      }
      break
    case 'tool.generating':
      if (next.running) next.waitingReason = 'Preparing a tool…'
      break
    case 'tool.output_risk': {
      const warning = outputRisk(p)
      const tool = string(p.tool_id)
      const old =
        tool && next.rows.findLast((m) => m.role === 'tool' && m.callId === tool && (!run || run === m.run))
      if (old && warning) replace({ ...old, outputWarning: warning })
      break
    }
    case 'status.update': {
      if (p.kind === 'compacting' || p.kind === 'compressing') next.compacting = true
      if (p.kind === 'compacted' || p.kind === 'ready') next.compacting = false
      const network = hiddenBody(p) ? undefined : networkState(p.text)
      if (network === 'waiting' && next.running) next.waitingReason = networkWait
      if (network === 'over' && next.waitingReason === networkWait) next.waitingReason = undefined
      const text = hiddenBody(p) || network ? '' : fallbackText(p)
      if (
        text &&
        !next.rows
          .slice(-12)
          .some(
            (m) =>
              m.role === 'note' && m.text === text && Math.floor(m.time / 1000) === Math.floor(now / 1000),
          )
      )
        replace({ id, role: 'note', run, text, time: now, protectedTurn: true })
      break
    }
    case 'plugin.card': {
      if (hiddenBody(p)) break
      const text = responseText(displayText(p))
      if (!text && Object.hasOwn(p, 'display_content')) break
      const projected = visibleRow(
        { role: 'system', display_kind: 'plugin_card', display_metadata: { ...p, display_text: text } },
        '',
      )
      if (projected)
        replace({
          ...projected,
          id: string(p.card_id) ? 'plugin:' + JSON.stringify([p.plugin_id, p.card_id]) : id,
          run,
          time: now,
        })
      break
    }
    case 'notice': {
      if (hiddenBody(p)) break
      const text = responseText(displayText(p, string(p.message))).trim()
      if (text) replace({ role: 'note', text, id, time: now, run, protectedTurn: true })
      break
    }
    case 'notification.show':
    case 'notification.clear': {
      const key = string(p.key || p.id) || id
      const notices = (next.attention ?? []).filter((n) => n.key !== key && (!n.until || n.until > now))
      const text = hiddenBody(p) ? '' : responseText(displayText(p)).trim().slice(0, 500)
      if (type === 'notification.show' && text) {
        const ttl = typeof p.ttl_ms === 'number' ? p.ttl_ms : p.kind === 'ttl' ? 6000 : 0
        notices.push({
          key,
          text,
          level: string(p.level),
          detail: Object.hasOwn(p, 'display_content') ? '' : responseText(string(p.detail)).slice(0, 6000),
          until: ttl > 0 ? now + Math.min(ttl, 86400000) : undefined,
        })
      }
      next.attention = notices.slice(-8)
      break
    }
    case 'reasoning.available': {
      if (next.running) next.pendingThought = hiddenBody(p) ? undefined : readableThought(displayText(p))
      break
    }
    case 'message.taken': {
      next.rows = takenUp(next.rows, p.runs)
      // What was said so far is finished, also when the Bot has nothing to add.
      if (stream) replace({ ...stream, pending: false })
      next.streamId = undefined
      next.segmentBuffer = undefined
      if (next.activity === 'Writing…') next.activity = 'Thinking…'
      break
    }
    case 'message.sent': {
      next.rows = sentIn(next.rows, p.message as Message)
      break
    }
    case 'message.reaction': {
      const target = next.rows.find(
        (m) => m.id === 'row:' + p.row_id || (!!m.reactionRow && m.reactionRow === p.row_id),
      )
      if (target)
        replace({ ...target, reaction: userReaction(p.reactions), reactions: reactionList(p.reactions) })
      break
    }
    case 'session.title': {
      if (string(p.title)) next.title = string(p.title)
      break
    }
    case 'message.start': {
      next.faceResult = undefined
      next.thinkingSince = undefined
      next.thinkingMs = undefined
      next.compacting = false
      next.waitingReason = undefined
      next.pendingThought = undefined
      const mixed = mixedQueue({ ...p, role: 'user' }, displayText(p))
      if (mixed) {
        const projected = toMessages([{ ...p, role: 'user', row_id: undefined }])
        projected.forEach((row, index) =>
          replace({
            ...row,
            id: index ? id + ':mixed:' + (index - 1) : id,
            run,
            time: now,
            protectedTurn: true,
          }),
        )
      } else if (
        (p.display_kind && !['user', 'normal', 'message'].includes(string(p.display_kind))) ||
        botAuthor(p)
      ) {
        const meta = displayMetadata(p.display_metadata)
        const projected = visibleRow(
          {
            ...p,
            role: 'user',
            display_metadata: { ...meta, display_text: p.display_text ?? meta.display_text },
          },
          displayText(p),
        )
        const said =
          projected?.role === 'user' &&
          p.display_kind === 'internal_notification' &&
          !next.rows.some((m) => m.role === 'user' && !!run && m.run === run)
        if (projected && (said || projected.update || projected.author || projected.role === 'note'))
          replace({ ...projected, id, run, time: now, protectedTurn: true })
      }
      if (chat.helpers) next.helpers = chat.helpers.filter((h) => liveHelper(h) || h.draft)
      next.running = true
      next.turn = { id: run || id, since: now }
      next.turnStartedAt = undefined
      next.activity = 'Thinking…'
      next.streamId = undefined
      next.segmentBuffer = undefined
      next.error = undefined
      if (run) {
        next.queued = next.queued.filter((q) => q.admission_id !== run)
        next.rows = startedWith(next.rows, run).map((r) => (r.run === run ? { ...r, delivery: undefined } : r))
      }
      break
    }
    case 'message.delta': {
      if (hiddenBody(p)) break
      const delta = displayText(p)
      if (!delta && p.replace !== true) break
      const segment = typeof p.segment === 'number' ? p.segment : undefined
      const buffer = next.segmentBuffer
      const old =
        buffer &&
        (!run || !buffer.run || run === buffer.run) &&
        (segment === undefined || buffer.segment === segment)
          ? buffer
          : undefined
      if (stream && !old) replace({ ...stream, pending: false })
      // A gateway may revise an already streamed snapshot, including clearing it.
      let source = p.replace === true ? '' : (old?.source ?? '')
      const offset = typeof p.offset === 'number' ? p.offset : source.length
      // A missing span can reverse the meaning of an answer. Only a replacement
      // or an authoritative final body can make this segment trustworthy again.
      const incomplete = p.replace !== true && (old?.incomplete || offset > source.length)
      if (incomplete) source = ''
      else source += delta.slice(Math.max(0, source.length - offset))
      // The words belong under the thinking they came from.
      const thinking = old ? stream : thinkingRow(next.rows, run)
      const current = {
        id: old?.id ?? thinking?.id ?? id,
        source,
        ...(incomplete && { incomplete: true }),
        // A correction or a non-answer segment needs the authoritative final text.
        ...((old?.deferSpeech || p.replace === true || p.deferSpeech === true || commentary(p)) && {
          deferSpeech: true,
        }),
        segment: segment ?? old?.segment,
        run: run ?? old?.run,
        since: old?.since ?? now,
      }
      next.segmentBuffer = current
      const text = assistantMedia(responseText(source, true), true).text
      next.streamId = text.trim() ? current.id : undefined
      if (next.streamId)
        replace({
          role: 'assistant',
          id: current.id,
          text,
          run: current.run,
          segment: current.segment,
          time: current.since,
          pending: true,
          commentary: p.phase === 'commentary',
          ...(thinking?.thought ? { thought: thinking.thought } : {}),
        })
      else if (old && stream?.thought) replace({ ...stream, text: '', pending: false })
      else if (old && stream) next.rows = next.rows.filter((m) => m.id !== stream.id)
      next.activity = next.streamId ? 'Writing…' : 'Thinking…'
      next.running = true
      break
    }
    case 'message.interim': {
      const body = hiddenBody(p, true) ? '' : responseText(displayText(p, next.segmentBuffer?.source), true)
      if (body.trim() && (!p.already_streamed || stream || next.rows[waitingFrom(next.rows) - 1]?.text !== body)) {
        replace({
          role: 'assistant',
          id: stream?.id ?? id,
          ...deliveredFiles(body, p.resolved_files),
          time: stream?.time ?? now,
          run,
          commentary: true,
        })
      } else if (stream && !body.trim()) next.rows = next.rows.filter((m) => m.id !== stream.id)
      next.streamId = undefined
      next.segmentBuffer = undefined
      next.activity = 'Thinking…'
      break
    }
    case 'tool.start':
    case 'tool.progress':
    case 'tool.complete': {
      if (hiddenBody(p)) break
      const active = type === 'tool.start'
      // An admission ID can be missing on a tool event. Keep all calls in
      // this turn together even if a queued message appears between them.
      const turn = next.turn ?? {
        id: run || id,
        since: next.turnStartedAt ?? now,
        ...(!next.turnStartedAt && { joined: true }),
      }
      const call = string(p.tool_id) || string(p.tool_call_id)
      const tid = 'tool:' + turn.id + ':' + (call || id)
      const old = next.rows.find((m) => m.id === tid)
      if (type === 'tool.progress') {
        if (old?.pending) {
          const percent = typeof p.percent === 'number' ? Math.round(p.percent) + '%' : ''
          const progress = [percent, short(string(p.message), 140)].filter(Boolean).join(' · ')
          if (progress) replace({ ...old, progress })
        }
        break
      }
      const outer = string(p.name) || string(p.tool_name)
      const input = toolInput(
        p.args,
        string(p.args_text) || (active ? string(p.preview) || string(p.context) : ''),
      )
      const inner = deferredCard(outer || (old?.deferredTool ? 'tool_call' : ''), input)
      const resume =
        !active &&
        old?.deferredTool &&
        (!outer || outer === 'tool_call') &&
        (!input || input === '{}') &&
        !p.args_text
      const name = inner?.name || (resume ? old?.name : outer) || old?.name || ''
      const args = inner
        ? toolInput(inner.args, '')
        : resume
          ? old?.args || ''
          : toolInput(p.args, string(p.args_text) || old?.args || string(p.preview) || string(p.context))
      const result = Object.hasOwn(p, 'display_content')
        ? toolResult(name, displayText(p), undefined)
        : toolResult(name, p.result_text, p.result, p.summary)
      const label = Array.isArray(p.labels) ? string(p.labels[0]?.text) : ''
      const clipped = incomplete(p, result)
      const meta = resultMetadata(p)
      const unknown = !active && connectorOutcomeUnknown({ name, args }, p, result, p.result)
      replace({
        role: 'tool',
        id: tid,
        run: turn.id,
        time: old?.time ?? now,
        text: refusedTitle(p.is_error === true, result) || label || old?.text || toolTitle(name),
        name,
        ...(inner || resume ? { deferredTool: true } : {}),
        args,
        result,
        ...displayExtras(name, { ...p, inline_diff: p.inline_diff ?? meta.inline_diff }),
        ...(old?.outputWarning ? { outputWarning: old.outputWarning } : {}),
        ...(string(p.screen_capture) ? { screenCapture: string(p.screen_capture) } : {}),
        ...(string(p.output_token) ? { outputToken: string(p.output_token) } : {}),
        ...(clipped ? { partialOutput: true } : {}),
        ...exitOf(name, p, p.result ?? p.result_text),
        protectedTurn: !!(
          old?.protectedTurn ||
          clipped ||
          Object.hasOwn(p, 'display_content') ||
          p.display_payload_ref ||
          args.endsWith('… (truncated)') ||
          (old?.name && cardTool(old.name) && old.name !== name) ||
          (name === 'order_card' && conflictingOrderResult(result, p.result))
        ),
        durationSeconds: typeof p.duration_s === 'number' ? p.duration_s : undefined,
        callId: call || old?.callId,
        ...(unknown ? { outcomeUnknown: true } : {}),
        toolFailed:
          unknown ||
          toolError(p.is_error, result) ||
          toolError(false, p.result) ||
          !!meta.error ||
          meta.is_error === true,
        pending: active,
      })
      // Late receipts may fill a stopped step after the final answer. They
      // do not start a second turn or displace its streaming bubble.
      if (!active && old && !chat.running && !chat.turn) break
      // A parallel call can finish after text has begun. Preserve the
      // streaming bubble and leave the typing row off in that case.
      if (next.segmentBuffer && !active && old) break
      next.segmentBuffer = undefined
      if (stream) replace({ ...stream, pending: false })
      next.turn = turn
      if (next.activity !== 'Stopping…')
        next.activity = active ? name.replaceAll('_', ' ') + '…' : 'Thinking…'
      next.running = true
      next.streamId = undefined
      break
    }
    case 'message.complete':
    case 'error': {
      const raw = displayText(p, p.text == null ? next.segmentBuffer?.source : '')
      const silent = noticeForSilence(chat, event)
      const visible = silent ? undefined : visibleRow({ ...p, role: 'assistant' }, raw)
      const body = visible?.text ?? ''
      // OpenClaw text cannot grant access to a path on this Mac or in Hermes.
      const parts =
        p.openclaw === true
          ? ownTiles(assistantMedia(body).text.trim())
          : deliveredFiles(body, p.resolved_files)
      next.segmentBuffer = undefined
      const end = waitingFrom(next.rows)
      const tail = next.rows[end - 1]
      const last = tail?.role === 'note' && tail.id.endsWith('-unsaved') ? next.rows[end - 2] : tail
      const savedId = record(p.persisted_turn).final_assistant_row_id
      const durableId = typeof savedId === 'number' ? 'row:' + savedId : undefined
      const duplicate =
        (durableId && next.rows.some((m) => m.id === durableId)) ||
        (!stream &&
          last?.role === 'assistant' &&
          !last.pending &&
          !!run &&
          run === last.run &&
          last.text === parts.text &&
          (p.openclaw === true && parts.files.length
            ? parts.files.map((file) => file.path).join() === last.files?.map((file) => file.path).join()
            : !parts.files.length && !last.files?.length) &&
          (!durableId || !last.id.startsWith('row:')))
      if ((parts.text || parts.files.length) && !duplicate) {
        const before = stream ? undefined : thinkingRow(next.rows, run)
        const routing = fallbackNotice({ ...record(p.usage), ...p }, next.model)
        const thought =
          visible?.role === 'assistant'
            ? (visible.thought ?? stream?.thought ?? before?.thought ?? (Object.hasOwn(p, 'display_reasoning') ? undefined : next.pendingThought))
            : undefined
        replace({
          role: 'assistant',
          ...visible,
          ...parts,
          id: stream?.id ?? before?.id ?? id,
          time: stream?.time ?? before?.time ?? now,
          run,
          thought,
          ...(string(p.unsaved) ? { protectedTurn: true } : {}),
          ...(next.thinkingMs && thought
            ? { thoughtSeconds: Math.max(1, Math.round(next.thinkingMs / 1000)) }
            : {}),
          fallback: routing ?? visible?.fallback,
          revealAt:
            !stream &&
            !next.segmentBuffer &&
            !visible?.update &&
            visible?.role === 'assistant' &&
            !parts.files.length
              ? now
              : undefined,
        })
        if (string(p.unsaved) && visible?.role === 'assistant')
          replace({
            role: 'note',
            id: id + '-unsaved',
            time: now,
            run,
            protectedTurn: true,
            text: 'Hermes couldn’t save this reply. Copy it before leaving this chat.',
          })
      } else if (stream?.thought && !silent && !parts.text) replace({ ...stream, text: '', pending: false })
      else if (stream) next.rows = next.rows.filter((m) => m.id !== stream.id)
      // Nobody asked to see what a silent answer was thinking.
      if (silent) next.rows = next.rows.filter((m) => !thoughtOnly(m) || m.run !== run)
      next.pendingThought = undefined
      next.thinkingMs = undefined
      next.thinkingSince = undefined
      next.compacting = false
      next.waitingReason = undefined
      if (p.reply_check === 'failed' && run)
        replace({
          role: 'note',
          id: id + '-check',
          time: now,
          run,
          replyCheck: run,
          text: 'Couldn’t check this reply.',
        })
      if ((type === 'error' || p.status === 'error' || p.error) && visible?.role !== 'error') {
        const why =
          publicAnswer(
            hiddenBody(p) ? '' : string(p.error) || string(p.message) || string(p.failure_reason),
          ).trim() || 'Hermes could not finish this reply.'
        if (why !== parts.text)
          replace({
            role: 'error',
            id: id + '-error',
            text: why,
            time: now,
            run,
            protectedTurn: true,
            recovery: recoveryKind(why),
          })
        else if (parts.text)
          replace({
            role: 'error',
            id: stream?.id ?? id,
            text: why,
            time: now,
            run,
            protectedTurn: true,
            recovery: recoveryKind(why),
          })
      }
      const failed = type === 'error' || p.status === 'error' || !!p.error || visible?.role === 'error'
      if (
        !duplicate &&
        p.status !== 'interrupted' &&
        !visible?.update &&
        (failed || (chat.running && visible?.role === 'assistant' && (parts.text || parts.files.length)))
      ) {
        next.faceResult = { state: failed ? 'failure' : 'success', until: now + 2200 }
      }
      if (p.status === 'interrupted')
        replace({ role: 'note', id: id + '-stopped', text: 'Stopped', time: now })
      const turn = next.turn
      const first =
        turn &&
        next.rows.find(
          (r) =>
            r.role === 'tool' &&
            r.run === turn.id &&
            (r.toolFailed || !['todo', 'todo_list', 'react_to_message'].includes(r.name || '')),
        )
      if (turn && first)
        replace({ ...first, workSeconds: Math.max(0, Math.floor((now - turn.since) / 1000)) })
      next.turn = undefined
      next.turnStartedAt = undefined
      next.rows = next.rows.map((r) => {
        if (!r.pending) return r
        if (r.role === 'tool')
          return {
            ...r,
            pending: false,
            progress: undefined,
            stopped: true,
          }
        return { ...r, pending: false }
      })
      // Use the real row ids as soon as the transaction is durable. Reactions,
      // bookmarks, paging and the next session resume then all address the same rows.
      const saved = record(p.persisted_turn)
      const durable = (role: 'user' | 'assistant', rowId: unknown) => {
        if (typeof rowId !== 'number' || !Number.isSafeInteger(rowId)) return
        const key = 'row:' + rowId
        if (next.rows.some((r) => r.id === key)) return
        const i = next.rows.findLastIndex(
          (r) =>
            r.role === role &&
            !r.id.startsWith('row:') &&
            (run
              ? r.run === run
              : role === 'assistant'
                ? r.id === (stream?.id ?? id)
                : r.id === saved.submission_id),
        )
        if (i >= 0) next.rows = next.rows.with(i, { ...next.rows[i], id: key })
      }
      durable('user', saved.user_row_id)
      if (parts.text || parts.files.length) durable('assistant', saved.final_assistant_row_id)
      next.streamId = undefined
      next.running = false
      next.activity = undefined
      next.prompts = []
      // A complete report replaces the last one. A clock sent beside it still counts.
      const warm = [record(p.usage).cache_warm_until, p.cache_warm_until, p.prompt_cache_warm_until].find(
        (at) => typeof at === 'number' && Number.isFinite(at),
      )
      if (p.usage || warm !== undefined)
        next.usage = {
          ...(p.usage ? record(p.usage) : next.usage),
          ...(warm !== undefined && { cache_warm_until: warm as number }),
        }
      break
    }
    case 'approval.request':
    case 'clarify.request': {
      const q = questionOf({
        ...p,
        prompt_id: string(p.prompt_id) || string(p.request_id),
        kind: type === 'approval.request' ? 'approval' : 'clarify',
        ...(type === 'approval.request' && !p.approval_kind && p.kind !== 'approval'
          ? { approval_kind: p.kind as CanonicalPendingPrompt['approval_kind'] }
          : {}),
        execution_generation: next.generation,
        choices:
          p.choices === undefined && type === 'approval.request'
            ? ['once', 'deny']
            : Array.isArray(p.choices)
              ? p.choices
              : [],
      })
      if (q.type === 'approval' && typeof p.approvalFrame === 'string') {
        q.frame = p.approvalFrame
        q.approvalSent = p.approvalSent === true
      }
      return updateQuestion(next, q)
    }
    case 'approval.settled':
    case 'clarify.settled':
    case 'request.cancel':
      {
        const id = string(p.prompt_id ?? p.request_id ?? p.id)
        const old = next.prompts.find(
          (q) => q.id === id || (type === 'approval.settled' && q.approvalId === id),
        )
        next.prompts = next.prompts.filter((q) => q !== old)
        const linked = Array.isArray(p.connected)
          ? p.connected.filter((name) => typeof name === 'string')
          : []
        if (old?.type === 'connection' && linked.length)
          replace({
            id: promptReceiptId(old),
            role: 'note',
            time: now,
            protectedTurn: true,
            text: linked.join(', ') + ' connected',
          })
        if (old && (old.type === 'approval' || old.type === 'clarify')) {
          const expired =
            !!(old.expiresAt && old.expiresAt <= now) || p.status === 'expired' || p.status === 'timed_out'
          const closed = type === 'request.cancel' || p.status === 'cancelled'
          const timedOut = type === 'request.cancel' && p.reason === 'timeout'
          replace({
            id: promptReceiptId(old),
            role: 'note',
            time: now,
            protectedTurn: true,
            ...(timedOut && old.rpc && old.approvalId && old.approval?.rule
              ? { expiredRule: { request: old.approvalId, keys: old.approval.rule } }
              : {}),
            text:
              p.replied === true
                ? 'You replied instead'
                : expired || timedOut
                ? 'Request expired'
                : closed
                  ? 'Request closed'
                  : old.type === 'approval'
                    ? 'Approval resolved'
                    : 'Answered on another device',
          })
        }
      }
      break
    case 'session.info': {
      // The first chat has no previous resume snapshot. Only a session
      // revision can authorize a reviewed change, never a todo revision.
      if (
        typeof p.revision === 'number' &&
        Number.isSafeInteger(p.revision) &&
        p.revision >= 0 &&
        (chat.epoch !== event.epoch || p.revision >= (chat.revision ?? 0))
      )
        next.revision = p.revision
      const pending = p.pending_submissions ?? p.pending
      if (Array.isArray(pending)) {
        next.interruptedReply = interruptedReply(pending)
        next.queued = pending.filter((q) => q.status === 'queued' && q.display_kind !== 'hidden')
      }
      if (typeof p.queue_held === 'boolean') next.held = p.queue_held
      if (typeof p.running === 'boolean') {
        next.running = p.running
        if (!p.running) {
          next.waitingReason = undefined
          next.thinkingSince = undefined
          next.thinkingMs = undefined
          next.pendingThought = undefined
          next.compacting = false
        }
        if (!p.running && next.turn) {
          next.rows = next.rows.map((m) =>
            m.role === 'tool' && m.pending && m.run === next.turn?.id
              ? { ...m, pending: false, stopped: true, progress: undefined }
              : m,
          )
          next.turn = undefined
          next.activity = undefined
          next.streamId = undefined
          next.segmentBuffer = undefined
          next.pendingThought = undefined
          next.waitingReason = undefined
        }
      }
      if (p.model) next.model = string(p.model)
      if (p.provider) next.provider = string(p.provider)
      if (typeof p.reasoning_effort === 'string') next.reasoning = p.reasoning_effort
      if (typeof p.service_tier === 'string') next.tier = p.service_tier
      if (typeof p.approval_mode === 'string') next.approvalMode = p.approval_mode
      if (typeof p.yolo === 'boolean') next.fullAccess = p.yolo
      if (typeof p.context_length === 'number' && p.context_length > 0) next.contextLength = p.context_length
      break
    }
  }
  return next
}
