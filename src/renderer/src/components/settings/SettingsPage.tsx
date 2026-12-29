/**
 * Full-window Settings surface sharing WorkspaceLayout's left rail (`navigationTarget`) and
 * top titlebar (`headerTarget`) with back orb, breadcrumb, section actions, and bilingual search.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  BookOpen,
  Brain,
  GamepadDirectional,
  Ghost,
  Keyboard,
  Orbit,
  Rainbow,
  Search,
  ShieldCheck,
  Smartphone,
  Snowflake,
  Webhook
} from 'lucide-react'
import { useWidgetStore } from '../../stores/widgets'
import { useT } from '../../hooks/useT'
import { useSettingsStore } from '../../stores/settings'
import { IS_MAC, TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET } from '../../lib/platform'
import { cn, popoverScroll } from '../../lib/utils'
import { instantPress } from '../../lib/instant-press'
import { isShortcutRecording } from '../../lib/shortcuts'
import { Button } from '../ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '../ui/input-group'
import { Kbd } from '../ui/kbd'
import { ScrollArea } from '../ui/scroll-area'
import { SearchClearButton } from '../ui/search-input'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { glassOrbIconButton, glassOrbSlot, sidebarRowSurface } from '../sidebar/sidebar-surface'
import { SidebarHoverHighlight } from '../sidebar/SidebarHoverHighlight'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '../ui/alert-dialog'
import { GeneralPane } from './GeneralPane'
import { BotPane } from './BotPane'
import { ThemePane } from './ThemePane'
import { ShortcutsPane, ShortcutsResetAll } from './ShortcutsPane'
import { ProvidersPane } from './ProvidersPane'
import { ExternalAgentsPane, ExternalAgentsRefreshButton } from './ExternalAgentsPane'
import { PersonaMemoryPane } from './PersonaMemoryPane'
import { PersonaMemoryGuideButton } from './PersonaMemoryGuideDialog'
import { McpPane } from './McpPane'
import { SkillsPane } from './SkillsPane'
import { PermissionsPane } from './PermissionsPane'
import { RemotePane } from './RemotePane'
import {
  resolveSearchTargetText,
  searchSettings,
  type PersonaMemoryTab,
  type SettingsSearchResult,
  type SettingsSectionId
} from './settings-search'

const sections = [
  {
    id: 'general',
    title: 'settings.sectionGeneral',
    description: 'settings.sectionGeneralDescription',
    icon: Snowflake,
    component: GeneralPane
  },
  {
    id: 'theme',
    title: 'settings.sectionTheme',
    description: 'settings.sectionThemeDescription',
    icon: Rainbow,
    component: ThemePane
  },
  {
    id: 'providers',
    title: 'settings.sectionProviders',
    description: 'settings.sectionProvidersDescription',
    icon: GamepadDirectional,
    component: ProvidersPane
  },
  {
    id: 'external-agents',
    title: 'settings.sectionExternalAgents',
    description: 'settings.sectionExternalAgentsDescription',
    icon: Orbit,
    component: ExternalAgentsPane,
    action: ExternalAgentsRefreshButton
  },
  {
    id: 'bot',
    title: 'settings.sectionBot',
    description: 'settings.sectionBotDescription',
    icon: Ghost,
    component: BotPane
  },
  {
    id: 'persona-memory',
    title: 'features.title',
    description: 'features.description',
    icon: Brain,
    component: PersonaMemoryPane,
    titleAddon: PersonaMemoryGuideButton
  },
  {
    id: 'shortcuts',
    title: 'shortcuts.title',
    description: 'shortcuts.description',
    icon: Keyboard,
    component: ShortcutsPane,
    action: ShortcutsResetAll
  },
  {
    id: 'mcp',
    title: 'mcp.title',
    description: 'mcp.description',
    icon: Webhook,
    component: McpPane
  },
  {
    id: 'skills',
    title: 'skills.title',
    description: 'skills.description',
    icon: BookOpen,
    component: SkillsPane
  },
  {
    id: 'permissions',
    title: 'permissions.title',
    description: 'permissions.description',
    icon: ShieldCheck,
    component: PermissionsPane
  },
  {
    id: 'remote',
    title: 'settings.sectionRemote',
    description: 'settings.sectionRemoteDescription',
    icon: Smartphone,
    component: RemotePane
  }
] as const

const SECTION_ICON_BY_ID = Object.fromEntries(
  sections.map((item) => [item.id, item.icon])
) as Record<SettingsSectionId, (typeof sections)[number]['icon']>

const SEARCH_HIT_CLASSES = ['bg-primary/10', 'ring-1', 'ring-inset', 'ring-primary/45', 'rounded-lg'] as const

function findSettingTarget(container: HTMLElement, targetText: string): HTMLElement | null {
  const needle = targetText.trim().toLowerCase()
  if (!needle) return null
  const rows = container.querySelectorAll<HTMLElement>('[data-settings-row]')
  for (const row of rows) {
    const label = row.getAttribute('data-settings-row')?.trim().toLowerCase()
    if (label && (label === needle || label.startsWith(needle))) return row
  }
  const headings = container.querySelectorAll<HTMLElement>('h2, h3, p, div.text-sm.font-medium')
  for (const el of headings) {
    const text = el.textContent?.trim().toLowerCase()
    if (text === needle) return el
  }
  return null
}

function SettingsSearchBox({
  active,
  onSelect
}: {
  active: boolean
  onSelect: (result: SettingsSearchResult) => void
}) {
  const t = useT()
  const locale = useSettingsStore((s) => s.locale)
  const listboxId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const trimmed = query.trim()
  const results = useMemo(() => searchSettings(trimmed, locale), [trimmed, locale])
  const showDropdown = open && trimmed.length > 0
  const clampedIndex = results.length > 0 ? Math.min(activeIndex, results.length - 1) : -1

  useEffect(() => {
    setActiveIndex(0)
  }, [trimmed])

  useEffect(() => {
    if (active) return
    setQuery('')
    setOpen(false)
  }, [active])

  // Cmd+F / Ctrl+F focuses the settings search input when no modal dialog or shortcut recorder owns the keyboard.
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isShortcutRecording()) return
      const mod = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!mod || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return
      if (document.querySelector('[data-slot=dialog-content], [data-slot=alert-dialog-content]')) return
      event.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
      if (inputRef.current?.value.trim()) setOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active])

  useEffect(() => {
    if (!showDropdown) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target)) return
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [showDropdown])

  useEffect(() => {
    if (!showDropdown || clampedIndex < 0) return
    const item = listRef.current?.querySelector<HTMLElement>(`[data-settings-search-index="${clampedIndex}"]`)
    item?.scrollIntoView?.({ block: 'nearest' })
  }, [showDropdown, clampedIndex])

  const commit = useCallback((result: SettingsSearchResult) => {
    setQuery('')
    setOpen(false)
    inputRef.current?.blur()
    onSelect(result)
  }, [onSelect])

  const clear = useCallback(() => {
    setQuery('')
    setOpen(false)
    inputRef.current?.focus()
  }, [])

  return (
    <div ref={containerRef} className="no-drag relative w-48 sm:w-56">
      <InputGroup className="h-6">
        <InputGroupAddon className="py-0 pl-2 text-glass-prompt-foreground/65 solid:text-muted-foreground [&_svg:not([class*='size-'])]:size-3">
          <Search aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          type="text"
          role="combobox"
          data-settings-search-input
          aria-label={t('settings.searchPlaceholder')}
          aria-expanded={showDropdown}
          aria-controls={showDropdown ? listboxId : undefined}
          aria-activedescendant={
            showDropdown && clampedIndex >= 0 ? `${listboxId}-${clampedIndex}` : undefined
          }
          placeholder={t('settings.searchPlaceholder')}
          value={query}
          onFocus={() => {
            if (query.trim()) setOpen(true)
          }}
          onChange={(event) => {
            const next = event.target.value
            setQuery(next)
            setOpen(next.trim().length > 0)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown' && showDropdown && results.length > 0) {
              event.preventDefault()
              setActiveIndex((prev) => (prev + 1) % results.length)
              return
            }
            if (event.key === 'ArrowUp' && showDropdown && results.length > 0) {
              event.preventDefault()
              setActiveIndex((prev) => (prev - 1 + results.length) % results.length)
              return
            }
            if (event.key === 'Enter' && showDropdown && clampedIndex >= 0 && results[clampedIndex]) {
              event.preventDefault()
              commit(results[clampedIndex])
              return
            }
            if (event.key === 'Escape' && (showDropdown || query.length > 0)) {
              event.preventDefault()
              event.stopPropagation()
              setQuery('')
              setOpen(false)
              inputRef.current?.blur()
            }
          }}
          className="h-full py-0 text-xs text-glass-prompt-foreground md:text-xs solid:text-foreground"
        />
        {query ? (
          <InputGroupAddon align="inline-end" className="mr-0 py-0 pr-1.5">
            <SearchClearButton onClick={clear} />
          </InputGroupAddon>
        ) : null}
      </InputGroup>

      {showDropdown ? (
        <div
          id={listboxId}
          ref={listRef}
          role="listbox"
          data-settings-search-results
          aria-label={t('settings.searchPlaceholder')}
          className={cn(
            'absolute top-full right-0 z-50 mt-1.5 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-1.5 sm:w-96',
            'bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] text-glass-prompt-foreground shadow-glass-popover ring-1 ring-glass-card-border',
            'solid:bg-popover solid:bg-none solid:text-popover-foreground solid:shadow-md solid:ring-foreground/10'
          )}
        >
          {results.length === 0 ? (
            <div data-settings-search-empty className="px-3 py-5 text-center text-xs text-muted-foreground">
              {t('settings.searchNoMatches')}
            </div>
          ) : (
            <div className={cn('flex max-h-80 flex-col gap-0.5 overflow-y-auto', popoverScroll)}>
              {results.map((result, index) => {
                const Icon = SECTION_ICON_BY_ID[result.entry.section]
                const selected = index === clampedIndex
                return (
                  <button
                    key={result.entry.id}
                    id={`${listboxId}-${index}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-settings-search-item={result.entry.id}
                    data-settings-search-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => commit(result)}
                    className={cn(
                      'flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-75 outline-none motion-reduce:transition-none',
                      selected
                        ? 'bg-accent text-accent-foreground'
                        : 'text-foreground hover:bg-accent hover:text-accent-foreground'
                    )}
                  >
                    <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-xs font-medium leading-tight">{result.title}</span>
                      {result.description ? (
                        <span className="line-clamp-1 text-[11px] text-muted-foreground leading-snug">
                          {result.description}
                        </span>
                      ) : null}
                    </span>
                    {!result.entry.isSection ? (
                      <span className="mt-0.5 shrink-0 text-[11px] text-muted-foreground">
                        {result.sectionTitle}
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}

export function SettingsPage({
  onClose,
  navigationTarget,
  headerTarget,
  active = true
}: {
  onClose: () => void
  navigationTarget?: HTMLElement | null
  headerTarget?: HTMLElement | null
  active?: boolean
}) {
  const t = useT()
  const locale = useSettingsStore((s) => s.locale)
  const settingsNav = useWidgetStore((s) => s.settingsNav)
  const [section, setSection] = useState<SettingsSectionId>(() =>
    settingsNav && !settingsNav.sectionConsumed ? settingsNav.target.section : 'general'
  )
  const [mountedSections, setMountedSections] = useState<ReadonlySet<SettingsSectionId>>(() => new Set([section]))
  const [requestedPersonaTab, setRequestedPersonaTab] = useState<{ tab: PersonaMemoryTab; token: number } | null>(null)
  const [searchJump, setSearchJump] = useState<{
    section: SettingsSectionId
    targetText: string | null
    token: number
  } | null>(null)
  const jumpTokenRef = useRef(0)
  const surfaceRef = useRef<HTMLDivElement>(null)

  const mountSection = useCallback((next: SettingsSectionId) => {
    setMountedSections((prev) => {
      if (prev.has(next)) return prev
      const updated = new Set(prev)
      updated.add(next)
      return updated
    })
  }, [])
  const selectSection = useCallback((next: SettingsSectionId) => {
    setSection(next)
    mountSection(next)
  }, [mountSection])

  useEffect(() => {
    if (!settingsNav || settingsNav.sectionConsumed) return
    selectSection(settingsNav.target.section)
    useWidgetStore.getState().markSettingsConsumed('section')
  }, [settingsNav, selectSection])

  const [featureDirty, setFeatureDirty] = useState(false)
  const [featureBusy, setFeatureBusy] = useState(false)
  const [discardFeatures, setDiscardFeatures] = useState(false)
  const requestClose = useCallback(() => {
    if (featureBusy) return
    if (featureDirty) setDiscardFeatures(true)
    else onClose()
  }, [featureBusy, featureDirty, onClose])

  const load = useSettingsStore((s) => s.load)
  const error = useSettingsStore((s) => s.error)
  const currentSection = sections.find((item) => item.id === section)!

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || isShortcutRecording()) return
      if (
        document.querySelector(
          '[data-slot=dialog-content], [data-slot=alert-dialog-content], [data-slot=popover-content][data-state=open], [data-slot=select-content][data-state=open], [data-slot=dropdown-menu-content][data-state=open]'
        )
      )
        return
      event.preventDefault()
      requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, requestClose])

  const handleSearchSelect = useCallback((result: SettingsSearchResult) => {
    const token = ++jumpTokenRef.current
    selectSection(result.entry.section)
    if (result.entry.personaTab) {
      setRequestedPersonaTab({ tab: result.entry.personaTab, token })
    }
    setSearchJump({
      section: result.entry.section,
      targetText: resolveSearchTargetText(result.entry, locale),
      token
    })
  }, [locale, selectSection])

  // Scroll to and briefly highlight the matched setting row or heading after a search jump.
  useEffect(() => {
    if (!searchJump) return
    const surface = surfaceRef.current
    if (!surface) return

    if (!searchJump.targetText) {
      const viewport = surface.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
      if (viewport) viewport.scrollTop = 0
      return
    }

    const sectionEl = surface.querySelector<HTMLElement>(`[data-settings-section="${searchJump.section}"]`)
    if (!sectionEl) return

    let highlightedEl: HTMLElement | null = null
    let clearTimer: ReturnType<typeof setTimeout> | null = null
    let stopObserveTimer: ReturnType<typeof setTimeout> | null = null
    let observer: MutationObserver | null = null

    const clearHighlight = () => {
      if (!highlightedEl) return
      highlightedEl.removeAttribute('data-settings-search-hit')
      highlightedEl.classList.remove(...SEARCH_HIT_CLASSES)
      highlightedEl = null
    }

    const tryFocusTarget = (): boolean => {
      const target = findSettingTarget(sectionEl, searchJump.targetText!)
      if (!target) return false
      observer?.disconnect()
      observer = null
      if (stopObserveTimer) {
        clearTimeout(stopObserveTimer)
        stopObserveTimer = null
      }
      const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      target.scrollIntoView?.({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' })
      target.setAttribute('data-settings-search-hit', 'true')
      target.classList.add(...SEARCH_HIT_CLASSES)
      highlightedEl = target
      clearTimer = setTimeout(clearHighlight, 1600)
      return true
    }

    if (!tryFocusTarget() && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        tryFocusTarget()
      })
      observer.observe(sectionEl, { childList: true, subtree: true })
      stopObserveTimer = setTimeout(() => {
        observer?.disconnect()
        observer = null
      }, 600)
    }

    return () => {
      observer?.disconnect()
      if (clearTimer) clearTimeout(clearTimer)
      if (stopObserveTimer) clearTimeout(stopObserveTimer)
      clearHighlight()
    }
  }, [searchJump])

  const headerContent = (
    <div className="flex h-full min-w-0 flex-1 items-center">
      <div
        data-header-leading
        className={cn('flex h-full w-62 shrink-0 items-center gap-1 pr-3', TITLEBAR_LEADING_INSET)}
      >
        <div className={glassOrbSlot}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-settings-back
                aria-label={t('settings.back')}
                disabled={featureBusy}
                onClick={requestClose}
                className={cn(
                  'no-drag',
                  glassOrbIconButton,
                  'solid:text-muted-foreground solid:hover:text-foreground'
                )}
              >
                <ArrowLeft />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start">
              <span>{t('settings.back')}</span>
              <Kbd className="ml-1.5">Esc</Kbd>
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div className={cn('flex h-full min-w-0 flex-1 items-center justify-between gap-3 pl-2', TITLEBAR_TRAILING_INSET)}>
        <div data-settings-breadcrumb className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="shrink-0 text-glass-prompt-foreground/60 solid:text-muted-foreground">
            {t('sidebar.settings')}
          </span>
          <span aria-hidden="true" className="shrink-0 text-glass-prompt-foreground/35 solid:text-muted-foreground/50">
            /
          </span>
          <span className="min-w-0 truncate font-medium text-glass-prompt-foreground solid:text-foreground">
            {t(currentSection.title)}
          </span>
        </div>

        <div data-header-trailing className="no-drag flex h-full shrink-0 items-center gap-2">
          {'action' in currentSection ? <currentSection.action /> : null}
          <SettingsSearchBox active={active} onSelect={handleSearchSelect} />
        </div>
      </div>
    </div>
  )

  const navigation = (
    <nav className="flex h-full min-h-0 w-62 shrink-0 flex-col px-2 py-2">
      <ScrollArea className="-mx-1.5 min-h-0 flex-1">
        <SidebarHoverHighlight className="flex flex-col gap-1 p-1.5">
          {sections.map(({ id, title, description, icon: SectionIcon }) => {
            const selected = section === id
            return (
              <Button
                key={id}
                type="button"
                variant="ghost"
                data-sidebar-hover-row
                data-sidebar-selected={selected || undefined}
                className={cn(
                  'relative h-auto w-full items-start justify-start gap-2.5 px-2.5 py-2 text-left',
                  sidebarRowSurface(selected),
                  selected
                    ? 'text-sidebar-accent-foreground'
                    : 'text-sidebar-foreground hover:text-sidebar-accent-foreground'
                )}
                onPointerEnter={() => mountSection(id)}
                onFocus={() => mountSection(id)}
                {...instantPress(() => selectSection(id))}
              >
                <SectionIcon className="mt-0.5 size-4 shrink-0" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-normal leading-tight">{t(title)}</span>
                  <span className="text-xs font-normal text-muted-foreground leading-normal">
                    {t(description)}
                  </span>
                </span>
              </Button>
            )
          })}
        </SidebarHoverHighlight>
      </ScrollArea>
    </nav>
  )

  const body = (
    <div className="flex min-h-0 min-w-0 flex-1">
      {navigationTarget === undefined ? navigation : navigationTarget ? createPortal(navigation, navigationTarget) : null}
      <div
        ref={surfaceRef}
        data-app-surface
        data-settings-surface
        className="m-2 min-w-0 flex-1 overflow-hidden rounded-xl bg-glass-background shadow-glass-panel ring-1 ring-glass-border transition-[background-color,box-shadow] duration-200 ease-in-out motion-reduce:transition-none solid:bg-card solid:shadow-none solid:ring-0"
      >
        <ScrollArea className="h-full">
          <div className="mx-auto flex max-w-3xl flex-col gap-8 px-8 pt-6 pb-8">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-1.5">
                  <h1 className="text-base font-medium">{t(currentSection.title)}</h1>
                  {'titleAddon' in currentSection ? <currentSection.titleAddon /> : null}
                </div>
                <p className="text-xs text-muted-foreground">{t(currentSection.description)}</p>
              </div>
            </div>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {sections.map(({ id, component: Pane }) =>
              mountedSections.has(id) ? (
                <div key={id} data-settings-section={id} className={section === id ? 'contents' : 'hidden'}>
                  {id === 'persona-memory'
                    ? (
                      <PersonaMemoryPane
                        onDirtyChange={setFeatureDirty}
                        onBusyChange={setFeatureBusy}
                        requestedTab={requestedPersonaTab}
                      />
                    )
                    : id === 'bot'
                      ? <BotPane active={active && section === 'bot'} onOpenExternalAgents={() => selectSection('external-agents')} />
                      : id === 'external-agents'
                        ? (
                          <ExternalAgentsPane
                            expandRequestedToken={searchJump?.section === 'external-agents' && searchJump.targetText ? searchJump.token : 0}
                          />
                        )
                        : id === 'remote'
                          ? <RemotePane active={active && section === 'remote'} />
                          : <Pane />}
                </div>
              ) : null
            )}
          </div>
        </ScrollArea>
      </div>
      <AlertDialog open={discardFeatures} onOpenChange={setDiscardFeatures}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('features.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('features.discardHint')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('persona.keepEditing')}</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>{t('persona.discard')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )

  if (headerTarget === undefined) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header data-settings-header className="flex h-10 shrink-0 items-center">
          {headerContent}
        </header>
        {body}
      </div>
    )
  }

  return (
    <>
      {headerTarget ? createPortal(headerContent, headerTarget) : null}
      {body}
    </>
  )
}
