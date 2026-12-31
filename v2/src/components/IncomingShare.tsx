import { uiText } from '../shared/localization'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  get,
  useHQ,
  addFiles,
  setDraft,
  startDraft,
  newDraftKey,
  selectBot,
  loadShareChat,
  send,
  toast,
  focusConversation,
} from '../store'
import { isHQ } from '../shared/availability'
import { keyFor, errorText } from '../shared/identity'
import { hasSessionDraft } from '../sessionActions'
import { waitingForFiles } from '../continuity'
import { approvalRequest, accessMessage } from '../shared/hermesCommands'
import { sessionMarks } from '../sessionMetadata'
import { lockedSession } from '../sessionChanges'
import { ordinaryChat, outsideChat } from '../shared/sessionVisibility'
import { sameChat, type ShareChat, type SharedItems } from '../shared/macShare'
import type { Receipt, RemoteGatewayState } from '../shared/types'
import { shareOwnerKey, type SharePlace } from '../shared/shareDirectory'
import { ShareDestinations, shareableChats, useShareChats } from './ShareDestinations'
import { SharedPreview } from './SharedPreview'
import { Dialog, Row, Section, Select } from './ui'
import './incomingShare.css'

const blocked = (s: ReturnType<typeof get>) =>
  !!(s.modal || s.discardWork || s.gatewayOpen || s.recording || s.workEdit || s.guardBotInfoClose)

