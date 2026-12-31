import type { Thread, Message } from './types'
import { maxChatFiles } from './attachmentLimit'

// Never let a delayed recording send somebody else's draft, a queued message,
// or a turn in a different session that reused the main chat's key.
// `queue` is for a chat that can hold it behind the reply that runs now, as on iPhone.
// HQ's own Bots take a recording at any moment, so for them it is 'always'.
export type MemoWait = boolean | 'always'
export function canSendMemo(t: Thread | undefined, online: boolean, queue: MemoWait = false) {
  const always = queue === 'always'
  return (
    !!t &&
    online &&
    !t.draft &&
    !t.files.length &&
    !t.links?.length &&
    !t.quoted &&
    (always || !t.submitting) &&
    (queue || !t.running) &&
    !t.loading &&
    (always || !t.prompts.length) &&
    (queue || !t.queued.length) &&
    (queue || !t.held) &&
    !t.error &&
    !t.readonly &&
    !t.archived &&
    !t.promptDisconnected &&
    (always || !t.rows?.some((row) => row.delivery && !(queue && row.delivery === 'queued'))) &&
    !t.branch &&
    !t.cachedAt
  )
}
/** Typed words, attachments, links and a quoted reply already in the draft go out with the memo, in one message.
 * A chat command never does. */
export function canSendWithMemo(t: Thread | undefined, online: boolean, queue: MemoWait = false) {
  return !!t && !t.draft.trimStart().startsWith('/') && t.files.length < maxChatFiles &&
    !t.files.some((file) => file.memo || file.missing) &&
    canSendMemo({ ...t, draft: '', files: [], links: undefined, quoted: undefined }, online, queue)
}
export type Memo = { transcript: string; seconds?: number; wave?: number[] }
export const maxMemoSeconds = 600
export const missingWords = '(unavailable)'
export const noSpeech = '(No speech detected)'
export const offWords = '(unavailable: speech-to-text is off on the gateway)'
export const memoFallback = 'Voice memo (no transcript)'

export function messageWords(message: Pick<Message, 'role' | 'files' | 'text'>) {
  const memo = message.role === 'user' ? message.files?.find((file) => file.memo)?.memo : undefined
  if (!memo) return message.text
  const said = memo.transcript
  const text = said && said !== offWords && said !== missingWords ? said : ''
  return [text, message.text].filter(Boolean).join('\n\n') || memoFallback
}
// The original recording still belongs to the send, including retry and edit.
// In chat and its offline copy only the words and unrelated files are visible.
export function memoAsText(message: Message): Message {
  if (message.role !== 'user' || !message.files?.some((file) => file.memo)) return message
  return { ...message, isVoiceMemo: true, text: messageWords(message), files: message.files.filter((file) => !file.memo) }
}
export function memoWords(text: string) {
  return text
    .replace(/[\r\n\u0000-\u001F\u2028\u2029]+/g, ' ')
    .trim()
    .slice(0, 40000)
}
export function memoPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length <= 8192 &&
    /^(?:\/[^\\]*|[a-z]:[\\/].*)\.(?:wav|m4a|mp3|aac|ogg|opus|flac|aiff|caf)$/i.test(path) &&
    !/["\u0000-\u001f]/.test(path) &&
    !path.split(/[\\/]/).includes('..')
  )
}
export function memoReference(path: string, transcript: string) {
  if (!memoPath(path)) throw Error('Hermes could not confirm the voice memo location. Try sending again.')
  return 'MEDIA:"' + path + '"\n\nVoice memo transcript: ' + (memoWords(transcript) || noSpeech)
}
export function parseMemo(text: string) {
  const header = /^\s*MEDIA:"([^"\r\n]+)"[ \t]*(?:\r?\n|$)/.exec(text)
  if (!header || !memoPath(header[1])) return
  const rest = text.slice(header[0].length).trimStart()
  const said = /^Voice memo transcript: ([^\r\n]*)/.exec(rest)
  return {
    path: header[1],
    transcript: said ? memoWords(said[1]) : '',
    rest: rest.slice(said?.[0].length ?? 0).trim(),
  }
}
export function groupMemoText(text: string) {
  const memo = parseMemo(text)
  if (!memo) return
  const words = [missingWords, offWords].includes(memo.transcript) ? '' : memo.transcript
  return [words, memo.rest].filter(Boolean).join('\n\n') || memoFallback
}
export function memoDuration(seconds: number) {
  const i = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return Math.floor(i / 60) + ':' + String(i % 60).padStart(2, '0')
}
export function memoGesture(width: number, x: number, y: number) {
  if (x <= -Math.min(120, Math.max(1, width) * 0.35)) return 'cancel'
  if (y <= -72) return 'lock'
  return 'hold'
}
export function memoRelease(gesture: ReturnType<typeof memoGesture>, elapsed: number, immediate: boolean) {
  if (gesture === 'cancel') return 'discard'
  if (gesture === 'lock' || elapsed < 1000) return 'locked'
  return immediate ? 'send' : 'review'
}
export function peaks(samples: Float32Array, count = 48) {
  const values: number[] = []
  for (let i = 0; i < count; i++) {
    let largest = 0
    for (
      let j = Math.floor((i * samples.length) / count);
      j < Math.floor(((i + 1) * samples.length) / count);
      j++
    )
      largest = Math.max(largest, Math.abs(samples[j]))
    values.push(Math.round(Math.min(1, largest) * 100))
  }
  return values
}
// A mono 16 kHz PCM WAV is readable by the other HQ clients. Ten minutes fit
// below the existing 25 MiB limit even without a platform AAC encoder.
export const memoRate = 16000
export function wav(samples: Float32Array) {
  if (!samples.length || samples.length > memoRate * maxMemoSeconds)
    throw Error('Record up to ten minutes of audio.')
  const bytes = samples.length * 2
  const result = new ArrayBuffer(bytes + 44)
  const data = new DataView(result)
  const tag = (offset: number, word: string) =>
    [...word].forEach((c, i) => data.setUint8(offset + i, c.charCodeAt(0)))
  tag(0, 'RIFF')
  data.setUint32(4, 36 + bytes, true)
  tag(8, 'WAVEfmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 1, true)
  data.setUint32(24, memoRate, true)
  data.setUint32(28, memoRate * 2, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  tag(36, 'data')
  data.setUint32(40, bytes, true)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    data.setInt16(44 + 2 * i, Math.round(v * (v < 0 ? 32768 : 32767)), true)
  }
  return result
}
export function readWave(data: ArrayBuffer) {
  if (
    !(data instanceof ArrayBuffer) ||
    data.byteLength < 46 ||
    data.byteLength > 44 + 2 * memoRate * maxMemoSeconds ||
    data.byteLength % 2 !== 0
  )
    throw Error('This voice memo is incomplete.')
  const head = new DataView(data)
  if (
    head.getUint32(0) !== 0x52494646 ||
    head.getUint32(4, true) !== data.byteLength - 8 ||
    head.getUint32(8) !== 0x57415645 ||
    head.getUint32(12) !== 0x666d7420 ||
    head.getUint32(16, true) !== 16 ||
    head.getUint16(20, true) !== 1 ||
    head.getUint16(22, true) !== 1 ||
    head.getUint32(24, true) !== memoRate ||
    head.getUint32(28, true) !== memoRate * 2 ||
    head.getUint16(32, true) !== 2 ||
    head.getUint16(34, true) !== 16 ||
    head.getUint32(36) !== 0x64617461 ||
    head.getUint32(40, true) !== data.byteLength - 44
  )
    throw Error('Record a new voice memo.')
  return (data.byteLength - 44) / (memoRate * 2)
}
