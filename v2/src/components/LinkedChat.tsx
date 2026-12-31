import { uiText } from '../shared/localization'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Camera,
  Square,
  ChevronDown,
  Cpu,
  Ellipsis,
  File,
  FilePlus2,
  Info,
  Link2,
  Maximize2,
  MessageSquareText,
  Mic,
  Minimize2,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Share,
  Terminal,
  X,
} from 'lucide-react'
import { splitLinks, uniqueLinks, withLinks } from '../shared/draftLinks'
import { commandInput } from '../shared/hermesCommands'
import { bareChoice, questionParts } from '../shared/questions'
import { sideLimit } from '../shared/clawSide'
import { errorText } from '../shared/identity'
import { plainSending } from '../shared/hqSending'
import { maxChatFiles } from '../shared/attachmentLimit'
import { memoFallback } from '../shared/voiceMemo'
import type { MemoClip } from '../voice'
import {
  linkedDraftKey,
  unconfirmedDelivery,
  type LinkedBot,
  type LinkedFile,
  type LinkedRequest,
  type LinkedRow,
  type LinkedDestination,
  type LinkedView,
} from '../shared/linkedBots'
import { modal, toast, useHQ } from '../store'
import { readLinkedDraft as readDraft, saveLinkedDraft, type LinkedDraft as Draft, type LinkedUnsent as Written } from '../linkedDrafts'
import { firstPress } from '../shared/onePress'
import { follow, newTransfer } from '../transfers'
import { speak, stopSpeaking } from '../voice'
import { ChatFind } from './ChatFind'
import { AddLink, DraftLink, useDraftSize } from './DraftTools'
import { pictureOfText } from '../pictureOfText'
import { CameraSheet, useCamera } from './CameraSheet'
import { LinkedModel, LinkedRename, LinkedResultDialog, savedPrompts, useLinkedCommands, type LinkedResult } from './LinkedCompose'
import { Face, faceSize } from './Face'
import { HistoryWindow, useTranscriptScroll } from './HistoryWindow'
import { LinkedFace, openLinkedProfile } from './LinkedBots'
import { ApprovalFacts, ApprovalWhy, JobChoices, useJobChoices } from './ApprovalDetails'
import { scheduleTitle } from '../shared/approvalCard'
import { LinkedDirectory } from './LinkedDirectory'
import { LinkedBubble } from './LinkedBubble'
import { LinkedExport } from './LinkedExport'
import { LinkedFileViewer } from './LinkedFileViewer'
import { replyQuote, underQuote, type ReplyQuote } from '../shared/replyQuote'
import { LinkedReadingContext, type LinkedAct, type LinkedAction, type LinkedReading } from './linkedReading'
import { QuestionContext } from './QuestionContext'
import { TypingContent } from './TypingRow'
import { MemoPlayer, VoiceMemo } from './VoiceMemo'
import { MicHold, offerHold, startsHold } from '../shared/micHold'
import { QueueRows } from './QueueRows'
import { NotSentActions } from './NotSent'
import { DismissQuestion } from './QuestionDismissal'
import { anchor, Button, Dialog, Feedback, Menu, menuGroups, Spinner, type MenuPoint } from './ui'
import './linkedChat.css'
import { computerWords } from '../computerText'

export function LinkedChat() {
  const target = useHQ((s) => s.linkedTarget)
  const source = useHQ((s) => s.linkedBots?.find((g) => g.id === target?.id))
  const bot = source?.bots.find((b) => b.profile === target?.profile)
  if (!target || !source || !bot)
    return (
      <Dialog header label={uiText("Linked Bot")}>
        <div className="dialog-body">{uiText("This link is no longer available.")}</div>
      </Dialog>
    )
  const id = 'hq.linkedDraft:' + JSON.stringify([source.id, bot.profile])
  return <MainChat key={id} draftKey={id} target={target} bot={bot} gateway={source.name} />
}

