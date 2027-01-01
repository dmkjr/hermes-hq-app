import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, RefreshCw, Trash2 } from 'lucide-react'
import { computerText } from '../computerText'
import { scheduleWords } from '../shared/hqSetup'
import { messagePlatforms, workflowStatus, workflowTriggers, type WorkflowChange, type WorkflowDetail,
  type WorkflowDraft, type WorkflowList, type WorkflowRequest, type WorkflowStep, type WorkflowSummary,
  type WorkflowTrigger } from '../shared/hqWorkflows'
import { errorText } from '../shared/identity'
import { errorWords } from '../shared/errorWords'
import { uiText } from '../shared/localization'
import { selectBot, useHQ } from '../store'
import { startVisibleInterval } from '../useVisibleInterval'
import { Button, Dialog, Feedback, Row, Section, Select, Toggle, useResource } from './ui'
import './hqWorkflows.css'

const ask = async (request: WorkflowRequest) => {
  const answer = (await window.hq.call('hqHost', request)).workflows
  if (!answer) throw Error('HQ couldn’t read this. Try again.')
  return answer
}
const step = (botId: string): WorkflowStep => ({ botId, prompt: '', contains: '', approval: false })
const empty = (owner: string): WorkflowDraft => ({
  name: '', trigger: 'manual', cron: '0 9 * * 1-5', channel: '', sender: '', steps: [step(owner)], delivery: 'chat',
})
const isMessage = (value: WorkflowTrigger) => messagePlatforms.some(platform => platform === value)
const number = (index: number) => uiText('Step %@').replace('%@', String(index + 1))
const botName = (bots: WorkflowList['bots'], id: string) => bots.find(bot => bot.id === id)?.name || id
const triggers: [string, string][] = Object.entries(workflowTriggers).map(([id, label]) => [id, label])
const states = { ...workflowStatus, approved: 'Approved' }
const date = (at: number) => new Date(at).toLocaleString()
type Target = { agentId: string; id: string; runId?: string }
type Editor = { owner: string; draft: WorkflowDraft; revision?: number; id?: string; savedToken?: boolean }

export function HQWorkflows({ profile }: { profile: string }) {
  const [open, show] = useState(false)
  return <>
    <button className="secondary" onClick={() => show(true)}>{uiText('Workflows')}</button>
    {open && <Workflows profile={profile} close={() => show(false)} />}
  </>
}

