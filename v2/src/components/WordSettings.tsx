import { computerText, computerWords } from '../computerText'
import { macOrWindows } from '../shared/computer'
import { isHQ, voiceWords } from '../shared/availability'
import { uiText } from '../shared/localization'
import { useEffect, useState } from 'react'
import { pref, useHQ } from '../store'
import { liveWordsKey, type Recognition, type LanguageStatus } from '../shared/liveWords'
import { languageOptions } from '../shared/speechLanguages'
import { Row, Select, Spinner, Toggle } from './ui'

/** What this Mac can choose before its own list is known, or before macOS 26. */
const languages: [string, string][] = [
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
  ['en-AU', 'English (Australia)'],
  ['zh-CN', '中文（普通话）'],
  ['zh-HK', '粵語'],
  ['nl-NL', 'Nederlands'],
  ['fr-FR', 'Français'],
  ['fr-CA', 'Français (Canada)'],
  ['de-DE', 'Deutsch'],
  ['hi-IN', 'हिन्दी'],
  ['it-IT', 'Italiano'],
  ['ja-JP', '日本語'],
  ['ko-KR', '한국어'],
  ['pt-BR', 'Português (Brasil)'],
  ['es-ES', 'Español'],
  ['es-MX', 'Español (México)'],
  ['sv-SE', 'Svenska'],
  ['tr-TR', 'Türkçe'],
  ['ar-SA', 'العربية'],
]
let known: string[] = []
function useSpeechLanguages() {
  const [offered, fill] = useState(known)
  useEffect(() => {
    if (known.length) return
    let active = true
    void window.hq.call('speechLanguages', undefined).then((ids) => {
      known = ids
      if (active) fill(ids)
    }).catch(() => {}) // The usual languages stay.
    return () => { active = false }
  }, [])
  return offered
}
function SpeechModel({ language }: { language: string }) {
  const [model, show] = useState<LanguageStatus>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState(false)
  // Without Apple's speech models HQ downloads its own, and shows how far that is.
  const own = useHQ((s) => s.host?.platform === 'win32')
  const offered = useSpeechLanguages()
  const options = languageOptions(offered, language, navigator.languages, languages)
  async function check(install = false) {
    wait(true)
    fail(false)
    try {
      const result = await window.hq.call('languageModel', { language, install })
      show(result)
      if (install && result.state !== 'installed') fail(true)
    } catch {
      fail(true)
    } finally {
      wait(false)
    }
  }
  async function removeModel() {
    show(await window.hq.call('languageModel', { language, remove: true }).catch(() => model))
  }
  useEffect(() => {
    void check()
  }, [])
  const downloading = own && (busy || model?.received !== undefined)
  useEffect(() => {
    if (!downloading) return
    let active = true
    const timer = setInterval(() => {
      void window.hq.call('languageModel', { language }).then((now) => { if (active) show(now) }).catch(() => {})
    }, 1000)
    return () => { active = false; clearInterval(timer) }
  }, [downloading, language])
  const megabytes = (bytes = 0) => String(Math.round(bytes / 1e6))
  const ownDetail = !model
    ? uiText('Checking this language…')
    : model.received !== undefined
      ? uiText('Downloading… %1$@ of %2$@ MB').replace('%1$@', megabytes(model.received)).replace('%2$@', megabytes(model.size))
      : model.state === 'missing'
        ? uiText('Download the speech model to use this language (%@ MB). Your voice stays on this computer.').replace('%@', megabytes(model.size))
        : model.state === 'installed'
          ? uiText('Ready on this computer')
          : uiText('HQ can’t recognize this language on this computer. Choose another one.')
  const missing = model?.state === 'missing'
  return (
    <>
      <Row
        right={
          <Select
            label={uiText("Speech language")}
            options={options}
            value={language}
            change={(recognitionLanguage) => pref({ recognitionLanguage })}
          />
        }
      >
        {uiText("Speech language")}
      </Row>
      <Row
        detail={
          error
            ? 'Couldn’t prepare this language. Try again or choose another language.'
            : own
              ? ownDetail
            : missing
              ? 'Download the speech model from Apple to use this language.'
              : model?.state === 'installed'
                ? 'Ready on this Mac · ' + model.language
                : model
                  ? 'Requires macOS 26 or later and a supported language.'
                  : 'Checking this language…'
        }
        right={
          busy || model?.received !== undefined ? (
            <Spinner />
          ) : own && model?.state === 'installed' ? (
            <button className="secondary" onClick={() => void removeModel()}>{uiText('Remove')}</button>
          ) : (
            <button className="secondary" onClick={() => void check(missing)}>
              {missing ? 'Download model' : uiText("Check again")}
            </button>
          )
        }
      >
        Speech model
      </Row>
    </>
  )
}

/** OpenClaw has no speech service for apps, so there is only this Mac to choose. */
export function ClawWordSettings() {
  const hq = useHQ((s) => isHQ(s.host))
  const language = useHQ((s) => s.prefs.recognitionLanguage)
  return (
    <>
      <Row detail={computerText(hq ? "This Mac turns your speech into words. Your Bot receives the words." : "This Mac turns your speech into words. OpenClaw receives the words, and a voice memo’s recording when it fits.")}>
        {computerText("Recognized on this Mac")}
      </Row>
      <SpeechModel key={language} language={language || 'system'} />
    </>
  )
}

export function WordSettings({ remote }: { remote: boolean }) {
  const p = useHQ((s) => s.prefs)
  const host = useHQ((s) => s.host)
  const mode = voiceWords(host, p)
  const options: [string, string][] = [
    ['clip', remote && !p.gatewayTranscription ? 'Recording off' : 'After recording'],
  ]
  if (!remote || p.gatewayTranscription) options.push(['preview', 'Preview every 5s'])
  if (macOrWindows(host?.platform)) options.push(['mac', computerWords('On this Mac')])
  if (p.gatewayTranscription) options.push(['gateway', 'Stream to gateway'])
  return (
    <>
      <Row
        detail={
          mode === 'mac'
            ? computerWords('Recognize on this Mac as you speak. Voice memos still include audio when sent.')
            : mode === 'gateway'
              ? 'Stream audio to this Bot’s gateway as you speak. If the stream fails, its speech service receives the completed clip. Charges may apply.'
              : mode === 'preview'
                ? 'Send partial dictation audio to the selected speech service every five seconds. This can cost more. Only the final transcript enters your draft.'
                : remote && !p.gatewayTranscription
                  ? 'Choose on-device recognition or enable gateway transcription to record.'
                  : 'Transcribe once you finish speaking.'
        }
        right={
          <Select
            label={uiText("Live words")}
            value={mode}
            options={options}
            change={(value) =>
              pref({ recognition: value as Recognition, dictationPreview: value === 'preview',
                 appearance:{...p.appearance,[liveWordsKey]:value!=='clip'} })
            }
          />
        }
      >
        {uiText("Live words")}
      </Row>
      {mode === 'mac' && p.gatewayTranscription && (
        <Row detail={computerText("If this Mac returns no transcript, send the completed clip to the gateway’s speech service. Charges may apply.")}
          right={<Toggle label={uiText("Gateway fallback")} on={!!p.gatewayFallback} change={gatewayFallback => pref({gatewayFallback})}/>}>
          {uiText("Gateway fallback")}
        </Row>
      )}
      {mode === 'mac' && (
        <SpeechModel key={p.recognitionLanguage} language={p.recognitionLanguage || 'system'} />
      )}
    </>
  )
}
