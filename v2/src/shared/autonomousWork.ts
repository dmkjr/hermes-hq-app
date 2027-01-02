import { goalDetails } from './goalChat'
import type { HQTask, ListedGoal } from './tasks'

/** Lifecycle phases for autonomous project execution with in-depth research. */
export type AutonomousPhase =
  | 'researching'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'blocked'
  | 'done'

export type ResearchFinding = {
  topic: string
  summary: string
  source?: string
  confidence?: 'high' | 'medium' | 'low'
}

export type ResearchBrief = {
  goalId: string
  goalTitle: string
  updatedAt: string
  findings: ResearchFinding[]
  constraints: string[]
  unknowns: string[]
  risks: string[]
  recommendedApproach?: string
}

export type AutonomousState = {
  phase: AutonomousPhase
  hasBrief: boolean
  hasPlan: boolean
  openTasks: number
  doneTasks: number
  verified: boolean
  blocker?: string
  needsApproval?: boolean
  outOfTurns?: boolean
}

type GoalRef = Pick<ListedGoal, 'id' | 'title' | 'why' | 'due' | 'measure' | 'milestones'>

const cleanLine = (value: string, max = 280) =>
  value
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max)

/** Deterministic phase transition for an autonomous project run. */
export function nextAutonomousPhase(state: AutonomousState): AutonomousPhase {
  if (state.blocker?.trim() || state.needsApproval) return 'blocked'
  if (state.doneTasks > 0 && state.openTasks === 0 && state.verified) return 'done'
  if (!state.hasBrief) return 'researching'
  if (!state.hasPlan) return 'planning'
  if (state.openTasks > 0) return 'executing'
  if (!state.verified) return 'verifying'
  return 'done'
}

/** Human-readable label for a phase badge in project/goal UI. */
export function autonomousPhaseLabel(phase: AutonomousPhase): string {
  switch (phase) {
    case 'researching':
      return 'Researching'
    case 'planning':
      return 'Planning'
    case 'executing':
      return 'Executing'
    case 'verifying':
      return 'Verifying'
    case 'blocked':
      return 'Needs decision'
    case 'done':
      return 'Done'
  }
}

/** Format a structured Research Brief into concise markdown for a Goal Page or chat handoff. */
export function formatResearchBrief(brief: ResearchBrief): string {
  const lines: string[] = [`# Research Brief: ${cleanLine(brief.goalTitle, 140)}`, `Updated: ${brief.updatedAt}`, '']
  if (brief.recommendedApproach?.trim()) {
    lines.push('## Recommended Approach', cleanLine(brief.recommendedApproach, 600), '')
  }
  if (brief.findings.length) {
    lines.push('## Key Findings')
    for (const f of brief.findings) {
      const conf = f.confidence ? ` [${f.confidence}]` : ''
      const src = f.source?.trim() ? ` (${cleanLine(f.source, 160)})` : ''
      lines.push(`- **${cleanLine(f.topic, 100)}**${conf}: ${cleanLine(f.summary, 320)}${src}`)
    }
    lines.push('')
  }
  if (brief.constraints.length) {
    lines.push('## Constraints', ...brief.constraints.map((c) => `- ${cleanLine(c, 220)}`), '')
  }
  if (brief.unknowns.length) {
    lines.push('## Open Unknowns', ...brief.unknowns.map((u) => `- ${cleanLine(u, 220)}`), '')
  }
  if (brief.risks.length) {
    lines.push('## Risks & Mitigations', ...brief.risks.map((r) => `- ${cleanLine(r, 220)}`), '')
  }
  lines.push(`(Goal id ${brief.goalId})`)
  return lines.join('\n')
}

/**
 * Prompt instructing the lead Bot to perform in-depth research before proposing
 * a plan, recording a Research Brief and only asking decisions research can't resolve.
 */
