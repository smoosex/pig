/**
 * In-pane image viewer rendered directly inside the enclosing conversation surface (`[data-image-preview-surface]`)
 * without spawning a full-window modal backdrop:
 * - Cursor-anchored mouse wheel & trackpad pinch zoom + clamped drag panning + double-click toggle
 * - Top-left resolution / format / file-size readout
 * - Top-right pinned high-contrast Copy (`Mod+C`) + Close (`Esc`) pills
 * - Bottom-center Minus / Scale% / Plus / `100%` ↔ `Fit` toolbar + bottom-right interactive minimap when zoomed
 */
import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, Minus, Plus, SquareArrowOutUpRight, X } from 'lucide-react'
import { toast } from 'sonner'
import { parseKanbanImageUrl } from '../../../shared/kanban'
import { SESSION_IMAGE_SCHEME } from '../../../shared/session-images'
import {
  parseLocalImageFileUrl,
  parseWorktreeFileUrl,
  WORKTREE_FILE_SCHEME
} from '../../../shared/worktree-files'
import { useT } from '../hooks/useT'
import { api } from '../ipc/api'
import { failureMessage } from '../lib/ipc-error'
import { IS_MAC, shortcutLabel } from '../lib/shortcuts'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from './ui/dropdown-menu'
import { Kbd } from './ui/kbd'
import { Separator } from './ui/separator'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip'

const MAX_SCALE = 8
const STAGE_PAD_X = 24
const STAGE_PAD_Y = 52
const MINIMAP_MAX_W = 156
const MINIMAP_MAX_H = 108

interface ImageMeta {
  format: string | null
  byteSize: number | null
}