function Workflows({ profile, close }: { profile: string; close: () => void }) {
  const readOnly = useHQ(s => !!s.host?.readOnly)
  const [target, select] = useState<Target>()
  const [editor, edit] = useState<Editor>()
  const [secret, token] = useState('')
  const [confirmation, confirm] = useState<{ message: string; action: string; go: () => void }>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const list = useResource(async () => (await ask({ action: 'workflows', operation: 'list' })).list!, [], true)
  const detail = useResource(async () => target && (await ask({ action: 'workflows', operation: 'get', params: target })).detail,
    [target], true)
  const bots = list.value?.bots ?? []
  const current = target && detail.value?.item.id === target.id && (!target.runId || target.runId === detail.value.run?.id)
    ? detail.value : undefined
  // Do not swap a decision under the pointer when a second event reaches the same workflow.
  useEffect(() => {
    if (target && !target.runId && current?.run) select({ ...target, runId: current.run.id })
  }, [target, current?.run?.id])
  const refresh = target ? detail.reload : list.reload
  useEffect(() => {
    if (editor || confirmation || busy) return
    return startVisibleInterval(refresh, 5000, { runOnVisible: false })
  }, [refresh, editor, confirmation, busy])
  function leaveEditor() { edit(undefined); token(''); fail('') }
  function back() {
    if (busy) return
    if (editor) confirm({ message: 'Discard workflow changes?', action: 'Discard changes', go: leaveEditor })
    else if (target) { select(undefined); list.reload(); fail('') }
    else close()
  }
  async function change(params: WorkflowChange) {
    if (busy || readOnly) return
    wait(true)
    fail('')
    try {
      const { changed } = await ask({ action: 'workflows', operation: 'change', params })
      if (!changed) throw Error('HQ couldn’t read this. Try again.')
      leaveEditor()
      list.reload()
      select(params.op === 'remove' ? undefined : { agentId: params.agentId, ...changed })
    } catch (e) { fail(errorText(e)) }
    finally { wait(false) }
  }
  function act(op: Exclude<WorkflowChange['op'], 'save'>, label: string, warning?: string) {
    if (!current) return null
    const { item: { agentId, revision, id, locked }, run } = current
    const go = () => {
      if (op === 'approve' || op === 'decline' || op === 'retry' || op === 'stop') {
        if (run) void change({ op, id, agentId, revision, runId: run.id, version: run.version })
      } else void change({ op, id, agentId, revision })
    }
    return <button className={op === 'remove' ? 'secondary danger' : 'secondary'} disabled={locked || readOnly || busy}
      onClick={() => warning ? confirm({ message: warning, action: label, go }) : go()}>{uiText(label)}</button>
  }
  const save = () => editor && void change({
    op: 'save', agentId: editor.owner, id: editor.id, revision: editor.revision, definition: editor.draft,
    ...(editor.draft.trigger === 'webhook' && secret ? { secret } : {}),
  })
  const heading = editor ? editor.id ? 'Edit workflow' : 'New workflow' : target ? 'Workflow' : 'Workflows'
  const resource = target ? detail : list
  return <Dialog label={uiText(heading)} header onClose={back} className="hq-workflows" footer={<>
    <button className="secondary" disabled={busy} onClick={back}>{uiText(editor ? 'Cancel' : target ? 'Back' : 'Done')}</button>
    {editor ? <button className="primary" disabled={busy || readOnly || !editor.draft.name.trim() ||
      editor.draft.steps.some(s => !s.prompt.trim())} onClick={save}>{uiText('Save')}</button>
      : !target && <button className="primary" disabled={readOnly || !bots.length || busy}
          onClick={() => edit({ owner: profile, draft: empty(profile) })}>{uiText('New workflow')}</button>}
  </>}>
    <div className="dialog-body" key={editor ? 'editor' : target?.id ?? 'list'}>
      {editor ? <Form editor={editor} bots={bots} update={edit} secret={secret} token={token} busy={busy} /> : <>
        <div className="wf-actions">
          <strong>{target ? current?.item.name : uiText('All Bots')}</strong>
          <Button icon={RefreshCw} plain label={uiText('Refresh')} disabled={busy || resource.loading} onClick={refresh} />
        </div>
        <Feedback loading={resource.loading && !(target ? current : list.value)} error={resource.error} reload={refresh} />
        {!target && list.value && (list.value.items.length
          ? <Section>{list.value.items.map(item => <Row key={item.id}
              action={() => { fail(''); select({ id: item.id, agentId: item.agentId }) }}
              detail={botName(bots, item.agentId) + ' · ' + status(item)}>{item.name}</Row>)}</Section>
          : <p>{uiText('Choose New workflow to connect steps across Bots.')}</p>)}
        {!target && !readOnly && bots.length > 0 && <Section title={uiText('Start from a template')}>
          <Row action={() => edit({ owner: profile, draft: {
            ...empty(profile), name: uiText('Slack reply with Notion'), trigger: 'slack', delivery: 'reply',
            steps: [
              { ...step(profile), approval: true, notion: true, prompt: uiText('Look up the request in Notion. Summarize relevant facts with page links. Flag gaps.') },
              { ...step(profile), prompt: uiText('Draft a concise reply using only those facts. Include the relevant links.') },
            ],
          } })} detail={uiText('Review the request, then approve the reply in the original thread.')}>{uiText('Slack reply with Notion')}</Row>
          <Row action={() => edit({ owner: profile, draft: {
            ...empty(profile), name: uiText('Weekday briefing'), trigger: 'schedule',
            steps: [{ ...step(profile), prompt: uiText('Summarize my open tasks, upcoming deadlines and decisions needed today.') }],
          } })} detail={uiText('Monday to Friday at 9 AM on this computer.')}>{uiText('Weekday briefing')}</Row>
        </Section>}
        {current && <Detail data={current} bots={bots} act={act}
          select={runId => { fail(''); select({ id: current.item.id, agentId: current.item.agentId, runId }) }}
          chat={(bot, sid) => { close(); void selectBot(bot, sid) }}
          edit={() => edit({ owner: current.item.agentId, id: current.item.id, revision: current.item.revision,
            draft: current.definition, savedToken: !!current.webhook })} busy={busy || readOnly} />}
      </>}
      {error && <p className="error" role="alert">{errorWords(error)}</p>}
    </div>
    {confirmation && <Dialog header label={uiText(confirmation.action)} onClose={() => confirm(undefined)} footer={<>
      <button data-focus className="secondary" onClick={() => confirm(undefined)}>{uiText('Cancel')}</button>
      <button className="secondary" onClick={() => { confirm(undefined); confirmation.go() }}>{uiText(confirmation.action)}</button>
    </>}><div className="dialog-body">{uiText(confirmation.message)}</div></Dialog>}
  </Dialog>
}

