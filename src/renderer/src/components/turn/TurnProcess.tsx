/**
 * Completed work stays collapsed until requested. While streaming in compact mode, `ProcessOutline`
 * projects the turn into three calm slots — pinned opening text, a single fixed-height (`h-7`)
 * expandable work row with semantic `ThinkingOrb` animations, and a smoothly-replacing follow-up
 * text slot. Expanding renders every reasoning/tool step directly in a flat chronological list.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ThinkingOrb } from 'thinking-orbs'
import { SUBAGENT_RESULT_TYPE } from '../../../../shared/api'
import type { Translate } from '../../../../shared/i18n'
import type { SubagentResultDetails } from '../../ipc/api'
import type { BashExecutionMessage, CustomMessage, TextContent } from '../../pi/types'
import { toolStepLabel, type ProcessItem } from '../../chat/turns'
import { useT } from '../../hooks/useT'
import { useWindowActive } from '../../hooks/useWindowActive'
import { cn } from '../../lib/utils'
import { useDarkMode } from '../../lib/useDarkMode'
import { Button } from '../ui/button'
import { Marker, MarkerContent } from '../ui/marker'
import { MarkdownText } from '../MarkdownText'
import { Chevron, disclosureButton, statusMarker, ThinkingLabel, VerbLabel } from './ProcessChrome'
import {
  deriveOutlineState,
  formatThinkingTitle,
  orbStateForWork,
  processSegments,
  type OutlineTextSlice,
  type OutlineWorkSummary
} from './process-model'
import { BashRow, ToolRow } from './ToolDetails'
import { CustomProcess, ThinkingRow } from './ProcessText'
import { WaitLine } from './WaitLine'

/** Cap preserved floor height at three 24px lines so intermediate note swaps never drop height. */
const MAX_FOLLOWUP_MIN_HEIGHT_PX = 72
const FOLLOWUP_EXIT_MS = 180

function customWorkText(message: CustomMessage, t: Translate): string {
  if (message.customType === SUBAGENT_RESULT_TYPE) {
    const details = message.details as SubagentResultDetails | undefined
    const entries = Array.isArray(details?.subagents) ? details.subagents : []
    if (entries.length > 0) {
      return t('tool.spawn', { title: entries.map((entry) => entry.title).join(' · ') })
    }
  }
  const text =
    typeof message.content === 'string'
      ? message.content
      : message.content
          .filter((b): b is TextContent => b.type === 'text')
          .map((b) => b.text)
          .join('')
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine ? `${message.customType}: ${singleLine}` : message.customType
}

function sameWorkSummary(a: OutlineWorkSummary, b: OutlineWorkSummary): boolean {
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case 'wait':
      return b.kind === 'wait' && a.initial === b.initial
    case 'thinking':
      return (
        b.kind === 'thinking' &&
        a.live === b.live &&
        a.durationMs === b.durationMs &&
        a.preview === b.preview &&
        a.waiting === b.waiting
      )
    case 'tool':
      return (
        b.kind === 'tool' &&
        a.icon === b.icon &&
        a.active === b.active &&
        a.failed === b.failed &&
        a.waiting === b.waiting &&
        a.step.id === b.step.id &&
        a.step.name === b.step.name &&
        a.step.label === b.step.label &&
        a.step.args === b.step.args &&
        a.step.result === b.step.result
      )
    case 'bash':
      return (
        b.kind === 'bash' &&
        a.command === b.command &&
        a.active === b.active &&
        a.failed === b.failed &&
        a.waiting === b.waiting
      )
    case 'custom':
      return b.kind === 'custom' && a.message === b.message && a.waiting === b.waiting
  }
}

const OutlineLeadText = memo(function OutlineLeadText({
  text,
  streaming
}: {
  text: string
  streaming: boolean
}) {
  return (
    <div data-outline-lead="">
      <MarkdownText className="px-1 text-sm" text={text} streaming={streaming} />
    </div>
  )
})

