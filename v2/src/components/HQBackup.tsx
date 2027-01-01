import { useState } from 'react'
import { errorText } from '../shared/identity'
import { errorWords } from '../shared/errorWords'
import type { HQHostReply } from '../shared/hqHost'
import { uiText } from '../shared/localization'
import { useHQ } from '../store'
import { Field } from './GatewaySignIn'
import { Row, Section, Select, Spinner } from './ui'

type Summary = NonNullable<HQHostReply['backup']>
export function backupSummary(backup: Summary) {
  const counts = [backup.bots, backup.chats, backup.files, backup.skipped, backup.externalFolders]
  return uiText('%@ Bots, %@ chats, %@ files. Skipped %@ private items and %@ custom folders.').replace(/%@/g, () => String(counts.shift()))
}

type Restore = { busy: boolean; wait(value: boolean): void; done(backup: Summary): void }
/** The password exists only for this interaction. File paths never reach the window. */
export function HQBackup({ restore }: { restore?: Restore }) {
  const locked = useHQ(s => !!s.host?.readOnly)
  const bots = useHQ(s => s.bots).filter(bot => !bot.members && bot.id !== 'all' && !bot.hidden)
  const [profile, select] = useState('')
  const [open, expand] = useState(false)
  const [password, enter] = useState('')
  const [again, repeat] = useState('')
  const [saving, wait] = useState(false)
  const [error, fail] = useState('')
  const [result, show] = useState('')
  const title = uiText(restore ? 'Restore Bots' : 'Back up Bots')
  const busy = saving || !!restore?.busy
  const ready = !busy && !locked && (!profile || bots.some(bot => bot.id === profile)) && password.trim().length >= 12 && (restore || password === again)
  function reset() {
    select('')
    enter('')
    repeat('')
    expand(false)
    fail('')
  }
  async function transfer() {
    if (!ready) return
    wait(true)
    restore?.wait(true)
    fail('')
    try {
      const { backup } = await window.hq.call('hqHost', { action: restore ? 'restoreBots' : 'backupBots', password, ...(!restore && profile && { profile }) })
      if (!backup) return
      reset()
      if (restore) restore.done(backup)
      else show(uiText('Encrypted backup saved.') + ' ' + backupSummary(backup))
    } catch (e) {
      fail(errorWords(errorText(e)))
    } finally {
      wait(false)
      restore?.wait(false)
    }
  }
  return (
    <Section title={uiText('Encrypted Bot backup')}>
      <Row settingFocus={restore ? undefined : 'Back up Bots'} action={locked || busy ? undefined : () => { show(''); if (open) reset(); else expand(true) }}
        detail={uiText(restore
          ? 'Restore only when there are no saved Bots. Reconnect providers, apps and phones, then review paused schedules. Bots start with Ask first.'
          : 'Save chats, projects, tasks, Tiles, spending limits, schedules and HQ-managed files. Custom folders, skills, sign-ins and phone access stay here.')}>
        {title}
      </Row>
      {open && <>
        <p className="hint">{uiText(restore
          ? 'Use only a backup you trust. HQ won’t replace existing files or Bots.'
          : 'Use at least 12 characters. HQ can’t recover this password. Keep it separate from the backup.')}</p>
        {!restore && !!bots.length && <Row right={<Select label={uiText('Include in backup')} value={profile} change={select} disabled={busy}
          options={[[ '', uiText('All Bots') ], ...bots.map(bot => [bot.id, bot.name] as [string, string])]} />}>{uiText('Include in backup')}</Row>}
        {!!profile && <p className="hint">{uiText('Only this Bot, its chats, managed folder, spending limits and paused schedules travel. Review the files first. Shared boards and sign-ins stay here.')}</p>}
        <Field label={uiText('Backup password')} value={password} change={enter} type="password" reveal maxLength={4096} disabled={busy} />
        {!restore && <Field label={uiText('Repeat password')} value={again} change={repeat} type="password" maxLength={4096} disabled={busy} />}
        {!restore && again && password !== again && <p className="hint">{uiText('Passwords don’t match.')}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <Row right={<button type="button" className="primary" disabled={!ready} onClick={() => void transfer()}>
          {busy ? <Spinner /> : uiText(restore ? 'Choose backup' : 'Save backup')}
        </button>}>
          <button type="button" className="link" disabled={busy} onClick={reset}>{uiText('Cancel')}</button>
        </Row>
      </>}
      {result && <p className="hint" role="status">{result}</p>}
    </Section>
  )
}
