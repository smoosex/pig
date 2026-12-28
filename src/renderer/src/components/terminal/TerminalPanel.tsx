/** The tab owns xterm and its shell; this panel only attaches the view and exposes Agent release. */
import { Activity, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Bot, GripVertical, LoaderCircle } from 'lucide-react'
import './terminal-agent.css'
import type { TerminalAgentState } from '../../../../shared/terminal-agent'
import { parseExternalAgentTabId } from '../../../../shared/tab-ids'
import { attachTerminal, ensureTerminal, setTerminalActive } from '../../terminal/runtime'
import { useWorkspaceVisible } from '../WorkspaceLayout'
import { api } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { sendWidgetReply } from '../../stores/widgets'
import { useSessionsStore } from '../../stores/sessions'
import { useExternalAgentsStore } from '../../stores/external-agents'
import { Button } from '../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { Alert, AlertDescription } from '../ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from '../ui/alert-dialog'

export default function TerminalPanel({ terminalId, cwd, active, onFocus }: {
  terminalId: string
  cwd: string | null
  active: boolean
  onFocus: () => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const visible = useWorkspaceVisible()
  useLayoutEffect(() => {
    if (!visible) return
    return attachTerminal(terminalId, cwd, hostRef.current!)
  }, [terminalId, cwd, visible])
  useLayoutEffect(() => {
    setTerminalActive(terminalId, active && visible)
    return () => setTerminalActive(terminalId, false)
  }, [active, terminalId, cwd, visible])
  return (
    <div data-terminal-panel className="relative flex min-h-0 min-w-0 flex-1 flex-col px-3 pt-2 pb-1">
      <div ref={hostRef} className="min-h-0 min-w-0 flex-1 overflow-hidden" onFocusCapture={onFocus} />
      <Activity mode={visible ? 'visible' : 'hidden'}>
        <TerminalAgentControl key={terminalId} terminalId={terminalId} cwd={cwd} />
      </Activity>
    </div>
  )
}

function TerminalControlBar({ user, pending, toggle, stop }: {
  user: boolean; pending: boolean; toggle: () => void; stop: () => void
}) {
  const t = useT()
  const drag = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  return (
    <div className="pointer-events-none absolute inset-2 z-10">
      <div
        data-terminal-control-bar
        className="pointer-events-auto absolute flex max-w-full cursor-grab touch-none items-center gap-2 rounded-full border border-border bg-card py-1 pr-1 pl-2 text-xs font-medium text-card-foreground shadow-lg select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest('button')) return
          event.preventDefault()
          const bar = event.currentTarget
          const bounds = bar.parentElement!.getBoundingClientRect()
          const rect = bar.getBoundingClientRect()
          drag.current = {
            x: event.clientX - rect.left + bounds.left, y: event.clientY - rect.top + bounds.top,
            width: bounds.width - rect.width, height: bounds.height - rect.height
          }
          bar.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return
          // Relative offsets keep the bar inside its pane when a split is resized.
          const percent = (value: number, span: number) => Math.max(0, Math.min(1, value / Math.max(1, span))) * 100 + '%'
          event.currentTarget.style.setProperty('--bar-x', percent(event.clientX - start.x, start.width))
          event.currentTarget.style.setProperty('--bar-y', percent(event.clientY - start.y, start.height))
        }}
        onLostPointerCapture={() => { drag.current = null }}
      >
        <GripVertical aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className={user ? 'size-2 shrink-0 rounded-full bg-muted-foreground' : 'size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse'} aria-hidden />
        <span className="truncate">{t(user ? 'terminal.userControlling' : 'terminal.agentControlling')}</span>
        <Button size="xs" disabled={pending} className="cursor-pointer rounded-full" onClick={toggle}>
          {t(user ? 'terminal.returnAgent' : 'terminal.takeOver')}
        </Button>
        <Button size="xs" disabled={pending} variant="destructive" className="cursor-pointer rounded-full" onClick={stop}>
          {t('terminal.stopAgent')}
        </Button>
      </div>
    </div>
  )
}

