import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { get } from './store'

// The state of an interactive tile someone chose as its picture. It belongs to that exact file, so a new
// copy of the page draws itself again. Pictures stay on this Mac.
const name = 'hq-tile-pictures',
  kept = 60,
  maxMissing = kept * 4
type Saved = { key: string; hash: string; at: number; image: Blob }
const urls = new Map<string, { hash: string; url: string }>()
const missingKeys = new Set<string>()
const loadingKeys = new Set<string>()
const hashingSigs = new Set<string>()
const listeners = new Set<() => void>()
const tell = () => {
  for (const notify of listeners) notify()
}
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}
const slot = (id: string) => JSON.stringify([get().host?.gatewayId ?? '', id])

// Compact non-retaining fingerprint so multi-MB HTML strings are never pinned as Map keys.
function sourceSignature(source: string) {
  let h1 = 0x811c9dc5
  let h2 = 5381
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 = Math.imul(h2, 33) ^ code
  }
  return `${source.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`
}

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 2)
    request.onupgradeneeded = () => {
      const db = request.result
      const store = db.objectStoreNames.contains('pictures')
        ? request.transaction!.objectStore('pictures')
        : db.createObjectStore('pictures', { keyPath: 'key' })
      if (!store.indexNames.contains('by_at')) store.createIndex('by_at', 'at')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function run<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = use(db.transaction('pictures', mode).objectStore('pictures'))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally {
    db.close()
  }
}
export async function contentHash(source: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
function revokeKey(key: string) {
  const old = urls.get(key)
  if (old) URL.revokeObjectURL(old.url)
  urls.delete(key)
}
function addMissing(key: string) {
  missingKeys.delete(key)
  missingKeys.add(key)
  while (missingKeys.size > maxMissing) {
    const oldest = missingKeys.keys().next().value
    if (oldest === undefined) break
    missingKeys.delete(oldest)
  }
}
function trimUrls() {
  while (urls.size > kept) {
    const oldest = urls.keys().next().value
    if (oldest === undefined) break
    revokeKey(oldest)
  }
}
function show(key: string, saved?: Saved) {
  revokeKey(key)
  if (saved) {
    missingKeys.delete(key)
    urls.set(key, { hash: saved.hash, url: URL.createObjectURL(saved.image) })
    trimUrls()
  } else {
    addMissing(key)
  }
  tell()
}
async function prunePictures(): Promise<string[]> {
  const db = await open()
  const evicted: string[] = []
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('pictures', 'readwrite')
      const store = tx.objectStore('pictures')
      let settled = false
      const fail = (err: unknown) => {
        if (settled) return
        settled = true
        reject(err)
      }
      tx.oncomplete = () => {
        if (settled) return
        settled = true
        resolve()
      }
      tx.onerror = () => fail(tx.error)
      tx.onabort = () => fail(tx.error ?? new Error('Transaction aborted'))
      if (store.indexNames.contains('by_at') && typeof store.index('by_at').openKeyCursor === 'function') {
        let seen = 0
        const req = store.index('by_at').openKeyCursor(null, 'prev')
        req.onsuccess = () => {
          const cursor = req.result
          if (!cursor) return
          seen++
          if (seen > kept) {
            const pk = String(cursor.primaryKey)
            evicted.push(pk)
            store.delete(cursor.primaryKey)
          }
          cursor.continue()
        }
        req.onerror = () => fail(req.error)
        return
      }
      // Fallback: stream via cursor collecting only (key, at), never loading all blobs via getAll().
      const meta: { key: string; at: number }[] = []
      const req = store.openCursor()
      req.onsuccess = () => {
        const cursor = req.result
        if (cursor) {
          const val = cursor.value as Saved
          meta.push({ key: val.key, at: val.at })
          cursor.continue()
          return
        }
        for (const old of meta.sort((a, b) => b.at - a.at).slice(kept)) {
          evicted.push(old.key)
          store.delete(old.key)
        }
      }
      req.onerror = () => fail(req.error)
    })
  } finally {
    db.close()
  }
  return evicted
}
export async function savePicture(id: string, source: string, image: Blob) {
  const saved: Saved = { key: slot(id), hash: await contentHash(source), at: Date.now(), image }
  await run('readwrite', (store) => store.put(saved))
  show(saved.key, saved)
  const evicted = await prunePictures()
  if (evicted.length) {
    for (const key of evicted) revokeKey(key)
    tell()
  }
}
export async function clearPicture(id: string) {
  const key = slot(id)
  await run('readwrite', (store) => store.delete(key))
  show(key)
}

const hashes = new Map<string, { sig: string; hash: string }>()
/** The chosen picture for this exact page, once it has been read. */
export function useTilePicture(id: string, source: string | undefined) {
  const key = slot(id)
  const sig = useMemo(() => (source ? sourceSignature(source) : ''), [source])
  const url = useSyncExternalStore(subscribe, () => {
    if (!sig) return
    const found = urls.get(key)
    if (!found) return
    const entry = hashes.get(key)
    return entry && entry.sig === sig && entry.hash === found.hash ? found.url : undefined
  })
  const hasSaved = urls.get(key)?.url ?? (missingKeys.has(key) ? 'miss' : '')
  useEffect(() => {
    if (!source || !sig) return
    if (!urls.has(key) && !missingKeys.has(key) && !loadingKeys.has(key)) {
      loadingKeys.add(key)
      void run('readonly', (store) => store.get(key) as IDBRequest<Saved | undefined>)
        .then(
          (saved) => {
            if (saved) show(key, saved)
            else addMissing(key)
          },
          () => {},
        )
        .finally(() => {
          loadingKeys.delete(key)
        })
    }
    const existing = hashes.get(key)
    const sigKey = key + '\0' + sig
    if ((!existing || existing.sig !== sig) && !hashingSigs.has(sigKey)) {
      hashingSigs.add(sigKey)
      void contentHash(source)
        .then((value) => {
          hashes.delete(key)
          hashes.set(key, { sig, hash: value })
          while (hashes.size > kept * 2) {
            const oldest = hashes.keys().next().value
            if (oldest === undefined) break
            hashes.delete(oldest)
          }
          tell()
        })
        .finally(() => {
          hashingSigs.delete(sigKey)
        })
    }
  }, [key, source, sig, hasSaved])
  return url
}
