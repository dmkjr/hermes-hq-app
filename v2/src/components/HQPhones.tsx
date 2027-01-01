import { useEffect, useId, useRef, useState } from 'react'
import { Copy, Pencil, Plus, Smartphone, Tablet, Trash2 } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { errorWords } from '../shared/errorWords'
import type { HQHostReply, HQHostRequest, HQPhone, HQPhoneCode, HQPhoneCodeState } from '../shared/hqHost'
import { errorText } from '../shared/identity'
import { listTime } from '../shared/listTime'
import { uiText } from '../shared/localization'
import { useHQ } from '../store'
import { windowHidden } from '../windowVisibility'
import { Field } from './GatewaySignIn'
import { Button, copy, Dialog, Feedback, Row, Section, Spinner, Toggle, useResource } from './ui'
import './hqPhones.css'

const ask = (request: HQHostRequest): Promise<HQHostReply> => window.hq.call('hqHost', request)
const fill = (key: string, ...values: string[]) => uiText(key).replace(/%@/g, () => values.shift() ?? '')

function seenLine(phone: HQPhone) {
  if (phone.here) return uiText('Here now')
  return phone.seen ? fill('Last seen %@', listTime(phone.seen)) : uiText('Not connected yet')
}

/** Settings › Phones: the iPhones and iPads that may use the Bots on this Mac. */
export function HQPhones() {
  const data = useResource(async () => {
    const { phones } = await ask({ action: 'phones' })
    if (!phones) throw Error('HQ couldn’t read this. Try again.')
    return phones
  }, [], true)
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const [adding, add] = useState(false)
  const [renaming, rename] = useState<HQPhone>()
  const [removing, remove] = useState<HQPhone>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  // Who is here changes while the page is open.
  useEffect(() => {
    const refresh = () => { if (!windowHidden()) data.reload() }
    const timer = setInterval(refresh, 4000)
    addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      removeEventListener('focus', refresh)
    }
  }, [data.reload])
  async function run(request: HQHostRequest) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const { phones } = await ask(request)
      if (phones) data.reloadWith(phones)
      else data.reload()
    } catch (e) {
      // Saying no in the system's dialog is an answer, not a problem.
      const words = errorText(e)
      if (words !== 'Nothing changed for this phone.') fail(words)
      data.reload()
    } finally {
      wait(false)
    }
  }
  const state = data.value
  if (!state) return <Feedback {...data} />
  if (!state.supported) return null
  const { on, phones } = state
  return (
    <div className="hq-phones">
      <p className="agent-note">
        {uiText('Use your Bots on your iPhone or iPad. This Mac does the work and must be awake with HQ open.')}
      </p>
      {state.problem && (
        <div className="agent-banner danger" role="alert">
          <span className="spacer">{errorWords(state.problem)}</span>
          {!readOnly && (
            <button type="button" className="link" disabled={busy} onClick={() => void run({ action: 'phonesOn', on: true })}>
              {uiText('Try again')}
            </button>
          )}
        </div>
      )}
      {error && <p className="error" role="alert">{errorWords(error)}</p>}
      <div className="agent-actions left">
        <button className="primary" data-setting-focus="Add a Phone" disabled={busy || readOnly} onClick={() => { fail(''); add(true) }}>
          <Plus size={14} /> {uiText('Add a Phone')}
        </button>
        {!on && phones.length > 0 && (
          <button className="secondary" disabled={busy || readOnly} onClick={() => void run({ action: 'phonesOn', on: true })}>
            {uiText('Turn On')}
          </button>
        )}
      </div>
      {phones.map((phone) => (
        <Section key={phone.id}>
          <Row
            icon={phone.kind === 'iPad' ? Tablet : Smartphone}
            detail={on ? seenLine(phone) : uiText('Turned off')}
            right={
              <>
                <Button plain icon={Pencil} size={15} label={fill('Rename %@', phone.name)} disabled={busy || readOnly} onClick={() => rename(phone)} />
                <Button plain icon={Trash2} size={15} label={fill('Remove %@', phone.name)} disabled={busy} onClick={() => remove(phone)} />
              </>
            }
          >
            {phone.name}
          </Row>
          <Row
            className="hq-phone-full"
            detail={uiText('They never ask first. Anyone holding this phone unlocked could read, change and delete anything you can on this Mac.')}
            right={
              <Toggle
                label={fill('Let %@ use Bots with full access', phone.name)}
                on={phone.full}
                // Taking it away is always possible.
                disabled={busy || (readOnly && !phone.full)}
                change={(full) => void run({ action: 'phoneFull', id: phone.id, full })}
              />
            }
          >
            {uiText('Use Bots with full access')}
          </Row>
        </Section>
      ))}
      {on && (
        <Section>
          <Row
            detail={uiText('Your phones disconnect and stay in this list.')}
            right={
              <button type="button" className="link" disabled={busy} onClick={() => void run({ action: 'phonesOn', on: false })}>
                {uiText('Turn Off')}
              </button>
            }
          >
            {uiText('Phones can use your Bots')}
          </Row>
        </Section>
      )}
      {state.remote && phones.length > 0 && on && (
        <Section>
          <Row detail={state.remote === 'off'
            ? uiText('First connect on Wi-Fi. A relay can then carry encrypted traffic when you’re away. It sees network addresses, never your chats.')
            : state.remote === 'online'
              ? uiText('Ready. Open HQ once on this Wi-Fi on each phone before leaving.')
              : uiText('Reconnecting. You can still use your Bots on this Wi-Fi.')}
            right={<Toggle label={uiText('Connect away from home')} on={state.remote !== 'off'}
              disabled={busy || (readOnly && state.remote === 'off')}
              change={(value) => void run({ action: 'remoteAccess', on: value })} />}>
            {uiText('Connect away from home')}
          </Row>
        </Section>
      )}
      {on && state.addresses.length > 0 && (
        <p className="hint hq-phone-places">
          {uiText('Where phones find this Mac:')} <span dir="ltr">{state.addresses.map((place) => place.address).join(', ')}</span>
        </p>
      )}
      {adding && <AddPhone close={() => { add(false); data.reload() }} />}
      {renaming && (
        <RenamePhone
          phone={renaming}
          close={() => rename(undefined)}
          save={async (name) => {
            const { phones } = await ask({ action: 'renamePhone', id: renaming.id, name })
            if (phones) data.reloadWith(phones)
            else data.reload()
          }}
        />
      )}
      {removing && (
        <RemovePhone
          phone={removing}
          unheard={!removing.here && state.phones.length === 1}
          close={() => remove(undefined)}
          remove={async () => {
            const { phones } = await ask({ action: 'removePhone', id: removing.id })
            if (phones) data.reloadWith(phones)
            else data.reload()
          }}
        />
      )}
    </div>
  )
}

