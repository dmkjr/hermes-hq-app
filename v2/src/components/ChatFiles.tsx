import { useState } from 'react'
import { File, FolderOpen, Image } from 'lucide-react'
import { openChatFile, revealChatFile, useChatFiles } from '../chatFiles'
import { uiText } from '../shared/localization'
import type { Bot, HQFileList, HQListedFile, Thread } from '../shared/types'
import { useHQ } from '../store'
import { formatBytes } from './Message'
import { Button, Dialog, Feedback, Row, Section, useResource } from './ui'

/** What one of HQ's own Bots made, named or was sent. A file is opened by its place in the chat, never by a path. */
export function ChatFiles({ bot, t }: { bot: Bot; t: Thread }) {
  const [all, widen] = useState(!t.sid)
  const known = useChatFiles((s) => (s.sid === t.sid && s.profile === bot.id ? s.list : undefined))
  const result = useResource(
    async () => window.hq.call('hqFiles', all ? { profile: bot.id } : { profile: bot.id, sid: t.sid }),
    [bot.id, t.sid, all],
  )
  const list = result.value ?? (all ? undefined : known)
  return (
    <Dialog header className="chat-files" label={uiText('Files')}>
      <div className="dialog-body">
        <div className="segment-strip" role="group" aria-label={uiText('Files from')}>
          <button aria-pressed={!all} disabled={!t.sid} onClick={() => widen(false)}>
            {uiText('This chat')}
          </button>
          <button className="ellipsis" aria-pressed={all} onClick={() => widen(true)}>
            {uiText('All chats with %@').replace('%@', () => bot.name)}
          </button>
        </div>
        <FileList bot={bot} list={list} />
        <Feedback {...result} loading={result.loading && !list} />
      </div>
    </Dialog>
  )
}

/** Every file of one Bot, as a page of its own. */
export function BotFiles({ bot }: { bot: Bot }) {
  const result = useResource(() => window.hq.call('hqFiles', { profile: bot.id }), [bot.id])
  return (
    <div className="chat-files">
      <FileList bot={bot} list={result.value} />
      <Feedback {...result} loading={result.loading && !result.value} />
    </div>
  )
}

function FileList({ bot, list }: { bot: Bot; list?: HQFileList }) {
  const chat = useHQ((s) => s.key)
  const language = useHQ((s) => s.prefs.language)
  const timezone = useHQ((s) => s.prefs.timezone)
  const stamp = new Intl.DateTimeFormat(language || undefined, {
    timeZone: timezone || undefined,
    dateStyle: 'medium',
  })
  const from = (file: HQListedFile) =>
    file.kind === 'made'
      ? uiText('Made by %@').replace('%@', () => bot.name)
      : file.kind === 'sent'
        ? uiText('Sent by you')
        : uiText('Shared by %@').replace('%@', () => bot.name)
  const detail = (file: HQListedFile) =>
    [
      from(file),
      file.at && stamp.format(file.at),
      file.state === 'missing'
        ? uiText('No longer there')
        : file.state === 'tooLarge'
          ? uiText('Larger than 20 MB')
          : formatBytes(file.size),
    ]
      .filter(Boolean)
      .join(' · ')
  if (!list) return null
  if (!list.files.length)
    return (
      <p className="session-index-note" role="status">
        {uiText('Files %@ makes or you send appear here.').replace('%@', () => bot.name)}
      </p>
    )
  return (
    <>
    <Section>
      {list.files.map((file) => (
        <div className="chat-file" key={file.sid + file.id}>
          <Row
            icon={file.picture ? Image : File}
            detail={detail(file)}
            // A file over the limit is not shown here, but its place still opens.
            action={
              file.state === 'ok'
                ? () => openChatFile(bot.id, file, chat)
                : file.state === 'tooLarge'
                  ? () => revealChatFile(bot.id, file)
                  : undefined
            }
            right={<></>}
          >
            {file.name}
          </Row>
          {file.state !== 'missing' && (
            <Button
              plain
              size={15}
              icon={FolderOpen}
              label={uiText('Show in Finder') + ': ' + file.name}
              onClick={() => revealChatFile(bot.id, file)}
            />
          )}
        </div>
      ))}
    </Section>
      {list.more && <p className="session-index-note">{uiText('Only the newest 200 files are shown.')}</p>}
    </>
  )
}
