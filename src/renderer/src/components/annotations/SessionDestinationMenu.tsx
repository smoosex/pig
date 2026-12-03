/**
 * Destination session dropdown shared by inline "Ask Agent", per-annotation send, and the right
 * sidebar's batch "Send to Agent" button. Offers every open session in the worktree plus "New chat".
 */
import { useRef, useState, type ReactNode } from 'react'
import { Check, MessageSquarePlus } from 'lucide-react'
import type { CodeAnnotation } from '../../../../shared/code-annotations'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { useCodeAnnotationsStore } from '../../stores/code-annotations'
import { useSessionsStore } from '../../stores/sessions'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import {
  addCodeAnnotationsToNewSession,
  addCodeAnnotationsToSession,
  annotationDestinationTabs
} from './code-annotation-delivery'

interface SessionDestinationMenuProps {
  cwd: string
  getPayload: () => { annotations: CodeAnnotation[] } | null
  onDelivered?: () => void
  onError?: (message: string | null) => void
  onOpenChange?: (open: boolean) => void
  align?: 'start' | 'center' | 'end'
  disabled?: boolean
  children: (props: { busy: boolean; open: boolean }) => ReactNode
}

export function SessionDestinationMenu({
  cwd,
  getPayload,
  onDelivered,
  onError,
  onOpenChange,
  align = 'end',
  disabled = false,
  children
}: SessionDestinationMenuProps) {
  const t = useT()
  const openTabs = useSessionsStore((state) => state.openTabs)
  const preferredId = useCodeAnnotationsStore((state) => state.targetSessionByCwd[cwd] ?? null)
  const destinations = annotationDestinationTabs(openTabs, cwd)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const escaped = useRef(false)

  const deliver = (targetSessionId: string | null) => {
    if (busy || disabled) return
    const payload = getPayload()
    if (!payload || !payload.annotations.length) return
    setBusy(true)
    onError?.(null)
    void (async () => {
      if (targetSessionId) {
        await addCodeAnnotationsToSession(cwd, targetSessionId, payload.annotations)
      } else {
        await addCodeAnnotationsToNewSession(cwd, payload.annotations)
      }
      onDelivered?.()
    })()
      .catch((error: unknown) => {
        onError?.(failureMessage(error))
      })
      .finally(() => {
        setBusy(false)
      })
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setOpen(next)
        onOpenChange?.(next)
      }}
    >
      <DropdownMenuTrigger asChild disabled={disabled || busy}>
        {children({ busy, open })}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="w-60"
        onEscapeKeyDown={() => {
          escaped.current = true
        }}
        onCloseAutoFocus={(event) => {
          if (!escaped.current) event.preventDefault()
          escaped.current = false
        }}
      >
        {destinations.length > 0 ? (
          <>
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t('annotations.openSessions')}
            </DropdownMenuLabel>
            {destinations.map((tab) => (
              <DropdownMenuItem
                key={tab.id}
                data-annotation-target-session={tab.id}
                onSelect={() => deliver(tab.id)}
              >
                {tab.id === preferredId ? (
                  <Check className="size-3.5 shrink-0" />
                ) : (
                  <span className="size-3.5 shrink-0" aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate">{tab.title}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem data-annotation-target-new onSelect={() => deliver(null)}>
          <MessageSquarePlus className="size-3.5 shrink-0" />
          <span>{t('annotations.newSession')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
