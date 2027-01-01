import { useEffect, useState } from 'react'
import { errorWords } from '../shared/errorWords'
import { scheduleWords } from '../shared/hqSetup'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { useHQ } from '../store'
import { HQDedicated } from './HQDedicated'
import { Feedback, Row, Toggle, useResource } from './ui'

/** General → Startup in the window for the Bots HQ runs here. Nothing is synced. */
export function HQStartup() {
  const readOnly = useHQ(s => !!s.host?.readOnly)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const data = useResource(async () => {
    const { startup } = await window.hq.call('hqHost', { action: 'startup' })
    if (!startup) throw Error('HQ couldn’t read this. Try again.')
    return startup
  }, [readOnly], true)
  // The person can revoke startup in system settings while HQ is open.
  useEffect(() => {
    addEventListener('focus', data.reload)
    return () => removeEventListener('focus', data.reload)
  }, [data.reload])
  async function change(on: boolean) {
    if (busy || data.loading) return
    wait(true)
    fail('')
    try {
      const { startup } = await window.hq.call('hqHost', { action: 'startAtLogin', on })
      if (startup) data.reloadWith(startup)
      else data.reload()
    } catch (e) {
      fail(errorText(e))
      data.reload()
    } finally {
      wait(false)
    }
  }
  if (!data.value || data.error) return <Feedback {...data} />
  const { login, running, background } = data.value
  const requested = login === 'on' || login === 'blocked'
  const label = uiText('Start HQ at login')
  const detail = login === 'unavailable' ? 'This version of HQ can’t start at login.'
    : login === 'unknown' ? 'HQ couldn’t check startup. Check your system settings.'
    : login === 'blocked' ? 'Startup is off in system settings. Allow HQ there or turn this switch off.'
    : 'Start your Bots in the background when you sign in to this Mac.'
  const health = !running ? 'HQ couldn’t start your Bots. Reopen HQ to try again.'
    : readOnly ? 'Replies and schedules are paused. Allow changes in Gateways to resume.'
    : background ? 'Your Bots keep running when you close the last window. Open HQ again to return. Choose Quit to stop them.'
    : 'Keep HQ open to run your Bots.'
  return (
    <>
      <Row
        detail={uiText(detail)}
        right={
          login === 'unknown' ? (
            <button type="button" className="link" disabled={busy || data.loading} onClick={() => void change(false)}>
              {uiText('Turn Off')}
            </button>
          ) : <Toggle
            label={label}
            on={requested}
            disabled={busy || data.loading || login === 'unavailable' || (!requested && (readOnly || !running))}
            change={on => void change(on)}
          />
        }
      >
        {label}
      </Row>
      {error && <p className="error" role="alert">{errorWords(error)}</p>}
      <Row detail={<span role="status">{uiText(health)} {running && !readOnly && uiText(scheduleWords)}</span>}>
        {uiText('Bots on this Mac')}
      </Row>
      <HQDedicated />
    </>
  )
}
