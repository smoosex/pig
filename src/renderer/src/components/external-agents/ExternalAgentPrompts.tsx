/**
 * External-agent-only interactive cards rendered above or in place of the composer:
 * - Permission approvals (ACP `session/request_permission`), reusing Pig's native `ApprovalCardView`
 * - Compact live execution plan checklist (ACP `plan` updates)
 * Turn conversation rendering itself is handled directly by Pig's native `TurnView`.
 */
import { useMemo } from 'react'
import { CheckCircle2, Circle, ListChecks, LoaderCircle } from 'lucide-react'
import type {
  ExternalAgentPermissionRequest,
  ExternalAgentPlanEntry,
  ExternalAgentToolLocation
} from '../../ipc/api'
import { useSessionsStore } from '../../stores/sessions'
import { useFilesStore } from '../../stores/files'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { matchOpenedWorkspaceFile } from '../../../../shared/file-links'
import { ApprovalCardView, type ApprovalChoiceOption } from '../composer/ApprovalPrompt'
import { Badge } from '../ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'

const IGNORED_PERMISSION_INPUT_KEYS = new Set([
  'WaitMsBeforeAsync',
  'NotificationTimeoutSeconds',
  'IsDaemon',
  'toolSummary',
  'SafeToAutoRun',
  'Blocking',
  'YieldMs',
  'timeout',
  'timeoutMs'
])

const PRIMARY_PERMISSION_INPUT_KEYS = new Set([
  'CommandLine',
  'command',
  'cmd',
  'TargetFile',
  'AbsolutePath',
  'Path',
  'path',
  'file_path',
  'filePath',
  'DirectoryPath',
  'SearchPath',
  'Url',
  'url'
])

const CANCEL_FALLBACK_VALUE = '__external_cancel__'

function openToolLocation(cwd: string, loc: ExternalAgentToolLocation): void {
  const projects = useSessionsStore.getState().projects
  const match = matchOpenedWorkspaceFile(loc.path, [cwd], projects)
  if (!match) return
  void useSessionsStore.getState().openFileTab(match.cwd, match.relativePath, { preview: true }).then(() => {
    if (loc.line) useFilesStore.getState().revealLine(match.cwd, match.relativePath, loc.line)
  })
}

/** Strips noisy runtime tool-call parameters and avoids repeating a command/path already in the title. */
export function formatExternalPermissionDetails(request: ExternalAgentPermissionRequest): string | undefined {
  const raw = request.description?.trim()
  if (!raw) return undefined
  const title = request.title.trim()
  if (raw === title) return undefined
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed as Record<string, unknown>).filter(
          ([key, value]) => !IGNORED_PERMISSION_INPUT_KEYS.has(key) && value !== undefined && value !== null && value !== ''
        )
        if (entries.length === 0) return undefined
        if (entries.length === 1) {
          const [key, value] = entries[0]
          if (typeof value === 'string') {
            const text = value.trim()
            if (!text) return undefined
            if (PRIMARY_PERMISSION_INPUT_KEYS.has(key) && title.includes(text)) return undefined
            return text
          }
        }
        const lines: string[] = []
        for (const [key, value] of entries) {
          if (typeof value === 'string') {
            const text = value.trim()
            if (!text) continue
            if (PRIMARY_PERMISSION_INPUT_KEYS.has(key) && title.includes(text)) continue
            lines.push(`${key}: ${text}`)
          } else {
            lines.push(`${key}: ${JSON.stringify(value)}`)
          }
        }
        return lines.length > 0 ? lines.join('\n') : undefined
      }
    } catch {
      // Fall through to plain text details.
    }
  }
  return raw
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

export function ExternalAgentPermissionCard({
  request,
  cwd,
  autoFocus = true,
  queuedCount = 1,
  onReply
}: {
  request: ExternalAgentPermissionRequest
  cwd: string
  autoFocus?: boolean
  queuedCount?: number
  onReply: (optionId: string | null) => Promise<void>
}) {
  const t = useT()
  const details = useMemo(() => formatExternalPermissionDetails(request), [request])
  const options = useMemo<ApprovalChoiceOption[]>(
    () => request.options.length > 0
      ? request.options.map((opt) => ({ value: opt.optionId, label: opt.name }))
      : [{ value: CANCEL_FALLBACK_VALUE, label: t('common.cancel') }],
    [request.options, t]
  )
  const rejectOptionId = useMemo(
    () =>
      request.options.find((opt) => opt.kind === 'reject_once')?.optionId ??
      request.options.find((opt) => opt.kind === 'reject_always')?.optionId ??
      null,
    [request.options]
  )
  const subtitle = request.locations && request.locations.length > 0 ? (
    <div className="mt-1 flex flex-wrap gap-1 px-1">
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
  ) : null

  const headerExtra = (request.kind || queuedCount > 1) ? (
    <span className="ml-auto flex shrink-0 items-center gap-1">
      {queuedCount > 1 ? (
        <Badge variant="outline" className="h-4 px-1.5 text-[10px] tabular-nums">+{queuedCount - 1}</Badge>
      ) : null}
      {request.kind ? (
        <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{request.kind}</Badge>
      ) : null}
    </span>
  ) : null

  return (
    <ApprovalCardView
      key={request.requestId}
      title={request.title || t('externalAgents.permissionTitle')}
      message={details}
      options={options}
      autoFocus={autoFocus}
      allowDenyWithReason={false}
      escapeValue={rejectOptionId}
      headerExtra={headerExtra}
      subtitle={subtitle}
      onAnswer={(value) => onReply(value === CANCEL_FALLBACK_VALUE ? null : value)}
    />
  )
}
