import { computerWords } from '../computerText'
import { isHQ } from '../shared/availability'
import { thisComputer } from '../shared/computer'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useEffect, useRef, useState } from 'react'
import { groupPhotoLimit, type GroupCapabilities } from '../shared/appGroups'
import { handleIssue, suggestHandle } from '../shared/botHandle'
import { groupRoster, saveGroupMembers } from '../groupMembers'
import { centeredPortrait, groupPhoto, squareAvatar, type PortraitFrame } from '../avatar'
import { Camera, Check, Plus, Search, Shuffle, Undo2, Users, Play, Pause } from 'lucide-react'
import { errorText, localMemberProfile } from '../shared/identity'
import { localMainBot } from '../shared/mainBot'
import { shapes, swatches, type Bot } from '../shared/types'
import {
  placedRoom,
  setGroupPhoto,
  editBot,
  patchBot,
  savedPortrait,
  changeBotHandle,
  removeBot,
  get,
  loadRoster,
  modal,
  pref,
  selectBot,
  set,
  syncGroups,
  toast,
  toggle,
  useHQ,
} from '../store'
import { Face } from './Face'
import { GroupFace } from './Sidebar'
import { FaceParts, FaceThemes, PhotoColorNote } from './FaceChoices'
import { defaultHead, rollHead, type Head } from '../hq/heads/head'
import { headInk } from '../hq/heads/render'
import { Button, Dialog, Feedback, Spinner, useResource } from './ui'

