/**
 * Rotating playful waiting lines shared between workspace model-wait rows (`phase = 'waiting'`)
 * and Bot's phase-aware reasoning / tool-activity indicator.
 */
import { useEffect, useState } from 'react'
import type { BotActivityPhase } from '../../../../shared/bot'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'

export const WAIT_LINE_KEYS: readonly MessageKey[] = [
  'turn.placeholder1',
  'turn.placeholder2',
  'turn.placeholder3',
  'turn.placeholder4',
  'turn.placeholder5',
  'turn.placeholder6'
]

export const BOT_ACTIVITY_LINE_KEYS: Record<BotActivityPhase, readonly MessageKey[]> = {
  waiting: WAIT_LINE_KEYS,
  thinking: [
    'bot.wait.thinking1',
    'bot.wait.thinking2',
    'bot.wait.thinking3',
    'bot.wait.thinking4',
    'bot.wait.thinking5',
    'bot.wait.thinking6'
  ],
  tool_read: [
    'bot.wait.toolRead1',
    'bot.wait.toolRead2',
    'bot.wait.toolRead3',
    'bot.wait.toolRead4'
  ],
  tool_web: [
    'bot.wait.toolWeb1',
    'bot.wait.toolWeb2',
    'bot.wait.toolWeb3',
    'bot.wait.toolWeb4'
  ],
  tool_memory: [
    'bot.wait.toolMemory1',
    'bot.wait.toolMemory2',
    'bot.wait.toolMemory3',
    'bot.wait.toolMemory4'
  ],
  tool_delegate: [
    'bot.wait.toolDelegate1',
    'bot.wait.toolDelegate2',
    'bot.wait.toolDelegate3',
    'bot.wait.toolDelegate4'
  ],
  tool_write: [
    'bot.wait.toolWrite1',
    'bot.wait.toolWrite2',
    'bot.wait.toolWrite3',
    'bot.wait.toolWrite4'
  ],
  tool_ui: [
    'bot.wait.toolUi1',
    'bot.wait.toolUi2',
    'bot.wait.toolUi3',
    'bot.wait.toolUi4'
  ]
}

export function WaitLine({
  streaming,
  phase = 'waiting',
  intervalMs = 2800,
  className
}: {
  streaming: boolean
  phase?: BotActivityPhase
  intervalMs?: number
  className?: string
}) {
  const t = useT()
  const keys = BOT_ACTIVITY_LINE_KEYS[phase] ?? WAIT_LINE_KEYS
  const [state, setState] = useState(() => ({
    phase,
    index: Math.floor(Math.random() * keys.length)
  }))

  const activeIndex = state.phase === phase ? state.index % keys.length : Math.floor(Math.random() * keys.length)
  if (state.phase !== phase) {
    setState({ phase, index: activeIndex })
  }

  useEffect(() => {
    if (!streaming) return
    const id = window.setInterval(() => {
      setState((current) => {
        const pool = BOT_ACTIVITY_LINE_KEYS[phase] ?? WAIT_LINE_KEYS
        if (pool.length < 2) return { phase, index: 0 }
        const base = current.phase === phase ? current.index % pool.length : 0
        let next = base
        while (next === base) next = Math.floor(Math.random() * pool.length)
        return { phase, index: next }
      })
    }, intervalMs)
    return () => window.clearInterval(id)
  }, [streaming, phase, intervalMs])

  return (
    <span data-wait-line data-wait-phase={phase} className={cn(streaming && 'shimmer', className)}>
      {t(keys[activeIndex] ?? keys[0])}
    </span>
  )
}
