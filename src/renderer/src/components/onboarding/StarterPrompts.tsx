/**
 * One-click starter prompts shown on a fresh project's empty home screen so new users can let
 * Pig introduce itself, preview themes/permissions, or map the current repository directly in chat.
 */
import { Compass, FolderTree, Palette } from 'lucide-react'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { useSettingsStore } from '../../stores/settings'
import { fillWidgetPromptDraft } from '../../stores/widgets'
import { glassPillInteractive } from './glass-surfaces'

interface StarterPromptSpec {
  id: string
  labelKey: MessageKey
  promptKey: MessageKey
  Icon: typeof Compass
}

const STARTERS: readonly StarterPromptSpec[] = [
  {
    id: 'discover',
    labelKey: 'onboarding.starterDiscoverLabel',
    promptKey: 'onboarding.starterDiscoverPrompt',
    Icon: Compass
  },
  {
    id: 'customize',
    labelKey: 'onboarding.starterCustomizeLabel',
    promptKey: 'onboarding.starterCustomizePrompt',
    Icon: Palette
  },
  {
    id: 'explore-project',
    labelKey: 'onboarding.starterProjectLabel',
    promptKey: 'onboarding.starterProjectPrompt',
    Icon: FolderTree
  }
]

export function StarterPrompts({ sessionId }: { sessionId: string | null | undefined }) {
  const t = useT()
  const checklistDismissed = useSettingsStore((s) => s.onboarding.checklistDismissed)
  const triedStarterPrompt = useSettingsStore((s) => s.onboarding.triedStarterPrompt)
  const setOnboarding = useSettingsStore((s) => s.setOnboarding)

  if (!sessionId || checklistDismissed) return null

  const applyPrompt = (prompt: string) => {
    fillWidgetPromptDraft('session', sessionId, prompt)
    if (!triedStarterPrompt) void setOnboarding({ triedStarterPrompt: true })
  }

  return (
    <div data-starter-prompts className="flex flex-wrap items-center justify-center gap-2 pt-3">
      {STARTERS.map(({ id, labelKey, promptKey, Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => applyPrompt(t(promptKey))}
          className={cn(
            'inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs text-glass-prompt-foreground/85 outline-none hover:text-glass-prompt-foreground focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring solid:text-muted-foreground solid:hover:text-foreground',
            glassPillInteractive
          )}
        >
          <Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span>{t(labelKey)}</span>
        </button>
      ))}
    </div>
  )
}
