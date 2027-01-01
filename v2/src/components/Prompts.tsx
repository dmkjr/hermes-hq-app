import { skillAsks, skillRequest } from '../shared/hqSkills'
import { uiText } from '../shared/localization'
import { FieldDictation } from './FieldDictation'
import { OnePassword } from './agent/OnePassword'
import type { ManagerResponse } from '../../electron/onePassword'
import { available, moveToThread } from '../sideThreads'
import { dismissSteerNote, steerNow, steerSentence, useSteerNotes } from '../lostSteer'
import { canQueueToThread } from '../shared/threads'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  Copy,
  Pencil,
  ShieldCheck,
  X,
} from 'lucide-react'
import type { Ops, Question, Thread } from '../shared/types'
import { get, loadChat, toast, toggle, update, useHQ } from '../store'
import { isHQ } from '../shared/availability'
import {
  explainFirst,
  hasQuestionContext,
  questionParts,
  promptReview,
  readableChoice,
  insertReceipt,
  losesAnswers,
  bareChoice,
  pendingClarifyCall,
} from '../shared/questions'
import { composerMessage } from '../shared/backgroundText'
import { canCancelQueuedMessage } from '../shared/messages'
import {
  cancelQueuedMessage,
  canEditQueued,
  canStopAndSend,
  editQueued,
  keepEditedWords,
  keepsPlace,
  queuedWords,
  stopAndSend,
} from '../queueActions'
import { decisionMark, requestText } from '../shared/conversationText'
import { whileAnswering } from '../lateAnswers'
import { approvalCopy, expiryLabel } from '../shared/approvalCopy'
import { Button, copy, keyboardContext, Menu, Spinner, type MenuPoint } from './ui'
import { DismissQuestion } from './QuestionDismissal'
import { AlwaysAllow } from './AlwaysAllow'
import { QueueRows } from './QueueRows'
import { memoDuration, parseMemo } from '../shared/voiceMemo'
import {
  AlwaysNewJobs,
  ApprovalFacts,
  ApprovalWhy,
  JobChoices,
  JobText,
  useJobChoices,
} from './ApprovalDetails'
import { scheduleTitle } from '../shared/approvalCard'
import { QuestionContext } from './QuestionContext'
import { load } from '../lazy'

const ConnectionCard = lazy(() => load.connectionCard().then((m) => ({ default: m.ConnectionCard })))
const DeviceRequest = lazy(() => load.deviceRequest().then((m) => ({ default: m.DeviceRequest })))

/** What an app is about to do is read like a letter, not like a command. */
const appAsk = 'Use a connected app'

/** Counts down in place. The clock time stays in the tooltip. */
function Expiry({ at }: { at: number }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [at])
  const label = expiryLabel(at, now)
  return label ? (
    <small role="timer" title={uiText('Expires at') + ' ' + new Date(at).toLocaleTimeString()}>
      {uiText(label.key).replace('%@', label.value)}
    </small>
  ) : null
}

/** What a request covers. `whole` says so when part of it is out of sight, because scroll bars hide themselves. */
function RequestText({ text, whole, words }: { text: string; whole: boolean; /** Text to read, not code. */ words?: boolean }) {
  const box = useRef<HTMLPreElement>(null)
  const [more, setMore] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const element = box.current
    if (!whole || !element) return
    const measure = () => setMore(element.scrollHeight > element.clientHeight + 2)
    const watch = new ResizeObserver(measure)
    watch.observe(element)
    measure()
    return () => watch.disconnect()
  }, [whole, text])
  return (
    <>
      <pre ref={box} tabIndex={0} className={[words && 'words', open ? 'open' : more && 'part'].filter(Boolean).join(' ') || undefined} aria-label={uiText('Request details')}>
        {text}
      </pre>
      {(more || open) && (
        <button type="button" className="secondary prompt-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? uiText('Show less') : uiText('Show all %@ lines').replace('%@', String(text.split('\n').length))}
        </button>
      )}
    </>
  )
}
function QuestionHeading({ text, formatContext = false }: { text: string; formatContext?: boolean }) {
  const { context, title } = questionParts(text)
  return (
    <>
      {context &&
        (formatContext ? <QuestionContext text={context} /> : <p className="question-context">{context}</p>)}
      <h3>{title}</h3>
    </>
  )
}

