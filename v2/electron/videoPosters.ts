import { createHash } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { SealedFile, type VaultCipher } from './continuity'
import { safeArtifactPath } from '../src/shared/artifacts'
import { videoFacts, type VideoFacts, type VideoRef } from '../src/shared/videoCard'

const keep = 80
type Deps = {
  root: string
  cipher: VaultCipher
  owner: (profile: string) => string | undefined
  /** Throws unless this window was given the file by the chat it names. */
  known: (ref: VideoRef) => unknown
}

// The picture and length of videos that were played in a chat. Asking for one
// never touches the video, so a reply alone can't start a download.
export class VideoPosters {
  private recent = new Map<string, VideoFacts>()
  private diskCount?: number
  private saves = 0
  constructor(private deps: Deps) {}

  async apply({ ref, save }: { ref: VideoRef; save?: VideoFacts }): Promise<VideoFacts | undefined> {
    const { profile, sid, path } = ref ?? {}
    if (
      typeof profile !== 'string' ||
      typeof sid !== 'string' ||
      !sid ||
      sid.length > 512 ||
      typeof path !== 'string' ||
      !safeArtifactPath(path)
    )
      return
    const owner = this.deps.owner(profile)
    if (!owner) return
    const id = createHash('sha256')
      .update(JSON.stringify([owner, profile, sid, path]))
      .digest('hex')
    const file = new SealedFile<VideoFacts>(this.deps.root, this.deps.cipher, id)
    if (save === undefined) {
      const hit = this.recent.get(id)
      if (hit) return this.remember(id, hit)
      try {
        const saved = videoFacts(file.peek())
        return saved && this.remember(id, saved)
      } catch {
        return // A locked or damaged copy is only a missing picture.
      }
    }
    const facts = videoFacts(save)
    if (!facts) return
    await this.deps.known({ profile, sid, path })
    if (this.deps.owner(profile) !== owner) return
    this.remember(id, facts)
    try {
      await file.saveAsync(facts)
      if (this.diskCount !== undefined) this.diskCount++
      if (this.diskCount === undefined || this.diskCount > keep || ++this.saves % 25 === 0) {
        await this.prune()
      }
    } catch {
      // Without secure storage the picture lasts until HQ quits.
    }
    return facts
  }

  private remember(id: string, facts: VideoFacts) {
    this.recent.delete(id)
    this.recent.set(id, facts)
    while (this.recent.size > keep) this.recent.delete(this.recent.keys().next().value!)
    return facts
  }

  private async prune() {
    const names = (await readdir(this.deps.root)).filter((name) => /^[a-f0-9]{64}\.bin$/.test(name))
    if (names.length <= keep) {
      this.diskCount = names.length
      return
    }
    const rows = await Promise.all(
      names.map(async (name) => ({ name, time: (await stat(join(this.deps.root, name))).mtimeMs })),
    )
    rows.sort((a, b) => b.time - a.time)
    await Promise.all(rows.slice(keep).map(({ name }) => rm(join(this.deps.root, name), { force: true })))
    this.diskCount = keep
  }
}
