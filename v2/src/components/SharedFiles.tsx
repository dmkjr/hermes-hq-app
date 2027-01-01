import { useEffect, useMemo, useState } from 'react'
import { FileText, Link } from 'lucide-react'
import { artifactID, type ArtifactRecord } from '../shared/artifacts'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { isHQ } from '../shared/availability'
import { hqTileFile } from '../shared/hqTile'
import type { Bot, HQListedFile } from '../shared/types'
import { get, useHQ } from '../store'
import { usePins } from './ArtifactPins'
import { Row, Spinner } from './ui'

export type SharedFile = { value: string; link: boolean; name: string; sid: string; title: string }
const shown = 60

/** Everything a Bot's saved chats shared, from the same list Files uses. The saved copy shows first. */
export function SharedFiles({
  bot,
  chosen,
  choose,
}: {
  bot: Bot
  chosen: string
  choose: (file: SharedFile) => void
}) {
  const profile = bot.id
  const hidden = useHQ((s) => s.prefs.hiddenArtifacts)
  const pins = usePins(profile).value?.pins
  const [query, search] = useState('')
  const [items, list] = useState<ArtifactRecord[]>()
  /** Of a Bot that runs in HQ. Each has an id for its place on the computer. */
  const [own, made] = useState<HQListedFile[]>()
  const [checking, check] = useState(true)
  const [error, fail] = useState('')
  const [again, retry] = useState(0)
  useEffect(() => {
    let live = true
    list(undefined)
    made(undefined)
    fail('')
    check(true)
    void (async () => {
      if (isHQ(get().host)) {
        try {
          const { files } = await window.hq.call('hqFiles', { profile })
          if (live) made(files.filter((file) => file.state === 'ok' && file.kind !== 'sent' && hqTileFile(file.name)))
        } catch (e) {
          if (live) fail(errorText(e))
        } finally {
          if (live) check(false)
        }
        return
      }
      const saved = await window.hq.call('artifactList', { profile, cacheOnly: true }).catch(() => undefined)
      if (live && saved?.items.length) list(saved.items)
      try {
        const found = await window.hq.call('artifactList', { profile })
        if (live) list(found.items)
      } catch (e) {
        if (live) fail(errorText(e))
      } finally {
        if (live) check(false)
      }
    })()
    return () => {
      live = false
    }
  }, [profile, again])
  const words = query.trim().toLocaleLowerCase()
  const matches = useMemo(() => {
    if (own)
      return own
        .filter((file) => !words || file.name.toLocaleLowerCase().includes(words))
        .map((file) => ({ value: file.id, link: false, name: file.name, sid: file.sid, title: '' }))
    const kept = new Set(hidden)
    const pinned = new Set(pins?.filter((pin) => pin.profile === profile).map((pin) => pin.value))
    return (items ?? []).flatMap((record): SharedFile[] => {
      const value = record.file.path
      if (
        !value ||
        pinned.has(value) ||
        kept.has(artifactID(profile, value)) ||
        record.file.missing ||
        record.file.roomFile ||
        record.file.mime === 'inode/directory'
      )
        return []
      if (
        words &&
        ![record.file.name, record.title, value].some((text) => text.toLocaleLowerCase().includes(words))
      )
        return []
      return [
        {
          value,
          link: !!record.link || record.file.mime === 'text/uri-list',
          name: record.file.name,
          sid: record.sid,
          title: record.title,
        },
      ]
    })
  }, [items, own, words, hidden, pins, profile])
  return (
    <div className="shared-files">
      <input
        className="field"
        type="search"
        value={query}
        placeholder={uiText('Find a file or link')}
        aria-label={uiText('Find a file or link')}
        onChange={(e) => search(e.target.value)}
      />
      {checking && (
        <small role="status">
          <Spinner size={13} /> {uiText('Checking chats…')}
        </small>
      )}
      {error && (
        <p className="error" role="alert">
          {errorWords(error)}{' '}
          <button className="link" onClick={() => retry((n) => n + 1)}>
            {uiText('Retry')}
          </button>
        </p>
      )}
      {!checking && !error && !matches.length && (
        <small role="status">
          {words ? uiText('No matches.') : uiText('No new files or links in these chats.')}
        </small>
      )}
      {!!matches.length && (
        <div className="shared-file-list" role="group" aria-label={uiText('Shared in chat')}>
          {matches.slice(0, shown).map((file) => (
            <Row
              key={file.value}
              icon={file.link ? Link : FileText}
              current={file.value === chosen}
              detail={[bot.name, file.title].filter(Boolean).join(' · ')}
              action={() => choose(file)}
            >
              <span className="ellipsis" title={own ? file.name : file.value}>
                {file.name || file.value}
              </span>
            </Row>
          ))}
        </div>
      )}
      {matches.length > shown && (
        <small>{uiText('%d more. Search to find them.').replace('%d', String(matches.length - shown))}</small>
      )}
    </div>
  )
}
