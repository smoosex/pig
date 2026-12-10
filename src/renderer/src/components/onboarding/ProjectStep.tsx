/** Step 3 of the onboarding wizard: add one or more local project workspaces. */
import { Check, FolderPlus, GitBranch, Lightbulb } from 'lucide-react'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { useSessionsStore } from '../../stores/sessions'
import { ProjectAvatar } from '../sidebar/ProjectAvatar'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { StepHeader } from './demo-primitives'
import { glassCardInteractive, glassCardSurface, glassChipSurface } from './glass-surfaces'

export function ProjectStep({ onOpenProject }: { onOpenProject: () => void }) {
  const t = useT()
  const projects = useSessionsStore((s) => s.projects)

  return (
    <div className="flex flex-col gap-5">
      <StepHeader
        title={t('onboarding.projectTitle')}
        subtitle={t('onboarding.projectSubtitle')}
        trailing={
          projects.length > 0 ? (
            <Badge variant="secondary" className="gap-1 bg-success/12 text-success">
              <Check className="size-3" aria-hidden="true" />
              {t('onboarding.projectAddedBadge', { count: projects.length })}
            </Badge>
          ) : null
        }
      />

      {projects.length === 0 ? (
        <button
          type="button"
          onClick={onOpenProject}
          className={cn(
            'group flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-dashed px-6 py-10 text-center outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
            glassCardInteractive
          )}
        >
          <span className="flex size-12 items-center justify-center rounded-2xl border border-primary/40 bg-primary/14 bg-[image:var(--glass-button-sheen)] text-primary shadow-[0_8px_20px_-6px_color-mix(in_srgb,var(--primary)_45%,transparent),var(--glass-card-edge-shadow)] transition-transform duration-150 group-hover:scale-105 motion-reduce:transition-none solid:bg-none solid:shadow-none">
            <FolderPlus className="size-6" aria-hidden="true" />
          </span>
          <div className="space-y-1">
            <div className="text-sm font-medium text-foreground">{t('onboarding.projectPickAction')}</div>
            <div className="text-xs text-muted-foreground">{t('onboarding.projectPickHint')}</div>
          </div>
        </button>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex max-h-52 flex-col gap-2 overflow-y-auto">
            {projects.map((project, index) => {
              const primaryBranch = project.worktrees?.find((w) => w.isPrimary)?.branch
              return (
                <div
                  key={project.cwd}
                  className={cn('flex items-center gap-3 rounded-xl px-3.5 py-2.5', glassCardSurface)}
                >
                  <ProjectAvatar name={project.name} index={index} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">{project.name}</span>
                      {primaryBranch ? (
                        <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground', glassChipSurface)}>
                          <GitBranch className="size-3" aria-hidden="true" />
                          {primaryBranch}
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{project.cwd}</div>
                  </div>
                  <Check className="size-4 shrink-0 text-success" aria-hidden="true" />
                </div>
              )
            })}
          </div>
          <div>
            <Button type="button" variant="outline" size="sm" onClick={onOpenProject}>
              <FolderPlus data-icon="inline-start" />
              {t('onboarding.projectAddAnother')}
            </Button>
          </div>
        </div>
      )}

      <div className={cn('flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-xs text-muted-foreground', glassCardSurface)}>
        <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span>{t('onboarding.projectSkipTip')}</span>
      </div>
    </div>
  )
}
