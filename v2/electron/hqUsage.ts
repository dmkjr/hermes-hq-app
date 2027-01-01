import type { HQUsage } from '../src/shared/hqHost'
import type { Ops } from '../src/shared/types'
import { record } from '../src/shared/identity'
import type { ClawWire } from './claw/page'

/** What the replies of HQ's own Bots took, of one of them or of all. */
export async function hqUsage(q: Ops['hqUsage'][0], wire: ClawWire): Promise<HQUsage> {
  if (!wire.supports('hq.usage.get')) throw Error('This action isn’t available for these Bots.')
  const answer = record(await wire.request('hq.usage.get', { days: q.days, ...(q.bot ? { agentId: q.bot } : {}) }, 30000))
  if (!['daily', 'models', 'bots'].every((part) => Array.isArray(answer[part])) || !answer.total) throw Error('HQ couldn’t read the usage. Try again.')
  return answer as HQUsage
}
