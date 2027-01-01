import { record, string } from './identity'
import {
  chatLink,
  records,
  repeatRules,
  customRepeat,
  taskGoal,
  taskLog,
  taskOffers,
  taskPreferences,
  validDay,
  type ChatLink,
  type TaskChange,
  type TaskSection,
  type TaskPage,
  type HQGoal,
  type TaskPreferences,
  type Suggestion,
  type TaskOffer,
  type StepLog,
} from './taskActions'

// HQ's shared to-do list is maintained by hermes-hq-push. It has its own
// revisions and assignments, independent of the Hermes Kanban database.
export const taskStatuses = ['open', 'working', 'ready', 'needs_you', 'done'] as const
/** The names a status is chosen by, as on the iPhone. */
export const statusLabels = { open: 'To Do', working: 'Working', ready: 'Ready for You', needs_you: 'Needs You', done: 'Done' }
export type TaskStatus = (typeof taskStatuses)[number]
type Owner = 'me' | 'bot' | 'together'
type Step = { id: string; title: string; who: 'me' | 'bot'; done: boolean }
export type TaskFields = {
  title?: string
  notes?: string
  who?: Owner
  bot?: string | null
  section?: string | null
  due?: string | null
  starts?: string | null
  repeat?: string | null
  alert?: number | null
  goal?: string | null
  milestone?: string | null
  position?: number
  priority?: number
  tags?: string[]
  steps?: Step[]
  status?: TaskStatus
}
// This one-shot response must not become an editable field on the task itself.
// `keep` changes nothing but when the task was last touched, so it leaves Still Need These?.
type TaskUpdate = TaskFields & { keep_open?: true; keep?: true }
export type HQTask = Omit<TaskFields, 'status'> & {
  offer?: { kind: 'done'; by: string; text: string; kept: boolean }
  id: string
  rev: number
  title: string
  status: TaskStatus
  status_note?: string
  prep?: boolean
  log?: StepLog[]
  chat?: ChatLink
  made?: { id: string; title: string; kind: string; ref: string; by?: string }[]
  choices?: string[]
  created_at?: string
  updated_at?: string
  queued?: boolean
  suggestedTitle?: string
  watch?: string
  pageAt?: string
  nextCheck?: string
  from?: string
  sourceProfile?: string
  createdBy?: string
  done_at?: string
  page?: { summary: string; next: string }
}
export type ListedGoal = HQGoal & { next?: string }
export type TaskList = {
  rev: number
  tasks: HQTask[]
  sections?: TaskSection[]
  goals?: ListedGoal[]
  teams?: boolean
  settings?: TaskPreferences
  ideaConnectors?: { id: string; name: string; bots: string[] }[]
  ideas?: Suggestion[]
  offers?: (TaskOffer & { summary?: string })[]
  repeats?: string[]
  customRepeat?: boolean
  offline?: boolean
  pendingEdits?: {key:string; id?:string; title:string; fields:TaskFields; blocked?:boolean}[]
  warning?: string
  files?: boolean
  fields?: boolean
  enabled?: boolean
}
export type ReminderTask = Pick<HQTask, 'id' | 'title' | 'due' | 'alert'>
type DocumentTarget = {profile:string; id:string; rev:number}
export type TaskFile = DocumentTarget & { item:string; owner:string; sid?:string }
export type TaskDocumentInput = DocumentTarget & (
  | { action:'file' }
  | { action:'shared'; file:string }
  | { action:'link'; title:string; url:string }
  | { action:'preview'|'detach'; item:string }
)
export type TaskChatRequest = DocumentTarget & { bot:string; watcher?:string }
export type GoalChatRequest = DocumentTarget & { bot:string }
/** When the Bots last looked for ideas, and whether they are looking now. */
export type IdeasLook = { on: boolean; at: string; ranAt: string; looking: boolean }
export type TaskDocumentOps = {
  goalChat: [GoalChatRequest, ListedGoal]
  taskIdeas: [undefined, IdeasLook]
  taskIdeasLook: [undefined, { started: boolean }]
  taskIdeaRestore: [{ id: string }, void]
  taskChatIndex: [undefined, [string, import('./taskChatIndex').TaskChatRow[]][]]
  discardTaskEdit: [{key:string},void]
  taskChat:[TaskChatRequest,HQTask]
  taskDocument:[TaskDocumentInput, {list?:TaskList;preview?:import('./types').FilePreview}]
}

