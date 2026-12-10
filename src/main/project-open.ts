/** Shared project registration for the directory picker and authorized session-control tools. */
import { resolveProjectDirectory } from './project-directory-browser'
import { addOpenedProject } from './opened-projects'
import { canonicalProject } from './worktrees'
import { loadWorktreeProject } from './project-worktrees'

export async function openProjectDirectory(path: string, check?: () => void) {
  const picked = await resolveProjectDirectory(path)
  const cwd = await addOpenedProject(await canonicalProject(picked), check)
  return loadWorktreeProject(cwd)
}
