import { create } from 'zustand'
import { uiText } from './shared/localization'
import { isHQ } from './shared/availability'
import { errorText, keyFor } from './shared/identity'
import type { SessionOrigin } from './shared/sessionVisibility'
import type { Receipt } from './shared/types'
import { askBot } from './addOns'
import { gatewayScope } from './sessionReads'
import { get, selectBot, send, useHQ } from './store'

/** One message for a chat's Bot. `title` is asked first, unless the words were just written for that Bot. */
export type ChatRequest = {
  profile: string
  /** Left out for the Bot's own chat. */
  id?: string
  title: string
  words: string
  row?: SessionOrigin
  /** The words are on their way. Whatever asked for them can close. */
  sending?: () => void
}
type Pending = ChatRequest & { scope: string; failure?: string }
export const useChatRequest = create<{ pending?: Pending }>(() => ({}))
const scopeNow = () => gatewayScope(get().host, get().gatewayTabs?.id)
const drop = () => useChatRequest.setState({ pending: undefined })

export const cancelRequest = drop
export function confirmRequest(request: ChatRequest) {
  useChatRequest.setState({ pending: { ...request, scope: scopeNow() } })
}
export function sendConfirmed() {
  const { pending } = useChatRequest.getState()
  if (pending) void sendRequest(pending, pending.scope)
}

// The person sees the exact words again when they were not sent, and can copy them.
export async function sendRequest(request: ChatRequest, scope = scopeNow()) {
  drop()
  request.sending?.()
  try {
    await deliver(request, scope)
  } catch (error) {
    useChatRequest.setState({ pending: { ...request, scope, failure: errorText(error) } })
  }
}

function opened(profile: string, id: string) {
  const { key, threads } = get()
  const thread = threads[key]
  // A chat that was continued keeps the name it was saved under.
  return thread?.profile === profile && (thread.storedId === id || (thread.sid ?? thread.requested) === id)
    ? { key, thread }
    : undefined
}
const late = () => Error(uiText('The chat didn’t open in time, so nothing was sent.'))

async function settle(profile: string, id: string) {
  const ready = () => {
    const chat = opened(profile, id)
    return !chat || !chat.thread.loading
  }
  if (ready()) return
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      stop()
      resolve()
    }
    const timer = setTimeout(finish, 20_000)
    const stop = useHQ.subscribe(() => {
      if (ready()) finish()
    })
  })
}

async function deliver({ profile, id, words, row }: ChatRequest, scope: string) {
  if (scope !== scopeNow()) throw Error(uiText('The gateway changed, so nothing was sent.'))
  if (!id) {
    const own = get().threads[keyFor(profile)]
    // Already waiting its turn in that chat.
    if (own?.queued.some((item) => item.text === words)) return
    if (own?.prompts.length) throw Error(uiText('Answer the question in this chat first.'))
    if (own?.held) throw Error(uiText('Finish what is waiting in this chat first.'))
    return void (await askBot(profile, words))
  }
  if (!opened(profile, id)) await selectBot(profile, id, false, row, true)
  await settle(profile, id)
  const chat = opened(profile, id)
  if (!chat || scope !== scopeNow()) throw late()
  const { key, thread } = chat
  if (thread.error) throw Error(thread.error)
  if (thread.loading) throw late()
  if (get().host?.readOnly || thread.readonly || thread.archived)
    throw Error(uiText('This chat can’t take messages.'))
  if (get().status !== 'online' || thread.cachedAt || !thread.sid)
    throw Error(uiText('Reconnect before sending.'))
  // Words sent now could be read as the answer.
  if (thread.prompts.length) throw Error(uiText('Answer the question in this chat first.'))
  if ((thread.submitting && !isHQ(get().host)) || thread.branch || thread.held)
    throw Error(uiText('Finish what is waiting in this chat first.'))
  // Sent apart from the composer, so a draft and its files stay where they are.
  const pass: { id: string; receipt?: Receipt; error?: string } = { id: crypto.randomUUID() }
  await send(words, false, undefined, key, false, pass)
  const delivery = get().threads[key]?.rows.find((item) => item.id === pass.id)?.delivery
  if (delivery === 'failed') throw Error(pass.error || uiText('Couldn’t send. Check the chat and try again.'))
  if (!pass.receipt || pass.receipt.status === 'unknown' || delivery === 'unknown')
    throw Error(uiText('Delivery isn’t confirmed. Check the chat before trying again.'))
}
