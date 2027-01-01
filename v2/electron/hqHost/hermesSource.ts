import { opendir } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { record, string } from '../../src/shared/identity'
import { directories, localPath, openRegular, safePart, statIfPresent } from './backupFiles'
import { readExactly } from './backupArchive'
import { oldChats, privateText } from './hermesHistory'
import { checkedConfig } from './jobs'
import { nameProblem, skillLimits } from './skills'
import { readSkillText, writeSkillText } from './skillText'
import { memoryLimit } from './prompt'

const skipped = 'HQ skipped links, private text, unreadable files or items over the size limit.'
const unsupported = 'Some skills need extra files, scripts or unsupported settings. HQ skipped those skills.'
const incompatible = 'HQ skipped invalid schedules and jobs that need scripts, delivery, custom models or other Hermes features.'
const noPersonality = 'HQ couldn’t read the selected personality. Check the instructions after import.'
const documentLimit = 512 * 1024

/** Stop walking at the limit, even if a folder holds millions of unrelated files. */
async function entries(folder: string, max: number, omitted: () => void) {
  const found = []
  if (!await statIfPresent(folder)) return []
  await directories(folder)
  for await (const entry of await opendir(folder)) {
    if (found.length === max) { omitted(); break }
    found.push(entry)
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, 'en'))
}

export async function profileFolders(chosen: string) {
  const root = localPath(chosen)
  if (root.split(sep).some(part => /^(?:\.(?:ssh|aws|gnupg|azure|docker|env|git|kube|password-store)|secrets?|credentials?)$/i.test(part))) throw Error()
  await directories(root)
  let skipped = false
  const named = basename(dirname(root)) === 'profiles'
  const name = basename(root)
  if (named && (name.startsWith('.') || !safePart(name) || name.length > 80 || privateText(name))) throw Error()
  const profiles = [{ path: root, main: !named, name: named ? name : 'Default' }]
  if (!named) {
    const folder = join(root, 'profiles')
    try {
      for (const row of await entries(folder, 100, () => { skipped = true })) {
        if (row.isDirectory() && !/^(?:secrets?|credentials?)$/i.test(row.name) && !row.name.startsWith('.') && row.name.length <= 80 && safePart(row.name) && !privateText(row.name))
          profiles.push({ path: join(folder, row.name), main: false, name: row.name })
        else if (row.isSymbolicLink() || row.isDirectory()) skipped = true
      }
    } catch { skipped = true }
  }
  return { profiles, skipped }
}

