/**
 * External-agent-only interactive cards rendered above the composer:
 * - Permission confirmation cards (ACP `session/request_permission`)
 * - Compact live execution plan checklist (ACP `plan` updates)
 * Turn conversation rendering itself is handled directly by Pig's native `TurnView`.
 */
import { useState } from 'react'
import { CheckCircle2, Circle, ListChecks, LoaderCircle, ShieldAlert, Terminal } from 'lucide-react'
import type {
  ExternalAgentPermissionOption,
  ExternalAgentPermissionRequest,
  ExternalAgentPlanEntry,
  ExternalAgentToolLocation
} from '../../ipc/api'
import { useSessionsStore } from '../../stores/sessions'
import { useFilesStore } from '../../stores/files'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { matchOpenedWorkspaceFile } from '../../../../shared/file-links'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'

function openToolLocation(cwd: string, loc: ExternalAgentToolLocation): void {
  const projects = useSessionsStore.getState().projects
  const match = matchOpenedWorkspaceFile(loc.path, [cwd], projects)
  if (!match) return
  void useSessionsStore.getState().openFileTab(match.cwd, match.relativePath, { preview: true }).then(() => {
    if (loc.line) useFilesStore.getState().revealLine(match.cwd, match.relativePath, loc.line)
  })
}

export function ExternalAgentPlanCard({ entries }: { entries: ExternalAgentPlanEntry[] }) {
  const t = useT()
  return (
    <Card size="sm" className="gap-1.5">
      <CardHeader className="gap-1">
        <CardTitle className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ListChecks className="size-3.5" />
          {t('externalAgents.plan')}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        {entries.map((entry, index) => (
          <div key={index} className="flex items-start gap-2 text-xs">
            {entry.status === 'completed' ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
            ) : entry.status === 'in_progress' ? (
              <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-primary" />
            ) : (
              <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className={cn(entry.status === 'completed' && 'text-muted-foreground line-through')}>
              {entry.content}
            </span>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function permissionButtonVariant(kind: ExternalAgentPermissionOption['kind']): 'default' | 'outline' | 'ghost' | 'destructive' {
  if (kind === 'allow_once') return 'default'
  if (kind === 'allow_always') return 'outline'
  if (kind === 'reject_once' || kind === 'reject_always') return 'ghost'
  return 'outline'
}

export function ExternalAgentPermissionCard({
  request,
  cwd,
  onReply
}: {
  request: ExternalAgentPermissionRequest
  cwd: string
  onReply: (optionId: string | null) => Promise<void>
}) {
  const t = useT()
  const [submitting, setSubmitting] = useState(false)

  const choose = (optionId: string | null) => {
    if (submitting) return
    setSubmitting(true)
    void onReply(optionId).finally(() => setSubmitting(false))
  }

  return (
    <Card size="sm" className="border-warning/40 solid:border-warning/50">
      <CardHeader className="gap-1">
        <CardTitle className="flex items-center gap-1.5 text-xs font-medium text-warning">
          <ShieldAlert className="size-4 shrink-0" />
          <span>{t('externalAgents.permissionTitle')}</span>
          {request.kind ? <Badge variant="outline" className="ml-auto h-4 px-1.5 text-[10px]">{request.kind}</Badge> : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="break-words">{request.title}</span>
        </div>
        {request.locations && request.locations.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {request.locations.map((loc, idx) => (
              <button
                key={`${loc.path}:${idx}`}
                type="button"
                onClick={() => openToolLocation(cwd, loc)}
                className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
              >
                {loc.path}{loc.line ? `:${loc.line}` : ''}
              </button>
            ))}
          </div>
        ) : null}
        {request.description ? (
          <pre className="max-h-32 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-[11px] whitespace-pre-wrap break-words text-muted-foreground">
            {request.description}
          </pre>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
          {request.options.length > 0 ? (
            request.options.map((opt) => (
              <Button
                key={opt.optionId}
                size="xs"
                variant={permissionButtonVariant(opt.kind)}
                disabled={submitting}
                onClick={() => choose(opt.optionId)}
              >
                {opt.name}
              </Button>
            ))
          ) : (
            <Button size="xs" variant="ghost" disabled={submitting} onClick={() => choose(null)}>
              {t('common.cancel')}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
