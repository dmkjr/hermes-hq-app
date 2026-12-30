import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Download, File, FileImage, Share } from 'lucide-react'
import { errorText } from '../shared/identity'
import type { LinkedFile } from '../shared/linkedBots'
import { attachmentOf } from '../shared/messages'
import { blank, type PhotoEdits } from '../shared/photoMarkup'
import { isPicture } from '../shared/pictures'
import { uiText } from '../shared/localization'
import type { FilePreview } from '../shared/types'
import { toast, useHQ } from '../store'
import { DocumentPreview } from './DocumentPreview'
import { InlinePage } from './InlinePage'
import { useLinkedReading } from './linkedReading'
import { releasePreview } from './MediaPlayer'
import { formatBytes, MarkdownBody } from './Message'
import { PhotoMarkup } from './PhotoMarkup'
import { TablePreview, WorkbookPreview } from './TablePreview'
import { isTable } from './tableGrid'
import { arriving, cancelTransfer, follow, newTransfer, useTransfers } from '../transfers'
import { TransferWords } from './TransferWords'
import { Button, Dialog, Feedback, Spinner } from './ui'
import './fileViewer.css'

const PdfPreview = lazy(() => import('./PdfPreview'))

// The file viewer for a chat on another gateway. It reads through that chat, and
// it never touches the draft, the chat or the files of the gateway in use here.
export function LinkedFileViewer({ file, close }: { file: LinkedFile; close: () => void }) {
  const { look } = useLinkedReading()
  const [tick, reload] = useState(0)
  const [result, show] = useState<{ value?: FilePreview; error?: string }>()
  const [edits, mark] = useState<PhotoEdits>(blank)
  const [discard, ask] = useState(false)
  const [exporting, wait] = useState(false)
  const apple = useHQ((s) => s.host?.platform === 'darwin')
  const [download, start] = useState('')
  const progress = useTransfers((s) => s.rows.find((row) => row.id === download && arriving(row)))
  const reader = useRef(look)
  reader.current = look
  useEffect(() => {
    let active = true
    let held: FilePreview | undefined
    show(undefined)
    const id = newTransfer()
    start(id)
    follow(id, (id) => reader.current({ action: 'viewFile', file: file.id }, id)).then(
      (read) => {
        if (!read) {
          if (active) show({ error: uiText('Cancelled') })
          return
        }
        const value = read.file
        if (!active) return releasePreview(value)
        held = value
        show(value ? { value } : { error: uiText('Preview unavailable. Save a copy to open this item.') })
      },
      (error) => {
        if (active) show({ error: errorText(error) })
      },
    )
    return () => {
      active = false
      cancelTransfer(id)
      releasePreview(held)
    }
  }, [file.id, tick])
  const view = result?.value
  const edited = !!(edits.marks.length || edits.note.trim())
  async function transfer(share: boolean) {
    if (!view?.sourceId || exporting) return
    wait(true)
    try {
      const token = view.sourceId
      const saved = await follow(
        newTransfer(),
        (transfer) => window.hq.call('fileExport', { token, share, transfer }),
        file.name,
      )
      if (saved && !share) toast(uiText('Saved a copy.'))
    } catch (error) {
      toast(error)
    } finally {
      wait(false)
    }
  }
  const text = view?.type === 'text' ? (view.data ?? '') : undefined
  return (
    <Dialog
      label={file.name}
      className={'file-dialog' + (isTable(file.name) ? ' sheet-file' : '')}
      header
      onClose={() => (edited && !discard ? ask(true) : close())}
      footer={
        discard ? (
          <div className="file-tools" role="alert">
            <span>{uiText('Discard unsaved edits?')}</span>
            <button className="secondary" onClick={() => ask(false)}>
              {uiText('Keep editing')}
            </button>
            <button className="secondary danger" onClick={close}>
              {uiText('Discard')}
            </button>
          </div>
        ) : view && view.size > 0 ? (
          <small>{formatBytes(view.size)}</small>
        ) : undefined
      }
    >
      <div className="dialog-body">
        {view?.sourceId && (
          <div className="viewer-head">
            <div className="file-tools file-transfers">
              <Button
                plain
                label={uiText('Save a copy')}
                icon={Download}
                disabled={exporting}
                onClick={() => void transfer(false)}
              />
              {apple && (
                <Button
                  plain
                  label={uiText('Share file')}
                  icon={Share}
                  disabled={exporting}
                  onClick={() => void transfer(true)}
                />
              )}
            </div>
          </div>
        )}
        {!result && progress ? (
          <div className="progress" role="status">
            <Spinner />
            <TransferWords row={progress} />
            <button className="secondary" onClick={() => cancelTransfer(progress.id)}>
              {uiText('Cancel')}
            </button>
          </div>
        ) : (
          <Feedback loading={!result} error={result?.error} reload={() => reload((n) => n + 1)} />
        )}
        {view?.type === 'image' && view.data && (
          <PhotoMarkup source={view.data} name={file.name} edits={edits} update={mark} />
        )}
        {view?.type === 'video' && (
          <video className="linked-media" controls src={view.data} aria-label={file.name} />
        )}
        {view?.type === 'audio' && (
          <audio className="linked-media" controls src={view.data} aria-label={file.name} />
        )}
        {view?.type === 'pdf' && view.data && (
          <Suspense fallback={<Feedback loading />}>
            <PdfPreview data={view.data} name={file.name} />
          </Suspense>
        )}
        {view?.type === 'workbook' && view.data && <WorkbookPreview data={view.data} />}
        {text !== undefined &&
          (/\.html?$/i.test(file.name) ? (
            <div className="inline-attachment">
              <InlinePage name={file.name} source={text} />
            </div>
          ) : /\.(?:md|markdown|mdx)$/i.test(file.name) ? (
            <div className="markdown">
              <MarkdownBody text={text} inert="linked" />
            </div>
          ) : (
            <TablePreview name={file.name} text={text} />
          ))}
        {view?.type === 'other' && <DocumentPreview token={view.sourceId} name={file.name} remote />}
      </div>
    </Dialog>
  )
}