export function taskLink(value:unknown) {
  const text=string(value).trim()
  if (!text || /[\s\\\u0000-\u001f]/.test(text)) return
  try {
    const url=new URL(/^[A-Za-z][\w+.-]*:/.test(text) ? text : 'https://'+text)
    if (['https:','http:'].includes(url.protocol) && !url.username && !url.password && url.href.length<=2000)
      return url.href
    if (['mailto:','tel:'].includes(url.protocol) && url.pathname && url.href.length<=2000 && !/%0[ad]/i.test(url.href))
      return url.href
  } catch { /* An incomplete address stays in the form. */ }
}

export type TaskOps = {
  taskReminders: [{ profile: string; previews: boolean }, ReminderTask[]]
  taskChange: [{ profile: string; change: TaskChange; timezone?: string }, TaskList]
  taskPage: [{ profile: string; id: string; names?: Record<string, string> }, TaskPage & { remotePage?: string }]
  tasks: [{ profile: string }, TaskList]
  taskListCreate: [{ profile: string; rev: number; name: string }, { id: string; name: string }]
  taskCreate: [{ profile: string; fields: TaskFields; timezone?: string }, HQTask]
  taskUpdate: [{ profile: string; id: string; rev: number; exactRevision?: boolean; fields: TaskUpdate; timezone?: string }, HQTask]
}

function step(input: unknown): Step {
  const item = record(input)
  return {
    id: string(item.id),
    title: string(item.title),
    who: item.who === 'bot' ? 'bot' : 'me',
    done: item.done === true,
  }
}

function taskChatLink(task: Record<string, unknown>) {
  const link = chatLink(task.chat)
  if (!link || ((task.who === 'bot' || task.who === 'together') && task.bot !== link.profile) ||
      link.session_id.length > 200 || /[\s\u0000-\u001f]/.test(link.session_id)) return
  return link
}

export function taskWatcher(task: HQTask, sections?: TaskSection[]) {
  if (task.who !== 'me' || task.status === 'done' || !task.section) return
  return sections?.find(section => section.id === task.section)?.bot
}

// Only a personal task without a watcher can fall back to the Bot that captured it.
export function taskChatTarget(task:HQTask, available:(id:string)=>boolean, sections?:TaskSection[], helper = 'default') {
  if (task.chat) return task.chat.profile
  if (task.who!=='me') return task.bot || undefined
  const watcher = taskWatcher(task, sections)
  if (watcher) return available(watcher) ? watcher : undefined
  return [task.sourceProfile,task.createdBy,helper].find(
    (id):id is string=>!!id && id !== 'you' && available(id),
  )
}

const helpQuestion = 'Help me with this: ask me which parts you should take, then start them.'
// The first words to a Bot that has just been given a task.
export function startWords(task: Pick<HQTask, 'who'>) {
  return task.who === 'bot' ? 'Please start on this now.' : helpQuestion
}

// A question about a task, then the task itself, exactly as the iPhone writes it.
export function askMessage(question: string, task: HQTask) {
  const lines = [question.trim(), '', 'About my task “'+task.title+'”']
  if (task.notes?.trim()) lines.push('Notes: '+task.notes.trim())
  if (task.steps?.length) {
    lines.push('Steps:')
    for (const step of task.steps) lines.push('- ['+(step.done?'x':' ')+'] '+step.title+' ('+(step.who==='bot'?'you':'me')+')')
  }
  if (task.status_note) lines.push('Status: '+task.status_note)
  lines.push('(Task id '+task.id+')')
  return lines.join('\n')
}

// The "Added to Tasks" card asks with the title and ID alone, as on iPhone.
export function helpMessage(title: string, id: string) {
  return askMessage(helpQuestion, { title, id } as HQTask)
}

export function taskRequest(task: HQTask, reply = false, watched = false) {
  if (reply) return ['About “'+task.title+'” (task '+task.id+')',task.status_note,'My reply'].filter(Boolean).join('\n\n')+'\n'
  return askMessage(watched ? 'Can you help me with this task?' : startWords(task), task)
}

