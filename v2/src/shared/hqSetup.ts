import type { HQProvider } from './hqHost'

// The apps people already pay for come first, then what runs on this computer, then keys.
const order: string[] = ['claude-code', 'codex', 'ollama', 'lmstudio', 'anthropic', 'openai', 'openrouter']
const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length)
export const sortProviders = (providers: readonly HQProvider[]) =>
  [...providers].sort(
    (a, b) => Number(b.state === 'ready') - Number(a.state === 'ready') || place(a.id) - place(b.id),
  )

/** What someone starting from nothing knows about themselves. */
export type Way = 'plan' | 'free' | 'key' | 'all'
const kinds: Record<Exclude<Way, 'all'>, HQProvider['kind']> = { plan: 'app', free: 'local', key: 'key' }
export const wayProviders = (way: Way, providers: readonly HQProvider[]) =>
  way === 'all' ? [...providers] : providers.filter((provider) => provider.kind === kinds[way])
export const nothingReady = (providers: readonly HQProvider[]) => !providers.some((provider) => provider.state === 'ready')

export const checkAgainEvery = 5000
/** How long to wait before looking again, so switching windows quickly asks once. */
export const checkDelay = (last: number, now: number) => Math.max(0, Math.min(checkAgainEvery, last + checkAgainEvery - now))

/** Said wherever a schedule is made. The Bots stop when HQ does. */
export const scheduleWords =
  'Schedules run while HQ is open and this Mac is awake. A missed one runs once when both are true again.'
