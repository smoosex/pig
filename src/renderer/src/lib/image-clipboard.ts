/**
 * Browser clipboard and raw-byte helpers for message and preview images.
 * Chromium's `ClipboardItem` reliably accepts `image/png`, so non-PNG sources are
 * transcoded via an offscreen canvas with an object-URL fallback when the visible
 * `<img>` element is cross-origin tainted.
 */

export function decodeDataUrl(src: string): Blob | null {
  const comma = src.indexOf(',')
  if (comma < 0) return null
  const header = src.slice(5, comma)
  const parts = header.split(';')
  const mimeType = parts[0]?.trim().toLowerCase() || 'application/octet-stream'
  const body = src.slice(comma + 1)
  if (parts.some((part) => part.trim().toLowerCase() === 'base64')) {
    const bin = atob(body.replace(/\s+/g, ''))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new Blob([bytes], { type: mimeType })
  }
  return new Blob([decodeURIComponent(body)], { type: mimeType })
}

export async function renderImageToPng(image: HTMLImageElement): Promise<Blob | null> {
  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) return null
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(image, 0, 0, image.naturalWidth, image.naturalHeight)
  return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
}

async function blobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png' && blob.size > 0) return blob
  const objectUrl = URL.createObjectURL(blob)
  try {
    const decoded = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('Failed to decode image'))
      img.src = objectUrl
    })
    const converted = await renderImageToPng(decoded)
    if (!converted) throw new Error('Failed to encode image as PNG')
    return converted
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function imageToPngBlob(src: string, imgEl: HTMLImageElement | null = null): Promise<Blob> {
  let raw: Blob | null = null
  if (src.startsWith('data:')) {
    raw = decodeDataUrl(src)
  } else {
    try {
      const res = await fetch(src)
      if (res.ok) raw = await res.blob()
    } catch {}
  }
  if (raw && raw.type === 'image/png' && raw.size > 0) return raw

  if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    try {
      const converted = await renderImageToPng(imgEl)
      if (converted) return converted
    } catch (error) {
      if (!raw || raw.size === 0) throw error
    }
  }

  if (raw && raw.size > 0) return await blobToPng(raw)
  throw new Error('Failed to read image')
}

export async function imageToRawBytes(src: string, imgEl: HTMLImageElement | null = null): Promise<Uint8Array> {
  if (src.startsWith('data:')) {
    const blob = decodeDataUrl(src)
    if (blob && blob.size > 0) return new Uint8Array(await blob.arrayBuffer())
  } else {
    try {
      const res = await fetch(src)
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (bytes.byteLength > 0) return bytes
      }
    } catch {}
  }
  if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    const png = await renderImageToPng(imgEl)
    if (png) return new Uint8Array(await png.arrayBuffer())
  }
  throw new Error('Failed to read image')
}

export async function copyImageToClipboard(src: string, imgEl: HTMLImageElement | null = null): Promise<void> {
  const pngBlob = await imageToPngBlob(src, imgEl)
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
}
