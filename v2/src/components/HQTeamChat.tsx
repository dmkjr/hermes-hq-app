import { useEffect, useState } from 'react'
import { get, setDraft, useHQ } from '../store'
import { errorText } from '../shared/identity'
import { errorWords } from '../shared/errorWords'
import { uiText } from '../shared/localization'
import { maxSpecialists, type HQAssignment, type HQTeamRequest } from '../shared/hqTeam'
import { windowHidden } from '../windowVisibility'
import { Face } from './Face'
import { Dialog, Feedback, Row, Section, Select, Toggle, useResource } from './ui'
import './hqTeamChat.css'

const ask = async (request: HQTeamRequest) => {
  const { team } = await window.hq.call('hqHost', request)
  if (!team) throw Error('HQ couldn’t read this. Try again.')
  return team
}
const states: Record<HQAssignment['status'], string> = {
  review: 'Needs approval', working: 'Working…', done: 'Done', stopped: 'Stopped', failed: 'Failed', declined: 'Denied',
}
const handle = (id: string) => '@' + (id === 'team' ? 'bot:team' : id)

/** An editor for this chat only. Addressing a member just prepares the local composer. */
export function HQTeamChat({ sid, chatKey, close }: { sid: string; chatKey: string; close(): void }) {
  const [saving, save] = useState(false)
  const [error, fail] = useState('')
  const [stopping, stop] = useState('')
  const roster = useHQ(s => s.bots)
  const thread = useHQ(s => s.threads[chatKey])
  const writable = useHQ(s => s.status === 'online' && !s.host?.readOnly)
  const data = useResource(() => ask({ action: 'team', sessionKey: sid }), [sid, thread?.running, roster], true)
  const team = data.value
  const editable = team?.editable && writable && !thread?.readonly && !thread?.archived
  const members = team?.bots.filter(bot => bot.available && team.members.includes(bot.id)) ?? []
  const active = team?.tasks.some(t => t.status === 'review' || t.status === 'working')
  useEffect(() => {
    if (saving || (!active && !thread?.running)) return
    const timer = setInterval(() => { if (!windowHidden() && !data.loading) data.reload() }, 2000)
    return () => clearInterval(timer)
  }, [active, thread?.running, saving, data.loading, data.reload])

  async function send(request: HQTeamRequest) {
    if (saving) return
    save(true)
    fail('')
    try {
      data.reloadWith(await ask(request))
      stop('')
    } catch (e) {
      fail(errorText(e))
      data.reload()
    } finally {
      save(false)
    }
  }
  function draft(to: string, goal?: string) {
    const state = get()
    const current = state.threads[chatKey]
    if (!editable || state.key !== chatKey || current?.sid !== sid || current.readonly || current.archived) return
    if (goal && current.draft) return fail('Finish your draft before reassigning a task.')
    setDraft(to + ' ' + (goal || current.draft), chatKey)
    close()
    requestAnimationFrame(() => { if (get().key === chatKey) document.getElementById('composer')?.focus() })
  }

  return <Dialog label={uiText('Team chat')} className="hq-team" header onClose={close}>
    <div className="dialog-body">
      {error && <p className="error" role="alert">{errorWords(error)}</p>}
      {(!team || data.error) && <Feedback {...data} />}
      {team && <>
        <div className="hint">{uiText('Choose up to four specialists for this chat. Start a message with @team or a Bot’s handle. You review each task and any earlier reports before sharing.')}</div>
        <Section title={uiText('Team members')}>
          {team.bots.map(bot => {
            const face = roster.find(one => one.id === bot.id)
            const member = team.members.includes(bot.id)
            const lead = team.lead === bot.id
            const label = bot.name + ' · ' + handle(bot.id)
            return <Row key={bot.id} leading={face && <Face bot={face} size={28} still />}
              detail={bot.available ? bot.model : uiText('Unavailable')}
              right={lead ? <small>{uiText('Lead Bot')}</small> : <Toggle label={label} on={member}
                disabled={saving || !editable || (!member && (!bot.available || team.members.length >= maxSpecialists))}
                change={on => void send({ action: 'teamMembers', sessionKey: sid, revision: team.revision,
                  members: on ? [...team.members, bot.id] : team.members.filter(id => id !== bot.id) })} />}>
              {label}
            </Row>
          })}
        </Section>
        <p className="hint">{uiText(team.bots.length === 1 ? 'Create another Bot to start a team.'
          : 'Changing members stops current assignments and starts a new shared history. Past reports stay here.')}</p>
        {editable && members.length > 0 && <div className="hq-team-actions">
          <button type="button" className="primary" disabled={saving} onClick={() => draft('@team')}>{uiText('Ask the team')}</button>
          {members.map(bot => <button key={bot.id} type="button" className="secondary" disabled={saving}
            onClick={() => draft(handle(bot.id))}>{handle(bot.id)}</button>)}
        </div>}
        {team.tasks.length > 0 && <Section title={uiText('Recent assignments')}>
          {team.tasks.map(task => {
            const live = task.status === 'review' || task.status === 'working'
            return <div className="hq-assignment" key={task.id}>
              <strong>{task.name} · {handle(task.bot)}</strong>{' · '}<span role="status">{uiText(states[task.status])}</span>
              <div>{task.goal}</div>
              {task.result && <div className="hq-team-report">{task.status === 'done' ? task.result : uiText(task.result)}</div>}
              {live ? <div className="hq-team-actions">
                {stopping === task.id ? <>
                  <button className="secondary" onClick={() => stop('')}>{uiText('Cancel')}</button>
                  <button className="secondary danger" disabled={saving} onClick={() => void send({ action: 'teamStop', sessionKey: sid, id: task.id })}>{uiText('Stop assignment')}</button>
                </> : <button className="secondary" disabled={saving} onClick={() => stop(task.id)}>{uiText('Stop')}</button>}
              </div> : editable && members.length > 0 && <div className="hq-team-actions">
                <Select label={uiText('Retry or reassign')} value="" disabled={saving}
                  options={[['', uiText('Retry or reassign')], ...members.map(bot => [bot.id, bot.name + ' · ' + handle(bot.id)] as [string, string])]}
                  change={id => { if (id) draft(handle(id), task.goal) }} />
              </div>}
            </div>
          })}
        </Section>}
      </>}
    </div>
  </Dialog>
}