export function IncomingShare() {
  const [items, setItems] = useState<SharedItems>()
  const covered = useHQ(blocked)
  useEffect(() => {
    let seq = 0
    const read = async (arrived = false) => {
      const n = ++seq
      try {
        const result = await window.hq.call('macShare', { action: 'peek' })
        if (n === seq) setItems(result.items)
      } catch (e) {
        // An older installation has no pending items. Never lose new ones silently.
        if (arrived && n === seq) toast(e)
      }
    }
    const off = window.hq.listen((event) => {
      if (event.kind === 'macShareReady') void read(true)
    })
    void read()
    return () => {
      seq++
      off()
    }
  }, [])
  useEffect(() => {
    if (items && covered) toast('Finish the open action to review your shared items.')
  }, [items?.ticket, covered])
  if (!items) return null
  return <Review key={items.ticket} items={items} covered={covered} />
}
function Review({ items, covered }: { items: SharedItems; covered: boolean }) {
  const [message, edit] = useState(items.message)
  const [files, select] = useState(items.files)
  const [accounts, options] = useState<RemoteGatewayState>()
  const [gateway, switchTo] = useState<string>()
  const [profile, choose] = useState(items.target?.profile ?? '')
  const [place, target] = useState(items.target?.chat ? 'recent:' + items.target.chat.sid : items.target?.fresh ? 'new' : 'chat')
  const [chats, list] = useState<ShareChat[]>([])
  // Only the main process knows this Bot is still the one listed. Nothing leaves before it says so.
  const [checked, check] = useState('')
  const [claimed, lock] = useState(false)
  const pending = useRef(false)
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const alive = useRef(true)
  const roster = useHQ((s) => s.bots)
  const bots = useMemo(() => roster.filter((b) => !b.hidden && !b.members && !b.gatewayReadOnly), [roster])
  const host = useHQ((s) => s.host)
  const connected = useHQ((s) => s.status === 'online')
  const recipient = bots.find((bot) => bot.id === profile)
  const here = accounts?.active
  const moving = gateway !== undefined && gateway !== here
  const ticket = items.ticket
  const ready = !busy && !claimed && (message.trim().length > 0 || files.length > 0)
  const fresh = place === 'new'
  const recent = chats.find(row => place === 'recent:' + row.sid)
  const key = fresh ? newDraftKey(profile) : keyFor(profile, recent?.sid)
  const checking = !!recipient && checked !== profile
  const missing = !fresh && place !== 'chat' && !recent && !checking
  const thread = useHQ((s) => s.threads[key])
  const conflict = !!recipient && !(checking && place.startsWith('recent:')) && hasSessionDraft(key, thread)
  const warning = missing ? 'Choose an available chat.' : !connected
    ? 'Connect to a gateway to choose a Bot.'
    : host?.readOnly
      ? 'Choose a writable gateway.'
      : conflict && !recent
        ? 'This chat has an unsent draft. Choose a different chat to keep both.'
        : ''
  useEffect(() => {
    alive.current = true
    void window.hq
      .call('gatewayList', undefined)
      .then((value) => {
        if (alive.current) options(value)
      })
      .catch(() => {})
    return () => {
      alive.current = false
    }
  }, [])
  const usable = !moving && connected && !host?.readOnly
  const all = useShareChats(ticket, bots, usable)
  useEffect(() => {
    list([])
    check('')
    if (!profile || !usable) return
    let active = true
    void window.hq.call('macShare', { action: 'chats', ticket, profile }).then(({ chats }) => {
      if (!active) return
      list(shareableChats(profile, chats).filter(row =>
        !items.target?.chat || items.target.profile !== profile || items.target.chat.sid !== row.sid ||
          sameChat(items.target.chat, row)))
    }).catch(() => { if (active) fail(uiText('Could not check recent chats. You can still choose a draft.')) })
      .finally(() => { if (active) check(profile) })
    return () => { active = false }
  }, [ticket, profile, usable])
  const listed = useMemo(() => checked === profile && profile ? new Map(all.chats).set(profile, chats) : all.chats, [all.chats, chats, checked, profile])
  const selected = recipient && shareOwnerKey({ profile }) + ':' + (recent?.sid ?? (fresh ? 'new' : place === 'chat' ? '' : place.slice('recent:'.length)))
  const pick = (row: SharePlace) => {
    choose(row.profile)
    target(row.chat ? 'recent:' + row.chat.sid : row.fresh ? 'new' : 'chat')
    fail('')
  }
  async function finish(cancel = false, submit = false) {
    if (pending.current) return
    pending.current = true
    wait(true)
    fail('')
    try {
      const keys = files.map((f) => f.key)
      if (!cancel) {
        if (!ready) throw Error('Enter a message or choose a file.')
        if (moving) {
          await window.hq.call('macShare', { action: 'move', ticket, keys, gateway, message })
          return
        }
        if (missing || (submit && !recent)) throw Error('Choose an available chat.')
        if (submit && approvalRequest(message.trim())) throw Error(accessMessage)
        const destination = { profile, chat: recent }
        const available = (loaded = false) => {
          const state = get()
          const bot = state.bots.find((b) => b.id === profile)
          const t = state.threads[key]
          if (
            !alive.current ||
            blocked(state) ||
            !bot ||
            bot.hidden ||
            bot.members || bot.gatewayReadOnly ||
            state.host?.readOnly ||
            state.status !== 'online'
          )
            throw Error('Review the destination again.')
          if (
            waitingForFiles(state, key) || (!submit && hasSessionDraft(key, t)) ||
            (recent && (lockedSession(profile, recent.sid) || sessionMarks(profile)[recent.sid]?.archived ||
              (loaded && (!t || t.profile !== profile || t.sid !== recent.sid || t.requested !== recent.sid ||
                !ordinaryChat(t) || outsideChat(t) || t.branch || (!isHQ(state.host) && (t.running || t.held || t.prompts.length > 0 ||
                t.queued.length > 0 || t.rows.some(m => m.delivery === 'unknown' || m.delivery === 'failed'))))))) ||
            t?.submitting ||
            t?.readonly ||
            t?.archived ||
            t?.cachedAt ||
            t?.loading ||
            t?.error ||
            (fresh && t?.rows.length)
          )
            throw Error('This chat is busy or has a draft. Choose a different chat.')
        }
        available()
        if (recent) {
          await loadShareChat(profile, recent.sid)
          available(true)
        }
        const prepared = await window.hq.call('macShare', { action: 'prepare', ticket, keys, target: destination })
        if (prepared.files?.length !== files.length) throw Error('Review these files again.')
        available(true)
        if (submit && recent) {
          await window.hq.call('macShare', { action: 'claim', ticket, target: destination })
          lock(true)
          available(true)
          const pass: { id: string; reviewedShare: ShareChat; files: typeof prepared.files; receipt?: Receipt } = {
            id: crypto.randomUUID(), reviewedShare: recent, files: prepared.files,
          }
          await send(message, false, undefined, key, false, pass)
          if (!pass.receipt || pass.receipt.status === 'unknown' || pass.receipt.sid !== recent.sid)
            throw Error('Delivery unconfirmed. Check the original chat before sharing again.')
          toast('Sent to ' + recent.title)
        } else {
          if (fresh) startDraft(profile)
          else await selectBot(profile, recent?.sid)
          available(true)
          if (get().key !== key || get().active !== profile || get().workspace)
            throw Error('Open the destination and try again.')
          if (message) setDraft(message, key)
          await addFiles(prepared.files, key)
        }
      }
      await window.hq.call('macShare', { action: 'finish', ticket })
      if (!cancel) window.requestAnimationFrame(focusConversation)
    } catch (e) {
      if (alive.current) fail(errorText(e))
    } finally {
      pending.current = false
      if (alive.current) wait(false)
    }
  }
  if (covered) return null
  return (
    <Dialog
      header
      className="incoming-share"
      label={uiText("Share with a Bot")}
      onClose={() => void finish(true)}
      footer={
        <>
          {!!files.length && (
            <span className="incoming-count">{files.length === 1 ? '1 file' : files.length + ' files'}</span>
          )}
          <button className="secondary" disabled={busy} onClick={() => void finish(true)}>
            {claimed ? uiText("Close") : uiText("Cancel")}
          </button>
          <button
            className={recent && !moving ? 'secondary' : 'primary'}
            disabled={!ready || (!moving && (!recipient || checking || !!warning || conflict))}
            onClick={() => void finish()}
          >
            {busy ? uiText("Working…") : moving ? 'Continue in gateway' : 'Open draft'}
          </button>
          {recent && !moving && (
            <button className="primary" disabled={!ready || !recipient || checking || !!warning}
              onClick={() => void finish(false, true)}>{uiText("Send")}</button>
          )}
        </>
      }
    >
      <div className="dialog-body">
        <Section title={accounts?.gateways.length ? undefined : host?.gatewayName || uiText("Local Hermes")}>
          {accounts && accounts.gateways.length > 0 && (
            <Row
              right={
                <Select
                  label={uiText("Choose gateway")}
                  disabled={busy}
                  options={[
                    ['', uiText("Local Hermes")],
                    ...accounts.gateways.map((a) => [a.id, a.name] as [string, string]),
                  ]}
                  value={gateway ?? accounts.active}
                  change={switchTo}
                />
              }
            >
              {uiText("Gateway")}
            </Row>
          )}
        </Section>
        {!moving && <ShareDestinations bots={bots} chats={listed} loading={all.loading} selected={selected} disabled={busy} choose={pick} />}
        {(error || (!moving && warning)) && <p role="alert">{error || warning}</p>}
        <label className="incoming-note">
          {uiText("Message")}
          <textarea
            className="field"
            rows={3}
            aria-label={uiText("Message")}
            value={message}
            maxLength={262144}
            disabled={busy}
            onChange={(e) => edit(e.target.value)}
          />
        </label>
        <SharedPreview ticket={ticket} message={message} files={files} disabled={busy}
          remove={key => select(old => old.filter(f => f.key !== key))} />
        {recent && !moving ? (
          <p className="hint">Send to {recipient?.name} @{profile} in {recent.title} · {recent.sid} on {host?.gatewayName || uiText("Local Hermes")}.
            {conflict && ' Your existing draft stays in the chat.'}</p>
        ) : <p className="hint">{uiText("You can review and send this draft in the chat.")}</p>}
      </div>
    </Dialog>
  )
}
