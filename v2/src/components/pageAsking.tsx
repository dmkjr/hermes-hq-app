import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { inspectAttachment } from './inspectAttachment'
import { releasePreview } from './MediaPlayer'
import { Dialog } from './ui'
import { isHQ, isRemote } from '../shared/availability'
import { errorText, keyFor } from '../shared/identity'
import { uiText } from '../shared/localization'
import { pagePrompt, pageSendGap, type PageRequest, type PageSendResult } from '../shared/pageAsk'
import type { Attachment, FilePreview, FolderRef, Receipt } from '../shared/types'
import type { Tile } from '../shared/tiles'
import * as store from '../store'

type Opened = FilePreview & { path?: string }
type Options = {
  file: Attachment & { folderRef?: FolderRef }
  pin?: Tile
  profile: string
  /** The open chat, when a question can go there. Otherwise the Bot's main chat. */
  chat?: string
  page: boolean
  shown?: Opened
  replace: (next: Opened) => void
}
const fill = (text: string, ...values: string[]) =>
  values.reduce((s, v) => s.replace('%@', () => v), uiText(text))

/**
 * Sends a question, or the page's own confirmed prompt, straight to the Bot and
 * reads the page again when the turn ends. A turn the reader did not start here
 * only offers the new copy, so the page never moves while it is being read.
 */