const OutlineWorkRow = memo(function OutlineWorkRow({
  work,
  streaming,
  theme,
  windowActive,
  expandable,
  onExpand
}: {
  work: OutlineWorkSummary
  streaming: boolean
  theme: 'dark' | 'light'
  windowActive: boolean
  expandable: boolean
  onExpand?: () => void
}) {
  const t = useT()
  const isWaiting = work.kind === 'wait' || work.waiting
  const isActive =
    streaming &&
    !isWaiting &&
    (work.kind === 'thinking'
      ? work.live
      : work.kind === 'tool' || work.kind === 'bash'
        ? work.active
        : false)
  const orbAnimating = streaming && (isWaiting || isActive)
  const orbState = orbStateForWork(work)

  const icon = (
    <ThinkingOrb
      state={orbState}
      size={20}
      theme={theme}
      paused={!windowActive || !orbAnimating}
      className="shrink-0"
    />
  )

  const body =
    work.kind === 'wait' ? (
      work.initial ? <WaitLine streaming={streaming} /> : null
    ) : work.kind === 'thinking' ? (
      <ThinkingLabel
        title={formatThinkingTitle(work.live, work.durationMs, work.preview.length > 0, t)}
        preview={work.preview}
        active={work.live && streaming}
      />
    ) : work.kind === 'tool' ? (
      <VerbLabel text={toolStepLabel(work.step, t)} failed={work.failed} active={work.active && streaming} />
    ) : work.kind === 'bash' ? (
      <VerbLabel
        text={t('tool.run', { command: work.command.replace(/\s+/g, ' ').trim() })}
        failed={work.failed}
        active={work.active && streaming}
      />
    ) : (
      <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">
        {customWorkText(work.message, t)}
      </span>
    )

  if (expandable && onExpand) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-outline-work=""
        aria-expanded={false}
        onClick={onExpand}
        className={cn(disclosureButton, 'shrink-0')}
      >
        {icon}
        <span className="flex min-w-0 flex-1 items-center truncate">{body}</span>
        <Chevron open={false} />
      </Button>
    )
  }

  return (
    <Marker data-outline-work="" className={cn(statusMarker, 'shrink-0')}>
      {icon}
      <MarkerContent className="flex min-w-0 flex-1 items-center truncate">
        {body}
      </MarkerContent>
    </Marker>
  )
}, (prev, next) =>
  prev.streaming === next.streaming &&
  prev.theme === next.theme &&
  prev.windowActive === next.windowActive &&
  prev.expandable === next.expandable &&
  prev.onExpand === next.onExpand &&
  sameWorkSummary(prev.work, next.work)
)

const followUpMarkdownBase =
  'px-1 text-sm leading-6 [&_.markdown_blockquote]:my-0 [&_.markdown_h1]:my-0 [&_.markdown_h2]:my-0 [&_.markdown_h3]:my-0 [&_.markdown_ol]:my-0 [&_.markdown_p]:mb-0.5 [&_.markdown_p:last-child]:mb-0 [&_.markdown_ul]:my-0'