export function BotEditor({ bot, source, faceOnly = false }: { bot?: Bot; source?: Bot; faceOnly?: boolean }) {
  const claw = useHQ((s) => s.host?.engine === 'openclaw')
  const hq = useHQ((s) => isHQ(s.host))
  const readOnly = useHQ((s) => !!s.host?.readOnly) && !claw
  const target = useHQ((s) => s.target)
  const managed = useHQ(s => !!s.host?.clawCatalogs?.identity && !s.host.readOnly)
  const lockedIdentity = claw && !managed
  // Hold the original face and revision for this draft, even as the roster polls.
  const [seed] = useState(bot ?? source)
  const [draft, setDraft] = useState<Head | 'basic' | 'reset' | undefined>()
  const [round, moreIdeas] = useState(0)
  const [handle, changeHandle] = useState<string>()
  const [description, describe] = useState(seed?.description ?? '')
  const [retry, retrySave] = useState<{
    id: string
    step: 'photo' | 'appearance'
    data?: string | null
    headRevision?: number
  }>()
  // A partial save is protected while Retry is on screen. Dismissing it
  // returns ownership to the next roster read, including edits from iOS.
  useEffect(() => {
    if (!retry) return
    return () => {
      if (get().bots.find(row => row.id === retry.id)?.pendingSave === retry.step)
        patchBot(retry.id, { pendingSave: undefined, avatarChecked: false })
    }
  }, [retry])
  const [file, framePhoto] = useState<File>()
  const [frame, position] = useState<PortraitFrame>(centeredPortrait)
  const request = useRef(0)
  const bots = useHQ((s) => s.bots),
    section = useHQ((s) => s.sectionName)
  const [name, type] = useState(bot?.name ?? (source ? source.name.slice(0, 73) + ' (copy)' : ''))
  const [shape, chooseShape] = useState(seed?.shape ?? 'blob')
  const [color, chooseColor] = useState(seed?.color ?? swatches.White)
  const [custom, customize] = useState(false)
  const [busy, saving] = useState(false),
    [error, fail] = useState('')
  const ids = bots.map((b) => b.id)
  const id = retry?.id ?? bot?.id ?? handle ?? suggestHandle(name.trim(), ids, source?.id)
  const main = useHQ((s) => !!bot && localMainBot(s) === bot.id)
  const initial = defaultHead(id, main)
  const original = seed?.usesDefaultFace && seed.head ? { ...seed.head, accentDot: main } : seed?.head
  const current = draft ?? (seed ? (original ?? 'basic') : initial)
  const head = current === 'basic' ? undefined : current === 'reset' ? initial : current
  const handleError =
    bot || retry || (!name.trim() && handle === undefined) ? undefined : handleIssue(id, ids)
  const picker = useRef<HTMLInputElement>(null)
  const stage = useRef<HTMLFieldSetElement>(null)
  const [photo, choosePhoto] = useState<string | null>()
  const [reading, decode] = useState(false)
  const [moving, preview] = useState(false)
  const [undo, remember] = useState<{
    shape: string
    color: string
    photo?: string | null
    custom: boolean
    draft: typeof draft
    file?: File
    frame: PortraitFrame
  }>()
  useEffect(() => {
    if (!moving) return
    const stop = window.setTimeout(() => preview(false), 4000)
    return () => window.clearTimeout(stop)
  }, [moving])
  useEffect(() => {
    if (file && stage.current) stage.current.scrollTop = 0
  }, [file])
  function snapshot() {
    remember({ shape, color, photo, custom, file, frame, draft })
  }
  function restore() {
    if (!undo) return
    chooseColor(undo.color)
    setDraft(undo.draft)
    chooseShape(undo.shape)
    choosePhoto(undo.photo)
    framePhoto(undo.file)
    position(undo.frame)
    customize(undo.custom)
    remember(undefined)
    preview(false)
  }
  function selectFace(next: Head | 'basic' | 'reset') {
    snapshot()
    setDraft(next)
    customize(true)
    framePhoto(undefined)
    choosePhoto(null)
  }
  function selectColor(next: Head) {
    snapshot()
    setDraft(next)
    customize(true)
    // Color is also the chat accent; the existing picture stays above the face.
  }
  function shuffle() {
    if (head) {
      selectFace(rollHead(Math.random, head.theme))
      moreIdeas((n) => n + 1)
      return
    }
    snapshot()
    const others = shapes.filter((s) => s !== shape)
    const colors = Object.values(swatches).filter((c) => c !== color)
    choosePhoto(null)
    chooseShape(others[Math.floor(Math.random() * others.length)])
    chooseColor(colors[Math.floor(Math.random() * colors.length)])
    customize(true)
  }
  const image = photo === undefined ? (bot ?? source)?.image : photo || undefined
  const photoData = photo === null && !bot?.photo ? undefined : photo
  async function adjust(next: PortraitFrame) {
    if (!file) return
    const ticket = ++request.current
    position(next)
    decode(true)
    try {
      const data = await squareAvatar(file, 384, next)
      if (ticket === request.current) choosePhoto(data)
    } catch (e) {
      if (ticket === request.current) fail(errorText(e))
    } finally {
      if (ticket === request.current) decode(false)
    }
  }
  const pick = async (file?: File) => {
    if (!file) return
    fail('')
    decode(true)
    try {
      const data = await squareAvatar(file)
      snapshot()
      framePhoto(file)
      position(centeredPortrait)
      preview(false)
      choosePhoto(data)
    } catch (e) {
      fail(errorText(e))
    } finally {
      decode(false)
    }
  }
  const save = async () => {
    if (!name.trim() || busy || reading || handleError || readOnly) return
    saving(true)
    fail('')
    try {
      let profile = bot?.id ?? retry?.id
      let pending: Bot['pendingSave']
      let staged = retry ? retry.data : photoData
      let revision = retry?.headRevision ?? (bot ? (seed?.headRevision ?? 0) : undefined)
      const appearance = head
        ? { head: current === 'reset' ? null : head, color: headInk(head) }
        : { head: null, shape, color }
      // The gateway merges these fields with a fresh profile. A face-only
      // edit must never restore text from the roster that opened the dialog.
      const changes = {
        ...(!faceOnly && (!bot || name.trim() !== seed?.name) ? { name: name.trim() } : {}),
        ...(!faceOnly && (!bot || description.trim() !== (seed?.description ?? '')) ? { description: description.trim() } : {}),
        ...(staged !== undefined ? { photoData: staged } : {}),
        ...(!bot || custom
          ? { ...appearance, headRevision: revision, ...(photo === undefined ? { preservePhoto: true } : {}) }
          : !head && color !== seed?.color
            ? { color }
            : {}),
      }
      if (profile && retry?.step === 'photo') {
        const updated = await window.hq.call('photo', { profile, data: retry.data ?? null })
        savedPortrait(profile)
        patchBot(profile, {
          hasAvatar: updated.hasAvatar,
          photo: updated.photo,
          image: updated.image,
          avatarRevision: updated.avatarRevision,
          avatarChecked: !!updated.image,
          head: updated.head,
          usesDefaultFace: updated.usesDefaultFace,
          headRevision: updated.headRevision,
          pendingSave: undefined,
        })
      } else if (profile) {
        if (Object.keys(changes).length) pending = await editBot(profile, changes)
      } else {
        const created = await window.hq.call('create', {
          id,
          name: name.trim(),
          description: description.trim(),
          shape,
          color: head ? headInk(head) : color,
          head: head ?? null,
          section: section ?? source?.section,
          photoData: photo === null ? null : photo || undefined,
          cloneFrom: source?.id,
        })
        pending = created.pendingSave
        if (pending) staged = created.image ?? photoData
        revision = created.headRevision
        profile = created.id
        set((state) => ({ bots: [...state.bots.filter((b) => b.id !== created.id), created] }))
      }
      if (pending) {
        retrySave({ id: profile, step: pending, data: staged, headRevision: revision })
        fail(
          pending === 'photo'
            ? 'Profile saved. Retry the photo without changing the profile.'
            : 'Bot created. Retry saving the appearance to finish.',
        )
        return
      }
      if (bot) modal()
      else await selectBot(profile)
    } catch (e) {
      fail(errorText(e))
      if (!bot || custom) void loadRoster('poll')
    } finally {
      saving(false)
    }
  }
  const title = faceOnly ? 'Edit Face' : bot ? 'Edit Bot' : source ? 'Duplicate Bot' : 'Create new Bot'
  if (seed && target && target !== seed.id) return <UnavailableBot title={title} />
  return (
    <Dialog
      header
      label={title}
      className="bot-editor"
      onClose={() => {
        if (!busy) modal()
      }}
      footer={
        <>
          {readOnly ? (
            <p className="bot-handle">{uiText("This gateway is read-only.")}</p>
          ) : error ? (
            <p className="error" role="alert">
              {errorWords(error)}
            </p>
          ) : (
            photoData === null && (
              <p className="bot-handle" role="status">
                Saving this face will remove the current Bot photo.
              </p>
            )
          )}
          <button className="secondary" disabled={busy} onClick={() => modal()}>
            {uiText("Cancel")}
          </button>
          <button
            className="primary"
            disabled={readOnly || !name.trim() || busy || reading || !!handleError}
            onClick={() => void save()}
          >
            {busy ? (
              <Spinner />
            ) : retry?.step === 'photo' ? (
              'Retry photo'
            ) : retry ? (
              'Retry appearance'
            ) : bot ? (
              uiText("Save")
            ) : source ? (
              'Duplicate'
            ) : (
              uiText("Create")
            )}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        <fieldset ref={stage} className="face-stage" disabled={lockedIdentity || readOnly || busy || !!retry}>
          <button
            type="button"
            className="face-preview"
            data-focus={faceOnly || undefined}
            title={uiText("Upload a photo")}
            aria-label={uiText("Upload a Bot photo")}
            disabled={busy || reading}
            onClick={() => picker.current?.click()}
          >
            <Face bot={{ color, shape, image, head }} size={108} front working={moving} />
            <span>{reading ? <Spinner /> : <Camera size={14} />}</span>
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              if (!lockedIdentity && !readOnly && !busy && !retry) void pick(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {photo && file && (
            <div className="portrait-frame">
              {(['zoom', 'x', 'y'] as const).map((key) => (
                <label key={key}>
                  {key === 'zoom' ? 'Zoom' : key === 'x' ? 'Horizontal' : 'Vertical'}
                  <input
                    type="range"
                    min={key === 'zoom' ? 1 : 0}
                    max={key === 'zoom' ? 4 : 100}
                    step={key === 'zoom' ? 0.05 : 1}
                    value={frame[key]}
                    onChange={(e) => void adjust({ ...frame, [key]: e.currentTarget.valueAsNumber })}
                  />
                </label>
              ))}
              <button className="link" onClick={() => void adjust(centeredPortrait)}>
                Center photo
              </button>
            </div>
          )}
          <div className="face-tools">
            <Button icon={Shuffle} label={uiText("Shuffle face")} disabled={reading || busy} onClick={shuffle} />
            <Button
              icon={moving ? Pause : Play}
              className="motion-preview"
              label={moving ? 'Stop animation' : 'Preview animation'}
              disabled={reading || busy || !!image}
              onClick={() => preview(!moving)}
            />
            <Button
              icon={Undo2}
              label={uiText("Undo face change")}
              disabled={!undo || reading || busy}
              onClick={restore}
            />
          </div>
          <button
            type="button"
            className="link"
            disabled={busy || reading}
            onClick={() => picker.current?.click()}
          >
            {image ? uiText("Change photo") : 'Upload photo'}
          </button>
          {image && (
            <button
              className="link"
              disabled={reading}
              onClick={() => {
                snapshot()
                choosePhoto(null)
                preview(false)
              }}
            >
              {uiText("Remove photo")}
            </button>
          )}
          {bot && !image && current !== 'reset' && (
            <button type="button" className="link" disabled={reading} onClick={() => selectFace('reset')}>
              Reset face
            </button>
          )}
        </fieldset>
        <fieldset className="face-choices" disabled={readOnly || busy || !!retry}>
          {!faceOnly && <>
            <label className="field-label" htmlFor="profile-name">
              {uiText("Bot name")}
            </label>
            <input
              id="profile-name"
              className="field"
              aria-label={uiText("Bot name")}
              placeholder={uiText("Name your Bot")}
              data-focus
              value={name}
              maxLength={80}
              disabled={busy || lockedIdentity}
              onChange={(e) => type(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save()
              }}
            />
            {!bot && (
              <>
                <label className="field-label" htmlFor="profile-handle">
                  Handle
                </label>
                <input
                  id="profile-handle"
                  className="field"
                  value={!name && !handle ? '' : id}
                  maxLength={64}
                  placeholder="studio"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  aria-invalid={!!handleError}
                  aria-describedby="handle-detail"
                  onChange={(e) => changeHandle(e.currentTarget.value.replace(/^@/, '').toLowerCase())}
                />
                <small id="handle-detail" className={handleError ? 'error' : 'field-label'}>
                  {handleError || 'Use this handle for mentions. It stays with this Bot.'}
                </small>
              </>
            )}
            <label className="field-label" htmlFor="bot-description">
              {uiText("Description")}
            </label>
            <input
              className="field"
              id="bot-description"
              value={description}
              maxLength={1000}
              onChange={(e) => describe(e.currentTarget.value)}
            />
          </>}
          <fieldset className="face-options" disabled={reading}>
            <FaceThemes
              head={head ?? initial}
              basic={{ shape, color, selected: !head }}
              photo={!!image}
              disabled={lockedIdentity && !!image}
              choose={selectFace}
              useBasic={() => {
                if (head || image) selectFace('basic')
              }}
            />
            {head ? (
              <FaceParts
                head={head}
                choose={selectFace}
                changeColor={selectColor}
                photo={!!image}
                colorOnly={lockedIdentity && !!image}
                profile={id}
                about={name + ' ' + description}
                round={round}
              />
            ) : (
              <>
                <div className="field-label">{uiText("Shape")}</div>
                <div className="shape-grid" role="group" aria-label={uiText("Bot shape")}>
                  {shapes.map((s) => (
                    <button
                      key={s}
                      aria-label={s + ' shape'}
                      title={s}
                      aria-pressed={s === shape && !image}
                      disabled={busy || reading || (lockedIdentity && !!image)}
                      onClick={() => {
                        selectFace('basic')
                        chooseShape(s)
                      }}
                    >
                      <Face bot={{ shape: s, color }} size={31} still front />
                    </button>
                  ))}
                </div>
                <div className="field-label">{uiText("Color")}</div>
                <div className="swatch-grid" role="group" aria-label={uiText("Bot color")}>
                  {Object.entries(swatches).map(([label, value]) => (
                    <button
                      key={label}
                      title={label}
                      aria-label={label}
                      aria-pressed={color.toLowerCase() === value}
                      disabled={busy || reading}
                      onClick={() => {
                        snapshot()
                        chooseColor(value)
                        customize(true)
                      }}
                      style={{ background: value }}
                    />
                  ))}
                </div>
                {image && <PhotoColorNote />}
              </>
            )}
          </fieldset>
        </fieldset>
        {bot && claw && (
          <p className="bot-handle">
            {!hq && (managed ? 'Name and photo are shared on OpenClaw. ' : 'Changing the shared name or photo requires management access. ')}{hq ? uiText('This Bot’s name, photo and face are kept on this Mac.') : computerWords('Description and face styling stay on this Mac.')}
          </p>
        )}
        {bot && !claw && !faceOnly && (
          <div className="bot-operations">
            <span className="ellipsis">@{bot.id}</span>
            <button className="link" disabled={readOnly || busy || reading} onClick={() => modal('duplicateBot', bot.id)}>
              Duplicate Bot…
            </button>
            {!bot.primary && bot.id !== 'default' && (
              <>
                <button
                  className="link"
                  disabled={readOnly || busy || reading || !!retry}
                  onClick={() => {
                    if (
                      custom ||
                      name !== bot.name ||
                      description !== (bot.description ?? '') ||
                      shape !== bot.shape ||
                      color !== bot.color ||
                      photo !== undefined ||
                      file
                    )
                      return fail('Save or discard appearance and name edits before changing the handle.')
                    modal('changeBotHandle', bot.id)
                  }}
                >
                  Change handle…
                </button>
                <button
                  className="link danger"
                  disabled={readOnly || busy || reading}
                  onClick={() => modal('deleteBot', bot.id)}
                >
                  Delete Bot…
                </button>
              </>
            )}
          </div>
        )}
        {source && (
          <p className="bot-handle">
            Copies settings, instructions, memory and skills from @{source.id}. Chats and messaging channels
            stay with the original.
          </p>
        )}
        {!bot && name.trim() && <p className="bot-handle">Creates @{id} with shared Hermes sign-in</p>}
      </div>
    </Dialog>
  )
}
function UnavailableBot({title}:{title:string}) {
  return <Dialog header label={title}>
    <div className="dialog-body" role="alert">{uiText("This Bot is no longer available. Choose a Bot again.")}</div>
  </Dialog>
}
// A closed room has no live thread in the renderer. Check its current
// membership and requests before invalidating this Bot’s handle.
async function checkMemberWork(bot: Bot) {
  const { bots, modal: dialog, target } = get()
  const groups = bots.filter(group => group.members?.includes(bot.id))
  await Promise.all(groups.map(async group => {
    const room_id = group.id.slice(5)
    const { room, driver_status: driver } = await window.hq.rpc('default', 'groups.state', { room_id })
    if (!room || room.room_id !== room_id) throw Error('Refresh ' + group.name + ' before continuing.')
    const member = room.members.find(m => localMemberProfile(m) === bot.id)
    if (!member || room.disbanded_at) return
    if (driver?.working || driver?.blocked || driver?.pending_actions?.length)
      throw Error('Finish pending replies and requests in ' + room.name + ' first.')
  }))
  const current = get()
  if (current.modal !== dialog || current.target !== target ||
      !current.bots.some(b => b.id === bot.id && b.name === bot.name && !b.primary && !b.members))
    throw Error('This Bot changed. Reopen it before continuing.')
}

export function ChangeBotHandle({bot}:{bot:Bot}) {
  const [next, setNext] = useState('')
  const [confirmation, confirm] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const bots = useHQ(s=>s.bots)
  const readOnly = useHQ(s=>s.host?.readOnly)
  const target = useHQ(s=>s.target)
  const [opened] = useState(bot)
  if ((target && target !== bot.id) || bot.name !== opened.name || bot.primary || bot.id === 'default')
    return <UnavailableBot title={uiText("Change handle")} />
  const issue = next && handleIssue(next, bots.map(b=>b.id))
  const disabled = busy || !!readOnly || !next || !!issue || confirmation !== bot.id
  async function submit() {
    if (disabled) return
    wait(true)
    fail('')
    try { await checkMemberWork(bot); await changeBotHandle(bot,confirmation,next) }
    catch (e) { fail(errorText(e)); wait(false) }
  }
  return <Dialog header label={'Change handle for '+bot.name} onClose={()=>{if(!busy)modal()}} footer={<>
    <button className="secondary" disabled={busy} onClick={()=>modal()}>{uiText("Cancel")}</button>
    <button className="primary" disabled={disabled} onClick={()=>void submit()}>{busy?'Changing…':uiText("Change handle")}</button>
  </>}>
    <div className="dialog-body">
      <p>Hermes may stop this Bot’s gateway while it changes @{bot.id}. Chats and jobs stay with the Bot. Update any scripts that use the old handle.</p>
      <p className="hint">{uiText("Pins and text drafts follow this Bot. Saved website sessions and local caches stay separate.")}</p>
      <label className="field-label" htmlFor="new-handle">{uiText("New handle")}</label>
      <input className="field" id="new-handle" data-focus value={next} maxLength={64} autoComplete="off" spellCheck={false}
        aria-invalid={!!issue} aria-describedby={issue?'handle-issue':undefined} disabled={busy}
        onChange={e=>{setNext(e.currentTarget.value);fail('')}}/>
      {issue && <p className="error" id="handle-issue" role="alert">{issue}</p>}
      <label className="field-label" htmlFor="old-handle">{uiText("Type")} {bot.id} to confirm</label>
      <input className="field" id="old-handle" value={confirmation} autoComplete="off" spellCheck={false} disabled={busy}
        onChange={e=>confirm(e.currentTarget.value)}/>
      {error && <p className="error" role="alert">{errorWords(error)}</p>}
    </div>
  </Dialog>
}

/** The groups a Bot leaves when it is deleted, for the question. */
export function groupsLeftText(groups:string[]){
 return !groups.length?''
  :groups.length===1?uiText('It leaves the group chat “%@”.').replace('%@',()=>groups[0])
  :uiText('It leaves its %@ group chats.').replace('%@',String(groups.length))
}
export function DeleteBot({bot}:{bot:Bot}){
 const [confirmation,type]=useState('')
 const [busy,wait]=useState(false)
 const [error,fail]=useState('')
 const [opened]=useState(bot)
 const target=useHQ(s=>s.target)
 const readOnly=useHQ(s=>s.host?.readOnly)
 const host=useHQ(s=>s.host?.gatewayName||uiText(thisComputer(s.host?.platform)))
 const leaves=useHQ(s=>groupsLeftText(s.bots.filter(b=>b.members?.includes(bot.id)).map(b=>b.name)))
 if((target&&target!==bot.id)||bot.name!==opened.name||bot.primary||bot.id==='default')
   return <UnavailableBot title={uiText("Delete Bot")}/>
 const disabled=busy||!!readOnly||confirmation!==bot.id
 const cancel=()=>{if(!busy)modal()}
 const submit=async()=>{
   if(disabled)return
   wait(true)
   try{await checkMemberWork(bot);await removeBot(bot,confirmation)}
   catch(e){fail(errorText(e));wait(false)}
 }
 return <Dialog header label={'Delete '+bot.name+'?'} onClose={cancel} footer={<>
   <button className="secondary" disabled={busy} onClick={cancel}>{uiText("Cancel")}</button>
   <button className="primary" disabled={disabled} onClick={()=>void submit()}>{busy?<Spinner/>:uiText("Delete Bot")}</button>
 </>}>
   <div className="dialog-body">
     <p>{uiText('%@’s memory, skills, settings and chats are deleted from %h.').replace('%h',()=>host).replace('%@',()=>bot.name)}{leaves&&' '+leaves} {uiText('This can’t be undone.')}</p>
     <p className="hint">{uiText('This device also loses its drafts and website data for this Bot.')}</p>
     <label htmlFor="delete-confirm" className="field-label">{uiText("Type")} {bot.id} to confirm</label>
     <input className="field" id="delete-confirm" data-focus value={confirmation} autoComplete="off" spellCheck={false} disabled={busy} onChange={e=>type(e.currentTarget.value)}/>
     {error&&<p role="alert" className="error">{errorWords(error)}</p>}
   </div>
 </Dialog>
}
export function SectionEditor() {
  const old = useHQ((s) => s.sectionName)
  const target = useHQ((s) => s.target)
  const bots = useHQ((s) => s.bots)
  const sections = useHQ((s) => s.prefs.sections)
  const [name, type] = useState(old || '')
  const [error, fail] = useState(''),
    [busy, saving] = useState(false)
  // A rename that stopped halfway has already given some Bots the new name.
  const started = useRef('')
  const valid = name.trim() && name.trim() !== old
  const change = async () => {
    if (!valid || busy) return
    const title = name.trim()
    const groups = [
      ...new Set([...sections, ...bots.map((b) => b.section), 'Hidden Bots', 'Group chats']),
    ]
    if (groups.some((x) => x.toLocaleLowerCase() === title.toLocaleLowerCase() && x !== old && x !== started.current))
      return fail('This section already exists.')
    const reserved = old?.toLocaleLowerCase() === title.toLocaleLowerCase() ? undefined
      : ['Unassigned', 'Hidden', 'Pinned'].find((x) => x.toLocaleLowerCase() === title.toLocaleLowerCase())
    if (reserved)
      return fail(uiText('“%@” is already a heading in the Bots list. Choose another name.').replace('%@', () => reserved))
    saving(true)
    const named = () => {
      const now = get().prefs
      const sections = groups.filter((g) => !['Hidden Bots', 'Group chats'].includes(g))
      pref({
        sections: [...new Set(old ? sections.map((s) => (s === old ? title : s)) : [...sections, title])],
        collapsed: [...new Set(now.collapsed.map((v) => (v === old ? title : v)))],
      })
    }
    try {
      if (target) await editBot(target, { section: title, hidden: false })
      if (old) {
        for (const b of bots.filter((b) => b.section === old)) {
          await editBot(b.id, { section: title, sectionFrom: old })
          if (!started.current) named()
          started.current = title
        }
        if (get().linkedBots?.some((source) => source.bots.some((b) => b.section === old))) {
          const { sources } = await window.hq.call('linkedBots', { section: { from: old, to: title } })
          set({ linkedBots: sources })
        }
      }
      named()
      modal()
    } catch (e) {
      fail(errorText(e))
    } finally {
      saving(false)
    }
  }
  return (
    <Dialog
      label={old ? uiText("Rename section") : uiText("New section")}
      header
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={() => modal()}>
            {uiText("Cancel")}
          </button>
          <button className="primary" disabled={busy || !valid} onClick={() => void change()}>
            {busy ? <Spinner /> : old ? uiText("Save") : uiText("Create")}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        <input
          data-focus
          className="field"
          aria-label={uiText("Section name")}
          placeholder={uiText("Name your section")}
          value={name}
          maxLength={60}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void change()
          }}
        />
        {error && (
          <p className="error" role="alert">
            {errorWords(error)}
          </p>
        )}
      </div>
    </Dialog>
  )
}
export function GroupEditor({ existing }: { existing?: Bot }) {
  // Hold the roster the user saw. A poll must never advance the revision
  // underneath their selection or substitute the current conversation.
  const [opened] = useState(existing)
  const target = useHQ((s) => s.target)
  const readOnly = useHQ((s) => !!s.host?.readOnly || s.status !== 'online')
  const profiles = useHQ((s) => s.bots).filter(
    (b) => !b.members && (!b.hidden || opened?.members?.includes(b.id)),
  )
  const [name, type] = useState(existing?.name ?? ''),
    [query, search] = useState('')
  const [picked, choose] = useState<string[]>(
    () => existing?.members ?? profiles.filter((b) => b.id === (get().target ?? get().active)).map((b) => b.id),
  )
  const [error, fail] = useState(''),
    [busy, saving] = useState(false)
  const [photo, setPhoto] = useState<string>()
  const [reading, read] = useState(false)
  const chosen = profiles.filter((b) => picked.includes(b.id))
  const photoInput = useRef<HTMLInputElement>(null)
  const pickPhoto = async (file?: File) => {
    if (!file) return
    read(true)
    fail('')
    try { setPhoto(await groupPhoto(file, groupPhotoLimit)) }
    catch (e) { fail(uiText(errorText(e))) }
    finally { read(false); if (photoInput.current) photoInput.current.value = '' }
  }
  const [room_id] = useState(() => existing?.id.slice(5) ?? crypto.randomUUID())
  const [eventId] = useState(() => crypto.randomUUID())
  const capabilities = useResource(() => window.hq.rpc('default', 'groups.capabilities', {}), [])
  const data:GroupCapabilities|undefined = capabilities.value
  const seated = (profile: string) =>
    !!data?.driver && (!data.seatable_profiles || data.seatable_profiles.includes(profile))
  const appRun=opened?.appRoom??(!!data?.appGroups&&(!data.driver||!data.methods?.includes('groups.create')||picked.some(p=>!seated(p))))
  const available=(id:string)=>seated(id)||!!opened?.appRoom||(!opened&&!!data?.appGroups)
  const missing=picked.filter(p=>!profiles.some(b=>b.id===p))
  const stale=opened&&(!opened.localRoom||target!==opened.id||existing?.id!==opened.id||
    opened.roomRevision==null||existing.roomRevision!==opened.roomRevision)
  const unsupported=opened&&!appRun&&data&&!data.methods?.includes('groups.members.update')
  const term=query.trim().replace(/^@/,'').toLowerCase()
  const blocked=readOnly||!!stale||!!unsupported||!data||(!appRun&&!data.driver)||!!missing.length||
    picked.some(p=>!available(p))||!name.trim()||appRun&&Array.from(name.trim()).length>64||picked.length<2||picked.length>6||busy||reading
  const submit = async () => {
    if (blocked) return
    saving(true)
    fail('')
    try {
      if (opened) {
        await saveGroupMembers(opened, picked, eventId, () => get().target === opened.id)
        if (get().target === opened.id && get().modal === 'members') modal()
        await syncGroups()
        return
      }
      const members = groupRoster(picked, profiles)
      let result
      if(appRun) result=await window.hq.call('appGroup',{action:'create',id:room_id,name:name.trim(),members:members.map(m=>m.profile),...(photo?{image:photo}:{})})
      else result = await window.hq.rpc('default', 'groups.create', { room_id, name: name.trim(), members })
      if (!result.room || result.room.disbanded_at || !appRun && result.room.room_id !== room_id)
        throw new Error('Refresh the group to check its members.')
      const bot = placedRoom(result.room)
      set((s) => ({ bots: [...s.bots.filter((b) => b.id !== bot.id), bot] }))
      // A gateway-hosted group has no shared photo. It stays on this Mac, as one set in Group info does.
      if (photo && !bot.appRoom) await setGroupPhoto(bot.id, photo).catch(toast)
      await selectBot(bot.id, undefined, true)
    } catch (e) {
      fail(errorText(e))
    } finally {
      saving(false)
    }
  }
  return (
    <Dialog
      header
      label={existing ? uiText("Edit group members") : 'Create group chat'}
      className="group-editor"
      onClose={() => { if (!busy) modal() }}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={() => modal()}>
            {uiText("Cancel")}
          </button>
          <button className="primary" disabled={blocked} onClick={() => void submit()}>
            {busy ? <Spinner /> : existing ? 'Save members' : appRun?'Create app-run group':'Create group'}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        {existing ? (
          <h3>{name}</h3>
        ) : (<>
          <div className="group-photo">
            {photo ? <img className="face photo" src={photo} alt={uiText("Group photo")} width={48} height={48} />
              : chosen.length > 1 ? <GroupFace bot={{ ...chosen[0], members: picked, image: undefined }} size={48} />
              : chosen.length ? <Face bot={chosen[0]} size={48} /> : <Users size={28} className="muted" />}
            <input hidden type="file" ref={photoInput} accept="image/png,image/jpeg,image/webp" aria-label={uiText("Group photo")}
              onChange={(e) => void pickPhoto(e.target.files?.[0])} />
            <button type="button" className="secondary" disabled={busy || reading} onClick={() => photoInput.current?.click()}>
              {photo ? uiText("Change Photo") : uiText("Add Group Photo")}
            </button>
            {photo && <button type="button" className="link" disabled={busy || reading} onClick={() => setPhoto(undefined)}>{uiText("Remove photo")}</button>}
          </div>
          <input
            data-focus
            className="field"
            placeholder={uiText("Group name")}
            maxLength={80}
            aria-label={uiText("Group name")}
            value={name}
            onChange={(e) => type(e.target.value)}
          />
        </>)}
        <div className="field-label">Choose 2 to 6 Hermes Bots · {picked.length} {uiText("selected")}</div>
        <label className="search-field">
          <Search size={15} />
          <input
            type="search"
            aria-label={uiText("Search Bots")}
            placeholder={uiText("Search Bots")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <Feedback {...capabilities} />
        {stale && <p role="alert" className="error">{uiText("This group changed. Reopen Edit group members.")}</p>}
        {unsupported && <p role="alert" className="error">{uiText("This gateway doesn’t support changing group members.")}</p>}
        {readOnly && <p className="hint">{uiText("Connect to a writable gateway to change members.")}</p>}
        {missing.map(id => <p key={id} className="hint">
          This Bot is no longer available.{' '}
          <button className="link" disabled={busy || readOnly || !!stale} onClick={() => choose(toggle(picked, id))}>
            Remove @{id} from this group
          </button>
        </p>)}
        {appRun&&<p className="hint">HQ Bot will run this group while the app is open. Each member gets a separate group session. Shared history is saved on the gateway. Attachments aren’t available.</p>}
        {appRun&&Array.from(name.trim()).length>64&&<p role="alert" className="error">{uiText("Use up to 64 characters.")}</p>}
        {data && !data.driver && !appRun && (
          <p className="hint" role="alert">
            The Hermes group service is unavailable. Start the main gateway and try again.
          </p>
        )}
        {!appRun&&data?.driver && profiles.filter((b) => seated(b.id)).length < 2 && (
          <p className="hint">{uiText("This gateway needs two available local profiles to host a group.")}</p>
        )}
        {profiles
          .filter((b) => [b.name,b.id,opened?.handles?.[b.id]].some(value => value?.toLowerCase().includes(term)))
          .map((b) => {
            const on = picked.includes(b.id)
            const alias = opened?.handles?.[b.id]
            const repeated = profiles.some(other => other.id !== b.id && other.name.toLowerCase() === b.name.toLowerCase())
            return (
              <button
                key={b.id}
                className="result"
                aria-pressed={on}
                disabled={busy || !data || readOnly || !!stale || !!unsupported || (!on && (!available(b.id) || picked.length >= 6))}
                onClick={() => choose(toggle(picked, b.id))}
              >
                <Face bot={b} />
                <span>
                  {b.name}
                  {(repeated || alias && alias !== b.id || term && !b.name.toLowerCase().includes(term)) &&
                    <small>@{b.id}{alias && alias !== b.id ? ' · @' + alias + ' in this group' : ''}</small>}
                  {data&&!available(b.id)?<small>{uiText("Unavailable on this gateway")}</small>:data&&!seated(b.id)?<small>{uiText("App-run groups")}</small>:null}
                </span>
                {on ? <Check size={17} /> : <Plus size={17} className="muted" />}
              </button>
            )
          })}
        {profiles.length < 2 && (
          <button className="secondary" onClick={() => modal('new')}>
            Create another Bot
          </button>
        )}
        {error && !stale && (
          <p className="error" role="alert">
            {errorWords(error)}
          </p>
        )}
      </div>
    </Dialog>
  )
}
