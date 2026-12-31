import { uiText } from '../shared/localization'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Bot } from '../shared/types'
import { isHQ } from '../shared/availability'
import { useHQ } from '../store'
import { Dialog, Feedback, Row, Section, useResource } from './ui'
import { Face } from './Face'
import './compareBots.css'

const enabled = (items?: { name: string; enabled?: boolean }[]) =>
  items
    ?.filter((s) => s.enabled !== false)
    .map((s) => s.name)
    .sort()

async function inspect(id: string) {
  const [profile, projects] = await Promise.all([
    window.hq.rpc(id, 'profiles.describe', { name: id }),
    window.hq.rpc(id, 'projects.list', {}).catch(() => undefined),
  ])
  if (profile.name !== id) throw new Error('This Bot changed. Choose it again.')
  // Keep comparison strictly read-only. Never copy instructions or request file access.
  const folders = projects?.projects
    .filter((p) => !p.archived)
    .flatMap((p) => [p.primary_path, ...(p.folders ?? []).map((f) => f.path)])
    .filter((f): f is string => !!f)
  return {
    model: profile.model?.default,
    provider: profile.model?.provider,
    skills: enabled(profile.skills),
    tools: enabled(profile.toolsets),
    servers: enabled(profile.mcp_servers),
    folders: folders && [...new Set(folders)].sort(),
  }
}

function Values({ items }: { items?: string[] }) {
  if (!items) return <>{uiText("Unavailable")}</>
  if (!items.length) return <>{uiText("None")}</>
  return (
    <ul>
      {items.map((text, i) => (
        <li key={i}>{text}</li>
      ))}
    </ul>
  )
}
function Comparison({ bots, back }: { bots: [Bot, Bot]; back: () => void }) {
  const hq = useHQ((s) => isHQ(s.host))
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => ref.current?.focus(), [])
  const result = useResource(
    () => Promise.all(bots.map((b) => inspect(b.id))),
    bots.map((b) => b.id),
  )
  const rows = [
    ['Skills', 'skills'],
    ['Toolsets', 'tools'],
    ['Servers', 'servers'],
    ['Project folders', 'folders'],
  ] as const
  const info = result.value
  return (
    <>
      <button ref={ref} className="link" onClick={back}>
        {uiText("Choose another Bot")}
      </button>
      <Feedback {...result} />
      {info && (
        <table aria-label={uiText("Bot profiles")}>
          <thead>
            <tr>
              <th scope="col">{uiText("Profile")}</th>
              {bots.map((bot) => (
                <th key={bot.id} scope="col">
                  <Face bot={bot} size={32} still />
                  {bot.name}
                  <small>@{bot.id}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{uiText("Description")}</th>
              {bots.map((bot) => (
                <td key={bot.id}>{bot.description || uiText("None")}</td>
              ))}
            </tr>
            <tr>
              <th scope="row">{uiText("Model")}</th>
              {bots.map((bot, i) => (
                <td key={bot.id}>
                  {info[i].model || bot.model || uiText("Default")}
                  {!hq && <small>{info[i].provider || bot.provider}</small>}
                </td>
              ))}
            </tr>
            {rows.map(([label, key]) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                {bots.map((bot, i) => (
                  <td key={bot.id}>
                    <Values items={info[i][key]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="hint">
        Only enabled skills, toolsets and servers are listed. Editing a display name keeps the same handle and
        conversations.
      </p>
    </>
  )
}
export function CompareBots({ owner }: { owner: Bot }) {
  const bots = useHQ((s) => s.bots)
  const target = useHQ((s) => s.target)
  const [query, type] = useState('')
  const [id, choose] = useState('')
  const candidates = bots.filter((bot) => bot.id !== owner.id && !bot.members && !bot.hidden)
  const other = candidates.find((bot) => bot.id === id)
  const term = query.trim().toLowerCase()
  const matches = candidates.filter((bot) =>
    [bot.name, '@' + bot.id, bot.description, bot.model, bot.provider].some((s) =>
      s?.toLowerCase().includes(term),
    ),
  )
  const exactHandle = matches.find((bot) => '@' + bot.id.toLowerCase() === term)
  const repeated = candidates.some((bot) => bot.name.toLowerCase() === owner.name.toLowerCase())
  const search = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (!other) {
      choose('')
      search.current?.focus()
    }
  }, [other?.id])
  if ((target && target !== owner.id) || owner.members)
    return (
      <Dialog label={uiText("Compare Bots")} header>
        <div className="dialog-body" role="alert">{uiText("This Bot is no longer available. Choose another Bot.")}</div>
      </Dialog>
    )
  return (
    <Dialog label={uiText("Compare Bots")} className="compare-bots" header>
      <div className="dialog-body">
        {other ? (
          <Comparison key={other.id} bots={[owner, other]} back={() => choose('')} />
        ) : (
          <>
            <label className="field-label" htmlFor="bot-comparison-search">
              {uiText("Compare")} {owner.name}{repeated ? ' (@' + owner.id + ')' : ''} with
            </label>
            <input
              className="field"
              id="bot-comparison-search"
              data-focus
              type="search"
              ref={search}
              placeholder={uiText("Search Bots, handles or models")}
              value={query}
              onChange={(e) => type(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && (exactHandle || matches.length === 1)) {
                  e.preventDefault()
                  choose((exactHandle ?? matches[0]).id)
                }
              }}
            />
            {matches.length ? (
              <Section title={uiText("On this gateway")}>
                {matches.map((bot) => (
                  <Row key={bot.id} action={() => choose(bot.id)} detail={'@' + bot.id}>
                    <span className="comparison-name">
                      <Face bot={bot} still size={24} />
                      {bot.name}
                    </span>
                  </Row>
                ))}
              </Section>
            ) : (
              <p role="status">
                {candidates.length ? uiText("No matching Bots.") : 'There are no other visible Bots on this gateway.'}
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