const OutlineFollowUpSlot = memo(function OutlineFollowUpSlot({
  slotKey,
  text,
  streaming,
  primary
}: {
  slotKey: number
  text: string
  streaming: boolean
  primary: boolean
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const highWaterRef = useRef(0)

  const [state, setState] = useState<{
    key: number
    text: string
    exiting: { key: number; text: string } | null
  }>(() => ({ key: slotKey, text, exiting: null }))

  if (slotKey !== state.key) {
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    setState({
      key: slotKey,
      text,
      exiting: reduced ? null : { key: state.key, text: state.text }
    })
  } else if (text !== state.text) {
    setState({ ...state, text })
  }

  useEffect(() => {
    if (!state.exiting) return
    const id = window.setTimeout(() => {
      setState((current) => (current.exiting ? { ...current, exiting: null } : current))
    }, FOLLOWUP_EXIT_MS)
    return () => window.clearTimeout(id)
  }, [state.exiting])

  // Hold the high-water floor (up to 3 lines) asynchronously so replacing an intermediate note
  // with a newly-streaming 1-word delta never drops and re-grows the bottom of the viewport.
  useEffect(() => {
    const container = containerRef.current
    const active = activeRef.current
    if (!container || !active || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      const clamped = Math.min(MAX_FOLLOWUP_MIN_HEIGHT_PX, Math.ceil(entry.contentRect.height))
      if (clamped > highWaterRef.current) {
        highWaterRef.current = clamped
        container.style.minHeight = `${clamped}px`
      }
    })
    observer.observe(active)
    return () => observer.disconnect()
  }, [state.key])

  const markdownClass = cn(followUpMarkdownBase, !primary && 'text-muted-foreground')

  return (
    <div ref={containerRef} data-outline-followup-slot="" className="grid min-w-0 grid-cols-1 items-start">
      {state.exiting ? (
        <div
          key={`exit-${state.exiting.key}`}
          aria-hidden="true"
          data-outline-followup-exiting=""
          className="outline-followup-exit pointer-events-none col-start-1 row-start-1 min-w-0 select-none"
        >
          <MarkdownText className={markdownClass} text={state.exiting.text} />
        </div>
      ) : null}
      <div
        key={state.key}
        ref={activeRef}
        data-outline-followup=""
        className="outline-followup-enter col-start-1 row-start-1 min-w-0"
      >
        <MarkdownText className={markdownClass} text={text} streaming={streaming} />
      </div>
    </div>
  )
})

export function ProcessOutline({
  items,
  streaming,
  waitingForModel,
  onExpand
}: {
  items: ProcessItem[]
  streaming: boolean
  waitingForModel: boolean
  onExpand?: () => void
}) {
  // Pig pins the scheme with the root `dark` class only; `auto` would fall back to
  // prefers-color-scheme, which a forced appearance overrides, and paint the wrong ink.
  const theme = useDarkMode() ? 'dark' : 'light'
  const windowActive = useWindowActive()
  const onExpandRef = useRef(onExpand)
  useLayoutEffect(() => {
    onExpandRef.current = onExpand
  }, [onExpand])
  const handleExpand = useCallback(() => {
    onExpandRef.current?.()
  }, [])

  const { leadText, work, workPlacement, followUpText, hasFollowUpSlot, canExpand } = deriveOutlineState(
    items,
    streaming,
    waitingForModel
  )

  const scopeKey = leadText?.slotKey ?? -1
  const [retainedFollowUp, setRetainedFollowUp] = useState<{
    scopeKey: number
    slice: OutlineTextSlice
  } | null>(null)

  if (followUpText) {
    if (
      !retainedFollowUp ||
      retainedFollowUp.scopeKey !== scopeKey ||
      retainedFollowUp.slice.slotKey !== followUpText.slotKey ||
      retainedFollowUp.slice.text !== followUpText.text
    ) {
      setRetainedFollowUp({
        scopeKey,
        slice: { slotKey: followUpText.slotKey, text: followUpText.text, streaming: false }
      })
    }
  } else if (retainedFollowUp && (retainedFollowUp.scopeKey !== scopeKey || !hasFollowUpSlot)) {
    setRetainedFollowUp(null)
  }

  const effectiveFollowUp =
    followUpText ??
    (hasFollowUpSlot && retainedFollowUp?.scopeKey === scopeKey ? retainedFollowUp.slice : null)

  if (!leadText && !work && !effectiveFollowUp) return null

  const workNode = work ? (
    <OutlineWorkRow
      work={work}
      streaming={streaming}
      theme={theme}
      windowActive={windowActive}
      expandable={Boolean(onExpand && canExpand)}
      onExpand={onExpand ? handleExpand : undefined}
    />
  ) : null

  return (
    <div data-process-outline="" className="flex min-w-0 flex-col gap-2">
      {workPlacement === 'above' ? workNode : null}
      {leadText ? <OutlineLeadText text={leadText.text} streaming={leadText.streaming} /> : null}
      {workPlacement === 'below' ? workNode : null}
      {effectiveFollowUp ? (
        <OutlineFollowUpSlot
          slotKey={effectiveFollowUp.slotKey}
          text={effectiveFollowUp.text}
          streaming={effectiveFollowUp.streaming}
          primary={leadText === null}
        />
      ) : null}
    </div>
  )
}

