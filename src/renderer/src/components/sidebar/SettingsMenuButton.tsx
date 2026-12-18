/**
 * Sidebar settings quick-action menu: direct System/Light/Dark appearance items, Theme and
 * Language submenus, and the full Settings page entry at the bottom.
 */
import { useMemo, useState } from 'react'
import { ArrowUpCircle, Globe, Languages, Monitor, Moon, Palette, Settings, Sun } from 'lucide-react'
import { LOCALES, type MessageKey } from '../../../../shared/i18n'
import { BUILT_IN_THEMES, type PaletteId, type ThemePreviewColors } from '../../../../shared/themes'
import { hasVisibleUpdate } from '../../../../shared/updater'
import type { Appearance, LocaleSetting } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { shortcutText, useShortcut } from '../../lib/shortcuts'
import { LANGUAGE_LABELS } from '../../lib/theme'
import { useEffectiveScheme } from '../../lib/useDarkMode'
import { cn } from '../../lib/utils'
import { useSettingsStore } from '../../stores/settings'
import { useUpdaterStore } from '../../stores/updater'
import { useWidgetStore } from '../../stores/widgets'
import { ShortcutKbd } from '../ShortcutKbd'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { glassOrbIconButton } from './sidebar-surface'

export const APPEARANCE_ITEMS = [
  { value: 'system', labelKey: 'settings.appearanceSystem', Icon: Monitor },
  { value: 'light', labelKey: 'settings.appearanceLight', Icon: Sun },
  { value: 'dark', labelKey: 'settings.appearanceDark', Icon: Moon }
] as const satisfies ReadonlyArray<{ value: Appearance; labelKey: MessageKey; Icon: typeof Sun }>

function ThemeSwatchIcon({ preview }: { preview: ThemePreviewColors }) {
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
      <span
        className="flex size-3.5 items-center justify-center rounded-full border"
        style={{ backgroundColor: preview.background, borderColor: preview.border }}
      >
        <span className="size-1.5 rounded-full" style={{ backgroundColor: preview.primary }} />
      </span>
    </span>
  )
}

interface ThemeMenuOption {
  id: PaletteId
  label: string
  preview: ThemePreviewColors
}

export function SettingsMenuButton({
  onOpenSettings,
  onPreloadSettings
}: {
  onOpenSettings: () => void
  onPreloadSettings?: () => void
}) {
  const t = useT()
  const appearance = useSettingsStore((s) => s.appearance)
  const lightTheme = useSettingsStore((s) => s.lightTheme)
  const darkTheme = useSettingsStore((s) => s.darkTheme)
  const customThemes = useSettingsStore((s) => s.customThemes)
  const localeSetting = useSettingsStore((s) => s.localeSetting)
  const systemLocale = useSettingsStore((s) => s.systemLocale)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const setLocale = useSettingsStore((s) => s.setLocale)
  const settingsShortcut = useShortcut('settings.toggle')
  const updateState = useUpdaterStore((s) => s.state)
  const visibleUpdate = updateState && hasVisibleUpdate(updateState) ? updateState : null

  const [open, setOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const effectiveMode = useEffectiveScheme(appearance)
  const activePalette = effectiveMode === 'dark' ? darkTheme : lightTheme

  const { builtInOptions, customOptions } = useMemo(() => {
    const builtIn: ThemeMenuOption[] = BUILT_IN_THEMES.map((item) => ({
      id: item.id,
      label: item.id === 'pig'
        ? t('settings.themeDefault')
        : (effectiveMode === 'dark' ? item.darkName ?? item.name : item.lightName ?? item.name),
      preview: item[effectiveMode]
    }))
    const custom: ThemeMenuOption[] = customThemes.flatMap((item) => {
      const variant = effectiveMode === 'dark' ? item.dark : item.light
      return variant ? [{ id: item.id, label: item.name, preview: variant.preview }] : []
    })
    return { builtInOptions: builtIn, customOptions: custom }
  }, [customThemes, effectiveMode, t])

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    setTooltipOpen(false)
    if (next) onPreloadSettings?.()
  }

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <Tooltip open={!open && tooltipOpen} onOpenChange={setTooltipOpen}>
        <DropdownMenuTrigger asChild>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={cn(glassOrbIconButton, 'solid:text-muted-foreground solid:hover:text-foreground')}
              aria-label={t('sidebar.settings')}
              onPointerEnter={onPreloadSettings}
              onFocus={onPreloadSettings}
            >
              <Settings />
            </button>
          </TooltipTrigger>
        </DropdownMenuTrigger>
        <TooltipContent>
          {t('sidebar.settings')} <ShortcutKbd action="settings.toggle" />
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-48"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DropdownMenuGroup>
          <DropdownMenuRadioGroup
            value={appearance}
            onValueChange={(value) => void setTheme({ appearance: value as Appearance })}
          >
            {APPEARANCE_ITEMS.map(({ value, labelKey, Icon }) => (
              <DropdownMenuRadioItem key={value} value={value}>
                <Icon />
                <span>{t(labelKey)}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Palette />
              <span>{t('settings.theme')}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent className={cn('w-48 max-h-72 overflow-y-auto')}>
                <DropdownMenuLabel>
                  {effectiveMode === 'dark' ? t('settings.themeDark') : t('settings.themeLight')}
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={activePalette}
                  onValueChange={(value) => void setTheme(
                    effectiveMode === 'dark'
                      ? { darkTheme: value as PaletteId }
                      : { lightTheme: value as PaletteId }
                  )}
                >
                  {builtInOptions.map((option) => (
                    <DropdownMenuRadioItem key={option.id} value={option.id}>
                      <ThemeSwatchIcon preview={option.preview} />
                      <span className="truncate">{option.label}</span>
                    </DropdownMenuRadioItem>
                  ))}
                  {customOptions.length > 0 ? (
                    <>
                      <DropdownMenuSeparator />
                      {customOptions.map((option) => (
                        <DropdownMenuRadioItem key={option.id} value={option.id}>
                          <ThemeSwatchIcon preview={option.preview} />
                          <span className="truncate">{option.label}</span>
                        </DropdownMenuRadioItem>
                      ))}
                    </>
                  ) : null}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Languages />
              <span>{t('settings.language')}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent className="w-44">
                <DropdownMenuRadioGroup
                  value={localeSetting}
                  onValueChange={(value) => void setLocale(value as LocaleSetting)}
                >
                  <DropdownMenuRadioItem value="system">
                    <Monitor />
                    <span className="truncate">
                      {t('settings.languageSystemWith', { language: t(LANGUAGE_LABELS[systemLocale]) })}
                    </span>
                  </DropdownMenuRadioItem>
                  {LOCALES.map((locale) => (
                    <DropdownMenuRadioItem key={locale} value={locale}>
                      <Globe />
                      <span>{t(LANGUAGE_LABELS[locale])}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {visibleUpdate?.release ? (
            <DropdownMenuItem
              onSelect={() => {
                useUpdaterStore.getState().requestScrollToCard()
                useWidgetStore.getState().requestSettings({ section: 'general' })
                onOpenSettings()
              }}
            >
              <ArrowUpCircle className="text-primary" />
              <span className="truncate">
                {t(visibleUpdate.status === 'downloaded' ? 'updates.menuReady' : 'updates.menuAvailable', {
                  version: visibleUpdate.release.version
                })}
              </span>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={onOpenSettings}>
            <Settings />
            <span>{t('sidebar.settings')}</span>
            {settingsShortcut ? (
              <DropdownMenuShortcut>{shortcutText(settingsShortcut)}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
