/** Step 1 of the onboarding wizard: live language, appearance, material, and palette setup. */
import { useEffect, type ComponentType } from 'react'
import { Check, Layers, Square } from 'lucide-react'
import { LOCALES, type MessageKey } from '../../../../shared/i18n'
import { BUILT_IN_THEME_BY_ID, type BuiltInPaletteId } from '../../../../shared/themes'
import type { LocaleSetting, SurfaceStyle } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { loadWenkaiFont } from '../../lib/lazy-assets'
import { LANGUAGE_LABELS } from '../../lib/theme'
import { useEffectiveScheme } from '../../lib/useDarkMode'
import { cn } from '../../lib/utils'
import { useSettingsStore } from '../../stores/settings'
import { PigIcon } from '../PigIcon'
import { APPEARANCE_ITEMS } from '../sidebar/SettingsMenuButton'
import { glassCardInteractive, glassCardSelected } from './glass-surfaces'

const FEATURED_PALETTES: readonly BuiltInPaletteId[] = ['pig', 'everforest', 'catppuccin', 'tokyo-night', 'rose-pine', 'nord']

const SURFACE_ITEMS = [
  { value: 'glass', labelKey: 'onboarding.surfaceGlass', Icon: Layers },
  { value: 'solid', labelKey: 'onboarding.surfaceSolid', Icon: Square }
] as const satisfies ReadonlyArray<{ value: SurfaceStyle; labelKey: MessageKey; Icon: typeof Layers }>

function optionCardClass(active: boolean): string {
  return cn(
    'flex cursor-pointer items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-medium outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
    active ? glassCardSelected : cn(glassCardInteractive, 'text-muted-foreground hover:text-foreground')
  )
}

function ToggleGroup<T extends string>({
  label,
  columns,
  value,
  items,
  onSelect
}: {
  label: string
  columns: string
  value: T
  items: ReadonlyArray<{ value: T; labelKey: MessageKey; Icon: ComponentType<{ className?: string }> }>
  onSelect: (next: T) => void
}) {
  const t = useT()
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className={cn('grid gap-2', columns)}>
        {items.map(({ value: itemValue, labelKey, Icon }) => (
          <button
            key={itemValue}
            type="button"
            aria-pressed={value === itemValue}
            className={optionCardClass(value === itemValue)}
            onClick={() => onSelect(itemValue)}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{t(labelKey)}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function WelcomeStep() {
  const t = useT()
  const localeSetting = useSettingsStore((s) => s.localeSetting)
  const systemLocale = useSettingsStore((s) => s.systemLocale)
  const setLocale = useSettingsStore((s) => s.setLocale)
  const appearance = useSettingsStore((s) => s.appearance)
  const surfaceStyle = useSettingsStore((s) => s.surfaceStyle)
  const supportsGlass = useSettingsStore((s) => s.supportsGlass)
  const lightTheme = useSettingsStore((s) => s.lightTheme)
  const darkTheme = useSettingsStore((s) => s.darkTheme)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const mode = useEffectiveScheme(appearance)
  const activePalette = mode === 'dark' ? darkTheme : lightTheme

  useEffect(() => { loadWenkaiFont() }, [])

  const languageOptions: Array<{ value: LocaleSetting; label: string }> = [
    { value: 'system', label: t('settings.languageSystemWith', { language: t(LANGUAGE_LABELS[systemLocale]) }) },
    ...LOCALES.map((locale) => ({ value: locale, label: t(LANGUAGE_LABELS[locale]) }))
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-center text-center">
        <PigIcon className="mb-4 size-14" />
        <h1 className="font-wenkai text-3xl font-normal tracking-tight text-foreground">
          {t('onboarding.welcomeTitle')}
        </h1>
        <p className="mt-2 max-w-lg text-sm text-muted-foreground">{t('onboarding.welcomeSubtitle')}</p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <div className="text-xs font-medium text-muted-foreground">{t('settings.language')}</div>
          <div className="grid grid-cols-1 gap-2">
            {languageOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={localeSetting === option.value}
                className={cn(optionCardClass(localeSetting === option.value), 'justify-between px-3.5')}
                onClick={() => void setLocale(option.value)}
              >
                <span className="truncate">{option.label}</span>
                {localeSetting === option.value ? <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <ToggleGroup
            label={t('settings.appearance')}
            columns="grid-cols-3"
            value={appearance}
            items={APPEARANCE_ITEMS}
            onSelect={(next) => void setTheme({ appearance: next })}
          />
          {supportsGlass ? (
            <ToggleGroup
              label={t('onboarding.surfaceStyle')}
              columns="grid-cols-2"
              value={surfaceStyle}
              items={SURFACE_ITEMS}
              onSelect={(next) => void setTheme({ surfaceStyle: next })}
            />
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="text-xs font-medium text-muted-foreground">{t('onboarding.paletteHeading')}</div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {FEATURED_PALETTES.map((id) => {
            const theme = BUILT_IN_THEME_BY_ID[id]
            const preview = theme[mode]
            const active = activePalette === theme.id
            return (
              <button
                key={theme.id}
                type="button"
                aria-pressed={active}
                className={cn(optionCardClass(active), 'flex-col gap-1.5 py-2.5')}
                onClick={() => void setTheme({ lightTheme: theme.id, darkTheme: theme.id })}
              >
                <span
                  aria-hidden="true"
                  className="flex size-6 items-center justify-center rounded-full border"
                  style={{ backgroundColor: preview.background, borderColor: preview.border }}
                >
                  <span className="size-2.5 rounded-full" style={{ backgroundColor: preview.primary }} />
                </span>
                <span className="w-full truncate text-center text-[11px]">
                  {theme.id === 'pig' ? t('settings.themeDefault') : theme.name}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
