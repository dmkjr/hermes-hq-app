import { uiText } from '../shared/localization'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, X } from 'lucide-react'
import scene from '../../assets/hq-dawn.svg'
import guide from '../shared/hq2Guide.json'
import { get, modal, toast, useHQ } from '../store'
import { computerWords } from '../computerText'
import { keysHere } from '../shared/computer'
import { isHQ } from '../shared/availability'
import { Button, Dialog, Row, Section } from './ui'
import './hq2Guide.css'

const topics: { id: string; title: string; steps: { label: string; mac?: string; ownBots?: string; text?: string }[] }[] =
  guide.filter((topic) => topic.steps.some((step) => 'mac' in step || 'text' in step))

function bookmark(topic: string) {
  void window.hq.call('guideBookmark', topic).catch(() => toast('HQ couldn’t save your place in the guide.'))
}

export function GuideInvitation() {
  // There was no first HQ to move from on Windows, and HQ's own Bots are for people new to all this. The guide stays under More.
  const show = useHQ((s) => s.host && !isHQ(s.host) && s.host.platform !== 'win32' && s.host.guideBookmark === undefined)
  if (!show) return null
  function focusMore() {
    // The invitation disappears on open. Leave a stable keyboard return target.
    document.querySelector<HTMLButtonElement>('.more-places')?.focus({ preventScroll: true })
  }
  return (
    <div className="guide-invitation">
      <button
        onClick={() => {
          focusMore()
          modal('hq2Guide')
        }}
      >
        <BookOpen size={16} />
        Moving from HQ 1?
      </button>
      <Button
        plain
        size={15}
        label={uiText("Dismiss guide invitation")}
        icon={X}
        onClick={() => {
          focusMore()
          bookmark('')
        }}
      />
    </div>
  )
}

export function HQ2Guide({ close = () => modal() }: { close?: () => void }) {
  const saved = useHQ((s) => s.host?.guideBookmark)
  const resume = topics.findIndex((item) => item.id === saved)
  const [index, select] = useState(-1)
  const topic = topics[index]
  const ownBots = useHQ((s) => !!s.host?.ownBots)
  const last = index === topics.length - 1
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (get().host?.guideBookmark === undefined) bookmark('')
  }, [])
  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true })
  }, [index])
  function go(next: number) {
    select(next)
    if (next >= 0) bookmark(topics[next].id)
  }
  function advance() {
    if (last) {
      bookmark('')
      close()
    } else go(topic ? index + 1 : Math.max(resume, 0))
  }
  return (
    <Dialog
      label={uiText("HQ 2 guide")}
      header
      className="hq2-guide"
      onClose={close}
      footer={
        <>
          {topic && (
            <>
              <button className="link guide-topics" onClick={() => go(-1)}>
                Topics
              </button>
              {index > 0 && (
                <button className="secondary" onClick={() => go(index - 1)}>
                  {uiText("Back")}
                </button>
              )}
            </>
          )}
          <button className="primary" onClick={advance}>
            {topic ? (last ? 'Finish' : uiText("Next")) : resume < 0 ? 'Start guide' : 'Resume guide'}
          </button>
        </>
      }
    >
      <div key={index} className="dialog-body">
        {topic && (
          <p className="guide-position">
            Topic {index + 1} of {topics.length}
          </p>
        )}
        <h2 ref={title} tabIndex={-1}>
          {!topic && (
            <span className="guide-portrait" aria-hidden="true">
              <img src={scene} alt="" />
            </span>
          )}
          {topic?.title ?? uiText("Moving from HQ 1 to HQ 2")}
        </h2>
        {topic ? (
          topic.steps.map(({ label, mac: usual, ownBots: withOwn, text }) => {
            const mac = (ownBots && withOwn) || usual
            return mac || text ? (
              <section key={label}>
                <h3>{label}</h3>
                <p>{keysHere(computerWords(mac ?? text ?? ''), get().host?.platform)}</p>
              </section>
            ) : null
          })
        ) : (
          <>
            <p>
              Start with the same gateway and a chat you remember. Pick a topic or follow the guide in order.
              Reopen it anytime from More.
            </p>
            <Section>
              {topics.map((item, offset) => (
                <Row
                  key={item.id}
                  action={() => go(offset)}
                  leading={
                    <span className="guide-position" aria-hidden="true">
                      {offset + 1}
                    </span>
                  }
                  detail={resume === offset ? 'Last opened' : undefined}
                >
                  {item.title}
                </Row>
              ))}
            </Section>
          </>
        )}
      </div>
    </Dialog>
  )
}
