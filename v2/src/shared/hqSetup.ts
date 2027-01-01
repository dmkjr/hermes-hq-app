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

/** A saved Ollama or LM Studio address can point elsewhere. A local server can also offer cloud models. */
export function modelSharing(
  provider: Pick<HQProvider, 'id' | 'name' | 'kind' | 'address'> & { remote?: boolean },
  model: string, uiText: (key: string) => string,
) {
  const fill = (key: string, value: string) => uiText(key).replace(/%@/g, () => value)
  const { id, kind, name, address } = provider
  const url = address && URL.parse(address)
  const here = url && /^(?:localhost\.?|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname)
  if ((kind === 'local' || kind === 'custom') && here && !provider.remote && !/[:-]cloud$/i.test(model)) {
    return { detail: fill(kind === 'local'
      ? 'HQ sends messages to %@ on this Mac. Models that run here have no per-reply fee. Check the app’s settings for cloud use.'
      : 'HQ sends messages to %@ on this Mac. Check whether this server forwards them or charges for replies.', name) }
  }
  const recipient = kind === 'app' ? fill('the service you use with %@', name)
    : id === 'openrouter' ? uiText('OpenRouter and its model provider')
    : url && !here && url.host && url.host !== name ? name + ' (' + url.host + ')' : name
  const cost = kind === 'app' ? uiText('Your account’s limits and charges apply.')
    : kind === 'key' ? uiText('API use may cost extra, even with a subscription.')
    : uiText('This service may charge for replies.')
  return {
    label: fill('I agree to share data with %@', recipient),
    detail: uiText('For replies, your messages, chat history, instructions, notes, file contents and data from connected apps may leave this Mac.') + ' ' + cost,
  }
}
