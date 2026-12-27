import type { TaskInfo } from './agent'
import { cardLine, runningFor, wontRun } from './kanbanCare'
import { uiText } from './localization'

export const factoryStages = ['find', 'build', 'check', 'ship'] as const
export type FactoryStage = (typeof factoryStages)[number]
export type CardPull = { url: string; number: number }

const stageOf = new Map<string, FactoryStage>([
  ['triage', 'find'],
  ['todo', 'find'],
  ['scheduled', 'find'],
  ['ready', 'build'],
  ['running', 'build'],
  ['review', 'check'],
  ['done', 'ship'],
])
// These blocks clear by themselves. Every other kind waits for a person.
const blockedStage = new Map<string, FactoryStage>([
  ['dependency', 'find'],
  ['transient', 'build'],
])
const day = 86_400
/** Hermes itself gives up on a worker after an hour without a sign of life. Say so well before that. */
const quietAfter = 15 * 60

/** The pull request a card must deliver. Other contracts name only a repository, or nothing. */
export function cardPull(contract: unknown): CardPull | undefined {
  if (typeof contract !== 'string') return
  const match = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/([1-9][0-9]{0,9})$/.exec(contract)
  return match ? { url: contract, number: Number(match[1]) } : undefined
}

/** Hermes retries such a card by itself, without counting a failure, and says why only here. */
export const modelLimited = (status: unknown, error: unknown) =>
  status === 'ready' && typeof error === 'string' && error.includes('exited rate-limited')

export type Factory = {
  needs: TaskInfo[]
  stages: Record<FactoryStage, TaskInfo[]>
  /** Finished more than a week ago, or at an unknown time. They stay in Board and List. */
  earlier: number
  working: number
  finished: number
  before: number
  /** Median seconds from added to finished, over the last seven days. */
  pace?: number
}

export function factory(tasks: TaskInfo[], fallback?: string, now = Date.now()): Factory {
  const seconds = now / 1000
  const out: Factory = {
    needs: [],
    stages: { find: [], build: [], check: [], ship: [] },
    earlier: 0,
    working: 0,
    finished: 0,
    before: 0,
  }
  const spans: number[] = []
  for (const task of tasks) {
    if (task.status === 'archived') continue
    const stage = task.status === 'blocked' ? blockedStage.get(task.blockKind || '') : stageOf.get(task.status)
    // A stage HQ doesn't know yet still belongs in front of someone.
    if (!stage || wontRun({ ...task, fallback })) {
      out.needs.push(task)
      continue
    }
    if (task.status === 'running') out.working++
    if (stage !== 'ship') {
      out.stages[stage].push(task)
      continue
    }
    const age = task.completedAt ? seconds - task.completedAt : Infinity
    if (age >= 7 * day) {
      out.earlier++
      if (age < 14 * day) out.before++
      continue
    }
    out.finished++
    out.stages.ship.push(task)
    if (task.createdAt && task.completedAt! >= task.createdAt) spans.push(task.completedAt! - task.createdAt)
  }
  out.stages.build.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
  out.stages.ship.sort((a, b) => b.completedAt! - a.completedAt!)
  if (spans.length) {
    spans.sort((a, b) => a - b)
    const middle = spans.length >> 1
    out.pace = spans.length % 2 ? spans[middle] : (spans[middle - 1] + spans[middle]) / 2
  }
  return out
}

/** What the factory says about one card, most pressing first. */
export function factoryLines(task: TaskInfo, fallback?: string, now = Date.now()) {
  const lines: { text: string; alert: boolean; quiet?: boolean }[] = []
  const line = cardLine({ ...task, fallback }, now)
  if (line) lines.push(line)
  if (task.status === 'running' && task.heartbeatAt && now / 1000 - task.heartbeatAt >= quietAfter)
    lines.push({ text: uiText('No activity for %@').replace('%@', runningFor(task.heartbeatAt, now)), alert: true })
  if (task.limited) lines.push({ text: uiText('Model credits or limit reached'), alert: true })
  if (task.failures)
    lines.push({
      text:
        task.failures === 1
          ? uiText('Last run failed')
          : uiText('Last %@ runs failed').replace('%@', String(task.failures)),
      alert: true,
    })
  if (task.pull) {
    // Hermes finishes such a card only once the required checks pass. It says nothing about merging.
    const name = uiText('Pull request') + ' #' + task.pull.number
    const passed = task.status === 'done'
    lines.push({ text: passed ? name + ' · ' + uiText('Checks passed') : name, alert: false, quiet: !passed })
  }
  return lines
}
