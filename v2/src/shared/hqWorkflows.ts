/** HQ only. The same wire values are used by Jobs on a paired iPhone or iPad. */
export const messagePlatforms = ['slack', 'telegram', 'whatsapp', 'discord'] as const
export type WorkflowPlatform = typeof messagePlatforms[number]
export type WorkflowTrigger = 'manual' | 'schedule' | 'webhook' | WorkflowPlatform
export type WorkflowStep = { botId: string; prompt: string; contains: string; approval: boolean; notion?: boolean }
export type WorkflowDraft = {
  name: string
  trigger: WorkflowTrigger
  cron: string
  channel: string
  sender: string
  steps: WorkflowStep[]
  delivery: 'chat' | 'reply'
}
export type WorkflowRoute = {
  platform: WorkflowPlatform
  eventId: string
  botId: string
  sender: string
  channel: string
  thread?: string
  accountId?: string
}
export type WorkflowStatus = 'queued' | 'running' | 'approval' | 'sending' | 'failed' | 'done' | 'declined' | 'skipped' | 'stopped'
export type WorkflowSummary = {
  id: string
  agentId: string
  revision: number
  enabled: boolean
  name: string
  next?: number
  waiting: number
  busy: boolean
  locked: boolean
  status?: WorkflowStatus
}
export type WorkflowList = {
  bots: { id: string; name: string; locked: boolean }[]
  items: WorkflowSummary[]
}
export type WorkflowRunSummary = {
  id: string
  version: number
  started: number
  status: WorkflowStatus
  step: number
}
export type WorkflowRun = WorkflowRunSummary & {
  definition: WorkflowDraft
  revision: number
  route?: WorkflowRoute
  input: string
  history: {
    step: number
    at: number
    state: 'done' | 'approved' | 'failed' | 'skipped' | 'declined' | 'stopped'
    text: string
    sessionKey?: string
  }[]
  resultChat?: string
  workingChat?: string
  waitingFor?: 'approval' | 'question'
}
export type WorkflowDetail = {
  item: WorkflowSummary
  definition: WorkflowDraft
  runs: WorkflowRunSummary[]
  run?: WorkflowRun
  retryable?: boolean
  webhook?: string
  listening?: boolean
}
export type WorkflowChange =
  | { op: 'save'; agentId: string; id?: string; revision?: number; definition: WorkflowDraft; secret?: string }
  | { op: 'pause' | 'resume' | 'remove' | 'run'; agentId: string; id: string; revision: number }
  | { op: 'approve' | 'decline' | 'retry' | 'stop'; agentId: string; id: string; revision: number; runId: string; version: number }
export type WorkflowRequest =
  | { action: 'workflows'; operation: 'list' }
  | { action: 'workflows'; operation: 'get'; params: { agentId: string; id: string; runId?: string } }
  | { action: 'workflows'; operation: 'change'; params: WorkflowChange }
export type WorkflowReply = { list?: WorkflowList; detail?: WorkflowDetail; changed?: { id: string; runId?: string } }

export const workflowStatus: Record<WorkflowStatus, string> = {
  queued: 'Queued', running: 'Running', approval: 'Needs approval', sending: 'Sending',
  failed: 'Failed', done: 'Completed', declined: 'Declined', skipped: 'Skipped', stopped: 'Stopped',
}
export const workflowTriggers: Record<WorkflowTrigger, string> = {
  manual: 'Run manually', schedule: 'Schedule', webhook: 'Webhook',
  slack: 'Slack', telegram: 'Telegram', whatsapp: 'WhatsApp', discord: 'Discord',
}
