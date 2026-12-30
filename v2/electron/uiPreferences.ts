import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { record } from '../src/shared/identity'
import { mergeList } from '../src/shared/sync'
import { SealedFile, type VaultCipher } from './continuity'
import type { AuthenticatedFetch } from './remoteTransport'

type Catalog = {slug:string; models?:string[]}[]
type Presets = Record<string,{effort?:string; fast?:boolean}>
export type ModelView = {stars:string[]; folded:string[]; presets:Presets; hidden:string[]}
type Store = {exists?:boolean; generation?:string; revision?:number; values:Record<string,string>}
type Baseline = {owner:string; generation?:string; view:ModelView}
const prefix = 'hermes.desktop.'
const keys = ['favorite-models','collapsed-providers','model-presets','visible-models','known-models'].map(k=>prefix+k)
const invalid = 'Could not read Hermes Desktop preferences. No changes were made.'
function list(raw:unknown):string[] {
  if (!Array.isArray(raw) || raw.length > 20000 || raw.some(s=>typeof s !== 'string' || !s || s.length>2048 || /[\x00-\x1f]/.test(s)))
    throw Error(invalid)
  return [...new Set(raw)]
}
function presets(raw:unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error(invalid)
  const result:Presets = {}
  for (const [key,value] of Object.entries(raw)) {
    if (!key.includes('::') || key.length > 2048) continue
    const {effort,fast,serviceTier} = record(value)
    const speed = typeof fast === 'boolean' ? fast : typeof serviceTier === 'string' ? serviceTier !== 'normal' : undefined
    const level = typeof effort === 'string' && effort.length <= 100 ? effort : undefined
    if (level !== undefined || speed !== undefined)
      result[key] = {...(level !== undefined ? {effort:level}:{}), ...(speed !== undefined ? {fast:speed}:{})}
  }
  return result
}
function families({slug,models=[]}:Catalog[number]) {
  const names = new Set(models)
  const all = new Map<string,string[]>()
  for (const id of names) {
    const base = id.replace(/-(fast|\d{8})$/i,'')
    const name = names.has(base) ? base : id
    all.set(name,[...(all.get(name) ?? []),slug.toLowerCase()+'::'+id])
  }
  return all
}
const normalize = (id:string) => id.replace(/^[^:]+/,s=>s.toLowerCase())
export function reconcileModels(raw:ModelView, store:Store, catalog:Catalog, base?:ModelView) {
  const mine:ModelView = {stars:list(raw.stars),folded:list(raw.folded),presets:presets(raw.presets),hidden:list(raw.hidden)}
  const values = store.values
  const read = (i:number, fallback:string) => JSON.parse(values[keys[i]] ?? fallback)
  const merge = (prior:string[] = [],local:string[],remote:string[]) => {
    const previous = new Set(prior)
    const moved = (items:string[])=>{
      const current = new Set(items)
      return !isDeepStrictEqual(items.filter(id=>previous.has(id)),prior.filter(id=>current.has(id)))
    }
    return mergeList(prior,local,remote,String,!!base && (moved(local) || !moved(remote)))
  }
  const stars = merge(base?.stars,mine.stars,list(read(0,'[]')))
  const folded = merge(base?.folded,mine.folded,list(read(1,'[]')))
  const original = read(2,'{}')
  const remote = presets(original)
  const saved = {...original}
  for (const key of new Set([...Object.keys(base?.presets ?? {}),...Object.keys(mine.presets)])) {
    const entry = mine.presets[key]
    if (base ? isDeepStrictEqual(entry,base.presets[key]) : remote[key]) continue
    const next = {...record(saved[key])}
    delete next.effort
    delete next.fast
    delete next.serviceTier
    if (entry?.effort !== undefined) next.effort = entry.effort
    if (entry?.fast !== undefined) Object.assign(next,{fast:entry.fast,serviceTier:entry.fast?'priority':'normal'})
    if (Object.keys(next).length) saved[key] = next
    else delete saved[key]
  }
  const hidden = new Set(mine.hidden)
  const priorHidden = new Set(base?.hidden)
  const changes:Record<string,string|null> = {}
  function update(index:number, value:string[]|Presets) {
    const key = keys[index]
    if (isDeepStrictEqual(value,read(index,index===2?'{}':'[]'))) return
    changes[key] = Object.keys(value).length ? JSON.stringify(value) : null
  }
  update(0,stars)
  update(1,folded)
  update(2,saved)
  const publishVisibility = base ? !isDeepStrictEqual([...mine.hidden].sort(),base.hidden)
    : values[keys[3]] === undefined && !!hidden.size
  if (values[keys[3]] !== undefined || publishVisibility) {
    const visible = new Set(list(read(3,'[]')))
    const known = new Set(list(read(4,'[]')))
    const existing = new Set<string>()
    const existingGroups = new Set<string>()
    const visibleByGroup = new Map<string, string[]>()
    for (const id of visible) {
      const norm = normalize(id)
      existing.add(norm)
      const sep = norm.indexOf('::')
      if (sep >= 0) {
        const g = norm.slice(0, sep + 2)
        existingGroups.add(g)
        const bucket = visibleByGroup.get(g)
        if (bucket) bucket.push(id)
        else visibleByGroup.set(g, [id])
      }
    }
    const seen = new Set([...known].map(normalize))
    for (const provider of catalog) {
      const slug = provider.slug, group = slug.toLowerCase()+'::', off = group+'*'
      const models = families(provider)
      if (!models.size) continue
      const stored = existingGroups.has(group)
      const hasVisibility = values[keys[3]] !== undefined
      const edited = (k:string)=>base && priorHidden.has(k)!==hidden.has(k)
      const apply = (k:string,on:boolean)=>{ if (on) hidden.add(k); else hidden.delete(k) }
      if (hasVisibility && !edited(off)) apply(off,existing.has(group))
      for (const id of visibleByGroup.get(group) ?? [])
        if (id.endsWith('::') || models.has(id.slice(group.length))) visible.delete(id)
      let count = 0, index = 0
      for (const [family,ids] of models) {
        const id = slug+'::'+family
        const added = index++ < 50 && existing.size && (!stored || (seen.size && !seen.has(normalize(id))))
        known.add(id)
        if (hasVisibility && !edited(off) && !hidden.has(off) && !ids.some(edited))
          for (const k of ids) apply(k,!existing.has(normalize(id)) && !added)
        if (!hidden.has(off) && ids.some(k=>!hidden.has(k))) { visible.add(id); count++ }
      }
      if (!count) visible.add(slug+'::')
    }
    if (publishVisibility) {
      update(3,[...visible].sort())
      update(4,[...known].sort())
    }
  }
  for (const value of Object.values(changes)) if (value && value.length > 262144) throw Error(invalid)
  return {view:{stars,folded,presets:presets(saved),hidden:[...hidden].sort()}, changes}
}

