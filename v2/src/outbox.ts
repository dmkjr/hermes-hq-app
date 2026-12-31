import { useMemo } from 'react'
import { create } from 'zustand'
import { persistFiles } from './continuity'
import { errorText, keyFor } from './shared/identity'
import { emptyThread } from './shared/messages'
import { isHQ, isOpenClaw } from './shared/availability'
import { typedSend } from './shared/busyMode'
import { chatQueue, type OutboxItem, type OutboxRequest } from './shared/outbox'
import { plainSending, withKept } from './shared/hqSending'
import { quoteMarkdown } from './shared/replyTo'
import { uiText } from './shared/localization'
import type { Attachment, Message, Outgoing, Thread } from './shared/types'
import { returnNote, setLink } from './sideThreads'
import { get, keepUnsent, loadChat, read, restoreSend, sendQueued, set, setDraft, toast, update, useHQ } from './store'

/** `saving` has the messages for HQ's own Bots that this computer is still storing. */
export const useOutbox = create<{ items: OutboxItem[]; saving: OutboxItem[]; editing?: string }>(() => ({
  items: [],
  saving: [],
}))
const queueFor = (key: string) => chatQueue(useOutbox.getState().items, key)
const ownHQ = () => isHQ(get().host)

/** What a chat must be before a message can leave it. A Bot Chat and a side chat wait; a group or a new thread cannot. */
export function canQueue(thread: Thread) {
  return (
    !get().host?.readOnly &&
    !thread.readonly &&
    !thread.archived &&
    !thread.branch &&
    !thread.profile.startsWith('room:')
  )
}
const away = (thread: Thread) => !!thread.cachedAt || get().status !== 'online'
const busy = (thread: Thread) => thread.loading || thread.submitting || (!!thread.requested && !thread.sid)
/** OpenClaw takes plain words during a reply. Anything else waits here until the reply ends, as on iPhone. */
const afterReply = (thread: Thread) =>
  thread.running && isOpenClaw(get().host) && !ownHQ() && !typedSend(thread, 'queue')
/** True when the composer's message should wait here instead of going to the gateway now. */
export function mustQueue(thread: Thread, key: string, items = useOutbox.getState().items) {
  if (!canQueue(thread) || thread.draft.trimStart().startsWith('/')) return false
  if (thread.error && !away(thread)) return false
  if (ownHQ() && chatQueue(useOutbox.getState().saving, key).length) return true
  // One that was not sent to HQ's own Bot waits for the person alone. The next one doesn't.
  const ahead = chatQueue(items, key).filter((item) => !ownHQ() || !item.paused)
  return away(thread) || busy(thread) || afterReply(thread) || ahead.length > 0
}

// A new chat's draft key becomes a session key after its first message. Later
// messages in the queue follow it, including one still being saved.
const moved = new Map<string, { to: string; at: number }>()
let version = 0
async function call(request: OutboxRequest) {
  const mine = ++version
  const items = await window.hq.call('outbox', request)
  if (mine === version) accept(items)
  else void refresh()
}
/** Where a message waits is never said about HQ's own Bots, also not in an error. */
export const sayError = (e: unknown) => toast(ownHQ() ? plainSending(errorText(e)) : e)
let refreshing: Promise<void> | undefined
function refresh() {
  return (refreshing ??= Promise.resolve()
    .then(() => {
      refreshing = undefined
      const { status, bots } = get()
      return call({
        action: 'list',
        ...(status === 'online' && { profiles: bots.filter((b) => !b.members).map((b) => b.id) }),
      })
    })
    .then(goOn)
    .catch(sayError))
}
let wentOn = false
/** HQ's own Bots get what was still waiting when HQ quit, without another press. */
async function goOn() {
  if (wentOn || !ownHQ() || get().status !== 'online' || !get().bots.length) return
  wentOn = true
  const paused = useOutbox.getState().items.filter((item) => item.paused)
  for (const item of paused) await resumeQueue(item)
}
function accept(items: OutboxItem[]) {
  const next = items.map((item) => {
    const target = moved.get(item.key)
    // One that was being saved when its chat got its session belongs there, whenever the save finished.
    const mine = useOutbox.getState().saving.some((row) => row.id === item.id && row.key === target?.to)
    if (!target || (item.time > target.at && !mine)) return item
    void call({ action: 'move', profile: item.profile, key: item.key, to: target.to }).catch(sayError)
    return { ...item, key: target.to, requested: target.to.slice(item.profile.length + 2) }
  })
  useOutbox.setState({ items: next })
  schedule()
}
export function moveQueue(profile: string, key: string, to: string) {
  moved.set(key, { to, at: Date.now() })
  const { items, saving } = useOutbox.getState()
  if (saving.some((item) => item.key === key && item.profile === profile))
    useOutbox.setState({ saving: saving.map((item) => (item.key === key ? { ...item, key: to } : item)) })
  if (items.some((item) => item.key === key && item.profile === profile)) accept(items)
}

