import { useState } from 'react'
import { flushSync } from 'react-dom'
import { errorWords } from '../shared/errorWords'
import { projectNameLimit } from '../shared/hqProjects'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { projectKey } from '../shared/projectChats'
import type { Bot } from '../shared/types'
import { changeSessionDraft, get, modal, toast, useHQ } from '../store'
import { NewProjectLook, saveNewLook } from './ProjectIconPicker'
import { projectsChanged } from './SavedProjects'
import { Dialog, Section } from './ui'

/** A project of HQ's own Bots is a name that keeps chats together. It has no folder and is there for every Bot. */
export function NewHQProject({ bot }: { bot: Bot }) {
  // Asked from a new chat, that chat then starts in it.
  const [draft] = useState(() => (get().target === 'draft' ? get().key : undefined))
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const [name, type] = useState('')
  const [look, dress] = useState<Record<string, unknown>>({})
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const ready = !!name.trim() && !busy && !readOnly
  async function save() {
    if (!ready) return
    wait(true)
    fail('')
    try {
      const item = await window.hq.call('createProject', { profile: bot.id, name: name.trim() })
      const key = projectKey(item, bot.id)
      saveNewLook(key, look)
      projectsChanged()
      flushSync(() => modal())
      const thread = draft ? get().threads[draft] : undefined
      if (draft && get().key === draft && thread && !thread.sid)
        changeSessionDraft(draft, thread.profile, { id: item.id, name: item.name, key })
      else toast(uiText('Created %@').replace('%@', () => item.name))
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  const close = () => {
    if (!busy) modal()
  }
  return (
    <Dialog
      header
      onClose={close}
      label={uiText('New project')}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={close}>
            {uiText('Cancel')}
          </button>
          <button className="primary" disabled={!ready} onClick={() => void save()}>
            {uiText('Create')}
          </button>
        </>
      }
    >
      <div className="dialog-body move-project">
        <input
          className="field"
          data-focus
          aria-label={uiText('Project name')}
          placeholder={uiText('Project name')}
          value={name}
          maxLength={projectNameLimit}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save()
          }}
        />
        <Section>
          <NewProjectLook name={name} draft={{ look, change: dress }} />
        </Section>
        <p>{uiText('Keeps related chats together. All your Bots can use it.')}</p>
        {error && (
          <p role="alert" className="error">
            {errorWords(error)}
          </p>
        )}
      </div>
    </Dialog>
  )
}