export function normalizeTask(input: unknown): HQTask {
  const data = record(input)
  const t = record(data.task ?? data)
  const id = string(t.id)
  const rev = t.rev
  if (!id || typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 0 || typeof t.title !== 'string')
    throw new Error('HQ returned a task without a valid title or revision.')
  const status = t.status
  const page = record(t.page)
  const offer = record(t.offer)
  const from = record(record(t.source).from)
  return {
    ...(offer.kind === 'done'
      ? {
          offer: {
            kind: 'done' as const,
            by: string(offer.by),
            text: string(offer.text),
            kept: offer.kept === true,
          },
        }
      : {}),
    id,
    rev,
    title: t.title,
    ...(t.suggested_for_title === t.title && string(t.suggested_title).trim() && t.suggested_title !== t.title &&
      string(t.suggested_title).length <= 200 ? { suggestedTitle: string(t.suggested_title) } : {}),
    watch: string(t.watch),
    pageAt: string(t.page_at),
    nextCheck: string(t.next_check),
    from: [from.app, from.who, from.at, from.ref, from.link].map(string).filter(Boolean).join(' · '),
    notes: string(t.notes),
    who: t.who === 'bot' || t.who === 'together' ? t.who : 'me',
    bot: string(t.bot) || null,
    section: string(t.section) || null,
    due: string(t.due) || null,
    starts: string(t.starts),
    repeat: string(t.repeat),
    alert: typeof t.alert === 'number' ? t.alert : null,
    goal: string(t.goal) || null,
    milestone: string(t.milestone) || null,
    prep: t.prep === true || t.prep === 1,
    chat: taskChatLink(t),
    log: taskLog(t.log),
    created_at: string(t.created_at),
    ...(string(t.updated_at) && { updated_at: string(t.updated_at) }),
    sourceProfile: string(record(t.source).profile) || undefined,
    createdBy: string(t.created_by) || undefined,
    choices: Array.isArray(t.choices) ? t.choices.map(string).filter(Boolean).slice(0, 12) : [],
    made: records(t.made).map((m) => ({
      by: string(m.by) || undefined,
      id: string(m.id),
      title: string(m.title),
      kind: string(m.kind),
      ref: string(m.ref),
    })),
    priority: typeof t.priority === 'number' && [1, 2, 3].includes(t.priority) ? t.priority : 0,
    tags: Array.isArray(t.tags) ? t.tags.map(string).filter(Boolean) : [],
    steps: Array.isArray(t.steps) ? t.steps.map(step) : [],
    status:
      status === 'working' || status === 'ready' || status === 'needs_you' || status === 'done'
        ? status
        : 'open',
    status_note: string(t.status_note),
    done_at: string(t.done_at),
    position: typeof t.position === 'number' ? t.position : 0,
    page: { summary: string(page.summary), next: string(page.next) },
  }
}

// The lead's update is a pair of display strings on newer stores. Older
// responses carry just the text. Neither is writable from the goal editor.
function listedGoal(input: unknown): ListedGoal {
  const goal = taskGoal(input)
  const update = record(record(input).stands)
  const text = string(update.text)
  return text ? { ...goal, stands: text, next: string(update.next) } : goal
}

export function normalizeTaskList(input: unknown): TaskList {
  const data = record(input)
  if (!Array.isArray(data.tasks)) throw new Error('HQ did not return a task list.')
  const settings = data.settings ? taskPreferences(data.settings) : undefined
  // The add-on retains pending goal proposals while Goals is off. Both
  // Suggestions and chat resolve actionable proposals through this list.
  const offers = records(data.offers).flatMap((raw) => {
    const [offer] = taskOffers([raw])
    if (!offer || (settings?.goals === false && offer.kind !== 'list')) return []
    // Keep the check-in summary separate from the rationale matched by chat.
    return [offer.kind === 'checkin' ? { ...offer, summary: string(raw.summary) } : offer]
  })
  return {
    rev: typeof data.rev === 'number' ? data.rev : 0,
    enabled: record(data.settings).enabled !== false && data.enabled !== false,
    fields: data.fields === true,
    files: data.files === true,
    settings,
    goals: Array.isArray(data.goals) ? data.goals.map(listedGoal) : undefined,
    teams: data.goal_bots === true,
    customRepeat: data.custom_repeat === true,
    repeats: Array.isArray(data.repeats)
      ? data.repeats.map(string).filter((r) => repeatRules.includes(r))
      : [],
    ideaConnectors: records(record(data.available_sources).connectors).flatMap(app => {
      const id = string(app.id)
      if (!/^(mcp|composio):.+/.test(id)) return []
      return [{ id, name: string(app.name) || id, bots: Array.isArray(app.bots) ? app.bots.map(string).filter(Boolean) : [] }]
    }),
    ideas: Array.isArray(data.suggestions)
      ? records(data.suggestions).map((i) => ({
          id: string(i.id),
          title: string(i.title),
          why: string(i.why),
          help: string(i.help),
          bot: string(i.bot),
          who: string(i.who),
        }))
      : undefined,
    offers,
    warning: string(data.warning),
    sections: Array.isArray(data.sections)
      ? data.sections.map(record).flatMap((s) => {
          const id = string(s.id),
            name = string(s.name)
          return id && name
            ? [{ id, name, today: s.today !== false, ...(string(s.color) ? { color: string(s.color) } : {}),
                ...(string(s.icon) && { icon: string(s.icon) }), ...(string(s.bot) && { bot: string(s.bot) }),
                ...(s.adds === 'ask' || s.adds === 'auto' ? { adds: s.adds as 'ask' | 'auto' } : {}),
                ...(string(s.checked_at) && { checked_at: string(s.checked_at) }) }]
            : []
        })
      : undefined,
    tasks: data.tasks.map(normalizeTask),
  }
}