// HQ's own Bots take every message, however fast they follow each other. Each one leaves the message box and shows in
// the chat before it is stored, and they are stored in the order they were written.
let storing: Promise<unknown> = Promise.resolve()
/** The files of a message that waits here, for its bubble. Only their names are stored outside the main process. */
const keptFiles = new Map<string, Attachment[]>()
function keepMessage(key: string, thread: Thread, payload: Outgoing) {
  const { profile, id, text } = payload
  const item: OutboxItem = {
    id,
    profile,
    key,
    requested: thread.requested,
    text,
    files: payload.files.map((file) => file.name),
    time: Date.now(),
    paused: false,
  }
  if (payload.files.length) keptFiles.set(id, payload.files)
  useOutbox.setState((s) => ({ saving: [...s.saving, item] }))
  update(key, { draft: '', files: [], links: undefined, quoted: undefined })
  const work = storing.then(async () => {
    const place = useOutbox.getState().saving.find((row) => row.id === id)?.key ?? key
    try {
      await call({ ...entryOf(payload), action: 'add', key: place, requested: thread.requested })
      // The text that a restart would bring back is dropped once the message itself is stored.
      if (!get().threads[place]?.draft) setDraft('', place)
      if (thread.files.length || thread.links?.length) {
        const now = get().threads[place]
        void persistFiles(place, profile, now?.files ?? [], toast, now?.links)
      }
    } catch (e) {
      keptFiles.delete(id)
      keepUnsent(place, payload, e)
    } finally {
      useOutbox.setState((s) => ({ saving: s.saving.filter((row) => row.id !== id) }))
      schedule()
    }
  })
  storing = work
  return work
}
const entryOf = ({ profile, id, text, roomThread, fresh, draftTitle, project, model, seedThread, replyTo, files }: Outgoing) => ({
  profile,
  id,
  text,
  roomThread,
  fresh,
  draftTitle,
  project,
  model,
  seedThread,
  replyTo,
  files: files.map((file) => file.id),
})
/** The one message with this id that waits here for a chat with one of HQ's own Bots. */
export const keptItem = (id: string) =>
  ownHQ() ? useOutbox.getState().items.find((item) => item.id === id) : undefined
/** Puts a message that could not go out back in the message box. */
export async function editKept(item: OutboxItem) {
  const payload = await window.hq.call('outboxDraft', { profile: item.profile, id: item.id })
  if (!restoreSend(item.key, payload, payload.files)) return false
  await cancelQueued(item)
  return true
}
const noItems: OutboxItem[] = []
/** The chat as the person sees it: a message that waits here for its chat is one more bubble at the end. */
export function useSentRows(key: string, rows: Message[]) {
  const hq = useHQ((s) => isHQ(s.host))
  const items = useOutbox((s) => (hq ? s.items : noItems))
  const saving = useOutbox((s) => (hq ? s.saving : noItems))
  return useMemo(() => {
    const waiting = [...items, ...saving.filter((row) => !items.some((item) => item.id === row.id))]
    return withKept(rows, chatQueue(waiting, key), (id) => keptFiles.get(id))
  }, [key, rows, items, saving])
}

const adding = new Set<string>()
export async function queueMessage(key: string, thread: Thread, payload: Outgoing) {
  if (ownHQ()) return keepMessage(key, thread, payload)
  // A second Return while the first is being saved must not queue the same words twice.
  if (adding.has(key)) return
  adding.add(key)
  try {
    const { profile, id, text, roomThread, fresh, draftTitle, project, model, seedThread, replyTo } = payload
    await call({
      action: 'add',
      profile,
      key,
      id,
      text,
      roomThread,
      fresh,
      draftTitle,
      project,
      model,
      seedThread,
      replyTo,
      requested: thread.requested,
      files: payload.files.map((file) => file.id),
    })
    // Sending again also restarts a queue that was paused.
    if (queueFor(key).some((item) => item.paused)) await call({ action: 'resume', profile, key })
    const now = get().threads[key]
    if (now?.draft === thread.draft) setDraft('', key)
    if (now && now.files === thread.files && now.links === thread.links) {
      update(key, { files: [], links: undefined })
      if (thread.files.length || thread.links?.length) void persistFiles(key, profile, [], toast)
    }
    if (now?.quoted === thread.quoted) update(key, { quoted: undefined })
    toast(uiText('Queued'))
  } catch (e) {
    toast(e)
  } finally {
    adding.delete(key)
    schedule()
  }
}
export const cancelQueued = (item: OutboxItem) =>
  call({ action: 'remove', profile: item.profile, id: item.id })