/** A file that came with a message: a picture where it was sent, or a chip that opens it. */
export function LinkedFileChip({ file }: { file: LinkedFile }) {
  const { open, save, busy } = useLinkedReading()
  const picture = isPicture(attachmentOf(file.name))
  const Icon = picture ? FileImage : File
  const chip = (
    <div className="file-chip" title={file.name}>
      {file.available ? (
        <>
          <button onClick={() => open(file)}>
            <Icon size={18} />
            <span>
              <strong>{file.name}</strong>
              {!!file.bytes && <small>{formatBytes(file.bytes)}</small>}
            </span>
          </button>
          <Button
            plain
            icon={Download}
            size={14}
            label={uiText('Save %@').replace('%@', () => file.name)}
            disabled={busy}
            onClick={() => save(file)}
          />
        </>
      ) : (
        <>
          <Icon size={18} />
          <strong>{file.name}</strong>
        </>
      )}
    </div>
  )
  return picture && file.available ? <LinkedPicture file={file}>{chip}</LinkedPicture> : chip
}

// Read a picture when it comes near the screen. Until then, and whenever it
// can't be drawn, its chip stays in the same place.
function LinkedPicture({ file, children }: { file: LinkedFile; children: React.ReactNode }) {
  const { look, open, pictures } = useLinkedReading()
  const [source, show] = useState(() => pictures.get(file.id))
  const marker = useRef<HTMLDivElement>(null)
  const reader = useRef(look)
  reader.current = look
  useEffect(() => {
    if (source || !marker.current) return
    let active = true
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.at(-1)?.isIntersecting) return
        observer.disconnect()
        void (async () => {
          const { file: preview } = await reader.current({ action: 'viewFile', file: file.id })
          releasePreview(preview)
          if (preview?.type !== 'image' || !preview.data) return
          const image = new Image()
          image.src = preview.data
          await image.decode()
          pictures.set(file.id, preview.data)
          if (pictures.size > 40) pictures.delete(pictures.keys().next().value!)
          if (active) show(preview.data)
        })().catch(() => {
          // The chip stays, and opening it says what went wrong.
        })
      },
      { root: marker.current.closest('.transcript'), rootMargin: '600px 0px' },
    )
    observer.observe(marker.current)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [file.id, source, pictures])
  if (!source) return <div ref={marker}>{children}</div>
  return (
    <button
      className="photo-tile"
      onClick={() => open(file)}
      aria-label={uiText('Open %@').replace('%@', () => file.name)}
    >
      <img src={source} alt={file.name} />
    </button>
  )
}