function MainChat({
  draftKey,
  target,
  bot,
  gateway,
}: {
  draftKey: string
  target: LinkedDestination
  bot: LinkedBot
  gateway: string
}) {
  const { name } = bot
  const { commandSend, spellcheck, hideChatIntro, readableThoughts } = useHQ(
    useShallow((s) => ({
      commandSend: s.prefs.commandSend,
      spellcheck: s.prefs.spellcheck,
      hideChatIntro: s.prefs.hideChatIntro,
      readableThoughts: s.prefs.readableThoughts,
    })),
  )
  const [draft, edit] = useState<Draft>({ text: '' })
  const saveDraft = (key: string, next: Draft) => saveLinkedDraft(key, next, target.id)
  const latest = useRef(draft.text)
  const kept = useRef(draft.links)
  const activeKey = useRef(draftKey)
  const pressed = useRef(false)
  const [choosing, choose] = useState(!!target.directory)
  const [side, openSide] = useState(false)
  const [busy, wait] = useState(false)
  const [reviewed, review] = useState('')
  const operating = useRef<LinkedRequest['action'] | null>(null)
  const [view, show] = useState<LinkedView>()
  const [error, fail] = useState('')
  const [sending, pending] = useState<LinkedRow>()
  // HQ's own Bots: written while the last message was still going out. They follow it in order.
  const [later, addLater] = useState<Written[]>([])
  const backlog = useRef<Written[]>([])
  /** The one on its way, and the ones that did not go out. Those stay in the chat, where the person can try again. */
  const outgoing = useRef<Written | undefined>(undefined)
  const [unsent, showUnsent] = useState<Unsent[]>([])
  const failed = useRef<Unsent[]>([])
  const [recorder, record] = useState<{ token: string; scope?: string }>()
  // Preview only the original take for a grant returned by this open link.
  // Neither audio nor attachment IDs belong in the persisted text draft.
  const takes = useRef(new Map<string, MemoClip>())
  const micBusy = useHQ((s) => !!s.recording || !!s.gatewayOpen || !!s.host?.readOnly)
  const [attempt, retry] = useState(0)
  const [find, search] = useState<{ selection: string }>()
  const [file, openFile] = useState<LinkedFile>()
  const [exporting, share] = useState(false)
  const [menu, showMenu] = useState<MenuPoint>()
  const [asked, ask] = useState<{ text: string }>()
  const [playing, play] = useState<string>()
  const [plus, openPlus] = useState<MenuPoint>()
  const [tool, use] = useState<'model' | 'rename' | 'link' | 'camera'>()
  const hasCamera = useCamera(!!plus)
  const [result, answer] = useState<LinkedResult>()
  const [wantedModel, seek] = useState('')
  const [dropping, dropOver] = useState(false)
  const [replying, replyTo] = useState<ReplyQuote>()
  const canReact = useHQ((s) => s.prefs.appearance['hqn.reactions'] === true)
  const pictures = useRef(new Map<string, string>())
  const current = useRef('')
  const inFlight = useRef<string | null>(null)
  const own = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const size = useDraftSize(input, keyFor(view?.session), draft.text, choosing || !!view?.blocked)
  useEffect(() => {
    const token = (current.current = crypto.randomUUID())
    const stop = window.hq.listen((event) => {
      if (event.kind !== 'linkedChat' || event.token !== token) return
      // Hermes can assign a new chat ID before it begins transferring files.
      // Keep any later failure or uncertain receipt with the assigned chat.
      if (
        inFlight.current !== null &&
        activeKey.current === keyFor({ id: '', title: '' }, event.view.owner && {...event.view.owner, session:'new'}) &&
        event.view.session?.id
      ) {
        const key = keyFor(event.view.session, event.view.owner)
        saveDraft(key, readDraft(activeKey.current))
        saveDraft(activeKey.current, { text: '' })
        activeKey.current = key
      }
      if (operating.current === 'setting') carry(event.view)
      show((previous) => {
        if (!previous?.sessions || event.view.disconnected || event.view.scope !== previous.scope)
          return event.view
        return { ...event.view, sessions: previous.sessions, more: previous.more }
      })
    })
    backlog.current = []
    addLater([])
    outgoing.current = undefined
    keepFailed([])
    inFlight.current = null
    pending(undefined)
    openSide(false)
    use(undefined)
    answer(undefined)
    openPlus(undefined)
    search(undefined)
    openFile(undefined)
    share(false)
    pictures.current.clear()
    operating.current = null
    wait(false)
    show(undefined)
    record(undefined)
    takes.current.clear()
    activeKey.current = draftKey
    const saved: Draft = { text: '' }
    latest.current = saved.text
    kept.current = saved.links
    edit(saved)
    choose(!!target.directory)
    fail('')
    window.hq
      .call('linkedChat', { action: 'open', ...target, token, reading: { thoughts: !!readableThoughts } })
      .then((value) => {
        if (current.current === token) {
          restore(value)
          show(value)
        }
      })
      .catch((err) => {
        if (current.current === token && errorText(err) !== 'Cancelled') fail(errorText(err))
      })
    return () => {
      stop()
      current.current = ''
      void window.hq.call('linkedChat', { action: 'close', token }).catch(() => {})
    }
  }, [target, attempt, draftKey, readableThoughts])
  const visibility = useHQ(s => s.modal === 'linkedChat' && s.linkedTarget === target && !s.gatewayOpen)
  useEffect(() => {
    const owner = view?.owner
    const session = owner?.session
    if (!visibility || choosing || view?.blocked || !view?.writable || !owner || !session) return
    const value = {profile: owner.bot, session, linked: {token: current.current, scope: view.scope, owner}}
    useHQ.setState({linkedViewing: value})
    return () => { if (useHQ.getState().linkedViewing === value) useHQ.setState({linkedViewing: undefined}) }
  }, [visibility, choosing, view?.blocked, view?.writable, view?.owner?.account, view?.owner?.generation,
    view?.owner?.bot, view?.owner?.session, view?.session?.id, view?.scope])
  const ticket = view?.approval?.ticket
  const jobs = useJobChoices(view?.approval?.card, ticket ?? '')
  useEffect(() => {
    review('')
    if (!ticket || choosing) return
    const timer = setTimeout(() => review(ticket), 500)
    return () => clearTimeout(timer)
  }, [ticket, choosing])
  const ready = !!view?.writable && !view.blocked && !choosing
  // A reply names a message of the chat on screen.
  useEffect(() => replyTo(undefined), [view?.scope])
  const recordingHere =
    ready && recorder && recorder.token === current.current && recorder.scope === view.scope
  useLayoutEffect(() => {
    if (recorder && !recordingHere) record(undefined)
  }, [recorder, recordingHere])
  useLayoutEffect(() => {
    if (!ready || recorder) return
    const active = document.activeElement
    if (!active || active === document.body || active.matches('dialog, .dialog-close, .chat-title button'))
      input.current?.focus({ preventScroll: true })
  }, [ready, recorder, view?.scope])
  function write(text: string, uncertain = !!text && draft.unconfirmed, links = kept.current) {
    latest.current = text
    kept.current = links
    const next = { text, unconfirmed: uncertain, ...(links?.length && { links }) }
    edit(next)
    // Reloading while a receipt is outstanding must recover both messages
    // for review, never silently replay the first one.
    saveDraft(
      activeKey.current,
      own.current ? { text, ...(links?.length && { links }), unsent: written() }
        : inFlight.current !== null
        ? { text: [inFlight.current, text].filter(Boolean).join('\n'), unconfirmed: true, ...(links?.length && { links }) }
        : next,
    )
  }
  /** Everything written to HQ's own Bot that has not arrived for sure. HQ knows each by its id, so none goes twice. */
  function written(): Written[] {
    return [...failed.current.map(({ reason: _, missing: _files, ...row }) => row), ...(outgoing.current ? [outgoing.current] : []), ...backlog.current]
  }
  function keepFailed(rows: Unsent[]) {
    failed.current = rows
    showUnsent(rows)
  }
  /** The words kept for the chat that opens now. */
  function restore(next?: LinkedView) {
    activeKey.current = keyFor(next?.session, next?.owner)
    own.current = !!next?.hq
    const saved = readDraft(activeKey.current)
    latest.current = saved.text
    kept.current = saved.links
    edit(saved)
    backlog.current = []
    addLater([])
    // Its files were only kept while the chat was open.
    keepFailed((saved.unsent ?? []).map((row) => ({ ...row, ...(row.files?.length && { missing: true }) })))
  }
  function keyFor(session?: LinkedView['session'], owner = view?.owner) {
    return owner ? linkedDraftKey(owner)
      : session ? draftKey + ':' + JSON.stringify(session.id) : draftKey
  }
  // A setting can start the chat. The words waiting for it go along, even if the setting itself is refused.
  function carry(next: LinkedView) {
    const moved = keyFor(next.session, next.owner)
    if (moved === activeKey.current) return
    saveDraft(moved, readDraft(activeKey.current))
    saveDraft(activeKey.current, { text: '' })
    activeKey.current = moved
  }
  async function act(request: LinkedAction, transfer?: string) {
    // Stop reaches one of HQ's own Bots also while a message is on its way.
    if (operating.current || (inFlight.current !== null && !(view?.hq && request.action === 'stop'))) return
    const token = current.current
    operating.current = request.action
    wait(true)
    fail('')
    try {
      const next = await window.hq.call('linkedChat', { ...request, scope: view?.scope, owner: view?.owner, token, ...(transfer && { transfer }) })
      if (current.current !== token || !next) return
      if (request.action === 'select') {
        openSide(false)
        restore(next)
        choose(false)
      }
      if (request.action === 'setting') carry(next)
      if (request.action === 'remove') takes.current.delete(request.file)
      const { read: _, ...rest } = next
      show(rest)
      return next
    } catch (err) {
      // These have their own place to say what went wrong.
      if (['memo', 'card', 'checkout', 'transcript', 'setting', 'rename'].includes(request.action)) throw err
      if (current.current === token) fail(errorText(err))
    } finally {
      if (current.current === token) {
        operating.current = null
        wait(false)
      }
    }
  }
  const look = useCallback(async (request: Extract<LinkedAction, { action: 'viewFile' | 'output' | 'models' | 'commands' }>, transfer?: string) => {
    const next = await window.hq.call('linkedChat', { ...request, ...place.current, token: current.current, ...(transfer && { transfer }) })
    if (!next?.read) throw Error(uiText('This link is no longer available.'))
    return next.read
  }, [])
  const place = useRef({ scope: view?.scope, owner: view?.owner })
  place.current = { scope: view?.scope, owner: view?.owner }
  useEffect(() => {
    const open = () => {
      const top = Array.from(document.querySelectorAll('dialog[open]')).at(-1)
      if (!top?.classList.contains('linked-chat')) return top?.querySelector<HTMLInputElement>('[data-page-find],input[type="search"]')?.focus()
      if (!choosing && view) search({ selection: '' })
    }
    window.addEventListener('hq.linked.find', open)
    return () => window.removeEventListener('hq.linked.find', open)
  }, [choosing, !view])
  const speaking = useRef(false)
  const read = (row: LinkedRow) => {
    stopSpeaking()
    if (playing === row.id) return play(undefined)
    play(row.id)
    speaking.current = true
    // The words stay on this device, and use its voice.
    void speak(row.text, '', true).catch(toast).finally(() => {
      speaking.current = false
      play((now) => (now === row.id ? undefined : now))
    })
  }
  useEffect(() => () => { if (speaking.current) stopSpeaking() }, [view?.scope])
  function insert(text: string) {
    if (!ready) return
    write(latest.current + (latest.current && !latest.current.endsWith('\n') ? '\n' : '') + text)
    requestAnimationFrame(() => {
      const box = input.current
      box?.focus()
      box?.setSelectionRange(box.value.length, box.value.length)
    })
  }
  const files = view?.attachments ?? []
  const memo = files.find((file) => file.memo)
  const canSend =
    ready &&
    !recorder &&
    (view.hq || (!busy && !sending)) &&
    (!view?.running || view.canQueue) &&
    (!!draft.text.trim() || !!files.length || !!draft.links?.length)
  // Typed words, links and attachments go out with the memo, in one message. A command never does.
  const canSendMemo = ready && (!view?.running || !!view.hq) && !draft.text.trimStart().startsWith('/') && !draft.unconfirmed && !memo && files.length < maxChatFiles
  async function keepMemo(take: MemoClip, sendNow: boolean, stillHere: () => boolean, transcript?: string, transcribe?: boolean) {
    if (!recordingHere || !stillHere()) return
    const next = await act({ action: 'memo', data: take.data, wave: take.wave, typedTranscript: transcript, transcribe })
    const staged = next?.attachments?.find((file) => file.memo)
    if (!next || !staged || current.current !== recorder.token || next.scope !== recorder.scope) throw Error('The linked chat changed. Review the memo again.')
    takes.current.set(staged.id, take)
    if (!stillHere()) return
    record(undefined)
    if (sendNow && canSendMemo && !latest.current.trimStart().startsWith('/') && next.attachments?.length === files.length + 1) void send(next)
  }
  // `ready` words passed the slash check already. A `token` or an empty one marks a command for Hermes to expand.
  async function send(source = view, ready?: { token?: string }) {
    const underway = inFlight.current !== null || !!operating.current
    if (view?.hq && source === view && canSend && underway && !commandInput(latest.current)) {
      const text = underQuote(replying, withLinks(latest.current, kept.current)).trim()
      if (!text) return
      sendNext({ id: crypto.randomUUID(), text, time: Date.now() })
      write('', false, [])
      if (replying) replyTo(undefined)
      input.current?.focus()
      return
    }
    if (
      (source === view && !canSend) ||
      underway ||
      !source?.writable ||
      source.blocked ||
      (source.running && !source.canQueue)
    )
      return
    const typed = commandInput(latest.current)
    if (!ready && typed && (source.canCommand || typed.word === '/find') && source === view) return void run(latest.current.trim())
    const quote = ready ? undefined : replying
    await deliver(source, underQuote(quote, withLinks(latest.current, kept.current)), quote, ready)
  }
  /** Goes out after what is on its way now. */
  function sendNext(row: Written) {
    backlog.current.push(row)
    addLater([...backlog.current])
  }
  async function deliver(source: LinkedView, text: string, quote?: typeof replying, ready?: { token?: string }, follows?: Unsent) {
    const attachments = follows ? [] : source.attachments ?? []
    if (!text.trim() && !attachments.length && !follows?.files?.length) return
    const memoId = follows ? follows.memoId : attachments.find((file) => file.memo)?.id
    const id = follows?.id ?? crypto.randomUUID()
    const message: Unsent = follows ?? { id, text, time: Date.now(), ...(attachments.length && { files: attachments.map((f) => f.name) }), ...(memoId && { memo: true, memoId }) }
    if (source.hq) {
      const { memoId: _, reason: _reason, missing: _missing, ...row } = message
      outgoing.current = row
    }
    inFlight.current = text
    if (!follows) {
      input.current?.focus()
      write('', false, [])
      if (quote) replyTo(undefined)
    }
    pending(writtenRow(message))
    if (follows) write(latest.current, undefined)
    fail('')
    const token = current.current
    try {
      const next = await window.hq.call('linkedChat', {
        action: 'send',
        ...(source.hq && { id, ...(follows && { again: true }) }),
        token,
        scope: source.scope,
        owner: source.owner,
        ...(source.running && { queued: true }),
        text,
        memoId,
        ...(ready?.token !== undefined && { command: true, ...(ready.token && { commandToken: ready.token }) }),
      })
      if (current.current !== token) return
      if (memoId) takes.current.delete(memoId)
      inFlight.current = null
      outgoing.current = undefined
      const key = keyFor(next?.session, next?.owner)
      if (key !== activeKey.current) {
        saveDraft(activeKey.current, { text: '' })
        activeKey.current = key
      }
      show(next)
      write(latest.current, false)
    } catch (err) {
      if (current.current !== token) return
      inFlight.current = null
      if (source.hq) {
        // It stays where it was written. The next ones don't wait for it.
        outgoing.current = undefined
        const reason = plainSending(errorText(err)).replace(unconfirmedDelivery, 'HQ couldn’t send this message.')
        keepFailed([...failed.current, { ...message, reason }])
        write(latest.current)
        return toast(reason)
      }
      const reason = errorText(err)
      const uncertain = reason.includes(unconfirmedDelivery)
      const back = splitLinks(quote ? text.slice(quote.markdown.length).trimStart() : text)
      if (quote) replyTo((now) => now ?? quote)
      write([back.text, latest.current].filter(Boolean).join('\n'), uncertain || draft.unconfirmed, uniqueLinks([...back.links, ...(kept.current ?? [])]))
      if (!uncertain || !text) fail(reason)
    } finally {
      pending(undefined)
    }
  }
  useEffect(() => {
    if (!later.length || sending || busy || inFlight.current !== null || operating.current || !ready || !view?.hq) return
    const next = backlog.current.shift()
    addLater([...backlog.current])
    if (next) void deliver(view, next.text, undefined, undefined, next)
  }, [later, sending, busy, view, ready])
  useEffect(() => {
    // Nothing goes out of a chat that lost its connection or became read-only.
    if (!view?.hq || !view.blocked || sending || !later.length) return
    keepFailed([...failed.current, ...backlog.current.splice(0)])
    addLater([])
  }, [view?.hq, view?.blocked, sending, later])
  const forget = (row: Unsent) => {
    keepFailed(failed.current.filter((other) => other.id !== row.id))
    write(latest.current)
  }
  function sendAgain(row: Unsent) {
    if (!ready || row.missing) return
    sendNext({ ...row, reason: undefined } as Written)
    forget(row)
  }
  async function editUnsent(row: Unsent, back = true) {
    if (row.files?.length && !row.missing && !(await act({ action: 'unsent', id: row.id, edit: back }))) return
    forget(row)
    if (!back) return
    const { text, links } = splitLinks(row.text)
    write([text, latest.current].filter(Boolean).join('\n'), false, uniqueLinks([...links, ...(kept.current ?? [])]))
    input.current?.focus()
  }
  // Commands run in this linked chat. The ones that open something here use this window's own controls.
  async function run(text: string, reviewed = false) {
    const typed = commandInput(text)
    if (!typed || !ready || busy || sending) return
    const clear = () => write('', false, [])
    if (typed.word === '/find') {
      clear()
      return search({ selection: typed.arg })
    }
    if (files.length || kept.current?.length || replying) return toast('Send attachments and quoted replies separately from chat commands.')
    // Summarizing a long chat can take minutes.
    const slow = reviewed && /^\/compress(?:\s|$)|^\/compact(?:\s|$)/i.test(text)
    answer(slow ? { command: typed.word, text: uiText('Compressing…') } : undefined)
    const next = await act({ action: 'command', text, reviewed })
    if (slow) answer(undefined)
    const reply = next?.read?.reply
    if (!next || !reply) return
    const untouched = latest.current.trim() === text
    if (reviewed && !untouched && (reply.kind === 'prefill' || reply.kind === 'resend')) {
      // The turn is already gone. Its words must not get lost behind newer ones.
      toast(uiText('Chat rewound. Review the draft before sending.'))
      return write([reply.draft, latest.current].filter(Boolean).join('\n'))
    }
    if (reply.kind === 'output' && !untouched) return answer({ command: typed.word, text: reply.text })
    if (!untouched) return
    if (reply.kind === 'review') return answer({ command: text, plan: reply.plan })
    if (reply.kind === 'resend') {
      write(reply.draft)
      return void send(next, {})
    }
    if (reply.kind === 'message') return void send(next, { token: reply.token })
    if (reply.kind === 'prefill' || reply.kind === 'alias') {
      if (reply.kind === 'prefill' && reply.notice) toast(uiText(reply.notice))
      return write(reply.kind === 'prefill' ? reply.draft : reply.command)
    }
    if (reply.kind === 'output') {
      clear()
      return answer({ command: typed.word, text: reply.text })
    }
    const { name: local, arg } = reply
    if (local === 'help') return write('/')
    if (local === 'queue') {
      if (!arg.trim()) return toast('Write a message after /queue.')
      write(arg.trim())
      return void send(next, {})
    }
    if (local === 'title') {
      if (!next.canRename) return toast('Rename the Bot to change its main chat title.')
      if (!arg.trim()) {
        clear()
        return use('rename')
      }
      await act({ action: 'rename', title: arg.trim() }).then((done) => done && clear(), toast)
      return
    }
    clear()
    if (local === 'new') void act({ action: 'select', fresh: true })
    else if (local === 'resume') browse()
    else if (local === 'stop') void act({ action: 'stop' })
    else if (local === 'save') share(true)
    else if (local === 'btw') {
      if (arg.trim()) reading.side?.(arg)
      else openSide(true)
    } else {
      seek(local === 'model' ? arg.trim() : '')
      use('model')
    }
  }
  async function attach(read: () => Promise<{ id: string }[]>) {
    if (!ready || busy || sending || recorder) return
    try {
      const picked = await read()
      if (picked.length) await act({ action: 'attach', files: picked.map((file) => file.id) })
    } catch (error) {
      toast(error)
    }
  }
  const slash = useLinkedCommands({ draft: draft.text, enabled: ready && !!view?.canCommand && !recorder, scope: view?.scope + ' ' + view?.owner?.session, look, write, input })
  function suggest(text: string) {
    if (!ready || !firstPress(text)) return
    if (latest.current.trim() || draft.unconfirmed || files.length || draft.links?.length || replying || recorder || busy || sending) return insert(text)
    write(text)
    // The words are already in the message box, and stay there when this can't go yet.
    void send(view && { ...view })
  }
  const label = name + ' · ' + (view?.session?.title || 'Main chat')
  const source = gateway + ' · @' + target.profile
  const working = !!view?.running && !view.blocked
  // One of HQ's own Bots takes a written reply also while it asks something.
  const asks = !!view?.prompt || !!view?.approval
  const stopping = working && !view.hq && !(view.canQueue && canSend)
  const face = (size: number) =>
    view?.face ? <Face bot={view.face} size={size} working={working} /> : <LinkedFace bot={bot} size={size} />
  const direct = !!target.directory && !view?.scope
  const browse = () => {
    choose(true)
    void act({ action: 'sessions' })
  }
  function close() {
    if (operating.current === 'select') return
    if (choosing && !direct) {
      choose(false)
      return
    }
    if (side) {
      openSide(false)
      return
    }
    if (inFlight.current === null && (!operating.current || operating.current === 'sessions')) modal()
  }
  const canAsk = !!view?.canSide && ready && !recorder
  const reading: LinkedReading = {
    name,
    look,
    answer: act,
    open: openFile,
    save: (file) => void follow(newTransfer(), (transfer) => act({ action: 'saveFile', file: file.id }, transfer), file.name),
    insert,
    reply: (row, selection) => {
      const quote = replyQuote(row.role, row.text, selection)
      if (!ready || !quote) return
      replyTo(quote)
      input.current?.focus({ preventScroll: true })
    },
    suggest,
    find: (selection) => search({ selection }),
    ...(canAsk && {
      side: (text: string) => {
        ask({ text: text.slice(0, sideLimit) })
        if (!side) void act({ action: 'side', request: { action: 'history' } })
        openSide(true)
      },
    }),
    read,
    ...(canReact && ready && { react: (row: string, emoji: string | null) => void act({ action: 'react', row, emoji }) }),
    playing,
    pictures: pictures.current,
    busy: busy || !!sending || !!recorder,
    writable: ready,
    waiting: view?.hq ? asks : !!view?.running || !!view?.queue?.length,
    canQueue: !!view?.canQueue && !(view.hq && asks),
  }
  const notices = (
    <>
      {view && (error || draft.unconfirmed) && (
        <div role="alert" className="error">
          {error || unconfirmedDelivery}
        </div>
      )}
      {view?.blocked && (
        <div className="linked-status" role="status">
          {view.blocked}{' '}
          {view.disconnected && (
            <button className="link" disabled={!!sending} onClick={() => retry((n) => n + 1)}>
              {uiText("Reconnect")}
            </button>
          )}
        </div>
      )}
    </>
  )
  return (
    <Dialog
      className={choosing ? 'linked-chat session-drawer' : 'linked-chat'}
      label={choosing && direct ? 'Chats with ' + name : label}
      onClose={close}
    >
      <div className="chat"
        onDrop={(e) => {
          if (choosing || !e.dataTransfer.files.length) return
          e.preventDefault()
          dropOver(false)
          const dropped = [...e.dataTransfer.files]
          void attach(() => Promise.all(dropped.map((file) => window.hq.dropped(file))))
        }}
        onDragOver={(e) => {
          if (choosing || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          if (ready) dropOver(true)
        }}
        onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) dropOver(false) }}
      >
        {dropping && <div className="drop-overlay"><FilePlus2 size={38} /><h2>{uiText("Add files to")} {name}</h2></div>}
        {choosing ? (
          <LinkedDirectory
            name={name}
            source={source}
            face={face(faceSize.header)}
            view={view}
            busy={busy}
            error={error}
            back={direct ? undefined : close}
            reload={(more, search) => {
              if (!view || view.disconnected) retry((n) => n + 1)
              else void act({ action: 'sessions', more, search })
            }}
            select={(session) => void act({ action: 'select', session })}
            create={() => void act({ action: 'select', fresh: true })}
          />
        ) : (
          <>
            <header className="chat-header">
              {view?.session && (
                <Button
                  icon={ArrowLeft}
                  className="head-left"
                  label={'Back to ' + name}
                  disabled={busy || !!sending || view.disconnected}
                  onClick={() => void act({ action: 'select' })}
                />
              )}
              <div className="chat-title">
                {face(faceSize.header)}
                <span className="chat-labels" role="heading" aria-level={2}>
                  <span className="chat-name ellipsis">{view?.session?.title || name}</span>
                  <small className="chat-subtitle">
                    {view?.session && <span className="chat-owner ellipsis">{name} ·</span>}
                    <span className="ellipsis">{source}</span>
                    {working && <span>· Working…</span>}
                  </small>
                </span>
                <button
                  aria-label={uiText("Chats")}
                  aria-description={label + ' · ' + source}
                  title={'Chats · ' + label + ' · ' + source}
                  disabled={!view || busy || !!sending || view.disconnected}
                  onClick={browse}
                >
                  <ChevronDown size={14} />
                </button>
              </div>
              <div className="head-right" role="group" aria-label={uiText("Bot controls")}>
                {view?.canSide && (
                  <Button
                    plain
                    icon={MessageSquareText}
                    label={uiText("Side Chat")}
                    disabled={busy || !!sending || !!recorder || !!view.disconnected}
                    onClick={() => {
                      openSide(!side)
                      if (!side) void act({ action: 'side', request: { action: 'history' } })
                    }}
                  />
                )}
                <Button
                  plain
                  icon={Ellipsis}
                  label={uiText("Chat actions")}
                  aria-haspopup="menu"
                  aria-expanded={!!menu}
                  disabled={!view || !view.rows.length}
                  onClick={(e) => (menu ? showMenu(undefined) : showMenu(anchor(e, false, true)))}
                />
                <Button
                  plain
                  icon={Pencil}
                  label={uiText("Edit Bot")}
                  title={'Edit Bot · ' + gateway}
                  aria-description={gateway}
                  disabled={!!recorder}
                  onClick={() => openLinkedProfile(target, 'edit')}
                />
                <Button
                  plain
                  icon={Info}
                  label={uiText("Bot Info")}
                  title={'Bot Info · ' + gateway}
                  aria-description={gateway}
                  disabled={!!recorder}
                  onClick={() => openLinkedProfile(target, 'info')}
                />
              </div>
            </header>
            <button
              className="session-edge"
              aria-label={uiText('Other chats with %@').replace('%@', () => name)}
              title={uiText('Other chats with %@').replace('%@', () => name)}
              disabled={!view || busy || !!sending || view.disconnected}
              onClick={browse}
            />
            {menu && (
              <Menu
                at={menu}
                close={() => showMenu(undefined)}
                items={[
                  { label: uiText("Find in chat"), icon: Search, action: () => search({ selection: '' }) },
                  ...(view?.canRename ? [{ label: uiText("Rename chat"), icon: Pencil, disabled: busy || !!sending, action: () => use('rename') }] : []),
                  { label: uiText("Export conversation…"), icon: Share, disabled: busy || !!sending || !!view?.disconnected, action: () => share(true) },
                ]}
              />
            )}
            <LinkedReadingContext.Provider value={reading}>
            <Conversation
              draftKey={draftKey}
              name={name}
              view={view}
              sending={sending}
              later={later}
              unsent={unsent.map((row) => ({
                row: writtenRow(row),
                actions: (
                  <NotSentActions
                    title={row.reason}
                    missing={!!row.missing}
                    readOnly={!ready}
                    retry={() => sendAgain(row)}
                    edit={() => void editUnsent(row).catch(toast)}
                    dismiss={() => void editUnsent(row, false).catch(toast)}
                  />
                ),
              }))}
              busy={busy || !!sending}
              find={find}
              closeFind={() => {
                search(undefined)
                input.current?.focus({ preventScroll: true })
              }}
              earlier={view?.earlier && !view.disconnected ? async () => { await act({ action: 'earlier' }) } : undefined}
              retry={() => void act({ action: 'retryReply' })}
              empty={
                !view ? (
                  <Feedback loading={!error} error={error || undefined} reload={() => retry((n) => n + 1)} />
                ) : (
                  !view.blocked &&
                  !working &&
                  !hideChatIntro && (
                    <div className="empty-state intro">
                      {face(84)}
                      <h1>{name}</h1>
                      <p>{uiText("What can I help you with?")}</p>
                    </div>
                  )
                )
              }
            >
              {view && (
                <LinkedControls
                  key={view.scope ?? 'main'}
                  view={view}
                  busy={busy || !!sending}
                  side={side}
                  closeSide={() => openSide(false)}
                  asked={asked}
                  act={act}
                />
              )}
              {view?.approval && (
                <section className="linked-approval" aria-label={uiText("Review approval")}>
                  <strong>{scheduleTitle(view.approval.card) ? uiText(view.approval.title) : view.approval.title}</strong>
                  <ApprovalFacts card={view.approval.card} />
                  {view.approval.detail && <pre>{view.approval.detail}</pre>}
                  <ApprovalWhy card={view.approval.card} />
                  <JobChoices choices={jobs} disabled={busy || !!sending} />
                  <div className="linked-actions">
                    {view.approval.choices.map((value) => (
                      <button
                        className="secondary"
                        key={value}
                        disabled={busy || !!sending || ticket !== reviewed || (jobs.none && value !== 'deny')}
                        onClick={() => void act({ action: 'answer', ticket: view.approval!.ticket, value,
                          ...(jobs.include && value !== 'deny' ? { include: jobs.include } : {}) })}
                      >
                        {value === 'once' ? uiText("Allow once") : uiText("Deny")}
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {notices}
              <div className={'composer' + (size.expanded ? ' expanded' : '')}>
                {size.expanded && size.grip}
                {replying && (
                  <div className="quote-preview">
                    <span className="ellipsis"><strong>{uiText('Replying to %@').replace('%@', () => (replying.user ? uiText('You') : name))}</strong> {replying.excerpt}</span>
                    <Button plain icon={X} label={uiText('Cancel reply')} onClick={() => { replyTo(undefined); input.current?.focus({ preventScroll: true }) }} />
                  </div>
                )}
                {(!!files.length || !!draft.links?.length) && !sending && (
                  <div className="attachment-tray">
                    {draft.links?.map((url) => <DraftLink key={url} url={url} remove={() => write(latest.current, undefined, kept.current?.filter((link) => link !== url))} />)}
                    {files.map((file) => {
                      const take = file.memo && takes.current.get(file.id)
                      const remove = () => void act({ action: 'remove', file: file.id })
                      return take ? (
                        <MemoPlayer key={file.id} take={take} remove={busy ? undefined : remove} />
                      ) : (
                        <div className="file-chip" key={file.id}>
                          <File size={18} />
                          <strong title={file.name}>{file.name}</strong>
                          {file.upload && <small role="status">{file.upload === 'waiting' ? uiText('Waiting') : uiText('Uploading %@%').replace('%@', () => String(file.percent ?? 0))}</small>}
                          <Button
                            plain
                            label={'Remove ' + file.name}
                            icon={X}
                            size={14}
                            disabled={busy}
                            onClick={remove}
                          />
                        </div>
                      )
                    })}
                  </div>
                )}
                {slash.list}
                <div className="compose-bar">
                  <Button
                    icon={Plus}
                    size={20}
                    label={uiText("Composer actions")}
                    aria-haspopup="menu"
                    aria-expanded={!!plus}
                    disabled={!ready || !!sending}
                    onClick={(e) => openPlus(plus ? undefined : anchor(e, true))}
                  />
                  <Button
                    plain
                    icon={Paperclip}
                    label={uiText("Attach files")}
                    disabled={!ready || busy || !!sending}
                    onClick={() => void act({ action: 'pick' })}
                  />
                  <textarea
                    id="linked-composer"
                    ref={input}
                    rows={1}
                    spellCheck={spellcheck}
                    value={draft.text}
                    aria-label={'Message ' + name}
                    placeholder={view?.hq && asks ? uiText('Write a reply') : 'Message ' + name}
                    disabled={!ready}
                    {...slash.aria}
                    onPaste={(e) => {
                      const pasted = Array.from(e.clipboardData.files)
                      if (!pasted.length || pictureOfText(e.clipboardData, pasted)) return
                      e.preventDefault()
                      void attach(() => Promise.all(pasted.map(async (file) =>
                        window.hq.call('stage', { name: file.name || 'Pasted image.png', mime: file.type, data: await file.arrayBuffer() }))))
                    }}
                    onChange={(e) => write(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return
                      if (slash.keyDown(e)) return
                      if (e.key === 'Escape' && replying) {
                        e.preventDefault()
                        e.stopPropagation()
                        return replyTo(undefined)
                      }
                      if (e.key === 'Escape' && size.expanded) {
                        e.preventDefault()
                        size.toggle()
                      }
                      if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.altKey &&
                        (!commandSend || e.metaKey || e.ctrlKey)
                      ) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                  />
                  {size.offer && ready && (
                    <Button
                      plain
                      label={size.expanded ? uiText("Collapse draft") : uiText("Expand draft")}
                      icon={size.expanded ? Minimize2 : Maximize2}
                      size={15}
                      onMouseDown={(e) => e.preventDefault()}
                      aria-expanded={size.expanded}
                      aria-controls="linked-composer"
                      onClick={size.toggle}
                    />
                  )}
                  <Button
                    icon={Mic}
                    label={uiText("Record voice memo")}
                    className="mic"
                    size={16}
                    disabled={
                      !ready || busy || !!sending || micBusy || !!memo || files.length >= maxChatFiles
                    }
                    onPointerDown={(e) => {
                      pressed.current = startsHold(e) && !e.currentTarget.disabled
                      if (!pressed.current) return
                      offerHold(new MicHold(e, window), activeKey.current)
                      record({ token: current.current, scope: view?.scope })
                    }}
                    onClick={(e) => {
                      if (e.detail && pressed.current) return
                      record({ token: current.current, scope: view?.scope })
                    }}
                  />
                  {working && view.hq && (
                    <Button icon={Square} size={13} className="stop" label={uiText("Stop reply")} onClick={() => void act({ action: 'stop' })} />
                  )}
                  <Button
                    icon={stopping ? Square : ArrowUp}
                    size={20}
                    className="send"
                    disabled={stopping ? busy || !!sending || !view?.writable : !canSend}
                    label={stopping ? uiText("Stop reply") : working && !view?.hq ? uiText("Queue message") : uiText("Send message")}
                    onClick={() => stopping ? void act({action:'stop'}) : void send()}
                  />
                </div>
              </div>
            </Conversation>
            {plus && (
              <Menu at={plus} close={() => openPlus(undefined)} items={menuGroups(
                [
                  ...(hasCamera ? [{ label: uiText("Camera"), icon: Camera, disabled: busy, action: () => use('camera') }] : []),
                  { label: uiText("Add files"), icon: Paperclip, disabled: busy, action: () => void act({ action: 'pick' }) },
                  { label: uiText("Add link…"), icon: Link2, action: () => use('link') },
                ],
                [
                  ...(view?.model ? [{ label: uiText("Model"), icon: Cpu, hint: view.model.effort, action: () => { seek(''); use('model') } }] : []),
                  ...(view?.canCommand ? [{ label: uiText("Chat commands"), icon: Terminal, hint: '/', disabled: !!draft.text, action: () => { write('/'); input.current?.focus() } }] : []),
                  { label: uiText("Prompt library"), icon: MessageSquareText, disabled: !savedPrompts(insert).length, sub: savedPrompts(insert) },
                ],
              )} />
            )}
            {tool === 'model' && view && <LinkedModel name={name} view={view} wanted={wantedModel} act={act} look={look} close={() => use(undefined)} />}
            {tool === 'rename' && view?.session && <LinkedRename title={view.session.title} act={act} close={() => use(undefined)} />}
            {tool === 'camera' && <CameraSheet close={() => { use(undefined); input.current?.focus() }} add={(photo) => attach(async () => [photo])} />}
            {tool === 'link' && <AddLink chatKey="" close={() => { use(undefined); input.current?.focus() }}
              add={(url) => write(latest.current, undefined, uniqueLinks([...(kept.current ?? []), url]))} />}
            {result && <LinkedResultDialog result={result} close={() => answer(undefined)} run={() => void run(result.command, true)} />}
            {file && <LinkedFileViewer key={file.id} file={file} close={() => openFile(undefined)} />}
            </LinkedReadingContext.Provider>
            {exporting && (
              <LinkedExport name={name} title={view?.session?.title || uiText("Current chat")} act={act} close={() => share(false)} />
            )}
          </>
        )}
        {recordingHere && (
          <VoiceMemo
            linked={{
              target,
              label: name + ' · ' + gateway + ' · ' + (view.session?.title || 'Main chat'),
              canSend: canSendMemo,
              together: !!draft.text.trim() || !!files.length || !!draft.links?.length,
              draftKey: activeKey.current,
              canTranscribe: !!view?.canTranscribe,
              keep: keepMemo,
              close: () => record(undefined),
            }}
          />
        )}
      </div>
    </Dialog>
  )
}

type Unsent = Written & { reason?: string; missing?: boolean; memoId?: string }
/** A written message as the chat shows it. */
const writtenRow = ({ id, text, time, files, memo }: Written): LinkedRow => ({
  role: 'user',
  text: text.trim() || (memo ? memoFallback : ''),
  time,
  isVoiceMemo: !!memo,
  sent: id,
  ...(files?.length && !memo && { files: files.map((name, i) => ({ id: id + ':' + i, name })) }),
})
const follows = (row: LinkedRow, last: LinkedRow, failed: boolean) =>
  !failed && last.role === 'user' && !last.reactions?.length && !!row.time && !!last.time &&
  row.time >= last.time && row.time - last.time < 5 * 60 * 1000

// Only the presentation is shared with ChatPane. Never mount the ordinary
// Composer, Bubble or FileChip with a linked profile in the active window. Every
// action in a message goes through LinkedReading, to the Bot's own gateway.
function Conversation({
  draftKey,
  name,
  view,
  sending,
  later,
  unsent,
  busy,
  find,
  closeFind,
  earlier,
  retry,
  empty,
  children,
}: {
  draftKey: string
  name: string
  view?: LinkedView
  sending?: LinkedRow
  later: Written[]
  unsent: { row: LinkedRow; actions: ReactNode }[]
  busy: boolean
  find?: { selection: string }
  closeFind: () => void
  earlier?: () => Promise<void>
  retry: () => void
  empty: ReactNode
  children: ReactNode
}) {
  const log = useRef<HTMLDivElement>(null)
  const { scroll, jump } = useTranscriptScroll(draftKey, view?.session?.id)
  const rows = view?.rows ?? []
  const groups: { id: string; shown?: string; join: boolean; row: LinkedRow; actions?: ReactNode }[] =
    rows.map((row, index) => ({ id: row.id ?? row.key ?? String(index), shown: row.sent, join: !!row.joined, row }))
  const history = useMemo(() => (view?.rows ?? []).flatMap((row) => row.cards?.flatMap(({ card }) => card ?? []) ?? []), [view?.rows])
  // The saved message can arrive just before its receipt. It is still one bubble.
  for (const { row, actions } of unsent)
    if (!rows.some((saved) => saved.sent === row.sent)) {
      const next = groups.findIndex((other) => !!other.row.time && other.row.time > row.time!)
      groups.splice(next < 0 ? groups.length : next, 0, { id: row.sent!, shown: row.sent, join: false, row, actions })
    }
  for (const row of [...(sending ? [sending] : []), ...later.map(writtenRow)])
    if (!row.sent || !rows.some((saved) => saved.sent === row.sent)) {
      // It stands as close to the one before it as it will once it is saved.
      const last = groups.at(-1)
      const join = !!view?.hq && !!last && follows(row, last.row, !!last.actions)
      groups.push({ id: row.sent ?? 'sending', shown: row.sent, join, row: join ? { ...row, joined: true } : row })
    }
  useLayoutEffect(() => {
    if (sending && log.current) scroll.bottom(log.current)
  }, [sending, later.length, scroll])
  return (
    <>
      {find && <ChatFind request={find} scroll={scroll} earlier={earlier} paging={busy} onClose={closeFind} />}
      <div
        className="transcript"
        ref={log}
        tabIndex={0}
        role="log"
        aria-label={'Conversation with ' + name}
        aria-live="off"
      >
        <div className="transcript-inner">
          {earlier && (
            <button className="earlier" aria-label={uiText("Load earlier messages")} disabled={busy} onClick={() => void earlier()}>
              {busy ? <Spinner /> : uiText("Load earlier messages")}
            </button>
          )}
          {!groups.length && empty}
          <HistoryWindow groups={groups} scroll={scroll} find={!!find} onEarlier={earlier && !busy ? () => void earlier() : undefined}>
            {(index) => <>
              <LinkedBubble row={groups[index].row} history={history} disabled={busy || !!sending} retry={retry} />
              {groups[index].actions}
            </>}
          </HistoryWindow>
          {(sending || view?.running) && !view?.blocked && !rows.some((r) => r.streaming) && (
            <div className="working-indicator" role="status">
              <TypingContent name={name} label={sending && !view?.hq ? uiText("Sending…") : undefined} />
            </div>
          )}
        </div>
      </div>
      <div className="composer-dock">
        {jump && (
          <Button
            className="jump"
            icon={ArrowDown}
            label={uiText("Scroll to bottom")}
            size={16}
            onClick={() => log.current && scroll.bottom(log.current)}
          />
        )}
        <div className="composer-container">{children}</div>
      </div>
    </>
  )
}

function LinkedControls({
  view,
  busy,
  side,
  closeSide,
  asked,
  act,
}: {
  view: LinkedView
  busy: boolean
  side: boolean
  closeSide: () => void
  asked?: { text: string }
  act: LinkedAct
}) {
  const [edit, change] = useState<{ ticket: string; text: string }>()
  const [question, ask] = useState('')
  useEffect(() => { if (asked) ask(asked.text) }, [asked])
  const [confirm, review] = useState('')
  const prompt = view.prompt
  if (prompt) return <LinkedQuestion key={prompt.ticket} prompt={prompt} busy={busy} act={act} />
  if (view.approval) return null
  const state = view.side
  if (side && view.canSide)
    return (
      <section className="linked-approval" aria-label={uiText("Side Chat")}>
        <div className="linked-actions">
          <strong>{uiText("Side Chat")}</strong>
          <button className="link" onClick={closeSide}>
            {uiText("Close")}
          </button>
          <button
            className="link"
            disabled={busy}
            onClick={() => void act({ action: 'side', request: { action: 'history' } })}
          >
            {uiText("Refresh")}
          </button>
          {state?.canClear && view.writable && (
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                if (confirm === state.revision) {
                  review('')
                  void act({ action: 'side', request: { action: 'clear', revision: state.revision } })
                } else {
                  review(state.revision)
                }
              }}
            >
              {confirm === state.revision ? 'Confirm clear' : uiText("Clear Side Chat")}
            </button>
          )}
        </div>
        {state?.notice && <p>{state.notice}</p>}
        {state?.turns.map((turn) => (
          <div key={turn.id}>
            <strong>{turn.question}</strong>
            <pre>{turn.answer || turn.error}</pre>
            {turn.error && state.canAsk && view.writable && (
              <button
                disabled={busy}
                className="link"
                onClick={() => void act({ action: 'side', request: { action: 'retry', id: turn.id } })}
              >
                {uiText("Retry")}
              </button>
            )}
          </div>
        ))}
        {state?.canAsk && view.writable && (
          <form
            className="linked-actions"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy && question.trim())
                void act({ action: 'side', request: { action: 'ask', question } }).then((next) => {
                  if (next) ask('')
                })
            }}
          >
            <input
              className="field"
              aria-label={uiText("Side question")}
              maxLength={sideLimit}
              disabled={busy}
              value={question}
              onChange={(e) => ask(e.target.value)}
            />
            <button className="secondary" disabled={busy || !question.trim()}>
              {uiText("Ask")}
            </button>
          </form>
        )}
      </section>
    )
  if (!view.queue?.length) return null
  return (
    <div className="queue">
      <QueueRows paused={!!view.held} running={view.running} busy={busy} editing={!!edit}
        resume={view.held && view.canQueue ? () => void act({ action: 'queue', ticket: view.queue![0].ticket, operation: 'resume' }) : undefined}>
      {view.queue.map((row) => {
        const ticket = row.ticket
        const run = (operation: 'cancel' | 'steer' | 'replace', text?: string) =>
          act({ action: 'queue', ticket, operation, text })
        return (
          <div key={ticket}>
            {edit?.ticket === ticket && row.edit ? (
              <form
                className="queued-edit"
                onSubmit={(e) => {
                  e.preventDefault()
                  void run('replace', edit.text).then((next) => {
                    if (next) change(undefined)
                  })
                }}
              >
                <textarea
                  className="field"
                  aria-label={uiText("Queued message")}
                  disabled={busy}
                  value={edit.text}
                  onChange={(e) => change({ ticket, text: e.target.value })}
                />
                <small>{uiText("Saving moves this message to the end of the queue.")}</small>
                <button type="button" disabled={busy} onClick={() => change(undefined)}>
                  {uiText("Cancel")}
                </button>
                <button disabled={busy || !edit.text.trim() || edit.text.trim() === row.text}>{uiText("Save")}</button>
              </form>
            ) : (
              <>
                <span className="ellipsis">{row.text}<small> · {uiText("Received by Hermes")}</small></span>
                {row.edit && (
                  <Button
                    plain
                    icon={Pencil}
                    label={uiText("Edit queued message")}
                    disabled={busy}
                    onClick={() => change({ ticket, text: row.text })}
                  />
                )}
                {row.steer && (
                  <button disabled={busy} onClick={() => void run('steer')}>
                    {uiText("Send now")}
                  </button>
                )}
                {row.cancel && (
                  <Button
                    plain
                    icon={X}
                    label={uiText("Cancel queued message")}
                    disabled={busy}
                    onClick={() => void run('cancel')}
                  />
                )}
              </>
            )}
          </div>
        )
      })}
      </QueueRows>
    </div>
  )
}

