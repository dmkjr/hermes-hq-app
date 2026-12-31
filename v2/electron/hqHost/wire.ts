import type { Hooks, Wire } from '../openClawChat'
import type { HQHost } from './host'
import { phoneEvent, phoneEvents } from './phoneRules'
import type { Fields, Principal } from './types'

/** The person at this computer. */
export const localPrincipal: Principal = {
  scopes: new Set(['operator.read', 'operator.write', 'operator.approvals', 'operator.questions', 'operator.admin']),
}

const gone = () => Object.assign(Error('HQ closed this connection. Refresh and try again.'), { code: 'CONNECTION_LOST' })

/**
 * Connects one client inside the app, as `new HQChat(hostWire(host), emit)`. There is no port and nothing to sign in to.
 * Closing it only stops listening: replies under way go on.
 */
export function hostWire(host: HQHost, principal: Principal = localPrincipal): (hooks: Hooks) => Wire {
  return (hooks) => {
    let state: 'new' | 'open' | 'closed' = 'new'
    let off: (() => void) | undefined
    const end = () => {
      state = 'closed'
      off?.()
      off = undefined
    }
    return {
      get ready() {
        return state === 'open'
      },
      // Async, so a host that has closed rejects instead of throwing.
      connect: async (): Promise<Fields> => {
        if (state === 'closed') throw gone()
        const hello = host.hello(undefined, principal)
        if (state === 'new') {
          state = 'open'
          off = host.listen((event, payload) => {
            if (state !== 'open') return
            if (principal.phone && !phoneEvents.has(event)) return
            if (event !== 'shutdown') return hooks.onEvent(event, principal.phone ? phoneEvent(event, payload) : payload)
            end()
            hooks.onClose()
          })
        }
        return hello
      },
      close: end,
      async request(method, params = {}) {
        if (state !== 'open') throw gone()
        const reply = await host.request(method, params, principal)
        // `close` may have run while the host was answering.
        if ((state as string) !== 'open') throw gone()
        return reply
      },
    }
  }
}