export const editQueued = (item: OutboxItem, text: string) =>
  call({ action: 'edit', profile: item.profile, id: item.id, text })
export const resumeQueue = (item: OutboxItem) =>
  call({ action: 'resume', profile: item.profile, key: item.key, ...(ownHQ() && { id: item.id }) })
const pauseItem = (item: OutboxItem, key = item.key) =>
  call({ action: 'pause', profile: item.profile, key, ...(ownHQ() && { id: item.id }) })
/** Only OpenClaw's queue waits here during a reply. Hermes keeps its own, with its own Stop and Send. */
export const canStopFor = (thread?: Thread) =>
  !!thread?.running &&
  !!thread.sid &&
  isOpenClaw(get().host) &&
  !ownHQ() &&
  get().status === 'online' &&
  canQueue(thread) &&
  !away(thread) &&
  !busy(thread)
/** Stops the reply, then sends this message ahead of the rest of the queue. */
export async function stopAndSendQueued(item: OutboxItem) {
  const { profile, key, id } = item
  await call({ action: 'first', profile, id })
  await call({ action: 'resume', profile, key })
  const thread = get().threads[key]
  // The reply ended meanwhile, so the queue is already going on with this message.
  if (!thread || !canStopFor(thread)) return
  urgent.add(key)
  try {
    await window.hq.rpc(profile, 'session.interrupt', {
      session_id: thread.sid!,
      execution_generation: thread.generation,
    })
  } catch (e) {
    if (get().threads[key]?.running) {
      urgent.delete(key)
      throw e
    }
    return
  }
  if (get().threads[key]?.running) update(key, { activity: 'Stopping…' })
  window.setTimeout(() => {
    if (get().threads[key]?.running) void loadChat(key, true)
  }, 1500)
}
export function holdQueued(id?: string) {
  useOutbox.setState({ editing: id })
  if (!id) schedule()
}

/** True when a side chat still has messages waiting here. */
export const hasQueued = (profile: string, sid: string) =>
  useOutbox
    .getState()
    .items.some(
      (item) => item.profile === profile && (item.requested === sid || item.key === keyFor(profile, sid)),
    )
/** Stop holds what waits behind the reply until the person resumes or sends again, as on iPhone. */
export function pauseQueue(key: string) {
  // What a person wrote to one of HQ's own Bots is answered after Stop, and after one message that could not be sent.
  if (ownHQ()) return
  const item = queueFor(key)[0]
  if (item && !item.paused) void call({ action: 'pause', profile: item.profile, key }).catch(toast)
}

const draining = new Set<string>()
/** Chats that changed while their queue was being read. */
const again = new Set<string>()
const reopened = new Set<string>()
let scheduled = false
/** Look again after anything that could free a chat. Cheap when nothing waits. */
function schedule() {
  if (scheduled || !useOutbox.getState().items.length) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    if (get().status !== 'online') return reopened.clear()
    for (const key of new Set(useOutbox.getState().items.map((item) => item.key))) void drain(key)
  })
}
const head = (key: string) => {
  const queue = queueFor(key)
  const first = ownHQ() ? queue.find((item) => !item.paused) : queue[0]
  return first && !first.paused && useOutbox.getState().editing !== first.id ? first : undefined
}
function open(key: string, item: OutboxItem) {
  if (get().threads[key]) return get().threads[key]
  if (!get().bots.some((bot) => bot.id === item.profile && !bot.members)) return
  const thread: Thread = {
    ...emptyThread(item.profile, item.requested),
    draft: read('draft:' + key, ''),
    ...(item.project && { draftProject: item.project, title: item.project.name }),
  }
  set((s) => ({ threads: { ...s.threads, [key]: thread } }))
  return thread
}
const free = (thread?: Thread) =>
  !!thread &&
  get().status === 'online' &&
  canQueue(thread) &&
  !away(thread) &&
  !busy(thread) &&
  !thread.error &&
  !thread.held &&
  !(thread.running && isOpenClaw(get().host) && !ownHQ())
