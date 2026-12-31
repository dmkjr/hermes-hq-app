import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useUsage, useUsageProfile } from './useUsage'
import { ApprovalReview } from './ApprovalReview'
import { ChatApprovals } from './ChatApprovals'
import { Fragment, useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
import { Copy, RefreshCw } from 'lucide-react'
import type { Bot, Thread } from '../shared/types'
import { isHQ } from '../shared/availability'
import { sessionFacts } from '../shared/sessionFacts'
import { warmUntil } from '../shared/promptCache'
import { formatClock } from './Message'
import { PullRequestFacts } from './PullRequestStatus'
import { RunningCommands } from './RunningCommands'
import { modes, type ApprovalMode, type ChatControls, type ModelChange } from '../shared/modelPreferences'
import { modelCatalog } from '../shared/providerMenus'
import { errorText } from '../shared/identity'
import { Button, Feedback, Row, Section, Select, Toggle, copy } from './ui'
import { get, loadChat, startForSetting, toast, update, useHQ } from '../store'
import { ProviderDetails } from './UsageMeter'
import { AccountOffer } from './AccountOffer'

export function ChatModelPanel({
  bot,
  thread,
  chatKey,
  providerName,
  controls,
  refresh,
  locked,
  waits,
  busy,
  saving,
}: {
  bot: Bot
  thread: Thread
  chatKey: string
  providerName?: string
  controls?: ChatControls
  refresh: () => void
  locked: string
  waits: boolean
  busy: boolean
  saving: (v: boolean) => void
}) {
  const { profile, sid, revision, generation } = thread
  const host = useHQ((s) => s.host)
  const menus = useHQ((s) => s.prefs.providerPrefs)
  const entry = useUsageProfile(profile)
  const current = thread.modelOverride?.provider || thread.provider || bot.provider
  const { source, stats, limits, groups, now } = useUsage(entry, {
    sid,
    current,
    gauge: thread.usage?.plan_gauge,
    offline: !!thread.cachedAt,
    select: (rows) =>
      modelCatalog(menus, rows, current, thread.modelOverride?.model || thread.model || bot.model),
  })
  const [review, ask] = useState<ModelChange>()
  const [error, fail] = useState('')
  const target =
    revision !== undefined && sid
      ? { profile, sid, generation, revision, ...(waits && { waiting: true }) }
      : undefined
  // Before the first message, turning it on starts the chat it is for.
  const draft = !sid && host?.engine !== 'openclaw'
  const { language, timezone } = useHQ(
    useShallow((s) => ({ language: s.prefs.language, timezone: s.prefs.timezone })),
  )
  const [time, tick] = useState(Date.now)
  const warm = warmUntil(thread.usage?.cache_warm_until, stats.value?.prompt_cache_warm_until)
  useEffect(() => {
    if (warm === undefined) return
    let timer: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
      if (windowHidden()) return
      const now = Date.now()
      tick(now)
      if (now >= warm * 1000) return
      // Follow the clock to the minute it goes cold, then stop.
      timer = setInterval(() => {
        const cur = Date.now()
        tick(cur)
        if (cur >= warm * 1000 && timer !== undefined) {
          clearInterval(timer)
          timer = undefined
        }
      }, 5000)
    }
    onVisibilityChange(sync)
    sync()
    return () => {
      offVisibilityChange(sync)
      if (timer !== undefined) clearInterval(timer)
    }
  }, [warm])
  const facts = sessionFacts(thread, stats.value, host?.gatewayName || host?.machine, time, (ms) =>
    formatClock(ms, language || '', timezone || ''),
    isHQ(host) ? { Bot: bot.name, Provider: providerName } : undefined,
  )
  const mode = controls?.mode
  const access = draft ? false : controls?.fullAccess
  const disabled = !!locked || (!target && !draft) || !!host?.readOnly || busy
  async function apply(q: ModelChange) {
    if (disabled || get().key !== chatKey) return
    fail('')
    saving(true)
    try {
      let key = chatKey
      if (!q.sid) {
        key = await startForSetting(chatKey)
        const made = get().threads[key]
        if (q.action !== 'access' || !made?.sid || made.revision === undefined)
          throw Error('Reopen the chat before changing its settings.')
        const now = await window.hq.call('modelControls', { profile, sid: made.sid })
        if (now.fullAccess === undefined)
          throw Error(uiText('This gateway can’t skip approvals for one chat.'))
        if (now.fullAccess !== q.on)
          await window.hq.call('modelChange', {
            ...q,
            sid: made.sid,
            revision: made.revision,
            generation: made.generation,
            expected: now.fullAccess,
          })
      } else await window.hq.call('modelChange', q)
      if (q.action === 'reset') update(key, { modelOverride: undefined })
      if (!q.waiting) await loadChat(key, true)
      else if (q.action === 'access') update(key, { fullAccess: q.on })
      else if (q.action === 'approvals') update(key, { approvalMode: q.mode })
      refresh()
      toast(
        q.action === 'approvals' ? 'Approval mode updated for ' + bot.name : uiText('Chat controls updated'),
      )
    } catch (e) {
      fail(errorText(e))
      refresh()
    } finally {
      ask(undefined)
      saving(false)
    }
  }
  return (
    <div className="dialog-body chat-model-panel">
      {target && thread.modelSession && !disabled && (
        <Section>
          <Row
            detail={'Use ' + bot.name + '’s configured model in this chat.'}
            action={() => void apply({ ...target, action: 'reset' })}
          >
            {uiText('Restore Bot model')}
          </Row>
        </Section>
      )}
      {(target || draft) && (mode || access !== undefined) && (
        <Section title={uiText('Approvals')}>
          {review ? (
            <ApprovalReview
              name={bot.name}
              review={review}
              disabled={disabled}
              cancel={() => ask(undefined)}
              apply={() => void apply(review)}
            />
          ) : (
            <>
              {mode && (
                <Row
                  detail={'All chats and jobs for ' + bot.name}
                  right={
                    <fieldset className="model-mode" disabled={disabled}>
                      <Select
                        label={uiText('Bot approval mode')}
                        value={mode}
                        options={modes.map((id) => [id, id[0].toUpperCase() + id.slice(1)])}
                        change={(v) => {
                          if (v !== mode && target)
                            ask({
                              ...target,
                              action: 'approvals',
                              expected: mode,
                              mode: v as ApprovalMode,
                              reviewed: true,
                            })
                        }}
                      />
                    </fieldset>
                  }
                >
                  {uiText('Approval mode')}
                </Row>
              )}
              {access !== undefined && (
                <Row
                  detail={
                    access
                      ? uiText('Approval prompts are bypassed in this chat.')
                      : mode === 'off'
                        ? uiText('Approval prompts are off for this Bot.')
                        : uiText('Skip approval prompts for this chat only.')
                  }
                  right={
                    <Toggle
                      label={uiText('Full access for this chat')}
                      on={access}
                      disabled={disabled || (!access && mode === 'off')}
                      change={(on) => {
                        const q: ModelChange = {
                          ...(target ?? { profile, sid: '', generation: 0, revision: 0 }),
                          action: 'access',
                          expected: access,
                          on,
                          reviewed: on,
                        }
                        if (on) ask(q)
                        else void apply(q)
                      }}
                    />
                  }
                >
                  {uiText('Full access')}
                </Row>
              )}
              {target && (
                <ChatApprovals key={target.sid} profile={profile} sid={target.sid} disabled={disabled} />
              )}
            </>
          )}
          {locked && <p className="hint">{uiText(locked)}</p>}
        </Section>
      )}
      {error && (
        <p className="error" role="alert">
          {errorWords(error)}
        </p>
      )}
      <Section
        title={uiText('Session details')}
        action={
          <Button
            icon={Copy}
            label={uiText('Copy session details')}
            plain
            onClick={() => void copy(facts.map(([label, value]) => label + ' · ' + value).join('\n'))}
          />
        }
      >
        <Feedback {...stats} />
        {facts.map(([label, value]) => (
          <Row key={label} detail={value}>
            {uiText(label)}
          </Row>
        ))}
        <PullRequestFacts thread={thread} />
      </Section>
      <RunningCommands thread={thread} />
      {source !== 'unavailable' && (
        <Section
          title={uiText('Plan limits')}
          action={
            <Button
              icon={RefreshCw}
              label={uiText('Refresh session and limits')}
              plain
              onClick={() => {
                limits.reload()
                refresh()
              }}
            />
          }
        >
          <Feedback {...limits} />
          {!limits.loading && !limits.error && !stats.loading && !groups.length && (
            <Row>{uiText('No plan limits reported.')}</Row>
          )}
          {groups.map((group, i) => (
            <Fragment key={group.slug + i}>
              <ProviderDetails group={group} mode="single" now={now} />
              <AccountOffer groups={groups} index={i} profile={profile} />
            </Fragment>
          ))}
        </Section>
      )}
    </div>
  )
}