function TerminalAgentControl({ terminalId, cwd }: { terminalId: string; cwd: string | null }) {
  const t = useT()
  const [state, setState] = useState<TerminalAgentState | null>(null)
  const latest = useRef<TerminalAgentState | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const lock = useRef(false)
  const alive = useRef(true)
  const [error, setError] = useState<string | null>(null)
  const watchedSessionId = target ?? state?.agentSessionId ?? null
  const piRunning = useSessionsStore((store) =>
    watchedSessionId && !parseExternalAgentTabId(watchedSessionId) ? store.runtime[watchedSessionId]?.isStreaming ?? false : false
  )
  const externalRunning = useExternalAgentsStore((store) =>
    watchedSessionId && parseExternalAgentTabId(watchedSessionId)
      ? store.sessions[watchedSessionId]?.state === 'running'
      : false
  )
  const running = piRunning || externalRunning
  useEffect(() => {
    alive.current = true
    let disposed = false
    let pushed = false
    const apply = (next: TerminalAgentState) => {
      latest.current = next
      setState(next)
    }
    const unsubscribe = api.terminal.onAgentState((next) => {
      if (next.terminalId !== terminalId) return
      pushed = true
      apply(next)
    })
    void ensureTerminal(terminalId, cwd).then(() => api.terminal.getAgentState(terminalId)).then((next) => {
      if (!disposed && !pushed) apply(next)
    }).catch((reason: unknown) => {
      if (!disposed && !pushed) setError(failureMessage(reason))
    })
    return () => { disposed = true; alive.current = false; unsubscribe() }
  }, [terminalId, cwd])

  const owner = state?.agentSessionId
  const user = state?.agentControlMode === 'user'
  const changeControl = async (action: 'toggle' | 'stop' | 'release', expected = owner) => {
    if (!expected || lock.current) return
    lock.current = true
    setPending(true)
    setError(null)
    try {
      if (latest.current?.agentSessionId !== expected) throw new Error(t('terminal.agentControlChanged'))
      if (action === 'toggle') {
        await api.terminal.setAgentControl(terminalId, expected, user ? 'agent' : 'user')
        if (user && latest.current?.agentSessionId === expected) {
          // The prompt can span the entire next turn. Keep takeover and stop available meanwhile.
          const returned = latest.current
          const prompt = t('terminal.agentReturnedPrompt')
          const sendReturn = parseExternalAgentTabId(expected)
            ? (() => {
                const extStore = useExternalAgentsStore.getState()
                const ext = extStore.sessions[expected]
                if (ext) {
                  return ext.mode === 'gui'
                    ? extStore.sendPrompt(expected, { text: prompt }).then(() => true)
                    : Promise.resolve(true)
                }
                return api.externalAgents.sendPrompt(expected, { text: prompt }).then(() => true)
              })()
            : sendWidgetReply('session', expected, prompt)
          void sendReturn.then(sent => {
            if (!sent) throw new Error(t('terminal.resumeFailed'))
          }).catch(reason => {
            if (alive.current && latest.current === returned) setError(failureMessage(reason))
          })
        }
        return
      }
      if (action === 'stop') {
        if (parseExternalAgentTabId(expected)) {
          if (running || !useExternalAgentsStore.getState().sessions[expected]) {
            await api.externalAgents.cancelTurn(expected)
          }
        } else if (running) {
          await api.abort(expected)
        }
      }
      if (latest.current?.agentSessionId !== expected) throw new Error(t('terminal.agentControlChanged'))
      await api.terminal.releaseAgent(terminalId, expected)
      if (alive.current) setTarget(null)
    } catch (reason) {
      if (alive.current) setError(failureMessage(reason))
    } finally {
      lock.current = false
      if (alive.current) setPending(false)
    }
  }

  const confirmRelease = () => {
    setError(null)
    setTarget(state?.agentSessionId ?? null)
  }

  return <>
    {state?.agentSessionId && state.agentActive ? <>
      <div data-terminal-agent-aura={user ? 'user' : 'agent'} aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-lg" />
      <TerminalControlBar key={owner} user={user} pending={pending}
        toggle={() => void changeControl('toggle')} stop={() => void changeControl('stop')} />
    </> : null}
    <div className="absolute top-2 right-3 z-10 flex max-w-xs flex-col items-end gap-2">
      {state?.agentSessionId && !state.agentActive ? <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon-sm" variant="outline" aria-label={t('terminal.releaseAgent')} onClick={confirmRelease}><Bot /></Button>
        </TooltipTrigger>
        <TooltipContent>{t('terminal.agentControlled')}</TooltipContent>
      </Tooltip> : null}
      {error && !target ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
    </div>
    <AlertDialog open={target !== null} onOpenChange={(open) => { if (!open && !lock.current) setTarget(null) }}>
      <AlertDialogContent onEscapeKeyDown={(event) => { if (lock.current) event.preventDefault() }} onCloseAutoFocus={(event) => event.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('terminal.releaseAgent')}</AlertDialogTitle>
          <AlertDialogDescription>{t(running ? 'terminal.releaseAgentWarning' : 'terminal.releaseAgentIdle')}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
        <AlertDialogFooter>
          {running
            ? <Button variant="outline" disabled={pending} onClick={() => void changeControl('release', target)}>{t('terminal.releaseDirectly')}</Button>
            : <AlertDialogCancel disabled={pending}>{t('terminal.cancel')}</AlertDialogCancel>}
          <Button disabled={pending} onClick={() => void changeControl(running ? 'stop' : 'release', target)}>{pending ? <LoaderCircle data-icon="inline-start" className="animate-spin" /> : null}{t(running ? 'terminal.stopAndRelease' : 'terminal.releaseControl')}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
