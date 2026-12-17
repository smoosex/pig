/**
 * Native Save As dialog helpers and verified preview-image path resolution for file tabs and
 * `ImagePreview` overlays. Resolves only regular files inside opened worktrees, explicit local
 * image paths, or persisted Kanban image attachments without following final-segment symlinks.
 */
import type { BrowserWindow } from 'electron'
import { dialog } from 'electron'
import { copyFile, lstat, writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { SaveFileAsResult } from '../../shared/api'
import { parseKanbanImageUrl } from '../../shared/kanban'
import {
  MAX_WORKTREE_IMAGE_BYTES,
  parseLocalImageFileUrl,
  parseWorktreeFileUrl,
  worktreeImageMimeType
} from '../../shared/worktree-files'
import { kanban } from '../features/kanban/service'
import { t } from '../i18n'
import { requireWorktree } from '../worktree-access'
import { openableLocalPath, openablePath } from './file'

function sanitizeSuggestedName(raw: string | undefined, fallback = 'image.png'): string {
  const base = raw ? basename(raw.replace(/\\/g, '/')).replace(/[\0\r\n]/g, '').trim() : ''
  return base && base !== '.' && base !== '..' ? base : fallback
}

function buildExtensionFilters(fileName: string): Electron.FileFilter[] | undefined {
  const ext = extname(fileName).replace(/^\./, '').toLowerCase()
  if (!ext || !/^[a-z0-9]{1,10}$/.test(ext)) return undefined
  return [{ name: ext.toUpperCase(), extensions: [ext] }]
}

/**
 * Resolves a renderer preview-image URL (`pig-file://worktree/...`, `pig-file://local/...`, or
 * `pig-image://kanban/...`) to its verified regular file on disk and suggested filename.
 */
export async function resolvePreviewImageFile(url: string): Promise<{ path: string; name: string } | null> {
  if (typeof url !== 'string' || !url.trim()) return null

  const worktreeTarget = parseWorktreeFileUrl(url)
  if (worktreeTarget) {
    if (!worktreeImageMimeType(worktreeTarget.path)) return null
    const root = await requireWorktree(worktreeTarget.cwd)
    const absolute = await openablePath(root, worktreeTarget.path)
    return { path: absolute, name: basename(absolute) }
  }

  const localPath = parseLocalImageFileUrl(url)
  if (localPath !== null) {
    if (!worktreeImageMimeType(localPath)) return null
    const absolute = await openableLocalPath(localPath)
    return { path: absolute, name: basename(absolute) }
  }

  const kanbanId = parseKanbanImageUrl(url)
  if (kanbanId) {
    const resolved = await kanban.resolveImagePath(kanbanId)
    if (!resolved) return null
    const info = await lstat(resolved.path).catch(() => null)
    if (!info || info.isSymbolicLink() || !info.isFile()) return null
    return resolved
  }

  return null
}

/** Prompts the user for a destination path and copies a verified regular source file there. */
export async function saveFileWithDialog(
  win: BrowserWindow,
  sourcePath: string,
  suggestedName?: string
): Promise<SaveFileAsResult> {
  const info = await lstat(sourcePath).catch(() => null)
  if (!info) throw new Error(t('error.missingEntry'))
  if (info.isSymbolicLink()) throw new Error(t('error.symlinkFollow'))
  if (!info.isFile()) throw new Error(t('error.notAFile'))

  const defaultName = sanitizeSuggestedName(suggestedName ?? basename(sourcePath), 'file')
  const filters = buildExtensionFilters(defaultName)
  const result = await dialog.showSaveDialog(win, {
    defaultPath: defaultName,
    ...(filters ? { filters } : {})
  })
  if (result.canceled || !result.filePath) return { saved: false }
  await copyFile(sourcePath, result.filePath)
  return { saved: true, path: result.filePath }
}

/** Prompts the user for a destination path and writes bounded in-memory image bytes there. */
export async function saveBytesWithDialog(
  win: BrowserWindow,
  bytes: Uint8Array,
  suggestedName?: string
): Promise<SaveFileAsResult> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_WORKTREE_IMAGE_BYTES) {
    throw new Error(t('error.notAFile'))
  }
  const defaultName = sanitizeSuggestedName(suggestedName, 'image.png')
  const filters = buildExtensionFilters(defaultName)
  const result = await dialog.showSaveDialog(win, {
    defaultPath: defaultName,
    ...(filters ? { filters } : {})
  })
  if (result.canceled || !result.filePath) return { saved: false }
  await writeFile(result.filePath, bytes)
  return { saved: true, path: result.filePath }
}
