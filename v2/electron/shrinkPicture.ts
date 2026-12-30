import { nativeImage } from 'electron'

const MAX_PIXELS = 64_000_000
const SMALL_BYTES = 256 * 1024

function probeDimensions(data: Buffer, mime: string): { width: number; height: number } | undefined {
  if (mime === 'image/png') {
    if (
      data.length >= 24 &&
      data[0] === 0x89 &&
      data[1] === 0x50 &&
      data[2] === 0x4e &&
      data[3] === 0x47 &&
      data[4] === 0x0d &&
      data[5] === 0x0a &&
      data[6] === 0x1a &&
      data[7] === 0x0a
    ) {
      return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
    }
    return undefined
  }
  if (mime === 'image/jpeg') {
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return undefined
    let offset = 2
    while (offset + 4 <= data.length) {
      if (data[offset] !== 0xff) {
        offset++
        continue
      }
      while (offset < data.length && data[offset] === 0xff) offset++
      if (offset >= data.length) break
      const marker = data[offset++]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > data.length) break
      const segLen = data.readUInt16BE(offset)
      if (segLen < 2 || offset + segLen > data.length) break
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (segLen >= 7) {
          return { height: data.readUInt16BE(offset + 3), width: data.readUInt16BE(offset + 5) }
        }
        break
      }
      offset += segLen
    }
  }
  return undefined
}

// macOS decodes PNG and JPEG here. Any other format is left to the list.
export function shrinkPicture(data: Buffer, mime: string, edge = 480) {
  if (mime !== 'image/png' && mime !== 'image/jpeg') return
  const probed = probeDimensions(data, mime)
  if (probed) {
    if (probed.width <= 0 || probed.height <= 0 || probed.width * probed.height > MAX_PIXELS) return
    if (Math.max(probed.width, probed.height) <= edge && data.length <= SMALL_BYTES) return { data, mime }
  }
  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty()) return
  const { width, height } = image.getSize()
  if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) return
  const scale = edge / Math.max(width, height)
  if (scale >= 1)
    return data.length <= SMALL_BYTES ? { data, mime } : { data: image.toJPEG(82), mime: 'image/jpeg' }
  const small = image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: 'good',
  })
  return mime === 'image/png' ? { data: small.toPNG(), mime } : { data: small.toJPEG(82), mime }
}

/** Async helper that yields to the event loop before native decode/resize when shrinking large pictures. */
export async function shrinkPictureAsync(data: Buffer, mime: string, edge = 480) {
  if (mime !== 'image/png' && mime !== 'image/jpeg') return
  const probed = probeDimensions(data, mime)
  if (probed) {
    if (probed.width <= 0 || probed.height <= 0 || probed.width * probed.height > MAX_PIXELS) return
    if (Math.max(probed.width, probed.height) <= edge && data.length <= SMALL_BYTES) return { data, mime }
  }
  await new Promise<void>((resolve) => setImmediate(resolve))
  return shrinkPicture(data, mime, edge)
}
