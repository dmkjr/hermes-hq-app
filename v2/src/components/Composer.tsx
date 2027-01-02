import { ArchivedChat } from './ArchivedChat'
import { uiText } from '../shared/localization'
import { memoRecovery, memoScope } from '../memoRecovery'
import { mustQueue, useOutbox } from '../outbox'
import { Outbox } from './Outbox'
import { canSendMemo, memoDuration, memoRelease } from '../shared/voiceMemo'
import { pictureOfText } from '../pictureOfText'
import { DiscardDictation } from './DiscardDictation'
import { threadMeta } from '../threadViews'
import { useShallow } from 'zustand/react/shallow'
import {
  memo,
  useSyncExternalStore,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from 'react'
import {
  ArrowUp,
  AudioLines,
  BookOpen,
  Brain,
  Camera,
  Check,
  ChevronDown,
  Cpu,
  FolderOpen,
  Link2,
  Maximize2,
  Minimize2,
  Mic,
  MessageSquareText,
  Terminal,
  Phone,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react'
import type { Bot, Thread } from '../shared/types'
import { emptyThread } from '../shared/messages'
import { waitingForFiles } from '../continuity'
import {
  addFiles,
  canEditDraft,
  chooseFiles,
  findInChat,
  selectBot,
  get,
  set,
  interrupt,
  loadChat,
  modal,
  openAgent,
  openBotInfo,
  send,
  sendTyped,
  sendMode,
  setDraft,
  openSide,
  toast,
  update,
  useHQ,
} from '../store'
import { Button, keyboardContext, Menu, menuGroups, Spinner, anchor, type MenuPoint, type Action } from './ui'
import { AddLink, DraftLink, useDraftSize } from './DraftTools'
import { FileChip } from './Message'
import { CameraSheet, useCamera } from './CameraSheet'
import { attachmentLimitError, chatFileLimitMessage, maxChatFiles } from '../shared/attachmentLimit'
import { availableMode, typedSend, oppositeMode, type BusyMode } from '../shared/busyMode'
import { ThreadRoute } from './Threads'
import { busyDestination, moveToThread } from '../sideThreads'
import { Prompt, Queue } from './Prompts'
import { LateAnswer } from './LateAnswer'
import { useLate, watchLate } from '../lateAnswers'
import { VerificationCode } from './VerificationCode'
import { TalkMenu } from './LiveVoicePicker'
import { typedStop } from '../typedStop'
import { VoiceHelp } from './VoiceHelp'
import { clearVoiceEnded, TalkDock, VoiceEnded } from './TalkDock'
import { startTalk } from '../startTalk'
import { VoiceTip } from './VoiceTip'
import { DictationTime } from './DictationTime'
import { defaultDictationSeconds } from '../shared/dictationLimit'
import { noteVoice } from '../voiceEvents'
import { record, type Recording } from '../voice'
import { dictationShortcut, matchesDictationKey } from '../shared/dictationShortcut'
import { GroupDecisions } from './RoomInfo'
import { saveCommand } from '../shared/transcript'
import { canUseMicrophone, clawLook, isHQ, isRemote } from '../shared/availability'
import { useMentions } from './ComposerReferences'
import { referenceMime } from '../shared/composerReferences'
import { CompactDialog } from './CompactDialog'
import { useClawCommands } from './ClawCommands'
import { useHermesCommands } from './HermesCommands'
import { commandInput } from '../shared/hermesCommands'
import { sideCommand } from '../shared/clawSide'
import { openPhone } from './PhoneControls'
import { useLiveTool } from '../liveTools'
import { useKeepAwake } from '../keepAwake'
import { MicHold, offerHold, startsHold, type HoldIntent } from '../shared/micHold'
import { GBrainAsk, privateBrainChat } from './GBrainChat'
import { SessionProject } from './SessionStart'
import { headerModel } from '../shared/header-model'
import { alias } from '../shared/providerMenus'
import { draftRevision, suggestionScope } from '../composerSuggestions'
import { useGatewayScope } from './sessionDirectory'
import { gatewayScope } from '../sessionReads'
import { errorText } from '../shared/identity'
import { usePromptSuggestion } from './PromptSuggestion'
import { SelectionQuoteBar, type SelectedQuote } from './SelectionQuoteBar'
import { appendSelectionQuote } from '../shared/selectionQuotes'

let lateWatchState: 'idle' | 'watching' | 'handedOff' = 'idle'
let lateStop: (() => void) | undefined
function LateAnswerSlot({ chatKey }: { chatKey: string }) {
  const hasLate = useLate((s) => !!s.late[chatKey])
  useEffect(() => {
    if (hasLate) {
      lateStop?.()
      lateStop = undefined
      lateWatchState = 'handedOff'
      return
    }
    if (lateWatchState === 'idle') {
      lateWatchState = 'watching'
      lateStop = watchLate()
    }
  }, [hasLate])
  if (!hasLate) return null
  return <LateAnswer chatKey={chatKey} />
}

function Waveform({ ref }: { ref: Ref<(value: number) => void> }) {
  const [volume, level] = useState(0)
  useImperativeHandle(ref, () => level, [])
  return (
    <span className="wave">
      {Array.from({ length: 17 }, (_, i) => (
        <i key={i} style={{ transform: `scaleY(${(3 + Math.abs(Math.cos(i * 1.4) * volume * 24)) / 26})` }} />
      ))}
    </span>
  )
}

export const Composer = memo(
  function Composer({
    t: frame,
    bot,
    chatKey,
    starting = false,
  }: {
    t?: Thread
    bot: Bot
    chatKey?: string
    starting?: boolean
  }) {
    const key = useHQ((s) => chatKey ?? s.key)
    const meta = useHQ((s) => threadMeta(s)[key])
    const hasThread = !!(meta ?? frame)
    const base = useMemo(() => meta ?? frame ?? emptyThread(bot.id), [meta, frame, bot.id])
    const prefs = useHQ(
    useShallow((s) => ({
      spellcheck: s.prefs.spellcheck,
      commandSend: s.prefs.commandSend,
      dictationKey: s.prefs.dictationKey,
      sendOnRelease: s.prefs.memoOnRelease !== false,
      hideSessionProjects: s.prefs.hideSessionProjects,
      providerPrefs: s.prefs.providerPrefs,
      toolbarDictate: s.prefs.toolbar?.dictate,
      toolbarVoice: s.prefs.toolbar?.voice,
      toolbarFiles: s.prefs.toolbar?.files,
      toolbarModel: s.prefs.toolbar?.model,
      micButtonMode: s.prefs.appearance['hq.voice.micButtonMode'],
      mode: sendMode(s.prefs),
    })),
  )
  const host = useHQ((s) => s.host)
  const gatewayTabId = useHQ((s) => s.gatewayTabs?.id)
  const local = !!host && (!isRemote(host) || isHQ(host))
  const input = useRef<HTMLTextAreaElement>(null)
  const pull = useRef({ at: 0, distance: 0 })
  const [menu, openMenu] = useState<MenuPoint>()
  const [talkMenu, showTalk] = useState<MenuPoint>()
  const [voiceHelp, showVoiceHelp] = useState(false)
  const [asking, ask] = useState<string>()
  const direct = useRef(false)
  const pressed = useRef(false)
  const started = useRef(0)
  const [clock, run] = useState<{ since: number; limit: number }>()
  const [partial, preview] = useState('')
  const [listening, listen] = useState(false)
  const [transcribing, busy] = useState(false)
  const meter = useRef<((value: number) => void) | null>(null)
  const capture = useRef<Recording | null>(null)
  const attempt = useRef(0)
  // Hold the mic and let go to send, slide left to cancel or up to go on hands-free, as in the memo recorder.
  const press = useRef<MicHold>(undefined)
  const [held, showHold] = useState<'hold' | 'cancel'>()
  const sendHeld = useRef(false)
  const [discarding, askDiscard] = useState('')
  const draft = useHQ((s) => s.threads[key]?.draft)
  const liveRows = useHQ((s) => {
    const cur = s.threads[key]
    return cur && (cur.prompts.length || cur.queued.length || bot.members) ? cur.rows : undefined
  })
  const t = useMemo(() => {
    const nextDraft = draft ?? base.draft
    if (!liveRows && base.draft === nextDraft) return base
    return { ...base, draft: nextDraft, ...(liveRows ? { rows: liveRows } : {}) }
  }, [base, draft, liveRows])
  const owner = useGatewayScope()
  const selectionOwner = useMemo(
    () => gatewayScope(host && { ...host, readOnly: false }, gatewayTabId),
    [host, gatewayTabId],
  )
  const takeKey = memoScope(owner, key, t.profile, t.sid)
  const savedMemo = useSyncExternalStore(memoRecovery.subscribe, () => memoRecovery.has(takeKey))
  const scope = useMemo(
    () => suggestionScope(get(), key, t),
    [owner, key, t.profile, t.sid, t.cwd, t.draftProject?.id],
  )
  const revision = useMemo(() => draftRevision(scope, t.draft), [scope, t.draft])
  const [cursor, move] = useState(0)
  useLayoutEffect(() => {
    const field = input.current
    if (!field) return
    const moved = () => move(field.selectionStart === field.selectionEnd ? field.selectionStart : -1)
    field.addEventListener('selectionchange', moved)
    moved()
    return () => field.removeEventListener('selectionchange', moved)
  }, [key, listening, transcribing])
  const [linkFor, showLink] = useState<string>()
  const size = useDraftSize(input, key, t.draft, listening)
  const hasText = useMemo(() => !!t.draft.trim(), [t.draft])
  const canSend = !!(hasText || t.files.length || t.links?.length)
  const online = useHQ((s) => s.status === 'online')
  const readOnly = useHQ((s) => s.host?.readOnly)
  const claw = useHQ((s) => s.host?.engine === 'openclaw')
  const hq = useHQ((s) => isHQ(s.host))
  // Side Chat belongs to an OpenClaw gateway.
  const canSide = useHQ((s) => clawLook(s.host))
  const brainInstalled = useHQ((s) => s.status === 'online' && s.host?.gbrainInstalled?.[t.profile] === true)
  const catalog = useClawCommands(t, key, claw && !chatKey && !bot.members, input, online)
  const waiting = useOutbox((s) => s.items)
  const restoring = useHQ((s) => waitingForFiles(s, key))
  // A memo or dictated words wait behind an OpenClaw reply, so recording stays open during one.
  const unready =
    readOnly ||
    restoring ||
    (!!t.requested && !t.sid) ||
    !online ||
    !!t.cachedAt ||
    t.files.some((f) => f.missing) ||
    t.loading ||
    !!t.error ||
    !!t.readonly ||
    !!t.archived ||
    (t.submitting && !hq) ||
    transcribing ||
    listening
  const blocked =
    unready || (claw && !hq && t.running && !catalog.stop && !(canSide && sideCommand(t.draft)) && !typedSend(t, prefs.mode))
  const queueing =
    canSend &&
    !restoring &&
    !transcribing &&
    !listening &&
    !t.files.some((f) => f.missing) &&
    mustQueue(t, key, waiting)
  const hermes = !claw
  const privateChat = hermes && !bot.members && !chatKey
  const slash = useMemo(() => hermes && !!commandInput(t.draft), [hermes, t.draft])
  const completions = useHermesCommands(
    t,
    key,
    hermes && !t.branch && !blocked && !(bot.members && t.files.length) && !t.links?.length && !t.quoted,
    input,
    cursor,
    move,
    revision,
  )
  const mentions = useMentions(t, bot, key, hermes && !blocked && !slash, input, cursor, move, revision)
  const suggestion = usePromptSuggestion(key, input, privateChat && !starting && !blocked && !waiting.some((q) => q.key === key))
  const model = starting && headerModel(bot, t)
  const modelLabel = model
    ? alias(prefs.providerPrefs, t.modelOverride?.provider || t.provider || bot.provider, model.id) ||
      model.name
    : 'Model'
  const commands = () =>
    claw
      ? catalog.show()
      : openAgent('slash', slash ? t.draft.trim() : undefined, bot.id, slash ? t.draft : undefined)
  const draftReadOnly = !!(readOnly || t.readonly)
  const files: Action = {
    icon: Paperclip,
    label: uiText('Add files'),
    hint: '⌘ O',
    disabled: draftReadOnly,
    action: () => {
      if (!get().host?.readOnly && !get().threads[key]?.readonly) void chooseFiles(false, key)
    },
  }
  const link: Action = {
    icon: Link2,
    label: uiText('Add link…'),
    disabled: draftReadOnly,
    action: () => {
      if (!get().host?.readOnly && !get().threads[key]?.readonly) showLink(key)
    },
  }
  const prompts: Action = {
    icon: MessageSquareText,
    label: uiText('Prompt library'),
    action: () => modal('snippets'),
  }
  const hasCamera = useCamera(!!menu)
  const [shooting, shoot] = useState<string>()
  const [compacting, openCompact] = useState<{ key: string; command: string; focus: string }>()
  const attachments: Action[] = [files]
  if (hasCamera && (!bot.members || t.roomFiles))
    attachments.unshift({
      icon: Camera,
      label: uiText('Camera'),
      disabled: draftReadOnly,
      action: () => shoot(key),
    })
  if (local)
    attachments.push({
      icon: FolderOpen,
      label: uiText('Add folder'),
      disabled: draftReadOnly,
      action: () => {
        if (!get().host?.readOnly && !get().threads[key]?.readonly) void chooseFiles(true, key)
      },
    })
  attachments.push(link)
  const speech = useHQ((s) => canUseMicrophone(s.host, s.prefs))
  const memoMic = !chatKey && prefs.micButtonMode === 'memo'
  const talkShown =
    speech &&
    !starting &&
    !canSend &&
    (!t.submitting || hq) &&
    prefs.toolbarVoice !== false &&
    !chatKey &&
    (!t.running || hq) &&
    !bot.members &&
    !listening &&
    !blocked
  const micShown =
    speech && prefs.toolbarDictate !== false && !bot.members && !listening && !transcribing && !blocked
  const memoAction: Action = {
    icon: Mic,
    label: uiText('Voice memo'),
    disabled: unready || t.files.some((f) => !!f.memo),
    action: () => modal('voiceMemo'),
  }
  const voice: Action[] = []
  if (speech) {
    if (prefs.toolbarDictate === false || memoMic)
      voice.push({
        icon: Mic,
        label: uiText('Start voice input'),
        disabled: unready,
        action: () => void mic(),
      })
    if (!bot.members && (canSend || prefs.toolbarVoice === false))
      voice.push({
        icon: AudioLines,
        label: uiText('Start voice chat'),
        disabled: blocked || (t.running && !hq),
        action: () => startTalk(),
      })
    voice.push(memoAction)
  }
  if (!claw && t.sid && !bot.members)
    voice.push({ icon: Phone, label: uiText('Phone call'), action: () => openPhone(key) })
  const plus = menu
    ? chatKey
      ? attachments
      : bot.members
        ? menuGroups(
            t.roomFiles
              ? [...attachments.filter((item) => item !== link && item.icon !== FolderOpen), link]
              : [link],
            voice,
            [prompts],
          )
        : menuGroups(attachments, voice, [
            ...(canSide && t.sid
              ? [
                  {
                    icon: MessageSquareText,
                    label: uiText('Side Chat'),
                    hint: '/btw',
                    disabled: !online,
                    action: () => openSide(key),
                  },
                ]
              : []),
            { icon: Cpu, label: uiText('Model'), action: () => modal('model') },
            { icon: Brain, label: uiText('Quick thinking'), action: () => modal('quickThinking') },
            { icon: Terminal, label: uiText('Chat commands'), hint: '/', action: commands },
            ...(!claw && brainInstalled && privateBrainChat(t)
              ? [
                  {
                    icon: BookOpen,
                    label: uiText('Ask GBrain'),
                    disabled: !online || listening || transcribing,
                    action: () => {
                      input.current?.focus()
                      ask(key)
                    },
                  },
                ]
              : []),
            prompts,
            ...(!claw
              ? [
                  {
                    icon: MessageSquareText,
                    label: uiText('Context & tokens'),
                    action: () => openAgent('session', undefined, bot.id),
                  },
                ]
              : []),
          ])
    : []
  useEffect(() => {
    if (!get().modal && !get().find) input.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    listen(false)
    busy(false)
    return () => {
      attempt.current++
      capture.current?.stop(true)
      capture.current = null
    }
  }, [key, owner, t.profile, t.sid])
  // A live microphone must remain visible while the conversation is mounted.
  useLayoutEffect(() => {
    if (!listening && !transcribing) return
    set({ recording: key })
    return () => {
      if (get().recording === key) set({ recording: undefined })
    }
  }, [listening, transcribing, key])
  function discard() {
    attempt.current++
    showHold(undefined)
    askDiscard('')
    capture.current?.stop(true)
    capture.current = null
    listen(false)
    busy(false)
  }
  function requestDiscard() {
    const seconds = started.current ? (performance.now() - started.current) / 1000 : 0
    if (seconds >= 10) askDiscard(memoDuration(seconds))
    else discard()
  }
  useLiveTool('microphone', listening || transcribing, discard)
  // Waiting for a reply keeps the display on while this chat is in view.
  useKeepAwake('reply', t.running)
  async function mic() {
    if (capture.current) {
      busy(true)
      capture.current.stop()
      listen(false)
      return
    }
    if (listening) {
      discard()
      return
    }
    if (!speech || readOnly || transcribing || t.readonly || get().recording) return
    const id = ++attempt.current
    const current = () => {
      const state = get()
      const thread = state.threads[key]
      return (
        id === attempt.current &&
        thread?.profile === t.profile &&
        thread.sid === t.sid &&
        gatewayScope(state.host, state.gatewayTabs?.id) === owner
      )
    }
    direct.current = false
    sendHeld.current = false
    const before = get().threads[key]
    run(undefined)
    let limit = defaultDictationSeconds
    preview('')
    started.current = 0
    listen(true)
    try {
      // A group has no speech service of its own. The gateway's main profile hears it, as for its voice memos.
      const rec = await record(
        bot.members ? 'default' : bot.id,
        false,
        (n) => {
          if (id === attempt.current) meter.current?.(n)
        },
        (text) => {
          if (id === attempt.current) preview(text)
        },
        current,
        chatKey
          ? undefined
          : (take) => {
              if (!memoRecovery.has(takeKey)) memoRecovery.remember(takeKey, { clip: take })
            },
        undefined,
        {
          length: (seconds) => {
            limit = seconds
            if (id === attempt.current) run((now) => now && { ...now, limit })
          },
          reached: () => {
            if (id !== attempt.current) return
            noteVoice('dictation: reached the ' + limit + ' s limit')
            // Still held down: the same as letting go here.
            if (press.current?.down && press.current.intent !== 'lock') {
              if (press.current.intent === 'cancel') return discard()
              showHold(undefined)
              sendHeld.current = get().prefs.memoOnRelease !== false
            }
            busy(true)
            listen(false)
          },
        },
      )
      if (!current()) {
        rec.stop(true)
        await rec.done
        return
      }
      capture.current = rec
      started.current = performance.now()
      run({ since: started.current, limit })
      noteVoice('dictation: recording')
      const text = await rec.done
      if (text && current()) {
        const state = get()
        const now = state.threads[key]
        const sendAll =
          sendHeld.current &&
          !rec.review() &&
          !document.hidden &&
          document.hasFocus() &&
          !state.modal &&
          !state.workspace &&
          !state.host?.readOnly &&
          (state.key === key || state.reply?.key === key) &&
          now.draft === before.draft &&
          now.files === before.files &&
          now.links === before.links &&
          now.quoted === before.quoted &&
          !(now.draft || text).trimStart().startsWith('/') &&
          !now.files.some((f) => f.missing) &&
          canSendMemo(
            { ...now, draft: '', files: [], links: undefined, quoted: undefined },
            state.status === 'online',
            isHQ(state.host) ? 'always' : true,
          )
        const submitNow =
          direct.current &&
          !rec.review() &&
          !document.hidden &&
          document.hasFocus() &&
          !state.modal &&
          !state.workspace &&
          !state.host?.readOnly &&
          state.key === key &&
          !text.trimStart().startsWith('/') &&
          canSendMemo(state.threads[key], state.status === 'online', isHQ(state.host) && 'always')
        setDraft([state.threads[key].draft, text].filter(Boolean).join(' '), key)
        if (sendAll || submitNow) clearVoiceEnded(key)
        if (sendAll) void sendTyped(key)
        else if (submitNow) void send(undefined, false, undefined, key)
        else if (rec.review()) toast('Dictation may be incomplete. Review the draft.')
        input.current?.focus()
      }
    } catch (e) {
      if (id === attempt.current) {
        noteVoice('dictation stopped: ' + errorText(e))
        toast(e)
      }
    } finally {
      if (id === attempt.current) {
        capture.current = null
        busy(false)
        listen(false)
        showHold(undefined)
        askDiscard('')
      }
    }
  }
  /** Hold and talk, let go to finish. A quick press, or a slide up, goes on hands-free. */
  function released(intent: HoldIntent) {
    showHold(undefined)
    if (!listening) return
    const outcome = memoRelease(
      intent,
      started.current ? performance.now() - started.current : 0,
      get().prefs.memoOnRelease !== false,
    )
    if (outcome === 'locked') return
    if (outcome === 'discard') return discard()
    if (!capture.current) return
    sendHeld.current = outcome === 'send'
    void mic()
  }
  const holding = useRef({ released })
  holding.current = { released }
  function pressMic(event: ReactPointerEvent<HTMLButtonElement>) {
    pressed.current = startsHold(event) && !listening && !event.currentTarget.disabled
    if (!pressed.current) return
    const hold = (press.current = new MicHold(
      event,
      window,
      event.currentTarget.closest('.composer')?.clientWidth,
    ))
    if (memoMic) {
      offerHold(hold, key)
      return modal('voiceMemo')
    }
    hold.follow({
      move: (intent) => showHold(intent === 'lock' ? undefined : intent),
      up: (intent) => holding.current.released(intent),
      // The system took the pointer. The words so far stay for review, never sent. Before that, nothing is kept.
      lost: () => {
        showHold(undefined)
        if (capture.current) void mic()
        else discard()
      },
    })
    showHold('hold')
    void mic()
  }
  // The press already did it. The keyboard has no press before its click.
  const fromPress = (event: ReactMouseEvent) => event.detail > 0 && pressed.current
  const macKeys = useHQ((s) => s.host?.platform === 'darwin')
  const dictation = useMemo(
    () => dictationShortcut(prefs.dictationKey, macKeys),
    [prefs.dictationKey, macKeys],
  )
  const shortcutEnabled = !!speech && !chatKey
  const trigger = useEffectEvent((e?: KeyboardEvent) => {
    if (!shortcutEnabled) return
    if (
      e &&
      (!dictation || e.repeat || e.isComposing || e.defaultPrevented || !matchesDictationKey(e, dictation))
    )
      return
    const s = get()
    if (
      s.key !== key ||
      s.noChat ||
      s.modal ||
      s.gatewayOpen ||
      s.workspace ||
      s.manage ||
      s.browserOpen ||
      s.reply ||
      s.find ||
      s.floatInfo ||
      s.sidebarOpen ||
      s.recordingShortcut ||
      (s.recording && s.recording !== key) ||
      document.querySelector('dialog[open],:popover-open,[role=menu]')
    )
      return
    if (
      !listening &&
      (blocked || (e && document.activeElement !== input.current && document.activeElement !== document.body))
    )
      return
    e?.preventDefault()
    void mic()
  })
  useEffect(() => {
    if (!shortcutEnabled) return
    const shortcut = (e: KeyboardEvent) => trigger(e)
    const fromMenu = () => trigger()
    window.addEventListener('keydown', shortcut)
    window.addEventListener('hq-dictate', fromMenu)
    return () => {
      window.removeEventListener('keydown', shortcut)
      window.removeEventListener('hq-dictate', fromMenu)
    }
  }, [shortcutEnabled])
  const captureFor = useHQ((s) => s.captureFor)
  useEffect(() => {
    if (captureFor === key && !chatKey && get().captureFor === key) {
      set({ captureFor: undefined })
      if (get().key === key && !get().recording && !get().workspace && !get().modal && !readOnly) void mic()
    }
  }, [captureFor, key, chatKey, readOnly])
  async function paste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const origin = get().threads[key]
    const scope = gatewayScope(get().host, get().gatewayTabs?.id)
    const files = Array.from(e.clipboardData.files)
    if (!files.length || pictureOfText(e.clipboardData, files)) return
    e.preventDefault()
    if (get().host?.readOnly || get().threads[key]?.readonly) return
    if (bot.members && !t.roomFiles) return toast(uiText('This group does not support attachments.'))
    if (t.files.length + files.length > maxChatFiles) return toast(chatFileLimitMessage)
    for (const file of files) {
      const limit = attachmentLimitError(file.size, get().host?.attachmentLimitMB)
      if (limit) return toast(limit)
    }
    if (files.some((file) => file.size > 25 * 1024 * 1024)) return toast(uiText('Paste a file up to 25 MB.'))
    try {
      const staged = await Promise.all(
        files.map(async (file) =>
          window.hq.call('stage', {
            name: file.name || 'Pasted image.png',
            mime: file.type,
            data: await file.arrayBuffer(),
          }),
        ),
      )
      const now = get(),
        target = now.threads[key]
      if (
        !target ||
        target.profile !== origin?.profile ||
        target.sid !== origin?.sid ||
        gatewayScope(now.host, now.gatewayTabs?.id) !== scope
      )
        return toast(uiText('The chat changed. Attach the file again.'))
      await addFiles(staged, key)
    } catch (err) {
      toast(err)
    }
  }
  const inThread = !claw && !chatKey && !slash && !!busyDestination(t)
  const mode = availableMode(prefs.mode, claw)
  // HQ's own Bots have no ways to send during a reply. Send is always just Send.
  const plain = !hq && !blocked && canSend && !inThread && !bot.members && !chatKey && !slash && typedSend(t, mode)
  const steer = plain && plain.steerGeneration !== undefined
  const alternate = oppositeMode(mode)
  const submit = (picked?: BusyMode) => {
    if (!t.branch && typedStop(t.draft, t.files.length + (t.links?.length ?? 0))) return setDraft('', key)
    clearVoiceEnded(key)
    const side = canSide && sideCommand(t.draft)
    if (side) {
      if (!t.sid || chatKey) return toast(uiText('Start this OpenClaw chat before asking a side question.'))
      if (t.files.length || t.links?.length)
        return toast(uiText('Side Chat accepts text only. Keep the attachments for the main chat.'))
      if (blocked) return
      openSide(key, t.quoted?.text, side[1])
      setDraft('', key)
      if (t.quoted) update(key, { quoted: undefined })
      return
    }
    if (claw && catalog.rejectAttached()) return
    if (!blocked && claw && catalog.execute()) return
    if (slash && (t.links?.length || t.quoted || (t.files.length && (bot.members || chatKey))))
      return toast('Send links and quoted replies separately from chat commands.')
    if (slash && blocked) return
    if (slash && !bot.members && t.draft.trim().toLowerCase() === '/cards') {
      setDraft('', key)
      return openBotInfo(bot.id)
    }
    if (slash && chatKey) {
      // Reuse the existing Open as chat route and its session-scoped review.
      // A command must never fall through to the parent chat's dispatcher.
      if (!t.sid || t.branch) return toast('Send the first reply before using thread commands.')
      if (get().reply?.key !== key || get().recording) return
      void selectBot(bot.id, t.sid)
        .then(() => {
          const s = get(),
            thread = s.threads[key]
          if (
            s.key !== key ||
            thread?.sid !== t.sid ||
            thread.draft !== t.draft ||
            s.modal ||
            s.workspace ||
            s.recording ||
            s.gatewayOpen ||
            thread.error ||
            thread.readonly
          )
            return
          if (/^\/save(?:\s|$)/i.test(t.draft.trim())) {
            const options = saveCommand(t.draft.trim().slice(5))
            set({ modal: 'share', target: bot.id, shareRequest: { key, command: t.draft, options } })
          } else commands()
        })
        .catch(toast)
      return
    }
    if (slash && bot.members) {
      const { word, arg } = commandInput(t.draft)!
      if (word === '/find') {
        setDraft('', key)
        return findInChat(arg)
      }
      if (word === '/stop' && !arg && t.running) {
        setDraft('', key)
        return void interrupt(key)
      }
      if (word !== '/save') return toast('Group commands include /find, /save and /stop during a discussion.')
    }
    if (slash && /^\/save(?:\s|$)/i.test(t.draft.trim())) {
      try {
        const options = saveCommand(t.draft.trim().slice(5))
        set({ modal: 'share', target: bot.id, shareRequest: { key, command: t.draft, options } })
      } catch (e) {
        toast(e)
      }
      return
    }
    if (!blocked && slash && !bot.members && !chatKey && /^\/(?:compact|compress)(?:\s|$)/i.test(t.draft.trim())) {
      const command = t.draft
      const focus = command.trim().replace(/^\/(?:compact|compress)\s*/i, '').trim()
      openCompact({ key, command, focus })
      return
    }
    if (!blocked && slash) return commands()
    if (!blocked && hermes && mentions.reviewPending()) return
    if (!blocked && inThread) void moveToThread(key).catch(toast)
    else if (!blocked || queueing) void sendTyped(key, plain ? picked : 'queue')
    input.current?.focus()
  }
  if (menu && plain && t.sid && t.modelSession) {
    const modes: BusyMode[] = t.autoGuidance ? ['auto', 'steer'] : ['steer']
    if (t.running) modes.push('queue')
    if (modes.length > 1)
      plus.push({
        label: uiText('Send this message'),
        icon: ArrowUp,
        divider: true,
        sub: modes.map((m) => ({
          label: m === 'auto' ? uiText('Auto') : m === 'steer' ? uiText('Steer') : uiText('Queue'),
          checked: m === mode,
          hint: t.running && m === alternate ? (prefs.commandSend ? '⌥ ⌘ Return' : '⌘ Return') : undefined,
          action: () => submit(m),
        })),
      })
  }
  const inlineOptions =
    !bot.members &&
    !chatKey &&
    typedSend({ ...t, draft: 'selected reply', files: [], links: undefined, quoted: undefined }, prefs.mode)
  const inlineBlocked =
    readOnly ||
    !online ||
    !!t.archived ||
    !!t.cachedAt ||
    t.loading ||
    !!t.error ||
    !!t.readonly ||
    (t.submitting && !hq) ||
    transcribing ||
    listening ||
    !!(t.requested && !t.sid) ||
    (claw && !hq && t.running && !inlineOptions)
  function stageQuote(selection: SelectedQuote, reply: string) {
    const state = get(),
      thread = state.threads[key],
      target = input.current
    if (
      !target ||
      !thread ||
      !canEditDraft(state.host, thread) ||
      thread.archived ||
      gatewayScope(state.host, state.gatewayTabs?.id) !== owner ||
      (state.key !== key && state.reply?.key !== key)
    )
      return false
    const value = appendSelectionQuote(thread.draft, selection.text, reply)
    target.focus({ preventScroll: true })
    target.setSelectionRange(target.value.length, target.value.length)
    // Chromium's editing command keeps the textarea's native undo stack (setDraft alone does not).
    const suffix = value.slice(thread.draft.length)
    if (!document.execCommand('insertText', false, suffix)) setDraft(value, key)
    else if (get().threads[key]?.draft !== value) setDraft(value, key)
    target.setSelectionRange(value.length, value.length)
    target.scrollTop = target.scrollHeight
    return true
  }
  function handoffQuote(
    selection: SelectedQuote,
    reply: string,
    event: ClipboardEvent<HTMLTextAreaElement> | import('react').DragEvent<HTMLDivElement>,
  ) {
    const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
    const files = Array.from(data.files)
    if (!files.length || ('clipboardData' in event && pictureOfText(data, files))) return false
    event.preventDefault()
    event.stopPropagation()
    if (draftReadOnly || t.archived) return false
    if (!stageQuote(selection, reply)) return false
    if ('clipboardData' in event) void paste(event)
    else {
      const origin = get().threads[key],
        scope = gatewayScope(get().host, get().gatewayTabs?.id)
      void Promise.all(files.map((file) => window.hq.dropped(file)))
        .then((files) => {
          const now = get(),
            target = now.threads[key]
          if (
            !target ||
            target.profile !== origin?.profile ||
            target.sid !== origin?.sid ||
            gatewayScope(now.host, now.gatewayTabs?.id) !== scope
          )
            return toast(uiText('The chat changed. Attach the file again.'))
          return addFiles(files, key)
        })
        .catch(toast)
    }
    return true
  }
  if (!hasThread) return null
  return (
    <div className="composer-container">
      <SelectionQuoteBar
        scope={JSON.stringify([selectionOwner, key, t.profile, t.sid])}
        surface={() => input.current?.closest<HTMLElement>('.reply-pane,.chat') ?? null}
        commandSend={prefs.commandSend}
        blocked={!!inlineBlocked}
        readOnly={draftReadOnly || !!t.archived}
        sendLabel={
          !hq && inlineOptions && inlineOptions.steerGeneration !== undefined
            ? uiText('Steer reply')
            : t.running && !hq
              ? uiText('Queue message')
              : uiText('Send reply')
        }
        quote={stageQuote}
        handoff={handoffQuote}
        send={async (selection, reply, alternate) => {
          const state = get(),
            thread = state.threads[key]
          if (
            !thread ||
            inlineBlocked ||
            thread.archived ||
            !canEditDraft(state.host, thread) ||
            gatewayScope(state.host, state.gatewayTabs?.id) !== owner
          )
            return false
          const text = appendSelectionQuote('', selection.text, reply)
          const choice =
            !hq && !bot.members && !chatKey ? (alternate ? oppositeMode(prefs.mode) : prefs.mode) : 'queue'
          return !!(await sendTyped(key, choice, {
            text,
            roomThread: thread.rows.find((row) => row.id === selection.message)?.roomThread,
          }))
        }}
      />
      {savedMemo && !chatKey && !readOnly && !t.readonly && (
        <button
          className="phone-chip"
          disabled={listening || transcribing}
          onClick={() => modal('voiceMemo')}
        >
          <Mic size={14} />
          {uiText('Review unsent recording')}
        </button>
      )}
      {t.prompts.length > 0 && (
        <Prompt
          key={JSON.stringify([
            key,
            t.sid,
            t.prompts[0].id,
            t.prompts[0].type,
            t.prompts[0].generation,
            t.prompts[0].frame,
          ])}
          chatKey={key}
          t={t}
          q={t.prompts[0]}
        />
      )}
      {bot.members && <GroupDecisions t={t} bot={bot} chatKey={key} />}
      <LateAnswerSlot chatKey={key} />
      <VerificationCode chatKey={key} />
      {!hq && <Outbox chatKey={key} />}
      {!hq && <Queue key={key} t={t} chatKey={key} />}
      {!claw && !chatKey && !bot.members && !slash && !readOnly && (
        <ThreadRoute chatKey={key} t={t} canSend={canSend && !blocked} />
      )}
      {readOnly && (
        <div className="feedback">
          {uiText(hq ? 'Read-only' : 'Read-only gateway')}
          <button onClick={() => set({ gatewayOpen: true })}>{uiText('Gateways')}</button>
        </div>
      )}
      {t.archived && !readOnly && !t.loading && <ArchivedChat t={t} />}
      {t.readonly && !t.archived && !readOnly && (
        <div className="feedback">
          {t.readonly}
          <button onClick={() => void loadChat(key)}>{uiText('Retry')}</button>
        </div>
      )}
      {!chatKey && (
        <>
          <VoiceEnded chatKey={key} />
          <TalkDock chatKey={key} />
          <VoiceTip
            key={key}
            chatKey={key}
            name={bot.name}
            // Coming back between messages, the tip would push the chat up and down as the person writes.
            talk={talkShown && !t.prompts.length && !(hq && t.rows.some((m) => m.role === 'user'))}
            mic={micShown && !t.prompts.length ? (memoMic ? 'memo' : 'dictate') : undefined}
          />
        </>
      )}
      <div className={'composer' + (size.expanded ? ' expanded' : '')}>
        {size.expanded && size.grip}
        {t.quoted && (
          <div className="quote-preview">
            <span className="ellipsis">{t.quoted.text}</span>
            <Button
              plain
              icon={X}
              label={uiText('Cancel reply')}
              disabled={draftReadOnly}
              onClick={() => {
                if (canEditDraft(get().host, get().threads[key])) update(key, { quoted: undefined })
              }}
            />
          </div>
        )}
        {(t.files.length > 0 || !!t.links?.length) && (
          <div className="attachment-tray">
            {t.links?.map((url) => (
              <DraftLink
                key={url}
                url={url}
                remove={() => {
                  if (canEditDraft(get().host, get().threads[key]))
                    update(key, (old) => ({ ...old, links: old.links?.filter((value) => value !== url) }))
                }}
              />
            ))}
            {t.files.map((f) => (
              <FileChip
                file={f}
                chatKey={key}
                key={f.id}
                preview={mentions.preview(f)}
                repair={
                  f.missing && f.mime !== referenceMime && !draftReadOnly
                    ? async () => {
                        const originScope = gatewayScope(get().host, get().gatewayTabs?.id)
                        const originThread = get().threads[key]
                        const originProfile = originThread?.profile
                        const originSid = originThread?.sid
                        try {
                          const chosen = await window.hq.call('pick', {
                            folder: f.mime === 'inode/directory',
                          })
                          if (!chosen.length) return
                          if (chosen.length !== 1) return toast(uiText('Choose one replacement file.'))
                          const now = get(),
                            thread = now.threads[key]
                          if (
                            !thread ||
                            !canEditDraft(now.host, thread) ||
                            thread.profile !== originProfile ||
                            thread.sid !== originSid ||
                            gatewayScope(now.host, now.gatewayTabs?.id) !== originScope ||
                            !thread.files.some((file) => file.id === f.id)
                          )
                            return
                          update(key, (old) => ({
                            ...old,
                            files: old.files.map((file) => (file.id === f.id ? chosen[0] : file)),
                          }))
                        } catch (e) {
                          toast(e)
                        }
                      }
                    : undefined
                }
                remove={
                  draftReadOnly
                    ? undefined
                    : () => {
                        if (canEditDraft(get().host, get().threads[key]))
                          update(key, { files: t.files.filter((q) => q.id !== f.id) })
                      }
                }
              />
            ))}
          </div>
        )}
        {t.modelOverride && (
          <div className="model-note">
            <Cpu size={14} />
            {t.modelOverride.model}
            <Button
              plain
              icon={X}
              size={13}
              label={uiText('Use profile model')}
              disabled={draftReadOnly}
              onClick={() => {
                if (canEditDraft(get().host, get().threads[key])) update(key, { modelOverride: undefined })
              }}
            />
          </div>
        )}
        {mentions.visible ? mentions.list : claw ? catalog.list : completions.list}
        <div className="compose-bar">
          <Button
            icon={Plus}
            label={uiText('Composer actions')}
            aria-haspopup="menu"
            size={20}
            onClick={(e) => openMenu(menu ? undefined : anchor(e, true))}
            aria-expanded={!!menu}
          />
          {listening ? (
            <div className="listening" role="status">
              <span className="record-dot" />
              <span className="ellipsis">
                {held === 'cancel'
                  ? uiText('Release to cancel')
                  : partial ||
                    (held && prefs.sendOnRelease ? uiText('Release to send') : uiText('Listening'))}
              </span>
              {clock && <DictationTime {...clock} />}
              <Waveform ref={meter} />
              {!chatKey && !claw && canSendMemo(t, online, hq && 'always') && (
                <Button
                  plain
                  icon={ArrowUp}
                  label={uiText('Finish and send dictation')}
                  onClick={() => {
                    if (capture.current) {
                      direct.current = true
                      void mic()
                    }
                  }}
                />
              )}
              <Button plain icon={X} label={uiText('Discard recording')} onClick={requestDiscard} />
            </div>
          ) : (
            <textarea
              id={chatKey ? 'reply-composer' : 'composer'}
              aria-label={chatKey ? uiText('Reply in thread') : uiText('Prompt')}
              {...(mentions.visible ? mentions.aria : claw ? catalog.aria : completions.aria)}
              {...suggestion.field}
              rows={1}
              ref={input}
              placeholder={
                transcribing
                  ? uiText('Transcribing…')
                  : chatKey
                    ? uiText('Reply in thread')
                    : hq && t.prompts.length
                      ? uiText('Write a reply')
                    : starting
                      ? uiText('What would you like to work on?')
                      : uiText('Message %@').replace('%@', () => bot.name)
              }
              spellCheck={prefs.spellcheck}
              value={t.draft}
              onPaste={paste}
              onWheel={(e) => {
                // A two-finger upward swipe in a focused field. Leave scrollable drafts alone.
                const field = e.currentTarget
                if (
                  chatKey ||
                  bot.members ||
                  field !== document.activeElement ||
                  field.scrollHeight > field.clientHeight + 1 ||
                  e.ctrlKey ||
                  e.deltaMode !== 0 ||
                  e.deltaY <= Math.abs(e.deltaX)
                ) {
                  pull.current.distance = 0
                  return
                }
                const now = performance.now()
                const distance = (now - pull.current.at < 140 ? pull.current.distance : 0) + e.deltaY
                pull.current = { at: now, distance }
                if (distance >= 54) {
                  pull.current.distance = 0
                  modal('quickThinking')
                }
              }}
              readOnly={draftReadOnly || !!(chatKey && (t.loading || (t.branch && t.submitting)))}
              onSelect={({ currentTarget: field }) =>
                move(field.selectionStart === field.selectionEnd ? field.selectionStart : -1)
              }
              onChange={(e) => {
                if (!canEditDraft(get().host, get().threads[key])) return
                setDraft(e.target.value, key)
                move(e.target.selectionStart)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (mentions.keyDown(e)) return
                if (!mentions.visible && (claw ? catalog.keyDown(e) : completions.keyDown(e))) return
                if (suggestion.keyDown(e)) return
                if (e.key === 'Escape' && t.quoted && canEditDraft(get().host, get().threads[key])) {
                  update(key, { quoted: undefined })
                  e.stopPropagation()
                }
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  (!e.altKey || (prefs.commandSend && plain && t.running)) &&
                  (!prefs.commandSend || e.metaKey || e.ctrlKey)
                ) {
                  e.preventDefault()
                  const once =
                    t.running && plain && (e.metaKey || e.ctrlKey) && (!prefs.commandSend || e.altKey)
                  if (canSend) submit(once ? alternate : undefined)
                }
              }}
            />
          )}
          {suggestion.view}
          {starting && !listening && !transcribing && (
            <>
              {privateChat && !prefs.hideSessionProjects && <SessionProject thread={t} />}
              <span className="session-spacer" />
              <button
                className="session-option session-model"
                aria-label={uiText('Model selector') + ' · ' + modelLabel}
                aria-haspopup="dialog"
                title={model ? model.id : uiText('Choose model')}
                onClick={() => modal('model')}
              >
                <span className="ellipsis">{modelLabel}</span>
                <ChevronDown size={14} />
              </button>
            </>
          )}
          {size.offer && !listening && (
            <Button
              plain
              label={size.expanded ? uiText('Collapse draft') : uiText('Expand draft')}
              icon={size.expanded ? Minimize2 : Maximize2}
              size={15}
              onMouseDown={(e) => e.preventDefault()}
              aria-expanded={size.expanded}
              aria-controls={chatKey ? 'reply-composer' : 'composer'}
              onClick={size.toggle}
            />
          )}
          {!listening && !transcribing && prefs.toolbarFiles && (
            <Button
              plain
              icon={Paperclip}
              label={uiText('Attach files')}
              disabled={!!t.readonly || readOnly}
              onClick={() => void chooseFiles(false, key)}
            />
          )}
          {!starting && !listening && !transcribing && prefs.toolbarModel && !bot.members && !chatKey && (
            <Button plain icon={Cpu} label={uiText('Model selector')} onClick={() => modal('model')} />
          )}
          {speech &&
            (prefs.toolbarDictate !== false || listening || transcribing) &&
            (memoMic && !listening && !transcribing ? (
              <Button
                icon={Mic}
                label={uiText('Record voice memo')}
                className="mic"
                size={16}
                disabled={unready || t.files.some((f) => !!f.memo)}
                title={uiText('Click and hold to record, release to send. Or click to record hands-free.')}
                onPointerDown={pressMic}
                onClick={(e) => {
                  if (!fromPress(e)) modal('voiceMemo')
                }}
              />
            ) : transcribing ? (
              <Spinner />
            ) : (
              <Button
                icon={listening ? Check : Mic}
                aria-keyshortcuts={dictation?.aria}
                label={listening ? uiText('Finish recording') : uiText('Start voice input')}
                className={listening ? 'primary-mic' : 'mic'}
                disabled={!!t.readonly || readOnly}
                size={16}
                title={
                  listening
                    ? undefined
                    : uiText('Click and hold to dictate, release to send. Or click to dictate hands-free.')
                }
                onPointerDown={pressMic}
                onClick={(e) => {
                  if (!fromPress(e)) void mic()
                }}
              />
            ))}
          {t.running && (
            <Button
              icon={Square}
              label={uiText('Stop reply')}
              disabled={readOnly || !online || !!t.readonly}
              className="stop"
              size={13}
              onClick={() => void interrupt(key)}
            />
          )}
          {canSend || t.submitting || starting ? (
            <Button
              icon={slash ? Terminal : ArrowUp}
              className="send"
              label={
                canSide && sideCommand(t.draft) && !t.files.length && !t.links?.length
                  ? uiText('Ask in Side Chat')
                  : catalog.stop
                    ? uiText('Stop reply (/stop)')
                    : catalog.actionLabel
                      ? catalog.actionLabel
                      : slash
                        ? uiText('Review chat command')
                        : inThread
                          ? uiText('Send in thread')
                          : steer
                            ? uiText('Steer reply')
                            : t.running && !hq
                              ? uiText('Queue message')
                              : uiText('Send message')
              }
              disabled={(blocked && !queueing) || !canSend}
              onClick={() => submit()}
              size={20}
            />
          ) : (
            speech &&
            prefs.toolbarVoice !== false &&
            !chatKey &&
            (!t.running || hq) &&
            !bot.members && (
              <Button
                icon={AudioLines}
                label={uiText('Start voice chat')}
                className="send"
                disabled={listening || blocked}
                size={19}
                onClick={() => startTalk()}
                onKeyDown={keyboardContext}
                onContextMenu={(e) => {
                  e.preventDefault()
                  showTalk(anchor(e, true, true))
                }}
              />
            )
          )}
        </div>
      </div>
      {discarding && listening && (
        <DiscardDictation length={discarding} keep={() => askDiscard('')} discard={discard} />
      )}
      {mentions.dialog}
      {catalog.dialog}
      {asking === key && privateChat && (
        <GBrainAsk profile={t.profile} chatKey={key} onClose={() => ask(undefined)} />
      )}
      {shooting === key && !draftReadOnly && (
        <CameraSheet
          close={() => {
            shoot(undefined)
            input.current?.focus()
          }}
          add={(photo) => addFiles([photo], key)}
        />
      )}
      {linkFor === key && !draftReadOnly && (
        <AddLink
          chatKey={key}
          close={() => {
            showLink(undefined)
            input.current?.focus()
          }}
        />
      )}
      {talkMenu && (
        <TalkMenu
          bot={bot}
          at={talkMenu}
          close={() => showTalk(undefined)}
          start={() => startTalk()}
          dictate={() => void mic()}
          help={() => showVoiceHelp(true)}
          disabled={listening || blocked || (t.running && !hq)}
        />
      )}
      {voiceHelp && <VoiceHelp name={bot.name} close={() => showVoiceHelp(false)} />}
      {compacting?.key === key && (
        <CompactDialog
          t={t}
          initial={compacting.focus}
          close={() => {
            openCompact(undefined)
            input.current?.focus()
          }}
          done={() => {
            if (get().threads[key]?.draft === compacting.command) setDraft('', key)
            openCompact(undefined)
            input.current?.focus()
          }}
        />
      )}
      {menu && <Menu at={menu} items={plus} close={() => openMenu(undefined)} />}
    </div>
  )
},
  (prev, next) =>
    prev.bot === next.bot &&
    prev.chatKey === next.chatKey &&
    prev.starting === next.starting &&
    (prev.t === next.t || (!!prev.t === !!next.t && !!get().threads[prev.chatKey ?? get().key])),
)
