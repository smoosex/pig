/**
 * Main-process interactive widget coordinator for the single non-blocking `show_widget` tool.
 * Validates specs, verifies owning window/session instance, and appends Bot cards into the Bot timeline.
 */
import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { WIDGET_CARD_MARKER, validateAndNormalizeWidgetSpec, type WidgetAgentHost, type WidgetSpec, type WidgetToolResult, type WidgetTurnCard } from '../../../shared/widgets'

export interface WidgetSessionLookup {
  sessionWindow(sessionId: string): BrowserWindow | undefined
  isSessionLive(sessionId: string): boolean
  sessionInstance?(sessionId: string): object | undefined
}
export interface WidgetBotTarget { win: BrowserWindow; appendCard(card: WidgetTurnCard, options?: { notifyVisible?: boolean }): Promise<void> }
export type BotWidgetTargetResolver = (sessionId: string, instance?: object) => WidgetBotTarget | undefined

const isAlive = (win: BrowserWindow | undefined): win is BrowserWindow => Boolean(win && !win.isDestroyed() && !win.webContents.isDestroyed())

let currentWidgetHost: WidgetAgentHost | undefined

export function registerWidgetAgentHost(host: WidgetAgentHost | undefined): void {
  currentWidgetHost = host
}

export function widgetAgentHost(): WidgetAgentHost | undefined {
  return currentWidgetHost
}

export function createWidgetService({ sessions, resolveBotTarget }: { sessions: WidgetSessionLookup; resolveBotTarget?: BotWidgetTargetResolver }): WidgetAgentHost {
  return {
    async render(sessionId: string, rawSpec: WidgetSpec, instance?: object): Promise<WidgetToolResult> {
      const spec = validateAndNormalizeWidgetSpec(rawSpec)
      const id = randomUUID()
      const card: WidgetTurnCard = { marker: WIDGET_CARD_MARKER, version: 1, id, spec }
      if (sessions.isSessionLive(sessionId)) {
        const expected = sessions.sessionInstance?.(sessionId)
        if ((!instance || !expected || expected === instance) && isAlive(sessions.sessionWindow(sessionId))) return { ok: true, id, rendered: true, card }
        return { ok: false, id, rendered: false, error: 'Interactive UI is unavailable for this session' }
      }
      const bot = (resolveBotTarget ?? (await import('../../bot/service')).liveBotWidgetTarget)?.(sessionId, instance)
      if (!bot || !isAlive(bot.win)) return { ok: false, id, rendered: false, error: 'Interactive UI is unavailable for this session' }
      await bot.appendCard(card, { notifyVisible: true })
      return { ok: true, id, rendered: true, card }
    }
  }
}

export const registerWidgetHost = (sessions: WidgetSessionLookup): void => registerWidgetAgentHost(createWidgetService({ sessions }))
