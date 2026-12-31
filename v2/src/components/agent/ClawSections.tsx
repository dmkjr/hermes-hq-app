import { uiText } from '../../shared/localization'
import { allowance } from '../../shared/allowance'
import { useUsageDirection } from '../useUsage'
import { isClawTool } from '../../shared/clawTools'
import { ClawUsageReport } from './ClawUsageReport'
import { ClawPanelView } from './ClawPanelView'
import type { FeatureProps } from './AgentHub'
import { useEffect, useState } from 'react'
import { useHQ } from '../../store'
import { canOpenAgent, isHQ } from '../../shared/availability'
import {
  sessionWorkspaceKey,
  clawSections,
  relatedClawTools,
  clawCategories,
  clawGroups,
  coveredView,
  clawTitle,
  clawWorkSection,
  type ClawSection,
} from '../../shared/clawSections'
import { RefreshCw } from 'lucide-react'
import { ClawHead } from './ClawHead'
import { Button, Feedback, Row, Section, Select, useResource } from '../ui'
export function ClawSections({
  profile,
  initial,
  work = false,
  protect,
  go,
}: {
  profile: string
  initial?: string
  // In the main window, beside the chat. Setting up an agent or the gateway stays in Settings.
  work?: boolean
  protect: FeatureProps['protect']
  go: FeatureProps['go']
}) {
  const host = useHQ((s) => s.host)
  const available = (key: string) => canOpenAgent(host, 'system', key)
  const allowed = (Object.keys(clawSections) as ClawSection[]).filter(available)
  const fallback: ClawSection = allowed.includes('status') ? 'status' : (allowed[0] ?? 'status')
  const [editing, lock] = useState(false)
  const requestedKey = sessionWorkspaceKey(initial)
  const requestedSection = requestedKey
    ? 'sessionWorkspace'
    : initial && Object.hasOwn(clawSections, initial)
      ? (initial as ClawSection)
      : undefined
  const initialSection = requestedSection && available(requestedSection) ? requestedSection : fallback
  const [targetKey, target] = useState(() =>
    initialSection === 'sessionWorkspace' ? requestedKey : undefined,
  )
  const [section, pick] = useState<ClawSection>(initialSection)
  const [text, type] = useState('')
  const [query, search] = useState<string>()
  // Settings owns the open page, so its title, sidebar and Back button follow the View list.
  const [shown, show] = useState(initial)
  if (shown !== initial) {
    show(initial)
    if (initialSection !== section) lock(false)
    type('')
    search(undefined)
    target(initialSection === 'sessionWorkspace' ? requestedKey : undefined)
    pick(initialSection)
  }
  const allowedSection = available(section)
  const activeSection = allowedSection ? section : fallback
  const activeTargetKey = allowedSection && activeSection === 'sessionWorkspace' ? targetKey : undefined
  const activeQuery = allowedSection ? query : undefined
  const memory = activeSection === 'memory'
  const listed = (key: ClawSection) => available(key) && !coveredView(key, available)
  useEffect(() => {
    if (allowedSection && allowed.length) return
    type('')
    search(undefined)
    target(undefined)
    lock(false)
    if (allowed.length && section !== fallback) pick(fallback)
  }, [allowedSection, allowed.length, fallback, section])
  const response = useResource(
    async () =>
      !allowed.length || isClawTool(activeSection) || (memory && !activeQuery)
        ? undefined
        : window.hq.call('clawRead', { profile, section: activeSection, query: activeQuery }),
    [profile, activeSection, activeQuery, allowed.length],
  )
  const filter = memory ? '' : text.toLowerCase().trim()
  const direction = useUsageDirection()
  const rows = response.value?.map(r => !r.allowances ? r : {
    ...r, detail: [r.detail, ...r.allowances.map(w =>
      [w.label, allowance(w.left, Number.isInteger(w.left) ? 0 : 1, direction).text].filter(Boolean).join(' · '),
    )].filter(Boolean).join(' · '),
  }).filter(
    (r) => !filter || (r.name + ' ' + r.detail).toLowerCase().includes(filter),
  )
  const choose = (s: ClawSection) => {
    if (work && !clawWorkSection(s)) return go('system', s)
    type('')
    search(undefined)
    target(undefined)
    pick(s)
    go('system', s)
  }
  const place = (key: ClawSection) => !work || !!clawWorkSection(key)
  const picker = (
    <Select
      label={uiText(isHQ(host) ? "View" : "OpenClaw section")}
      value={activeSection}
      options={Object.entries(clawSections)
        .filter(([key]) => (listed(key as ClawSection) && place(key as ClawSection)) || key === activeSection)
        .map(([key, name]): [string, string] => [key, uiText(work ? clawTitle(key as ClawSection) : name)])}
      group={(id) => uiText(clawCategories[id as ClawSection])}
      disabled={editing}
      change={(v) => choose(v as ClawSection)}
    />
  )
  if (!allowed.length)
    return (
      <Section>
        <Row>{uiText(isHQ(host) ? "Connecting…" : "No OpenClaw sections are available on this connection.")}</Row>
      </Section>
    )
  if (isClawTool(activeSection))
    return (
      <>
        {activeSection === 'usageReport' ? (
          <>
            <ClawHead section={activeSection} picker={picker} />
            <ClawUsageReport profile={profile} />
          </>
        ) : (
          <ClawPanelView
            key={profile + ':' + activeSection}
            profile={profile}
            section={activeSection}
            sessionKey={activeTargetKey}
            lock={lock}
            go={(next) => available(next) && choose(next)}
            protect={protect}
            picker={picker}
          />
        )}
        {activeSection === 'status' && (
          <fieldset className="claw-directory" disabled={editing} aria-label={uiText('All pages')}>
            {clawGroups
              .map((group) => ({
                group,
                keys: allowed.filter((key) => key !== 'status' && clawCategories[key] === group && listed(key)),
              }))
              .filter(({ keys }) => keys.length)
              .map(({ group, keys }) => (
                <Section key={group} title={group}>
                  {keys.map((key) => (
                    <Row key={key} action={() => choose(key)}>
                      {clawSections[key]}
                    </Row>
                  ))}
                </Section>
              ))}
          </fieldset>
        )}
      </>
    )
  return (
    <>
      <ClawHead section={activeSection} picker={picker}>
        <Button plain icon={RefreshCw} size={15} label={uiText("Refresh")} onClick={response.reload} disabled={response.loading} />
      </ClawHead>
      <Section>
        {relatedClawTools[activeSection]?.filter(available).map((key) => (
          <Row key={key} action={() => choose(key)}>
            {clawSections[key]}
          </Row>
        ))}
        {activeSection === 'files' && activeQuery ? (
          <Row
            action={() => {
              search(undefined)
              type('')
            }}
          >
            Back to agent files
          </Row>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (memory && text.trim()) search(text.trim())
            }}
          >
            <Row
              right={
                <input
                  className="field"
                  type="search"
                  aria-label={memory ? uiText("Search memory") : uiText("Filter results")}
                  value={text}
                  maxLength={500}
                  onChange={(e) => type(e.target.value)}
                />
              }
            >
              {memory ? uiText("Search memory") : uiText("Filter results")}
            </Row>
            {memory && (
              <button className="secondary" disabled={!text.trim() || response.loading}>
                {uiText("Search memory")}
              </button>
            )}
          </form>
        )}
      </Section>
      <Section title={clawSections[activeSection]}>
        <Feedback {...response} />
        {rows?.length === 0 && <Row>{uiText("No matching records")}</Row>}
        {rows?.map((r, i) =>
          activeSection === 'dreams' || (activeSection === 'files' && activeQuery) ? (
            <pre key={i} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {r.detail}
            </pre>
          ) : (
            <Row
              key={i}
              detail={r.detail}
              action={
                r.file
                  ? () => {
                      type('')
                      search(r.file)
                    }
                  : undefined
              }
            >
              {r.name || 'Record'}
            </Row>
          ),
        )}
      </Section>
    </>
  )
}
