export const cloudLabels = {
  create: 'Create agent',
  start: 'Start agent',
  stop: 'Stop agent',
  restart: 'Restart agent',
  rename: 'Rename agent',
  resize: 'Change compute',
  grow_disk: 'Grow storage',
  update_image: 'Update Hermes',
  update_env: 'Environment variables',
  set_feature: 'Team Gateway',
  destroy: 'Delete agent',
}
export type CloudAction = keyof typeof cloudLabels
export type CloudField = {
  name: string
  type: 'string' | 'integer' | 'number' | 'boolean' | 'password'
  choices?: string[]
  initial?: string
  required: boolean
  min?: number
  max?: number
  length?: number
}
export type CloudAgent = {
  id: string
  name: string
  status: string
  /** Nous says it sleeps, whatever its status reads. */
  sleeping?: boolean
  health?: string
  address?: string
  version?: string
  model?: string
  size?: string
  cpu?: number
  memory?: number
  disk?: number
  diskChoices: number[]
  team?: boolean
  platforms?: string[]
  env: string[]
  region?: string
  deletes?: string
  cost?: string
  organization?: string
}
export type CloudForm = { action: CloudAction; fields: CloudField[] }
export type CloudValues = Record<string, string>
export type CloudDraft = { action: CloudAction; agent?: string; values: CloudValues }
export type CloudReview = {
  id: string
  name: string
  action: CloudAction
  lines: string[]
  warning: string
  cost?: string
  /** HQ's own figures for the sizes it knows. */
  price?: string[]
  paid: boolean
}
/** An agent Nous is still building. `made` is when this Mac asked for it. */
export type CloudBuilding = { id?: string; name: string; size?: string; made: number }
export type CloudView = {
  account?: string
  agents: CloudAgent[]
  forms: CloudForm[]
  selected?: string
  building?: CloudBuilding
  review?: CloudReview
  message?: string
  organization?: string
  balance?: string
}
export type CloudCommand =
  | { kind: 'list'; refresh?: boolean }
  | { kind: 'login' }
  | { kind: 'logout' | 'discard'; account: string }
  | { kind: 'detail'; account: string; agent: string; refresh?: boolean }
  | { kind: 'desktop'; account: string; agent: string }
  /** This window's own gateway: its hosted Desktop, with or without a Nous Portal sign-in. */
  | { kind: 'gatewayDesktop' }
  /** Forgets the hosted Desktop's saved sign-in for one agent address and closes its window. */
  | { kind: 'desktopSignOut'; address: string }
  /** `building`: a machine that just came up can answer with an error for a few seconds. */
  | { kind: 'connect'; account: string; agent: string; building?: boolean }
  | { kind: 'review'; account: string; draft: CloudDraft }
  | { kind: 'confirm'; account: string; review: string; name?: string; paid: boolean }
export const cloudOnline = (status: string) => /^(running|started|active|ready|healthy|awake)$/i.test(status)
export const cloudAsleep = (status: string) =>
  /^(stopped|paused|suspended|sleeping|asleep|idle)$/i.test(status)
/** An agent Nous marks as sleeping went idle by itself, wakes when opened, and costs the same as running until
 * someone stops it. Without that mark, a sleeping status counts as stopped, as on iPhone. */
export const cloudStopped = (agent: Pick<CloudAgent, 'status' | 'sleeping'>) =>
  cloudAsleep(agent.status) && !agent.sleeping
export const cloudFailed = (status: string) => /^(failed|error|errored|destroyed|deleted)$/i.test(status)
export const cloudHost = (address?: string) =>
  (address && URL.parse(address)?.hostname.toLowerCase().replace(/\.$/, '')) || undefined
/** The hosted agent behind a gateway's address or host name. Nous addresses carry no port. */
export const agentAt = <A extends Pick<CloudAgent, 'address'>>(agents: readonly A[], address?: string) => {
  const host = cloudHost(address) ?? cloudHost(address && 'https://' + address)
  return host ? agents.find((agent) => cloudHost(agent.address) === host) : undefined
}
export const cloudPending = (status: string) =>
  /^(starting|creating|provisioning|waking|resizing|updating|stopping|restarting|pending|destroying)$/i.test(
    status,
  )
/** Ready for a sign-in: an address and a gateway that answers. */
export const cloudReady = ({ address, health, status }: Pick<CloudAgent, 'address' | 'health' | 'status'>) =>
  !!address &&
  !cloudAsleep(status) &&
  !cloudPending(status) &&
  (/^(active|healthy|ok|up|ready)$/i.test(health ?? '') ||
    ((!health || /^unknown$/i.test(health)) && cloudOnline(status)))
export const cloudFieldLabel = (value: string) =>
  value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/\bgb\b/i, 'GB')
