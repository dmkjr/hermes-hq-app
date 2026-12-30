import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { draftKeyOK, labelOnly, shelfCopy, type DraftIndex, type DraftRef, type Shelf } from '../src/shared/continuity'
import type { Files, FileGrant } from './files'
import { AttachmentQueue } from '../src/shared/attachmentQueue'
import type { Attachment, Ops } from '../src/shared/types'
import { maxChatFiles } from '../src/shared/attachmentLimit'

export type VaultCipher = {
  isEncryptionAvailable():boolean
  getSelectedStorageBackend?():string
  encryptString(plain:string):Buffer
  decryptString(sealed:Buffer):string
}

type SealedCacheEntry = {
  cipher: VaultCipher
  decryptFn: VaultCipher['decryptString']
  encryptFn: VaultCipher['encryptString']
  stamp: string
  value: unknown
}

const MAX_SEALED_BYTES = 16 * 1024 * 1024
const MAX_SEALED_CACHE = 128

function statStamp(path: string): { stamp: string; size: bigint } | undefined {
  try {
    const st = statSync(path, { bigint: true })
    return { stamp: `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}:${st.size}`, size: st.size }
  } catch {
    return undefined
  }
}

async function statStampAsync(path: string): Promise<{ stamp: string; size: bigint } | undefined> {
  try {
    const st = await stat(path, { bigint: true })
    return { stamp: `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}:${st.size}`, size: st.size }
  } catch {
    return undefined
  }
}

