/** One Bot's notes as the lines of its Markdown list. A Bot adds and removes whole lines, so a note is always one line. */
export type Note = { line: number; text: string }

const marker = /^\s*[-*+]\s+/
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
export const noteText = (line: string) => line.replace(marker, '').trim()

export function readNotes(text: string): Note[] {
  return text.split('\n').flatMap((line, index) => (noteText(line) ? [{ line: index, text: noteText(line) }] : []))
}
export function addNote(text: string, note: string) {
  return [text.trimEnd(), '- ' + flat(note)].filter(Boolean).join('\n')
}
/** Where a note is now. It can have moved since the page was read, and two notes can say the same. */
export function findNote(text: string, note: Note): number {
  const found = readNotes(text).filter((row) => row.text === note.text)
  return (found.find((row) => row.line === note.line) ?? found[0])?.line ?? -1
}
/** Changes one line and leaves every other one as it was written. Undefined when the note is gone. */
export function changeNote(text: string, note: Note, next?: string): string | undefined {
  const at = findNote(text, note)
  if (at < 0) return
  const lines = text.split('\n')
  lines.splice(at, 1, ...(next?.trim() ? ['- ' + flat(next)] : []))
  return lines.join('\n')
}

/** Room left, as people count it: words, or characters in Chinese. Never promises more than there is. */
export function roomLeft(limit: number, used: number, words = true) {
  const left = Math.max(0, limit - used)
  const count = words ? Math.floor(left / 6) : left
  return count >= 100 ? Math.floor(count / 50) * 50 : count >= 10 ? Math.floor(count / 10) * 10 : 0
}
