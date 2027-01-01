import { useState } from 'react'
import { hasTiles } from '../shared/availability'
import { hqTile } from '../shared/hqTile'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { tileFiles } from '../shared/tileFiles'
import type { Message } from '../shared/types'
import type { TileBoard } from '../shared/tiles'
import { get, pref, set, toast, useHQ } from '../store'
import { Dialog } from './ui'

/** Several tile files in one reply go to Tiles together, after a look at which ones. */
export function TileOffer({ threadKey, message }: { threadKey: string; message: Message }) {
  const profile = useHQ((s) => s.threads[threadKey]?.profile)
  const can = useHQ(
    (s) =>
      s.status === 'online' &&
      hasTiles(s.host) &&
      !s.host?.readOnly &&
      !!s.threads[threadKey]?.sid &&
      !s.threads[threadKey].cachedAt &&
      !s.threads[threadKey].running &&
      s.bots.some((b) => b.id === profile && !b.members),
  )
  const [review, ask] = useState<{ board: TileBoard; page: string; values: string[] }>()
  const [busy, wait] = useState(false)
  const files = tileFiles(message)
  if (!can || !profile || message.stopped || files.length < (hqTile(files[0]) ? 1 : 2) || files.length > 12) return null
  const label = (count: number) => count === 1 ? uiText('Add to Tiles') : uiText('Add %d to Tiles').replace('%d', String(count))
  async function start() {
    wait(true)
    try {
      const board = await window.hq.call('tiles', { action: 'list' })
      const values = files.filter(
        (value) => !board.pins.some((pin) => pin.profile === profile && pin.value === value),
      )
      if (!values.length) return toast(uiText('Already pinned to Tiles.'))
      ask({
        board,
        values,
        page: (board.pages.find((page) => page.id === get().prefs.tilePage) ?? board.pages[0]).id,
      })
    } catch (error) {
      toast(error)
    } finally {
      wait(false)
    }
  }
  async function add() {
    if (!review || busy) return
    const { board, page, values } = review
    wait(true)
    try {
      const thread = get().threads[threadKey]
      if (!thread?.sid || thread.profile !== profile || !thread.rows.some((row) => row.id === message.id))
        throw Error(uiText('Reopen this chat and try again.'))
      const saved = await window.hq.call('tiles', {
        action: 'batch',
        profile,
        values,
        sessionId: thread.storedId || thread.sid,
        sessionTitle: thread.title || 'Chat',
        page,
        size: 'small',
        at: board.at,
        expectedRevision: board.revision,
      })
      const pins = saved.pins.slice(0, values.length)
      const { tilePreviews, hiddenArtifacts } = get().prefs
      pref({
        tilePreviews: [...new Set([...tilePreviews, ...pins.map((pin) => saved.previewKeys[pin.id])])],
        hiddenArtifacts: hiddenArtifacts.filter(
          (key) => !pins.some((pin) => JSON.stringify([pin.profile, pin.value]) === key),
        ),
      })
      set((s) => ({ artifactRevision: (s.artifactRevision ?? 0) + 1 }))
      toast(
        uiText('Added to %@').replace('%@', () => saved.pages.find((p) => p.id === page)?.name ?? 'Tiles'),
      )
      ask(undefined)
    } catch (error) {
      ask(undefined)
      toast(errorText(error))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="tile-delivery">
      <button className="secondary" disabled={busy} onClick={() => void start()}>
        {label(files.length)}
      </button>
      {review && (
        <Dialog
          header
          label={uiText('Add to %@?').replace(
            '%@',
            () => review.board.pages.find((p) => p.id === review.page)!.name,
          )}
          onClose={() => !busy && ask(undefined)}
          footer={
            <>
              <button className="secondary" data-focus disabled={busy} onClick={() => ask(undefined)}>
                {uiText('Cancel')}
              </button>
              <button className="primary" disabled={busy} onClick={() => void add()}>
                {label(review.values.length)}
              </button>
            </>
          }
        >
          <div className="dialog-body">
            {review.values.map((value) => (
              <p className="tile-path" key={value}>
                {hqTile(value)?.name ?? value}
              </p>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  )
}
