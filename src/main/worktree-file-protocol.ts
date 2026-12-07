/** Registers the `pig-file` scheme file tabs and markdown previews load worktree images through. */
import { protocol, type CustomScheme } from 'electron'
import { WORKTREE_FILE_SCHEME } from '../shared/worktree-files'

/** Register before app ready; `corsEnabled` lets `file://` renderers fetch and copy images. */
export const worktreeFileScheme: CustomScheme = {
  scheme: WORKTREE_FILE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}

let imageModulePromise: Promise<typeof import('./files/image')> | null = null

export function handleWorktreeFiles(): void {
  protocol.handle(WORKTREE_FILE_SCHEME, async (request) => {
    imageModulePromise ??= import('./files/image')
    const { worktreeImageResponse } = await imageModulePromise
    return worktreeImageResponse(request.url)
  })
}
