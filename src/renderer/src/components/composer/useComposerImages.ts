import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { worktreeImageMimeType } from '../../../../shared/worktree-files'
import { t } from '../../lib/i18n'
import { useComposerDraftsStore, type DraftImage } from '../../stores/composer-drafts'

export interface PastedImage {
  id: string
  mimeType: string
  data: string
  url: string
}

export function clipboardImages(event: Pick<ClipboardEvent, 'clipboardData'>): File[] {
  const data = event.clipboardData
  if (!data) return []
  if (data.files.length > 0) {
    return [...data.files].filter((file) => file.type.startsWith('image/'))
  }
  return [...data.items].flatMap((item) => {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) return []
    const file = item.getAsFile()
    return file ? [file] : []
  })
}

export function readImage(file: File): Promise<PastedImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Failed to read image'))
        return
      }
      const comma = reader.result.indexOf(',')
      const data = comma === -1 ? reader.result : reader.result.slice(comma + 1)
      // A zero-byte file decodes to nothing; accepting it would only produce a thumbnail that
      // never renders and an image the prompt path drops without saying so.
      if (data.length === 0) {
        reject(new Error('Empty image file'))
        return
      }
      resolve({
        id: crypto.randomUUID(),
        mimeType: file.type || worktreeImageMimeType(file.name) || 'image/png',
        data,
        url: URL.createObjectURL(file)
      })
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'))
    reader.onabort = () => reject(new Error('Image read aborted'))
    reader.readAsDataURL(file)
  })
}

/** Owns preview URLs and rejects paste results that belong to a cleared draft. */
export function useComposerImages(sessionId: string | null) {
  const restoreVersion = useComposerDraftsStore((state) => sessionId
    ? state.drafts[sessionId]?.restoreVersion ?? 0 : 0)
  const [images, setImages] = useState<PastedImage[]>([])
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const currentImages = useRef<PastedImage[]>([])
  const generation = useRef(0)
  const currentSession = useRef(sessionId)
  currentSession.current = sessionId

  const release = useCallback(() => {
    generation.current++
    for (const image of currentImages.current) URL.revokeObjectURL(image.url)
    currentImages.current = []
  }, [])

  const save = () => {
    const target = currentSession.current
    if (target) useComposerDraftsStore.getState().setImages(target,
      currentImages.current.map(({ id, mimeType, data }) => ({ id, mimeType, data })))
  }

  const clear = useCallback(() => {
    release()
    save()
    setImages([])
    setPreview(null)
    setError(null)
  }, [release])

  useLayoutEffect(() => release, [sessionId, release])

  useLayoutEffect(() => {
    const saved = sessionId ? useComposerDraftsStore.getState().drafts[sessionId] : undefined
    // A promotion removes submitted IDs, not reads still in flight for the next draft.
    if (saved?.focusOnRestore) release()
    const previous = currentImages.current
    const next = (saved?.images ?? []).map(image => previous.find(item =>
      item.id === image.id && item.mimeType === image.mimeType && item.data === image.data
    ) ?? { ...image, url: `data:${image.mimeType};base64,${image.data}` })
    for (const image of previous) if (!next.includes(image)) URL.revokeObjectURL(image.url)
    currentImages.current = next
    setImages(next)
    setPreview(url => next.some(image => image.url === url) ? url : null)
    setError(null)
  }, [sessionId, release, restoreVersion])

  const add = useCallback(async (files: File[]) => {
    const startedFor = currentSession.current
    const startedAt = generation.current
    const results = await Promise.allSettled(files.map(readImage))
    const added = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])

    // FileReader can finish after sending, switching sessions, or unmounting.
    if (startedAt !== generation.current || startedFor !== currentSession.current) {
      for (const image of added) URL.revokeObjectURL(image.url)
      return
    }
    currentImages.current = [...currentImages.current, ...added]
    save()
    setImages(currentImages.current)
    setError(results.some((result) => result.status === 'rejected') ? t('composer.imageReadFailed') : null)
  }, [])

  const remove = useCallback((id: string) => {
    const image = currentImages.current.find((item) => item.id === id)
    if (!image) return
    URL.revokeObjectURL(image.url)
    currentImages.current = currentImages.current.filter((item) => item.id !== id)
    save()
    setImages(currentImages.current)
    setPreview((current) => current === image.url ? null : current)
  }, [])

  const restore = useCallback((saved: (DraftImage | PastedImage)[]) => {
    const restored = saved.map((image) => ({
      ...image,
      url: `data:${image.mimeType};base64,${image.data}`
    }))
    currentImages.current = [...restored, ...currentImages.current]
    save()
    setImages(currentImages.current)
  }, [])

  return { images, preview, error, setPreview, add, clear, remove, restore, getImages: () => currentImages.current }
}
