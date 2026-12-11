/** Changes tabs are persisted by main and restored by the renderer using the same opaque id. */
export function changesTabId(cwd: string): string {
  return `diff:${cwd}`
}

/** One file tab per worktree and path: two worktrees hold a `src/main.ts` each, and they are not the same. */
export function fileTabId(cwd: string, path: string): string {
  return `file:${cwd}\u0000${path}`
}