function status(item: WorkflowSummary) {
  return [uiText(item.enabled ? 'Active' : 'Paused'),
    item.waiting ? uiText('Needs approval') : item.status && uiText(workflowStatus[item.status]),
    item.next && date(item.next)].filter(Boolean).join(' · ')
}

function Detail({ data, bots, act, select, edit, busy, chat }: {
  data: WorkflowDetail; bots: WorkflowList['bots']; act: (op: Exclude<WorkflowChange['op'], 'save'>, label: string, warning?: string) => React.ReactNode
  select: (id: string) => void; edit: () => void; busy: boolean; chat: (bot: string, sid: string) => void
}) {
  const { item, definition, run, runs } = data
  const send = !!run && run.step === run.definition.steps.length
  const working = run && run.definition.steps[run.step]
  return <>
    <p>{botName(bots, item.agentId)} · {status(item)}{item.locked && ' · ' + uiText('Read only')}</p>
    <p>{[uiText(workflowTriggers[definition.trigger]), definition.cron, definition.channel, definition.sender,
      uiText(definition.delivery === 'reply' ? 'Reply after approval' : 'New chat with the owner')].filter(Boolean).join(' · ')}</p>
    {data.webhook && <p className="wf-text">{data.webhook}
      {item.enabled && !data.listening && <small>{uiText('Webhook unavailable. Check the port on this computer.')}</small>}</p>}
    <div className="wf-actions">
      {(definition.trigger === 'manual' || definition.trigger === 'schedule') && act('run', 'Run now', 'Start a new run with these Bots?')}
      {item.enabled ? act('pause', 'Pause') : act('resume', 'Resume')}
      {!item.busy && <button className="secondary" disabled={busy || item.locked} onClick={edit}>{uiText('Edit')}</button>}
      {!item.busy && act('remove', 'Delete', 'Delete this workflow and its run history? Delivered chats will stay.')}
    </div>
    <Section title={uiText('Steps')}>{definition.steps.map((s, i) => <Row key={i}
      detail={<span className="wf-text">{s.prompt}{s.contains && '\n' + uiText('Only if input contains') + ' · ' + s.contains}
        {s.notion && '\n' + uiText('Read Notion after approval')}{s.approval && '\n' + uiText('Ask before this step')}</span>}>{number(i)} · {botName(bots, s.botId)}</Row>)}</Section>
    {run && <>
      <Section title={uiText('Run history')}>
        <Row><Select label={uiText('Run history')} value={run.id} change={select}
          options={runs.map(r => [r.id, date(r.started) + ' · ' + uiText(workflowStatus[r.status])])} /></Row>
        {run.route && <Row detail={[run.route.platform, run.route.accountId, run.route.channel, run.route.thread, run.route.sender].filter(Boolean).join(' · ')}>
          {uiText('Original conversation')}</Row>}
        {run.input && <Row detail={<span className="wf-text" dir="auto">{run.input}</span>}>{uiText('Untrusted input')}</Row>}
        {run.history.map((h, i) => <Row key={i} detail={<span className="wf-text" dir="auto">{h.state === 'failed' ? errorWords(h.text) : h.text}</span>}>
          {h.step === run.definition.steps.length ? uiText('Delivery') : number(h.step) + ' · ' + botName(bots, run.definition.steps[h.step].botId)}
          {' · '}{uiText(states[h.state])}</Row>)}
        {run.status === 'approval' && working?.notion && <Row>{uiText('Read Notion after approval')}</Row>}
        {run.status === 'approval' && <Row detail={working?.prompt}>{send ? uiText('Send the last result to the original conversation?')
          : number(run.step) + ' · ' + botName(bots, working!.botId) + ' · ' + uiText('Needs approval')}</Row>}
      </Section>
      <div className="wf-actions">
        {run.status === 'approval' && <>{act('decline', 'Decline')}{act('approve', send ? 'Approve and send' : 'Approve once')}</>}
        {data.retryable && act('retry', 'Retry failed step', 'Check for partial work first. Retrying can repeat actions in this step.')}
        {['queued', 'running'].includes(run.status) && act('stop', 'Stop')}
        {run.workingChat && working && <button className="secondary" onClick={() => chat(working.botId, run.workingChat!)}>
          {uiText(run.waitingFor ? 'Review in chat' : 'Open chat')}</button>}
        {run.resultChat && <button className="secondary" onClick={() => chat(item.agentId, run.resultChat!)}>{uiText('Open result')}</button>}
      </div>
    </>}
  </>
}

