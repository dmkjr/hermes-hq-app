import { computerText, computerWords } from '../computerText'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, Cloud, Copy, Monitor, RefreshCw, Server } from 'lucide-react'
import {
  cloudLabels,
  cloudAsleep,
  cloudStopped,
  cloudPending,
  cloudOnline,
  cloudFailed,
  cloudReady,
  type CloudAction,
  cloudFieldLabel,
  cloudHost,
  type CloudAgent,
  type CloudCommand,
  type CloudForm,
  type CloudView,
  type CloudValues,
  agentAt,
} from '../shared/cloud'
import { errorText } from '../shared/identity'
import { toast, useHQ } from '../store'
import { Button, Dialog, Row, Section, Spinner } from './ui'
import { Field } from './GatewaySignIn'
import { CloudBuild } from './CloudBuild'
import { CloudSizes } from './CloudSizes'
import { screenIncluded } from '../shared/cloudPrices'
import { closestRegion, regionName } from '../shared/cloudRegions'
import { fillWords } from '../shared/hermesUpdate'
import { BotCopy } from './BotCopy'

function choices(form: CloudForm, agent?: CloudAgent) {
  return form.fields.map((field) => {
    if (form.action === 'grow_disk' && agent) {
      const offered = agent.diskChoices.length ? agent.diskChoices.map(String) : field.choices
      if (offered)
        return {
          ...field,
          choices: offered.filter((value) => {
            const size = Number(value)
            return (
              Number.isSafeInteger(size) &&
              size > (agent.disk ?? 0) &&
              size >= (field.min ?? 0) &&
              size <= (field.max ?? 1e9) &&
              (!field.choices || field.choices.includes(value))
            )
          }),
        }
    }
    if (field.type === 'boolean') return { ...field, choices: ['true', 'false'] }
    return field
  })
}
function offer(form: CloudForm, agent?: CloudAgent) {
  if (!agent) return form.action === 'create'
  if (cloudPending(agent.status) || form.action === 'create') return false
  if (form.action === 'grow_disk') {
    return choices(form, agent).every((f) =>
      f.choices ? f.choices.length > 0 : f.max == null || f.max > (agent.disk ?? 0),
    )
  }
  if (form.action === 'start') return !cloudOnline(agent.status)
  if (['stop', 'restart'].includes(form.action)) return !cloudStopped(agent)
  return true
}
function cloudStatus(a: CloudAgent) {
  return [a.status, a.health, a.size, a.region && uiText(regionName(a.region))].filter(Boolean).join(' · ')
}
/** Opens on the hosted agent behind this address, at one of its actions when named. */
export type CloudTarget = {
  address: string
  action?: CloudAction | 'login'
  /** Back from the agent shows the account's list. */ list?: boolean
}
type Props = { cancel: () => void; close: () => void; inline?: boolean; at?: CloudTarget }
function CloudFrame({ inline, ...props }: React.ComponentProps<typeof Dialog> & { inline?: boolean }) {
  if (!inline) return <Dialog {...props} />
  return (
    <section className="cloud-dialog cloud-inline" aria-label={props.label}>
      <h3>{props.label}</h3>
      {props.children}
      <div className="dialog-footer">{props.footer}</div>
    </section>
  )
}
export async function desktopSignOut(address: string) {
  await window.hq.call('cloud', { kind: 'desktopSignOut', address })
  toast(uiText('Signed out of Hermes Desktop.'))
}
export function CloudGateways({ cancel, close, inline, at }: Props) {
  const locked = useHQ((s) => s.host?.readOnly)
  const [state, setView] = useState<CloudView>()
  const [form, edit] = useState<CloudForm>()
  const [values, change] = useState<CloudValues>({})
  const [error, fail] = useState('')
  // The first render is already checking the account. Don't offer sign-in before the read starts.
  const [pending, wait] = useState<CloudCommand['kind'] | undefined>('list')
  const [spelling, type] = useState(''),
    [paid, approve] = useState(false)
  const [poll, follow] = useState(0)
  // A new agent is followed to its sign-in until someone leaves its progress.
  const [left, leave] = useState(!!at)
  const target = useRef(at)
  const [missing, miss] = useState(false)
  const [looks, look] = useState(0)
  const watched = useRef(Date.now())
  const signedInTo = useRef<string | undefined>(undefined)
  const [copying, copyBots] = useState(false)
  const request = useRef<symbol | undefined>(undefined)
  const silent = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  const warning = useRef<HTMLParagraphElement>(null)
  const id = useId()
  const account = state?.account
  const agent = state?.agents.find((a) => a.id === state.selected)
  const review = state?.review
  const building = left || review || form ? undefined : state?.building
  const built = building?.id ? state?.agents.find((a) => a.id === building.id) : undefined
  const needsName = review?.action === 'destroy'
  const ready = !!agent?.address && !cloudAsleep(agent.status) && !cloudPending(agent.status)
  function reset() {
    edit(undefined)
    change({})
    approve(false)
    type('')
    fail('')
    follow(0)
  }
  // A status check nobody asked for gives way to the next click.
  function interrupt() {
    if (!request.current || !silent.current) return
    request.current = undefined
    void window.hq.call('gatewayCancel', undefined).catch(toast)
  }
  async function run(command: CloudCommand, background = false) {
    if (!background) interrupt()
    if (request.current) return
    const token = (request.current = Symbol())
    silent.current = background
    if (!background) wait(command.kind)
    fail('')
    try {
      const next = await window.hq.call('cloud', command)
      if (request.current !== token) return
      if (command.kind === 'connect') {
        close()
        return
      }
      if (command.kind === 'confirm') {
        follow(Date.now() + 120000)
        if (review?.action === 'create') {
          leave(false)
          watched.current = Date.now()
          signedInTo.current = undefined
        }
      }
      if (!background) {
        change({})
        edit(undefined)
        approve(false)
        type('')
      }
      setView(next)
      // Nous never listed it, so nobody can say whether it was made.
      if (
        background &&
        building &&
        !built &&
        !next.building &&
        !next.agents.some((a) => a.name.toLowerCase() === building.name.toLowerCase())
      )
        fail(uiText('Nous Portal didn’t say which agent it made. Check Nous Portal, then try again.'))
    } catch (e) {
      if (request.current !== token) return
      // A new agent takes minutes. One missed answer is not the end of the wait.
      if (background && building && /reach|confirm|too long|timeout|aborted/i.test(errorText(e)))
        return look((n) => n + 1)
      if (command.kind === 'review')
        change((old) => ({ ...old, ...(old.value !== undefined ? { value: '' } : {}) }))
      if (command.kind === 'confirm') setView((old) => (old ? { ...old, review: undefined } : old))
      fail(errorText(e))
      follow(0)
    } finally {
      if (request.current === token) {
        request.current = undefined
        wait(undefined)
      }
    }
  }
  useEffect(() => {
    void run({ kind: 'list' })
    return () => {
      if (request.current) {
        request.current = undefined
        void window.hq.call('gatewayCancel', undefined).catch(() => {})
      }
    }
  }, [])
  // Opened for one gateway: go to its agent as soon as the account's list is here, then to the asked action.
  useLayoutEffect(() => {
    const goal = target.current
    if (!goal || pending || error) return
    if (!account) {
      if (goal.action !== 'login') return
      target.current = { address: goal.address }
      return void run({ kind: 'login' })
    }
    const mine = agentAt(state.agents, goal.address)
    if (mine && agent?.id !== mine.id) return void run({ kind: 'detail', account, agent: mine.id })
    target.current = undefined
    if (!mine) return miss(true)
    const wanted = state.forms.find((item) => item.action === goal.action && offer(item, mine))
    if (wanted && !locked) open(wanted)
  }, [state, pending, error])
  function otherAccount() {
    target.current = at && { address: at.address }
    miss(false)
    void run({ kind: 'login' })
  }
  useEffect(() => {
    if (error) warning.current?.scrollIntoView({ block: 'nearest' })
    else body.current?.scrollTo(0, 0)
  }, [error, form, review, agent?.id])
  useEffect(() => {
    if (building || !account || !poll || Date.now() > poll || form || review || pending || error) return
    if (agent && !cloudPending(agent.status) && agent.address) return
    const timer = setTimeout(
      () => void run(agent ? { kind: 'detail', account, agent: agent.id } : { kind: 'list' }, true),
      5500,
    )
    return () => clearTimeout(timer)
  }, [state, pending, poll, form, error])
  // Nous took 17 minutes for one new agent, so this waits up to half an hour, then signs in by itself.
  useEffect(() => {
    if (!building || !account || pending || error) return
    if (built && cloudReady(built)) {
      if (signedInTo.current === built.id) return
      signedInTo.current = built.id
      void run({ kind: 'connect', account, agent: built.id, building: true })
      return
    }
    if (built && cloudFailed(built.status))
      return fail(fillWords(uiText('%@ didn’t start on Nous’s side. Check it on Nous Portal.'), built.name))
    if (Date.now() - watched.current > 30 * 60_000)
      return fail(
        uiText('It’s taking longer than usual. Check the agent on Nous Portal, or try again in a minute.'),
      )
    const timer = setTimeout(() => void run({ kind: 'list' }, true), 5000)
    return () => clearTimeout(timer)
  }, [state, pending, error, left, form, looks])
  function retryBuild() {
    signedInTo.current = undefined
    watched.current = Date.now()
    fail('')
    void run({ kind: 'list' })
  }
  function leaveBuild() {
    interrupt()
    leave(true)
    fail('')
    if (built && account) void run({ kind: 'detail', account, agent: built.id })
  }
  function back() {
    // There is no previous Cloud view during the initial read. Unmount cancels it.
    if (!state && pending === 'list') return cancel()
    if (copying) return copyBots(false)
    interrupt()
    if (request.current) {
      const changing = pending === 'confirm'
      const signingIn = !!building && pending === 'connect'
      request.current = undefined
      void window.hq.call('gatewayCancel', undefined).catch(toast)
      wait(undefined)
      reset()
      setView((s) => (s ? { ...s, review: undefined } : s))
      if (signingIn) fail(uiText('Sign-in cancelled.'))
      if (changing)
        fail('Stopped waiting. The change may continue on Nous Portal. Refresh before trying again.')
      return
    }
    reset()
    if (review && account) {
      void window.hq.call('cloud', { kind: 'discard', account }).catch(() => {})
      return setView((s) => (s ? { ...s, review: undefined } : s))
    }
    if (form) return
    if (building) return cancel()
    if (agent && (at?.list || !agentAt([agent], at?.address)))
      return setView((s) => (s ? { ...s, selected: undefined, message: undefined } : s))
    cancel()
  }
  function open(next: CloudForm) {
    reset()
    const initial: CloudValues = {}
    for (const f of next.fields) {
      const near = f.name === 'region' && f.choices ? closestRegion(f.choices) : undefined
      if (near ?? f.initial) initial[f.name] = (near ?? f.initial)!
    }
    if (next.action === 'set_feature' && agent?.team !== undefined) initial.enabled = String(!agent.team)
    change(initial)
    edit(next)
  }
  function submit() {
    if (!account || !form || locked) return
    void run({ kind: 'review', account, draft: { action: form.action, agent: agent?.id, values } })
  }
  const refresh = () =>
    void run(agent && account ? { kind: 'detail', account, agent: agent.id, refresh: true } : { kind: 'list', refresh: true })
  const portal = (page: 'agents' | 'billing') =>
    void window.hq.call('external', { url: 'https://portal.nousresearch.com/' + page }).catch(toast)
  const forms = state?.forms.filter((item) => offer(item, agent)) ?? []
  const heading = copying
    ? uiText('Copy bots here')
    : review
      ? 'Review change'
      : form
        ? cloudLabels[form.action]
        : building
          ? fillWords(uiText('Building %@'), building.name)
          : (agent?.name ?? 'Hermes Cloud')
  return (
    <CloudFrame
      inline={inline}
      className="gateways-dialog cloud-dialog"
      header
      label={heading}
      onClose={back}
      footer={
        <>
          <button className="secondary" onClick={back}>
            {pending
              ? pending === 'confirm'
                ? 'Stop waiting'
                : uiText('Cancel')
              : copying || review || (agent && !building) || form
                ? uiText('Back')
                : uiText('Done')}
          </button>
          {!pending && review && account ? (
            <button
              className={needsName ? 'secondary danger' : 'primary'}
              disabled={locked || (needsName && spelling !== review.name) || (review.paid && !paid)}
              onClick={() => void run({ kind: 'confirm', account, review: review.id, name: spelling, paid })}
            >
              {uiText('Confirm')} {cloudLabels[review.action].toLowerCase()}
            </button>
          ) : !pending && form ? (
            <button className="primary" form={id} type="submit" disabled={locked}>
              Review change
            </button>
          ) : !pending && !account ? (
            <button className="primary" onClick={() => void run({ kind: 'login' })}>
              {uiText('Sign in with Nous')}
            </button>
          ) : !pending && building && error ? (
            <button className="primary" onClick={retryBuild}>
              {uiText('Try Again')}
            </button>
          ) : !pending && !building && !copying && agent && account && ready ? (
            <button
              className="primary"
              onClick={() => void run({ kind: 'connect', account, agent: agent.id })}
            >
              Connect to HQ
            </button>
          ) : null}
        </>
      }
    >
      <div className="dialog-body" ref={body}>
        {copying && agent?.address ? (
          <BotCopy address={agent.address} name={agent.name} />
        ) : building && (!pending || pending === 'connect') ? (
          <>
            {error && (
              <p className="error" role="alert" ref={warning}>
                {errorWords(error)}
              </p>
            )}
            <CloudBuild
              building={building}
              agent={built}
              signingIn={pending === 'connect'}
              waiting={!error}
            />
            {pending !== 'connect' && (
              <button className="link" onClick={leaveBuild}>
                {uiText('Show your agents')}
              </button>
            )}
          </>
        ) : pending ? (
          <p className="gateway-wait" role="status">
            <Spinner />
            {pending === 'login' || pending === 'connect'
              ? 'Finish sign-in in your browser…'
              : pending === 'confirm'
                ? 'Waiting for Nous Portal…'
                : 'Checking Hermes Cloud…'}
          </p>
        ) : (
          <>
            {error && (
              <p className="error" role="alert" ref={warning}>
                {errorWords(error)}
              </p>
            )}
            {!account || !state ? (
              <>
                <p>
                  {uiText(
                    'Sign in to see your hosted Hermes agents, wake a stopped agent or create a new one.',
                  )}
                </p>
                <p className="hint">
                  {computerWords('HQ saves your Cloud sign-in in secure storage on this Mac. Each dashboard has its own sign-in.')}
                </p>
                <button className="link" onClick={() => portal('agents')}>
                  Open Nous Portal <ArrowUpRight size={14} />
                </button>
                {error && (
                  <button className="secondary" onClick={refresh}>
                    Refresh account
                  </button>
                )}
              </>
            ) : review ? (
              <>
                <Section title={cloudLabels[review.action]}>
                  <Row detail={review.warning}>{review.name}</Row>
                  {review.lines.map((line) => (
                    <Row key={line}>{line}</Row>
                  ))}
                  {state.organization && <Row detail={state.organization}>{uiText('Organization')}</Row>}
                  {!!review.price?.length && (
                    <Row detail={review.price.slice(1).join(' ')}>{review.price[0]}</Row>
                  )}
                  {review.cost && <Row detail={review.cost}>{uiText('Current estimate')}</Row>}
                  {review.paid && (
                    <Row detail={state.balance ?? 'Balance not reported by Nous Portal.'}>
                      Current balance
                    </Row>
                  )}
                </Section>
                {review.paid && (
                  <>
                    <button className="link" onClick={() => portal('billing')}>
                      Check prices and balance in Nous Portal <ArrowUpRight size={14} />
                    </button>
                    <label className="gateway-check">
                      <input type="checkbox" checked={paid} onChange={(e) => approve(e.target.checked)} />I
                      reviewed the cost and approve the charges for this change.
                    </label>
                  </>
                )}
                {needsName && (
                  <Field
                    label={'Type ' + review.name + ' to delete this agent'}
                    value={spelling}
                    change={type}
                  />
                )}
              </>
            ) : form ? (
              <form
                id={id}
                onSubmit={(event) => {
                  event.preventDefault()
                  submit()
                }}
              >
                <p>
                  {agent
                    ? 'Update ' + agent.name + ' on Hermes Cloud.'
                    : 'Choose a name and the options offered by your Cloud account.'}
                </p>
                {form.action === 'set_feature' && (
                  <p className="hint">
                    Team Gateway connects this agent to messaging services such as Slack and Discord.
                  </p>
                )}
                {form.action === 'update_env' && agent?.env.length ? (
                  <p className="hint">On this agent · {agent.env.join(', ')}</p>
                ) : null}
                {choices(form, agent).map((f) => {
                  if (f.name === 'value' && values.operation === 'Remove') return null
                  if (f.name === 'size' && f.choices)
                    return (
                      <CloudSizes
                        key={f.name}
                        choices={f.choices}
                        value={values.size ?? ''}
                        current={form.action === 'resize' ? agent?.size : undefined}
                        change={(size) => change((old) => ({ ...old, size }))}
                      />
                    )
                  const options =
                    f.name === 'variable' && values.operation === 'Remove' ? agent?.env : f.choices
                  const label = f.name === 'enabled' ? 'Team Gateway' : cloudFieldLabel(f.name)
                  const value = values[f.name] ?? ''
                  const near = f.name === 'region' && f.choices ? closestRegion(f.choices) : undefined
                  const say = (x: string) =>
                    f.name === 'region'
                      ? [uiText(regionName(x)), x === near && uiText('Closest to you')]
                          .filter(Boolean)
                          .join(' · ')
                      : x
                  const put = (v: string) =>
                    change((old) => ({
                      ...old,
                      [f.name]: v,
                      ...(f.name === 'operation' ? { value: '', variable: '' } : {}),
                    }))
                  return options ? (
                    <label className="field-label" key={f.name}>
                      {label}
                      <select
                        className="field"
                        value={value}
                        required={f.required}
                        onChange={(e) => put(e.target.value)}
                      >
                        <option value="">{f.required ? uiText('Choose…') : 'Use default'}</option>
                        {options.map((x) => (
                          <option value={x} key={x}>
                            {x === 'true' ? uiText('On') : x === 'false' ? uiText('Off') : say(x)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <Field
                      key={f.name}
                      label={label}
                      value={value}
                      change={put}
                      type={f.type === 'password' ? 'password' : f.type === 'string' ? 'text' : 'number'}
                      min={f.min}
                      max={f.max}
                      maxLength={f.length}
                      step={f.type === 'integer' ? 1 : 'any'}
                      required={f.required || f.type === 'password'}
                    />
                  )
                })}
                {!form.fields.length && (
                  <p className="hint">{uiText('Review this action and its effect before confirming.')}</p>
                )}
              </form>
            ) : (
              <>
                {state.message && (
                  <p role="status" className="hint">
                    {state.message}
                  </p>
                )}
                {missing && !agent && at && (
                  <Section title={uiText('Not on this Nous account')}>
                    <Row
                      className="gateway-description"
                      detail={fillWords(
                        uiText(
                          'Nous Portal has no agent at %@ for the account you signed in with. It may have been deleted, or it belongs to another account.',
                        ),
                        cloudHost(at.address) ?? at.address,
                      )}
                    >
                      {uiText('This gateway')}
                    </Row>
                    <Row action={otherAccount}>{uiText('Use Another Nous Account')}</Row>
                  </Section>
                )}
                <Section
                  title={agent ? 'Agent details' : state.organization || 'Hosted agents'}
                  action={<Button plain icon={RefreshCw} label={uiText('Refresh Cloud')} onClick={refresh} />}
                >
                  {agent ? (
                    <>
                      <Row icon={Server} detail={agent.address ?? 'Waiting for a dashboard address'}>
                        {cloudStatus(agent)}
                      </Row>
                      <Row
                        detail={
                          [
                            agent.cpu && agent.cpu + ' CPUs',
                            agent.memory && agent.memory + ' MB memory',
                            agent.disk && agent.disk + ' GB storage',
                          ]
                            .filter(Boolean)
                            .join(' · ') || 'Not reported'
                        }
                      >
                        Resources
                      </Row>
                      {agent.memory !== undefined && (
                        <Row detail={uiText(screenIncluded(agent.memory) ? 'Included' : 'Needs 8 GB')}>
                          {uiText('Screen')}
                        </Row>
                      )}
                      {(agent.model || agent.version) && (
                        <Row detail={[agent.model, agent.version].filter(Boolean).join(' · ')}>Hermes</Row>
                      )}
                      {agent.deletes && <Row detail={agent.deletes}>{uiText('Scheduled deletion')}</Row>}
                      <Row detail={agent.cost ?? 'No current estimate reported'}>
                        {uiText('Estimated spend')}
                      </Row>
                      {agent.team !== undefined && (
                        <Row detail={[agent.team ? 'On' : 'Off', ...(agent.platforms ?? [])].join(' · ')}>
                          Team Gateway
                        </Row>
                      )}
                      {ready && !locked && (
                        <Row
                          icon={Monitor}
                          detail={uiText(
                            'Keeps this agent’s sign-in on this Mac until you sign out of Hermes Cloud or stop the agent.',
                          )}
                          action={() => void run({ kind: 'desktop', account, agent: agent.id })}
                        >
                          Open hosted Desktop
                        </Row>
                      )}
                      {agent.address && (
                        <Row
                          detail={computerText(
                            'Forgets this agent’s Desktop sign-in on this Mac and closes its window.',
                          )}
                          action={() => void desktopSignOut(agent.address!).catch((e) => fail(errorText(e)))}
                        >
                          {uiText('Sign Out of Hermes Desktop')}
                        </Row>
                      )}
                      {ready && !locked && (
                        <Row
                          icon={Copy}
                          detail={uiText(
                            'Adds bots from this window’s gateway beside the ones already there.',
                          )}
                          action={() => copyBots(true)}
                        >
                          {uiText('Copy bots here…')}
                        </Row>
                      )}
                    </>
                  ) : (
                    <>
                      {state.agents.map((a) => (
                        <Row
                          key={a.id}
                          icon={Cloud}
                          detail={cloudStatus(a)}
                          action={() => void run({ kind: 'detail', account, agent: a.id })}
                        >
                          {a.name}
                        </Row>
                      ))}
                      {!state.agents.length && <Row>{uiText('No agents on this Cloud account.')}</Row>}
                    </>
                  )}
                </Section>
                {locked ? (
                  <p className="hint">{uiText('This window is read-only.')}</p>
                ) : (
                  forms.length > 0 && (
                    <Section title={agent ? 'Manage agent' : 'Provision'}>
                      {forms.map((item) => (
                        <Row key={item.action} action={() => open(item)}>
                          <span className={item.action === 'destroy' ? 'danger' : ''}>
                            {cloudLabels[item.action]}
                          </span>
                        </Row>
                      ))}
                    </Section>
                  )
                )}
                <Section title="Nous Portal">
                  <Row
                    icon={ArrowUpRight}
                    detail={
                      state.balance
                        ? 'Current balance · ' + state.balance
                        : 'Check payments and credits in your browser.'
                    }
                    action={() => portal('billing')}
                  >
                    Billing and spending
                  </Row>
                  <Row icon={ArrowUpRight} action={() => portal('agents')}>
                    Agents and team settings
                  </Row>
                  {!agent && (
                    <>
                      <Row action={() => void run({ kind: 'login' })}>{uiText('Switch Cloud account')}</Row>
                      <Row
                        detail={uiText(
                          'Closes hosted desktops. Saved dashboard connections stay on this Mac.',
                        )}
                        action={() => void run({ kind: 'logout', account })}
                      >
                        Sign out of Hermes Cloud
                      </Row>
                    </>
                  )}
                </Section>
              </>
            )}
          </>
        )}
      </div>
    </CloudFrame>
  )
}
