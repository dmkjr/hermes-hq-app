import type { HQFoundSkill, HQSkillBots } from './hqHost'
import { uiText } from './localization'
import type { Bot } from './types'

/** Who has a skill, in words. */
export function botWords(bots: HQSkillBots, known: readonly Pick<Bot, 'id' | 'name'>[]) {
  if (bots === 'all') return uiText('All Bots')
  const names = bots.map((id) => known.find((bot) => bot.id === id)?.name).filter((name): name is string => !!name)
  return names.length ? names.join(', ') : uiText('No Bot uses it')
}

/** The folder’s name, written as the person types it. */
export const skillName = (text: string) =>
  text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')

/** Found skills by where they come from. A folder the person just chose is what they look for, so it goes first. */
export function groupFound(found: readonly HQFoundSkill[]) {
  const order: HQFoundSkill['from'][] = ['Folder', 'Claude Code', 'Codex', 'Agents', 'Hermes']
  return order.flatMap((from) => {
    const skills = found.filter((skill) => skill.from === from)
    return skills.length ? [{ from, skills }] : []
  })
}

export const skillAsks: readonly string[] = ['Save a new skill', 'Change a skill']
const heading = /^(When to use it|Instructions)( \((?:no change|- is taken out, \+ is new)\))?:$/
/** The labels of what a Bot asks to save, in the person's language. The skill's own words stay as they are. */
export function skillRequest(detail: string) {
  const waiting = ['When to use it', 'Instructions']
  const lines = detail.split('\n')
  // The name and who has it are one line each. The room is for what the skill says.
  const short = lines[0].startsWith('Name: ') && lines[1] === '' && !!lines[2]?.startsWith('Used by: ')
  return lines
    .map((line, index) => {
      if (index === 0 && line.startsWith('Name: ')) return uiText('Name') + ': ' + line.slice(6)
      if (index === 2 && line.startsWith('Used by: ')) {
        const who = line.slice(9)
        return uiText('Used by') + ': ' + (who === 'this Bot only' || who === 'all Bots' ? uiText(who) : who)
      }
      const [, label, change] = heading.exec(line) ?? []
      if (!label || label !== waiting[0]) return line
      waiting.shift()
      return uiText(label) + (change ? ' (' + uiText(change.slice(2, -1)) + ')' : '') + ':'
    })
    .filter((_, index) => !short || index !== 1)
    .join('\n')
}
