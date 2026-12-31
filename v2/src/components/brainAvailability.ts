import { useEffect, useRef } from 'react'
import { get, set, useHQ } from '../store'
import { GBrainStatusCache } from '../shared/gbrainAvailability'
import { windowHidden } from '../windowVisibility'

export const GBRAIN_STARTUP_DELAY_MS = 300
const GBRAIN_FOCUS_COOLDOWN_MS = 30_000
const cache = new GBrainStatusCache()
const owner = (s: ReturnType<typeof get>) => JSON.stringify([s.host?.gatewayId, s.host?.favoriteAccountDigest, s.host?.engine])

// Opening a directory must not start a plugin connection to every Bot.
// Both chat panes have actions, but More and pins follow the active Bot.
export function useGBrainDiscovery() {
  const scope = useHQ(owner)
  const online = useHQ(s => s.status === 'online' && !!s.host && s.host.engine !== 'openclaw')
  const active = useHQ(s => {
    const selected = s.threads[s.key]?.profile
    const bot = s.bots.find(b => b.id === selected && !b.hidden)
    return bot?.members ? 'default' : bot?.id
  })
  const other = useHQ(s => {
    const profile = s.reply?.key && s.threads[s.reply.key]?.profile
    return profile && s.bots.some(b => b.id === profile && !b.hidden && !b.members) ? profile : undefined
  })
  const started = useRef(false)
  useEffect(() => {
    let cancelled = false
    let generation = 0
    let lastCheck = 0
    let startupTimer: ReturnType<typeof setTimeout> | undefined
    const publish = (profile: string, value: boolean | undefined) => {
      if (cancelled || owner(get()) !== scope || get().status !== 'online') return
      set(s => s.host ? { host: { ...s.host, gbrainInstalled: { ...s.host.gbrainInstalled, [profile]: value === true } } } : {})
    }
    const refresh = async (force = false) => {
      if (!online) return
      clearTimeout(startupTimer)
      startupTimer = undefined
      lastCheck = Date.now()
      const request = ++generation
      if (force) {
        cache.clear()
        set(s => s.host ? { host: { ...s.host, gbrainProfile: active, gbrainInstalled: undefined } } : {})
      }
      const remaining = [...new Set([active, other].filter((id): id is string => !!id))]
      // Bound probes to two concurrent profile-scoped authenticated reads.
      await Promise.all([0, 1].map(async () => {
        while (remaining.length && !cancelled && request === generation) {
          const profile = remaining.shift()!
          const value = await cache.read(scope, profile, () => window.hq.call('gbrain', { profile, action: 'status' }))
          if (request === generation) publish(profile, value)
        }
      }))
    }
    if (!online) {
      cache.clear()
      set(s => s.host?.gbrainInstalled ? { host: { ...s.host, gbrainProfile: active, gbrainInstalled: undefined } } : {})
    } else {
      set(s => s.host ? { host: { ...s.host, gbrainProfile: active, gbrainInstalled: undefined } } : {})
      if (!started.current) {
        started.current = true
        startupTimer = setTimeout(() => { void refresh() }, GBRAIN_STARTUP_DELAY_MS)
      } else {
        void refresh()
      }
    }
    const foreground = () => {
      if (windowHidden() || startupTimer !== undefined || Date.now() - lastCheck < GBRAIN_FOCUS_COOLDOWN_MS) return
      void refresh()
    }
    const ensure = () => {
      if (!online || windowHidden()) return
      if (startupTimer !== undefined || (active && get().host?.gbrainInstalled?.[active] === undefined)) {
        void refresh()
      }
    }
    const changed = () => { void refresh(true) }
    window.addEventListener('focus', foreground)
    window.addEventListener('hq-gbrain-ensure', ensure)
    window.addEventListener('hq-gbrain-changed', changed)
    return () => {
      cancelled = true
      clearTimeout(startupTimer)
      window.removeEventListener('focus', foreground)
      window.removeEventListener('hq-gbrain-ensure', ensure)
      window.removeEventListener('hq-gbrain-changed', changed)
    }
  }, [scope, online, active, other])
}