export function usePageAsking({ file, pin, profile, chat, page, shown, replace }: Options) {
  const bot = store.useHQ((s) => s.bots.find((b) => b.id === profile)?.name ?? profile)
  const busy = store.useHQ((s) =>
    Object.values(s.threads)
      .filter((t) => t.profile === profile && t.sid && (t.running || t.submitting || t.queued.length > 0))
      .map((t) => t.sid)
      .sort()
      .join('\n'),
  )
  const [note, say] = useState('')
  const [fresh, hold] = useState<Opened>()
  const [waiting, wait] = useState<string>()
  const [sending, submit] = useState(false)
  const [candidate, confirm] = useState<{ text: string; done: (result: PageSendResult) => void }>()
  const lastSend = useRef(0)
  const asking = useRef<typeof candidate>(undefined)
  const held = useRef<Opened>(undefined)
  const current = useRef({ file, shown, replace })
  useLayoutEffect(() => {
    current.current = { file, shown, replace }
  })
  const keep = (next?: Opened) => {
    if (held.current && held.current !== next) releasePreview(held.current)
    held.current = next
    hold(next)
  }
  // Another file, a manual reload or closing the viewer drops the waiting copy.
  useEffect(() => {
    return () => {
      keep(undefined)
      asking.current?.done({ ok: false, error: 'declined' })
      asking.current = undefined
      confirm(undefined)
    }
  }, [file])
  useEffect(() => {
    if (held.current && held.current.data === shown?.data) keep(undefined)
  }, [shown])

  const reads = useRef(0)
  async function check(own: boolean) {
    const before = current.current.shown
    if (!before || before.type !== 'text') return
    const ticket = ++reads.current
    try {
      const next = await inspectAttachment(file, pin)
      if (ticket !== reads.current || current.current.file !== file || current.current.shown !== before)
        return releasePreview(next)
      if (next.type !== 'text' || next.data === before.data) {
        releasePreview(next)
        if (own) say(uiText('The page didn’t change.'))
      } else if (own) {
        current.current.replace(next)
        say(uiText('Updated'))
      } else keep(next)
    } catch (error) {
      if (ticket !== reads.current || current.current.file !== file) return
      const gone = /no longer|not found|does not exist|ENOENT|missing/i.test(errorText(error))
      say(
        uiText(
          !isRemote(store.get().host)
            ? 'Couldn’t read the page again · showing the last copy'
            : gone
              ? 'This page isn’t on your gateway anymore · showing the last copy'
              : 'Couldn’t reach your gateway · showing the last copy',
        ),
      )
    }
  }
  const previous = useRef(busy)
  useEffect(() => {
    const now = busy.split('\n')
    const ended = previous.current.split('\n').filter((sid) => sid && !now.includes(sid))
    previous.current = busy
    const answered = waiting !== undefined && !now.includes(waiting)
    if (answered) wait(undefined)
    if (page && (answered || ended.length)) void check(answered)
    else if (answered) say(fill('%@ answered in the chat.', bot))
  }, [busy, waiting])

  async function deliver(text: string, request?: PageRequest) {
    submit(true)
    say('')
    try {
      const target = chat ?? keyFor(profile)
      if (!chat) await store.loadMain(profile)
      const pass: { id: string; page?: PageRequest; receipt?: Receipt; error?: string } = {
        id: crypto.randomUUID(),
        page: request,
      }
      await store.send(text, false, undefined, target, false, pass)
      if (!pass.receipt) {
        // The words are still in this window, so the chat keeps no second copy.
        const row = store.get().threads[target]?.rows.find((m) => m.id === pass.id)
        if (row?.delivery === 'unknown') {
          say(uiText('Delivery unconfirmed. Check the chat before trying again.'))
          return false
        }
        if (row) store.discardFailed(pass.id, target)
        throw Error(pass.error || uiText('Couldn’t send your message'))
      }
      wait(pass.receipt.sid)
      say(
        pass.receipt.status === 'unknown'
          ? uiText('Delivery unconfirmed. Check the chat before trying again.')
          : fill(page ? 'Sent to %@ · the page updates when it answers' : 'Sent to %@', bot),
      )
      return pass.receipt.status !== 'unknown'
    } finally {
      submit(false)
    }
  }
  /** True once the chat has the question. A failure leaves it in the field. */
  async function ask(text: string, request?: PageRequest) {
    if (sending) return false
    try {
      await deliver(text, request)
      return true
    } catch (error) {
      say(errorText(error))
      return false
    }
  }
  const talk = (raw: unknown) =>
    new Promise<PageSendResult>((resolve) => {
      const prompt = pagePrompt(raw)
      if ('error' in prompt) return resolve({ ok: false, error: prompt.error })
      const s = store.get()
      const thread = s.threads[chat ?? keyFor(profile)]
      const working = !isHQ(s.host) && (thread?.running || thread?.submitting)
      if (asking.current || sending || working)
        return resolve({ ok: false, error: 'busy' })
      if (Date.now() - lastSend.current < pageSendGap) return resolve({ ok: false, error: 'throttled' })
      if (s.status !== 'online' || s.host?.readOnly) return resolve({ ok: false, error: 'undelivered' })
      asking.current = { text: prompt.text, done: resolve }
      confirm(asking.current)
    })
  function decide(approved: boolean) {
    const request = asking.current
    asking.current = undefined
    confirm(undefined)
    if (!request) return
    lastSend.current = Date.now()
    if (!approved) return request.done({ ok: false, error: 'declined' })
    void deliver(request.text, { request: request.text, hidden: true }).then(
      (sent) => request.done(sent ? { ok: true } : { ok: false, error: 'undelivered' }),
      (error) => {
        say(errorText(error))
        request.done({ ok: false, error: 'undelivered' })
      },
    )
  }
  const dialog = candidate && (
    <Dialog
      header
      label={fill('Send Message to %@?', bot)}
      onClose={() => decide(false)}
      footer={
        <>
          <button className="secondary" data-focus onClick={() => decide(false)}>
            {uiText('Cancel')}
          </button>
          <button className="primary" onClick={() => decide(true)}>
            {uiText('Send')}
          </button>
        </>
      }
    >
      <div className="dialog-body page-request">
        <p>{fill('“%@” wants to send this message:', file.name)}</p>
        <blockquote>{candidate.text}</blockquote>
      </div>
    </Dialog>
  )
  return {
    note,
    sending,
    ask,
    talk,
    dialog,
    fresh: !!fresh,
    apply: () => {
      const next = held.current
      if (!next) return
      // The viewer owns this copy now, and releases it.
      held.current = undefined
      hold(undefined)
      replace(next)
      say(uiText('Updated'))
    },
  }
}
