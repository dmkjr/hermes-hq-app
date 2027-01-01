import { computerWords } from '../../computerText'
import { uiText } from '../../shared/localization'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Search, X, type LucideIcon } from 'lucide-react'
import { configurationResults, fieldRoute, gatewayResults, preferenceResults } from '../../settingsSearch'
import { matchWords, words } from '../../shared/agent'
import { engineName, isOpenClaw, isRemote } from '../../shared/availability'
import { openGateways } from '../../native'
import { useFieldIndex } from './useFieldIndex'
import { modal, navigate, useHQ, type SettingsRoute } from '../../store'
import { navigationIcons } from '../NavigationIcon'
import { destinations } from '../../workspace'
import { configurationIcon } from '../SettingsIcons'
import { Button } from '../ui'
import { useSavedGateways } from '../Gateways'

export type Destination = { name: string; icon: LucideIcon; route: SettingsRoute }
type Result = { name: string; detail: string; icon: LucideIcon; open: () => void }
const resultKey = (item: Result) => JSON.stringify([item.name, item.detail])

export function SettingsFinder({
  groups,
  bot,
  profile,
  chat,
  openList,
  visit,
  children,
}: {
  groups: { name: string; items: Destination[] }[]
  bot: string
  profile: string
  chat?: import('../../shared/types').Thread
  openList: (list: 'skills' | 'connectors') => void
  visit: (route: SettingsRoute, restore: () => void) => void
  children: ReactNode
}) {
  const directory = useSavedGateways()
  const prefs = useHQ((s) => s.prefs)
  const host = useHQ((s) => s.host)
  const status = useHQ((s) => s.status)
  const [text, change] = useState('')
  const [selection, highlight] = useState('')
  const chosen = useRef('')
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const term = text.trim()
  const fields = useFieldIndex(profile, term.length > 1 && !isOpenClaw(host))
  const gateway =
    host?.gatewayName || (isOpenClaw(host) ? engineName(host) : isRemote(host) ? 'Remote gateway' : 'Local Hermes')
  const state = window.hq.utility
    ? 'Open in chat window'
    : status === 'online'
      ? 'Connected'
      : status === 'connecting'
        ? 'Connecting…'
        : 'Offline'
  const results = useMemo(() => {
    const results: Result[] = []
    if (!term) return results
    const query = words(term)
    const show = (route: SettingsRoute) => {
      const row = chosen.current
      visit(route, () => {
        change(text)
        highlight(row)
      })
    }
    function add(result: Result) {
      if (!results.some((item) => item.name === result.name && item.detail === result.detail))
        results.push(result)
    }
    const gatewayName = query.replace(/^(?:switch to |switch |open )/, '').replace(/ gateways?$/, '')
    if (gatewayName.length > 1) {
      for (const saved of directory.others) {
        if (!matchWords(saved.name, gatewayName)) continue
        add({
          name: 'Switch to ' + saved.name,
          detail: saved.base,
          icon: navigationIcons.gateway,
          open: () => { clear(); void directory.open(saved) },
        })
      }
    }
    for (const { name, entry, detail } of gatewayResults(term, host))
      add({ name, detail, icon: navigationIcons.gateway, open: () => openGateways(entry) })
    const scope = (name: string) => (name === 'This Mac' ? computerWords(name) : uiText(name) + ' · ' + bot)
    for (const { name, items } of groups) {
      for (const item of items) {
        if (matchWords(item.name + ' ' + uiText(item.name), query))
          add({
            ...item,
            detail: scope(name),
            open: () => show(item.route),
          })
      }
    }
    for (const { tab, name, focus, open } of preferenceResults(term, prefs, host)) {
      if (results.some((item) => item.name === name)) continue
      const ownsTab = ({ route }: Destination) => route.page === 'preferences' && route.tab === tab
      const group = groups.find(({ items }) => items.some(ownsTab))
      const owner = group?.items.find(ownsTab)
      if (owner && group)
        add({
          name,
          icon: owner.icon,
          detail: name === owner.name ? scope(group.name) : owner.name,
          open: () => open ? openList(open) : show({ page: 'preferences', tab, focus }),
        })
    }
    for (const { name, detail, section, route, fieldKey, edit, work } of configurationResults(term, host, fields)) {
      if (section === 'Chat' && (!chat || (route.query === 'approvals' && !chat.approvalMode))) continue
      if (!fieldKey && section !== 'Chat' && results.some(item => item.name === name)) continue
      add({ name, detail: (fieldKey ? detail : uiText(section)) + ' · ' + bot, icon: work === 'tiles' ? destinations.tiles.icon : configurationIcon(route), open: () => (edit ? modal('edit', profile) : work ? navigate(work, profile) : show(route)) })
    }
    const rank = (item: Result) => words(item.name) === query || words(uiText(item.name)) === query || words(item.detail.split(' · ')[0]) === query ? 0 :
      words(item.name).startsWith(query) ? 1 : 2
    results.sort((a, b) => rank(a) - rank(b))
    if (term.length > 1 && !isOpenClaw(host) && !term.startsWith('#'))
      add({
        name: isRemote(host) ? 'Search gateway settings' : 'Search Hermes settings',
        detail: bot + ' · “' + term + '”',
        icon: Search,
        open: () => show(fieldRoute(term)),
      })
    return results
  }, [term, text, prefs, host, bot, profile, groups, directory, visit, chat, openList, fields])
  const selected = results.length ? Math.max(0, results.findIndex(item => resultKey(item) === selection)) : -1
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, term])
  function clear() {
    change('')
    highlight('')
    field.current?.focus()
  }
  function choose(result: Result) {
    chosen.current = resultKey(result)
    highlight(chosen.current)
    result.open()
  }
  return (
    <>
      <div className="search-field settings-finder">
        <Search size={15} />
        <input
          ref={field}
          type="search"
          role="combobox"
          placeholder={uiText("Search settings")}
          aria-label={uiText("Search settings")}
          aria-autocomplete="list"
          aria-expanded={!!term}
          aria-controls={term ? id : undefined}
          aria-activedescendant={selected >= 0 ? id + '-' + selected : undefined}
          value={text}
          onChange={(event) => {
            change(event.target.value)
            highlight('')
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape' && text) {
              event.preventDefault()
              event.stopPropagation()
              clear()
            }
            if (!results.length) return
            if (event.key === 'Enter') {
              event.preventDefault()
              choose(results[selected])
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const next = (selected + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
              highlight(resultKey(results[next]))
            }
          }}
        />
        {text && <Button icon={X} label={uiText("Clear settings search")} size={14} plain onClick={clear} />}
      </div>
      {term ? (
        <div ref={list} className="settings-results" role="listbox" aria-label={uiText("Settings results")} id={id}>
          {results.map(({ name, detail, icon: Icon }, i) => (
            <button
              role="option"
              key={resultKey(results[i])}
              id={id + '-' + i}
              aria-selected={i === selected}
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(results[i])}
            >
              <Icon className={Icon === Search || Icon === navigationIcons.gateway ? undefined : 'setting-mark'} size={20} />
              <span>
                {uiText(name)}
                <small>{uiText(detail)}</small>
              </span>
            </button>
          ))}
          {!results.length && (
            <p className="hint" role="status">
              {uiText("No matching settings. Try a page or control name.")}
            </p>
          )}
        </div>
      ) : (
        <>
          <button
            className="settings-gateway"
            title={uiText('Manage gateways') + ' · ' + gateway}
            onClick={() => openGateways()}
          >
            <navigationIcons.gateway size={23} />
            <span>
              <span className="ellipsis">
                <span className="sr-only">{uiText("Gateways ·")} </span>
                {gateway}
              </span>
              <small data-status={window.hq.utility ? undefined : status}>{uiText(state)}</small>
            </span>
            <ChevronRight size={15} />
          </button>
          {children}
        </>
      )}
    </>
  )
}
