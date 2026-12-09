/**
 * Main-process Generative UI coordinator for the single non-blocking `show_widget` tool.
 * Validates specs, verifies owning window/session instance, and appends Bot cards into the Bot timeline.
 */
import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { registerGenUiAgentHost } from '../plugins/pig-gen-ui-host'
import { GEN_UI_CARD_MARKER, validateAndNormalizeGenUiSpec, type GenUiSpec, type GenUiToolResult, type GenUiTurnCard } from '../../shared/gen-ui'

export interface GenUiSessionLookup {
  sessionWindow(sessionId: string): BrowserWindow | undefined
  isSessionLive(sessionId: string): boolean
  sessionInstance?(sessionId: string): object | undefined
}
export interface GenUiBotTarget { win: BrowserWindow; appendCard(card: GenUiTurnCard, options?: { notifyVisible?: boolean }): Promise<void> }
export type BotGenUiTargetResolver = (sessionId: string, instance?: object) => GenUiBotTarget | undefined

const isAlive = (win: BrowserWindow | undefined): win is BrowserWindow => Boolean(win && !win.isDestroyed() && !win.webContents.isDestroyed())

export function createGenUiService({ sessions, resolveBotTarget }: { sessions: GenUiSessionLookup; resolveBotTarget?: BotGenUiTargetResolver }) {
  return {
    async render(sessionId: string, rawSpec: GenUiSpec, instance?: object): Promise<GenUiToolResult> {
      const spec = validateAndNormalizeGenUiSpec(rawSpec)
      const id = randomUUID()
      const card: GenUiTurnCard = { marker: GEN_UI_CARD_MARKER, version: 1, id, spec }
      if (sessions.isSessionLive(sessionId)) {
        const expected = sessions.sessionInstance?.(sessionId)
        if ((!instance || !expected || expected === instance) && isAlive(sessions.sessionWindow(sessionId))) return { ok: true, id, rendered: true, card }
        return { ok: false, id, rendered: false, error: 'Interactive UI is unavailable for this session' }
      }
      const bot = (resolveBotTarget ?? (await import('../bot/service')).liveBotGenUiTarget)?.(sessionId, instance)
      if (!bot || !isAlive(bot.win)) return { ok: false, id, rendered: false, error: 'Interactive UI is unavailable for this session' }
      await bot.appendCard(card, { notifyVisible: true })
      return { ok: true, id, rendered: true, card }
    }
  }
}

export const registerGenUiHost = (sessions: GenUiSessionLookup): void => registerGenUiAgentHost(createGenUiService({ sessions }))
