/** What a Bot thinks before or between its words. One step keeps this much, and the rest of it is dropped. */
export const thinkingLimit = 8000

export type Thinking = {
  text: string
  /** How much of it clients have been sent. */
  told: number
  /** It began in a step that had nothing else, so what follows is a paragraph of its own. */
  carried?: true
}
export const noThinking = (): Thinking => ({ text: '', told: 0 })
export function addThinking(thinking: Thinking, delta: string) {
  if (!delta) return
  let more = delta
  if (!thinking.text) more = more.replace(/^\s+/, '')
  else if (thinking.carried && more.trim()) {
    more = '\n\n' + more.replace(/^\s+/, '')
    thinking.carried = undefined
  }
  thinking.text = (thinking.text + more).slice(0, thinkingLimit)
}
/** A step that has nothing to show hands its thinking to the next one. */
export const carryThinking = ({ text, told }: Thinking): Thinking => (text ? { text, told, carried: true } : noThinking())
