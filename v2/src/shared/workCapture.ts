import type { TaskChange, TaskDetail, TaskInfo } from './agent'
import type { JobFields } from './jobs'
import { recurrence, wordsSchedule, type JobWords } from './jobSchedule'

export function cardDraft(text: string, bots: { id: string; name: string }[]) {
  const draft: { title: string; priority?: number; assignee?: string } = { title: text.trim() }
  const levels: Record<string, number> = { low: 1, medium: 2, normal: 2, high: 3, urgent: 5 }
  for (let i = 0; i < 2; i++) {
    const priority = /[,\s]+(?:(low|medium|normal|high|urgent)[ -]+priority|priority\s+(\d{1,4}))[.!]?$/i.exec(draft.title)
    const person = /[,\s]+(?:assign(?:ed)?\s+to\s+@?|@)([^,\n]+?)[.!]?$/i.exec(draft.title)
    if (priority && draft.priority === undefined) {
      draft.priority = priority[1] ? levels[priority[1].toLowerCase()] : Number(priority[2])
      draft.title = draft.title.slice(0, priority.index)
    } else if (person && !draft.assignee) {
      const matches = bots.filter(b => [b.id, b.name].some(s => s.toLowerCase() === person[1].toLowerCase()))
      if (matches.length !== 1) break
      draft.assignee = matches[0].id
      draft.title = draft.title.slice(0, person.index)
    } else break
  }
  return draft.title ? draft : { title: text.trim() }
}

// A drop opens the same review as the keyboard actions. Never infer a dispatch or a result.
export function cardMove(task: TaskDetail, lane: string): TaskChange | undefined {
  const { status, revision } = task
  if (!task.writable || status === lane || status === 'archived') return
  if (lane === 'blocked') return { action: 'block', revision, text: '' }
  if (lane === 'done') return { action: 'complete', revision, text: '' }
  if (status === 'review' && lane === 'todo' || status === 'running' && lane === 'review') return
  if (lane === 'ready' && task.parents.some(p => !['done', 'archived'].includes(p.status))) return
  if (lane === 'ready' || lane === 'triage' || lane === 'todo' || lane === 'review')
    return { action: 'move', lane, revision }
}

export const INITIAL_DONE_CAP = 15
export const DONE_PAGE_STEP = 20

/** Hermes lists cards by priority, then oldest first. Finished cards read better with the latest on top. */
export function latestFirst<T extends Pick<TaskInfo, 'createdAt' | 'completedAt'>>(rows: T[]) {
  const at = (row: T) => row.completedAt ?? row.createdAt ?? 0
  return [...rows].sort((a, b) => at(b) - at(a))
}

/** Cap completed/archived Kanban columns initially unless searching, with Show more pagination. */
export function visibleColumnRows<T>(status: string, rows: T[], limit: number, searching: boolean) {
  if (searching || (status !== 'done' && status !== 'archived') || rows.length <= limit) {
    return { rows, remaining: 0 }
  }
  return { rows: rows.slice(0, limit), remaining: rows.length - limit }
}

/** The step a card's menu offers first. The board or a Bot sets Running, Review and Scheduled. */
export function quickMove(status: string) {
  return ({ blocked: 'Unblock', triage: 'Mark Ready', todo: 'Mark Ready', done: 'Reopen' } as Record<string, string>)[status]
}
/** Where a card's menu can send it, as on the iPhone. Each opens the same review as a drop, and Hermes has the last word.
 *  Hermes returns a card in Review to Ready even when asked for Todo, so only Ready is offered there. */
export function menuLanes(status: string) {
  if (status === 'archived') return []
  return ['triage', 'todo', 'ready', 'blocked', 'done'].filter((lane) => lane !== status && (status !== 'review' || lane !== 'todo'))
}

/** What a menu or a drop asks for. The card opens on the review of it, and nothing is sent until you confirm. */
export type CardRequest = { status: string } & (
  | { lane: string }
  | { assign: string }
  | { action: 'archive' | 'delete' | 'unblock' }
)
export function requestedChange(task: TaskDetail, request: CardRequest): TaskChange | undefined {
  const { revision, status } = task
  if (!task.writable || request.status !== status) return
  if ('lane' in request) return cardMove(task, request.lane)
  if ('assign' in request) return status === 'archived' ? undefined
    : { action: 'assign', revision, assignee: request.assign }
  if (request.action === 'unblock')
    return status === 'blocked' || status === 'scheduled' ? { action: 'unblock', revision } : undefined
  if (request.action === 'delete') return { action: 'delete', revision, ...(status !== 'archived' && { from: status }) }
  return status === 'running' || status === 'archived' ? undefined : { action: 'archive', revision, from: status }
}

// The words can also come first: "Every Monday at 12 pm, recap". Anywhere else they are part of the job.
function readJob(text: string) {
  const ended = recurrence(text)
  if (ended) return ended
  const input = text.trim()
  const cadence = /^(daily|every day|weekdays|every weekday|weekends|every (?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)) at (\d\d?)(?::([0-5]\d))?(?:\s*(am|pm)(?![a-z.])|(?!\s*[ap]\.?m))(?=$|[,\s])/i.exec(input)
  let prompt = input, schedule = ''
  if (cadence) {
    const [, when, clock, minute, period] = cadence
    const hour = Number(clock)
    if (period ? hour > 0 && hour <= 12 : hour <= 23) {
      const h = period ? hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0) : hour
      const day = when.toLowerCase().replace(/^every /, '')
      const index = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'].indexOf(day)
      const days = index >= 0 ? index : day.startsWith('weekday') ? '1-5' : day === 'weekends' ? '0,6' : '*'
      schedule = [Number(minute || 0), h, '*', '*', days].join(' ')
      prompt = input.replace(cadence[0], ' ').replace(/^\s*,\s*|,\s*$/g, '').trim()
    }
  }
  return { prompt, schedule }
}
export const jobSchedule = (draft: JobWords) => wordsSchedule(draft, readJob)
export const readJobWords = readJob
/** What the form opens with. The name is left to the form, which offers one from the instructions. */
export function jobDraft(words: string | JobWords): JobFields {
  const draft = typeof words === 'string' ? { text: words } : words
  return { name: '', prompt: draft.keep ? draft.text.trim() : readJob(draft.text).prompt, schedule: jobSchedule(draft) ?? '',
    deliver: 'bot-chat', model: '', provider: '' }
}
