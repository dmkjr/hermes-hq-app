import { absoluteFolder, insideFolder, plainFolder } from './folderPath'
import type {CanonicalSessionListRow, ProjectInfo,ProjectTreeNode,ProjectTreeSession} from '../../vendor/hermes/gateway-contract.generated'
import { millis, storedId } from './identity'
import { mergeSession, ordinaryChat } from './sessionVisibility'
export function projectDirectory(project: ProjectInfo) {
  const root = project.primary_path?.trim() || project.folders?.find(f => f.is_primary)?.path?.trim()
  return root ? plainFolder(root) : undefined
}

export function projectKey(project: ProjectInfo, profile: string) {
  return projectDirectory(project) || 'id:' + profile + '/' + project.id
}
export function treeChats(p?:ProjectTreeNode|null){
 return [...new Map([
  ...(p?.previewSessions??[]),...(p?.shelfSessions??[]),
  ...(p?.repos??[]).flatMap(r=>(r.groups??[]).flatMap(g=>g.sessions??[]))
 ].map(s=>[s.id,s])).values()]
}

export function owningFolder(cwd:string|undefined,keys:string[]){
 if(!cwd)return
 return keys.filter(k=>absoluteFolder(k)&&insideFolder(cwd,k)).sort((a,b)=>b.length-a.length)[0]
}

// A chat can belong to a shared folder even when its Bot has no project record.
// Project and session IDs are local to a profile. Never infer a grant from a path.
export function projectConversations(
  profile: string,
  key: string,
  roots: string[],
  listed: (CanonicalSessionListRow & {project_id?: string | null})[],
  tree: ProjectTreeSession[],
  marks: Record<string, { archived?: boolean; source?: string | null }>,
  // Every folder of this project, including its other checkouts.
  own: ReadonlySet<string> = new Set([key]),
  /** Archived chats of this Bot. A project lists its own as Done, like the iPhone. */
  archive: { rows: CanonicalSessionListRow[]; member(id: string): boolean } = { rows: [], member: () => false },
  projectIds?: string[],
) {
  const rows = new Map<string, ProjectTreeSession>()
  const excluded = new Set<string>()
  function add(row: ProjectTreeSession, inProject: boolean) {
    const id = row.id
    if (!id || (row.profile && row.profile !== profile)) return
    if (row.archived || row.hidden || marks[id]?.archived || !ordinaryChat(row) || !ordinaryChat(marks[id] ?? {})) {
      excluded.add(id)
      return
    }
    if (inProject || rows.has(id)) rows.set(id, mergeSession(rows.get(id), row))
  }
  // The project tree identifies one conversation, while the picker can also
  // return a compression ancestor. Never match by title or branch parent.
  const aliases = new Map<string, string>()
  for (const row of tree) {
    add(row, true)
    if (!row.id || (row.profile && row.profile !== profile)) continue
    for (const alias of row._lineage_ids ?? []) if (alias) aliases.set(alias, row.id)
    if (row._lineage_root_id) aliases.set(row._lineage_root_id, row.id)
  }
  const activeAliases = new Set<string>()
  for (const row of listed) {
    const id = storedId(row)
    if (!id) continue
    const owner = aliases.get(id)
    if (owner && owner !== id && !rows.has(id) && !excluded.has(id)) {
      // A historical picker row cannot overwrite the current title, marks
      // or assignment. Carry forward only a live execution signal.
      if (row.running && ordinaryChat(row) && !marks[id]?.archived)
        activeAliases.add(owner)
      continue
    }
    if (row.project_id && projectIds && !projectIds.includes(row.project_id)) {
      excluded.add(id)
      continue
    }
    const folder = owningFolder(row.cwd || row.workspace || undefined, roots)
    add({ ...row, id, is_active: row.running, last_active: row.last_active_at ?? row.started_at }, !!folder && own.has(folder) || !!(row.project_id && projectIds?.includes(row.project_id)))
  }
  for (const owner of activeAliases) {
    const current = rows.get(owner)
    if (current) rows.set(owner, { ...current, running: true, is_active: true })
  }
  const live = [...rows.values()].filter((row) => !excluded.has(row.id))
  const listedIds = new Set(live.map((row) => row.id))
  const done: ProjectTreeSession[] = []
  for (const row of archive.rows) {
    const id = storedId(row)
    // An index read just before a chat was restored still lists it. The live row wins.
    if (!id || listedIds.has(id) || !ordinaryChat(row)) continue
    const folder = owningFolder(row.cwd || row.workspace || undefined, roots)
    if (!(folder && own.has(folder)) && !tree.some((r) => r.id === id) &&
        !archive.member(id)) continue
    listedIds.add(id)
    done.push({ ...row, id, archived: true, is_active: row.running, last_active: row.last_active_at ?? row.started_at })
  }
  return [...live, ...done]
}