function normalizeFormatLabel(mimeOrExt: string): string | null {
  const clean = mimeOrExt.trim().toLowerCase().replace(/^image\//, '').split(';')[0]
  if (!clean) return null
  if (clean === 'jpeg' || clean === 'jpg' || clean === 'jfif') return 'JPEG'
  if (clean === 'svg+xml' || clean === 'svg') return 'SVG'
  if (clean === 'x-icon' || clean === 'vnd.microsoft.icon' || clean === 'ico') return 'ICO'
  if (/^[a-z0-9]{2,6}$/.test(clean)) return clean.toUpperCase()
  return null
}

function inferExtensionFormat(src: string): string | null {
  const clean = src.split(/[?#]/, 1)[0] ?? ''
  const decoded = (() => {
    try {
      return decodeURIComponent(clean)
    } catch {
      return clean
    }
  })()
  const dot = decoded.lastIndexOf('.')
  const slash = Math.max(decoded.lastIndexOf('/'), decoded.lastIndexOf('\\'))
  if (dot <= slash + 1) return null
  return normalizeFormatLabel(decoded.slice(dot + 1))
}

function parseDataUrlMeta(src: string): ImageMeta | null {
  if (!src.startsWith('data:')) return null
  const comma = src.indexOf(',')
  if (comma === -1) return null
  const header = src.slice(5, comma)
  const mime = header.split(';')[0] ?? ''
  const format = normalizeFormatLabel(mime)
  if (!header.includes(';base64')) {
    return { format, byteSize: new TextEncoder().encode(src.slice(comma + 1)).byteLength }
  }
  const b64 = src.slice(comma + 1).replace(/\s+/g, '')
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  const byteSize = b64.length > 0 ? Math.max(0, Math.floor((b64.length * 3) / 4) - padding) : null
  return { format, byteSize }
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024
    return `${kb >= 100 ? kb.toFixed(1).replace(/\.0$/, '') : kb.toFixed(1).replace(/\.0$/, '')} KB`
  }
  const mb = bytes / (1024 * 1024)
  return `${mb.toFixed(1).replace(/\.0$/, '')} MB`
}

function isPigImageScheme(src: string): boolean {
  return src.startsWith(`${SESSION_IMAGE_SCHEME}:`) || src.startsWith(`${WORKTREE_FILE_SCHEME}:`)
}

function decodeDataUrl(src: string): Blob | null {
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

async function renderImageToPng(image: HTMLImageElement): Promise<Blob | null> {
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

async function imageToPngBlob(src: string, imgEl: HTMLImageElement | null): Promise<Blob> {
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

async function imageToRawBytes(src: string, imgEl: HTMLImageElement | null): Promise<Uint8Array> {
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

function hasLocalBackingFile(src: string): boolean {
  return Boolean(parseWorktreeFileUrl(src) || parseLocalImageFileUrl(src) !== null || parseKanbanImageUrl(src))
}

function inferSaveAsFileName(src: string, format: string | null): string {
  const worktree = parseWorktreeFileUrl(src)
  if (worktree) return worktree.path.split('/').pop() || 'image.png'
  const localPath = parseLocalImageFileUrl(src)
  if (localPath) return localPath.replace(/\\/g, '/').split('/').pop() || 'image.png'
  const clean = src.split(/[?#]/, 1)[0] ?? ''
  if (/^https?:/i.test(clean)) {
    try {
      const base = decodeURIComponent(new URL(clean).pathname.split('/').pop() ?? '')
      if (base && inferExtensionFormat(base)) return base
    } catch {}
  }
  const normalizedExt = format?.toLowerCase() === 'jpeg' ? 'jpg' : format?.toLowerCase()
  return `image.${normalizedExt && /^[a-z0-9]{2,6}$/.test(normalizedExt) ? normalizedExt : 'png'}`
}

const PILL_SURFACE_CLASS =
  'bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] shadow-glass-popover ring-1 ring-glass-card-border solid:bg-popover/95 solid:bg-none solid:shadow-sm solid:ring-border'

const TOP_ACTION_SURFACE_CLASS =
  'border border-glass-button-border bg-glass-button-background bg-[image:var(--glass-button-sheen)] shadow-glass-button solid:border-border solid:bg-background solid:bg-none solid:shadow-none solid:dark:border-input solid:dark:bg-input/30'

function ImagePreviewSurface({
  src,
  images,
  initialIndex = 0,
  standalone,
  onClose
}: {
  src: string
  images?: readonly string[]
  initialIndex?: number
  standalone: boolean
  onClose: () => void
}) {
  const t = useT()
  const overlayRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const minimapRef = useRef<HTMLDivElement>(null)

  const gallery = useMemo(() => (images && images.length > 0 ? images : [src]), [images, src])
  const clampIndex = useCallback(
    (value: number) => Math.max(0, Math.min(gallery.length - 1, value)),
    [gallery.length]
  )
  const [activeIndex, setActiveIndex] = useState(() => clampIndex(initialIndex))

  useEffect(() => {
    setActiveIndex(clampIndex(initialIndex))
  }, [initialIndex, src, clampIndex])

  const activeSrc = gallery[activeIndex] ?? src
  const hasGallery = gallery.length > 1
  const canPrev = hasGallery && activeIndex > 0
  const canNext = hasGallery && activeIndex < gallery.length - 1

  const naturalCacheRef = useRef<Map<string, { width: number; height: number }>>(new Map())
  const [measured, setMeasured] = useState<{ src: string; width: number; height: number } | null>(null)
  const [stageBox, setStageBox] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [manualViewState, setManualViewState] = useState<{
    src: string
    view: { scale: number; tx: number; ty: number }
  } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [metaState, setMetaState] = useState<{ src: string; meta: ImageMeta }>(() => ({
    src: activeSrc,
    meta: parseDataUrlMeta(activeSrc) ?? { format: inferExtensionFormat(activeSrc), byteSize: null }
  }))
  const [copied, setCopied] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const canOpenExternally = hasLocalBackingFile(activeSrc)

  // Derive per-image geometry & zoom synchronously from activeSrc so switching images never
  // renders a frame with the previous image's dimensions, zoom transform, or metadata.
  const natural = useMemo(() => {
    if (measured?.src === activeSrc) return { width: measured.width, height: measured.height }
    return naturalCacheRef.current.get(activeSrc) ?? null
  }, [measured, activeSrc])
  const manualView = manualViewState?.src === activeSrc ? manualViewState.view : null
  const meta = useMemo(
    () =>
      metaState.src === activeSrc
        ? metaState.meta
        : (parseDataUrlMeta(activeSrc) ?? { format: inferExtensionFormat(activeSrc), byteSize: null }),
    [metaState, activeSrc]
  )
  const activeSrcRef = useRef(activeSrc)
  activeSrcRef.current = activeSrc

  const setManualView = useCallback((view: { scale: number; tx: number; ty: number } | null) => {
    setManualViewState(view ? { src: activeSrcRef.current, view } : null)
  }, [])

  const recordNatural = useCallback((targetSrc: string, width: number, height: number) => {
    if (width <= 0 || height <= 0) return
    naturalCacheRef.current.set(targetSrc, { width, height })
    setMeasured((prev) =>
      prev?.src === targetSrc && prev.width === width && prev.height === height
        ? prev
        : { src: targetSrc, width, height }
    )
  }, [])

  const dragRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)
  const miniDragRef = useRef(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useLayoutEffect(() => {
    const img = imgRef.current
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      recordNatural(activeSrc, img.naturalWidth, img.naturalHeight)
    }
  }, [activeSrc, recordNatural])

  useEffect(() => {
    setManualViewState(null)
    setDragging(false)
    setCopied(false)
    setMenuOpen(false)
    dragRef.current = null
    miniDragRef.current = false

    const synchronous = parseDataUrlMeta(activeSrc)
    if (synchronous) {
      setMetaState({ src: activeSrc, meta: synchronous })
      return
    }
    const extFormat = inferExtensionFormat(activeSrc)
    setMetaState({ src: activeSrc, meta: { format: extFormat, byteSize: null } })
    const controller = new AbortController()
    void fetch(activeSrc, { signal: controller.signal })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || controller.signal.aborted) return
        setMetaState({
          src: activeSrc,
          meta: {
            format: normalizeFormatLabel(blob.type) ?? extFormat,
            byteSize: blob.size > 0 ? blob.size : null
          }
        })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [activeSrc])

  // Silently preload adjacent gallery images so next/prev switches hit cached natural dimensions on frame 1.
  useEffect(() => {
    if (!hasGallery || typeof Image === 'undefined') return
    let cancelled = false
    const preloads: HTMLImageElement[] = []
    for (const idx of [activeIndex - 1, activeIndex + 1]) {
      const neighborSrc = gallery[idx]
      if (!neighborSrc || naturalCacheRef.current.has(neighborSrc)) continue
      const img = new Image()
      if (isPigImageScheme(neighborSrc)) img.crossOrigin = 'anonymous'
      img.onload = () => {
        if (!cancelled && img.naturalWidth > 0 && img.naturalHeight > 0) {
          naturalCacheRef.current.set(neighborSrc, { width: img.naturalWidth, height: img.naturalHeight })
        }
      }
      img.src = neighborSrc
      preloads.push(img)
    }
    return () => {
      cancelled = true
      for (const img of preloads) {
        img.onload = null
        img.onerror = null
      }
    }
  }, [gallery, activeIndex, hasGallery])

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
  }, [])

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const width = el.clientWidth
      const height = el.clientHeight
      setStageBox((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const fitScale = useMemo(() => {
    if (!natural || natural.width <= 0 || natural.height <= 0 || stageBox.width <= 0 || stageBox.height <= 0) {
      return 1
    }
    const availW = Math.max(64, stageBox.width - STAGE_PAD_X * 2)
    const availH = Math.max(64, stageBox.height - STAGE_PAD_Y * 2)
    return Math.min(1, availW / natural.width, availH / natural.height)
  }, [natural, stageBox])

  const minScale = Math.min(0.1, fitScale * 0.5)
  const scale = manualView ? manualView.scale : fitScale
  const tx = manualView ? manualView.tx : 0
  const ty = manualView ? manualView.ty : 0
  const isAtFit =
    manualView === null ||
    (Math.abs(scale - fitScale) < 0.005 && Math.abs(tx) < 1 && Math.abs(ty) < 1)

  const hasMeasuredGeometry = Boolean(
    natural && natural.width > 0 && natural.height > 0 && stageBox.width > 0 && stageBox.height > 0
  )

  const clampPan = useCallback(
    (nextScale: number, rawTx: number, rawTy: number): { tx: number; ty: number } => {
      if (natural && natural.width > 0 && natural.height > 0 && stageBox.width > 0 && stageBox.height > 0) {
        const rw = natural.width * nextScale
        const rh = natural.height * nextScale
        const maxTx = rw > stageBox.width ? (rw - stageBox.width) / 2 + 24 : 0
        const maxTy = rh > stageBox.height ? (rh - stageBox.height) / 2 + 44 : 0
        return {
          tx: Math.max(-maxTx, Math.min(maxTx, rawTx)),
          ty: Math.max(-maxTy, Math.min(maxTy, rawTy))
        }
      }
      if (nextScale <= fitScale + 0.001) return { tx: 0, ty: 0 }
      return { tx: rawTx, ty: rawTy }
    },
    [natural, stageBox, fitScale]
  )

  const canPan = hasMeasuredGeometry
    ? natural!.width * scale > stageBox.width + 1 || natural!.height * scale > stageBox.height + 1
    : scale > fitScale + 0.001

  const liveStateRef = useRef({ scale, tx, ty, fitScale, minScale, clampPan })
  liveStateRef.current = { scale, tx, ty, fitScale, minScale, clampPan }

  const zoomTo = useCallback(
    (targetScale: number, anchor?: { clientX: number; clientY: number }) => {
      const current = liveStateRef.current
      const clampedScale = Math.min(MAX_SCALE, Math.max(current.minScale, targetScale))
      let rawTx = current.tx
      let rawTy = current.ty
      const el = stageRef.current
      if (anchor && el) {
        const rect = el.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          const dx = anchor.clientX - (rect.left + rect.width / 2)
          const dy = anchor.clientY - (rect.top + rect.height / 2)
          rawTx = dx - ((dx - current.tx) / current.scale) * clampedScale
          rawTy = dy - ((dy - current.ty) / current.scale) * clampedScale
        }
      } else if (el && current.scale > 0) {
        rawTx = (current.tx / current.scale) * clampedScale
        rawTy = (current.ty / current.scale) * clampedScale
      }
      const nextPan = current.clampPan(clampedScale, rawTx, rawTy)
      setManualView({ scale: clampedScale, tx: nextPan.tx, ty: nextPan.ty })
    },
    []
  )

  const resetToFit = useCallback(() => {
    setManualView(null)
  }, [])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const current = liveStateRef.current
      const normalizedDelta = event.deltaMode === 1 ? event.deltaY * 32 : event.deltaY
      let factor: number
      if (event.ctrlKey) {
        factor = Math.min(1.6, Math.max(1 / 1.6, Math.exp(-normalizedDelta * 0.01)))
      } else if (Math.abs(normalizedDelta) > 0) {
        const exp = Math.exp(-normalizedDelta * 0.0018)
        factor = Math.min(1.35, Math.max(1 / 1.35, exp === 1 ? (normalizedDelta < 0 ? 1.15 : 1 / 1.15) : exp))
      } else {
        return
      }
      const nextScale = Math.min(MAX_SCALE, Math.max(current.minScale, current.scale * factor))
      const rect = el.getBoundingClientRect()
      let rawTx = current.tx
      let rawTy = current.ty
      if (rect.width > 0 && rect.height > 0 && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        const dx = event.clientX - (rect.left + rect.width / 2)
        const dy = event.clientY - (rect.top + rect.height / 2)
        rawTx = dx - ((dx - current.tx) / current.scale) * nextScale
        rawTy = dy - ((dy - current.ty) / current.scale) * nextScale
      }
      const nextPan = current.clampPan(nextScale, rawTx, rawTy)
      setManualView({ scale: nextScale, tx: nextPan.tx, ty: nextPan.ty })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const handleCopy = useCallback(async () => {
    try {
      const pngBlob = await imageToPngBlob(activeSrc, imgRef.current)
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800)
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }, [activeSrc])

  const handleOpenExternally = useCallback(async () => {
    try {
      await api.openPreviewImageExternally(activeSrc)
    } catch (error) {
      toast.error(t('file.openFailed', { error: failureMessage(error) }))
    }
  }, [activeSrc, t])

  const handleRevealExternally = useCallback(async () => {
    try {
      await api.revealPreviewImageExternally(activeSrc)
    } catch (error) {
      toast.error(t('file.openFailed', { error: failureMessage(error) }))
    }
  }, [activeSrc, t])

  const handleSaveAs = useCallback(async () => {
    try {
      if (canOpenExternally) {
        await api.savePreviewImageAs({ url: activeSrc })
        return
      }
      const bytes = await imageToRawBytes(activeSrc, imgRef.current)
      await api.savePreviewImageAs({ bytes, suggestedName: inferSaveAsFileName(activeSrc, meta.format) })
    } catch (error) {
      toast.error(t('file.saveFailed', { error: failureMessage(error) }))
    }
  }, [activeSrc, canOpenExternally, meta.format, t])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const overlay = overlayRef.current
      if (!overlay || overlay.closest('[hidden], [inert]') || menuOpen) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (hasGallery && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          event.stopPropagation()
          setActiveIndex((prev) => Math.max(0, prev - 1))
          return
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault()
          event.stopPropagation()
          setActiveIndex((prev) => Math.min(gallery.length - 1, prev + 1))
          return
        }
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        (event.code === 'KeyC' || event.key.toLowerCase() === 'c') &&
        !window.getSelection()?.toString()
      ) {
        event.preventDefault()
        event.stopPropagation()
        void handleCopy()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose, handleCopy, hasGallery, gallery.length, menuOpen])

  const panFromMinimap = (clientX: number, clientY: number) => {
    const mini = minimapRef.current
    if (!mini || !natural || natural.width <= 0 || natural.height <= 0) return
    const rect = mini.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const fx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const fy = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
    const rw = natural.width * scale
    const rh = natural.height * scale
    const nextPan = clampPan(scale, (0.5 - fx) * rw, (0.5 - fy) * rh)
    setManualView({ scale, tx: nextPan.tx, ty: nextPan.ty })
  }

  const minimapGeometry = useMemo(() => {
    if (!canPan || !hasMeasuredGeometry || !natural) return null
    const ratio = Math.min(MINIMAP_MAX_W / natural.width, MINIMAP_MAX_H / natural.height)
    const width = Math.max(52, Math.round(natural.width * ratio))
    const height = Math.max(38, Math.round(natural.height * ratio))
    const rw = natural.width * scale
    const rh = natural.height * scale
    const imgLeft = stageBox.width / 2 + tx - rw / 2
    const imgTop = stageBox.height / 2 + ty - rh / 2
    const x0 = Math.max(0, Math.min(1, (0 - imgLeft) / rw))
    const y0 = Math.max(0, Math.min(1, (0 - imgTop) / rh))
    const x1 = Math.max(0, Math.min(1, (stageBox.width - imgLeft) / rw))
    const y1 = Math.max(0, Math.min(1, (stageBox.height - imgTop) / rh))
    return {
      width,
      height,
      leftPct: x0 * 100,
      topPct: y0 * 100,
      widthPct: Math.max(8, (x1 - x0) * 100),
      heightPct: Math.max(8, (y1 - y0) * 100)
    }
  }, [canPan, hasMeasuredGeometry, natural, scale, stageBox, tx, ty])

  const hasMetaHeader = Boolean(hasGallery || natural || meta.format || meta.byteSize !== null)
  const corsMode = isPigImageScheme(activeSrc) ? 'anonymous' : undefined

  return (
    <TooltipProvider>
      <div
        ref={overlayRef}
        role="dialog"
        aria-label={t('composer.imagePreview')}
        data-image-preview-overlay
        className={cn(
          'flex flex-col overflow-hidden select-none',
          standalone ? 'pointer-events-auto fixed inset-0 z-50 bg-background' : 'absolute inset-0 z-30'
        )}
      >
      {/* Top-left image metadata */}
      {hasMetaHeader ? (
        <div
          data-image-preview-meta
          className="pointer-events-none absolute top-3.5 left-4 z-20 flex items-center gap-2.5 rounded-full bg-background/75 px-3 py-1 text-xs tabular-nums ring-1 ring-border/40 solid:bg-chat-background/85"
        >
          {hasGallery ? (
            <span data-image-preview-counter className="font-semibold text-foreground">
              {activeIndex + 1} / {gallery.length}
            </span>
          ) : null}
          {natural ? (
            <span className="font-semibold text-foreground">
              {natural.width} × {natural.height}
            </span>
          ) : null}
          {meta.format ? <span className="text-muted-foreground">{meta.format}</span> : null}
          {meta.byteSize !== null ? (
            <span className="text-muted-foreground">{formatByteSize(meta.byteSize)}</span>
          ) : null}
        </div>
      ) : null}

      {/* Top-right compact Open/Save + Copy + Close controls aligned to h-6 */}
      <div className="absolute top-3.5 right-3.5 z-20 flex items-center gap-1.5">
        {canOpenExternally ? (
          <div className={cn('inline-flex h-6 shrink-0 items-center rounded-full', TOP_ACTION_SURFACE_CLASS)}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-image-preview-open-default
                  aria-label={t('file.openDefault')}
                  className="h-full rounded-l-full rounded-r-none border-0 pl-2 pr-1.5 text-glass-prompt-foreground active:translate-y-0 solid:text-foreground"
                  onClick={() => void handleOpenExternally()}
                >
                  <SquareArrowOutUpRight className="size-3" />
                </Button>
              </TooltipTrigger>
              {!menuOpen ? <TooltipContent side="bottom">{t('file.openDefault')}</TooltipContent> : null}
            </Tooltip>
            <Separator orientation="vertical" className="my-1 bg-glass-border solid:bg-border" />
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-image-preview-open-menu
                      aria-label={t('file.openWith')}
                      className="h-full rounded-l-none rounded-r-full border-0 pl-1 pr-1.5 text-muted-foreground"
                    >
                      <ChevronDown className="size-3" />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                {!menuOpen ? <TooltipContent side="bottom">{t('file.openWith')}</TooltipContent> : null}
              </Tooltip>
              <DropdownMenuContent align="end" className="z-[60]" onCloseAutoFocus={(event) => event.preventDefault()}>
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => void handleOpenExternally()}>
                    {t('file.openDefault')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void handleRevealExternally()}>
                    {t('file.reveal')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void handleSaveAs()}>
                    {t('file.saveAs')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-image-preview-save-as
                aria-label={t('file.saveAs')}
                onClick={() => void handleSaveAs()}
                className={cn(
                  'size-6 rounded-full text-glass-prompt-foreground hover:text-foreground solid:text-foreground',
                  TOP_ACTION_SURFACE_CLASS
                )}
              >
                <Download className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('file.saveAs')}</TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-image-preview-copy
              aria-label={copied ? t('common.copied') : t('common.copy')}
              onClick={() => void handleCopy()}
              className={cn(
                'size-6 rounded-full text-glass-prompt-foreground hover:text-foreground solid:text-foreground',
                TOP_ACTION_SURFACE_CLASS
              )}
            >
              {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <span className="inline-flex items-center gap-1.5">
              <span>{copied ? t('common.copied') : t('common.copy')}</span>
              <Kbd className="bg-transparent!">{shortcutLabel('Mod+KeyC').join(IS_MAC ? ' ' : '+')}</Kbd>
            </span>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-image-preview-close
              aria-label={t('common.close')}
              onClick={onClose}
              className={cn(
                'size-6 rounded-full text-glass-prompt-foreground hover:text-foreground solid:text-foreground',
                TOP_ACTION_SURFACE_CLASS
              )}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <span className="inline-flex items-center gap-1.5">
              <span>{t('common.close')}</span>
              <Kbd className="bg-transparent!">{shortcutLabel('Escape').join(IS_MAC ? ' ' : '+')}</Kbd>
            </span>
          </TooltipContent>
        </Tooltip>
      </div>

      {hasGallery ? (
        <>
          <div className="pointer-events-none absolute top-1/2 left-3.5 z-20 -translate-y-1/2">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-image-preview-prev
              disabled={!canPrev}
              aria-label={t('common.previousImage')}
              title={t('common.previousImage')}
              onClick={() => setActiveIndex((prev) => Math.max(0, prev - 1))}
              className={cn(
                'pointer-events-auto size-6 rounded-full text-glass-prompt-foreground hover:text-foreground active:translate-y-0! disabled:opacity-35 solid:text-foreground',
                TOP_ACTION_SURFACE_CLASS
              )}
            >
              <ChevronLeft className="size-3.5" />
            </Button>
          </div>
          <div className="pointer-events-none absolute top-1/2 right-3.5 z-20 -translate-y-1/2">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-image-preview-next
              disabled={!canNext}
              aria-label={t('common.nextImage')}
              title={t('common.nextImage')}
              onClick={() => setActiveIndex((prev) => Math.min(gallery.length - 1, prev + 1))}
              className={cn(
                'pointer-events-auto size-6 rounded-full text-glass-prompt-foreground hover:text-foreground active:translate-y-0! disabled:opacity-35 solid:text-foreground',
                TOP_ACTION_SURFACE_CLASS
              )}
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
        </>
      ) : null}

      {/* Main interactive pan & zoom stage */}
      <div
        ref={stageRef}
        data-image-preview-stage
        className={cn(
          'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden',
          canPan ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
        )}
        onDoubleClick={(event) => {
          if (isAtFit) {
            zoomTo(fitScale < 0.995 ? 1 : 2, { clientX: event.clientX, clientY: event.clientY })
          } else {
            resetToFit()
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !canPan || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return
          event.preventDefault()
          dragRef.current = { x: event.clientX, y: event.clientY, tx, ty }
          setDragging(true)
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (!dragRef.current || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return
          const nextPan = clampPan(
            scale,
            dragRef.current.tx + event.clientX - dragRef.current.x,
            dragRef.current.ty + event.clientY - dragRef.current.y
          )
          setManualView({ scale, tx: nextPan.tx, ty: nextPan.ty })
        }}
        onPointerUp={() => {
          dragRef.current = null
          setDragging(false)
        }}
        onPointerCancel={() => {
          dragRef.current = null
          setDragging(false)
        }}
      >
        <img
          key={activeSrc}
          ref={imgRef}
          data-image-preview-img
          src={activeSrc}
          crossOrigin={corsMode}
          alt=""
          draggable={false}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget
            const el = stageRef.current
            if (el) {
              const width = el.clientWidth
              const height = el.clientHeight
              setStageBox((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
            }
            if (naturalWidth > 0 && naturalHeight > 0) {
              recordNatural(activeSrc, naturalWidth, naturalHeight)
            }
          }}
          className={cn(
            'pointer-events-none select-none',
            hasMeasuredGeometry
              ? 'max-h-none max-w-none shrink-0'
              : 'max-h-[calc(100%-104px)] max-w-[calc(100%-48px)] object-contain'
          )}
          style={{
            ...(hasMeasuredGeometry && natural ? { width: natural.width, height: natural.height } : {}),
            transform: `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`,
            transformOrigin: 'center center'
          }}
        />
      </div>

      {/* Bottom-center zoom control pill */}
      <div className="pointer-events-none absolute inset-x-0 bottom-3.5 z-20 flex justify-center">
        <div
          data-image-preview-toolbar
          className={cn('pointer-events-auto flex items-center gap-0.5 rounded-full px-1.5 py-1', PILL_SURFACE_CLASS)}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('common.zoomOut')}
            title={t('common.zoomOut')}
            disabled={scale <= minScale + 0.001}
            onClick={() => zoomTo(scale / 1.25)}
            className="rounded-full"
          >
            <Minus className="size-3.5" />
          </Button>
          <span
            data-image-preview-scale
            className="min-w-12 px-1.5 text-center text-xs font-medium text-foreground tabular-nums"
          >
            {Math.round(scale * 100)}%
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('common.zoomIn')}
            title={t('common.zoomIn')}
            disabled={scale >= MAX_SCALE - 0.001}
            onClick={() => zoomTo(scale * 1.25)}
            className="rounded-full"
          >
            <Plus className="size-3.5" />
          </Button>
          <span className="mx-0.5 h-3.5 w-px bg-glass-border solid:bg-border" aria-hidden />
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-image-preview-preset
            onClick={() => {
              if (isAtFit) {
                zoomTo(1)
              } else {
                resetToFit()
              }
            }}
            className="rounded-full px-2.5 text-xs font-medium tabular-nums"
          >
            {isAtFit ? '100%' : t('common.zoomFit')}
          </Button>
        </div>
      </div>

      {/* Bottom-right interactive minimap when zoomed past viewport bounds */}
      {minimapGeometry ? (
        <div
          ref={minimapRef}
          data-image-preview-minimap
          style={{ width: minimapGeometry.width, height: minimapGeometry.height }}
          className="absolute right-3.5 bottom-3.5 z-20 cursor-pointer overflow-hidden rounded-lg bg-popover shadow-md ring-1 ring-border/80"
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.preventDefault()
            event.stopPropagation()
            miniDragRef.current = true
            event.currentTarget.setPointerCapture?.(event.pointerId)
            panFromMinimap(event.clientX, event.clientY)
          }}
          onPointerMove={(event) => {
            if (!miniDragRef.current) return
            panFromMinimap(event.clientX, event.clientY)
          }}
          onPointerUp={() => {
            miniDragRef.current = false
          }}
          onPointerCancel={() => {
            miniDragRef.current = false
          }}
        >
          <img
            src={activeSrc}
            crossOrigin={corsMode}
            alt=""
            draggable={false}
            className="pointer-events-none size-full object-cover opacity-50"
          />
          <div
            data-image-preview-minimap-viewport
            style={{
              left: `${minimapGeometry.leftPct}%`,
              top: `${minimapGeometry.topPct}%`,
              width: `${minimapGeometry.widthPct}%`,
              height: `${minimapGeometry.heightPct}%`
            }}
            className="pointer-events-none absolute rounded-xs border border-foreground/90 bg-background/15 ring-1 ring-background/75"
          />
        </div>
      ) : null}
      </div>
    </TooltipProvider>
  )
}

export function ImagePreview({
  src,
  images,
  initialIndex = 0,
  onClose
}: {
  src: string | null
  images?: readonly string[]
  initialIndex?: number
  onClose: () => void
}) {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const [target, setTarget] = useState<{ el: HTMLElement; standalone: boolean } | null>(null)

  useLayoutEffect(() => {
    if (!src) {
      setTarget(null)
      return
    }
    const surface = anchorRef.current?.closest<HTMLElement>('[data-image-preview-surface]') ?? null
    if (surface) {
      setTarget({ el: surface, standalone: false })
    } else if (typeof document !== 'undefined') {
      setTarget({ el: document.body, standalone: true })
    }
  }, [src])

  if (!src) return null

  return (
    <>
      <span ref={anchorRef} className="hidden" aria-hidden="true" />
      {target
        ? createPortal(
            <ImagePreviewSurface
              src={src}
              images={images}
              initialIndex={initialIndex}
              standalone={target.standalone}
              onClose={onClose}
            />,
            target.el
          )
        : null}
    </>
  )
}

export interface ImageGalleryContextValue {
  open: (src: string, triggerEl?: HTMLElement | null) => void
}

/**
 * Shared gallery scope for a single message (assistant reply, Bot bubble + attachments, etc.).
 * Any descendant marking `[data-gallery-image-src]` joins the same left/right navigable preview in
 * DOM order while deduplicating identical URLs (e.g. inline Markdown image + attachment chip).
 */
export const ImageGalleryContext = createContext<ImageGalleryContextValue | null>(null)

export function ImageGalleryScope({
  children,
  className
}: {
  children: ReactNode
  className?: string
}) {
  const scopeRef = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<{ images: string[]; index: number } | null>(null)

  const open = useCallback((src: string, triggerEl?: HTMLElement | null) => {
    const container = scopeRef.current
    if (!container) {
      setPreview({ images: [src], index: 0 })
      return
    }
    const nodes = [...container.querySelectorAll<HTMLElement>('[data-gallery-image-src]')]
    const images: string[] = []
    const indexByUrl = new Map<string, number>()
    let matchedIndex = -1
    for (const node of nodes) {
      const itemSrc = node.dataset.galleryImageSrc
      if (!itemSrc) continue
      let idx = indexByUrl.get(itemSrc)
      if (idx === undefined) {
        idx = images.length
        indexByUrl.set(itemSrc, idx)
        images.push(itemSrc)
      }
      if (triggerEl && node === triggerEl) matchedIndex = idx
    }
    if (images.length === 0) {
      setPreview({ images: [src], index: 0 })
      return
    }
    if (matchedIndex < 0) matchedIndex = indexByUrl.get(src) ?? 0
    setPreview({ images, index: matchedIndex })
  }, [])

  const contextValue = useMemo(() => ({ open }), [open])

  return (
    <ImageGalleryContext.Provider value={contextValue}>
      <div ref={scopeRef} className={className ?? 'contents'}>
        {children}
      </div>
      <ImagePreview
        src={preview ? (preview.images[preview.index] ?? null) : null}
        images={preview?.images}
        initialIndex={preview?.index ?? 0}
        onClose={() => setPreview(null)}
      />
    </ImageGalleryContext.Provider>
  )
}
