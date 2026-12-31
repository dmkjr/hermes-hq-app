import {
  current,
  get,
  navigate,
  newDraftKey,
  quickSend,
  selectBot,
  send,
  set,
  startDraft,
  toast,
  useHQ,
} from './store'
import { startTalk } from './startTalk'
import { hasSessionDraft } from './sessionActions'
import { canOpenWork, canUseMicrophone, isOpenClaw } from './shared/availability'
import { errorText, keyFor, string } from './shared/identity'
import {
  shortcutKey,
  shortcutTarget,
  shortcutWrites,
  type ShortcutRequest,
  type ShortcutResult,
  type ShortcutChoice,
} from './shared/macShortcuts'
import { projectKey } from './shared/projectChats'
import { quickReply } from './shared/quickActions'
import { shortcutTask, taskListChoices, taskTitles, taskFromShortcut, taskToComplete } from './shared/shortcutTasks'
import { refreshTaskReminders } from './components/TaskReminders'
import { clawJobChoices, jobChoices, runShortcutJob } from './shortcutJobs'
import type { Attachment, Receipt } from './shared/types'
import type { HQTask } from './shared/tasks'
import { uiText } from './shared/localization'

const lost = 'Reconnect to the selected gateway and choose the Bot again.'
const verifyDraft = 'Finish the unsent draft in this chat first.'
const restored = 'Open the app to check whether the message was delivered.'
const stillWorking = 'The Bot is still working. Check the chat for its reply.'
const eligible = () => get().bots.filter((b) => !b.members && !b.hidden)
function check(q: ShortcutRequest, signal: AbortSignal, profile?: string) {
  const state = get()
  if (signal.aborted || Date.now() >= q.expires || state.status !== 'online' || !state.host) throw Error(lost)
  if (shortcutWrites(q.command) && state.host.readOnly) throw Error('Choose a writable gateway.')
  if (profile && (!Object.hasOwn(q.generations, profile) || !eligible().some((b) => b.id === profile)))
    throw Error(lost)
}
function canOpen() {
  const s = get()
  if (
    s.recording ||
    s.gatewayOpen ||
    s.modal ||
    s.discardWork ||
    s.workEdit ||
    s.guardBotInfoClose ||
    document.querySelector('dialog[open],:popover-open')
  )
    throw Error('Finish the current action in the app first.')
}
function recipient(q: ShortcutRequest, signal: AbortSignal) {
  const { profile } = shortcutTarget(q, 'bot', q.args.bot)
  check(q, signal, profile)
  return profile
}
async function choices(q: ShortcutRequest, signal: AbortSignal) {
  const choices: ShortcutChoice[] = []
  const all = eligible().filter((b) => Object.hasOwn(q.generations, b.id))
  const label = get().host?.gatewayName || 'Local Hermes'
  if (q.command === 'bots') {
    const chosen = get().prefs.appearance['hqn.shortcutDefaultBot']
    const preferred = all.find(b=>b.id===chosen)
    // Keep an explicitly saved target visible even in a large roster.
    const rows = preferred ? [preferred,...all.filter(b=>b!==preferred)] : all
    return {
      ...(preferred?{preferred:shortcutKey(q,'bot',preferred.id)}:{}),
      choices: rows.slice(0,200).map(b=>({name:b.name,detail:label+' · @'+b.id,id:shortcutKey(q,'bot',b.id)})),
    }
  }
  if (isOpenClaw(get().host))
    return { choices: q.command === 'jobs' ? (await clawJobChoices(q, all, label)).slice(0, 200) : choices }
  // Limit simultaneous RPCs on a large roster. Failure for one offline
  // profile does not replace a saved entity with a different profile.
  for (let index = 0; index < all.length && choices.length < 200; index += 4) {
    check(q, signal)
    const results = await Promise.allSettled(
      all.slice(index, index + 4).map(async (b) => {
        const detail = label + ' · ' + b.name
        if (q.command === 'jobs') return jobChoices(q, b.id, detail)
        const answer = await window.hq.rpc(b.id, 'projects.list', {})
        return answer.projects
          .filter((project) => !project.archived)
          .map((p) => ({
            id: shortcutKey(q, 'project', b.id, p.id),
            name: p.name,
            detail,
          }))
      }),
    )
    for (const list of results) if (list.status === 'fulfilled') choices.push(...list.value)
  }
  return { choices: choices.slice(0, 200) }
}
async function task(q: ShortcutRequest, signal: AbortSignal): Promise<ShortcutResult> {
  if (!canOpenWork(get().host, 'tasks')) throw Error('Open a gateway with Tasks to use this shortcut.')
  const args = q.args,
    profile = 'default'
  const bot = args.bot === undefined ? undefined : recipient(q, signal)
  const list = await window.hq.call('tasks', { profile })
  if (list.enabled === false) throw Error('Turn on Tasks first.')
  check(q, signal, bot)
  if (q.command === 'taskLists') return { choices: taskListChoices(list) }
  if (q.command === 'taskDetails') {
    const ids = Array.isArray(args.ids) ? args.ids.slice(0, 100) : []
    return { tasks: list.tasks.filter((row) => ids.includes(row.id)).map(shortcutTask) }
  }
  if (q.command === 'getTasks')
    return {
      values: taskTitles(
        list,
        string(args.view),
        string(args.query),
        get().prefs,
        (id) => eligible().find((b) => b.id === id)?.name || id,
      ),
    }
  if (q.command === 'completeTask') {
    const row = taskToComplete(list, string(args.name))
    const saved = await window.hq.call('taskUpdate', {
      profile, timezone: get().prefs.timezone,
      id: row.id,
      rev: row.rev,
      fields: { status: 'done' },
    })
    if (saved.status !== 'done' && !saved.repeat) throw Error('Open Tasks to check the result.')
    return taskResult(row.title)
  }
  const saved = await window.hq.call('taskCreate', {
    profile,
    fields: taskFromShortcut(list, args, bot),
    timezone: string(args.timezone) || undefined,
  })
  if (Number(args.left) > 0) toast(uiText('Some photos couldn’t be added to “{name}”.').replace('{name}', () => saved.title))
  return { ...taskResult(saved.title), tasks: [shortcutTask(await attachShared(saved, q.files))] }
}
/** Photos Siri was given. The task is already saved, so one that can't be added says so and never undoes it. */
async function attachShared(task: HQTask, files: Attachment[] = []) {
  for (const file of files) try {
    const { list } = await window.hq.call('taskDocument', { action: 'shared', profile: 'default', id: task.id, rev: task.rev, file: file.id })
    task = list?.tasks.find((row) => row.id === task.id) ?? task
  } catch (error) {
    toast(uiText('The task was added without {name}.').replace('{name}', () => file.name) + ' ' + errorText(error))
  }
  return task
}
function taskResult(text: string) {
  refreshTaskReminders()
  window.dispatchEvent(new Event('hq.tasks.changed'))
  return { text }
}
function reply(
  q: ShortcutRequest,
  signal: AbortSignal,
  sent: Awaited<ReturnType<typeof quickSend>>,
  at: number,
): Promise<ShortcutResult> {
  return new Promise((resolve, reject) => {
    const finish = (value?: string, problem?: string) => {
      off()
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (problem) reject(Error(problem))
      else resolve({ text: value || '' })
    }
    const cancel = () => finish(undefined, restored)
    const read = () => {
      const chat = get().threads[sent.key]
      if (!chat || chat.sid !== sent.sid || chat.error || get().status !== 'online' || signal.aborted)
        return cancel()
      if (chat.prompts.length) return finish(undefined, 'Open the chat to answer the Bot’s question.')
      const answer = quickReply(chat.rows, { id: sent.id, run: sent.run, at })
      if (chat.running || chat.submitting || !answer) return
      if (answer.role === 'error') return finish(undefined, 'Check the Bot’s reply in the app.')
      finish(answer.text)
    }
    const off = useHQ.subscribe(read)
    const timer = setTimeout(
      () => finish(undefined, stillWorking),
      Math.min(q.expires - Date.now() - 1000, 120000),
    )
    signal.addEventListener('abort', cancel, { once: true })
    read()
  })
}
async function newChat(q: ShortcutRequest, profile: string, signal: AbortSignal) {
  let project: { id: string; name: string; key: string } | undefined
  if (q.args.project !== undefined) {
    const ref = shortcutTarget(q, 'project', q.args.project)
    if (profile !== ref.profile || isOpenClaw(get().host)) throw Error('Choose a project for this Bot.')
    const list = await window.hq.rpc(profile, 'projects.list', { refresh: true })
    const row = list.projects.find((p) => !p.archived && p.id === ref.id)
    if (!row) throw Error('Choose an available project.')
    project = { id: row.id, name: row.name, key: projectKey(row, profile) }
  }
  check(q, signal, profile)
  canOpen()
  const key = newDraftKey(profile, project?.id)
  const old = get().threads[key]
  if (hasSessionDraft(key, old) || old?.rows.length || old?.submitting) throw Error(verifyDraft)
  const message = string(q.args.message)
  const submit = !!(q.args.send === true && message.trim())
  startDraft(profile, submit ? '' : message, project)
  if (get().key !== key || current()?.profile !== profile || get().workspace || current()?.sid)
    throw Error(verifyDraft)
  if (submit) {
    const result: { id: string; receipt?: Receipt } = { id: crypto.randomUUID() }
    check(q, signal, profile)
    await send(message, false, undefined, key, false, result)
    if (!result.receipt || result.receipt.status === 'unknown') throw Error(restored)
  }
  return {}
}
async function perform(q: ShortcutRequest, signal: AbortSignal): Promise<ShortcutResult> {
  check(q, signal)
  switch (q.command) {
    case 'bots':
    case 'projects':
    case 'jobs':
      return choices(q, signal)
    case 'getTasks':
    case 'taskLists':
    case 'taskDetails':
    case 'addTask':
    case 'completeTask':
      return task(q, signal)
    case 'runJob':
      return runShortcutJob(q, (p) => check(q, signal, p), signal)
    case 'favorites':
      canOpen()
      if (!canOpenWork(get().host, 'quick-actions')) throw Error('Choose a Hermes gateway to open Favorites.')
      navigate('quick-actions')
      return {}
  }
  const profile = recipient(q, signal)
  if (q.command === 'ask') {
    const at = Date.now()
    const sent = await quickSend(profile, string(q.args.message), false, undefined, q.files, () =>
      check(q, signal, profile),
    )
    return q.args.wait === true ? reply(q, signal, sent, at) : {}
  }
  canOpen()
  if (q.command === 'newChat') return newChat(q, profile, signal)
  await selectBot(profile)
  check(q, signal, profile)
  if (get().key !== keyFor(profile) || get().workspace || current()?.error) throw Error(lost)
  if (q.command === 'open') return {}
  canOpen()
  const { host, prefs } = get()
  if (
    !canUseMicrophone(host,prefs) ||
    current().readonly ||
    current().loading
  )
    throw Error('Enable voice input in the app and choose a writable chat.')
  if (q.command === 'memo') {
    if (hasSessionDraft(get().key, current())) throw Error(verifyDraft)
    set({ modal: 'voiceMemo', shortcutMemo: { key: get().key, ticket: q.ticket } })
  } else if (q.command === 'talk') startTalk()
  return {}
}

export function startMacShortcuts() {
  const running = new Map<string, AbortController>()
  const off = window.hq.listen((event) => {
    if (event.kind === 'shortcutCancelled') {
      running.get(event.ticket)?.abort()
      return
    }
    if (event.kind !== 'macShortcut') return
    const q = event.request
    if (running.has(q.ticket)) return
    const cancel = new AbortController()
    running.set(q.ticket, cancel)
    const respond = (result?: ShortcutResult, error?: string) =>
      cancel.signal.aborted
        ? undefined
        : window.hq.call('macShortcut', { action: 'reply', ticket: q.ticket, result, error })
    void perform(q, cancel.signal)
      .then(
        (result) => respond(result),
        (err) => respond(undefined, errorText(err)),
      )
      .catch(() => {})
      .finally(() => running.delete(q.ticket))
  })
  const ready = () => {
    if (get().host?.platform === 'darwin' && get().status === 'online')
      void window.hq.call('macShortcut', { action: 'ready' }).catch(() => {})
  }
  const unsub = useHQ.subscribe((now, before) => {
    if (now.status !== before.status || now.host !== before.host) ready()
  })
  ready()
  return () => {
    off()
    unsub()
    for (const controller of running.values()) controller.abort()
  }
}
