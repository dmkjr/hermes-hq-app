import { uiText } from '../../shared/localization'
import { useEffect, useRef, useState } from 'react'
import type { Thread, Ops } from '../../shared/types'
import { get, loadChat, set, toast, useHQ } from '../../store'
import { errorText } from '../../shared/identity'
import { Spinner } from '../ui'
import type { useAction } from './Workspace'

export function CompressionReview({
  t,
  initial = '',
  action,
  done,
  autoPreview = false,
  onStart,
}: {
  t: Thread
  initial?: string
  action: ReturnType<typeof useAction>
  done: () => void
  autoPreview?: boolean
  onStart?: () => void
}) {
  const [key] = useState(() => get().key)
  const [preview, review] = useState<Ops['sessionChange'][1]>()
  const [focus, type] = useState(initial)
  const startedPreview = useRef(false)
  const { profile, sid } = t
  const blocked = useHQ((s) => s.key !== key || s.status !== 'online' || s.host?.readOnly)
  const locked = !!(
    blocked ||
    !sid ||
    action.busy ||
    t.archived ||
    t.readonly ||
    t.held ||
    t.running ||
    t.submitting ||
    t.loading ||
    t.prompts.length ||
    t.queued.length ||
    t.compacting
  )
  const change = () =>
    action.run(async () => {
      if (locked || !sid || get().threads[key]?.sid !== sid || get().key !== key)
        throw Error('Reopen the original chat first.')
      if (!preview) {
        const data = await window.hq.call('sessionChange', {
          profile,
          sid,
          action: 'compress',
          focus,
          preview: true,
        })
        if (data.status !== 'preview') throw Error('Hermes could not prepare a compression preview.')
        review(data)
        return
      }
      if (onStart) {
        const currentPreview = preview
        const targetFocus = focus
        set((s) => {
          const cur = s.threads[key]
          return cur?.sid === sid ? { threads: { ...s.threads, [key]: { ...cur, compacting: true } } } : {}
        })
        review(undefined)
        onStart()
        void window.hq
          .call('sessionChange', {
            profile,
            sid,
            action: 'compress',
            focus: targetFocus,
            preview: false,
            revision: currentPreview.revision,
            generation: currentPreview.generation,
          })
          .then(async (result) => {
            if (get().threads[key]?.sid === sid) {
              await loadChat(key, true)
              if (result.notice) toast(result.notice)
            }
          })
          .catch((error) => {
            toast(errorText(error))
          })
          .finally(() => {
            set((s) => {
              const cur = s.threads[key]
              return cur?.sid === sid ? { threads: { ...s.threads, [key]: { ...cur, compacting: false } } } : {}
            })
          })
        return
      }
      try {
        const result = await window.hq.call('sessionChange', {
          profile,
          sid,
          action: 'compress',
          focus,
          preview: false,
          revision: preview.revision,
          generation: preview.generation,
        })
        if (get().threads[key]?.sid === sid) {
          done()
          await loadChat(key, true)
          return result.notice
        }
      } finally {
        review(undefined)
      }
    })
  useEffect(() => {
    if (!autoPreview || startedPreview.current || locked || preview) return
    startedPreview.current = true
    void change()
  }, [autoPreview, locked, preview])
  return (
    <div className="agent-form">
      <input
        className="field"
        value={focus}
        maxLength={999}
        disabled={action.busy}
        onChange={(e) => {
          type(e.target.value)
          review(undefined)
        }}
        placeholder={uiText("Focus on a topic (optional)")}
        aria-label={uiText("Compression focus")}
      />
      {preview && (
        <>
          <pre className="agent-pre">{preview.lines.join('\n')}</pre>
          <p>{uiText("Hermes may charge for this summary. It will replace earlier context for future turns.")}</p>
        </>
      )}
      <div className="agent-actions">
        <button className="primary" disabled={locked} onClick={() => void change()}>
          {action.busy ? <Spinner /> : preview ? uiText("Confirm compression") : uiText("Preview compression")}
        </button>
      </div>
      {locked && !action.busy && (
        <small>{uiText("Wait for this chat to finish its current work before compressing.")}</small>
      )}
    </div>
  )
}
