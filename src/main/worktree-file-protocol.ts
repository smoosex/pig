/** Registers the `pig-file` scheme file tabs and markdown previews load worktree images through. */
import { protocol } from 'electron'
import { WORKTREE_FILE_SCHEME } from '../shared/worktree-files'

/** Call before app ready; the privileges cannot be granted afterwards. */
export function registerWorktreeFileScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: WORKTREE_FILE_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
    }
  ])
}

let imageModulePromise: Promise<typeof import('./files/image')> | null = null

export function handleWorktreeFiles(): void {
  protocol.handle(WORKTREE_FILE_SCHEME, async (request) => {
    imageModulePromise ??= import('./files/image')
    const { worktreeImageResponse } = await imageModulePromise
    return worktreeImageResponse(request.url)
  })
}
