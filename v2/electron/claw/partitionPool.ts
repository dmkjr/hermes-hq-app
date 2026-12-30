import { session } from 'electron'

export type PartitionLease = {
  name: string
  site: Electron.Session
  release: () => Promise<void>
}

// Electron has no session.destroy(); every unique partition string permanently
// registers a Chromium StoragePartition/NetworkContext for the process lifetime.
// Reuse a small bounded pool of fixed non-persistent partition names and wipe
// storage + connections before handing any slot back out.
type Waiter = {
  resolve: (name: string) => void
  reject: (err: unknown) => void
}

export class PartitionPool {
  private free: string[] = []
  private created = 0
  private waiters: Waiter[] = []

  constructor(
    private readonly prefix: string,
    private readonly maxSlots: number,
  ) {}

  private returnSlot(name: string) {
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve(name)
    else this.free.push(name)
  }

  async acquire(signal?: AbortSignal): Promise<PartitionLease> {
    if (signal?.aborted) throw signal.reason ?? Error('Aborted')
    let name = this.free.pop()
    if (!name) {
      if (this.created < this.maxSlots) {
        name = this.prefix + '-' + this.created++
      } else {
        name = await new Promise<string>((resolve, reject) => {
          const onAbort = () => {
            const idx = this.waiters.indexOf(entry)
            if (idx >= 0) this.waiters.splice(idx, 1)
            reject(signal?.reason ?? Error('Aborted'))
          }
          const entry: Waiter = {
            resolve: (slot) => {
              signal?.removeEventListener('abort', onAbort)
              resolve(slot)
            },
            reject: (err) => {
              signal?.removeEventListener('abort', onAbort)
              reject(err)
            },
          }
          if (signal) signal.addEventListener('abort', onAbort, { once: true })
          this.waiters.push(entry)
        })
      }
    }
    let site: Electron.Session
    try {
      site = session.fromPartition(name, { cache: false })
    } catch (error) {
      this.returnSlot(name)
      throw error
    }
    let released = false
    const release = async () => {
      if (released) return
      released = true
      await Promise.allSettled([
        site.clearData?.().catch(() => {}),
        site.closeAllConnections?.().catch(() => {}),
      ])
      this.returnSlot(name)
    }
    return { name, site, release }
  }
}

export const clawFetchPool = new PartitionPool('hq-claw-fetch', 8)
export const clawWindowPool = new PartitionPool('hq-claw-win', 16)