// Only accept user-editable fields. Never forward task revisions, chat links,
// history, automation flags or other gateway-managed fields from the renderer.
export function serializeTaskFields(input: unknown): TaskUpdate {
  const raw = record(input)
  if ('keep_open' in raw) {
    if (raw.keep_open !== true || Object.keys(raw).length !== 1)
      throw new Error('Review the request to close this task.')
    return { keep_open: true }
  }
  if ('keep' in raw) {
    if (raw.keep !== true || Object.keys(raw).length !== 1) throw new Error('Refresh the task before making changes.')
    return { keep: true }
  }
  const out: TaskFields = {}
  function text(value: unknown, max: number) {
    if (typeof value !== 'string' || value.length > max) throw new Error('Invalid task field.')
    return value
  }
  if ('title' in raw) {
    out.title = text(raw.title, 200).trim()
    if (!out.title) throw new Error('Enter a task title.')
  }
  if ('notes' in raw) out.notes = text(raw.notes, 4000)
  if ('who' in raw) {
    if (raw.who !== 'me' && raw.who !== 'bot' && raw.who !== 'together')
      throw new Error('Invalid task owner.')
    out.who = raw.who
  }
  if ('bot' in raw) {
    out.bot = raw.bot === null ? null : text(raw.bot, 64)
    if (out.bot !== null && !/^[a-z0-9][a-z0-9_-]*$/i.test(out.bot)) throw new Error('Invalid task Bot.')
  }
  if ('section' in raw) out.section = raw.section === null ? null : text(raw.section, 64)
  for (const key of ['goal', 'milestone'] as const) {
    if (key in raw) out[key] = raw[key] === null ? null : text(raw[key], 64)
  }
  if ('starts' in raw) {
    out.starts = raw.starts === null ? null : text(raw.starts, 10)
    if (out.starts !== null && !validDay(out.starts)) throw new Error('Choose a valid start date.')
  }
  if ('alert' in raw) {
    if (
      raw.alert !== null &&
      (typeof raw.alert !== 'number' || !Number.isInteger(raw.alert) || raw.alert < 0 || raw.alert > 10080)
    )
      throw new Error('Choose a reminder up to one week before the deadline.')
    out.alert = raw.alert
  }
  if ('repeat' in raw) {
    out.repeat = raw.repeat === null ? null : text(raw.repeat, 32)
    if (out.repeat !== null && !repeatRules.includes(out.repeat) && !customRepeat.test(out.repeat))
      throw new Error('Choose a supported repeat interval.')
  }
  if ('position' in raw) {
    if (typeof raw.position !== 'number' || !Number.isFinite(raw.position))
      throw new Error('Choose a valid task position.')
    out.position = raw.position
  }
  if ('due' in raw) {
    out.due = raw.due === null ? null : text(raw.due, 40)
    if (
      out.due !== null &&
      (!validDay(out.due.slice(0, 10)) ||
        !/^\d{4}-\d\d-\d\d(?:T|$)/.test(out.due) ||
        !Number.isFinite(Date.parse(out.due)))
    )
      throw new Error('Choose a valid due date.')
  }
  if ('status' in raw) {
    const status = taskStatuses.find((value) => value === raw.status)
    if (!status) throw new Error('Invalid task status.')
    out.status = status
  }
  if ('priority' in raw) {
    if (typeof raw.priority !== 'number' || ![0, 1, 2, 3].includes(raw.priority))
      throw new Error('Invalid task priority.')
    out.priority = raw.priority
  }
  if ('tags' in raw) {
    if (!Array.isArray(raw.tags) || raw.tags.length > 10) throw new Error('Use up to 10 tags.')
    out.tags = raw.tags.map((value) => text(value, 30))
  }
  if ('steps' in raw) {
    if (!Array.isArray(raw.steps) || raw.steps.length > 50) throw new Error('Use up to 50 steps.')
    out.steps = raw.steps.map((value) => {
      const item = step(value)
      if (!text(item.id, 64) || !text(item.title, 120).trim()) throw new Error('Invalid task step.')
      return item
    })
  }
  if (!Object.keys(out).length) throw new Error('No task changes to save.')
  return out
}
