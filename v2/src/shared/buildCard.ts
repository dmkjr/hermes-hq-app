import type { BoardCreate } from './agent'

export const maxHours = 72
export const validRepository = (value: string) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/.test(value)

/** Says what to fix before Hermes sees the card, or nothing when its build choices are fine. */
export function buildProblem({ hours, repository, project, reviewer }: BoardCreate): string | undefined {
  if (hours != null && (!Number.isInteger(hours) || hours < 1 || hours > maxHours)) return 'Choose a time limit from 1 to 72 hours.'
  if (repository && !validRepository(repository)) return 'Write the repository as owner/name.'
  if ([project, reviewer].some((id) => id != null && (typeof id !== 'string' || id.length > 128))) return 'Check the project and reviewer.'
}

export const reviewTitle = (title: string) => ('Review: ' + title).slice(0, 240)
export const reviewBody = (title: string) =>
  `Review the finished work from “${title}”. Say what you checked. Complete this card when the work is ready, or block it with what needs to change.`
