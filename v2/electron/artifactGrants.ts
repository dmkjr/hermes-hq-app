import {createHash} from 'node:crypto'
import {realpath,stat} from 'node:fs/promises'
import type {Tile} from '../src/shared/tiles'
import {safeArtifactPath} from '../src/shared/artifacts'
import {SealedFile,type VaultCipher} from './continuity'

const digest=(parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
type Grant={id:string;scope:string;file:string}
const MAX_GRANTS=120

async function identity(path:string) {
  const s=await stat(path,{bigint:true})
  if(!s.isFile())throw Error('Choose a regular file.')
  // A dashboard can refresh a report in place. Retargeting a symlink or
  // replacing the underlying file needs a new explicit selection.
  return digest([path,String(s.dev),String(s.ino),String(s.birthtimeNs)])
}

export class ArtifactGrants {
  private store:SealedFile<Grant[]>
  private indexedRows?:readonly Grant[]
  private byScope=new Map<string,Grant>()
  constructor(root:string,cipher:VaultCipher,private owner:(profile:string)=>string|undefined){
    this.store=new SealedFile(root,cipher,'pinned-file-access')
  }
  private scope(pin:Tile) {
    const owner=this.owner(pin.profile)
    return owner && digest([owner,pin.profile,pin.id,pin.value,pin.pinnedAt])
  }
  private lookup(scope:string):Grant|undefined {
    const rows=this.store.peek()
    if(!rows){
      this.indexedRows=undefined
      this.byScope.clear()
      return undefined
    }
    if(rows!==this.indexedRows){
      this.indexedRows=rows
      this.byScope.clear()
      for(const grant of rows){
        if(!this.byScope.has(grant.scope))this.byScope.set(grant.scope,grant)
        if(this.byScope.size>=MAX_GRANTS)break
      }
    }
    const hit=this.byScope.get(scope)
    if(hit){
      this.byScope.delete(scope)
      this.byScope.set(scope,hit)
    }
    return hit
  }
  async prepare(pin:Tile,path:string){
    const scope=this.scope(pin)
    if(!scope)return
    if(!safeArtifactPath(path))throw Error('This file cannot be opened as a tile.')
    const real=await realpath(path)
    if(real!==path||!safeArtifactPath(real))throw Error('Choose a regular local tile file.')
    const grant={id:digest([pin.id]),scope,file:await identity(real)}
    return ()=>this.change(grant.id,grant)
  }
  private change(id:string,add?:Grant) {
    try {
      const grants=(this.store.read()??[]).filter(g=>g.id!==id)
      if(add)grants.unshift(add)
      this.store.save(grants.slice(0,MAX_GRANTS))
      this.indexedRows=undefined
      this.byScope.clear()
    } catch { /* Locked Keychain. The original chat or picker is still required. */ }
  }
  forget(id:string){this.change(digest([id]))}
  async resolve(pin:Tile,local:string){
    if(!safeArtifactPath(local))throw Error('This file cannot be opened as a tile.')
    const scope=this.scope(pin)
    if(!scope)return
    let grant
    try {grant=this.lookup(scope)}catch{return}
    if(!grant)return
    const path=await realpath(local)
    if(path!==local||!safeArtifactPath(path))throw Error('Choose a regular local tile file.')
    if(await identity(path)!==grant.file)throw Error('This file changed. Choose it again before opening its preview.')
    return path
  }
}
