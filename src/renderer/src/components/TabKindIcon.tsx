/** The icon that identifies a tab's kind, shared by the tab strip and split pane headers. */
import { FileDiff, Globe, SquareDashedText, SquareTerminal } from 'lucide-react'
import type { ExternalAgentProviderId } from '../../../shared/external-agents'
import type { OpenTab } from '../stores/sessions'
import { ExternalAgentIcon } from './external-agents/ExternalAgentIcon'
import { FileTypeIcon } from './files/FileTypeIcon'
import { cn } from '../lib/utils'

export function TabKindIcon({
  kind,
  path,
  externalProvider,
  className
}: {
  kind: OpenTab['kind']
  path?: string
  externalProvider?: ExternalAgentProviderId
  className?: string
}) {
  const classes = cn('size-3.5 shrink-0', className)
  if (kind === 'file' || kind === 'external-doc') return <FileTypeIcon path={path ?? ''} className={classes} />
  if (kind === 'external-agent' && externalProvider) {
    return <ExternalAgentIcon provider={externalProvider} className={classes} />
  }
  const Icon = kind === 'browser' ? Globe : kind === 'terminal' ? SquareTerminal : kind === 'diff' || kind === 'turn-diff' ? FileDiff : SquareDashedText
  return <Icon className={classes} aria-hidden />
}
