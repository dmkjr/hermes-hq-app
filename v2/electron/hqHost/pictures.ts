import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { phonePictures } from './phoneRules'
import type { HostFile, ShrinkPicture } from './types'

/** What a client gets of a picture. `data` is base64. */
export type Shown = { data: string; mime: string }

/** The longest side of a picture and of a Bot's face on a phone, in pixels. */
const edges = { picture: 1600, avatar: 256 }
/** A picture this small is quick to send, and stays sharp or animated as it is. */
const small = 200 * 1024
/** Bytes that are worth reading at all. Nobody can attach more than this. */
const largest = 10 * 1024 * 1024
const kept = 24 * 1024 * 1024
/** Bots' pictures in one list. */
const avatars = { asIs: 64 * 1024, one: 200 * 1024, all: 1024 * 1024 }
const patience = 5000

/** Smaller copies of pictures for phones. Each is made once and kept while there is room. */
export class SmallPictures {
  /** Newest use last. A picture that can't be sent is kept too, so nobody tries it again and again. */
  private readonly copies = new Map<string, Shown | undefined>()
  private size = 0
  private readonly making = new Map<string, Promise<Shown | undefined>>()
  /** One at a time: ten photos at once would be felt everywhere on this Mac. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(private readonly shrink?: ShrinkPicture) {}

  /** A picture in a Bot's folder, small enough for a phone. */
  async file(file: Pick<HostFile, 'path' | 'mime'>): Promise<Shown | undefined> {
    try {
      const info = await lstat(file.path)
      if (!info.isFile() || info.size > largest) return
      return await this.once(`${file.path}:${info.size}:${info.mtimeMs}`, async () => {
        const less = info.size > small ? await this.make({ path: file.path }, edges.picture) : undefined
        if (less && less.data.length < info.size) return shown(less)
        if (info.size > phonePictures) return
        return shown({ data: await readFile(file.path), mime: file.mime })
      })
    } catch {
      // Its name still shows.
      return
    }
  }
  /** The same for bytes that were read already. `key` stands for exactly these. */
  bytes(key: string, data: Buffer, mime: string): Promise<Shown | undefined> {
    return this.once('bytes:' + key, async () => {
      const less = data.length > small ? await this.make({ data }, edges.picture) : undefined
      if (less && less.data.length < data.length) return shown(less)
      return data.length > phonePictures ? undefined : shown({ data, mime })
    }).catch(() => undefined)
  }
  /** Bots' pictures in the order of the list. One that can't be small is left out. */
  async avatars(all: string[]): Promise<string[]> {
    let room = avatars.all
    const out: string[] = []
    for (const avatar of all) {
      const less = await this.avatar(avatar)
      const fits = less.length <= room
      if (fits) room -= less.length
      out.push(fits ? less : '')
    }
    return out
  }
  private async avatar(avatar: string) {
    const [, data] = /^data:[\w/+.-]+;base64,([^]*)$/.exec(avatar) ?? []
    if (!data || avatar.length <= avatars.asIs) return avatar
    const copy = await this.once('avatar:' + createHash('sha256').update(avatar).digest('hex'), async () => {
      const less = await this.make({ data: Buffer.from(data, 'base64') }, edges.avatar).catch(() => undefined)
      return less && shown(less)
    }).catch(() => undefined)
    const less = copy ? `data:${copy.mime};base64,${copy.data}` : avatar
    const best = less.length < avatar.length ? less : avatar
    return best.length <= avatars.one ? best : ''
  }

  private once(key: string, make: () => Promise<Shown | undefined>) {
    if (this.copies.has(key)) {
      const copy = this.copies.get(key)
      this.copies.delete(key)
      this.copies.set(key, copy)
      return Promise.resolve(copy)
    }
    const under = this.making.get(key)
    if (under) return under
    const work = make().then((copy) => {
      this.copies.set(key, copy)
      this.size += copy?.data.length ?? 0
      for (const [old, { data } = { data: '' }] of this.copies) {
        if (this.size <= kept && this.copies.size <= 2000) break
        this.copies.delete(old)
        this.size -= data.length
      }
      return copy
    })
    this.making.set(key, work)
    const clear = () => void this.making.delete(key)
    work.then(clear, clear)
    return work
  }
  /** Rejects when it takes too long, so that the picture is tried again another time. */
  private async make(picture: Parameters<ShrinkPicture>[0], edge: number) {
    if (!this.shrink) return
    const turn = this.last.then(() => {
      let timer: NodeJS.Timeout | undefined
      return Promise.race([
        this.shrink!(picture, edge).catch(() => undefined),
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(Error('Too slow')), patience)
          timer.unref?.()
        }),
      ]).finally(() => clearTimeout(timer))
    })
    this.last = turn.catch(() => {})
    return turn
  }
}
const shown = ({ data, mime }: { data: Buffer; mime: string }): Shown => ({ data: data.toString('base64'), mime })
