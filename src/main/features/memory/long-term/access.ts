/** Stable project identity; Bot scratch workspace must not inherit its enclosing development checkout. */
import type { ExtensionContext } from '@earendil-works/pi-coding-agent'
import { join } from 'node:path'
import { realTarget } from '../../../sandbox/path'
import { within } from '../../../sandbox/policy'
import { sessionWorkspace } from '../../../sandbox/workspace'
export interface MemoryAccess { project: string; session: string; cwd: string }

export function isBotMemoryCwd(cwd: string): boolean {
  const real = realTarget(cwd)
  const botWorkspace = realTarget(join(process.env.PIG_DIR || join(process.cwd(), '.pig'), 'bot', 'workspace'))
  return within(botWorkspace, real)
}

export async function memoryAccess(ctx: Pick<ExtensionContext, 'cwd' | 'sessionManager'>): Promise<MemoryAccess> {
  const workspace = await sessionWorkspace(ctx.cwd)
  const session = ctx.sessionManager.getSessionId()
  // Development Bot workspace sits inside the Pig repository. It must never inherit
  // that enclosing repository's project memories merely because Git discovery walks upwards.
  const bot = isBotMemoryCwd(workspace.cwd)
  return { project: bot ? `bot:${session}` : workspace.gitCommonDir ?? workspace.cwd, session, cwd: workspace.cwd }
}
