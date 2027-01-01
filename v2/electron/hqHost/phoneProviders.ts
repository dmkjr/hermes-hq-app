import type { HQProvider, HQProviderID } from '../../src/shared/hqHost'
import { string } from '../../src/shared/identity'
import { confirmRequired, type PhoneCaller } from './phoneBots'
import type { ConnectInput, HostProviders } from './providers'
import { HostError, type Fields } from './types'

// Models & keys from a phone. A key only ever goes in: no answer, event or error brings one back. Codex and Claude Code
// keep their own sign-in on the Mac, so here they are only listed.

type Deps = {
  bots(): { id: string }[]
  checkWritable(): void
  emit(event: string, payload: Fields): void
  now(): number
  /** Remembers what each provider is called, for the names beside models. */
  named(list: HQProvider[]): void
}
type Method = { scope: 'read' | 'admin'; run(p: Fields, by?: PhoneCaller): unknown }
type PhoneProvider = HQProvider & { saved: boolean }

const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const known = /^(?:anthropic|openai|openrouter|ollama|lmstudio|codex|claude-code|custom-[0-9a-f]{8})$/
const isCustom = (id: string) => id.startsWith('custom')
const providerOf = (value: unknown) => {
  const id = string(value)
  if (!known.test(id)) throw invalid('HQ doesn’t know this provider.')
  return id as HQProviderID
}
const text = (value: unknown, most: number, message: string) => {
  if (value === undefined) return
  if (typeof value !== 'string' || value.length > most) throw invalid(message)
  return value
}
/** The sentences are written for the page on the Mac. Read elsewhere, “this Mac” would be the wrong device. */
const away = (sentence: string) => sentence.replace(/\bthis Mac\b/g, 'your Mac')
async function forPhone<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof HostError && away(error.message) !== error.message) throw new HostError(error.code, away(error.message), error.details)
    throw error
  }
}

/** Tells phones and windows that providers changed, so that they read the list and its models again. */
export function providersChanged(emit: Deps['emit']) {
  emit('hq.providers.changed', {})
  emit('agents.changed', { action: 'updated' })
}

export function providerMethods(providers: HostProviders, deps: Deps): Record<string, Method> {
  /** Every Bot may use a provider, so one with Full access decides who may change them. */
  const everyone = (by: PhoneCaller) => {
    try {
      for (const bot of deps.bots()) by.check(bot.id)
    } catch (error) {
      if (!(error instanceof HostError) || error.code !== 'FULL_ACCESS') throw error
      throw new HostError('FULL_ACCESS', 'One of your Bots has Full access, so this phone can’t change this. Change it on your Mac.', { code: 'FULL_ACCESS' })
    }
  }
  const may = (by: PhoneCaller) => {
    try {
      everyone(by)
      return true
    } catch {
      return false
    }
  }
  const shown = (provider: HQProvider): PhoneProvider => ({
    ...provider, ...(provider.detail ? { detail: away(provider.detail) } : {}), saved: providers.kept(provider.id),
  })
  const list = async (refresh = false) => {
    const all = await providers.list(refresh)
    deps.named(all)
    return all.map(shown)
  }
  /** Whoever sits at the Mac hears of it, with the server's own address, as a name can say anything. */
  const tell = (by: PhoneCaller, action: 'added' | 'changed' | 'renamed' | 'removed', { name, address }: Seen, renamed?: string) => {
    providersChanged(deps.emit)
    const { id, name: phone } = by.phone
    deps.emit('hq.access.changed', {
      kind: 'provider', action, phone: { id, name: phone }, name: address ? `${name} (${new URL(address).host})` : name,
      ...(renamed ? { renamed } : {}), at: deps.now(),
    })
  }
  const change = (p: Fields, by: PhoneCaller) => {
    everyone(by)
    if (p.confirm !== true) throw confirmRequired()
  }

  return {
    'hq.providers.list': {
      scope: 'read',
      run: async (p, by) => ({ storage: providers.storage(), providers: await list(p.refresh === true), canChange: may(by!) }),
    },
    'hq.providers.connect': {
      scope: 'admin',
      run: (p, by) => forPhone(async () => {
        const provider: ConnectInput['provider'] = p.provider === 'custom' ? 'custom' : providerOf(p.provider)
        const input: ConnectInput = {
          provider,
          key: text(p.key, 8192, 'Paste the whole key and nothing else.'),
          address: text(p.address, 2048, 'Check the address.'),
          name: text(p.name, 200, 'Choose a shorter name.'),
        }
        const before = provider !== 'custom' && providers.isSaved(provider)
        // A server someone names gets to read what Bots send it.
        const careful = before || isCustom(provider) || ((provider === 'ollama' || provider === 'lmstudio') && !!input.address?.trim())
        if (careful) change(p, by!)
        let again = before
        const id = await providers.connect(input, (id) => {
          by!.here()
          deps.checkWritable()
          if (careful) everyone(by!)
          again = providers.isSaved(id)
        })
        tell(by!, again ? 'changed' : 'added', seen(providers, id))
        const status = await providers.one(id)
        deps.named([status])
        return { provider: shown(status) }
      }),
    },
    'hq.providers.rename': {
      scope: 'admin',
      run: (p, by) => forPhone(async () => {
        const id = providerOf(p.provider)
        if (!isCustom(id)) throw invalid('Only a server you added can be renamed.')
        const name = text(p.name, 200, 'Choose a shorter name.')
        change(p, by!)
        const before = seen(providers, id)
        const after = providers.rename(id, name)
        if (after !== before.name) tell(by!, 'renamed', before, after)
        const status = await providers.one(id)
        deps.named([status])
        return { provider: shown(status) }
      }),
    },
    'hq.providers.disconnect': {
      scope: 'admin',
      run: (p, by) => forPhone(async () => {
        const id = providerOf(p.provider)
        if (id === 'codex' || id === 'claude-code' || providers.isSaved(id)) {
          if (providers.isSaved(id)) change(p, by!)
          const before = seen(providers, id)
          await providers.disconnect(id)
          tell(by!, 'removed', before)
        }
        return { providers: await list() }
      }),
    },
  }
}
type Seen = { name: string; address?: string }
/** What the person knows a provider by, and where a server of their own is. */
function seen(providers: HostProviders, id: HQProviderID): Seen {
  const { name, address } = providers.about(id)
  // Ollama and LM Studio run on this Mac unless someone says otherwise.
  const elsewhere = (id === 'ollama' || id === 'lmstudio') && address && !/^(?:127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(address).hostname)
  return { name, ...((isCustom(id) || elsewhere) && address ? { address } : {}) }
}