// Words OpenClaw already holds for the next reply start it a moment after this one ends. They were written first,
// so what waits here goes after them.
const settleTime = 1500
const replying = new Set<string>()
/** Chats whose next message was chosen with Stop and Send. It does not wait behind words OpenClaw holds. */
const urgent = new Set<string>()
const settling = new Map<string, ReturnType<typeof setTimeout>>()
function settled(key: string, thread?: Thread) {
  if (ownHQ()) return true
  if (thread?.running && isOpenClaw(get().host)) {
    clearTimeout(settling.get(key))
    settling.delete(key)
    replying.add(key)
    return false
  }
  if (urgent.delete(key)) {
    clearTimeout(settling.get(key))
    settling.delete(key)
    replying.delete(key)
    return true
  }
  if (!replying.has(key)) return true
  if (!settling.has(key))
    settling.set(
      key,
      setTimeout(() => {
        settling.delete(key)
        replying.delete(key)
        schedule()
      }, settleTime),
    )
  return false
}
async function drain(key: string) {
  const item = head(key)
  if (!item || get().status !== 'online') return
  if (draining.has(key)) return void again.add(key)
  draining.add(key)
  let started = false
  try {
    let thread = open(key, item)
    if (!settled(key, thread) || !thread || thread.loading || thread.submitting) return
    // A chat in the background keeps its offline copy until something opens it.
    if (!reopened.has(key) && (thread.cachedAt || thread.error || !thread.sid) && !key.includes('::draft-')) {
      reopened.add(key)
      await loadChat(key, true)
      thread = get().threads[key]
    }
    if (!free(thread)) return
    const payload = await window.hq.call('outboxDraft', { profile: item.profile, id: item.id })
    thread = get().threads[key]
    if (!free(thread) || head(key)?.id !== item.id || payload.text !== item.text) return
    if (payload.files.some((file) => file.missing)) {
      await pauseItem(item, key)
      return toast(
        ownHQ()
          ? uiText('An attachment is missing. Edit the message and attach the file again.')
          : uiText('An attachment in a queued message is missing. Cancel the message and attach the file again.'),
      )
    }
    const note = payload.text && !payload.seedThread ? returnNote(thread) : undefined
    started = true
    // OpenClaw has no reply field. The engine is not always known while the message is written.
    const quoted = isOpenClaw(get().host) ? payload.replyTo : undefined
    await sendQueued(key, {
      ...payload,
      ...(quoted && { text: quoteMarkdown(quoted) + payload.text, replyTo: undefined }),
      fresh: payload.fresh && !thread.sid,
      ...(note && { threadNote: note.text }),
    })
    const row = Object.values(get().threads)
      .find((t) => t.profile === item.profile && t.rows.some((m) => m.id === item.id))
      ?.rows.find((m) => m.id === item.id)
    // A refusal, or a send that never started, stops the messages behind it. The person decides what goes next.
    const stopped = row?.delivery === 'failed' || row?.delivery === 'unknown'
    if (note && !stopped) for (const ref of note.refs) setLink(ref, { pendingNote: false })
    await refreshAfterSend(item, stopped)
  } catch (e) {
    sayError(e)
    await pauseItem(item, key).catch(sayError)
  } finally {
    draining.delete(key)
    // A chat that is still busy wakes this up when it changes. Looking again at once would never end.
    if (again.delete(key) || started) schedule()
  }
}
async function refreshAfterSend(item: OutboxItem, stopped: boolean) {
  await call({ action: 'list' })
  const { items } = useOutbox.getState()
  const kept = items.find((row) => row.id === item.id)
  const key = kept?.key ?? moved.get(item.key)?.to ?? item.key
  if (!kept) keptFiles.delete(item.id)
  // For HQ's own Bots each message stands alone. One that had to wait again goes out by itself later.
  if (ownHQ() ? kept && free(get().threads[key]) : kept || stopped)
    await pauseItem(item, key)
}

/** Load what an earlier session left behind and follow the connection. */
export function watchOutbox() {
  if (window.hq.utility) return () => {}
  void refresh()
  return useHQ.subscribe((s, old) => {
    if (
      s.status === 'online' &&
      (old.status !== 'online' ||
        (s.bots !== old.bots && !useOutbox.getState().items.length && !old.bots.length))
    )
      void refresh()
    if (s.threads !== old.threads || s.status !== old.status) schedule()
  })
}
