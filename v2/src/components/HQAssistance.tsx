import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { AssistanceChange } from '../shared/hqAssistance'
import { errorWords } from '../shared/errorWords'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import type { Bot } from '../shared/types'
import { useHQ } from '../store'
import { Button, Dialog, Feedback, Row, Section, Select, Toggle, useResource } from './ui'

const hours: [string, string][] = Array.from({ length: 24 }, (_, h) => [String(h), String(h).padStart(2, '0') + ':00'])
const limits = Array.from({ length: 10 }, (_, n) => String(n + 1))
const label = (key: string, value: string) => uiText(key).replace('%@', () => value)

/** Bot Info → Brain. Every edit changes just one setting for the selected HQ Bot. */
export function HQAssistanceDialog({ bot }: { bot: Bot }) {
  const profile = bot.id
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const data = useResource(async () => {
    const { assistance } = await window.hq.call('hqHost', { action: 'assistance', profile })
    if (assistance?.agentId !== profile) throw Error('HQ couldn’t read this. Try again.')
    return assistance
  }, [profile], true)
  const info = data.value
  const [busy, wait] = useState(false)
  const [failure, fail] = useState('')
  const [notice, say] = useState('')
  const locked = busy || data.loading || readOnly || !!data.error
  async function change(edit: AssistanceChange) {
    if (!info || locked) return
    wait(true)
    fail('')
    say('')
    try {
      const { assistance } = await window.hq.call('hqHost', { action: 'changeAssistance', profile, revision: info.revision, ...edit })
      if (assistance?.agentId !== profile) throw Error('HQ couldn’t read this. Try again.')
      data.reloadWith(assistance)
      if (edit.field === 'save') say(uiText('Saved in Skills for this Bot.'))
    } catch (error) {
      fail(errorWords(errorText(error)))
      data.reload()
    } finally {
      wait(false)
    }
  }
  const toggle = (title: string, detail: string, on: boolean, edit: (on: boolean) => AssistanceChange) => (
    <Row detail={uiText(detail)} right={<Toggle label={uiText(title)} on={on} disabled={locked} change={(on) => void change(edit(on))} />}>
      {uiText(title)}
    </Row>
  )
  const picker = (title: string, field: 'daily' | 'quietStart' | 'quietEnd') => (
    <Row right={<Select label={uiText(title)} value={String(info![field])} disabled={locked} options={field === 'daily' ? limits : hours}
      change={(s) => void change({ field, value: Number(s) })} />}>{uiText(title)}</Row>
  )
  return (
    <Dialog header label={uiText('Check-ins & learning')}>
      <div className="dialog-body">
        <Section title={bot.name} action={<Button icon={RefreshCw} plain label={uiText('Refresh')} busy={data.loading}
          disabled={busy} onClick={() => { fail(''); data.reload() }} />}>
          {info && toggle('Check in with me', 'Try “I’ll send the report tomorrow at 10 am” or “Watch report.txt for changes”. Turning this off cancels pending check-ins.',
            info.checkIns, (value) => ({ field: 'checkIns', value }))}
          {info?.checkIns && <>
            {picker('Maximum per 24 hours', 'daily')}
            {picker('Quiet hours start', 'quietStart')}
            {picker('Quiet hours end', 'quietEnd')}
          </>}
        </Section>
        {(!info || data.error) && <Feedback {...data} />}
        {readOnly && <p className="hint">{uiText('Read only')}</p>}
        {info?.checkIns && <>
          <p className="hint">{uiText('Uses the computer’s clock while HQ is open and awake. Matching hours turn off quiet time. Watches small text files in the Bot’s folder for up to a week.')}</p>
          {info.pending.length > 0 && <Section title={uiText('Pending check-ins')}>
            {info.pending.map((item) => {
              const date = new Date(item.due).toLocaleString()
              return <Row key={item.id} detail={item.watching ? label('Watch until %@', date) : date}
                right={<button className="link" disabled={locked} aria-label={label('Cancel check-in for %@', item.title)}
                  onClick={() => void change({ field: 'cancel', value: item.id })}>{uiText('Cancel')}</button>}>{item.title}</Row>
            })}
          </Section>}
        </>}
        {info && <Section title={uiText('Skill learning')}>
          {toggle('Suggest skills', 'After two successful examples, review steps based on the tools this Bot used. Turning this off clears unsaved suggestions.',
            info.learning !== 'off', (on) => ({ field: 'learning', value: on ? 'review' : 'off' }))}
          {info.learning !== 'off' && toggle('Save new skills automatically', 'Adds future suggestions to Skills for this Bot only. Skills never grant more access.',
            info.learning === 'auto', (on) => ({ field: 'learning', value: on ? 'auto' : 'review' }))}
        </Section>}
        <p className="hint">{uiText('HQ checks new conversations locally without extra model calls. Saved skills can add to future prompts.')}</p>
        {info?.suggestions.map((idea) => (
          <Section key={idea.id} title={uiText('Suggested skill')}>
            <Row detail={idea.description}>{idea.name}</Row>
            {idea.instructions.split('\n').map((line) => <Row key={line}>{line}</Row>)}
            <Row action={locked ? undefined : () => void change({ field: 'save', value: idea.id })}>{uiText('Save skill')}</Row>
            <Row action={locked ? undefined : () => void change({ field: 'dismiss', value: idea.id })}>{uiText('Dismiss suggestion')}</Row>
          </Section>
        ))}
      </div>
      {(failure || notice) && <div className="dialog-footer">
        {failure ? <span className="error" role="alert">{failure}</span> : <span role="status">{notice}</span>}
      </div>}
    </Dialog>
  )
}