export class SealedFile<T> {
  private static cache = new Map<string, SealedCacheEntry>()
  private static gen = new Map<string, number>()
  private static queues = new Map<string, Promise<void>>()
  private readonly path:string
  constructor(private root:string,private cipher:VaultCipher,name:string) {
    this.path=join(root,name+'.bin')
  }
  private static putCache(path: string, entry: SealedCacheEntry) {
    SealedFile.cache.delete(path)
    SealedFile.cache.set(path, entry)
    if (SealedFile.cache.size > MAX_SEALED_CACHE) {
      const oldest = SealedFile.cache.keys().next().value
      if (oldest !== undefined) SealedFile.cache.delete(oldest)
    }
  }
  private static bumpGen(path: string): number {
    const next = (SealedFile.gen.get(path) ?? 0) + 1
    SealedFile.gen.set(path, next)
    if (SealedFile.gen.size > MAX_SEALED_CACHE * 4) {
      const oldest = SealedFile.gen.keys().next().value
      if (oldest !== undefined && oldest !== path) SealedFile.gen.delete(oldest)
    }
    return next
  }
  assertUnlocked(){
    if (!this.cipher.isEncryptionAvailable() || this.cipher.getSelectedStorageBackend?.()==='basic_text')
      throw Error('Unlock secure storage to save offline data.')
  }
  private loadCached():T|undefined {
    const info = statStamp(this.path)
    if (!info) {
      SealedFile.cache.delete(this.path)
      return undefined
    }
    this.assertUnlocked()
    const cached = SealedFile.cache.get(this.path)
    if (
      cached &&
      cached.cipher === this.cipher &&
      cached.decryptFn === this.cipher.decryptString &&
      cached.encryptFn === this.cipher.encryptString &&
      cached.stamp === info.stamp
    ) {
      SealedFile.cache.delete(this.path)
      SealedFile.cache.set(this.path, cached)
      return cached.value as T
    }
    try {
      if (info.size > BigInt(MAX_SEALED_BYTES)) throw Error()
      const parsed = JSON.parse(this.cipher.decryptString(readFileSync(this.path))) as T
      SealedFile.putCache(this.path, {
        cipher: this.cipher,
        decryptFn: this.cipher.decryptString,
        encryptFn: this.cipher.encryptString,
        stamp: info.stamp,
        value: parsed,
      })
      return parsed
    } catch {
      SealedFile.cache.delete(this.path)
      throw Error('Could not open the encrypted offline copy. Unlock secure storage and try again.')
    }
  }
  read():T|undefined {
    const data = this.loadCached()
    return data === undefined ? undefined : structuredClone(data)
  }
  /** Read-only cached snapshot without cloning. Callers must not mutate the returned value. */
  peek():Readonly<T>|undefined {
    return this.loadCached()
  }
  save(next:T) {
    this.assertUnlocked()
    SealedFile.bumpGen(this.path)
    const temp=this.path+'.'+randomUUID()
    try {
      const snapshot = structuredClone(next)
      const bytes=this.cipher.encryptString(JSON.stringify(snapshot))
      if (bytes.length>MAX_SEALED_BYTES) throw Error()
      mkdirSync(this.root,{recursive:true,mode:0o700})
      writeFileSync(temp,bytes,{flag:'wx',mode:0o600})
      renameSync(temp,this.path)
      const info = statStamp(this.path)
      if (info) {
        SealedFile.putCache(this.path, {
          cipher: this.cipher,
          decryptFn: this.cipher.decryptString,
          encryptFn: this.cipher.encryptString,
          stamp: info.stamp,
          value: snapshot,
        })
      } else {
        SealedFile.cache.delete(this.path)
      }
    } catch {
      SealedFile.cache.delete(this.path)
      rmSync(temp,{force:true})
      throw Error('Could not replace the encrypted offline copy.')
    }
  }
  async saveAsync(next:T):Promise<void> {
    this.assertUnlocked()
    const gen = SealedFile.bumpGen(this.path)
    let snapshot: T
    let bytes: Buffer
    try {
      snapshot = structuredClone(next)
      bytes = this.cipher.encryptString(JSON.stringify(snapshot))
      if (bytes.length > MAX_SEALED_BYTES) throw Error()
    } catch {
      throw Error('Could not replace the encrypted offline copy.')
    }
    const prior = SealedFile.queues.get(this.path) ?? Promise.resolve()
    const run = prior
      .catch(() => {})
      .then(async () => {
        if (SealedFile.gen.get(this.path) !== gen) return
        const temp = this.path + '.' + randomUUID()
        try {
          await mkdir(this.root, { recursive: true, mode: 0o700 })
          if (SealedFile.gen.get(this.path) !== gen) return
          await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
          if (SealedFile.gen.get(this.path) !== gen) {
            await rm(temp, { force: true }).catch(() => {})
            return
          }
          await rename(temp, this.path)
          if (SealedFile.gen.get(this.path) === gen) {
            const info = await statStampAsync(this.path)
            if (info && SealedFile.gen.get(this.path) === gen) {
              SealedFile.putCache(this.path, {
                cipher: this.cipher,
                decryptFn: this.cipher.decryptString,
                encryptFn: this.cipher.encryptString,
                stamp: info.stamp,
                value: snapshot,
              })
            }
          }
        } catch {
          if (SealedFile.gen.get(this.path) === gen) SealedFile.cache.delete(this.path)
          await rm(temp, { force: true }).catch(() => {})
          throw Error('Could not replace the encrypted offline copy.')
        }
      })
    const tracked = run
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        if (SealedFile.queues.get(this.path) === tracked) SealedFile.queues.delete(this.path)
      })
    SealedFile.queues.set(this.path, tracked)
    await run
  }
  clear(){
    SealedFile.bumpGen(this.path)
    SealedFile.cache.delete(this.path)
    rmSync(this.path,{force:true})
  }
}
import {uniqueLinks} from '../src/shared/draftLinks'
type SavedDraft = DraftRef & {owner:string; files: FileGrant[];links?:string[]}
export class Continuity {
  private history:SealedFile<Shelf>
  private drafts:SealedFile<SavedDraft[]>
  private recovery = new AttachmentQueue(3)
  private restoring?: { generation: string; account: string; rows: Map<string, SavedDraft>; expiry: NodeJS.Timeout }
  constructor(
    root: string,
    cipher: VaultCipher,
    private files: Files,
    private home: (profile: string) => string | undefined,
    private account: () => string = () => root,
  ) {
    this.history=new SealedFile(root,cipher,'recent-chats')
    this.drafts=new SealedFile(root,cipher,'draft-attachments')
  }
  recent():Shelf|undefined {
    const data=this.history.read()
    if (data) return shelfCopy(data)
  }
  keep(data:Shelf){
    const copy = shelfCopy(data)
    if (copy.bots.length) this.history.save(copy)
  }
  clear(){this.history.clear()}
  forget(profile:string){
    for (const [owner, row] of this.restoring?.rows ?? [])
      if (row.profile === profile) this.restoring?.rows.delete(owner)
    const saved=this.history.read()
    if(saved){
      const chats=saved.chats.filter(c=>c.profile!==profile)
      this.history.save({bots:saved.bots.filter(b=>b.id!==profile),chats,selected:chats.find(c=>c.key===saved.selected)?.key??chats[0]?.key??''})
    }
    const attachments=this.drafts.read()
    if(attachments)this.drafts.save(attachments.filter(row=>row.profile!==profile))
  }
  /** The files of every saved draft, and which of them belong to a Bot that is here now. */
  draftFiles(){
    const rows=this.drafts.read()??[]
    return rows.flatMap(row=>row.files.map(({file,fingerprint})=>({id:file.id,profile:row.profile,name:file.name,fingerprint,
      bytes:file.bytes,here:draftKeyOK(row.key,row.profile)&&this.owner(row)===row.owner})))
  }
  private owner({profile,key}:DraftRef) {
    if (!draftKeyOK(key,profile)) throw Error('Choose a valid chat.')
    const root=this.home(profile.startsWith('room:')?'default':profile)
    if (!root) return
    return createHash('sha256').update(JSON.stringify([root,profile,key])).digest('hex')
  }
  endRestore() {
    clearTimeout(this.restoring?.expiry)
    this.restoring?.rows.clear()
    this.restoring = undefined
  }
  index(generation?: string): DraftIndex[] {
    if (generation !== undefined) {
      if (typeof generation !== 'string' || !generation || generation.length > 128) throw Error('Invalid restore.')
      this.endRestore()
    }
    const rows = new Map<string, SavedDraft>()
    const index: DraftIndex[] = []
    for (const row of this.drafts.read() ?? []) {
      const { profile, key, owner, files, links } = row
      if (!owner || this.owner(row) !== owner || rows.has(owner)) continue
      if (!Array.isArray(files) || files.length > maxChatFiles ||
          files.some(g => !g?.file?.id || typeof g.fingerprint !== 'string'))
        throw Error('Could not read the encrypted attachments.')
      rows.set(owner, row)
      index.push({ profile, key, labels: files.map(g => labelOnly(g.file)),
        ...(links?.length ? { links: uniqueLinks(links) } : {}) })
    }
    // Ordinary label lookups never retain grants or supersede an active restore.
    if (generation && rows.size) {
      const account = this.account()
      const expiry = setTimeout(() => this.endRestore(), 60_000).unref()
      this.restoring = { generation, account, rows, expiry }
    }
    return index
  }
  remember(ref:DraftRef & {ids:string[];links?:string[]}) {
    const links=uniqueLinks(ref.links??[])
    const {key,profile,ids}=ref
    const owner=this.owner(ref)
    if (!owner || !Array.isArray(ids) || ids.length>maxChatFiles) throw Error('Connect the owning Bot before saving attachments.')
    const existing=this.drafts.read()??[]
    const before=existing.find(d=>d.owner===owner)
    const next=existing.filter(d=>d.owner!==owner)
    const files=ids.map(id=>{
      const prior=before?.files.find(g=>g.file.id===id)
      return prior ?? this.files.draftGrant(id)
    })
    if (files.length || links.length) next.unshift({key,profile,owner,files,links})
    if (next.length) this.drafts.save(next)
    else this.drafts.clear()
    this.restoring?.rows.delete(owner)
  }
  async restore(input: Ops['restoreFiles'][0]) {
    const batch = this.restoring
    if (!batch || batch.generation !== input.generation) return
    if ('finish' in input) {
      this.endRestore()
      return
    }
    const owner = this.owner(input)
    if (!owner) return
    const draft = batch.rows.get(owner)
    if (!draft || draft.key !== input.key || draft.profile !== input.profile) return
    const current = () =>
      this.restoring === batch && batch.rows.get(owner) === draft &&
      this.account() === batch.account && this.owner(input) === owner
    return this.recovery.run(async () => {
      if (!current()) return
      this.drafts.assertUnlocked()
      const prepared: (() => Attachment)[] = []
      // One file at a time per chat. Other chats can progress even when a
      // volume is slow. Never publish half of a superseded selection.
      for (const grant of draft.files) {
        if (!current()) return
        batch.expiry.refresh()
        prepared.push(await this.files.prepareRecovery(grant))
      }
      // An earlier path may have been replaced while a later check was
      // waiting on a slow volume. Keep rechecks in the same worker slot.
      for (let i = 0; i < prepared.length - 1; i++) {
        if (!current()) return
        batch.expiry.refresh()
        prepared[i] = await this.files.prepareRecovery(draft.files[i])
      }
      if (!current()) return
      this.drafts.assertUnlocked()
      batch.rows.delete(owner)
      return prepared.map(publish => publish())
    })
  }
}