/** Four whole pixels for every square of the code. Parts of a pixel blur it on a plain screen, and cameras miss it. */
const sharp = (code: SVGSVGElement | null) => code?.style.setProperty('--code', code.viewBox.baseVal.width * 4 + 'px')

/** One code for one phone. Closing the sheet ends the code. */
function AddPhone({ close }: { close: () => void }) {
  const [code, show] = useState<HQPhoneCode>()
  const [state, follow] = useState<HQPhoneCodeState>()
  const [error, fail] = useState('')
  const [attempt, renew] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let open = true
    let id: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = (id: string) => void ask({ action: 'cancelPhoneCode', id }).catch(() => {})
    const look = async () => {
      try {
        const { phoneCodeState: next } = await ask({ action: 'phoneCode', id: id! })
        if (!open) return
        if (!next) throw Error('HQ couldn’t read this. Try again.')
        follow(next)
        if (next.state === 'waiting' || next.state === 'asking') timer = setTimeout(look, 1000)
      } catch (e) {
        if (open) fail(errorText(e))
      }
    }
    show(undefined)
    follow(undefined)
    fail('')
    ask({ action: 'addPhone' })
      .then(({ phoneCode }) => {
        if (!phoneCode) throw Error('HQ couldn’t do that. Try again.')
        id = phoneCode.id
        // The sheet was closed before the code arrived.
        if (!open) return cancel(id)
        show(phoneCode)
        void look()
      })
      .catch((e) => open && fail(errorText(e)))
    return () => {
      open = false
      clearTimeout(timer)
      if (id) cancel(id)
    }
  }, [attempt])
  const now = state?.state ?? 'waiting'
  const ended = error || !['waiting', 'asking', 'added'].includes(now)
  useEffect(() => {
    if (ended || now === 'added') body.current?.closest('dialog')?.querySelector<HTMLElement>('.dialog-footer .primary')?.focus()
  }, [ended, now])
  const words = {
    refused: 'You didn’t allow this phone, so it can’t connect.',
    expired: 'This code has expired. Show a new one.',
    used: 'Another device used this code. Show a new one.',
  }
  return (
    <Dialog
      header
      label={uiText('Add a Phone')}
      className="gateways-dialog"
      onClose={close}
      footer={
        now === 'added' ? (
          <button className="primary" onClick={close}>{uiText('Done')}</button>
        ) : (
          <>
            <button className="secondary" onClick={close}>{uiText('Cancel')}</button>
            {ended ? (
              <button className="primary" onClick={() => renew((n) => n + 1)}>{uiText('New Code')}</button>
            ) : (
              now === 'waiting' && (
                <button className="secondary" disabled={!code} onClick={() => void copy(code!.code)}>
                  <Copy size={14} /> {uiText('Copy Code')}
                </button>
              )
            )}
          </>
        )
      }
    >
      <div className="dialog-body hq-phone-code" ref={body}>
        {error ? (
          <p className="error" role="alert">{errorWords(error)}</p>
        ) : now === 'added' ? (
          <p role="status">{fill('%@ can use your Bots now.', state?.phone?.name ?? 'iPhone')}</p>
        ) : now === 'asking' ? (
          <p role="status"><Spinner /> {uiText('Check that the number matches your iPhone or iPad.')}</p>
        ) : now !== 'waiting' ? (
          <p role="alert">{uiText(words[now])}</p>
        ) : (
          <>
            <p>{uiText('In HQ on your iPhone or iPad, choose Use Bots from a Mac or server, then Scan the Code.')}</p>
            <div className="hq-phone-qr">
              {code ? <QRCodeSVG ref={sharp} value={code.code} level="L" marginSize={4} title={uiText('Code for your iPhone or iPad')} /> : <Spinner />}
            </div>
            <p className="hint">
              {uiText('A phone you add can use your Bots and allow what they ask to do on this Mac. Add only your own.')}
            </p>
          </>
        )}
      </div>
    </Dialog>
  )
}

