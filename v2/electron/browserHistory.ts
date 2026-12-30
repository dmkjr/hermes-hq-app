import {createHash} from 'node:crypto'
import type {BrowserHistoryCommand,SavedPages} from '../src/shared/browser'
import {savedURL} from '../src/shared/browser'
import {SealedFile,type VaultCipher} from './continuity'

type Book={
  pins:Record<string,string[]>
  groups:{identity:string;sid:string;pages:string[];active?:string}[]
}
function clean(raw:string[]){
  return [...new Set(raw.map(savedURL).filter((url):url is string=>!!url))]
}

export class BrowserHistory{
  private file:SealedFile<Book>
  constructor(root:string,storage:VaultCipher,private owner:(profile:string)=>string|undefined){
    this.file=new SealedFile(root,storage,'browser-tabs')
  }
  identity(profile:string){
    const home=this.owner(profile.startsWith('room:')?'default':profile)
    if(!profile||!home)throw Error('Connect to this Bot before restoring pages.')
    return createHash('sha256').update(JSON.stringify([home,profile])).digest('hex')
  }
  clear(){this.file.clear()}
  forget(identity:string){
    const saved=this.file.read()
    if(!saved)return
    delete saved.pins[identity]
    saved.groups=saved.groups.filter(g=>g.identity!==identity)
    this.file.save(saved)
  }
  perform(q:BrowserHistoryCommand):SavedPages{
    const identity=this.identity(q.profile)
    if(q.action==='restore'){
      const book=this.file.peek()??{pins:{},groups:[]}
      const pins=book.pins[identity]??[]
      const saved=!q.remember?undefined:book.groups.find(g=>g.identity===identity&&g.sid===q.sid)
      const pages=clean([...pins,...saved?.pages??[]]).slice(0,32)
      const active=saved?.active&&savedURL(saved.active)
      if(active&&!pages.includes(active))pages.splice(31,1,active)
      return {pages,active,pins:[...pins]}
    }
    const book=this.file.read()??{pins:{},groups:[]}
    const other=()=>book.groups.filter(group=>group.identity!==identity||group.sid!==q.sid)
    let pins=book.pins[identity]??[]
    if(q.action==='pin'){
      const url=savedURL(q.url)
      if(!url)throw Error('This address cannot be pinned.')
      pins=pins.filter(page=>page!==url)
      if(q.enabled){
        if(pins.length>=12)throw Error('Unpin one of the twelve pinned pages first.')
        pins.push(url)
      }
      if(pins.length)book.pins[identity]=pins
      else delete book.pins[identity]
      this.file.save(book)
    }else if(q.action==='forget'){
      if(q.sid)book.groups=other()
      this.file.save(book)
    }else if(q.action==='save'&&q.sid){
      const pages=clean(q.pages).slice(0,32)
      const active=q.active?savedURL(q.active):undefined
      book.groups=other()
      if(pages.length)book.groups.unshift({identity,sid:q.sid,pages,active})
      book.groups=book.groups.slice(0,32)
      this.file.save(book)
    }
    const saved=book.groups.find(g=>g.identity===identity&&g.sid===q.sid)
    const pages=clean([...pins,...saved?.pages??[]]).slice(0,32)
    const active=saved?.active&&savedURL(saved.active)
    if(active&&!pages.includes(active))pages.splice(31,1,active)
    return {pages,active,pins}
  }
}