// Hermes can store a named style at personalities.NAME or agent.personalities.NAME. Read only plain scalar
// values at these exact levels. Never expand a YAML tag, alias, interpolation, path or environment variable.
function personality(config: string, warnings: Set<string>) {
  const lines = config.split('\n')
  const parents: { indent: number; key: string }[] = []
  const choices = new Map<string, string>()
  let selected = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const indent = /^ */.exec(line)![0].length
    while (parents.length && parents.at(-1)!.indent >= indent) parents.pop()
    const key = /^ *([a-zA-Z0-9_-]{1,80}):(?: +|$)(.*)$/.exec(line)
    if (!key || (indent && !parents.length)) continue
    if (parents.length > 2) continue
    const path = [...parents.map(p => p.key), key[1]].join('.')
    const raw = key[2].trim()
    if (!raw || raw.startsWith('#')) {
      parents.push({ indent, key: key[1] })
      continue
    }
    if (path !== 'display.personality' && !/^(?:agent\.)?personalities\.[\w-]+$/.test(path)) continue
    let value = raw.replace(/ +#.*$/, '').trim()
    if (/^[|>][-+]?$/.test(value)) {
      const block: string[] = []
      while (i + 1 < lines.length && (!lines[i + 1].trim() || lines[i + 1].startsWith(' '.repeat(indent + 1)))) block.push(lines[++i].trim())
      value = block.join(value[0] === '|' ? '\n' : ' ').trim()
    } else if (value.startsWith('"')) {
      try { value = string(JSON.parse(value)) } catch { value = '' }
    } else if (/^'.*'$/.test(value)) value = value.slice(1, -1).replaceAll("''", "'")
    else if (/^[!&*\[{]|:\s/.test(value)) value = ''
    if (path === 'display.personality') selected = value
    else choices.set(key[1], value)
  }
  if (!selected || /^(none|neutral|default|null)$/i.test(selected)) return ''
  const text = choices.get(selected) ?? (/^[a-z][a-z0-9_-]{0,60}$/i.test(selected) ? 'Personality: ' + selected : '')
  if (text && !privateText(text) && !text.includes('${')) return text
  warnings.add(noPersonality)
  return ''
}

function schedule(value: unknown) {
  const job = record(value)
  const timing = record(job.schedule)
  const reject = ['script', 'no_agent', 'monitor_script', 'monitor_url', 'interpreter', 'skill', 'base_url', 'workdir',
    'context_from', 'trigger', 'provider', 'model', 'jitter_seconds', 'failure_deliver', 'webhook']
  if (reject.some(key => !!job[key]) || (job.deliver && job.deliver !== 'local') ||
      [job.skills, job.enabled_toolsets, job.fallback_providers].some(field => field && (!Array.isArray(field) || field.length)) ||
      job.repeat && (typeof job.repeat !== 'object' || record(job.repeat).times != null) ||
      ['completed', 'deleted', 'running'].includes(string(job.state))) throw Error()
  if (timing.kind && !['cron', 'interval', 'once', 'at'].includes(string(timing.kind))) throw Error()
  const name = string(job.name).trim()
  const message = string(job.prompt).trim()
  const zone = job.timezone ?? timing.timezone ?? timing.tz
  const minutes = timing.minutes ?? timing.interval_minutes ?? timing.every_minutes
  const schedule = timing.kind === 'interval' && typeof minutes === 'number' && Number.isSafeInteger(minutes)
    ? { kind: 'every', everyMs: minutes * 60_000 }
    : timing.kind === 'once' || timing.kind === 'at'
      ? { kind: 'at', at: timing.run_at ?? timing.at }
      : { kind: 'cron', expr: typeof job.schedule === 'string' ? job.schedule : timing.expr, tz: zone }
  if (!name || !message || privateText(name) || privateText(message) || privateText(string(zone)) ||
      schedule.kind === 'at' && Date.parse(string(schedule.at)) <= Date.now()) throw Error()
  return checkedConfig({ name, schedule, payload: { kind: 'agentTurn', message }, sessionTarget: 'isolated', delivery: { mode: 'none' } })
}

export type Source = Awaited<ReturnType<typeof readHermes>>

/** No recursive copies. Every path other than a checked directory name is fixed here. */
export async function readHermes(root: string, history: boolean, taken: Set<string>, capacity: number) {
  await directories(root)
  const warnings = new Set<string>()
  const omit = () => warnings.add(skipped)
  let remaining = 8 * 1024 * 1024
  async function read(path: string, limit = documentLimit) {
    try {
      const file = join(root, path)
      const parent = dirname(file)
      if (!await statIfPresent(parent)) return ''
      await directories(parent)
      const stat = await statIfPresent(file)
      if (!stat) return ''
      if (stat.size > BigInt(Math.min(limit, remaining))) throw Error()
      remaining -= Number(stat.size)
      const handle = await openRegular(file, stat)
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(await readExactly(handle, Number(stat.size))).replace(/\r\n?/g, '\n').trim()
      } finally { await handle.close() }
    } catch { omit(); return '' }
  }
  const texts = async (names: string[], limit: number, extra = '') => {
    const parts: string[] = []
    let used = 0
    for (const name of [...names, '']) {
      const value = name ? await read(name) : extra
      for (const part of (limit === memoryLimit ? value.split(/\n§\n/) : [value])) {
        if (!part.trim() || parts.includes(part.trim())) continue
        if (privateText(part) || used + part.length > limit) { omit(); continue }
        parts.push(part.trim())
        used += part.length + 2
      }
    }
    return parts.join('\n\n')
  }
  const persona = personality(await read('config.yaml'), warnings)
  const instructions = await texts(['SOUL.md', 'AGENTS.md', 'PERSONA.md'], 100_000, persona)
  const notes = await texts(['memories/USER.md', 'memories/MEMORY.md', 'USER.md', 'MEMORY.md'], memoryLimit)
  const skills: { name: string; text: string }[] = []
  let visited = 0
  async function visit(relative: string, depth: number) {
    if (++visited > 500) { omit(); return }
    const children = await entries(join(root, relative), 500, omit)
    const main = children.find(row => row.name === 'SKILL.md')
    if (main) {
      if (!main.isFile() || children.some(child => child !== main && child.name !== '.DS_Store')) { warnings.add(unsupported); return }
      const raw = await read(join(relative, main.name), skillLimits.text)
      if (!raw || privateText(raw)) { omit(); return }
      const skill = readSkillText(raw)
      const name = skill.name ?? basename(relative)
      const { description, instructions } = skill
      if (!skill.front || skill.broken || nameProblem(name) || !description || description.length > skillLimits.description ||
          !instructions || /^ *(?:requires|allowed-tools|hooks|scripts|dependencies|tools|install):/mi.test(raw)) { warnings.add(unsupported); return }
      // Rebuild just the fields HQ understands. Drop the original metadata and any install directives.
      const text = writeSkillText('', { name, description, instructions })
      if (!text || Buffer.byteLength(text) > skillLimits.text || privateText(text)) { omit(); return }
      if (taken.has(name) || skills.length >= capacity) { warnings.add('HQ skipped existing skills or reached the skill limit.'); return }
      taken.add(name)
      skills.push({ name, text })
      return
    }
    for (const child of children) {
      if (child.isSymbolicLink()) omit()
      if (!child.isDirectory() || child.name.startsWith('.')) continue
      if (depth >= 3 || !safePart(child.name) || /^(?:secrets?|credentials?|auth|keys?|node_modules)$/i.test(child.name)) { omit(); continue }
      await visit(join(relative, child.name), depth + 1)
    }
  }
  try { await visit('skills', 0) } catch { omit() }
  const schedules: ReturnType<typeof schedule>[] = []
  const jobs = await read('cron/jobs.json', 2 * 1024 * 1024)
  if (jobs) {
    try {
      const decoded = JSON.parse(jobs)
      const list = Array.isArray(decoded) ? decoded : decoded.jobs
      if (!Array.isArray(list)) throw Error()
      if (list.length > 100) omit()
      const seen = new Set<string>()
      for (const job of list.slice(0, 100)) {
        try {
          const parsed = schedule(job)
          const id = string(record(job).id) || JSON.stringify(parsed)
          if (seen.has(id)) throw Error()
          seen.add(id)
          schedules.push(parsed)
        } catch { warnings.add(incompatible) }
      }
    } catch { warnings.add(incompatible) }
  }
  const chats = history ? await oldChats(root, warnings) : []
  return { instructions, notes, skills, schedules, chats, warnings: [...warnings] }
}
