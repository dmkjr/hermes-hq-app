import { uiText } from '../shared/localization'
import { isPolish } from '../shared/talkEndpoint'
import { autoReadable, talkEngine, talkOpening } from '../shared/voicePreferences'
import {LiveVoice, type Fallback} from './LiveVoice'
import { CopyDetails, ResumeTalk, TalkBar, talkNotice, useCallChat, useTalkIdle } from './TalkBar'
import { AudioMenu } from './AudioMenu'
import { announceEnd, Elapsed } from './TalkDock'
import { readableReason, type TalkStop } from '../shared/talkDock'
import { followDevices } from '../audioDevices'
import { noteVoice } from '../voiceEvents'
import { VoiceRecordReview } from './VoiceRecordReview'
import { saveVoiceRecord } from '../voiceSave'
import { bargeSettings, isEcho, type BargeSettings } from '../shared/bargeIn'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, Mic, MicOff, Minimize2, PhoneOff, Square, Volume2, VolumeX } from 'lucide-react'
import type { Bot, Thread } from '../shared/types'
import { errorText } from '../shared/identity'
import { Prompt } from './Prompts'
import { promptReview } from '../shared/questions'
import { isHQ, isOpenClaw } from '../shared/availability'
import { stopTalk, talkQuestion } from '../shared/talk'
import { set, get, interrupt, modal, send, sendable, toast, update, useHQ } from '../store'
import { hearInterruption, MicrophoneChanged, record, speak, stopSpeaking, type Recording } from '../voice'
import { watchAudioSession } from '../audioOutput'
import { Button, Dialog } from './ui'
import { Face } from './Face'
import { useLiveTool } from '../liveTools'
import { useTypedStop } from '../typedStop'

type Stage =
  | 'Connecting'
  | 'Listening'
  | 'Transcribing'
  | 'Thinking'
  | 'Speaking'
  | 'Paused'
  | 'Call paused'
  | 'Question'
