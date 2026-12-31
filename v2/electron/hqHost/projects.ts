import { randomUUID } from 'node:crypto'
import type { HostStore, StoredChat } from './store'
import { HostError, type Fields } from './types'

// A project only keeps chats of all Bots together. It names no folder, and no Bot hears of it.

const most = 200
const longest = 120
const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const gone = () => new HostError('NOT_FOUND', 'This project was deleted.')
// The marks that turn text around would let one name look like another.
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const folded = (name: string) => name.normalize('NFC').toLowerCase()

type Row = { id: string; name: string; created: number; updated: number; chats: number }
type Deps = {
  store: HostStore
  now: () => number
  emit: (event: string, payload: Fields) => void
  /** One chat is in another project now, or in none. */
  moved: (chat: StoredChat) => void
}

export class HostProjects {
  constructor(private readonly deps: Deps) {}

  private rows() {
    return this.deps.store.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM chats c WHERE c.project=p.id AND c.kind='side' AND c.archived=0) AS chats
         FROM projects p ORDER BY p.created, p.rowid`,
      )
      .all() as Row[]
  }
  private one(value: unknown) {
    const id = typeof value === 'string' ? value.trim() : ''
    const row = id && this.rows().find((project) => project.id === id)
    if (!row) throw gone()
    return row
  }
  private name(value: unknown, self = '') {
    const name = typeof value === 'string' ? value.replace(controls, ' ').trim() : ''
    if (!name || name.length > longest) throw invalid('Choose a project name, up to 120 characters.')
    if (this.rows().some((project) => project.id !== self && folded(project.name) === folded(name)))
      throw new HostError('CONFLICT', 'You already have a project with this name.')
    return name
  }
  private view = ({ id, name, created, updated, chats }: Row): Fields => ({
    id, name, createdAt: created, updatedAt: updated, chatCount: chats,
  })

  list(): Fields {
    return { projects: this.rows().map(this.view) }
  }
  create(p: Fields): Fields {
    const name = this.name(p.name)
    if (this.rows().length >= most) throw invalid('HQ can keep 200 projects. Delete one you no longer need.')
    const id = randomUUID()
    const at = this.deps.now()
    this.deps.store.db.prepare('INSERT INTO projects(id,name,created,updated) VALUES(?,?,?,?)').run(id, name, at, at)
    this.deps.emit('projects.changed', {})
    return { project: this.view(this.one(id)) }
  }
  update(p: Fields): Fields {
    const { id } = this.one(p.id)
    this.deps.store.db.prepare('UPDATE projects SET name=?, updated=? WHERE id=?').run(this.name(p.name, id), this.deps.now(), id)
    this.deps.emit('projects.changed', {})
    return { project: this.view(this.one(id)) }
  }
  /** Its chats stay, in no project. */
  remove(p: Fields): Fields {
    const { id } = this.one(p.id)
    const { store } = this.deps
    const chats = store.chats().filter((chat) => chat.project === id)
    store.tx(() => {
      for (const chat of chats) store.saveChat(chat.sid, { project: '' })
      store.db.prepare('DELETE FROM projects WHERE id=?').run(id)
    })
    this.deps.emit('projects.changed', {})
    for (const chat of chats) this.deps.moved(chat)
    return { ok: true }
  }
  /** What to save on a chat for the `projectId` of a request. `null` means none. */
  place(value: unknown, kind: StoredChat['kind']): { project?: string } {
    if (value === undefined) return {}
    if (value === null) return { project: '' }
    if (typeof value !== 'string') throw invalid('Choose a project.')
    if (kind !== 'side') throw invalid('Only side chats can be in a project.')
    return { project: this.one(value).id }
  }
}
