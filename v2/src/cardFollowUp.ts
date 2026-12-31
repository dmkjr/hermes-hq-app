import { isHQ } from './shared/availability'
import { firstPress } from './shared/onePress'
import { get, sendTyped, setDraft } from './store'

/** Sends a suggestion under a result. With something already in the message box, it joins that instead. */
export function sendFollowUp(chatKey: string, text: string) {
  const thread = get().threads[chatKey]
  if (!thread || !firstPress(text)) return
  if (
    thread.draft.trim() ||
    thread.files.length ||
    thread.links?.length ||
    thread.quoted ||
    thread.branch ||
    (thread.submitting && !isHQ(get().host))
  )
    return setDraft([thread.draft, text].filter(Boolean).join('\n'), chatKey)
  // A send that can't go now keeps its words in the message box and says why.
  setDraft(text, chatKey)
  return sendTyped(chatKey)
}