function ProcessStepList({
  items,
  streaming,
  waitingForModel,
  live
}: {
  items: ProcessItem[]
  streaming: boolean
  waitingForModel: boolean
  live: boolean
}) {
  const theme = useDarkMode() ? 'dark' : 'light'
  const windowActive = useWindowActive()
  const canAnimate = streaming && !waitingForModel

  let activeToolId: string | undefined
  let activeBash: BashExecutionMessage | undefined
  if (canAnimate) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (!activeToolId && item.kind === 'tools') {
        const pending = item.tools.findLast((step) => !step.result)
        if (pending) activeToolId = pending.id
      }
      if (!activeBash && item.kind === 'bash' && item.message.exitCode === undefined && !item.message.cancelled) {
        activeBash = item.message
      }
    }
  }

  const segments = processSegments(items)

  return (
    <div data-live-process-list={live ? '' : undefined} className="mt-2 flex min-w-0 flex-col gap-1.5">
      {segments.map((segment, i) => {
        if (segment.kind === 'text') {
          if (!segment.text.trim()) return null
          return (
            <MarkdownText
              key={`text-${i}`}
              className="px-1 text-sm"
              text={segment.text}
              streaming={canAnimate && i === segments.length - 1}
            />
          )
        }
        return (
          <div key={`group-${i}`} className="flex min-w-0 flex-col">
            {segment.items.map((item, itemIndex) => {
              if (item.kind === 'thinking') {
                return (
                  <ThinkingRow
                    key={`thinking-${itemIndex}`}
                    text={item.text}
                    durationMs={item.durationMs}
                    live={live ? item.live : false}
                    streaming={live ? streaming : false}
                  />
                )
              }
              if (item.kind === 'tools') {
                return item.tools.map((step) => (
                  <ToolRow
                    key={step.id}
                    step={step}
                    active={live && canAnimate && step.id === activeToolId}
                    live={live && canAnimate && !step.result}
                  />
                ))
              }
              if (item.kind === 'bash') {
                return (
                  <BashRow
                    key={`bash-${itemIndex}`}
                    message={item.message}
                    active={live && Boolean(canAnimate && item.message === activeBash)}
                  />
                )
              }
              if (item.kind === 'custom') {
                return <CustomProcess key={`custom-${itemIndex}`} message={item.message} />
              }
              return null
            })}
          </div>
        )
      })}
      {live && streaming && waitingForModel ? (
        <Marker className={cn(statusMarker, 'shrink-0')}>
          <ThinkingOrb state="composing" size={20} theme={theme} paused={!windowActive} className="shrink-0" />
          <MarkerContent className="flex min-w-0 flex-1 items-center truncate">
            {segments.length === 0 ? <WaitLine streaming={streaming} /> : null}
          </MarkerContent>
        </Marker>
      ) : null}
    </div>
  )
}

export function LiveProcessList({
  items,
  streaming,
  waitingForModel
}: {
  items: ProcessItem[]
  streaming: boolean
  waitingForModel: boolean
}) {
  return <ProcessStepList items={items} streaming={streaming} waitingForModel={waitingForModel} live />
}

export function ProcessList({ items }: { items: ProcessItem[] }) {
  return <ProcessStepList items={items} streaming={false} waitingForModel={false} live={false} />
}
