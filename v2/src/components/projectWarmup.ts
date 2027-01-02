import { useLiveWaiting } from '../liveWaiting'
import { get } from '../store'
import { currentReadEpoch, directoryBusy, gatewayScope, isCacheEpochValid } from '../sessionReads'
import { hasProjects, isOpenClaw } from '../shared/availability'
import { projectKey, treeChats } from '../shared/projectChats'
import { stringList } from '../shared/sync'
import { displayIdle, windowHidden } from '../windowVisibility'
import {
  fetchProjectsList,
  projectSnapshots,
  readProjectsSwr,
  saveProjectSnapshot,
  writeProjectsSwr,
} from './sessionDirectory'

const minute = 60_000

// One budget for the whole renderer, including remounts and multiple panels.
// Never queue catch-up work after sleep or retry a slow/legacy gateway in a loop.
export function projectWarmer() {
  // The bounded preview cache can evict a project before its next turn.
  // Keep just the last attempt for each current roster entry, including failures.
  let attempts = new Map<string, number>()
  let pending = false
  let next = 0
  return async function warm() {
    const now = Date.now()
    if (pending || now < next || windowHidden() || !displayIdle()) return
    const { host, gatewayTabs, status, bots, threads, chatCards, prefs, recording } = get()
    if (
      !host ||
      status !== 'online' ||
      isOpenClaw(host) ||
      !hasProjects(host) ||
      prefs.hideSessionProjects ||
      recording ||
      useLiveWaiting.getState().working?.length ||
      chatCards.running.size ||
      Object.values(threads).some((t) => t.running || t.submitting)
    )
      return
    const scope = gatewayScope(host, gatewayTabs?.id)
    if (directoryBusy(scope)) return
    const profiles = bots.filter((b) => !b.hidden && !b.members).map((b) => b.id)
    const epoch = currentReadEpoch()
    const valid = (profile: string) => {
      const state = get()
      return (
        gatewayScope(state.host, state.gatewayTabs?.id) === scope &&
        state.bots.some((b) => b.id === profile && !b.hidden && !b.members) &&
        isCacheEpochValid(scope, epoch, profile, 'projects') &&
        isCacheEpochValid(scope, epoch, profile, 'sessions')
      )
    }
    pending = true
    next = now + minute
    try {
      const lists = readProjectsSwr(scope) ?? {}
      const snapshots = projectSnapshots(scope)
      const favorites = new Set(stringList(prefs.sessionPrefs.favoriteProjects))
      const archived = new Set(stringList(prefs.sessionPrefs.archivedProjects))
      const roster = new Map<string, number>()
      const candidates: {
        key: string
        profile: string
        id?: string
        at: number
        favorite: boolean
        opened: number
      }[] = []
      for (const profile of profiles) {
        const offer = (id?: string, favorite = false) => {
          const key = JSON.stringify([scope, profile, id])
          const snapshot = snapshots.find((s) => s.profile === profile && s.id === id)
          const at = Math.max(attempts.get(key) ?? 0, snapshot?.updatedAt ?? 0)
          roster.set(key, at)
          if (now - at >= 5 * minute)
            candidates.push({ key, profile, id, at, favorite, opened: snapshot?.openedAt ?? 0 })
        }
        if (!Object.hasOwn(lists, profile)) {
          offer()
          continue
        }
        for (const item of lists[profile].projects) {
          const key = projectKey(item, profile)
          if (!item.archived && !archived.has(key)) offer(item.id, favorites.has(key))
        }
      }
      attempts = roster
      // Oldest first. Favorites and recent opens break ties without buying extra turns.
      const target = candidates.sort(
        (a, b) => a.at - b.at || Number(b.favorite) - Number(a.favorite) || b.opened - a.opened,
      )[0]
      if (!target) return
      attempts.set(target.key, now)
      const { profile, id } = target
      if (id === undefined) {
        const list = await fetchProjectsList(scope, profile)
        if (valid(profile)) writeProjectsSwr(scope, profile, list, profiles)
        return
      }
      // Match the first foreground RPC so Electron can share a read in flight.
      // Do not follow cursors, force a refresh, scan unread chats or fetch messages.
      const { project } = await window.hq.rpc(profile, 'projects.project_sessions', {
        project_id: id,
        limit: 32,
      })
      if (project?.id !== id) throw Error('Unexpected project')
      if (valid(profile)) saveProjectSnapshot(scope, profile, id, treeChats(project), false)
    } catch {
      next = Date.now() + 5 * minute
    } finally {
      if (Date.now() - now > 5000) next = Date.now() + 5 * minute
      pending = false
    }
  }
}

const warm = projectWarmer()
export function startProjectWarmup() {
  const timer = setInterval(() => void warm(), minute)
  return () => clearInterval(timer)
}