// The level of speech. The meter shows eight times the volume.
const speechMeter = 0.17
type AnswerState = 'idle' | 'reading' | 'starting' | 'recording' | 'transcribing'
export function Voice({ bot, t }: { bot: Bot; t: Thread }) {
  const [engine]=useState(()=>isOpenClaw(get().host)?'standard':talkEngine(get().prefs,bot.id))
  const [standard,useStandard]=useState<Fallback & {live?:boolean}>()
  if(!standard&&!bot.members&&engine!=='standard')
    return <LiveVoice key={bot.id} bot={bot} t={t} engine={engine} standard={from=>useStandard({...from,live:!!from})}/>
  return <StandardVoice bot={bot} t={t} from={standard}/>
}
// Goes on in the chat it started in while another chat, page or app is in front.
function StandardVoice({bot,t,from}:{bot:Bot;t:Thread;from?:Fallback & {live?:boolean}}){
  const [stage, change] = useState<Stage>('Connecting'),
    [error, fail] = useState('')
  const [stopped, hold] = useState<TalkStop>()
  const [since, count] = useState(() => from?.since ?? performance.now())
  // The microphone changed under the conversation.
  const [inputs, moved] = useState(0)
  const chosen = useHQ((s) => s.prefs.microphone)
  const moves = useRef<number[]>([])
  const [again, repeat] = useState(false)
  // Listen once more, also when the turn was still opening.
  const [tries, retry] = useState(0)
  const [partial, showWords] = useState('')
  const [level, meter] = useState(0),
    [muted, mute] = useState(false),
    [silent, quiet] = useState(false)
  const recording = useRef<Recording>(undefined)
  const opening = useRef(false)
  const attempt = useRef(0),
    request = useRef(!!from?.waiting)
  const at = useCallChat()
  const key = at()
  const compact = useHQ((s) => s.modal !== 'voice')
  const original = useHQ((s) => s.key === key && !s.workspace)
  const [finished, finishReview] = useState(false)
  const monitoring = !finished && stage !== 'Call paused'
  const barge = useRef<BargeSettings>(bargeSettings({}))
  const stopWords = useRef<string[]>(undefined)
  const interruption = useRef<{ finish: () => void; cancel: () => void }>(undefined)
  const spokenText = useRef('')
  const interruptedAt = useRef(0)
  const [answer, answering] = useState<AnswerState>('idle')
  const session = useRef(t.sid)
  const recordingElsewhere = useHQ((s) => !!s.recording)
  const current = useHQ(
    (s) =>
      (s.liveTalkKey === key || (s.key === key && s.modal === 'voice')) &&
      !s.gatewayOpen &&
      !s.host?.readOnly &&
      (!session.current || session.current === t.sid),
  )
  const question = talkQuestion(t)
  const review =
    question && JSON.stringify([t.sid, question.frame, question.expiresAt, promptReview(question)])
  const prior = useRef<string>(undefined)
  const dictating = answer !== 'idle' && answer !== 'reading'
  const online = useHQ((s) => s.status === 'online')
  // The reply to a request of the live part may already be arriving.
  const last = useRef(from?.waiting
    ? t.rows.slice(0, Math.max(0, t.rows.findLastIndex((m) => m.role === 'user'))).findLast((m) => m.role === 'assistant' || m.role === 'error')?.id
    : t.rows.at(-1)?.id)
  const spoken = useRef<{ run: string; text: string }>(undefined)
  const acknowledgement = useRef<number>(undefined)
  const speakerOff = useRef(false)
  speakerOff.current = silent
  function play(text: string, row: string) {
    clearTimeout(acknowledgement.current)
    const id = ++attempt.current
    change('Speaking')
    spokenText.current += ' ' + text
    void speak(text, bot.id, false, key, { key, id: row })
      .then(() => {
        // The final message may have arrived while the opening was playing.
        if (attempt.current === id) change(spoken.current ? 'Thinking' : 'Connecting')
      })
      .catch((e) => {
        if (attempt.current === id) pause(e)
      })
  }
  function stop() {
    clearTimeout(acknowledgement.current)
    attempt.current++
    if (spoken.current) request.current = false
    spoken.current = undefined
    opening.current = false
    recording.current?.stop(true)
    recording.current = undefined
    interruption.current?.cancel()
    interruption.current = undefined
    answering('idle')
    meter(0)
    stopSpeaking()
  }
  /** `e` is an error when something failed, and words when the conversation only has to wait. */
  function pause(e: unknown) {
    request.current = false
    spoken.current = undefined
    const { reason, detail } = readableReason(errorText(e))
    noteVoice(typeof e === 'string' ? 'conversation paused: ' + e : 'conversation stopped: ' + (detail ?? reason))
    fail(reason)
    hold({ kind: typeof e === 'string' ? 'paused' : 'stopped', reason, detail })
    change('Call paused')
    meter(0)
  }
  function leave() {
    stop()
    set({ liveTalkKey: undefined })
    if (get().modal === 'voice') modal()
  }
  // The live part is not in the chat yet.
  const saved = useRef(false)
  function keep() {
    if (saved.current) return true
    if (!from?.record || !from.save) return false
    return saved.current = saveVoiceRecord({ ...from.save, sid: from.save.sid ?? session.current }, from.record)
  }
  function end() {
    if (stage !== 'Call paused') {
      noteVoice('conversation ended by the person')
      announceEnd(at(), since)
    }
    if (!from?.record || finished || keep()) return leave()
    stop()
    change('Call paused')
    finishReview(true)
    if (!get().modal) modal('voice')
  }
  useTypedStop(monitoring, () => stopWords.current, end)
  useLiveTool('voice', !finished, () => { keep(); leave() })
  // The Bot's voice rules, read once. Without them the usual ones apply.
  useEffect(() => {
    void window.hq.call('talkTiming', { profile: bot.id })
      .then((timing) => {
        if (timing.barge) barge.current = timing.barge
        stopWords.current = timing.stopPhrases
      })
      .catch(() => {})
  }, [bot.id])
  useLayoutEffect(() => {
    noteVoice(from?.live ? 'the standard voice takes over' : 'conversation started: Standard')
    set({ liveTalkKey: key, voiceEnded: undefined })
    return () => {
      stop()
      keep()
      set({ talkMuted: undefined, talkOn: undefined, liveTalkKey: undefined })
    }
  }, [])
  const heard = useTalkIdle(
    monitoring && stage !== 'Question',
    { muted, waiting: stage === 'Thinking' || stage === 'Speaking' },
    (reason) => { stop(); pause(reason) },
  )
  useEffect(() => set({ talkMuted: muted || !monitoring, talkOn: monitoring }), [muted, monitoring])
  useEffect(() => {
    if (!monitoring) return
    const interruptCall = (reason: string) => {
      stop()
      pause(reason)
    }
    const session = watchAudioSession(interruptCall, bot.id, true)
    // Headphones come and go. The conversation goes on with what is there.
    const devices = followDevices(() => get().prefs.microphone, () => moved((n) => n + 1))
    return () => {
      session()
      devices()
    }
  }, [bot.id, monitoring])
  useEffect(() => {
    if (!question?.expiresAt) return
    const deadline = question.expiresAt
    const expire = () => {
      if (Date.now() < deadline) return
      leave()
      toast('The request expired. Review it in chat.')
    }
    const timer = setTimeout(expire, Math.min(2_000_000_000, Math.max(0, deadline - Date.now() + 1)))
    return () => clearTimeout(timer)
  }, [review])
  // Send what was said as the next turn of the original chat.
  async function say(text: string, id: number) {
    heard()
    repeat(false)
    if (stopTalk(text, stopWords.current)) return end()
    if (isHQ(get().host)) {
      await sendable(at())
      if (attempt.current !== id) return
    }
    const thread = get().threads[at()]
    if (
      !thread ||
      thread.profile !== bot.id ||
      (session.current && thread.sid !== session.current) ||
      // HQ's own Bots hear the person at any time, also while they work.
      (!isHQ(get().host) &&
        (thread.running ||
          thread.submitting ||
          thread.held ||
          thread.queued.length > 0 ||
          thread.prompts.length > 0)) ||
      thread.error ||
      thread.loading ||
      thread.cachedAt ||
      thread.archived ||
      thread.readonly ||
      thread.branch ||
      get().status !== 'online' ||
      get().gatewayOpen
    ) {
      pause(isHQ(get().host) ? 'This chat can’t take messages now. Return to chat to continue.' : 'Chat is busy. Return to chat to continue.')
      return
    }
    last.current = thread.rows.findLast((m) => m.role === 'assistant' || m.role === 'error')?.id
    request.current = true
    change('Thinking')
    clearTimeout(acknowledgement.current)
    if (get().prefs.shortAcknowledgement !== false && !speakerOff.current) {
      acknowledgement.current = window.setTimeout(() => {
        const state = get()
        const head = state.threads[at()]
        if (attempt.current !== id || !request.current || speakerOff.current || spoken.current ||
            state.prefs.shortAcknowledgement === false ||
            !head?.running || (thread.sid && head.sid !== thread.sid) || head.prompts.length || head.activity === 'Stopping…') return
        const line = isPolish(text) ? 'Mhm, chwilę.' : 'Mhm, one moment.'
        spokenText.current += ' ' + line
        void speak(line, bot.id, false, at()).catch(() => {})
      }, 700)
    }
    spokenText.current = ''
    const cutIn = Date.now() - interruptedAt.current < 120_000
    interruptedAt.current = 0
    await send(text, cutIn ? 'interrupted' : true, undefined, at())
  }
  useEffect(() => {
    session.current ??= t.sid
    if (finished) return
    if (!current || bot.id !== t.profile) {
      leave()
      return
    }
    if (recordingElsewhere) {
      if (stage === 'Call paused') return
      stop()
      pause('Another recording started. Resume when it is finished.')
      return
    }
    if (t.prompts.length && !question) {
      if (!compact) {
        leave()
        toast('Review the request in chat to continue.')
      } else if (stage !== 'Call paused') {
        stop()
        pause('Continue in chat to review the pending request. The microphone is off.')
      }
      return
    }
    if (
      !online ||
      t.readonly ||
      t.error ||
      t.branch ||
      t.held ||
      t.queued.length ||
      t.loading ||
      t.cachedAt ||
      t.archived
    ) {
      stop()
      pause(online ? 'Review pending work in chat before continuing.' : 'Reconnect to continue the call.')
      return
    }
    if (stage === 'Call paused') return
    if (review !== prior.current) {
      prior.current = review
      stop()
      fail('')
      change(question ? 'Question' : 'Connecting')
      return
    }
    if (question) {
      if (stage !== 'Question') change('Question')
      return
    }
    if (spoken.current && (t.activity === 'Stopping…' || silent)) {
      stop()
      change('Connecting')
      return
    }
    if (spoken.current && stage === 'Speaking') {
      const row = t.rows.findLast(m => m.role === 'assistant' || m.role === 'error')
      if (!row || row.run !== spoken.current.run || !row.text.trimStart().startsWith(spoken.current.text) ||
          row.commentary || row.stopped || (!row.pending && !autoReadable(row))) {
        stop()
        pause('The reply changed. Review it in chat before continuing.')
        return
      }
    }
    if (stage === 'Speaking' || stage === 'Transcribing' || stage === 'Listening' || opening.current)
      return
    if (t.running || t.submitting) {
      const row = t.rows.at(-1)
      const stream = t.segmentBuffer
      if (request.current && !spoken.current && !silent && !t.submitting && !bot.members &&
          t.activity === 'Writing…' && row?.run && row.run === t.turn?.id &&
          row.id === t.streamId && stream?.id === row.id && !stream.incomplete && !stream.deferSpeech) {
        const text = talkOpening(row, stream.source)
        if (text) {
          spoken.current = { run: row.run, text }
          play(text, row.id)
          return
        }
      }
      change('Thinking')
      return
    }
    if (request.current) {
      request.current = false
      const opening = spoken.current
      spoken.current = undefined
      const message = t.rows.findLast((m) => m.role === 'assistant' || m.role === 'error')
      if (!message || message.id === last.current || t.rows.at(-1)?.delivery) {
        pause('No reply received. Check the conversation before continuing.')
        return
      }
      last.current = message.id
      if (message.role === 'error') {
        pause(Error(message.text))
        return
      }
      if (!silent && autoReadable(message)) {
        const text = message.text.trimStart()
        if (opening && (message.run !== opening.run || !text.startsWith(opening.text))) {
          pause('The reply changed. Review it in chat before continuing.')
          return
        }
        const rest = opening ? text.slice(opening.text.length).trimStart() : text
        if (rest) {
          play(rest, message.id)
          return
        }
      }
    }
    if (muted) {
      change('Paused')
      return
    }
    const id = ++attempt.current
    opening.current = true
    const listen = async () => {
      showWords('')
      const rec = await record(
        bot.id,
        true,
        (n) => {
          if (attempt.current !== id) return
          meter(n)
          // Someone who is still talking is there.
          if (n >= speechMeter) heard()
        },
        (words) => { if (attempt.current === id) showWords(words) },
        () => attempt.current === id,
        undefined,
        key,
      )
      if (id !== attempt.current) {
        rec.stop(true)
        await rec.done
        return
      }
      opening.current = false
      recording.current = rec
      change('Listening')
      const text = await rec.done
      if (id !== attempt.current) return
      recording.current = undefined
      meter(0)
      if (!text.trim()) {
        change('Connecting')
        return
      }
      await say(text, id)
    }
    void listen().catch((e) => {
      if (attempt.current !== id) return
      opening.current = false
      recording.current = undefined
      // Headphones came or went. Listen again on the microphone that is there now.
      const now = Date.now()
      moves.current = moves.current.filter((time) => now - time < 30_000)
      if (e instanceof MicrophoneChanged && e.moved && moves.current.length < 3) {
        moves.current.push(now)
        meter(0)
        showWords('')
        repeat(true)
        change('Connecting')
        retry((n) => n + 1)
      } else pause(e instanceof MicrophoneChanged ? 'The headset or microphone disconnected.' : e)
    })
  }, [
    stage,
    muted,
    silent,
    online,
    current,
    compact,
    review,
    bot.id,
    t.profile,
    t.sid,
    t.readonly,
    t.loading,
    t.cachedAt,
    t.archived,
    t.error,
    t.branch,
    t.held,
    t.queued.length,
    t.running,
    t.activity,
    t.segmentBuffer,
    t.submitting,
    t.prompts.length,
    finished,
    recordingElsewhere,
    tries,
  ])
  // Another microphone chosen in the call's menu. The turn starts again on it.
  const used = useRef(chosen)
  useEffect(() => {
    if (used.current === chosen) return
    used.current = chosen
    if (stage !== 'Listening' && !opening.current) return
    stop()
    change('Connecting')
    retry((n) => n + 1)
  }, [chosen, stage])
  // Talking over the Bot stops it and becomes the next turn.
  const interruptible =
    (stage === 'Thinking' || stage === 'Speaking') && !muted && online && current && !finished && !recordingElsewhere
  useEffect(() => {
    if (!interruptible || !barge.current.on) return
    let closed = false
    let cut = 0
    let watch: Awaited<ReturnType<typeof hearInterruption>>
    const handle = { finish: () => watch?.finish(), cancel: () => watch?.cancel() }
    const active = () => (cut ? attempt.current === cut : !closed)
    const said = async () => {
      watch = await hearInterruption(bot.id, at, {
        settings: barge.current,
        active,
        meter: (level) => { if (active()) meter(level) },
        partial: (words) => { if (cut && active()) showWords(words) },
        heard: () => {
          clearTimeout(acknowledgement.current)
          cut = ++attempt.current
          opening.current = true
          request.current = false
          spoken.current = undefined
          interruption.current = handle
          interruptedAt.current = Date.now()
          heard()
          stopSpeaking()
          showWords('')
          change('Listening')
          const thread = get().threads[at()]
          if (thread?.running || thread?.submitting) void interrupt(at())
        },
        ended: () => { if (active()) change('Transcribing') },
      })
      if (closed && !cut) watch?.cancel()
      const text = (await watch?.done)?.trim()
      if (!cut || !active()) return
      interruption.current = undefined
      meter(0)
      // The microphone can pick up the Bot's own words.
      if (!text || isEcho(text, spokenText.current)) {
        opening.current = false
        interruptedAt.current = 0
        change('Connecting')
        return
      }
      // The stopped reply needs a moment to end.
      const deadline = Date.now() + 5000
      while (active() && Date.now() < deadline) {
        const thread = get().threads[at()]
        if (!thread?.running && !thread?.submitting) break
        await new Promise((next) => setTimeout(next, 100))
      }
      if (!active()) return
      opening.current = false
      await say(text, cut)
    }
    void said().catch((e) => {
      // Without this microphone the conversation still takes turns. The next turn reports a real problem.
      if (!cut || !active()) return
      stop()
      pause(e)
    })
    return () => {
      closed = true
      if (!cut) watch?.cancel()
    }
  }, [interruptible, bot.id, inputs, chosen])
  async function readQuestion() {
    if (!question || silent || answer !== 'idle') return
    const id = ++attempt.current
    answering('reading')
    fail('')
    try {
      await speak([question.detail || question.toolExplanation, question.title, ...(question.choices ?? [])].filter(Boolean).join(' '), bot.id, false, key)
    } catch (e) {
      if (id === attempt.current) fail(errorText(e))
    } finally {
      if (id === attempt.current) answering('idle')
    }
  }
  async function dictate() {
    if (!question || muted || answer !== 'idle') return
    const id = ++attempt.current
    fail('')
    answering('starting')
    try {
      const rec = await record(
        bot.id,
        true,
        (n) => {
          if (id === attempt.current) meter(n)
        },
        undefined,
        () => id === attempt.current,
        undefined,
        key,
      )
      if (id !== attempt.current) {
        rec.stop(true)
        await rec.done
        return
      }
      recording.current = rec
      answering('recording')
      const words = (await rec.done).trim()
      if (id !== attempt.current) return
      const s = get()
      const thread = s.threads[key]
      if (
        !thread ||
        s.status !== 'online' ||
        s.gatewayOpen ||
        s.host?.readOnly ||
        thread.profile !== bot.id ||
        thread.sid !== t.sid ||
        talkQuestion(thread) !== question
      )
        return
      if (!words) return fail('No speech detected. Try again or type your answer.')
      if (stopTalk(words, stopWords.current)) return end()
      const draft = question.draft ?? { answer: '', answers: {}, picks: {} }
      const text = [draft.answer.trimEnd(), words].filter(Boolean).join(' ')
      update(key, (old) => ({
        ...old,
        prompts: old.prompts.map((p) => (p === question ? { ...p, draft: { ...draft, answer: text } } : p)),
      }))
    } catch (e) {
      if (id === attempt.current) fail(errorText(e))
    } finally {
      if (id === attempt.current) {
        recording.current = undefined
        meter(0)
        answering('idle')
      }
    }
  }
  const resume = () => {
    if (get().recording) {
      toast('Finish your recording before resuming.')
      return
    }
    stop()
    fail('')
    hold(undefined)
    // Resuming is a new conversation in the same chat.
    if (stage === 'Call paused') count(performance.now())
    change('Connecting')
  }
  const toggleMute = () => {
    if (!muted && dictating) stop()
    if (!muted && ['Listening', 'Connecting', 'Transcribing'].includes(stage)) {
      stop()
      change('Paused')
    }
    mute(!muted)
  }
  const finish = () => {
    change('Transcribing')
    if (interruption.current) interruption.current.finish()
    else recording.current?.stop()
  }
  const stopResponse = () => {
    request.current = false
    stop()
    change(t.running ? 'Thinking' : 'Connecting')
    if (t.running) void interrupt(key)
  }
  const hush = (off: boolean) => {
    if (off && answer === 'reading') stop()
    if (off && stage === 'Speaking') {
      stop()
      change('Connecting')
    }
    quiet(off)
  }
  if (compact)
    return (
      <TalkBar
        label={uiText("Voice chat")}
        name={bot.name}
        status={finished ? uiText("Transcript") : stage === 'Question' ? uiText("Review request") : muted ? uiText("Muted") : uiText(stage)}
        words={stage === 'Listening' ? partial || (again ? uiText("The microphone changed. Say that again.") : from?.live && !spokenText.current ? uiText("Using the standard voice instead") : '') : ''}
        since={finished ? undefined : since}
        level={finished ? undefined : level}
        mute={finished ? undefined : { on: muted, toggle: toggleMute }}
        center={stage === 'Listening' ? { icon: Check, label: uiText("Finish speaking"), action: finish }
          : stage === 'Thinking' || stage === 'Speaking' ? { icon: Square, label: uiText("Stop response"), action: stopResponse } : undefined}
        audio={finished ? undefined : { silent, quiet: hush }}
        stopped={!finished && stage === 'Call paused' && stopped ? { ...stopped, resume, disabled: recordingElsewhere } : undefined}
        end={finished ? undefined : end}
        away={!original && session.current ? { profile: bot.id, sid: session.current } : undefined}
      />
    )
  if (finished && from?.record) return (
    <Dialog label={uiText("Review voice transcript")} className="voice-dialog live-voice" onClose={leave}>
      <VoiceRecordReview record={from.record} bot={bot} chat={key} session={session.current} done={leave}
        ready={original && online && !t.running && !t.prompts.length && !t.queued.length && !t.submitting && !t.held} />
    </Dialog>
  )
  const asking = stage === 'Question' && question
  return (
    <Dialog label={uiText("Voice chat")} className="voice-dialog" onClose={end}>
      <Button
        plain
        className="call-minimize"
        icon={Minimize2}
        label={uiText("Minimize call")}
        onClick={() => modal()}
      />
      <div className={asking ? 'call with-question' : 'call'}>
        <h2>{bot.name}</h2>
        {!asking && stage !== 'Call paused' && <Elapsed since={since} />}
        {from?.live && !asking && <p>{uiText("Using the standard voice instead")}</p>}
        {!asking && (
          <div className="voice-orb" style={{ '--level': 1 + level * 0.3 } as CSSProperties}>
            <Face bot={bot} size={112} working={stage === 'Speaking' || stage === 'Thinking'} front />
          </div>
        )}
        <h3 role="status">
          {asking
            ? {
                idle: uiText('Review your answer'),
                reading: uiText('Reading question…'),
                starting: uiText('Starting microphone…'),
                recording: uiText('Listening for your answer…'),
                transcribing: uiText('Transcribing…'),
              }[answer]
            : uiText(stage)}
          {['Listening', 'Thinking', 'Connecting', 'Transcribing'].includes(stage) ? '…' : ''}
        </h3>
        {!asking && stage === 'Listening' && partial && (
          <div className="ellipsis" dir="auto">{partial}</div>
        )}
        {asking && (
          <>
            <Prompt key={review} q={asking} t={t} chatKey={key} dictating={dictating} />
            <div className="call-answer">
              {answer === 'idle' && (
                <>
                  <button className="secondary" disabled={silent} onClick={() => void readQuestion()}>
                    {uiText("Hear question")}
                  </button>
                  <button className="secondary" disabled={muted} onClick={() => void dictate()}>
                    {uiText("Dictate answer")}
                  </button>
                </>
              )}
              {answer === 'recording' && (
                <button
                  className="primary"
                  onClick={() => {
                    answering('transcribing')
                    recording.current?.stop()
                  }}
                >
                  {uiText("Finish answer")}
                </button>
              )}
              {answer !== 'idle' && (
                <button className="secondary" onClick={stop}>
                  {answer === 'reading' ? uiText("Stop reading") : uiText("Cancel dictation")}
                </button>
              )}
            </div>
          </>
        )}
        {(!asking || error) && (
          <p>
            {(error && uiText(error)) ||
              (muted
                ? uiText('Microphone muted')
                : stage === 'Listening'
                  ? uiText('Pause to send. Say “stop listening” to end the call.')
                  : interruptible && barge.current.on
                    ? stage === 'Speaking'
                      ? uiText("Start talking or press Stop response to cut in.")
                      : uiText("Talking now interrupts.")
                    : uiText('Voice messages appear in your conversation.'))}
          </p>
        )}
        {stage === 'Call paused' && stopped && (
          <div className="call-answer">
            <CopyDetails notice={talkNotice(stopped, bot.name)} />
            <ResumeTalk stop={stopped} resume={resume} again={uiText("Try again")} />
          </div>
        )}
        <div className="call-controls">
          <Button
            data-mute
            label={muted ? uiText('Unmute microphone') : uiText('Mute microphone')}
            icon={muted ? MicOff : Mic}
            onClick={toggleMute}
          />
          {stage === 'Listening' && <Button icon={Check} label={uiText("Finish speaking")} onClick={finish} />}
          {(stage === 'Thinking' || stage === 'Speaking') && (
            <Button icon={Square} label={uiText("Stop response")} onClick={stopResponse} />
          )}
          <Button className="hang-up" icon={PhoneOff} label={uiText("End call")} onClick={end} />
          <Button
            label={silent ? uiText('Turn on speaker') : uiText('Turn off speaker')}
            icon={silent ? VolumeX : Volume2}
            onClick={() => hush(!silent)}
          />
          <AudioMenu silent={silent} quiet={hush} />
        </div>
      </div>
    </Dialog>
  )
}