function Form({ editor, bots, update, secret, token, busy }: {
  editor: Editor; bots: WorkflowList['bots']; update: (value: Editor) => void; secret: string; token: (s: string) => void; busy: boolean
}) {
  const { draft, owner } = editor
  const { steps, trigger } = draft
  const set = (fields: Partial<WorkflowDraft>) => update({ ...editor, draft: { ...draft, ...fields } })
  const change = (i: number, fields: Partial<WorkflowStep>) => set({ steps: steps.map((old, n) => n === i ? { ...old, ...fields } : old) })
  const move = (from: number, to: number) => {
    const next = steps.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    set({ steps: next })
  }
  const picker = (label: string, selected: string, choose: (s: string) => void, fixed = false) =>
    <Row right={<Select label={uiText(label)} value={selected} change={choose} disabled={busy || fixed}
      blocked={id => bots.find(b => b.id === id)?.locked ? uiText('Read only') : undefined}
      options={bots.map(b => [b.id, b.name])} />}>{uiText(label)}</Row>
  const field = (label: string, text: string, change: (s: string) => void, type = 'text') =>
    <label className="field-label">{uiText(label)}<input className="field" type={type} autoComplete="off"
      value={text} onChange={e => change(e.target.value)} disabled={busy} /></label>
  return <>
    {field('Workflow name', draft.name, name => set({ name }))}
    <Section>
      {picker('Owner Bot', owner, id => update({ ...editor, owner: id }), !!editor.id)}
      <Row right={<Select label={uiText('Trigger')} value={trigger} disabled={busy}
        options={triggers.map(([id, name]) => [id, uiText(name)])}
        change={id => set({ trigger: id as WorkflowTrigger, delivery: 'chat', steps: steps.map(s => ({ ...s, notion: undefined })) })} />}>{uiText('Trigger')}</Row>
    </Section>
    {trigger === 'schedule' && <>
      {field('Cron schedule in computer time', draft.cron, cron => set({ cron }))}
      <p>{computerText(scheduleWords)}</p>
    </>}
    {isMessage(trigger) && <>
      {field('Channel ID (optional)', draft.channel, channel => set({ channel }))}
      {field('Sender ID (optional)', draft.sender, sender => set({ sender }))}
      <Row right={<Toggle label={uiText('Reply after approval')} on={draft.delivery === 'reply'} disabled={busy}
        change={yes => set({ delivery: yes ? 'reply' : 'chat' })} />}>{uiText('Reply after approval')}</Row>
    </>}
    {trigger === 'webhook' && <>
      {field(editor.savedToken ? 'Replace webhook token (optional)' : 'Webhook token', secret, token, 'password')}
      <p>{uiText('Use a random webhook token of 32 to 128 letters and digits.')}</p>
      <p>{uiText('POST JSON with eventId and text on this computer. Use Bearer authentication.')}</p>
    </>}
    {(trigger === 'webhook' || isMessage(trigger)) && <p>{uiText('Message and webhook steps use local or API models. Only reviewed message steps can read Notion.')}</p>}
    <p>{uiText('Each Bot receives the last result or the original input. Unmatched steps are skipped.')}</p>
    {steps.map((s, i) => <Section key={i} title={number(i)} action={<div className="wf-actions">
      <Button plain label={uiText('Move up')} disabled={!i || busy} icon={ArrowUp} onClick={() => move(i, i - 1)} />
      <Button plain label={uiText('Move down')} disabled={i + 1 === steps.length || busy} icon={ArrowDown} onClick={() => move(i, i + 1)} />
      <Button plain label={uiText('Remove step')} disabled={steps.length === 1 || busy} icon={Trash2}
        onClick={() => set({ steps: steps.filter((_, n) => n !== i) })} />
    </div>}>
      {picker('Bot', s.botId, botId => change(i, { botId }))}
      <div className="wf-fields">
        <label className="field-label">{uiText('Instructions')}<textarea className="field" value={s.prompt} maxLength={4000}
          disabled={busy} onChange={e => change(i, { prompt: e.target.value })} /></label>
        {field('Only if input contains', s.contains, contains => change(i, { contains }))}
      </div>
      {isMessage(trigger) && <Row right={<Toggle label={uiText('Read Notion after approval')} disabled={busy} on={!!s.notion}
        change={notion => change(i, { notion, approval: notion || s.approval })} />}>{uiText('Read Notion after approval')}</Row>}
      <Row right={<Toggle label={uiText('Ask before this step')} disabled={busy || s.notion} on={s.approval}
        change={approval => change(i, { approval })} />}>{uiText('Ask before this step')}</Row>
    </Section>)}
    <button className="secondary" disabled={busy || steps.length >= 12} onClick={() => set({ steps: [...steps, step(owner)] })}>{uiText('Add step')}</button>
    <p>{uiText(draft.delivery === 'chat' ? 'New chat with the owner' : 'Reply after approval')} · {botName(bots, owner)}</p>
  </>
}
