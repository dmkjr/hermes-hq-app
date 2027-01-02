import test from 'node:test'
import assert from 'node:assert/strict'
import {
  autonomousPhaseLabel,
  autonomousResumeRequest,
  formatResearchBrief,
  midWorkResearchRequest,
  nextAutonomousPhase,
  researchPlanRequest,
} from '../src/shared/autonomousWork'

const sampleGoal = {
  id: 'goal-123456',
  title: 'Fix HQ 2 polling storm and improve dashboard UX',
  why: 'Keep desktop responsive and cut unnecessary gateway load.',
  due: '2027-01-15',
  measure: { unit: 'calls/hr', start: 3000, now: 3000, target: 300 },
  milestones: [{ id: 'm1', title: 'Stop storm', due: null, done: false }],
}

test('nextAutonomousPhase progresses deterministically through research, plan, execute, verify, done', () => {
  assert.equal(
    nextAutonomousPhase({ phase: 'researching', hasBrief: false, hasPlan: false, openTasks: 0, doneTasks: 0, verified: false }),
    'researching',
  )
  assert.equal(
    nextAutonomousPhase({ phase: 'researching', hasBrief: true, hasPlan: false, openTasks: 0, doneTasks: 0, verified: false }),
    'planning',
  )
  assert.equal(
    nextAutonomousPhase({ phase: 'planning', hasBrief: true, hasPlan: true, openTasks: 2, doneTasks: 0, verified: false }),
    'executing',
  )
  assert.equal(
    nextAutonomousPhase({ phase: 'executing', hasBrief: true, hasPlan: true, openTasks: 0, doneTasks: 2, verified: false }),
    'verifying',
  )
  assert.equal(
    nextAutonomousPhase({ phase: 'verifying', hasBrief: true, hasPlan: true, openTasks: 0, doneTasks: 2, verified: true }),
    'done',
  )
  assert.equal(
    nextAutonomousPhase({
      phase: 'executing',
      hasBrief: true,
      hasPlan: true,
      openTasks: 1,
      doneTasks: 1,
      verified: false,
      needsApproval: true,
    }),
    'blocked',
  )
  assert.equal(
    nextAutonomousPhase({
      phase: 'verifying',
      hasBrief: true,
      hasPlan: true,
      openTasks: 0,
      doneTasks: 2,
      verified: true,
      needsApproval: true,
    }),
    'blocked',
  )
  assert.equal(
    nextAutonomousPhase({
      phase: 'verifying',
      hasBrief: true,
      hasPlan: true,
      openTasks: 0,
      doneTasks: 2,
      verified: true,
      blocker: 'Waiting on credentials',
    }),
    'blocked',
  )
})

test('formatResearchBrief produces structured markdown with goal id and citations', () => {
  const md = formatResearchBrief({
    goalId: sampleGoal.id,
    goalTitle: sampleGoal.title,
    updatedAt: '2027-01-01T20:00:00Z',
    recommendedApproach: 'Coalesce hidden previews and preserve session stamps.',
    findings: [
      { topic: 'Preview storm', summary: 'Hidden sweeps run every 30s across all 13 profiles.', source: 'app.log', confidence: 'high' },
    ],
    constraints: ['Preserve synchronous cache invalidation for active profile'],
    unknowns: ['Whether all profiles need live unread badges while hidden'],
    risks: ['Delayed badge update up to 2m when window is hidden'],
  })
  assert.match(md, /# Research Brief:/)
  assert.match(md, /\[high\]/)
  assert.match(md, /\(app\.log\)/)
  assert.match(md, /\(Goal id goal-123456\)/)
})

test('researchPlanRequest, midWorkResearchRequest, and autonomousResumeRequest include guardrails and goal ids', () => {
  const plan = researchPlanRequest(sampleGoal, { allowWebResearch: false, depth: 'deep' })
  assert.match(plan, /deep research/)
  assert.match(plan, /no external web lookup/)
  assert.match(plan, /Do not execute irreversible actions/)
  assert.match(plan, /\(Goal id goal-123456\)/)

  const mid = midWorkResearchRequest(sampleGoal, { id: 'task-1', title: 'Backoff health probe' }, '502 on plugin restart')
  assert.match(mid, /502 on plugin restart/)
  assert.match(mid, /Pause blind retries/)
  assert.match(mid, /\(Goal id goal-123456 · Task id task-1\)/)

  const resume = autonomousResumeRequest(
    sampleGoal,
    { phase: 'executing', hasBrief: true, hasPlan: true, openTasks: 1, doneTasks: 0, verified: false },
    { id: 'task-2', title: 'Add cooldown tests' },
  )
  assert.match(resume, new RegExp(autonomousPhaseLabel('executing')))
  assert.match(resume, /Add cooldown tests/)

  const blocked = autonomousResumeRequest(
    sampleGoal,
    {
      phase: 'executing',
      hasBrief: true,
      hasPlan: true,
      openTasks: 1,
      doneTasks: 1,
      verified: false,
      blocker: 'Missing API token',
      needsApproval: true,
    },
    { id: 'task-3', title: 'Deploy worker' },
  )
  assert.match(blocked, /Needs decision/)
  assert.match(blocked, /Missing API token/)
  assert.match(blocked, /Pending approval is required/)
  assert.match(blocked, /Do not resume execution/)
})
