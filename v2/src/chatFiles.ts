import { useEffect } from 'react'
import { create } from 'zustand'
import type { HQFileList, HQListedFile } from './shared/types'
import { errorText } from './shared/identity'
import { showFile, toast, useHQ } from './store'

/** The files of the chat on screen, so a button for them is there only when it opens something. */
export const useChatFiles = create<{ profile?: string; sid?: string; list?: HQFileList }>(() => ({}))

export const chatFileCount = (profile?: string, sid?: string) => {
  const s = useChatFiles.getState()
  return sid && s.sid === sid && s.profile === profile ? (s.list?.files.length ?? 0) : 0
}

/** Reads the list when a chat opens and again after each reply. Only HQ on this Mac can say what a Bot made. */
export function useChatFileList(profile: string, sid: string | undefined, running: boolean, rows: number) {
  const can = useHQ((s) => s.status === 'online' && !!s.host?.hqCan?.files)
  const settled = running ? -1 : rows
  useEffect(() => {
    if (!can || !sid) {
      useChatFiles.setState({ profile: undefined, sid: undefined, list: undefined })
      return
    }
    if (settled < 0 && useChatFiles.getState().sid === sid) return
    let active = true
    window.hq.call('hqFiles', { profile, sid }).then(
      (list) => active && useChatFiles.setState({ profile, sid, list }),
      // The chat works without it. The next reply asks again.
      () => active && useChatFiles.getState().sid !== sid && useChatFiles.setState({ profile, sid, list: undefined }),
    )
    return () => {
      active = false
    }
  }, [can, profile, sid, settled])
  return useChatFiles((s) => (can && sid && s.sid === sid && s.profile === profile ? (s.list?.files.length ?? 0) : 0))
}

export const openChatFile = (profile: string, file: HQListedFile, key: string) =>
  showFile(
    {
      id: 'hq:' + file.sid + ':' + file.id,
      name: file.name,
      mime: file.mime,
      bytes: file.size,
      hqFile: { profile, sid: file.sid, id: file.id },
    },
    undefined,
    key,
  )

export const revealChatFile = (profile: string, file: Pick<HQListedFile, 'sid' | 'id'>) =>
  void window.hq
    .call('hqFile', { profile, sid: file.sid, id: file.id, action: 'reveal' })
    .catch((error) => toast(errorText(error)))