function LinkedQuestion({
  prompt,
  busy,
  act,
}: {
  prompt: NonNullable<LinkedView['prompt']>
  busy: boolean
  act: LinkedAct
}) {
  const { ticket, items, type } = prompt
  const [folded, fold] = useState(prompt.minimized)
  const [values, change] = useState(items.map(() => ''))
  const [picked, pick] = useState(items.map((): string[] => []))
  const answers = items.map((item, i) =>
    item.multi
      ? JSON.stringify([...picked[i], ...(values[i].trim() ? [values[i].trim()] : [])])
      : values[i].trim(),
  )
  if (folded)
    return (
      <button className="link" onClick={() => fold(false)}>
        {uiText("Review question")}
      </button>
    )
  return (
    <section className="linked-approval" aria-label={uiText("Review request")}>
      {prompt.detail && (type === 'clarify' ? <QuestionContext text={prompt.detail} inert/> : <pre>{prompt.detail}</pre>)}
      {type === 'clarify' ? (
        <>
          {items.map((item, i) => {
            const {context,title}=questionParts(item.question)
            return <div key={i}>
              {context && <QuestionContext text={context} inert/>}
            <fieldset disabled={busy || item.locked}>
              <legend>{title}</legend>
              {item.locked ? (
                <small>{uiText("Answered")}</small>
              ) : (
                <>
                  <div className="linked-actions">
                    {item.choices?.map((choice, j) => {
                      const value = bareChoice(choice)
                      const selected = item.multi ? picked[i].includes(value) : values[i] === value
                      return (
                        <button
                          key={j}
                          className={selected ? 'primary' : 'secondary'}
                          aria-pressed={selected}
                          onClick={() => {
                            if (item.multi)
                              pick(
                                picked.with(
                                  i,
                                  selected ? picked[i].filter((v) => v !== value) : [...picked[i], value],
                                ),
                              )
                            else change(values.with(i, selected ? '' : value))
                          }}
                        >
                          {choice}
                        </button>
                      )
                    })}
                  </div>
                  <input
                    className="field"
                    aria-label={'Answer ' + (i + 1)}
                    value={values[i]}
                    onChange={(e) => change(values.with(i, e.target.value))}
                  />
                </>
              )}
            </fieldset>
            </div>
          })}
          <div className="linked-actions">
            <button
              disabled={
                busy || !items.every((item, i) => item.locked || picked[i].length || values[i].trim())
              }
              className="primary"
              onClick={() => void act({ action: 'clarify', ticket, answers })}
            >
              {uiText("Submit")}
            </button>
            {!items.some((item, i) => item.locked || picked[i].length || values[i].trim()) && (
              <button
                disabled={busy}
                className="link"
                onClick={() => void act({ action: 'clarify', ticket, explain: true })}
              >
                {uiText("Ask for context")}
              </button>
            )}
            <DismissQuestion disabled={busy} onDismiss={() => void act({ action: 'clarify', ticket, dismiss: true })}
              confirm={items.length > 1 && items.some((item, i) => item.locked || picked[i].length || values[i].trim())} />
            <button className="link" onClick={() => fold(true)}>
              Minimize
            </button>
          </div>
        </>
      ) : (
        <>
          <strong>{prompt.title}</strong>
          <div className="linked-actions">
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void act({ action: 'protected', ticket })}
            >
              {computerWords(type === 'sudo' ? 'Enter administrator password on Mac…' : 'Enter securely on Mac…')}
            </button>
            <button
              className="link"
              disabled={busy}
              onClick={() => void act({ action: 'protected', ticket, decline: true })}
            >
              Don’t send
            </button>
          </div>
        </>
      )}
    </section>
  )
}
