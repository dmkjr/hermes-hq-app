import { uiText } from './shared/localization'
import { askMessage, type HQTask, type ListedGoal } from './shared/tasks'
import { goalMessage, quietText } from './shared/goalChat'
import { isHQ } from './shared/availability'
import { keyFor } from './shared/identity'
import { attachmentOf } from './shared/messages'
import { updateWords } from './shared/taskPageHtml'
import { taskGlimpse } from './shared/taskChat'
import type { PageRequest } from './shared/pageAsk'
import { isPicture } from './shared/pictures'
import type { Receipt } from './shared/types'
import { get, loadChat, loadShareChat, send, set, useHQ } from './store'

type Link = { profile: string; session_id: string }

// The linked chat as this window holds it, wherever it was opened from.
export function taskThreadKey(threads: ReturnType<typeof get>['threads'], link?: Link) {
  return (
    link &&
    Object.keys(threads).find(
      (key) =>
        threads[key].profile === link.profile &&
        (threads[key].sid ?? threads[key].requested) === link.session_id,
    )
  )
}

const opening = new Map<string, Promise<void>>()
// Loads the chat behind the task. It is not selected and not marked read. The page shows a new chat while its first
// message waits for the same read, so both share it.
export function openTaskThread(link: Link) {
  const id = keyFor(link.profile, link.session_id)
  const pending = opening.get(id) ?? readTaskThread(link).finally(() => opening.delete(id))
  opening.set(id, pending)
  return pending
}
async function readTaskThread(link: Link) {
  const key = taskThreadKey(get().threads, link)
  const thread = key && get().threads[key]
  if (!thread)
    await loadShareChat(link.profile, link.session_id).catch(() => {
      // Another part of HQ can start reading this chat again before this read returns. The chat is open, so nothing is lost.
      const now = get().threads[keyFor(link.profile, link.session_id)]
      if (now?.error) throw Error(now.error)
      if (now?.sid !== link.session_id) throw Error(uiText('Open the task chat and try again.'))
    })
  else if (
    !thread.loading &&
    !thread.running &&
    !thread.submitting &&
    (thread.error || thread.cachedAt || !thread.rows.length)
  )
    await loadChat(key)
}

// A path in a task's notes belongs to the task's Bot and chat, whichever chat is selected.
export function showTaskFile(path: string, task?: Pick<HQTask, 'chat' | 'who' | 'bot'>) {
  const { threads, active } = get()
  const chat = task?.chat
  const profile = chat?.profile || (task && task.who !== 'me' && task.bot) || (task && !isHQ(get().host) ? 'default' : active)
  const file = attachmentOf(path)
  set({
    modal: 'file',
    preview: file,
    fileSource: undefined,
    viewer: {
      key: taskThreadKey(threads, chat) ?? keyFor(profile, chat?.session_id),
      profile,
      sid: chat?.session_id,
      photos: isPicture(file) ? [file] : [],
    },
  })
}

function loaded(key: string) {
  if (!get().threads[key]?.loading) return
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      stop()
      resolve()
    }
    const timer = setTimeout(finish, 20_000)
    const stop = useHQ.subscribe((state) => {
      if (!state.threads[key]?.loading) finish()
    })
  })
}

/** The gateway may have the message. Sending it again could repeat it. */
export class UnconfirmedSend extends Error {}

// Sends words to the task's own chat. The composer's drafts and files stay where they are.
export const sendTaskWords = (link: Link, words: string, task: HQTask) =>
  sendWords(link, words, askMessage(words, task))
/** Ask for an Update on a Task Page. As on the iPhone, the Bot reads it and no bubble shows. */
export const sendTaskPageUpdate = (link: Link, task: Pick<HQTask, 'id'>) => {
  const words = updateWords(task)
  return sendWords(link, words, words, true)
}
export const sendGoalWords = (link: Link, words: string, goal: ListedGoal) =>
  sendWords(link, words, goalMessage(words, goal))

/** A request HQ writes for the goal's lead. A quiet one shows no bubble, and waits its turn while the Bot is busy. */
export const sendGoalRequest = (link: Link, text: string, quiet = false) => {
  const words = quiet ? quietText(text) : text
  return sendWords(link, words, words, quiet)
}

async function sendWords(link: Link, words: string, first: string, quiet = false) {
  await openTaskThread(link)
  const opening = taskThreadKey(get().threads, link)
  if (opening) await loaded(opening)
  const { threads, host, status } = get()
  const key = taskThreadKey(threads, link)
  const thread = key ? threads[key] : undefined
  if (!key || !thread || thread.loading || thread.error || thread.sid !== link.session_id)
    throw Error(thread?.error || uiText('Open the task chat and try again.'))
  if (host?.readOnly || thread.readonly || thread.archived)
    throw Error(uiText('This chat can’t take messages.'))
  if (status !== 'online' || thread.cachedAt) throw Error(uiText('Reconnect before sending.'))
  if (thread.prompts.length && !quiet) throw Error(uiText('Answer the question in the task chat first.'))
  // A quiet request goes out past a paused queue, as on the iPhone.
  if (thread.submitting || thread.branch || (thread.held && !quiet))
    throw Error(uiText('Finish what is waiting in the task chat first.'))
  const pass: { id: string; receipt?: Receipt; error?: string; page?: PageRequest } = {
    id: crypto.randomUUID(),
    ...(quiet && { page: { request: first, hidden: true } }),
  }
  // The first words carry the task or goal with them, so the Bot knows what they are about.
  await send(quiet || !taskGlimpse(thread.rows).asked ? first : words, false, undefined, key, false, pass)
  const row = get().threads[key]?.rows.find((item) => item.id === pass.id)
  if (quiet && pass.error && !/time.*out|connection|closed|network|socket|disconnected/i.test(pass.error))
    throw Error(pass.error)
  if (row?.delivery === 'failed') throw Error(uiText('Couldn’t send. Open the task chat to try again.'))
  if (!pass.receipt || pass.receipt.status === 'unknown' || row?.delivery === 'unknown')
    throw new UnconfirmedSend(uiText('Delivery isn’t confirmed. Check the task chat before trying again.'))
}
