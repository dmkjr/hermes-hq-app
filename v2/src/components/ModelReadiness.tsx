import { uiText } from '../shared/localization'
import { CalendarDays, CheckCircle2, RefreshCw, CircleHelp, FileText, Scale, ListChecks, PencilLine, Search, CodeXml } from 'lucide-react'
import { current, get, openAgent, setDraft, useHQ } from '../store'
import { Button, useResource } from './ui'
import { canStartChat, chatStarters } from '../shared/chatStarters'
import type { Bot, Thread } from '../shared/types'

// The gateway's boot "ready" flag only says that discovery has finished.
// Check the actual default model, without creating a chat or submitting a prompt.
export async function modelReadiness(profile: string) {
  try {
    const result = await window.hq.rpc(profile, 'setup.runtime_check', {})
    if (typeof result.ok === 'boolean')
      return { ready: result.ok, provider: result.provider, configured: undefined }
  } catch {
    // Older gateways can report a provider without verifying a particular model.
  }
  const result = await window.hq.rpc(profile, 'setup.status', {})
  return {
    ready: result.provider_configured === false ? false : undefined,
    provider: result.inference_provider,
    configured: result.provider_configured,
  }
}

export function SetupCheck({ profile }: { profile: string }) {
  const check = useResource(() => modelReadiness(profile), [profile])
  const result = check.value
  return (
    <div className="agent-actions">
      <small role="status">
        {check.loading ? (
          'Checking the default model…'
        ) : result?.ready ? (
          <>
            <CheckCircle2 size={14} /> Default model ready
          </>
        ) : result?.ready === false ? (
          'Check the model and provider sign-in.'
        ) : result?.configured ? (
          'Provider configured. This gateway can’t check the model.'
        ) : (
          'Couldn’t verify the model. Check your gateway and try again.'
        )}
      </small>
      <Button
        plain
        icon={RefreshCw}
        label={uiText("Check model again")}
        disabled={check.loading}
        onClick={check.reload}
      />
    </div>
  )
}

// Only for an empty main conversation. Keep the original composer and all
// unsent work in place, including when returning from provider setup.
export function FirstChat({ bot, thread }: { bot: Bot; thread: Thread }) {
  const profile = bot.id
  const empty = canStartChat(thread)
  const editing = useHQ((s) => s.modal === 'agent')
  const check = useResource(
    () => (editing ? Promise.resolve(undefined) : modelReadiness(profile)),
    [profile, editing],
  )
  const remote = useHQ((s) => !!s.host?.account)
  const ready = check.value?.ready
  const checklist = (
    <div className="setup-checklist" role="status" aria-label={uiText("Connection checks")}>
      <span>
        <CheckCircle2 size={15} /> {remote ? 'Signed in to the gateway' : 'Gateway connected'}
      </span>
      <span>
        <CheckCircle2 size={15} /> Bot found
      </span>
      <span>
        {ready ? <CheckCircle2 size={15} /> : <CircleHelp size={15} />}
        {check.loading
          ? 'Checking the model…'
          : ready
            ? 'Model ready'
            : ready === false
              ? 'Model needs setup'
              : 'Model not verified'}
      </span>
    </div>
  )
  if (ready === false)
    return (
      <>
        {empty && checklist}
        <p role="status">
          Your Bot is connected. Choose a model or sign in to its provider before sending a message.
        </p>
        <div className="intro-actions">
          <button className="primary" onClick={() => openAgent('model', undefined, profile)}>
            {uiText("Models & providers")}
          </button>
          <Button plain icon={RefreshCw} label={uiText("Check model again")} onClick={check.reload} />
        </div>
      </>
    )
  if (!empty) return null
  if (!ready)
    return (
      <>
        {checklist}
        {!check.loading && (
          <div className="intro-actions">
            <small>{uiText("This gateway couldn’t confirm the model. You can still draft a message.")}</small>
            <Button plain icon={RefreshCw} label={uiText("Check model again")} onClick={check.reload} />
          </div>
        )}
      </>
    )
  return (
    <>
      {checklist}
      <ChatStarters bot={bot} thread={thread} first />
    </>
  )
}

const sessionTips = new Map([
  ['Plan my day', CalendarDays], ['Compare my options', Scale], ['Check a claim', Search],
  ['Pick the next step', ListChecks], ['Find action items', ListChecks], ['Make a test plan', ListChecks],
  ['Polish a draft', PencilLine], ['Draft a project update', PencilLine], ['Explain the code', CodeXml],
])

export function ChatStarters({ bot, thread, first, session }: { bot: Bot; thread: Thread; first?: boolean; session?: boolean }) {
  const key = useHQ((s) => s.key)
  if (!canStartChat(thread)) return null
  const suggestions = chatStarters(bot, !!(thread.draftProject || thread.projectId))
  function insert(text: string) {
    const t = current()
    const state = get()
    if (!t || state.key !== key || state.status !== 'online' || state.host?.readOnly ||
        t.profile !== bot.id || t.sid !== thread.sid || t.draftProject?.id !== thread.draftProject?.id ||
        !canStartChat(t)) return
    setDraft(text, key)
    document.getElementById('composer')?.focus()
  }
  return (
    <div className="chat-starters" role="group" aria-label={uiText("Start with a draft")}>
      {first && <button className="secondary" onClick={() => insert(uiText('What can you help me with?'))}>{uiText("Draft a first question")}</button>}
      {suggestions.map(({ title, draft }) => {
        const Icon = sessionTips.get(title) ?? FileText
        return <button key={title} className="pill small" title={uiText(draft)} onClick={() => insert(uiText(draft))}>
          {session && <Icon size={16} aria-hidden="true" />}{uiText(title)}
        </button>
      })}
    </div>
  )
}
