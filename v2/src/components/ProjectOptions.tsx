import { absoluteFolder, wholeDisk } from '../shared/folderPath'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useState } from 'react'
import { FolderOpen, Star } from 'lucide-react'
import type { ProjectInfo } from '../../vendor/hermes/gateway-contract.generated'
import { isRemote } from '../shared/availability'
import { errorText, record, string } from '../shared/identity'
import { capabilitiesFor, listedEfforts } from '../shared/effort'
import { efforts } from '../shared/modelSetup'
import { projectDirectory, projectKey } from '../shared/projectChats'
import { stringList } from '../shared/sync'
import type { FolderGrant } from '../shared/types'
import { get, toggle, useHQ } from '../store'
import { ProjectAppearance } from './ProjectIconPicker'
import { ProjectFiles, isCoding, setCodingProject } from './ProjectPage'
import { ProjectReview } from './ProjectReview'
import { saveView } from './SessionView'
import { DIRECTORY_CONCURRENCY, collect, fetchProjectsList, projectBotChoice, useDirectory } from './sessionDirectory'
import { ProjectIconGuide } from './ProjectIconGuide'
import { Dialog, Feedback, Row, Section, Select, Toggle, useResource } from './ui'

export function ProjectOptions({
  item,
  profile,
  folders,
}: {
  item: ProjectInfo
  profile: string
  folders: string[]
}) {
  const id = projectKey(item, profile)
  const remote = useHQ((s) => isRemote(s.host))
  const p = useHQ((s) => s.prefs.sessionPrefs)
  const { bots, profiles, signature, owner } = useDirectory()
  const [folder, browse] = useState<FolderGrant>()
  const [failure, fail] = useState('')
  const [guide, showGuide] = useState(false)
  const favorites = stringList(p.favoriteProjects)
  const saved = string(record(p.projectBots)[id])
  // A shared folder can have a distinct project ID on each Bot. Look up
  // eligible Bots without reading their chat histories or changing the active Bot.
  const others = useResource(
    (signal) =>
      collect(
        absoluteFolder(id) ? profiles.filter((other) => other !== profile) : [],
        async (other) =>
          (await fetchProjectsList(owner, other)).projects.some(
            (project) => !project.archived && projectKey(project, other) === id,
          ),
        signal,
        undefined,
        { concurrency: DIRECTORY_CONCURRENCY },
      ),
    [signature, id, profile, owner],
  )
  const holders = new Set([profile])
  for (const [other, available] of others.value?.results ?? []) if (available) holders.add(other)
  // A Bot without a shared folder's project gets it when its first chat starts.
  const eligible = bots.filter((bot) => absoluteFolder(id) || holders.has(bot.id))
  const choice = saved && eligible.some((bot) => bot.id === saved) ? saved : projectBotChoice(saved, holders, profile)
  const files = async () => {
    fail('')
    try {
      const grant = await window.hq.call('folderOpen', { profile, projectId: item.id })
      if (grant) browse(grant)
    } catch (error) {
      fail(errorText(error))
    }
  }
  return (
    <Section title={uiText("Project options")}>
      <Row
        right={
          <Select
            label={uiText("Default Bot")}
            value={choice}
            disabled={others.loading}
            options={[
              ['ask', uiText("Ask every time")],
              ...eligible.map((b) => [b.id, b.name] as [string, string]),
            ]}
            change={(value) =>
              saveView({ projectBots: { ...record(get().prefs.sessionPrefs.projectBots), [id]: value } })
            }
          />
        }
        detail={
          saved && saved !== 'ask' && !eligible.some((bot) => bot.id === saved)
            ? 'Saved Bot unavailable. Choose a Bot before starting a chat.'
            : undefined
        }
      >
        {uiText("Default Bot")}
      </Row>
      {!!others.value?.failures.length && (
        <Row action={others.reload}>{uiText("Some Bots couldn’t load projects. Try again")}</Row>
      )}
      <ProjectDefaults id={id} name={item.name} profile={choice === 'ask' ? profile : choice} />
      <Row
        detail={uiText("Shows pull request status, checks, and diff size on this project’s chats.")}
        right={
          <Toggle label={uiText("Coding project")} on={isCoding(p, id)} change={(on) => setCodingProject(id, on, profile)} />
        }
      >
        {uiText("Coding project")}
      </Row>
      {absoluteFolder(id) && !wholeDisk(id) && (
        <ProjectReview
          project={id}
          profile={profile}
          folders={[...(item.folders ?? []).map((f) => f.path), ...folders]}
        />
      )}
      {(!remote || projectDirectory(item)) && (
        <Row icon={FolderOpen} action={files} detail={item.primary_path}>
          {uiText("Project files")}
        </Row>
      )}
      {folder && <ProjectFiles source={folder} close={() => browse(undefined)} />}
      {failure && <p role="alert">{errorWords(failure)}</p>}
      <Row icon={Star} action={() => saveView({ favoriteProjects: toggle(favorites, id) })}>
        {favorites.includes(id) ? uiText("Remove from favorites") : uiText("Add to favorites")}
      </Row>
      <Row action={() => showGuide(true)}>{uiText("Icon Guide")}</Row>
      {guide && <ProjectIconGuide coding={isCoding(p, id)} close={() => showGuide(false)} />}
    </Section>
  )
}