export function researchPlanRequest(
  goal: GoalRef,
  options?: { allowWebResearch?: boolean; depth?: 'standard' | 'deep'; now?: Date },
): string {
  const depth = options?.depth ?? 'deep'
  const external =
    options?.allowWebResearch !== false
      ? 'Also research current best practices, docs, and prior art online where relevant, citing sources.'
      : 'Stay within local files, notes, and memory (no external web lookup).'
  return [
    `Lead autonomous project work for “${cleanLine(goal.title, 160)}” starting with ${depth} research.`,
    goalDetails(goal, options?.now),
    'Phase 1 — Research before planning:',
    `1. Inspect local context first: relevant repo files, notes, history, earlier attempts, and constraints. ${external}`,
    '2. Record a concise Research Brief on the Goal Page (goals_update with stands and page): key findings with sources, constraints, open unknowns, risks, and recommended approach.',
    '3. Keep reversible investigation moving without waiting on me. Ask at most three focused questions ONLY for genuine decisions or ambiguity that your research could not resolve.',
    '4. Then offer the execution plan with goals_offer (kind "plan"): milestones, concrete verifiable tasks, who owns each, and built_on summarizing what the research proved.',
    'Do not execute irreversible actions (deploys, external sends, destructive deletes) without my approval.',
  ].join('\n')
}

/**
 * Prompt for mid-execution research when an autonomous task hits an unknown,
 * unexpected failure, or blocker before escalating to the user.
 */
export function midWorkResearchRequest(
  goal: Pick<ListedGoal, 'id' | 'title'>,
  task: Pick<HQTask, 'id' | 'title'>,
  blocker: string,
  options?: { allowWebResearch?: boolean },
): string {
  const external =
    options?.allowWebResearch !== false
      ? 'Check authoritative external docs/sources if local evidence is insufficient, and cite what you use.'
      : 'Use local files, logs, tests, and memory only.'
  return [
    `While working on “${cleanLine(goal.title, 160)}”, task “${cleanLine(task.title, 160)}” hit a blocker:`,
    `> ${cleanLine(blocker, 400)}`,
    'Pause blind retries and run focused research:',
    `1. Reproduce or isolate the root cause from logs/code/data. ${external}`,
    '2. Update the Research Brief on the Goal Page with what you learned (goals_update with stands and page).',
    '3. If you found a safe, reversible path forward, resume and verify it.',
    '4. Escalate with a short options list ONLY if it requires a product decision, missing credential/permission, or an irreversible action.',
    `(Goal id ${goal.id} · Task id ${task.id})`,
  ].join('\n')
}

/**
 * Prompt to resume an autonomous project at a checkpoint (for example after
 * exhausting a turn budget), carrying forward the current phase and next task.
 */
export function autonomousResumeRequest(
  goal: GoalRef,
  state: AutonomousState,
  nextTask?: Pick<HQTask, 'id' | 'title'>,
  options?: { now?: Date },
): string {
  const phase = nextAutonomousPhase(state)
  const focus = nextTask ? `Next task: “${cleanLine(nextTask.title, 160)}” (id ${nextTask.id}).` : 'No open task selected yet.'
  if (phase === 'blocked') {
    const reasons: string[] = []
    if (state.blocker?.trim()) reasons.push(`Blocker: ${cleanLine(state.blocker, 320)}.`)
    if (state.needsApproval) reasons.push('Pending approval is required before continuing.')
    return [
      `Autonomous project work for “${cleanLine(goal.title, 160)}” is paused (phase: ${autonomousPhaseLabel(phase)}).`,
      goalDetails(goal, options?.now),
      ...reasons,
      focus,
      'Do not resume execution until every listed blocker and approval requirement is resolved. Summarize the exact decision or input needed from me, keep reversible notes/brief updates current, and wait.',
    ].join('\n')
  }
  const lines = [
    `Resume autonomous project work for “${cleanLine(goal.title, 160)}” (phase: ${autonomousPhaseLabel(phase)}).`,
    goalDetails(goal, options?.now),
    focus,
    'Complete the current phase cleanly: run targeted research whenever an assumption is unverified, verify concrete outputs (tests/checks/evidence) before marking work done, and update the Goal Page with progress and remaining risks.',
    'Stop only when the goal is verified complete, or when you hit a concrete blocker needing my decision or approval.',
  ]
  return lines.join('\n')
}
