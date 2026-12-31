import { useLayoutEffect } from 'react'
import { get, pref, toast, useHQ } from './store'
import { wallpaper, type Place, type Wallpapers } from './shared/wallpaper'
import { drawnBackdrop, type Backdrop } from './shared/backdrops'
import { desktopKey } from './shared/macTheme'
import { clawLook } from './shared/availability'
import { wallpaperURL } from './wallpaperArt'
import './wallpaper.css'

// Only small settings and a picture revision go through preferences. The
// raster stays in this partition, outside backups, sync and window intents.
type Photo = { id: string; original: Blob; blurred: Blob }
function picture(place: Place, write?: Photo | null): Promise<Photo | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('hq-backgrounds', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('photos')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('photos', write === undefined ? 'readonly' : 'readwrite')
      const store = tx.objectStore('photos')
      const read = write === undefined ? store.get(place) : undefined
      if (write) store.put(write, place)
      if (write === null) store.delete(place)
      tx.oncomplete = () => resolve(read?.result)
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  })
}

async function encode(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024)
    throw Error('Choose a PNG, JPEG or WebP image up to 20 MB.')
  const bitmap = await createImageBitmap(file)
  try {
    // Re-encode the selected pixels without the source filename or metadata.
    const render = (blur: boolean) =>
      new Promise<Blob>((resolve, reject) => {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, (blur ? 720 : 2560) / Math.max(bitmap.width, bitmap.height))
        canvas.width = Math.max(1, Math.round(bitmap.width * scale))
        canvas.height = Math.max(1, Math.round(bitmap.height * scale))
        const ctx = canvas.getContext('2d')!
        if (blur) ctx.filter = 'blur(9px)'
        const pad = blur ? 24 : 0
        ctx.drawImage(bitmap, -pad, -pad, canvas.width + 2 * pad, canvas.height + 2 * pad)
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(Error('Couldn’t read that photo.'))),
          'image/webp',
          0.88,
        )
      })
    return { id: crypto.randomUUID(), original: await render(false), blurred: await render(true) }
  } finally {
    bitmap.close()
  }
}

const revisions = { app: 0, chat: 0 }
const writing = new Set<Place>()
export function forgetPicture(place: Place) {
  revisions[place]++
  if (writing.has(place) || get().prefs.wallpapers?.[place]?.photo)
    void picture(place, null).catch(() => toast('Couldn’t remove the local photo.'))
}

export async function choosePicture(place: Place, file: File) {
  const ticket = ++revisions[place]
  const photo = await encode(file)
  if (ticket !== revisions[place]) return
  writing.add(place)
  try {
    await picture(place, photo)
  } finally {
    writing.delete(place)
  }
  if (ticket !== revisions[place]) return
  const settings = get().prefs.wallpapers
  pref({
    wallpapers: {
      ...settings,
      [place]: { ...settings?.[place], photo: photo.id, preset: undefined, color: undefined },
      ...(place === 'chat' && { follow: false, lookLines: false }),
    },
  })
}

function usePicture(place: Place, id: string | undefined, blur: boolean, follow: boolean) {
  useLayoutEffect(() => {
    if (!id) return
    let active = true
    let url: string | undefined
    const style = document.documentElement.style
    const name = '--' + place + '-picture'
    void picture(follow ? 'app' : place)
      .then((value) => {
        if (!active) return
        if (value?.id !== id)
          return toast('Background photo unavailable. Choose another photo or remove it in Appearance.')
        url = URL.createObjectURL(blur ? value.blurred : value.original)
        style.setProperty(name, 'url("' + url + '")')
      })
      .catch(() => {
        if (active) toast('Couldn’t load the local background.')
      })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
      style.removeProperty(name)
    }
  }, [place, id, blur, follow])
}

/** Both looks of a built-in wallpaper. The style sheet shows the one for the current appearance. */
export function backdropLayers(
  choice: { preset?: Backdrop; color?: string },
  dark: boolean,
  size: 'full' | 'tile' | 'soft' = 'full',
) {
  const drawn = drawnBackdrop(choice, dark)
  if (drawn) return drawn
  const url = choice.preset && wallpaperURL(choice.preset, dark, size)
  return url ? 'url("' + new URL(url, document.baseURI).href + '")' : 'none'
}
function useBuiltIn(place: Place, preset: Backdrop | undefined, color: string | undefined, blur: boolean) {
  useLayoutEffect(() => {
    if (!preset && !color) return
    const style = document.documentElement.style
    const name = '--' + place + '-picture'
    for (const look of ['light', 'dark'] as const)
      style.setProperty(
        name + '-' + look,
        backdropLayers({ preset, color }, look === 'dark', blur ? 'soft' : 'full'),
      )
    style.setProperty(name, 'var(' + name + '-now)')
    return () => {
      for (const part of ['', '-light', '-dark']) style.removeProperty(name + part)
    }
  }, [place, preset, color, blur])
}
/** OpenClaw's desktop look draws its own lines behind chats, as on the iPhone. */
export const useContourLines = () =>
  useHQ((s) => clawLook(s.host) && s.prefs.appearance[desktopKey] === true)

export function useWallpapers() {
  const lines = useContourLines()
  const wallpapers: Wallpapers | undefined = useHQ((s) => s.prefs.wallpapers)
  const chatStyle = useHQ((s) => s.prefs.chatStyle)
  const app = wallpaper({ wallpapers, chatStyle }, 'app')
  const chat = wallpaper({ wallpapers, chatStyle }, 'chat', lines)
  usePicture('app', app.photo, app.blur, false)
  usePicture('chat', chat.photo, chat.blur, chat.follow)
  useBuiltIn('app', app.preset, app.color, app.blur)
  useBuiltIn('chat', chat.preset, chat.color, chat.blur)
  useLayoutEffect(() => {
    const root = document.documentElement
    // Words on a built-in wallpaper need the same backing as on a photo.
    const surface = (kind: string) => (kind === 'preset' || kind === 'color' ? 'photo' : kind)
    root.dataset.appBackground = surface(app.kind)
    root.dataset.chatBackground = surface(chat.kind)
    root.dataset.softCards = app.kind === 'plain' ? 'off' : (wallpapers?.cards ?? 'tinted')
    root.style.setProperty('--app-dim', app.dim + '%')
    root.style.setProperty('--chat-dim', chat.dim + '%')
  }, [app.kind, chat.kind, app.dim, chat.dim, wallpapers?.cards])
}