function RenamePhone({ phone, save, close }: { phone: HQPhone; save: (name: string) => Promise<void>; close: () => void }) {
  const form = useId()
  const [name, type] = useState(phone.name)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function submit() {
    if (busy || !name.trim()) return
    wait(true)
    fail('')
    try {
      await save(name.trim())
      close()
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  return (
    <Dialog
      header
      label={fill('Rename %@', phone.name)}
      onClose={() => !busy && close()}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={close}>{uiText('Cancel')}</button>
          <button className="primary" type="submit" form={form} disabled={busy || !name.trim()}>{busy ? <Spinner /> : uiText('Save')}</button>
        </>
      }
    >
      <div className="dialog-body">
        <form id={form} onSubmit={(e) => { e.preventDefault(); void submit() }}>
          <Field label={uiText('Name')} value={name} change={type} maxLength={60} disabled={busy} data-focus />
        </form>
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
      </div>
    </Dialog>
  )
}

/** `unheard` when it is away and the last one, so nothing will tell it. */
function RemovePhone({ phone, unheard, remove, close }: { phone: HQPhone; unheard: boolean; remove: () => Promise<void>; close: () => void }) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function submit() {
    if (busy) return
    wait(true)
    fail('')
    try {
      await remove()
      close()
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  return (
    <Dialog
      header
      label={fill('Remove %@?', phone.name)}
      onClose={() => !busy && close()}
      footer={
        <>
          <button className="secondary" data-focus disabled={busy} onClick={close}>{uiText('Cancel')}</button>
          <button className="secondary danger" disabled={busy} onClick={() => void submit()}>{busy ? <Spinner /> : uiText('Remove')}</button>
        </>
      }
    >
      <div className="dialog-body">
        <p>{uiText('It can’t use your Bots any more. What it sent and no Bot has read yet is not answered, and a reply it started stops.')}</p>
        <p>
          {uiText(
            unheard
              ? 'It isn’t connected now and is the last phone in the list, so it won’t hear of this. HQ there keeps the chats it has.'
              : 'The next time it reaches this Mac, HQ there deletes the chats it kept.',
          )}
        </p>
        <p className="hint">{uiText('A phone that stays offline keeps those chats. If it is lost or stolen, erase it with Find My.')}</p>
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
      </div>
    </Dialog>
  )
}