/** A project's row as the session list has it, for the actions that review a chat before changing it. */
export function projectListRow(row: ProjectTreeSession): CanonicalSessionListRow {
  return {
    ...row, session_id: row.id, title: row.title ?? '', source: row.source ?? null, started_at: row.started_at ?? null,
    // A project's list can leave the count out. The action then relies on the gateway's own revision check.
    message_count: row.message_count as number, running: !!row.is_active, last_active_at: row.last_active,
  }
}

/** True for a chat this Mac once marked Done on its own, before Done meant archived on every device. */
export function savedDone(saved: Record<string, boolean> | undefined, key: string, profile: string, id: string) {
  return saved?.[JSON.stringify([key, profile, id])] === true
}
/** Forget the old notes of these chats. Their archive state now says the same thing on every device. */
export function withoutSavedDone(saved: Record<string, boolean> | undefined, ids: string[]) {
  const next = Object.fromEntries(Object.entries(saved ?? {}).filter(([id]) => !ids.includes(id)))
  return Object.keys(next).length ? next : undefined
}

// An attached session may be idle. Prefer explicit execution state.
export function projectWorking(row: ProjectTreeSession) {
  if (row.status === 'working' || row.status === 'starting' || row.status === 'running') return true
  if (row.status === 'idle' || row.status === 'terminal' || row.status === 'interrupted') return false
  return row.running ?? !!row.is_active
}

// Done is a project view. Neither a quiet-day rule nor a merged PR may
// hide work that is pinned, still running, unread or waiting for an answer.
export function projectAutoDone(
  row: ProjectTreeSession,
  rule: { days: number; merged: boolean; pinned: boolean; attention: boolean },
  now = Date.now(),
) {
  if (rule.pinned || rule.attention || row.pinned || row.unread || projectWorking(row) ||
      row.status === 'needs_input') return false
  if (rule.merged) return true
  const last = millis(row.last_active || row.started_at)
  return [3, 7, 14].includes(rule.days) && last > 0 && now - last > rule.days * 86_400_000
}

export function allowsProjectAlert(level:unknown,category:string){
 if(category==='questions'||category==='approvals')return true
 if(level==='mute')return false
 return level!=='needsMe'||!['replies','work','plugins'].includes(category)
}

// Unknown membership stays visible. Use a path boundary and the most specific
// match so a nested project's explicit setting wins over its parent's.
export function projectInRecent(row:{cwd?:string|null;workspace?:string|null},keep:Record<string,unknown>,include:boolean,known?:string){
 const path=row.workspace||row.cwd
 if(known&&(!path||known.startsWith("id:")||owningFolder(path,[known])))return include&&keep[known]!==true
 if(!path)return true
 const root=owningFolder(path,Object.keys(keep))
 return root?include&&keep[root]!==true:include||!row.workspace
}

export function projectAlertKey(thread:{profile:string;sid?:string;cwd?:string;projectId?:string},prefs:{projectRoots?:Record<string,string>;projectMembership?:Record<string,string>},levels:Record<string,unknown>){
 const id=thread.projectId?'id:'+thread.profile+'/'+thread.projectId:undefined
 const known=id?(prefs.projectRoots?.[id]||id):prefs.projectMembership?.[JSON.stringify([thread.profile,thread.sid])]
 if(known&&(!thread.cwd||known.startsWith('id:')||owningFolder(thread.cwd,[known])))return known
 return owningFolder(thread.cwd,Object.keys(levels))
}
export function projectEmoji(value:string,old:string){
 const chars=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(value.trim()),part=>part.segment)
 return chars.length>1&&chars.at(-1)===old?chars[0]:chars.at(-1)||''
}

// Project paths stay on this device. Only exact profile/session pairs whose
// replies are quiet travel with a Mac push registration.
export function quietProjectChats(
  prefs: { projectMembership?: Record<string,string>; projectRoots?: Record<string,string> },
  levels: Record<string,unknown>,
  threads: { profile:string; sid?:string; cwd?:string; projectId?:string }[],
) {
  const quiet = new Map<string, {profile:string; session:string}>()
  function add(profile:string, session:string, key?:string) {
    if (typeof profile !== 'string' || typeof session !== 'string') return
    const id = JSON.stringify([profile,session])
    if (key && !allowsProjectAlert(levels[key], 'replies')) quiet.set(id, { profile, session })
    else quiet.delete(id)
  }
  for (const [pair, key] of Object.entries(prefs.projectMembership ?? {})) {
    try {
      const ids = JSON.parse(pair)
      if (Array.isArray(ids) && ids.length === 2) add(ids[0], ids[1], key)
    } catch { /* Ignore malformed legacy membership. */ }
  }
  for (const t of threads) if (t.sid) add(t.profile, t.sid, projectAlertKey(t, prefs, levels))
  return [...quiet.values()]
}
