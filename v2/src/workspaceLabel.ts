import { get } from './store'
import { engineName } from './shared/availability'
import { clawTitle, clawWorkSection } from './shared/clawSections'
import { uiText } from './shared/localization'
import { destinations, type Workspace } from './workspace'

export function workspaceLabel({ page, section }: Workspace) {
  if (page !== 'openclaw') return uiText(destinations[page].label)
  const id = clawWorkSection(section)
  return id ? uiText(clawTitle(id)) : engineName(get().host) === 'HQ' ? 'HQ' : 'OpenClaw'
}
