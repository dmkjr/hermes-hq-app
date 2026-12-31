import { computerText } from '../computerText'
import { useEffect, useRef, useState } from 'react'
import { CircleCheck, MessageCircle } from 'lucide-react'
import scene from '../../assets/hq-dawn.svg'
import cue from '../../assets/arrival/here.m4a'
import { useAddOns } from '../addOns'
import { arrivingBot, companions } from '../shared/arrival'
import { isHQ, isRemote } from '../shared/availability'
import { fillWords } from '../shared/hermesUpdate'
import { uiText } from '../shared/localization'
import { modal, selectBot, toast, useHQ } from '../store'
import { Face } from './Face'
import { Dialog } from './ui'
import '../arrival.css'

/** Asks once this window is connected with nothing else open. Only the first window on a new Mac is told yes. */
export function ArrivalHost() {
  const ready = useHQ(
    (s) =>
      s.status === 'online' &&
      !!s.host &&
      // Someone who just made their first Bot here is in its chat already.
      !isHQ(s.host) &&
      !s.modal &&
      !s.gatewayOpen &&
      !s.recording &&
      !!s.threads[s.key] &&
      !!arrivingBot(s.bots),
  )
  const { shown } = useAddOns()
  const asked = useRef(false)
  const [due, wait] = useState(false)
  useEffect(() => {
    if (!ready || asked.current || !window.hq || window.hq.utility) return
    asked.current = true
    void window.hq
      .call('arrival', undefined)
      .then(wait)
      .catch(() => {})
  }, [ready])
  useEffect(() => {
    if (!due || !ready || shown) return
    wait(false)
    modal('arrival')
  }, [due, ready, shown])
  return null
}

/** The first run's last step: the Bot is here, what was checked, and the way into its chat. */
export function Arrival() {
  const bots = useHQ((s) => s.bots)
  const remote = useHQ((s) => isRemote(s.host))
  const bot = arrivingBot(bots)
  const others = companions(bots)
  useEffect(() => {
    const sound = new Audio(cue)
    sound.volume = 0.6
    void sound.play().catch(() => {}) // The scene says the same without sound.
    return () => sound.pause()
  }, [])
  if (!bot) return null
  const open = () => {
    modal()
    void selectBot(bot.id).catch(toast)
  }
  return (
    <Dialog
      label={uiText('You’re connected')}
      className="arrival"
      onClose={() => modal()}
      footer={
        <button className="primary" data-focus onClick={open}>
          {uiText('Open chat')}
        </button>
      }
    >
      <div className="arrival-scene" aria-hidden="true">
        <img src={scene} alt="" draggable={false} />
        <span className="arrival-face">
          <Face bot={bot} size={104} front />
        </span>
      </div>
      <div className="dialog-body">
        <h2>{uiText('You’re connected')}</h2>
        <ul>
          <li>
            <CircleCheck size={16} aria-hidden="true" />{' '}
            {computerText(remote ? 'Connected to the gateway' : 'Connected to Hermes on this Mac')}
          </li>
          {remote && (
            <li>
              <CircleCheck size={16} aria-hidden="true" /> {uiText('Signed in')}
            </li>
          )}
          <li>
            <CircleCheck size={16} aria-hidden="true" /> {fillWords(uiText('Bot found · %@'), bot.name)}
          </li>
          <li>
            <MessageCircle size={16} aria-hidden="true" /> {uiText('Open chat to check the model')}
          </li>
        </ul>
        {others.length > 0 && (
          <div className="arrival-others">
            <span aria-hidden="true">
              {others.slice(0, 3).map((item) => (
                <Face key={item.id} bot={item} size={38} />
              ))}
            </span>
            <small>
              {others.length === 1
                ? uiText('and 1 more agent came with it')
                : fillWords(uiText('and %@ more agents came with it'), String(others.length))}
            </small>
          </div>
        )}
      </div>
    </Dialog>
  )
}
