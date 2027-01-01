import { nativeImage, type NativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { constants, copyFile, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { imageSize } from './claw/browserImages'
import type { ShrinkPicture } from './hqHost/types'

/**
 * macOS goes by the name of a file and draws an icon for anything it can't read. So only what begins like a picture is
 * tried, under an ending that fits. The first two have no see-through pixels.
 */
const kinds: [string, RegExp, RegExp][] = [
  ['.jpg', /^\xff\xd8\xff/, /^\.jpe?g$/i],
  ['.heic', /^[^]{4}ftyp(heic|heix|heim|heis|hevc|mif1|msf1)/, /^\.hei[cf]$/i],
  ['.png', /^\x89PNG\r\n\x1a\n/, /^\.png$/i],
  ['.gif', /^GIF8[79]a/, /^\.gif$/i],
  ['.webp', /^RIFF[^]{4}WEBP/, /^\.webp$/i],
  ['.bmp', /^BM/, /^\.bmp$/i],
  ['.tiff', /^(II\*\0|MM\0\*)/, /^\.tiff?$/i],
]
const jpeg = (image: NativeImage) => ({ data: image.toJPEG(80), mime: 'image/jpeg' })
// Quick Look sometimes returns a 1024-square file icon for a valid JPEG. Ask ImageIO
// for the actual pixels off the main thread, then re-encode without the photo's metadata.
async function resizedPhoto(folder: string, path: string, edge: number) {
  const dir = await mkdtemp(join(folder, 'hq-phone-'))
  try {
    const output = join(dir, 'preview.png')
    // sips -Z truncates the short edge. Round to the nearest pixel for a known frame.
    const size = imageSize(await startOf(path, 128 * 1024))
    const scale = size && edge / Math.max(size.width, size.height)
    const pixels = (length: number) => String(Math.max(1, Math.round(length)))
    const resize = size && scale && scale < 1
      ? ['-z', pixels(size.height * scale), pixels(size.width * scale)]
      : ['-Z', String(edge)]
    await promisify(execFile)('/usr/bin/sips', [...resize, '-s', 'format', 'png', path, '--out', output],
      { timeout: 6000, env: {}, maxBuffer: 4096 })
    if ((await stat(output)).size > 16 * 1024 * 1024) return
    const image = nativeImage.createFromBuffer(await readFile(output))
    const { width, height } = image.getSize()
    if (image.isEmpty() || Math.max(width, height) > edge) return
    return jpeg(image)
  } finally {
    await rm(dir, { force: true, recursive: true }).catch(() => {})
  }
}

async function startOf(path: string, length = 16) {
  const file = await open(path)
  try {
    const start = Buffer.alloc(length)
    const { bytesRead } = await file.read(start, 0, length, 0)
    return start.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}
/**
 * JPEG has no see-through pixels. They would become black, so white goes behind them. A Bot's face is small enough to
 * keep them.
 */
function seeThrough(image: NativeImage, small: boolean) {
  // A thumbnail says it is square whatever is in it. Its own PNG knows the real size.
  const whole = nativeImage.createFromBuffer(image.toPNG())
  const bitmap = whole.toBitmap()
  let clear = false
  for (let i = 3; i < bitmap.length; i += 4) {
    const rest = 255 - bitmap[i]
    if (!rest) continue
    if (small) return { data: whole.toPNG(), mime: 'image/png' }
    clear = true
    // The colours are multiplied by the alpha already.
    for (const at of [i - 3, i - 2, i - 1]) bitmap[at] = Math.min(255, bitmap[at] + rest)
    bitmap[i] = 255
  }
  return jpeg(clear ? nativeImage.createFromBitmap(bitmap, whole.getSize()) : whole)
}

/**
 * A smaller copy of a picture, made by macOS itself away from the main thread. An animation becomes its first picture.
 * `folder` holds a picture for that long when it has no file of its own, or one with another ending.
 */
export const phonePicture = (folder: string): ShrinkPicture => async ({ path, data }, edge) => {
  if (process.platform !== 'darwin') return
  const start = (data ?? (await startOf(path!))).toString('latin1', 0, 16)
  const [ending, , fits] = kinds.find(([, begins]) => begins.test(start)) ?? []
  if (!ending || !fits) return
  const copy = path && fits.test(extname(path)) ? undefined : join(folder, 'phone-picture-' + randomUUID() + ending)
  try {
    if (copy && data) await writeFile(copy, data, { flag: 'wx', mode: 0o600 })
    else if (copy) await copyFile(path!, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    if (ending === '.jpg') return await resizedPhoto(folder, copy ?? path!, edge)
    const image = await nativeImage.createThumbnailFromPath(copy ?? path!, { width: edge, height: edge })
    if (image.isEmpty()) return
    const small = ending === '.heic' ? jpeg(image) : seeThrough(image, edge <= 256)
    return small.data.length ? small : undefined
  } finally {
    if (copy) await rm(copy, { force: true }).catch(() => {})
  }
}
