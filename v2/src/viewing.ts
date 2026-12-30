import type { State } from './store'
import type { Viewing } from './shared/types'
import { isForeground, narrowQuery, overlayQuery } from './shared/notifications'
import { threadMeta } from './threadViews'
import { windowHidden, onVisibilityChange, offVisibilityChange } from './windowVisibility'

export function viewingChats(s: State, focused: boolean): Viewing[] {
  if (!focused || s.status !== 'online' || !s.host || s.preview || s.viewer) return []
  if (s.modal === 'linkedChat') return s.linkedViewing && !s.gatewayOpen ? [s.linkedViewing] : []
  if (s.host.engine === 'openclaw' || s.host.readOnly) return []
  const chats: Viewing[] = []
  for (const key of [s.key, s.reply?.key]) {
    if (!key || !isForeground(key, s, focused)) continue
    const t = s.threads[key]
    // A runtime subscription ID need not identify a saved conversation.
    if (!t?.sid || !t.storedId || t.subscriptionOnly || t.error || t.loading || t.cachedAt ||
        !s.bots.some(b => b.id === t.profile && !b.members && !b.hidden)) continue
    if (!chats.some(c => c.profile === t.profile && c.session === t.storedId))
      chats.push({ profile: t.profile, session: t.storedId })
  }
  return chats
}

function viewingSlice(s: State) {
  const meta = threadMeta(s)
  return [
    s.status,
    s.host,
    s.preview,
    s.viewer,
    s.modal,
    s.linkedViewing,
    s.gatewayOpen,
    s.key,
    s.reply?.key,
    s.workspace,
    s.manage,
    s.sidebarOpen,
    s.browserOpen,
    s.floatInfo,
    s.noChat,
    s.sessionPanel,
    s.prefs?.compact,
    s.bots,
    meta[s.key],
    s.reply?.key ? meta[s.reply.key] : undefined,
  ]
}

export function startViewing(get: () => State, subscribe: (listener: () => void) => () => void) {
  let last = '[]'
  let prevSlice: unknown[] | undefined
  const send = (renew = false) => {
    const state = get()
    prevSlice = viewingSlice(state)
    const chats = viewingChats(state, document.hasFocus() && !windowHidden())
    const signature = JSON.stringify(chats)
    if ((!renew || !chats.length) && signature === last) return
    last = signature
    void window.hq.call('gatewayViewing', chats).catch(() => {
      if (last === signature) last = ''
    })
  }
  const refresh = () => send()
  const onStore = () => {
    const next = viewingSlice(get())
    if (prevSlice && prevSlice.length === next.length && next.every((v, i) => Object.is(v, prevSlice![i]))) {
      return
    }
    prevSlice = next
    send()
  }
  const clear = () => {
    if (last !== '[]') void window.hq.call('gatewayViewing', []).catch(() => {})
    last = '[]'
  }
  const stop = subscribe(onStore)
  const offEvents = window.hq.listen(event => { if (event.kind === 'awake' || event.kind === 'viewingRefresh') send(true) })
  const media = [matchMedia(narrowQuery), matchMedia(overlayQuery)]
  media.forEach(query => query.addEventListener('change', refresh))
  window.addEventListener('blur', clear)
  window.addEventListener('focus', refresh)
  window.addEventListener('pagehide', clear)
  onVisibilityChange(refresh)
  const timer = setInterval(() => send(true), 15_000)
  refresh()
  return () => {
    clearInterval(timer)
    stop()
    offEvents()
    media.forEach(query => query.removeEventListener('change', refresh))
    offVisibilityChange(refresh)
    window.removeEventListener('blur', clear)
    window.removeEventListener('focus', refresh)
    window.removeEventListener('pagehide', clear)
    clear()
  }
}
