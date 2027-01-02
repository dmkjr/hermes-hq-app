import { uiText } from '../shared/localization'
import type { Thread } from '../shared/types'
import { Dialog } from './ui'
import { CompressionReview } from './agent/CompressionReview'
import { useAction } from './agent/Workspace'

export function CompactDialog({
  t,
  initial = '',
  close,
  done,
}: {
  t: Thread
  initial?: string
  close: () => void
  done: () => void
}) {
  const action = useAction()
  return (
    <Dialog label={uiText('Compact conversation')} header onClose={close}>
      <div className="dialog-body">
        {action.feedback}
        <CompressionReview t={t} initial={initial} action={action} done={done} autoPreview onStart={done} />
      </div>
    </Dialog>
  )
}
