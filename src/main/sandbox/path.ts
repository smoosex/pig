/** Resolves permission paths without executing helpers, including not-yet-created files. */
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export function realTarget(path: string, links = 0): string {
  if (links > 40) throw new Error('Too many symbolic links in permission path')
  let existing = resolve(path)
  const rest: string[] = []
  const stepUp = (error: unknown): void => {
    const parent = dirname(existing)
    if (parent === existing) throw error
    rest.unshift(existing.slice(parent.length).replace(/^[/\\]/, ''))
    existing = parent
  }
  for (;;) {
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(existing)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      stepUp(error)
      continue
    }
    if (stat.isSymbolicLink()) {
      return realTarget(join(resolve(dirname(existing), readlinkSync(existing)), ...rest), links + 1)
    }
    try {
      return join(realpathSync.native(existing), ...rest)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // macOS TCC can deny realpath() on a protected container even after lstat proved it is not a symlink;
      // stepping up still canonicalizes every ancestor symlink without weakening path checks.
      if (code !== 'ENOENT' && code !== 'EPERM' && code !== 'EACCES') throw error
      stepUp(error)
    }
  }
}