export function preferencePath(home:string) {
  const dir = resolve(home)
  return join(basename(dirname(dir)).toLowerCase()==='profiles'?dirname(dirname(dir)):dir,'ui-preferences.json')
}
function snapshot(value:unknown, http = false): Store {
  const obj = record(value)
  if (http && obj.exists === false && obj.values === undefined) return {exists:false,values:{}}
  if (!obj.values || typeof obj.values !== 'object' || Array.isArray(obj.values) ||
      Object.values(obj.values).some(v=>typeof v !== 'string') ||
      (obj.generation !== undefined && typeof obj.generation !== 'string') ||
      (obj.revision !== undefined && (!Number.isSafeInteger(obj.revision) || Number(obj.revision)<0)) ||
      (obj.version !== undefined && obj.version !== 1)) throw Error(invalid)
  return obj as Store
}
const token = ()=>randomBytes(8).toString('hex')
export async function localModels(path:string, merge:(store:Store)=>ReturnType<typeof reconcileModels>) {
  const lock = path+'.lock', owner = join(lock,'owner'), id = token(), temp = path+'.tmp-'+id
  await mkdir(lock,{mode:0o700})
  try {
    await writeFile(owner,id,{mode:0o600,flag:'wx'})
    const info = await stat(path).catch(() => undefined)
    if (info && info.size > 8*1024*1024) throw Error(invalid)
    const store = info ? snapshot(JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''))) : {values:{}} as Store
    const {changes,view} = merge(store)
    if (Object.keys(changes).length) {
      for (const [key,value] of Object.entries(changes)) {
        if (!keys.includes(key)) throw Error(invalid)
        if (value === null) delete store.values[key]
        else store.values[key]=value
      }
      if (Object.keys(store.values).length>512 || JSON.stringify(store.values).length>2097152) throw Error(invalid)
      store.generation ||= token()
      store.revision = (store.revision ?? 0)+1
      await writeFile(temp,JSON.stringify({...store,version:1}),{mode:0o600,flag:'wx'})
      if (await readFile(owner,'utf8')!==id) throw Error(invalid)
      await rename(temp,path)
    }
    return {view,generation:store.generation}
  } finally {
    await rm(temp,{force:true}).catch(() => {})
    const held = await readFile(owner,'utf8').catch(() => undefined)
    if (held === id) {
      await rm(owner,{force:true}).catch(() => {})
      await rmdir(lock).catch(() => {})
    }
  }
}

export class DesktopPreferences {
  private storage:SealedFile<Baseline>
  private busy = false
  constructor(root:string,cipher:VaultCipher,private channel:string|AuthenticatedFetch) {
    this.storage = new SealedFile(root,cipher,'desktop-model-baseline')
  }
  async sync(owner:string, mine:ModelView, catalog:Catalog, valid:()=>boolean) {
    if (this.busy) throw Error('Model sync in progress.')
    this.busy = true
    try {
      const check = ()=>{if (!owner || !valid()) throw Error('The account changed. Reconnect to sync.')}
      check()
      this.storage.assertUnlocked()
      const prior = this.storage.read()
      if (prior && prior.owner !== owner) throw Error('The gateway identity changed. Review this window before syncing.')
      const merge = (store:Store) => {
        check()
        const base = prior && store.exists !== false && prior.generation===store.generation ? prior.view : undefined
        return reconcileModels(mine,store,catalog,base)
      }
      const channel = this.channel
      let next:Omit<Baseline,'owner'>
      if (typeof channel === 'string') next = await localModels(channel,merge)
      else {
        const send = async (changes?:Record<string,string|null>, seed=false)=>{
          check()
          const response = await channel('/api/ui-preferences',{
            method:changes?'PATCH':'GET',redirect:'error',signal:AbortSignal.timeout(15000),
            ...(changes ? {headers:{'Content-Type':'application/json'},body:JSON.stringify({values:changes,seed})} : {}),
          })
          if (!response.ok || response.redirected) throw Error('Hermes Desktop sync is unavailable.')
          return snapshot(await response.json(),true)
        }
        const store = await send()
        const {changes,view} = merge(store)
        const changed = Object.keys(changes)
        const first = !prior || store.exists === false || prior.generation !== store.generation
        const seed = first && changed.every(k=>store.values[k] === undefined)
        const latest = changed.length ? await send(changes,seed) : store
        for (const [key,value] of Object.entries(changes))
          if ((latest.values[key] ?? null)!==value) throw Error('Model preferences changed. Refresh to sync.')
        next = {view,generation:latest.generation}
      }
      check()
      await this.storage.saveAsync({owner,...next})
      return next.view
    } finally { this.busy=false }
  }
}