// The names the iPhone gives each level.
const effortNames: Record<string, string> = { none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' }
/** The few settings Home has: it is no folder, so nothing about code, looks or new chats. The same goes for a `project` of HQ's own Bots. */
export function HomeSettings({ id, project = false, close }: { id: string; project?: boolean; close: () => void }) {
  const [guide, showGuide] = useState(false)
  return <Dialog header label={uiText(project ? 'Project settings' : 'Home settings')} onClose={close}>
    <div className="dialog-body">
      <Section>
        <ProjectDefaults id={id} name="" profile="" home keeps={project} />
        <Row action={() => showGuide(true)}>{uiText('Icon Guide')}</Row>
      </Section>
      {guide && <ProjectIconGuide coding={false} close={() => showGuide(false)} />}
    </div>
  </Dialog>
}

function ProjectDefaults({ id, name, profile, home = false, keeps = !home }: { id: string; name: string; profile: string; home?: boolean; keeps?: boolean }) {
  const p = useHQ((s) => s.prefs.sessionPrefs)
  const [expand, open] = useState(false)
  const read = (field: string) => record(p[field])[id]
  const write = (field: string, value: unknown) =>
    saveView({ [field]: { ...record(get().prefs.sessionPrefs[field]), [id]: value } })
  const defaults = record(read('projectNewChat'))
  const catalog = useResource(
    async () =>
      expand ? window.hq.rpc(profile, 'model.options', { include_unconfigured: false }) : undefined,
    [profile, expand],
  )
  const models = (catalog.value?.providers ?? []).flatMap((provider) =>
    (provider.models ?? [])
      .filter((m) => !provider.unavailable_models?.includes(m))
      .map((model) => ({ model, provider: provider.slug })),
  )
  const selected = models.findIndex((m) => m.provider === defaults.provider && m.model === defaults.model)
  const reasoning = listedEfforts(
    efforts,
    capabilitiesFor(catalog.value?.providers?.find((q) => q.slug === defaults.provider), string(defaults.model)),
    string(defaults.reasoning),
  )
  const rule = string(read('projectAutoDone')).split('+')
  const branch = read('projectBranchRows') === true
  return (
    <>
      <Row
        right={
          <Select
            label={uiText("Project notifications")}
            value={string(read('projectNotify')) || 'all'}
            options={[
              ['all', uiText("All")],
              ['needsMe', uiText("Only when needed")],
              ['mute', uiText("Mute")],
            ]}
            change={(v) => write('projectNotify', v)}
          />
        }
        detail={uiText("Approvals and questions still appear.")}
      >
        {uiText("Notifications")}
      </Row>
      <Row
        right={
          <Select
            label={uiText("Move quiet chats to Done")}
            value={rule[0] || 'never'}
            options={[
              ['never', uiText("Never")],
              ['3', uiText("After 3 days")],
              ['7', uiText("After 7 days")],
              ['14', uiText("After 14 days")],
            ]}
            change={(v) => write('projectAutoDone', v + (rule.includes('merged') ? '+merged' : ''))}
          />
        }
        detail={uiText("Only in this project. Chats stay in history.")}
      >
        {uiText("Move quiet chats to Done")}
      </Row>
      {!home && <Row
        detail={uiText("Use the pull request status reported by the HQ gateway add-on.")}
        right={
          <Toggle
            label={uiText("Move merged chats to Done")}
            on={rule.includes('merged')}
            change={(v) => write('projectAutoDone', (rule[0] || 'never') + (v ? '+merged' : ''))}
          />
        }
      >
        {uiText("Move merged chats to Done")}
      </Row>}
      {keeps && <Row
        detail={uiText("Hide quiet chats in this project from Recent. Search and requests stay available.")}
        right={
          <Toggle
            label={uiText("Keep chats in this project")}
            on={read('projectKeep') === true}
            change={(v) => write('projectKeep', v)}
          />
        }
      >
        {uiText("Keep chats in this project")}
      </Row>}
      <Row
        right={
          <Toggle
            label={uiText("Pins stay in project")}
            on={read('projectPinsLocal') === true}
            change={(v) => write('projectPinsLocal', v)}
          />
        }
      >
        {uiText("Pins stay in project")}
      </Row>
      {!home && <><Row
        right={
          <Toggle label={uiText("Show branch on rows")} on={branch} change={(v) => write('projectBranchRows', v)} />
        }
      >
        {uiText("Show branch on rows")}
      </Row>
      <Row action={() => open(!expand)}>
        {expand ? 'Hide appearance and defaults' : 'Appearance and new chat defaults'}
      </Row></>}
      {expand && (
        <>
          <ProjectAppearance id={id} name={name} />
          <Feedback {...catalog} />
          <Row
            right={
              <Select
                label={uiText("Project model")}
                value={selected < 0 ? '' : String(selected)}
                options={[
                  ['', uiText("Bot default")],
                  ...models.map((m, i) => [String(i), m.provider + ' · ' + m.model] as [string, string]),
                ]}
                change={(v) =>
                  write('projectNewChat', {
                    ...defaults,
                    ...(v ? models[Number(v)] : { model: undefined, provider: undefined }),
                  })
                }
              />
            }
            detail={
              selected < 0 && defaults.model
                ? 'Saved model unavailable for this Bot. Review before sending.'
                : 'Applies to new drafts. Model prices vary.'
            }
          >
            {uiText("Model")}
          </Row>
          <Row
            right={
              <Select
                label={uiText("Project reasoning")}
                value={string(defaults.reasoning)}
                options={[
                  ['', uiText("Bot default")],
                  ...reasoning.map((level) => [level, uiText(effortNames[level] ?? level)] as [string, string]),
                ]}
                change={(v) => write('projectNewChat', { ...defaults, reasoning: v || undefined })}
              />
            }
          >
            {uiText("Reasoning")}
          </Row>
        </>
      )}
    </>
  )
}
