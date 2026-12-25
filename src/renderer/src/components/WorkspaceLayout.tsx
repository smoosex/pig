/** Settings swap visibility without destroying workspace editors; sidebar rails switch width immediately. */
import { createContext, useContext, useState, type ReactNode } from 'react'
import { cn } from '../lib/utils'
import { AnchoredOverlayBoundary } from './ui/anchored-overlay'

export const WorkspaceVisibility = createContext(true)
export const useWorkspaceVisible = () => useContext(WorkspaceVisibility)

export function WorkspaceLayout({
  settingsOpen, workspaceVisible = true, leftCollapsed, rightCollapsed, leftFloating, rightFloating,
  left, right, renderSettings, children
}: {
  settingsOpen: boolean
  workspaceVisible?: boolean
  leftCollapsed: boolean
  rightCollapsed: boolean
  leftFloating: boolean
  rightFloating: boolean
  left: ReactNode
  right: ReactNode
  renderSettings: (navigationTarget: HTMLElement | null, active: boolean) => ReactNode
  children: ReactNode
}) {
  const [navigationTarget, setNavigationTarget] = useState<HTMLDivElement | null>(null)

  return (
    <>
      <div
        data-workspace-left-rail
        className={cn('relative shrink-0',
          settingsOpen || !leftCollapsed ? 'w-62' : 'w-0',
          leftFloating && !settingsOpen ? 'overflow-visible' : 'overflow-hidden')}
      >
        <div
          inert={settingsOpen}
          aria-hidden={settingsOpen}
          className={cn('absolute inset-y-0 left-0 w-62', settingsOpen ? 'hidden' : 'flex')}
        >
          <AnchoredOverlayBoundary visible={!settingsOpen && workspaceVisible && (!leftCollapsed || leftFloating)}>
            {left}
          </AnchoredOverlayBoundary>
        </div>
        <div
          ref={setNavigationTarget}
          data-settings-navigation
          inert={!settingsOpen}
          aria-hidden={!settingsOpen}
          className={cn('absolute inset-y-0 left-0 w-62', settingsOpen ? 'flex' : 'hidden')}
        />
      </div>
      <div data-workspace-center className="relative flex min-h-0 min-w-0 flex-1">
        <WorkspaceVisibility value={!settingsOpen && workspaceVisible}>
          <AnchoredOverlayBoundary visible={!settingsOpen && workspaceVisible}>
            <div data-workspace-content inert={settingsOpen} aria-hidden={settingsOpen}
              className={cn('min-h-0 min-w-0 flex-1', settingsOpen ? 'hidden' : 'flex')}>
              {children}
            </div>
          </AnchoredOverlayBoundary>
        </WorkspaceVisibility>
        {settingsOpen ? renderSettings(navigationTarget, true) : null}
      </div>
      <div
        data-workspace-right-rail
        inert={settingsOpen}
        aria-hidden={settingsOpen}
        className={cn('relative flex shrink-0',
          !settingsOpen && !rightCollapsed ? 'w-62' : 'w-0',
          rightFloating && !settingsOpen ? 'overflow-visible' : 'overflow-hidden',
          settingsOpen && 'pointer-events-none')}
      >
        <AnchoredOverlayBoundary visible={!settingsOpen && workspaceVisible && (!rightCollapsed || rightFloating)}>
          {right}
        </AnchoredOverlayBoundary>
      </div>
    </>
  )
}