type PromptProps = {
  q: Question
  t: Thread
  chatKey?: string
  dictating?: boolean
  /** A live call already listens for the answer. */ onCall?: boolean
  /** Every request of the chat is listed already, so none hides behind a Next button. */
  listed?: boolean
  host?: PromptHost
}
/** A request on another gateway. It has no chat in this window's store, so its card says where words go. */
export type PromptHost = {
  name: string
  claw: boolean
  /** HQ runs this Bot itself, so every request is answered here. */
  hq?: boolean
  /** Why it cannot be answered here. */
  blocked?: string
  online: boolean
  update: (change: (q: Question) => Question) => void
  /** Still the request this card was drawn for. */
  current: () => boolean
  answer: (input: Ops['answer'][0]) => Promise<{ remaining?: string[] }>
  refresh: () => Promise<void>
}
export function Prompt(props: PromptProps) {
  const { q, t, chatKey } = props
  if (q.operation)
    return (
      <Suspense>
        <ConnectionCard key={q.id} q={q} t={t} chatKey={chatKey ?? get().key} />
      </Suspense>
    )
  if (q.type === 'device')
    return (
      <Suspense>
        <DeviceRequest key={q.frame} {...props} chatKey={chatKey ?? get().key} />
      </Suspense>
    )
  return <Request {...props} />
}
function Request({ q, t, chatKey, dictating, onCall, listed, host }: PromptProps) {
  const key = chatKey ?? get().key
  const review = promptReview(q)
  const reviewKey = JSON.stringify([t.profile, t.sid, q.frame, review])
  const [menu, showMenu] = useState<MenuPoint>()
  const copied = approvalCopy(q)
  const [manager, showManager] = useState<{ frame: string; status: NonNullable<ManagerResponse['status']> }>()
  const [secret, protect] = useState('')
  const [identifier, identify] = useState('')
  const [reviewed, ready] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [always, confirmAlways] = useState('')
  const ownName = useHQ((s) => s.bots.find((b) => b.id === t.profile)?.name)
  const ownOnline = useHQ((s) => s.status === 'online')
  const name = host ? host.name : ownName
  const online = host ? host.online : ownOnline
  const approval = q.type === 'approval'
  const clarify = q.type === 'clarify'
  const schedule = !!scheduleTitle(q.approval)
  const kept = useJobChoices(q.approval, reviewKey)
  const [everyJob, askEveryJob] = useState('')
  const needsContext = clarify && !hasQuestionContext(q)
  const container = useRef<HTMLDivElement>(null)
  const count = listed ? 1 : t.prompts.length
  const edit = (next: (q: Question) => Question) =>
    host
      ? host.update(next)
      : update(key, (old) => ({ ...old, prompts: old.prompts.map((p) => (p === q ? next(p) : p)) }))
  const questionCount = q.questions?.length ?? 0
  const toggleSize = () => {
    protect('')
    identify('')
    if (clarify)
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return
        container.current
          ?.querySelector<HTMLElement>(q.minimized ? '.request-toolbar button:last-child' : 'button')
          ?.focus({ preventScroll: true })
      })
    edit((p) => ({ ...p, minimized: !q.minimized }))
  }
  useEffect(() => {
    if (!approval || q.minimized) return
    const timer = setTimeout(() => ready(reviewKey), 600)
    return () => {
      clearTimeout(timer)
      ready('')
    }
  }, [approval, reviewKey, q.minimized])
  const [now, clock] = useState(Date.now)
  const [sending, working] = useState(false)
  const expired = !!q.expiresAt && q.expiresAt <= now
  const nativeEntry =
    useHQ((s) => s.host?.protectedPrompt) &&
    q.rpc &&
    q.type === 'secret' &&
    q.vaultHost &&
    !q.questions &&
    !q.choices?.length &&
    (q.protectedKind === 'save' || q.protectedKind === 'code')
  useEffect(() => {
    protect('')
    identify('')
  }, [q.frame, review, expired, t.promptDisconnected, t.profile, t.sid])
  const ownClaw = useHQ((s) => s.host?.engine === 'openclaw')
  const ownHQ = useHQ((s) => isHQ(s.host))
  const ownLock = useHQ((s) => s.host?.readOnly)
  const claw = host ? host.claw : ownClaw
  const hq = host ? host.hq : ownHQ
  const readOnly = host ? !!host.blocked : ownLock
  // Offer to move a login only after this gateway says 1Password can do it.
  const [movable, allowMove] = useState('')
  const moveFrame = q.rpc && !host && !claw && q.vaultOrigin ? q.frame : undefined
  useEffect(() => {
    if (!moveFrame) return
    let current = true
    void window.hq
      .call('onePassword', { profile: t.profile, action: 'status' })
      .then(({ status }) => {
        if (current && status?.supported && status.connected && status.move && status.password)
          allowMove(moveFrame)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [moveFrame, t.profile])
  const busy =
    dictating ||
    readOnly ||
    sending ||
    !online ||
    !!t.cachedAt ||
    expired ||
    !!t.promptDisconnected ||
    !!t.loading ||
    !!t.readonly ||
    !!t.error
  useEffect(() => {
    if (!q.expiresAt || expired) return
    const timer = setTimeout(
      () => clock(Date.now()),
      Math.max(0, Math.min(2_000_000_000, q.expiresAt - Date.now() + 1)),
    )
    return () => clearTimeout(timer)
  }, [q.expiresAt, expired, now])
  const draft = q.draft ?? { answer: '', answers: {}, picks: {} }
  const { answers, picks } = draft
  const persistent = q.type === 'clarify' || q.reasonAllowed
  const answer = persistent ? draft.answer : secret
  const change = (patch: Partial<typeof draft>) => {
    if (busy || !persistent) return
    edit((p) => ({ ...p, draft: { ...draft, ...patch } }))
  }
  const choose = (picks: Record<string, string[]>) => change({ picks })
  const setAnswers = (answers: Record<string, string>) => change({ answers })
  const setAnswer = (answer: string) => (persistent ? change({ answer }) : protect(answer))
  const multi = (key: string, draft = '') => [
    ...(picks[key] || []).map(bareChoice),
    ...(draft.trim() ? [draft.trim()] : []),
  ]
  const selection = (key: string, choice: string) => {
    const picked = picks[key]?.includes(choice) ?? false
    return (
      <button
        key={choice}
        aria-pressed={picked}
        disabled={busy}
        className={picked ? 'primary' : 'secondary'}
        onClick={() => choose({ ...picks, [key]: toggle(picks[key] || [], choice) })}
      >
        {picked && <Check size={14} />}
        {bareChoice(choice)}
        {(choice !== bareChoice(choice) || choice === q.recommended) && (
          <small>{uiText('Recommended')}</small>
        )}
      </button>
    )
  }
  const complete = q.questions?.every(
    (item) =>
      item.optional ||
      Object.hasOwn(q.locked ?? {}, item.qid) ||
      (item.multi_select ? multi(item.qid, answers[item.qid]).length > 0 : !!answers[item.qid]?.trim()),
  )
  const canExplain =
    !claw &&
    clarify &&
    !answer &&
    !Object.values(answers).some(Boolean) &&
    !Object.values(picks).some((items) => items.length) &&
    !Object.keys(q.locked ?? {}).length
  const submit = async (
    value: string,
    lock?: { qid: string; answer: string | null },
    action?: 'dismiss' | 'explain' | 'mac',
    managerTicket?: string,
  ) => {
    const dismiss = action === 'dismiss'
    if (action === 'explain' && !canExplain) return
    const latest = get().threads[key]
    if (
      busy ||
      (approval && (reviewed !== reviewKey || (kept.none && value !== 'deny'))) ||
      (host
        ? !host.current()
        : latest?.sid !== t.sid || !(listed ? latest.prompts.includes(q) : latest.prompts[0] === q))
    )
      return
    if (q.expiresAt && q.expiresAt <= Date.now()) {
      clock(Date.now())
      return
    }
    const composer = (dismiss || clarify) && document.activeElement?.closest('.composer-container')
    working(true)
    try {
      const { sid } = t
      if (!sid) throw new Error('Reopen this conversation first.')
      const send = (input: Ops['answer'][0]): Promise<Ops['answer'][1]> =>
        host ? host.answer(input) : whileAnswering(q, t, () => window.hq.call('answer', input))
      const reply = await send({
        anchor: t.rows.findLast((r) => !r.pending && !r.delivery)?.id,
        ...(dismiss ? { dismiss: true, dismissedCall: pendingClarifyCall(t.rows, q) } : {}),
        lock,
        nativeInput: action === 'mac' || undefined,
        managerTicket,
        profile: t.profile,
        id: q.id,
        sid,
        generation: q.generation,
        type: q.type,
        rpc: q.rpc,
        review,
        frame: q.frame,
        ...(kept.include && value !== 'deny' ? { include: kept.include } : {}),
        reason: q.reasonAllowed && value === 'deny' ? answer.trim() || undefined : undefined,
        value:
          q.protectedKind === 'save' && value && identifier.trim()
            ? JSON.stringify({ identifier: identifier.trim(), password: value })
            : q.protectedKind === 'code'
              ? value.trim()
              : value,
        answers:
          !dismiss && q.questions
            ? Object.fromEntries(
                q.questions.map(({ qid, multi_select }, index) => {
                  if (Object.hasOwn(q.locked ?? {}, qid)) return [qid, q.locked![qid]]
                  if (action === 'explain') return [qid, index === 0 ? explainFirst : null]
                  return [qid, multi_select ? JSON.stringify(multi(qid, answers[qid])) : answers[qid]]
                }),
              )
            : undefined,
      })
      if (reply.cancelled) return
      if (lock && reply.remaining?.length) {
        if (host) return edit((p) => ({ ...p, locked: { ...p.locked, [lock.qid]: lock.answer } }))
        update(key, (s) => ({
          ...s,
          prompts: s.prompts.map((p) =>
            p.frame === q.frame && promptReview(p) === review
              ? { ...p, locked: { ...p.locked, [lock.qid]: lock.answer } }
              : p,
          ),
        }))
        return
      }
      // The gateway's list says what is left there.
      if (host) return
      update(key, (s) =>
        s.sid !== t.sid || s.profile !== t.profile
          ? s
          : {
              ...s,
              ...(reply.receipt
                ? {
                    rows: insertReceipt(
                      s.rows,
                      reply.receipt,
                      t.rows.findLast((r) => !r.pending && !r.delivery)?.id,
                    ),
                  }
                : {}),
              prompts: s.prompts.filter((p) => promptReview(p) !== review || p.frame !== q.frame),
            },
      )
      if (composer)
        requestAnimationFrame(() => {
          if (document.activeElement === document.body && !get().threads[key]?.prompts.length)
            composer
              .querySelector<HTMLTextAreaElement>('.compose-bar textarea')
              ?.focus({ preventScroll: true })
        })
    } catch (e) {
      toast(e)
      if (!host && !q.rpc) void loadChat(key, true)
    } finally {
      working(false)
    }
  }
  const choices = q.approvalSent ? [] : (q.choices ?? (approval ? ['once', 'deny'] : []))
  const labels: Record<string, string> = schedule
    ? {
        once: uiText('Allow'),
        session: uiText('Allow for this chat'),
        always: uiText('Always allow new jobs…'),
        deny: uiText('Deny'),
      }
    : {
        once: 'Allow once',
        session: hq ? uiText('Allow in this chat') : 'Allow this session',
        always: 'Always allow',
        deny: 'Deny',
      }
  const skill = !!hq && approval && skillAsks.includes(q.title)
  const secure = q.type === 'secret' || q.type === 'sudo'
  const rotate = () => {
    protect('')
    identify('')
    update(key, (old) => ({ ...old, prompts: [...old.prompts.slice(1), old.prompts[0]] }))
  }
  const repeatsHost =
    q.vaultHost &&
    q.detail
      ?.toLowerCase()
      .replace(/^https:\/\//, '')
      .replace(/\/$/, '') === q.vaultHost
  if (q.minimized)
    return (
      <div ref={container} className="prompt compact-prompt">
        {needsContext && <small>{name || t.profile} has a question</small>}
        <button type="button" className="link" onClick={toggleSize}>
          <ChevronUp size={14} />
          {expired
            ? uiText('Request expired')
            : approval
              ? uiText('Review approval')
              : needsContext
                ? uiText('Review question')
                : uiText('Answer request')}
          {count > 1 ? ' (' + count + ')' : ''}
        </button>
        {count > 1 && (
          <button className="link" onClick={rotate}>
            {uiText('Next request')}
          </button>
        )}
      </div>
    )
  return (
    <div
      ref={container}
      className={clarify ? 'prompt question-prompt' : hq && approval ? 'prompt hq-request' : 'prompt'}
      role="group"
      onContextMenu={
        copied &&
        ((event) => {
          // Selected text and fields keep the system menu.
          if (
            event.defaultPrevented ||
            (event.target as HTMLElement).closest('input,textarea,dialog') ||
            getSelection()?.toString()
          )
            return
          event.preventDefault()
          event.stopPropagation()
          showMenu({ x: event.clientX, y: event.clientY })
        })
      }
      onKeyDown={(event) => {
        if (copied && !(event.target as HTMLElement).closest('input,textarea')) keyboardContext(event)
        if (clarify && event.key === 'Escape' && !event.nativeEvent.isComposing && !sending && !dictating) {
          event.stopPropagation()
          event.preventDefault()
          toggleSize()
        }
      }}
      aria-label={uiText(hq ? 'Bot request' : claw ? 'OpenClaw request' : 'Hermes request')}
    >
      {menu && copied && (
        <Menu
          at={menu}
          close={() => showMenu(undefined)}
          items={[{ label: uiText(copied.label), icon: Copy, action: () => void copy(copied.text) }]}
        />
      )}
      <div className="request-toolbar">
        {clarify && <CircleHelp size={16} aria-hidden="true" />}
        <small>
          {name || t.profile}
          {clarify && questionCount > 1 ? ' · ' + questionCount + ' questions' : ''}
          {q.site ? ' · ' + q.site : ''}
        </small>
        {nativeEntry && !expired && !t.promptDisconnected && !t.error && (
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => void submit('', undefined, 'mac')}
          >
            {q.protectedKind === 'code' ? uiText('Enter code on Mac…') : uiText('Enter login on Mac…')}
          </button>
        )}
        {count > 1 && (
          <button className="link" disabled={sending} onClick={rotate}>
            {uiText('Next request ·')} {count}
          </button>
        )}
        <Button
          plain
          icon={ChevronDown}
          label={uiText('Minimize request')}
          disabled={sending || dictating}
          onClick={toggleSize}
        />
      </div>
      {q.rpc &&
        q.frame &&
        !claw &&
        !busy &&
        (q.onePasswordUnlock || (q.vaultOrigin && movable === q.frame)) &&
        (manager?.frame === q.frame ? (
          <OnePassword
            profile={t.profile}
            status={manager.status}
            close={() => showManager(undefined)}
            prompt={{
              frame: q.frame,
              origin: q.vaultOrigin,
              finish: (ticket) => void submit('', undefined, undefined, ticket),
            }}
          />
        ) : (
          <button
            type="button"
            className="link"
            onClick={async () => {
              const frame = q.frame!
              try {
                const { status } = await window.hq.call('onePassword', {
                  profile: t.profile,
                  action: 'status',
                })
                if (
                  !status?.supported ||
                  (q.vaultOrigin && (!status.connected || !status.move || !status.password))
                )
                  throw Error('This gateway cannot complete that request through 1Password.')
                if (get().threads[key]?.prompts[0]?.frame === frame) showManager({ frame, status })
              } catch (e) {
                toast(e)
              }
            }}
          >
            {q.vaultOrigin ? 'Move login in 1Password…' : 'Allow access through 1Password…'}
          </button>
        ))}
      {clarify ? (
        <>
          {sending && <Spinner />}
          {(q.detail || q.toolExplanation) && <QuestionContext text={q.detail || q.toolExplanation || ''} />}
          {needsContext && !host && <p className="question-context">{uiText('Check the chat above for context.')}</p>}
          {!q.questions?.length && <QuestionHeading text={q.title} formatContext />}
          {q.multi && <small>{uiText('Choose any that apply.')}</small>}
        </>
      ) : (
        <h3>
          {approval ? <ShieldCheck size={18} /> : <AlertCircle size={18} />}
          {schedule || (hq && approval) ? uiText(q.title) : q.title}
          {sending && <Spinner />}
        </h3>
      )}
      {approval && <ApprovalFacts card={q.approval} />}
      {schedule && q.detail && <JobText key={reviewKey} text={q.detail} />}
      {!clarify && !schedule && !repeatsHost && q.detail && q.detail !== q.title && q.detail !== q.site && (
        <RequestText key={reviewKey} text={skill ? skillRequest(q.detail) : q.detail} whole={!!hq && approval} words={skill || (!!hq && approval && q.title === appAsk)} />
      )}
      {q.notes?.map(([words, ...names]) => (
        <small className="prompt-note" key={words}>
          {uiText(words).replace(/%@/g, () => names.shift() ?? '')}
        </small>
      ))}
      {approval && <ApprovalWhy card={q.approval} />}
      {expired || t.promptDisconnected || t.error ? (
        <div className="prompt-options" role="status">
          <span>
            {expired ? uiText('This request expired.') : uiText('Reconnect to review this request.')}
          </span>
          <button
            className="secondary"
            disabled={refreshing || (t.loading && !t.promptDisconnected)}
            onClick={() => {
              // A disconnected transcript is marked loading to prevent stale
              // approvals. The user can still ask to reestablish the session.
              setRefreshing(true)
              void (
                host ? host.refresh() : loadChat(key, false, t.promptDisconnected ? 'retry' : undefined)
              ).finally(() => setRefreshing(false))
            }}
          >
            {uiText(host ? 'Refresh' : 'Refresh chat')}
          </button>
        </div>
      ) : host?.blocked ? (
        <>
          {q.questions?.map((item) => <QuestionHeading key={item.qid} text={item.question} />)}
          <small role="status">{host.blocked}</small>
        </>
      ) : (
        <>
          {q.restored && <small>{uiText(hq ? 'Restored after HQ restarted' : 'Restored after Hermes restarted')}</small>}
          {q.expiresAt ? (
            <Expiry at={q.expiresAt} />
          ) : (
            approval && choices.length > 0 && <small>{uiText('Waiting for your answer')}</small>
          )}
          {q.reasonAllowed && choices.includes('deny') && (
            <input
              className="field"
              disabled={busy}
              maxLength={1000}
              aria-label={uiText('Reason for denying')}
              placeholder={uiText('Reason for denying (optional)')}
              autoComplete="off"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />
          )}
          {q.questions?.map((item) =>
            Object.hasOwn(q.locked ?? {}, item.qid) ? (
              <div className="locked-answer" key={item.qid}>
                <p>{item.question}</p>
                <small>
                  <Check size={14} /> {readableChoice(q.locked![item.qid])} {uiText('· Saved')}
                </small>
              </div>
            ) : (
              <div key={item.qid}>
                <QuestionHeading text={item.question} formatContext={clarify} />
                {item.optional && <small>{uiText('Optional')}</small>}
                {item.multi_select && <small>{uiText('Choose any that apply.')}</small>}
                <div className="prompt-options">
                  {item.choices?.map((choice) =>
                    item.multi_select ? (
                      selection(item.qid, choice)
                    ) : (
                      <button
                        key={choice}
                        disabled={busy}
                        className={answers[item.qid] === bareChoice(choice) ? 'primary' : 'secondary'}
                        aria-pressed={answers[item.qid] === bareChoice(choice)}
                        onClick={() =>
                          setAnswers({
                            ...answers,
                            [item.qid]: answers[item.qid] === bareChoice(choice) ? '' : bareChoice(choice),
                          })
                        }
                      >
                        {bareChoice(choice)}
                        {choice !== bareChoice(choice) && <small>{uiText('Recommended')}</small>}
                      </button>
                    ),
                  )}
                </div>
                {!item.closed && (
                  <input
                    disabled={busy}
                    aria-label={item.question}
                    className="field"
                    value={answers[item.qid] || ''}
                    placeholder={uiText('Your answer')}
                    onChange={(e) => setAnswers({ ...answers, [item.qid]: e.target.value })}
                  />
                )}
                {clarify && !onCall && !host && !secure && !item.closed && (
                  <FieldDictation
                    key={reviewKey + item.qid}
                    profile={t.profile}
                    disabled={busy}
                    append={(text) =>
                      setAnswers({
                        ...answers,
                        [item.qid]: [answers[item.qid], text].filter(Boolean).join(' '),
                      })
                    }
                  />
                )}
                {!claw && q.rpc && (q.questions?.length || 0) > 1 && (
                  <div className="prompt-options">
                    <button
                      className="secondary"
                      type="button"
                      disabled={
                        busy ||
                        (item.multi_select
                          ? !multi(item.qid, answers[item.qid]).length
                          : !answers[item.qid]?.trim())
                      }
                      onClick={() =>
                        void submit('', {
                          qid: item.qid,
                          answer: item.multi_select
                            ? JSON.stringify(multi(item.qid, answers[item.qid]))
                            : answers[item.qid],
                        })
                      }
                    >
                      {uiText('Save answer')}
                    </button>
                    <button
                      className="link"
                      disabled={busy}
                      type="button"
                      onClick={() => void submit('', { qid: item.qid, answer: null })}
                    >
                      {uiText('Skip question')}
                    </button>
                  </div>
                )}
              </div>
            ),
          )}
          {q.type === 'connection' &&
            q.targets?.map((t) => (
              <div className="prompt-target" key={t.name}>
                {t.name} · {t.detail || t.state}
                {t.connect_url && (
                  <button
                    className="secondary"
                    onClick={() => void window.hq.call('external', { url: t.connect_url! }).catch(toast)}
                  >
                    {uiText('Connect')}
                  </button>
                )}
              </div>
            ))}
          {approval &&
            !schedule &&
            !kept.none &&
            always === reviewKey &&
            reviewed === reviewKey &&
            !busy &&
            choices.includes('always') && (
              <AlwaysAllow
                q={q}
                name={name || t.profile}
                close={() => confirmAlways('')}
                allow={() => {
                  confirmAlways('')
                  void submit('always')
                }}
              />
            )}
          {approval && !q.approvalSent && <JobChoices choices={kept} disabled={!!busy} />}
          {schedule && everyJob === reviewKey && choices.includes('always') && (
            <AlwaysNewJobs
              bot={name || t.profile}
              disabled={!!busy || reviewed !== reviewKey || kept.none}
              close={() => askEveryJob('')}
              allow={() => {
                askEveryJob('')
                void submit('always')
              }}
            />
          )}
          <div className="prompt-options">
            {approval && !choices.length && (
              <small role="status">
                {q.approvalSent
                  ? 'Response sent. Waiting for confirmation.'
                  : claw && !hq
                    ? 'Respond in OpenClaw.'
                    : 'No decisions are available for this request.'}
              </small>
            )}
            {approval && claw && !hq && !host && !choices.length && !q.approvalSent && (
              <button
                className="secondary"
                type="button"
                onClick={() =>
                  void window.hq.call('clawTool', { profile: t.profile, action: 'controlUi' }).catch(toast)
                }
              >
                {uiText('Open in OpenClaw')}
              </button>
            )}
            {q.multi && <small>{uiText('Choose all that apply')}</small>}
            {choices.map((choice) =>
              q.multi ? (
                selection(q.id, choice)
              ) : (
                <button
                  key={choice}
                  disabled={
                    busy || (approval && (reviewed !== reviewKey || (kept.none && choice !== 'deny')))
                  }
                  aria-pressed={approval ? undefined : answer === bareChoice(choice)}
                  className={
                    choice === 'once' || (!approval && answer === bareChoice(choice))
                      ? 'primary'
                      : choice === 'deny'
                        ? 'secondary danger'
                        : 'secondary'
                  }
                  onClick={() =>
                    approval
                      ? choice === 'always'
                        ? (schedule ? askEveryJob : confirmAlways)(reviewKey)
                        : void submit(choice)
                      : setAnswer(answer === bareChoice(choice) ? '' : bareChoice(choice))
                  }
                >
                  {approval
                    ? Object.hasOwn(labels, choice)
                      ? uiText(labels[choice])
                      : choice
                    : bareChoice(choice)}
                  {!approval && (q.recommended === choice || bareChoice(choice) !== choice) && (
                    <small>{uiText('Recommended')}</small>
                  )}
                </button>
              ),
            )}
            {q.type === 'connection' ? (
              <>
                <button className="secondary" disabled={busy} onClick={() => void submit('skip')}>
                  {uiText('Skip')}
                </button>
                <button className="primary" disabled={busy} onClick={() => void submit('approve')}>
                  {uiText('Continue')}
                </button>
              </>
            ) : (
              !approval && (
                <form
                  className={
                    q.type === 'clarify'
                      ? 'question-form'
                      : q.protectedKind === 'save'
                        ? 'vault-login'
                        : undefined
                  }
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (q.protectedKind === 'save' && (!identifier.trim() || !answer)) return
                    void submit(q.multi ? JSON.stringify(multi(q.id, answer)) : answer)
                  }}
                >
                  {q.protectedKind === 'save' && (
                    <input
                      className="field"
                      autoComplete="off"
                      disabled={busy}
                      value={identifier}
                      onChange={(e) => identify(e.target.value)}
                      aria-label={uiText('Login name')}
                      placeholder={uiText('Login name')}
                    />
                  )}
                  {clarify && !onCall && !host && !secure && !q.questions && (
                    <FieldDictation
                      key={reviewKey}
                      profile={t.profile}
                      disabled={busy}
                      append={(text) => setAnswer([answer, text].filter(Boolean).join(' '))}
                    />
                  )}
                  {!q.questions && (
                    <input
                      aria-label={
                        q.protectedKind === 'code'
                          ? uiText('Verification code')
                          : secure
                            ? uiText('Secure response')
                            : uiText('Your answer')
                      }
                      spellCheck={false}
                      type={secure ? 'password' : 'text'}
                      disabled={busy}
                      autoComplete={q.protectedKind === 'code' ? 'one-time-code' : 'off'}
                      autoFocus={!clarify}
                      className="field"
                      placeholder={
                        q.protectedKind === 'code'
                          ? uiText('One-time code')
                          : q.protectedKind === 'save'
                            ? uiText('Password')
                            : secure
                              ? uiText('Enter securely')
                              : uiText('Your answer')
                      }
                      value={answer}
                      onChange={(e) => setAnswer(e.target.value)}
                    />
                  )}
                  {canExplain && (
                    <button
                      type="button"
                      className="link"
                      disabled={busy}
                      title={explainFirst}
                      onClick={() => void submit(explainFirst, undefined, 'explain')}
                    >
                      {uiText('Ask for context')}
                    </button>
                  )}
                  {q.type === 'clarify' && (
                    <DismissQuestion
                      disabled={busy}
                      confirm={losesAnswers(q, draft)}
                      onDismiss={() => void submit('', undefined, 'dismiss')}
                    />
                  )}
                  <button
                    className="primary"
                    type="submit"
                    disabled={
                      busy ||
                      (q.protectedKind === 'save' && !identifier.trim()) ||
                      (q.questions ? !complete : q.multi ? !multi(q.id, answer).length : !answer.trim())
                    }
                  >
                    {uiText('Submit')}
                  </button>
                  {secure && (
                    <Button
                      type="button"
                      plain
                      disabled={busy}
                      icon={X}
                      label={uiText('Cancel')}
                      onClick={() => void submit('')}
                    />
                  )}
                </form>
              )
            )}
          </div>
        </>
      )}
    </div>
  )
}
function InterruptedReply({ t, chatKey }: { t: Thread; chatKey: string }) {
  const [confirming, confirm] = useState(false)
  const [busy, working] = useState(false)
  const online = useHQ((s) => s.status === 'online' && !s.host?.readOnly)
  const reply = t.interruptedReply
  if (!reply || !t.sid) return null
  const disabled = busy || !online || !!(t.loading || t.readonly || t.cachedAt || t.error || t.archived)
  async function recover() {
    const live = get().threads[chatKey]
    if (
      disabled ||
      !t.sid ||
      !reply ||
      live?.sid !== t.sid ||
      live.profile !== t.profile ||
      live.interruptedReply !== reply
    )
      return
    const params = {
      session_id: t.sid,
      admission_id: reply.admission,
      execution_generation: reply.generation,
    }
    working(true)
    try {
      if (reply.detached) {
        const result = await window.hq.rpc(t.profile, 'prompt.recheck_detached_hold', params)
        if (result.status !== 'dead') {
          toast(
            result.status === 'alive'
              ? 'The reply is still running.'
              : 'Hermes can’t confirm the reply stopped. Check again later.',
          )
          return
        }
      } else if (confirming) {
        const result = await window.hq.rpc(t.profile, 'prompt.resolve_unknown', params)
        if (
          result.status !== 'terminal' ||
          result.admission_id !== reply.admission ||
          result.ref.session_id !== t.sid
        )
          throw Error('Couldn’t confirm the reply ended. Refresh this chat.')
      } else return
      if (get().threads[chatKey]?.sid === t.sid) await loadChat(chatKey, true)
    } catch (e) {
      toast(e)
    } finally {
      working(false)
      confirm(false)
    }
  }
  return (
    <div>
      <span>
        {reply.detached
          ? 'A reply may still be running.'
          : confirming
            ? 'End the interrupted reply? Queued messages can continue. The original won’t be resent.'
            : 'An interrupted reply is holding the queue.'}
      </span>
      {confirming && (
        <button disabled={busy} onClick={() => confirm(false)}>
          {uiText('Cancel')}
        </button>
      )}
      <button
        disabled={disabled}
        onClick={() => (reply.detached || confirming ? void recover() : confirm(true))}
      >
        {reply.detached ? uiText('Check again') : confirming ? 'End reply' : 'Review'}
      </button>
    </div>
  )
}
// "Voice Memo 0:12 · its caption", never the place of its recording.
function queuedMemo(t: Thread, row: Thread['queued'][number]) {
  const memo = parseMemo(row.text)
  if (!memo) return ''
  const seconds = t.rows.find((m) => m.run === row.admission_id)?.files?.find((f) => f.memo)?.memo?.seconds
  return [uiText('Voice memo') + (seconds ? ' ' + memoDuration(seconds) : ''), memo.rest.split('\n', 1)[0]]
    .filter(Boolean)
    .join(' · ')
}
export function Queue({ t, chatKey }: { t: Thread; chatKey?: string }) {
  const [busy, working] = useState(false)
  const readOnly = useHQ((s) => s.host?.readOnly)
  const [edit, change] = useState<{ id: string; text: string; original: string; request: string }>()
  const key = chatKey ?? get().key
  async function replace() {
    if (!edit || !edit.text.trim() || !t.sid || busy) return
    working(true)
    try {
      await editQueued(key, edit.id, edit.text.trim(), edit.request)
      change(undefined)
    } catch (e) {
      toast(e)
    } finally {
      working(false)
    }
  }
  const waiting = !edit || t.queued.some((q) => q.admission_id === edit.id)
  useEffect(() => {
    if (waiting || busy || !edit || t.loading) return
    change(undefined)
    if (edit.text.trim() === edit.original.trim()) return
    keepEditedWords(key, edit.text.trim())
    toast('This message already left the queue. Your edit is in the message box.')
  }, [waiting, busy, edit, t.loading, key])
  const act = async (id: string, action: 'cancel' | 'steer' | 'resume' | 'stop') => {
    if (!t.sid || busy) return
    working(true)
    try {
      if (action === 'cancel') {
        await cancelQueuedMessage(key, id)
        return
      }
      if (action === 'stop') return await stopAndSend(key, id)
      if (action === 'resume') await window.hq.rpc(t.profile, 'prompt.resume_queue', { session_id: t.sid })
      else if (
        !(await steerNow(key, id, requestText(messages.find((q) => q.admission_id === id)?.text ?? '')))
      )
        return
      update(key, (old) => ({
        ...old,
        held: action === 'resume' ? false : old.held,
        queued: action === 'resume' ? old.queued : old.queued.filter((q) => q.admission_id !== id),
        rows:
          action === 'steer'
            ? old.rows.map((m) => (m.run === id ? { ...m, delivery: undefined } : m))
            : old.rows,
      }))
      if (!t.running) void loadChat(key, true)
    } catch (e) {
      toast(e)
    } finally {
      working(false)
    }
  }
  const messages = t.queued.filter(composerMessage)
  const notes = useSteerNotes(chatKey ?? '', t.sid)
  if (!messages.length && !t.interruptedReply && !notes.length) return null
  return (
    <div className="queue">
      {t.interruptedReply && (
        <InterruptedReply
          t={t}
          chatKey={chatKey ?? get().key}
          key={JSON.stringify([t.profile, t.sid, t.interruptedReply])}
        />
      )}
      {notes.map((note) => (
        <div key={'steer:' + note.id}>
          <span role="status">
            {steerSentence(note.outcome)}
            {note.text && ' · ' + note.text.slice(0, 80)}
          </span>
          {note.outcome && (
            <Button
              plain
              icon={X}
              label={uiText('Dismiss')}
              onClick={() => dismissSteerNote(chatKey ?? '', note.id)}
            />
          )}
        </div>
      ))}
      {messages.length > 0 && (
        <QueueRows
          paused={!!(t.held || t.interruptedReply)}
          running={t.running}
          busy={busy}
          editing={!!edit}
          resume={
            t.held && !t.interruptedReply ? () => void act(messages[0].admission_id, 'resume') : undefined
          }
        >
          {messages.map((row) => (
            <div key={row.admission_id}>
              {edit?.id === row.admission_id ? (
                <form
                  className="queued-edit"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void replace()
                  }}
                >
                  <textarea
                    className="field"
                    disabled={busy}
                    rows={2}
                    autoFocus
                    aria-label={uiText('Queued message')}
                    value={edit.text}
                    onChange={(e) => change({ ...edit, text: e.target.value, request: crypto.randomUUID() })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        change(undefined)
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        void replace()
                      }
                    }}
                  />
                  <small>
                    {keepsPlace(t, row.admission_id)
                      ? ''
                      : uiText('Saving moves this message to the end of the queue.')}
                  </small>
                  <button
                    className="secondary"
                    disabled={busy}
                    type="button"
                    onClick={() => change(undefined)}
                  >
                    {uiText('Cancel')}
                  </button>
                  <button
                    className="primary"
                    disabled={busy || !edit.text.trim() || edit.text.trim() === edit.original.trim()}
                    type="submit"
                  >
                    {uiText('Save')}
                  </button>
                </form>
              ) : (
                <>
                  <span className="ellipsis">
                    {queuedMemo(t, row) || requestText(row.text) || uiText('Message')}
                    <small> · {uiText('Received by Hermes')}</small>
                  </span>
                  {canEditQueued(t, row) && (
                    <Button
                      plain
                      icon={Pencil}
                      label={uiText('Edit queued message')}
                      disabled={busy || (!!edit && messages.some((q) => q.admission_id === edit.id))}
                      onClick={() =>
                        change({
                          id: row.admission_id,
                          text: queuedWords(row),
                          original: queuedWords(row),
                          request: crypto.randomUUID(),
                        })
                      }
                    />
                  )}
                  {get().key === (chatKey ?? get().key) &&
                    available(t) &&
                    !row.steering &&
                    !decisionMark(row.text) &&
                    canQueueToThread(row.text) && (
                      <button
                        aria-label={uiText('Send queued message in thread')}
                        className="queue-to-thread"
                        disabled={busy || !!edit}
                        onClick={() => {
                          working(true)
                          void moveToThread(chatKey ?? get().key, row.admission_id)
                            .catch(toast)
                            .finally(() => working(false))
                        }}
                      >
                        {uiText('In thread')}
                      </button>
                    )}
                  {!t.interruptedReply &&
                    !t.held &&
                    !decisionMark(row.text) &&
                    !notes.some((n) => n.id === row.admission_id) &&
                    row.controls?.includes('steer') && (
                      <button disabled={busy} onClick={() => void act(row.admission_id, 'steer')}>
                        {uiText('Send now')}
                      </button>
                    )}
                  {!edit && canStopAndSend(t, row) && (
                    <button
                      disabled={busy}
                      title={uiText('Stops the reply, then sends this')}
                      onClick={() => void act(row.admission_id, 'stop')}
                    >
                      {uiText('Stop and Send')}
                    </button>
                  )}
                  <Button
                    plain
                    icon={X}
                    label={uiText('Cancel queued message')}
                    disabled={busy || !canCancelQueuedMessage(t, row.admission_id, readOnly)}
                    onClick={() => void act(row.admission_id, 'cancel')}
                  />
                </>
              )}
            </div>
          ))}
        </QueueRows>
      )}
    </div>
  )
}
